"""Local demonstration switch commands. The signed reply is not a position reading."""

from datetime import datetime, timedelta, timezone
import os
import re
import sqlite3
from threading import Lock

from customer_accounts import CURRENT_SITE_ID, CustomerAccounts
from gateway.client import GatewayUnavailable
from gateway.local_controls import SWITCH_POINTS
from gateway.model import DEVICE_NAMES
from gateway.protocol import FRESH_MS, MAX_BATCH_BYTES, decode, encode, key_bytes, now_ms, signature, valid_reading
from gateway_receiver import GatewayReceiver, ReceiverError, STALE_MS


ACK_MS = 5_000
READBACK_MS = 12_000
FIELDS = {"requestId", "pointId", "expected", "target", "sampleTime", "reason"}
RECEIPTS_PATH = "/internal/operation-receipts"
RECEIPT_STATUS = {"verified": "回读已确认", "mismatch": "回读不符", "timeout": "确认超时", "rejected": "网关拒绝"}
BEIJING = timezone(timedelta(hours=8))


class ControlError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _points(server):
    return SWITCH_POINTS & server.store.point_ids & server.monitoring.review_scope


def control_available(server):
    receiver = server.receiver
    return bool(receiver and not receiver.ingest and receiver.monitoring is server.monitoring
                and receiver.gateway.customer_id == server.instance_id
                and receiver.gateway.mode == server.monitoring.mode == "simulation"
                and (server.project_release or {}).get("mode", "demo") == "demo"
                and not server.legacy_inventory and _points(server))


def _validate(body, permitted):
    if not isinstance(body, dict) or set(body) != FIELDS:
        raise ControlError("请提交完整的网关模型开关操作。")
    key, point, at = body["requestId"], body["pointId"], body["sampleTime"]
    if not isinstance(key, str) or not re.fullmatch(r"[0-9a-f]{32}", key):
        raise ControlError("操作编号无效，请刷新后重试。")
    if not isinstance(point, str) or point not in permitted:
        raise ControlError("该开关不在本站网关模型控制范围内。", 403)
    if (any(type(body[k]) is not int or body[k] not in (0, 1) for k in ("expected", "target"))
            or body["expected"] == body["target"]):
        raise ControlError("请核对原开关位置与目标位置。")
    if type(at) is not int or not 0 < at < 2**53:
        raise ControlError("请提供有效的开关采样时间。")
    reason = body["reason"]
    if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 120 or not reason.isprintable():
        raise ControlError("请填写 1 至 120 字的操作原因。")
    return dict(body, reason=reason.strip())


def _device(point):
    return DEVICE_NAMES[point.split(".")[0]]


def _reading(frame, point, now):
    if not frame or not 0 <= now - frame["sentAt"] < STALE_MS:
        return None, None, "网关未上报或已断联"
    if frame["scenario"] != "normal":
        return None, None, "仅可在正常运行场景操作"
    at, value = frame["samples"].get(point, (None, None))
    if (type(at) is not int or not at <= frame["sentAt"] or not 0 <= now - at < STALE_MS
            or not valid_reading(point, value)):
        return None, None, "缺少有效开关读数"
    return at, int(value), None


def _record(row):
    return dict(requestId=row["request_id"], pointId=row["point"], device=_device(row["point"]),
                expected=row["expected"], target=row["target"], sampleTime=row["sample"],
                reason=row["reason"], actor=row["actor"], requestedAt=row["requested"],
                acceptedAt=row["accepted"], readAt=row["read_at"], readValue=row["read_value"],
                deadline=row["deadline"], status=row["status"], detail=row["detail"])


def _audit(db, row):
    status = row["status"]
    CustomerAccounts.audit(db, "operation", "switch." + status,
                           dict(id=row["owner"], username=row["actor"]),
                           result="failure" if status in ("rejected", "timeout", "mismatch") else "success",
                           target_id=row["request_id"], target_label=row["point"],
                           detail=("合闸" if row["target"] else "分闸") + " · " + row["detail"])


def _print_text(value):
    # Free text can contain pasted credentials even though the authentication
    # fields are never selected. Withhold the entire field in that case.
    text = "".join(c for c in value if c.isprintable()).strip()
    if re.search(r"密码|口令|密钥|凭证|验证码|动态码|安全码|授权码|令牌|password|passcode|secret|token|"
                 r"bearer|cookie|challenge|otp|(?:\d[ -]*){6}|[a-z0-9_-]{24,}", text, re.I):
        return "敏感内容已隐藏"
    return text[:128] or "未填写"


