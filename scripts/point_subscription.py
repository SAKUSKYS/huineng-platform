"""Opt-in, outbound-only station snapshot relay. No control interface or DB writes."""
import argparse
from contextlib import closing
import hashlib
import hmac
import http.client
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import ssl
import sys
import time
from urllib.parse import urlsplit

if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from gateway.protocol import FRESH_MS

ID = re.compile(r"[a-zA-Z0-9_-]{1,80}")
POINT = re.compile(r"[a-zA-Z0-9_-]{1,80}\.[a-zA-Z0-9_]{1,64}")
TOPIC = re.compile(r"[a-zA-Z0-9_/-]{1,180}")


def compact(item):
    return json.dumps(item, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(",", ":")).encode()


def check(config):
    if not isinstance(config, dict) or set(config) != {"customer", "gateway", "mode", "points", "url", "seconds"}:
        raise ValueError("核对订阅配置字段")
    for key in ("customer", "gateway"):
        if not isinstance(config[key], str) or not ID.fullmatch(config[key]):
            raise ValueError("客户站或网关编号无效")
    if config["mode"] not in ("ingest", "simulation"):
        raise ValueError("需指定采集来源")
    points = config["points"]
    if (not isinstance(points,list) or not 1 <= len(points) <= 64
            or not all(isinstance(p,str) and POINT.fullmatch(p) for p in points)
            or len(set(points)) != len(points)):
        raise ValueError("须明确指定 1 至 64 个不同的测点")
    if type(config["seconds"]) is not int or not 2 <= config["seconds"] <= 3600:
        raise ValueError("周期范围为 2 至 3600 秒")
    address = config["url"]
    if not isinstance(address, str) or any(ord(c) < 33 or ord(c) > 126 for c in address):
        raise ValueError("接收地址无效")
    url = urlsplit(address)
    if (url.scheme not in ("https","mqtts") or not url.hostname or url.port == 0
            or any(x in address for x in ("?","#","@","\\")) or not url.path.startswith("/")):
        raise ValueError("仅支持 HTTPS 或 MQTTS，须有路径，禁止在地址中填写凭据")
    if url.scheme == "mqtts" and not TOPIC.fullmatch(url.path[1:]):
        raise ValueError("请指定固定 MQTT 主题")
    return url


def snapshot(path, config, now):
    source = Path(path).resolve(strict=True)
    with closing(sqlite3.connect(source.as_uri()+"?mode=ro",uri=True,timeout=3)) as db:
        row = db.execute("SELECT frame, received_at, deadline FROM received_stream WHERE gateway=? AND mode=?",
                         (config["gateway"],config["mode"])).fetchone()
    if not row or not row[0]:
        raise ValueError("尚无所选通道的接收帧")
    raw, received, deadline = row
    frame = json.loads(raw)
    if (frame.get("customerId"),frame.get("gatewayId"),frame.get("mode")) != (
            config["customer"],config["gateway"],config["mode"]):
        raise ValueError("接收帧归属不符")
    sent = frame["sentAt"]
    if type(sent) is not int or type(received) is not int or sent > now or received > now:
        raise ValueError("时间无效")
    selected = {}
    for key in config["points"]:
        pair = frame["samples"].get(key)
        if pair is None:
            selected[key] = dict(quality="missing", time=None, value=None, validUntil=None)
            continue
        at, value = pair
        if type(at) is not int or not 0 < at <= sent or type(value) not in (int,float) or not math.isfinite(value):
            raise ValueError("接收帧包含无效读数")
        until = min(deadline, at+FRESH_MS) if deadline else None
        selected[key] = dict(quality="live" if until and now < until else "stale",
                             time=at, value=value, validUntil=until)
    result = dict(schema=1, customer=config["customer"], gateway=config["gateway"], source=config["mode"],
                  sentAt=sent, receivedAt=received, measurements=selected)
    return dict(eventId=hashlib.sha256(compact(result)).hexdigest(), **result)


def webhook(url, item, *, context=None):
    secret = os.environ.get("HN_SUBSCRIPTION_SECRET","").encode()
    if len(secret) < 32:
        raise ValueError("请配置独立的订阅签名密钥")
    payload = compact(item)
    stamp = str(int(time.time()))
    digest = hmac.new(secret, stamp.encode()+b"."+payload, hashlib.sha256).hexdigest()
    with closing(http.client.HTTPSConnection(url.hostname,url.port or 443,timeout=8,context=context)) as conn:
        conn.request("POST",url.path,body=payload,headers={"Content-Type":"application/json",
            "X-HN-Time":stamp,"X-HN-Signature":digest,"Idempotency-Key":item["eventId"]})
        response = conn.getresponse()
        if not 200 <= response.status < 300:
            raise OSError("接收端未确认")


def mqtt(url, item, *, context=None):
    from paho.mqtt import client as mqtt_client
    user, password = os.environ.get("HN_MQTT_USER"),os.environ.get("HN_MQTT_PASSWORD")
    if not user or not password:
        raise ValueError("需要独立 MQTT 发布账号")
    client = mqtt_client.Client(mqtt_client.CallbackAPIVersion.VERSION2, reconnect_on_failure=False)
    client.username_pw_set(user,password)
    client.tls_set_context(context or ssl.create_default_context())
    client.connect(url.hostname,url.port or 8883,keepalive=30)
    try:
        stop = time.monotonic()+8
        while not client.is_connected():
            if time.monotonic() >= stop or client.loop(timeout=.25) != mqtt_client.MQTT_ERR_SUCCESS:
                raise OSError("MQTT 连接未确认")
        info = client.publish(url.path[1:],compact(item),qos=1,retain=False)
        while not info.is_published():
            if time.monotonic() >= stop or client.loop(timeout=.25) != mqtt_client.MQTT_ERR_SUCCESS:
                raise OSError("MQTT 发布未确认")
    finally:
        client.disconnect()


def relay(database, config, previous=None):
    url = check(config)
    item = snapshot(database,config,time.time_ns()//1_000_000)
    if previous != item["eventId"]:
        (webhook if url.scheme == "https" else mqtt)(url,item)
    return item["eventId"]


def main():
    parser = argparse.ArgumentParser(description="站端只读快照订阅，默认仅校验")
    parser.add_argument("database",type=Path)
    parser.add_argument("config",type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--send-once",action="store_true")
    mode.add_argument("--run",action="store_true")
    args = parser.parse_args()
    try:
        if args.config.stat().st_size > 16384:
            raise ValueError("配置超过 16 KiB")
        config = json.loads(args.config.read_text("utf-8-sig"))
        url = check(config)
        if not (args.run or args.send_once):
            item = snapshot(args.database,config,time.time_ns()//1_000_000)
            print(url.scheme,len(item["measurements"]),"个测点，未外发")
            return
        if url.scheme == "mqtts":
            import paho.mqtt.client
    except (ValueError,KeyError,TypeError,OSError,sqlite3.Error,ImportError):
        parser.error("请检查配置、数据库、通道归属及选装依赖")
    previous, delay = None, config["seconds"]
    while True:
        try:
            previous = relay(args.database,config,previous)
            delay = config["seconds"]
            if args.send_once:
                print("快照已确认", previous)
                return
        except (ValueError,TypeError,KeyError,OSError,RuntimeError,sqlite3.Error,http.client.HTTPException):
            if not args.run:
                parser.error("未收到确认，请核对来源、证书及接收端")
            delay = min(max(60,config["seconds"]),delay*2)
            print(f"订阅异常，{delay} 秒后重试最新快照",file=sys.stderr)
        time.sleep(delay)


if __name__ == "__main__":
    main()
