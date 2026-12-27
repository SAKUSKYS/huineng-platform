"""Read-only site fire points and camera observations.

Measurement generation resides in the gateway. Field installations use signed
outbound packets, never a platform-supplied URL or an inbound camera login.
The short frame ring is private to this process and this customer instance.
"""
from bisect import bisect_left
from collections import OrderedDict, deque
from threading import Lock
from urllib.parse import parse_qs

from gateway.client import GatewayUnavailable
from gateway.protocol import decode, encode, now_ms, signature
from gateway.watch_payload import (MAX_MESSAGE, WATCH_PUSH, identifier, validate_camera,
                                   validate_sensors)
from gateway_receiver import GatewayReceiver, ReceiverError, STALE_MS


FIRE = "/api/fire-monitoring"
VIDEO = "/api/equipment-monitoring"
VISION = "/api/vision-monitoring"
ROUTES = {FIRE: "fire", VIDEO: "video", VISION: "vision"}
DAY = 86_400_000
MAX_HISTORY = 24 * 1024 * 1024
MAX_FEEDS = 16
MAX_SENSORS = 128
FRAME_TTL = 5 * 60 * 1000
FIRE_FRAME_WINDOW = 1500


def parse_request(view, query):
    try:
        params = parse_qs(query, keep_blank_values=True, strict_parsing=True, max_num_fields=3)
        if any(len(values) != 1 for values in params.values()):
            raise ValueError
        params.pop("siteId", None)  # Already verified by the normal account and station checks.
        key = "point" if view == "fire" else "camera"
        focus = params.pop(key, [""])[0] if key in params else None
        if focus is not None and not identifier(focus):
            raise ValueError
        minutes = params.pop("minutes", ["30"])[0] if view == "fire" else "30"
        if minutes not in {"30", "360", "1440"}:
            raise ValueError
        at = None
        if view != "fire" and focus and "at" in params:
            raw = params.pop("at")[0]
            if not raw.isascii() or not raw.isdigit() or len(raw) > 14 or int(raw) <= 0:
                raise ValueError
            at = int(raw)
        if params:
            raise ValueError
        return focus or "", int(minutes), at
    except (ValueError, TypeError, UnicodeError):
        raise ReceiverError(400, "监测查询参数无效。") from None


def channel_info(gateway_id, at, connected):
    return dict(gatewayId=gateway_id, lastAt=at, connected=connected)


def stale_copy(item):
    return dict(item, state="offline", lastState=item["state"], lastValue=item.get("value"), value=None)


def summarize(rows, view, channels, events, timestamp, mode):
    return {"sensors" if view == "fire" else "cameras": rows,
            "mode": mode, "channels": channels, "generatedAt": timestamp,
            "events": sorted(events, key=lambda e: e["time"], reverse=True)}


