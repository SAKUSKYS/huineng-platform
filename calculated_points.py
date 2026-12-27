"""Station-local derived measurements. Only authenticated gateway snapshots supply values."""
import json
import math
import re
from uuid import uuid4

from gateway.model import MEASURES
from gateway.protocol import FRESH_MS

PATH = "/api/calculated-points"
TOKEN = re.compile(r"\[([a-zA-Z0-9_-]+\.[a-zA-Z0-9_]+)\]|(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)|[()+*/-]|\s+")
MAX_POINTS = 64
WINDOW = 300000


class CalculationError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def ensure_schema(db):
    db.execute("""CREATE TABLE IF NOT EXISTS calculated_point(
        id TEXT PRIMARY KEY, stream INTEGER NOT NULL REFERENCES received_stream(id),
        name TEXT NOT NULL, formula TEXT NOT NULL, version INTEGER NOT NULL,
        updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL) WITHOUT ROWID""")


def _unit(key):
    return MEASURES[key.split(".")[1]][1]


class Formula:
    """Parse a bounded grammar directly into a typed postfix expression, without executing source."""
    def __init__(self, expression, scope):
        if not isinstance(expression, str) or not 1 <= len(expression) <= 256:
            raise CalculationError("公式长度须为 1 至 256 个字符。")
        self.ops, self.keys, self.tokens = [], [], []
        self.scope, self.index = scope, 0
        cursor = 0
        while cursor < len(expression):
            token = TOKEN.match(expression, cursor)
            if not token:
                raise CalculationError(f"第 {cursor + 1} 个字符无法识别，请使用 [测点编号]、数字和四则运算。")
            if not token[0].isspace():
                self.tokens.append(token[0])
            cursor = token.end()
        if not 1 <= len(self.tokens) <= 96:
            raise CalculationError("请输入公式，最多支持 96 个运算项及符号。")
        self.tokens.append("")
        self.unit = self._expression(0)
        if self.tokens[self.index]:
            raise CalculationError("请检查多余的括号或缺少的运算符。")
        if not 1 <= len(self.keys) <= 16:
            raise CalculationError("每条公式须引用 1 至 16 个不同的实际测点。")
        if len({scope[k].stream for k in self.keys}) != 1:
            raise CalculationError("不同采集通道时钟独立，请选用同一网关的测点。")
        self.store = scope[self.keys[0]]

    def _expression(self, minimum):
        op = self.tokens[self.index]
        self.index += 1
        if op in ("+", "-"):
            unit = self._expression(3)
            if op == "-":
                self.ops.append("neg")
        elif op == "(":
            unit = self._expression(0)
            if self.tokens[self.index] != ")":
                raise CalculationError("公式缺少右括号。")
            self.index += 1
        elif op.startswith("["):
            key = op[1:-1]
            if key not in self.scope or key.endswith(".s") or key.partition(".")[2] not in MEASURES:
                raise CalculationError("请选择本站允许查看的数值测点。")
            unit = _unit(key)
            if key not in self.keys:
                self.keys.append(key)
            self.ops.append(key)
        elif op and op[0] in ".0123456789":
            unit = ""
            value = float(op)
            if value > 1e12:
                raise CalculationError("公式常数不能超过一万亿。")
            self.ops.append(value)
        else:
            raise CalculationError("请在运算符两侧填写完整的测点或数字。")
        while True:
            op = self.tokens[self.index]
            rank = {"+": 1, "-": 1, "*": 2, "/": 2}.get(op, -1)
            if rank < minimum:
                return unit
            self.index += 1
            rhs = self._expression(rank + 1)
            self.ops.append(op)
            if op in ("+", "-"):
                if unit != rhs:
                    raise CalculationError("加减两侧的单位必须一致。")
            elif op == "*":
                if unit and rhs:
                    raise CalculationError("只支持乘以无单位系数。")
                unit = unit or rhs
            elif rhs:
                if unit != rhs:
                    raise CalculationError("只支持同单位相除或除以无单位系数。")
                unit = ""

    def calculate(self, values):
        stack = []
        for op in self.ops:
            if isinstance(op, float):
                stack.append(op)
            elif op == "neg":
                stack[-1] = -stack[-1]
            elif op in ("+", "-", "*", "/"):
                b, a = stack.pop(), stack.pop()
                if op == "/" and b == 0:
                    return None, "除数为零"
                value = a+b if op == "+" else a-b if op == "-" else a*b if op == "*" else a/b
                if not math.isfinite(value) or abs(value) > 1e18:
                    return None, "计算结果超出范围"
                stack.append(value)
            else:
                stack.append(float(values[op]))
        return stack[0], ""


