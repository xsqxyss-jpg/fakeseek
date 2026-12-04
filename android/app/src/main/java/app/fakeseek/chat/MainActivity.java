package app.fakeseek.chat;

import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

/**
 * 沉浸式布局 + 原生返回交给网页：
 * 1. 系统栏透明、不单独染色，页面背景自己延伸上去（这就是「不染色但不重合」）；
 * 2. 系统栏高度注入成 CSS 变量 --safe-top / --safe-bottom，各区域自行让开（聊天页顶栏吃满，侧栏从状态栏下方开始，自然一高一低）；
 * 3. 系统返回键与边缘滑动手势统一交给网页的 __fakeseekGoBack()，网页处理不了才退出应用。
 */
public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // 应用内更新桥：网页经 window.__fakeseekUpdate.checkVersion/download 调用，
        // 结果走 window.__fakeseekUpdater 回调。代理只暴露两个方法，不暴露整个桥。
        // （webView 定义在本方法后面 insets 段，此处直接声明供两段共用）
        final WebView webView = getBridge().getWebView();
        UpdateBridge updateBridge = new UpdateBridge(this, webView);
        webView.addJavascriptInterface(new UpdateProxy(updateBridge), "__fakeseekUpdate");

        // 产物落盘桥：网页里 blob: 下载在 WebView 里静默失败（导出备份点了没反应），
        // 改为网页把字节推给原生，原生写系统「下载」目录。只暴露 begin/write/finish/abort。
        SaveBridge saveBridge = new SaveBridge(this, webView);
        webView.addJavascriptInterface(new SaveProxy(saveBridge), "__fakeseekSave");

        // 全屏沉浸：内容可以画到系统栏下面
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);

        boolean night = (getResources().getConfiguration().uiMode
                & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                == android.content.res.Configuration.UI_MODE_NIGHT_YES;
        WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        controller.setAppearanceLightStatusBars(!night);
        controller.setAppearanceLightNavigationBars(!night);

        // 把系统栏与键盘高度注入网页：WebView 里 env(safe-area-inset-*) 恒为 0，必须由原生给。
        // --safe-bottom 只算导航条；键盘高度单独给 --ime-height，配合 adjustResize 让视口自己缩。
        final View decor = getWindow().getDecorView();
        ViewCompat.setOnApplyWindowInsetsListener(decor, (view, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars());
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            float density = getResources().getDisplayMetrics().density;
            // --safe-bottom 保持「底部导航条高度」不变（这是已经在真机上验证过的布局）。
            // 键盘高度单独作为 --ime-height 注入，由 viewport.ts 判断视口有没有真的缩小：
            // 缩小了说明键盘已被让开，不再补；没缩小（部分机型 WebView 不跟着缩）才补差额。
            final String js = String.format(
                    "document.documentElement.style.setProperty('--safe-top','%dpx');"
                            + "document.documentElement.style.setProperty('--safe-bottom','%dpx');"
                            + "document.documentElement.style.setProperty('--ime-height','%dpx');"
                            + "document.documentElement.style.setProperty('--nav-bottom','%dpx');",
                    Math.round(bars.top / density),
                    Math.round(bars.bottom / density),
                    Math.round(ime.bottom / density),
                    Math.round(bars.bottom / density));
            // 鸿蒙/Android 15+ edge-to-edge：键盘弹出时 WebView 不缩放也不派发 resize，
            // 网页侧无从得知 ime 高度变化。注入 CSS 变量后顺手派发一次 window resize，
            // 双保险触发网页的视口重算（网页侧另有 MutationObserver 监听变量注入）。
            webView.post(() -> {
                webView.evaluateJavascript(js, null);
                webView.evaluateJavascript(
                        "window.dispatchEvent(new Event('resize'))", null);
            });
            return insets;
        });

        // 系统返回键 / 边缘滑动返回：先问网页
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                webView.evaluateJavascript(
                        "(window.__fakeseekGoBack && window.__fakeseekGoBack()) ? '1' : '0'",
                        value -> {
                            if (!"\"1\"".equals(value)) {
                                setEnabled(false);
                                getOnBackPressedDispatcher().onBackPressed();
                                setEnabled(true);
                            }
                        });
            }
        });
    }

    /** 网页可调用的最小代理：只暴露 version.json 检查与 APK 下载安装两个入口 */
    private static class UpdateProxy {
        private final UpdateBridge bridge;

        UpdateProxy(UpdateBridge bridge) {
            this.bridge = bridge;
        }

        @android.webkit.JavascriptInterface
        public void checkVersion(final String url) {
            bridge.fetchVersionJson(url);
        }

        @android.webkit.JavascriptInterface
        public void download(final String url, final String title) {
            bridge.startDownload(url, title);
        }
    }

    /** 网页可调用的最小代理：把生成的 ZIP / 图片分块写进系统「下载」目录 */
    private static class SaveProxy {
        private final SaveBridge bridge;

        SaveProxy(SaveBridge bridge) {
            this.bridge = bridge;
        }

        @android.webkit.JavascriptInterface
        public String begin(final String fileName, final String mime) {
            return bridge.begin(fileName, mime);
        }

        @android.webkit.JavascriptInterface
        public boolean write(final String token, final String base64) {
            return bridge.write(token, base64);
        }

        @android.webkit.JavascriptInterface
        public String finish(final String token) {
            return bridge.finish(token);
        }

        @android.webkit.JavascriptInterface
        public void abort(final String token) {
            bridge.abort(token);
        }
    }
}
