"""Project-local switch verification and provider publication cache."""
from contextlib import closing
from hmac import compare_digest, digest
import http.client
import json
import os
import re
from secrets import randbelow, token_bytes, token_urlsafe
import sqlite3
import threading
import time
from urllib.parse import urlsplit

from customer_accounts import AccountError, CustomerAccounts
from gateway.model import DEVICE_NAMES
from service_health import local_response


SECURITY = "/api/operation-security"
PUBLICATION = "/api/notification-templates/published"
DEFAULTS = {
    "controlSms": dict(signature="", templateId="", body="{site} {device} {action}验证码 {code}，{minutes} 分钟有效。"),
    "alarmSms": dict(signature="", templateId="", body="{site} {device} {level}告警，{message}，{time}"),
    "recoverySms": dict(signature="", templateId="", body="{site} {device} 已恢复，{message}，{time}"),
    "alarmEmail": dict(subject="{site} · {level}告警", body="{device}\n{message}\n发生时间 {time}"),
    "recoveryEmail": dict(subject="{site} · 告警恢复", body="{device}\n{message}\n恢复时间 {time}"),
}
TTL = 300


def validate_publication(data):
    if (not isinstance(data, dict) or type(data.get("revision")) is not int
            or not 0 <= data["revision"] < 2**53 or not isinstance(data.get("templates"), dict)
            or data["templates"].keys() != DEFAULTS.keys()):
        raise ValueError
    for kind, tpl in data["templates"].items():
        if not isinstance(tpl, dict) or tpl.keys() != DEFAULTS[kind].keys():
            raise ValueError
        control = kind == "controlSms"
        keys = {"site", "device"} | ({"code", "minutes", "action"} if control else {"level", "message", "time"})
        for field, value in tpl.items():
            limit = dict(signature=30, templateId=64, subject=100,
                         body=300 if kind.endswith("Sms") else 2000)[field]
            multi = field == "body" and kind.endswith("Email")
            if (not isinstance(value, str) or len(value) > limit or value != value.strip()
                    or any(not c.isprintable() and c != "\u3000" and not (multi and c == "\n") for c in value)
                    or (field == "signature" and re.search(r"[{}【】\[\]]",value))):
                raise ValueError
            if field == "templateId" and not re.fullmatch(r"[\w.-]*", value, re.ASCII):
                raise ValueError
            if field in ("subject", "body") and not value.strip():
                raise ValueError
            plain = re.sub(r"\{([A-Za-z]+)\}", "", value)
            if ("{" in plain or "}" in plain or
                    not set(re.findall(r"\{([A-Za-z]+)\}", value)) <= (keys if field in ("subject", "body") else set())):
                raise ValueError
        if any(k not in tpl["body"] for k in (("{code}", "{minutes}") if control else ("{message}",))):
            raise ValueError
    return data["revision"], data["templates"]


def published(db):
    row = db.execute("SELECT revision,templates FROM messaging_publication WHERE id=1").fetchone()
    return (row[0], json.loads(row[1])) if row else (0, DEFAULTS)


def render(template, **values):
    return re.sub(r"\{([a-z]+)\}", lambda m: str(values[m[1]]), template)


class SmsRelay:
    """Optional server-side HTTPS relay. The client never supplies its URL, token or text."""
    def __init__(self):
        self.key = os.environ.get("HUINENG_SMS_RELAY_TOKEN", "")
        self.endpoint = None
        try:
            url = urlsplit(os.environ.get("HUINENG_SMS_RELAY_URL", ""))
            if (url.scheme == "https" and url.hostname and not url.username and not url.password
                    and not url.fragment and not url.query and url.port != 0 and self.key.isascii()
                    and self.key.isprintable() and len(self.key.strip()) >= 16):
                self.endpoint = url
        except ValueError:
            pass

    @property
    def ready(self):
        return self.endpoint is not None

    def send(self, phone, template, values, revision):
        url = self.endpoint
        if not self.ready:
            raise AccountError("短信通道尚未开通。", 503)
        payload = dict(to=phone, templateId=template["templateId"], signature=template["signature"],
                       text=render(template["body"], **values), variables=values, revision=revision)
        try:
            with closing(http.client.HTTPSConnection(url.hostname, url.port, timeout=5)) as conn:
                conn.request("POST", url.path or "/", json.dumps(payload).encode(),
                             {"Authorization":"Bearer " + self.key, "Content-Type":"application/json"})
                with conn.getresponse() as resp:
                    if resp.status not in (200, 201, 202) or json.loads(resp.read(4097)).get("accepted") is not True:
                        raise ValueError
        except (OSError, ValueError, AttributeError, http.client.HTTPException, RecursionError):
            raise AccountError("短信通道未确认发送，请稍后重试。", 503) from None


