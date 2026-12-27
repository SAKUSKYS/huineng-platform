"""Customer-local accounts, permissions and server-side sessions."""

from contextlib import closing
from datetime import date, datetime, timezone
from hashlib import pbkdf2_hmac, sha256
from hmac import compare_digest
import json
import re
from secrets import token_bytes, token_urlsafe
import sqlite3
from threading import BoundedSemaphore
from time import time
from uuid import uuid4


PERMISSIONS = (
    ("monitor.view", "查看运行总览和大屏", "运行监测"),
    ("devices.view", "查看设备和实时测点", "运行监测"),
    ("analysis.view", "查看历史和用能分析", "运行监测"),
    ("analysis.readings", "录入抄表与登记换表", "用能计量"),
    ("analysis.billing", "归档用能账单", "用能计量"),
    ("alarms.view", "查看告警", "告警处置"),
    ("alarms.manage", "确认告警和添加备注", "告警处置"),
    ("devices.control", "出线分合闸", "设备管理"),
    ("alarms.configure", "配置和停用站端值守规则", "告警处置"),
    ("workorders.view", "查看工单", "工单与巡检"),
    ("workorders.manage", "创建和处理工单", "工单与巡检"),
    ("inspections.view", "查看巡检计划和记录", "工单与巡检"),
    ("inspections.manage", "维护计划和提交巡检", "工单与巡检"),
    ("drawings.view", "查看一次图和示例图", "图形组态"),
    ("drawings.edit", "编辑画面和切换工况", "图形组态"),
    ("drawings.publish", "发布画面", "图形组态"),
    ("notifications.manage", "保存个人通知偏好", "通知"),
)
CAPABILITIES = {key for key, _, _ in PERMISSIONS}
READ_PERMISSIONS = {key for key in CAPABILITIES if key.endswith(".view")}
BUILTIN_GROUPS = {
    "customer-admin": ("客户管理员", sorted(CAPABILITIES)),
    "viewer": ("查看人员", sorted(READ_PERMISSIONS | {"notifications.manage"})),
    "operator": ("运维人员", sorted(CAPABILITIES - {"drawings.edit", "drawings.publish", "alarms.configure",
                                                "devices.control", "analysis.readings", "analysis.billing"})),
    "editor": ("组态人员", sorted(READ_PERMISSIONS | {"drawings.edit", "drawings.publish", "notifications.manage"})),
}
SESSION_COOKIE = "huineng_session_api"
LEGACY_SESSION_COOKIE = "huineng_session"
SESSION_SECONDS = 12 * 60 * 60
HASH_ITERATIONS = 600_000
DUMMY_SALT = token_bytes(16)
USER_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{2,39}\Z")
COOKIE_PATTERN = re.compile(r"[A-Za-z0-9_-]{43}\Z")
GROUP_PATTERN = re.compile(r"[a-z0-9-]{1,64}\Z")
CURRENT_SITE_ID = "@current-station"
SITE_CHOICES = ({"id": CURRENT_SITE_ID, "name": "当前采集站"},)


class AccountError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def label(value, field):
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > 48 or not value.isprintable():
        raise AccountError(f"{field}须为 1 至 48 个可显示字符。")
    return value.strip()


def username(value):
    if not isinstance(value, str) or not USER_PATTERN.fullmatch(value):
        raise AccountError("登录名须以英文字母或数字开头，共 3 至 40 位，可包含点、下划线和连字符。")
    return value


def validate_password(value):
    if not isinstance(value, str) or not 12 <= len(value) <= 128 or not value.strip() or not value.isprintable():
        raise AccountError("密码须为 12 至 128 个可显示字符。")


def password_hash(password, salt):
    return pbkdf2_hmac("sha256", password.encode("utf-8"), salt, HASH_ITERATIONS)


def session_digest(token):
    return sha256(token.encode("ascii")).hexdigest()


def permission_list(value):
    if not isinstance(value, list) or len(value) > len(CAPABILITIES) or any(
        not isinstance(item, str) or item not in CAPABILITIES for item in value
    ):
        raise AccountError("请选择有效的权限。")
    return sorted(set(value))


def group_id(value):
    if not isinstance(value, str) or not GROUP_PATTERN.fullmatch(value):
        raise AccountError("请选择有效的权限组。")
    return value


def account_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-f0-9]{32}", value):
        raise AccountError("请选择有效的账号。")
    return value


def organization_id(value, field, *, optional=False):
    if optional and value is None:
        return None
    if not isinstance(value, str) or not re.fullmatch(r"[a-f0-9]{32}", value):
        raise AccountError(f"请选择有效的{field}。")
    return value


def site_scope(value):
    if value == "all":
        return "all"
    if isinstance(value, list) and value in ([], [CURRENT_SITE_ID]):
        return value
    raise AccountError("请选择本站点或全部站点，也可设为无站点权限。")


