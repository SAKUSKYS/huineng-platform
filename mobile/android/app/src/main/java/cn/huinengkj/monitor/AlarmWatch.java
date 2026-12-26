package cn.huinengkj.monitor;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.provider.Settings;
import android.service.notification.StatusBarNotification;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;

/** Opt-in Android notifications, scoped to the same account and origin as favorites. */
public final class AlarmWatch implements StationBridge.AlertSink {
    private static final String CHANNEL = "station_events";
    private static final String OPEN = "cn.huinengkj.monitor.ALARMS";
    private static final int PERMISSION = 821;
    private static final int INDIVIDUAL_LIMIT = 4;
    private static final String[] LEVEL = {"", "普通", "严重", "紧急"};
    private final Activity activity;
    private final NotificationManager messages;
    private final SharedPreferences preferences;
    private final Consumer<Runnable> poll;
    private final Consumer<String> deliver;
    private AlarmDelta delta = new AlarmDelta();
    private String scope, nonce;
    private boolean visible, scheduled, closed, denied;
    private int minimum, pending, sequence;
    private long lastCheck;

    AlarmWatch(Activity activity, Consumer<Runnable> poll, Consumer<String> deliver) {
        this.activity = activity;
        this.poll = poll;
        this.deliver = deliver;
        preferences = activity.getSharedPreferences("site_binding", Context.MODE_PRIVATE);
        messages = activity.getSystemService(NotificationManager.class);
        AlarmJob.attach(activity, this);
        dismiss();
    }

    private void dismiss() {
        if (!AlarmJob.current(this)) return;
        for (StatusBarNotification item : messages.getActiveNotifications()) {
            if (CHANNEL.equals(item.getTag())) messages.cancel(CHANNEL, item.getId());
        }
    }

    private boolean needsPermission() {
        return Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED;
    }

    private boolean allowed() {
        if (needsPermission() || !messages.areNotificationsEnabled()) return false;
        NotificationChannel channel = messages.getNotificationChannel(CHANNEL);
        return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    private void changed() {
        if (!closed && visible) deliver.accept("window.onHuinengAlerts && window.onHuinengAlerts()");
    }

    @JavascriptInterface public synchronized String status() {
        boolean enabled = allowed();
        try {
            return new JSONObject().put("ready", scope != null).put("level", minimum)
                    .put("allowed", enabled).put("blocked", !enabled && (denied || !needsPermission()))
                    .put("scheduled", scheduled).put("pending", pending != 0)
                    .put("lastCheck", lastCheck).toString();
        } catch (JSONException impossible) {
            throw new AssertionError(impossible);
        }
    }

    @JavascriptInterface public synchronized void configure(int level) {
        if (level < 0 || level > 3 || scope == null || !visible || pending != 0) return;
        String request = nonce;
        activity.runOnUiThread(() -> choose(request, level));
    }

    private synchronized void choose(String request, int level) {
        if (!request.equals(nonce) || !visible || pending != 0) return;
        if (level > 0 && needsPermission()) {
            pending = level;
            activity.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, PERMISSION);
            changed();
            return;
        }
        if (level == 0 || allowed()) {
            minimum = level;
            if (level == 0) {
                preferences.edit().remove(scope).apply();
                nonce = UUID.randomUUID().toString();
                dismiss();
            } else {
                preferences.edit().putInt(scope, level).apply();
            }
        }
        reconcile();
        changed();
    }

    synchronized void permissions(int code) {
        if (code != PERMISSION || pending == 0) return;
        int level = pending;
        pending = 0;
        denied = needsPermission();
        if (!denied && scope != null) choose(nonce, level);
        else changed();
    }

