/**
 * 可选诊断记录器。
 *
 * 职责边界：
 * - 仅采集、展示和复制排障信息，不参与公式编辑、焦点恢复或持久化决策。
 * - 默认不安装；由 index.ts 根据持久化设置启停。
 * - 设置面板由 settings.ts 显式调用 mountDiagnosticsPanel()，不再扫描 DOM 注入。
 * - 所有监听器、计时器和方法包装都有对应清理；外层已有包装时只停用自身记录，
 *   不强行恢复方法而破坏其他模块的包装链。
 */
import { isMobile } from "./utils";

const DIAG_VERSION = "1.2.0-beta.25";
const DIAG_MAX = 300;
const w = window as any;

type SettingsReader = () => unknown;

interface DiagEvent {
    /** 相对本次诊断开启时刻的毫秒数。 */
    dt: number;
    c: string;
    d: string;
    s?: string;
}

/** DOM 事件名 → 时间线事件码。发送端与接收端只需审查这一张协议表。 */
const DIAG_RELAY_EVENTS: Readonly<Record<string, string>> = {
    "mk:inject": "mk:inject",
    "mk:cleanup": "mk:cleanup",
    "mk:reinject": "mk:reinject",
    "mk:gone": "gone",
    "mk:wb": "wb",
    "mk:wb-take": "wb-take",
    "mk:wb-lost": "wb-lost",
    "mk:wb-force": "wb-force",
    "mk:wb-dom": "wb-dom",
    "mk:wb-hunt": "wb-hunt",
    "mk:wbtgt": "wbtgt",
    "mk:wb-txn": "mk:wb-txn",
    "mk:stale-ta": "stale-ta",
    "mk:exempt": "exempt",
    "mk:close-hook": "close-hook",
    "mk:close-fill": "close-fill",
    "mk:close-retry": "close-retry",
    "mk:close-hold": "close-hold",
    "mk:input-restore": "input-restore",
    "mk:input-rebind": "mk:input-rebind",
    "mk:session": "mk:session",
    "mk:key-lost": "mk:key-lost",
    "mk:key-tick": "mk:key-tick",
    "mk:key-retarget": "mk:key-retarget",
    "mk:key-fix": "mk:key-fix",
    "mk:autofocus": "mk:autofocus",
    "mk:persist": "mk:persist",
    "mk:gutter-kb": "mk:gutter-kb",
    "mk:companion": "mk:companion",
    "mk:ime": "g",
    "mk:ime-handoff": "ime-handoff",
    "mk:show-hook": "show-hook",
    "mk:show": "show",
    "mk:mark-hook": "mark-hook",
    "mk:range-fix": "range-fix",
    "mk:reparent": "reparent",
    "mk:pin": "pin",
    "mk:pin-write": "pinw",
    "mk:pin-fix": "pinfix",
    "mk:pin-stuck": "pinstuck",
    /** BlockBar 的可选跨插件排障通道；未安装 BlockBar 时不会产生事件。 */
    "sy-mb:kb": "mb",
};

let evts: DiagEvent[] = [];
let dropped = 0;
let t0 = Date.now();
let installed = false;
let readSettings: SettingsReader = () => ({});
let tickTimer: number | null = null;
const disposers: Array<() => void> = [];

let diagRoot: HTMLElement | null = null;
let statEl: HTMLElement | null = null;
let outEl: HTMLTextAreaElement | null = null;

let wrappedVk: any = null;
let vkOriginalShow: any = null;
let vkOriginalHide: any = null;
let vkWrappedShow: any = null;
let vkWrappedHide: any = null;
let vkWrapToken: { active: boolean } | null = null;

const last = { bar: -1, kb: -1, panel: -1, h: -1, vv: -1 };

/* ---------- 环境快照 ---------- */

function el2s(el: Element | null): string {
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
        let tag = String(el.tagName || "?").toLowerCase();
        const rawClass = typeof (el as HTMLElement).className === "string"
            ? (el as HTMLElement).className
            : "";
        const cls = String(rawClass || "")
            .split(/\s+/)
            .filter(Boolean)
            .slice(0, 2)
            .join(".");
        if ((el as HTMLElement).isContentEditable) {
            tag += "[ce]";
        }
        return cls ? tag + "." + cls : tag;
    } catch (e) {
        return "?";
    }
}

function vvH(): number {
    try {
        return w.visualViewport ? Math.round(w.visualViewport.height) : -1;
    } catch (e) {
        return -1;
    }
}

