"""Independent authenticated push channels sharing a station database and read API."""

from gateway.catalog import PROFILES, point_ids, queue_route, template_id, validate_inventory
from gateway.client import GatewayClient
from gateway.model import LEGACY_DEVICE_NAMES
from gateway_receiver import GatewayReceiver, MAX_BACKFILL_BYTES, ReceiverError, STALE_MS
from gateway.protocol import now_ms
from monitoring import DAY
from received_samples import RETENTION, power_summary


class ChannelSamples:
    """Route each point to one stream. Never collapse different clocks into a live sample."""

    stale_ms = STALE_MS

    def __init__(self, channels, profile):
        self.mode = next(iter(channels.values())).gateway.mode
        self.storage = profile == "storage"
        self.distribution = profile == "distribution"
        self.device_names = {device: name for channel in channels.values()
                             for device, name in channel.device_names.items()}
        self.stores = {key: channel.monitoring for key, channel in channels.items()}
        self.read = next(iter(self.stores.values())).read
        self.by_point = {p: store for store in self.stores.values() for p in store.catalog}
        self.set_scope(frozenset(self.by_point))

    def set_scope(self, scope):
        self.point_scope = scope
        for store in self.stores.values():
            store.point_scope = store.review_scope = scope & store.catalog
            store.demo_incomer = self.distribution and self.mode == "simulation" and "in1.p" in store.point_scope

    def latest_frame(self, db=None):
        with self.read(db) as conn:
            if db is None:
                conn.execute("BEGIN")
            frames = {key: store.latest_frame(conn) for key, store in self.stores.items()}
        sent = max((frame["sentAt"] for frame in frames.values() if frame), default=None)
        return {"channels": frames, "sentAt": sent} if sent else None

    def last_valid(self, db, frame):
        frames = frame["channels"] if frame else {}
        return {p: pair for key, store in self.stores.items()
                for p, pair in store.last_valid(db, frames.get(key)).items()}

    def stats(self, db=None):
        with self.read(db) as conn:
            if db is None:
                conn.execute("BEGIN")
            rows = {key: store.stats(conn) for key, store in self.stores.items()}
        return dict(frames=sum(row["frames"] for row in rows.values()), channels=rows,
                    firstSampleAt=min((r["firstSampleAt"] for r in rows.values() if r["firstSampleAt"]), default=None),
                    lastReceivedAt=max((r["lastReceivedAt"] for r in rows.values() if r["lastReceivedAt"]), default=None))

    def point_window(self, end, includes_point):
        windows = [store.point_window(end, includes_point) for store in self.stores.values()]
        return dict(windows[0], points={p: row for window in windows for p, row in window["points"].items()})

    def _owner(self, point):
        if point not in self.point_scope:
            raise ValueError("测点不属于本站。")
        return self.by_point[point]

    def history_statistics(self, point, unit, days, date, now, *, hour=None):
        return self._owner(point).history_statistics(point, unit, days, date, now, hour=hour)

    def history(self, point, unit, hours, timestamp, **options):
        owner = self._owner(point)
        result = owner.history(point, unit, hours, timestamp, **options)
        result["gatewayId"] = owner.gateway.gateway_id
        if point.endswith(".p") and hours >= 24:
            rows = owner.power_rows(point, timestamp - 2 * DAY - STALE_MS, timestamp)
            totals = power_summary(rows, timestamp, STALE_MS, storage=self.storage)
            result.update(today=totals["today"], yesterday=totals["yesterday"])
        return result

    def daily_samples(self, point, start):
        # Include both sides of midnight to integrate only the in-day part.
        rows = self._owner(point).power_rows(point, start - STALE_MS, start + DAY + STALE_MS)
        return [dict(time=at, value=value) for at, value in rows]

    def station_totals(self, point, timestamp):
        if self.distribution:
            # The incomer already measures downstream feeders. Summing meters
            # would also double-count the transformer and high-voltage line.
            return self._owner("in1.p").station_totals("in1.p", timestamp)
        totals = [power_summary(self._owner(p).power_rows(p, timestamp - RETENTION, timestamp), timestamp, STALE_MS,
                                storage=self.storage)
                  for p in sorted(self.point_scope) if p.endswith(".p")]

        def aggregate(period):
            result = {}
            for key in ("energyKwh", "chargeKwh", "dischargeKwh"):
                values = [entry[period][key] for entry in totals if entry[period][key] is not None]
                result[key] = round(sum(values), 3) if values else None
            return dict(result, coverage=sum(entry[period]["coverage"] for entry in totals) / len(totals))

        return dict(today=aggregate("today"), yesterday=aggregate("yesterday"),
                    trend=[round(sum(values), 3) if None not in values else None
                           for values in zip(*(entry["trend"] for entry in totals))])

    def owns_alarm(self, alarm_id, db=None):
        return any(store.owns_alarm(alarm_id, db) for store in self.stores.values())

    def active_alarms(self, db, station):
        events = [event for store in self.stores.values() for event in store.active_alarms(db, station)]
        self._label_devices(events)
        return sorted(events, key=lambda event: event["start"], reverse=True)

    def _label_devices(self, events):
        for event in events:
            if event.get("pointId"):
                event["device"] = self.device_names[event["pointId"].partition(".")[0]]

    def alarms(self, timestamp):
        events = [dict(event, gatewayId=key) for key, store in self.stores.items()
                  for event in store.alarms(timestamp)["events"]]
        self._label_devices(events)
        return dict(source=self.mode, transport="push",
                    events=sorted(events, key=lambda event: event["start"], reverse=True))


