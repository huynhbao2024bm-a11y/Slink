package com.slink.retail;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.net.Uri;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.speech.RecognizerIntent;
import android.speech.tts.TextToSpeech;
import android.util.Base64;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import androidx.core.content.FileProvider;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.ServiceWorkerClientCompat;
import androidx.webkit.ServiceWorkerControllerCompat;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final int PICK_FILE = 1;
    private static final int SAVE_FILE = 2;
    private static final int CAMERA_PERMISSION = 3;
    private static final int PHOTO_PERMISSION = 4;
    private static final int BLUETOOTH_PERMISSION = 5;
    private static final int SPEECH_RECOGNIZE = 6;
    private static final Set<String> WEB_FILES = new HashSet<>(Arrays.asList(
            "index.html", "slink-app.css", "slink-app.js",
            "styles.css", "workspace.css", "app.js", "offline-store.js",
            "assets/fonts/jetbrains-mono-cyrillic-e17cfd15fb96.woff2",
            "assets/fonts/jetbrains-mono-cyrillic-ext-62213be8a78b.woff2",
            "assets/fonts/jetbrains-mono-greek-0a557721b1f8.woff2",
            "assets/fonts/jetbrains-mono-latin-83c005d49d8a.woff2",
            "assets/fonts/jetbrains-mono-latin-ext-db5ff4db83e5.woff2",
            "assets/fonts/jetbrains-mono-vietnamese-c89b9cc0bc62.woff2",
            "assets/fonts/plus-jakarta-sans-cyrillic-ext-c46a510ab439.woff2",
            "assets/fonts/plus-jakarta-sans-latin-153fc85b7029.woff2",
            "assets/fonts/plus-jakarta-sans-latin-ext-38e3b8fd8045.woff2",
            "assets/fonts/plus-jakarta-sans-vietnamese-b275d1258601.woff2",
            "assets/vendor/gsap.min.js",
            "assets/slink-showcase-web-pos.webp",

            "offline-ledger.js", "purchase-units.js", "money-inputs.js", "offline-sync.js",
            "offline-conflict-ui.js", "supplier-returns-ui.js", "barcode-tools.js",
            "banks-vn.js", "vietqr-tools.js", "escpos-printer.js", "integrations-ui.js",
            "finance-vouchers-ui.js", "firebase-auth-ui.js", "legal-content.js", "sync-bus.js", "pos-hardware.js",
            "receipt-image.js", "client/core.js", "client/charts.js", "client/landing.js", "client/shell.js",
            "client/dashboard.js", "client/pos.js", "client/products.js", "client/orders.js",
            "client/inventory.js", "client/image-compress.js", "client/sik-chat.js", "client/customers.js",
            "client/finance.js", "client/reports.js", "client/staff.js", "client/settings.js",
            "client/lodging.js", "client/lodging-folio.js", "client/dining.js", "client/wholesale.js",
            "client/workflow-profile.js", "client/actions.js",
            "register-sw.js", "sw.js", "manifest.webmanifest",
            "assets/slink-icon.svg", "assets/slink-icon-180.png", "assets/slink-icon-192.png",
            "assets/slink-icon-512.png", "assets/slink-icon-maskable-512.png"));
    private WebView web;
    private WebView printWebView;
    private TextToSpeech tts;
    private boolean ttsReady = false;
    private String pendingSpeechText = null;
    private ToneGenerator toneGenerator;
    private ValueCallback<Uri[]> fileCallback;
    private Uri capturedPhoto;
    private PermissionRequest cameraRequest;
    private WebChromeClient.FileChooserParams pendingChooser;
    private JSONObject pendingSave;
    private JavaScriptReplyProxy saveReply;
    private JSONObject pendingBtRequest;
    private JavaScriptReplyProxy btReply;
    private String pendingSpeechReqId;
    private JavaScriptReplyProxy speechReply;
    private final java.util.concurrent.ExecutorService btExecutor = java.util.concurrent.Executors.newSingleThreadExecutor();
    private AppUpdater updater;
    private BluetoothEscPosPrinter btPrinter;
    private FirebaseAuthBridge firebaseAuthBridge;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
                WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED);
        FrameLayout frame = new FrameLayout(this);
        frame.setBackgroundColor(0xffffffff);
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
        }
        frame.setOnApplyWindowInsetsListener((view, insets) -> {
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets padding = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(padding.left, padding.top, padding.right, padding.bottom);
                return WindowInsets.CONSUMED;
            }
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        web = new WebView(this);
        web.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
            web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true);
        }
        frame.addView(web, new FrameLayout.LayoutParams(-1, -1));
        setContentView(frame);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        WebSettings settings = web.getSettings();
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setUserAgentString(settings.getUserAgentString() + " SlinkAndroid/" + BuildConfig.VERSION_NAME);
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setGeolocationEnabled(false);
        settings.setSaveFormData(false);
        settings.setDatabaseEnabled(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(false);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        WebViewAssetLoader assets = new WebViewAssetLoader.Builder()
                .setDomain(Uri.parse(BuildConfig.APP_ORIGIN).getHost())
                .addPathHandler("/", this::localResponse)
                .build();
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return isAppOrigin(request.getUrl()) ? assets.shouldInterceptRequest(request.getUrl()) : null;
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (isAppOrigin(request.getUrl())) return false;
                if (request.hasGesture() && request.isForMainFrame()) openExternal(request.getUrl());
                return true;
            }
        });
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)) {
            ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(new ServiceWorkerClientCompat() {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                    return isAppOrigin(request.getUrl()) ? assets.shouldInterceptRequest(request.getUrl()) : null;
                }
            });
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "SlinkAndroid", Collections.singleton(BuildConfig.APP_ORIGIN),
                    (view, message, origin, mainFrame, reply) -> {
                        if (!mainFrame || !isAppOrigin(origin)) return;
                        String raw = message.getData();
                        if (raw == null || raw.length() > 16000000) {
                            Toast.makeText(this, "Dữ liệu gửi lên vượt giới hạn cho phép.", Toast.LENGTH_SHORT).show();
                            return;
                        }
                        JSONObject payload = null;
                        try { payload = new JSONObject(raw); handleMessage(payload, reply); }
                        catch (Exception error) {
                            if (payload != null) {
                                String id = payload.optString("id");
                                if (pendingSave != null && pendingSave.optString("id").equals(id)) {
                                    pendingSave = null; saveReply = null;
                                }
                                answer(reply, id, "error");
                            }
                            Toast.makeText(this, "Chưa thực hiện được. Hãy thử lại.", Toast.LENGTH_SHORT).show();
                        }
                    });
        }
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                pendingChooser = params;
                boolean image = Arrays.stream(params.getAcceptTypes()).anyMatch(type -> type.startsWith("image/"));
                if (image && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[] { Manifest.permission.CAMERA }, PHOTO_PERMISSION);
                    return true;
                }
                launchFileChooser();
                return true;
            }
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                if (!isAppOrigin(request.getOrigin()) ||
                        !Arrays.asList(request.getResources()).contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) {
                    request.deny(); return;
                }
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE });
                } else {
                    if (cameraRequest != null) cameraRequest.deny();
                    cameraRequest = request;
                    requestPermissions(new String[] { Manifest.permission.CAMERA }, CAMERA_PERMISSION);
                }
            }
            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (cameraRequest == request) cameraRequest = null;
            }
        });
        updater = new AppUpdater(this, this::sendUpdateState);
        btPrinter = new BluetoothEscPosPrinter(this);
        firebaseAuthBridge = new FirebaseAuthBridge(this);
        updater.check(false);
        Uri incoming = getIntent().getData();
        Uri initial = incoming != null && isAppOrigin(incoming) ? incoming : Uri.parse(BuildConfig.APP_ORIGIN + "/");
        web.loadUrl(initial.buildUpon()
                .appendQueryParameter("platform", "android")
                .appendQueryParameter("appVersion", String.valueOf(BuildConfig.VERSION_CODE))
                .build().toString());
    }

    private void launchFileChooser() {
        WebChromeClient.FileChooserParams params = pendingChooser;
        pendingChooser = null;
        if (params == null || fileCallback == null) return;
        capturedPhoto = null;
        Intent picker = params.createIntent();
        boolean image = Arrays.stream(params.getAcceptTypes()).anyMatch(type -> type.startsWith("image/"));
        Intent chooser = Intent.createChooser(picker, image ? "Chọn ảnh sản phẩm" : "Chọn tệp");
        if (image && checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            try {
                File directory = new File(getCacheDir(), "photos");
                if (!directory.exists() && !directory.mkdirs()) throw new IOException();
                File photo = File.createTempFile("product-", ".jpg", directory);
                capturedPhoto = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".files", photo);
                Intent capture = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                capture.putExtra(MediaStore.EXTRA_OUTPUT, capturedPhoto);
                capture.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[] { capture });
            } catch (IOException ignored) { capturedPhoto = null; }
        }
        try { startActivityForResult(chooser, PICK_FILE); }
        catch (ActivityNotFoundException error) { fileCallback.onReceiveValue(null); fileCallback = null; }
    }

    private boolean isAppOrigin(Uri uri) {
        if (uri == null) return false;
        Uri expected = Uri.parse(BuildConfig.APP_ORIGIN);
        int uriPort = uri.getPort() == -1 && "https".equals(uri.getScheme()) ? 443 : uri.getPort();
        int expPort = expected.getPort() == -1 && "https".equals(expected.getScheme()) ? 443 : expected.getPort();
        return "https".equals(uri.getScheme()) && uri.getUserInfo() == null
                && expected.getHost() != null && expected.getHost().equalsIgnoreCase(uri.getHost())
                && uriPort == expPort;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        Uri incoming = intent != null ? intent.getData() : null;
        if (incoming != null && isAppOrigin(incoming) && web != null) {
            web.loadUrl(incoming.buildUpon()
                    .appendQueryParameter("platform", "android")
                    .appendQueryParameter("appVersion", String.valueOf(BuildConfig.VERSION_CODE))
                    .build().toString());
        }
    }

    private WebResourceResponse localResponse(String path) {
        if (path.isEmpty() || path.equals("invite") || path.equals("verify")) path = "index.html";
        if (!WEB_FILES.contains(path)) return null;
        String mime = path.endsWith(".html") ? "text/html" : path.endsWith(".css") ? "text/css" :
                path.endsWith(".js") ? "application/javascript" : path.endsWith(".png") ? "image/png" :
                path.endsWith(".svg") ? "image/svg+xml" : path.endsWith(".woff2") ? "font/woff2" :
                path.endsWith(".webp") ? "image/webp" : "application/manifest+json";
        boolean immutableStatic = !path.endsWith(".html") && !path.equals("sw.js");
        try {
            HashMap<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", immutableStatic ? "public, max-age=31536000, immutable" : "no-cache");
            headers.put("X-Content-Type-Options", "nosniff");
            headers.put("Referrer-Policy", "strict-origin-when-cross-origin");
            headers.put("X-Frame-Options", "DENY");
            headers.put("Service-Worker-Allowed", "/");
            headers.put("Content-Security-Policy", "default-src 'self'; base-uri 'self'; object-src 'none'; form-action 'self'; script-src 'self' https://www.gstatic.com https://apis.google.com; connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com; frame-src 'self' https://slink-ad8be.firebaseapp.com https://accounts.google.com; img-src 'self' data: blob: https://lh3.googleusercontent.com https://www.gstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com");
            return new WebResourceResponse(mime, (mime.startsWith("image/") || mime.startsWith("font/")) ? null : "UTF-8", 200, "OK", headers,
                    getAssets().open("web/" + path));
        } catch (IOException error) { return null; }
    }

    private void openExternal(Uri uri) {
        if (!Arrays.asList("https", "mailto", "tel").contains(uri.getScheme())) return;
        try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
        catch (ActivityNotFoundException error) { Toast.makeText(this, "Chưa có ứng dụng để mở liên kết này.", Toast.LENGTH_SHORT).show(); }
    }

    private void answer(JavaScriptReplyProxy reply, String id, String status) {
        try { reply.postMessage(new JSONObject().put("id", id).put("status", status).toString()); }
        catch (Exception ignored) { /* The originating page may already have closed. */ }
    }

    private void handleMessage(JSONObject data, JavaScriptReplyProxy reply) throws Exception {
        String id = data.getString("id");
        if (data.toString().length() > 16000000) { answer(reply, id, "error"); return; }
        if (data.optString("type").equals("appUpdate")) {
            String action = data.optString("action");
            if (action.equals("check")) updater.check(true);
            if (action.equals("install")) { updater.install(); answer(reply, id, "opened"); return; }
            reply.postMessage(new JSONObject().put("id", id).put("update", updater.state()).toString());
        } else if (data.optString("type").equals("share")) {
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("text/plain");
            send.putExtra(Intent.EXTRA_SUBJECT, data.optString("title"));
            send.putExtra(Intent.EXTRA_TEXT, data.optString("text"));
            startActivity(Intent.createChooser(send, "Gửi biên nhận"));
            answer(reply, id, "opened");
        } else if (data.optString("type").equals("save")) {
            if (pendingSave != null) { answer(reply, id, "busy"); return; }
            pendingSave = data;
            saveReply = reply;
            Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            save.addCategory(Intent.CATEGORY_OPENABLE);
            save.setType(data.optString("mime", "text/plain").split(";")[0]);
            save.putExtra(Intent.EXTRA_TITLE, data.optString("name", "slink.txt").replaceAll("[\\\\/\\p{Cntrl}]", "-"));
            try { startActivityForResult(save, SAVE_FILE); }
            catch (ActivityNotFoundException error) { answer(reply, id, "error"); pendingSave = null; saveReply = null; }
        } else if (data.optString("type").equals("btPrinter")) {
            handleBtPrinterMessage(data, reply);
        } else if (data.optString("type").equals("printHtml")) {
            handlePrintHtmlMessage(data, reply);
        } else if (data.optString("type").equals("speak")) {
            handleSpeakMessage(data, reply);
        } else if (data.optString("type").equals("screenBrightness")) {
            handleScreenBrightnessMessage(data, reply);
        } else if (data.optString("type").equals("shareImage")) {
            handleShareImageMessage(data, reply);
        } else if (data.optString("type").equals("firebaseAuth")) {
            if (firebaseAuthBridge != null) firebaseAuthBridge.handleMessage(data, reply);
            else answer(reply, id, "error");
        } else if (data.optString("type").equals("speech") && "recognize".equals(data.optString("action"))) {
            handleSpeechRecognizeMessage(id, reply);
        } else answer(reply, id, "error");
    }

    private void handleSpeechRecognizeMessage(String id, JavaScriptReplyProxy reply) {
        if (speechReply != null) {
            answer(reply, id, "busy");
            return;
        }
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "vi-VN");
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "vi-VN");
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        intent.putExtra(RecognizerIntent.EXTRA_PROMPT, "Đọc đơn hàng (VD: Bán 2 mì Hảo Hảo cho cô Ba)");
        pendingSpeechReqId = id;
        speechReply = reply;
        try {
            startActivityForResult(intent, SPEECH_RECOGNIZE);
        } catch (ActivityNotFoundException error) {
            pendingSpeechReqId = null;
            speechReply = null;
            try {
                reply.postMessage(new JSONObject().put("id", id).put("status", "error")
                        .put("message", "Thiết bị chưa bật nhận dạng giọng nói Google. Bạn hãy gõ câu lệnh vào ô AI.").toString());
            } catch (Exception ignored) {}
        }
    }

    private void handleSpeakMessage(JSONObject data, JavaScriptReplyProxy reply) {
        final String id = data.optString("id");
        final String rawText = data.optString("text", "").trim();
        final boolean chime = data.optBoolean("chime", true);
        if (rawText.isEmpty() || rawText.length() > 400) {
            try { reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", "Nội dung đọc không hợp lệ.").toString()); }
            catch (Exception ignored) {}
            return;
        }
        runOnUiThread(() -> {
            if (chime) {
                try {
                    if (toneGenerator == null) {
                        toneGenerator = new ToneGenerator(AudioManager.STREAM_NOTIFICATION, 85);
                    }
                    toneGenerator.startTone(ToneGenerator.TONE_PROP_ACK, 180);
                } catch (Exception ignored) {}
            }
            try {
                if (tts == null) {
                    pendingSpeechText = rawText;
                    tts = new TextToSpeech(getApplicationContext(), status -> {
                        if (status == TextToSpeech.SUCCESS && tts != null) {
                            int langRes = tts.setLanguage(new Locale("vi", "VN"));
                            if (langRes != TextToSpeech.LANG_MISSING_DATA && langRes != TextToSpeech.LANG_NOT_SUPPORTED) {
                                ttsReady = true;
                                String toSpeak = pendingSpeechText;
                                pendingSpeechText = null;
                                if (toSpeak != null && !toSpeak.isEmpty()) {
                                    tts.speak(toSpeak, TextToSpeech.QUEUE_FLUSH, null, "slink_tts_" + System.currentTimeMillis());
                                }
                            } else {
                                ttsReady = false;
                            }
                        } else {
                            ttsReady = false;
                        }
                    });
                    reply.postMessage(new JSONObject().put("id", id).put("status", "ok").toString());
                    return;
                }
                if (ttsReady) {
                    int speakRes = tts.speak(rawText, TextToSpeech.QUEUE_FLUSH, null, "slink_tts_" + System.currentTimeMillis());
                    if (speakRes == TextToSpeech.ERROR) {
                        reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", "Không phát được giọng đọc.").toString());
                    } else {
                        reply.postMessage(new JSONObject().put("id", id).put("status", "ok").toString());
                    }
                } else {
                    pendingSpeechText = rawText;
                    reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", "Thiết bị chưa sẵn sàng giọng đọc tiếng Việt.").toString());
                }
            } catch (Exception error) {
                try { reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", "Không phát được giọng đọc.").toString()); }
                catch (Exception ignored) {}
            }
        });
    }

    private void handleScreenBrightnessMessage(JSONObject data, JavaScriptReplyProxy reply) {
        final String id = data.optString("id");
        final double rawLevel = data.optDouble("level", -1.0);
        final float level = (Double.isNaN(rawLevel) || rawLevel < 0.0)
                ? WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
                : (float) Math.max(0.0, Math.min(1.0, rawLevel));
        runOnUiThread(() -> {
            try {
                WindowManager.LayoutParams lp = getWindow().getAttributes();
                lp.screenBrightness = level;
                getWindow().setAttributes(lp);
                if (level >= 0.8f) {
                    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
                reply.postMessage(new JSONObject().put("id", id).put("status", "ok").put("level", level).toString());
            } catch (Exception error) {
                try { reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", "Không chỉnh được độ sáng.").toString()); }
                catch (Exception ignored) {}
            }
        });
    }

    private void handleShareImageMessage(JSONObject data, JavaScriptReplyProxy reply) {
        final String id = data.optString("id");
        final String dataUrl = data.optString("dataUrl", "");
        final String rawBase = new File(data.optString("filename", "slink-receipt.png")).getName()
                .replaceAll("[^A-Za-z0-9._-]", "-").replaceAll("\\.+", ".");
        final String trimmedName = rawBase.replaceAll("^[.-]+", "");
        final String cleanName = trimmedName.isEmpty()
                ? "slink-receipt.png"
                : (trimmedName.endsWith(".png") ? trimmedName : (trimmedName + ".png"));
        final String title = data.optString("title", "Biên nhận Slink");
        final String text = data.optString("text", "");
        int commaIdx = dataUrl.indexOf(',');
        String b64 = commaIdx >= 0 ? dataUrl.substring(commaIdx + 1) : dataUrl;
        if (b64.isEmpty() || b64.length() > 7000000) {
            try { reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", "Ảnh chia sẻ không hợp lệ.").toString()); }
            catch (Exception ignored) {}
            return;
        }
        btExecutor.execute(() -> {
            try {
                byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
                if (bytes == null || bytes.length < 8 || bytes.length > 5242880
                        || (bytes[0] & 0xFF) != 0x89 || bytes[1] != 0x50 || bytes[2] != 0x4E || bytes[3] != 0x47) {
                    runOnUiThread(() -> {
                        try { reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", "Định dạng ảnh PNG không hợp lệ.").toString()); }
                        catch (Exception ignored) {}
                    });
                    return;
                }
                File shareDir = new File(getCacheDir(), "shares");
                if (!shareDir.exists()) shareDir.mkdirs();
                File[] existing = shareDir.listFiles();
                if (existing != null && existing.length > 10) {
                    for (File old : existing) { try { old.delete(); } catch (Exception ignored) {} }
                }
                File outFile = new File(shareDir, cleanName);
                if (!outFile.getCanonicalPath().startsWith(shareDir.getCanonicalPath() + File.separator)) {
                    runOnUiThread(() -> {
                        try { reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", "Tên tệp chia sẻ không hợp lệ.").toString()); }
                        catch (Exception ignored) {}
                    });
                    return;
                }
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(bytes);
                    fos.flush();
                }
                Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".files", outFile);
                runOnUiThread(() -> {
                    try {
                        Intent send = new Intent(Intent.ACTION_SEND);
                        send.setType("image/png");
                        send.putExtra(Intent.EXTRA_STREAM, uri);
                        if (!title.isEmpty()) send.putExtra(Intent.EXTRA_SUBJECT, title);
                        if (!text.isEmpty()) send.putExtra(Intent.EXTRA_TEXT, text);
                        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        startActivity(Intent.createChooser(send, title.isEmpty() ? "Chia sẻ biên nhận" : title));
                        reply.postMessage(new JSONObject().put("id", id).put("status", "ok").toString());
                    } catch (Exception uiErr) {
                        try { reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", "Không chia sẻ được ảnh.").toString()); }
                        catch (Exception ignored) {}
                    }
                });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    try { reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", "Không chia sẻ được ảnh.").toString()); }
                    catch (Exception ignored) {}
                });
            }
        });
    }

    private void handlePrintHtmlMessage(JSONObject data, JavaScriptReplyProxy reply) {
        String id = data.optString("id");
        String rawJob = data.optString("jobName", "Slink").replaceAll("[\\r\\n\\p{Cntrl}]", " ").trim();
        final String jobName = rawJob.isEmpty() ? "Slink" : rawJob.substring(0, Math.min(rawJob.length(), 80));
        final String html = data.optString("html", "");
        if (html.isEmpty() || html.length() > 4000000) {
            try { reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", "Nội dung in không hợp lệ.").toString()); }
            catch (Exception ignored) {}
            return;
        }
        runOnUiThread(() -> {
            try {
                if (printWebView != null) {
                    printWebView.destroy();
                    printWebView = null;
                }
                WebView pw = new WebView(MainActivity.this);
                WebSettings ps = pw.getSettings();
                ps.setJavaScriptEnabled(false);
                ps.setAllowFileAccess(false);
                ps.setAllowContentAccess(false);
                ps.setAllowFileAccessFromFileURLs(false);
                ps.setAllowUniversalAccessFromFileURLs(false);
                ps.setGeolocationEnabled(false);
                ps.setDomStorageEnabled(false);
                ps.setBlockNetworkLoads(true);
                pw.setWebViewClient(new WebViewClient() {
                    @Override
                    public void onPageFinished(WebView view, String url) {
                        try {
                            PrintManager pm = (PrintManager) getSystemService(PRINT_SERVICE);
                            if (pm == null) {
                                reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", "Thiết bị không hỗ trợ dịch vụ in.").toString());
                                return;
                            }
                            PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(jobName);
                            pm.print(jobName, adapter, new PrintAttributes.Builder().build());
                            reply.postMessage(new JSONObject().put("id", id).put("status", "ok").toString());
                        } catch (Exception error) {
                            try { reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", "Không mở được hộp thoại in.").toString()); }
                            catch (Exception ignored) {}
                        }
                    }
                });
                printWebView = pw;
                pw.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
            } catch (Exception error) {
                try { reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", "Không khởi tạo được trình in.").toString()); }
                catch (Exception ignored) {}
            }
        });
    }

    private void handleBtPrinterMessage(JSONObject data, JavaScriptReplyProxy reply) {
        String id = data.optString("id");
        String action = data.optString("action");
        if ("state".equals(action)) {
            try { reply.postMessage(new JSONObject().put("id", id).put("status", "ok").put("printer", btPrinter.savedState()).toString()); }
            catch (Exception ignored) {}
            return;
        }
        if ("select".equals(action)) {
            try {
                btPrinter.saveDevice(data.optString("address"), data.optString("name"));
                reply.postMessage(new JSONObject().put("id", id).put("status", "ok").put("printer", btPrinter.savedState()).toString());
            } catch (IllegalArgumentException | IllegalStateException | SecurityException error) {
                try { reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", error.getMessage() != null ? error.getMessage() : "Không lưu được máy in.").toString()); }
                catch (Exception ignored) {}
            } catch (Exception error) {
                try { reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", "Không lưu được máy in.").toString()); }
                catch (Exception ignored) {}
            }
            return;
        }
        if (!btPrinter.hasConnectPermission() && android.os.Build.VERSION.SDK_INT >= 31) {
            if (pendingBtRequest != null) {
                try { reply.postMessage(new JSONObject().put("id", id).put("status", "error").put("message", "Đang chờ xác nhận quyền Bluetooth.").toString()); }
                catch (Exception ignored) {}
                return;
            }
            pendingBtRequest = data;
            btReply = reply;
            requestPermissions(new String[] { Manifest.permission.BLUETOOTH_CONNECT }, BLUETOOTH_PERMISSION);
            return;
        }
        executeBtPrinterAction(data, reply);
    }

    private void executeBtPrinterAction(JSONObject data, JavaScriptReplyProxy reply) {
        String id = data.optString("id");
        String action = data.optString("action");
        btExecutor.execute(() -> {
            JSONObject response = new JSONObject();
            try {
                response.put("id", id);
                if ("list".equals(action)) {
                    response.put("status", "ok");
                    response.put("devices", btPrinter.listPaired());
                    response.put("printer", btPrinter.savedState());
                } else if ("print".equals(action)) {
                    btPrinter.printBase64(data.optString("address"), data.optString("base64"));
                    response.put("status", "ok");
                } else {
                    response.put("status", "error");
                    response.put("message", "Thao tác máy in không hợp lệ.");
                }
            } catch (IllegalArgumentException | IllegalStateException | SecurityException error) {
                try {
                    response.put("status", "error");
                    response.put("message", error.getMessage() != null ? error.getMessage() : "Lỗi máy in Bluetooth.");
                } catch (Exception ignored) {}
            } catch (Exception error) {
                try {
                    response.put("status", "error");
                    response.put("message", "Lỗi kết nối máy in Bluetooth.");
                } catch (Exception ignored) {}
            }
            final String out = response.toString();
            runOnUiThread(() -> {
                try { reply.postMessage(out); } catch (Exception ignored) {}
            });
        });
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == PICK_FILE && fileCallback != null) {
            Uri[] selected = result == RESULT_OK ? WebChromeClient.FileChooserParams.parseResult(result, data) : null;
            if (result == RESULT_OK && selected == null && capturedPhoto != null) selected = new Uri[] { capturedPhoto };
            fileCallback.onReceiveValue(selected);
            fileCallback = null; capturedPhoto = null;
        }
        if (request == SAVE_FILE && pendingSave != null) {
            final JSONObject payload = pendingSave;
            final JavaScriptReplyProxy reply = saveReply;
            pendingSave = null; saveReply = null;
            final Uri target = data == null ? null : data.getData();
            if (result != RESULT_OK || target == null) { answer(reply, payload.optString("id"), "canceled"); return; }
            new Thread(() -> {
                String status = "saved";
                try (OutputStream stream = getContentResolver().openOutputStream(target, "wt")) {
                    if (stream == null) throw new IOException();
                    stream.write(payload.optString("content").getBytes(StandardCharsets.UTF_8));
                } catch (IOException | SecurityException error) { status = "error"; }
                final String outcome = status;
                runOnUiThread(() -> answer(reply, payload.optString("id"), outcome));
            }).start();
        }
        if (request == SPEECH_RECOGNIZE && speechReply != null) {
            final String id = pendingSpeechReqId == null ? "" : pendingSpeechReqId;
            final JavaScriptReplyProxy reply = speechReply;
            pendingSpeechReqId = null;
            speechReply = null;
            if (result == RESULT_OK && data != null) {
                java.util.ArrayList<String> matches = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
                String transcript = (matches != null && !matches.isEmpty() && matches.get(0) != null) ? matches.get(0).trim() : "";
                if (!transcript.isEmpty()) {
                    try {
                        reply.postMessage(new JSONObject().put("id", id).put("status", "ok").put("transcript", transcript).toString());
                    } catch (Exception ignored) {}
                    return;
                }
            }
            try {
                reply.postMessage(new JSONObject().put("id", id).put("status", "error")
                        .put("message", result == RESULT_CANCELED ? "Đã hủy nhận dạng giọng nói." : "Chưa nghe rõ giọng nói. Hãy thử lại.").toString());
            } catch (Exception ignored) {}
        }
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(request, permissions, grants);
        if (request == PHOTO_PERMISSION) launchFileChooser();
        if (request == CAMERA_PERMISSION && cameraRequest != null) {
            if (grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED) cameraRequest.grant(new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE });
            else cameraRequest.deny();
            cameraRequest = null;
        }
        if (request == BLUETOOTH_PERMISSION && pendingBtRequest != null) {
            JSONObject req = pendingBtRequest;
            JavaScriptReplyProxy rep = btReply;
            pendingBtRequest = null;
            btReply = null;
            if (grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED) {
                executeBtPrinterAction(req, rep);
            } else {
                try {
                    rep.postMessage(new JSONObject().put("id", req.optString("id")).put("status", "error").put("message", "Bạn đã từ chối quyền Bluetooth.").toString());
                } catch (Exception ignored) {}
            }
        }
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.SlinkHandleBack ? window.SlinkHandleBack() : false", result -> {
            if (!"true".equals(result)) moveTaskToBack(true);
        });
    }

    @Override
    protected void onPause() { super.onPause(); CookieManager.getInstance().flush(); web.onPause(); }
    @Override
    protected void onStop() { super.onStop(); CookieManager.getInstance().flush(); }
    @Override
    protected void onResume() { super.onResume(); if (web != null) web.onResume(); if (updater != null) updater.check(false); }

    private void sendUpdateState() {
        if (web != null && updater != null) web.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('slink-app-update',{detail:" + updater.state().toString() + "}))", null);
    }
    @Override
    protected void onDestroy() {
        btExecutor.shutdownNow();
        if (toneGenerator != null) {
            try { toneGenerator.release(); } catch (Exception ignored) {}
            toneGenerator = null;
        }
        if (firebaseAuthBridge != null) {
            firebaseAuthBridge.destroy();
            firebaseAuthBridge = null;
        }
        if (tts != null) {
            try { tts.stop(); tts.shutdown(); } catch (Exception ignored) {}
            tts = null;
        }
        if (printWebView != null) { printWebView.destroy(); printWebView = null; }
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        if (cameraRequest != null) cameraRequest.deny();
        web.destroy();
        super.onDestroy();
    }
}
