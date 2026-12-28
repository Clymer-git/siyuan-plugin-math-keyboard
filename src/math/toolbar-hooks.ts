import { isMobile } from "../utils";
import type { ImeGuardShared } from "./ime-guard";

export interface ToolbarHooksDeps {
    emitDiag: (name: string, detail?: string) => void;
    isInitialized: () => boolean;
    imeGuardShared: ImeGuardShared;
}

let toolbarHooksDeps: ToolbarHooksDeps | null = null;

export function configureSharedToolbarHooks(deps: ToolbarHooksDeps) {
    toolbarHooksDeps = deps;
}

function emitDiag(name: string, detail = "") {
    toolbarHooksDeps?.emitDiag(name, detail);
}

export type LatestShow = {
    protyle: any;
    toolbar: any;
    renderElement: Element;
    at: number;
};
export type SharedCloseHandler = (
    tb: any,
    original: (...args: any[]) => any,
    patched: (...args: any[]) => any,
    args: any[]
) => { handled: boolean; ret?: any };
export type SharedClosePatch = {
    tb: any;
    original: (...args: any[]) => any;
    patched: (...args: any[]) => any;
};

export type SharedToolbarPrototypePatch = {
    showRender: { original: (...args: any[]) => any; patched: (...args: any[]) => any };
    setInlineMark?: { original: (...args: any[]) => any; patched: (...args: any[]) => any };
};
const sharedToolbarPrototypePatches = new Map<object, SharedToolbarPrototypePatch>();
const sharedCloseCallbacks = new WeakSet<object>();
const sharedClosePatches = new WeakMap<object, SharedClosePatch>();



export const hooksState: {
    latestShow: LatestShow | null;
    activeCloseHandler: SharedCloseHandler | null;
} = {
    latestShow: null,
    activeCloseHandler: null,
};
let sharedShowRenderProtos = new WeakSet<object>();
let sharedSetInlineMarkProtos = new WeakSet<object>();

/** 给当前原生子面板关闭回调安装一次共享转发器，并返回可追踪的补丁身份。 */
export function hookSharedCloseOn(tb: any): SharedClosePatch | null {
    if (!tb) {
        return null;
    }
    const existing = sharedClosePatches.get(tb);
    if (existing && tb.subElementCloseCB === existing.patched) {
        return existing;
    }
    const cur = tb.subElementCloseCB;
    if (typeof cur !== "function" || sharedCloseCallbacks.has(cur)) {
        return null;
    }
    // 只标记包装函数；恢复后的原生回调必须允许在可见面板重建时重新包装。
    const patched = function (...args: any[]) {
        const handler = hooksState.activeCloseHandler;
        if (handler) {
            const result = handler(tb, cur, patched, args);
            if (result.handled) {
                return result.ret;
            }
        }
        return cur.apply(tb, args);
    };
    sharedCloseCallbacks.add(patched);
    tb.subElementCloseCB = patched;
    const patch = { tb, original: cur, patched };
    sharedClosePatches.set(tb, patch);
    emitDiag(
        "mk:close-hook",
        "ok lite=" + (tb.protyle && tb.protyle.lite ? 1 : 0)
    );
    return patch;
}

/**
 * 「伴随 UI」判定（v0.4.6）：移动端快捷工具条 / 思源自带键盘工具条。
 *
 * v0.4.5 现场日志里，点一下工具条上的按钮（`pd out span.sy-mb-item-text`）
 * 之后 128ms 面板就被 `fn__none`、接着 `vk.hide()` —— 用户看到的是
 * 「面板刚打开、还没点到里面的功能，公式键盘就被提前关闭了」。
 *
 * 链路是三处各自把工具条当成「编辑器外面」：
 *   1) `onDocPointerdown`：不在 .math-keyboard-* 内 → 立刻 vk.hide()
 *   2) `onPreGesture`：不在面板内 → allowCloseOnce()，思源随后关整个面板
 *   3) `onBlockClick`：IME 收起窗口内把落点拦掉（stopImmediatePropagation），
 *      工具条按钮于是「点了没反应」
 * 三处统一认这个选择器。工具条属于编辑辅助 UI，和公式面板是同一个任务上下文，
 * 点它不该等于「用户要离开公式编辑」。
 */
