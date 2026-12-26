package cn.huinengkj.monitor;

import android.content.SharedPreferences;
import android.os.SystemClock;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpCookie;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

import javax.net.ssl.SSLException;

import static cn.huinengkj.monitor.StationPolicy.*;

public final class StationBridge {
    private static final int MAX_RESPONSE = 2 * 1024 * 1024;
    private static final int DEADLINE_MS = 15000;
    private static final int MAX_FAVORITES = 8;
    private static final String TELEMETRY = "/api/telemetry";
    private final boolean debug;
    private final Consumer<String> deliver;
    private final SharedPreferences preferences;
    private final Consumer<Boolean> scan;
    private final ThreadPoolExecutor workers = new ThreadPoolExecutor(
            4, 4, 20, TimeUnit.SECONDS, new ArrayBlockingQueue<>(8));
    private volatile Session active;
    private volatile boolean closed;
    interface AlertSink {
        void accept(String key, JSONArray events);
        void clear();
    }
    volatile AlertSink watch;

    private void stopAlerts() {
        if (watch != null) watch.clear();
    }

    // Use the existing in-memory ticket. A scheduled check never reauthenticates or binds a site.
    synchronized void pollAlarms(Runnable done) {
        Session ticket = active;
        if (closed || ticket == null || ticket.favoritesKey == null || ticket.changing
                || ticket.expires <= SystemClock.elapsedRealtime()) {
            stopAlerts();
            done.run();
            return;
        }
        long until = Math.min(ticket.expires, SystemClock.elapsedRealtime() + DEADLINE_MS);
        try {
            workers.execute(() -> {
                try { exchange(-1, ticket, ticket, ALARMS, null, until); }
                finally { done.run(); }
            });
        } catch (RejectedExecutionException busy) { done.run(); }
    }

    // A new identity invalidates older requests even when returning to the same host and port.
    private static final class Session {
        final String origin;
        final String cookie;
        final String csrf;
        final long expires;
        boolean changing;
        boolean verified;
        String favoritesKey;
        Set<String> visiblePoints;
        boolean simulation;
        boolean manageAlarms;
        boolean model;
        boolean viewDevices, controlDevices;
        long pendingId = -1;
        final Set<String> alarmIds = new HashSet<>();

        Session(String origin) {
            this(origin, null, null, Long.MAX_VALUE);
        }

        Session(String origin, String cookie, String csrf, long expires) {
            this.origin = origin;
            this.cookie = cookie;
            this.csrf = csrf;
            this.expires = expires;
        }
    }

    StationBridge(boolean debug, Consumer<String> deliver, SharedPreferences preferences,
                  Consumer<Boolean> scan) {
        this.debug = debug;
        this.deliver = deliver;
        this.preferences = preferences;
        this.scan = scan;
        workers.allowCoreThreadTimeOut(true);
    }

    @JavascriptInterface
    public boolean isDebugBuild() {
        return debug;
    }

    @JavascriptInterface
    public void scanSite() {
        if (!closed) scan.accept(false);
    }

    @JavascriptInterface
    public void scanSiteImage() {
        if (!closed) scan.accept(true);
    }

    private static String stationRecord(String address, String name, boolean debug) throws JSONException {
        if (address == null || name == null || name.length() > 80 || name.trim().isEmpty()
                || !name.matches("[^\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]+")) throw new IllegalArgumentException();
        return new JSONObject().put("origin", origin(address, debug)).put("name", name.trim()).toString();
    }

    @JavascriptInterface
    public synchronized String savedStation() {
        if (closed) return "";
        try {
            String record = preferences.getString("station", null);
            if (record == null) return "";
            JSONObject site = new JSONObject(record);
            return stationRecord(site.getString("origin"), site.getString("name"), debug);
        } catch (IllegalArgumentException | JSONException | ClassCastException invalid) {
            return "";
        }
    }

    @JavascriptInterface
    public synchronized boolean saveStation(String address, String name) {
        if (closed || active == null || !active.verified || active.changing
                || active.expires <= SystemClock.elapsedRealtime() || address == null) return false;
        try {
            if (!active.origin.equals(origin(address, debug))) return false;
            String record = stationRecord(active.origin, name, debug);
            return preferences.edit().putString("station", record).commit();
        } catch (IllegalArgumentException | JSONException invalid) {
            return false;
        }
    }

    @JavascriptInterface
    public synchronized boolean forgetStation() {
        active = null;
        stopAlerts();
        return !closed && preferences.edit().clear().commit();
    }

