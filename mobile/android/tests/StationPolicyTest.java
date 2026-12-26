package cn.huinengkj.monitor;

/** Pure JDK. Compile alongside StationPolicy.java and run cn.huinengkj.monitor.StationPolicyTest. */
public final class StationPolicyTest {
    private static void expect(boolean expected, String method, String path) {
        if (StationPolicy.allowed(method, path) != expected) throw new AssertionError(method + " " + path);
    }

    public static void main(String[] args) {
        String base = "/api/history?point=";
        String longest = new String(new char[62]).replace('\0', 'x') + ".p";
        for (String point : new String[]{"in1.p", "hv-spare.thdu", "pv2.irr", "ess1.soc", "M_4.u_A", longest}) {
            for (int hours : new int[]{1, 6, 24}) {
                String path = base + point + "&hours=" + hours;
                expect(true, "GET", path);
                for (String method : new String[]{"POST", "PUT", "DELETE", "HEAD", "get"}) {
                    expect(false, method, path);
                }
            }
        }
        for (String point : new String[]{"", ".p", "in1.", "in1..p", "a.b.c", longest + "a", "in1%2Ep",
                "in1/p", "in1.p%26end%3D1", "in1.p&point=pv1.p", "../in1.p", "in1.p\n", "in1.p?"}) {
            expect(false, "GET", base + point + "&hours=1");
        }
        for (String suffix : new String[]{"", "0", "01", "1.0", "-1", "168", "6&hours=24",
                "1&recent=1", "24&", "1#fragment", "6\n", "1%00", "24/extra"}) {
            expect(false, "GET", base + "in1.p&hours=" + suffix);
        }
        for (String path : new String[]{"/api/history", "/api/history?hours=1&point=in1.p",
                "/api/history/?point=in1.p&hours=1", "/api/history?point=in1.p", "/api/telemetry?x=1",
                "/api/alarm?id=simulation-1&extra=1", "/api/session/setup", "/api/session/exchange", "/api/control"}) {
            expect(false, "GET", path);
            expect(false, "POST", path);
        }
        for (String path : new String[]{"/api/session", "/api/telemetry", "/api/alarms"}) {
            expect(true, "GET", path);
            expect(false, "POST", path);
        }
        for (String write : new String[]{"/api/alarms/acknowledge", "/api/alarms/notes"}) {
            expect(false, "GET", write);
            expect(true, "POST", write);
            expect(false, "POST", write + "/");
        }
        expect(true, "GET", "/api/alarm?id=simulation-42");
        expect(false, "POST", "/api/alarm?id=simulation-42");
        for (String suffix : new String[]{"", "-1", "1&", "../", "1234567891234567"}) {
            expect(false, "GET", "/api/alarm?id=simulation-" + suffix);
        }
        expect(true, "GET", StationPolicy.CONTROL);
        expect(true, "POST", StationPolicy.CONTROL);
        expect(true, "POST", StationPolicy.SECURITY);
        expect(false, "GET", StationPolicy.SECURITY);
        expect(false, "POST", StationPolicy.CONTROL + "?point=out1.s");
        for (String part : new String[]{"login", "logout", "password"}) {
            expect(true, "POST", "/api/session/" + part);
            expect(false, "GET", "/api/session/" + part);
        }
        System.out.println("History path and method checks passed.");
    }
}
