"""Per-account delivery preferences for channels supplied by the parent platform."""

from contextlib import closing
from email.errors import HeaderParseError
from email.headerregistry import Address
import json
import re
import sqlite3
import time

from customer_accounts import CustomerAccounts


CHANNELS = {"email": "address", "sms": "address", "wecom": None, "dingtalk": None}


class PreferenceError(Exception):
    status = 400


def default_preferences():
    channels = {
        name: {"available": False, "enabled": False, **({field: ""} if field else {})}
        for name, field in CHANNELS.items()
    }
    return {"channels": channels, "levels": [1, 2, 3], "includeRecovery": True}


def station_settings(settings):
    # Only subscriptions are configurable. Destinations and delivery credentials
    # are deliberately absent from the inter-project protocol and both audits.
    if not isinstance(settings, dict) or settings.keys() != {"channels", "levels", "includeRecovery"}:
        raise PreferenceError("请完整填写渠道、告警级别和恢复事件选项。")
    channels = settings["channels"]
    if (not isinstance(channels, dict) or channels.keys() != CHANNELS.keys()
            or not all(type(value) is bool for value in channels.values())):
        raise PreferenceError("请为每个通知渠道设置开关。")
    levels = settings["levels"]
    if (not isinstance(levels, list) or len(levels) > 3
            or any(type(level) is not int or level not in (1, 2, 3) for level in levels)
            or len(set(levels)) != len(levels) or type(settings["includeRecovery"]) is not bool):
        raise PreferenceError("请核对告警级别和恢复事件选项。")
    return dict(channels=channels, levels=sorted(levels), includeRecovery=settings["includeRecovery"])


def expected_revision(value):
    if type(value) is not int or not 0 <= value < 2**53 - 1:
        raise PreferenceError("请先读取站点的通知配置版本。")
    return value


def unavailable(status):
    message = {"protected": "站点受保护，请由本站管理员配置。",
               "offline": "站点离线或应答超时，请重新读取确认。",
               "unknown": "未能确认本站配置，请重新读取。"}[status]
    return dict(status=status, message=message, revision=None, updatedAt=None, updatedBy=None, settings=None)


def effective_preferences(preferences, settings):
    channels = {}
    for name, entry in preferences["channels"].items():
        entry["available"] = settings["channels"][name]
        channels[name] = entry["available"] and entry["enabled"] and (not CHANNELS[name] or bool(entry["address"]))
    levels = sorted(set(preferences["levels"]).intersection(settings["levels"]))
    recovery = preferences["includeRecovery"] and settings["includeRecovery"]
    return dict(preferences, stationSettings=settings,
                effective=dict(channels=channels, levels=levels, includeRecovery=recovery))


def destination(channel, value):
    if not isinstance(value, str) or len(value) > 254 or any(not char.isprintable() for char in value):
        raise PreferenceError("请输入有效的收件邮箱或手机号码。")
    value = value.strip()
    if not value:
        return value
    if channel == "sms":
        number = re.sub(r"[ ()-]", "", value)
        if not re.fullmatch(r"\+?[0-9]{7,15}", number):
            raise PreferenceError("请输入有效的手机号码。")
        return number
    try:
        email = Address(addr_spec=value)
        if not value.isascii() or not email.username or not email.domain or email.addr_spec != value:
            raise ValueError
        return f"{email.username}@{email.domain.lower()}"
    except (ValueError, HeaderParseError):
        raise PreferenceError("请输入有效的收件邮箱。") from None


def merge_preferences(current, changes):
    if changes.keys() - {"channels", "levels", "includeRecovery"}:
        raise PreferenceError("存在未知的通知选项。")
    levels = changes.get("levels", current["levels"])
    if not isinstance(levels, list) or len(levels) > 3 or any(type(level) is not int or level not in (1, 2, 3) for level in levels):
        raise PreferenceError("请选择有效的告警级别。")
    recovery = changes.get("includeRecovery", current["includeRecovery"])
    if type(recovery) is not bool:
        raise PreferenceError("请选择是否接收告警恢复通知。")
    channels = changes.get("channels", {})
    if not isinstance(channels, dict) or channels.keys() - CHANNELS.keys():
        raise PreferenceError("请选择有效的通知渠道。")
    for name, update in channels.items():
        field = CHANNELS[name]
        valid_keys = {"available", "enabled", field} if field else {"available", "enabled"}
        if not isinstance(update, dict) or update.keys() - valid_keys:
            raise PreferenceError("存在未知的渠道选项。")
        enabled = update.get("enabled", current["channels"][name]["enabled"])
        if type(enabled) is not bool:
            raise PreferenceError("渠道接收选项必须为开关值。")
        current["channels"][name]["enabled"] = enabled
        if field and field in update:
            current["channels"][name][field] = destination(name, update[field])
    current["levels"] = sorted(set(levels))
    current["includeRecovery"] = recovery
    return current


