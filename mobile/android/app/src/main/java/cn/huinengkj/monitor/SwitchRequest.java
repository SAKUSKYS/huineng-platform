package cn.huinengkj.monitor;

import org.json.JSONException;
import org.json.JSONObject;

/** Only the local simulator subset. No device address, role or generic dispatch path comes from JS. */
final class SwitchRequest {
    static void validate(String path, JSONObject body) throws JSONException {
        boolean challenge = StationPolicy.SECURITY.equals(path);
        if (body.length() != (challenge ? 6 : 7)
                || !text(body,"requestId").matches("[a-f0-9]{32}")
                || !text(body,"pointId").matches("out[123][.]s")
                || text(body,"reason").trim().isEmpty() || text(body,"reason").length() > 120
                || !text(body,"reason").matches("[^\\p{Cc}\\p{Cf}]+")
                || bit(body,"expected") == bit(body,"target")) throw new IllegalArgumentException();
        if (challenge) {
            if (!"controlSend".equals(text(body,"action"))) throw new IllegalArgumentException();
            return;
        }
        Object at = body.get("sampleTime");
        if (!(at instanceof Long || at instanceof Integer) || body.getLong("sampleTime") <= 0
                || body.getLong("sampleTime") > 9007199254740991L) throw new IllegalArgumentException();
        JSONObject proof = body.getJSONObject("verification");
        String method = text(proof,"method");
        if ("password".equals(method) && proof.length() == 2) {
            String password = text(proof, "password");
            if (!password.trim().isEmpty() && password.length() <= 128) return;
        }
        if ("sms".equals(method) && proof.length() == 3
                && text(proof,"challengeId").matches("[a-zA-Z0-9_-]{32}")
                && text(proof,"code").matches("[0-9]{6}")) return;
        throw new IllegalArgumentException();
    }

    private static String text(JSONObject data, String name) throws JSONException {
        Object value = data.get(name);
        if (!(value instanceof String)) throw new IllegalArgumentException();
        return (String) value;
    }

    private static int bit(JSONObject data, String name) throws JSONException {
        if (data.get(name) instanceof Integer) {
            int n = data.getInt(name);
            if (n == 0 || n == 1) return n;
        }
        throw new IllegalArgumentException();
    }
    private SwitchRequest() {}
}
