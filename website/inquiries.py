"""Write-only public contact endpoint and a private, local SQLite inbox."""
from contextlib import closing
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import secrets
import sqlite3
import time

DATABASE = Path(__file__).resolve().parents[1] / "data" / "website" / "inquiries.sqlite3"
LIMITS = {"name": 50, "company": 100, "phone": 40, "email": 254, "type": 60, "msg": 2000}
CATEGORIES = {"电气监控后台开发", "software-demo", "配电房监控改造", "数据采集网关 / 规约对接",
              "园区分户计量与结算", "光伏电站监控", "储能电站监控", "系统集成与接口开发", "其他 / 尚不确定"}
PHONE = re.compile(r"\+?([0-9 ()（）.-]+?)(?:\s*(?:#|x|ext\.?|转|分机)\s*[0-9]+)?", re.I)


def validate(data):
    if not isinstance(data, dict) or not data or set(data) - set(LIMITS):
        raise ValueError("", "请检查表单内容。")
    row = {}
    for key, limit in LIMITS.items():
        value = data.get(key, "")
        if not isinstance(value, str):
            raise ValueError(key, "请填写文本。")
        value = value.strip()
        if len(value) > limit or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]", value):
            raise ValueError(key, f"请使用不超过 {limit} 字的有效文本。")
        if key != "msg" and any(c in value for c in "\n\r\t"):
            raise ValueError(key, "请使用单行文本。")
        row[key] = value
    if not row["name"]:
        raise ValueError("name", "请填写称呼。")
    phone = row["phone"]
    match = PHONE.fullmatch(phone)
    if len(phone) < 5 or not (re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]*", phone) or
                             match and len(re.findall("[0-9]", match[1])) >= 5):
        raise ValueError("phone", "请填写有效的电话或微信号。")
    if row["email"] and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", row["email"]):
        raise ValueError("email", "请检查邮箱格式。")
    if row["type"] not in CATEGORIES:
        raise ValueError("type", "请选择需求类型。")
    return row


def save(path, row):
    # Serialize the short duplicate check and insert, including simultaneous browser retries.
    path.parent.mkdir(parents=True, exist_ok=True)
    now = int(time.time())
    values = tuple(row[key] for key in LIMITS)
    with closing(sqlite3.connect(path, timeout=3, isolation_level=None)) as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""CREATE TABLE IF NOT EXISTS inquiries (
            id TEXT PRIMARY KEY, created INTEGER NOT NULL, name TEXT NOT NULL, company TEXT NOT NULL,
            phone TEXT NOT NULL, email TEXT NOT NULL, category TEXT NOT NULL, message TEXT NOT NULL,
            handled INTEGER NOT NULL DEFAULT 0)""")
        db.execute("CREATE INDEX IF NOT EXISTS inquiry_created ON inquiries(created)")
        last = db.execute("""SELECT id FROM inquiries WHERE created>=? AND name=? AND company=? AND
                          phone=? AND email=? AND category=? AND message=? LIMIT 1""", (now - 300, *values)).fetchone()
        if last:
            return 200, {"ok": True, "id": last[0]}
        if db.execute("SELECT count(*) FROM inquiries WHERE created>=? AND phone=?", (now - 600,row["phone"])).fetchone()[0] >= 5:
            return 429, {"error": "提交频繁，请稍后再试。"}
        code = "HN-" + datetime.now(timezone.utc).strftime("%y%m%d") + "-" + secrets.token_hex(5).upper()
        db.execute("INSERT INTO inquiries VALUES(?,?,?,?,?,?,?,?,0)", (code, now, *values))
        db.execute("COMMIT")
        return 201, {"ok": True, "id": code}


def receive(handler):
    headers = handler.headers
    if headers.get("Sec-Fetch-Site") not in (None, "same-origin", "none") or headers.get("Origin") == "null":
        return 403, {"error": "请在官网提交需求。"}
    if headers.get_content_type() != "application/json":
        return 415, {"error": "请使用官网表单提交。"}
    sizes = headers.get_all("Content-Length") or []
    if "Transfer-Encoding" in headers or len(sizes) != 1 or not re.fullmatch(r"[0-9]{1,8}", sizes[0]):
        return 400, {"error": "请求格式无效。"}
    if int(sizes[0]) > 16384:
        return 413, {"error": "表单过长，请缩短需求描述。"}
    try:
        raw = handler.rfile.read(int(sizes[0]))
        if len(raw) != int(sizes[0]):
            return 400, {"error": "表单不完整，请重试。"}
        data = json.loads(raw.decode("utf-8"))
    except (ValueError, RecursionError, OSError):
        return 400, {"error": "表单格式无效。"}
    try:
        row = validate(data)
    except ValueError as error:
        return 400, {"field": error.args[0], "error": error.args[1]}
    try:
        return save(handler.server.inquiries_db, row)
    except (sqlite3.Error, OSError):
        return 503, {"error": "留言暂时无法保存，请稍后重试。"}
