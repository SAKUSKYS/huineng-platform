"""Site-scoped, versioned simulation point tables. The gateway owns the revisions."""

from gateway.model import DEVICE_NAMES, MEASURES, POINT_IDS
from gateway.point_table import EDITABLE, model_signature


class ModelError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def model_available(server):
    receiver = server.receiver
    return bool(receiver and not receiver.ingest and not server.legacy_inventory
                and receiver.gateway.mode == server.monitoring.mode == "simulation"
                and receiver.gateway.customer_id == server.instance_id
                and (server.project_release or {}).get("mode", "demo") == "demo"
                and server.store.point_ids.intersection(EDITABLE, server.monitoring.review_scope))


def _check(state, allowed):
    if not state["ok"]:
        raise ModelError(state["error"], state["status"])
    if any(e["pointId"] not in allowed for e in state["entries"]):
        raise ModelError("网关版本包含本站范围外的点位，请核对项目绑定。", 409)


def _command(body, actor, allowed):
    action = body.get("action")
    if (action not in ("publish", "rollback") or body.keys() !=
            {"action", "requestId", "expectedVersion", "note", "version" if action == "rollback" else "entries"}):
        raise ModelError("点表操作或字段不正确。")
    note = body["note"]
    if not isinstance(note, str) or not note.isprintable() or not 1 <= len(note.strip()) <= 120:
        raise ModelError("请填写 1 至 120 字的变更原因。")
    if action == "publish":
        entries = body["entries"]
        if not isinstance(entries, list) or any(
                not isinstance(e, dict) or not isinstance(e.get("pointId"), str)
                or e["pointId"] not in allowed for e in entries):
            raise ModelError("仅可调整本站开放的模拟量。")
    return dict(body, actor=actor, note=note.strip())


def station_models(server, body, actor):
    if not model_available(server):
        raise ModelError("本站未开放仿真点表。", 404)
    client = server.receiver.gateway
    scope = server.store.point_ids & server.monitoring.review_scope
    editable = scope.intersection(EDITABLE)
    command = _command(body, actor, editable) if body is not None else None
    state = client.point_table({"action": "status"})
    editable = editable.intersection(state.get("editable", ()))
    _check(state, editable)
    if command:
        if command["action"] == "rollback" and any(
                record["version"] == command["version"] and any(
                    e["pointId"] not in editable for e in record["entries"]) for record in state["history"]):
            raise ModelError("该版本不适用于本站当前点表。", 409)
        if any(e["pointId"] not in editable for e in command.get("entries", ())):
            raise ModelError("站端与网关的可编辑点表不一致。", 409)
        # The gateway performs the version check atomically with the write.
        # Do not short-circuit retries here: a committed response may have been lost.
        state = client.point_table(command)
        _check(state, editable)
    grouped = {}
    for point in POINT_IDS:
        if point in scope:
            device, measure = point.split(".")
            name, unit = MEASURES[measure]
            grouped.setdefault(device, []).append(dict(pointId=point, name=name, unit=unit,
                                                       editable=point in editable))
    models = []
    for device, points in grouped.items():
        # A schema fingerprint remains stable when only calibration changes.
        schema = model_signature(points)
        models.append(dict(deviceId=device, name=DEVICE_NAMES[device], schema=schema, points=points))
    # A partial model (e.g. a feeder without workshop data) has a different
    # fingerprint. Do not present the full gateway's fingerprint as a match.
    full = {d for d in grouped if all(p in scope for p in POINT_IDS if p.startswith(d + "."))}
    history = [dict(r, schemas={d: s for d, s in r["schemas"].items() if d in full})
               for r in state["history"] if all(e["pointId"] in editable for e in r["entries"])]
    return dict(gatewayId=client.gateway_id, version=state["version"], models=models,
                entries=state["entries"], history=history, conflict=state.get("conflict"))
