"""Instance-bound authorization cache and short-lived, read-only SSO sessions."""

from dataclasses import asdict, dataclass
from http.client import HTTPException
import json
from secrets import token_urlsafe
import sqlite3
from threading import Event, Lock, Thread
from time import time

from customer_accounts import AccountError, CAPABILITIES, COOKIE_PATTERN, CustomerAccounts, READ_PERMISSIONS, session_digest
from service_health import local_response


MODULES = {key.partition(".")[0] for key in CAPABILITIES}
TRANSPORT_ERRORS = (OSError, HTTPException, ValueError, RecursionError)


@dataclass(frozen=True)
class Policy:
    instanceId: str
    tenantId: str
    version: int
    managed: bool
    enabled: bool
    expiresAt: int | None
    modules: list[str]

    @classmethod
    def read(cls, data, instance, tenant):
        if not isinstance(data, dict) or not cls.__annotations__.keys() <= data.keys():
            raise ValueError("授权信息不完整。")
        p = cls(**{key: data[key] for key in cls.__annotations__})
        if (p.instanceId != instance or p.tenantId != tenant or not isinstance(tenant, str) or not tenant
                or type(p.version) is not int or not 0 <= p.version < 2**53
                or type(p.managed) is not bool or type(p.enabled) is not bool
                or (p.expiresAt is not None and (type(p.expiresAt) is not int or not 0 < p.expiresAt <= 253402300799))
                or not isinstance(p.modules, list) or not all(isinstance(m, str) and m in MODULES for m in p.modules)
                or "monitor" not in p.modules
                or (not p.managed and (p.expiresAt is not None or set(p.modules) != MODULES))):
            raise ValueError("本站授权信息无效。")
        return p

    @property
    def restricted(self):
        return self.managed or not self.active

    @property
    def active(self):
        return self.enabled and (self.expiresAt is None or self.expiresAt > time())

    def limit(self, account):
        permissions = [p for p in account["permissions"] if self.active and p.partition(".")[0] in self.modules]
        return {**account, "permissions": permissions}


def sso_user(data):
    user = data.get("user")
    if not isinstance(user, dict) or not all(isinstance(user.get(field), str) and 0 < len(user[field]) <= 128
                                             for field in ("id", "username", "displayName")):
        return None
    return dict(id="sso:" + user["id"], username=user["username"], name=user["displayName"], sso=True,
                administrator=False, mustChangePassword=False, siteScope="all", permissions=sorted(READ_PERMISSIONS))