def _evaluate(formula, pairs, sent, now):
    times = [pairs[k][0] for k in formula.keys if k in pairs]
    latest = max(times, default=None)
    if len(times) != len(formula.keys):
        return latest, None, "来源缺测"
    if not 0 <= now - sent < formula.store.stale_ms or not all(0 <= now - t < FRESH_MS for t in times):
        return latest, None, "来源已失效"
    if latest - min(times) >= formula.store.stale_ms:
        return latest, None, "来源采样时间差过大"
    value, reason = formula.calculate({k: pairs[k][1] for k in formula.keys})
    return latest, value, reason


def _window(db, formula, now):
    store = formula.store
    keys = formula.keys
    # SQL paths are bound as parameters. Each selected stream has its own sampling clock.
    columns = ", ".join("json_extract(samples, ?)" for _ in keys)
    paths = [f'$."{key}"' for key in keys]
    start = now - WINDOW
    samples = []
    broken = False
    previous = None
    version = None
    versions = iter(db.execute("""SELECT sent,version FROM received_table_version
        WHERE stream=? AND sent BETWEEN ? AND ? ORDER BY sent""", (store.stream, start, now)))
    change = next(versions, None)
    for sent, *row in db.execute(f"""SELECT sent,{columns} FROM received_recent
            CROSS JOIN received_frame USING(stream,sent)
            WHERE stream=? AND sent BETWEEN ? AND ? ORDER BY sent LIMIT 3001""",
            (*paths, store.stream, start, now)):
        while change and change[0] <= sent:
            if previous is not None and version != change[1]:
                broken = True
            version = change[1]
            change = next(versions, None)
        if previous is not None and sent - previous >= store.stale_ms:
            broken = True
        previous = sent
        pairs = {k: (sent, v) if store.mode == "simulation" else json.loads(v)
                 for k, v in zip(keys, row) if v is not None}
        at, value, _ = _evaluate(formula, pairs, sent, sent)
        if value is None or at < start:
            broken = True
            continue
        if samples and at <= samples[-1]["time"]:
            if not broken and at == samples[-1]["time"]:
                # A slower input may have caught up inside the same measurement timestamp.
                samples[-1]["value"] = value
            continue
        samples.append(dict(time=at, value=value, breakBefore=bool(samples and broken)))
        broken = False
    return samples


def _render(db, cache, row, formula, now):
    key, stream, name, expression, version, changed, actor = row
    if stream not in cache:
        gateway, received = db.execute("SELECT gateway, received_at FROM received_stream WHERE id=?",
                                       (stream,)).fetchone()
        cache[stream] = gateway, received, formula.store.latest_frame(db) or {}
    gateway, received, frame = cache[stream]
    sent = frame.get("sentAt", 0)
    pairs = frame.get("samples", {})
    at, value, reason = _evaluate(formula, pairs, sent, now)
    inputs = []
    for k in formula.keys:
        t, v = pairs.get(k, (None, None))
        stale = t is None or not 0 <= now - t < FRESH_MS or not 0 <= now - sent < formula.store.stale_ms
        inputs.append(dict(pointId=k, unit=_unit(k), value=v, sampleTime=t, stale=stale))
    return dict(id=key, version=version, name=name, formula=expression, unit=formula.unit,
                value=value, sampleTime=at, lastReceivedAt=received, stale=bool(reason), reason=reason,
                gatewayId=gateway, source=formula.store.mode, updatedAt=changed, updatedBy=actor, inputs=inputs)