class FieldObservations:
    """A bounded observation cache. Never marks the independent power stream online."""
    def __init__(self):
        self.lock = Lock()
        self.points = {}
        self.history = {}
        self.events = deque(maxlen=512)
        self.feeds = {}
        self.frames = OrderedDict()
        self.bytes = 0
        self.crossings = {}

    def accept(self, kind, payload, captured, devices):
        if kind == "fire":
            validate_sensors(payload)
            with self.lock:
                if len(set(self.points).union(row["id"] for row in payload)) > MAX_SENSORS:
                    raise ValueError
                for row in payload:
                    prev = self.points.get(row["id"])
                    if prev and any(prev[k] != row[k] for k in ("kind", "unit", "labels", "zone", "camera")):
                        raise ValueError
                    if prev and prev["time"] >= captured:
                        raise ReceiverError(409, "消防测点采样时间未前进。")
                for row in payload:
                    self.record_sensor(row, captured)
            return
        if kind != "frame":
            raise ValueError
        width, height = validate_camera(payload)
        if not set(payload["devices"]).issubset(devices):
            raise ValueError
        with self.lock:
            key = payload["id"]
            prev = self.feeds.get(key)
            if not prev and len(self.feeds) >= MAX_FEEDS:
                raise ValueError
            if prev and prev["time"] >= captured:
                raise ReceiverError(409, "图像采样时间未前进。")
            if prev and any(prev[k] != payload[k] for k in ("name", "zone", "devices")):
                raise ValueError
            self.record_frame(payload, captured, width, height)

    def record_sensor(self, row, captured):
        key = row["id"]
        prev = self.points.get(key)
        self.points[key] = dict(row, time=captured)
        history = self.history.setdefault(key, deque(maxlen=2880))
        previous_state = prev and prev["state"]
        if (len(history) > 1 and previous_state == row["state"] == history[-2][2]
                and history[-1][0] // 60_000 == captured // 60_000
                and (not row["labels"] or history[-1][1] == row["value"] == history[-2][1])):
            history.pop()
        history.append([captured, row["value"], row["state"]])
        if previous_state == row["state"]:
            return
        if previous_state:
            for event in reversed(self.events):
                if event["point"] == key and event["endedAt"] is None:
                    event["endedAt"] = captured
                    break
        if row["state"] != "normal":
            suffix = {"attention": "预警", "fault": "故障", "alarm": "火警", "offline": "离线"}[row["state"]]
            self.events.append(dict(id=f"{key}-{captured}", point=key, zone=row["zone"], camera=row["camera"],
                                    title=row["name"] + suffix, level=row["state"], time=captured, endedAt=None))

    def prune(self, timestamp):
        # Different cameras can arrive out of order. Receipt order bounds memory,
        # while the exposure timestamp, independently, bounds what may be viewed.
        for key in [key for key in self.frames if key[1] < timestamp - FRAME_TTL]:
            self.bytes -= len(self.frames.pop(key)["jpeg"])
        while self.frames and (self.bytes > MAX_HISTORY or len(self.frames) > 1200):
            self.bytes -= len(self.frames.popitem(last=False)[1]["jpeg"])

    def record_frame(self, payload, captured, width, height):
        key = payload["id"]
        boxes = payload["boxes"]
        tags = sorted(set(row[0] for row in boxes))
        self.frames[(key, captured)] = dict(camera=key, jpeg=payload["jpeg"], boxes=boxes,
                                            width=width, height=height, time=captured)
        self.bytes += len(payload["jpeg"])
        self.prune(captured)
        prev = self.feeds.get(key)
        # Each event references an exact frame. A paused stream cannot continue
        # creating events, and older events leave the ring with their evidence.
        if tags and (not prev or tags != prev["classes"] or captured - prev["time"] >= STALE_MS
                     or captured - self.crossings.get(key, 0) >= 30_000):
            self.crossings[key] = captured
            self.frames[(key, captured)]["event"] = dict(
                id=f"{key}-{captured}", time=captured, camera=key, zone=payload["zone"],
                kind=tags[0], title="、".join(tags[:3]))
        self.feeds[key] = dict(id=key, zone=payload["zone"], devices=payload["devices"], name=payload["name"],
                               source="camera", state="normal", time=captured, classes=tags, width=width, height=height)

    def camera_events(self, timestamp):
        times = {}
        for camera, at in self.frames:
            times.setdefault(camera, []).append(at)
        events = []
        for item in self.events:
            if item["time"] < timestamp - DAY and item["endedAt"] is not None:
                continue
            # Do not silently substitute a live image or a different camera for evidence.
            stamps = times.get(item["camera"], ())
            i = bisect_left(stamps, item["time"])
            candidates = stamps[max(0, i - 1):i + 1]
            nearest = min(candidates, key=lambda t: abs(t - item["time"]), default=None)
            if nearest is not None and abs(nearest - item["time"]) > FIRE_FRAME_WINDOW:
                nearest = None
            events.append(dict(item, imageAt=nearest))
        return events

    def read(self, gateway_id, view, focus, minutes, at):
        timestamp = now_ms()
        with self.lock:
            self.prune(timestamp)
            is_fire = view == "fire"
            records = self.points if is_fire else self.feeds
            if focus and focus not in records:
                raise ReceiverError(404, "本站未收到该监测对象。")
            # A multi-channel field source signs ids as "<gateway>.<local id>".
            # Gateway ids cannot contain a dot. A fresh frame from east cannot
            # make a stopped camera or detector on west appear connected.
            multi = isinstance(gateway_id, tuple)
            latest = dict.fromkeys(gateway_id if multi else (gateway_id,))
            rows = []
            for row in records.values():
                current = row if 0 <= timestamp - row["time"] < STALE_MS else stale_copy(row)
                if view == "video":
                    current = dict(current, classes=[])
                owner = row["id"].partition(".")[0] if multi else gateway_id
                latest[owner] = max(latest[owner] or 0, row["time"])
                rows.append(dict(current, gatewayId=owner))
            if is_fire:
                events = self.camera_events(timestamp)
            else:
                events = [f["event"] for f in self.frames.values() if view == "vision" and "event" in f]
            channels = [channel_info(key, last, bool(last and 0 <= timestamp - last < STALE_MS))
                        for key, last in latest.items()]
            result = summarize(rows, view, channels, events, timestamp, "ingest")
            if is_fire:
                samples = [v for v in self.history.get(focus, ()) if v[0] >= timestamp - minutes * 60_000]
                result["trend"] = dict(id=focus, minutes=minutes, samples=samples) if focus else None
            else:
                result.update(frame=None, track=None, frameTimes=[])
                if focus:
                    frame = self.frames.get((focus, at if at is not None else records[focus]["time"]))
                    if not frame and at is not None:
                        raise ReceiverError(410, "该帧已超出回看范围。")
                    if frame:
                        if at is not None:
                            result["frameTimes"] = [t for camera, t in self.frames if camera == focus]
                        result["frame"] = dict(frame, boxes=frame["boxes"] if view == "vision" else [])
                        result["frame"].pop("event", None)
            return result


