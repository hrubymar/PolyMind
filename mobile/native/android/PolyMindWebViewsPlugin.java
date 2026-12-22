package cz.martin.polymind;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.provider.Settings;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceResponse;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;

import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.File;
import java.io.FileWriter;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

// Nativní WebView panely pro PolyMind. Každá AI má vlastní WebView,
// které žije nad Capacitor UI; JS vrstva (renderer/mobile.js) mu
// nastavuje polohu podle zástupného prvku v panelu a spouští v něm
// stejné skripty jako desktopová verze v Electron webview.
@CapacitorPlugin(name = "PolyMindWebViews")
public class PolyMindWebViewsPlugin extends Plugin {

    private static PolyMindWebViewsPlugin instance;
    private static final int FILE_CHOOSER_REQUEST = 4711;
    private static final int PERMISSION_REQUEST = 4712;
    private static final int NOTIFICATION_REQUEST = 4713;
    private static final long EVAL_TIMEOUT_MS = 45000;

    private final Map<String, WebView> views = new HashMap<>();
    private final Map<String, PluginCall> pendingEvals = new HashMap<>();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private ValueCallback<Uri[]> fileChooserCallback;
    private PermissionRequest pendingPermissionRequest;

    @Override
    public void load() {
        instance = this;
    }

    // --- Most pro výsledky eval -------------------------------------------
    // Skripty rendereru jsou async, evaluateJavascript na ně nečeká;
    // výsledek proto stránka posílá zpět přes tenhle interface.
    public class EvalBridge {
        @JavascriptInterface
        public void postMessage(String json) {
            try {
                JSONObject data = new JSONObject(json);
                String callId = data.getString("callId");
                PluginCall call;
                synchronized (pendingEvals) {
                    call = pendingEvals.remove(callId);
                }
                if (call == null) return;
                if (data.optBoolean("ok")) {
                    JSObject result = new JSObject();
                    result.put("value", data.optString("value", "null"));
                    call.resolve(result);
                } else {
                    call.reject(data.optString("error", "eval failed"));
                }
            } catch (Exception ignored) {
                // Poškozená zpráva z stránky; eval doběhne do timeoutu.
            }
        }
    }

    private void emitNavigation(String id, String type, String url) {
        WebView view = views.get(id);
        JSObject data = new JSObject();
        data.put("id", id);
        data.put("type", type);
        data.put("url", url != null ? url : (view != null ? view.getUrl() : ""));
        data.put("canGoBack", view != null && view.canGoBack());
        data.put("canGoForward", view != null && view.canGoForward());
        notifyListeners("navigation", data);
    }

