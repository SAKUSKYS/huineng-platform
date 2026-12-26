package cn.huinengkj.monitor;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/** Per-session, in-memory deduplication. Never persist alarm IDs, devices or messages. */
final class AlarmDelta {
    private static final int KEEP = 4096;
    private final LinkedHashSet<String> recent = new LinkedHashSet<>();
    private boolean initialized;

    static final class Event {
        final int level;
        final long start;

        Event(int level, long start) {
            this.level = level;
            this.start = start;
        }
    }

    // The first successful response is a baseline, including an empty events array.
    // A malformed snapshot must not silently become an empty baseline.
    List<Event> update(JSONArray events, int minimum) {
        if (events == null) return null;
        Set<String> present = new HashSet<>();
        List<Event> delta = new ArrayList<>();
        for (int i = 0; i < events.length(); i++) {
            JSONObject row = events.optJSONObject(i);
            if (row == null || !(row.opt("id") instanceof String) || !(row.opt("start") instanceof Number)
                    || !(row.opt("level") instanceof Number)) return null;
            String id = row.optString("id");
            long start = row.optLong("start");
            int level = row.optInt("level");
            if (id.trim().isEmpty() || start <= 0 || level < 1 || level > 3
                    || start != row.optDouble("start") || level != row.optDouble("level")) return null;
            String key = start + ":" + id;
            if (present.add(key) && initialized && minimum > 0 && level >= minimum
                    && row.isNull("end") && !row.optBoolean("closedManually") && !recent.contains(key)) {
                delta.add(new Event(level, start));
            }
        }
        // Keep every visible record even on busy sites, plus recently absent records
        // so that reordered snapshots and a short-lived empty feed do not replay alarms.
        recent.removeAll(present);
        while (recent.size() > KEEP) recent.remove(recent.iterator().next());
        recent.addAll(present);
        initialized = true;
        return delta;
    }
}
