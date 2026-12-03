package app.fakeseek.chat;

import android.content.Intent;
import android.net.Uri;
import android.webkit.WebView;

import java.io.File;

/**
 * 应用内更新桥：fetchVersionJson 原生 GET version.json（绕开 WebView CORS）；
 * startDownload 应用内 HttpURLConnection 直下 APK（进度实时回调，断线重试 3 次），
 * 完成后 FileProvider 拉起系统安装器。全程不跳系统下载器。
 */
public class UpdateBridge {

    private final MainActivity activity;
    private final WebView webView;
    /** 应用内下载进行中标志 */
    private volatile boolean downloading = false;

    UpdateBridge(MainActivity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
    }

    /** 网页注入回调：window.__fakeseekUpdater({event:...,...}) */
    private void notify(String event, String detail) {
        String safe = detail == null ? "" : detail
                .replace("\\", "\\\\")
                .replace("'", "\\'")
                .replace("\n", "\\n")
                .replace("\r", "");
        final String js = "window.__fakeseekUpdater && window.__fakeseekUpdater({ event: '" + event
                + "', detail: '" + safe + "' })";
        webView.post(() -> webView.evaluateJavascript(js, null));
    }

    /** 原生 GET version.json：WebView 直接 fetch gitee 会有 CORS 限制，由原生代发 */
    void fetchVersionJson(final String url) {
        new Thread(() -> {
            String body = "";
            int code = 0;
            try {
                javax.net.ssl.HttpsURLConnection conn =
                        (javax.net.ssl.HttpsURLConnection) new java.net.URL(url).openConnection();
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(15000);
                conn.setRequestProperty("User-Agent", "fakeseek-updater");
                code = conn.getResponseCode();
                if (code == 200) {
                    java.io.BufferedReader reader = new java.io.BufferedReader(
                            new java.io.InputStreamReader(conn.getInputStream(), "UTF-8"));
                    StringBuilder sb = new StringBuilder();
                    String line;
                    while ((line = reader.readLine()) != null) {
                        sb.append(line);
                    }
                    reader.close();
                    body = sb.toString();
                }
                conn.disconnect();
            } catch (Exception e) {
                body = "";
                code = 0;
            }
            final String payload = body;
            final int status = code;
            webView.post(() -> {
                String escaped = payload.replace("\\", "\\\\")
                        .replace("'", "\\'")
                        .replace("\n", "\\n")
                        .replace("\r", "");
                final String js = "window.__fakeseekUpdater && window.__fakeseekUpdater({ event: 'version', status: "
                        + status + ", body: '" + escaped + "' })";
                webView.evaluateJavascript(js, null);
            });
        }).start();
    }

    /** 解析前端下发的下载地址：JSON 数组（多源，按顺序尝试）或单个 URL */
    private java.util.List<String> parseSources(final String raw) {
        java.util.List<String> list = new java.util.ArrayList<>();
        if (raw == null) {
            return list;
        }
        final String text = raw.trim();
        if (text.startsWith("[")) {
            try {
                org.json.JSONArray array = new org.json.JSONArray(text);
                for (int i = 0; i < array.length(); i++) {
                    String item = array.optString(i, "").trim();
                    if (item.startsWith("https://") && !list.contains(item)) {
                        list.add(item);
                    }
                }
                return list;
            } catch (Exception ignored) {
                // 解析失败按单 URL 处理
            }
        }
        if (text.startsWith("https://")) {
            list.add(text);
        }
        return list;
    }

    /** 线路名：用于失败原因里区分是哪个源挂了 */
    private static String sourceLabel(final String url) {
        try {
            return new java.net.URL(url).getHost();
        } catch (Exception e) {
            return "source";
        }
    }