/** 思源自带键盘工具条是否可见：系统输入法在场的代理信号。 */
export function keyboardBarVisible(): boolean {
    try {
        const el = document.getElementById("keyboardToolbar");
        if (!el || el.classList.contains("fn__none")) {
            return false;
        }
        const r = el.getBoundingClientRect();
        return r.height > 2 && r.bottom > 0;
    } catch (e) {
        return false;
    }
}

function kbVisible(): boolean {
    try {
        return !!document.querySelector(
            ".math-keyboard-container .ML__keyboard.is-visible"
        );
    } catch (e) {
        return false;
    }
}

function panelEl(): HTMLElement | null {
    try {
        return document.querySelector(".math-keyboard-panel") as HTMLElement | null;
    } catch (e) {
        return null;
    }
}

function utilEl(): HTMLElement | null {
    try {
        return document.querySelector(".protyle-util") as HTMLElement | null;
    } catch (e) {
        return null;
    }
}

function pinStr(): string {
    const u = utilEl();
    if (!u) {
        return "pin -";
    }
    try {
        const r = u.getBoundingClientRect();
        const il = parseFloat(u.style.getPropertyValue("left"));
        const it = parseFloat(u.style.getPropertyValue("top"));
        const pinned = u.classList.contains("math-keyboard-panel-pinned") ? 1 : 0;
        let pos = "?";
        try {
            pos = getComputedStyle(u).position;
        } catch (e) {
            // 快照保留未知状态即可。
        }
        return (
            "pin=" + pinned + " " + pos +
            " r=" + Math.round(r.left) + "," + Math.round(r.top) +
            "," + Math.round(r.width) + "," + Math.round(r.height) +
            " il=" + (isNaN(il) ? "-" : Math.round(il)) +
            "," + (isNaN(it) ? "-" : Math.round(it)) +
            " vh=" + (w.innerHeight || 0)
        );
    } catch (e) {
        return "pin ?";
    }
}

function utilsStr(): string {
    try {
        const list = document.querySelectorAll(".protyle-util");
        const parts: string[] = [];
        for (let i = 0; i < list.length && i < 4; i++) {
            const u = list[i] as HTMLElement;
            let h = 0;
            try {
                h = u.getBoundingClientRect().height;
            } catch (e) {
                h = 0;
            }
            const hidden = u.classList.contains("fn__none") || h < 2;
            const txt = (u.textContent || "").replace(/\s+/g, "").slice(0, 10);
            parts.push(
                i + ":" + (hidden ? "h" : "s") +
                "@" + el2s(u.parentElement) + ":" + txt
            );
        }
        return "utils " + list.length + " | " + parts.join(" § ");
    } catch (e) {
        return "utils ?";
    }
}

function stateStr(): string {
    return (
        "h=" + w.innerHeight +
        " vv=" + vvH() +
        " bar=" + (keyboardBarVisible() ? 1 : 0) +
        " kb=" + (kbVisible() ? 1 : 0)
    );
}

function st2(): string {
    if (!installed) {
        return "";
    }
    try {
        return (new Error().stack || "")
            .split("\n")
            .slice(2, 4)
            .map((x) => String(x).replace(/^\s*at\s*/, "").slice(0, 44))
            .join(" <- ");
    } catch (e) {
        return "";
    }
}

/* ---------- 记录与展示 ---------- */

function push(code: string, detail = "", withState = false): void {
    if (!installed) {
        return;
    }
    try {
        if (evts.length >= DIAG_MAX) {
            evts.shift();
            dropped++;
        }
        const line: DiagEvent = {
            dt: Date.now() - t0,
            c: code,
            d: detail,
        };
        if (withState) {
            line.s = stateStr();
        }
        evts.push(line);
        refreshStat();
    } catch (e) {
        // 诊断失败不能影响插件功能。
    }
}

function refreshStat(): void {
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
        // ignore
    }
}

/* ---------- 可选方法包装 ---------- */

function wrapVk(): void {
    try {
        const vk = w.mathVirtualKeyboard;
        if (!vk || vk === wrappedVk ||
            typeof vk.show !== "function" || typeof vk.hide !== "function") {
            return;
        }
        wrappedVk = vk;
        const originalShow = vk.show;
        const originalHide = vk.hide;
        const token = { active: true };
        vkOriginalShow = originalShow;
        vkOriginalHide = originalHide;
        vkWrapToken = token;
        // 每一轮包装都捕获自己的原函数与开关，旧轮次在重新启用后仍保持透传。
        vkWrappedShow = function () {
            if (token.active) {
                push("vk.show", st2(), true);
            }
            return originalShow.apply(vk, arguments);
        };
        vkWrappedHide = function () {
            if (token.active) {
                push("vk.hide", st2(), true);
            }
            return originalHide.apply(vk, arguments);
        };
        vk.show = vkWrappedShow;
        vk.hide = vkWrappedHide;
    } catch (e) {
        wrappedVk = null;
        if (vkWrapToken) {
            vkWrapToken.active = false;
        }
    }
}

