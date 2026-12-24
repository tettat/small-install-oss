package io.github.smallinstall;

import android.content.Context;
import android.security.keystore.*;
import android.util.Base64;
import java.security.KeyStore;
import java.nio.charset.StandardCharsets;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;

final class Accounts {
    private static final String NAME = "smallinstall.accounts";

    private static SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!store.containsAlias(NAME)) {
            KeyGenerator generator = KeyGenerator.getInstance("AES", "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(NAME,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            generator.generateKey();
        }
        return (SecretKey) store.getKey(NAME, null);
    }

    static JSONArray load(Context context) throws Exception {
        String sealed = context.getSharedPreferences(NAME,0).getString("profiles","");
        if (sealed.isEmpty()) return new JSONArray();
        String[] pair = sealed.split(":");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128,Base64.decode(pair[0],0)));
        return new JSONArray(new String(cipher.doFinal(Base64.decode(pair[1],0)), StandardCharsets.UTF_8));
    }

    static void save(Context context, JSONArray profiles) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE,key());
        String sealed = Base64.encodeToString(cipher.getIV(),Base64.NO_WRAP) + ":" +
                Base64.encodeToString(cipher.doFinal(profiles.toString().getBytes(StandardCharsets.UTF_8)),Base64.NO_WRAP);
        if (!context.getSharedPreferences(NAME,0).edit().putString("profiles",sealed).commit())
            throw new java.io.IOException();
    }
}
