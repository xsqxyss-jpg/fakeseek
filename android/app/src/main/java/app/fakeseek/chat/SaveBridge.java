package app.fakeseek.chat;

import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.WebView;

import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * 网页产物落盘桥：把网页里生成的 ZIP / 图片存进系统「下载」目录。
 *
 * 为什么要原生做：WebView 里 <a download href="blob:..."> 这种写法不会触发任何下载
 * （WebView 需要 setDownloadListener，而对 blob: URL 它本身也取不到字节），
 * 用户点「导出备份」就是完全没反应、也不报错。这里改成网页把字节分块推给原生，
 * 原生用 MediaStore 直接写「下载」目录，全程不需要存储权限（Android 10+ 分区存储）。
 *
 * 用法（网页侧）：
 *   __fakeseekSave.begin(fileName, mime)   -> 返回 token（空串=失败）
 *   __fakeseekSave.write(token, base64)    -> true=成功
 *   __fakeseekSave.finish(token)           -> 返回保存后的 uri（空串=失败）
 *   __fakeseekSave.abort(token)
 */
public class SaveBridge {

    private final MainActivity activity;
    private final WebView webView;
    /** token -> 正在写入的任务 */
    private final Map<String, Job> jobs = new HashMap<>();
    private int counter = 0;

    SaveBridge(MainActivity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
    }

    private static class Job {
        Uri uri;
        OutputStream stream;
        long bytes;
    }

    /** 把文件名里的路径分隔符等非法字符替掉，避免 MediaStore 拒绝 */
    private static String sanitize(final String name) {
        String cleaned = name == null ? "" : name.trim();
        cleaned = cleaned.replace('/', '_').replace('\\', '_').replace(':', '_');
        if (cleaned.isEmpty()) {
            cleaned = "fakeseek-export";
        }
        return cleaned;
    }

    private Uri insertIntoDownloads(final String fileName, final String mime) {
        ContentValues values = new ContentValues();
        values.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
        values.put(MediaStore.Downloads.MIME_TYPE, mime);
        values.put(MediaStore.Downloads.IS_PENDING, 1);
        return activity.getContentResolver()
                .insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
    }

    /** 开始一次保存；返回 token，失败返回空串 */
    String begin(final String fileName, final String mime) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            // Android 9 及以下没有分区存储，MediaStore.Downloads 不可写：退到应用私有目录
            return beginLegacy(fileName, mime);
        }
        try {
            final String name = sanitize(fileName);
            final String type = (mime == null || mime.trim().isEmpty())
                    ? "application/octet-stream" : mime;
            Uri uri = insertIntoDownloads(name, type);
            if (uri == null) {
                return "";
            }
            OutputStream stream = activity.getContentResolver().openOutputStream(uri);
            if (stream == null) {
                activity.getContentResolver().delete(uri, null, null);
                return "";
            }
            Job job = new Job();
            job.uri = uri;
            job.stream = stream;
            return register(job);
        } catch (Exception e) {
            return "";
        }
    }

    private String beginLegacy(final String fileName, final String mime) {
        try {
            java.io.File dir = new java.io.File(
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                    "");
            if (!dir.exists() && !dir.mkdirs()) {
                return "";
            }
            java.io.File out = new java.io.File(dir, sanitize(fileName));
            Job job = new Job();
            job.uri = Uri.fromFile(out);
            job.stream = new java.io.FileOutputStream(out, false);
            return register(job);
        } catch (Exception e) {
            return "";
        }
    }

    private String register(final Job job) {
        String token;
        synchronized (jobs) {
            counter += 1;
            token = "s" + counter;
            jobs.put(token, job);
        }
        return token;
    }

    /** 追加一块（base64）；返回 false 表示这一块没写进去 */
    boolean write(final String token, final String base64) {
        Job job;
        synchronized (jobs) {
            job = jobs.get(token);
        }
        if (job == null || base64 == null || base64.isEmpty()) {
            return false;
        }
        try {
            byte[] chunk = Base64.decode(base64, Base64.DEFAULT);
            job.stream.write(chunk);
            job.bytes += chunk.length;
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** 收尾：关闭流并解除 pending，返回可展示的路径；失败返回空串 */
    String finish(final String token) {
        Job job;
        synchronized (jobs) {
            job = jobs.remove(token);
        }
        if (job == null) {
            return "";
        }
        try {
            job.stream.flush();
            job.stream.close();
        } catch (Exception ignored) {
            // 关闭失败仍尝试解除 pending
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                ContentValues done = new ContentValues();
                done.put(MediaStore.Downloads.IS_PENDING, 0);
                activity.getContentResolver().update(job.uri, done, null, null);
            } catch (Exception e) {
                return "";
            }
        }
        String shown = job.uri.toString();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            shown = job.uri.getPath() == null ? shown : job.uri.getPath();
        }
        return shown;
    }

    /** 中途放弃：删掉半截文件 */
    void abort(final String token) {
        Job job;
        synchronized (jobs) {
            job = jobs.remove(token);
        }
        if (job == null) {
            return;
        }
        try {
            job.stream.close();
        } catch (Exception ignored) {
            // 忽略
        }
        try {
            activity.getContentResolver().delete(job.uri, null, null);
        } catch (Exception ignored) {
            // 忽略
        }
    }
}