def stored_site_scope(row):
    if row["administrator"]:
        return "all"
    try:
        return site_scope(json.loads(row["site_scope"]))
    except (TypeError, ValueError, AccountError):
        return []


def effective_permissions(row):
    if row["administrator"]:
        return sorted(CAPABILITIES)
    capabilities = (set(json.loads(row["group_permissions"])) | set(json.loads(row["grants"]))) - set(json.loads(row["denials"]))
    for capability in tuple(capabilities - READ_PERMISSIONS):
        resource = capability.split(".")[0]
        dependency = f"{resource}.view"
        if dependency in READ_PERMISSIONS and dependency not in capabilities:
            capabilities.remove(capability)
    return sorted(capabilities)


def public_account(row):
    return {
        "id": row["id"], "username": row["username"], "name": row["name"], "enabled": bool(row["enabled"]),
        "administrator": bool(row["administrator"]), "mustChangePassword": bool(row["must_change"]),
        "groupId": row["group_id"], "grants": json.loads(row["grants"]), "denials": json.loads(row["denials"]),
        "permissions": effective_permissions(row),
        "departmentId": row["department_id"], "positionId": row["position_id"], "siteScope": stored_site_scope(row),
    }


def public_group(row):
    return {
        "id": row["id"], "name": row["name"], "builtin": bool(row["builtin"]),
        "permissions": json.loads(row["permissions"]), "memberCount": row["member_count"],
    }