function unwrapVk(): void {
    if (vkWrapToken) {
        vkWrapToken.active = false;
    }
    try {
        if (wrappedVk) {
            // 仅当当前槽位仍是自己的包装时才恢复；外层守卫必须保留。
            if (wrappedVk.show === vkWrappedShow) {
                wrappedVk.show = vkOriginalShow;
            }
            if (wrappedVk.hide === vkWrappedHide) {
                wrappedVk.hide = vkOriginalHide;
            }
        }
    } catch (e) {
        // 已停用的包装只透传，不影响功能。
    }
    wrappedVk = null;
    vkOriginalShow = null;
    vkOriginalHide = null;
    vkWrappedShow = null;
    vkWrappedHide = null;
    vkWrapToken = null;
}

/* ---------- 状态迁移 ---------- */

function tick(): void {
    if (!installed) {
        return;
    }
    if (diagRoot && !diagRoot.isConnected) {
        diagRoot = null;
        statEl = null;
        outEl = null;
    }
    try {
        const b = keyboardBarVisible() ? 1 : 0;
        const k = kbVisible() ? 1 : 0;
        const p = panelEl() ? 1 : 0;
        const h = w.innerHeight;
        const v = vvH();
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
        // ignore
    }
    wrapVk();
}

/* ---------- 导出与设置面板 ---------- */

export function buildDiagText(): string {
    const lines: string[] = [];
    lines.push("=== math-keyboard diag v" + DIAG_VERSION + " ===");
    lines.push("when " + new Date().toString());
    lines.push("ua " + String(navigator.userAgent || "").slice(0, 150));
    lines.push(
        "vp " + w.innerWidth + "x" + w.innerHeight +
        " vv " + vvH() + " dpr " + (w.devicePixelRatio || 1)
    );
    const util = utilEl();
    lines.push(
        "panel " + (panelEl() ? "present" : "none") +
        " util " + (util ? (util.classList.contains("fn__none") ? "fn__none" : "shown") : "none") +
        " guard " + (w.__mkImeGuardV3 ? 1 : 0) +
        " bridge " + (w.JSAndroid ? "android" : w.JSHarmony ? "harmony" : "none")
    );
    lines.push("state " + stateStr());
    lines.push(pinStr());
    lines.push(utilsStr());
    try {
        lines.push("settings " + JSON.stringify(readSettings()) + " mobile=" + (isMobile ? 1 : 0));
    } catch (e) {
        lines.push("settings unavailable mobile=" + (isMobile ? 1 : 0));
    }
    lines.push("events " + evts.length + " dropped " + dropped);
    lines.push("--- timeline (dt ms from diagnostics enabled) ---");
    for (const e of evts) {
        lines.push("+" + e.dt + " " + e.c + (e.d ? " " + e.d : "") + (e.s ? " | " + e.s : ""));
    }
    return lines.join("\n");
}

function legacyCopy(txt: string): boolean {
    try {
        const ta = document.createElement("textarea");
        ta.value = txt;
        ta.style.position = "fixed";
        ta.style.top = "-9999px";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        let ok = false;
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

function doCopy(): void {
    const txt = buildDiagText();
    if (outEl) {
        outEl.value = txt;
    }
    const finish = (ok: boolean) => {
        if (statEl) {
            statEl.textContent = ok
                ? "已复制 " + evts.length + " 条事件，直接粘贴即可"
                : "复制失败：请长按下面的文本框，全选后手动复制";
        }
    };
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(txt).then(
                () => finish(true),
                () => finish(legacyCopy(txt))
            );
            return;
        }
    } catch (e) {
        // 回退到手动复制。
    }
    finish(legacyCopy(txt));
}

