"""Local routing decisions for station-rule events. No transport or recipient log."""

from contextlib import closing
from datetime import datetime, timedelta, timezone
from gateway.model import DEVICE_NAMES
from operation_security import DEFAULTS, published, render
import json
import sqlite3
import time

from customer_accounts import CURRENT_SITE_ID, effective_permissions, stored_site_scope
from notification_preferences import (
    CHANNELS, NotificationPreferences, PreferenceError,
    default_preferences, effective_preferences, merge_preferences,
)


BATCH_SIZE = 64
_REQUIRED = {"alarms.view", "notifications.manage"}


def _subscriptions(rows, settings, authorization=None):
    """Reduce the station's current account snapshot to routing flags only."""
    eligible = False
    subscriptions = []
    for row in rows:
        if row["enabled"] != 1 or row["must_change"] != 0:
            continue
        try:
            scope = stored_site_scope(row)
            if scope != "all" and CURRENT_SITE_ID not in scope:
                continue
            permissions = effective_permissions(row)
            if authorization is not None:
                # Local administrators also remain subject to the tenant's module grants.
                permissions = authorization.limit({"permissions": permissions})["permissions"]
            if not _REQUIRED.issubset(permissions):
                continue
            eligible = True
            raw = json.loads(row["preferences"])
            if not isinstance(raw, dict):
                continue
            prefs = merge_preferences(default_preferences(), raw)
            if any(channel["enabled"] for channel in prefs["channels"].values()):
                subscriptions.append(effective_preferences(prefs, settings)["effective"])
        except (PreferenceError, ValueError, TypeError, RecursionError):
            # A malformed account or subscription cannot qualify or block others.
            continue
    return subscriptions, "noEligibleAccount" if rows and not eligible else "noSubscription"


def _decide(kind, level, settings, subscriptions, empty_reason):
    counts = dict.fromkeys(CHANNELS, 0)
    if not any(settings["channels"].values()):
        return "stationDisabled", 0, counts
    if level not in settings["levels"]:
        return "stationLevel", 0, counts
    if kind == "recovery" and not settings["includeRecovery"]:
        return "stationRecovery", 0, counts
    if not subscriptions:
        return empty_reason, 0, counts
    accounts = 0
    for sub in subscriptions:
        if level not in sub["levels"] or (kind == "recovery" and not sub["includeRecovery"]):
            continue
        if any(sub["channels"].values()):
            accounts += 1
            for name, enabled in sub["channels"].items():
                counts[name] += int(enabled)
    return ("providerUnavailable" if accounts else "noMatchingSubscription"), accounts, counts


def _preview(publication, site, kind, level, point, message, timestamp):
    revision, templates = publication
    key = "alarm" if kind == "trigger" else "recovery"
    sms, email = templates[key+"Sms"], templates[key+"Email"]
    moment = datetime.fromtimestamp(timestamp / 1000, timezone(timedelta(hours=8)))
    device = point.split(".")[0]
    values = dict(site=site, device=DEVICE_NAMES.get(device, device), message=message,
                  level={1: "普通", 2: "严重", 3: "紧急"}[level], time=moment.strftime("%Y-%m-%d %H:%M:%S"))
    prefix = f"【{sms['signature']}】" if sms["signature"] else ""
    return json.dumps(dict(revision=revision, sms=prefix + render(sms["body"], **values),
                           subject=render(email["subject"], **values),
                           email=render(email["body"], **values)), ensure_ascii=False)


def _summary(row=None):
    if row is None:
        return dict(status="pending", reason="pending", channels=dict.fromkeys(CHANNELS, 0),
                    accounts=0, assigned=0, revision=None, processedAt=None)
    channels = {name: row[name] for name in CHANNELS}
    return dict(status="unconnected" if row["accounts"] else "skipped", reason=row["reason"],
                channels=channels, accounts=row["accounts"], assigned=sum(channels.values()),
                revision=row["revision"], processedAt=row["processed_at"],
                preview=json.loads(row["preview"]) if row["preview"] else None)