class CustomerAccounts:
    def __init__(self, documents):
        self.documents = documents
        self.hash_capacity = BoundedSemaphore(4)
        with documents.write() as db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS customer_permission_group (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    builtin INTEGER NOT NULL DEFAULT 0,
                    permissions TEXT NOT NULL
                )
            """)
            db.executemany("""
                INSERT OR IGNORE INTO customer_permission_group(id, name, builtin, permissions) VALUES (?, ?, 1, ?)
            """, [(identifier, name, json.dumps(permissions)) for identifier, (name, permissions) in BUILTIN_GROUPS.items()])
            # Existing administrators already receive all capabilities from effective_permissions.
            # Keep the built-in label in sync without expanding any operational or custom group.
            admin_permissions = json.dumps(BUILTIN_GROUPS["customer-admin"][1])
            db.execute("""UPDATE customer_permission_group SET permissions=?
                          WHERE id='customer-admin' AND builtin=1 AND permissions<>?""",
                       (admin_permissions, admin_permissions))
            db.execute("""
                CREATE TABLE IF NOT EXISTS customer_department (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    parent_id TEXT REFERENCES customer_department(id) ON DELETE RESTRICT
                )
            """)
            db.execute("""
                CREATE UNIQUE INDEX IF NOT EXISTS customer_department_sibling_name
                ON customer_department(COALESCE(parent_id, ''), name COLLATE NOCASE)
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS customer_position (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL COLLATE NOCASE,
                    department_id TEXT NOT NULL REFERENCES customer_department(id) ON DELETE RESTRICT,
                    UNIQUE(department_id, name)
                )
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS customer_account (
                    id TEXT PRIMARY KEY,
                    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    name TEXT NOT NULL,
                    salt BLOB NOT NULL,
                    password_hash BLOB NOT NULL,
                    group_id TEXT NOT NULL REFERENCES customer_permission_group(id) ON DELETE RESTRICT,
                    grants TEXT NOT NULL DEFAULT '[]',
                    denials TEXT NOT NULL DEFAULT '[]',
                    enabled INTEGER NOT NULL DEFAULT 1,
                    administrator INTEGER NOT NULL DEFAULT 0,
                    must_change INTEGER NOT NULL DEFAULT 1
                )
            """)
            columns = {row[1] for row in db.execute("PRAGMA table_info(customer_account)")}
            for name, definition in (
                ("department_id", "TEXT REFERENCES customer_department(id) ON DELETE RESTRICT"),
                ("position_id", "TEXT REFERENCES customer_position(id) ON DELETE RESTRICT"),
                ("site_scope", """TEXT NOT NULL DEFAULT '"all"'"""),
            ):
                if name not in columns:
                    db.execute(f"ALTER TABLE customer_account ADD COLUMN {name} {definition}")
            db.execute("CREATE INDEX IF NOT EXISTS customer_account_department ON customer_account(department_id)")
            db.execute("CREATE INDEX IF NOT EXISTS customer_account_position ON customer_account(position_id)")
            db.execute("""
                CREATE UNIQUE INDEX IF NOT EXISTS customer_primary_admin ON customer_account(administrator)
                 WHERE administrator = 1
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS customer_session (
                    token_hash TEXT PRIMARY KEY,
                    account_id TEXT NOT NULL REFERENCES customer_account(id) ON DELETE CASCADE,
                    csrf_token TEXT NOT NULL,
                    expires INTEGER NOT NULL
                )
            """)
            # Existing logins remain valid. Their original Android version and login time are unknown.
            columns = {row[1] for row in db.execute("PRAGMA table_info(customer_session)")}
            for name, definition in (("session_id", "TEXT"), ("client", "TEXT NOT NULL DEFAULT 'unknown'"),
                                     ("app_version", "TEXT"), ("created_at", "INTEGER"), ("last_seen", "INTEGER")):
                if name not in columns:
                    db.execute(f"ALTER TABLE customer_session ADD COLUMN {name} {definition}")
            for (key,) in db.execute("SELECT token_hash FROM customer_session WHERE session_id IS NULL").fetchall():
                db.execute("UPDATE customer_session SET session_id=? WHERE token_hash=?", (uuid4().hex, key))
            db.execute("CREATE UNIQUE INDEX IF NOT EXISTS customer_session_id ON customer_session(session_id)")
            db.execute("CREATE INDEX IF NOT EXISTS customer_session_account ON customer_session(account_id)")
            db.execute("""
                CREATE TABLE IF NOT EXISTS customer_auth_attempt (
                    key TEXT PRIMARY KEY,
                    window INTEGER NOT NULL,
                    attempts INTEGER NOT NULL
                )
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS customer_audit_event (
                    id INTEGER PRIMARY KEY,
                    type TEXT NOT NULL,
                    action TEXT NOT NULL,
                    result TEXT NOT NULL,
                    occurred_at TEXT NOT NULL,
                    actor_id TEXT,
                    actor_username TEXT,
                    target_id TEXT,
                    target_label TEXT,
                    detail TEXT NOT NULL
                )
            """)
            db.execute("CREATE INDEX IF NOT EXISTS customer_audit_event_type ON customer_audit_event(type, id)")

    @staticmethod
    def audit(db, event_type, action, actor=None, *, result="success", target_id=None, target_label=None, detail=""):
        db.execute("""
            INSERT INTO customer_audit_event(type, action, result, occurred_at, actor_id, actor_username,
                                             target_id, target_label, detail)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (event_type, action, result, datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
              actor["id"] if actor else None, actor["username"] if actor else None, target_id, target_label, detail))

    @staticmethod
    def configured(db):
        return db.execute("SELECT 1 FROM customer_account WHERE administrator = 1").fetchone() is not None

    def has_administrator(self):
        with closing(sqlite3.connect(self.documents.path, timeout=5)) as db:
            return self.configured(db)

    @staticmethod
    def query_account(db, query, parameter):
        db.row_factory = sqlite3.Row
        return db.execute(f"""
            SELECT account.*, groups.permissions AS group_permissions FROM customer_account account
              JOIN customer_permission_group groups ON groups.id = account.group_id
             WHERE {query}
        """, (parameter,)).fetchone()

    def read_session(self, token):
        if not isinstance(token, str) or not COOKIE_PATTERN.fullmatch(token):
            return None
        with closing(sqlite3.connect(self.documents.path, timeout=5)) as db:
            db.row_factory = sqlite3.Row
            digest, now = session_digest(token), int(time())
            row = db.execute("""
                SELECT account.*, groups.permissions AS group_permissions, session.csrf_token, session.last_seen
                  FROM customer_session session
                  JOIN customer_account account ON account.id = session.account_id
                  JOIN customer_permission_group groups ON groups.id = account.group_id
                 WHERE session.token_hash = ? AND account.enabled = 1 AND session.expires > ?
            """, (digest, now)).fetchone()
            # Polling a dashboard should not generate a write on every request or extend the session.
            if row and (row["last_seen"] is None or row["last_seen"] <= now - 60):
                with db:
                    db.execute("""UPDATE customer_session SET last_seen=? WHERE token_hash=?
                                  AND (last_seen IS NULL OR last_seen <= ?)""", (now, digest, now - 60))
            return (public_account(row), row["csrf_token"]) if row else None

    @staticmethod
    def make_session(db, account, client):
        session_token = token_urlsafe(32)
        csrf_token = token_urlsafe(32)
        now = int(time())
        db.execute("DELETE FROM customer_session WHERE expires <= ?", (now,))
        db.execute("""
            INSERT INTO customer_session(token_hash, account_id, csrf_token, expires, session_id, client,
                                         app_version, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (session_digest(session_token), account["id"], csrf_token, now + SESSION_SECONDS,
              uuid4().hex, *client, now, now))
        return session_token, public_account(account), csrf_token

    def devices(self, token, actor, change=None):
        """List local sessions or revoke only other logins of this account."""
        if change is not None and not (
                (set(change) == {"others"} and change["others"] is True)
                or (set(change) == {"id"} and isinstance(change["id"], str)
                    and re.fullmatch(r"[a-f0-9]{32}", change["id"]))):
            raise AccountError("请选择需要退出的登录。")
        digest = session_digest(token)
        who = actor["id"]
        # Serialize authorization, deletion, and the audit entry with password changes.
        with (self.documents.write() if change is not None
              else closing(sqlite3.connect(self.documents.path, timeout=5))) as db:
            db.row_factory = sqlite3.Row
            now = int(time())
            rows = db.execute("""
                SELECT session_id, client, app_version, created_at, last_seen, expires, token_hash = ? AS current
                  FROM customer_session WHERE account_id = ? AND expires > ?
                 ORDER BY current DESC, last_seen DESC, created_at DESC, session_id
            """, (digest, who, now)).fetchall()
            if not rows or not rows[0]["current"]:
                raise AccountError("登录已失效，请重新登录。", 401)
            result = {"serverTime": now * 1000}
            if change is not None:
                target = change.get("id")
                if target == rows[0]["session_id"]:
                    raise AccountError("请通过退出登录结束当前会话。")
                removed = db.execute("""
                    DELETE FROM customer_session WHERE account_id = ? AND token_hash <> ? AND expires > ?
                       AND (? IS NULL OR session_id = ?)
                """, (who, digest, now, target, target)).rowcount
                if target and not removed:
                    raise AccountError("该登录已失效，请刷新。", 404)
                if removed:
                    self.audit(db, "operation", "session.revoke" if target else "session.revoke-others", actor,
                               detail=f"已退出其他登录 {removed} 个")
                rows = [r for r in rows if r["current"] or (target and r["session_id"] != target)]
                result["revoked"] = removed
            result["sessions"] = [
                dict(id=r["session_id"], client=r["client"], version=r["app_version"],
                     createdAt=r["created_at"] * 1000 if r["created_at"] else None,
                     lastSeenAt=r["last_seen"] * 1000 if r["last_seen"] else None,
                     expiresAt=r["expires"] * 1000, current=bool(r["current"])) for r in rows
            ]
            return result

    def password_hash(self, password, salt):
        if not self.hash_capacity.acquire(blocking=False):
            raise AccountError("登录服务繁忙，请稍后重试。", 429)
        try:
            return password_hash(password, salt)
        finally:
            self.hash_capacity.release()

    def new_credential(self, password):
        validate_password(password)
        salt = token_bytes(16)
        return salt, self.password_hash(password, salt)

    def setup(self, body, *, client=("unknown", None)):
        login = username(body.get("username"))
        name = label(body.get("name"), "姓名")
        if self.has_administrator():
            raise AccountError("客户管理员已初始化。", 409)
        salt, hashed = self.new_credential(body.get("password"))
        identifier = uuid4().hex
        with self.documents.write() as db:
            if self.configured(db):
                raise AccountError("客户管理员已初始化。", 409)
            db.execute("""
                INSERT INTO customer_account(id, username, name, salt, password_hash, group_id, administrator, must_change)
                VALUES (?, ?, ?, ?, ?, 'customer-admin', 1, 0)
            """, (identifier, login, name, salt, hashed))
            account = self.query_account(db, "account.id = ?", identifier)
            self.audit(db, "operation", "account.setup", account, target_id=identifier, target_label=login)
            return self.make_session(db, account, client)

    def throttle(self, identity, network, purpose):
        now = int(time())
        keys = [(f"{purpose}:user:{identity}", 8, 300), (f"{purpose}:network:{network}", 40, 60)]
        with self.documents.write() as db:
            db.execute("DELETE FROM customer_auth_attempt WHERE window < ?", (now - 300,))
            counters = []
            for key, limit, duration in keys:
                row = db.execute("SELECT window, attempts FROM customer_auth_attempt WHERE key = ?", (key,)).fetchone()
                start, count = row if row and row[0] > now - duration else (now, 0)
                if count >= limit:
                    raise AccountError("尝试次数过多，请稍后再试。", 429)
                counters.append((key, start, count + 1))
            db.executemany("""
                INSERT INTO customer_auth_attempt(key, window, attempts) VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET window = excluded.window, attempts = excluded.attempts
            """, counters)

    def login(self, body, network, previous_token, *, client=("unknown", None)):
        login = body.get("username")
        password = body.get("password")
        login_valid = isinstance(login, str) and bool(USER_PATTERN.fullmatch(login))
        password_valid = isinstance(password, str) and 0 < len(password) <= 128
        identity = login.lower() if login_valid else "<invalid>"
        account = None
        try:
            self.throttle(identity, network, "login")
            with closing(sqlite3.connect(self.documents.path, timeout=5)) as db:
                account = self.query_account(db, "account.username = ?", login) if login_valid else None
            computed = self.password_hash(password if password_valid else "", account["salt"] if account else DUMMY_SALT)
            verified = compare_digest(computed, account["password_hash"] if account else bytes(32))
            if not account or not account["enabled"] or not password_valid or not verified:
                raise AccountError("登录名或密码不正确。", 401)
            with self.documents.write() as db:
                current = self.query_account(db, "account.id = ?", account["id"])
                if not current or not current["enabled"] or not compare_digest(computed, current["password_hash"]):
                    raise AccountError("登录名或密码不正确。", 401)
                db.execute("DELETE FROM customer_auth_attempt WHERE key = ?", (f"login:user:{identity}",))
                if previous_token and COOKIE_PATTERN.fullmatch(previous_token):
                    db.execute("DELETE FROM customer_session WHERE token_hash = ?", (session_digest(previous_token),))
                self.audit(db, "login", "login", current)
                return self.make_session(db, current, client)
        except AccountError as error:
            if error.status == 401:
                with self.documents.write() as db:
                    self.audit(db, "login", "login", account, result="failure", detail="凭证不匹配或账号不可用。")
            raise

    def logout(self, token, actor):
        with self.documents.write() as db:
            removed = db.execute("DELETE FROM customer_session WHERE token_hash = ?", (session_digest(token),))
            if removed.rowcount:
                self.audit(db, "login", "logout", actor)

    def change_password(self, account_id_value, token, body, network, *, client=("unknown", None)):
        old = body.get("currentPassword")
        new = body.get("newPassword")
        validate_password(new)
        self.throttle(account_id_value, network, "password")
        with closing(sqlite3.connect(self.documents.path, timeout=5)) as db:
            account = self.query_account(db, "account.id = ?", account_id_value)
        if not account or not isinstance(old, str) or not 0 < len(old) <= 128 or not compare_digest(
            self.password_hash(old, account["salt"]), account["password_hash"]
        ):
            raise AccountError("原密码不正确。")
        if old == new:
            raise AccountError("新密码须与原密码不同。")
        salt, hashed = self.new_credential(new)
        with self.documents.write() as db:
            active = db.execute("""
                SELECT 1 FROM customer_session WHERE token_hash = ? AND account_id = ? AND expires > ?
            """, (session_digest(token), account_id_value, int(time()))).fetchone()
            current = self.query_account(db, "account.id = ?", account_id_value)
            if not active or not current["enabled"] or not compare_digest(current["password_hash"], account["password_hash"]):
                raise AccountError("会话已失效，请重新登录。", 401)
            db.execute("""
                UPDATE customer_account SET salt = ?, password_hash = ?, must_change = 0 WHERE id = ?
            """, (salt, hashed, account_id_value))
            db.execute("DELETE FROM customer_session WHERE account_id = ?", (account_id_value,))
            db.execute("DELETE FROM customer_auth_attempt WHERE key = ?", (f"password:user:{account_id_value}",))
            self.audit(db, "operation", "account.change-password", current, target_id=account_id_value,
                       target_label=current["username"])
            return self.make_session(db, self.query_account(db, "account.id = ?", account_id_value), client)

    def accounts(self):
        with closing(sqlite3.connect(self.documents.path, timeout=5)) as db:
            db.row_factory = sqlite3.Row
            rows = db.execute("""
                SELECT account.*, groups.permissions AS group_permissions FROM customer_account account
                  JOIN customer_permission_group groups ON groups.id = account.group_id
                 ORDER BY account.administrator DESC, account.username COLLATE NOCASE
            """)
            return {"accounts": [public_account(row) for row in rows]}

    @staticmethod
    def account_choices(body):
        login = username(body.get("username"))
        name = label(body.get("name"), "姓名")
        group = group_id(body.get("groupId"))
        grants, denials = permission_list(body.get("grants", [])), permission_list(body.get("denials", []))
        if set(grants) & set(denials):
            raise AccountError("同一权限无法同时设为增加和移除。")
        if group == "customer-admin":
            raise AccountError("客户管理员权限组仅用于首次认领的管理账号。", 403)
        return login, name, group, json.dumps(grants), json.dumps(denials)

    @staticmethod
    def require_group(db, identifier):
        if not db.execute("SELECT 1 FROM customer_permission_group WHERE id = ?", (identifier,)).fetchone():
            raise AccountError("找不到权限组。", 404)

    @staticmethod
    def require_mutable_account(row):
        if row is None:
            raise AccountError("找不到账号。", 404)
        if row["administrator"]:
            raise AccountError("客户管理员账号仅支持自行修改密码。", 409)

    @staticmethod
    def account_scope(db, body, current):
        department = organization_id(body.get("departmentId", current["department_id"] if current else None),
                                     "部门", optional=True)
        position = organization_id(body.get("positionId", current["position_id"] if current else None),
                                   "岗位", optional=True)
        if department and not db.execute("SELECT 1 FROM customer_department WHERE id = ?", (department,)).fetchone():
            raise AccountError("找不到该部门。", 404)
        if position:
            row = db.execute("SELECT department_id FROM customer_position WHERE id = ?", (position,)).fetchone()
            if not row:
                raise AccountError("找不到该岗位。", 404)
            if row[0] != department:
                raise AccountError("岗位须归属于账号选择的部门。")
        sites = site_scope(body["siteScope"]) if "siteScope" in body else stored_site_scope(current) if current else "all"
        return department, position, json.dumps(sites)

    @staticmethod
    def scope_label(scope):
        if scope == "all":
            return "全部站点"
        return "指定当前采集站" if scope else "无站点权限"

    def save_account(self, body, *, create, actor):
        values = self.account_choices(body)
        if create:
            identifier = uuid4().hex
            salt, hashed = self.new_credential(body.get("password"))
        else:
            identifier = account_id(body.get("id"))
            if type(body.get("enabled")) is not bool:
                raise AccountError("账号状态须为启用或停用。")
        with self.documents.write() as db:
            self.require_group(db, values[2])
            current = None if create else self.query_account(db, "account.id = ?", identifier)
            if not create:
                self.require_mutable_account(current)
            department, position, scope = self.account_scope(db, body, current)
            try:
                if create:
                    db.execute("""
                        INSERT INTO customer_account(id, username, name, group_id, grants, denials, salt, password_hash,
                                                     department_id, position_id, site_scope)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """, (identifier, *values, salt, hashed, department, position, scope))
                else:
                    db.execute("""
                        UPDATE customer_account SET username = ?, name = ?, group_id = ?, grants = ?, denials = ?,
                               enabled = ?, department_id = ?, position_id = ?, site_scope = ? WHERE id = ?
                    """, (*values, body["enabled"], department, position, scope, identifier))
                    if not body["enabled"]:
                        db.execute("DELETE FROM customer_session WHERE account_id = ?", (identifier,))
            except sqlite3.IntegrityError:
                raise AccountError("该登录名已被使用。", 409) from None
            updated = self.query_account(db, "account.id = ?", identifier)
            fields = (
                ("username", "登录名"), ("name", "姓名"), ("enabled", "启用状态"), ("group_id", "权限组"),
                ("department_id", "部门"), ("position_id", "岗位"), ("grants", "追加权限"), ("denials", "移除权限"),
            )
            if create:
                detail = f"站点范围：{self.scope_label(stored_site_scope(updated))}。"
            else:
                changed = [title for column, title in fields if current[column] != updated[column]]
                detail = ("变更字段：" + "、".join(changed) + "。") if changed else ""
                for column, title, table in (
                    ("group_id", "权限组", "customer_permission_group"),
                    ("department_id", "部门", "customer_department"),
                    ("position_id", "岗位", "customer_position"),
                ):
                    if current[column] != updated[column]:
                        records = dict(db.execute(f"SELECT id, name FROM {table} WHERE id IN (?, ?)",
                                                  (current[column], updated[column])))
                        detail += f"{title}：{records.get(current[column], '无')} → {records.get(updated[column], '无')}。"
                before_sites, after_sites = stored_site_scope(current), stored_site_scope(updated)
                if before_sites != after_sites:
                    detail += f"站点范围：{self.scope_label(before_sites)} → {self.scope_label(after_sites)}。"
            if detail:
                self.audit(db, "operation", "account.create" if create else "account.update", actor,
                           target_id=identifier, target_label=updated["username"], detail=detail)
            return public_account(updated)

    def reset_password(self, body, actor):
        identifier = account_id(body.get("id"))
        salt, hashed = self.new_credential(body.get("password"))
        with self.documents.write() as db:
            current = self.query_account(db, "account.id = ?", identifier)
            self.require_mutable_account(current)
            db.execute("""
                UPDATE customer_account SET salt = ?, password_hash = ?, must_change = 1 WHERE id = ?
            """, (salt, hashed, identifier))
            db.execute("DELETE FROM customer_session WHERE account_id = ?", (identifier,))
            self.audit(db, "operation", "account.reset-password", actor, target_id=identifier,
                       target_label=current["username"])
            return public_account(self.query_account(db, "account.id = ?", identifier))

    @staticmethod
    def group_query(db, identifier=None):
        db.row_factory = sqlite3.Row
        return db.execute("""
            SELECT groups.*, count(account.id) AS member_count FROM customer_permission_group groups
              LEFT JOIN customer_account account ON account.group_id = groups.id
             WHERE (? IS NULL OR groups.id = ?) GROUP BY groups.id
             ORDER BY groups.builtin DESC, groups.name COLLATE NOCASE
        """, (identifier, identifier))

    def groups(self):
        with closing(sqlite3.connect(self.documents.path, timeout=5)) as db:
            return {
                "groups": [public_group(row) for row in self.group_query(db)],
                "permissions": [{"id": key, "label": name, "category": category} for key, name, category in PERMISSIONS],
            }

    def save_group(self, body, *, create, actor):
        name = label(body.get("name"), "权限组名称")
        permissions = permission_list(body.get("permissions"))
        identifier = uuid4().hex if create else group_id(body.get("id"))
        with self.documents.write() as db:
            previous = None
            if not create:
                previous = self.group_query(db, identifier).fetchone()
                self.check_group(previous)
            try:
                if create:
                    db.execute("INSERT INTO customer_permission_group(id, name, permissions) VALUES (?, ?, ?)",
                               (identifier, name, json.dumps(permissions)))
                else:
                    db.execute("UPDATE customer_permission_group SET name = ?, permissions = ? WHERE id = ?",
                               (name, json.dumps(permissions), identifier))
            except sqlite3.IntegrityError:
                raise AccountError("该权限组名称已被使用。", 409) from None
            if create or previous["name"] != name or json.loads(previous["permissions"]) != permissions:
                self.audit(db, "operation", "permission-group.create" if create else "permission-group.update", actor,
                           target_id=identifier, target_label=name, detail="权限：" + ("、".join(permissions) or "无") + "。")
            return public_group(self.group_query(db, identifier).fetchone())

    @staticmethod
    def check_group(row):
        if not row:
            raise AccountError("找不到权限组。", 404)
        if row["builtin"]:
            raise AccountError("内置权限组无法修改或删除。", 409)

    def delete_group(self, identifier, actor):
        identifier = group_id(identifier)
        with self.documents.write() as db:
            row = self.group_query(db, identifier).fetchone()
            self.check_group(row)
            if row["member_count"]:
                raise AccountError("仍有账号使用该权限组。", 409)
            db.execute("DELETE FROM customer_permission_group WHERE id = ?", (identifier,))
            self.audit(db, "operation", "permission-group.delete", actor, target_id=identifier, target_label=row["name"])
        return {"ok": True}

    def organization(self):
        with closing(sqlite3.connect(self.documents.path, timeout=5)) as db:
            db.execute("BEGIN")
            departments = db.execute("SELECT id, name, parent_id FROM customer_department ORDER BY name COLLATE NOCASE, id")
            positions = db.execute("SELECT id, name, department_id FROM customer_position ORDER BY name COLLATE NOCASE, id")
            return {
                "departments": [{"id": identifier, "name": name, "parentId": parent} for identifier, name, parent in departments],
                "positions": [{"id": identifier, "name": name, "departmentId": department}
                              for identifier, name, department in positions],
                "sites": list(SITE_CHOICES),
            }

    def save_department(self, body, *, create, actor):
        name = label(body.get("name"), "部门名称")
        identifier = uuid4().hex if create else organization_id(body.get("id"), "部门")
        parent = organization_id(body.get("parentId"), "上级部门", optional=True)
        with self.documents.write() as db:
            previous = db.execute("SELECT name, parent_id FROM customer_department WHERE id = ?", (identifier,)).fetchone()
            if not create and not previous:
                raise AccountError("找不到该部门。", 404)
            parent_name = "无"
            if parent:
                ancestors = list(db.execute("""
                    WITH RECURSIVE ancestor(id, name, parent_id) AS (
                        SELECT id, name, parent_id FROM customer_department WHERE id = ?
                        UNION
                        SELECT d.id, d.name, d.parent_id FROM customer_department d
                        JOIN ancestor a ON d.id = a.parent_id
                    )
                    SELECT id, name FROM ancestor
                """, (parent,)))
                if not ancestors:
                    raise AccountError("找不到该上级部门。", 404)
                if any(ancestor == identifier for ancestor, _ in ancestors):
                    raise AccountError("无法将部门移到自身或下级部门。", 409)
                parent_name = next(value for ancestor, value in ancestors if ancestor == parent)
            try:
                if create:
                    db.execute("INSERT INTO customer_department(id, name, parent_id) VALUES (?, ?, ?)", (identifier, name, parent))
                else:
                    db.execute("UPDATE customer_department SET name = ?, parent_id = ? WHERE id = ?", (name, parent, identifier))
            except sqlite3.IntegrityError:
                raise AccountError("同一上级下已存在同名部门。", 409) from None
            if create or previous != (name, parent):
                self.audit(db, "operation", "department.create" if create else "department.update", actor,
                           target_id=identifier, target_label=name, detail=f"上级部门：{parent_name}。")
        return {"id": identifier, "name": name, "parentId": parent}

    def save_position(self, body, *, create, actor):
        name = label(body.get("name"), "岗位名称")
        identifier = uuid4().hex if create else organization_id(body.get("id"), "岗位")
        department = organization_id(body.get("departmentId"), "所属部门")
        with self.documents.write() as db:
            parent = db.execute("SELECT name FROM customer_department WHERE id = ?", (department,)).fetchone()
            if not parent:
                raise AccountError("找不到该所属部门。", 404)
            previous = db.execute("SELECT name, department_id FROM customer_position WHERE id = ?", (identifier,)).fetchone()
            if not create and not previous:
                raise AccountError("找不到该岗位。", 404)
            if previous and previous[1] != department and db.execute(
                "SELECT 1 FROM customer_account WHERE position_id = ?", (identifier,)
            ).fetchone():
                raise AccountError("岗位仍有关联账号，请解除关联后再调整所属部门。", 409)
            try:
                if create:
                    db.execute("INSERT INTO customer_position(id, name, department_id) VALUES (?, ?, ?)", (identifier, name, department))
                else:
                    db.execute("UPDATE customer_position SET name = ?, department_id = ? WHERE id = ?", (name, department, identifier))
            except sqlite3.IntegrityError:
                raise AccountError("该部门已存在同名岗位。", 409) from None
            if create or previous != (name, department):
                self.audit(db, "operation", "position.create" if create else "position.update", actor,
                           target_id=identifier, target_label=name, detail=f"所属部门：{parent[0]}。")
        return {"id": identifier, "name": name, "departmentId": department}

    def delete_organization_item(self, kind, value, actor):
        table, title, conflict = {
            "department": ("customer_department", "部门", "该部门仍包含下级部门、岗位或关联账号。"),
            "position": ("customer_position", "岗位", "该岗位仍有关联账号。"),
        }[kind]
        identifier = organization_id(value, title)
        with self.documents.write() as db:
            row = db.execute(f"SELECT name FROM {table} WHERE id = ?", (identifier,)).fetchone()
            if not row:
                raise AccountError(f"找不到该{title}。", 404)
            try:
                db.execute(f"DELETE FROM {table} WHERE id = ?", (identifier,))
            except sqlite3.IntegrityError:
                raise AccountError(conflict, 409) from None
            self.audit(db, "operation", f"{kind}.delete", actor, target_id=identifier, target_label=row[0])
        return {"ok": True}

    def audit_events(self, params):
        def one(key, default=""):
            values = params.get(key, [default])
            if len(values) != 1:
                raise AccountError("同一审计筛选条件只能填写一次。")
            return values[0].strip()

        event_type = one("type")
        result = one("result")
        action = one("action")
        query = one("q")
        first, last = one("from"), one("to")
        offsets = params.get("utcOffsetMinutes", ["0"])
        if len(offsets) != 1 or not re.fullmatch(r"[+-]?(?:0|[1-9][0-9]{0,2})", offsets[0]) or abs(int(offsets[0])) > 14 * 60:
            raise AccountError("UTC 偏移须为 -840 至 840 的整数分钟。")
        offset = int(offsets[0])
        try:
            if any(value and date.fromisoformat(value).isoformat() != value for value in (first, last)):
                raise ValueError
        except ValueError:
            raise AccountError("审计筛选日期须使用 YYYY-MM-DD 格式。") from None
        if first and last and first > last:
            raise AccountError("起始日期不能晚于结束日期。")
        if event_type not in ("", "login", "operation") or result not in ("", "success", "failure"):
            raise AccountError("请选择有效的审计类型和结果。")
        if len(query) > 100 or len(action) > 64:
            raise AccountError("审计筛选内容过长。")
        limit_value, before_value = one("limit", "50"), one("before")
        if not re.fullmatch(r"[1-9][0-9]{0,2}", limit_value) or int(limit_value) > 100:
            raise AccountError("每页查询数量须为 1 至 100。")
        if before_value and (not re.fullmatch(r"[1-9][0-9]{0,18}", before_value) or int(before_value) >= 2**63):
            raise AccountError("审计分页位置无效。")
        clauses, values = [], []
        for clause, value in (
            ("type = ?", event_type), ("result = ?", result), ("action = ?", action),
            ("id < ?", int(before_value) if before_value else None),
        ):
            if value:
                clauses.append(clause)
                values.append(value)
        for boundary, operator, utc_column in (
            (first, ">=", "occurred_at"), (last, "<=", "substr(occurred_at, 1, 10)"),
        ):
            if not boundary:
                continue
            if offset:
                clauses.append(f"date(occurred_at, ?) {operator} ?")
                values.extend((f"{offset} minutes", boundary))
            else:
                clauses.append(f"{utc_column} {operator} ?")
                values.append(boundary)
        if query:
            clauses.append("""instr(lower(COALESCE(actor_username, '') || ' ' || COALESCE(target_label, '') || ' ' || action || ' ' || detail),
                                    lower(?)) > 0""")
            values.append(query)
        predicate = " WHERE " + " AND ".join(clauses) if clauses else ""
        limit = int(limit_value)
        with closing(sqlite3.connect(self.documents.path, timeout=5)) as db:
            db.row_factory = sqlite3.Row
            rows = db.execute("SELECT * FROM customer_audit_event" + predicate + " ORDER BY id DESC LIMIT ?",
                              (*values, limit + 1)).fetchall()
        events = [{
            "id": row["id"], "type": row["type"], "action": row["action"], "result": row["result"],
            "occurredAt": row["occurred_at"], "actorId": row["actor_id"], "actorUsername": row["actor_username"],
            "targetId": row["target_id"], "targetLabel": row["target_label"], "detail": row["detail"],
        } for row in rows[:limit]]
        return {"events": events, "nextCursor": events[-1]["id"] if len(rows) > limit else None}
