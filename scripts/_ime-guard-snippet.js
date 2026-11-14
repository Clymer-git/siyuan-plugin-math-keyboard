
/* ===== math-keyboard · mobile IME guard (v0.1.6) =====
 *
 * 与 src/mathlive.ts 的 installMobileImeGuard() 逻辑等价。
 * 单独成段的原因：本次会话环境无法运行 esbuild / sass（子进程全部无法启动），
 * 只能以「独立追加」的最小风险方式补上这段行为；下次正常构建时本段会被
 * 自动淘汰（逻辑已经在 TS 源码里，构建产物会自带）。
 *
 * 作用：表格单元格里插入行级公式时，收起残留的系统输入法，
 *      避免「下面系统输入法 + 上面公式键盘」两层键盘层叠。
 * 排障：关键决策会写进 window.__mkImeLog（移动端没有控制台）。
 * ==================================================== */
(function () {
    /* 整段兜底：这段在模块加载期执行，任何异常都会让插件加载失败 */
    try {
        if (window.__mkImeGuardInstalled) {
            return;
        }
        var bridge = window.JSAndroid || window.JSHarmony;
        if (!bridge || typeof bridge.hideKeyboard !== "function") {
            return;
        }
        window.__mkImeGuardInstalled = true;

        var openTimer = null;
        var restoreTimer = null;
        var lastPanel = null;

        function panelAlive(panel) {
            if (!panel || !panel.isConnected) {
                return false;
            }
            var util = panel.closest(".protyle-util");
            return !!util && !util.classList.contains("fn__none");
        }

        /* 思源自带的键盘工具条是否可见 —— 等价于「系统输入法在场」。
           比 innerHeight 探测可靠：多数 Android WebView 是 adjustPan，
           视口高度根本不变。 */
        function siyuanKbBarVisible() {
            var el = document.getElementById("keyboardToolbar");
            if (!el || el.classList.contains("fn__none")) {
                return false;
            }
            var r = el.getBoundingClientRect();
            return r.height > 2 && r.bottom > 0;
        }

        function mathKbVisible() {
            return !!document.querySelector(
                ".math-keyboard-container .ML__keyboard.is-visible"
            );
        }

        function imeLog(act, extra) {
            try {
                window.__mkImeLog = window.__mkImeLog || [];
                if (window.__mkImeLog.length < 200) {
                    window.__mkImeLog.push({
                        t: new Date().toISOString(),
                        act: act,
                        bar: siyuanKbBarVisible(),
                        kb: mathKbVisible(),
                        x: extra || "",
                    });
                }
            } catch (e) {
                /* ignore */
            }
        }

        /* 自愈：窗口失焦万一让 MathLive 把键盘收起来了，立刻叫回来。
           只在面板还开着时执行，避免面板关闭后弹出一个没有容器的键盘。 */
        function healMathKeyboard(panel) {
            if (!panelAlive(panel) || mathKbVisible()) {
                return;
            }
            var vk = window.mathVirtualKeyboard;
            if (!vk) {
                return;
            }
            try {
                vk.show();
                imeLog("heal");
            } catch (e) {
                /* ignore */
            }
        }

        function collapseIme(panel) {
            if (!panelAlive(panel)) {
                return;
            }
            if (!siyuanKbBarVisible()) {
                /* 输入法不在场（普通公式块点击走这条）—— 什么都不做 */
                imeLog("skip-no-ime");
                return;
            }
            imeLog("collapse");
            try {
                window.hideKeyboardToolbar && window.hideKeyboardToolbar();
            } catch (e) {
                /* ignore */
            }
            try {
                /* 本质是让 WebView 的 View 层失焦（setFocusable(false)+clearFocus），
                   系统输入法随之收起。不 blur DOM、不清选区，避免打断面板。 */
                bridge.hideKeyboard();
            } catch (e) {
                /* ignore */
            }
            clearTimeout(restoreTimer);
            restoreTimer = setTimeout(function () {
                try {
                    bridge.setWebViewFocusable &&
                        bridge.setWebViewFocusable(true);
                    imeLog("restore-focusable");
                } catch (e) {
                    /* ignore */
                }
            }, 500);
            setTimeout(function () {
                healMathKeyboard(panel);
            }, 320);
            setTimeout(function () {
                healMathKeyboard(panel);
            }, 900);
        }

        function check() {
            var panel = document.querySelector(
                ".protyle-util .math-keyboard-panel"
            );
            if (!panel || panel === lastPanel) {
                return;
            }
            lastPanel = panel;
            imeLog("panel-open");
            clearTimeout(openTimer);
            /* 等键盘渲染 + 思源面板定位全部结束再动手，太早会打断思源导致键盘闪失 */
            openTimer = setTimeout(function () {
                collapseIme(panel);
            }, 800);
        }

        function start() {
            try {
                new MutationObserver(check).observe(document.body, {
                    childList: true,
                    subtree: true,
                });
            } catch (e) {
                /* ignore */
            }
            window.addEventListener("siyuan-mobile-keyboard-change", check);
            check();
        }

        if (document.body) {
            start();
        } else {
            document.addEventListener("DOMContentLoaded", start);
        }
    } catch (e) {
        /* 绝不让这段影响插件加载 */
    }
})();
