package io.github.jldfm.revela;

import android.Manifest;
import android.app.Activity;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.ImageDecoder;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Size;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * Revela on the phone: the same web app as the site, inside a WebView, plus what a web page cannot do:
 * read the whole gallery (MediaStore) with one permission and save the edited photo back to it.
 * Everything is served from inside the APK under a made-up address; the app has no internet permission.
 */
public class MainActivity extends Activity {
    static final String HOST = "appassets.androidplatform.net";
    static final Uri IMAGES = MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
    WebView web;
    Uri saveUri;
    OutputStream saveOut;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(0xff252525);
        getWindow().setNavigationBarColor(0xff252525);
        web = new WebView(this);
        web.setBackgroundColor(0xff2e2e2e);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.addJavascriptInterface(new Bridge(), "RevelaNative");
        web.setWebViewClient(new Client());
        setContentView(web);
        if (state != null) web.restoreState(state);
        else web.loadUrl("https://" + HOST + "/index.html");
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.evaluateJavascript("window.revelaResume && window.revelaResume()", null);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();   // one screen back inside the app
        else super.onBackPressed();
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        web.evaluateJavascript("window.revelaPermission && window.revelaPermission()", null);
    }

    boolean granted(String p) {
        return checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED;
    }

    boolean canRead() {
        if (Build.VERSION.SDK_INT >= 34 && granted("android.permission.READ_MEDIA_VISUAL_USER_SELECTED")) return true;
        return granted(Build.VERSION.SDK_INT >= 33 ? Manifest.permission.READ_MEDIA_IMAGES : Manifest.permission.READ_EXTERNAL_STORAGE);
    }

    class Bridge {
        @JavascriptInterface
        public boolean hasPermission() { return canRead(); }

        /** "all" when every photo is readable, "some" when the user allowed only selected photos, "none". */
        @JavascriptInterface
        public String access() {
            if (granted(Build.VERSION.SDK_INT >= 33 ? Manifest.permission.READ_MEDIA_IMAGES : Manifest.permission.READ_EXTERNAL_STORAGE)) return "all";
            return canRead() ? "some" : "none";
        }

        @JavascriptInterface
        public void requestPermission() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= 34)
                    requestPermissions(new String[]{Manifest.permission.READ_MEDIA_IMAGES, "android.permission.READ_MEDIA_VISUAL_USER_SELECTED"}, 1);
                else if (Build.VERSION.SDK_INT >= 33)
                    requestPermissions(new String[]{Manifest.permission.READ_MEDIA_IMAGES}, 1);
                else
                    requestPermissions(new String[]{Manifest.permission.READ_EXTERNAL_STORAGE}, 1);
            });
        }

        @JavascriptInterface
        public String version() {
            try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; }
            catch (Exception e) { return "?"; }
        }

        // Saving: the JPEG comes from the page in pieces (base64) and goes to Pictures/Revela in the gallery.
        @JavascriptInterface
        public synchronized boolean saveBegin(String name) {
            try {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Images.Media.DISPLAY_NAME, name);
                v.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                v.put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Revela");
                v.put(MediaStore.Images.Media.IS_PENDING, 1);
                saveUri = getContentResolver().insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), v);
                saveOut = getContentResolver().openOutputStream(saveUri);
                return saveOut != null;
            } catch (Exception e) { saveAbort(); return false; }
        }

        @JavascriptInterface
        public synchronized boolean saveChunk(String b64) {
            try { saveOut.write(Base64.decode(b64, Base64.DEFAULT)); return true; }
            catch (Exception e) { saveAbort(); return false; }
        }

        @JavascriptInterface
        public synchronized boolean saveEnd() {
            try {
                saveOut.close(); saveOut = null;
                ContentValues v = new ContentValues();
                v.put(MediaStore.Images.Media.IS_PENDING, 0);
                getContentResolver().update(saveUri, v, null, null);
                saveUri = null;
                return true;
            } catch (Exception e) { saveAbort(); return false; }
        }

        void saveAbort() {
            try { if (saveOut != null) saveOut.close(); } catch (Exception ignored) { }
            try { if (saveUri != null) getContentResolver().delete(saveUri, null, null); } catch (Exception ignored) { }
            saveOut = null; saveUri = null;
        }
    }

    class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            return !HOST.equals(r.getUrl().getHost());   // nothing outside the app opens here
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            try {
                if (!HOST.equals(u.getHost())) return notFound();
                String path = u.getPath() == null ? "/" : u.getPath();
                if (path.equals("/_media/list")) return bytes("application/json", list().getBytes("UTF-8"));
                if (path.startsWith("/_media/thumb/")) return thumb(Long.parseLong(path.substring(14)));
                if (path.startsWith("/_media/full/")) return full(Long.parseLong(path.substring(13)));
                String name = path.equals("/") ? "index.html" : path.substring(1);
                return new WebResourceResponse(mime(name), name.endsWith(".png") ? null : "utf-8", getAssets().open(name));
            } catch (Exception e) {
                return notFound();
            }
        }
    }

    static String mime(String n) {
        if (n.endsWith(".html")) return "text/html";
        if (n.endsWith(".js")) return "text/javascript";
        if (n.endsWith(".css")) return "text/css";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".webmanifest")) return "application/manifest+json";
        return "application/octet-stream";
    }

    static WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<>(), new ByteArrayInputStream(new byte[0]));
    }

    static WebResourceResponse bytes(String mime, byte[] b) {
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store");
        return new WebResourceResponse(mime, null, 200, "OK", h, new ByteArrayInputStream(b));
    }

    /** Every image the gallery knows: id, name, date (ms) and album (folder) name. Only the index is read, no file. */
    String list() throws Exception {
        JSONArray out = new JSONArray();
        if (!canRead()) return out.toString();
        String[] cols = {MediaStore.Images.Media._ID, MediaStore.Images.Media.DISPLAY_NAME, MediaStore.Images.Media.DATE_TAKEN,
                MediaStore.Images.Media.DATE_MODIFIED, MediaStore.Images.Media.BUCKET_DISPLAY_NAME};
        try (Cursor c = getContentResolver().query(IMAGES, cols, null, null, MediaStore.Images.Media.DATE_MODIFIED + " DESC")) {
            if (c == null) return out.toString();
            while (c.moveToNext()) {
                long taken = c.isNull(2) ? 0 : c.getLong(2);
                JSONObject o = new JSONObject();
                o.put("id", c.getLong(0));
                o.put("name", c.isNull(1) ? "foto" : c.getString(1));
                o.put("time", taken > 0 ? taken : c.getLong(3) * 1000L);
                o.put("album", c.isNull(4) ? "" : c.getString(4));
                out.put(o);
            }
        }
        return out.toString();
    }

    WebResourceResponse thumb(long id) throws Exception {
        Bitmap b = getContentResolver().loadThumbnail(ContentUris.withAppendedId(IMAGES, id), new Size(360, 360), null);
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        b.compress(Bitmap.CompressFormat.JPEG, 80, o);
        b.recycle();
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "max-age=86400");
        return new WebResourceResponse("image/jpeg", null, 200, "OK", h, new ByteArrayInputStream(o.toByteArray()));
    }

    /** The original file as it is; formats the WebView cannot read (HEIC…) are converted to JPEG on the way. */
    WebResourceResponse full(long id) throws Exception {
        Uri u = ContentUris.withAppendedId(IMAGES, id);
        String type = getContentResolver().getType(u);
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store");
        if ("image/jpeg".equals(type) || "image/png".equals(type) || "image/webp".equals(type)) {
            InputStream in = getContentResolver().openInputStream(u);
            return new WebResourceResponse(type, null, 200, "OK", h, in);
        }
        Bitmap b = ImageDecoder.decodeBitmap(ImageDecoder.createSource(getContentResolver(), u),
                (d, info, src) -> d.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE));
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        b.compress(Bitmap.CompressFormat.JPEG, 95, o);
        b.recycle();
        return new WebResourceResponse("image/jpeg", null, 200, "OK", h, new ByteArrayInputStream(o.toByteArray()));
    }
}
