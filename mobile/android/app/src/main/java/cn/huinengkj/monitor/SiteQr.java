package cn.huinengkj.monitor;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.LuminanceSource;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;

import java.util.EnumMap;
import java.util.Map;

/** Decode only QR codes. Text is untrusted input, never a URL to open here. */
public final class SiteQr {
    static final int MAX_TEXT = 2048;

    public static String decodeArgb(int[] pixels, int width, int height) {
        return decode(new RGBLuminanceSource(width, height, pixels));
    }

    public static String decodeY(byte[] luminance, int width, int height) {
        return decode(new PlanarYUVLuminanceSource(luminance, width, height, 0, 0, width, height, false));
    }

    private static String decode(LuminanceSource source) {
        Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
        hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
        hints.put(DecodeHintType.CHARACTER_SET, "UTF-8");
        QRCodeReader reader = new QRCodeReader();
        for (int i = 0; i < 2; i++) {
            try {
                BinaryBitmap bitmap = new BinaryBitmap(new HybridBinarizer(i == 0 ? source : source.invert()));
                String text = reader.decode(bitmap, hints).getText();
                if (text == null || text.trim().isEmpty()) return null;
                if (text.length() > MAX_TEXT) throw new IllegalArgumentException();
                return text;
            } catch (ReaderException unreadable) {
                // Try the opposite contrast before waiting for another frame.
            }
        }
        return null;
    }

    private SiteQr() {}
}