export const COMPANION_UI_SELECTOR = [
    // BlockBar（块捷坞）底栏 / 模板面板 / 日期时间选择器。
    // v0.4.6 逐条列举漏掉了面板里的 `.sy-mb-item` 行（日志 `pd out div.sy-mb-item`），
    // 改成前缀通配后，BlockBar 以后加任何 `.sy-mb-*` / `.sy-picker-*` 都自动覆盖。
    "[class*='sy-mb']",
    "[class*='sy-picker']",
    "#syMobileToolbar",
    "#syMobileToolbarSheet",
    "#syMobileToolbarPicker",
    // 思源自带键盘工具条
    "#keyboardToolbar",
].join(",");

export function isCompanionUi(t: Element | null): boolean {
    if (!t || !t.closest) {
        return false;
    }
    try {
        return !!t.closest(COMPANION_UI_SELECTOR);
    } catch (e) {
        return false;
    }
}

/**
 * 伴随 UI 里「真的需要键盘焦点」的控件（v0.4.7）。
 *
 * v0.4.6 对 `isCompanionUi` 一律不抢焦点，范围放得太宽：工具条上的按钮、
 * 面板里的列表行根本不需要焦点，焦点落在它们身上等于**离开了编辑器**，
 * 系统输入法据此收起 —— 表现就是「点一下工具栏，键盘体验被收起来了」。
 * 只有输入框这类控件才值得把焦点让出去。
 */
export function isCompanionEditable(t: Element | null): boolean {
    if (!t || !isCompanionUi(t)) {
        return false;
    }
    try {
        if ((t as any).isContentEditable === true) {
            return true;
        }
        const box = t.closest(
            "input, textarea, select, [contenteditable='true'], [contenteditable='']"
        );
        return !!box && !box.hasAttribute("readonly");
    } catch (e) {
        return false;
    }
}

/** 只接管数学 showRender，代码块等其他面板绝不进入公式会话。 */
export function isMathRenderElement(el: Element | null): boolean {
    if (!el || !el.getAttribute) {
        return false;
    }
    const types = (el.getAttribute("data-type") || "").split(/\s+/);
    return el.getAttribute("data-subtype") === "math" ||
        types.includes("inline-math") || types.includes("NodeMathBlock");
}

export function sharedCellDesc(block: Element | null, cell: Element): string {
    if (!block) {
        return "?";
    }
    try {
        return String(Array.from(block.querySelectorAll("td, th")).indexOf(cell));
    } catch (e) {
        return "?";
    }
}

/**
 * 找出本次行级公式应该插入的单元格。
 *
 * v0.4.4：**用户点过的那一格优先**。
 * Android 的 `<table contenteditable>` 里点一个空单元格不一定触发 selectionchange，
 * 于是 `shared.lastCellRange` 会停在上一个单元格上；旧逻辑优先用选区，公式就插到了
 * 「后一个单元格」（现场：点第 3 格、结果显示在第 4 格）。
 * 现在把 pointerdown 记下的单元格当成唯一权威信号，选区只在没有点击记录时兜底。
 */
function sharedPickTargetCell(block: HTMLElement): HTMLElement | null {
    const shared = toolbarHooksDeps!.imeGuardShared;
    const t = Date.now();
    const valid = (c: HTMLElement | null | undefined): c is HTMLElement =>
        !!c && c.isConnected && block.contains(c) && c.getClientRects().length > 0;

    // 1) 刚点过的单元格（pointerdown 是用户显式动作，比残留选区可靠）
    if (t - shared.lastCellAt < 20000 && valid(shared.lastCellEl)) {
        return shared.lastCellEl;
    }
    // 2) 最近一次落在单元格内的折叠选区
    const rec = shared.lastCellRange;
    if (rec && t - shared.lastCellRangeAt < 60000) {
        try {
            const sc = rec.startContainer;
            const el = sc.nodeType === 1 ? (sc as Element) : sc.parentElement;
            const c = el && el.closest
                ? (el.closest("td, th") as HTMLElement | null)
                : null;
            if (valid(c)) {
                return c;
            }
        } catch (e) {
            // ignore
        }
    }
    // 3) 表格被重渲染过（td 换成新节点）时，按块 id + 序号找回同一个格子
    if (shared.lastCellBlockId && shared.lastCellIdx >= 0 && t - shared.lastCellAt < 120000 &&
        shared.lastCellBlockId === (block.getAttribute("data-node-id") || "")) {
        try {
            const c = block.querySelectorAll("td, th")[shared.lastCellIdx] as
                HTMLElement | undefined;
            if (valid(c)) {
                return c as HTMLElement;
            }
        } catch (e) {
            // ignore
        }
    }
    return null;
}

