package cn.huinengkj.monitor;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ImageFormat;
import android.graphics.Insets;
import android.graphics.Paint;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.SystemClock;
import android.util.Size;
import android.view.Gravity;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.util.Arrays;

/** Private, offline QR scanner. Neither image bytes nor file URIs enter the WebView. */
public final class ScanActivity extends Activity implements SurfaceHolder.Callback {
    static final String IMAGE_ONLY = "imageOnly";
    static final String TEXT = "text";
    static final String ERROR = "error";
    private static final int CAMERA_REQUEST = 1;
    private static final int PICK_REQUEST = 2;
    private static final String TOO_LONG = "二维码内容过长，请使用站点专用二维码。";
    private static final int MAX_FILE = 8 * 1024 * 1024;
    private final HandlerThread thread = new HandlerThread("site-qr");
    private Handler decoder;
    private TextView notice;
    private SurfaceView preview;
    private Button pick;
    private CameraDevice camera;
    private ImageReader reader;
    private boolean resumed, ready, opening, picking, reading, unavailable;
    private volatile int generation;
    private long lastFrame;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        thread.start();
        decoder = new Handler(thread.getLooper());
        createLayout();
        if (state != null && state.getBoolean("picking")) {
            picking = true;
            pick.setEnabled(false);
        } else if (getIntent().getBooleanExtra(IMAGE_ONLY, false)) {
            pickImage();
        } else if (!getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
            fallback("此设备没有可用相机。");
        } else if (!permitted()) {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_REQUEST);
        }
    }

    private int dp(int n) {
        return Math.round(getResources().getDisplayMetrics().density * n);
    }

    private void createLayout() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(0xff0b1625);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        TextView title = new TextView(this);
        title.setText("扫描站点二维码");
        title.setTextSize(21);
        title.setTextColor(Color.WHITE);
        title.setGravity(Gravity.CENTER);
        title.setPadding(0, dp(22), 0, dp(18));
        root.addView(title);
        FrameLayout finder = new FrameLayout(this);
        preview = new SurfaceView(this);
        preview.getHolder().addCallback(this);
        finder.addView(preview);
        finder.addView(new View(this) {
            private final Paint pen = new Paint(Paint.ANTI_ALIAS_FLAG);
            @Override protected void onDraw(Canvas canvas) {
                float side = Math.min(getWidth(), getHeight()) * .72f;
                float x = (getWidth() - side) / 2, y = (getHeight() - side) / 2;
                pen.setColor(0x7705101c);
                canvas.drawRect(0, 0, getWidth(), y, pen);
                canvas.drawRect(0, y + side, getWidth(), getHeight(), pen);
                canvas.drawRect(0, y, x, y + side, pen);
                canvas.drawRect(x + side, y, getWidth(), y + side, pen);
                pen.setColor(0xff8bc9ff);
                pen.setStrokeWidth(dp(3));
                for (int i = 0; i < 4; i++) {
                    canvas.drawLine(x, y, x + dp(23), y, pen);
                    canvas.drawLine(x, y, x, y + dp(23), pen);
                    canvas.rotate(90, getWidth() / 2f, getHeight() / 2f);
                }
            }
        });
        root.addView(finder, new LinearLayout.LayoutParams(-1, 0, 1));
        notice = new TextView(this);
        notice.setGravity(Gravity.CENTER);
        notice.setTextSize(15);
        notice.setTextColor(0xffd2e3f5);
        notice.setPadding(dp(18), dp(20), dp(18), dp(12));
        notice.setText("将二维码放入框内，识别后请核对站点地址。\n图像仅在本机处理。");
        root.addView(notice);
        LinearLayout actions = new LinearLayout(this);
        actions.setPadding(dp(14), 0, dp(14), dp(18));
        Button cancel = new Button(this);
        cancel.setText("取消");
        cancel.setOnClickListener(v -> finish());
        pick = new Button(this);
        pick.setText("从本机选图");
        pick.setOnClickListener(v -> pickImage());
        actions.addView(cancel, new LinearLayout.LayoutParams(0, dp(56), 1));
        actions.addView(pick, new LinearLayout.LayoutParams(0, dp(56), 1));
        root.addView(actions);
        setContentView(root);
    }

    private boolean permitted() {
        return checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] names, int[] grants) {
        super.onRequestPermissionsResult(code, names, grants);
        if (code != CAMERA_REQUEST) return;
        if (permitted()) startCamera();
        else fallback("未授予相机权限。");
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putBoolean("picking", picking);
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        startCamera();
    }

    @Override protected void onPause() {
        resumed = false;
        stopCamera();
        super.onPause();
    }

    @Override protected void onDestroy() {
        stopCamera();
        thread.quitSafely();
        super.onDestroy();
    }

    @Override public void surfaceCreated(SurfaceHolder holder) {
        ready = true;
        startCamera();
    }

    @Override public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {}

    @Override public void surfaceDestroyed(SurfaceHolder holder) {
        ready = false;
        stopCamera();
    }

    private void stopCamera() {
        generation++;
        opening = false;
        if (camera != null) {
            camera.close();
            camera = null;
        }
        if (reader != null) {
            ImageReader old = reader;
            reader = null;
            old.setOnImageAvailableListener(null, null);
            decoder.post(old::close);
        }
    }

    private void fallback(String reason) {
        stopCamera();
        unavailable = true;
        notice.setText(reason + "可从本机选择二维码图片，或返回手动输入站点地址。");
    }

    private static Size previewSize(StreamConfigurationMap map) {
        Size best = null;
        if (map == null) return null;
        Size[] display = map.getOutputSizes(SurfaceHolder.class);
        Size[] yuv = map.getOutputSizes(ImageFormat.YUV_420_888);
        if (display == null || yuv == null) return null;
        for (Size size : yuv) {
            if (size.getWidth() > 1280 || size.getHeight() > 960 || !Arrays.asList(display).contains(size)) continue;
            if (best == null || size.getWidth() * size.getHeight() > best.getWidth() * best.getHeight()) best = size;
        }
        return best;
    }

    @SuppressLint("MissingPermission")
    private void startCamera() {
        if (!resumed || !ready || opening || camera != null || picking || reading
                || unavailable || !permitted() || isFinishing()) return;
        int token = ++generation;
        opening = true;
        CameraManager manager = getSystemService(CameraManager.class);
        try {
            String id = null;
            Size selected = null;
            int sensorRotation = 0;
            for (String candidate : manager.getCameraIdList()) {
                CameraCharacteristics info = manager.getCameraCharacteristics(candidate);
                Size size = previewSize(info.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP));
                if (size == null) continue;
                id = candidate;
                selected = size;
                Integer orientation = info.get(CameraCharacteristics.SENSOR_ORIENTATION);
                sensorRotation = orientation == null ? 0 : orientation;
                if (Integer.valueOf(CameraCharacteristics.LENS_FACING_BACK).equals(
                        info.get(CameraCharacteristics.LENS_FACING))) break;
            }
            if (id == null) {
                fallback("未找到支持扫码的相机。");
                return;
            }
            // Preserve the sensor aspect ratio in the portrait finder instead of stretching QR codes.
            View finder = (View) preview.getParent();
            double ratio = (double) selected.getWidth() / selected.getHeight();
            if (sensorRotation % 180 != 0) ratio = 1 / ratio;
            int width = Math.max(finder.getWidth(), (int) Math.ceil(finder.getHeight() * ratio));
            if (width > 0) preview.setLayoutParams(new FrameLayout.LayoutParams(
                    width, (int) Math.ceil(width / ratio), Gravity.CENTER));
            preview.getHolder().setFixedSize(selected.getWidth(), selected.getHeight());
            reader = ImageReader.newInstance(selected.getWidth(), selected.getHeight(), ImageFormat.YUV_420_888, 2);
            reader.setOnImageAvailableListener(source -> decodeFrame(source, token), decoder);
            manager.openCamera(id, new CameraDevice.StateCallback() {
                @Override public void onOpened(CameraDevice device) {
                    if (token != generation) { device.close(); return; }
                    opening = false;
                    camera = device;
                    startPreview(device, token);
                }

                @Override public void onDisconnected(CameraDevice device) {
                    device.close();
                    if (token == generation) fallback("相机连接已断开。");
                }

                @Override public void onError(CameraDevice device, int code) {
                    device.close();
                    if (token == generation) fallback("相机暂时不可用。");
                }
            }, null);
        } catch (CameraAccessException | RuntimeException failure) {
            fallback("相机暂时不可用。");
        }
    }

    @SuppressWarnings("deprecation")
    private void startPreview(CameraDevice device, int token) {
        try {
            Surface screen = preview.getHolder().getSurface();
            Surface frames = reader.getSurface();
            CaptureRequest.Builder request = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
            request.addTarget(screen);
            request.addTarget(frames);
            device.createCaptureSession(Arrays.asList(screen, frames), new CameraCaptureSession.StateCallback() {
                @Override public void onConfigured(CameraCaptureSession session) {
                    if (token != generation) { session.close(); return; }
                    try {
                        session.setRepeatingRequest(request.build(), null, null);
                    } catch (CameraAccessException | RuntimeException failure) {
                        fallback("无法启动相机预览。");
                    }
                }

                @Override public void onConfigureFailed(CameraCaptureSession session) {
                    if (token == generation) fallback("此相机无法启动预览。");
                }
            }, null);
        } catch (CameraAccessException | RuntimeException failure) {
            fallback("无法启动相机预览。");
        }
    }

    private void decodeFrame(ImageReader source, int token) {
        if (token != generation) return;
        try (Image image = source.acquireLatestImage()) {
            long now = SystemClock.elapsedRealtime();
            if (image == null || now - lastFrame < 180) return;
            lastFrame = now;
            int w = image.getWidth(), h = image.getHeight();
            Image.Plane y = image.getPlanes()[0];
            ByteBuffer buffer = y.getBuffer();
            int offset = buffer.position();
            byte[] light = new byte[w * h];
            for (int row = 0; row < h; row++) {
                buffer.position(offset + row * y.getRowStride());
                buffer.get(light, row * w, w);
            }
            String text = SiteQr.decodeY(light, w, h);
            if (text != null) runOnUiThread(() -> { if (generation == token) complete(TEXT, text); });
        } catch (IllegalArgumentException invalid) {
            runOnUiThread(() -> { if (generation == token) complete(ERROR, TOO_LONG); });
        } catch (RuntimeException badFrame) {
            runOnUiThread(() -> { if (generation == token) fallback("相机无法读取图像。"); });
        }
    }

    private void pickImage() {
        if (picking || reading) return;
        stopCamera();
        picking = true;
        pick.setEnabled(false);
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("image/*").putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        try {
            startActivityForResult(picker, PICK_REQUEST);
        } catch (RuntimeException unavailable) {
            complete(ERROR, "无法打开本机图片选择器，请手动输入站点。");
        }
    }

    @Override
    protected void onActivityResult(int code, int status, Intent data) {
        super.onActivityResult(code, status, data);
        if (code != PICK_REQUEST || !picking) return;
        picking = false;
        if (status != RESULT_OK) { finish(); return; }
        Uri uri = data == null ? null : data.getData();
        if (uri == null || !"content".equals(uri.getScheme())) {
            complete(ERROR, "请选择本机二维码图片。");
            return;
        }
        reading = true;
        notice.setText("正在本机识别二维码…");
        decoder.post(() -> {
            try {
                String text = readImage(uri);
                if (text == null) runOnUiThread(() -> complete(ERROR, "未识别到二维码，请选择更清晰的图片。"));
                else runOnUiThread(() -> complete(TEXT, text));
            } catch (IllegalArgumentException invalid) {
                runOnUiThread(() -> complete(ERROR, TOO_LONG));
            } catch (IOException | RuntimeException | OutOfMemoryError failure) {
                runOnUiThread(() -> complete(ERROR, "无法读取图片，请选择 8 MB 以内的二维码截图。"));
            }
        });
    }

    private String readImage(Uri uri) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (InputStream input = getContentResolver().openInputStream(uri)) {
            if (input == null) throw new IOException();
            byte[] chunk = new byte[16384];
            int n;
            while ((n = input.read(chunk)) != -1) {
                if (bytes.size() + n > MAX_FILE) throw new IOException();
                bytes.write(chunk, 0, n);
            }
        }
        byte[] encoded = bytes.toByteArray();
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(encoded, 0, encoded.length, options);
        int w = options.outWidth, h = options.outHeight;
        if (w < 21 || h < 21 || w > 16384 || h > 16384 || (long) w * h > 100000000L) throw new IOException();
        options.inJustDecodeBounds = false;
        options.inSampleSize = 1;
        while ((long) w * h / options.inSampleSize / options.inSampleSize > 2400000L) options.inSampleSize *= 2;
        Bitmap bitmap = BitmapFactory.decodeByteArray(encoded, 0, encoded.length, options);
        if (bitmap == null) throw new IOException();
        try {
            int width = bitmap.getWidth(), height = bitmap.getHeight();
            int[] pixels = new int[width * height];
            bitmap.getPixels(pixels, 0, width, 0, 0, width, height);
            return SiteQr.decodeArgb(pixels, width, height);
        } finally {
            bitmap.recycle();
        }
    }

    private void complete(String key, String value) {
        if (isFinishing() || isDestroyed()) return;
        setResult(RESULT_OK, new Intent().putExtra(key, value));
        finish();
    }
}