def _receipt(row, site, gateway_id):
    if (not re.fullmatch("[0-9a-f]{32}", row["request_id"]) or {row["expected"], row["target"]} != {0, 1}):
        raise ReceiverError(409, "请核对开关操作记录。")
    at = datetime.fromisoformat(row["occurred_at"].replace("Z", "+00:00"))
    position = ("分闸", "合闸")
    return dict(seq=row["id"], site=_print_text(site), gatewayId=gateway_id, requestId=row["request_id"],
                pointId=row["point"], device=_device(row["point"]), operator=_print_text(row["actor"]),
                reason=_print_text(row["reason"]), expected=position[row["expected"]], target=position[row["target"]],
                status=RECEIPT_STATUS[row["status"]], time=at.astimezone(BEIJING).isoformat(" ", timespec="seconds"),
                detail=("网关模型 · " + _print_text(row["detail"]))[:128])


class OperationReceipts:
    """A separately signed, read-only feed of committed terminal audits."""

    @classmethod
    def configured(cls, gateway):
        # Several stations may share a launcher and inherit the same environment.
        scope = f"{gateway.customer_id}/{gateway.gateway_id}"
        if os.environ.get("HUINENG_OPERATION_PRINT_SCOPE") != scope:
            return None
        try:
            key = key_bytes(os.environ.get("HUINENG_OPERATION_PRINT_KEY"))
        except ValueError:
            return None
        if key != gateway.key:
            return cls(key)

    def __init__(self, key):
        self.key = key
        self.lock = Lock()
        self.nonces = {}

    def _request(self, raw, gateway):
        try:
            data = decode(raw)
            if (data.keys() != {"customerId", "gatewayId", "purpose", "sentAt", "nonce", "after"}
                    or data["purpose"] != "operation-receipts" or data["customerId"] != gateway.customer_id
                    or data["gatewayId"] != gateway.gateway_id or type(data["sentAt"]) is not int
                    or not isinstance(data["nonce"], str) or not re.fullmatch("[0-9a-f]{32}", data["nonce"])
                    or data["after"] is not None and (type(data["after"]) is not int or not 0 <= data["after"] < 2**63)):
                raise ValueError
        except (ValueError, RecursionError, OverflowError):
            raise ReceiverError(400, "请核对打印请求、站点和网关。") from None
        with self.lock:
            now = now_ms()
            if abs(now - data["sentAt"]) > FRESH_MS:
                raise ReceiverError(400, "请核对打印终端与本站时钟。")
            self.nonces = {n: expiry for n, expiry in self.nonces.items() if expiry >= now}
            if data["nonce"] in self.nonces:
                raise ReceiverError(409, "打印请求已使用，请重新签名。")
            if len(self.nonces) >= 2048:
                raise ReceiverError(429, "打印请求过于频繁。")
            self.nonces[data["nonce"]] = data["sentAt"] + FRESH_MS
        return data

    @staticmethod
    def _page(server, after):
        points = sorted(_points(server))
        scope = f"""
            FROM customer_audit_event a JOIN station_control c ON c.request_id=a.target_id
            WHERE a.type='operation' AND a.action='switch.' || c.status
              AND c.status IN ('verified','mismatch','timeout','rejected') AND c.precondition=0
              AND c.stream=? AND c.point IN ({','.join('?' for _ in points)})
        """
        params = (server.monitoring.stream, *points)
        with server.monitoring.read() as db:
            db.row_factory = sqlite3.Row
            if after is None:
                latest = db.execute("SELECT a.id" + scope + " ORDER BY a.id DESC LIMIT 1", params).fetchone()
                return latest["id"] if latest else 0, []
            # Include the cursor itself to detect a restored or replaced database
            # without a second query racing against an operation's completion.
            rows = db.execute("""
                SELECT a.id, a.occurred_at, c.request_id, c.point, c.actor, c.reason,
                       c.expected, c.target, c.status, c.detail
            """ + scope + " AND a.id>=? ORDER BY a.id LIMIT 21", (*params, after)).fetchall()
            if after and not rows:
                raise ReceiverError(409, "操作记录序号回退，请核对本站数据库和打印进度。")
            return after, [r for r in rows if r["id"] > after][:20]

    def receive(self, handler, site):
        raw = GatewayReceiver.signed_request(handler, self.key, limit=1024)
        server = handler.server
        gateway = server.receiver.gateway
        request = self._request(raw, gateway)
        cursor, rows = self._page(server, request["after"])
        records = [_receipt(row, site, gateway.gateway_id) for row in rows]
        # The standard signed client also caps the encoded response at 16 KiB.
        while True:
            body = encode(dict(customerId=gateway.customer_id, gatewayId=gateway.gateway_id,
                               nonce=request["nonce"], sentAt=request["sentAt"],
                               next=records[-1]["seq"] if records else cursor, records=records))
            if len(body) <= MAX_BATCH_BYTES:
                return body, signature(self.key, raw, body)
            records.pop()


