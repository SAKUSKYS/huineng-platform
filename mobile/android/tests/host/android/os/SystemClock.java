package android.os;

/** JVM test classpath only. The APK always uses the device's elapsedRealtime(). */
public final class SystemClock {
    public static long elapsedRealtime() {
        return System.nanoTime() / 1_000_000L;
    }
}
