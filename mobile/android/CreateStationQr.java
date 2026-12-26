package cn.huinengkj.monitor;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardOpenOption;
import java.util.EnumMap;
import java.util.Locale;
import java.util.Map;
import javax.imageio.ImageIO;

/** Desktop-only issuer. The app does not ship this tool or require Java AWT. */
public final class CreateStationQr {
    private static final int SIZE = 800;

    private static String payload(String input, String name) {
        // The same origin policy as the production mobile client, with no slash or path.
        String origin = StationPolicy.origin(input, false);
        URI uri = URI.create(input);
        if (!uri.getRawPath().isEmpty() || !"https".equals(uri.getScheme())
                || !name.matches("[\\p{L}\\p{N}][\\p{L}\\p{M}\\p{N} ._()#·–—（）-]{0,79}")) {
            throw new IllegalArgumentException();
        }
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        // Disallow alternate numeric IPv4 representations that browsers can reinterpret.
        if (host.matches("(?i)(?:.*\\.)?(?:[0-9]+|0x[0-9a-f]+)\\.?")) {
            String[] parts = host.split("\\.", -1);
            if (parts.length != 4) throw new IllegalArgumentException();
            for (String part : parts) {
                if (!part.matches("0|[1-9][0-9]{0,2}") || Integer.parseInt(part) > 255)
                    throw new IllegalArgumentException();
            }
        }
        // Both fields now exclude quotes, backslashes and control characters.
        return "{\"type\":\"huineng-station\",\"version\":1,\"origin\":\"" + origin
            + "\",\"name\":\"" + name + "\"}";
    }

    private static byte[] render(String text) throws Exception {
        Map<EncodeHintType,Object> hints = new EnumMap<>(EncodeHintType.class);
        hints.put(EncodeHintType.CHARACTER_SET, "UTF-8");
        hints.put(EncodeHintType.ERROR_CORRECTION, ErrorCorrectionLevel.M);
        hints.put(EncodeHintType.MARGIN, 4);
        BitMatrix code = new QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, SIZE, SIZE, hints);
        BufferedImage image = new BufferedImage(SIZE, SIZE, BufferedImage.TYPE_BYTE_BINARY);
        for (int y = 0; y < SIZE; y++)
            for (int x = 0; x < SIZE; x++)
                image.setRGB(x, y, code.get(x, y) ? 0xff000000 : 0xffffffff);
        ImageIO.setUseCache(false);
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        if (!ImageIO.write(image, "png", bytes)) throw new IllegalStateException();
        byte[] png = bytes.toByteArray();
        BufferedImage check = ImageIO.read(new ByteArrayInputStream(png));
        int[] pixels = check.getRGB(0, 0, SIZE, SIZE, null, 0, SIZE);
        if (!text.equals(SiteQr.decodeArgb(pixels, SIZE, SIZE))) throw new IllegalStateException();
        return png;
    }

    public static void main(String[] args) {
        try {
            Path file = Paths.get(args[2]);
            if (!file.toString().toLowerCase(Locale.ROOT).endsWith(".png")) throw new IllegalArgumentException();
            byte[] png = render(payload(args[0], args[1]));
            Files.write(file, png, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE);
        } catch (IllegalArgumentException error) {
            System.err.println("Invalid HTTPS station origin or public display name.");
            System.exit(2);
        } catch (Exception error) {
            System.err.println("PNG generation, QR verification or exclusive file creation failed.");
            System.exit(1);
        }
    }
}
