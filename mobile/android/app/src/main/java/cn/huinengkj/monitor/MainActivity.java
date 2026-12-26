package cn.huinengkj.monitor;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.CookieHandler;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/** The renderer gets only packaged files. All station traffic goes through StationBridge. */
public final class MainActivity extends Activity {
    private static final String START = "https://appassets.androidplatform.net/www/index.html";
    private static final int TOP = Color.rgb(11, 22, 37);
    private static final int BOTTOM = Color.rgb(17, 33, 54);
    private static final int REQUEST_SCAN = 318;
    private boolean scanning;
    private WebView web;
    private StationBridge bridge;
    private AlarmWatch watch;

    @Override
    @SuppressLint("SetJavaScriptEnabled")
    @SuppressWarnings("deprecation")
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        // Keep small phones portrait. Large and resizable devices follow the user's orientation.
        if (getResources().getConfiguration().smallestScreenWidthDp < 600 && !isInMultiWindowMode()) {
            setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
        }
        // Never turn Intent data, extras or a restored browsing history into a navigation.
        FrameLayout frame = new FrameLayout(this);
        frame.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                new int[] { TOP, BOTTOM }));
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            frame.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                // The parent already accounts for bars, cutout and keyboard, including Android 15.
                return WindowInsets.CONSUMED;
            });
        }
        WebView.setWebContentsDebuggingEnabled(false);
        CookieHandler.setDefault(null); // No shared HTTP cookie store across stations.
        web = new WebView(this);
        web.setBackgroundColor(TOP);
        web.setSaveEnabled(false);
        web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        web.setFilterTouchesWhenObscured(true);
        web.setDownloadListener((url, agent, disposition, mime, length) -> {});
        web.setLongClickable(false);
        web.setOnLongClickListener(v -> true);
        CookieManager.getInstance().setAcceptCookie(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        WebSettings settings = web.getSettings();
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setGeolocationEnabled(false);
        settings.setSaveFormData(false);
        settings.setSavePassword(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(true); // No WebChromeClient accepts new windows.
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(false); // Only StationBridge may persist the verified station.
        web.setWebViewClient(new LocalPage());
        boolean debug = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        bridge = new StationBridge(debug, script -> runOnUiThread(() -> {
            if (web != null && START.equals(web.getUrl())) web.evaluateJavascript(script, null);
        }), getSharedPreferences("site_binding", MODE_PRIVATE),
                imageOnly -> runOnUiThread(() -> startScan(imageOnly)));
        watch = new AlarmWatch(this, bridge::pollAlarms, script -> runOnUiThread(() -> {
            if (web != null && START.equals(web.getUrl())) web.evaluateJavascript(script, null);
        }));
        bridge.watch = watch;
        web.addJavascriptInterface(watch, "HuinengAlerts");
        web.addJavascriptInterface(bridge, "HuinengNative");
        frame.addView(web, FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT);
        setContentView(frame);
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        }
        web.loadUrl(START);
    }

    private final class LocalPage extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            String path = uri.getEncodedPath();
            if (!"GET".equals(request.getMethod()) || !"https".equals(uri.getScheme())
                    || !"appassets.androidplatform.net".equals(uri.getEncodedAuthority())
                    || uri.getEncodedQuery() != null || uri.getEncodedFragment() != null
                    || path == null || !path.matches("/www/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+[.][a-z0-9]+")
                    || request.isForMainFrame() != "/www/index.html".equals(path)) {
                return denied();
            }
            String type;
            switch (path.substring(path.lastIndexOf('.') + 1)) {
                case "html": type = "text/html"; break;
                case "css": type = "text/css"; break;
                case "js": type = "text/javascript"; break;
                case "json":
                    if (!"/www/stations.json".equals(path)
                            && !(bridge.isDebugBuild() && "/www/example.json".equals(path))) return denied();
                    type = "application/json";
                    break;
                case "svg": type = "image/svg+xml"; break;
                case "webp": type = "image/webp"; break;
                case "png": type = "image/png"; break;
                case "jpg": type = "image/jpeg"; break;
                case "woff2": type = "font/woff2"; break;
                default: return denied();
            }
            Map<String, String> headers = new HashMap<>();
            headers.put("Content-Security-Policy", "default-src 'none'; script-src 'self'; "
                    + "style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; "
                    + "worker-src 'none'; frame-src 'none'; frame-ancestors 'none'; "
                    + "object-src 'none'; base-uri 'none'; form-action 'none'");
            headers.put("X-Content-Type-Options", "nosniff");
            headers.put("Cache-Control", "no-store");
            try {
                InputStream stream = getAssets().open(path.substring(1));
                return new WebResourceResponse(type, type.startsWith("text/") ? "UTF-8" : null,
                        200, "OK", headers, stream);
            } catch (IOException missing) {
                return denied();
            }
        }

        private WebResourceResponse denied() {
            return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
                    Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
        }
    }

    private void startScan(boolean imageOnly) {
        if (web == null || isFinishing() || scanning || !START.equals(web.getUrl())) return;
        scanning = true;
        try {
            startActivityForResult(new Intent(this, ScanActivity.class)
                    .putExtra(ScanActivity.IMAGE_ONLY, imageOnly), REQUEST_SCAN);
        } catch (RuntimeException unavailable) {
            scanning = false;
            bridge.scanResult("", "无法打开扫码页面，请手动输入站点。");
        }
    }

    @Override
    protected void onActivityResult(int request, int status, Intent data) {
        super.onActivityResult(request, status, data);
        if (request != REQUEST_SCAN || !scanning) return;
        scanning = false;
        if (status != RESULT_OK || data == null) {
            bridge.scanResult("", "");
            return;
        }
        String text = data.getStringExtra(ScanActivity.TEXT);
        String error = data.getStringExtra(ScanActivity.ERROR);
        if (text != null && text.length() <= SiteQr.MAX_TEXT) bridge.scanResult(text, "");
        else bridge.scanResult("", error == null ? "二维码无效，请重新选择。" : error);
    }

    @Override
    public void onBackPressed() {
        handleBack();
    }

    private void handleBack() {
        web.evaluateJavascript("typeof window.onHuinengBack==='function' && window.onHuinengBack()===true",
                handled -> {
                    if (web != null && !"true".equals(handled)) moveTaskToBack(true);
                });
    }

    @Override protected void onResume() {
        super.onResume();
        watch.resume();
    }

    @Override protected void onStop() {
        watch.background();
        super.onStop();
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        watch.open(intent);
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        watch.permissions(code);
    }

    @Override
    protected void onDestroy() {
        watch.close();
        bridge.close();
        web.removeJavascriptInterface("HuinengAlerts");
        web.removeJavascriptInterface("HuinengNative");
        web.stopLoading();
        ((FrameLayout) web.getParent()).removeView(web);
        web.destroy();
        web = null;
        super.onDestroy();
    }
}