def _get(db, key):
    return db.execute("SELECT * FROM station_control WHERE request_id=?", (key,)).fetchone()


def _finish(db, row, status, detail, *, accepted=None, at=None, value=None):
    # Another request or the watchdog may have already settled this command.
    changed = db.execute("""
        UPDATE station_control SET status=?, detail=?, read_at=?, read_value=?,
          accepted=coalesce(?,accepted), deadline=coalesce(?,deadline)
        WHERE request_id=? AND status=?
    """, (status, detail, at, value, accepted, accepted + READBACK_MS if accepted else None,
          row["request_id"], row["status"])).rowcount
    result = _get(db, row["request_id"])
    if changed:
        _audit(db, result)
    return result


def _check_access(server, account, can_control):
    if not control_available(server):
        raise ControlError("本站未开放开关操作。", 404)
    if account is None:
        return can_control
    scope = account.get("siteScope", [])
    permissions = account.get("permissions", ())
    if (not account.get("enabled", True) or account.get("mustChangePassword")
            or "devices.view" not in permissions or (scope != "all" and CURRENT_SITE_ID not in scope)):
        raise ControlError("没有本站设备查看权限。", 403)
    return bool(can_control and not account.get("sso") and "devices.control" in permissions)


class StationControl:
    def __init__(self, server):
        self.server = server
        self.monitor = server.monitoring
        self.stream = self.monitor.stream
        with server.store.write() as db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS station_control (
                    request_id TEXT PRIMARY KEY, stream INTEGER NOT NULL, point TEXT NOT NULL,
                    expected INTEGER NOT NULL, target INTEGER NOT NULL, sample INTEGER NOT NULL,
                    owner TEXT NOT NULL, actor TEXT NOT NULL, reason TEXT NOT NULL,
                    requested INTEGER NOT NULL, deadline INTEGER NOT NULL,
                    status TEXT NOT NULL, detail TEXT NOT NULL, precondition INTEGER NOT NULL,
                    accepted INTEGER, read_at INTEGER, read_value INTEGER
                )
            """)
            db.execute("""CREATE UNIQUE INDEX IF NOT EXISTS station_control_pending
                          ON station_control(stream,point) WHERE status IN ('sending','awaiting')""")
            db.execute("""CREATE INDEX IF NOT EXISTS station_control_history
                          ON station_control(stream,point,requested DESC)""")

    def _frame(self, db):
        frame = self.monitor.latest_frame(db)
        if (frame and frame["mode"] == "simulation" and frame["customerId"] == self.server.instance_id
                and frame["gatewayId"] == self.server.receiver.gateway.gateway_id):
            return frame
        return None

    def _blocked(self, db, point, at):
        pending = db.execute("""
            SELECT 1 FROM station_control WHERE stream=? AND point=? AND status IN ('sending','awaiting')
        """, (self.stream, point)).fetchone()
        if pending:
            return "该开关已有操作等待应答或回读"
        # If the response was lost, even a live reading from before command
        # expiry cannot prove what happened. Require a later observation.
        last = db.execute("""
            SELECT deadline,status FROM station_control WHERE stream=? AND point=? AND precondition=0
            ORDER BY requested DESC,rowid DESC LIMIT 1
        """, (self.stream, point)).fetchone()
        if last and last["status"] == "timeout" and at <= last["deadline"]:
            return "上次操作未确认，请等待超时后的新读数"
        return None

    def snapshot(self, account, *, can_control):
        allowed = _check_access(self.server, account, can_control)
        self.process()
        points = []
        permitted = sorted(_points(self.server))
        with self.monitor.read() as db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN")
            frame = self._frame(db)
            now = now_ms()
            for point in permitted:
                at, value, issue = _reading(frame, point, now)
                points.append(dict(pointId=point, device=_device(point), value=value, sampleTime=at,
                                   blocked=issue or self._blocked(db, point, at)))
            slots = ",".join("?" for _ in permitted)
            records = [_record(row) for row in db.execute(f"""
                SELECT * FROM station_control WHERE stream=? AND point IN ({slots})
                ORDER BY requested DESC,rowid DESC LIMIT 100
            """, (self.stream, *permitted))]
        return dict(canControl=allowed, points=points, records=records)

    def _precondition(self, db, body, now):
        point, sample = body["pointId"], body["sampleTime"]
        at, value, issue = _reading(self._frame(db), point, now)
        if issue:
            return issue
        if not 0 <= now - sample < STALE_MS or sample > at:
            return "确认时的开关采样已过期或时间异常，请刷新后重新确认。"
        if value != body["expected"]:
            return "开关位置已变化，请刷新后重新确认。"
        return self._blocked(db, point, sample)

    def submit(self, body, account, *, can_control):
        if not _check_access(self.server, account, can_control):
            raise ControlError("需要本站开关操作权限。", 403)
        body = _validate(body, _points(self.server))
        key = body["requestId"]
        actor = account or dict(id="@demo", username="本站运维")
        self.process()
        with self.server.store.write() as db:
            db.row_factory = sqlite3.Row
            if account is None and CustomerAccounts.configured(db):
                raise ControlError("本站已启用账号，请登录后操作。", 403)
            previous = _get(db, key)
            if previous:
                record = _record(previous)
                if (previous["stream"] != self.stream or previous["owner"] != actor["id"]
                        or any(record[field] != body[field] for field in FIELDS)):
                    raise ControlError("操作编号已被使用，请重新确认。", 409)
                if previous["precondition"]:
                    raise ControlError(record["detail"], 409)
                return dict(record=record)
            now = now_ms()
            blocked = self._precondition(db, body, now)
            db.execute("""
                INSERT INTO station_control(request_id,stream,point,expected,target,sample,owner,actor,
                    reason,requested,deadline,status,detail,precondition) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """, (key, self.stream, body["pointId"], body["expected"], body["target"], body["sampleTime"],
                  actor["id"], actor["username"], body["reason"], now, now + ACK_MS,
                  "rejected" if blocked else "sending", blocked or "等待采集网关应答", int(bool(blocked))))
            row = _get(db, key)
            _audit(db, row)
        if blocked:
            raise ControlError(blocked, 409)

        # The intent is durable before the single network attempt. Do not hold
        # a SQLite write lock while the gateway may be posting another frame.
        command = {k: v for k, v in body.items() if k != "reason"}
        command["expiresAt"] = row["deadline"]
        try:
            reply = self.server.receiver.gateway.control(command)
        except GatewayUnavailable:
            reply = None
        with self.server.store.write() as db:
            db.row_factory = sqlite3.Row
            if not reply or now_ms() >= row["deadline"]:
                result = _finish(db, row, "timeout", "网关应答未确认，请核对最新位置，勿重复下发。")
            elif not reply["accepted"]:
                result = _finish(db, row, "rejected", reply["reason"])
            else:
                result = _finish(db, row, "awaiting", "网关已受理，等待新的开关读数。",
                                 accepted=reply["acceptedAt"])
            return dict(record=_record(result))

    def process(self):
        """Settle only from committed live frames, never from history or a transport ACK."""
        if not control_available(self.server):
            return 0
        with self.monitor.read() as db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN")
            pending = db.execute("""SELECT * FROM station_control WHERE stream=?
                                    AND status IN ('sending','awaiting')""", (self.stream,)).fetchall()
            if not pending:
                return 0
            frame = self._frame(db)
            received = db.execute("SELECT received_at FROM received_stream WHERE id=?", (self.stream,)).fetchone()[0]
        now = now_ms()
        decisions = []
        for row in pending:
            if row["status"] == "awaiting" and row["point"] in _points(self.server):
                at, value, issue = _reading(frame, row["point"], now)
                if (not issue and row["accepted"] < at and received is not None
                        and at <= received <= min(now, row["deadline"])):
                    matched = value == row["target"]
                    decisions.append((row, "verified" if matched else "mismatch",
                                      "新上报已确认目标位置。" if matched else "回读位置与目标不符。", at, value))
                    continue
            if now >= row["deadline"]:
                detail = ("网关应答未确认，请核对最新位置，勿重复下发。" if row["status"] == "sending"
                          else "网关已受理，未按时收到有效回读，请核对最新位置。")
                decisions.append((row, "timeout", detail, None, None))
        if decisions:
            with self.server.store.write() as db:
                db.row_factory = sqlite3.Row
                for row, state, detail, at, value in decisions:
                    _finish(db, row, state, detail, at=at, value=value)
        return len(decisions)
