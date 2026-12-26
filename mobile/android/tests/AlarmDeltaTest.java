package cn.huinengkj.monitor;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.List;

/** Run as part of check_bridge.py. Does not use a customer site, device or account. */
public final class AlarmDeltaTest {
    private static JSONObject event(String id, int level, long when) throws JSONException {
        return new JSONObject().put("id", id).put("level", level).put("start", when)
                .put("end", JSONObject.NULL);
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    public static void main(String[] args) throws JSONException {
        AlarmDelta delta = new AlarmDelta();
        JSONObject first = event("a", 3, 900);
        check(delta.update(null, 1) == null, "missing response");
        check(delta.update(new JSONArray().put(new JSONObject()), 1) == null, "bad row");
        check(delta.update(new JSONArray().put(first), 1).isEmpty(), "replayed historical alarms");
        JSONArray events = new JSONArray().put(first).put(event("b", 2, 901)).put(event("c", 3, 901))
                .put(event("b", 2, 901)).put(event("d", 1, 902))
                .put(event("e", 3, 902).put("end", 903))
                .put(event("f", 3, 902).put("closedManually", true));
        List<AlarmDelta.Event> found = delta.update(events, 2);
        check(found.size() == 2 && found.get(0).level == 2 && found.get(1).level == 3, "multiple events");
        check(delta.update(events, 1).isEmpty(), "replayed after changing minimum");
        check(delta.update(new JSONArray(), 3).isEmpty(), "empty response");
        check(delta.update(events, 1).isEmpty(), "replayed after reconnect");
        check(delta.update(events.put(event("a", 3, 904)), 3).size() == 1, "reused ID, new start");
        check(delta.update(events.put(event("g", 3, 905)), 0).isEmpty(), "disabled");
        check(delta.update(events, 1).isEmpty(), "replayed after enabling");
        check(delta.update(new JSONArray().put(event("x", 3, 906)).put(false), 1) == null, "invalid feed");
        check(delta.update(new JSONArray().put(event("x", 3, 906)), 1).size() == 1, "partial feed changed state");
        AlarmDelta other = new AlarmDelta();
        check(other.update(new JSONArray(), 1).isEmpty(), "empty baseline");
        check(other.update(new JSONArray().put(first), 1).size() == 1, "isolated account");
        JSONArray busy = new JSONArray();
        for (int i = 0; i < 4500; i++) busy.put(event("e" + i, 1, 907));
        check(other.update(busy, 1).size() == 4500 && other.update(busy, 1).isEmpty(), "busy feed");
        System.out.println("Alarm delta: baseline, isolation, filtering, deduplication and reconnect passed.");
    }
}
