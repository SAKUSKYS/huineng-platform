package cn.huinengkj.monitor;

import android.content.SharedPreferences;

import com.sun.net.httpserver.HttpServer;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.lang.reflect.Proxy;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Run via python -B -X utf8 mobile/android/tests/check_bridge.py [--live].
 * No Android SDK, APK build or mobile device required.
 */
public final class StationHistoryTest {
    private static final int[] HOURS = {1, 6, 24};
    private static final String HISTORY = "/api/history?point=in1.p&hours=";
    private static final String FAVORITE = "[\"in1.p\"]";
    private final BlockingQueue<String> callbacks = new LinkedBlockingQueue<>();
    private final Map<String, String> saved = new HashMap<>();
    private final StationBridge bridge = new StationBridge(true, callbacks::add, preferences(), ignored -> {});

    private SharedPreferences preferences() {
        return (SharedPreferences) Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[]{SharedPreferences.class, SharedPreferences.Editor.class}, (self, method, args) -> {
                    switch (method.getName()) {
                        case "edit": return self;
                        case "getString": return saved.getOrDefault(args[0], (String) args[1]);
                        case "putString": saved.put((String) args[0], (String) args[1]); return self;
                        case "remove": saved.remove(args[0]); return self;
                        case "clear": saved.clear(); return self;
                        case "commit": return true;
                        default: throw new AssertionError(method);
                    }
                });
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    private void send(int port, int id, String path) throws Exception {
        send(port, id, path, null);
    }

    private void send(int port, int id, String path, JSONObject body) throws Exception {
        bridge.request(new JSONObject().put("id", id).put("origin", "http://127.0.0.1:" + port)
                .put("method", body == null ? "GET" : "POST").put("path", path)
                .put("body", body == null ? JSONObject.NULL : body).toString());
    }

    // Parse the real callback without evaluating JavaScript or printing returned station data.
    private JSONArray receive() throws Exception {
        String script = callbacks.poll(17, TimeUnit.SECONDS);
        String prefix = "window.onHuinengResponse(";
        check(script != null && script.startsWith(prefix) && script.endsWith("))"), "missing callback");
        String args = script.substring(prefix.length(), script.length() - 2).replaceFirst(",JSON\\.parse\\(", ",");
        return new JSONArray("[" + args + "]");
    }

    private JSONObject expect(int id, int status) throws Exception {
        JSONArray callback = receive();
        check(callback.getInt(0) == id && callback.getInt(1) == status,
                "request " + id + " expected " + status + ", got " + callback.getInt(1));
        JSONObject data = new JSONObject(callback.getString(2));
        check(!data.has("csrfToken"), "CSRF value should stay native");
        return data;
    }