class StationDispatch:
    """The append-only event log doubles as an outbox. The last durable decision
    is the cursor for this stream. Each bounded batch commits in full or retries.
    """

    def __init__(self, documents, monitoring, *, identity=None):
        self.identity = identity
        self.site_name = "本站"
        self.business = documents.path.as_uri()
        self.events = monitoring.documents.path.as_uri()
        self.stream = monitoring.stream
        with monitoring.documents.write() as db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS station_dispatch (
                    stream INTEGER NOT NULL, event_id INTEGER NOT NULL,
                    processed_at INTEGER NOT NULL, revision INTEGER NOT NULL,
                    reason TEXT NOT NULL, accounts INTEGER NOT NULL,
                    email INTEGER NOT NULL, sms INTEGER NOT NULL,
                    wecom INTEGER NOT NULL, dingtalk INTEGER NOT NULL,
                    PRIMARY KEY(stream, event_id)
                ) WITHOUT ROWID
            """)
            if "preview" not in {r[1] for r in db.execute("PRAGMA table_info(station_dispatch)")}:
                db.execute("ALTER TABLE station_dispatch ADD COLUMN preview TEXT")
            db.execute("""
                CREATE INDEX IF NOT EXISTS station_dispatch_events ON station_rule_event(stream, id)
                WHERE kind IN ('trigger','recovery')
            """)

    def _pending(self):
        with closing(sqlite3.connect(self.events + "?mode=ro", uri=True, timeout=.05)) as db:
            return db.execute("""
                SELECT id, kind, level, point_id, rule_name, time FROM station_rule_event
                WHERE stream=? AND kind IN ('trigger','recovery')
                  AND id > coalesce((SELECT max(event_id) FROM station_dispatch WHERE stream=?), 0)
                ORDER BY id LIMIT ?
            """, (self.stream, self.stream, BATCH_SIZE)).fetchall()

    def _snapshot(self, authorization):
        # No account names, credential fields or anonymous browser preferences.
        # Release the read transaction before decoding addresses or taking a write lock.
        with closing(sqlite3.connect(self.business + "?mode=ro", uri=True, timeout=.05)) as db:
            db.execute("BEGIN")
            policy = NotificationPreferences.policy(db)
            has_templates = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='messaging_publication'").fetchone()
            publication = published(db) if has_templates else (0, DEFAULTS)
            db.row_factory = sqlite3.Row
            rows = db.execute("""
                SELECT a.enabled, a.must_change, a.administrator, a.site_scope, a.grants, a.denials,
                       g.permissions AS group_permissions, p.preferences
                FROM notification_preferences p
                JOIN customer_account a ON a.id=p.owner_id
                JOIN customer_permission_group g ON g.id=a.group_id
            """).fetchall() if any(policy["settings"]["channels"].values()) else []
        return publication, policy, _subscriptions(rows, policy["settings"], authorization)

    def process(self):
        """Called by the watchdog, never by the ingest or list request."""
        try:
            events = self._pending()
            if not events:
                return 0
            # Resolve once per nonempty batch, outside all SQLite transactions. This
            # uses the same bound, expiring offline policy as local account requests.
            authorization = self.identity.resolve(None)[0] if self.identity else None
            publication, policy, (subscriptions, empty_reason) = self._snapshot(authorization)
            decisions = {key: _decide(*key, policy["settings"], subscriptions, empty_reason)
                         for key in {(kind, level) for _, kind, level, *_ in events}}
            now = time.time_ns() // 1_000_000
            batch = []
            for event_id, kind, level, point, message, timestamp in events:
                preview = _preview(publication, self.site_name, kind, level, point, message, timestamp)
                reason, accounts, counts = decisions[kind, level]
                batch.append((self.stream, event_id, now, policy["revision"], reason, accounts,
                              counts["email"], counts["sms"], counts["wecom"], counts["dingtalk"], preview))
            with closing(sqlite3.connect(self.events + "?mode=rw", uri=True, timeout=.05)) as db, db:
                if self.identity and any(accounts for _, accounts, _ in decisions.values()):
                    # A policy may change or expire while preparing the batch. Never
                    # refresh over the network while holding the writer reservation.
                    db.execute("BEGIN IMMEDIATE")
                    if (authorization != self.identity.cached
                            or authorization is not None and not authorization.active):
                        return 0  # Retry under the new policy without advancing the cursor.
                db.executemany("""
                    INSERT INTO station_dispatch
                        (stream,event_id,processed_at,revision,reason,accounts,email,sms,wecom,dingtalk,preview)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?)
                    ON CONFLICT(stream,event_id) DO NOTHING
                """, batch)
                return db.total_changes
        except (sqlite3.Error, PreferenceError, ValueError, TypeError, RecursionError):
            # Busy or unavailable database, or an unreadable policy. Leave the
            # cursor unchanged and retry on the next tick without logging secrets.
            return 0

    def attach(self, events):
        """Add summaries in one read per page. Listing events cannot trigger routing."""
        selected = {event["id"]: event for event in events if event["kind"] in ("trigger", "recovery")}
        if not selected:
            return events
        ids = [int(key.removeprefix("event-")) for key in selected]
        for event in selected.values():
            event["dispatch"] = _summary()
        with closing(sqlite3.connect(self.events + "?mode=ro", uri=True, timeout=.15)) as db:
            db.row_factory = sqlite3.Row
            for start in range(0, len(ids), 500):
                page = ids[start:start + 500]
                slots = ",".join("?" for _ in page)
                for row in db.execute(f"SELECT * FROM station_dispatch WHERE stream=? AND event_id IN ({slots})",
                                      (self.stream, *page)):
                    selected[f"event-{row['event_id']}"]["dispatch"] = _summary(row)
        return events
