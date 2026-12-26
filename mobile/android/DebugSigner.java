// Build host only. The app contains neither this helper nor the apksig library.
import com.android.apksig.ApkSigner;
import com.android.apksig.ApkVerifier;
import com.android.apksig.KeyConfig;
import java.io.File;
import java.io.FileInputStream;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.Collections;

final class DebugSigner {
    private static X509Certificate sign(String[] args) throws Exception {
        char[] password = System.getenv("HN_APK_TEMP_PASSWORD").toCharArray();
        KeyStore store = KeyStore.getInstance("PKCS12");
        try (FileInputStream in = new FileInputStream(args[0])) {
            store.load(in, password);
        }
        X509Certificate cert = (X509Certificate) store.getCertificate("debug");
        ApkSigner.SignerConfig config = new ApkSigner.SignerConfig.Builder(
            "debug", new KeyConfig.Jca((PrivateKey) store.getKey("debug", password)), Collections.singletonList(cert)
        ).build();
        File signed = new File(args[2]);
        new ApkSigner.Builder(Collections.singletonList(config))
            .setInputApk(new File(args[1])).setOutputApk(signed)
            .setV1SigningEnabled(false).setV2SigningEnabled(true).setV3SigningEnabled(true)
            .setV4SigningEnabled(false).setAlignmentPreserved(false).build().sign();
        return cert;
    }

    public static void main(String[] args) throws Exception {
        boolean verifyOnly = args[0].equals("--verify");
        X509Certificate cert = verifyOnly ? null : sign(args);
        File signed = new File(verifyOnly ? args[1] : args[2]);
        ApkVerifier.Result check = new ApkVerifier.Builder(signed).build().verify();
        if (!check.isVerified() || !check.isVerifiedUsingV2Scheme() || !check.isVerifiedUsingV3Scheme()
                || check.getSignerCertificates().size() != 1
                || (!verifyOnly && !check.getSignerCertificates().get(0).equals(cert))) {
            throw new IllegalStateException("Debug signature verification failed: " + check.getErrors());
        }
        System.out.println("APK verified with Android v2 and v3 signatures.");
        byte[] fingerprint = java.security.MessageDigest.getInstance("SHA-256")
            .digest(check.getSignerCertificates().get(0).getEncoded());
        System.out.print("Signer certificate SHA-256: ");
        for (byte value : fingerprint) System.out.printf("%02x", value & 255);
        System.out.println();
    }
}
