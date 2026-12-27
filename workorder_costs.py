"""Append-only work costs and stock movements in the station's business database."""

import json
import time

from assets import revision, text
from customer_accounts import CURRENT_SITE_ID, CustomerAccounts
from operations import OPERATOR, OperationsError, numeric_id, work_code
from spare_parts import identifier, integer, MAX_BALANCE


PATH = "/api/workorders/costs"
MAX_FEN = 99_999_999_999
FIELDS = {
    "issue": {"partId", "partRevision", "quantity", "unitPriceFen"},
    "return": {"originalId", "quantity"},
    "labor": {"minutes", "hourlyFen"},
    "other": {"amountFen"},
    "reverse": {"originalId"},
}
LABELS = {"issue": "领用", "return": "退回", "labor": "工时", "other": "其他费用", "reverse": "冲销"}


class WorkCosts:
    def __init__(self, operations, spares):
        self.operations = operations
        self.spares = spares
        with operations.write() as db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS ops_work_cost (
                    sequence INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
                    order_id INTEGER NOT NULL REFERENCES ops_work_order(id),
                    kind TEXT NOT NULL CHECK (kind IN ('issue','return','labor','other','reverse')),
                    original_id TEXT REFERENCES ops_work_cost(id),
                    actor_id TEXT NOT NULL, request TEXT NOT NULL, entry TEXT NOT NULL
                )
            """)
            db.execute("CREATE INDEX IF NOT EXISTS work_cost_order ON ops_work_cost(order_id, sequence)")
            db.execute("""CREATE UNIQUE INDEX IF NOT EXISTS work_cost_reversal
                          ON ops_work_cost(original_id) WHERE kind = 'reverse'""")

    @staticmethod
    def permissions(actor, stock):
        if actor is None:
            # The local operator has no access to the customer inventory.
            return True, False, False
        grants = actor["permissions"]
        if "workorders.view" not in grants:
            raise OperationsError(403, "需要工单查看权限。")
        manage = "workorders.manage" in grants and not actor.get("sso")
        inventory = bool(stock and "devices.view" in grants)
        return manage, inventory, bool(inventory and manage and actor["administrator"])

    @staticmethod
    def entries(db, order_id):
        rows = db.execute("SELECT entry FROM ops_work_cost WHERE order_id=? ORDER BY sequence", (order_id,))
        result = {}
        for row in rows:
            entry = json.loads(row["entry"])
            result[entry["entryId"]] = entry
            kind = entry["kind"]
            if kind == "issue":
                entry["remaining"] = entry["quantity"]
            elif kind == "return":
                result[entry["originalId"]]["remaining"] += entry["quantity"]
            elif kind == "reverse":
                original = result[entry["originalId"]]
                original["reversedBy"] = entry["entryId"]
                if original["kind"] == "return":
                    result[original["originalId"]]["remaining"] -= original["quantity"]
                elif original["kind"] == "issue":
                    original["remaining"] = 0
        return result

    def report(self, db, order_id, actor, stock):
        manage, inventory, move = self.permissions(actor, stock)
        order = self.operations.work_record(db, order_id)
        lines = list(self.entries(db, order_id).values())
        hidden = not inventory and any("partId" in item for item in lines)
        if hidden:
            lines = [item for item in lines if "partId" not in item]
        materials = sum(item["amountFen"] for item in lines if "partId" in item)
        labor = sum(item["amountFen"] for item in lines if "minutes" in item)
        total = sum(item["amountFen"] for item in lines)
        minutes = sum(item.get("minutes", 0) for item in lines)
        editable = order["status"] == "in_progress" and manage
        parts = []
        if editable and move:
            parts = [dict(row) for row in db.execute("""
                SELECT id,code,name,model,unit,balance,revision FROM spare_part
                WHERE siteId=? AND balance>0 ORDER BY code_key,id
            """, (CURRENT_SITE_ID,))]
        return dict(id=work_code(order_id), revision=order["revision"], status=order["status"],
                    canPost=editable, canMove=editable and move, entries=lines[::-1], parts=parts,
                    totals=dict(materialsFen=None if hidden else materials, laborFen=labor,
                                minutes=minutes, otherFen=total-materials-labor, totalFen=None if hidden else total))

    def get(self, code, actor, stock):
        order_id = numeric_id(code, "WO-", "工单")
        with self.operations.read() as db:
            return self.report(db, order_id, actor, stock)

    def line(self, db, order_id, kind, body, can_move):
        if kind == "labor":
            minutes = integer(body.get("minutes"), 1, 60_000, "工时须为 1 至 60000 分钟。")
            rate = integer(body.get("hourlyFen"), 0, MAX_FEN, "小时单价无效。")
            # One rounding operation, to the nearest fen, on the complete line.
            return dict(minutes=minutes, hourlyFen=rate, amountFen=(minutes * rate + 30) // 60)
        if kind == "other":
            return dict(amountFen=integer(body.get("amountFen"), 1, MAX_FEN, "其他费用须大于零。"))
        if kind in ("issue", "return") and not can_move:
            raise OperationsError(403, "需要本站备件管理权限。")
        if kind == "issue":
            part = self.spares.part(db, identifier(body.get("partId"), "备件标识无效。"))
            if integer(body.get("partRevision"), 1, MAX_BALANCE, "备件版本无效。") != part["revision"]:
                raise OperationsError(409, "备件档案已更新，请重新选择。")
            quantity = integer(body.get("quantity"), 1, MAX_BALANCE, "领用数量须为正整数。")
            price = integer(body.get("unitPriceFen"), 0, MAX_FEN, "领用单价无效。")
            return dict(partId=part["id"], code=part["code"], name=part["name"], unit=part["unit"],
                        model=part["model"], quantity=quantity, unitPriceFen=price, amountFen=quantity*price)

        original_id = identifier(body.get("originalId"), "原流水标识无效。")
        original = self.entries(db, order_id).get(original_id)
        if not original:
            raise OperationsError(404, "本工单无此流水。")
        if "partId" in original and not can_move:
            raise OperationsError(403, "需要本站备件管理权限。")
        if original.get("reversedBy") or original["kind"] == "reverse":
            raise OperationsError(409, "该流水已冲销或为冲销记录。")
        if kind == "return":
            quantity = integer(body.get("quantity"), 1, MAX_BALANCE, "退回数量须为正整数。")
            if original["kind"] != "issue" or quantity > original["remaining"]:
                raise OperationsError(409, "请选择领用流水，退回数量不得超过可退数。")
            # A part may have been renamed since issue. Use the original unit and price.
            line = {k: original[k] for k in ("partId", "code", "name", "model", "unit", "unitPriceFen")}
            return dict(line, originalId=original_id, quantity=-quantity, amountFen=-quantity*line["unitPriceFen"])
        if original["kind"] == "issue" and original["remaining"] != original["quantity"]:
            raise OperationsError(409, "领用流水已有退回记录，请先冲销对应退回。")
        line = {k: original[k] for k in ("partId", "code", "name", "unit", "model", "unitPriceFen", "hourlyFen")
                if k in original}
        for key in ("quantity", "minutes", "amountFen"):
            if key in original:
                line[key] = -original[key]
        return dict(line, originalId=original_id, originalKind=original["kind"])

    def post(self, body, actor, stock):
        manage, _, can_move = self.permissions(actor, stock)
        if not manage:
            raise OperationsError(403, "需要工单处理权限。")
        kind = body.get("kind")
        if not isinstance(kind, str) or kind not in FIELDS:
            raise OperationsError(400, "费用类型无效。")
        if set(body) - {"id", "entryId", "revision", "kind", "note"} - FIELDS[kind]:
            raise OperationsError(400, "包含不适用的费用字段。")
        code = body.get("id")
        order_id = numeric_id(code, "WO-", "工单")
        entry_id = identifier(body.get("entryId"), "流水标识无效。")
        expected = revision(body)
        note = text(body.get("note", ""), "说明", 120, required=kind in ("other", "reverse"))
        request = json.dumps(body, sort_keys=True, ensure_ascii=True, separators=(",", ":"))
        actor_id, name = (actor["id"], actor["username"]) if actor else ("@local", OPERATOR)
        with self.operations.write() as db:
            order = self.operations.work_record(db, order_id)
            previous = db.execute("SELECT actor_id,request,entry FROM ops_work_cost WHERE id=?", (entry_id,)).fetchone()
            if previous:
                if previous["request"] != request or previous["actor_id"] != actor_id:
                    raise OperationsError(409, "此流水标识已使用。")
                if not can_move and "partId" in json.loads(previous["entry"]):
                    raise OperationsError(403, "需要本站备件管理权限。")
                return self.report(db, order_id, actor, stock)
            if order["revision"] != expected:
                raise OperationsError(409, "工单已更新，请核对最新记录。")
            if order["status"] != "in_progress":
                raise OperationsError(409, "仅处理中工单可登记费用。")
            line = self.line(db, order_id, kind, body, can_move)
            if abs(line["amountFen"]) > MAX_FEN:
                raise OperationsError(400, "单项费用超过金额上限。")
            now = max(time.time_ns() // 1_000_000, order["updated_at"])
            entry = dict(line, entryId=entry_id, kind=kind, actor=name, time=now, note=note)
            if "partId" in line:
                movement = self.spares.move_in_transaction(db, dict(
                    siteId=CURRENT_SITE_ID, id=entry_id, partId=line["partId"],
                    direction="out" if line["quantity"] > 0 else "in", quantity=abs(line["quantity"]),
                    reason=f"{work_code(order_id)} · {LABELS[kind]} · {note}"[:120]), actor)
                entry["balance"] = movement["balance"]
            db.execute("""INSERT INTO ops_work_cost(id,order_id,kind,original_id,actor_id,request,entry)
                          VALUES (?,?,?,?,?,?,?)""",
                       (entry_id, order_id, kind, line.get("originalId"), actor_id, request,
                        json.dumps(entry, ensure_ascii=False)))
            db.execute("UPDATE ops_work_order SET revision=revision+1,updated_at=? WHERE id=?", (now, order_id))
            self.operations.add_work_record(db, order_id, "note", "费用台账 · " + LABELS[kind], now, name)
            CustomerAccounts.audit(db, "operation", "workorder.cost", actor, target_id=work_code(order_id),
                                   target_label=order["title"], detail=LABELS[kind] + " · " + entry_id)
            return self.report(db, order_id, actor, stock)