class StationWatch:
    def __init__(self, site):
        self.site = site
        self.field = FieldObservations()
        self.lock = Lock()
        self.cache = {}

    def enabled(self, path):
        release = self.site.project_release
        return bool(self.site.receiver and path in ROUTES and
                    (not release or path[5:] in release.get("modules", ())) and not self.site.legacy_inventory)

    @property
    def accepts_field(self):
        return bool(self.site.receiver and self.site.receiver.ingest
                    and any(self.enabled(path) for path in ROUTES))

    def devices(self):
        inventory = self.site.project_inventory
        return set(inventory["devices"] if inventory else self.site.device_names)

    def receive(self, handler):
        if not self.accepts_field:
            raise ReceiverError(404, "当前站点未开放现场监测。")
        channel = self.site.receiver
        if self.site.multi_gateway:
            channel, raw = GatewayReceiver.authenticate(handler, channel.keys, limit=MAX_MESSAGE)
        else:
            raw = GatewayReceiver.signed_request(handler, channel.gateway.key, limit=MAX_MESSAGE)
        client = channel.gateway
        devices = self.devices()
        try:
            packet = channel.check_binding(decode(raw))
            if (set(packet) != {"customerId", "gatewayId", "mode", "kind", "sentAt", "capturedAt", "payload"}
                    or packet["customerId"] != client.customer_id or packet["gatewayId"] != client.gateway_id
                    or packet["mode"] != "ingest"):
                raise ValueError
            sent, captured = packet["sentAt"], packet["capturedAt"]
            if (type(sent) is not int or type(captured) is not int or not captured <= sent <= now_ms()
                    or not 0 <= now_ms() - captured < STALE_MS):
                raise ValueError
            kind = packet["kind"]
            if ((kind == "fire" and not self.enabled(FIRE))
                    or (kind == "frame" and not (self.enabled(VIDEO) or self.enabled(VISION)))):
                raise ReceiverError(403, "当前项目未开通此监测模块。")
            if self.site.multi_gateway:
                devices &= set(channel.devices)
                prefix = client.gateway_id + "."
                records = packet["payload"] if kind == "fire" else [packet["payload"]]
                if (not isinstance(records, list) or any(
                        not isinstance(row, dict) or not isinstance(row.get("id"), str)
                        or not row["id"].startswith(prefix) or not row["id"][len(prefix):]
                        or (row.get("camera") and (not isinstance(row["camera"], str)
                            or not row["camera"].startswith(prefix))) for row in records)):
                    raise ValueError
            self.field.accept(kind, packet["payload"], captured, devices)
        except (KeyError, TypeError, ValueError, OverflowError, RecursionError):
            raise ReceiverError(400, "现场监测数据、时标或归属无效。") from None
        reply = encode(dict(ok=True, sentAt=sent, capturedAt=captured))
        return reply, signature(client.key, raw, reply)

    def read(self, path, query):
        if not self.enabled(path):
            raise ReceiverError(404, "本站未开通该监测模块。")
        view = ROUTES[path]
        focus, minutes, at = parse_request(view, query)
        receiver = self.site.receiver
        if receiver.ingest:
            owners = tuple(receiver.channels) if self.site.multi_gateway else receiver.gateway.gateway_id
            return self.field.read(owners, view, focus, minutes, at)
        profile = self.site.profile or "enterprise"
        clients = ([channel.gateway for channel in receiver.channels.values()]
                   if self.site.multi_gateway else [receiver.gateway])
        rows, events, channels = [], [], []
        extra = {"trend": None} if view == "fire" else {"track": None, "frame": None, "frameTimes": []}
        devices = self.devices()
        for index, client in enumerate(clients):
            request = dict(profile=profile, index=index, total=len(clients), view=view, focus=focus, minutes=minutes)
            payload, sampled = None, None
            try:
                reply = client.watch_source(request)
                payload, sampled = reply["payload"], reply["sentAt"]
            except GatewayUnavailable:
                pass
            key = client.gateway_id, view
            collection = "sensors" if view == "fire" else "cameras"
            ready = (isinstance(payload, dict) and isinstance(payload.get(collection), list)
                     and isinstance(payload.get("events"), list))
            with self.lock:
                if ready:
                    if key not in self.cache or self.cache[key][0] <= sampled:
                        self.cache[key] = sampled, payload
                else:
                    sampled, payload = self.cache.get(key, (sampled, None))
            channels.append(channel_info(client.gateway_id, sampled, ready))
            if not payload:
                continue
            for item in payload[collection]:
                row = dict(item, gatewayId=client.gateway_id)
                if view != "fire":
                    row["devices"] = [d for d in row["devices"] if d in devices]
                rows.append(row if ready else stale_copy(row))
            events.extend(payload["events"])
            if view == "fire":
                trend = payload.get("trend")
                if trend and trend["id"] == focus and trend["minutes"] == minutes:
                    extra["trend"] = trend
            elif payload.get("track") and payload["track"]["camera"] == focus:
                extra["track"] = payload["track"]
        timestamp = now_ms()
        if focus and not any(row["id"] == focus for row in rows) and all(c["connected"] for c in channels):
            raise ReceiverError(404, "本站没有该监测对象。")
        if at and not timestamp - DAY <= at <= timestamp:
            raise ReceiverError(410, "该帧已超出回看范围。")
        return dict(summarize(rows, view, channels, events, timestamp, "simulation"), **extra)
