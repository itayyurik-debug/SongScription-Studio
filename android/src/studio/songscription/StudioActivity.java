package studio.songscription;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.print.PrintManager;
import android.util.Base64;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

public class StudioActivity extends Activity {
    private static final String HOST = "studio.songstudio.invalid";
    private static final String ORIGIN = "https://" + HOST + "/";
    private static final int OPEN_FILE = 100;
    private static final int SAVE_FILE = 101;

    private WebView studio;
    private WebView printView;
    private ValueCallback<Uri[]> fileCallback;
    private byte[] pendingExport;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        studio = new WebView(this);
        studio.setBackgroundColor(Color.rgb(15, 17, 21));
        studio.getSettings().setJavaScriptEnabled(true);
        studio.getSettings().setDomStorageEnabled(true);
        studio.getSettings().setAllowFileAccess(false);
        studio.getSettings().setUserAgentString(
            studio.getSettings().getUserAgentString() + " SongStudioAndroid"
        );
        studio.setWebViewClient(new AssetClient());
        studio.addJavascriptInterface(new StudioBridge(), "SongStudioAndroid");
        studio.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (fileCallback != null) {
                    fileCallback.onReceiveValue(null);
                }
                fileCallback = callback;
                try {
                    startActivityForResult(params.createIntent(), OPEN_FILE);
                } catch (ActivityNotFoundException error) {
                    fileCallback = null;
                    callback.onReceiveValue(null);
                    showMessage("No file picker is available.");
                }
                return true;
            }
        });
        if (Build.VERSION.SDK_INT >= 35) {
            FrameLayout content = new FrameLayout(this);
            content.setBackgroundColor(Color.rgb(15, 17, 21));
            content.addView(studio, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT
            ));
            content.setOnApplyWindowInsetsListener((view, insets) -> {
                int types = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()
                    | WindowInsets.Type.ime();
                android.graphics.Insets safe = insets.getInsets(types);
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return WindowInsets.CONSUMED;
            });
            setContentView(content);
            content.requestApplyInsets();
        } else {
            setContentView(studio);
        }
        studio.loadUrl(ORIGIN);
    }

    private static boolean isLocal(Uri uri) {
        return "https".equals(uri.getScheme()) && HOST.equals(uri.getHost())
            && (uri.getPort() == -1 || uri.getPort() == 443)
            && uri.getUserInfo() == null;
    }

    private class AssetClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !isLocal(request.getUrl());
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (!isLocal(uri)) {
                return emptyResponse(403, "Forbidden");
            }
            String path = uri.getPath();
            if (path == null || path.equals("/")) {
                path = "/index.html";
            }
            if (!path.startsWith("/") || path.contains("\\")
                || path.contains("/../") || path.endsWith("/..")) {
                return emptyResponse(404, "Not Found");
            }
            try {
                Map<String, String> headers = new HashMap<>();
                headers.put("X-Content-Type-Options", "nosniff");
                headers.put("Content-Security-Policy",
                    "default-src 'self'; script-src 'self' blob: 'wasm-unsafe-eval'; "
                    + "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
                    + "media-src 'self' blob: data:; font-src 'self' data:; "
                    + "connect-src 'self' blob:; worker-src 'self' blob:; "
                    + "frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
                String mime = mimeType(path);
                String encoding = mime.startsWith("text/") || mime.equals("application/javascript")
                    || mime.equals("application/json") || mime.equals("image/svg+xml")
                    ? "UTF-8" : null;
                return new WebResourceResponse(mime, encoding, 200, "OK", headers,
                    getAssets().open("web" + path));
            } catch (IOException error) {
                return emptyResponse(404, "Not Found");
            }
        }
    }

    private static WebResourceResponse emptyResponse(int status, String reason) {
        return new WebResourceResponse("text/plain", "UTF-8", status, reason,
            Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private static String mimeType(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".wasm")) return "application/wasm";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".wav")) return "audio/wav";
        if (lower.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    private class StudioBridge {
        @JavascriptInterface
        public void saveFile(String name, String mime, String base64) {
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                runOnUiThread(() -> chooseExportDestination(name, mime, bytes));
            } catch (IllegalArgumentException error) {
                runOnUiThread(() -> showMessage("The export could not be read."));
            }
        }

        @JavascriptInterface
        public void print(String html) {
            runOnUiThread(() -> printSnapshot(html));
        }
    }

    private void chooseExportDestination(String name, String mime, byte[] bytes) {
        if (pendingExport != null) {
            showMessage("Finish saving the current export first.");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mime.isEmpty() ? "application/octet-stream" : mime);
        intent.putExtra(Intent.EXTRA_TITLE, name);
        pendingExport = bytes;
        try {
            startActivityForResult(intent, SAVE_FILE);
        } catch (ActivityNotFoundException error) {
            pendingExport = null;
            showMessage("No save picker is available.");
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == OPEN_FILE && fileCallback != null) {
            ValueCallback<Uri[]> callback = fileCallback;
            fileCallback = null;
            callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
        } else if (request == SAVE_FILE) {
            byte[] bytes = pendingExport;
            pendingExport = null;
            if (result == RESULT_OK && data != null && data.getData() != null && bytes != null) {
                Uri destination = data.getData();
                new Thread(() -> writeExport(destination, bytes), "studio-export").start();
            }
        }
    }

    private void writeExport(Uri destination, byte[] bytes) {
        try (OutputStream stream = getContentResolver().openOutputStream(destination, "wt")) {
            if (stream == null) {
                throw new IOException("The file provider did not open an output stream.");
            }
            stream.write(bytes);
            runOnUiThread(() -> showMessage("Export saved."));
        } catch (IOException | SecurityException error) {
            runOnUiThread(() -> showMessage("The export could not be saved."));
        }
    }

    private void printSnapshot(String html) {
        if (printView != null) {
            printView.destroy();
        }
        printView = new WebView(this);
        printView.getSettings().setAllowFileAccess(false);
        printView.getSettings().setAllowContentAccess(false);
        printView.setWebViewClient(new AssetClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                PrintManager manager = (PrintManager) getSystemService(PRINT_SERVICE);
                manager.print("SongScription Studio",
                    view.createPrintDocumentAdapter("SongScription Studio"), null);
            }
        });
        printView.loadDataWithBaseURL(ORIGIN, html, "text/html", "UTF-8", null);
    }

    private void showMessage(String message) {
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }

    @Override
    protected void onDestroy() {
        studio.destroy();
        if (printView != null) {
            printView.destroy();
        }
        super.onDestroy();
    }
}