    // The server supplies the account ID. Neither the account nor credentials go into preferences.
    private static String favoritesKey(String origin, JSONObject session) {
        String owner = "demo";
        if (!"demo".equals(session.optString("mode"))) {
            JSONObject user = session.optJSONObject("user");
            if (!"authenticated".equals(session.optString("mode")) || user == null
                    || !user.optBoolean("enabled", true) || user.optBoolean("mustChangePassword", false)
                    || !(user.opt("username") instanceof String) || user.optString("username").trim().isEmpty()
                    || !(user.opt("id") instanceof String) || user.optString("id").trim().isEmpty()) return null;
            owner = "user:" + user.optString("id");
        }
        try {
            byte[] key = (origin + "\n" + owner).getBytes(StandardCharsets.UTF_8);
            return "favorites." + Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-256").digest(key));
        } catch (NoSuchAlgorithmException impossible) {
            throw new AssertionError(impossible);
        }
    }

    private static Set<String> visiblePoints(JSONArray points) {
        Set<String> ids = new HashSet<>();
        if (points == null) return null;
        for (int i = 0; i < points.length(); i++) {
            JSONObject point = points.optJSONObject(i);
            if (point != null && point.opt("id") instanceof String) ids.add(point.optString("id"));
        }
        return ids;
    }

    private boolean canUseFavorites() {
        return !closed && active != null && active.verified && !active.changing
                && active.expires > SystemClock.elapsedRealtime()
                && active.favoritesKey != null && active.visiblePoints != null;
    }

    // Keep saved order. Suppress points no longer visible, but reject invalid writes atomically.
    private JSONArray favoriteIds(String input, boolean writing) throws JSONException {
        if (input == null || input.length() > 1024) throw new JSONException("favorites");
        JSONArray ids = new JSONArray(input);
        if (ids.length() > MAX_FAVORITES) throw new JSONException("favorites");
        Set<String> result = new LinkedHashSet<>();
        for (int i = 0; i < ids.length(); i++) {
            Object id = ids.get(i);
            if (id instanceof String && active.visiblePoints.contains(id)
                    && allowed("GET", "/api/history?point=" + id + "&hours=1")) result.add((String) id);
        }
        if (writing && result.size() != ids.length()) throw new JSONException("point");
        return new JSONArray(result);
    }

    @JavascriptInterface
    public synchronized String favorites() {
        if (!canUseFavorites()) return "[]";
        try {
            return favoriteIds(preferences.getString(active.favoritesKey, "[]"), false).toString();
        } catch (JSONException | ClassCastException invalid) {
            return "[]";
        }
    }

    @JavascriptInterface
    public synchronized boolean setFavorites(String input) {
        if (!canUseFavorites()) return false;
        try {
            JSONArray ids = favoriteIds(input, true);
            SharedPreferences.Editor editor = preferences.edit();
            if (ids.length() == 0) editor.remove(active.favoritesKey);
            else editor.putString(active.favoritesKey, ids.toString());
            return editor.commit();
        } catch (JSONException invalid) {
            return false;
        }
    }

    @JavascriptInterface
    public synchronized void clearSession() {
        active = null;
        stopAlerts();
    }

    synchronized void close() {
        closed = true;
        active = null;
        stopAlerts();
        workers.shutdownNow();
    }

    // Local previews may use the same operator role as the Web client, on these hosts only.
    private boolean preview(Session s) {
        return debug && s.cookie == null && s.simulation
                && s.origin.matches("http://(?:127[.]0[.]0[.]1|localhost|10[.]0[.]2[.]2):[0-9]+");
    }

    private boolean mayAct(Session s, String path, JSONObject body) {
        if (!s.verified || s.favoritesKey == null || s.changing || s.pendingId >= 0) return false;
        if (switchRoute(path)) {
            return body != null && s.visiblePoints != null && s.visiblePoints.contains(body.optString("pointId"))
                    && (s.controlDevices || preview(s)) && (!SECURITY.equals(path) || s.csrf != null);
        }
        return alarmWrite(path) && (s.manageAlarms || preview(s)) && body != null
                && s.alarmIds.contains(body.optString("id"));
    }