    @JavascriptInterface public synchronized void settings() {
        if (scope == null || !visible) return;
        activity.runOnUiThread(() -> {
            try {
                activity.startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, activity.getPackageName()));
            } catch (ActivityNotFoundException unsupported) {
                // A vendor ROM without this settings page can still use the in-app off switch.
            }
        });
    }

    private void reconcile() {
        if (scope == null || minimum == 0 || !allowed()) {
            if (scheduled) AlarmJob.stop(activity, this);
            scheduled = false;
        } else if (!scheduled) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "站点告警",
                    NotificationManager.IMPORTANCE_HIGH);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
            messages.createNotificationChannel(channel);
            scheduled = AlarmJob.schedule(activity, this);
        }
    }

    @Override public synchronized void accept(String key, JSONArray events) {
        if (closed || !AlarmJob.current(this)) return;
        if (key == null) { clear(); return; }
        String account = "alertLevel." + key;
        boolean initial = !account.equals(scope);
        if (initial) clear();
        List<AlarmDelta.Event> eventsToShow = delta.update(events, minimum);
        if (eventsToShow == null) return;
        lastCheck = System.currentTimeMillis();
        if (initial) {
            scope = account;
            nonce = UUID.randomUUID().toString();
            int stored = preferences.getInt(scope, 0);
            minimum = stored >= 1 && stored <= 3 ? stored : 0;
            reconcile();
            changed();
        }
        if (!eventsToShow.isEmpty() && allowed()) notifyEvents(eventsToShow);
    }

    private void notifyEvents(List<AlarmDelta.Event> batch) {
        // Keep Binder calls bounded after a long network outage. Always show urgent
        // events first. No alarm records are removed from the station's full list.
        batch.sort((left, right) -> left.level != right.level
                ? Integer.compare(right.level, left.level) : Long.compare(right.start, left.start));
        int count = Math.min(batch.size(), INDIVIDUAL_LIMIT);
        for (int i = 0; i < count; i++) {
            AlarmDelta.Event alarm = batch.get(i);
            post(LEVEL[alarm.level] + "告警", "点按查看站点告警记录", alarm.start);
        }
        if (batch.size() > count) {
            int[] more = new int[4];
            for (int i = count; i < batch.size(); i++) more[batch.get(i).level]++;
            post("另有 " + (batch.size() - count) + " 条新告警",
                    "紧急 " + more[3] + " · 严重 " + more[2] + " · 普通 " + more[1], lastCheck);
        }
    }

    @JavascriptInterface public synchronized void preview() {
        if (scope != null && visible && minimum > 0 && allowed()) {
            post("告警通知预览", "点按打开告警列表", System.currentTimeMillis());
        }
    }

    private void post(String title, String message, long time) {
        // No station data, credentials, arbitrary destination or event text in the OS payload.
        Intent intent = new Intent(activity, activity.getClass()).setAction(OPEN)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra("session", nonce);
        PendingIntent open = PendingIntent.getActivity(activity, nonce.hashCode(), intent,
                PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(activity, CHANNEL)
                .setSmallIcon(R.drawable.ic_alarm).setColor(0xff2378cd)
                .setWhen(time).setShowWhen(true).setContentTitle(title).setContentText(message)
                .setVisibility(Notification.VISIBILITY_PRIVATE).setCategory(Notification.CATEGORY_EVENT)
                .setContentIntent(open).setAutoCancel(true).build();
        try {
            messages.notify(CHANNEL, ++sequence, notification);
        } catch (SecurityException revoked) {
            reconcile();
        }
    }

    synchronized void open(Intent intent) {
        if (nonce != null && minimum > 0 && intent != null && OPEN.equals(intent.getAction())
                && nonce.equals(intent.getStringExtra("session"))) {
            deliver.accept("window.onHuinengOpenAlarms && window.onHuinengOpenAlarms()");
        }
    }

    synchronized void resume() {
        visible = true;
        reconcile();
        changed();
    }

    synchronized void background() {
        visible = false;
    }

    void check(Runnable done) {
        // Never hold our lock while calling into the synchronized station bridge.
        synchronized (this) {
            if (closed || visible || !scheduled || !allowed()) {
                done.run();
                return;
            }
        }
        poll.accept(done);
    }

    @Override public synchronized void clear() {
        if (scope == null) return;
        scope = nonce = null;
        minimum = pending = 0;
        lastCheck = 0;
        delta = new AlarmDelta();
        reconcile();
        dismiss();
        changed();
    }

    synchronized void close() {
        closed = true;
        clear();
    }
}
