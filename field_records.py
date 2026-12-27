"""Station-local handovers and photos linked to existing maintenance records."""

from base64 import b64decode, b64encode
from hashlib import sha256
import json
import re
from time import time_ns

from operations import OperationsError, numeric_id, text_value, OPERATOR

HANDOVERS = "/api/handovers"
ORDER_PHOTOS = "/api/workorders/photos"
VISIT_PHOTOS = "/api/inspection-records/photos"
ROUTES = (HANDOVERS, ORDER_PHOTOS, VISIT_PHOTOS)


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS ops_handover (
        id INTEGER PRIMARY KEY, author TEXT NOT NULL, author_id TEXT NOT NULL,
        recipient TEXT NOT NULL, recipient_id TEXT NOT NULL, shift TEXT NOT NULL,
        note TEXT NOT NULL, items TEXT NOT NULL, created INTEGER NOT NULL,
        accepted INTEGER, receipt TEXT, request_id TEXT NOT NULL,
        UNIQUE(author_id,request_id))""")
    db.execute("""CREATE TABLE IF NOT EXISTS ops_field_photo (
        id INTEGER PRIMARY KEY, record TEXT NOT NULL, stage TEXT NOT NULL,
        author TEXT NOT NULL, created INTEGER NOT NULL, digest TEXT NOT NULL, image BLOB NOT NULL,
        UNIQUE(record,digest))""")


def shift_data(row):
    return dict(id=f"HB-{row['id']:06d}", author=row["author"], recipient=row["recipient"],
                shift=row["shift"], note=row["note"], items=json.loads(row["items"]),
                createdAt=row["created"], acceptedAt=row["accepted"], receipt=row["receipt"])


def handovers(store, account, body, recipients):
    now = time_ns() // 1_000_000
    actor = account["username"] if account else OPERATOR
    identity = account["id"] if account else "@local"
    if body is None:
        with store.read() as db:
            rows = db.execute("""SELECT * FROM ops_handover
                WHERE accepted IS NULL OR id IN
                (SELECT id FROM ops_handover WHERE accepted IS NOT NULL ORDER BY accepted DESC LIMIT 100)
                ORDER BY accepted IS NOT NULL, id DESC""")
            return {"handovers": [dict(shift_data(row), canAccept=bool(
                account and row["recipient_id"] == identity and not row["accepted"])) for row in rows]}, 200

    if "id" in body:
        if set(body) != {"id", "receipt"}:
            raise OperationsError(400, "接班参数无效。")
        key = numeric_id(body["id"], "HB-", "交接班")
        receipt = text_value(body, "receipt", "接班意见", 300, required=True)
        with store.write() as db:
            row = db.execute("SELECT * FROM ops_handover WHERE id=?", (key,)).fetchone()
            if not row or not account or identity != row["recipient_id"] or identity == row["author_id"]:
                raise OperationsError(403, "仅指定接班账号可确认。")
            if row["accepted"] is not None:
                raise OperationsError(409, "已接班，请刷新记录。")
            db.execute("UPDATE ops_handover SET accepted=?, receipt=? WHERE id=?", (now, receipt, key))
            return shift_data(db.execute("SELECT * FROM ops_handover WHERE id=?", (key,)).fetchone()), 200

    if set(body) != {"requestId", "shift", "recipient", "note", "items"}:
        raise OperationsError(400, "交班参数无效。")
    request = text_value(body, "requestId", "请求编号", 48)
    note = text_value(body, "note", "交班纪要", 1000, required=True)
    username = text_value(body, "recipient", "接班账号", 40, required=True)
    shift = body["shift"]
    items = body["items"]
    if (not re.fullmatch(r"[A-Za-z0-9-]{12,48}", request) or shift not in ("早班", "中班", "晚班", "白班", "夜班")
            or not isinstance(items, list) or len(items) > 40):
        raise OperationsError(400, "请核对班次和未结工单。")
    receiver = next((user for user in recipients if user["username"] == username), None)
    if not account or not receiver or receiver["id"] == identity:
        raise OperationsError(400, "请指定本站另一位具备工单管理权限的接班账号。")
    with store.write() as db:
        previous = db.execute("SELECT * FROM ops_handover WHERE author_id=? AND request_id=?",
                              (identity, request)).fetchone()
        if previous:
            if (previous["recipient_id"] != receiver["id"] or previous["shift"] != shift or previous["note"] != note
                    or [i["id"] for i in json.loads(previous["items"])] != items):
                raise OperationsError(409, "请核对已提交的交班记录。")
            return shift_data(previous), 200
        snapshots = []
        for code in items:
            key = numeric_id(code, "WO-", "工单")
            row = db.execute("SELECT title, device, priority FROM ops_work_order WHERE id=? AND status!='completed'",
                             (key,)).fetchone()
            if not row or code != f"WO-{key:06d}" or items.count(code) > 1:
                raise OperationsError(409, "未结工单已变化，请刷新后重新选择。")
            snapshots.append(dict(row, id=code))
        key = db.execute("""INSERT INTO ops_handover
            (author,author_id,recipient,recipient_id,shift,note,items,created,request_id)
            VALUES (?,?,?,?,?,?,?,?,?)""",
            (actor, identity, username, receiver["id"], shift, note, json.dumps(snapshots), now, request)).lastrowid
        return shift_data(db.execute("SELECT * FROM ops_handover WHERE id=?", (key,)).fetchone()), 201


def jpeg(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 349528:
        raise OperationsError(413, "照片应小于 256 KiB。")
    try:
        data = b64decode(value, validate=True)
        if len(data) > 262144 or data[:2] != b"\xff\xd8" or data[-2:] != b"\xff\xd9":
            raise ValueError
        # Only the app's bounded JPEG format. No GPS/EXIF or arbitrary metadata.
        pos = 2
        frame = False
        while pos + 4 < len(data) and data[pos] == 255:
            tag = data[pos+1]
            size = int.from_bytes(data[pos+2:pos+4], "big")
            if size < 2 or pos + 2 + size >= len(data):
                break
            if tag == 0xda and frame and size >= 8:
                return data
            if tag in (0xc0, 0xc2):
                if frame or size < 11 or not all(0 < int.from_bytes(data[k:k+2], "big") <= 1600
                                                for k in (pos+5, pos+7)):
                    break
                frame = True
            elif tag not in (0xe0, 0xdb, 0xc4, 0xdd):
                break
            pos += size + 2
    except ValueError:
        pass
    raise OperationsError(400, "请上传符合尺寸要求的 JPEG 照片。")


def photos(store, path, actor, code, body=None, photo=None):
    visit = path == VISIT_PHOTOS
    prefix = "IR-" if visit else "WO-"
    target = numeric_id(code, prefix, "关联记录")
    code = f"{prefix}{target:06d}"
    if body is not None:
        if set(body) != {"id", "stage", "image"} or body["stage"] not in (("巡检",) if visit else ("维修前", "维修后", "现场")):
            raise OperationsError(400, "请核对照片类型。")
        data = jpeg(body["image"])
        digest = sha256(data).hexdigest()
    with (store.write() if body is not None else store.read()) as db:
        query = "SELECT id FROM ops_inspection_record WHERE id=?" if visit else "SELECT id FROM ops_work_order WHERE id=?"
        if not db.execute(query, (target,)).fetchone():
            raise OperationsError(404, "关联记录不存在。")
        if photo is not None:
            row = db.execute("SELECT image FROM ops_field_photo WHERE record=? AND id=?",
                             (code, numeric_id(photo, "PH-", "照片"))).fetchone()
            if not row:
                raise OperationsError(404, "照片不存在。")
            return {"id": code, "photo": photo, "image": b64encode(row[0]).decode("ascii")}, 200
        status = 200
        if body is not None and not db.execute("SELECT id FROM ops_field_photo WHERE record=? AND digest=?",
                                               (code, digest)).fetchone():
            if db.execute("SELECT COUNT(*) FROM ops_field_photo WHERE record=?", (code,)).fetchone()[0] >= 12:
                raise OperationsError(409, "每条记录最多 12 张照片。")
            db.execute("INSERT INTO ops_field_photo(record,stage,author,created,digest,image) VALUES (?,?,?,?,?,?)",
                       (code, body["stage"], actor, time_ns() // 1_000_000, digest, data))
            status = 201
        rows = db.execute("SELECT id,stage,author,created FROM ops_field_photo WHERE record=? ORDER BY id DESC", (code,))
        return {"id": code, "photos": [dict(id=f"PH-{row['id']:06d}", stage=row["stage"],
                                            author=row["author"], createdAt=row["created"]) for row in rows]}, status

# One bounded wait per active listener. Cursors contain no device, task or account data.
class Changes:
    def __init__(self, store):
        from threading import BoundedSemaphore, Lock
        self.slots = BoundedSemaphore(24)
        self.lock = Lock()
        self.store = store
        self.read_at = 0
        self.listeners = {}
        with store.write() as db:
            initialize(db)
            db.execute("CREATE TABLE IF NOT EXISTS ops_change (topic TEXT PRIMARY KEY, revision INTEGER NOT NULL)")
            for topic, table in (("alarms", "simulation_alarm"), ("orders", "ops_work_order"), ("plans", "ops_inspection_plan")):
                db.execute("INSERT OR IGNORE INTO ops_change VALUES (?,0)", (topic,))
                for action in ("INSERT", "UPDATE", "DELETE"):
                    db.execute(f"""CREATE TRIGGER IF NOT EXISTS ops_{topic}_{action} AFTER {action} ON {table}
                        BEGIN UPDATE ops_change SET revision=revision+1 WHERE topic='{topic}'; END""")

    def wake_account(self, account_id):
        # Release long polls for this account only. The handler rechecks the session on return.
        with self.lock:
            for event in self.listeners.get(account_id, ()):
                event.set()

    def wait(self, topics, cursor, seconds=20, *, account_id=None):
        from threading import Event
        from time import monotonic
        if not re.fullmatch(r"(?:[a-f0-9]{32})?", cursor):
            raise OperationsError(400, "事件游标无效。")
        if not topics:
            raise OperationsError(403, "没有可用的提醒通道。")
        if not self.slots.acquire(blocking=False):
            raise OperationsError(429, "订阅已满，请稍后再试。")
        wake = Event()
        try:
            if account_id:
                with self.lock:
                    self.listeners.setdefault(account_id, set()).add(wake)
            until = monotonic() + seconds
            while True:
                # Share one small revision query between concurrent subscribers.
                with self.lock:
                    if not self.read_at or monotonic() - self.read_at > .4:
                        with self.store.read() as db:
                            self.values = dict(db.execute("SELECT topic,revision FROM ops_change"))
                        self.read_at = monotonic()
                    value = ",".join(f"{key}:{self.values[key]}" for key in topics)
                current = sha256(value.encode()).hexdigest()[:32]
                if cursor != current or monotonic() >= until:
                    return {"cursor": current}
                if wake.wait(.5):
                    return {"cursor": current}
        finally:
            if account_id:
                with self.lock:
                    self.listeners[account_id].discard(wake)
                    if not self.listeners[account_id]:
                        del self.listeners[account_id]
            self.slots.release()