    @JavascriptInterface
    public synchronized void request(String input) {
        if (closed || input == null || input.length() > 16384) return;
        long id = -1;
        try {
            JSONObject req = new JSONObject(input);
            Object number = req.get("id");
            if (!(number instanceof Number)) return;
            id = ((Number) number).longValue();
            if (id < 0 || id > 9007199254740991L || ((Number) number).doubleValue() != id) return;
            String path = req.getString("path");
            String method = req.getString("method");
            if (!allowed(method, path)) throw new IllegalArgumentException();
            String origin = origin(req.getString("origin"), debug);
            if (active == null || !origin.equals(active.origin) || active.expires <= SystemClock.elapsedRealtime()) {
                stopAlerts();
                active = new Session(origin);
            }
            Session previous = active;
            boolean logout = LOGOUT.equals(path);
            if (previous.changing && !logout) {
                fail(id, "正在更新登录状态，请稍后重试。");
                return;
            }
            if (PASSWORD.equals(path) && previous.csrf == null) {
                reply(id, 401, error("请先登录。"));
                return;
            }
            if (switchRoute(path) && !(debug && previous.verified && previous.model &&
                    origin.matches("http://(?:127[.]0[.]0[.]1|localhost):[0-9]+") &&
                    (previous.viewDevices || preview(previous)))) {
                reply(id, 403, error("本站未开放本机开关操作。"));
                return;
            }
            boolean operation = alarmWrite(path) || (switchRoute(path) && "POST".equals(method));
            if (operation && !mayAct(previous, path, req.optJSONObject("body"))) {
                reply(id, 403, error("请核对操作权限和最新记录，或等待当前请求完成。"));
                return;
            }
            if (path.startsWith(DETAIL) && !previous.alarmIds.contains(path.substring(DETAIL.length()))) {
                reply(id, 403, error("请刷新告警列表。"));
                return;
            }
            byte[] payload = payload(path, req);
            if (operation) previous.pendingId = id;
            else if (payload != null) {
                stopAlerts();
                // Invalidate outstanding reads before sending a mutation. Logout clears even offline.
                active = logout ? new Session(origin)
                        : new Session(origin, previous.cookie, previous.csrf, previous.expires);
                active.changing = true;
            }
            Session ticket = active;
            long requestId = id;
            long until = SystemClock.elapsedRealtime() + DEADLINE_MS;
            try {
                workers.execute(() -> exchange(requestId, ticket, previous, path, payload, until));
            } catch (RejectedExecutionException busy) {
                if (operation) ticket.pendingId = -1;
                else ticket.changing = false;
                if (payload != null) Arrays.fill(payload, (byte) 0);
                fail(id, "请求过多，请稍后重试。");
            }
        } catch (IllegalArgumentException | JSONException badInput) {
            if (id >= 0) fail(id, "请检查站点地址、请求路径和参数。");
        }
    }

    private static byte[] payload(String path, JSONObject req) throws JSONException {
        boolean empty = req.isNull("body");
        JSONObject body = empty ? new JSONObject() : req.getJSONObject("body");
        if (LOGIN.equals(path) || PASSWORD.equals(path)) {
            String first = LOGIN.equals(path) ? "username" : "currentPassword";
            String second = LOGIN.equals(path) ? "password" : "newPassword";
            if (body.length() != 2 || !(body.get(first) instanceof String)
                    || !(body.get(second) instanceof String)) throw new IllegalArgumentException();
        } else if (switchRoute(path) && "POST".equals(req.getString("method"))) {
            SwitchRequest.validate(path, body);
        } else if (alarmWrite(path)) {
            boolean note = NOTE.equals(path);
            if (body.length() != (note ? 2 : 1) || !(body.get("id") instanceof String)
                    || !ALARM_ID.matcher(body.getString("id")).matches()
                    || (note && (!(body.get("message") instanceof String)
                    || body.getString("message").trim().isEmpty()
                    || body.getString("message").length() > 1000))) throw new IllegalArgumentException();
        } else if (body.length() != 0) {
            throw new IllegalArgumentException();
        } else if (!LOGOUT.equals(path)) {
            return null;
        }
        return body.toString().getBytes(StandardCharsets.UTF_8);
    }