def actor_for(account):
    return account or dict(id="@demo", username="本站运维")


def fields(data, *keys):
    if not isinstance(data, dict) or data.keys() != set(keys):
        raise AccountError("请核对验证请求的字段。")


def masked_phone(phone):
    if not phone:
        return ""
    if len(phone.lstrip("+")) < 11:
        return "****" + phone[-4:]
    return phone[:3] + "****" + phone[-4:]


def check_secret(value):
    if not isinstance(value, str) or not value.strip() or not value.isprintable() or len(value)>128:
        raise AccountError("请输入有效的密码。")
    return value


class OperationSecurity:
    def __init__(self, server):
        self.server = server
        self.provider_port = None
        self.relay = SmsRelay()
        self.lock = threading.RLock()
        self._preview_key = token_bytes(32)
        self.challenges = {}
        self.sent = {}
        with server.store.write() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS operation_credential(
                owner TEXT PRIMARY KEY, salt BLOB NOT NULL, digest BLOB NOT NULL,
                phone TEXT NOT NULL DEFAULT '', method TEXT NOT NULL DEFAULT 'password'
            )""")
            db.execute("""CREATE TABLE IF NOT EXISTS messaging_publication(
                id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, templates TEXT NOT NULL
            )""")

    def _read(self, owner):
        with closing(sqlite3.connect(self.server.store.path,timeout=3)) as db:
            db.row_factory = sqlite3.Row
            return db.execute("SELECT * FROM operation_credential WHERE owner=?", (owner,)).fetchone()

    def _current(self):
        with closing(sqlite3.connect(self.server.store.path,timeout=3)) as db:
            return published(db)

    def _audit(self, actor, action, failed=False):
        with self.server.store.write() as db:
            CustomerAccounts.audit(db,"operation","security."+action,actor,
                                   result="failure" if failed else "success",target_id=actor["id"])

    def describe(self, account, brief=False):
        cred = self._read(actor_for(account)["id"])
        phone = cred["phone"] if cred else ""
        data = dict(passwordSet=bool(cred), phone=masked_phone(phone),
                    method=cred["method"] if cred else "password", smsReady=bool(account and self.relay.ready))
        if brief:
            return data
        rev, templates = self._current()
        return dict(**data,loginRequired=bool(account),
                    canManage=not account or bool(account.get("administrator") and not account.get("sso")),
                    canConfigure=not account or bool(not account.get("sso") and
                        {"devices.view","devices.control"}.issubset(account["permissions"])),
                    templateRevision=rev,templateSource=bool(self.provider_port),templates=templates)

    def _publication(self):
        if not self.provider_port:
            raise AccountError("本站尚未关联服务平台。",409)
        try:
            with local_response(self.provider_port,"GET",PUBLICATION,3) as response:
                raw = response.read(32769)
                if response.status != 200 or len(raw)>32768:
                    raise ValueError
                revision, templates = validate_publication(json.loads(raw))
        except (ValueError, OSError, http.client.HTTPException, RecursionError):
            raise AccountError("服务平台不可用或模板校验未通过，保留当前版本。",503) from None
        if not revision:
            raise AccountError("服务平台尚未发布模板。",409)
        return revision, templates

    def _review(self, db, account, session, current, old, revision, templates):
        # Recheck enrollment and local admin access after the provider round-trip.
        if account is None:
            allowed = not CustomerAccounts.configured(db)
        else:
            allowed = db.execute("""
                SELECT 1 FROM customer_account a JOIN customer_session s ON s.account_id=a.id
                WHERE a.id=? AND s.csrf_token=? AND s.expires>? AND a.enabled=1
                    AND a.administrator=1 AND a.must_change=0
            """, (account["id"], session, int(time.time()))).fetchone()
        if not allowed:
            raise AccountError("请使用本站管理员账号重新登录。",403)
        if revision < current or revision == current and templates != old:
            raise AccountError("模板版本冲突，保留本站版本。",409)
        # Bind the confirmation to both complete snapshots, this station and the
        # local session. A restart or any content change requires a new review.
        context = [self.server.instance_id, self.provider_port, actor_for(account)["id"], session,
                   current, old, revision, templates]
        raw = json.dumps(context, sort_keys=True, separators=(",", ":")).encode()
        confirmation = digest(self._preview_key,raw,"sha256").hex()
        return dict(revision=revision,templates=templates,confirmation=confirmation,
                    controlChanged=old["controlSms"] != templates["controlSms"])

    def _sync(self, account, session, body):
        preview = body["action"] == "syncPreview"
        if preview:
            fields(body,"action")
        else:
            fields(body,"action","confirmation","confirmControl")
            if (type(body["confirmControl"]) is not bool or not isinstance(body["confirmation"],str)
                    or not re.fullmatch(r"[a-f0-9]{64}",body["confirmation"])):
                raise AccountError("请先核对通知模板变更。")
        revision, templates = self._publication()
        if preview:
            result = self.describe(account)
            with closing(sqlite3.connect(self.server.store.path,timeout=3)) as db:
                result["candidate"] = self._review(db,account,session,result["templateRevision"],
                                                   result["templates"],revision,templates)
            return result
        with self.server.store.write() as db:
            current, old = published(db)
            review = self._review(db,account,session,current,old,revision,templates)
            if not compare_digest(body["confirmation"],review["confirmation"]):
                raise AccountError("本站或服务平台模板已变化，请重新核对。",409)
            if body["confirmControl"] != review["controlChanged"]:
                raise AccountError("请单独核对操作验证码模板变更。",409)
            if revision != current:
                db.execute("INSERT OR REPLACE INTO messaging_publication VALUES(1,?,?)",
                           (revision,json.dumps(templates,ensure_ascii=False)))
                detail = f"通知模板 V{current} → V{revision}" + ("，含操作验证码" if review["controlChanged"] else "")
                CustomerAccounts.audit(db,"operation","security.templates",actor_for(account),detail=detail)
        return self.describe(account)

    def _password(self, actor, cred, supplied):
        if not cred:
            raise AccountError("请先在设置中配置操作密码。",409)
        self.server.accounts.throttle(actor["id"], "local", "operation")
        if not compare_digest(self.server.accounts.password_hash(check_secret(supplied),cred["salt"]), cred["digest"]):
            raise AccountError("操作密码不正确。",403)
        with self.server.store.write() as db:
            db.execute("DELETE FROM customer_auth_attempt WHERE key=?",("operation:user:"+actor["id"],))

    def _set_password(self,account,actor,cred,body):
        fields(body,"action","currentPassword","newPassword")
        new = check_secret(body["newPassword"])
        if len(new)<8:
            raise AccountError("操作密码须为 8 至 128 个可显示字符。")
        if cred:
            self._password(actor,cred,body["currentPassword"])
            if new==body["currentPassword"]:
                raise AccountError("请使用不同的新操作密码。")
        accounts = self.server.accounts
        if account:
            with closing(sqlite3.connect(self.server.store.path)) as db:
                login = accounts.query_account(db,"account.id = ?",actor["id"])
            if not login or not login["enabled"]:
                raise AccountError("请重新登录。",403)
            if not cred:
                accounts.throttle(actor["id"],"local","operation-login")
                if not compare_digest(accounts.password_hash(check_secret(body["currentPassword"]),login["salt"]),
                                      login["password_hash"]):
                    raise AccountError("登录密码不正确。",403)
            if compare_digest(accounts.password_hash(new, login["salt"]), login["password_hash"]):
                raise AccountError("操作密码不能与登录密码相同。")
        salt = token_bytes(16)
        digest = accounts.password_hash(new,salt)
        with self.server.store.write() as db:
            if account:
                current = accounts.query_account(db,"account.id = ?",actor["id"])
                if not current or not current["enabled"] or current["password_hash"] != login["password_hash"]:
                    raise AccountError("账号状态已改变，请重新登录。",403)
            elif accounts.configured(db):
                raise AccountError("请重新登录。",403)
            db.execute("""INSERT INTO operation_credential(owner,salt,digest) VALUES (?,?,?)
                         ON CONFLICT(owner) DO UPDATE SET salt=excluded.salt,digest=excluded.digest""",
                       (actor["id"],salt,digest))
            CustomerAccounts.audit(db,"operation","security.password",actor,target_id=actor["id"])
        self._invalidate(actor["id"])

    def _invalidate(self, owner):
        self.challenges = {k:v for k,v in self.challenges.items() if v["owner"]!=owner}

    def _issue(self, actor, session, purpose, phone, intent=None):
        if actor["id"]=="@demo" or not self.relay.ready:
            raise AccountError("短信验证需要本站账号和已开通的短信服务。",409)
        now = time.monotonic()
        owner = actor["id"]
        self.sent = {k:v for k,v in self.sent.items() if v>now}
        bucket = (owner,purpose)
        if bucket in self.sent or phone in self.sent:
            raise AccountError("请在 60 秒后重新获取验证码。",429)
        self.server.accounts.throttle(owner,"local","operation-sms")
        self.sent[bucket] = self.sent[phone] = now+60
        self._invalidate(owner)
        code = f"{randbelow(1_000_000):06d}"
        action = ("合闸" if intent[2] else "分闸") if intent else ("绑定手机" if purpose=="bind" else "更改验证方式")
        device = DEVICE_NAMES[intent[0].split(".")[0]] if intent else "账号安全"
        revision,templates = self._current()
        values = dict(site=(self.server.project_release or {}).get("name") or self.server.instance_id,
                      device=device,action=action,code=code,minutes=TTL//60)
        self.relay.send(phone,templates["controlSms"],values,revision)
        key = token_urlsafe(24)
        self.challenges[key] = dict(owner=owner,session=session,code=code,purpose=purpose,phone=phone,
                                    intent=intent,expires=now+TTL,left=5)
        self._audit(actor,"send-"+purpose)
        return dict(challengeId=key,expiresIn=TTL)

    def _consume(self, actor,session,purpose,key,code,intent=None):
        row = self.challenges.get(key) if isinstance(key,str) else None
        if not row or row["owner"]!=actor["id"] or row["session"]!=session or row["purpose"]!=purpose:
            raise AccountError("验证码与当前账号或用途不匹配。",403)
        if row["expires"]<=time.monotonic() or row["intent"]!=intent:
            del self.challenges[key]
            raise AccountError("验证码已失效或操作内容已改变。",403)
        row["left"]-=1
        if not isinstance(code,str) or not re.fullmatch(r"[0-9]{6}",code) or not compare_digest(code,row["code"]):
            if not row["left"]:
                del self.challenges[key]
            raise AccountError("验证码不正确或已失效。",403)
        del self.challenges[key]
        return row["phone"]

    def _intent(self, body):
        point, old, new, reason, request = (body.get(k) for k in ("pointId","expected","target","reason","requestId"))
        from station_control import control_available, _points
        if (not control_available(self.server) or not isinstance(point,str) or point not in _points(self.server)
                or type(old) is not int or type(new) is not int or {old,new}!={0,1}
                or not isinstance(reason,str) or not reason.isprintable() or not 1<=len(reason.strip())<=120
                or not isinstance(request,str) or not re.fullmatch("[0-9a-f]{32}",request)):
            raise AccountError("请重新核对操作内容。")
        return point,old,new,reason.strip(),request

    def update(self, account, session, body):
        actor = actor_for(account)
        action = body.get("action")
        access = self.describe(account)
        if action in ("syncPreview","sync"):
            if not access["canManage"]:
                raise AccountError("仅本站管理员可同步模板。",403)
            return self._sync(account,session,body)
        if not access["canConfigure"]:
            raise AccountError("需要本站开关操作权限。",403)
        with self.lock:
            cred = self._read(actor["id"])
            extra = {}
            try:
                if action=="password":
                    self._set_password(account,actor,cred,body)
                elif not cred or not account:
                    raise AccountError("请先登录本站账号并设置操作密码。",409)
                elif action=="controlSend":
                    fields(body,"action","requestId","pointId","expected","target","reason")
                    if cred["method"]!="sms" or not cred["phone"]:
                        raise AccountError("暂未启用短信验证。",409)
                    intent = self._intent(body)
                    extra = self._issue(actor,session,"control",cred["phone"],intent)
                elif action=="currentSend":
                    fields(body,"action")
                    if cred["method"]!="sms":
                        raise AccountError("暂未启用短信验证。",409)
                    extra = self._issue(actor,session,"current",cred["phone"])
                elif action in ("method","bindSend"):
                    checks = ["currentChallengeId","currentCode"] if cred["method"]=="sms" else []
                    fields(body,"action","password","method" if action=="method" else "phone",*checks)
                    self._password(actor,cred,body["password"])
                    if checks:
                        self._consume(actor,session,"current",body["currentChallengeId"],body["currentCode"])
                    if action=="method":
                        method = body["method"]
                        if method not in ("password","sms") or method==cred["method"]:
                            raise AccountError("请选择新的验证方式。")
                        if method=="sms" and (not cred["phone"] or not self.relay.ready):
                            raise AccountError("需开通短信服务并验证手机号。",409)
                        self._change(actor,method=method)
                    else:
                        phone = body["phone"]
                        if not isinstance(phone,str) or not re.fullmatch(r"\+?[0-9]{7,15}",phone):
                            raise AccountError("请输入有效的手机号码。")
                        extra = self._issue(actor,session,"bind",phone)
                elif action=="bind":
                    fields(body,"action","challengeId","code")
                    phone = self._consume(actor,session,"bind",body["challengeId"],body["code"])
                    self._change(actor,phone=phone)
                else:
                    raise AccountError("操作类型不正确。")
            except AccountError:
                self._audit(actor,"settings",True)
                raise
            return dict(self.describe(account),**extra)

    def _change(self,actor,*,method=None,phone=None):
        with self.server.store.write() as db:
            db.execute("""UPDATE operation_credential SET method=coalesce(?,method),
                       phone=coalesce(?,phone) WHERE owner=?""",(method,phone,actor["id"]))
            CustomerAccounts.audit(db,"operation","security.method" if method else "security.phone",actor,
                                   target_id=actor["id"],detail=method or "已核验手机")
        self._invalidate(actor["id"])

    def authorize(self, account, session, body):
        """Remove proof before the operation can be recorded or sent to the gateway."""
        proof = body.get("verification")
        actor = actor_for(account)
        with self.lock:
            cred = self._read(actor["id"])
            try:
                if not cred:
                    raise AccountError("请先配置操作密码。",409)
                if not isinstance(proof,dict) or proof.get("method")!=cred["method"]:
                    raise AccountError("请完成本次操作验证。",403)
                if cred["method"]=="password":
                    fields(proof,"method","password")
                    self._password(actor,cred,proof["password"])
                elif cred["method"]=="sms":
                    fields(proof,"method","challengeId","code")
                    self._consume(actor,session,"control",proof["challengeId"],proof["code"],self._intent(body))
                else:
                    raise AccountError("验证方式无效。",403)
            except AccountError:
                self._audit(actor,"verify",True)
                raise
        return {k:v for k,v in body.items() if k!="verification"}
