package cn.huinengkj.monitor;

import java.net.URI;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Only an origin is configurable. Paths, methods and request fields are owned by the app. */
final class StationPolicy {
    static final String SESSION = "/api/session";
    static final String LOGIN = SESSION + "/login";
    static final String LOGOUT = SESSION + "/logout";
    static final String PASSWORD = SESSION + "/password";
    static final String CONTROL = "/api/station-control";
    static final String SECURITY = "/api/operation-security";

    static boolean switchRoute(String path) {
        return CONTROL.equals(path) || SECURITY.equals(path);
    }

    static final String ALARMS = "/api/alarms";
    static final String ACK = ALARMS + "/acknowledge";
    static final String NOTE = ALARMS + "/notes";
    static final String DETAIL = "/api/alarm?id=";
    static final Pattern ALARM_ID = Pattern.compile("simulation-[0-9]{1,15}");

    static boolean alarmWrite(String path) {
        return ACK.equals(path) || NOTE.equals(path);
    }

    // Customer point IDs are ASCII device.measure pairs. encodeURIComponent leaves them unchanged.
    private static final Pattern HISTORY = Pattern.compile(
            "/api/history\\?point=([A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+)&hours=(?:1|6|24)");

    static boolean allowed(String method, String path) {
        if ("GET".equals(method)) {
            if (SESSION.equals(path) || "/api/telemetry".equals(path) || ALARMS.equals(path) || CONTROL.equals(path)) return true;
            if (path == null) return false;
            if (path.startsWith(DETAIL)) return ALARM_ID.matcher(path.substring(DETAIL.length())).matches();
            Matcher history = HISTORY.matcher(path);
            return history.matches() && history.end(1) - history.start(1) <= 64;
        }
        return "POST".equals(method)
                && (LOGIN.equals(path) || LOGOUT.equals(path) || PASSWORD.equals(path) || alarmWrite(path) || switchRoute(path));
    }

    static String origin(String value, boolean debug) {
        if (value.length() > 320) throw new IllegalArgumentException();
        URI uri = URI.create(value);
        String host = uri.getHost();
        int port = uri.getPort();
        if (host == null || uri.getRawUserInfo() != null || uri.getRawQuery() != null
                || uri.getRawFragment() != null || uri.getRawAuthority().endsWith(":")
                || !("".equals(uri.getRawPath()) || "/".equals(uri.getRawPath()))
                || port == 0 || port > 65535 || host.contains("%")) throw new IllegalArgumentException();
        host = host.toLowerCase(Locale.ROOT);
        boolean secure = "https".equalsIgnoreCase(uri.getScheme());
        if (!secure && !(debug && "http".equalsIgnoreCase(uri.getScheme()) && local(host))) {
            throw new IllegalArgumentException();
        }
        if (host.equals("appassets.androidplatform.net")) throw new IllegalArgumentException();
        String suffix = port == -1 || port == (secure ? 443 : 80) ? "" : ":" + port;
        return (secure ? "https://" : "http://") + host + suffix;
    }

    // HTTP in a debug build never accepts arbitrary DNS names, even if they resolve privately.
    private static boolean local(String host) {
        if ("localhost".equals(host) || "[::1]".equals(host)) return true;
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) return false;
        for (String part : parts) {
            if (!part.matches("0|[1-9][0-9]{0,2}") || Integer.parseInt(part) > 255) return false;
        }
        int a = Integer.parseInt(parts[0]), b = Integer.parseInt(parts[1]);
        return a == 127 || a == 10 || (a == 192 && b == 168) || (a == 172 && b >= 16 && b <= 31);
    }

    private StationPolicy() {}
}