class NotificationPreferences:
    def __init__(self, documents):
        self.documents = documents
        self.allow_enterprise = None
        with documents.write() as db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS notification_preferences (
                    owner_id TEXT PRIMARY KEY,
                    preferences TEXT NOT NULL
                )
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS station_notification_policy (
                    id INTEGER PRIMARY KEY CHECK(id=1),
                    revision INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    updated_by TEXT NOT NULL CHECK(updated_by IN ('enterprise','station')),
                    settings TEXT NOT NULL
                )
            """)

    @staticmethod
    def policy(db):
        row = db.execute("SELECT revision,updated_at,updated_by,settings FROM station_notification_policy WHERE id=1").fetchone()
        settings = station_settings(json.loads(row[3])) if row else dict(
            channels=dict.fromkeys(CHANNELS, False), levels=[1, 2, 3], includeRecovery=True)
        return dict(revision=row[0] if row else 0, updatedAt=row[1] if row else None,
                    updatedBy=row[2] if row else None, settings=settings)

    def station(self, site, name, *, account=None, remote=False, change=None, deadline=None):
        if change is not None:
            if not isinstance(change, dict) or change.keys() != {"revision", "settings"}:
                raise PreferenceError("请提供站点版本和配置。")
            revision = expected_revision(change["revision"])
            settings = station_settings(change["settings"])
        connection = self.documents.write() if change is not None else closing(
            sqlite3.connect(self.documents.path.as_uri() + "?mode=ro", uri=True, timeout=1))
        with connection as db:
            if change is None:
                db.execute("BEGIN")
            # An enrollment concurrent with a batch must take effect before
            # any anonymous write. BEGIN IMMEDIATE serializes both operations.
            if not account and CustomerAccounts.configured(db):
                return unavailable("protected")
            # The caller may have lost its delegation while waiting for the
            # writer. Only the local deployment configuration is consulted.
            if remote and self.allow_enterprise is not None and not self.allow_enterprise():
                return unavailable("protected")
            current = self.policy(db)
            if change is None:
                return dict(current, status="online", message="已读取本站配置。")
            now = time.time_ns() // 1_000_000
            if deadline is not None and now > deadline:
                return unavailable("unknown")
            origin = "enterprise" if remote else "station"
            actor = account or dict(id="@" + origin, username="综合管理站" if remote else "本站运维")
            success = current["revision"] == revision
            if success:
                db.execute("INSERT OR REPLACE INTO station_notification_policy VALUES(1,?,?,?,?)",
                           (revision + 1, now, origin, json.dumps(settings)))
                current = self.policy(db)
            CustomerAccounts.audit(db, "operation", "notifications.update", actor,
                                   target_id=site, target_label=name, result="success" if success else "failure",
                                   detail=("综合站下发" if remote else "本站设置") +
                                          (f" · 版本 {revision + 1}" if success else " · 版本冲突"))
            if not success:
                return dict(current, status="conflict", message="配置已变更，请核对最新版本后再保存。")
            return dict(current, status="saved", message="已保存并回读本站配置。")

    def audit_batch(self, account, rows):
        actor = account or dict(id="@enterprise", username="综合管理站")
        with self.documents.write() as db:
            for row in rows:
                success = row["status"] == "saved"
                CustomerAccounts.audit(db, "operation", "notifications.distribute", actor,
                                       target_id=row["id"], target_label=row["name"],
                                       result="success" if success else "failure",
                                       detail=f"下发通知规则 · 版本 {row['revision']}" if success else row["message"])

    @staticmethod
    def read(db, owner):
        row = db.execute("SELECT preferences FROM notification_preferences WHERE owner_id = ?", (owner,)).fetchone()
        return merge_preferences(default_preferences(), json.loads(row[0])) if row else default_preferences()

    def get(self, owner, *, station=False):
        with closing(sqlite3.connect(self.documents.path, timeout=5)) as db:
            db.execute("BEGIN")
            preferences = self.read(db, owner)
            return effective_preferences(preferences, self.policy(db)["settings"]) if station else preferences

    def save(self, owner, changes, *, station=False):
        with self.documents.write() as db:
            preferences = merge_preferences(self.read(db, owner), changes)
            db.execute("""
                INSERT INTO notification_preferences(owner_id, preferences) VALUES (?, ?)
                ON CONFLICT(owner_id) DO UPDATE SET preferences = excluded.preferences
            """, (owner, json.dumps(preferences, ensure_ascii=False)))
            return effective_preferences(preferences, self.policy(db)["settings"]) if station else preferences