/** range 停在 table 容器、或停在与用户点选不一致的单元格时，都拽回目标单元格。 */
function sharedFixRangeIntoSameCell(tb: any): boolean {
    const shared = toolbarHooksDeps!.imeGuardShared;
    let r: Range | null = null;
    try {
        r = (tb && tb.range) || null;
    } catch (e) {
        return false;
    }
    if (!r) {
        return false;
    }
    let startEl: Element | null = null;
    try {
        const sc = r.startContainer;
        startEl = sc.nodeType === 1 ? (sc as Element) : sc.parentElement;
    } catch (e) {
        return false;
    }
    if (!startEl || !startEl.closest) {
        return false;
    }
    const startCell = startEl.closest("td, th") as HTMLElement | null;
    const block = (startCell || startEl).closest(
        '[data-type~="NodeTable"]'
    ) as HTMLElement | null;
    if (!block) {
        return false;
    }
    const cell = sharedPickTargetCell(block);
    if (!cell) {
        // 只有「锚点在表格容器上」才算异常；已经在某个单元格里就按用户现场位置走。
        if (!startCell) {
            emitDiag("mk:range-fix", "miss");
        }
        return false;
    }
    // 与目标一致 → 用户点得准，不要自作聪明
    if (startCell === cell) {
        return false;
    }
    /* 桌面端用户可能是点完单元格再用方向键把光标挪到别的格子，那时选区才是最新意图；
     * 只有移动端（点选中一格、选区却残留上一格）才强制纠正。 */
    if (startCell && !isMobile) {
        return false;
    }
    /* v0.4.4：锚点虽然在某个 td 里，但不是用户刚点的那个 —— Android 表格的
     * 选区常常滞后一拍（点第 3 格、选区还在第 4 格），照旧插入就会「跑到后一格」。
     * 这里以用户最后一次点选为准，把 range 搬过去。 */
    try {
        const rec = shared.lastCellRange;
        if (rec && rec.collapsed && Date.now() - shared.lastCellRangeAt < 60000) {
            const sc = rec.startContainer;
            const el = sc.nodeType === 1 ? (sc as Element) : sc.parentElement;
            if (el && cell.contains(el)) {
                r.setStart(rec.startContainer, rec.startOffset);
                r.collapse(true);
                emitDiag(
                    "mk:range-fix",
                    "rec " + (startCell ? sharedCellDesc(block, startCell) : "out") +
                    ">" + sharedCellDesc(block, cell)
                );
                return true;
            }
        }
        const nr = document.createRange();
        nr.selectNodeContents(cell);
        nr.collapse(false);
        r.setStart(nr.startContainer, nr.startOffset);
        r.collapse(true);
        emitDiag(
            "mk:range-fix",
            "end " + (startCell ? sharedCellDesc(block, startCell) : "out") +
            ">" + sharedCellDesc(block, cell)
        );
        return true;
    } catch (e) {
        return false;
    }
}

/** 空公式已经插到 table 外时，趁尚未写入内容搬回目标单元格。 */
function sharedReparentIntoSameCell(node: HTMLElement): HTMLElement | null {
    try {
        if (node.closest("td, th") ||
            (node.getAttribute("data-content") || "").length) {
            return null;
        }
        const block = node.closest('[data-type~="NodeTable"]') as HTMLElement | null;
        if (!block || !block.contains(node)) {
            return null;
        }
        const cell = sharedPickTargetCell(block);
        if (!cell || cell.contains(node)) {
            return null;
        }
        cell.appendChild(node);
        emitDiag("mk:reparent", "cell=" + sharedCellDesc(block, cell));
        return cell;
    } catch (e) {
        return null;
    }
}