    private void exchange(long id, Session ticket, Session previous, String path,
                          byte[] payload, long until) {
        HttpURLConnection conn = null;
        String failure = "无法连接站点，请检查地址和网络。";
        try {
            // A queued logout revokes only its captured token, even if the user switched sites.
            boolean logout = LOGOUT.equals(path);
            if (active != ticket && !logout) {
                fail(id, "站点或登录状态已变更。");
                return;
            }
            conn = (HttpURLConnection) new URL(ticket.origin + path).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setConnectTimeout(Math.min(6000, remaining(until)));
            conn.setReadTimeout(Math.min(8000, remaining(until)));
            conn.setRequestMethod(payload == null ? "GET" : "POST");
            conn.setRequestProperty("Origin", ticket.origin);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("Cache-Control", "no-store");
            if (switchRoute(path) || (alarmWrite(path) && preview(previous))) conn.setRequestProperty("X-Role", "operator");
            if (previous.cookie != null) conn.setRequestProperty("Cookie", previous.cookie);
            if (payload != null) {
                if (previous.csrf != null) conn.setRequestProperty("X-CSRF-Token", previous.csrf);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                conn.setFixedLengthStreamingMode(payload.length);
                try (OutputStream output = conn.getOutputStream()) {
                    output.write(payload);
                }
            }
            int status = conn.getResponseCode();
            if (status >= 300 && status < 400) {
                fail(id, "站点发生跳转，请直接填写最终站点地址。");
                return;
            }
            boolean rejectedFeed = TELEMETRY.equals(path) && status >= 400 && status < 500;
            JSONObject data;
            // An empty or HTML error page must never turn a denial into an offline response.
            if (status == 401) {
                data = error(LOGIN.equals(path) ? "登录名或密码不正确。" : "会话已失效，请重新登录。");
            } else if (status == 403 && !switchRoute(path)) {
                data = error("当前账号无权访问该功能。");
            } else if (rejectedFeed) {
                data = error("站点未接受测点请求，请稍后重试。");
            } else {
                String type = conn.getContentType();
                if (type == null || !"application/json".equalsIgnoreCase(type.split(";", 2)[0].trim())) {
                    fail(id, "站点未返回客户平台数据，请核对地址。");
                    return;
                }
                try (InputStream stream = status >= 400 ? conn.getErrorStream() : conn.getInputStream()) {
                    if (stream == null) throw new IOException();
                    data = read(stream, until);
                }
            }
            Object csrf = data.remove("csrfToken");
            Session next = ticket;
            if (status == 200 && path.startsWith(SESSION) && !LOGOUT.equals(path)) {
                String mode = data.getString("mode");
                if ("authenticated".equals(mode)) {
                    if (!(csrf instanceof String) || !validToken((String) csrf)) throw new JSONException("csrf");
                    next = authenticated(conn, previous, (String) csrf, SESSION.equals(path));
                } else if (SESSION.equals(path) && ("login".equals(mode) || "demo".equals(mode))) {
                    if (ticket.cookie != null) next = new Session(ticket.origin);
                } else {
                    throw new JSONException("mode");
                }
            }
            synchronized (this) {
                if (active != ticket && !logout) {
                    fail(id, "站点或登录状态已变更。");
                    return;
                }
                if (!logout) {
                    if (status == 401) {
                        stopAlerts();
                        next = new Session(ticket.origin);
                    } else if (rejectedFeed) {
                        next.visiblePoints = null;
                        next.simulation = next.model = false;
                    } else if (status == 200 && path.startsWith(SESSION)) {
                        if (next != ticket) stopAlerts();
                        next.verified = true;
                        next.favoritesKey = favoritesKey(next.origin, data);
                        next.manageAlarms = false;
                        next.simulation = next.model = next.viewDevices = next.controlDevices = false;
                        next.alarmIds.clear();
                        JSONObject user = data.optJSONObject("user");
                        JSONArray permissions = user == null ? null : user.optJSONArray("permissions");
                        if (next.csrf != null && permissions != null && !user.optBoolean("sso")) {
                            for (int i = 0; i < permissions.length(); i++) {
                                if ("alarms.manage".equals(permissions.optString(i))) next.manageAlarms = true;
                                if ("devices.view".equals(permissions.optString(i))) next.viewDevices = true;
                                if ("devices.control".equals(permissions.optString(i))) next.controlDevices = true;
                            }
                        }
                        next.visiblePoints = null;
                    } else if (status == 200 && TELEMETRY.equals(path) && next.favoritesKey != null) {
                        next.visiblePoints = visiblePoints(data.optJSONArray("points"));
                        next.simulation = next.visiblePoints != null && "simulation".equals(data.optString("source"));
                        JSONObject link = data.optJSONObject("delivery");
                        next.model = next.simulation && link != null && "simulation".equals(link.optString("mode"))
                                && !link.optString("gatewayId").isEmpty()
                                && (link.optJSONArray("channels") == null || link.getJSONArray("channels").length() == 0);
                    } else if (ALARMS.equals(path)) {
                        if (status >= 400 && status < 500) stopAlerts();
                        next.alarmIds.clear();
                        JSONArray alarms = data.optJSONArray("events");
                        if (status == 200 && next.favoritesKey != null && alarms != null) {
                            if (watch != null) watch.accept(next.favoritesKey, alarms);
                            for (int i = 0; i < alarms.length(); i++) {
                                JSONObject alarm = alarms.optJSONObject(i);
                                if (alarm != null) next.alarmIds.add(alarm.optString("id"));
                            }
                        }
                    }
                    active = next;
                }
                if (ticket.pendingId == id && payload != null) ticket.pendingId = -1;
                if (payload != null && path.startsWith(SESSION)) ticket.changing = false;
                reply(id, status, data);
                return;
            }
        } catch (SocketTimeoutException timeout) {
            failure = "连接超时，请检查站点网络。";
        } catch (SSLException badCertificate) {
            failure = "无法建立安全连接，请检查站点证书。";
        } catch (JSONException | StackOverflowError invalid) {
            failure = "站点返回的数据或登录状态无效。";
        } catch (IOException | RuntimeException unavailable) {
            // Never return exception messages, response bodies, cookies or passwords to logcat.
        } finally {
            if (payload != null) {
                Arrays.fill(payload, (byte) 0);
                synchronized (this) {
                    if (ticket.pendingId == id) ticket.pendingId = -1;
                    if (path.startsWith(SESSION)) ticket.changing = false;
                }
            }
            if (conn != null) conn.disconnect();
        }
        fail(id, failure);
    }

