package com.socratesstudy.app;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/**
 * The phone's copy of Socrates: files downloaded from the computer (the interface, the kept books, their covers
 * and their notes' pages), each under the path and query the page asks for it by, with the type the computer
 * sent. MainActivity serves them when the computer can't be reached; the page decides what's kept
 * (frontend/src/lib/offlineSync.ts).
 */
final class OfflineStore {
    private final File dir;

    OfflineStore(File dir) {
        this.dir = dir;
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
    }

    /** What a request is kept under: its path, and its query if it has one ("/api/notebooks/5/pdf?v=3f2a"). */
    static String key(String path, String query) {
        return query == null || query.isEmpty() ? path : path + "?" + query;
    }

    boolean has(String key) {
        return body(key).isFile();
    }

    /** Download url into the copy under key (replacing what's there only once it has all arrived). */
    void fetch(String url, String cookie, String key) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(5000);
        c.setReadTimeout(30000);
        if (cookie != null) c.setRequestProperty("Cookie", cookie);
        File part = new File(dir, name(key) + ".part");
        try {
            int status = c.getResponseCode();
            if (status != 200) throw new IOException("HTTP " + status + " for " + key);
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(part)) {
                byte[] buf = new byte[64 * 1024];
                for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            }
            String type = c.getContentType();
            Files.write(typeFile(key).toPath(), (type == null ? "application/octet-stream" : type).getBytes(StandardCharsets.UTF_8));
            File body = body(key);
            if (!part.renameTo(body)) {
                //noinspection ResultOfMethodCallIgnored
                body.delete();
                if (!part.renameTo(body)) throw new IOException("Couldn't keep " + key);
            }
        } finally {
            c.disconnect();
            //noinspection ResultOfMethodCallIgnored
            part.delete();
        }
    }

    InputStream open(String key) throws IOException {
        return new FileInputStream(body(key));
    }

    /** "text/html; charset=utf-8" as the computer sent it. */
    String type(String key) {
        try {
            return new String(Files.readAllBytes(typeFile(key).toPath()), StandardCharsets.UTF_8).trim();
        } catch (IOException e) {
            return "application/octet-stream";
        }
    }

    void delete(String key) {
        //noinspection ResultOfMethodCallIgnored
        body(key).delete();
        //noinspection ResultOfMethodCallIgnored
        typeFile(key).delete();
    }

    private File body(String key) {
        return new File(dir, name(key));
    }

    private File typeFile(String key) {
        return new File(dir, name(key) + ".type");
    }

    private static String name(String key) {
        try {
            byte[] d = MessageDigest.getInstance("SHA-256").digest(key.getBytes(StandardCharsets.UTF_8));
            StringBuilder s = new StringBuilder();
            for (int i = 0; i < 16; i++) s.append(String.format("%02x", d[i]));
            return s.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e); // every Android has SHA-256
        }
    }
}