class MultiGatewayReceiver:
    """One station, one source mode. Each channel has its own clock, key and watchdog."""

    supports_field_bindings = True
    supports_distribution_bindings = True

    def __init__(self, documents, customer_id, config):
        configs = config["channels"]
        if not isinstance(configs, list) or not configs or not all(isinstance(row, dict) for row in configs):
            raise ValueError("未指定有效的采集通道。")
        self.ingest = config.get("mode") == "ingest"
        mode = "ingest" if self.ingest else "simulation"
        if len(configs) > 64 or any(row.get("mode", "simulation") != mode for row in configs):
            raise ValueError("各网关须使用相同的采集模式，最多 64 路。")
        self.path = documents.path
        self.channels = {}
        self.keys = {}
        self.bindings = []
        self.profile = None
        ports = set()
        for row in configs:
            client = GatewayClient(customer_id, row)
            devices, bindings = row.get("devices"), row.get("bindings")
            if self.ingest:
                from gateway.catalog import field_bindings
                field_bindings(bindings, client.gateway_id)
            if (row.get("push", True) is not True or client.gateway_id in self.channels
                    or client.key in self.keys or (not self.ingest and client.port in ports)):
                raise ValueError("数据推送通道必须使用独立的网关编号、端口和密钥。")
            if self.profile is None and isinstance(devices, list) and devices:
                model = template_id(devices[0])
                self.profile = ("distribution" if model in LEGACY_DEVICE_NAMES else
                                next((p for p, code in PROFILES.items() if model == code), None))
            if self.profile is None:
                raise ValueError("采集通道需要配电、光伏或储能设备。")
            validate_inventory(dict(siteId=customer_id, name=customer_id, devices=devices,
                                    bindings=bindings, excludePoints=[]), self.profile)
            if any(item["gatewayId"] != client.gateway_id for item in bindings):
                raise ValueError("设备绑定与采集通道不匹配。")
            names = {item["deviceId"]: item["name"] for item in bindings}
            if names.keys() & {item["deviceId"] for item in self.bindings}:
                raise ValueError("同一设备不能分配给多个网关。")
            self.bindings.extend(bindings)
            channel = GatewayReceiver(documents, client, row.get("intervalMs", 2000),
                                      device_names=names, point_ids=point_ids(devices), route=queue_route(bindings))
            ports.add(client.port)
            self.channels[client.gateway_id] = self.keys[client.key] = channel
        primary = next(iter(self.channels.values()))
        self.gateway = primary.gateway
        self.interval_ms = primary.interval_ms
        if self.gateway.gateway_id != config["id"]:
            raise ValueError("主网关与首个通道不匹配。")
        self.point_ids = tuple(p for channel in self.channels.values() for p in channel.point_ids)
        self.monitoring = ChannelSamples(self.channels, self.profile)

    def start(self):
        for channel in self.channels.values():
            channel.start()

    def close(self):
        for channel in self.channels.values():
            channel.close()

    def receive(self, handler):
        if self.ingest:
            from gateway.catalog import MAX_FIELD_BYTES
            channel, raw = GatewayReceiver.authenticate(handler, self.keys, limit=MAX_FIELD_BYTES)
        else:
            channel, raw = GatewayReceiver.authenticate(handler, self.keys)
        return channel._receive(raw)

    def receive_backfill(self, handler):
        channel, raw = GatewayReceiver.authenticate(handler, self.keys, limit=MAX_BACKFILL_BYTES)
        return channel._receive_backfill(raw)

    def probe(self, handler):
        channel, raw = GatewayReceiver.authenticate(handler, self.keys, limit=1024)
        return channel._probe(raw)

    def read_at(self, timestamp, frame, *, last_valid=None, stats=None):
        frames = frame["channels"] if frame else {}
        points, deliveries = [], []
        for key, channel in self.channels.items():
            snapshot = channel.read_at(timestamp, frames.get(key), last_valid=last_valid)
            points.extend(dict(p, gatewayId=key) for p in snapshot["points"])
            delivery = dict(snapshot["delivery"], devices=list(channel.devices))
            if stats:
                delivery.update(stats["channels"][key])
            deliveries.append(delivery)
        sent = frame["sentAt"] if frame else None
        delivery = dict(deliveries[0], sentAt=sent, connected=any(item["connected"] for item in deliveries))
        delivery.pop("devices")
        if stats:
            delivery.update(stats)
        delivery["channels"] = deliveries
        scenario = "normal" if any(p["value"] is not None for p in points) else "offline"
        return dict(scenario=scenario, timestamp=sent or 0, source=self.gateway.mode,
                    points=points, energy=None, delivery=delivery)

    def snapshot(self, scenario=None):
        if scenario is not None:
            raise ReceiverError(409, "请按网关分别暂停或恢复网关上报。")
        return self.committed()

    def committed(self):
        with self.monitoring.read() as db:
            db.execute("BEGIN")
            frame = self.monitoring.latest_frame(db)
            last_valid = self.monitoring.last_valid(db, frame)
            stats = self.monitoring.stats(db)
        return self.read_at(now_ms(), frame, last_valid=last_valid, stats=stats)
