/* ===== math-keyboard diagnostics (v0.1.8) =====
 * 等价于 src/diag.ts 的 installDiagnostics()。
 *
 * 用途：定位「表格单元格 · 行级公式」时系统输入法与公式键盘叠加/闪退。
 * 采集原则 —— 只记"状态迁移"和"同步事件"，不做逐帧采样：
 *   1. 同步事件带精确时刻（focusin/focusout/pointerdown/siyuan-mobile-keyboard-change）
 *   2. vk.show / vk.hide 被包装，能抓到"是谁在关公式键盘"
 *   3. 状态迁移靠 200ms 轮询（#keyboardToolbar / .ML__keyboard.is-visible /
 *      .math-keyboard-panel / innerHeight / visualViewport.height），
 *      只在**值变化时**记一条，所以不会把环形缓冲撑爆
 *   4. 顺带把 IME guard 自己的 __mkImeLog 转发进同一条时间线（前缀 g:）
 *
 * 设置面板里注入「诊断记录」区块：一键复制 / 一键清空。
 * 整段 try/catch 包裹：最坏情况这段不生效，绝不影响插件加载。
 */
(function () {
    try {
        var w = window;
        if (w.__mkDiagV1) {
            return;
        }
        w.__mkDiagV1 = true;

        var VERSION = "0.1.8";
        var MAX = 300;
        var T0 = Date.now();
        var evts = [];
        var dropped = 0;
        var statEl = null;
        var outEl = null;
        var imeArr = null;

        /* ---------- 环境读取 ---------- */

        function el2s(el) {
            if (!el) {
                return "-";
            }
            try {
                if (el === document.body) {
                    return "body";
                }
                if (el === document.documentElement) {
                    return "html";
                }
                var tag = String(el.tagName || "?").toLowerCase();
                var cls = "";
                try {
                    cls = typeof el.className === "string" ? el.className : "";
                } catch (e) {
                    cls = "";
                }
                cls = String(cls || "").split(/\s+/).filter(Boolean).slice(0, 2).join(".");
                if (el.isContentEditable) {
                    tag += "[ce]";
                }
                return cls ? tag + "." + cls : tag;
            } catch (e) {
                return "?";
            }
        }

        function vvH() {
            try {
                return w.visualViewport ? Math.round(w.visualViewport.height) : -1;
            } catch (e) {
                return -1;
            }
        }

        function barVisible() {
            try {
                var el = document.getElementById("keyboardToolbar");
                if (!el || (el.classList && el.classList.contains("fn__none"))) {
                    return false;
                }
                var r = el.getBoundingClientRect();
                return r.height > 2 && r.bottom > 0;
            } catch (e) {
                return false;
            }
        }

        function kbVisible() {
            try {
                return !!document.querySelector(
                    ".math-keyboard-container .ML__keyboard.is-visible"
                );
            } catch (e) {
                return false;
            }
        }

        function panelEl() {
            try {
                return document.querySelector(".math-keyboard-panel");
            } catch (e) {
                return null;
            }
        }

        function utilEl() {
            try {
                return document.querySelector(".protyle-util");
            } catch (e) {
                return null;
            }
        }

        function stateStr() {
            return (
                "h=" + w.innerHeight +
                " vv=" + vvH() +
                " bar=" + (barVisible() ? 1 : 0) +
                " kb=" + (kbVisible() ? 1 : 0)
            );
        }

        /* 短调用栈：只取 2 帧，够区分"插件自己 hide"和"MathLive 内部 hide" */
        function st2() {
            try {
                var s = (new Error()).stack || "";
                var a = s.split("\n").slice(2, 4);
                var out = [];
                for (var i = 0; i < a.length; i++) {
                    out.push(String(a[i]).replace(/^\s*at\s*/, "").slice(0, 44));
                }
                return out.join(" <- ");
            } catch (e) {
                return "";
            }
        }

        /* ---------- 记录 ---------- */

        function push(code, detail, withState) {
            try {
                if (evts.length >= MAX) {
                    evts.shift();
                    dropped++;
                }
                var line = {
                    dt: Date.now() - T0,
                    c: code,
                    d: detail || "",
                };
                if (withState) {
                    line.s = stateStr();
                }
                evts.push(line);
                refreshStat();
            } catch (e) {
                /* ignore */
            }
        }

        function refreshStat() {
            if (!statEl || !statEl.isConnected) {
                return;
            }
            try {
                statEl.textContent =
                    "已记录 " + evts.length + " 条" +
                    (dropped ? "（滚动丢弃 " + dropped + " 条）" : "") +
                    " · " + stateStr() +
                    (w.__mkImeGuardV3 ? " · guard on" : " · guard off");
            } catch (e) {
                /* ignore */
            }
        }

        /* ---------- IME guard 日志合流 ---------- */
        /* guard 里是 `w.__mkImeLog = w.__mkImeLog || []`，
           用设值器接住它，并给数组的 push 挂转发，这样 guard 的每个决策
           都会出现在同一条时间线上（前缀 g:）。 */
        function hookImeLog() {
            if (!imeArr || imeArr.__mkHooked) {
                return;
            }
            imeArr.__mkHooked = true;
            var op = imeArr.push;
            imeArr.push = function (rec) {
                try {
                    push(
                        "g:" + (rec && rec.act ? rec.act : "?"),
                        (rec && rec.x ? rec.x : "") +
                        " bar=" + (rec && rec.bar ? 1 : 0) +
                        " kb=" + (rec && rec.kb ? 1 : 0)
                    );
                } catch (e) {
                    /* ignore */
                }
                return op.call(this, rec);
            };
        }

        try {
            Object.defineProperty(w, "__mkImeLog", {
                configurable: true,
                get: function () {
                    return imeArr;
                },
                set: function (v) {
                    imeArr = v;
                    hookImeLog();
                },
            });
        } catch (e) {
            /* ignore */
        }

        /* ---------- 同步事件 ---------- */

        // 思源键盘工具条显隐（= 系统输入法状态的最可靠代理信号）
        try {
            w.addEventListener("siyuan-mobile-keyboard-change", function (e) {
                push("kbevt", String(e && e.detail), true);
            });
        } catch (e) {
            /* ignore */
        }

        try {
            document.addEventListener(
                "focusin",
                function (e) {
                    push("fw", el2s(e.target));
                },
                true
            );
        } catch (e) {
            /* ignore */
        }

        try {
            document.addEventListener(
                "focusout",
                function (e) {
                    push("fo", el2s(e.target) + " rel=" + el2s(e.relatedTarget));
                },
                true
            );
        } catch (e) {
            /* ignore */
        }

        // 触摸分区。公式键盘上的每一次按键都是 pointerdown，
        // 全记会把缓冲撑爆，所以 kb 区一律不记（键盘区的异常由 g:kb-pointerdown 体现）。
        try {
            document.addEventListener(
                "pointerdown",
                function (e) {
                    var t = e.target;
                    if (!t || !t.closest) {
                        return;
                    }
                    var zone = "out";
                    if (t.closest(".math-keyboard-container")) {
                        zone = "kb";
                    } else if (t.closest(".math-keyboard-panel")) {
                        zone = "panel";
                    } else if (t.closest("td,th")) {
                        zone = "cell";
                    } else if (t.closest(".protyle-wysiwyg")) {
                        zone = "edit";
                    }
                    if (zone === "kb") {
                        return;
                    }
                    push("pd", zone + " " + el2s(t), zone === "cell");
                },
                true
            );
        } catch (e) {
            /* ignore */
        }

        /* ---------- 公式键盘 show/hide 包装 ---------- */
        function wrapVk() {
            try {
                var vk = w.mathVirtualKeyboard;
                if (!vk || vk.__mkDiagWrapped) {
                    return;
                }
                if (typeof vk.show !== "function" || typeof vk.hide !== "function") {
                    return;
                }
                var oShow = vk.show;
                var oHide = vk.hide;
                vk.show = function () {
                    push("vk.show", st2(), true);
                    return oShow.apply(vk, arguments);
                };
                vk.hide = function () {
                    push("vk.hide", st2(), true);
                    return oHide.apply(vk, arguments);
                };
                vk.__mkDiagWrapped = true;
            } catch (e) {
                /* ignore */
            }
        }

        /* ---------- 状态迁移轮询 ---------- */

        var last = { bar: -1, kb: -1, panel: -1, h: -1, vv: -1 };

        function tick() {
            try {
                var b = barVisible() ? 1 : 0;
                var k = kbVisible() ? 1 : 0;
                var p = panelEl() ? 1 : 0;
                var h = w.innerHeight;
                var v = vvH();

                if (b !== last.bar) {
                    last.bar = b;
                    push("bar", String(b), true);
                }
                if (k !== last.kb) {
                    last.kb = k;
                    push("kb", String(k), true);
                }
                if (p !== last.panel) {
                    last.panel = p;
                    push("panel", (p ? "in" : "out") + " act=" + el2s(document.activeElement), true);
                }
                if (h !== last.h || v !== last.vv) {
                    last.h = h;
                    last.vv = v;
                    push("rs", "h=" + h + " vv=" + v);
                }
            } catch (e) {
                /* ignore */
            }
            try {
                wrapVk();
                hookImeLog();
            } catch (e) {
                /* ignore */
            }
            try {
                scanSettings();
            } catch (e) {
                /* ignore */
            }
        }

        /* ---------- 导出 ---------- */

        function buildText() {
            var lines = [];
            lines.push("=== math-keyboard diag v" + VERSION + " ===");
            lines.push("when " + new Date().toString());
            lines.push("ua " + String(navigator.userAgent || "").slice(0, 150));
            lines.push(
                "vp " + w.innerWidth + "x" + w.innerHeight +
                " vv " + vvH() +
                " dpr " + (w.devicePixelRatio || 1)
            );
            var util = utilEl();
            lines.push(
                "panel " + (panelEl() ? "present" : "none") +
                " util " + (util ? (util.classList.contains("fn__none") ? "fn__none" : "shown") : "none") +
                " guard " + (w.__mkImeGuardV3 ? 1 : 0) +
                " bridge " + (w.JSAndroid ? "android" : w.JSHarmony ? "harmony" : "none")
            );
            lines.push("state " + stateStr());
            lines.push("events " + evts.length + " dropped " + dropped);
            lines.push("--- timeline (dt ms from start) ---");
            for (var i = 0; i < evts.length; i++) {
                var e = evts[i];
                lines.push(
                    "+" + e.dt + " " + e.c +
                    (e.d ? " " + e.d : "") +
                    (e.s ? " | " + e.s : "")
                );
            }
            return lines.join("\n");
        }

        function legacyCopy(txt) {
            try {
                var ta = document.createElement("textarea");
                ta.value = txt;
                ta.style.position = "fixed";
                ta.style.top = "-9999px";
                ta.style.opacity = "0";
                document.body.appendChild(ta);
                ta.focus();
                ta.select();
                var ok = false;
                try {
                    ok = document.execCommand("copy");
                } catch (e) {
                    ok = false;
                }
                document.body.removeChild(ta);
                return ok;
            } catch (e) {
                return false;
            }
        }

        function doCopy() {
            var txt = buildText();
            if (outEl) {
                try {
                    outEl.value = txt;
                } catch (e) {
                    /* ignore */
                }
            }
            function finish(ok) {
                if (!statEl) {
                    return;
                }
                statEl.textContent = ok
                    ? "已复制 " + evts.length + " 条事件，直接粘贴给我即可"
                    : "复制失败：请长按下面的文本框，全选后手动复制";
            }
            try {
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(txt).then(
                        function () {
                            finish(true);
                        },
                        function () {
                            finish(legacyCopy(txt));
                        }
                    );
                    return;
                }
            } catch (e) {
                /* ignore */
            }
            finish(legacyCopy(txt));
        }

        function doClear() {
            evts = [];
            dropped = 0;
            T0 = Date.now();
            try {
                if (imeArr) {
                    imeArr.length = 0;
                }
            } catch (e) {
                /* ignore */
            }
            if (outEl) {
                try {
                    outEl.value = "";
                } catch (e) {
                    /* ignore */
                }
            }
            last.bar = -1;
            last.kb = -1;
            last.panel = -1;
            last.h = -1;
            last.vv = -1;
            push("clear", "buffer reset", true);
            if (statEl) {
                statEl.textContent = "已清空，可以开始重新复现";
            }
        }

        /* ---------- 设置面板注入 ---------- */

        function inject(host) {
            var box = document.createElement("div");
            box.className = "b3-label math-keyboard-diag";
            box.innerHTML =
                '<div class="b3-label__text">诊断记录</div>' +
                '<div class="b3-label__tip">记录公式键盘与系统输入法的交互过程，' +
                '用于定位「表格单元格 · 行级公式」的双键盘叠加问题。' +
                '复现一次后点「复制诊断」，把文本框里的内容发给我即可。</div>' +
                '<div class="fn__flex fn__flex-wrap" style="gap:8px;margin:8px 0">' +
                '<button class="b3-button b3-button--outline" data-mk-diag="copy">复制诊断</button>' +
                '<button class="b3-button b3-button--outline" data-mk-diag="clear">清空记录</button>' +
                "</div>" +
                '<div class="math-keyboard-diag__stat b3-label__tip"></div>' +
                '<textarea class="b3-text-field fn__block math-keyboard-diag__out" readonly rows="6" ' +
                'style="font-size:11px;line-height:1.45;font-family:monospace;box-sizing:border-box" ' +
                'placeholder="点「复制诊断」后这里会显示同样的内容，可长按全选手动复制"></textarea>';
            host.appendChild(box);

            statEl = box.querySelector(".math-keyboard-diag__stat");
            outEl = box.querySelector(".math-keyboard-diag__out");
            refreshStat();

            box.addEventListener("click", function (e) {
                var t = e.target;
                var btn =
                    t && t.closest ? t.closest("[data-mk-diag]") : null;
                if (!btn) {
                    return;
                }
                var act = btn.getAttribute("data-mk-diag");
                if (act === "copy") {
                    doCopy();
                } else if (act === "clear") {
                    doClear();
                }
            });
        }

        function scanSettings() {
            var host = document.querySelector(".math-keyboard-settings");
            if (!host || host.querySelector(".math-keyboard-diag")) {
                return;
            }
            inject(host);
        }

        /* ---------- 启动 ---------- */

        push("boot", "v" + VERSION + " " + el2s(document.activeElement), true);
        wrapVk();
        hookImeLog();
        try {
            w.setInterval(tick, 200);
        } catch (e) {
            /* ignore */
        }
    } catch (e) {
        /* ignore */
    }
})();
