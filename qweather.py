"""QWeather site weather and solar forecasts, scoped to approximate coordinates."""

from collections import OrderedDict
from datetime import datetime
import gzip
from hashlib import sha256
from http.client import HTTPException, HTTPSConnection
from io import BytesIO
import json
from math import isfinite
import re
from threading import Event, Lock
from time import monotonic, perf_counter
from urllib.parse import urlencode
from zlib import error as CompressionError


HOST = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){1,4}qweatherapi\.com")
KEY = re.compile(r"[A-Za-z0-9_-]{8,256}")
ATTRIBUTION = "https://developer.qweather.com/attribution.html"
MAX_BYTES = 512 * 1024
SUCCESS_TTL = 300
FAILURE_TTL = 25


def read_configuration(path):
    try:
        with path.open('rb') as file:
            raw = file.read(4097)
        if len(raw) > 4096:
            return None
        value = json.loads(raw.decode('utf-8-sig'))
    except (OSError, ValueError, RecursionError):
        return None
    if not isinstance(value, dict):
        return None
    host, key = value.get('apiHost'), value.get('apiKey')
    if not isinstance(host, str) or not isinstance(key, str):
        return None
    host = host.strip().lower().removeprefix('https://')
    key = key.strip()
    return (host, key) if HOST.fullmatch(host) and KEY.fullmatch(key) else None


def value_at(value, *keys):
    for key in keys:
        if not isinstance(value, dict):
            return None
        value = value.get(key)
    return value


def number(value, lower, upper):
    return value if type(value) in (int, float) and lower <= value <= upper else None


def date_time(value):
    if isinstance(value, str) and len(value) <= 35:
        try:
            if datetime.fromisoformat(value).tzinfo is not None:
                return value
        except ValueError:
            pass
    return None


def attributions(source):
    rows = value_at(source, 'metadata', 'attributions')
    entries = [item for item in rows[:12] if isinstance(item, str) and 0 < len(item) <= 240 and item.isprintable()] if isinstance(rows, list) else []
    return list(dict.fromkeys(entries or [ATTRIBUTION]))


def normalize_weather(source):
    description = value_at(source, 'condition', 'text')
    temperature = number(value_at(source, 'temperature', 'value'), -120, 100)
    humidity = number(value_at(source, 'humidity'), 0, 1)
    valid_time = date_time(value_at(source, 'validTime'))
    if not isinstance(description, str) or not 0 < len(description) <= 40 or not description.isprintable() or \
            temperature is None or humidity is None or not valid_time:
        return None
    return {'condition': description, 'temperature': temperature, 'humidity': humidity, 'validTime': valid_time,
            'wind': {'speed': number(value_at(source, 'wind', 'speed', 'value'), 0, 180),
                     'direction': number(value_at(source, 'wind', 'direction', 'degree'), 0, 359),
                     'scale': number(value_at(source, 'wind', 'scale'), 0, 18)}, 'attributions': attributions(source)}


def normalize_solar(source, include_plane):
    collection = value_at(source, 'forecasts')
    if not isinstance(collection, list):
        return None
    forecasts = []
    seen = set()
    for row in collection[:288]:
        when = date_time(value_at(row, 'forecastTime'))
        if not when or when in seen:
            continue
        seen.add(when)
        metrics = {name: number(value_at(row, name, 'value'), 0, 3000) for name in ('ghi', 'dni', 'dhi')}
        metrics['poa'] = number(value_at(row, 'poa', 'global', 'value'), 0, 3000) if include_plane else None
        forecasts.append({'forecastTime': when, **metrics})
    if collection and not forecasts:
        return None
    forecasts.sort(key=lambda row: datetime.fromisoformat(row['forecastTime']))
    return {'attributions': attributions(source), 'forecasts': forecasts}


def qweather_request(host, key, path):
    connection = HTTPSConnection(host, timeout=4)
    try:
        connection.request('GET', path, headers={'Accept': 'application/json', 'Accept-Encoding': 'gzip', 'X-QW-Api-Key': key})
        response = connection.getresponse()
        if response.status != 200:
            return None
        data = response.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            return None
        encoding = response.getheader('Content-Encoding', 'identity').lower()
        if encoding == 'gzip':
            with gzip.GzipFile(fileobj=BytesIO(data)) as stream:
                data = stream.read(MAX_BYTES + 1)
        elif encoding not in ('', 'identity'):
            return None
        if len(data) > MAX_BYTES or key.encode('ascii') in data:
            return None
        payload = json.loads(data)
        return payload if key not in json.dumps(payload, ensure_ascii=False) else None
    except (OSError, ValueError, EOFError, HTTPException, RecursionError, CompressionError):
        return None
    finally:
        connection.close()


class SiteForecasts:
    def __init__(self, configuration):
        self.configuration = configuration
        self.observer = None
        self.cache = OrderedDict()
        self.running = {}
        self.lock = Lock()

    def get(self, location, solar_options=None):
        config = read_configuration(self.configuration)
        if not config:
            return {'status': 'unconfigured'}
        if not location or any(value is None for value in location):
            return {'status': 'unlocated'}
        latitude, longitude = location
        if not isfinite(latitude) or not isfinite(longitude) or not -90 <= latitude <= 90 or not -180 <= longitude <= 180:
            return {'status': 'unlocated'}
        endpoint = 'weather/v1/current' if solar_options is None else 'solarradiation/v1/forecast'
        path = f'/{endpoint}/{latitude:.2f}/{longitude:.2f}'
        path += '?' + urlencode({'lang': 'zh'} if solar_options is None else solar_options)
        host, key = config
        request_key = (host, sha256(key.encode('ascii')).digest(), path)
        with self.lock:
            cached = self.cache.get(request_key)
            if cached and cached[0] > monotonic():
                self.cache.move_to_end(request_key)
                return cached[1]
            pending = self.running.get(request_key)
            if pending is None:
                if len(self.running) >= 4:
                    return {'status': 'unavailable'}
                self.running[request_key] = Event()
        if pending:
            pending.wait(5)
            with self.lock:
                cached = self.cache.get(request_key)
                return cached[1] if cached and cached[0] > monotonic() else {'status': 'unavailable'}

        result = {'status': 'unavailable'}
        source = None
        start = perf_counter()
        try:
            source = qweather_request(host, key, path)
            if solar_options is None:
                weather = normalize_weather(source)
                if weather:
                    result = {'status': 'ok', 'weather': weather}
            else:
                forecast = normalize_solar(source, solar_options.get('extra') == 'poa')
                if forecast:
                    result = {'status': 'ok', 'forecast': forecast}
        finally:
            if self.observer:
                subject = "天气" if solar_options is None else "辐射"
                reason = "查询成功" if result["status"] == "ok" else ("响应字段无效" if source else "服务无有效响应")
                self.observer("weather", start, result["status"] == "ok", reason=subject + reason)
            with self.lock:
                ttl = SUCCESS_TTL if result['status'] == 'ok' else FAILURE_TTL
                self.cache[request_key] = (monotonic() + ttl, result)
                self.cache.move_to_end(request_key)
                while len(self.cache) > 128:
                    self.cache.popitem(last=False)
                self.running.pop(request_key).set()
        return result