function doClear(): void {
    evts = [];
    dropped = 0;
    t0 = Date.now();
    if (outEl) {
        outEl.value = "";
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

export function unmountDiagnosticsPanel(): void {
    if (diagRoot) {
        diagRoot.remove();
    }
    diagRoot = null;
    statEl = null;
    outEl = null;
}

/** 在正式设置对话框中挂载诊断操作区；只有已启用诊断时才应调用。 */
export function mountDiagnosticsPanel(host: HTMLElement): void {
    unmountDiagnosticsPanel();
    if (!installed) {
        return;
    }
    const box = document.createElement("div");
    box.className = "b3-label math-keyboard-diag";
    box.innerHTML =
        '<div class="b3-label__text">诊断记录</div>' +
        '<div class="b3-label__tip">记录公式会话、焦点、系统输入法、面板定位和事务回写时间线。' +
        "仅在开启时采集；复现一次后点「复制诊断」。</div>" +
        '<div class="fn__flex fn__flex-wrap" style="gap:8px;margin:8px 0">' +
        '<button class="b3-button b3-button--outline" data-mk-diag="copy">复制诊断</button>' +
        '<button class="b3-button b3-button--outline" data-mk-diag="clear">清空记录</button>' +
        "</div>" +
        '<div class="math-keyboard-diag__stat b3-label__tip"></div>' +
        '<textarea class="b3-text-field fn__block math-keyboard-diag__out" readonly rows="6" ' +
        'style="font-size:11px;line-height:1.45;font-family:monospace;box-sizing:border-box" ' +
        'placeholder="点「复制诊断」后这里会显示同样的内容，可长按全选手动复制"></textarea>';
    host.appendChild(box);
    diagRoot = box;
    statEl = box.querySelector(".math-keyboard-diag__stat") as HTMLElement | null;
    outEl = box.querySelector(".math-keyboard-diag__out") as HTMLTextAreaElement | null;
    refreshStat();
    box.addEventListener("click", (e) => {
        const t = e.target as HTMLElement | null;
        const btn = t && t.closest ? t.closest("[data-mk-diag]") : null;
        const act = btn && btn.getAttribute("data-mk-diag");
        if (act === "copy") {
            doCopy();
        } else if (act === "clear") {
            doClear();
        }
    });
}

/* ---------- 生命周期 ---------- */

function listen(
    target: any,
    type: string,
    handler: EventListener,
    options?: boolean | AddEventListenerOptions
): void {
    target.addEventListener(type, handler, options);
    disposers.push(() => target.removeEventListener(type, handler, options));
}

/** 开启通用诊断；必须在 IME guard 初始化前调用，才能合流完整时间线。 */
export function installDiagnostics(settingsReader: SettingsReader): void {
    if (installed) {
        readSettings = settingsReader;
        return;
    }
    installed = true;
    readSettings = settingsReader;
    evts = [];
    dropped = 0;
    t0 = Date.now();

    listen(w, "siyuan-mobile-keyboard-change", (e: any) => {
        push("kbevt", String(e && e.detail), true);
    });
    listen(document, "focusin", (e) => push("fw", el2s(e.target as Element)), true);
    listen(document, "focusout", (e: any) => {
        push(
            "fo",
            el2s(e.target as Element) + " rel=" + el2s(e.relatedTarget as Element | null)
        );
    }, true);
    listen(document, "pointerdown", (e) => {
        const t = e.target as HTMLElement | null;
        if (!t || !t.closest) {
            return;
        }
        let zone = "out";
        if (t.closest(".math-keyboard-container")) {
            zone = "kb";
        } else if (t.closest(".math-keyboard-panel")) {
            zone = "panel";
        } else if (t.closest("td,th,.table__cell,.table__cell-editor")) {
            zone = "cell";
        } else if (t.closest(".protyle-wysiwyg")) {
            zone = "edit";
        }
        // 公式键盘每次按键都是 pointerdown，不记高频键盘区事件。
        if (zone !== "kb") {
            push("pd", zone + " " + el2s(t), zone === "cell");
        }
    }, true);

    for (const [name, code] of Object.entries(DIAG_RELAY_EVENTS)) {
        const handler = (e: any) => push(code, String((e && e.detail) || ""));
        listen(document, name, handler);
    }

    push("boot", "v" + DIAG_VERSION + " " + el2s(document.activeElement), true);
    wrapVk();
    tickTimer = window.setInterval(tick, 200);
}

/** 停止全部采集并清空本次日志；不影响公式会话与持久化。 */
export function uninstallDiagnostics(): void {
    unmountDiagnosticsPanel();
    if (!installed) {
        return;
    }
    installed = false;
    if (tickTimer !== null) {
        window.clearInterval(tickTimer);
        tickTimer = null;
    }
    while (disposers.length) {
        const dispose = disposers.pop()!;
        try {
            dispose();
        } catch (e) {
            // 继续清理其余资源。
        }
    }
    unwrapVk();
    evts = [];
    dropped = 0;
    readSettings = () => ({});
}
