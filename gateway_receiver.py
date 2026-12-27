"""Receive signed loopback frames and present committed station readings."""

from contextlib import closing
from hmac import compare_digest
import logging
import re
import sqlite3
from threading import Event, Lock, Thread

from gateway.client import GatewayUnavailable
from gateway.model import DEVICE_NAMES, MEASURES, POINT_IDS
from gateway.protocol import (FRESH_MS, MAX_BATCH_BYTES, SCENARIOS, SIGNATURE, decode, encode,
                              now_ms, signature, valid_reading)
from monitoring import CURRENT_RULES
from received_samples import RETENTION, ReceivedSamples
from service_health import local_request


PROBE_PATH = "/internal/telemetry-probe"
PUSH_PATH = "/internal/telemetry"
BACKFILL_PATH = "/internal/telemetry-backfill"
MAX_BACKFILL_BYTES = 256 * 1024
MAX_BACKFILL_FRAMES = 12
STALE_MS = 8_000
ENERGY_BOUNDS = {
    "solarKw": (0, 1e9), "loadKw": (0, 1e9), "batteryKw": (-1e9, 1e9),
    "gridKw": (-1e9, 1e9), "soc": (0, 100),
}


class ReceiverError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def format_snapshot(timestamp, scenario, samples, missing_time, source=None, *, point_ids=POINT_IDS,
                    device_names=DEVICE_NAMES):
    points = []
    for point_id in point_ids:
        device, measure = point_id.split(".")
        name, unit = MEASURES[measure]
        sample_time, value = samples.get(point_id, (missing_time, None))
        quality = "good"
        if value is None:
            quality = "stale"
        elif point_id in CURRENT_RULES and value > CURRENT_RULES[point_id][0]:
            quality = "alarm"
        points.append({
            "id": point_id,
            "name": name,
            "device": device_names[device],
            "unit": unit,
            "value": value,
            "quality": quality,
            "time": sample_time,
        })
    result = {"scenario": scenario, "timestamp": timestamp, "points": points}
    if source is not None:
        result["source"] = source
    return result