    private void alarmChecks() throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        AtomicInteger writes = new AtomicInteger();
        server.createContext("/api/", exchange -> {
            String path = exchange.getRequestURI().getPath();
            String response;
            if (path.equals(StationPolicy.SESSION)) response = "{\"mode\":\"demo\"}";
            else if (path.equals("/api/telemetry")) response = "{\"source\":\"simulation\",\"points\":[{\"id\":\"in1.p\"}]}";
            else if (path.equals(StationPolicy.ALARMS)) response = "{\"events\":[{\"id\":\"simulation-1\"}]}";
            else {
                if ("POST".equals(exchange.getRequestMethod())) {
                    check("operator".equals(exchange.getRequestHeaders().getFirst("X-Role")), "wrong role");
                    writes.incrementAndGet();
                }
                response = "{\"id\":\"simulation-1\",\"records\":[]}";
            }
            byte[] out = response.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, out.length);
            try (OutputStream stream = exchange.getResponseBody()) { stream.write(out); }
        });
        server.start();
        try {
            int port = server.getAddress().getPort();
            JSONObject ack = new JSONObject().put("id", "simulation-1");
            send(port, 70, StationPolicy.SESSION); expect(70, 200);
            send(port, 71, StationPolicy.ALARMS); expect(71, 200);
            send(port, 72, StationPolicy.ACK, ack); expect(72, 403);
            send(port, 73, "/api/telemetry"); expect(73, 200);
            check(bridge.setFavorites(FAVORITE), "expected visible points");
            send(port, 86, StationPolicy.CONTROL); expect(86, 403);
            JSONObject command = new JSONObject().put("requestId", "a".repeat(32))
                    .put("pointId","out1.s").put("expected",1).put("target",0)
                    .put("reason","操作校验").put("sampleTime",System.currentTimeMillis())
                    .put("verification",new JSONObject().put("method","password").put("password","x"));
            SwitchRequest.validate(StationPolicy.CONTROL,command);
            for (String key : new String[]{"expected","verification","reason","pointId","extra"}) {
                JSONObject invalid = new JSONObject(command.toString()).put(key,"");
                try {
                    SwitchRequest.validate(StationPolicy.CONTROL,invalid);
                    throw new AssertionError("bad control field accepted: "+key);
                } catch (IllegalArgumentException | org.json.JSONException expected) { }
            }
            send(port, 87, StationPolicy.CONTROL,command); expect(87, 403);
            send(port, 74, StationPolicy.DETAIL + "simulation-1"); expect(74, 200);
            send(port, 75, StationPolicy.ACK, ack); expect(75, 200);
            send(port, 76, StationPolicy.NOTE, ack.put("message","检查完成")); expect(76, 200);
            send(port, 77, StationPolicy.NOTE, ack.put("actor","invalid")); expect(77, 0);
            send(port, 78, StationPolicy.ACK, new JSONObject().put("id","simulation-2")); expect(78, 403);
            check(writes.get() == 2 && FAVORITE.equals(bridge.favorites()), "alarm write isolation");
            bridge.clearSession();
            send(port, 79, StationPolicy.DETAIL + "simulation-1"); expect(79, 403);
            saved.clear();
            System.out.println("Alarm visibility, notes, acknowledgment and session isolation passed.");
        } finally { server.stop(0); }
    }

    private void sessionChecks() throws Exception {
        // The runner passes one ephemeral fixture via stdin. Never accept account data in argv.
        String input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8)).readLine();
        JSONObject fixture = new JSONObject(input);
        int port = fixture.getInt("port");
        send(port, 51, StationPolicy.SESSION);
        check("login".equals(expect(51, 200).getString("mode")), "fixture was not locked");
        check(!bridge.setFavorites(FAVORITE) && "[]".equals(bridge.favorites()), "guest accessed favorites");
        send(port, 52, "/api/telemetry");
        expect(52, 401);
        send(port, 53, StationPolicy.LOGIN, fixture.getJSONObject("credentials"));
        check("authenticated".equals(expect(53, 200).getString("mode")), "login failed");
        send(port, 54, "/api/telemetry");
        check(expect(54, 200).getJSONArray("points").length() > 0, "empty authenticated feed");
        check(bridge.setFavorites(FAVORITE) && FAVORITE.equals(bridge.favorites()), "authenticated favorites");
        check(saved.size() == 1 && saved.containsValue(FAVORITE), "unexpected stored fields");
        send(port, 55, HISTORY + "1");
        check("in1.p".equals(expect(55, 200).getString("point")), "authenticated history failed");
        send(port, 56, StationPolicy.LOGOUT, new JSONObject());
        check("[]".equals(bridge.favorites()) && !bridge.setFavorites("[]"), "logout leaked favorites");
        check("login".equals(expect(56, 200).getString("mode")), "logout failed");
        send(port, 57, "/api/telemetry");
        expect(57, 401);
        send(port, 58, StationPolicy.LOGIN, fixture.getJSONObject("credentials"));
        expect(58, 200);
        check("[]".equals(bridge.favorites()), "favorites leaked before telemetry authorization");
        send(port, 59, "/api/telemetry");
        expect(59, 200);
        check(FAVORITE.equals(bridge.favorites()), "missing favorites after login");
        send(port, 60, StationPolicy.LOGOUT, new JSONObject());
        expect(60, 200);
        System.out.println("Isolated customer session: 401, login, telemetry, history, logout, 401 passed.");
    }

    private void favoriteChecks() throws Exception {
        AtomicInteger status = new AtomicInteger(200);
        AtomicReference<String> account = new AtomicReference<>();
        AtomicReference<String> denial = new AtomicReference<>("");
        JSONArray points = new JSONArray(), ids = new JSONArray();
        for (int i = 1; i <= 9; i++) {
            String id = "in" + i + ".p";
            points.put(new JSONObject().put("id", id).put("value", 123));
            ids.put(id);
        }
        String feed = new JSONObject().put("points", points).toString();
        HttpServer[] stations = {HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0),
                HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)};
        for (HttpServer server : stations) {
            server.createContext("/api/", exchange -> {
                boolean session = StationPolicy.SESSION.equals(exchange.getRequestURI().getPath());
                int code = session ? 200 : status.get();
                String json = session ? "{\"mode\":\"demo\"}" : code == 200 ? feed : denial.get();
                if (session && account.get() != null) {
                    String token = String.format("%043d", 0);
                    exchange.getResponseHeaders().add("Set-Cookie",
                            "huineng_session_api=" + token + "; Path=/api; Max-Age=60");
                    json = "{\"mode\":\"authenticated\",\"csrfToken\":\"" + token
                            + "\",\"user\":{\"id\":\"" + account.get() + "\",\"username\":\"same-name\"}}";
                }
                byte[] body = json.getBytes(StandardCharsets.UTF_8);
                if (body.length == 0) {
                    exchange.sendResponseHeaders(code, -1);
                    exchange.close();
                    return;
                }
                exchange.getResponseHeaders().add("Content-Type", json.startsWith("<") ? "text/html" : "application/json");
                exchange.sendResponseHeaders(code, body.length);
                try (OutputStream out = exchange.getResponseBody()) { out.write(body); }
            });
            server.start();
        }
        try {
            int first = stations[0].getAddress().getPort();
            int second = stations[1].getAddress().getPort();
            openStation(first);
            check(bridge.setFavorites(FAVORITE), "demo favorites");
            openStation(second);
            check("[]".equals(bridge.favorites()), "cross-station leak");
            openStation(first);
            check(!bridge.setFavorites(ids.toString()) && !bridge.setFavorites("[\"in1.p\",\"in1.p\"]")
                    && !bridge.setFavorites("[\"unlisted.p\"]") && !bridge.setFavorites(points.toString())
                    && FAVORITE.equals(bridge.favorites()), "invalid update changed favorites");
            ids.remove(0);
            check(bridge.setFavorites(ids.toString()) && ids.toString().equals(bridge.favorites()), "eight IDs");
            status.set(403);
            denial.set("<html>private-response</html>");
            send(first, 70, HISTORY + "1");
            expectDenial(70, 403);
            check(ids.toString().equals(bridge.favorites()), "history denial removed telemetry access");
            send(first, 73, "/api/telemetry");
            expectDenial(73, 403);
            check("[]".equals(bridge.favorites()) && !bridge.setFavorites("[]"), "permission loss");
            status.set(200);
            send(first, 74, "/api/telemetry");
            expect(74, 200);
            check(bridge.setFavorites("[]") && saved.isEmpty(), "clear favorites");
            account.set("first-user");
            openStation(first);
            check(bridge.setFavorites(FAVORITE), "first user write");
            account.set("second-user");
            openStation(first);
            check("[]".equals(bridge.favorites()) && bridge.setFavorites(ids.toString()), "cross-account leak");
            account.set("first-user");
            openStation(first);
            check(FAVORITE.equals(bridge.favorites()), "first user's favorites changed");
            for (String body : new String[]{"", "<html>private-response</html>", "{\"private-response\":",
                    "{\"error\":\"private-response\"}"}) {
                status.set(401);
                denial.set(body);
                send(first, 75, "/api/telemetry");
                expectDenial(75, 401);
                check("[]".equals(bridge.favorites()) && !bridge.setFavorites("[]"), "expired account");
                status.set(200);
                openStation(first);
                check(FAVORITE.equals(bridge.favorites()), "denial erased stored favorites");
            }
            check(bridge.forgetStation() && saved.isEmpty(), "forget station");
        } finally {
            for (HttpServer server : stations) server.stop(0);
        }
        System.out.println("Demo favorites, limits, station and user isolation, permission loss and unbinding passed.");
    }

    private void expectDenial(int id, int status) throws Exception {
        JSONObject data = expect(id, status);
        check(data.length() == 1 && !data.getString("error").isEmpty()
                && !data.toString().contains("private-response"), "unsafe denial callback");
    }

    private void openStation(int port) throws Exception {
        bridge.clearSession();
        send(port, 71, StationPolicy.SESSION);
        expect(71, 200);
        send(port, 72, "/api/telemetry");
        expect(72, 200);
    }

    private void histories(int port) throws Exception {
        Set<Integer> pending = new HashSet<>();
        long start = System.nanoTime();
        for (int hours : HOURS) {
            pending.add(hours);
            send(port, hours, HISTORY + hours);
        }
        for (int i = 0; i < HOURS.length; i++) {
            JSONArray callback = receive();
            int id = callback.getInt(0);
            check(pending.remove(id) && callback.getInt(1) == 200, "wrong history status or request ID");
            String result = callback.getString(2);
            JSONObject data = new JSONObject(result);
            check("in1.p".equals(data.getString("point")), "wrong point");
            int samples = data.getJSONArray("samples").length();
            int bytes = result.getBytes(StandardCharsets.UTF_8).length;
            check(samples > 0 && bytes < 2 * 1024 * 1024, "invalid history payload");
            System.out.printf("%dh: %d samples, %d callback JSON bytes, %d ms%n",
                    id, samples, bytes, (System.nanoTime() - start) / 1_000_000);
        }
    }

    private void localChecks() throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        ExecutorService executor = Executors.newFixedThreadPool(4);
        server.setExecutor(executor);
        CountDownLatch concurrent = new CountDownLatch(HOURS.length);
        server.createContext("/api/history", exchange -> {
            try {
                String query = exchange.getRequestURI().getRawQuery();
                if (query.startsWith("point=slow.p&")) {
                    Thread.sleep(10000); // client read timeout is 8 seconds
                    return;
                }
                byte[] body;
                if (query.startsWith("point=large.p&")) {
                    char[] padding = new char[2 * 1024 * 1024];
                    Arrays.fill(padding, 'x');
                    body = ("{\"pad\":\"" + new String(padding) + "\"}").getBytes(StandardCharsets.UTF_8);
                } else {
                    concurrent.countDown();
                    if (!concurrent.await(4, TimeUnit.SECONDS)) return;
                    body = "{\"point\":\"in1.p\",\"samples\":[{\"value\":0}]}".getBytes(StandardCharsets.UTF_8);
                }
                exchange.getResponseHeaders().add("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, body.length);
                try (OutputStream out = exchange.getResponseBody()) { out.write(body); }
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            } finally {
                exchange.close();
            }
        });
        server.start();
        try {
            int port = server.getAddress().getPort();
            histories(port);
            send(port, 101, "/api/history?point=large.p&hours=1");
            send(port, 102, "/api/history?point=slow.p&hours=1");
            send(port, 103, HISTORY + "1&recent=1");
            Set<Integer> pending = new HashSet<>(Arrays.asList(101, 102, 103));
            while (!pending.isEmpty()) {
                JSONArray callback = receive();
                int id = callback.getInt(0);
                check(pending.remove(id) && callback.getInt(1) == 0, "expected bridge rejection");
                String error = new JSONObject(callback.getString(2)).getString("error");
                check(!error.isEmpty() && (id != 102 || error.contains("超时")), "wrong error");
            }
        } finally {
            server.stop(0);
            executor.shutdownNow();
        }
        System.out.println("Concurrent history reads, oversized reply, timeout and invalid query checks passed.");
    }

    public static void main(String[] args) throws Exception {
        StationPolicyTest.main(new String[0]);
        StationHistoryTest test = new StationHistoryTest();
        try {
            test.alarmChecks();
            test.favoriteChecks();
            test.localChecks();
            if (Arrays.asList(args).contains("--session")) test.sessionChecks();
            if (Arrays.asList(args).contains("--live")) {
                System.out.println("Local demo station on port 18741:");
                test.histories(18741);
            }
            check(test.callbacks.poll(200, TimeUnit.MILLISECONDS) == null, "duplicate callback");
        } finally {
            test.bridge.close();
        }
    }
}