class CustomerIdentity:
    def __init__(self, documents, instance, control):
        self.documents, self.instance, self.control = documents, instance, control
        self.lock = Lock()
        self.stopped = Event()
        self.sessions = {}
        self.worker = None
        self.online = False
        # Distinguish a pending first poll from an observed transport failure.
        self.sync_failed_at = None
        self.synced_at = self.acknowledged = None
        self.cached = None
        with documents.write() as db:
            db.execute("CREATE TABLE IF NOT EXISTS customer_policy (id INTEGER PRIMARY KEY CHECK(id=1), policy TEXT NOT NULL)")
            row = db.execute("SELECT policy FROM customer_policy WHERE id=1").fetchone()
            if row:
                value = json.loads(row[0])
                tenant = control["tenantId"] if control else value["tenantId"]
                self.cached = Policy.read(value, instance, tenant)

    def start(self):
        if self.control:
            self.worker = Thread(target=self.poll, daemon=True)
            self.worker.start()

    def close(self):
        self.stopped.set()
        if self.worker:
            self.worker.join(timeout=2)

    def poll(self):
        while not self.stopped.wait(5):
            try:
                self.resolve(None)
            except sqlite3.Error:
                # A failed persistence never gets an acknowledgement.
                continue

    def post(self, action, **extra):
        body = dict(instanceId=self.instance, tenantId=self.control["tenantId"], **extra)
        headers = {"Authorization": "Bearer " + self.control["secret"], "Content-Type": "application/json"}
        with local_response(self.control["port"], "POST", "/internal/" + action, 0.7, headers=headers,
                            body=json.dumps(body).encode()) as response:
            if response.status != 200 or response.headers.get_content_type() != "application/json":
                raise ValueError
            raw = response.read(16_385)
            if len(raw) > 16_384:
                raise ValueError
            result = json.loads(raw)
            if not isinstance(result, dict):
                raise ValueError
            return result

    def receive(self, data):
        p = Policy.read(data, self.instance, self.control["tenantId"])
        if self.cached and p != self.cached and p.version <= self.cached.version:
            raise ValueError("授权版本过旧或冲突。")
        if p != self.cached:
            with self.documents.write() as db:
                db.execute("INSERT OR REPLACE INTO customer_policy(id,policy) VALUES(1,?)", (json.dumps(asdict(p)),))
            self.cached = p
        self.online = True
        self.synced_at = int(time())
        if p.version and self.acknowledged != p.version:
            try:
                if self.post("ack", version=p.version).get("ok") is True:
                    self.acknowledged = p.version
            except TRANSPORT_ERRORS:
                pass  # Retry on the next successful sync.
        return p

    def resolve(self, token):
        """Only local accounts may rely on cached grants. Check SSO revocation on every request."""
        if not self.control:
            return self.cached, None
        with self.lock:
            key = session_digest(token) if token else None
            session = self.sessions.get(key)
            if session and session["expires"] <= time():
                self.sessions.pop(key)
                session = None
            try:
                data = self.post("policy", **({"sessionToken": session["remote"]} if session else {}))
                p = self.receive(data)
            except TRANSPORT_ERRORS:
                self.online = False
                self.sync_failed_at = int(time())
                p = self.cached
                if not p or not p.restricted:
                    p = Policy(self.instance, self.control["tenantId"], 0, True, False, None, [])
                return p, None
            if session:
                user = sso_user(data)
                if p.active and user and user["id"] == session["actor"]["id"] and session["expires"] > time():
                    return p, (user, session["csrf"])
                self.sessions.pop(key)
            return p, None

    def restricted(self):
        p, _ = self.resolve(None)
        return bool(p and p.restricted)

    def describe(self, policy, configured):
        return dict(**asdict(policy), active=policy.active, online=self.online, syncedAt=self.synced_at,
                    localLogin=configured, url=f"http://127.0.0.1:{self.control['port']}/" if self.control else None)

    def exchange(self, code):
        if not self.control or not isinstance(code, str) or not COOKIE_PATTERN.fullmatch(code):
            raise AccountError("统一登录凭证无效，请从控制中心重新进入。", 400)
        with self.lock:
            try:
                data = self.post("exchange", code=code)
                p = self.receive(data)
            except TRANSPORT_ERRORS:
                raise AccountError("统一登录失败，请从控制中心重新进入。", 401) from None
            actor = sso_user(data)
            remote, expires = data.get("sessionToken"), data.get("sessionExpiresAt")
            if (not p.active or not actor or not isinstance(remote, str) or not COOKIE_PATTERN.fullmatch(remote)
                    or type(expires) is not int or expires <= time()):
                raise AccountError("统一登录授权不可用。", 403)
            with self.documents.write() as db:
                CustomerAccounts.audit(db, "login", "login", actor, detail="统一登录（只读）")
            token, csrf = token_urlsafe(32), token_urlsafe(32)
            self.sessions = {k: s for k, s in self.sessions.items() if s["expires"] > time()}
            self.sessions[session_digest(token)] = dict(remote=remote, expires=expires, actor=actor, csrf=csrf)
            return p, (token, actor, csrf), max(1, expires - int(time()))

    def logout(self, token):
        if not token or not self.control:
            return
        with self.lock:
            session = self.sessions.pop(session_digest(token), None)
            if session:
                with self.documents.write() as db:
                    CustomerAccounts.audit(db, "login", "logout", session["actor"], detail="退出统一登录")
                try:
                    self.post("logout", sessionToken=session["remote"])
                except TRANSPORT_ERRORS:
                    pass  # The local handle is invalid even if the control service is offline.
