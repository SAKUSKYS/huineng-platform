package cn.huinengkj.monitor;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;
import java.util.Collections;

/** Host-only test. Generates synthetic gallery pixels and rotated camera luminance. */
public final class SiteQrTest {
    private static final int SIZE = 640;

    private static BitMatrix encode(String text) throws Exception {
        return new QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, SIZE, SIZE,
            Collections.singletonMap(EncodeHintType.CHARACTER_SET, "UTF-8"));
    }

    private static void check(boolean ok, String test) {
        if (!ok) throw new AssertionError(test);
    }

    private static int[] pixels(BitMatrix matrix) {
        int[] pixels = new int[SIZE * SIZE];
        for (int i = 0; i < pixels.length; i++) {
            pixels[i] = matrix.get(i % SIZE, i / SIZE) ? 0xff111111 : 0xffeeeeee;
        }
        return pixels;
    }

    public static void main(String[] args) throws Exception {
        String text = "{\"type\":\"huineng-station\",\"version\":1,"
            + "\"name\":\"光伏测试站\",\"origin\":\"https://solar.example.org:9443\"}";
        BitMatrix code = encode(text);
        check(text.equals(SiteQr.decodeArgb(pixels(code), SIZE, SIZE)), "gallery ARGB");
        byte[] frame = new byte[SIZE * SIZE];
        check(SiteQr.decodeY(frame, SIZE, SIZE) == null, "blank camera frame");
        for (int i = 0; i < frame.length; i++) {
            frame[i] = (byte)(code.get(i / SIZE, SIZE - 1 - i % SIZE) ? 28 : 215);
        }
        check(text.equals(SiteQr.decodeY(frame, SIZE, SIZE)), "rotated camera frame");
        for (int i = 0; i < frame.length; i++) frame[i] = (byte)~frame[i];
        check(text.equals(SiteQr.decodeY(frame, SIZE, SIZE)), "inverted frame");
        int[] oversized = pixels(encode(new String(new char[2049]).replace('\0', 'x')));
        try {
            SiteQr.decodeArgb(oversized, SIZE, SIZE);
            throw new AssertionError("oversized QR was not rejected");
        } catch (IllegalArgumentException expected) {
            System.out.println("QR tests passed: ARGB, blank, rotation, inversion, length limit.");
        }
    }
}
