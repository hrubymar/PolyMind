package cz.martin.polymind;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Environment;
import android.os.Message;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.Gravity;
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
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;

import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.webkit.ScriptHandler;
import androidx.webkit.UserAgentMetadata;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileWriter;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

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
    // Zásobník popupů per panel: vnořený popup (OAuth v OAuth)
    // nesmí zničit předchozí bez návratu. Každý popup má vlastní
    // kontejner se zavíracím tlačítkem, protože stránka bez
    // window.close() by jinak uživatele uvěznila.
    private static class Popup {
        final FrameLayout container;
        final WebView view;
        Popup(FrameLayout container, WebView view) {
            this.container = container;
            this.view = view;
        }
    }
    private final Map<String, java.util.List<Popup>> popups = new HashMap<>();
    private final Map<WebView, ScriptHandler> documentStartScripts =
            new HashMap<>();
    // Vlastník každého běžícího eval, aby destroy panelu jeho
    // evaly odmítl hned, ne až po 45s timeoutu.
    private final Map<String, String> evalOwners = new HashMap<>();
    // Přihlašovací vstup per panel (Copilot): blokace obchodu
    // panel vrátí sem místo ponechání na landing stránce.
    private final Map<String, String> signInUrls = new HashMap<>();
    // Panely s vynucenou desktop identitou (Copilot): přepínač
    // desktopového webu je nesmí přepnout na mobilní UA.
    private final java.util.Set<String> forceDesktopIds =
            new java.util.HashSet<>();
    private final Map<String, java.util.List<Long>> storeRecoveries =
            new HashMap<>();
    // Panel, který má být nativně v popředí (poslední setBounds
    // s front=true). Popup smí dopředu jen tehdy, když patří
    // tomuhle panelu – jinak po přepnutí z dev panelu na AI
    // zůstával popup GitHub/Azure nad aktivní AI.
    private String frontId;
    // Explicitní Z místo spoléhání na pořadí dětí: pozadí panel
    // 1, jeho popup 2, aktivní panel 10, jeho popup 11. HTML UI
    // Capacitoru má Z 0, panely tedy vždy leží nad ním.
    private static final float Z_BACKGROUND = 1f;
    private static final float Z_BACKGROUND_POPUP = 2f;
    private static final float Z_FRONT = 10f;
    private static final float Z_FRONT_POPUP = 11f;
    private final Map<String, PluginCall> pendingEvals = new HashMap<>();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private ValueCallback<Uri[]> fileChooserCallback;
    // Stažené APK čekající na oprávnění „Instalovat neznámé
    // aplikace“: po návratu z nastavení (handleOnResume) se
    // instalátor spustí sám, jinak by po udělení oprávnění
    // instalace tiše skončila a uživatel musel stahovat znovu.
    private File pendingInstallApk;
    private String pendingInstallVersion;
    private PermissionRequest pendingPermissionRequest;
    // Stažené APK čekající na instalaci se pamatuje i přes zabití
    // procesu, ale jen krátce: po limitu se nabídka zahodí, aby
    // instalátor nepřekvapivě nevyskočil o hodiny později.
    private static final long PENDING_INSTALL_TTL_MS = 30 * 60 * 1000L;
    private static final String PREFS = "polymind-update";
    // Zápis logu přes jedno vlákno + zámek: řádky se neprolínají
    // a rotace/čtení neběží souběžně se zápisem.
    private final ExecutorService logExecutor =
            Executors.newSingleThreadExecutor();
    private final Object logLock = new Object();
    // Poslední doručený magic link (dedupe redelivery intentu).
    private static String lastOpenLinkHash;
    private static long lastOpenLinkAt;

    @Override
    public void load() {
        instance = this;
        restorePendingInstall();
        // Odkaz z intentu, který dorazil před načtením pluginu
        // (studený start z e-mailu): poslat jako retained event,
        // Capacitor ho doručí, až si JS vrstva přidá listener.
        // Právě jednou – magic link token může být jednorázový.
        if (pendingOpenLink != null) {
            JSObject event = new JSObject();
            event.put("url", pendingOpenLink);
            pendingOpenLink = null;
            notifyListeners("openLink", event, true);
        }
    }

    @Override
    public void handleOnResume() {
        super.handleOnResume();
        if (pendingInstallApk != null && pendingInstallApk.exists()
                && canInstallPackages()) {
            File apk = pendingInstallApk;
            String version = pendingInstallVersion;
            pendingInstallApk = null;
            pendingInstallVersion = null;
            clearPendingInstallPrefs();
            nativeLog("update-install",
                    "permission granted, launching installer " + version);
            launchInstaller(apk, version);
        }
    }

    private android.content.SharedPreferences updatePrefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private void persistPendingInstall(File apk, String version) {
        updatePrefs().edit()
                .putString("apk", apk.getAbsolutePath())
                .putString("version", version)
                .putLong("at", System.currentTimeMillis())
                .apply();
    }

    private void clearPendingInstallPrefs() {
        updatePrefs().edit().clear().apply();
    }

    // Po zabití procesu (třeba v nastavení oprávnění) nabídnout
    // stažené APK znovu přes updateStatus – tlačítko v UI, ne
    // překvapivý instalátor. Po TTL nabídku zahodit.
    private void restorePendingInstall() {
        try {
            android.content.SharedPreferences prefs = updatePrefs();
            String path = prefs.getString("apk", null);
            if (path == null) return;
            long at = prefs.getLong("at", 0);
            File apk = new File(path);
            if (System.currentTimeMillis() - at > PENDING_INSTALL_TTL_MS
                    || !apk.exists()) {
                clearPendingInstallPrefs();
                nativeLog("update-install", "pending install expired");
                return;
            }
            pendingInstallApk = apk;
            pendingInstallVersion = prefs.getString("version", "");
            nativeLog("update-install",
                    "pending install restored " + pendingInstallVersion);
            // JS vrstva po startu tlačítko ukáže podle fáze;
            // installer-opened = „nainstalovat staženou verzi“.
            mainHandler.postDelayed(() -> emitUpdateStatus(
                    canInstallPackages() ? "installer-opened"
                            : "needs-permission",
                    pendingInstallVersion, 100, null), 1500);
        } catch (Exception ignored) {
        }
    }

    private boolean canInstallPackages() {
        return Build.VERSION.SDK_INT < 26
                || getContext().getPackageManager()
                        .canRequestPackageInstalls();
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
                    evalOwners.remove(callId);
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

    // Do logu nikdy celá URL: query/fragment (a někdy i cesta)
    // nesou magic-link tokeny, OAuth kódy a session parametry.
    // Loguje se jen scheme + host, diagnostice to stačí.
    private static String safeUrl(String url) {
        if (url == null) return "";
        try {
            Uri uri = Uri.parse(url);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null) return "(bez schématu)";
            return host != null ? scheme + "://" + host : scheme + ":";
        } catch (Exception e) {
            return "(neplatná URL)";
        }
    }

    private static String safeUrl(Uri uri) {
        return uri == null ? "" : safeUrl(uri.toString());
    }

    // Kamera/mikrofon jen pro známé služby a jejich přihlašovací
    // hosty. Libovolná stránka, na kterou panel zabloudí (odkaz
    // z odpovědi AI), nesmí dostat grant jen proto, že aplikace
    // oprávnění má.
    private static final String[] MEDIA_HOST_SUFFIXES = {
        "grok.com", "x.ai", "x.com", "twitter.com",
        "muse.ai", "cursor.com", "cursor.sh",
        "claude.ai", "anthropic.com",
        "chatgpt.com", "openai.com",
        "kimi.ai", "moonshot.cn", "deepseek.com",
        "gemini.google.com", "accounts.google.com",
        "copilot.com", "microsoft.com", "microsoftonline.com",
        "live.com", "github.com", "githubusercontent.com",
        "azure.com", "visualstudio.com",
        "apple.com", "facebook.com",
    };

    private static boolean isMediaOriginAllowed(Uri origin) {
        if (origin == null || !"https".equals(origin.getScheme())) {
            return false;
        }
        String host = origin.getHost();
        if (host == null) return false;
        host = host.toLowerCase(Locale.US);
        for (String suffix : MEDIA_HOST_SUFFIXES) {
            if (host.equals(suffix) || host.endsWith("." + suffix)) {
                return true;
            }
        }
        return false;
    }

    private Popup topPopup(String id) {
        java.util.List<Popup> stack = popups.get(id);
        return stack == null || stack.isEmpty()
                ? null : stack.get(stack.size() - 1);
    }



    // Zavřít jeden popup (tlačítko, Zpět, window.close, obchod,
    // pád rendereru) a odhalit předchozí popup téhož panelu,
    // jinak panel. Musí běžet na UI vlákně.
    private void closePopup(String id, Popup popup, String via) {
        java.util.List<Popup> stack = popups.get(id);
        if (stack != null) {
            stack.remove(popup);
            if (stack.isEmpty()) popups.remove(id);
        }
        ViewGroup parent = (ViewGroup) popup.container.getParent();
        if (parent != null) parent.removeView(popup.container);
        popup.view.stopLoading();
        popup.view.destroy();
        CookieManager.getInstance().flush();
        nativeLog("panel-popup-close", id + " via=" + via);
        Popup next = topPopup(id);
        WebView panel = views.get(id);
        if (next != null) {
            // Předchozí popup se vrací na místo panelu.
            if (panel != null
                    && panel.getLayoutParams()
                        instanceof FrameLayout.LayoutParams) {
                next.container.setLayoutParams(new FrameLayout.LayoutParams(
                        (FrameLayout.LayoutParams) panel.getLayoutParams()));
            }
            next.container.setVisibility(View.VISIBLE);
            next.container.setTranslationZ(id.equals(frontId)
                    ? Z_FRONT_POPUP : Z_BACKGROUND_POPUP);
            if (id.equals(frontId)) next.container.bringToFront();
        } else if (panel != null) {
            if (id.equals(frontId)) {
                panel.setTranslationZ(Z_FRONT);
                panel.bringToFront();
            } else {
                panel.setTranslationZ(Z_BACKGROUND);
            }
            emitNavigation(id, "finish", panel.getUrl());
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

    // --- Identita prohlížeče (Google/OAuth přihlášení) ------------------
    // Google přihlášení ve vloženém WebView končí chybou
    // disallowed_useragent („Tento prohlížeč nebo aplikace zřejmě nemá
    // dostatečné zabezpečení“). Nerozhoduje jen User-Agent řetězec:
    // Android WebView navíc posílá client hints (sec-ch-ua) se značkou
    // „Android WebView“, platformu Android i při desktopovém UA a
    // hlavičku X-Requested-With s názvem balíčku aplikace. Panel proto
    // musí vystupovat konzistentně jako Chrome: čistý UA (skládá
    // renderer/mobile.js ze skutečné verze enginu), přepsaná client
    // hints metadata, prázdný allow-list pro X-Requested-With a pro
    // hlavní dokument Google přihlášení proxy bez WebView hlaviček
    // (shouldInterceptRequest níže).
    private static final Pattern CHROME_VERSION =
            Pattern.compile("Chrome/([0-9]+(?:\\.[0-9]+)*)");

    // Model z mobilního UA: „(Linux; Android 15; SM-S921B Build/…)“.
    private static String modelFromUserAgent(String ua) {
        Matcher m = Pattern.compile(
                "Android [0-9.]+;\\s*([^;)]+)").matcher(ua);
        if (!m.find()) return null;
        String model = m.group(1).trim();
        int build = model.indexOf(" Build/");
        if (build > 0) model = model.substring(0, build).trim();
        return model.isEmpty() ? null : model;
    }

    private static String androidVersionFromUserAgent(String ua) {
        Matcher m = Pattern.compile("Android ([0-9]+(?:\\.[0-9]+)*)")
                .matcher(ua);
        if (!m.find()) return null;
        String version = m.group(1);
        while (version.split("\\.").length < 3) version += ".0";
        return version;
    }

    private void applyBrowserIdentity(WebView view, String userAgent) {
        applyBrowserIdentity(view, userAgent, 5);
    }

    private void applyBrowserIdentity(WebView view, String userAgent,
                                      int touchPoints) {
        if (userAgent != null && !userAgent.isEmpty()) {
            view.getSettings().setUserAgentString(userAgent);
        }
        String ua = view.getSettings().getUserAgentString();
        boolean mobile = ua.contains("Mobile") || ua.contains("Android");
        Matcher matcher = CHROME_VERSION.matcher(ua);
        String fullVersion = matcher.find() ? matcher.group(1) : "131.0.0.0";
        String major = fullVersion.split("\\.")[0];
        try {
            if (WebViewFeature.isFeatureSupported(
                    WebViewFeature.USER_AGENT_METADATA)) {
                List<UserAgentMetadata.BrandVersion> brands = new ArrayList<>();
                brands.add(new UserAgentMetadata.BrandVersion.Builder()
                        .setBrand("Chromium").setMajorVersion(major)
                        .setFullVersion(fullVersion).build());
                brands.add(new UserAgentMetadata.BrandVersion.Builder()
                        .setBrand("Google Chrome").setMajorVersion(major)
                        .setFullVersion(fullVersion).build());
                brands.add(new UserAgentMetadata.BrandVersion.Builder()
                        .setBrand("Not-A.Brand").setMajorVersion("99")
                        .setFullVersion("99.0.0.0").build());
                UserAgentMetadata.Builder builder =
                        new UserAgentMetadata.Builder()
                        .setBrandVersionList(brands)
                        .setFullVersion(fullVersion)
                        .setPlatform(mobile ? "Android" : "Linux")
                        .setMobile(mobile)
                        .setWow64(false);
                if (mobile) {
                    // Skutečný model/verze Androidu z UA enginu;
                    // tvrdit cizí model na jiném zařízení je otisk.
                    String model = modelFromUserAgent(ua);
                    String platformVersion = androidVersionFromUserAgent(ua);
                    if (platformVersion != null) {
                        builder.setPlatformVersion(platformVersion);
                    }
                    if (model != null) builder.setModel(model);
                } else {
                    builder.setArchitecture("x86").setBitness(64);
                }
                UserAgentMetadata metadata = builder.build();
                WebSettingsCompat.setUserAgentMetadata(
                        view.getSettings(), metadata);
            }
        } catch (Exception e) {
            nativeLog("ua-metadata-failed", String.valueOf(e.getMessage()));
        }
        try {
            // X-Requested-With s názvem balíčku nesmí odejít na žádný
            // origin. Na novějších WebView je API no-op (hlavička se
            // už neposílá), na starších ji tohle vypne.
            if (WebViewFeature.isFeatureSupported(
                    WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
                WebSettingsCompat.setRequestedWithHeaderOriginAllowList(
                        view.getSettings(), new HashSet<>());
            }
        } catch (Exception ignored) {
        }
        try {
            // Pojistka pro XHR/fetch na Google stránkách: WebView
            // X-Requested-With přidává jen tehdy, když ji JS sám
            // nenastavil, takže prázdná hodnota tu balíčkovou přebije.
            // Zároveň navigator.userAgentData srovná s UA, kdyby
            // metadata výše engine nepodporoval.
            if (WebViewFeature.isFeatureSupported(
                    WebViewFeature.DOCUMENT_START_SCRIPT)) {
                String script = "(function(){try{"
                        // Desktop identita nesmí prozradit dotykové
                        // zařízení (Microsoft podle toho posílá
                        // mobil do appstore místo Copilot chatu);
                        // mobilní identita naopak vrací skutečný
                        // počet dotyků, i po přepnutí zpět.
                        + "try{Object.defineProperty(Navigator.prototype,"
                        + "'maxTouchPoints',{get:function(){return "
                        + (mobile ? Math.max(1, touchPoints) : 0)
                        + ";},configurable:true});}catch(e){}" 
                        + "var brands=[{brand:'Chromium',version:'" + major
                        + "'},{brand:'Google Chrome',version:'" + major
                        + "'},{brand:'Not-A.Brand',version:'99'}];"
                        + "var data={brands:brands,mobile:" + mobile
                        + ",platform:'" + (mobile ? "Android" : "Linux") + "',"
                        + "getHighEntropyValues:function(hints){"
                        + "return Promise.resolve({brands:brands,mobile:"
                        + mobile + ",platform:'"
                        + (mobile ? "Android" : "Linux")
                        + "',platformVersion:'" + (mobile
                            ? String.valueOf(
                                androidVersionFromUserAgent(ua) == null
                                    ? "" : androidVersionFromUserAgent(ua))
                            : "")
                        + "',architecture:'" + (mobile ? "" : "x86")
                        + "',model:'" + (mobile
                            ? String.valueOf(modelFromUserAgent(ua) == null
                                ? "" : modelFromUserAgent(ua).replace("'", ""))
                            : "")
                        + "',uaFullVersion:'" + fullVersion + "',"
                        + "fullVersionList:brands.map(function(b){return "
                        + "{brand:b.brand,version:b.version+'.0.0.0'};}),"
                        + "bitness:'" + (mobile ? "" : "64")
                        + "',wow64:false});}};"
                        + "Object.defineProperty(Navigator.prototype,"
                        + "'userAgentData',{get:function(){return data;},"
                        + "configurable:true});"
                        + "if(/(^|\\.)google\\.[a-z.]+$/.test(location.hostname)"
                        + "||location.hostname==='accounts.youtube.com'){"
                        + "var open=XMLHttpRequest.prototype.open;"
                        + "XMLHttpRequest.prototype.open=function(){"
                        + "var r=open.apply(this,arguments);"
                        + "try{this.setRequestHeader('X-Requested-With','');}"
                        + "catch(e){}return r;};"
                        + "var fetchOrig=window.fetch;"
                        + "if(fetchOrig){window.fetch=function(input,init){"
                        + "try{init=init||{};var h=new Headers("
                        + "init.headers||(input&&input.headers)||undefined);"
                        + "h.set('X-Requested-With','');init.headers=h;}"
                        + "catch(e){}return fetchOrig.call(this,input,init);};}"
                        + "}}catch(e){}})();";
                // Starý document-start skript se musí odebrat,
                // jinak se při každém přepnutí UA hromadí a starší
                // (desktopový maxTouchPoints) může přebít nový.
                ScriptHandler previous = documentStartScripts.remove(view);
                if (previous != null) {
                    try { previous.remove(); } catch (Exception ignored) {}
                }
                documentStartScripts.put(view,
                        WebViewCompat.addDocumentStartJavaScript(view, script,
                        new HashSet<>(java.util.Collections.singletonList("*"))));
                // Aktuální stránka: document-start platí až pro
                // další dokument, maxTouchPoints srovnat hned.
                view.evaluateJavascript(
                        "try{Object.defineProperty(Navigator.prototype,"
                        + "'maxTouchPoints',{get:function(){return "
                        + (mobile ? Math.max(1, touchPoints) : 0)
                        + ";},configurable:true});}catch(e){}", null);
            }
        } catch (Exception e) {
            nativeLog("document-start-failed", String.valueOf(e.getMessage()));
        }
    }

    private WebView makePanelWebView(String id, String userAgent,
                                     boolean popup) {
        return makePanelWebView(id, userAgent, popup, 5);
    }

    private WebView makePanelWebView(String id, String userAgent,
                                     boolean popup, int touchPoints) {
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
        applyBrowserIdentity(view, userAgent, touchPoints);
        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(view, true);
        if (!popup) {
            view.addJavascriptInterface(new EvalBridge(), "PolyMindBridge");
        }
        view.setWebViewClient(new PanelClient(id, popup));
        view.setWebChromeClient(new PanelChromeClient(id));
        view.setDownloadListener((downloadUrl, userAgentDl, contentDisposition,
                                  mimeType, contentLength) -> {
            Uri uri = Uri.parse(downloadUrl == null ? "" : downloadUrl);
            String scheme = uri.getScheme();
            if (!"http".equals(scheme) && !"https".equals(scheme)) {
                nativeLog("download-blocked",
                        id + " " + safeUrl(uri) + " scheme=" + scheme);
                return;
            }
            nativeLog("download", id + " " + safeUrl(uri)
                    + " mime=" + mimeType);
            boolean apk = "application/vnd.android.package-archive"
                    .equals(mimeType)
                    || (uri.getPath() != null
                        && uri.getPath().toLowerCase(Locale.US)
                            .endsWith(".apk"));
            String host = uri.getHost() == null ? ""
                    : uri.getHost().toLowerCase(Locale.US);
            boolean trustedApkHost = host.equals("github.com")
                    || host.equals("api.github.com")
                    || host.endsWith(".githubusercontent.com");
            Runnable open = () -> {
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                    getActivity().startActivity(intent);
                } catch (Exception e) {
                    nativeLog("download-failed",
                            id + " " + safeUrl(uri) + " " + e.getMessage());
                }
            };
            if (apk && !trustedApkHost) {
                // APK z cizí domény nikdy bez potvrzení uživatele.
                boolean cs = Locale.getDefault().getLanguage()
                        .startsWith("cs");
                new AlertDialog.Builder(getActivity())
                        .setTitle(cs ? "Stáhnout aplikaci?"
                                : "Download an app?")
                        .setMessage((cs
                                ? "Stránka chce stáhnout instalační balíček (APK) z "
                                : "This page wants to download an app package (APK) from ")
                                + host + ".")
                        .setPositiveButton(cs ? "Stáhnout" : "Download",
                                (dialog, which) -> open.run())
                        .setNegativeButton(android.R.string.cancel, null)
                        .show();
            } else {
                open.run();
            }
        });
        view.setBackgroundColor(0xFF0B0E17);
        view.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        // Z-order řeší translationZ v setBounds; bez outline
        // provideru z toho nevzniká stín kolem panelu.
        view.setOutlineProvider(null);
        view.setTranslationZ(popup ? Z_BACKGROUND_POPUP : Z_BACKGROUND);
        return view;
    }

    @PluginMethod
    public void create(PluginCall call) {
        String id = call.getString("id");
        String url = call.getString("url");
        String userAgent = call.getString("userAgent");
        String signInUrl = call.getString("signInUrl");
        if (id != null && signInUrl != null && !signInUrl.isEmpty()) {
            signInUrls.put(id, signInUrl);
        }
        if (id != null && Boolean.TRUE.equals(
                call.getBoolean("forceDesktopSite", false))) {
            forceDesktopIds.add(id);
        }
        if (id == null) {
            call.reject("missing id");
            return;
        }
        int touchPoints = call.getInt("touchPoints", 5);
        getActivity().runOnUiThread(() -> {
            WebView existing = views.get(id);
            if (existing != null) {
                // Panel už existuje (reset race): doběhnout na
                // požadovanou URL, ne zůstat na staré.
                if (url != null && !url.equals(existing.getUrl())) {
                    existing.loadUrl(url);
                }
                call.resolve();
                return;
            }
            WebView view = makePanelWebView(id, userAgent, false,
                    touchPoints);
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
        writeLogLine("info", event, data);
    }

    // Jediná cesta zápisu logu: jedno vlákno, zámek, rotace se
    // zachováním druhé poloviny, zalomení v datech se neutralizuje,
    // aby se řádky neprolínaly ani nefalšovaly.
    private void writeLogLine(String level, String event, String data) {
        String safeEvent = String.valueOf(event)
                .replaceAll("[\r\n]+", " ");
        String safeData = String.valueOf(data)
                .replaceAll("[\r\n]+", " ");
        logExecutor.execute(() -> {
            synchronized (logLock) {
                try {
                    File file = logFile();
                    rotateLogIfNeeded(file);
                    String time = new SimpleDateFormat(
                            "yyyy-MM-dd HH:mm:ss", Locale.US)
                            .format(new Date());
                    try (FileWriter writer = new FileWriter(file, true)) {
                        writer.write(time + " [" + level + "] "
                                + safeEvent + " " + safeData + "\n");
                    }
                } catch (Exception ignored) {
                }
            }
        });
    }

    // Rotace: zachovat druhou polovinu (od nejbližšího zalomení),
    // ne vynulovat celý log právě když se něco děje.
    private void rotateLogIfNeeded(File file) throws Exception {
        if (!file.exists() || file.length() <= 1024 * 1024) return;
        byte[] bytes = java.nio.file.Files.readAllBytes(file.toPath());
        int from = bytes.length / 2;
        while (from < bytes.length && bytes[from] != '\n') from++;
        if (from < bytes.length) from++;
        java.nio.file.Files.write(file.toPath(),
                java.util.Arrays.copyOfRange(bytes, from, bytes.length));
    }

    private class PanelClient extends WebViewClient {
        private final String id;
        private final boolean popup;

        PanelClient(String id, boolean popup) {
            this.id = id;
            this.popup = popup;
        }

        // Hlavní dokument Google přihlášení načíst přes vlastní
        // HTTP požadavek bez WebView hlaviček (X-Requested-With,
        // sec-ch-ua se značkou „Android WebView“). Přesměrování
        // uvnitř Google auth hostů sledujeme sami a cookies
        // ukládáme do CookieManageru panelu, takže session zůstane
        // v aplikaci; přesměrování ven (zpět na AI službu) předáme
        // WebView meta refreshem, ať finální stránka běží na své
        // vlastní adrese. POST tělo shouldInterceptRequest nevidí,
        // proto proxy platí jen pro GET hlavního dokumentu – zbytek
        // flow kryje přepsaná identita výše. Při jakékoli chybě
        // vrátíme null a WebView si stránku načte sám.
        @Override
        public WebResourceResponse shouldInterceptRequest(
                WebView view, WebResourceRequest request) {
            try {
                Uri uri = request.getUrl();
                // Obchod jako hlavní dokument (i serverový 302
                // redirect, který shouldOverrideUrlLoading mine):
                // odpověď vůbec nepustit do WebView a panel vrátit
                // na přihlašovací vstup.
                if (request.isForMainFrame() && isStoreUrl(uri)) {
                    String target = uri.toString();
                    getActivity().runOnUiThread(
                            () -> recoverFromStore(view, target,
                                    "intercept"));
                    return new WebResourceResponse("text/html",
                            "utf-8", 204, "No Content",
                            new HashMap<>(),
                            new ByteArrayInputStream(new byte[0]));
                }
                if (!request.isForMainFrame()
                        || !"GET".equalsIgnoreCase(request.getMethod())
                        || !isGoogleAuthHost(uri.getHost())) {
                    return null;
                }
                return proxyGoogleAuth(view, request);
            } catch (Exception e) {
                nativeLog("oauth-proxy-failed",
                        id + " " + e.getMessage());
                return null;
            }
        }

        private boolean isGoogleAuthHost(String host) {
            return host != null && (host.equals("accounts.google.com")
                    || host.startsWith("accounts.google.")
                    || host.equals("accounts.youtube.com")
                    || host.equals("myaccount.google.com"));
        }

        private WebResourceResponse proxyGoogleAuth(
                WebView view, WebResourceRequest request) throws Exception {
            String ua = view.getSettings().getUserAgentString();
            boolean mobile = ua.contains("Mobile") || ua.contains("Android");
            Matcher matcher = CHROME_VERSION.matcher(ua);
            String major = matcher.find()
                    ? matcher.group(1).split("\\.")[0] : "131";
            String url = request.getUrl().toString();
            for (int hop = 0; hop < 10; hop++) {
                HttpURLConnection conn = (HttpURLConnection)
                        new URL(url).openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(20000);
                for (Map.Entry<String, String> header
                        : request.getRequestHeaders().entrySet()) {
                    String name = header.getKey().toLowerCase(Locale.US);
                    if (name.equals("x-requested-with")
                            || name.startsWith("sec-ch-ua")
                            || name.equals("accept-encoding")
                            || name.equals("cookie")
                            || name.equals("host")) {
                        continue;
                    }
                    conn.setRequestProperty(header.getKey(), header.getValue());
                }
                conn.setRequestProperty("User-Agent", ua);
                conn.setRequestProperty("Sec-CH-UA",
                        "\"Chromium\";v=\"" + major
                        + "\", \"Google Chrome\";v=\"" + major
                        + "\", \"Not-A.Brand\";v=\"99\"");
                conn.setRequestProperty("Sec-CH-UA-Mobile",
                        mobile ? "?1" : "?0");
                conn.setRequestProperty("Sec-CH-UA-Platform",
                        mobile ? "\"Android\"" : "\"Linux\"");
                String cookie = CookieManager.getInstance().getCookie(url);
                if (cookie != null && !cookie.isEmpty()) {
                    conn.setRequestProperty("Cookie", cookie);
                }
                int status = conn.getResponseCode();
                // Cookies z odpovědi patří do panelu, ne do hlaviček
                // WebResourceResponse (ta umí jen jednu hodnotu).
                Map<String, List<String>> fields = conn.getHeaderFields();
                for (Map.Entry<String, List<String>> field
                        : fields.entrySet()) {
                    if (field.getKey() != null && field.getKey()
                            .equalsIgnoreCase("Set-Cookie")) {
                        for (String value : field.getValue()) {
                            CookieManager.getInstance().setCookie(url, value);
                        }
                    }
                }
                CookieManager.getInstance().flush();
                String location = conn.getHeaderField("Location");
                nativeLog("oauth-proxy", id + " hop=" + hop
                        + " status=" + status + " host="
                        + Uri.parse(url).getHost());
                if (status >= 300 && status < 400 && location != null) {
                    String target = new URL(new URL(url), location).toString();
                    conn.disconnect();
                    if (isGoogleAuthHost(Uri.parse(target).getHost())) {
                        url = target;
                        continue;
                    }
                    // Ven z Google auth: navigaci musí udělat WebView
                    // sám, jinak by cílová stránka běžela pod adresou
                    // accounts.google.com.
                    String escaped = target.replace("&", "&amp;")
                            .replace("\"", "&quot;")
                            .replace("<", "&lt;");
                    String html = "<html><head><meta charset='utf-8'>"
                            + "<meta http-equiv='refresh' content='0;url="
                            + escaped + "'></head><body style='background:"
                            + "#0b0e17'></body></html>";
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Cache-Control", "no-store");
                    return new WebResourceResponse("text/html", "utf-8",
                            200, "OK", headers, new ByteArrayInputStream(
                                    html.getBytes(StandardCharsets.UTF_8)));
                }
                InputStream in = status >= 400
                        ? conn.getErrorStream() : conn.getInputStream();
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                if (in != null) {
                    byte[] chunk = new byte[32 * 1024];
                    int read;
                    while ((read = in.read(chunk)) > 0) {
                        buffer.write(chunk, 0, read);
                    }
                    in.close();
                }
                byte[] body = buffer.toByteArray();
                String contentType = conn.getContentType();
                String mime = "text/html";
                String encoding = "utf-8";
                if (contentType != null) {
                    String[] parts = contentType.split(";");
                    mime = parts[0].trim();
                    for (String part : parts) {
                        String trimmed = part.trim().toLowerCase(Locale.US);
                        if (trimmed.startsWith("charset=")) {
                            encoding = trimmed.substring(8);
                        }
                    }
                }
                if (mime.equals("text/html")
                        && !url.equals(request.getUrl().toString())) {
                    // Obsah je z finální adresy přesměrování, ale
                    // WebView ho vidí pod původní; <base> srovná
                    // relativní odkazy a akce formulářů.
                    String html = new String(body, StandardCharsets.UTF_8);
                    String base = "<base href=\""
                            + url.replace("\"", "&quot;") + "\">";
                    int head = html.toLowerCase(Locale.US).indexOf("<head");
                    if (head >= 0) {
                        int close = html.indexOf('>', head);
                        if (close >= 0) {
                            html = html.substring(0, close + 1) + base
                                    + html.substring(close + 1);
                            body = html.getBytes(StandardCharsets.UTF_8);
                        }
                    }
                }
                Map<String, String> headers = new HashMap<>();
                for (Map.Entry<String, List<String>> field
                        : fields.entrySet()) {
                    String name = field.getKey();
                    if (name == null || field.getValue().isEmpty()) continue;
                    String lower = name.toLowerCase(Locale.US);
                    if (lower.equals("set-cookie")
                            || lower.equals("content-length")
                            || lower.equals("content-encoding")
                            || lower.equals("transfer-encoding")
                            || lower.equals("connection")) {
                        continue;
                    }
                    headers.put(name, field.getValue().get(0));
                }
                String reason = conn.getResponseMessage();
                return new WebResourceResponse(mime, encoding, status,
                        reason != null && !reason.isEmpty() ? reason : "OK",
                        headers, new ByteArrayInputStream(body));
            }
            return null;
        }

        private boolean isStoreUrl(Uri uri) {
            if (uri == null) return false;
            String host = uri.getHost();
            String scheme = uri.getScheme();
            String target = uri.toString();
            return (host != null && (host.equals("play.google.com")
                    || host.endsWith(".play.google.com")
                    || host.equals("apps.apple.com")
                    || host.equals("itunes.apple.com")))
                    || "market".equals(scheme)
                    || "itms-apps".equals(scheme)
                    || "itms".equals(scheme)
                    || ("intent".equals(scheme)
                        && (target.contains("market")
                            || target.contains("play.google.com")
                            || target.contains("com.android.vending")));
        }

        // Panel skončil v obchodě: zastavit a vrátit na
        // přihlašovací vstup služby (max 3x za 10 minut, ať
        // z toho není smyčka). Serverový 302 redirect
        // shouldOverrideUrlLoading nevyvolá, proto se obchod
        // hlídá i v onPageStarted.
        private void recoverFromStore(WebView view, String target,
                                      String via) {
            nativeLog("panel-store-blocked",
                    id + " " + safeUrl(target) + " via=" + via
                            + (popup ? " popup" : ""));
            view.stopLoading();
            long now = System.currentTimeMillis();
            java.util.List<Long> history = storeRecoveries
                    .computeIfAbsent(id, k -> new java.util.ArrayList<>());
            history.removeIf(at -> now - at > 10 * 60 * 1000L);
            String signInUrl = signInUrls.get(id);
            if (popup) {
                Popup owner = null;
                java.util.List<Popup> stack = popups.get(id);
                if (stack != null) {
                    for (Popup candidate : stack) {
                        if (candidate.view == view) owner = candidate;
                    }
                }
                if (owner != null) closePopup(id, owner, "store");
            }
            if (signInUrl == null || history.size() >= 3) {
                nativeLog("panel-store-recovery-skipped",
                        id + " count=" + history.size());
                WebView panel = views.get(id);
                if (panel != null) {
                    emitNavigation(id, "finish", panel.getUrl());
                }
                return;
            }
            history.add(now);
            WebView panel = popup ? views.get(id) : view;
            if (panel != null) {
                nativeLog("signin-redirect", id
                        + " reason=app-store via=" + via);
                panel.loadUrl(signInUrl);
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            // Obchod s aplikacemi v panelu nikdy (Copilot
            // „Download the app“ uneslo panel na Play Store):
            // zůstat na místě a zalogovat. Platí i pro popupy,
            // sdílejí PanelClient.
            String target = request.getUrl().toString();
            if (isStoreUrl(request.getUrl())) {
                recoverFromStore(view, target, "override");
                return true;
            }
            String scheme = request.getUrl().getScheme();
            if (scheme == null || scheme.equals("http") || scheme.equals("https")
                    || scheme.equals("about") || scheme.equals("data")
                    || scheme.equals("blob")) {
                return false;
            }
            // Do jiných aplikací jen známá schémata a jen po
            // uživatelském gestu: stránka nesmí sama (redirect,
            // skript) otevírat cizí aplikace ani intent:// útoky.
            boolean known = scheme.equals("mailto") || scheme.equals("tel")
                    || scheme.equals("sms") || scheme.equals("smsto");
            if (!known || !request.hasGesture()) {
                nativeLog("external-scheme-blocked",
                        id + " scheme=" + scheme
                                + " gesture=" + request.hasGesture());
                return true;
            }
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, request.getUrl());
                getActivity().startActivity(intent);
            } catch (Exception e) {
                nativeLog("external-scheme-failed",
                        id + " scheme=" + scheme + " " + e.getMessage());
            }
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            nativeLog(popup ? "panel-popup-started" : "panel-page-started",
                    id + " " + safeUrl(url));
            // Serverový redirect na obchod shouldOverrideUrlLoading
            // mine – zachytit aspoň tady a vrátit panel na login.
            if (url != null && isStoreUrl(Uri.parse(url))) {
                recoverFromStore(view, url, "page-started");
                return;
            }
            // Popup navigace nesmí přepsat adresu panelu (obnova
            // poslední stránky, stav pilulky).
            if (!popup) emitNavigation(id, "navigate", url);
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
            if (!popup) emitNavigation(id, "in-page", url);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            nativeLog("panel-page-finished",
                    id + " " + safeUrl(url) + " title=" + view.getTitle()
                            + " progress=" + view.getProgress());
            CookieManager.getInstance().flush();
            if (!popup) emitNavigation(id, "finish", url);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request,
                                    WebResourceError error) {
            String description = String.valueOf(error.getDescription());
            nativeLog("panel-page-error", id + " " + safeUrl(request.getUrl())
                    + " code=" + error.getErrorCode()
                    + " " + description
                    + " mainFrame=" + request.isForMainFrame());
            // ERR_ABORTED = navigaci zrušila nová navigace/redirect,
            // ne chyba stránky; chybová stránka by přebila tu novou.
            if (description.contains("ERR_ABORTED")) return;
            String failedUrl = request.getUrl().toString();
            if (failedUrl.startsWith("about:") || failedUrl.startsWith("data:")) {
                return;
            }
            if (request.isForMainFrame()) {
                if (!popup) {
                    emitNavigation(id, "fail", failedUrl);
                }
                boolean cs = Locale.getDefault().getLanguage()
                        .startsWith("cs");
                String escaped = failedUrl.replace("&", "&amp;")
                        .replace("<", "&lt;").replace(">", "&gt;")
                        .replace("\"", "&quot;").replace("'", "&#39;");
                String html = "<html><body style='background:#0b0e17;color:#e8eaf0;"
                        + "font-family:sans-serif;padding:24px'>"
                        + "<h3>" + (cs ? "Stránku se nepodařilo načíst"
                                : "The page could not be loaded")
                        + "</h3><p>" + safeUrl(failedUrl)
                        + "</p><p><a style='color:#7dd3fc' href='"
                        + escaped + "'>"
                        + (cs ? "Zkusit znovu" : "Try again")
                        + "</a></p></body></html>";
                view.loadDataWithBaseURL(failedUrl, html,
                        "text/html", "utf-8", null);
            }
        }

        @Override
        public void onReceivedHttpError(WebView view,
                WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame()) {
                nativeLog("panel-http-error", id + " " + safeUrl(request.getUrl())
                        + " status=" + response.getStatusCode());
            }
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            nativeLog("panel-render-gone", id + (popup ? " popup" : ""));
            if (popup) {
                java.util.List<Popup> stack = popups.get(id);
                Popup owner = null;
                if (stack != null) {
                    for (Popup candidate : stack) {
                        if (candidate.view == view) owner = candidate;
                    }
                }
                if (owner != null) {
                    closePopup(id, owner, "render-gone");
                    return true;
                }
            }
            ViewGroup parent = (ViewGroup) view.getParent();
            if (parent != null) parent.removeView(view);
            views.remove(id);
            rejectPendingEvals(id, "panel renderer gone: " + id);
            emitNavigation(id, "gone", null);
            view.destroy();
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
            // OAuth popup musí zůstat uvnitř aplikace jako skutečné
            // dětské okno nad panelem: sdílí CookieManager (session
            // po přihlášení zůstane v panelu), zachovává
            // window.opener/postMessage a window.close() ho zavře
            // zpět do panelu. Dřív se popup adresa jen načetla do
            // téhož panelu, čímž se opener vazba ztratila.
            // Popup jde na zásobník (vnořený nezničí předchozí)
            // a má vlastní zavírací tlačítko pro stránky bez
            // window.close().
            String ua = view.getSettings().getUserAgentString();
            WebView child = makePanelWebView(id, ua, true);
            FrameLayout container = new FrameLayout(getActivity());
            container.setBackgroundColor(0xFF0B0E17);
            container.setOutlineProvider(null);
            container.addView(child, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT));
            boolean cs = Locale.getDefault().getLanguage().startsWith("cs");
            Button close = new Button(getActivity());
            close.setText("✕");
            close.setContentDescription(cs ? "Zavřít" : "Close");
            close.setTextColor(Color.WHITE);
            close.setBackgroundColor(0xCC1B2133);
            float density = getContext().getResources()
                    .getDisplayMetrics().density;
            FrameLayout.LayoutParams closeParams =
                    new FrameLayout.LayoutParams(
                            Math.round(48 * density),
                            Math.round(48 * density));
            closeParams.gravity = Gravity.TOP | Gravity.END;
            closeParams.topMargin = Math.round(8 * density);
            closeParams.rightMargin = Math.round(8 * density);
            container.addView(close, closeParams);
            Popup popup = new Popup(container, child);
            close.setOnClickListener(
                    v -> closePopup(id, popup, "button"));

            FrameLayout content = getActivity()
                    .findViewById(android.R.id.content);
            FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
                    view.getWidth() > 0 ? view.getWidth()
                            : FrameLayout.LayoutParams.MATCH_PARENT,
                    view.getHeight() > 0 ? view.getHeight()
                            : FrameLayout.LayoutParams.MATCH_PARENT);
            if (view.getLayoutParams() instanceof FrameLayout.LayoutParams) {
                FrameLayout.LayoutParams panelParams =
                        (FrameLayout.LayoutParams) view.getLayoutParams();
                params.leftMargin = panelParams.leftMargin;
                params.topMargin = panelParams.topMargin;
            }
            // Předchozí popup zůstává živý pod novým (návrat po
            // zavření), jen se schová, ať nebere kliky.
            Popup previous = topPopup(id);
            if (previous != null) {
                previous.container.setVisibility(View.GONE);
            }
            content.addView(container, params);
            // Dopředu jen popup aktivního panelu; popup panelu na
            // pozadí (např. dev panel po přepnutí na AI) musí
            // zůstat pod aktivním panelem.
            if (id.equals(frontId)) {
                container.setTranslationZ(Z_FRONT_POPUP);
                container.bringToFront();
            } else {
                container.setTranslationZ(Z_BACKGROUND_POPUP);
            }
            popups.computeIfAbsent(id, k -> new ArrayList<>()).add(popup);
            nativeLog("panel-popup-open", id
                    + " depth=" + popups.get(id).size());
            WebView.WebViewTransport transport =
                    (WebView.WebViewTransport) resultMsg.obj;
            transport.setWebView(child);
            resultMsg.sendToTarget();
            return true;
        }

        @Override
        public void onCloseWindow(WebView window) {
            java.util.List<Popup> stack = popups.get(id);
            Popup owner = null;
            if (stack != null) {
                for (Popup candidate : stack) {
                    if (candidate.view == window) owner = candidate;
                }
            }
            if (owner != null) {
                closePopup(id, owner, "window-close");
            } else {
                ViewGroup parent = (ViewGroup) window.getParent();
                if (parent != null) parent.removeView(window);
                window.destroy();
            }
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
            // Kamera/mikrofon jen známým AI/auth originům a jen
            // s uděleným systémovým oprávněním. Cizí stránka
            // v panelu grant nedostane, ani když ho aplikace má.
            if (!isMediaOriginAllowed(request.getOrigin())) {
                nativeLog("media-permission-denied",
                        id + " " + safeUrl(request.getOrigin()));
                request.deny();
                return;
            }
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
                grantAllowedMedia(request);
            } else {
                if (pendingPermissionRequest != null) {
                    pendingPermissionRequest.deny();
                }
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

    // Udělit jen video/audio, na které aplikace po rozhodnutí
    // uživatele skutečně má systémové oprávnění; ostatní
    // zdroje (protected media apod.) se neudělují vůbec.
    private void grantAllowedMedia(PermissionRequest request) {
        List<String> granted = new ArrayList<>();
        for (String resource : request.getResources()) {
            if (resource.equals(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
                    && ContextCompat.checkSelfPermission(getContext(),
                    Manifest.permission.CAMERA)
                    == PackageManager.PERMISSION_GRANTED) {
                granted.add(resource);
            } else if (resource.equals(
                    PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                    && ContextCompat.checkSelfPermission(getContext(),
                    Manifest.permission.RECORD_AUDIO)
                    == PackageManager.PERMISSION_GRANTED) {
                granted.add(resource);
            }
        }
        nativeLog("media-permission",
                safeUrl(request.getOrigin()) + " granted=" + granted);
        if (granted.isEmpty()) {
            request.deny();
        } else {
            request.grant(granted.toArray(new String[0]));
        }
    }

    public static void handlePermissionResult(int requestCode) {
        if (instance == null || requestCode != PERMISSION_REQUEST) return;
        if (instance.pendingPermissionRequest == null) return;
        PermissionRequest request = instance.pendingPermissionRequest;
        instance.pendingPermissionRequest = null;
        try {
            if (isMediaOriginAllowed(request.getOrigin())) {
                instance.grantAllowedMedia(request);
            } else {
                request.deny();
            }
        } catch (Exception ignored) {
            try { request.deny(); } catch (Exception ignored2) {}
        }
    }

    public static boolean handleBackPressed() {
        if (instance == null) return false;
        // Viditelný popup aktivního panelu má přednost před JS
        // overlayi i historií panelu: Zpět nejdřív v popupu
        // (historie), pak popup zavře. Skrytý popup (overlay
        // otevřený) řeší JS vrstva jako dřív.
        Popup popup = instance.frontId == null
                ? null : instance.topPopup(instance.frontId);
        if (popup != null
                && popup.container.getVisibility() == View.VISIBLE) {
            if (popup.view.canGoBack()) {
                popup.view.goBack();
            } else {
                instance.closePopup(instance.frontId, popup, "back");
            }
            return true;
        }
        instance.notifyListeners("backButton", new JSObject());
        return true;
    }

    // Odkaz zvenku (intent „Otevřít v PolyMind“ z e-mailu, magic
    // link přihlášení). Doručuje se právě jednou jako retained
    // event: při studeném startu JS vrstva ještě nemusí poslouchat
    // a Capacitor event podrží, dokud si nepřidá listener.
    private static String pendingOpenLink;

    public static void handleOpenIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) {
            return;
        }
        Uri data = intent.getData();
        if (data == null) return;
        String scheme = data.getScheme();
        if (!"http".equals(scheme) && !"https".equals(scheme)) return;
        String url = data.toString();
        // Redelivery téhož intentu (recreate aktivity po zabití
        // procesu) nesmí magic link doručit podruhé; token bývá
        // jednorázový. Hash + čas přežije i v SharedPreferences.
        String hash = Integer.toHexString(url.hashCode());
        long now = System.currentTimeMillis();
        if (hash.equals(lastOpenLinkHash) && now - lastOpenLinkAt < 300000) {
            if (instance != null) {
                instance.nativeLog("open-link-duplicate-ignored",
                        String.valueOf(data.getHost()));
            }
            return;
        }
        lastOpenLinkHash = hash;
        lastOpenLinkAt = now;
        if (instance != null) {
            JSObject event = new JSObject();
            event.put("url", url);
            instance.notifyListeners("openLink", event, true);
            instance.nativeLog("open-link-intent",
                    String.valueOf(data.getHost()));
        } else {
            // Plugin ještě není načtený; load() odkaz pošle dál.
            pendingOpenLink = url;
        }
    }

    private void rejectPendingEvals(String id, String reason) {
        java.util.List<PluginCall> toReject = new ArrayList<>();
        synchronized (pendingEvals) {
            java.util.Iterator<Map.Entry<String, String>> it =
                    evalOwners.entrySet().iterator();
            while (it.hasNext()) {
                Map.Entry<String, String> entry = it.next();
                if (entry.getValue().equals(id)) {
                    PluginCall pending = pendingEvals.remove(entry.getKey());
                    if (pending != null) toReject.add(pending);
                    it.remove();
                }
            }
        }
        for (PluginCall pending : toReject) pending.reject(reason);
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
        // Pozadí pod HTML UI, dokud aktivní panel není vytvořený:
        // nesmí zakrýt placeholder/chybovou hlášku ani brát kliky.
        boolean behindUi = Boolean.TRUE.equals(
                call.getBoolean("behindUi", false));
        getActivity().runOnUiThread(() -> {
            WebView view = views.get(id);
            if (view == null) {
                call.reject("panel not created: " + id);
                return;
            }
            {
                float density = getContext().getResources().getDisplayMetrics().density;
                FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
                        Math.round((float) width * density),
                        Math.round((float) height * density));
                params.leftMargin = Math.round((float) x * density);
                params.topMargin = Math.round((float) y * density);
                view.setLayoutParams(params);
                view.setVisibility(visible ? View.VISIBLE : View.GONE);
                // Z-order explicitně, ne jen pořadím dětí: aktivní
                // panel (front) vždy nad panely na pozadí i jejich
                // popupy. Dřív se popup pozadí panelu při každém
                // setBounds bezpodmínečně vytáhl dopředu, takže po
                // přepnutí z GitHub/Azure na AI zůstával dev tab
                // (jeho přihlašovací popup) nad aktivní AI.
                if (visible && front) {
                    frontId = id;
                } else if (id != null && id.equals(frontId)) {
                    frontId = null;
                }
                view.setTranslationZ(behindUi ? -1f
                        : (front ? Z_FRONT : Z_BACKGROUND));
                Popup popup = topPopup(id);
                if (popup != null) {
                    FrameLayout.LayoutParams popupParams =
                            new FrameLayout.LayoutParams(params.width,
                                    params.height);
                    popupParams.leftMargin = params.leftMargin;
                    popupParams.topMargin = params.topMargin;
                    popup.container.setLayoutParams(popupParams);
                    popup.container.setVisibility(
                            visible ? View.VISIBLE : View.GONE);
                    popup.container.setTranslationZ(behindUi ? -0.5f
                            : (front ? Z_FRONT_POPUP : Z_BACKGROUND_POPUP));
                }
                if (visible) {
                    // WebView načtený skrytý se někdy po zobrazení
                    // nepřekreslí (bílá plocha); explicitní resume
                    // a invalidate ho k vykreslení donutí.
                    view.onResume();
                    view.requestLayout();
                    view.invalidate();
                    if (front) {
                        view.bringToFront();
                        if (popup != null) popup.container.bringToFront();
                    }
                }
            }
            call.resolve();
        });
    }

    // Reset zaseknutého panelu: WebView i jeho popup se zničí,
    // JS vrstva pak panel vytvoří znovu od domovské stránky.
    // Cookies a úložiště webu zůstávají (přihlášení se neztratí),
    // maže se jen panel a jeho historie.
    @PluginMethod
    public void destroy(PluginCall call) {
        String id = call.getString("id");
        getActivity().runOnUiThread(() -> {
            java.util.List<Popup> stack = popups.remove(id);
            if (stack != null) {
                for (Popup popup : stack) {
                    ViewGroup popupParent =
                            (ViewGroup) popup.container.getParent();
                    if (popupParent != null) {
                        popupParent.removeView(popup.container);
                    }
                    popup.view.stopLoading();
                    popup.view.destroy();
                }
            }
            // Běžící evaly zničeného panelu odmítnout hned,
            // ne nechat viset do 45s timeoutu.
            rejectPendingEvals(id, "panel destroyed: " + id);
            WebView view = views.remove(id);
            if (view != null) {
                ViewGroup parent = (ViewGroup) view.getParent();
                if (parent != null) parent.removeView(view);
                view.stopLoading();
                view.clearHistory();
                view.destroy();
            }
            if (id != null && id.equals(frontId)) frontId = null;
            nativeLog("panel-destroy", String.valueOf(id));
            call.resolve();
        });
    }

    @PluginMethod
    public void loadUrl(PluginCall call) {
        String id = call.getString("id");
        String url = call.getString("url");
        getActivity().runOnUiThread(() -> {
            WebView view = views.get(id);
            if (view == null) {
                // Tiše nic nedělat je přesně zaseknutý panel,
                // na který si Martin stěžoval: JS panel vytvoří
                // znovu, když mu chybu přiznáme.
                nativeLog("panel-missing", id + " loadUrl");
                call.reject("panel not created: " + id);
                return;
            }
            if (url != null) view.loadUrl(url);
            call.resolve();
        });
    }

    @PluginMethod
    public void reload(PluginCall call) {
        String id = call.getString("id");
        getActivity().runOnUiThread(() -> {
            WebView view = views.get(id);
            if (view == null) {
                nativeLog("panel-missing", id + " reload");
                call.reject("panel not created: " + id);
                return;
            }
            view.reload();
            call.resolve();
        });
    }

    @PluginMethod
    public void goBack(PluginCall call) {
        String id = call.getString("id");
        getActivity().runOnUiThread(() -> {
            WebView view = views.get(id);
            if (view == null) {
                call.reject("panel not created: " + id);
                return;
            }
            boolean moved = view.canGoBack();
            if (moved) view.goBack();
            JSObject result = new JSObject();
            result.put("moved", moved);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void goForward(PluginCall call) {
        String id = call.getString("id");
        getActivity().runOnUiThread(() -> {
            WebView view = views.get(id);
            if (view == null) {
                call.reject("panel not created: " + id);
                return;
            }
            boolean moved = view.canGoForward();
            if (moved) view.goForward();
            JSObject result = new JSObject();
            result.put("moved", moved);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void focus(PluginCall call) {
        String id = call.getString("id");
        getActivity().runOnUiThread(() -> {
            WebView view = views.get(id);
            if (view == null) {
                call.reject("panel not created: " + id);
                return;
            }
            JSObject result = new JSObject();
            result.put("focused", view.requestFocus());
            call.resolve(result);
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
            evalOwners.put(callId, id);
        }
        mainHandler.postDelayed(() -> {
            PluginCall pending;
            synchronized (pendingEvals) {
                pending = pendingEvals.remove(callId);
                evalOwners.remove(callId);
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
                    evalOwners.remove(callId);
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
        String desktopUserAgent = call.getString("desktopUserAgent");
        int touchPoints = call.getInt("touchPoints", 5);
        // ids = jen panely, které JS vyhodnotila jako klidné
        // (negenerují, nemají rozepsaný text). Bez ids všechny
        // (zpětná kompatibilita), forceDesktop vždy desktop UA.
        java.util.Set<String> onlyIds = null;
        try {
            org.json.JSONArray ids = call.getArray("ids");
            if (ids != null) {
                onlyIds = new HashSet<>();
                for (int i = 0; i < ids.length(); i++) {
                    onlyIds.add(ids.getString(i));
                }
            }
        } catch (Exception ignored) {
        }
        final java.util.Set<String> idsFilter = onlyIds;
        getActivity().runOnUiThread(() -> {
            for (Map.Entry<String, WebView> entry : views.entrySet()) {
                if (idsFilter != null && !idsFilter.contains(entry.getKey())) {
                    continue;
                }
                String ua = forceDesktopIds.contains(entry.getKey())
                        && desktopUserAgent != null
                        ? desktopUserAgent : userAgent;
                applyBrowserIdentity(entry.getValue(), ua, touchPoints);
                entry.getValue().reload();
            }
            for (Map.Entry<String, java.util.List<Popup>> entry
                    : popups.entrySet()) {
                if (idsFilter != null && !idsFilter.contains(entry.getKey())) {
                    continue;
                }
                String ua = forceDesktopIds.contains(entry.getKey())
                        && desktopUserAgent != null
                        ? desktopUserAgent : userAgent;
                for (Popup popup : entry.getValue()) {
                    // Popup UA se srovná bez reloadu (OAuth flow
                    // uprostřed přihlášení se nesmí přerušit).
                    applyBrowserIdentity(popup.view, ua, touchPoints);
                }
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
        writeLogLine(call.getString("level", "info"),
                call.getString("event", ""),
                call.getString("data", "{}"));
        call.resolve();
    }

    @PluginMethod
    public void getLogPath(PluginCall call) {
        JSObject result = new JSObject();
        result.put("path", logFile().getAbsolutePath());
        call.resolve(result);
    }

    private File ensureLogFile() throws Exception {
        File file = logFile();
        if (!file.exists()) {
            try (FileWriter writer = new FileWriter(file)) {
                writer.write("");
            }
        }
        return file;
    }

    // Obsah logu pro prohlížeč v aplikaci. Vrací se jen konec
    // (512 KB), ať bridge nepřenáší megabajty; truncated říká UI,
    // že začátek chybí (celý soubor jde sdílet/exportovat).
    @PluginMethod
    public void readLog(PluginCall call) {
        new Thread(() -> {
            try {
                File file = ensureLogFile();
                byte[] bytes;
                synchronized (logLock) {
                    bytes = java.nio.file.Files.readAllBytes(file.toPath());
                }
                int limit = 512 * 1024;
                boolean truncated = bytes.length > limit;
                int from = truncated ? bytes.length - limit : 0;
                String content = new String(bytes, from,
                        bytes.length - from, StandardCharsets.UTF_8);
                if (truncated) {
                    int nl = content.indexOf('\n');
                    if (nl >= 0) content = content.substring(nl + 1);
                }
                JSObject result = new JSObject();
                result.put("content", content);
                result.put("path", file.getAbsolutePath());
                result.put("size", bytes.length);
                result.put("truncated", truncated);
                call.resolve(result);
            } catch (Exception e) {
                nativeLog("log-action", "read failed: " + e.getMessage());
                call.reject("read log failed: " + e.getMessage());
            }
        }).start();
    }

    @PluginMethod
    public void shareLog(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                // Log leží ve vnitřním úložišti (filesDir), které
                // výchozí Capacitor file_paths.xml FileProvideru
                // nepovoluje (jen cache a external) – getUriForFile
                // proto házelo výjimku a tlačítka logu tiše nic
                // nedělala. Sdílí se kopie v cache, která povolená je
                // (prepare-native navíc přidává files-path).
                File source = ensureLogFile();
                File shared = new File(getContext().getCacheDir(),
                        "polymind.log");
                synchronized (logLock) {
                    java.nio.file.Files.copy(source.toPath(),
                            shared.toPath(),
                            java.nio.file.StandardCopyOption.REPLACE_EXISTING);
                }
                Uri uri = FileProvider.getUriForFile(getContext(),
                        getContext().getPackageName() + ".fileprovider", shared);
                Intent intent = new Intent(Intent.ACTION_SEND);
                intent.setType("text/plain");
                intent.putExtra(Intent.EXTRA_STREAM, uri);
                intent.putExtra(Intent.EXTRA_SUBJECT, "PolyMind log");
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getActivity().startActivity(
                        Intent.createChooser(intent, "PolyMind log"));
                call.resolve();
            } catch (Exception e) {
                nativeLog("log-action", "share failed: " + e.getMessage());
                call.reject("share log failed: " + e.getMessage());
            }
        });
    }

    // Export logu do Stažených souborů (mobilní náhrada desktopového
    // „Zobrazit ve složce“). Android 10+ přes MediaStore bez
    // oprávnění, starší do app-specific Downloads složky.
    @PluginMethod
    public void exportLog(PluginCall call) {
        new Thread(() -> {
            try {
                File source = ensureLogFile();
                byte[] bytes;
                synchronized (logLock) {
                    bytes = java.nio.file.Files.readAllBytes(
                            source.toPath());
                }
                String location;
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME,
                            "polymind.log");
                    values.put(MediaStore.Downloads.MIME_TYPE, "text/plain");
                    values.put(MediaStore.Downloads.RELATIVE_PATH,
                            Environment.DIRECTORY_DOWNLOADS);
                    values.put(MediaStore.Downloads.IS_PENDING, 1);
                    Uri uri = getContext().getContentResolver().insert(
                            MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) {
                        throw new Exception("MediaStore insert failed");
                    }
                    try (OutputStream out = getContext().getContentResolver()
                            .openOutputStream(uri)) {
                        if (out == null) {
                            throw new Exception("cannot open Downloads file");
                        }
                        out.write(bytes);
                    }
                    values.clear();
                    values.put(MediaStore.Downloads.IS_PENDING, 0);
                    getContext().getContentResolver().update(uri, values,
                            null, null);
                    location = "Download/polymind.log";
                } else {
                    File dir = getContext().getExternalFilesDir(
                            Environment.DIRECTORY_DOWNLOADS);
                    if (dir == null) dir = getContext().getFilesDir();
                    File target = new File(dir, "polymind.log");
                    java.nio.file.Files.write(target.toPath(), bytes);
                    location = target.getAbsolutePath();
                }
                nativeLog("log-action", "export ok: " + location);
                JSObject result = new JSObject();
                result.put("path", location);
                call.resolve(result);
            } catch (Exception e) {
                nativeLog("log-action", "export failed: " + e.getMessage());
                call.reject("export log failed: " + e.getMessage());
            }
        }).start();
    }

    @PluginMethod
    public void openExternal(PluginCall call) {
        String url = call.getString("url");
        Uri uri = Uri.parse(url == null ? "" : url);
        String scheme = uri.getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme)
                && !"mailto".equals(scheme) && !"tel".equals(scheme)) {
            call.reject("blocked external scheme: " + scheme);
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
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
    // Androidu nejde. Řetěz musí být celý vidět v logu
    // (update-install) a žádná chyba se nesmí tiše spolknout:
    // Martinovi se v 1.5.9 verze našla a stáhla, ale instalace
    // se nespustila – po otevření nastavení oprávnění totiž
    // nic instalátor znovu nespustilo a UI nabízelo jen stránku
    // verzí. Teď: ověření staženého balíčku (HTTP stav, velikost
    // proti assetu, parsovatelné APK téhle aplikace, novější
    // verze), fáze needs-permission + automatické pokračování
    // po návratu z nastavení a fáze installer-opened.
    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String url = call.getString("url");
        String version = call.getString("version", "");
        // Velikost chodí jako text: číslo z JS Capacitor getLong
        // ztrácel a expected bylo vždy 0.
        long parsedSize = 0L;
        try {
            parsedSize = Long.parseLong(
                    call.getString("size", "0"));
        } catch (Exception ignored) {
            Long size = call.getLong("size", 0L);
            parsedSize = size != null ? size : 0L;
        }
        // Lambda níže smí zachytit jen final/effectively-final
        // proměnnou; přiřazení v try/catch by kompilaci shodilo
        // (build 1.5.14), proto finální kopie.
        final long expectedSize = parsedSize;
        if (url == null || !(url.startsWith("https://github.com/")
                || url.startsWith("https://api.github.com/"))) {
            call.reject("invalid update url");
            return;
        }
        call.resolve();
        new Thread(() -> {
            try {
                // Ruční redirecty + Accept octet-stream pro GitHub
                // API asset: přímá browser_download_url na telefonu
                // vracela ~43 kB HTML místo APK (log 2026-12-22).
                String downloadUrl = url;
                HttpURLConnection conn = null;
                int status = 0;
                for (int hop = 0; hop < 6; hop++) {
                    conn = (HttpURLConnection)
                            new URL(downloadUrl).openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(30000);
                    conn.setReadTimeout(60000);
                    conn.setRequestProperty("User-Agent",
                            "PolyMind-Android");
                    if (downloadUrl.startsWith(
                            "https://api.github.com/")) {
                        conn.setRequestProperty("Accept",
                                "application/octet-stream");
                    }
                    status = conn.getResponseCode();
                    String location = conn.getHeaderField("Location");
                    nativeLog("update-install", "download hop=" + hop
                            + " status=" + status + " host="
                            + Uri.parse(downloadUrl).getHost()
                            + " type=" + conn.getContentType()
                            + " length=" + conn.getContentLengthLong());
                    if (status >= 300 && status < 400
                            && location != null) {
                        downloadUrl = new URL(new URL(downloadUrl),
                                location).toString();
                        // Každý redirect hop musí zůstat na
                        // GitHub hostech, jinak by kompromitovaný/
                        // podvržený redirect podstrčil cizí APK
                        // (validateApk by ho sice chytil na balíčku,
                        // ale stahovat se vůbec nemá).
                        Uri hopUri = Uri.parse(downloadUrl);
                        String hopHost = hopUri.getHost() == null ? ""
                                : hopUri.getHost().toLowerCase(Locale.US);
                        if (!"https".equals(hopUri.getScheme())
                                || !(hopHost.equals("github.com")
                                    || hopHost.equals("api.github.com")
                                    || hopHost.endsWith(
                                        ".githubusercontent.com"))) {
                            conn.disconnect();
                            throw new Exception(
                                    "update redirect to untrusted host: "
                                            + hopHost);
                        }
                        conn.disconnect();
                        continue;
                    }
                    break;
                }
                if (status != 200) {
                    throw new Exception("download HTTP " + status);
                }
                long total = conn.getContentLengthLong();
                if (total <= 0) total = expectedSize;
                File apk = new File(getContext().getCacheDir(),
                        "polymind-update.apk");
                long done = 0;
                try (InputStream in = conn.getInputStream();
                     java.io.FileOutputStream out =
                             new java.io.FileOutputStream(apk)) {
                    byte[] buffer = new byte[64 * 1024];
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
                nativeLog("update-install", "downloaded " + version
                        + " bytes=" + done + " expected=" + expectedSize);
                if (expectedSize > 0 && done != expectedSize) {
                    throw new Exception("incomplete download: " + done
                            + " of " + expectedSize + " bytes");
                }
                validateApk(apk);
                getActivity().runOnUiThread(
                        () -> launchInstaller(apk, version));
            } catch (Exception e) {
                nativeLog("update-install", "failed " + version
                        + " " + e.getMessage());
                emitUpdateStatus("error", version, 0,
                        String.valueOf(e.getMessage()));
            }
        }).start();
    }

    // Znovu spustit instalátor nad už staženým APK (tlačítko po
    // návratu z nastavení oprávnění / po zavření instalátoru),
    // bez nového stahování.
    @PluginMethod
    public void installDownloadedUpdate(PluginCall call) {
        String version = call.getString("version", "");
        File apk = pendingInstallApk != null ? pendingInstallApk
                : new File(getContext().getCacheDir(),
                        "polymind-update.apk");
        if (!apk.exists()) {
            call.reject("downloaded update not found");
            return;
        }
        long at = updatePrefs().getLong("at", 0);
        if (at > 0 && System.currentTimeMillis() - at
                > PENDING_INSTALL_TTL_MS) {
            clearPendingInstallPrefs();
            pendingInstallApk = null;
            pendingInstallVersion = null;
            call.reject("downloaded update expired, download it again");
            return;
        }
        call.resolve();
        getActivity().runOnUiThread(() -> launchInstaller(apk, version));
    }

    private void validateApk(File apk) throws Exception {
        if (apk.length() < 1024 * 1024) {
            throw new Exception("downloaded file too small: "
                    + apk.length() + " bytes");
        }
        PackageManager pm = getContext().getPackageManager();
        PackageInfo info = pm.getPackageArchiveInfo(
                apk.getAbsolutePath(), 0);
        if (info == null) {
            throw new Exception("downloaded file is not a valid APK");
        }
        if (!getContext().getPackageName().equals(info.packageName)) {
            throw new Exception("APK package mismatch: "
                    + info.packageName);
        }
        long newCode = Build.VERSION.SDK_INT >= 28
                ? info.getLongVersionCode() : info.versionCode;
        PackageInfo current = pm.getPackageInfo(
                getContext().getPackageName(), 0);
        long currentCode = Build.VERSION.SDK_INT >= 28
                ? current.getLongVersionCode() : current.versionCode;
        nativeLog("update-install", "apk ok package=" + info.packageName
                + " version=" + info.versionName + " code=" + newCode
                + " currentCode=" + currentCode);
        if (newCode <= currentCode) {
            throw new Exception("APK is not newer than installed app");
        }
    }

    private void launchInstaller(File apk, String version) {
        try {
            // Ověřit před každým spuštěním instalátoru, ne jen
            // po stažení: soubor v cache mohl mezitím poškodit
            // jiný proces / částečný zápis.
            validateApk(apk);
            if (!canInstallPackages()) {
                pendingInstallApk = apk;
                pendingInstallVersion = version;
                persistPendingInstall(apk, version);
                nativeLog("update-install",
                        "needs unknown-apps permission " + version);
                emitUpdateStatus("needs-permission", version, 100, null);
                Intent settings = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:"
                                + getContext().getPackageName()));
                settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getActivity().startActivity(settings);
                return;
            }
            Uri uri = FileProvider.getUriForFile(getContext(),
                    getContext().getPackageName() + ".fileprovider", apk);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri,
                    "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                    | Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(intent);
            // Kdyby proces během instalace zemřel, nabídka
            // „nainstalovat staženou verzi“ přežije (s TTL).
            persistPendingInstall(apk, version);
            nativeLog("update-install", "installer launched " + version);
            emitUpdateStatus("installer-opened", version, 100, null);
        } catch (Exception e) {
            nativeLog("update-install", "installer launch failed "
                    + version + " " + e.getMessage());
            emitUpdateStatus("error", version, 0,
                    String.valueOf(e.getMessage()));
        }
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