    /** 单个源下载一次；have>0 时用 Range 续传。返回 true = 文件已完整落盘 */
    private boolean downloadOnce(final String url, final File outFile, final long have)
            throws Exception {
        javax.net.ssl.HttpsURLConnection conn =
                (javax.net.ssl.HttpsURLConnection) new java.net.URL(url).openConnection();
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(30000);
        conn.setInstanceFollowRedirects(true);
        conn.setRequestProperty("User-Agent", "fakeseek-updater");
        if (have > 0) {
            conn.setRequestProperty("Range", "bytes=" + have + "-");
        }
        int code = conn.getResponseCode();
        final boolean resumed = have > 0 && code == 206;
        if (code != 200 && code != 206) {
            conn.disconnect();
            throw new java.io.IOException("http-" + code);
        }
        final long start = resumed ? have : 0;
        long total = conn.getContentLength() + start;
        java.io.InputStream in = conn.getInputStream();
        java.io.FileOutputStream out = new java.io.FileOutputStream(outFile, resumed);
        try {
            byte[] buf = new byte[64 * 1024];
            long got = start;
            int lastPct = -1;
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
                got += n;
                if (total > 0) {
                    int pct = (int) (got * 100 / total);
                    if (pct > 100) {
                        pct = 100;
                    }
                    if (pct != lastPct) {
                        lastPct = pct;
                        notify("downloading", String.valueOf(pct));
                    }
                }
            }
            if (total > 0 && got != total) {
                throw new java.io.IOException("truncated-" + got + "/" + total);
            }
            if (got <= 0) {
                throw new java.io.IOException("empty");
            }
            return true;
        } finally {
            try {
                out.close();
            } catch (Exception ignored) {
                // 关闭失败不影响结果判断
            }
            try {
                in.close();
            } catch (Exception ignored) {
                // 同上
            }
            conn.disconnect();
        }
    }

    /** 应用内下载 APK（不跳系统下载器）：多源依次尝试 + 同源 Range 续传，
     *  实时回调 downloading/{percent}，全部失败时把每个源的失败原因回传给界面 */
    void startDownload(final String urls, final String title) {
        if (downloading) {
            notify("downloading", "busy");
            return;
        }
        final java.util.List<String> sources = parseSources(urls);
        if (sources.isEmpty()) {
            notify("failed", "no-url");
            return;
        }
        new Thread(() -> {
            downloading = true;
            File outFile = new File(activity.getExternalFilesDir(null), "Download/update/fakeseek-update.apk");
            outFile.getParentFile().mkdirs();
            boolean ok = false;
            StringBuilder errors = new StringBuilder();
            notify("downloading", "0");
            for (int s = 0; s < sources.size() && !ok; s++) {
                final String url = sources.get(s);
                final String label = sourceLabel(url);
                // 换源 = 换文件内容来源，清掉上一个源的残留，避免拼出坏包
                if (s > 0 && outFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    outFile.delete();
                }
                String lastError = "";
                // 同一源最多两轮：第一轮整下，第二轮 Range 续传接上
                for (int attempt = 1; attempt <= 2 && !ok; attempt++) {
                    long have = outFile.exists() ? outFile.length() : 0;
                    try {
                        ok = downloadOnce(url, outFile, have);
                    } catch (Exception e) {
                        lastError = e.getClass().getSimpleName() + ":"
                                + (e.getMessage() == null ? "" : e.getMessage());
                    }
                }
                if (!ok) {
                    errors.append(label).append('=').append(lastError).append("; ");
                }
            }
            downloading = false;
            final boolean done = ok;
            final String detail = done ? outFile.getAbsolutePath() : errors.toString().trim();
            webView.post(() -> {
                if (done) {
                    installApk(outFile);
                } else {
                    notify("failed", detail);
                }
            });
        }).start();
    }

    /** 应用内下载完成后：FileProvider 授权拉起系统安装器 */
    private void installApk(File apk) {
        try {
            Uri uri = androidx.core.content.FileProvider.getUriForFile(
                    activity, activity.getPackageName() + ".fileprovider", apk);
            Intent install = new Intent(Intent.ACTION_INSTALL_PACKAGE);
            install.setData(uri);
            install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            install.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(install);
            notify("done", "install-started");
        } catch (Exception e) {
            notify("failed", String.valueOf(e.getMessage()));
        }
    }
}