    private static boolean validToken(String value) {
        return value.matches("[A-Za-z0-9_-]{43}");
    }

    private static Session authenticated(HttpURLConnection conn, Session previous, String csrf,
                                         boolean refresh) throws JSONException {
        for (Map.Entry<String, List<String>> header : conn.getHeaderFields().entrySet()) {
            if (!"Set-Cookie".equalsIgnoreCase(header.getKey())) continue;
            for (String value : header.getValue()) {
                for (HttpCookie cookie : HttpCookie.parse(value)) {
                    if (!cookie.getName().matches("(?:hn\\.[A-Za-z0-9_-]{1,64}\\.)?huineng_session_api")) continue;
                    if (!validToken(cookie.getValue()) || !"/api".equals(cookie.getPath())
                            || cookie.getDomain() != null || cookie.getMaxAge() <= 0
                            || (cookie.getSecure() && !previous.origin.startsWith("https://"))) {
                        throw new JSONException("cookie");
                    }
                    long ttl = Math.min(cookie.getMaxAge(), 86400) * 1000L;
                    return new Session(previous.origin, cookie.getName() + "=" + cookie.getValue(),
                            csrf, SystemClock.elapsedRealtime() + ttl);
                }
            }
        }
        if (refresh && previous.cookie != null && csrf.equals(previous.csrf)) return previous;
        throw new JSONException("session");
    }

    private static int remaining(long until) throws SocketTimeoutException {
        long left = until - SystemClock.elapsedRealtime();
        if (left <= 0) throw new SocketTimeoutException();
        return (int) left;
    }

    private static JSONObject read(InputStream stream, long until) throws IOException, JSONException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        int n;
        while ((n = stream.read(chunk)) != -1) {
            remaining(until);
            if (bytes.size() + n > MAX_RESPONSE) throw new IOException();
            bytes.write(chunk, 0, n);
        }
        return new JSONObject(bytes.toString("UTF-8"));
    }

    private static JSONObject error(String message) {
        try {
            return new JSONObject().put("error", message);
        } catch (JSONException impossible) {
            throw new AssertionError(impossible);
        }
    }

    private void fail(long id, String message) {
        reply(id, 0, error(message));
    }

    private void reply(long id, int status, JSONObject data) {
        if (closed || id < 0) return;
        String quoted = quote(data.toString());
        deliver.accept("window.onHuinengResponse(" + id + "," + status + ",JSON.parse(" + quoted + "))");
    }

    private static String quote(String text) {
        return JSONObject.quote(text).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
    }

    void scanResult(String text, String error) {
        if (!closed) deliver.accept("window.onHuinengScan(" + quote(text) + "," + quote(error) + ")");
    }
}
