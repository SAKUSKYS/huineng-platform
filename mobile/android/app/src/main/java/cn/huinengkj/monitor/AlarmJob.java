package cn.huinengkj.monitor;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;

import java.lang.ref.WeakReference;
import java.util.concurrent.TimeUnit;

/** Reuses an existing in-memory customer session, never restarts one. */
public final class AlarmJob extends JobService {
    static final int ID = 20835;
    private static volatile WeakReference<AlarmWatch> owner = new WeakReference<>(null);
    private JobParameters running;

    static void attach(Context context, AlarmWatch watch) {
        owner = new WeakReference<>(watch);
        cancel(context);
    }

    static boolean current(AlarmWatch watch) {
        return owner.get() == watch;
    }

    static boolean schedule(Context context, AlarmWatch watch) {
        if (owner.get() != watch) return false;
        JobInfo job = new JobInfo.Builder(ID, new ComponentName(context, AlarmJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(TimeUnit.MINUTES.toMillis(15))
                .build();
        try {
            return context.getSystemService(JobScheduler.class).schedule(job) == JobScheduler.RESULT_SUCCESS;
        } catch (IllegalStateException | SecurityException unavailable) {
            return false;
        }
    }

    static void stop(Context context, AlarmWatch watch) {
        if (owner.get() == watch) cancel(context);
    }

    private static void cancel(Context context) {
        context.getSystemService(JobScheduler.class).cancel(ID);
    }

    @Override public boolean onStartJob(JobParameters params) {
        AlarmWatch watch = owner.get();
        if (watch == null) {
            // The OS reclaimed the app. No authenticated session can survive that.
            cancel(this);
            return false;
        }
        running = params;
        Handler main = new Handler(Looper.getMainLooper());
        watch.check(() -> main.post(() -> {
            if (running == params) {
                running = null;
                jobFinished(params, false);
            }
        }));
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        running = null;
        return false;
    }
}
