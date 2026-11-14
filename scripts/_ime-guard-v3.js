/* ===== math-keyboard mobile IME guard v3 (v0.1.7) =====
 * 等价于 src/mathlive.ts 的 installMobileImeGuard()。
 * 仅在【表格单元格】场景收起系统输入法，且绝不复活 WebView 焦点。
 * 整段 try/catch 包裹：最坏情况这段不生效，绝不影响插件加载。
 */
(function () {
    try {
        var w = window;
        if (w.__mkImeGuardV3) {
            return;
        }
        if (!/Android|iPhone|iPad|iPod|Harmony/i.test(navigator.userAgent || "")) {
            return;
        }
        w.__mkImeGuardV3 = true;

        var lastTableTouchAt = 0;
        var execCount = 0;
        var lastExecAt = 0;
        var guardUntil = 0;
        var resurrectLeft = 0;
        var panelRef = null;
        var openTimer = null;
        var panelClassObserver = null;
        var hideGuarded = false;

        function now() {
            return Date.now();
        }

        function getBridge() {
            return w.JSAndroid || w.JSHarmony || null;
        }

        function kbBarVisible() {
            var el = document.getElementById("keyboardToolbar");
            if (!el || (el.classList && el.classList.contains("fn__none"))) {
                return false;
            }
            var r = el.getBoundingClientRect();
            return r.height > 2 && r.bottom > 0;
        }

        function kbVisible() {
            return !!document.querySelector(
                ".math-keyboard-container .ML__keyboard.is-visible"
            );
        }

        function dbg(act, extra) {
            try {
                w.__mkImeLog = w.__mkImeLog || [];
                if (w.__mkImeLog.length < 200) {
                    w.__mkImeLog.push({
                        t: new Date().toISOString(),
                        act: act,
                        bar: kbBarVisible(),
                        kb: kbVisible(),
                        x: extra || "",
                    });
                }
            } catch (e) {
                /* ignore */
            }
        }

        function findPanel() {
            return document.querySelector(
                ".protyle-util .math-keyboard-panel"
            );
        }

        function utilOf(p) {
            return p && p.closest ? p.closest(".protyle-util") : null;
        }

        function panelOpen(p) {
            if (!p || !p.isConnected) {
                return false;
            }
            var util = utilOf(p);
            if (!util || (util.classList && util.classList.contains("fn__none"))) {
                return false;
            }
            try {
                return getComputedStyle(util).display !== "none";
            } catch (e) {
                return true;
            }
        }

        function inTableScene() {
            return lastTableTouchAt > 0 && now() - lastTableTouchAt < 15000;
        }

        function imeLikely() {
            return kbBarVisible() || now() - lastTableTouchAt < 3000;
        }

        function restore(p, tag) {
            if (!panelOpen(p)) {
                return;
            }
            var mf = p.querySelector("math-field");
            if (mf && document.activeElement !== mf && mf.focus) {
                try {
                    mf.focus();
                    dbg("refocus", tag);
                } catch (e) {
                    /* ignore */
                }
            }
            if (!kbVisible() && w.mathVirtualKeyboard && w.mathVirtualKeyboard.show) {
                try {
                    w.mathVirtualKeyboard.show();
                    dbg("rekeyboard", tag);
                } catch (e) {
                    /* ignore */
                }
            }
        }

        /* 屏蔽收起窗口内的 hide() 噪声：IME 收起会让 WebView 补发一次触摸，
           插件原有的"点面板外收起键盘"会把公式键盘一起 hide 掉。 */
        function ensureHideGuard() {
            if (hideGuarded) {
                return;
            }
            var vk = w.mathVirtualKeyboard;
            if (!vk || typeof vk.hide !== "function") {
                return;
            }
            var origHide = vk.hide.bind(vk);
            vk.hide = function () {
                if (now() < guardUntil) {
                    dbg("block-hide");
                    return;
                }
                return origHide.apply(vk, arguments);
            };
            hideGuarded = true;
        }

        function collapse(p, why) {
            if (!panelOpen(p)) {
                return;
            }
            if (!inTableScene()) {
                return;
            }
            if (!imeLikely()) {
                dbg("skip-no-ime", why);
                return;
            }
            if (execCount >= 3 || now() - lastExecAt < 2500) {
                return;
            }
            var bridge = getBridge();
            if (!bridge || typeof bridge.hideKeyboard !== "function") {
                return;
            }
            execCount++;
            lastExecAt = now();
            dbg("collapse", why);

            guardUntil = now() + 900;
            resurrectLeft = 2;
            ensureHideGuard();

            if (panelClassObserver) {
                panelClassObserver.disconnect();
                panelClassObserver = null;
            }
            var util = utilOf(p);
            if (util && w.MutationObserver) {
                panelClassObserver = new MutationObserver(function () {
                    if (now() > guardUntil || resurrectLeft <= 0) {
                        return;
                    }
                    if (!util.classList.contains("fn__none")) {
                        return;
                    }
                    resurrectLeft--;
                    util.classList.remove("fn__none");
                    dbg("undo-hide", String(resurrectLeft));
                });
                panelClassObserver.observe(util, {
                    attributes: true,
                    attributeFilter: ["class"],
                });
            }

            try {
                if (w.hideKeyboardToolbar) {
                    w.hideKeyboardToolbar();
                }
            } catch (e) {
                /* ignore */
            }
            try {
                bridge.hideKeyboard();
            } catch (e) {
                /* ignore */
            }

            /* 不复活 WebView 焦点（那会把输入法直接叫回来），
               只把 math-field 的 DOM 焦点与键盘状态补回去。 */
            setTimeout(function () {
                restore(p, "260");
            }, 260);
            setTimeout(function () {
                restore(p, "700");
            }, 700);
            setTimeout(function () {
                restore(p, "1300");
            }, 1300);
        }

        function check() {
            var p = findPanel();
            if (!p || p === panelRef) {
                return;
            }
            panelRef = p;
            execCount = 0;
            dbg("panel-open", inTableScene() ? "table=1" : "table=0");
            clearTimeout(openTimer);
            openTimer = setTimeout(function () {
                collapse(p, "panel");
            }, 400);
        }

        document.addEventListener(
            "pointerdown",
            function (e) {
                var t = e.target;
                if (!t || !t.closest) {
                    return;
                }
                var cell = t.closest("td, th");
                if (cell && cell.closest("table") && cell.closest(".protyle-wysiwyg")) {
                    lastTableTouchAt = now();
                }
            },
            true
        );

        document.addEventListener(
            "pointerdown",
            function (e) {
                var t = e.target;
                if (!t || !t.closest || !t.closest(".math-keyboard-container")) {
                    return;
                }
                var p = findPanel();
                if (p) {
                    collapse(p, "kb-pointerdown");
                }
            },
            true
        );

        try {
            new MutationObserver(check).observe(document.body, {
                childList: true,
                subtree: true,
            });
        } catch (e) {
            /* ignore */
        }
    } catch (e) {
        /* ignore */
    }
})();
