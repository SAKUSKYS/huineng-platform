"""Compare the read-only catalog with the five running local demo services."""

from contextlib import closing
from http.client import HTTPConnection
import json
from urllib.parse import urlencode


def get(port, path, role="operator", params=None):
    target = path + ("?" + urlencode(params) if params else "")
    with closing(HTTPConnection("127.0.0.1", port, timeout=12)) as conn:
        conn.request("GET", target, headers={"X-Role": role})
        with conn.getresponse() as response:
            if response.status != 200:
                raise AssertionError((port, path, response.status))
            return json.load(response)


def check(port):
    entries = get(port, "/api/api-catalog")["items"]
    count = 0
    missing = []
    for item in entries:
        if not item["callable"]:
            continue
        path = item["path"]
        assert item["method"] == "GET" and path.startswith("/api/"), path
        params = {field["key"]: field["default"] for field in item["params"] if field["default"]}
        if path in ("/api/alarm", "/api/alarm-capture", "/api/alarm-scene"):
            events = get(port, "/api/alarms")["events"]
            if path != "/api/alarm":
                events = [event for event in events if event.get("pointId")]
            if not events:
                missing.append(path)
                continue
            params["id"] = events[0]["id"]

        def compare(query, detail=False):
            data = get(port, path, item.get("role", "operator"), query)
            required = set(item["detailFields" if detail else "fields"])
            allowed = required | set(item.get("optionalFields", []))
            actual = set(data)
            assert required <= actual <= allowed, (port, path, "missing", required - actual,
                                                   "undocumented", actual - allowed)
            return data

        data = compare(params)
        count += 1
        if path == "/api/history":
            compare(dict(params, resolution="5m"))
            compare(dict(params, recent="1"))
            count += 2
        if item.get("detailFields"):
            if path == "/api/calculated-points" and not data["canHistory"]:
                continue
            rows = data["items"] if path in ("/api/report-archive", "/api/calculated-points") else data[item["fields"][0]]
            if rows:
                compare({"id": rows[0]["id"]}, detail=True)
                count += 1
    print(port, count, "responses matched", "no data for " + ",".join(missing) if missing else "")


if __name__ == "__main__":
    for port in (18731, 18741, 18751, 18761, 18732):
        check(port)
