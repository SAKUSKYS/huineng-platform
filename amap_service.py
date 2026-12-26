"""Local, limited proxy for the AMap JS API serviceHost endpoints used here."""

from dataclasses import dataclass
from http.client import HTTPException, HTTPSConnection
import json
from os import environ
import re
from urllib.parse import parse_qsl, unquote_to_bytes, urlencode


PREFIX = "/api/_AMapService"
SERVICES = {
    "/v4/map/styles": ("webapi.amap.com", {"style", "id", "type", "platform", "sdk", "version", "v", "output", "callback"}),
    "/v3/assistant/coordinate/convert": ("restapi.amap.com", {"locations", "coordsys", "output", "callback"}),
}
RESPONSE_TYPES = {"application/json", "application/javascript", "text/javascript", "application/octet-stream", "text/plain"}
MAX_PAYLOAD = 4 * 1024 * 1024
CREDENTIAL = re.compile(r"[A-Za-z0-9_-]{16,128}")
CALLBACK = re.compile(r"[A-Za-z_$][A-Za-z0-9_$.]{0,119}")


class MapServiceError(Exception):
    def __init__(self, message, status):
        super().__init__(message)
        self.status = status


@dataclass(frozen=True, repr=False)
class MapCredentials:
    key: str
    security_code: str


def read_configuration(path):
    if "HUINENG_AMAP_KEY" in environ or "HUINENG_AMAP_SECURITY_CODE" in environ:
        key, security_code = environ.get("HUINENG_AMAP_KEY", ""), environ.get("HUINENG_AMAP_SECURITY_CODE", "")
    else:
        try:
            with path.open("rb") as file:
                contents = file.read(4097)
            if len(contents) > 4096:
                return None
            document = json.loads(contents.decode("utf-8-sig"))
            if not isinstance(document, dict):
                return None
            key, security_code = document.get("key"), document.get("securityJsCode")
        except (OSError, ValueError, RecursionError):
            return None
    if not isinstance(key, str) or not isinstance(security_code, str):
        return None
    key, security_code = key.strip(), security_code.strip()
    if not CREDENTIAL.fullmatch(key) or not CREDENTIAL.fullmatch(security_code) or key == security_code:
        return None
    return MapCredentials(key, security_code)


def upstream_request(path, query, credentials):
    tail = path.removeprefix(PREFIX)
    if tail not in SERVICES or path != PREFIX + tail:
        raise MapServiceError("该高德地图服务未启用。", 404)
    host, allowed = SERVICES[tail]
    if len(query) > 5000:
        raise MapServiceError("地图服务查询无效。", 400)
    try:
        parameters = parse_qsl(query, keep_blank_values=True, max_num_fields=24, errors="strict")
    except ValueError:
        raise MapServiceError("地图服务查询无效。", 400) from None
    names = [name for name, _ in parameters]
    if len(set(names)) != len(names) or any(name not in allowed | {"key"} or len(value) > 1800 for name, value in parameters):
        raise MapServiceError("地图服务查询无效。", 400)
    params = dict(parameters)
    if params.get("key", credentials.key) != credentials.key or (
        "callback" in params and not CALLBACK.fullmatch(params["callback"])
    ):
        raise MapServiceError("地图服务查询无效。", 400)
    params["key"] = credentials.key
    params["jscode"] = credentials.security_code
    return host, tail + "?" + urlencode(params)


def proxy(path, query, credentials, local_origin):
    host, target = upstream_request(path, query, credentials)
    connection = HTTPSConnection(host, timeout=5)
    try:
        connection.request("GET", target, headers={"Accept": "application/json, application/javascript, */*",
                                                   "Accept-Encoding": "identity", "Referer": local_origin + "/"})
        upstream = connection.getresponse()
        media_type = upstream.getheader("Content-Type", "").partition(";")[0].strip().lower()
        if upstream.status != 200 or media_type not in RESPONSE_TYPES or upstream.getheader("Content-Encoding", "identity").lower() != "identity":
            raise MapServiceError("高德地图服务暂时不可用。", 502)
        data = upstream.read(MAX_PAYLOAD + 1)
        content = unquote_to_bytes(data)
        decoded = re.sub(rb"\\u00([0-7][0-9a-fA-F])", lambda match: bytes([int(match[1], 16)]), content)
        if len(data) > MAX_PAYLOAD or credentials.security_code.encode("ascii") in decoded:
            raise MapServiceError("高德地图服务暂时不可用。", 502)
        return media_type, data
    except (OSError, HTTPException, ValueError):
        raise MapServiceError("高德地图服务暂时不可用。", 502) from None
    finally:
        connection.close()
