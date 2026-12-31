package com.socratesstudy.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.URLConnection;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;

/**
 * Socrates on a phone: the Socrates app on your computer, over Wi-Fi. The library, notes and AI stay on the
 * computer; this shows them. The first time, it finds the computer (or you type its address) and you pair it
 * with the code the computer shows.
 *
 * Books kept on the phone go on working with the computer off: the page has the app download them and the
 * interface into an OfflineStore while it can reach the computer, and when it can't, the app opens that copy
 * and serves it itself (frontend/src/lib/offline.ts answers the rest and queues the changes).
 */
public class MainActivity extends Activity {
    private static final String CONNECT_PAGE = "file:///android_asset/connect.html";
    private static final int DISCOVERY_PORT = 48767;
    private static final int PICK_FILE = 1;
    private static final String INTERFACE = "/index.html";

    private WebView web;
    private SharedPreferences prefs;
    private ValueCallback<Uri[]> pendingUpload;
    private OfflineStore store;
    /** Showing the phone's copy: the computer couldn't be reached. */
    private volatile boolean offline;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Window window = getWindow();
        window.setStatusBarColor(Color.parseColor("#f5f1e8"));
        window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        prefs = getSharedPreferences("socrates", MODE_PRIVATE);
        store = new OfflineStore(new File(getFilesDir(), "offline"));

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#f5f1e8"));
        // Android 15+ draws the app under the status and navigation bars: keep the page clear of them (and of the keyboard).
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#f5f1e8"));
        root.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        if (Build.VERSION.SDK_INT >= 30) {
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(root);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        CookieManager.getInstance().setAcceptCookie(true);
        web.addJavascriptInterface(new Bridge(), "SocratesApp");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                String server = prefs.getString("server", "");
                boolean ours = url.getScheme() != null && url.getScheme().startsWith("file")
                        || (!server.isEmpty() && server.equals(url.getAuthority()));
                if (ours) return false;
                // Links out of Socrates (a source, a help page) open in the browser.
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (ActivityNotFoundException ignored) {
                    // nothing to open it with
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (!request.isForMainFrame()) return;
                // The computer went away: the phone's copy if there is one.
                if (!offline && store.has(INTERFACE) && isServer(request.getUrl())) goOffline();
                else showConnect("unreachable");
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (!offline || !isServer(request.getUrl())) return null;
                return fromCopy(request);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                CookieManager.getInstance().flush(); // keep the pairing
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingUpload != null) pendingUpload.onReceiveValue(null);
                pendingUpload = callback;
                Intent pick = params.createIntent();
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                try {
                    startActivityForResult(pick, PICK_FILE);
                } catch (ActivityNotFoundException e) {
                    pendingUpload = null;
                    return false;
                }
                return true;
            }
        });

        if (state != null) {
            offline = state.getBoolean("offline", false);
            web.restoreState(state);
        } else open();
    }

    /** The computer if one is set and it answers, else the phone's copy if there is one, else the page that finds one. */
    private void open() {
        final String server = prefs.getString("server", "");
        if (server.isEmpty()) {
            showConnect("");
            return;
        }
        new Thread(() -> {
            boolean there = reachable(server);
            runOnUiThread(() -> {
                if (there) {
                    offline = false;
                    web.loadUrl("http://" + server + "/");
                } else if (store.has(INTERFACE)) goOffline();
                else showConnect("unreachable");
            });
        }).start();
    }

    private void goOffline() {
        offline = true;
        web.loadUrl("http://" + prefs.getString("server", "") + "/");
    }

    /** Whether Socrates answers there (any answer: an unpaired phone gets "pair first"). */
    private static boolean reachable(String server) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL("http://" + server + "/api/health").openConnection();
            c.setConnectTimeout(2500);
            c.setReadTimeout(2500);
            try {
                c.getResponseCode();
                return true;
            } finally {
                c.disconnect();
            }
        } catch (IOException e) {
            return false;
        }
    }

    private boolean isServer(Uri url) {
        String server = prefs.getString("server", "");
        return !server.isEmpty() && server.equals(url.getAuthority());
    }

    /** A request to the computer answered from the phone's copy: what's kept, else the interface for a page of
     *  Socrates, else "Needs the computer" (which the page shows where it would have shown the computer's answer). */
    private WebResourceResponse fromCopy(WebResourceRequest request) {
        Uri url = request.getUrl();
        String path = url.getEncodedPath() == null ? "/" : url.getEncodedPath();
        String key = OfflineStore.key(path, url.getEncodedQuery());
        boolean get = "GET".equalsIgnoreCase(request.getMethod());
        if (get && !store.has(key) && !path.startsWith("/api/") && !path.substring(path.lastIndexOf('/') + 1).contains(".")) key = INTERFACE;
        if (get && store.has(key)) {
            try {
                String[] type = store.type(key).split(";\\s*charset=", 2);
                WebResourceResponse r = new WebResourceResponse(type[0], type.length > 1 ? type[1] : null, store.open(key));
                r.setResponseHeaders(Collections.singletonMap("Cache-Control", "no-store"));
                return r;
            } catch (IOException e) {
                // gone meanwhile: as if never kept
            }
        }
        byte[] body = "{\"detail\":\"Needs the computer\"}".getBytes(StandardCharsets.UTF_8);
        return new WebResourceResponse("application/json", "utf-8", 503, "Needs the computer",
                Collections.singletonMap("Cache-Control", "no-store"), new ByteArrayInputStream(body));
    }

    /** Answer the page's call `id` (socratesAppDone in frontend/src/lib/offline.ts). */
    private void reply(String id, String result) {
        final String js = "window.socratesAppDone && window.socratesAppDone(" + JSONObject.quote(id) + "," + JSONObject.quote(result) + ")";
        runOnUiThread(() -> web.evaluateJavascript(js, null));
    }

    private void showConnect(String problem) {
        String server = prefs.getString("server", "");
        web.loadUrl(CONNECT_PAGE + "?server=" + Uri.encode(server) + "&problem=" + Uri.encode(problem));
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putBoolean("offline", offline);
        web.saveState(out);
    }

    /** Back in the app after a while: if the computer has gone meanwhile, the phone's copy. */
    @Override
    protected void onResume() {
        super.onResume();
        final String server = prefs.getString("server", "");
        String shown = web.getUrl();
        if (offline || server.isEmpty() || !store.has(INTERFACE) || shown == null || !isServer(Uri.parse(shown))) return;
        new Thread(() -> {
            if (!reachable(server)) runOnUiThread(() -> {
                if (!offline) goOffline();
            });
        }).start();
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_FILE || pendingUpload == null) return;
        pendingUpload.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
        pendingUpload = null;
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    /** Save in Downloads (the app's own on Android 9 and older). Returns where, or null. */
    private String saveInDownloads(String name, InputStream in) throws IOException {
        String safe = name.replaceAll("[\\\\/:*?\"<>|]", "_");
        byte[] buf = new byte[64 * 1024];
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, safe);
            String type = URLConnection.guessContentTypeFromName(safe);
            if (type != null) values.put(MediaStore.Downloads.MIME_TYPE, type);
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) return null;
            try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                if (out == null) return null;
                for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            } catch (IOException e) {
                getContentResolver().delete(uri, null, null);
                throw e;
            }
            values.clear();
            values.put(MediaStore.Downloads.IS_PENDING, 0);
            getContentResolver().update(uri, values, null, null);
            return "Downloads/" + safe;
        }
        File file = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), safe);
        try (FileOutputStream out = new FileOutputStream(file)) {
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
        }
        return file.getAbsolutePath();
    }

    /** What the connect page (and Socrates itself) can ask of the app. */
    private class Bridge {
        /** Use this computer ("192.168.1.20:48766") from now on and open it. */
        @JavascriptInterface
        public void connect(String address) {
            String server = address.trim().replaceFirst("^https?://", "").replaceAll("/+$", "");
            if (server.isEmpty()) return;
            if (!server.contains(":")) server = server + ":48766";
            prefs.edit().putString("server", server).apply();
            final String url = "http://" + server + "/";
            runOnUiThread(() -> {
                offline = false;
                web.loadUrl(url);
            });
        }

        /** Save a file Socrates made (an exported note) in Downloads. Returns where, or null if it couldn't. */
        @JavascriptInterface
        public String saveFile(String name, String dataBase64) {
            try {
                return saveInDownloads(name, new ByteArrayInputStream(Base64.decode(dataBase64, Base64.DEFAULT)));
            } catch (Exception e) {
                return null;
            }
        }

        /** Save the file at this path on the computer (a book's PDF) in Downloads, straight from the computer;
         *  answers where, or null, through socratesAppDone(id). */
        @JavascriptInterface
        public void download(final String id, final String path, final String name) {
            final String server = prefs.getString("server", "");
            final String cookie = CookieManager.getInstance().getCookie("http://" + server);
            new Thread(() -> {
                String where = null;
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL("http://" + server + path).openConnection();
                    c.setConnectTimeout(5000);
                    c.setReadTimeout(30000);
                    if (cookie != null) c.setRequestProperty("Cookie", cookie);
                    try {
                        if (c.getResponseCode() == 200) {
                            try (InputStream in = c.getInputStream()) {
                                where = saveInDownloads(name, in);
                            }
                        }
                    } finally {
                        c.disconnect();
                    }
                } catch (Exception ignored) {
                    // the computer went away: null
                }
                reply(id, where == null ? "null" : where);
            }).start();
        }

        /** True when the phone's copy is showing (the computer couldn't be reached). */
        @JavascriptInterface
        public boolean isOffline() {
            return offline;
        }

        /** Try the computer again: open it if it answers. */
        @JavascriptInterface
        public void retry() {
            runOnUiThread(MainActivity.this::open);
        }

        /** Download {"paths": [...], "fresh": [...]} from the computer into the phone's copy: paths unless kept
         *  already, fresh again in any case. Answers {"done", "failed"} through socratesAppDone(id), with
         *  socratesAppProgress(id, done, total) on the way. */
        @JavascriptInterface
        public void keep(final String id, final String json) {
            final String server = prefs.getString("server", "");
            final String cookie = CookieManager.getInstance().getCookie("http://" + server);
            new Thread(() -> {
                Set<String> all = new LinkedHashSet<>();
                Set<String> fresh = new LinkedHashSet<>();
                try {
                    JSONObject o = new JSONObject(json);
                    JSONArray paths = o.optJSONArray("paths");
                    JSONArray again = o.optJSONArray("fresh");
                    for (int i = 0; again != null && i < again.length(); i++) fresh.add(again.getString(i));
                    for (int i = 0; paths != null && i < paths.length(); i++) all.add(paths.getString(i));
                    all.addAll(fresh);
                } catch (Exception ignored) {
                    // nothing readable to keep
                }
                JSONArray failed = new JSONArray();
                int done = 0;
                long told = 0;
                for (String path : all) {
                    Uri u = Uri.parse("http://" + server + path);
                    String key = OfflineStore.key(u.getEncodedPath(), u.getEncodedQuery());
                    if (fresh.contains(path) || !store.has(key)) {
                        try {
                            store.fetch("http://" + server + path, cookie, key);
                        } catch (IOException e) {
                            failed.put(path);
                        }
                    }
                    done++;
                    if (System.currentTimeMillis() - told > 250 || done == all.size()) {
                        told = System.currentTimeMillis();
                        final String js = "window.socratesAppProgress && window.socratesAppProgress(" + JSONObject.quote(id) + "," + done + "," + all.size() + ")";
                        runOnUiThread(() -> web.evaluateJavascript(js, null));
                    }
                }
                String result = "{\"done\":" + done + ",\"failed\":" + failed + "}";
                reply(id, result);
            }).start();
        }

        /** Delete these paths (a JSON list) from the phone's copy. */
        @JavascriptInterface
        public void drop(String json) {
            try {
                JSONArray paths = new JSONArray(json);
                String server = prefs.getString("server", "");
                for (int i = 0; i < paths.length(); i++) {
                    Uri u = Uri.parse("http://" + server + paths.getString(i));
                    store.delete(OfflineStore.key(u.getEncodedPath(), u.getEncodedQuery()));
                }
            } catch (Exception ignored) {
                // nothing readable to drop
            }
        }

        /** Forget the computer: the connect page again. */
        @JavascriptInterface
        public void forget() {
            prefs.edit().remove("server").apply();
            CookieManager.getInstance().removeAllCookies(null);
            runOnUiThread(() -> showConnect(""));
        }

        /** Look for Socrates on this Wi-Fi; the page's found([...]) gets what answered. */
        @JavascriptInterface
        public void discover() {
            new Thread(() -> {
                Map<String, String> found = new LinkedHashMap<>();
                try (DatagramSocket socket = new DatagramSocket()) {
                    socket.setBroadcast(true);
                    socket.setSoTimeout(1500);
                    byte[] ask = "SOCRATES?".getBytes(StandardCharsets.UTF_8);
                    socket.send(new DatagramPacket(ask, ask.length, InetAddress.getByName("255.255.255.255"), DISCOVERY_PORT));
                    byte[] buf = new byte[512];
                    long until = System.currentTimeMillis() + 1500;
                    while (System.currentTimeMillis() < until) {
                        DatagramPacket reply = new DatagramPacket(buf, buf.length);
                        try {
                            socket.receive(reply);
                        } catch (SocketTimeoutException e) {
                            break;
                        }
                        String text = new String(reply.getData(), 0, reply.getLength(), StandardCharsets.UTF_8);
                        // "SOCRATES <port> <computer name>"
                        String[] parts = text.split(" ", 3);
                        if (parts.length >= 2 && parts[0].equals("SOCRATES")) {
                            found.put(reply.getAddress().getHostAddress() + ":" + parts[1], parts.length > 2 ? parts[2] : "");
                        }
                    }
                } catch (Exception ignored) {
                    // no Wi-Fi, or broadcasts blocked: the address can still be typed
                }
                JSONArray list = new JSONArray();
                try {
                    for (Map.Entry<String, String> e : found.entrySet()) {
                        list.put(new JSONObject().put("address", e.getKey()).put("name", e.getValue()));
                    }
                } catch (Exception ignored) {
                    // can't happen with strings
                }
                final String js = "window.found && window.found(" + list + ")";
                runOnUiThread(() -> web.evaluateJavascript(js, null));
            }).start();
        }
    }
}