/**
 * 在插件初始化时安装一次。首次表格公式也发生在任何 inject 之前，因此不能再
 * 等到 injectEditor 内才挂钩。所有函数均为模块级，不持有某一轮会话的闭包。
 */
export function installSharedToolbarHooks() {
    if (!toolbarHooksDeps?.isInitialized()) {
        return;
    }
    try {
        const sy = (window as any).siyuan;
        const m = sy && sy.mobile;
        const ed = (m && (m.popEditor && m.popEditor.protyle ? m.popEditor : m.editor)) || null;
        const tb = ed && ed.protyle && ed.protyle.toolbar;
        if (!tb || typeof tb.showRender !== "function") {
            return;
        }
        const proto = Object.getPrototypeOf(tb);
        if (!proto || sharedShowRenderProtos.has(proto)) {
            return;
        }
        sharedShowRenderProtos.add(proto);
        const raw = (proto as any).showRender;
        const patchedShowRender = function (
            this: any,
            p: any,
            el: Element,
            ...rest: any[]
        ) {
            if (!isMathRenderElement(el)) {
                return raw.apply(this, [p, el, ...rest]);
            }
            try {
                if (sharedReparentIntoSameCell(el as HTMLElement)) {
                    const r = this && this.range;
                    if (r) {
                        r.setStartBefore(el);
                        r.collapse(true);
                    }
                }
            } catch (e) {
                // ignore
            }
            // 只记录，不转发给旧会话。新面板注入时再按 toolbar/panel 归属消费，
            // 从机制上避免旧会话把新公式误认成自己的回写目标。
            hooksState.latestShow = {
                protyle: p,
                toolbar: this,
                renderElement: el,
                at: Date.now(),
            };
            const ret = raw.apply(this, [p, el, ...rest]);
            try {
                hookSharedCloseOn(this);
            } catch (e) {
                // ignore
            }
            return ret;
        };
        (proto as any).showRender = patchedShowRender;
        const prototypePatch: SharedToolbarPrototypePatch = {
            showRender: { original: raw, patched: patchedShowRender },
        };
        sharedToolbarPrototypePatches.set(proto, prototypePatch);
        emitDiag("mk:show-hook", "ok proto=1");

        if (typeof (proto as any).setInlineMark === "function" &&
            !sharedSetInlineMarkProtos.has(proto)) {
            sharedSetInlineMarkProtos.add(proto);
            const rawSet = (proto as any).setInlineMark;
            const patchedSetInlineMark = function (
                this: any,
                p: any,
                type: string,
                action: string,
                ...rest: any[]
            ) {
                if (type === "inline-math") {
                    try {
                        sharedFixRangeIntoSameCell(this);
                    } catch (e) {
                        // ignore
                    }
                }
                return rawSet.apply(this, [p, type, action, ...rest]);
            };
            (proto as any).setInlineMark = patchedSetInlineMark;
            prototypePatch.setInlineMark = {
                original: rawSet,
                patched: patchedSetInlineMark,
            };
            emitDiag("mk:mark-hook", "ok proto=1");
        }
    } catch (e) {
        // ignore
    }
}

export function resetSharedToolbarHooks() {
    hooksState.latestShow = null;
    hooksState.activeCloseHandler = null;
    for (const [proto, patch] of sharedToolbarPrototypePatches) {
        if ((proto as any).showRender === patch.showRender.patched) {
            (proto as any).showRender = patch.showRender.original;
        }
        if (patch.setInlineMark &&
            (proto as any).setInlineMark === patch.setInlineMark.patched) {
            (proto as any).setInlineMark = patch.setInlineMark.original;
        }
    }
    sharedToolbarPrototypePatches.clear();
    sharedShowRenderProtos = new WeakSet<object>();
    sharedSetInlineMarkProtos = new WeakSet<object>();
}
