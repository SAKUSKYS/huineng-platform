"""Only connects to ephemeral TLS loopback listeners."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timezone, timedelta
import hashlib
import hmac
import importlib.util
import ipaddress
import json
import os
from pathlib import Path
import secrets
import socket
import sqlite3
import ssl
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

from scripts import point_subscription as sub


class SubscriptionTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.source = self.root / "test.db"
        self.config = dict(customer="park",gateway="east",mode="ingest",seconds=10,
                           points=["in1.p","in1.u"],url="https://collector.invalid/path")
        frame = dict(customerId="park",gatewayId="east",mode="ingest",sentAt=10000,
                     samples={"in1.p":[9999,0],"private.i":[9999,2000]})
        with closing(sqlite3.connect(self.source)) as db:
            db.execute("CREATE TABLE received_stream(gateway,mode,frame,received_at,deadline)")
            db.execute("INSERT INTO received_stream VALUES('east','ingest',?,10001,14000)",(json.dumps(frame),))
            db.commit()

    def test_scope_age_and_acknowledgment(self):
        before = self.source.read_bytes()
        item = sub.snapshot(self.source,self.config,11000)
        self.assertNotIn(b"private",sub.compact(item))
        self.assertEqual(item["measurements"]["in1.p"]["value"],0)
        self.assertEqual(item["measurements"]["in1.u"]["quality"],"missing")
        self.assertEqual(item["measurements"]["in1.p"]["quality"],"live")
        stale = sub.snapshot(self.source,self.config,14000)
        self.assertEqual(stale["measurements"]["in1.p"]["quality"],"stale")
        self.assertNotEqual(stale["eventId"],item["eventId"])
        with patch.object(sub,"webhook",side_effect=[OSError(),None]) as post:
            with self.assertRaises(OSError):
                sub.relay(self.source,self.config)
            previous = sub.relay(self.source,self.config)
            self.assertEqual(previous,sub.relay(self.source,self.config,previous))
            self.assertEqual(post.call_count,2)
        self.assertEqual(before,self.source.read_bytes())
        for extra in [dict(customer="other"),dict(mode="simulation"),dict(gateway="other")]:
            with self.assertRaises(ValueError):
                sub.snapshot(self.source,dict(self.config,**extra),11000)

    def test_bad_config(self):
        for url in ("http://example.invalid/a","mqtt://example.invalid/t","mqtts://example.invalid/+",
                    "https://user@host/x","https://host/x?secret=y","mqtts://host/#","https://host:0/"):
            with self.assertRaises(ValueError):
                sub.check(dict(self.config,url=url))
        for extra in [dict(points=[]),dict(points=["*"]),dict(points=["a.b"]*2),dict(seconds=True),
                      dict(password="forbidden")]:
            with self.assertRaises(ValueError):
                sub.check(dict(self.config,**extra))

    def listener(self, handler):
        if not importlib.util.find_spec("cryptography"):
            self.skipTest("loopback TLS test requires cryptography")
        from cryptography import x509
        from cryptography.hazmat.primitives import serialization, hashes
        from cryptography.hazmat.primitives.asymmetric import ec
        key = ec.generate_private_key(ec.SECP256R1())
        now = datetime.now(timezone.utc)
        name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME,"localhost")])
        cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
                .public_key(key.public_key()).serial_number(x509.random_serial_number())
                .not_valid_before(now-timedelta(minutes=1)).not_valid_after(now+timedelta(minutes=5))
                .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]),False)
                .sign(key, hashes.SHA256()))
        chain, private = self.root/"cert.pem", self.root/"key.pem"
        chain.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
        private.write_bytes(key.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,
                                              serialization.NoEncryption()))
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(chain,private)
        server = self.enterContext(socket.socket())
        server.settimeout(6)
        server.bind(("127.0.0.1",0))
        server.listen(1)

        def accept():
            conn, _ = server.accept()
            conn.settimeout(6)
            with tls.wrap_socket(conn,server_side=True) as stream, stream.makefile("rb") as reader:
                return handler(reader,stream)
        pool = self.enterContext(ThreadPoolExecutor(max_workers=1))
        return server.getsockname()[1],ssl.create_default_context(cafile=str(chain)),pool.submit(accept)

    def test_signed_https_and_refused_redirect(self):
        for status in (204,302):
            def handler(reader,stream):
                self.assertEqual(reader.readline(),b"POST /event HTTP/1.1\r\n")
                headers = dict(line.decode().strip().split(": ",1) for line in iter(reader.readline,b"\r\n"))
                raw = reader.read(int(headers["Content-Length"]))
                stream.sendall(f"HTTP/1.1 {status} Done\r\nContent-Length: 0\r\nLocation: /other\r\n\r\n".encode())
                return headers,raw
            port,ctx,future = self.listener(handler)
            url = urlsplit(f"https://127.0.0.1:{port}/event")
            item = sub.snapshot(self.source,self.config,11000)
            secret = secrets.token_hex(32)
            with patch.dict(os.environ,HN_SUBSCRIPTION_SECRET=secret):
                if status == 302:
                    with self.assertRaises(OSError):
                        sub.webhook(url,item,context=ctx)
                else:
                    sub.webhook(url,item,context=ctx)
            headers,raw = future.result()
            self.assertEqual(json.loads(raw),item)
            self.assertEqual(headers["Idempotency-Key"],item["eventId"])
            message = headers["X-HN-Time"].encode()+b"."+raw
            self.assertEqual(headers["X-HN-Signature"],hmac.new(secret.encode(),message,hashlib.sha256).hexdigest())

    @unittest.skipUnless(importlib.util.find_spec("paho"),"optional paho-mqtt")
    def test_mqtt_qos_one(self):
        def handler(reader,stream):
            def packet():
                kind = reader.read(1)[0]
                size = 0
                for i in range(4):
                    byte = reader.read(1)[0]
                    size += (byte&127) << (7*i)
                    if byte < 128:
                        break
                return kind,reader.read(size)
            self.assertEqual(packet()[0],16)
            stream.sendall(b"\x20\x02\x00\x00")
            kind,data = packet()
            self.assertEqual(kind,50)
            end = 2+int.from_bytes(data[:2],"big")
            stream.sendall(b"\x40\x02"+data[end:end+2])
            return data[2:end],json.loads(data[end+2:])
        port,ctx,future = self.listener(handler)
        url = urlsplit(f"mqtts://127.0.0.1:{port}/plant/load")
        item = sub.snapshot(self.source,self.config,11000)
        with patch.dict(os.environ,HN_MQTT_USER="publisher",HN_MQTT_PASSWORD=secrets.token_hex(24)):
            sub.mqtt(url,item,context=ctx)
        self.assertEqual(future.result(),(b"plant/load",item))