class GatewayReceiver:
    def __init__(self, documents, client, interval_ms, *, device_names=None, point_ids=POINT_IDS, route=None):
        if type(interval_ms) is not int or not 0 < interval_ms < STALE_MS:
            raise ValueError("网关推送周期无效。")
        self.gateway = client
        self.interval_ms = interval_ms
        self.ingest = client.mode == "ingest"
        self.binding_digest = route if self.ingest else None
        self.path = documents.path
        self.device_names = DEVICE_NAMES if device_names is None else device_names
        self.devices = tuple(device_names or ())
        self.point_ids = point_ids
        self.monitoring = ReceivedSamples(documents, client.gateway_id, client.mode, stale_ms=STALE_MS, gateway=client,
                                          devices=self.devices, point_ids=point_ids, route=route)
        self.station_dispatch = None
        self.station_control = None
        self.scenario_lock = Lock()
        self.status_lock = Lock()
        self.field_status = None
        self.stop = Event()
        self.watchdog = Thread(target=self.watch, name=f"collector-{client.customer_id}", daemon=True)

    def start(self):
        self.watchdog.start()

    def close(self):
        self.stop.set()
        if self.watchdog.ident is not None:
            self.watchdog.join()

    def watch(self):
        while not self.stop.wait(2):
            try:
                self.monitoring.check_timeout(now_ms())
            except sqlite3.Error:
                logging.exception("暂时无法检查网关推送超时")
            if self.station_dispatch is not None:
                try:
                    self.station_dispatch.process()
                except Exception:
                    # Notification processing must not stop the timeout watchdog.
                    logging.exception("暂时无法分配站端通知，将在下一周期重试")
            if self.station_control is not None:
                try:
                    self.station_control.process()
                except Exception:
                    logging.exception("暂时无法核对开关操作结果，将在下一周期重试")

    def check_binding(self, frame):
        if self.binding_digest is not None:
            if not isinstance(frame, dict) or frame.get("bindingDigest") != self.binding_digest:
                raise ValueError
            # Only process a decoded, authenticated copy, never the signed bytes.
            frame = dict(frame)
            del frame["bindingDigest"]
        return frame

    def validate(self, frame, *, backfill_at=None):
        frame = self.check_binding(frame)
        if (not isinstance(frame, dict)
                or set(frame) - {"energy", "pointTableVersion"} != {
                    "gatewayId", "customerId", "mode", "scenario", "sentAt", "samples"}
                or frame["customerId"] != self.gateway.customer_id or frame["gatewayId"] != self.gateway.gateway_id
                or frame["mode"] != self.gateway.mode):
            raise ValueError
        scenario, sent, samples = frame["scenario"], frame["sentAt"], frame["samples"]
        if self.devices and ("energy" in frame or "pointTableVersion" in frame or
                             (not self.ingest and scenario not in ("normal", "offline"))):
            raise ValueError
        if "pointTableVersion" in frame:
            version = frame["pointTableVersion"]
            if self.ingest or type(version) is not int or not 1 <= version <= 2**53 - 1:
                raise ValueError
        if type(sent) is not int or sent <= 0 or not isinstance(samples, dict):
            raise ValueError
        if backfill_at is None:
            if not 0 <= now_ms() - sent < STALE_MS:
                raise ValueError
        elif not 0 <= backfill_at - sent < RETENTION:
            raise ValueError
        if self.ingest:
            if scenario is not None:
                raise ValueError
        elif (not isinstance(scenario, str) or scenario not in SCENARIOS
              or samples.keys() != (set() if scenario == "offline" else self.monitoring.catalog)):
            raise ValueError
        if "energy" in frame:
            energy = frame["energy"]
            if (self.ingest or scenario == "offline" or not isinstance(energy, dict)
                    or energy.keys() != ENERGY_BOUNDS.keys()):
                raise ValueError
            for key, (low, high) in ENERGY_BOUNDS.items():
                if type(energy[key]) not in (int, float) or not low <= energy[key] <= high:
                    raise ValueError
        for point, pair in samples.items():
            if (not isinstance(pair, list) or len(pair) != 2 or type(pair[0]) is not int
                    or pair[0] <= 0 or not 0 <= sent - pair[0] < FRESH_MS
                    or (not self.ingest and pair[0] != sent)
                    or not valid_reading(point, pair[1], devices=self.devices)):
                raise ValueError

    @staticmethod
    def signed_request(handler, key, *, limit=MAX_BATCH_BYTES):
        return GatewayReceiver.authenticate(handler, {key: None}, limit=limit)[1]

    @staticmethod
    def authenticate(handler, channels, *, limit=MAX_BATCH_BYTES):
        """Choose a channel by its authenticated request, never by an untrusted JSON field."""
        headers = handler.headers
        if (not local_request(handler) or "Origin" in headers or "Sec-Fetch-Site" in headers
                or "Cookie" in headers):
            raise ReceiverError(403, "仅限本机采集程序访问。")
        lengths = headers.get_all("Content-Length", [])
        if ("Transfer-Encoding" in headers or len(lengths) != 1 or not lengths[0].isascii()
                or not lengths[0].isdigit() or len(lengths[0]) > 10
                or len(headers.get_all("Content-Type", [])) != 1
                or headers.get_content_type() != "application/json"):
            raise ReceiverError(400, "推送请求格式无效。")
        length = int(lengths[0])
        if length > limit:
            raise ReceiverError(413, "批次超出大小限制。")
        handler.connection.settimeout(3)
        raw = handler.rfile.read(length)
        if len(raw) != length:
            raise ReceiverError(400, "推送请求不完整。")
        signed = headers.get_all(SIGNATURE, [])
        if len(signed) == 1 and signed[0].isascii():
            for key, channel in channels.items():
                if compare_digest(signed[0], signature(key, raw)):
                    return channel, raw
        raise ReceiverError(401, "推送凭证无效。")

    def probe(self, handler):
        """Check the binding and return the challenge without accepting a reading or refreshing liveness."""
        return self._probe(self.signed_request(handler, self.gateway.key, limit=1024))

    def _probe(self, raw):
        try:
            data = self.check_binding(decode(raw))
            if (data.keys() != {"customerId", "gatewayId", "mode", "sentAt", "nonce"}
                    or data["customerId"] != self.gateway.customer_id
                    or data["gatewayId"] != self.gateway.gateway_id or data["mode"] != self.gateway.mode
                    or type(data["sentAt"]) is not int or not 0 <= now_ms() - data["sentAt"] < STALE_MS
                    or not isinstance(data["nonce"], str) or not re.fullmatch(r"[0-9a-f]{32}", data["nonce"])):
                raise ValueError
        except (ValueError, TypeError, RecursionError, OverflowError):
            raise ReceiverError(400, "请核对站点、网关、采集模式和两端时钟。") from None
        reply = encode({"ok": True, "nonce": data["nonce"], "sentAt": data["sentAt"]})
        return reply, signature(self.gateway.key, raw, reply)

    @staticmethod
    def _decode_status(status, sent):
        if (not isinstance(status, dict) or status.keys() != {
                "pending", "oldestAt", "latestAt", "bytes", "replayed", "expired", "lastReplayAt", "retries", "healthy"}
                or type(status["healthy"]) is not bool or type(sent) is not int
                or any(type(status[k]) is not int or not 0 <= status[k] <= 2**53 - 1
                       for k in ("pending", "bytes", "replayed", "expired", "retries"))
                or any(status[k] is not None and (type(status[k]) is not int or not 0 < status[k] <= sent)
                       for k in ("oldestAt", "latestAt", "lastReplayAt"))
                or bool(status["pending"]) != bool(status["bytes"])
                or bool(status["pending"]) != bool(status["oldestAt"])
                or bool(status["pending"]) != bool(status["latestAt"])
                or (status["pending"] and status["oldestAt"] > status["latestAt"])):
            raise ValueError
        return dict(status, reportedAt=sent, enabled=True, paused=False, error=None)

    def receive(self, handler):
        return self._receive(self.signed_request(handler, self.gateway.key))

    def _receive(self, raw):
        try:
            frame = decode(raw)
            status = (self._decode_status(frame.pop("fieldStatus"), frame.get("sentAt"))
                      if self.ingest and "fieldStatus" in frame else None)
            self.validate(frame)
        except (ValueError, TypeError, RecursionError, OverflowError):
            raise ReceiverError(400, "推送批次、时间或测点值无效。") from None
        if not self.monitoring.accept(frame, received=now_ms()):
            raise ReceiverError(409, "推送批次的时间冲突或早于已接收的样本。")
        if status:
            with self.status_lock:
                if not self.field_status or status["reportedAt"] >= self.field_status["reportedAt"]:
                    self.field_status = status
        reply = encode({"ok": True, "sentAt": frame["sentAt"]})
        return reply, signature(self.gateway.key, raw, reply)

    def receive_backfill(self, handler):
        return self._receive_backfill(self.signed_request(handler, self.gateway.key, limit=MAX_BACKFILL_BYTES))

    def _receive_backfill(self, raw):
        received = now_ms()
        try:
            envelope = decode(raw)
            if (envelope.keys() != {"gatewayId", "customerId", "mode", "sentAt", "frames"}
                    or envelope["mode"] != self.gateway.mode
                    or envelope["customerId"] != self.gateway.customer_id
                    or envelope["gatewayId"] != self.gateway.gateway_id):
                raise ValueError
            sent, frames = envelope["sentAt"], envelope["frames"]
            if (type(sent) is not int or sent <= 0 or not 0 <= received - sent < STALE_MS
                    or not isinstance(frames, list) or not 1 <= len(frames) <= MAX_BACKFILL_FRAMES):
                raise ValueError
            accepted = []
            for frame in frames:
                self.validate(frame, backfill_at=received)
                at = frame["sentAt"]
                if at > sent or (accepted and at <= accepted[-1]):
                    raise ValueError
                accepted.append(at)
        except (ValueError, TypeError, RecursionError, OverflowError):
            raise ReceiverError(400, "补传批次、时间或测点值无效。") from None
        review = self.monitoring.review_backfill(frames, received)
        if not review:
            raise ReceiverError(409, "补传帧与已接收的数据冲突，或缺少后续实时帧。")
        reply = encode({"ok": True, "sentAt": sent, "accepted": accepted, "pointReview": review})
        return reply, signature(self.gateway.key, raw, reply)

    def read_at(self, timestamp, frame, *, last_valid=None):
        sent = frame["sentAt"] if frame else None
        connected = sent is not None and 0 <= timestamp - sent < STALE_MS
        samples = {}
        if frame:
            for point, (at, value) in frame["samples"].items():
                fresh = connected and 0 <= timestamp - at < FRESH_MS
                samples[point] = (at, value if fresh else None)
        scenario = "offline"
        if any(value is not None for _, value in samples.values()):
            scenario = "normal" if self.ingest else frame["scenario"]
        # Reporting time belongs to the source even after the gateway stops.
        # An offline simulation frame explicitly marks all points unavailable.
        # A stored, pre-upgrade frame cannot date points added to the catalog later.
        missing_time = sent if frame and frame["scenario"] == "offline" else 0
        result = format_snapshot(sent or 0, scenario, samples, missing_time, self.gateway.mode,
                                 point_ids=self.point_ids, device_names=self.device_names)
        if last_valid is not None:
            # Link status takes precedence over individual device timeouts.
            # Only the current frame supplies value, quality and time.
            unavailable = None
            if sent is None:
                unavailable = "waiting"
            elif timestamp < sent:
                unavailable = "clockSkew"
            elif not connected:
                unavailable = "gatewayTimeout"
            elif frame["scenario"] == "offline":
                unavailable = "deviceOffline"
            for point in result["points"]:
                last = last_valid.get(point["id"])
                point["lastValid"] = dict(time=last[0], value=last[1]) if last else None
                reason = unavailable
                if reason is None and point["value"] is None:
                    if not last:
                        reason = "neverReported"
                    elif timestamp - last[0] >= FRESH_MS:
                        reason = "sampleExpired"
                    else:
                        reason = "missing"
                point["staleReason"] = reason
        result["energy"] = ({"timestamp": sent, **frame["energy"]}
                            if connected and "energy" in frame else None)
        result["delivery"] = {
            "gatewayId": self.gateway.gateway_id, "mode": self.gateway.mode,
            "intervalMs": self.interval_ms, "staleMs": STALE_MS, "freshMs": FRESH_MS,
            "connected": connected, "sentAt": sent,
        }
        if frame and "pointTableVersion" in frame:
            result["delivery"]["pointTableVersion"] = frame["pointTableVersion"]
        return result

    def snapshot(self, scenario=None):
        if scenario is None:
            return self.committed()
        if self.ingest:
            raise ReceiverError(409, "设备上报模式不支持运行工况。")
        # The gateway posts back on a separate HTTP thread before acknowledging
        # the command. Hold neither the database nor an ingestion lock here.
        with self.scenario_lock:
            try:
                sent = self.gateway.set_scenario(scenario)
            except GatewayUnavailable:
                raise ReceiverError(503, "采集网关未确认场景切换。") from None
            result = self.committed()
            delivery = result["delivery"]
            if (not delivery["connected"] or delivery["sentAt"] < sent
                    or result["scenario"] != scenario):
                raise ReceiverError(503, "尚未收到对应场景的网关推送。")
            return result

    def committed(self):
        with closing(sqlite3.connect(self.path.as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
            db.execute("BEGIN")
            frame = self.monitoring.latest_frame(db)
            last_valid = self.monitoring.last_valid(db, frame)
            stats = self.monitoring.stats(db)
        result = self.read_at(now_ms(), frame, last_valid=last_valid)
        result["delivery"].update(stats)
        return result
