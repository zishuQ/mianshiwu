package io.github.zishuq.mianshiwu;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Toast;

import androidx.core.content.FileProvider;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import java.io.File;
import java.io.IOException;
import java.net.URI;
import java.util.Arrays;
import java.util.Collections;
import java.util.Locale;

public final class MainActivity extends Activity {
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String PRACTICE = ORIGIN + "/assets/mobile-practice.html";
    private static final int MICROPHONE = 11;
    private static final int PICK_FILE = 12;
    private WebView practice;
    private PermissionRequest pendingMic;
    private ValueCallback<Uri[]> pendingFile;
    private Uri pendingPhoto;
    private File photoFile;
    private TextToSpeech speech;
    private boolean speechReady;
    private String lastUtterance;
    private long voiceRequest;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setBackgroundColor(Color.rgb(246, 244, 238));
        column.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        Button pair = new Button(this);
        pair.setText("连接电脑 · 局域网配对");
        pair.setOnClickListener(view -> showPairingDialog());
        column.addView(pair);
        practice = new WebView(this);
        column.addView(practice, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(column);

        WebSettings settings = practice.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        practice.setSaveEnabled(false);
        practice.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        WebViewAssetLoader assets = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this)).build();
        practice.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assets.shouldInterceptRequest(request.getUrl());
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !PRACTICE.equals(request.getUrl().toString());
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (PRACTICE.equals(url) && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                    view.evaluateJavascript(
                        "if (!window.speechSynthesis) {" +
                        "Object.defineProperty(window,'speechSynthesis',{value:{" +
                        "speak:u=>AndroidSpeech.postMessage(u.text),cancel:()=>AndroidSpeech.postMessage('')," +
                        "get speaking(){return !!window.nativeSpeaking}}});" +
                        "if(!window.SpeechSynthesisUtterance) window.SpeechSynthesisUtterance=class{constructor(text){this.text=text}};" +
                        "}", null);
                }
            }
        });
        practice.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) {
                if (!ORIGIN.equals(request.getOrigin().toString().replaceFirst("/$", "")) ||
                        !PRACTICE.equals(practice.getUrl()) ||
                        !Arrays.asList(request.getResources()).contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) {
                    request.deny();
                    return;
                }
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                } else if (pendingMic == null) {
                    pendingMic = request;
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MICROPHONE);
                } else {
                    request.deny();
                }
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingMic == request) pendingMic = null;
            }
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (!PRACTICE.equals(view.getUrl()) || pendingFile != null) {
                    callback.onReceiveValue(null);
                    return true;
                }
                pendingFile = callback;
                try {
                    if (params.isCaptureEnabled() && Arrays.stream(params.getAcceptTypes()).anyMatch(s -> s.startsWith("image/"))) {
                        takePhoto();
                    } else {
                        Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                        pick.addCategory(Intent.CATEGORY_OPENABLE);
                        String mime = Arrays.stream(params.getAcceptTypes()).anyMatch(s -> s.startsWith("audio/"))
                                ? "audio/*" : "image/*";
                        pick.setType(mime);
                        startActivityForResult(pick, PICK_FILE);
                    }
                } catch (ActivityNotFoundException | IOException e) {
                    cancelFile();
                    message("无法打开相机或文件选择器，请从相册或录音文件中选择");
                }
                return true;
            }
        });

        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(practice, "AndroidSpeech", Collections.singleton(ORIGIN),
                    (view, msg, source, mainFrame, proxy) -> {
                if (!mainFrame || !PRACTICE.equals(view.getUrl())) return;
                String text = msg.getData();
                if (text == null || text.isEmpty()) {
                    stopSpeech();
                } else if (speechReady) {
                    speakAnswer(text);

                } else {
                    message("设备尚未提供可用的语音引擎");
                }
            });
            speech = new TextToSpeech(this, status -> {
                speechReady = status == TextToSpeech.SUCCESS;
                if (speechReady && speech != null) {
                    speech.setLanguage(Locale.SIMPLIFIED_CHINESE);
                    speech.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override public void onStart(String id) {}
                        @Override public void onDone(String id) { finishSpeech(id); }
                        @Override public void onError(String id) { finishSpeech(id); }
                    });
                }
            });
        }
        practice.loadUrl(PRACTICE);
    }

    private void setSpeaking(boolean speaking) {
        if (!isDestroyed() && PRACTICE.equals(practice.getUrl())) {
            practice.evaluateJavascript("window.nativeSpeaking=" + speaking, null);
        }
    }

    private void finishSpeech(String id) {
        runOnUiThread(() -> {
            if (id.equals(lastUtterance)) {
                lastUtterance = null;
                setSpeaking(false);
            }
        });
    }

    private void stopSpeech() {
        lastUtterance = null;
        if (speech != null) speech.stop();
        setSpeaking(false);
    }

    private void speakAnswer(String text) {
        String prefix = "answer-" + (++voiceRequest) + "-";
        int limit = TextToSpeech.getMaxSpeechInputLength();
        setSpeaking(true);
        for (int offset = 0; offset < text.length();) {
            int end = Math.min(text.length(), offset + limit);
            if (end < text.length() && Character.isHighSurrogate(text.charAt(end - 1))) end--;
            lastUtterance = prefix + end;
            int result = speech.speak(text.substring(offset, end), offset == 0 ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD,
                    null, lastUtterance);
            if (result == TextToSpeech.ERROR) { stopSpeech(); message("无法朗读，请检查设备语音引擎"); return; }
            offset = end;
        }
    }

    private void takePhoto() throws IOException {
        File folder = new File(getCacheDir(), "practice-camera");
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("camera cache");
        if (photoFile != null) photoFile.delete();
        photoFile = File.createTempFile("question-", ".jpg", folder);
        pendingPhoto = FileProvider.getUriForFile(this, getPackageName() + ".camera", photoFile);
        Intent capture = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
        capture.putExtra(MediaStore.EXTRA_OUTPUT, pendingPhoto);
        capture.setClipData(ClipData.newRawUri("question", pendingPhoto));
        capture.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        startActivityForResult(capture, PICK_FILE);
    }

    private void cancelFile() {
        if (pendingPhoto != null) {
            revokeUriPermission(pendingPhoto, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            pendingPhoto = null;
        }
        ValueCallback<Uri[]> callback = pendingFile;
        pendingFile = null;
        if (callback != null) callback.onReceiveValue(null);
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != PICK_FILE || pendingFile == null) return;
        if (result != RESULT_OK) { cancelFile(); return; }
        Uri chosen = pendingPhoto != null ? pendingPhoto : data == null ? null : data.getData();
        if (pendingPhoto != null) {
            revokeUriPermission(pendingPhoto, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } else if (chosen != null && (!"content".equals(chosen.getScheme()) ||
                (getPackageName() + ".camera").equals(chosen.getAuthority()))) {
            chosen = null;
        }
        pendingPhoto = null;
        ValueCallback<Uri[]> callback = pendingFile;
        pendingFile = null;
        callback.onReceiveValue(chosen == null ? null : new Uri[]{chosen});
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == MICROPHONE && pendingMic != null) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED && PRACTICE.equals(practice.getUrl())) {
                pendingMic.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            } else pendingMic.deny();
            pendingMic = null;
        }
    }

    private void showPairingDialog() {
        EditText field = new EditText(this);
        field.setSingleLine();
        field.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        field.setImeOptions(EditorInfo.IME_ACTION_GO);
        field.setHint("http://192.168.1.10:端口");
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("连接电脑")
                .setMessage("两端连同一 Wi-Fi，在电脑「双端设备」开启共享，输入电脑显示的配对地址。配对码在浏览器中输入。")
                .setView(field).setPositiveButton("打开配对页", null).setNegativeButton("取消", null).create();
        dialog.setOnShowListener(ignored -> {
            Button open = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
            open.setOnClickListener(view -> {
                try {
                    URI address = PairAddress.parse(field.getText().toString());
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(address.toASCIIString())).addCategory(Intent.CATEGORY_BROWSABLE));
                    dialog.dismiss();
                } catch (IllegalArgumentException e) {
                    field.setError("请输入电脑上显示的局域网 IPv4 地址及端口");
                } catch (ActivityNotFoundException e) {
                    field.setError("未找到能打开配对页面的浏览器");
                }
            });
            field.setOnEditorActionListener((view, action, event) -> {
                if (action != EditorInfo.IME_ACTION_GO) return false;
                open.performClick();
                return true;
            });
        });
        dialog.show();
    }

    private void message(String text) { Toast.makeText(this, text, Toast.LENGTH_LONG).show(); }

    @Override protected void onPause() {
        practice.evaluateJavascript("if(typeof stopMic==='function') stopMic()", null);
        practice.onPause();
        stopSpeech();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        if (practice != null) practice.onResume();
    }

    @Override protected void onDestroy() {
        if (pendingMic != null) { pendingMic.deny(); pendingMic = null; }
        cancelFile();
        if (photoFile != null) photoFile.delete();
        if (speech != null) { speech.stop(); speech.shutdown(); }
        practice.destroy();
        super.onDestroy();
    }
}