def rule_inputs(db, store, permitted):
    """Versioned, same-stream references. Call only with the caller's physical scope."""
    scope = dict.fromkeys(permitted, store)
    visible = {}
    for key, name, expression, version in db.execute(
            "SELECT id,name,formula,version FROM calculated_point WHERE stream=? ORDER BY id", (store.stream,)):
        try:
            formula = Formula(expression, scope)
        except CalculationError:
            continue
        visible[f"{key}@{version}"] = (name, formula)
    return visible


def request(db, stores, permitted, now, *, manage, history, actor, query_id=None, body=None):
    scope = {k: s for s in stores for k in s.review_scope if k in permitted}
    stored = db.execute("""SELECT id,stream,name,formula,version,updated_at,updated_by
        FROM calculated_point ORDER BY updated_at DESC,id""").fetchall()
    visible = {}
    for row in stored:
        try:
            parsed = Formula(row[3], scope)
        except CalculationError:
            continue  # Removed points and reassigned streams are never disclosed.
        if parsed.store.stream == row[1]:
            visible[row[0]] = row, parsed
    cache = {}
    if query_id is not None:
        if not history:
            raise CalculationError("需要历史分析权限。", 403)
        if query_id not in visible:
            raise CalculationError("未找到该虚拟测点。", 404)
        row, parsed = visible[query_id]
        return dict(generatedAt=now, item=_render(db, cache, row, parsed, now), samples=_window(db, parsed, now))
    if body is not None:
        if not manage:
            raise CalculationError("需要本站测点和组态编辑权限。", 403)
        action = body.get("action")
        fields = {"action", "id", "version"}
        if action in ("preview", "save"):
            fields.update(("name", "formula"))
        if action not in ("delete", "save", "preview") or body.keys() != fields:
            raise CalculationError("请核对虚拟测点的操作及字段。")
        key, version = body["id"], body["version"]
        if type(version) is not int or version < 0:
            raise CalculationError("版本号无效。")
        if key is None:
            if action == "delete" or version != 0:
                raise CalculationError("新建测点的版本号须为 0。")
        elif not isinstance(key, str) or key not in visible:
            raise CalculationError("未找到该虚拟测点。", 404)
        elif visible[key][0][4] != version:
            raise CalculationError("测点已由其他人更新，请刷新后再编辑。", 409)
        if (key and action != "preview" and db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='station_rule'").fetchone()
                and db.execute("SELECT 1 FROM station_rule WHERE instr(condition_set, ?) LIMIT 1",
                               (json.dumps(f"{key}@{version}"),)).fetchone()):
            raise CalculationError("站端规则仍引用当前公式，请先移除对应条件。", 409)
        if action == "delete":
            db.execute("DELETE FROM calculated_point WHERE id=?", (key,))
            del visible[key]
        else:
            name = body["name"]
            if not isinstance(name, str) or not name.isprintable() or len(name.strip()) > 40:
                raise CalculationError("测点名称最多 40 个字符。")
            name = name.strip()
            parsed = Formula(body["formula"], scope)
            row = (key or "", parsed.store.stream, name, body["formula"].strip(), version+1, now, actor)
            if action == "preview":
                return dict(generatedAt=now, item=_render(db, cache, row, parsed, now),
                            samples=_window(db, parsed, now) if history else [])
            if not name:
                raise CalculationError("请填写测点名称。")
            if any(r[0] != key and r[2].casefold() == name.casefold() for r, _ in visible.values()):
                raise CalculationError("已有同名虚拟测点，请更换名称。", 409)
            if not key and len(stored) >= MAX_POINTS:
                raise CalculationError("本站最多配置 64 个虚拟测点。", 409)
            row = (key or "calc-" + uuid4().hex, *row[1:])
            db.execute("""INSERT INTO calculated_point(id,stream,name,formula,version,updated_at,updated_by)
                VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET stream=excluded.stream,
                name=excluded.name, formula=excluded.formula, version=excluded.version,
                updated_at=excluded.updated_at, updated_by=excluded.updated_by""", row)
            visible = {row[0]: (row, parsed), **{k: v for k, v in visible.items() if k != key}}
    return dict(generatedAt=now, canManage=manage, canHistory=history, items=[
        _render(db, cache, row, parsed, now) for row, parsed in visible.values()])