    @PluginMethod
    public void create(PluginCall call) {
        String id = call.getString("id");
        String url = call.getString("url");
        String userAgent = call.getString("userAgent");
        if (id == null) {
            call.reject("missing id");
            return;
        }
        getActivity().runOnUiThread(() -> {
            if (views.containsKey(id)) {
                call.resolve();
                return;
            }
            WebView view = new WebView(getActivity());
            WebSettings settings = view.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setSupportMultipleWindows(true);
            settings.setJavaScriptCanOpenWindowsAutomatically(true);
            settings.setBuiltInZoomControls(true);
            settings.setDisplayZoomControls(false);
            settings.setLoadWithOverviewMode(true);
            settings.setUseWideViewPort(true);
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(true);
            if (userAgent != null && !userAgent.isEmpty()) {
                settings.setUserAgentString(userAgent);
            }
            CookieManager cookies = CookieManager.getInstance();
            cookies.setAcceptCookie(true);
            cookies.setAcceptThirdPartyCookies(view, true);
            view.addJavascriptInterface(new EvalBridge(), "PolyMindBridge");
            view.setWebViewClient(new PanelClient(id));
            view.setWebChromeClient(new PanelChromeClient(id));
            view.setDownloadListener((downloadUrl, userAgentDl, contentDisposition,
                                      mimeType, contentLength) -> {
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(downloadUrl));
                    getActivity().startActivity(intent);
                } catch (Exception ignored) {
                }
            });
            view.setBackgroundColor(0xFF0B0E17);
            view.setLayerType(View.LAYER_TYPE_HARDWARE, null);
            view.setVisibility(View.GONE);
            FrameLayout content = getActivity().findViewById(android.R.id.content);
            // Plná velikost hned při vytvoření: stránka načtená do
            // nulového viewportu se na některých webech (Muse) po
            // zvětšení nepřekreslí a panel zůstane bílý/prázdný.
            content.addView(view, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT));
            views.put(id, view);
            if (url != null) view.loadUrl(url);
            call.resolve();
        });
    }

    private void nativeLog(String event, String data) {
        new Thread(() -> {
            try {
                String time = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss",
                        Locale.US).format(new Date());
                try (FileWriter writer = new FileWriter(logFile(), true)) {
                    writer.write(time + " [info] " + event + " " + data + "\n");
                }
            } catch (Exception ignored) {
            }
        }).start();
    }

    private class PanelClient extends WebViewClient {
        private final String id;

        PanelClient(String id) {
            this.id = id;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            String scheme = request.getUrl().getScheme();
            if (scheme == null || scheme.equals("http") || scheme.equals("https")
                    || scheme.equals("about") || scheme.equals("data")
                    || scheme.equals("blob")) {
                return false;
            }
            // mailto:, tel:, intent: a podobné patří do jiných aplikací.
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, request.getUrl());
                getActivity().startActivity(intent);
            } catch (Exception ignored) {
            }
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            nativeLog("panel-page-started", id + " " + url);
            emitNavigation(id, "navigate", url);
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
            emitNavigation(id, "in-page", url);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            nativeLog("panel-page-finished",
                    id + " " + url + " title=" + view.getTitle()
                            + " progress=" + view.getProgress());
            CookieManager.getInstance().flush();
            emitNavigation(id, "finish", url);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request,
                                    WebResourceError error) {
            nativeLog("panel-page-error", id + " " + request.getUrl()
                    + " code=" + error.getErrorCode()
                    + " " + error.getDescription()
                    + " mainFrame=" + request.isForMainFrame());
            if (request.isForMainFrame()) {
                emitNavigation(id, "fail", request.getUrl().toString());
                String failedUrl = request.getUrl().toString();
                String html = "<html><body style='background:#0b0e17;color:#e8eaf0;"
                        + "font-family:sans-serif;padding:24px'>"
                        + "<h3>Stránku se nepodařilo načíst</h3><p>"
                        + failedUrl + "</p><p><a style='color:#7dd3fc' href='"
                        + failedUrl + "'>Zkusit znovu</a></p></body></html>";
                view.loadDataWithBaseURL(failedUrl, html,
                        "text/html", "utf-8", null);
            }
        }

        @Override
        public void onReceivedHttpError(WebView view,
                WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame()) {
                nativeLog("panel-http-error", id + " " + request.getUrl()
                        + " status=" + response.getStatusCode());
            }
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            ViewGroup parent = (ViewGroup) view.getParent();
            if (parent != null) parent.removeView(view);
            views.remove(id);
            view.destroy();
            emitNavigation(id, "gone", null);
            return true;
        }
    }

    private class PanelChromeClient extends WebChromeClient {
        private final String id;

        PanelChromeClient(String id) {
            this.id = id;
        }

        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog,
                                      boolean isUserGesture, Message resultMsg) {
            // Nové okno (přihlášení, externí odkazy) otevřít v témže
            // panelu, ať se uživatel neztratí mimo aplikaci.
            WebView temp = new WebView(getActivity());
            temp.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                    view.loadUrl(request.getUrl().toString());
                    temp.destroy();
                    return true;
                }
            });
            WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
            transport.setWebView(temp);
            resultMsg.sendToTarget();
            return true;
        }

        @Override
        public boolean onShowFileChooser(WebView view,
                                         ValueCallback<Uri[]> filePathCallback,
                                         FileChooserParams fileChooserParams) {
            if (fileChooserCallback != null) {
                fileChooserCallback.onReceiveValue(null);
            }
            fileChooserCallback = filePathCallback;
            try {
                Intent intent = fileChooserParams.createIntent();
                getActivity().startActivityForResult(intent, FILE_CHOOSER_REQUEST);
            } catch (Exception e) {
                fileChooserCallback = null;
                return false;
            }
            return true;
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            List<String> needed = new ArrayList<>();
            for (String resource : request.getResources()) {
                if (resource.equals(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
                        && ContextCompat.checkSelfPermission(getContext(),
                        Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                    needed.add(Manifest.permission.CAMERA);
                }
                if (resource.equals(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                        && ContextCompat.checkSelfPermission(getContext(),
                        Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                    needed.add(Manifest.permission.RECORD_AUDIO);
                }
            }
            if (needed.isEmpty()) {
                request.grant(request.getResources());
            } else {
                pendingPermissionRequest = request;
                ActivityCompat.requestPermissions(getActivity(),
                        needed.toArray(new String[0]), PERMISSION_REQUEST);
            }
        }

        @Override
        public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
            new AlertDialog.Builder(getActivity())
                    .setMessage(message)
                    .setPositiveButton(android.R.string.ok,
                            (dialog, which) -> result.confirm())
                    .setOnCancelListener(dialog -> result.cancel())
                    .show();
            return true;
        }

        @Override
        public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
            new AlertDialog.Builder(getActivity())
                    .setMessage(message)
                    .setPositiveButton(android.R.string.ok,
                            (dialog, which) -> result.confirm())
                    .setNegativeButton(android.R.string.cancel,
                            (dialog, which) -> result.cancel())
                    .setOnCancelListener(dialog -> result.cancel())
                    .show();
            return true;
        }

        @Override
        public boolean onJsPrompt(WebView view, String url, String message,
                                  String defaultValue, JsPromptResult result) {
            EditText input = new EditText(getActivity());
            input.setText(defaultValue);
            new AlertDialog.Builder(getActivity())
                    .setMessage(message)
                    .setView(input)
                    .setPositiveButton(android.R.string.ok,
                            (dialog, which) -> result.confirm(input.getText().toString()))
                    .setNegativeButton(android.R.string.cancel,
                            (dialog, which) -> result.cancel())
                    .setOnCancelListener(dialog -> result.cancel())
                    .show();
            return true;
        }
    }

    // Předává MainActivity (výběr souboru, oprávnění kamery/mikrofonu).
    public static void handleActivityResult(int requestCode, int resultCode, Intent data) {
        if (instance == null || requestCode != FILE_CHOOSER_REQUEST) return;
        if (instance.fileChooserCallback == null) return;
        Uri[] results = null;
        if (resultCode == Activity.RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                int count = data.getClipData().getItemCount();
                results = new Uri[count];
                for (int i = 0; i < count; i++) {
                    results[i] = data.getClipData().getItemAt(i).getUri();
                }
            } else if (data.getData() != null) {
                results = new Uri[]{data.getData()};
            }
        }
        instance.fileChooserCallback.onReceiveValue(results);
        instance.fileChooserCallback = null;
    }

    public static void handlePermissionResult(int requestCode) {
        if (instance == null || requestCode != PERMISSION_REQUEST) return;
        if (instance.pendingPermissionRequest == null) return;
        // Udělit, co aplikace po rozhodnutí uživatele smí; zbytek si
        // stránka ohlídá sama.
        try {
            instance.pendingPermissionRequest.grant(
                    instance.pendingPermissionRequest.getResources());
        } catch (Exception ignored) {
        }
        instance.pendingPermissionRequest = null;
    }

    public static boolean handleBackPressed() {
        if (instance == null) return false;
        instance.notifyListeners("backButton", new JSObject());
        return true;
    }

    @PluginMethod
    public void setBounds(PluginCall call) {
        String id = call.getString("id");
        double x = call.getDouble("x", 0.0);
        double y = call.getDouble("y", 0.0);
        double width = call.getDouble("width", 0.0);
        double height = call.getDouble("height", 0.0);
        boolean visible = Boolean.TRUE.equals(call.getBoolean("visible", false));
        boolean front = Boolean.TRUE.equals(call.getBoolean("front", false));
        getActivity().runOnUiThread(() -> {
            WebView view = views.get(id);
            if (view != null) {
                float density = getContext().getResources().getDisplayMetrics().density;
                FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
                        Math.round((float) width * density),
                        Math.round((float) height * density));
                params.leftMargin = Math.round((float) x * density);
                params.topMargin = Math.round((float) y * density);
                view.setLayoutParams(params);
                view.setVisibility(visible ? View.VISIBLE : View.GONE);
                if (visible) {
                    // WebView načtený skrytý se někdy po zobrazení
                    // nepřekreslí (bílá plocha); explicitní resume
                    // a invalidate ho k vykreslení donutí.
                    view.onResume();
                    view.requestLayout();
                    view.invalidate();
                    if (front) view.bringToFront();
                }
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void loadUrl(PluginCall call) {
        String id = call.getString("id");
        String url = call.getString("url");
        getActivity().runOnUiThread(() -> {
            WebView view = views.get(id);
            if (view != null && url != null) view.loadUrl(url);
            call.resolve();
        });
    }

    @PluginMethod
    public void reload(PluginCall call) {
        String id = call.getString("id");
        getActivity().runOnUiThread(() -> {
            WebView view = views.get(id);
            if (view != null) view.reload();
            call.resolve();
        });
    }

    @PluginMethod
    public void goBack(PluginCall call) {
        String id = call.getString("id");
        getActivity().runOnUiThread(() -> {
            WebView view = views.get(id);
            if (view != null && view.canGoBack()) view.goBack();
            call.resolve();
        });
    }

    @PluginMethod
    public void goForward(PluginCall call) {
        String id = call.getString("id");
        getActivity().runOnUiThread(() -> {
            WebView view = views.get(id);
            if (view != null && view.canGoForward()) view.goForward();
            call.resolve();
        });
    }

    @PluginMethod
    public void focus(PluginCall call) {
        String id = call.getString("id");
        getActivity().runOnUiThread(() -> {
            WebView view = views.get(id);
            if (view != null) view.requestFocus();
            call.resolve();
        });
    }

    @PluginMethod
    public void eval(PluginCall call) {
        String id = call.getString("id");
        String script = call.getString("script");
        if (id == null || script == null) {
            call.reject("missing id or script");
            return;
        }
        String callId = UUID.randomUUID().toString();
        synchronized (pendingEvals) {
            pendingEvals.put(callId, call);
        }
        mainHandler.postDelayed(() -> {
            PluginCall pending;
            synchronized (pendingEvals) {
                pending = pendingEvals.remove(callId);
            }
            if (pending != null) pending.reject("eval timeout");
        }, EVAL_TIMEOUT_MS);
        String wrapped = "(function(){var callId='" + callId + "';"
                + "function done(ok,value,error){try{PolyMindBridge.postMessage("
                + "JSON.stringify({callId:callId,ok:ok,value:value,error:error}));}catch(e){}}"
                + "try{Promise.resolve((" + script + ")).then(function(v){"
                + "done(true,JSON.stringify(v===undefined?null:v),null);"
                + "}).catch(function(e){done(false,null,String(e&&e.message||e));});}"
                + "catch(e){done(false,null,String(e&&e.message||e));}})()";
        getActivity().runOnUiThread(() -> {
            WebView view = views.get(id);
            if (view == null) {
                synchronized (pendingEvals) {
                    pendingEvals.remove(callId);
                }
                call.reject("panel not created: " + id);
                return;
            }
            view.evaluateJavascript(wrapped, null);
        });
    }

    @PluginMethod
    public void setUserAgent(PluginCall call) {
        String userAgent = call.getString("userAgent");
        getActivity().runOnUiThread(() -> {
            for (WebView view : views.values()) {
                if (userAgent != null && !userAgent.isEmpty()) {
                    view.getSettings().setUserAgentString(userAgent);
                }
                view.reload();
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void notify(PluginCall call) {
        String title = call.getString("title", "PolyMind");
        String body = call.getString("body", "");
        Context context = getContext();
        if (Build.VERSION.SDK_INT >= 33
                && ContextCompat.checkSelfPermission(context,
                Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(getActivity(),
                    new String[]{Manifest.permission.POST_NOTIFICATIONS},
                    NOTIFICATION_REQUEST);
        }
        NotificationManager manager = (NotificationManager)
                context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(new NotificationChannel(
                    "polymind", "PolyMind", NotificationManager.IMPORTANCE_DEFAULT));
        }
        Intent intent = new Intent(context, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pending = PendingIntent.getActivity(context, 0, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        int icon = context.getResources().getIdentifier(
                "ic_launcher", "mipmap", context.getPackageName());
        NotificationCompat.Builder builder =
                new NotificationCompat.Builder(context, "polymind")
                        .setSmallIcon(icon != 0 ? icon
                                : android.R.drawable.ic_dialog_info)
                        .setContentTitle(title)
                        .setContentText(body)
                        .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                        .setContentIntent(pending)
                        .setAutoCancel(true);
        manager.notify((int) (System.currentTimeMillis() % 100000), builder.build());
        call.resolve();
    }

    private File logFile() {
        return new File(getContext().getFilesDir(), "polymind.log");
    }

    @PluginMethod
    public void log(PluginCall call) {
        String event = call.getString("event", "");
        String data = call.getString("data", "{}");
        String level = call.getString("level", "info");
        new Thread(() -> {
            try {
                File file = logFile();
                if (file.exists() && file.length() > 1024 * 1024) {
                    // Rotace: zahodit starou polovinu.
                    java.nio.file.Files.write(file.toPath(), new byte[0]);
                }
                String time = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss",
                        Locale.US).format(new Date());
                try (FileWriter writer = new FileWriter(file, true)) {
                    writer.write(time + " [" + level + "] " + event + " " + data + "\n");
                }
            } catch (Exception ignored) {
            }
        }).start();
        call.resolve();
    }

    @PluginMethod
    public void getLogPath(PluginCall call) {
        JSObject result = new JSObject();
        result.put("path", logFile().getAbsolutePath());
        call.resolve(result);
    }

    @PluginMethod
    public void shareLog(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                File file = logFile();
                if (!file.exists()) {
                    try (FileWriter writer = new FileWriter(file)) {
                        writer.write("");
                    }
                }
                Uri uri = FileProvider.getUriForFile(getContext(),
                        getContext().getPackageName() + ".fileprovider", file);
                Intent intent = new Intent(Intent.ACTION_SEND);
                intent.setType("text/plain");
                intent.putExtra(Intent.EXTRA_STREAM, uri);
                intent.putExtra(Intent.EXTRA_SUBJECT, "PolyMind log");
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getActivity().startActivity(
                        Intent.createChooser(intent, "PolyMind log"));
                call.resolve();
            } catch (Exception e) {
                call.reject("share log failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void openExternal(PluginCall call) {
        String url = call.getString("url");
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            getActivity().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("open failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void getVersion(PluginCall call) {
        String version = "";
        try {
            version = getContext().getPackageManager()
                    .getPackageInfo(getContext().getPackageName(), 0).versionName;
        } catch (Exception ignored) {
        }
        JSObject result = new JSObject();
        result.put("version", version != null ? version : "");
        call.resolve(result);
    }

    // Stažení nového APK z GitHub Release a otevření systémového
    // instalátoru. Tichá instalace bez potvrzení uživatele na
    // Androidu nejde; oprávnění instalovat z téhle aplikace si
    // systém vyžádá sám, případně pošleme uživatele do nastavení.
    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String url = call.getString("url");
        String version = call.getString("version", "");
        if (url == null || !url.startsWith("https://github.com/")) {
            call.reject("invalid update url");
            return;
        }
        call.resolve();
        new Thread(() -> {
            try {
                java.net.HttpURLConnection conn = (java.net.HttpURLConnection)
                        new java.net.URL(url).openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty("User-Agent", "PolyMind");
                int total = conn.getContentLength();
                File apk = new File(getContext().getCacheDir(),
                        "polymind-update.apk");
                try (java.io.InputStream in = conn.getInputStream();
                     java.io.FileOutputStream out =
                             new java.io.FileOutputStream(apk)) {
                    byte[] buffer = new byte[64 * 1024];
                    long done = 0;
                    int lastPercent = -1;
                    int read;
                    while ((read = in.read(buffer)) > 0) {
                        out.write(buffer, 0, read);
                        done += read;
                        if (total > 0) {
                            int percent = (int) (done * 100 / total);
                            if (percent >= lastPercent + 5) {
                                lastPercent = percent;
                                emitUpdateStatus("downloading", version,
                                        percent, null);
                            }
                        }
                    }
                }
                nativeLog("update-downloaded", version + " " + apk.length());
                getActivity().runOnUiThread(() -> {
                    try {
                        if (Build.VERSION.SDK_INT >= 26
                                && !getContext().getPackageManager()
                                        .canRequestPackageInstalls()) {
                            Intent settings = new Intent(
                                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:"
                                            + getContext().getPackageName()));
                            getActivity().startActivity(settings);
                            emitUpdateStatus("manual-finish", version, 100, null);
                            return;
                        }
                        Uri uri = FileProvider.getUriForFile(getContext(),
                                getContext().getPackageName() + ".fileprovider",
                                apk);
                        Intent intent = new Intent(Intent.ACTION_VIEW);
                        intent.setDataAndType(uri,
                                "application/vnd.android.package-archive");
                        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                                | Intent.FLAG_ACTIVITY_NEW_TASK);
                        getActivity().startActivity(intent);
                        emitUpdateStatus("manual-finish", version, 100, null);
                    } catch (Exception e) {
                        emitUpdateStatus("error", version, 0, e.getMessage());
                    }
                });
            } catch (Exception e) {
                nativeLog("update-download-failed",
                        version + " " + e.getMessage());
                emitUpdateStatus("error", version, 0, e.getMessage());
            }
        }).start();
    }

    private void emitUpdateStatus(String phase, String version,
            int percent, String error) {
        JSObject data = new JSObject();
        data.put("phase", phase);
        data.put("latest", version);
        data.put("percent", percent);
        if (error != null) data.put("error", error);
        notifyListeners("updateStatus", data);
    }

    @PluginMethod
    public void exitApp(PluginCall call) {
        call.resolve();
        getActivity().runOnUiThread(() -> getActivity().finish());
    }
}
