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
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Socrates on a phone: the Socrates app on your computer, over Wi-Fi. The library, notes and AI stay on the
 * computer; this shows them. The first time, it finds the computer (or you type its address) and you pair it
 * with the code the computer shows.
 */
public class MainActivity extends Activity {
    private static final String CONNECT_PAGE = "file:///android_asset/connect.html";
    private static final int DISCOVERY_PORT = 48767;
    private static final int PICK_FILE = 1;

    private WebView web;
    private SharedPreferences prefs;
    private ValueCallback<Uri[]> pendingUpload;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Window window = getWindow();
        window.setStatusBarColor(Color.parseColor("#f5f1e8"));
        window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        prefs = getSharedPreferences("socrates", MODE_PRIVATE);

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
                if (request.isForMainFrame()) showConnect("unreachable");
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

        if (state != null) web.restoreState(state);
        else open();
    }

    /** The computer if one is set, otherwise the page that finds one. */
    private void open() {
        String server = prefs.getString("server", "");
        if (server.isEmpty()) showConnect("");
        else web.loadUrl("http://" + server + "/");
    }

    private void showConnect(String problem) {
        String server = prefs.getString("server", "");
        web.loadUrl(CONNECT_PAGE + "?server=" + Uri.encode(server) + "&problem=" + Uri.encode(problem));
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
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
            runOnUiThread(() -> web.loadUrl(url));
        }

        /** Save a file Socrates made (an exported note) in Downloads. Returns where, or null if it couldn't. */
        @JavascriptInterface
        public String saveFile(String name, String dataBase64) {
            String safe = name.replaceAll("[\\\\/:*?\"<>|]", "_");
            try {
                byte[] data = Base64.decode(dataBase64, Base64.DEFAULT);
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, safe);
                    values.put(MediaStore.Downloads.IS_PENDING, 1);
                    Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return null;
                    try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                        if (out == null) return null;
                        out.write(data);
                    }
                    values.clear();
                    values.put(MediaStore.Downloads.IS_PENDING, 0);
                    getContentResolver().update(uri, values, null, null);
                    return "Downloads/" + safe;
                }
                File file = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), safe);
                try (FileOutputStream out = new FileOutputStream(file)) {
                    out.write(data);
                }
                return file.getAbsolutePath();
            } catch (Exception e) {
                return null;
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
