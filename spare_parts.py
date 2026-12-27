"""Station-scoped spare parts and an append-only stock movement ledger."""

from contextlib import closing
import re
import sqlite3
from unicodedata import normalize
from uuid import uuid4

from assets import local_site, revision, text, timestamp
from customer_accounts import AccountError, CURRENT_SITE_ID, CustomerAccounts


PART_COLUMNS = 'id, siteId, code, name, model, unit, location, minimum, balance, revision, updatedAt'
MOVEMENT_COLUMNS = 'id, partId, direction, quantity, balance, reason, actorName, createdAt'
MAX_BALANCE = 2_147_483_647


def identifier(value, message):
    if not isinstance(value, str) or not re.fullmatch(r'[a-f0-9]{32}', value):
        raise AccountError(message)
    return value


def integer(value, minimum, maximum, message):
    if type(value) is not int or not minimum <= value <= maximum:
        raise AccountError(message)
    return value


class SpareStore:
    def __init__(self, documents):
        self.documents = documents
        with documents.write() as db:
            db.execute('''
                CREATE TABLE IF NOT EXISTS spare_part (
                    id TEXT PRIMARY KEY, siteId TEXT NOT NULL, code TEXT NOT NULL, code_key TEXT NOT NULL,
                    name TEXT NOT NULL, model TEXT NOT NULL, unit TEXT NOT NULL, location TEXT NOT NULL,
                    minimum INTEGER NOT NULL CHECK (minimum BETWEEN 0 AND 2147483647),
                    balance INTEGER NOT NULL DEFAULT 0 CHECK (balance BETWEEN 0 AND 2147483647),
                    revision INTEGER NOT NULL CHECK (revision >= 1), updatedAt TEXT NOT NULL,
                    UNIQUE (siteId, code_key), UNIQUE (id, siteId)
                )
            ''')
            db.execute('''
                CREATE TABLE IF NOT EXISTS spare_movement (
                    sequence INTEGER PRIMARY KEY, id TEXT NOT NULL, siteId TEXT NOT NULL, partId TEXT NOT NULL,
                    direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
                    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 2147483647),
                    balance INTEGER NOT NULL CHECK (balance BETWEEN 0 AND 2147483647),
                    reason TEXT NOT NULL, actorId TEXT NOT NULL, actorName TEXT NOT NULL, createdAt TEXT NOT NULL,
                    UNIQUE (id, siteId),
                    FOREIGN KEY (partId, siteId) REFERENCES spare_part(id, siteId) ON DELETE RESTRICT
                )
            ''')
            db.execute('CREATE INDEX IF NOT EXISTS spare_movement_station ON spare_movement(siteId, sequence DESC)')

    @staticmethod
    def part(db, part_id):
        row = db.execute(f'SELECT {PART_COLUMNS} FROM spare_part WHERE id = ? AND siteId = ?', (part_id, CURRENT_SITE_ID)).fetchone()
        if row is None:
            raise AccountError('找不到本站备件。', 404)
        return row

    def directory(self):
        with closing(sqlite3.connect(self.documents.path, timeout=5)) as db:
            db.row_factory = sqlite3.Row
            db.execute('BEGIN')
            parts = db.execute(f'SELECT {PART_COLUMNS} FROM spare_part WHERE siteId = ? ORDER BY code_key, id', (CURRENT_SITE_ID,))
            records = db.execute(f'SELECT {MOVEMENT_COLUMNS} FROM spare_movement WHERE siteId = ? ORDER BY sequence DESC', (CURRENT_SITE_ID,))
            return {'parts': [dict(row) for row in parts], 'movements': [dict(row) for row in records]}

    def save(self, body, actor, *, create):
        local_site(body)
        code = text(body.get('code'), '备件编号', 48, required=True)
        name = text(body.get('name'), '备件名称', 80, required=True)
        model = text(body.get('model', ''), '规格型号', 80)
        unit = text(body.get('unit'), '单位', 16, required=True)
        location = text(body.get('location', ''), '库位', 80)
        minimum = integer(body.get('minimum'), 0, MAX_BALANCE, '最低库存须为非负整数。')
        folded = normalize('NFKC', code).casefold()
        part_id = uuid4().hex if create else identifier(body.get('id'), '备件标识无效。')
        expected = 1 if create else revision(body)
        when = timestamp()
        columns = (code, folded, name, model, unit, location, minimum)
        with self.documents.write() as db:
            db.row_factory = sqlite3.Row
            if not create:
                previous = self.part(db, part_id)
                if previous['revision'] != expected:
                    raise AccountError('备件已更新，请重新加载后编辑。', 409)
                if previous['unit'] != unit and db.execute('SELECT 1 FROM spare_movement WHERE partId = ? LIMIT 1', (part_id,)).fetchone():
                    raise AccountError('有出入库流水的备件须沿用原单位。', 409)
            duplicate = db.execute('SELECT 1 FROM spare_part WHERE siteId = ? AND code_key = ? AND id != ?',
                                   (CURRENT_SITE_ID, folded, part_id)).fetchone()
            if duplicate:
                raise AccountError('本站已有同编号备件。', 409)
            if create:
                db.execute('''INSERT INTO spare_part
                              (id, siteId, code, code_key, name, model, unit, location, minimum, revision, updatedAt)
                              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                           (part_id, CURRENT_SITE_ID, *columns, expected, when))
            else:
                db.execute('''UPDATE spare_part SET code=?, code_key=?, name=?, model=?, unit=?, location=?,
                              minimum=?, revision=revision+1, updatedAt=? WHERE id=? AND siteId=?''',
                           (*columns, when, part_id, CURRENT_SITE_ID))
            CustomerAccounts.audit(db, 'operation', 'spare.create' if create else 'spare.update', actor,
                                   target_id=part_id, target_label=name)
            return dict(self.part(db, part_id))

    def move(self, body, actor):
        with self.documents.write() as db:
            db.row_factory = sqlite3.Row
            return self.move_in_transaction(db, body, actor, retry=True)

    def move_in_transaction(self, db, body, actor, *, retry=False):
        """Append a stock movement in the caller's write transaction."""
        local_site(body)
        part_id = identifier(body.get('partId'), '备件标识无效。')
        movement_id = identifier(body.get('id'), '流水标识无效。')
        direction = body.get('direction')
        if direction not in ('in', 'out'):
            raise AccountError('请选择入库或出库。')
        quantity = integer(body.get('quantity'), 1, MAX_BALANCE, '数量须为正整数。')
        reason = text(body.get('reason', ''), '业务说明', 120)
        when = timestamp()
        part = self.part(db, part_id)
        current = db.execute(f'SELECT {MOVEMENT_COLUMNS}, actorId FROM spare_movement WHERE id = ? AND siteId = ?',
                             (movement_id, CURRENT_SITE_ID)).fetchone()
        if current:
            fields = ('partId', 'direction', 'quantity', 'reason', 'actorId')
            if not retry or tuple(current[field] for field in fields) != (part_id, direction, quantity, reason, actor['id']):
                raise AccountError('此流水标识已使用。', 409)
            result = dict(current)
            result.pop('actorId')
            return result
        balance = part['balance'] + (quantity if direction == 'in' else -quantity)
        if balance < 0:
            raise AccountError('库存不足，无法出库。', 409)
        if balance > MAX_BALANCE:
            raise AccountError('结存超过允许范围。', 409)
        db.execute('UPDATE spare_part SET balance = ? WHERE id = ? AND siteId = ?', (balance, part_id, CURRENT_SITE_ID))
        db.execute('''INSERT INTO spare_movement
                      (id, siteId, partId, direction, quantity, balance, reason, actorId, actorName, createdAt)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                   (movement_id, CURRENT_SITE_ID, part_id, direction, quantity, balance, reason, actor['id'], actor['name'], when))
        kind = '入库' if direction == 'in' else '出库'
        CustomerAccounts.audit(db, 'operation', 'spare.move', actor, target_id=part_id, target_label=part['name'],
                               detail=f'{kind} {quantity} {part["unit"]}，结存 {balance}')
        return dict(db.execute(f'SELECT {MOVEMENT_COLUMNS} FROM spare_movement WHERE id = ? AND siteId = ?',
                               (movement_id, CURRENT_SITE_ID)).fetchone())
