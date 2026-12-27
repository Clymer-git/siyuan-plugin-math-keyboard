import { MathfieldElement } from "mathlive";
import { KEYBOARD_LAYOUTS } from "./keyboard-layouts";
import { patchKeycapIcons } from "./keyboard-ui";
import { isMobile } from "./utils";
import { getSettings } from "./settings";
import { OCR_ENTRY_ICON } from "./ocr-icon";

/**
 * 运行时结构（按代码顺序）：
 * 1. 插件级共享状态与移动端 IME 守卫；
 * 2. MathLive 初始化、共享 toolbar 钩子与表格插入位置；
 * 3. 面板发现、重注入和桌面定位；
 * 4. injectEditor()：单次公式会话，内部依次管理输入同步、焦点恢复、
 *    目标定位、事务回写和清理。
 *
 * 共享钩子只安装一次；会话代次使旧延迟任务失效。调整结构时不得把共享钩子
 * 移回单次会话，也不得把 lite 回写改成普通 Protyle 事务。
 */

declare global {
    // eslint-disable-next-line no-var
    var mathVirtualKeyboard: any;
    // eslint-disable-next-line no-var
    var siyuan: any;
}

const FONTS_DIR = "/plugins/siyuan-plugin-math-keyboard/fonts/";

let initialized = false;
let activeCleanup: (() => void) | null = null;
// 布局 tab 的本地化标签（与 KEYBOARD_LAYOUTS 顺序一致），由 index.ts 按界面语言传入
let tabLabels = ["123", "Symbols", "ABC", "αβγ", "结构"];
let editLabels = { undo: "撤销", redo: "重做", paste: "粘贴", ocr: "公式识别" };
/**
 * 全局补丁的卸载入口：安装时登记，插件卸载时统一撤销。
 *
 * 覆盖安装后重载插件时，页面上的旧实例可能还留着监听、原型包装与全局钩子；
 * 新实例若再装一遍就会新旧叠加。所有全局副作用都必须成对登记，卸载时逐个还原。
 */
const globalPatchDisposers: Array<() => void> = [];
function registerGlobalPatch(dispose: () => void) {
    globalPatchDisposers.push(dispose);
}
function disposeGlobalPatches() {
    while (globalPatchDisposers.length) {
        const dispose = globalPatchDisposers.pop();
        try {
            dispose?.();
        } catch (e) {
            // 单个补丁还原失败不得阻断其余清理。
        }
    }
}
/** 记录被本插件改写过的全局键盘布局，卸载时还原。 */
let vkLayoutsBackup: { vk: any; layouts: any } | null = null;
let ocrLauncher: ((
    container: HTMLElement,
    onRecognized: (latex: string) => void,
    onInsert: (latex: string) => void,
    onClose: () => void
) => () => void) | null = null;

/* ── 块菜单任务切换（v0.6.3）──────────────────────────────────────────────
 *
 * 打开块菜单是一次明确的任务切换：公式面板、虚拟键盘与思源自己的「公式块」
 * 编辑弹窗都必须结束，任何 IME 保护窗口、close-hold 看护、按键哨兵或 rebind
 * 都不得把它们再拉回来。v0.6.4 起弹窗通过原生关闭按钮收尾，不绕过内容回写。
 *
 * v0.5.6 只在 document 的 click 捕获里认
 * `.protyle-gutters button[data-node-id]`。但 SiYuan 3.8.9 的 gutter 还有
 * 「框线点击转发」分支：落点是 `.protyle-gutters__line` button（无 data-node-id），
 * 菜单却仍会经 `activeBlockButton` 打开；同时 `toggleMenu → session.show →
 * fullscreen()` 是异步的，可能晚于 onPreGesture 的 800ms 会话放行窗口。
 * 这三条竞态叠加，现场就表现为「有时能收键盘、有时菜单和键盘重叠」。
 */
let blockMenuSwitchActive = false;
let blockMenuSwitchAt = 0;
let blockMenuWasVisible = false;
let blockMenuNoMenuTimer: any = null;
let blockMenuCloseTimer: any = null;
let blockMenuMaxTimer: any = null;
/** 块菜单入口触发的 vk.hide() 必须绕过 IME 收起窗口里的 hide 拦截。 */
let forceVkHide = false;

function isBlockMenuVisible(): boolean {
    const menu =
        document.getElementById("commonMenu") ||
        document.querySelector(".b3-menu--sheet.b3-menu--fullscreen[data-name]");
    if (!menu || menu.classList.contains("fn__none")) {
        return false;
    }
    const name = menu.getAttribute("data-name");
    return (
        (name === "block-single" || name === "block-multi") &&
        (menu.classList.contains("b3-menu--sheet") ||
            menu.classList.contains("b3-menu--fullscreen"))
    );
}

function isBlockMenuSwitch(): boolean {
    return blockMenuSwitchActive;
}

function clearBlockMenuSwitch() {
    if (!blockMenuSwitchActive) {
        return;
    }
    blockMenuSwitchActive = false;
    blockMenuWasVisible = false;
    clearTimeout(blockMenuNoMenuTimer);
    clearTimeout(blockMenuCloseTimer);
    clearTimeout(blockMenuMaxTimer);
    blockMenuNoMenuTimer = null;
    blockMenuCloseTimer = null;
    blockMenuMaxTimer = null;
    try {
        const w = window as any;
        if (typeof w.__mkResumeImeGuardAfterMenu === "function") {
            w.__mkResumeImeGuardAfterMenu();
        }
    } catch (e) {
        // ignore
    }
    emitDiag("mk:gutter-kb", "switch-end");
}

function enterBlockMenuSwitch(reason: string): boolean {
    const first = !blockMenuSwitchActive;
    blockMenuSwitchActive = true;
    blockMenuSwitchAt = Date.now();
    if (first) {
        emitDiag("mk:gutter-kb", "switch " + reason);
    }
    clearTimeout(blockMenuNoMenuTimer);
    clearTimeout(blockMenuCloseTimer);
    clearTimeout(blockMenuMaxTimer);
    // 点了块标但菜单没出现（折叠/加号等被排除后的边角路径）：尽快把守卫还回去。
    blockMenuNoMenuTimer = setTimeout(() => {
        if (!isBlockMenuVisible()) {
            clearBlockMenuSwitch();
        }
    }, 1500);
    // 菜单一直不关时不能让守卫无限期停用；菜单关闭边沿会提前清理。
    blockMenuMaxTimer = setTimeout(() => {
        if (!isBlockMenuVisible()) {
            clearBlockMenuSwitch();
        }
    }, 6000);
    const w = window as any;
    try {
        if (first && typeof w.__mkCancelImeGuardForMenu === "function") {
            w.__mkCancelImeGuardForMenu(reason);
        }
    } catch (e) {
        // ignore
    }
    try {
        const hook = w.__mkOnBlockMenuSwitch;
        if (first && hook && typeof hook.run === "function") {
            hook.run(reason);
        }
    } catch (e) {
        // ignore
    }
    // 会话钩子先 flush 内容与停用恢复窗口，再走原生关闭按钮收掉公式弹窗。
    if (first) {
        closeMathPanelForBlockMenu(reason);
    }
    return first;
}

/**
 * 块菜单切换时关闭思源自己的「公式块」编辑弹窗。
 *
 * 只 `vk.hide()` 会让 `.protyle-util` 面板继续留在屏幕上。这里点击面板标题栏
 * 的真实关闭按钮，走 SiYuan 的 `closeRender() → hideElements(["util"]) →
 * subElementCloseCB` 原生路径：内容由 closeHandler 回写，hideObserver 再触发
 * 插件 cleanup 拆掉 math-field / 键盘 DOM。不能直接给面板加 fn__none，
 * 那会绕过公式回写并留下半死会话。
 */
function closeMathPanelForBlockMenu(reason: string): boolean {
    const injected = document.querySelector(
        ".protyle-util:not(.fn__none) .math-keyboard-panel"
    );
    const root = injected
        ? (injected.closest(".protyle-util") as HTMLElement | null)
        : null;
    if (!root || !root.isConnected || root.classList.contains("fn__none")) {
        return false;
    }
    const closeButton = root.querySelector(
        '.block__icons button[data-type="close"]'
    ) as HTMLElement | null;
    if (!closeButton) {
        return false;
    }
    try {
        closeButton.click();
        emitDiag("mk:gutter-kb", "panel-close " + reason);
        return true;
    } catch (e) {
        emitDiag("mk:gutter-kb", "panel-close-error " + String(e));
        return false;
    }
}

function hideMathKeyboardForBlockMenu(reason: string) {
    const first = enterBlockMenuSwitch(reason);
    const hideOnce = () => {
        const vk = window.mathVirtualKeyboard;
        if (!vk || typeof vk.hide !== "function") {
            return false;
        }
        forceVkHide = true;
        try {
            vk.hide();
            return true;
        } catch (e) {
            emitDiag("mk:gutter-kb", "error " + String(e));
            return false;
        } finally {
            forceVkHide = false;
        }
    };
    const ok = hideOnce();
    if (first) {
        emitDiag("mk:gutter-kb", "hide " + reason + " ok=" + (ok ? 1 : 0));
    }
    /* fullscreen() 的 sheet 与 MathLive 状态都可能是异步定型；短窗口内再压几次，
     * 但只在菜单切换仍生效时执行，菜单一关立刻停止。 */
    if (first) {
        [60, 180, 420].forEach((ms) => {
            setTimeout(() => {
                if (!isBlockMenuSwitch()) {
                    return;
                }
                hideOnce();
            }, ms);
        });
    }
}

/**
 * 移动端：临时禁用点击区域最近的 contenteditable="true" 祖先。
 * 系统键盘是 WebView 原生唤起：点击落在 contenteditable 编辑区（protyle-wysiwyg
 * 根元素即 contenteditable="true"，见 wysiwyg/index.ts:420）时自动弹出，与 JS 无关，
 * 故拦 JSAndroid 桥接/textarea 焦点均无效。pointerdown 捕获阶段把它临时设为 false，
 * WebView 默认行为检测到不可编辑便不弹键盘；随后恢复。
 */
let ceRestore: (() => void) | null = null;
let ceTimer: any = null;

/* ── 表格单元格「插入位置」锚点（v0.4.1）────────────────────────────────
 *
 * 症状：表格里插入行级公式，内容能写进去了，但公式跑到**表格外面**，
 * 与 `<table>` 并列挂在表格块 div 上（删表格时一起没了，看起来像在表内）。
 *
 * 原因在思源这一句：
 *     toolbar/index.ts:1310   this.range.insertNode(newNodes[i])
 * 插入点就是 `protyle.toolbar.range` 的起点。Android WebView 里
 * `<table contenteditable="true">` 的选区锚点经常停在 `<table>` 元素本身
 * （不是 td/th 里的文本节点），于是 `insertNode` 把它插成了 table 的兄弟节点。
 *
 * 对策：点单元格 / 选区落进单元格时就记下锚点，`setInlineMark` 之前如果发现
 * range 停在表格容器上，就把它拽回单元格里。见 fixRangeIntoSameCell()。
 */
let lastCellEl: HTMLElement | null = null;
let lastCellAt = 0;
let lastCellRange: Range | null = null;
let lastCellRangeAt = 0;
/* 表格被重渲染时 td 会被整体换掉，元素引用失效；同时记下「块 id + 单元格序号」，
 * 以便在同一个表格里把同一个格子找回来（v0.4.4）。 */
let lastCellBlockId = "";
let lastCellIdx = -1;

/**
 * 键盘生命周期不变量：
 * - mathVirtualKeyboardPolicy 必须同时写 JS 属性与 HTML attribute，阻止 MathLive
 *   在焦点抖动时自动收起。
 * - 不得按会话状态全局否决 vk.hide()；用户点击 MathLive 折叠键必须始终有效。
 * - 仅允许 IME guard 在收起系统输入法后的短暂假点击窗口内拦截 hide。
 */

function rememberCellIndex(cell: HTMLElement) {
    try {
        const block = cell.closest('[data-type~="NodeTable"]');
        if (!block) {
            return;
        }
        lastCellBlockId = block.getAttribute("data-node-id") || "";
        lastCellIdx = Array.prototype.indexOf.call(
            block.querySelectorAll("td, th"),
            cell
        );
    } catch (e) {
        // ignore
    }
}
function temporarilyDisableContentEditable(target: HTMLElement) {
    const editable = target.closest(
        '[contenteditable="true"]'
    ) as HTMLElement | null;
    if (!editable) {
        return;
    }
    if (ceRestore) {
        ceRestore();
        ceRestore = null;
    }
    const orig = editable.getAttribute("contenteditable");
    editable.setAttribute("contenteditable", "false");
    ceRestore = () => {
        if (orig !== null) {
            editable.setAttribute("contenteditable", orig);
        } else {
            editable.removeAttribute("contenteditable");
        }
    };
    clearTimeout(ceTimer);
    ceTimer = setTimeout(() => {
        if (ceRestore) {
            ceRestore();
            ceRestore = null;
        }
    }, 1000);
}

/**
 * 移动端 IME 守卫：只处理系统输入法与公式会话的边界，不拥有公式内容。
 *
 * 当前不变量：
 * 1. 公式会话接管输入后，无论 IME 是 resize 型还是 overlay 型都必须退出，
 *    屏幕上只保留公式键盘。resize 型虽然会缩短视口、让两层键盘上下排列，
 *    但仍然是两套输入界面同时占据屏幕，不能再以「没有覆盖」为由跳过。
 * 2. bridge.hideKeyboard() 可能触发思源 closeSubElement 并清除 WebView 焦点。
 *    调用前必须布置面板保护窗口；关闭回调由 close-hold 拦截，IME 离开后再恢复
 *    WebView focusable 与 math-field / Shadow DOM 深度焦点，空公式不得被误删。
 * 3. IME 出现/消失两个边沿都要布置短暂保护，拦截 WebView 补发的假 click，
 *   但不能拦截块菜单、快捷工具条或公式键盘的真实操作。
 * 4. 面板 DOM 是复用单例；隐藏不等于移除。面板仍在而注入内容丢失时，
 *   通过 reattachCurrentPanel() 有上限地恢复，不让旧会话无限重生。
 * 5. 块菜单是明确的任务切换。切换生效期间所有 IME 边沿保护、面板复活、
 *    焦点与键盘恢复一律停手；vk.hide() 也绕过 hide 拦截窗口。
 */
function installMobileImeGuard() {
    if (!isMobile) {
        return;
    }
    const w = window as any;
    const bridge: any = w.JSAndroid || w.JSHarmony;
    if (!bridge || typeof bridge.hideKeyboard !== "function") {
        return;
    }
    if (w.__mkImeGuardV3) {
        return;
    }
    w.__mkImeGuardV3 = true;

    /* 卸载可逆：本函数注册的所有监听统一挂在一个 AbortController 上，
     * 插件卸载时 abort() 一次性撤销，避免重载后新旧守卫叠加。 */
    let guardAbort: (() => void) | null = null;
    let guardSignal: AbortSignal | undefined;
    if (typeof AbortController !== "undefined") {
        const controller = new AbortController();
        guardSignal = controller.signal;
        guardAbort = () => controller.abort();
    }
    const guardOpts = (capture: boolean): AddEventListenerOptions => {
        const opts: AddEventListenerOptions = { capture };
        if (guardSignal) {
            opts.signal = guardSignal;
        }
        return opts;
    };
    /** 被本守卫包装过 hide() 的全局键盘对象，卸载时还原。 */
    let guardedVk: any = null;

    /** 最近一次点中表格单元格（含 .table__cell-editor）的时间戳 */
    let lastTableTouchAt = 0;
    /** 本次面板会话里已经收起过几次（上限 2，防止抖动循环） */
    let execCount = 0;
    /** 上一次真正执行的时间，用于去抖 */
    let lastExecAt = 0;
    /** 面板会话监视器（60ms）：同时看「输入法出现」与「输入法消失」两个边沿 */
    let panelTimer: any = null;
    /** 上一拍输入法是否在场（用于识别边沿） */
    let sawIme = false;
    /** 本次面板打开的时刻 */
    let openedAt = 0;
    /** 最近一次收起输入法的时刻（用来区分输入法是 guard 收的还是用户收的） */
    let collapsedAt = 0;
    /** 原生 hideKeyboard 曾把 WebView 设为不可聚焦；IME 真正离开前保持待恢复状态。 */
    let focusableRestorePending = false;
    /** 自愈次数上限（面板还在、注入内容被拆掉时重新注入） */
    let reattachLeft = 3;
    /** 收起窗口的截止时间；窗口内屏蔽 hide() 噪声 */
    let guardUntil = 0;
    /** 假 click 拦截窗口：IME 收起后 WebView 会补发一次 click，落点不在面板内 */
    let blockUntil = 0;
    /** 面板复活窗口：比 guardUntil 长，覆盖"隐藏→复活→再隐藏"的多次抖动 */
    let resurrectUntil = 0;
    let panelClassObserver: MutationObserver | null = null;
    let panelRef: HTMLElement | null = null;
    let resurrectLeft = 0;

    const now = () => Date.now();

    const kbBarVisible = () => {
        const el = document.getElementById("keyboardToolbar");
        if (!el || el.classList.contains("fn__none")) {
            return false;
        }
        const r = el.getBoundingClientRect();
        return r.height > 2 && r.bottom > 0;
    };

    const kbVisible = () =>
        !!document.querySelector(
            ".math-keyboard-container .ML__keyboard.is-visible"
        );

    const dbg = (act: string, extra?: string) => {
        if (!getSettings().diagnosticsEnabled) {
            return;
        }
        // 直接进入可选诊断通道，不再维护 window.__mkImeLog 隐式全局缓存。
        emitDiag(
            "mk:ime",
            act + (extra ? " " + extra : "") +
            " bar=" + (kbBarVisible() ? 1 : 0) +
            " kb=" + (kbVisible() ? 1 : 0)
        );
    };

    const findPanel = () =>
        document.querySelector(".protyle-util .math-keyboard-panel") as
            | HTMLElement
            | null;

    const utilOf = (p: HTMLElement) =>
        p.closest(".protyle-util") as HTMLElement | null;

    const panelOpen = (p: HTMLElement | null) => {
        if (!p || !p.isConnected) {
            return false;
        }
        const util = utilOf(p);
        if (!util) {
            return false;
        }
        if (util.classList.contains("fn__none")) {
            return false;
        }
        try {
            return getComputedStyle(util).display !== "none";
        } catch (e) {
            return true;
        }
    };

    /** 表格场景：面板出现前 15s 内点过表格单元格 */
    const inTableScene = () =>
        lastTableTouchAt > 0 && now() - lastTableTouchAt < 15000;

    /** 无输入法时的视口高度（历史最大值，作为「输入法把视口顶矮」的基准） */
    let baseH = 0;
    /** 与 baseH 同一次测量到的视口宽度，用于识别横竖屏切换 */
    let baseW = 0;
    const vpH = () => {
        try {
            return Math.round(
                (w.visualViewport && w.visualViewport.height) ||
                    w.innerHeight ||
                    0
            );
        } catch (e) {
            return 0;
        }
    };
    const vpW = () => {
        try {
            return Math.round(
                (w.visualViewport && w.visualViewport.width) ||
                    w.innerWidth ||
                    0
            );
        } catch (e) {
            return 0;
        }
    };
    /**
     * 校准基准高度。只在面板关闭、键盘不可见时调用。
     * 注意横竖屏切换后旧基准失效（812 的竖屏基准会让横屏恒判"被顶矮"），
     * 所以方向一变就重置，而不是继续取最大值。
     */
    const calibrate = () => {
        const h = vpH();
        if (h <= 0) {
            return;
        }
        const wd = vpW();
        if (baseH > 0 && wd > h !== baseW > baseH) {
            baseH = h;
            baseW = wd;
            return;
        }
        if (h > baseH) {
            baseH = h;
            baseW = wd;
        }
    };
    calibrate();
    /** 视口是否被输入法顶矮 —— 本机实测：IME 弹出时 812 → 473，收起回 812 */
    const vpShrunk = (refH?: number) => {
        const b = refH && refH > 0 ? refH : baseH;
        const h = vpH();
        return b > 0 && h > 0 && h < b - 80;
    };

    /**
     * 输入法是否真的在场。
     *
     * v0.1.9 的日志给了硬证据：
     *   IME 在   → h=473（bar 稍后变 1）
     *   IME 不在 → h=812 / bar=0
     * 而旧判据里的「刚点过单元格 3s 内」会把「输入法早就不在了」也判成在场：
     * 日志里 +18454 点了单元格、+20679 才开面板（2.2s），于是面板明明没有层叠，
     * 也被强行收了一次键盘 —— 白白把 WebView 踢出焦点链（见 restoreFocusable 注释）。
     */
    const imePresent = (refH?: number) => kbBarVisible() || vpShrunk(refH);

    /**
     * 输入法是否**盖在**公式键盘上面（overlay 型）。
     *
     * v0.2.9：这是「要不要收键盘」的唯一判据，也是整条回写链路的生死线。
     *
     *   resize 型（本机 Android 15 实测）：输入法弹出时 innerHeight 812 → 473。
     *     `.math-keyboard-container--bottom` 是 `position:fixed; bottom:0`，
     *     视口一矮它就自动贴到输入法上沿，不需要任何人帮忙。
     *     此时去收键盘 = 白送一条 closeSubElement → 空公式被 outerHTML 换成 <wbr>。
     *
     *   overlay 型：视口不变，输入法浮在内容之上，会直接盖住公式键盘 → 必须收。
     *
     * 用 `!vpShrunk()` 而不是「看有没有工具栏」来判：日志里出现过
     * `bar 1 | h=812`（输入法已走、工具栏还没收的过渡帧），拿工具栏判会误收。
     */
    const imeOverlaysKeyboard = (refH?: number) =>
        imePresent(refH) && !vpShrunk(refH);

    /**
     * 收起输入法后把 WebView 的「可聚焦」还回去。
     *
     * JSAndroid.hideKeyboard() 内部除了收键盘，还会
     * setWebViewFocusable(false) → setFocusable(false) + clearFocus()（Utils.java:167-173）。
     * WebView 被踢出焦点链之后，math-field 即使拿到 DOM 焦点也收不到输入 ——
     * 这正是 v0.1.9 日志里「公式键盘留住了，但点键完全没反应」的直接原因。
     *
     * 恢复前必须先 blur 掉活动元素：Utils.setWebViewFocusable(true) 会 requestFocus()，
     * 若此刻 DOM 里还有可编辑元素在焦点上，输入法会被立刻请回来（v0.1.6 的坑）。
     */
    const restoreFocusable = (tag: string) => {
        if (isBlockMenuSwitch()) {
            return;
        }
        if (imePresent()) {
            // 不能就此放弃：某些 ROM 的 keyboardToolbar / 视口恢复晚于 1200ms，
            // 等 watcher 的 ime-gone 边沿还必须再补一次，否则 DOM focus 也收不到按键。
            focusableRestorePending = true;
            dbg("focusable-pending", tag);
            return;
        }
        const ae = document.activeElement as HTMLElement | null;
        // 公式面板/虚拟键盘上的焦点不要去动：那里已经过了「不唤起 IME」的处理
        // （inner textarea 只读 + inputmode=none），blur 掉只会把输入打断。
        const inPanel = !!(ae && ae.closest &&
            ae.closest(".protyle-util, .math-keyboard-container"));
        try {
            if (ae && ae !== document.body && ae !== document.documentElement && !inPanel) {
                ae.blur();
            }
        } catch (e) {
            // ignore
        }
        try {
            if (typeof bridge.setWebViewFocusable === "function") {
                bridge.setWebViewFocusable(true);
                focusableRestorePending = false;
                dbg("focusable", tag);
            } else {
                return;
            }
        } catch (e) {
            return;
        }
        /* v0.5.1：`setWebViewFocusable(true)` 内部是 requestFocus() + setFocusable(true)，
         * 它会把 WebView 的焦点链整体重置一次 —— **正落在 math-field 上的 DOM 焦点会被
         * 顺手清掉**。现场日志（v0.5.0）：
         *
         *     +45501 close-hold len=0
         *     +45502 g:focusable hold      ← 我们自己调的
         *     +45503 fo math-field rel=-   ← 1ms 后焦点没了，之后怎么 focus 都回不来
         *     +45505 input-restore blur0 act=body
         *
         * 而「关掉键盘再打开」之所以有效，本质就是重新走了一遍这里 + 之后重新 focus。
         * 所以：进来时焦点在面板里，出去时必须还是它。丢了就当场补回来（含 blur 复位）。 */
        const needsDeepFocus = !!(ae && ae.tagName === "MATH-FIELD");
        const focusRestored = () => {
            if (!ae || document.activeElement !== ae) return false;
            /* math-field 的宿主焦点只是外壳；Shadow DOM 内也要有接收元素，
             * 否则虚拟键盘仍没有派收目标。 */
            return !needsDeepFocus || !!ae.shadowRoot?.activeElement;
        };
        if (inPanel && ae && !focusRestored()) {
            let ok = false;
            const deepTarget = () => {
                if (!needsDeepFocus) return ae;
                return (ae.shadowRoot?.querySelector(
                    ".ML__keyboard-sink, [part='keyboard-sink'], textarea"
                ) as HTMLElement | null) || ae;
            };
            try {
                deepTarget().focus({ preventScroll: true });
                ok = focusRestored();
                if (!ok) {
                    /* MathLive 的字段在 focus 状态没复位时会「假接受」——先 blur 再 focus。 */
                    try { ae.blur(); } catch (e) { /* ignore */ }
                    deepTarget().focus({ preventScroll: true });
                    ok = focusRestored();
                }
            } catch (e) {
                // ignore
            }
            if (!ok) {
                /* 补不回来就把标记立起来，让 watcher 下一拍（60ms）再试，
                 * 而不是把这半死的状态留给后面每一次按键。 */
                focusableRestorePending = true;
            }
            dbg("focusable-back", (ok ? "ok" : "fail") + " " + tag);
        }
    };
    /* close-hold 的恢复窗口也要用同一条「确认输入法已离开再还焦点」的规则，
     * 但它在另一个闭包里 —— 用 window 上的钩子暴露一个入口，避免复制一份判据。 */
    w.__mkRestoreFocusable = restoreFocusable;

    const restore = (p: HTMLElement, tag: string) => {
        if (isBlockMenuSwitch() || !panelOpen(p)) {
            return;
        }
        const mf = p.querySelector("math-field") as any;
        if (mf && (document.activeElement !== mf || !mf.shadowRoot?.activeElement)) {
            try {
                const sink = mf.shadowRoot?.querySelector(
                    ".ML__keyboard-sink, [part='keyboard-sink'], textarea"
                );
                (sink || mf).focus({ preventScroll: true });
                dbg("refocus", tag + " deep=" + (mf.shadowRoot?.activeElement ? 1 : 0));
            } catch (e) {
                // ignore
            }
        }
        if (!kbVisible()) {
            try {
                w.mathVirtualKeyboard?.show();
                dbg("rekeyboard", tag);
            } catch (e) {
                // ignore
            }
        }
    };

    // 1) 记录「单元格/表格」点击（capture，尽可能早）
    //
    // ⚠️ v0.2.4 起这里不再只认 td/th。
    // 3.8.9 的表格富单元格编辑器（.table__cell-editor）在移动端会被搬到
    // document.body 上（tableCellRichEditor.ts:275-279），它的 protyle-wysiwyg
    // 里渲染的行级公式**不再有 td 祖先** —— 实测日志里 `pd edit span.katex-base`
    // 就是这么来的（zone 从 cell 掉成了 edit），于是 table 场景判成 0、
    // guard 全程不出手，系统输入法就一直压在公式键盘上面。
    // 现在把「单元格编辑器 / 单元格 / 表格块」都算进去。
    document.addEventListener(
        "pointerdown",
        (e) => {
            const t = e.target as HTMLElement | null;
            if (!t || !t.closest) {
                return;
            }
            const cell = t.closest(
                "td, th, .table__cell, .table__cell-editor"
            );
            const inTable =
                cell ||
                t.closest(".table__container") ||
                t.closest('[data-type="NodeTable"]');
            if (inTable && t.closest(".protyle")) {
                if (!lastTableTouchAt) {
                    dbg("cell-scene", elDesc(inTable as Element));
                }
                lastTableTouchAt = now();
            }
            // v0.4.1：记下用户真正点中的单元格。下面 setInlineMark 前会用到它，
            // 把停在 <table> 上的 range 拽回单元格，否则行级公式会被插到表格外面。
            const realCell = t.closest("td, th") as HTMLElement | null;
            if (realCell) {
                lastCellEl = realCell;
                lastCellAt = Date.now();
                rememberCellIndex(realCell);
            }
        },
        guardOpts(true)
    );

    // 1.5) 记录「落在单元格内的折叠选区」（v0.4.1）
    //
    // pointerdown 只告诉我们「点了哪个单元格」，不知道点在单元格里的哪个位置。
    // 用户点完单元格后 selection 会更新，这里把那一刻的 range 拷一份 —— 它就是
    // 行级公式应该插进去的精确位置。锚点落在 <table> 时不记（那种情况交给
    // lastCellEl 的「单元格末尾」兜底）。
    document.addEventListener("selectionchange", () => {
        try {
            const sel = document.getSelection();
            if (!sel || !sel.rangeCount) {
                return;
            }
            const r = sel.getRangeAt(0);
            if (!r.collapsed) {
                return;
            }
            const sc = r.startContainer;
            const el = sc.nodeType === 1 ? (sc as Element) : sc.parentElement;
            if (!el || !el.closest) {
                return;
            }
            const cell = el.closest("td, th") as HTMLElement | null;
            if (!cell || !cell.isConnected) {
                return;
            }
            lastCellRange = r.cloneRange();
            lastCellRangeAt = Date.now();
            // 注意：这里**不**覆盖 lastCellEl / lastCellAt —— 点选单元格才是用户
            // 的显式意图，选区更新（可能是思源回填的旧 range）不能把它顶掉。
            rememberCellIndex(cell);
        } catch (e) {
            // ignore
        }
    }, guardOpts(false));

    // 2) 掐掉 IME 收起时 WebView 补发的「假 click」——这是真正的凶手。
    //    思源 mobile/index.ts:136-138 有一个全局冒泡监听：
    //        if (document.contains(event.target) && !hasClosestByClassName(event.target, "protyle-util")) {
    //            hideAllElements(["util"]);
    //        }
    //    只要 click 落点不在 .protyle-util 内，整个公式面板就被 hideAllElements 隐藏，
    //    紧接着插件的 hideObserver 判定"面板已关闭" → cleanup() 把 math-field 与键盘
    //    DOM 一并删除。此后再 show() 也没用，面板已经空了 —— 这就是"收系统输入法的
    //    同时公式键盘也一起没了、怎么都打不开"的完整链路（v0.1.7 实测日志已复现）。
    //    IME 收起的一瞬间 WebView 会补发一次 touch/click，落点恰好不在面板内。
    //    在 window 捕获阶段拦住它：stopPropagation 之后，window 冒泡阶段的全局监听
    //    就收不到了。面板内（含底部模式下挂在 body 上的键盘）的真实点击一律放行。
    const onBlockClick = (e: Event) => {
        // 块菜单切换期间放行真实点击，否则 window 捕获会先于 gutter 的 click
        // 把菜单入口 stopImmediatePropagation 掉。
        if (isBlockMenuSwitch()) {
            return;
        }
        if (now() > blockUntil) {
            return;
        }
        const t = e.target as Element | null;
        if (
            t && t.closest &&
            (t.closest(".protyle-util") ||
                t.closest(".math-keyboard-container") ||
                // 思源自己的浮层（菜单 / 对话框 / 底部工具条）一律放行：
                // 收起输入法后用户很可能马上就去点它们，误拦会显得"点不动"
                t.closest(".b3-menu") ||
                t.closest(".b3-dialog") ||
                t.closest(".mobile-bottom-bar") ||
                // 块标与框线按钮同样放行：它们是真实的菜单入口。
                t.closest(".protyle-gutters") ||
                // v0.4.6：快捷工具条同样放行，否则收起 IME 后第一下点按钮会被
                // stopImmediatePropagation 吃掉，表现成「点了没反应」。
                t.closest(COMPANION_UI_SELECTOR) ||
                t.closest(".layout__dock"))
        ) {
            return;
        }
        try {
            e.stopPropagation();
            e.stopImmediatePropagation();
        } catch (err) {
            // ignore
        }
        dbg("block-click", elDesc(t));
    };
    window.addEventListener("click", onBlockClick, guardOpts(true));

    // 3) 屏蔽收起窗口内的 vk.hide() 噪声。
    //    IME 收起会让 WebView 补发一次 touch/click，落到 document 上时
    //    injectEditor 里"点面板外收起键盘"那套逻辑会把公式键盘 hide 掉 ——
    //    这正是 v0.1.6 里"收键盘的同时公式键盘也没了"的直接原因。
    const ensureHideGuard = () => {
        const vk = w.mathVirtualKeyboard;
        if (!vk || typeof vk.hide !== "function" || vk.__mkHideGuarded) {
            return;
        }
        const rawHide = vk.hide;
        vk.hide = function (...args: any[]) {
            // 块菜单是用户明确要离开公式输入，不能让 IME 假点击窗口把 hide 拒掉。
            if (now() < guardUntil && !forceVkHide && !isBlockMenuSwitch()) {
                dbg("block-hide");
                return;
            }
            /* v0.5.0：这里**只**保留上面那 1~2s 的「收 IME 假点击」窗口。
             * v0.4.8 曾在这里按会话状态拦截所有 hide，连键盘自己的折叠按钮
             * 都被拒；现已删除 —— 用户主动收键盘必须立刻生效。 */
            return rawHide.apply(this, args);
        };
        vk.__mkHideGuarded = true;
        vk.__mkRawHide = rawHide;
        guardedVk = vk;
    };
    // 设置阶段不一定能拿到 mathVirtualKeyboard（MathLive 可能晚一拍初始化），
    // 所以 collapse() 里还会再补一次，避免整段守卫静默失效。
    ensureHideGuard();

    /**
     * 打开「保护窗口」。输入法收起的瞬间 WebView 会补发一次 touch/click，
     * 落点不在 .protyle-util 内 → 思源全局 click 会 hideAllElements(["util"])。
     * 这里同时布三道防线：
     *   blockUntil      期间拦掉面板/键盘之外的 click（就是那个假 click）
     *   resurrectUntil  期间面板被瞬时 fn__none 就撤掉（最多 3 次）
     *   guardUntil      期间屏蔽 vk.hide()（点键盘外收起键盘那段逻辑）
     * 三条都是「取较晚者」，多次调用只会延长，不会互相截断。
     */
    const armWindows = (
        p: HTMLElement,
        tag: string,
        blockMs: number,
        resurrectMs: number
    ) => {
        if (isBlockMenuSwitch()) {
            return;
        }
        blockUntil = Math.max(blockUntil, now() + blockMs);
        resurrectUntil = Math.max(resurrectUntil, now() + resurrectMs);
        resurrectLeft = Math.max(resurrectLeft, 3);
        ensureHideGuard();
        if (panelClassObserver) {
            panelClassObserver.disconnect();
            panelClassObserver = null;
        }
        const util = utilOf(p);
        if (!util) {
            return;
        }
        panelClassObserver = new MutationObserver(() => {
            if (now() > resurrectUntil || resurrectLeft <= 0) {
                return;
            }
            if (!util.classList.contains("fn__none")) {
                return;
            }
            resurrectLeft--;
            util.classList.remove("fn__none");
            dbg("undo-hide", tag + ":" + String(resurrectLeft));
        });
        panelClassObserver.observe(util, {
            attributes: true,
            attributeFilter: ["class"],
        });
    };

    const collapse = (p: HTMLElement, why: string) => {
        if (isBlockMenuSwitch() || !panelOpen(p)) {
            return;
        }
        // v0.2.0：判据只认「输入法真的在场」的硬证据（工具条可见 / 视口被顶矮）。
        // 旧的「3s 内点过单元格」会被误判，代价是白收一次键盘 + WebView 失焦。
        if (!imePresent()) {
            dbg("skip-no-ime", why);
            return;
        }
        // ⚠️ v0.6.2：resize 型输入法也必须收起。
        //
        // v0.2.9 曾因 `hideKeyboardToolbar(); activeElement.blur()` 会触发
        // hideElements(["util"]) → closeSubElement → 空公式被换成 <wbr>，
        // 在这里对 resize 型直接 return。结果是系统 IME 与公式键盘上下同屏：
        // v0.6.1 现场（Android 15 / SiYuan 3.8.9）在新建公式块后连续出现
        // `skip-ime-resize open`，h=473 保持 2.7~4.2s，直到用户手动收 IME。
        // autofocus 的 DOM blur 不能让这台设备上的系统 IME 退出，跳过并不等于安全。
        //
        // 现在已有完整的会话保护：下方 armWindows 先守住面板与 vk.hide；
        // 原生关闭回调由 close-hold 接管（不执行空值删除分支），startResume
        // 维持公式面板；IME 真正离开后 restoreFocusable 再还 WebView 与深度焦点。
        // 因此无论视口是否缩短，都走同一条受保护的收起链路。
        if (execCount >= 2 || now() - lastExecAt < 2500) {
            return;
        }
        execCount++;
        lastExecAt = now();
        collapsedAt = now();
        dbg(
            "collapse",
            why + (inTableScene() ? " cell=1" : " cell=0") +
            " type=" + (imeOverlaysKeyboard() ? "overlay" : "resize")
        );

        guardUntil = now() + 900;
        // 实测：假 click 在收起后 ~330ms 才到，取 800ms 余量；
        // 复活窗口要盖住"隐藏 → 复活 → 再隐藏"的多轮抖动（实测第二轮在 +330ms）
        armWindows(p, "collapse", 800, 1500);

        try {
            w.hideKeyboardToolbar?.();
        } catch (e) {
            // ignore
        }
        try {
            focusableRestorePending = true;
            bridge.hideKeyboard();
        } catch (e) {
            // ignore
        }

        // 不复活 WebView 焦点（那会把输入法直接叫回来），
        // 只把 math-field 的 DOM 焦点与键盘状态补回去。
        setTimeout(() => restore(p, "200"), 200);
        setTimeout(() => restore(p, "700"), 700);
        setTimeout(() => restore(p, "1400"), 1400);
        // 输入法确认走干净之后，再把 WebView 的可聚焦还回去，否则键盘按不动。
        setTimeout(() => restoreFocusable("300"), 300);
        setTimeout(() => restoreFocusable("1200"), 1200);
        setTimeout(() => restore(p, "1900"), 1900);
    };

    /**
     * 面板会话监视（60ms）。
     *
     * 两个迁移边沿，各自对应一个真实故障：
     *   1. 输入法**出现**（面板打开时就在，或 130ms 后才弹）→ 立刻 collapse。
     *   2. 输入法**消失**（无论谁收的：guard 收的、用户手动收的、思源自己收的）
     *      → WebView 会补发假 click → 必须在同一时刻把保护窗口打开。
     *
     * v0.2.2 只在 collapse() 里布防，于是「用户自己收输入法」这条路径完全没有保护：
     * 日志 +12808 用户收了输入法，+13189 面板就被 fn__none 掉并 cleanup —— 刚好 380ms。
     * 现在两个边沿都布防，面板不会再被假 click 顺手关掉。
     */
    const watchPanel = (p: HTMLElement) => {
        if (isBlockMenuSwitch()) {
            return;
        }
        clearInterval(panelTimer);
        panelTimer = null;
        const openRef = Math.max(vpH(), baseH);
        sawIme = imePresent(openRef);
        openedAt = now();
        if (sawIme) {
            // 面板一打开输入法就在（表格里点行级公式就是这种）
            collapse(p, "open");
            // collapse 对 resize 型同样会收起并布防。这里保留一次幂等布防，
            // 覆盖 collapse 因去抖未执行、但 IME 随后退场并补发假 click 的情况。
            if (!imeOverlaysKeyboard(openRef)) {
                armWindows(p, "open-guard", 700, 1600);
            }
        }
        panelTimer = setInterval(() => {
            if (isBlockMenuSwitch()) {
                return;
            }
            const cur = findPanel();
            if (!cur) {
                // 注入内容没了（cleanup 拆掉了）→ 停表；check() 会重置 panelRef，
                // 下次注入时重新启动。
                clearInterval(panelTimer);
                panelTimer = null;
                return;
            }
            // ⚠️ 面板被瞬时 fn__none 时**不能停表**：假 click 关面板 → 复活窗口再撤掉
            // fn__none，这中间注入内容是一直在的。停表就等于"面板复活了但守卫已下班"。
            if (!panelOpen(cur)) {
                return;
            }
            const ime = imePresent(openRef);
            if (ime && !sawIme) {
                sawIme = true;
                dbg("ime-appear");
                // 只在开箱期（6s）自动收：之后用户自己点开文档输入法就该留着
                if (now() - openedAt < 6000) {
                    collapse(cur, "early");
                    if (!imeOverlaysKeyboard(openRef)) {
                        armWindows(cur, "early-guard", 700, 1600);
                    }
                }
            } else if (!ime && sawIme) {
                sawIme = false;
                dbg("ime-gone", collapsedAt && now() - collapsedAt < 2000 ? "by-guard" : "by-user");
                armWindows(
                    cur,
                    "ime-gone",
                    700,
                    1600
                );
                // 原生桥收 IME 后，WebView focusable 的恢复可能因前两次探测时
                // IME 尚在而被跳过。现在已确认 IME 离开，必须补上原生恢复，
                // 再把 DOM 焦点交回 math-field；只 mf.focus() 无法替代这一步。
                if (focusableRestorePending) {
                    restoreFocusable("ime-gone");
                    setTimeout(() => restore(cur, "ime-gone"), 0);
                }
            }
            /* v0.4.4：输入法早就走了（边沿已过），但「待恢复 WebView 焦点」是后来
             * 才置位的（例如 close-hold 那一刻 IME 还在）。没有这条兜底，待恢复标记
             * 会永远挂着，此后 DOM 焦点拿到了也收不到按键 —— 现场正是「面板恢复、
             * 点键全无反应」。这里每拍补一次，成功即清除标记。 */
            if (!ime && focusableRestorePending) {
                restoreFocusable("deferred");
            }
        }, 60);
    };

    const check = () => {
        if (isBlockMenuSwitch()) {
            return;
        }
        const p = findPanel();
        if (!p) {
            // ⚠️ 必须清掉 panelRef：面板是单例复用的，注入内容被 cleanup 拆掉后
            // findPanel() 会返回 null，若不清，下一次注入后 p === panelRef 成立，
            // watchPanel() 就永远不会启动 —— 第二次打开公式面板时守卫整体失明。
            panelRef = null;
            clearInterval(panelTimer);
            panelTimer = null;
            // 面板不在场时校准视口基准（此刻不会有输入法把视口顶矮）
            if (!kbBarVisible()) {
                calibrate();
            }
            // 自愈：面板其实还开着，但注入的 math-field / 键盘已经被拆掉了。
            // 历史日志里出现过这种窗口（面板被瞬时隐藏 → cleanup 拆 DOM → 面板又显回来），
            // 表现就是「公式键盘还在，但点什么都不输入」。重新注入一次即可，
            // 内容不会丢：真身一直是思源那个 textarea。
            if (reattachLeft > 0 && reattachCurrentPanel()) {
                reattachLeft--;
            }
            return;
        }
        if (p === panelRef) {
            // 同一面板、但监视器已经停了（中途被 fn__none 挡过一次等）→ 重新拉起来，
            // 否则整个会话的后半段都在裸奔。
            if (!panelTimer && panelOpen(p)) {
                dbg("panel-reopen", "resume");
                watchPanel(p);
            }
            return;
        }
        panelRef = p;
        reattachLeft = 3;
        if (now() - lastExecAt > 4000) {
            execCount = 0;
        }
        dbg("panel-open", inTableScene() ? "table=1" : "table=0");
        watchPanel(p);
    };

    let guardBodyObserver: MutationObserver | null = null;
    try {
        guardBodyObserver = new MutationObserver(check);
        guardBodyObserver.observe(document.body, {
            childList: true,
            subtree: true,
        });
    } catch (e) {
        // ignore
    }

    // 补触发点：用户真正按下公式键盘时再判一次（幂等 + 去抖，上限 2 次）
    document.addEventListener(
        "pointerdown",
        (e) => {
            if (isBlockMenuSwitch()) {
                return;
            }
            const t = e.target as HTMLElement | null;
            if (!t || !t.closest) {
                return;
            }
            if (!t.closest(".math-keyboard-container")) {
                return;
            }
            // 输入法不在场就别进来：否则每按一个键都算一次判定，
            // v0.1.9 日志里一大片 g:skip-no-ime 就是这么来的（把缓冲挤满了）。
            if (!imePresent()) {
                return;
            }
            const p = findPanel();
            if (p) {
                collapse(p, "kb-pointerdown");
            }
        },
        guardOpts(true)
    );

    /* 块菜单切换：一次性结束 IME 保护窗口；菜单关闭后把面板身份清空，
     * 下一次 body 变化再由 check() 重新接管，避免旧观察者把菜单要隐藏的
     * .protyle-util 复活。 */
    w.__mkCancelImeGuardForMenu = () => {
        blockUntil = 0;
        guardUntil = 0;
        resurrectUntil = 0;
        resurrectLeft = 0;
        focusableRestorePending = false;
        collapsedAt = 0;
        if (panelClassObserver) {
            panelClassObserver.disconnect();
            panelClassObserver = null;
        }
        clearInterval(panelTimer);
        panelTimer = null;
        sawIme = false;
    };
    w.__mkResumeImeGuardAfterMenu = () => {
        panelRef = null;
        clearInterval(panelTimer);
        panelTimer = null;
    };

    // 插件卸载 / 面板换块时也要停掉监视器，避免残留轮询
    w.addEventListener("pagehide", () => {
        clearInterval(panelTimer);
        panelTimer = null;
    }, guardOpts(false));

    registerGlobalPatch(() => {
        try {
            guardAbort?.();
        } catch (e) {
            // ignore
        }
        clearInterval(panelTimer);
        panelTimer = null;
        panelClassObserver?.disconnect();
        panelClassObserver = null;
        guardBodyObserver?.disconnect();
        guardBodyObserver = null;
        if (guardedVk && guardedVk.__mkHideGuarded && guardedVk.__mkRawHide) {
            guardedVk.hide = guardedVk.__mkRawHide;
            delete guardedVk.__mkRawHide;
            delete guardedVk.__mkHideGuarded;
        }
        guardedVk = null;
        delete w.__mkRestoreFocusable;
        delete w.__mkCancelImeGuardForMenu;
        delete w.__mkResumeImeGuardAfterMenu;
        delete w.__mkImeGuardV3;
        panelRef = null;
    });
}

let stableToolbarPatch: {
    vk: any;
    original: (proxy: any) => void;
    originalRender: () => void;
    observer: MutationObserver | null;
} | null = null;

function attachToolbarObserver(vk: any, mf: MathfieldElement, container: HTMLElement) {
    stableToolbarPatch?.observer?.disconnect();
    const observer = new MutationObserver(() => patchTabLabels(container, mf));
    if (vk.element) {
        observer.observe(vk.element, { childList: true, subtree: true });
    }
    if (stableToolbarPatch) {
        stableToolbarPatch.observer = observer;
    }
}

function stabilizeEditToolbarUpdates(vk: any, mf: MathfieldElement, container: HTMLElement) {
    if (stableToolbarPatch?.vk === vk) {
        vk.updateToolbar = stableToolbarPatch.original;
        vk.render = stableToolbarPatch.originalRender;
        stableToolbarPatch.observer?.disconnect();
        stableToolbarPatch = null;
    }
    const original = vk.updateToolbar.bind(vk);
    const originalRender = vk.render.bind(vk);
    let lastElement: HTMLElement | null = null;
    let lastShifted: boolean | null = null;
    vk.render = () => {
        const element = vk.element as HTMLElement | undefined;
        const shifted = !!vk.isShifted;
        if (element !== lastElement || shifted || shifted !== lastShifted) {
            originalRender();
        }
        lastElement = element || null;
        lastShifted = shifted;
        patchTabLabels(container, mf);
        attachToolbarObserver(vk, mf, container);
    };
    vk.updateToolbar = (proxy: any) => {
        const element = vk.element;
        if (!element) {
            original(proxy);
            return;
        }
        element.classList.toggle("is-math-mode", proxy.mode === "math");
        element.classList.toggle("is-text-mode", proxy.mode === "text");
        element.classList.toggle("can-undo", proxy.canUndo);
        element.classList.toggle("can-redo", proxy.canRedo);
        element.classList.toggle("can-copy", !proxy.selectionIsCollapsed);
        element.classList.toggle("can-cut", !proxy.selectionIsCollapsed);
        element.classList.toggle("can-paste", true);
        element.querySelectorAll(".ML__edit-toolbar.right").forEach(right => {
            right.querySelector('[data-command="undo"]')
                ?.classList.toggle("disabled", proxy.canUndo === false);
            right.querySelector('[data-command="redo"]')
                ?.classList.toggle("disabled", proxy.canRedo === false);
        });
        patchTabLabels(container, mf);
    };
    stableToolbarPatch = { vk, original, originalRender, observer: null };
    attachToolbarObserver(vk, mf, container);
}

function restoreStableToolbarUpdates(vk: any) {
    if (stableToolbarPatch?.vk === vk) {
        vk.updateToolbar = stableToolbarPatch.original;
        vk.render = stableToolbarPatch.originalRender;
        stableToolbarPatch.observer?.disconnect();
        stableToolbarPatch = null;
    }
}

function patchEditToolbar(container: HTMLElement, mf: MathfieldElement) {
    const toolbars = container.querySelectorAll(".ML__edit-toolbar.right");
    if (!toolbars.length) {
        return;
    }
    let undoDisabled = false;
    let redoDisabled = false;
    try {
        undoDisabled = mf.canUndo() === false;
        redoDisabled = mf.canRedo() === false;
    } catch (e) {
        // MathLive 尚未完成首次挂载时先按可用状态展示。
    }
    const signature = `${undoDisabled ? 1 : 0}:${redoDisabled ? 1 : 0}`;
    const expected = ['"undo"', '"redo"', '"pasteFromClipboard"'].join(",");
    toolbars.forEach(toolbar => {
        const right = toolbar as HTMLElement;
        const commands = Array.from(right.querySelectorAll(".action"))
            .map(action => action.getAttribute("data-command") || "")
            .join(",");
        if (right.dataset.mkToolbar === signature && commands === expected) {
            return;
        }
        right.dataset.mkToolbar = signature;
        right.innerHTML = `<div class="action${undoDisabled ? " disabled" : ""}" data-command='"undo"' data-tooltip="${editLabels.undo}"><svg><use xlink:href="#svg-undo"/></svg></div><div class="action${redoDisabled ? " disabled" : ""}" data-command='"redo"' data-tooltip="${editLabels.redo}"><svg><use xlink:href="#svg-redo"/></svg></div><div class="action" data-command='"pasteFromClipboard"' data-tooltip="${editLabels.paste}"><svg><use xlink:href="#svg-paste"/></svg></div>`;
    });
}

/** 把键盘各层工具条上的 tab 标签替换为本地化文案 */
function patchTabLabels(container: HTMLElement, mf: MathfieldElement) {
    patchKeycapIcons(container);
    patchEditToolbar(container, mf);
    const tabs = container.querySelectorAll(".MLK__toolbar .left > div");
    tabs.forEach((tab, i) => {
        const label = tabLabels[i % tabLabels.length];
        if (tab.textContent !== label) {
            tab.textContent = label;
        }
    });
}

/**
 * 移动端：拦截数学公式面板 textarea 的 select()。
 * 思源 showRender 会在触发 open-noneditableblock 之前对 textarea 执行 select()，
 * select() 会聚焦 textarea 并选中全部源码，从而唤醒系统键盘，与虚拟键盘冲突导致面板闪退。
 * 由于 select() 时面板标题已渲染，可据此识别数学面板并跳过 select()，从根上阻止聚焦。
 */
function patchTextareaSelect() {
    const originalSelect = HTMLTextAreaElement.prototype.select;
    const patchedSelect = function (
        this: HTMLTextAreaElement
    ) {
        const panel = this.closest(".protyle-util") as HTMLElement | null;
        if (panel) {
            const titleEl = panel.querySelector(
                ".fn__flex-1.resize__move"
            ) as HTMLElement | null;
            const text = (titleEl?.innerText || "").trim();
            const lang = window.siyuan?.languages || {};
            if (text === lang["inline-math"] || text === lang["math"]) {
                // 数学公式面板：跳过聚焦，并设为只读。
                // 只读后 canInput() 返回 false，思源移动端重写的 focus() 不会再唤起系统键盘，
                // 彻底避免系统输入法与虚拟键盘冲突。
                this.setAttribute("readonly", "readonly");
                return;
            }
        }
        return originalSelect.call(this);
    };
    HTMLTextAreaElement.prototype.select = patchedSelect;
    registerGlobalPatch(() => {
        // 只还原自己装的那一层，避免误拆别的插件或后续版本的包装。
        if (HTMLTextAreaElement.prototype.select === patchedSelect) {
            HTMLTextAreaElement.prototype.select = originalSelect;
        }
    });
}

/**
 * 移动端：点击数学公式块时，先 blur 掉文档中正在闪烁的活动光标。
 * 首次点击时编辑器（protyle-wysiwyg）仍处于聚焦态、光标闪烁，此聚焦态会与
 * 公式面板/虚拟键盘冲突导致面板闪退；第二次点击时编辑器已失焦所以正常。
 * 在 pointerdown 捕获阶段（早于思源的 click 处理 showRender）就清除活动焦点。
 */
function patchMathBlockPointerdown() {
    const onMathBlockPointerdown = (event: PointerEvent) => {
        const target = event.target as HTMLElement | null;
        if (!target || !target.closest) {
            return;
        }
        if (!target.closest('[data-subtype="math"]')) {
            return;
        }
        const ae = document.activeElement as HTMLElement | null;
        if (
            ae &&
            ae !== document.body &&
            ae !== document.documentElement
        ) {
            try {
                ae.blur();
            } catch (e) {
                // ignore
            }
        }
        // 核心：临时禁用点击区域的 contenteditable，阻止 WebView 原生唤起系统键盘
        temporarilyDisableContentEditable(target);
    };
    document.addEventListener("pointerdown", onMathBlockPointerdown, true);
    registerGlobalPatch(() => {
        document.removeEventListener("pointerdown", onMathBlockPointerdown, true);
    });
}

/**
 * 移动端打开块菜单时，公式虚拟键盘必须让位。
 *
 * v0.6.3：覆盖 SiYuan 3.8.9 的三条菜单打开路径，而不再只盯 click + data-node-id：
 *   1. 普通块标 button[data-node-id] 的 click / contextmenu；
 *   2. `.protyle-gutters__line` 框线 button（没有 data-node-id）转发给
 *      activeBlockButton 的 click；
 *   3. `toggleMenu → session.show → fullscreen()` 异步插入的块菜单 sheet。
 *
 * 入口阶段就标记「块菜单任务切换」：强制 hide、结束 IME 保护、停掉 close-hold /
 * 按键哨兵，允许思源正常关闭公式面板。菜单 sheet 出现后再补一次 hide，
 * 覆盖 MathLive 状态异步定型与任何延迟恢复。不拦事件、不 blur math-field、
 * 不改写公式；折叠、加号与数据库添加行仍不触发。
 */
function patchGutterMenuKeyboard() {
    const isGutterMenuEntry = (target: Element | null): boolean => {
        if (!target || !target.closest || !target.closest(".protyle-gutters")) {
            return false;
        }
        const button = target.closest("button") as HTMLElement | null;
        if (!button) {
            return false;
        }
        const type = button.getAttribute("data-type") || "";
        if (
            type === "fold" ||
            type === "NodeAttributeViewRow" ||
            type === "gutterPlusBefore" ||
            type === "gutterPlusAfter"
        ) {
            return false;
        }
        return (
            !!button.getAttribute("data-node-id") ||
            button.classList.contains("protyle-gutters__line") ||
            type === "NodeAttributeViewRowMenu"
        );
    };

    const onGutterMenuGesture = (event: Event) => {
        const target = event.target as Element | null;
        if (!isGutterMenuEntry(target)) {
            return;
        }
        hideMathKeyboardForBlockMenu(event.type + " " + elDesc(target));
    };
    // window 捕获：patchGutterMenuKeyboard 先于 installMobileImeGuard 注册，
    // 因此块标手势会先关闭 IME 假点击窗口，onBlockClick 不再吃掉菜单入口。
    ["pointerdown", "click", "contextmenu"].forEach((type) => {
        window.addEventListener(type, onGutterMenuGesture, true);
    });

    const onCommonMenuOpen = (event: Event) => {
        const detail = (event as CustomEvent).detail;
        const name = detail && detail.name;
        if (name === "block-single" || name === "block-multi") {
            hideMathKeyboardForBlockMenu("common-menu-open " + name);
        }
    };
    window.addEventListener("common-menu-open", onCommonMenuOpen, true);
    document.addEventListener("common-menu-open", onCommonMenuOpen, true);

    let observedMenu: Element | null = null;
    let menuAttrObserver: MutationObserver | null = null;
    let bodyObserver: MutationObserver | null = null;
    const onMenuChange = () => {
        const visible = isBlockMenuVisible();
        if (visible) {
            clearTimeout(blockMenuCloseTimer);
            // body 子树变化很频繁；只在「菜单刚出现」这一拍强制收键盘，
            // 避免菜单展开期间每个 DOM 变动都重复调一次 MathLive hide()。
            if (!blockMenuWasVisible) {
                blockMenuWasVisible = true;
                hideMathKeyboardForBlockMenu("sheet-open");
            }
            return;
        }
        if (!blockMenuWasVisible) {
            return;
        }
        // fullscreen() 动画期间 fn__none 可能瞬时切换；延迟确认是真的关闭。
        clearTimeout(blockMenuCloseTimer);
        blockMenuCloseTimer = setTimeout(() => {
            if (!isBlockMenuVisible()) {
                blockMenuWasVisible = false;
                clearBlockMenuSwitch();
            }
        }, 300);
    };
    const attachMenuObserver = () => {
        const menu =
            document.getElementById("commonMenu") ||
            document.querySelector(
                ".b3-menu--sheet.b3-menu--fullscreen[data-name]"
            );
        if (menu && menu !== observedMenu) {
            if (menuAttrObserver) {
                menuAttrObserver.disconnect();
            }
            menuAttrObserver = new MutationObserver(onMenuChange);
            menuAttrObserver.observe(menu, {
                attributes: true,
                attributeFilter: ["class", "data-name"],
            });
            observedMenu = menu;
        }
        onMenuChange();
    };
    try {
        bodyObserver = new MutationObserver(attachMenuObserver);
        bodyObserver.observe(document.body, {
            childList: true,
            subtree: true,
        });
        attachMenuObserver();
    } catch (e) {
        // ignore
    }
    registerGlobalPatch(() => {
        ["pointerdown", "click", "contextmenu"].forEach((type) => {
            window.removeEventListener(type, onGutterMenuGesture, true);
        });
        window.removeEventListener("common-menu-open", onCommonMenuOpen, true);
        document.removeEventListener("common-menu-open", onCommonMenuOpen, true);
        clearTimeout(blockMenuCloseTimer);
        blockMenuCloseTimer = null;
        menuAttrObserver?.disconnect();
        menuAttrObserver = null;
        bodyObserver?.disconnect();
        bodyObserver = null;
        observedMenu = null;
        clearBlockMenuSwitch();
    });
}

/**
 * 插件加载时调用一次。
 * 注意：fontsDirectory 必须在创建任何 math-field 之前设置，之后修改无效。
 */
export function initMathLive(
    labels?: string[],
    launchOcr?: (
        container: HTMLElement,
        onRecognized: (latex: string) => void,
        onInsert: (latex: string) => void,
        onClose: () => void
    ) => () => void,
    extraLabels?: { undo?: string; redo?: string; paste?: string; ocr?: string }
) {
    if (labels && labels.length > 0) {
        tabLabels = labels;
    }
    if (extraLabels) {
        editLabels = { ...editLabels, ...extraLabels };
    }
    ocrLauncher = launchOcr || null;
    if (initialized) {
        return;
    }
    initialized = true;
    MathfieldElement.fontsDirectory = FONTS_DIR;
    MathfieldElement.soundsDirectory = null;
    // 必须在首个 showRender 之前装好共享原型钩子，尤其覆盖不派发插件事件的表格路径。
    installSharedToolbarHooks();
    setTimeout(installSharedToolbarHooks, 120);
    setTimeout(installSharedToolbarHooks, 600);
    // 面板监视：不依赖 open-noneditableblock 事件（思源 3.8.9 起表格单元格里不派发它）。
    // 必须在任何平台都装上 —— 桌面端表格里的公式块/行级公式正是靠它才能打开公式键盘。
    installPanelWatcher();
    // 移动端：拦截公式面板 textarea 的 select()；并在点击公式块时先清除文档活动光标
    // + 临时禁用 contenteditable 阻止 WebView 原生唤起系统键盘
    if (isMobile) {
        patchTextareaSelect();
        patchMathBlockPointerdown();
        patchGutterMenuKeyboard();
        // 表格单元格里插入行级公式时，收起残留的系统输入法，避免两层键盘层叠
        installMobileImeGuard();
    }
    // 选中/占位符高亮变量挂到 body（与 math-enhance 一致的处理方式）。
    // 注意：高亮只在 math-field 处于焦点态（.ML__focused / :host(:focus)）时渲染。
    const mode = window.siyuan?.config?.appearance?.mode ?? 0;
    document.body.style.setProperty(
        "--contains-highlight-background-color",
        mode ? "hsl(212, 40%, 30%)" : "hsl(212, 40%, 90%)"
    );
    const vk = window.mathVirtualKeyboard;
    if (vk) {
        vkLayoutsBackup = { vk, layouts: vk.layouts };
        vk.layouts = KEYBOARD_LAYOUTS;
    }
}

/** 卸载插件或打开新面板前调用，清理上一次的注入 */
export function disposeMathKeyboard() {
    // 显式结束会话时，旧的延迟重注入也必须失效，不能在清理后复活面板。
    clearTimeout(reattachTimer);
    reattachTimer = null;
    reattachPending = false;
    lastInjection = null;
    if (activeCleanup) {
        activeCleanup();
        activeCleanup = null;
    }
}

export function uninstallMathLive() {
    initialized = false;
    ocrLauncher = null;
    panelWatcherCleanup?.();
    disposeMathKeyboard();
    mathSessionSeq++;
    latestShow = null;
    activeCloseHandler = null;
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
    document.body.style.removeProperty("--contains-highlight-background-color");
    /* 卸载可逆：撤销所有全局补丁、还原全局键盘布局，并清掉旧实例注入的容器。
     * 覆盖安装后重载插件时，页面上的公式输入框仍绑定旧构建的组件；把旧容器移除，
     * 新实例才能在下次打开公式时用新版组件重新注入。 */
    disposeGlobalPatches();
    if (vkLayoutsBackup) {
        try {
            if (vkLayoutsBackup.vk && vkLayoutsBackup.vk.layouts === KEYBOARD_LAYOUTS) {
                vkLayoutsBackup.vk.layouts = vkLayoutsBackup.layouts;
            }
        } catch (e) {
            // ignore
        }
        vkLayoutsBackup = null;
    }
    try {
        document
            .querySelectorAll(".math-keyboard-container, .math-ocr-inline")
            .forEach((el) => el.remove());
    } catch (e) {
        // ignore
    }
}

/* ---------- 可选诊断通道：关闭时不创建或分发事件 ---------- */

function emitDiag(name: string, detail = "") {
    if (!getSettings().diagnosticsEnabled) {
        return;
    }
    try {
        document.dispatchEvent(new CustomEvent(name, { detail }));
    } catch (e) {
        // ignore
    }
}

/** 两帧调用栈：用来指认「是谁把面板关掉的」（思源里能关 util 的路径有十来条）。 */
function shortStack(frameLength = 38): string {
    if (!getSettings().diagnosticsEnabled) {
        return "";
    }
    try {
        const s = new Error().stack || "";
        return s
            .split("\n")
            .slice(2, 4)
            .map((x) => String(x).replace(/^\s*at\s*/, "").slice(0, frameLength))
            .join(" <- ");
    } catch (e) {
        return "";
    }
}

/* ---------- 自愈：面板还在、注入内容没了 → 重新注入 ---------- */

/** 最近一次注入的面板与原生输入框，供自愈使用 */
let lastInjection: { panel: HTMLElement; textarea: HTMLTextAreaElement } | null =
    null;
let reattachPending = false;
let reattachTimer: any = null;
/** 最近一次注入是被谁唤起的：event（open-noneditableblock）/ watch（DOM 监视）/ retry */
let injectSource = "event";

/* ---------- 跨会话共享的思源钩子（v0.4.3） ----------
 *
 * showRender / setInlineMark 是原型方法，只安装一次；subElementCloseCB 是每次
 * showRender 新建的实例闭包，也只包它自身一次。旧版把这些 WeakSet 放在
 * injectEditor 里，每轮公式都会再套一层原型与关闭回调，造成：
 *   - 同一次 show 的日志从 2 条增长到 6 条；
 *   - 一次关闭出现多个 close-retry，旧会话把旧 LaTeX 写回复用的 textarea；
 *   - 当前会话反而拿不到首轮 showRender 捕获的准确目标。
 * 这里只保留一份共享钩子，再转发给当前会话。 */
type LatestShow = {
    protyle: any;
    toolbar: any;
    renderElement: Element;
    at: number;
};
type SharedCloseHandler = (
    tb: any,
    original: (...args: any[]) => any,
    patched: (...args: any[]) => any,
    args: any[]
) => { handled: boolean; ret?: any };
type SharedClosePatch = {
    tb: any;
    original: (...args: any[]) => any;
    patched: (...args: any[]) => any;
};

let latestShow: LatestShow | null = null;
let activeCloseHandler: SharedCloseHandler | null = null;
let sharedShowRenderProtos = new WeakSet<object>();
let sharedSetInlineMarkProtos = new WeakSet<object>();
type SharedToolbarPrototypePatch = {
    showRender: { original: (...args: any[]) => any; patched: (...args: any[]) => any };
    setInlineMark?: { original: (...args: any[]) => any; patched: (...args: any[]) => any };
};
const sharedToolbarPrototypePatches = new Map<object, SharedToolbarPrototypePatch>();
const sharedCloseCallbacks = new WeakSet<object>();
const sharedClosePatches = new WeakMap<object, SharedClosePatch>();
/** 公式会话代次：新注入后，旧会话所有延迟回写都必须失效。 */
let mathSessionSeq = 0;
/** 全局唯一的目标标记，避免不同会话都使用 data-mk-t="1"。 */
let mathTargetStampSeq = 0;

/** 给当前原生子面板关闭回调安装一次共享转发器，并返回可追踪的补丁身份。 */
function hookSharedCloseOn(tb: any): SharedClosePatch | null {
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
    const patched = function (this: any, ...args: any[]) {
        const handler = activeCloseHandler;
        if (handler) {
            const result = handler(this, cur, patched, args);
            if (result.handled) {
                return result.ret;
            }
        }
        return cur.apply(this, args);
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
const COMPANION_UI_SELECTOR = [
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

function isCompanionUi(t: Element | null): boolean {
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
function isCompanionEditable(t: Element | null): boolean {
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
function isMathRenderElement(el: Element | null): boolean {
    if (!el || !el.getAttribute) {
        return false;
    }
    const types = (el.getAttribute("data-type") || "").split(/\s+/);
    return el.getAttribute("data-subtype") === "math" ||
        types.includes("inline-math") || types.includes("NodeMathBlock");
}

function sharedCellDesc(block: Element | null, cell: Element): string {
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
 * 于是 `lastCellRange` 会停在上一个单元格上；旧逻辑优先用选区，公式就插到了
 * 「后一个单元格」（现场：点第 3 格、结果显示在第 4 格）。
 * 现在把 pointerdown 记下的单元格当成唯一权威信号，选区只在没有点击记录时兜底。
 */
function sharedPickTargetCell(block: HTMLElement): HTMLElement | null {
    const t = Date.now();
    const valid = (c: HTMLElement | null | undefined): c is HTMLElement =>
        !!c && c.isConnected && block.contains(c) && c.getClientRects().length > 0;

    // 1) 刚点过的单元格（pointerdown 是用户显式动作，比残留选区可靠）
    if (t - lastCellAt < 20000 && valid(lastCellEl)) {
        return lastCellEl;
    }
    // 2) 最近一次落在单元格内的折叠选区
    const rec = lastCellRange;
    if (rec && t - lastCellRangeAt < 60000) {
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
    if (lastCellBlockId && lastCellIdx >= 0 && t - lastCellAt < 120000 &&
        lastCellBlockId === (block.getAttribute("data-node-id") || "")) {
        try {
            const c = block.querySelectorAll("td, th")[lastCellIdx] as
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
        const rec = lastCellRange;
        if (rec && rec.collapsed && Date.now() - lastCellRangeAt < 60000) {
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
function installSharedToolbarHooks() {
    if (!initialized) {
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
            latestShow = {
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

/**
 * 面板真身仍在显示、但 `.math-keyboard-panel`（math-field + 键盘）已经不在 DOM 里，
 * 说明清理钩子跑过而面板又被思源显回来了 —— 表现是「公式键盘还在，点键完全不输入」。
 * 这里重新注入一次即可恢复编辑能力，内容不会丢（真身一直是思源那个 textarea）。
 *
 * 返回 true 表示已排程一次重注入。
 */
function reattachCurrentPanel(): boolean {
    if (reattachPending) {
        return false;
    }
    const lj = lastInjection;
    if (!lj) {
        return false;
    }
    const panel = lj.panel;
    const textarea = lj.textarea;
    if (!panel.isConnected || !textarea.isConnected ||
        !panel.contains(textarea) || !isMathPanelTitle(panel)) {
        return false;
    }
    if (panel.classList.contains("fn__none")) {
        return false;
    }
    try {
        if (getComputedStyle(panel).display === "none") {
            return false;
        }
    } catch (e) {
        return false;
    }
    if (panel.querySelector(".math-keyboard-panel")) {
        return false;
    }
    reattachPending = true;
    emitDiag("mk:reinject", "");
    clearTimeout(reattachTimer);
    reattachTimer = setTimeout(() => {
        reattachTimer = null;
        reattachPending = false;
        // 80ms 内面板可能已复用或新会话已接管，必须重新核对调度时身份。
        if (lastInjection !== lj || activeCleanup ||
            !panel.isConnected || !textarea.isConnected ||
            !panel.contains(textarea) || !isMathPanelTitle(panel) ||
            panel.classList.contains("fn__none")) {
            return;
        }
        if (panel.querySelector(".math-keyboard-panel")) {
            return;
        }
        injectSource = "retry";
        activeCleanup = injectEditor(panel, textarea) || null;
    }, 80);
    return true;
}

/**
 * 面板是否是「数学公式」面板。
 * 思源 showRender() 把标题写进 `.fn__flex-1.resize__move`，
 * 公式面板的标题恒为 languages.math 或 languages["inline-math"]。
 */
function isMathPanelTitle(panel: HTMLElement): boolean {
    const titleEl = panel.querySelector(
        ".fn__flex-1.resize__move"
    ) as HTMLElement | null;
    if (!titleEl) {
        return false;
    }
    const text = (titleEl.innerText || "").trim();
    const lang = siyuan?.languages || {};
    return text === lang["inline-math"] || text === lang["math"];
}

/** 判断 open-noneditableblock 事件是否由数学公式触发 */
function isMathTarget(detail: any): boolean {
    const candidates = [detail?.renderElement, detail?.blockElement];
    for (const el of candidates) {
        if (el && el.getAttribute && el.getAttribute("data-subtype") === "math") {
            return true;
        }
    }
    // 兜底：面板标题文本
    const panel = detail?.toolbar?.subElement as HTMLElement | undefined;
    return !!panel && isMathPanelTitle(panel);
}

/**
 * 激活一个已打开的公式面板：注入 math-field + 虚拟键盘。
 *
 * 事件回调（openMathKeyboard）与 DOM 监视器（installPanelWatcher）共用这一个入口，
 * 保证「同一面板只注入一次」，且不会出现「后到的调用把 activeCleanup 写成 null」
 * 导致前一次注入的监听器泄漏（那会让公式键盘关不掉、vk.container 指向已移除节点）。
 */
function activatePanel(panel: HTMLElement, src = "event", detail?: any): boolean {
    if (!initialized || !panel.isConnected) {
        return false;
    }
    if (panel.querySelector(".math-keyboard-panel")) {
        return false; // 已注入
    }
    const textarea = panel.querySelector("textarea") as HTMLTextAreaElement | null;
    if (!textarea) {
        return false; // 面板还没渲染完
    }
    // 面板是单例复用的：换公式 / 换块时思源直接重写 innerHTML，
    // 旧注入的清理闭包必须显式跑一遍，否则监听器与 vk.container 都指向已移除的节点。
    disposeMathKeyboard();
    // 兜底清扫：activeCleanup 是全局单值，若有几次激活并发跑到这里（v0.2.6 日志里
    // 出现过 66ms 内 5 次 `mk:inject`），前几次的清理闭包会被覆盖 → 它们的键盘容器
    // 留在 body 上没人管：重复响应 pointerdown、重复写同一个公式节点。
    // 这里只清「不属于当前面板」的残留，跑在注入之前，不会误伤正在用的那一个。
    try {
        for (const el of Array.from(
            document.querySelectorAll(".math-keyboard-panel")
        )) {
            if (!panel.contains(el)) {
                el.remove();
            }
        }
        for (const el of Array.from(
            document.querySelectorAll(".math-keyboard-container")
        )) {
            el.remove();
        }
    } catch (e) {
        // ignore
    }
    injectSource = src;
    activeCleanup = injectEditor(panel, textarea, detail) || null;
    return activeCleanup !== null;
}

/** eventBus "open-noneditableblock" 回调（快路径） */
export function openMathKeyboard({ detail }: any) {
    if (!isMathTarget(detail)) {
        return;
    }
    const panel = detail?.toolbar?.subElement as HTMLElement | undefined;
    if (!panel) {
        return;
    }
    // 面板 DOM 可能尚未渲染完成，轮询等待 textarea 出现
    let tries = 0;
    const timer = setInterval(() => {
        tries++;
        if (
            !initialized ||
            tries > 40 ||
            !panel.isConnected ||
            panel.querySelector(".math-keyboard-panel")
        ) {
            clearInterval(timer);
            return;
        }
        if (activatePanel(panel, "event", detail)) {
            clearInterval(timer);
        }
    }, 25);
}

/* ---------- DOM 监视：不依赖 open-noneditableblock ---------- */

let panelWatcherInstalled = false;
let panelWatcherCleanup: (() => void) | null = null;

/**
 * 直接盯 `.protyle-util` 面板本身，绕开事件。
 *
 * ── 为什么必须有这一层（思源 3.8.9 起）──────────────────────────
 * 3.8.9 重写了表格单元格编辑：点单元格不再就地编辑，而是挂一个 ProtyleLite 片段
 * （`.table__cell-editor`，见 protyle/render/tableCellRichEditor.ts:242-250），
 * 该片段的 runtimeCapabilities 里明确写着 `pluginExtensions: false`。
 *
 * 而 showRender() 派发 open-noneditableblock 的前提正是
 * `areProtylePluginExtensionsEnabled(protyle)`（protyle/toolbar/index.ts:1951），
 * 于是【表格单元格里的公式块与行级公式】从头到尾都不会派发该事件 ——
 * 插件收不到通知，公式键盘自然打不开（桌面端实测正是如此）。
 *
 * 面板仍在照常创建（同一个 showRender，同一个 .protyle-util），只是不再通知插件，
 * 所以：事件当快路径，面板当唯一可靠的信号。
 *
 * ── 判据的取舍 ────────────────────────────────────────────────
 * 1. 先跑便宜的判断（有没有注入过、有没有 textarea），最后才碰样式计算，
 *    避免每 150ms 在长文档上触发一次无谓的 layout。
 * 2. 必须校验标题：代码块 / mermaid / 表格本身也走 showRender，同样有 textarea，
 *    只有标题能区分。
 * 3. 一次只处理一个面板：同时开两个公式面板没有意义，也会让 vk.container 打架。
 */
function installPanelWatcher() {
    if (panelWatcherInstalled) {
        return;
    }
    panelWatcherInstalled = true;

    const visible = (el: HTMLElement) => {
        if (el.classList.contains("fn__none")) {
            return false;
        }
        try {
            return getComputedStyle(el).display !== "none";
        } catch (e) {
            return true;
        }
    };

    const scan = () => {
        if (!initialized) {
            return;
        }
        let list: HTMLElement[];
        try {
            list = Array.prototype.slice.call(
                document.querySelectorAll(".protyle-util")
            ) as HTMLElement[];
        } catch (e) {
            return;
        }
        for (const panel of list) {
            if (panel.querySelector(".math-keyboard-panel")) {
                continue;
            }
            if (!panel.querySelector("textarea")) {
                continue;
            }
            if (!visible(panel) || !isMathPanelTitle(panel)) {
                continue;
            }
            if (activatePanel(panel, "watch")) {
                return;
            }
        }
    };

    // 面板是在 click 里同步创建的，pointerdown 之后分几拍追一次，
    // 比只靠 150ms 轮询快一个节拍（否则用户会感到"点了没反应"）。
    const kick = () => {
        setTimeout(scan, 0);
        setTimeout(scan, 40);
        setTimeout(scan, 90);
        setTimeout(scan, 160);
    };
    const onPointerDown = (e: PointerEvent) => {
        const t = e.target as HTMLElement | null;
        if (!t || !t.closest) {
            return;
        }
        // 点公式本身、或点已打开的面板（切换/关闭等）都值得追一拍
        if (t.closest('[data-subtype="math"]') || t.closest(".protyle-util")) {
            kick();
        }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    // 兜底：快捷键 / 手机键盘工具条按钮等入口没有上面的 pointerdown，
    // 面板也可能由别的代码路径打开，所以保留一个低频常驻扫描。
    const scanTimer = window.setInterval(() => {
        if (document.hidden) {
            return;
        }
        scan();
    }, 150);
    panelWatcherCleanup = () => {
        document.removeEventListener("pointerdown", onPointerDown, true);
        window.clearInterval(scanTimer);
        panelWatcherInstalled = false;
        panelWatcherCleanup = null;
    };
}

/**
 * 把面板坐标 clamp 在视口内（顶部避开顶栏、左右留边），防止任何情况下超出屏幕。
 * 仅修正超出的方向，不改变未超出的坐标；面板宽度超过视口时也收回（防右侧溢出）。
 */
function clampToViewport(panel: HTMLElement) {
    const rect = panel.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const topBarEl = document.querySelector(".layout__header") as HTMLElement | null;
    const minTop = topBarEl ? topBarEl.getBoundingClientRect().bottom : 0;
    // 宽度超过视口（窗口缩小或用户拖宽后残留）：收回宽度，保证左右都在屏内
    if (rect.width > vw - 16) {
        panel.style.width = (vw - 16) + "px";
        panel.style.maxWidth = (vw - 16) + "px";
    }
    let left = rect.left;
    let top = rect.top;
    left = Math.max(8, Math.min(left, vw - rect.width - 8));
    top = Math.max(minTop + 4, Math.min(top, vh - rect.height - 8));
    if (left !== rect.left) {
        panel.style.left = left + "px";
    }
    if (top !== rect.top) {
        panel.style.top = top + "px";
    }
}

/** 面板「钉住」标记类（index.scss 据此补 right/bottom/margin/max-height） */
const PANEL_PINNED_CLASS = "math-keyboard-panel-pinned";

/**
 * 每个面板会话的钉住状态。面板是单例复用的，所以用 WeakMap 而不是数据集。
 * at       = 首次钉住的时刻（开箱期内允许重算，稳定后冻结）
 * left/top = 目标坐标（视口坐标，冻结后不再随内容变化）
 */
const pinState = new WeakMap<
    HTMLElement,
    { at: number; left: number; top: number }
>();

/**
 * 注入时的锚点，只用来找「文档」编辑区。
 * 表格单元格里的编辑器本身就是一个 .protyle（.table__cell-editor.protyle，
 * 见 siyuan-master app/src/assets/scss/protyle/_protyle.scss:1035），
 * 它内部的 .protyle-content 只有单元格那么大 —— 拿它算中心会把面板按到角落，
 * 而且单元格宽度会随输入变化，面板就"跟着内容漂"。所以从锚点往上找面积最大的那块。
 */
const pinAnchor = new WeakMap<HTMLElement, Element>();

/* ---------- 钉住诊断 ----------
 * PC 端「表格里窗口跟着内容跑」在沙盒里无法复现（表格单元格随输入变宽变高、
 * 只有真机点得出来）。没有日志只能盲改，所以这里把定位全过程的每个关键量都记下来：
 *   选中的基准区   area=L,T,W,H   ← 决定"文档中心"到底取到了谁
 *   面板实际矩形   r=L,T,W,H      ← 真正的观测量；跟着内容跑就是它变了
 *   目标坐标       st=L,T         ← 我们冻结下来的坐标
 *   内联 left/top  il=L,T         ← 有人改写就会变（配合 mk:pin-write 看是谁）
 *   生效与否       位置对不上 → mk:pin-fix（修正）或 pin-stuck（left/top 根本不起作用）
 * 每次会话上限 90 条，避免把 300 条的环形缓冲挤爆。
 */
let pinDiagCount = 0;
/** 正在写 left/top（style 观察器据此跳过自己） */
let pinWriting = false;
/** 坐标回补的次数（只用于限流日志） */
let pinFixCount = 0;
/** 连续回补却毫无效果的次数 —— left/top 被更强的规则钉住了 */
let pinStuckCount = 0;

const r0 = (n: number) => Math.round(n);

/** 元素简述（诊断用，避免整条 className 太长） */
function elDesc(el: Element | null): string {
    if (!el) {
        return "-";
    }
    try {
        let tag = String(el.tagName || "?").toLowerCase();
        const cls =
            typeof (el as HTMLElement).className === "string"
                ? (el as HTMLElement).className
                : "";
        const c = String(cls || "")
            .split(/\s+/)
            .filter(Boolean)
            .slice(0, 2)
            .join(".");
        return c ? tag + "." + c : tag;
    } catch (e) {
        return "?";
    }
}

/**
 * 面板元素的稳定编号（诊断用）。
 * 页面上有 3 个 `.protyle-util`（文档、单元格编辑器、另一个 protyle），
 * `elDesc` 只能看出父节点长什么样、分不清是哪一只 ——
 * 日志里 66ms 内出现 5 次 `mk:inject` 时，靠这个编号才能判断
 * 是「同一只面板被反复注入」还是「注入打到了别的 util 上」。
 */
const panelUids = new WeakMap<Element, number>();
let panelUidSeq = 0;
function panelUid(el: Element | null): number {
    if (!el) {
        return -1;
    }
    let id = panelUids.get(el);
    if (!id) {
        id = ++panelUidSeq;
        panelUids.set(el, id);
    }
    return id;
}

/** 面板标题（诊断用）：公式面板恒为「数学公式 / 行级公式」 */
function panelTitleText(panel: HTMLElement | null): string {
    if (!panel) {
        return "-";
    }
    try {
        const t = panel.querySelector(
            ".fn__flex-1.resize__move"
        ) as HTMLElement | null;
        const s = ((t && t.innerText) || "").trim().replace(/\s+/g, "_");
        return s ? s.slice(0, 10) : "-";
    } catch (e) {
        return "?";
    }
}

function pinDiag(tag: string, panel: HTMLElement, extra = "") {
    if (!getSettings().diagnosticsEnabled || pinDiagCount >= 90) {
        return;
    }
    pinDiagCount++;
    try {
        const r = panel.getBoundingClientRect();
        const st = pinState.get(panel);
        let pos = "?";
        try {
            pos = getComputedStyle(panel).position;
        } catch (e) {
            // ignore
        }
        const il = parseFloat(panel.style.getPropertyValue("left"));
        const it = parseFloat(panel.style.getPropertyValue("top"));
        const parts = [
            "op=" + (getSettings().keyboardPlacement === "bottom" ? "btm" : "bel"),
            "pin=" + (panel.classList.contains(PANEL_PINNED_CLASS) ? 1 : 0),
            "drag=" +
                (panel.firstElementChild?.getAttribute("data-drag") === "true"
                    ? 1
                    : 0),
            "pos=" + pos,
            "r=" + r0(r.left) + "," + r0(r.top) + "," + r0(r.width) + "," + r0(r.height),
            "st=" + (st ? r0(st.left) + "," + r0(st.top) : "-"),
            "il=" + (isNaN(il) ? "-" : r0(il)) + "," + (isNaN(it) ? "-" : r0(it)),
            "vh=" + window.innerHeight,
        ];
        emitDiag(
            "mk:pin",
            tag + " " + parts.join(" ") + (extra ? " " + extra : "")
        );
    } catch (e) {
        // ignore
    }
}

/** 「文档中心」基准：从 from 往上，取面积最大的 .protyle-content（太小的按单元格处理，跳过） */
function docAreaRect(from: Element | null) {
    const vp = {
        left: 0,
        top: 0,
        width: window.innerWidth,
        height: window.innerHeight,
        src: "viewport",
    };
    let best: {
        left: number;
        top: number;
        width: number;
        height: number;
        src: string;
    } | null = null;
    let node: Element | null = from;
    while (node) {
        if (node.classList && node.classList.contains("protyle")) {
            const c = node.querySelector(".protyle-content") as HTMLElement | null;
            if (c) {
                const r = c.getBoundingClientRect();
                if (
                    r.width > 320 &&
                    r.height > 200 &&
                    (!best || r.width * r.height > best.width * best.height)
                ) {
                    best = {
                        left: r.left,
                        top: r.top,
                        width: r.width,
                        height: r.height,
                        src: elDesc(node) + ">" + elDesc(c),
                    };
                }
            }
        }
        node = node.parentElement;
    }
    return best || vp;
}

/**
 * 写坐标（唯一入口）。
 * 用【内联 + important】：优先级高于任何样式表规则，思源 setPosition() 写的
 * 内联 top/left 也压不过它 —— 这是"内容变化不再带动窗口"的硬保证。
 */
function writePin(panel: HTMLElement, left: number, top: number) {
    const l = r0(left);
    const t = r0(top);
    pinWriting = true;
    try {
        panel.style.setProperty("--mk-panel-left", l + "px");
        panel.style.setProperty("--mk-panel-top", t + "px");
        // position 也写内联：样式表里万一有更具体的规则（例如思源移动端的
        // .protyle-util--mobile 把面板改成 absolute），left/top 的语义就变了，
        // 面板会按祖先定位而不是视口定位 —— 看起来就是"钉不住"。
        panel.style.setProperty("position", "fixed", "important");
        panel.style.setProperty("left", l + "px", "important");
        panel.style.setProperty("top", t + "px", "important");
    } finally {
        pinWriting = false;
    }
}

/** 目标坐标写入 CSS 变量与内联样式，并打上钉住标记 */
function applyPin(panel: HTMLElement, left: number, top: number) {
    writePin(panel, left, top);
    panel.classList.add(PANEL_PINNED_CLASS);
}

/**
 * 写完立刻量一次：视口坐标与目标不符就把差值补回去（最多迭代一次）。
 *
 * 为什么需要：`.protyle-util` 是 position:fixed，正常情况下 left/top 就是视口坐标。
 * 但只要面板的某个祖先带了 transform / filter / will-change，fixed 的包含块就变成
 * 那个祖先，left/top 会被整体平移 —— 面板看着"没钉在中心"，之后内容一变还会跟着漂。
 * 这个回补与漂移看护用的是同一套差值补偿，与"谁把坐标改错了"无关。
 */
function settlePin(panel: HTMLElement, st: { left: number; top: number }) {
    const r = panel.getBoundingClientRect();
    const dx = st.left - r.left;
    const dy = st.top - r.top;
    if (Math.abs(dx) <= 1.5 && Math.abs(dy) <= 1.5) {
        pinStuckCount = 0;
        return;
    }
    const curL = parseFloat(panel.style.getPropertyValue("left")) || 0;
    const curT = parseFloat(panel.style.getPropertyValue("top")) || 0;
    writePin(panel, curL + dx, curT + dy);
    if (pinFixCount < 8) {
        pinFixCount++;
        emitDiag("mk:pin-fix", "init dx=" + r0(dx) + " dy=" + r0(dy));
    }
}

/** 拔掉钉子：把当前位置固化为普通内联样式（视觉零跳动），位置交还思源 / 用户拖拽 */
function unpinPanel(panel: HTMLElement) {
    if (!panel.classList.contains(PANEL_PINNED_CLASS)) {
        return;
    }
    const rect = panel.getBoundingClientRect();
    panel.classList.remove(PANEL_PINNED_CLASS);
    panel.style.removeProperty("position");
    panel.style.removeProperty("left");
    panel.style.removeProperty("top");
    panel.style.removeProperty("--mk-panel-left");
    panel.style.removeProperty("--mk-panel-top");
    panel.style.left = Math.round(rect.left) + "px";
    panel.style.top = Math.round(rect.top) + "px";
}

/**
 * PC 端：把公式编辑面板（protyle-util）钉在编辑区（文档）中心。
 *
 * 背景一（高度暴涨）：思源 showRender() 的 autoHeight() 在触发 open-noneditableblock
 * 事件【之前】执行，插件随后注入 math-field + 虚拟键盘使面板高度暴涨（约 +400px）。
 * 此时若被编辑的公式块位于视口底部/右侧附近，面板会溢出屏幕或偏离文档中心。
 *
 * 背景二（跟着内容跑）：autoHeight() 还挂在 textarea 的 input 上
 * （protyle/toolbar/index.ts:1745 → 1621-1643），每次输入都会
 * setPosition(subElement, nodeRect.left + …, nodeRect.bottom, …)，把面板重新锚到公式块
 * 下方并按新的 clientHeight 重算水平居中。表格单元格里 nodeRect 会随输入变宽变高，
 * 于是面板整体"跟着内容位移"。
 *
 * v0.2.2 只冻结了 top、left 每轮重算，且基准取的是「最近的那个 .protyle-content」——
 * 表格场景下那个就是单元格本身，宽度随内容变 → 窗口照样左右漂。v0.2.3 改为：
 *   1. 基准取面积最大的 .protyle-content（单元格那块太小，被过滤）→ 真正的文档中心；
 *   2. left 与 top 一起冻结：开箱期（首钉后 900ms，键盘还在异步渲染）允许重算，
 *      之后内容再怎么变都不重算；
 *   3. 坐标写成内联 !important，双保险压过思源 setPosition()。
 *
 * v0.2.4（现场仍报"表格里窗口照跑"）补三处漏洞：
 *   1. **删掉 `keyboardPlacement === "bottom"` 的提前返回**。桌面端只要选过"底部"
 *      （设置文件跨端同步，手机上选过就会带过来），repositionPanel 直接 return，
 *      一次都没钉过 —— 面板于是完全跟着 autoHeight 跑。这是最可能的真凶。
 *   2. **底部挂载时按键盘实际高度收窄垂直可用区**，面板不再正中在键盘上。
 *   3. **写完立刻量一次（settlePin）+ 160ms 常驻看护（startPinWatch）**：
 *      祖先有 transform 时 fixed 的包含块不是视口，left/top 会被整体平移；
 *      这里按差值补偿，与"谁改错了"无关，也不依赖 !important 是否生效。
 * 全过程有 pin / pinw / pinfix / pinstuck 四条诊断可查（见 diag.ts）。
 *
 * 幂等且轻量，可在键盘渲染完成、键盘布局切换、窗口缩放后重复调用。
 * 用户拖拽/缩放时（pointerdown 命中 .resize__*）会先 unpinPanel()，之后走
 * data-drag 分支：只 clamp 防超屏，不再强制居中。
 */
function repositionPanel(panel: HTMLElement, why = "call") {
    if (isMobile) {
        return;
    }
    // 用户拖拽/缩放过后（思源 moveResize afterCB 设置 data-drag="true"），
    // 尊重用户位置：只 clamp 防超屏，不强制居中。
    // 注意：data-drag 是思源的持久属性（面板单例复用且思源从不清理），
    // 因此 injectEditor 在注入时已先移除残留标记，此处读到的只可能是本次会话
    // 用户拖拽产生的，不会误伤。
    const flexCol = panel.firstElementChild as HTMLElement | null;
    if (flexCol?.getAttribute("data-drag") === "true") {
        unpinPanel(panel);
        clampToViewport(panel);
        pinDiag("drag", panel, "why=" + why);
        return;
    }
    const rect = panel.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // 顶部避开顶栏（tab 栏）
    const topBarEl = document.querySelector(
        ".layout__header"
    ) as HTMLElement | null;
    const minTop = topBarEl ? topBarEl.getBoundingClientRect().bottom : 0;

    // 「底部」挂载：键盘 fixed 在屏幕底部，垂直可用区必须扣掉键盘本身，
    // 否则面板会正中在键盘上。v0.2.2 之前这里直接 return（桌面端选了"底部"就
    // 完全不做定位），面板于是跟着思源 autoHeight 走 —— 这也是一条"跟着内容跑"的路径。
    const bottomMode = getSettings().keyboardPlacement === "bottom";
    let kbH = 0;
    if (bottomMode) {
        const kbEl = document.querySelector(
            ".math-keyboard-container--bottom"
        ) as HTMLElement | null;
        if (kbEl) {
            kbH = Math.round(kbEl.getBoundingClientRect().height);
        }
    }
    const maxBottom = Math.max(minTop + 120, vh - kbH - 8);

    const now = Date.now();
    const st = pinState.get(panel);
    let left: number;
    let top: number;
    let frozen = 0;
    let areaInfo = "";
    if (st && now - st.at > 900) {
        // 冻结：位置完全沿用首钉结果。面板长高由 CSS max-height 兜住（内部滚动），
        // 所以这里不做"溢出上移"，否则又会变成"越输入越往上跑"。
        frozen = 1;
        left = st.left;
        top = st.top;
    } else {
        const a = docAreaRect(pinAnchor.get(panel) || panel.parentElement);
        areaInfo =
            "a=" + a.src + ":" + r0(a.left) + "," + r0(a.top) + "," +
            r0(a.width) + "," + r0(a.height);
        const usable = Math.min(a.height, maxBottom - a.top);
        left = a.left + (a.width - rect.width) / 2;
        top = a.top + (usable - rect.height) / 2;
    }
    // 只做「不越界」的兜底：视口变小 / 面板超出左右边 / 比可用高度还高
    left = Math.max(8, Math.min(left, vw - rect.width - 8));
    top = Math.max(
        minTop + 4,
        Math.min(top, Math.max(minTop + 4, maxBottom - rect.height))
    );
    const L = r0(left);
    const T = r0(top);
    pinState.set(panel, { at: st ? st.at : now, left: L, top: T });
    applyPin(panel, L, T);
    // 写完之后再量一次：包含块不是视口时（祖先有 transform）差值补偿
    settlePin(panel, { left: L, top: T });
    pinDiag(
        "repos",
        panel,
        "why=" + why + " fz=" + frozen + (areaInfo ? " " + areaInfo : "")
    );
}

/**
 * 钉住看护：常驻低频比对，位置被谁挪了就补回去。
 *
 * 与「内联 !important」是两道互补的保险：!important 保证样式优先级，
 * 这里保证**观测量**（getBoundingClientRect）与目标一致 —— 即使动它的是
 * 祖先 transform、键盘容器高度变化、或任何我们没预料到的代码。
 * 只在桌面端、且面板处于钉住状态时运行，每 160ms 读一次 rect，开销可忽略。
 */
let pinWatchTimer: any = null;
function startPinWatch(panel: HTMLElement) {
    if (isMobile) {
        return;
    }
    // 面板是单例复用的：新会话必须让旧看护彻底停下，否则它会继续去修正这个面板，
    // 但目标坐标还停留在上一个会话（位置会莫名其妙跳到上次的中心点）。
    stopPinWatch();
    pinWatchTimer = setInterval(() => {
        if (!panel.isConnected || !panel.classList.contains(PANEL_PINNED_CLASS)) {
            return;
        }
        const st = pinState.get(panel);
        if (!st) {
            return;
        }
        const r = panel.getBoundingClientRect();
        const dx = st.left - r.left;
        const dy = st.top - r.top;
        if (Math.abs(dx) <= 1.5 && Math.abs(dy) <= 1.5) {
            pinStuckCount = 0;
            return;
        }
        const curL = parseFloat(panel.style.getPropertyValue("left")) || 0;
        const curT = parseFloat(panel.style.getPropertyValue("top")) || 0;
        writePin(panel, curL + dx, curT + dy);
        pinStuckCount++;
        if (pinFixCount < 8) {
            pinFixCount++;
            emitDiag(
                "mk:pin-fix",
                "watch dx=" + r0(dx) + " dy=" + r0(dy) +
                " il=" + r0(curL) + "," + r0(curT)
            );
        }
        if (pinStuckCount >= 10) {
            // 连补 10 次位置都没变：left/top 被更强的规则压住了（或包含块在缩放），
            // 停手并留证据，避免无限写样式。
            stopPinWatch();
            emitDiag("mk:pin-stuck", "dx=" + r0(dx) + " dy=" + r0(dy));
        }
    }, 160);
}

function stopPinWatch() {
    if (pinWatchTimer) {
        clearInterval(pinWatchTimer);
        pinWatchTimer = null;
    }
}

/** 延迟一拍重新居中面板（等思源 autoHeight / MathLive 键盘渲染先执行完） */
function scheduleReposition(panel: HTMLElement, delay = 0, why = "timer") {
    if (isMobile) {
        return;
    }
    setTimeout(() => {
        if (panel.isConnected) {
            repositionPanel(panel, why + "@" + delay);
        }
    }, delay);
}

/* ---------- 豁免壳：让思源的「点到编辑器外面」判据认不出我们的 UI ----------
 *
 * 思源 3.8.9 的表格富单元格编辑器（tableCellRichEditor.ts:444-447）在 document
 * 捕获阶段监听 pointerdown，判据是：
 *
 *   belongsToEditor(t) = host.contains(t) || toolbar.subElement.contains(t)
 *                        || t.closest("#keyboardToolbar,#commonMenu,.b3-dialog")
 *   不满足 → finish()   // 只跑 commit()，**不跑** closeSubElement
 *
 * 我们的虚拟键盘挂在 document.body（bottom 模式）上，既不在 host 里，也不在
 * subElement 里 —— 每按一个键都等于「点到了编辑器外面」，编辑器被拆、面板被拆，
 * 而 commit() 读到的是还没回写的旧 data-content ⇒ 公式内容丢失。
 *
 * 判据里有 `.b3-dialog` 这个**类名**（不是 id），所以给注入的 UI 套一层
 * `display:contents` 的 `.b3-dialog` 壳即可豁免：`closest()` 能命中，而
 * `display:contents` 不生成盒子 → 不参与布局、不产生定位包含块、不继承弹窗样式，
 * 键盘仍然是相对视口的 fixed。思源随后会走正常的
 * hideElements → closeSubElement → 回写 data-content 这条路径，内容自然保住。
 */
function exemptFromCellEditorFinish(el: HTMLElement) {
    const parent = el.parentElement;
    if (!parent || parent.classList.contains("mk-exempt")) {
        return;
    }
    const shell = document.createElement("div");
    shell.className = "b3-dialog mk-exempt";
    shell.setAttribute(
        "style",
        "display:contents!important;position:static!important;" +
            "background:none!important;box-shadow:none!important;" +
            "border:0!important;padding:0!important;margin:0!important;"
    );
    parent.insertBefore(shell, el);
    shell.appendChild(el);
}

/** 拆壳（清理时调用；面板是单例复用的，留着会越堆越多） */
function unwrapExempt(el: HTMLElement) {
    const shell = el.parentElement;
    if (!shell || !shell.classList.contains("mk-exempt")) {
        return;
    }
    if (shell.childElementCount <= 1) {
        shell.remove();
    } else {
        shell.parentElement?.insertBefore(el, shell);
    }
}

/**
 * 在公式编辑面板中注入 math-field 与常驻虚拟键盘，
 * 并维护 math-field 与思源原生 textarea 的双向同步。
 * 返回清理函数。
 */
function injectEditor(
    panel: HTMLElement,
    textarea: HTMLTextAreaElement,
    openDetail?: any
): (() => void) | null {
    if (panel.querySelector(".math-keyboard-panel")) {
        return null; // 已注入
    }
    // 新会话从这里开始。上一会话尚未执行完的定时回写、目标搜寻与关闭复核，
    // 只要发现代次不一致就不得再碰 DOM，否则同单元格同序号的新公式会被旧值覆盖。
    const sessionId = ++mathSessionSeq;
    // 记录"真身"，供 guard 的自愈重注入使用
    lastInjection = { panel, textarea };
    emitDiag(
        "mk:inject",
        (isMobile ? "mobile" : "desktop") + "/" + injectSource +
        " @" + elDesc(panel.parentElement) +
        " host=" + (panel.closest(".table__cell-editor") ? 1 : 0) +
        " u=" + panelUid(panel) +
        " s=" + sessionId +
        " len=" + textarea.value.length +
        " t=" + panelTitleText(panel)
    );
    // 标记面板：CSS 据此限制最大高度（配合 JS 居中，保证不超出屏幕）
    panel.classList.add("math-keyboard-panel-active");

    // 关键：重置思源遗留的 data-drag 标记。
    // 面板是思源单例复用的（关闭仅 fn__none 隐藏、DOM 永不移除），一旦用户拖拽/缩放过，
    // moveResize 的 afterCB 会设置 data-drag="true" 且思源从不清理，导致：
    //   1. 思源 autoHeight() 直接跳过定位（面板停留在上次拖拽位置，窗口变化后即超屏）；
    //   2. 本插件的 repositionPanel() 也检测到 data-drag 而放弃居中。
    // 这正是「不在文档中心 / 超出屏幕」反复出现的根因。
    // 注入后面板高度剧变，旧位置/尺寸失去意义，一律重置为自动定位；
    // 用户可再次拖拽，拖拽后本次会话通过下方 MutationObserver 检测并尊重其位置。
    const flexCol = panel.firstElementChild as HTMLElement | null;
    flexCol?.removeAttribute("data-drag");
    // 上一个会话（公式 → 代码块 → 公式）的钉住状态作废，本次重新算中心点
    pinState.delete(panel);
    // 锚点：用于找「文档」编辑区。表格单元格编辑器自己也是 .protyle，
    // 从它往上找面积最大的 .protyle-content 才等于真正的文档区。
    pinAnchor.set(panel, panel.closest(".table__cell-editor") || panel);
    // 诊断预算按会话重置
    pinDiagCount = 0;
    pinFixCount = 0;
    pinStuckCount = 0;
    // 桌面端先记一条基线：注入瞬间的 rect / 位置来源。
    // 如果整份日志里只有这一条 pin 而没有 pin repos，说明钉住逻辑根本没跑起来。
    if (!isMobile) {
        pinDiag("start", panel, "why=inject src=" + injectSource);
    }

    const content =
        (panel.querySelector(":scope > .fn__flex-column") as HTMLElement) ||
        panel;
    const scroll = panel.querySelector(
        ".protyle-util__scroll"
    ) as HTMLElement | null;

    // --- math-field（位于原生 LaTeX 输入框下方）---
    const wrapper = document.createElement("div");
    wrapper.className = "math-keyboard-panel";

    const mf = new MathfieldElement();
    mf.className = "math-keyboard-field";
    /* manual：不自动弹出，由插件手动控制键盘显隐。
     * v0.4.8：属性与 attribute 双写。MathLive 0.106 的 VirtualKeyboard 在
     * document 上装了 focusout 监听，policy 不是 manual 就 300ms 后自动 hide()；
     * 只写 JS 属性时，一旦元素被 upgrade / 选项被 normalize 覆盖，就会退回
     * "auto" —— 现场表现是「面板开着，键盘每隔一两秒自己没了，按键全落空」。 */
    (mf as any).mathVirtualKeyboardPolicy = "manual";
    try {
        mf.setAttribute("math-virtual-keyboard-policy", "manual");
    } catch (e) {
        // ignore
    }
    mf.value = textarea.value;
    /* v0.4.8：把「自动收起」开关的实际值记进时间线。
     * 只要这行是 policy=manual，MathLive 的 focusout 自动 hide 就不该出现；
     * 若仍是 auto，说明元素被重新 upgrade / 选项被覆盖，需要另找路径。 */
    emitDiag(
        "mk:session",
        "policy=" + ((mf as any).mathVirtualKeyboardPolicy || "?") +
        " attr=" + (mf.getAttribute("math-virtual-keyboard-policy") || "-") +
        " vk=" + (window.mathVirtualKeyboard ? 1 : 0)
    );
    wrapper.appendChild(mf);

    let ocrButton: HTMLElement | null = null;
    let ocrContainer: HTMLElement | null = null;
    let ocrDispose: (() => void) | null = null;
    const closeOcr = () => {
        ocrDispose?.();
        ocrDispose = null;
        ocrContainer?.remove();
        ocrContainer = null;
        kbContainer.hidden = false;
        if (sessionActive && sessionId === mathSessionSeq) {
            try {
                vk?.show();
                mf.focus();
            } catch (e) {
                // ignore
            }
        }
    };
    const openOcr = () => {
        if (!ocrLauncher || ocrContainer) {
            return;
        }
        kbContainer.hidden = true;
        vk?.hide();
        ocrContainer = document.createElement("div");
        ocrContainer.className = "math-keyboard-container math-ocr-inline";
        kbContainer.after(ocrContainer);
        ocrDispose = ocrLauncher(
            ocrContainer,
            latex => {
                mf.setValue(latex);
                onMfInput();
                flushPending("ocr");
            },
            () => {
                onMfInput();
                flushPending("ocr");
                closeOcr();
            },
            closeOcr
        );
    };
    const installOcrButton = () => {
        if (!ocrLauncher || ocrButton || !sessionActive || sessionId !== mathSessionSeq) {
            return;
        }
        const keyboardToggle = mf.shadowRoot?.querySelector(
            "[part=virtual-keyboard-toggle]"
        );
        if (!keyboardToggle) {
            return;
        }
        ocrButton = document.createElement("span");
        ocrButton.className = "ML__virtual-keyboard-toggle math-ocr-entry";
        ocrButton.setAttribute("part", "math-ocr-toggle");
        ocrButton.setAttribute("role", "button");
        ocrButton.setAttribute("tabindex", "0");
        ocrButton.setAttribute("aria-label", editLabels.ocr);
        ocrButton.innerHTML = OCR_ENTRY_ICON;
        const keyboardSvg = keyboardToggle.querySelector("svg");
        const ocrSvg = ocrButton.querySelector("svg");
        if (keyboardSvg && ocrSvg) {
            const rect = keyboardSvg.getBoundingClientRect();
            if (rect.width && rect.height) {
                ocrSvg.style.width = `${rect.width}px`;
                ocrSvg.style.height = `${rect.height}px`;
            }
        }
        ocrButton.addEventListener("pointerdown", event => {
            event.preventDefault();
            event.stopPropagation();
            openOcr();
        });
        keyboardToggle.after(ocrButton);
    };

    // 占位符高亮：mathlive 0.106 把占位符渲染成空的 <span data-atom-id="...">，
    // 方框字符由 CSS ::before content 绘制；被选中的占位符带 .ML__selected 类。
    // 直接给选中占位符（含 ::before）上蓝底，填入内容后选区消失、蓝底随之消失。
    if (mf.shadowRoot) {
        const toggleStyle = document.createElement("style");
        toggleStyle.textContent = `
:host(.math-keyboard-field) span[data-atom-id].ML__selected,
:host(.math-keyboard-field) span[data-atom-id].ML__selected::before{
    background: var(--selection-background-color, hsl(212, 95%, 88%)) !important;
    color: var(--selection-color, hsl(212, 70%, 20%)) !important;
    border-radius: 2px;
}
:host-context(html[data-theme-mode="dark"]) :host(.math-keyboard-field) span[data-atom-id].ML__selected,
:host-context(html[data-theme-mode="dark"]) :host(.math-keyboard-field) span[data-atom-id].ML__selected::before{
    background: hsl(212, 50%, 32%) !important;
    color: hsl(212, 90%, 92%) !important;
}`;
        mf.shadowRoot.appendChild(toggleStyle);
    }

    // --- 键盘容器（位于 math-field 下方，面板最底部）---
    const kbContainer = document.createElement("div");
    kbContainer.className = "math-keyboard-container";

    // 顺序：工具条 → 原生 textarea(scroll) → 可视化输入框 → 虚拟键盘
    if (scroll && scroll.parentElement === content) {
        scroll.after(wrapper);
    } else if (textarea.parentElement) {
        textarea.parentElement.after(wrapper);
    } else {
        content.appendChild(wrapper);
    }
    // 挂载位置（设置）：编辑器下方（面板内，桌面端默认）/ 屏幕底部（body fixed，移动端默认）
    const bottomMode = getSettings().keyboardPlacement === "bottom";
    if (bottomMode) {
        kbContainer.classList.add("math-keyboard-container--bottom");
        document.body.appendChild(kbContainer);
        // 移动端：面板同时改造成贴在键盘上方的 bottom sheet（样式见 index.scss），
        // 像「输入框 + 系统输入法」那样一上一下贴着屏幕底，而不是浮在屏幕中间。
        if (isMobile) {
            panel.classList.add("math-keyboard-panel-bottom");
        }
    } else {
        wrapper.after(kbContainer);
    }

    // 键盘实测高度 → CSS 变量 --mk-keyboard-height，bottom sheet 的 bottom 值由它驱动。
    // 键盘渲染是异步的、切换布局会改行数、收起键盘时高度归零，所以用 ResizeObserver
    // 持续跟随，而不是在注入时算一次。
    const syncKbHeight = () => {
        const h = Math.round(kbContainer.getBoundingClientRect().height);
        panel.style.setProperty("--mk-keyboard-height", h + "px");
    };
    let kbResizeObserver: ResizeObserver | null = null;
    if (bottomMode && isMobile) {
        syncKbHeight();
        if (typeof ResizeObserver !== "undefined") {
            kbResizeObserver = new ResizeObserver(() => syncKbHeight());
            kbResizeObserver.observe(kbContainer);
        }
    }

    // 防御：阻止注入区域内的事件冒泡到 window。
    // 思源移动端在 window click 且 target 不在 .protyle-util 内时会关闭面板，
    // 这里双保险，确保我们的 UI 上发生的任何交互都不会外泄。
    const stopProp = (ev: Event) => ev.stopPropagation();
    for (const el of [wrapper, kbContainer]) {
        el.addEventListener("click", stopProp);
        el.addEventListener("pointerdown", stopProp);
        el.addEventListener("pointerup", stopProp);
        el.addEventListener("touchstart", stopProp);
        el.addEventListener("touchend", stopProp);
    }

    // --- 双向同步（防回环）---
    let syncing = false;
    // 反向回写（textarea → math-field）仅在用户主动编辑 textarea 时进行，
    // 用 focus/blur 标记，避免思源侧回显/规范化触发的 input 事件重置 mf 选区
    let editingTextarea = false;
    const onTaFocus = () => {
        editingTextarea = true;
    };
    const onTaBlur = () => {
        editingTextarea = false;
    };
    const inputEvt = new Event("input", { bubbles: true, cancelable: true });

    /* ── 回写与持久化边界 ────────────────────────────────────────────
     * 输入链：mf input → textarea.value → 思源 input 监听 → data-content。
     * 普通 Protyle 最终由 updateTransactionElement() 提交；ProtyleLite 只能交给
     * 原生 closeSubElement → MutationObserver → onChange → commit() 链落库。
     *
     * 表格 finish() 可能只 commit、不 closeSubElement，因此外部手势、页面隐藏和
     * 面板关闭前都必须先 flushPending()。诊断只观察这条链，不参与写入决策。
     */
    let writeBackTimer: any = null;
    /** 尚未派发给思源的 LaTeX；null = 没有待提交内容 */
    let pendingLatex: string | null = null;
    /** 上一次真正派发过的值，避免重复派发引发无谓重渲染 */
    let lastSent = textarea.value;
    /** 本次会话里用户按了多少次虚拟键盘（用于确认 finish() 是不是被键盘点击触发的） */
    let kbTapCount = 0;
    /** 本次会话里用户点了多少次快捷工具条（v0.4.6 诊断：确认豁免真的生效） */
    let companionTaps = 0;

    const escDecode = (s: string) =>
        s
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"')
            .replace(/&amp;/g, "&");
    const squash = (s: string) => escDecode(s).replace(/\s+/g, "");

    /* ── 活动目标节点定位 ─────────────────────────────────────────────
     * 表格重排会让 showRender 捕获的 span 游离。每次回写都按
     * 「块 ID + 单元格序号 + 公式序号」重新定位当前节点，再进入事务分支。
     * data-content 使用与思源一致的属性转义，避免 Lute 往返时双重转义。
     */
    // 公式节点的选择器有三档，按「可靠性」从高到低：
    //   1. data-subtype="math"      —— 思源自己的判据（mathRender.ts:29）
    //   2. data-type~="inline-math" —— Lute 输出的行级公式标记
    //   3. .katex                   —— KaTeX 渲染出的根节点
    // 第 3 档是 v0.2.8 新加的兜底：移动端表格单元格里的行级公式在**部分状态**下
    // 会丢掉前两个属性（v0.2.7 日志里的 `nm=0 all=3` 就是这种现象 —— 单元格里
    // 明明画着公式，`[data-subtype="math"]` 却一个都查不到）。KaTeX 只要渲染了
    // 就一定在，所以从 `.katex` 反推它包着的那个 span 最稳。
    const MATH_SEL =
        '[data-type~="inline-math"], [data-subtype="math"], [data-type~="NodeMathBlock"]';
    /** 从 .katex 反推出的公式宿主元素（行级公式的外层 span） */
    const katexHost = (k: Element): HTMLElement => {
        let node: Element | null = k;
        for (let i = 0; i < 3 && node; i++) {
            if (node.hasAttribute && node.hasAttribute("data-content")) {
                return node as HTMLElement;
            }
            if (
                node.matches &&
                node.matches(MATH_SEL) &&
                node !== k
            ) {
                return node as HTMLElement;
            }
            node = node.parentElement;
        }
        // 走到头也没找到带 data-content 的宿主：退回 .katex 的直接父元素
        return ((k.parentElement || k) as HTMLElement) || (k as HTMLElement);
    };
    const mathNodesIn = (root: ParentNode | null): HTMLElement[] => {
        if (!root) {
            return [];
        }
        const out: HTMLElement[] = [];
        const seen = new Set<Element>();
        const push = (el: Element | null) => {
            if (!el || seen.has(el)) {
                return;
            }
            seen.add(el);
            out.push(el as HTMLElement);
        };
        try {
            (Array.from(root.querySelectorAll(MATH_SEL)) as Element[]).forEach(
                push
            );
            (
                Array.from(root.querySelectorAll(".katex")) as Element[]
            ).forEach(k => push(katexHost(k)));
        } catch (e) {
            // ignore
        }
        return out;
    };
    const escAttr = (s: string) =>
        s.replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");

    /** 最近一次的 LaTeX（不随 flush 清空，供直写随时使用） */
    let lastLatex = textarea.value;
    /**
     * 本轮公式会话仍在继续；只有用户点到插件 UI 之外，才允许思源真正关闭。
     * 系统 IME 收起也会调 closeSubElement，但那不等于用户要结束公式编辑。
     */
    let sessionActive = true;
    let allowSessionClose = false;
    let capturedThisSession = false;

    /* ── 会话被「非用户意愿」打断后的恢复（v0.4.4）──────────────────────
     *
     * v0.4.3 现场日志：新表格第一次开公式，`close-hold len=0` 之后
     * `input-restore hold0 cb=0 act=math-field` → 紧接着 `fo math-field`，
     * 之后所有按键都落在 body 上（kbTap 累到 38，一条 wb 都没有）。
     * 也就是说：面板虽然撤了 fn__none，焦点与关闭回调仍在被思源的反向操作
     * 覆盖（hideAllElements 会先给 subElement 加 fn__none、调用回调后再把
     * subElementCloseCB 置空，且它对**所有**编辑器循环执行）。
     *
     * 单点补一次不够，改成一个小看护窗口：close-hold 后 1.6s 内每 80ms
     * 重新断言「面板可见 / 关闭回调在位 / math-field 有焦点」，直到连续三次
     * 稳定才收工。用户一旦向外点击（allowSessionClose）立刻停手。
     */
    let resumeCtx: { tb: any; patched: any } | null = null;
    /** 本会话实际使用过的共享关闭补丁；清理时逐项按身份回收。 */
    const ownedClosePatches: SharedClosePatch[] = [];
    const trackClosePatch = (tb: any) => {
        const patch = hookSharedCloseOn(tb);
        if (patch && !ownedClosePatches.some((item) => item.patched === patch.patched)) {
            ownedClosePatches.push(patch);
        }
    };
    let resumeTimer: any = null;
    let resumeUntil = 0;
    let resumeOk = 0;
    let resumeFail = 0;
    let resumeLogs = 0;
    let rfTriedAt = 0;
    let lastRebindAt = 0;

    /**
     * 把焦点真正交回 math-field（v0.4.5）。
     *
     * 现场证据：close-hold 之后 `input-restore hold ... act=math-field` 成功过一次，
     * 紧接着 `fo math-field`；此后每一拍 `act=body`，`mf.focus()` 全部无效，
     * 直到用户手动「关掉再打开」公式键盘才恢复输入。
     *
     * 这种「focus() 返回了、activeElement 还是 body」的形态，多半是
     * MathLive 内部仍认为字段持有焦点（它的 focus 在状态未复位时会提前返回），
     * 所以按代价从小到大依次尝试：直接 focus → 先 blur 复位再 focus →
     * 聚焦它 shadow root 里的 textarea（宿主会同步拿到 activeElement）。
     */
    /* MathLive 0.106 的输入接收元素是 Shadow DOM 里的
     * `.ML__keyboard-sink`（contenteditable span，不是 textarea）。
     * 只有 `document.activeElement === mf` 并不代表能接收虚拟键盘按键：
     * 还必须让 `mf.shadowRoot.activeElement` 也落在内部元素上。
     * focusedMathfield() 从 deepActiveElement() 向上找 shadow host；宿主自身
     * 有焦点、内部却没焦点时，它返回 null，按键消息就没有接收方。
     * 这正是「首次打开公式，act=math-field，却怎么按都不上屏」的半焦点状态。 */
    const fieldSink = (): HTMLElement | null => {
        try {
            return mf.shadowRoot?.querySelector(
                ".ML__keyboard-sink, [part='keyboard-sink'], textarea"
            ) as HTMLElement | null;
        } catch (e) {
            return null;
        }
    };
    const hasDeepFieldFocus = (): boolean => {
        try {
            return document.activeElement === mf && !!mf.shadowRoot?.activeElement;
        } catch (e) {
            return false;
        }
    };
    const fieldFocusDesc = (): string => {
        let hf = 0;
        try {
            hf = typeof (mf as any).hasFocus === "function" && (mf as any).hasFocus() ? 1 : 0;
        } catch (e) {
            // ignore
        }
        return " deep=" + (hasDeepFieldFocus() ? 1 : 0) +
            " sink=" + (fieldSink() ? 1 : 0) + " hf=" + hf;
    };
    const forceFocusField = (): boolean => {
        if (hasDeepFieldFocus()) {
            return true;
        }
        const put = (el: any): boolean => {
            if (!el || typeof el.focus !== "function") {
                return false;
            }
            try {
                el.focus({ preventScroll: true });
            } catch (e) {
                try {
                    el.focus();
                } catch (e2) {
                    return false;
                }
            }
            return hasDeepFieldFocus();
        };
        /* v0.5.3：先走 MathLive 自己的 focus()。它不仅移动 DOM 焦点，还会把
         * 内部 blurred 状态复位并以 interactive 模式重绘 —— 新建公式块时缺的
         * 正是这一步：接收元素可能有焦点，但可视化框里仍不显示光标。 */
        try {
            (mf as any).focus({ preventScroll: true });
        } catch (e) {
            // ignore
        }
        const sink = fieldSink();
        /* 再直接聚焦真正的输入接收元素。只调 mf.focus() 会留下「MathLive 已聚焦、
         * Shadow DOM 内却没有按键接收方」的半焦点，所以两层都必须成立。 */
        if (put(sink)) {
            return true;
        }
        try {
            /* 宿主原生 focus 会触发 MathLive 的 focus 监听；随后再补一次 sink，
             * 覆盖首次 mount 时尚未建立内部监听/连接的时序。 */
            HTMLElement.prototype.focus.call(mf, { preventScroll: true });
        } catch (e) {
            // ignore
        }
        if (put(sink)) {
            return true;
        }
        try {
            (mf as any).blur();
            sink?.blur();
        } catch (e) {
            // ignore
        }
        return put(sink);
    };

    /**
     * 最后手段：整段「收起 → 再打开」重建 MathLive 与字段的绑定（v0.4.5）。
     *
     * 这正是用户在现场验证有效的操作：点面板上的键盘按钮关掉公式键盘、
     * 再点开，按键立刻就能上屏。既然 DOM focus 已经救不回来（原生层/思源
     * 那边把输入目标掐断了），就照这个已验证的路径重走一遍。
     * 1.2s 内只做一次，避免在恢复窗口里反复闪键盘。
     */
    const rebindKeyboard = (tag: string) => {
        if (!sessionActive || sessionId !== mathSessionSeq || isBlockMenuSwitch()) {
            return;
        }
        if (!isMobile) {
            retargetKeyboard(tag);
            return;
        }
        /* v0.4.8：节流从 1.2s 拉到 2.5s。
         * 重绑会真的 hide → show 一次，键盘会闪；v0.4.7 日志里它每 2.4s 跑一遍，
         * 用户连续按键正好落在闪烁的空档里 —— 主观感受就是「按键不灵」。
         * v0.5.1：1.5s。v0.5.0 日志里「拿不回焦点」时用户连续按了 60 次键（taps=60）
         * 才等到一次重绑 —— 2.5s 太长了，那段时间键盘在屏上、按键全落空。
         * 真正减少闪烁靠的是「别把焦点搞丢」（见 restoreFocusable 的 focusable-back），
         * 而不是靠拖长节流。 */
        if (Date.now() - lastRebindAt < 1500) {
            return;
        }
        lastRebindAt = Date.now();
        emitDiag("mk:input-rebind", tag);
        try {
            unhidePanel();
        } catch (e) {
            // ignore
        }
        try {
            window.mathVirtualKeyboard?.hide();
        } catch (e) {
            // ignore
        }
        setTimeout(() => {
            if (!sessionActive || sessionId !== mathSessionSeq) {
                return;
            }
            try {
                const svk = window.mathVirtualKeyboard;
                if (svk) {
                    if (svk.container !== kbContainer) {
                        svk.container = kbContainer;
                    }
                    svk.show();
                }
            } catch (e) {
                // ignore
            }
            forceFocusField();
            emitDiag(
                "mk:input-restore",
                "rebind act=" + elDesc(document.activeElement as Element | null)
            );
        }, 70);
    };

    const unhidePanel = (): boolean => {
        let changed = false;
        try {
            if (panel.classList.contains("fn__none")) {
                panel.classList.remove("fn__none");
                changed = true;
            }
            // 思源隐藏的是 toolbar.subElement；表格里 subElement 就是 .protyle-util，
            // 但外层偶尔还有壳（.b3-dialog / 弹出层），一并撤掉。
            let a: HTMLElement | null = panel.parentElement;
            let n = 0;
            while (a && a !== document.body && n++ < 6) {
                if (a.classList.contains("fn__none")) {
                    a.classList.remove("fn__none");
                    changed = true;
                }
                a = a.parentElement;
            }
        } catch (e) {
            // ignore
        }
        return changed;
    };

    /** 关闭回调是否在位；不在了就补回去（hideElements 会在回调返回后置空）。 */
    const ensureCloseCb = (): boolean => {
        const ctx = resumeCtx;
        if (!ctx) {
            return false;
        }
        try {
            if (ctx.tb.subElementCloseCB !== ctx.patched) {
                ctx.tb.subElementCloseCB = ctx.patched;
            }
        } catch (e) {
            return false;
        }
        return true;
    };

    /**
     * 把「面板可见 + 关闭回调在位 + math-field 有焦点」一次性拉回。
     * 返回 true 表示三项都成立。
     */
    const ensureField = (tag: string, forceLog = false): boolean => {
        if (sessionId !== mathSessionSeq || !sessionActive || isBlockMenuSwitch()) {
            return false;
        }
        const hid = unhidePanel();
        const cbWas = resumeCtx ? resumeCtx.tb.subElementCloseCB : null;
        ensureCloseCb();
        const cbOk = !!resumeCtx && resumeCtx.tb.subElementCloseCB === resumeCtx.patched;
        const ae0 = document.activeElement as HTMLElement | null;
        /* 用户正在用面板里的原生 textarea / 其它控件时不抢焦点，
         * 否则每 80ms 一次的看护会把人手打字打断。 */
        if (ae0 && ae0 !== mf && ae0 !== document.body && ae0 !== panel &&
            panel.contains(ae0)) {
            return false;
        }
        /* v0.4.7：只有落在工具条里的**输入控件**上才让出焦点。
         * 按钮 / 列表行不需要焦点，焦点停在那里等于离开编辑器 → 系统输入法收起。 */
        if (ae0 && isCompanionEditable(ae0)) {
            return cbOk && !hid;
        }
        const hadFocus = hasDeepFieldFocus();
        if (!hadFocus) {
            forceFocusField();
        }
        let focused = hasDeepFieldFocus();
        /* 焦点给不进去，通常不是 DOM 的问题，而是原生侧把 WebView 设成了不可聚焦
         * （hideKeyboard → setWebViewFocusable(false)）。先把它还回去再试一次；
         * 500ms 内只试一次，避免每 80ms 都穿一次原生桥。 */
        if (!focused && Date.now() - rfTriedAt > 500) {
            rfTriedAt = Date.now();
            try {
                const rf = (window as any).__mkRestoreFocusable;
                if (typeof rf === "function") {
                    rf(tag);
                }
            } catch (e) {
                // ignore
            }
            forceFocusField();
            focused = hasDeepFieldFocus();
        }
        if (!focused || hid || (resumeCtx && cbWas !== resumeCtx.patched)) {
            if (resumeLogs < 6 || forceLog) {
                resumeLogs++;
                emitDiag(
                    "mk:input-restore",
                    tag + " cb=" + (cbOk ? 1 : 0) +
                    " hid=" + (hid ? 1 : 0) +
                    " act=" + elDesc(document.activeElement as Element | null)
                );
            }
        }
        return focused && cbOk;
    };

    const stopResume = () => {
        if (resumeTimer) {
            clearInterval(resumeTimer);
            resumeTimer = null;
        }
        resumeUntil = 0;
        resumeOk = 0;
    };

    const startResume = (why: string) => {
        // 块菜单是显式任务切换，close-hold 的看护不得把面板和键盘再拉回来。
        if (isBlockMenuSwitch()) {
            return;
        }
        /* v0.4.5：窗口从 1.6s 拉到 4s。
         * 现场日志里，close-hold 之后 1.6s 内焦点一拍都没拿到（`end ok=0`），
         * 而用户真正开始按键往往在 2~4s 之后；看护一收工，后面就再没人拉焦点，
         * 于是「面板在、按键不上屏」。 */
        resumeUntil = Date.now() + 4000;
        resumeOk = 0;
        resumeFail = 0;
        // 原生桥可能在收 IME 时把 WebView 设成不可聚焦；不还回去，
        // DOM 焦点拿到了也收不到按键。输入法还在时它会自行跳过。
        try {
            const rf = (window as any).__mkRestoreFocusable;
            if (typeof rf === "function") {
                rf(why);
            }
        } catch (e) {
            // ignore
        }
        ensureField(why);
        try {
            const sharedVk = window.mathVirtualKeyboard;
            if (sharedVk) {
                if (sharedVk.container !== kbContainer) {
                    sharedVk.container = kbContainer;
                }
                if (!kbContainer.querySelector(".ML__keyboard.is-visible")) {
                    sharedVk.show();
                }
            }
        } catch (e) {
            // ignore
        }
        if (resumeTimer) {
            return;
        }
        resumeTimer = setInterval(() => {
            if (!sessionActive || sessionId !== mathSessionSeq ||
                allowSessionClose || Date.now() > resumeUntil) {
                emitDiag(
                    "mk:input-restore",
                    "end ok=" + resumeOk + " act=" + elDesc(document.activeElement as Element | null)
                );
                /* 窗口跑完仍没拿到焦点：说明 DOM 层已经救不回来，
                 * 直接走用户验证有效的「关掉再打开键盘」重建绑定。 */
                if (!hasDeepFieldFocus()) {
                    rebindKeyboard("end");
                }
                stopResume();
                return;
            }
            const ok = ensureField("keep");
            resumeOk = ok ? resumeOk + 1 : 0;
            if (resumeOk >= 3) {
                stopResume();
                return;
            }
            /* v0.4.5：连续拍数拿不到焦点就重绑一次键盘（内部节流）。
             * 只靠 focus() 已经证明无效，必须复刻现场手动恢复的那一步。
             * v0.5.1：阈值 3 → 2。现场日志里「拿不回焦点」这段每拍 80ms，
             * 3 拍 + 2.5s 节流意味着用户最多要盲按两秒多才恢复；而 rebind 本身
             * 只是 hide+show（70ms），代价远小于这段不可用时间。 */
            if (!ok) {
                resumeFail++;
                if (resumeFail >= 2) {
                    resumeFail = 0;
                    rebindKeyboard("keep");
                }
            } else {
                resumeFail = 0;
            }
        }, 80);
    };

    /**
     * 注入时定位「本次要编辑的公式」，并记下三种可重建的身份：
     *   1. node  —— 元素本身（面板重开、未重渲染时直接命中）
     *   2. blockId + cell + index —— 结构性坐标（节点被换成新的一个时用）
     *   3. orig + rect —— 内容指纹 + 屏幕位置（结构坐标也失效时的最后手段）
     */
    /* ── 捕获思源真正在编辑的那个节点（v0.3.0）─────────────────────────
     *
     * v0.2.6~0.2.9 都在靠「内容指纹 + 单元格序号」反推目标。新建行级公式时
     * textarea 是空的（`orig = ""`），空串会把场上所有空公式都算成命中，
     * 于是抓到的是别人、或者已经游离的旧节点 —— v0.2.8/0.2.9 日志里
     * `nm=0 node=0 inTb=0` 就是这个错误身份的下游表现。
     *
     * `protyle.toolbar.showRender(protyle, renderElement, …)` 是思源打开这个
     * 面板的唯一入口（toolbar/index.ts:1496），进来第一句就校验
     * `protyle.wysiwyg.element.contains(renderElement)`，所以参数里的节点
     * 一定是「活的、且在正文里」。包住它，身份就是确定的，不用再猜。
     */
    type ShowTarget = {
        el: HTMLElement;
        blockId: string;
        cell: number;
        index: number;
        orig: string;
        protyle: any;
    };
    let showTarget: ShowTarget | null = null;
    let showProtyle: any = null;
    let showSeq = 0;

    /**
     * 给「某一个 toolbar 实例」的关闭回调挂钩子（v0.4.0）。
     *
     * 为什么必须在 showRender 之后、且对实例逐个挂 ——
     * `subElementCloseCB` 是**实例属性**（`toolbar/index.ts:1800` 在 showRender
     * 里赋值），不是原型方法，所以没法像 showRender 那样一次 patch 原型。
     * 而表格单元格用的是独立的 ProtyleLite（`tableCellRichEditor.ts:617`），
     * 它有自己的 toolbar 实例。v0.2.9~v0.3.0 只给
     * `siyuan.mobile.editor.protyle.toolbar` 挂了钩子，表格里那次关闭回调
     * 落在 ProtyleLite 的实例上 —— 钩子从不执行，`close-fill` 一次都没打过。
     *
     * 后果链（这才是「禁用工具栏插件也写不进」的真因）：
     *   回调没被包 → 关闭时 textarea 还是空 → 思源走空值分支
     *   `renderElement.outerHTML = "<wbr>"`（toolbar/index.ts:1857-1860）
     *   → 公式被当场删掉，更谈不上落库。
     */
    /**
     * 关闭后复核（v0.4.0）。
     *
     * 思源自己的 `subElementCloseCB` 会 setAttribute(data-content) + processRender，
     * 再由 ProtyleLite 的 MutationObserver 触发 onChange → commit → 落库。
     * 但这条链每一环都可能静默失败：`renderElement.parentElement` 为空、
     * refresh 图标不是 active、`noChange` 判成「没改」……
     *
     * 所以关完之后核对一次：data-content 还是旧值，就用**思源自己的 input 监听**
     * 补一枪。那是唯一会正规地把 textarea.value 写进 data-content 并 processRender
     * 的路径 —— 绝不自己提事务，也就不会有 DOM / 模型分叉。
     */
    const verifyAfterClose = () => {
        if (sessionId !== mathSessionSeq ||
            !lastLatex || !showTarget || !showTarget.el) {
            return;
        }
        const el = showTarget.el;
        if (!el.isConnected) {
            return;
        }
        if (el.getAttribute("data-content") === escAttr(lastLatex)) {
            return;
        }
        try {
            const p =
                panel ||
                (document.querySelector(".protyle-util") as HTMLElement | null);
            const btn = p
                ? (p.querySelector('[data-type="refresh"]') as HTMLElement | null)
                : null;
            if (btn && !btn.classList.contains("block__icon--active")) {
                btn.classList.add("block__icon--active");
            }
            textarea.value = lastLatex;
            textarea.dispatchEvent(
                new Event("input", { bubbles: true, cancelable: true })
            );
            emitDiag("mk:close-retry", "len=" + lastLatex.length);
        } catch (e) {
            // ignore
        }
    };

    const closeHandler: SharedCloseHandler = (tb, cur, patched, args) => {
        // 共享钩子可能收到别的 Protyle / 已结束会话的通知，此时完全交还原生逻辑。
        if (sessionId !== mathSessionSeq || !sessionActive ||
            (tb.subElement && tb.subElement !== panel)) {
            return { handled: false };
        }
        trackClosePatch(tb);
        try {
            // 关之前把最新 LaTeX 抢写回 textarea，保证思源永远走非空分支。
            if (lastLatex && textarea.value !== lastLatex) {
                textarea.value = lastLatex;
                emitDiag("mk:close-fill", "len=" + lastLatex.length);
            }
            /* 收起系统 IME 不等于结束公式编辑。
             * hideAllElements 会先给 subElement 加 fn__none，调用回调后再把
             * subElementCloseCB 置空，所以恢复不能只做一次、也不能只在回调内做。
             * v0.4.4：记下本次的「toolbar + 包装后的回调」，交给看护窗口反复断言。 */
            // v0.6.3：菜单打开是显式离开公式输入；即使 800ms 放行窗口已过期，
            // 也不能再用 close-hold 复活面板，否则菜单与公式键盘会重叠。
            if (isMobile && !allowSessionClose && !isBlockMenuSwitch()) {
                resumeCtx = { tb, patched };
                panel.classList.remove("fn__none");
                emitDiag(
                    "mk:close-hold",
                    "len=" + lastLatex.length + " " + shortStack()
                );
                startResume("hold");
                return { handled: true };
            }
        } catch (e) {
            // ignore
        }
        const ret = cur.apply(tb, args);
        // 思源自己跑完之后复核：没写下去就用它的 input 监听补一枪。
        try {
            verifyAfterClose();
        } catch (e) {
            // ignore
        }
        return { handled: true, ret };
    };
    activeCloseHandler = closeHandler;

    /* 单元格定位的实现已全部上移到模块级 sharedFixRangeIntoSameCell /
     * sharedReparentIntoSameCell（v0.4.3 起原型钩子在 initMathLive 就装好，
     * 早于任何一轮 inject，不能再依赖会话闭包）。这里不再保留第二份实现，
     * 否则两套「选哪个单元格」的规则会各自演化并互相打脸。 */

    const captureShowTarget = (p: any, el: Element) => {
        try {
            const node = el as HTMLElement;
            const block = node.closest("[data-node-id]") as HTMLElement | null;
            const cell = node.closest("td, th") as HTMLElement | null;
            const cells = block
                ? (Array.from(block.querySelectorAll("td, th")) as HTMLElement[])
                : [];
            const scope = (cell || block) as ParentNode | null;
            const list = scope ? mathNodesIn(scope) : [];
            showSeq = ++mathTargetStampSeq;
            showTarget = {
                el: node,
                blockId: block ? block.getAttribute("data-node-id") || "" : "",
                cell: cell ? cells.indexOf(cell) : -1,
                index: Math.max(0, list.indexOf(node)),
                orig: node.getAttribute("data-content") || "",
                protyle: p,
            };
            showProtyle = p;
            capturedThisSession = true;
            try {
                node.setAttribute("data-mk-t", String(showSeq));
            } catch (e) {
                // ignore
            }
            const tapCell = block && lastCellEl && block.contains(lastCellEl)
                ? sharedCellDesc(block, lastCellEl)
                : "-";
            emitDiag(
                "mk:show",
                "b=" + (showTarget.blockId ? showTarget.blockId.slice(0, 6) : "-") +
                " cell=" + showTarget.cell +
                " tap=" + tapCell +
                " idx=" + showTarget.index +
                " nm=" + list.length +
                " dc=" + (showTarget.orig ? 1 : 0) +
                " inTb=" + (node.closest("table") ? 1 : 0) +
                " lite=" + (p && p.lite ? 1 : 0) +
                " ed=" + document.querySelectorAll('[data-editing="true"]').length +
                " tag=" + node.tagName.toLowerCase()
            );
        } catch (e) {
            // ignore
        }
    };

    /* 首轮 showRender 发生在注入之前：事件详情是快路径，共享钩子的 latestShow
     * 则覆盖表格等不派发插件事件的路径。两者都只使用仍连接在文档里的节点。 */
    const latestForPanel = latestShow &&
        Date.now() - latestShow.at < 30000 &&
        latestShow.toolbar && latestShow.toolbar.subElement === panel &&
        isMathRenderElement(latestShow.renderElement) &&
        (latestShow.renderElement as HTMLElement).isConnected
        ? latestShow
        : null;
    const initialShow = openDetail && openDetail.renderElement
        ? openDetail
        : latestForPanel;
    if (initialShow && initialShow.renderElement) {
        try {
            if (!capturedThisSession) {
                captureShowTarget(initialShow.protyle, initialShow.renderElement);
            }
            trackClosePatch(initialShow.toolbar);
        } catch (e) {
            // ignore
        }
    }

    const mathTarget = (() => {
        const orig = textarea.value;
        // 捕获到的那个节点优先：身份确定，不参与任何猜测。
        // 但要确认它还挂在文档里 —— showTarget 是跨面板保留的，上一轮的
        // 节点可能已被重渲染换掉，拿它算 rect 会得到全 0，后面全跟着错。
        if (showTarget && showTarget.el && showTarget.el.isConnected) {
            const r = showTarget.el.getBoundingClientRect();
            return {
                blockId: showTarget.blockId,
                cell: showTarget.cell,
                index: showTarget.index,
                node: showTarget.el,
                orig: showTarget.orig || orig,
                rect: {
                    left: r.left,
                    top: r.top,
                    width: r.width,
                    height: r.height,
                },
            };
        }
        const scopes: (ParentNode | null)[] = [
            document.querySelector(".table__cell-editor"),
            document.querySelector('[data-editing="true"]'),
            document.body,
        ];
        let hit: HTMLElement | null = null;
        for (const sc of scopes) {
            const list = mathNodesIn(sc);
            if (!list.length) {
                continue;
            }
            // 思源把 data-content 存成**转义后的文本**（escapeHtmlTextAndAttr），
            // 而 textarea.value 是解码后的原文（toolbar/index.ts:1737），两边要先对齐再比。
            const same = list.filter(n => {
                const c = n.getAttribute("data-content") || "";
                return c === orig || escDecode(c) === orig;
            });
            if (same.length === 1) {
                hit = same[0];
                break;
            }
            if (same.length > 1) {
                // 同内容出现多个（比如空公式）：优先取「表格里那个」，否则取第一个
                hit = same.filter(n => n.closest("table"))[0] || same[0];
                break;
            }
            if (list.length === 1 && sc !== document.body) {
                hit = list[0];
                break;
            }
        }
        if (!hit) {
            return null;
        }
        const block = hit.closest("[data-node-id]");
        if (!block) {
            return null;
        }
        const cells = Array.from(
            block.querySelectorAll("td, th")
        ) as HTMLElement[];
        const cell = hit.closest("td, th") as HTMLElement | null;
        const idx = mathNodesIn(cell || block).indexOf(hit);
        const r = hit.getBoundingClientRect();
        return {
            blockId: block.getAttribute("data-node-id") || "",
            cell: cell ? cells.indexOf(cell) : -1,
            index: idx < 0 ? 0 : idx,
            node: hit,
            orig: orig,
            rect: {
                left: r.left,
                top: r.top,
                width: r.width,
                height: r.height,
            },
        };
    })();

    /* v0.4.6：思源的原生 textarea 是单例复用的。
     *
     * 新建行级公式时它可能还留着上一个公式的 value（现场：「新建公式块后
     * 出现的还是上次公式的内容，输入却没落到新单元格」）。判据要足够严，
     * 否则会误清用户正在编辑的空公式：只有当目标节点本身是空的，
     * 而 textarea 里的值**与文档中另一个公式节点完全相同**时，才认定为残留。
     */
    if (mathTarget && !mathTarget.orig && textarea.value) {
        const stale = textarea.value;
        let duplicated = false;
        try {
            for (const n of mathNodesIn(document)) {
                if (n !== mathTarget.node &&
                    (n.getAttribute("data-content") || "") === stale) {
                    duplicated = true;
                    break;
                }
            }
        } catch (e) {
            // ignore
        }
        if (duplicated) {
            emitDiag("mk:stale-ta", "len=" + stale.length + " dc=0");
            textarea.value = "";
            try {
                mf.setValue("", { suppressChangeNotifications: true } as any);
            } catch (e) {
                // ignore
            }
            lastLatex = "";
            lastSent = "";
        }
    }

    /** 上一拍解析出来的节点：绝大多数按键直接命中，省掉查询 */
    let tgtLive: HTMLElement | null = null;
    /** 上一拍是走哪一级解析命中的（诊断用：cache/self/cell/cell-fp/block-fp/block/doc-fp） */
    let tgtTier = "-";

    // 「点到编辑器外」豁免（见 exemptFromCellEditorFinish 注释）。
    // 只在表格场景加壳：普通公式块不经过 tableCellRichEditor，没必要动 DOM 结构。
    if (
        document.querySelector(".table__cell-editor") ||
        (mathTarget && mathTarget.node.closest("table"))
    ) {
        exemptFromCellEditorFinish(wrapper);
        exemptFromCellEditorFinish(kbContainer);
        emitDiag("mk:exempt", "table=1");
    }

    /**
     * 在 root 里按「内容指纹」找目标节点。
     * 指纹取「注入时的原文」与「最近一次写入值」，两者任一命中即算，
     * 因为节点被重排后 data-content 可能停在旧值，也可能已经是新值。
     * 命中多个时用注入时的屏幕位置挑最近的 —— 面板开着的时候页面不动，这非常可靠。
     */
    const matchByContent = (root: ParentNode | null): HTMLElement | null => {
        const t = mathTarget;
        if (!t || !root) {
            return null;
        }
        const want = [squash(t.orig || ""), squash(lastLatex || "")];
        const list = mathNodesIn(root).filter(n => {
            const c = n.getAttribute("data-content");
            if (c === null) {
                return false;
            }
            return want.indexOf(squash(c)) >= 0;
        });
        if (!list.length) {
            return null;
        }
        if (list.length === 1) {
            return list[0];
        }
        const rect = t.rect;
        if (!rect) {
            return null;
        }
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        let best: HTMLElement | null = null;
        let bestD = Infinity;
        for (const n of list) {
            const r = n.getBoundingClientRect();
            const d =
                Math.abs(r.left + r.width / 2 - cx) +
                Math.abs(r.top + r.height / 2 - cy);
            if (d < bestD) {
                bestD = d;
                best = n;
            }
        }
        // 360px 容忍：面板会把正文顶上去一点，但不会挪出一屏
        return bestD <= 360 ? best : null;
    };

    /**
     * 只按几何位置找：注入时那个公式所在的位置附近，tol 像素内必须**有且只有**
     * 一个公式节点才认。用来兜住「内容被改过、结构坐标也失效」的极端情况。
     */
    const nearestMathNode = (
        root: ParentNode | null,
        tol: number
    ): HTMLElement | null => {
        const t = mathTarget;
        if (!t || !root) {
            return null;
        }
        const cx = t.rect.left + t.rect.width / 2;
        const cy = t.rect.top + t.rect.height / 2;
        const hits = mathNodesIn(root).filter(n => {
            if (!n.isConnected) {
                return false;
            }
            const r = n.getBoundingClientRect();
            if (!r.width && !r.height) {
                return false;
            }
            return (
                Math.abs(r.left + r.width / 2 - cx) <= tol &&
                Math.abs(r.top + r.height / 2 - cy) <= tol
            );
        });
        return hits.length === 1 ? hits[0] : null;
    };

    /** 本次要编辑的公式节点「此刻」的那一个（重排后会被换成新节点） */
    const liveMathNode = (): HTMLElement | null => {
        const t = mathTarget;
        if (!t) {
            return null;
        }
        // 0) showRender 捕获到的那一个（v0.3.0）：先按标记找，标记随重渲染丢失后
        //    再用原元素本身 —— 它至少是「思源亲手交给我们」的那一个。
        if (showTarget) {
            let stamped: HTMLElement | null = null;
            try {
                stamped = document.querySelector(
                    '[data-mk-t="' + showSeq + '"]'
                ) as HTMLElement | null;
            } catch (e) {
                stamped = null;
            }
            if (stamped && stamped.isConnected) {
                tgtLive = stamped;
                tgtTier = "stamp";
                return tgtLive;
            }
            if (showTarget.el.isConnected) {
                tgtLive = showTarget.el;
                tgtTier = "show";
                return tgtLive;
            }
        }
        // 1) 上一拍解析结果
        if (tgtLive && tgtLive.isConnected) {
            tgtTier = "cache";
            return tgtLive;
        }
        // 1.5) `data-editing="true"` 锚点（v0.4.0）
        //
        // showRender 进来的第一件事就是给「本次正在编辑的那个块」打上这个属性
        //（toolbar/index.ts:1510），面板开着的时候整个文档只有这一处带它 ——
        // 比任何内容指纹、结构坐标都可靠。
        //
        // 这一级是给移动端表格准备的：单元格富文本用的是独立的 ProtyleLite，
        // 一旦它内部重渲染，`showTarget.el` 就游离、`data-mk-t` 标记也随节点消失，
        // 上面几级会集体落空（v0.2.x 日志里的 `nm=0 node=0`）。但 `data-editing`
        // 打在**块元素**上，块本身不换，所以它才是那场景下唯一稳定的锚。
        {
            let eds: NodeListOf<Element> | null = null;
            try {
                eds = document.querySelectorAll('[data-editing="true"]');
            } catch (e) {
                eds = null;
            }
            for (let i = 0; eds && i < eds.length; i++) {
                const scope = eds[i] as HTMLElement;
                if (!scope.isConnected) {
                    continue;
                }
                let list = mathNodesIn(scope);
                if (!list.length) {
                    // 移动端行级公式会丢掉 data-type / data-subtype（v0.2.7 日志
                    // `nm=0`），但 `.katex` 一定在 —— 从它反推宿主。
                    const seen: HTMLElement[] = [];
                    Array.from(scope.querySelectorAll(".katex")).forEach(k => {
                        const h = katexHost(k as HTMLElement);
                        if (h && seen.indexOf(h) < 0) {
                            seen.push(h);
                        }
                    });
                    list = seen;
                }
                if (!list.length) {
                    continue;
                }
                if (list.length === 1) {
                    tgtLive = list[0];
                    tgtTier = "editing";
                    return tgtLive;
                }
                const byFp = matchByContent(scope);
                if (byFp) {
                    tgtLive = byFp;
                    tgtTier = "editing-fp";
                    return tgtLive;
                }
                const pick = list[Math.min(t.index, list.length - 1)];
                if (pick) {
                    tgtLive = pick;
                    tgtTier = "editing-idx";
                    return tgtLive;
                }
            }
        }
        // 2) 注入时那个节点本身
        if (t.node.isConnected) {
            tgtLive = t.node;
            tgtTier = "self";
            return tgtLive;
        }        // 3) 结构坐标：块 → 第几个单元格 → 单元格里第几个公式
        //    只按 id 精确定位（每次按键都会调用，不能全档扫 [data-node-id]）
        let blocks: NodeListOf<Element>;
        try {
            blocks = /^[\w-]+$/.test(t.blockId)
                ? document.querySelectorAll('[data-node-id="' + t.blockId + '"]')
                : document.querySelectorAll("[data-node-id]");
        } catch (e) {
            blocks = document.querySelectorAll("[data-node-id]");
        }
        for (let i = 0; i < blocks.length; i++) {
            const b = blocks[i] as HTMLElement;
            if (t.blockId && b.getAttribute("data-node-id") !== t.blockId) {
                continue;
            }
            // 同一个 id 在文档里可能有多份（虚拟化 / 面包屑 / 隐藏副本）。
            // 必须跳过不可见的那份，否则会对着幽灵副本「找不到公式」。
            if (!b.isConnected || !b.getClientRects().length) {
                continue;
            }
            if (t.cell >= 0) {
                const cells = Array.from(
                    b.querySelectorAll("td, th")
                ) as HTMLElement[];
                const cell = cells[t.cell];
                if (cell) {
                    let inCell = mathNodesIn(cell);
                    if (!inCell.length) {
                        // 移动端表格里的行级公式会丢掉 data-type / data-subtype
                        // （v0.2.7 日志 nm=0），但 .katex 一定在，从它反推宿主。
                        const seen: HTMLElement[] = [];
                        Array.from(cell.querySelectorAll(".katex")).forEach(k => {
                            const h = katexHost(k as HTMLElement);
                            if (h && seen.indexOf(h) < 0) {
                                seen.push(h);
                            }
                        });
                        inCell = seen;
                    }
                    if (inCell.length) {
                        tgtLive = inCell[Math.min(t.index, inCell.length - 1)];
                        tgtTier = "cell";
                        return tgtLive;
                    }
                    const byFp = matchByContent(cell);
                    if (byFp) {
                        tgtLive = byFp;
                        tgtTier = "cell-fp";
                        return tgtLive;
                    }
                }
            }
            const byFp = matchByContent(b);
            if (byFp) {
                tgtLive = byFp;
                tgtTier = "block-fp";
                return tgtLive;
            }
            const list = mathNodesIn(b);
            if (list.length) {
                tgtLive = list[Math.min(t.index, list.length - 1)];
                tgtTier = "block";
                return tgtLive;
            }
        }
        // 4) 全文档：内容指纹 + 几何最近
        tgtLive = matchByContent(document);
        if (tgtLive) {
            tgtTier = "doc-fp";
            return tgtLive;
        }
        // 5) 内容指纹也全 miss：只认「注入时那个位置附近」的公式节点。
        //    容差取 40px（面板不会把正文挪动这么多），且附近必须只有一个 ——
        //    宁可写不进去，也不能写到别人的公式上。
        tgtLive = nearestMathNode(document, 40);
        tgtTier = tgtLive ? "doc-geo" : "miss";
        return tgtLive;
    };

    let domWrites = 0;
    /** lite 场景「跳过主动写入」的诊断只打一次，避免刷屏 */
    let liteSkipDiag = 0;
    let tgtDumps = 0;
    /**
     * 目标定位失败时吐出全部事实：块找得到吗、单元格数与索引、块内公式数、
     * 注入时那个节点还在不在文档里、场上有几个单元格编辑器。
     * 下一次日志靠这一条就能判断失败在哪一级。
     */
    const dumpTarget = (): string => {
        const t = mathTarget;
        if (!t) {
            return "target=null";
        }
        let nb = -1;
        let nc = 0;
        let nm = 0;
        try {
            const blocks = t.blockId
                ? document.querySelectorAll(
                      '[data-node-id="' + t.blockId + '"]'
                  )
                : ([] as unknown as NodeListOf<Element>);
            nb = blocks.length;
            const b = nb > 0 ? (blocks[0] as HTMLElement) : null;
            if (b) {
                const cells = Array.from(
                    b.querySelectorAll("td, th")
                ) as HTMLElement[];
                nc = cells.length;
                const scope = t.cell >= 0 && cells[t.cell] ? cells[t.cell] : b;
                nm = mathNodesIn(scope).length;
            }
        } catch (e) {
            // ignore
        }
        return (
            "b=" + (t.blockId ? t.blockId.slice(0, 6) : "-") +
            " nb=" + nb +
            " cell=" + t.cell +
            " nc=" + nc +
            " nm=" + nm +
            " idx=" + t.index +
            " node=" + (t.node.isConnected ? 1 : 0) +
            " hit=" + elDesc(t.node) +
            " all=" + document.querySelectorAll(MATH_SEL).length +
            " kx=" + document.querySelectorAll(".katex").length +
            " dc=" + document.querySelectorAll("[data-content]").length +
            " cex=" + (document.querySelector(".table__cell-editor") ? 1 : 0) +
            " inTb=" + (t.node.closest("table") ? 1 : 0) +
            " html=" + (t.node.outerHTML || "").slice(0, 70).replace(/\s+/g, " ")
        );
    };

    /**
     * 目标节点暂时不在文档里时的短轮询。
     *
     * v0.2.7 的日志里，目标在注入后 150ms 就已经游离（`node=0`），而它要等到
     * 单元格重建完成才可能重新出现 —— 之前只有 3 次机会，全部打空。
     * 现在改成 120ms 一拍、最长约 4s，真正写成功一次就停。
     */
    let huntTimer: any = null;
    let huntLeft = 0;
    let huntCount = 0;
    /** 追猎时始终用「最新的」LaTeX，避免闭包里写回旧值 */
    let huntLatex = "";
    const stopHunt = () => {
        if (huntTimer) {
            clearInterval(huntTimer);
            huntTimer = null;
        }
    };
    const startHunt = (latex: string) => {
        huntLatex = latex;
        if (huntTimer) {
            return;
        }
        huntLeft = 34;
        if (huntCount < 3) {
            huntCount++;
            emitDiag("mk:wb-hunt", "start");
        }
        huntTimer = setInterval(() => {
            huntLeft--;
            if (huntLeft <= 0 || !panelShown()) {
                stopHunt();
                return;
            }
            pushToNode(huntLatex, true);
        }, 120);
    };

    /**
     * 普通 Protyle 的唯一主动写入通道：通过思源事务把新值落进模型。
     *
     * 只改 `data-content` 属性而不提交事务，会让 DOM 与模型分叉；再叠上
     * 「合成 input 事件」把表格序列化一次，就有机会写出引用了已消失块的
     * 事务 —— 这正是 `load tree … failed: block not found` 的同类风险，
     * 所以 v0.2.6~v0.2.8 那套直写 + 戳容器全部拆掉。
     *
     * `protyle.updateTransactionElement(element, oldHTML)` 是思源公开的官方
     * 入口（protyle/index.ts:746 → updateTransaction）：它拿「改动前的 HTML」
     * 与「现在的 HTML」求差再提交，模型和 DOM 永远一致。表格走 NodeTable
     * 分支（与 tableCellRichEditor.commit() 完全相同）以兼容虚拟化。
     */
    let txnCount = 0;
    /* 最近一次已经交给思源事务层的值。初始值必须按「模型里的旧值」理解，
     * 不能拿当前 DOM 反推 —— DOM 可能已被 textarea input 更新，但事务还没发。 */
    let lastTxnLatex = mathTarget ? escDecode(mathTarget.orig) : textarea.value;
    const commitViaTransaction = (
        node: HTMLElement,
        latex: string,
        domAlreadyCurrent = false
    ): boolean => {
        /* showRender 提供 IProtyle 数据对象；updateTransactionElement 属于
         * getInstance() 返回的外层 Protyle。只有后者会进入正式事务队列。 */
        const model = showProtyle;
        let pr = model;
        try {
            if (model && typeof model.getInstance === "function") {
                pr = model.getInstance();
            }
        } catch (e) {
            pr = null;
        }
        const host =
            (node.closest('[data-type="NodeTable"]') as HTMLElement | null) ||
            (node.closest("[data-node-id]") as HTMLElement | null);
        if (!pr || typeof pr.updateTransactionElement !== "function" || !host) {
            emitDiag(
                "mk:wb-txn",
                "skip model=" + (model ? 1 : 0) +
                " get=" + (model && typeof model.getInstance === "function" ? 1 : 0) +
                " method=" + (pr && typeof pr.updateTransactionElement === "function" ? 1 : 0) +
                " host=" + (host ? host.getAttribute("data-type") || "?" : "-")
            );
            return false;
        }
        /* 同一个值已经交给事务层，不重复制造 undo 记录。 */
        if (domAlreadyCurrent && lastTxnLatex === latex) {
            return true;
        }
        try {
            let oldHTML = host.outerHTML;
            if (domAlreadyCurrent) {
                /* v0.5.4：DOM 是新值 ≠ 模型也是新值。updateTransactionElement 在
                 * newHTML === oldHTML 时会直接返回，因此退出前即使强制调用也存不下。
                 * 这里从当前宿主克隆一份，并把镜像公式节点恢复成「上一笔已提交值」，
                 * 用它作为 oldHTML；正式 DOM 不做旧→新的往返，避免触发表格重排。 */
                const oldHost = host.cloneNode(true) as HTMLElement;
                const path: number[] = [];
                let cur: HTMLElement | null = node;
                while (cur && cur !== host) {
                    const parent = cur.parentElement;
                    if (!parent) {
                        return false;
                    }
                    path.unshift(Array.prototype.indexOf.call(parent.children, cur));
                    cur = parent;
                }
                let oldNode: Element = oldHost;
                for (const index of path) {
                    const next = oldNode.children[index];
                    if (!next) {
                        return false;
                    }
                    oldNode = next;
                }
                oldNode.setAttribute("data-content", escAttr(lastTxnLatex));
                oldHTML = oldHost.outerHTML;
            }
            node.setAttribute("data-content", escAttr(latex));
            // 渲染树里还挂着旧 KaTeX 子节点，去掉 data-render 让思源重渲染
            node.removeAttribute("data-render");
            /* 与思源原生 subElementCloseCB 保持一致：提交前更新块时间戳。 */
            const d = new Date();
            const pad = (n: number) => String(n).padStart(2, "0");
            host.setAttribute(
                "updated",
                String(d.getFullYear()) + pad(d.getMonth() + 1) + pad(d.getDate()) +
                pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds())
            );
            pr.updateTransactionElement(host, oldHTML);
            lastTxnLatex = latex;
            txnCount++;
            emitDiag(
                "mk:wb-txn",
                "ok id=" + (host.getAttribute("data-node-id") || "-").slice(0, 6) +
                " type=" + (host.getAttribute("data-type") || "?") +
                " len=" + latex.length +
                " changed=" + (host.outerHTML !== oldHTML ? 1 : 0)
            );
            return true;
        } catch (e) {
            emitDiag(
                "mk:wb-txn",
                "error " + String((e as any)?.message || e).slice(0, 100)
            );
            return false;
        }
    };

    /**
     * 将 LaTeX 交给当前场景对应的落库通道；普通 Protyle 走事务，lite 交还原生链。
     * 返回 true 表示当前会话已处理该值，不代表本次一定产生了新事务。
     */
    const pushToNode = (latex: string, fromHunt = false): boolean => {
        // 清理后的补写只允许属于当前代次。新公式一旦开始注入，旧会话即使与
        // 它拥有相同 block/cell/index，也绝不能把旧 LaTeX 写到新节点上。
        if (sessionId !== mathSessionSeq) {
            return false;
        }
        huntLatex = latex;
        /* ── v0.4.0：ProtyleLite 场景一律**不主动写 DOM** ─────────────────
         * 移动端表格单元格、数据库单元格的富文本编辑都是一个 `lite: true` 的
         * Protyle（`protyle/lite/fragmentEditor.ts:53`），它的落库通道是
         * `tableCellRichEditor.commit()`，由 MutationObserver → `onChange`
         * 触发（fragmentEditor.ts:146-148），进而 `/updateTransaction(owner, table)`。
         *
         * 在 lite 里调 `protyle.updateTransactionElement()` 会走到
         * `transaction.ts:2519`：「lite 的话把 doOperations 转发给 owner」——
         * 于是 lite 里那个块的 outerHTML 会被当成**主文档某个块**的新内容提交，
         * 表格结构直接被改坏（`block not found` 的同类风险）。
         *
         * 所以 lite 分支只维护 `textarea.value`，把剩下的事交回思源自己：
         *   closeSubElement → setAttribute(data-content) → processRender
         *   → MutationObserver → onChange → commit → 落库
         * 这条链是原生的，我们只需要保证「关闭时 textarea 非空、节点没被人为搬走」。 */
        if (showProtyle && showProtyle.lite) {
            if (liteSkipDiag < 1) {
                liteSkipDiag++;
                emitDiag("mk:wb-dom", "skip=lite");
            }
            return true;
        }
        const node = liveMathNode();
        if (!node) {
            if (domWrites < 3) {
                domWrites++;
                emitDiag(
                    "mk:wb-dom",
                    "no-node tgt=" + (mathTarget ? mathTarget.index : -1)
                );
            }
            if (getSettings().diagnosticsEnabled && tgtDumps < 3) {
                tgtDumps++;
                emitDiag("mk:wbtgt", dumpTarget());
            }
            // 目标此刻不在文档里（单元格正在重建 / 面板刚打开还没渲染）：
            // 挂一个短轮询继续追，别像 v0.2.7 那样三次就放弃。
            if (!fromHunt && mathTarget) {
                startHunt(latex);
            }
            return false;
        }
        stopHunt();
        const want = escAttr(latex);
        const domAlreadyCurrent = node.getAttribute("data-content") === want;
        if (domAlreadyCurrent && lastTxnLatex === latex) {
            return true;
        }
        /* 只走官方事务通道。即使 DOM 已经是新值，只要 lastTxnLatex 还停在旧值，
         * 就必须用克隆出来的旧 HTML 补交事务；否则退出重进后公式会回退/消失。 */
        const ok = commitViaTransaction(node, latex, domAlreadyCurrent);
        if (domWrites < 4) {
            domWrites++;
            emitDiag(
                "mk:wb-dom",
                (ok ? "txn" : "no-txn") + " len=" + latex.length +
                " idx=" + (mathTarget ? mathTarget.index : -1) +
                " con=" + (node.isConnected ? 1 : 0) +
                " fp=" + tgtTier
            );
        }
        return ok;
    };

    /** 面板此刻是否仍"在场且可见"（诊断用，语义比 panelOpen 更严格） */
    const panelShown = () =>
        panel.isConnected && !panel.classList.contains("fn__none");

    /**
     * 思源到底吃进去了没有：看同一作用域里有没有公式节点的 data-content 等于新值。
     * 这是判断「input 事件被静默忽略」的唯一可靠手段 —— 只发事件是看不出结果的。
     */
    const probeTake = (latex: string) => {
        try {
            const scope: ParentNode =
                (panel.closest(".table__cell-editor") as HTMLElement) ||
                // 移动端面板被思源搬到 document.body 上（tableCellRichEditor.ts:275-279），
                // closest 找不到单元格编辑器，就改从文档里取当前那一个。
                (document.querySelector(
                    ".table__cell-editor"
                ) as HTMLElement | null) ||
                (panel.closest(".protyle-wysiwyg") as HTMLElement) ||
                document;
            const nodes = mathNodesIn(scope);
            const want = squash(latex);
            // tgt= : 本次要编辑的那个节点此刻是不是新值
            //   1 已写入 / 0 还是旧值 / -1 连节点都找不到
            const tgt = liveMathNode();
            let tgtOk = -1;
            if (tgt) {
                tgtOk =
                    squash(tgt.getAttribute("data-content") || "") === want
                        ? 1
                        : 0;
            }
            const n = Math.min(nodes.length, 120);
            for (let i = 0; i < n; i++) {
                const c = (nodes[i] as HTMLElement).getAttribute(
                    "data-content"
                );
                if (c && squash(c) === want) {
                    return "ok=1 n=" + nodes.length + " tgt=" + tgtOk;
                }
            }
            return "ok=0 n=" + nodes.length + " tgt=" + tgtOk;
        } catch (e) {
            return "ok=? n=- tgt=?";
        }
    };

    /** 把待提交的 LaTeX 同步派发给思源。why 只用于日志。 */
    const flushPending = (why: string) => {
        if (writeBackTimer) {
            clearTimeout(writeBackTimer);
            writeBackTimer = null;
        }
        // 直写节点不依赖「有没有待派发值」：节点可能刚被重排换成新的一个，
        // 新节点的 data-content 还停在旧值，这时必须补写一次。
        pushToNode(lastLatex);
        const exitFlush = why === "hide" || why === "closed" || why === "cleanup";
        if (exitFlush && showProtyle && showProtyle.lite && textarea.isConnected) {
            /* v0.5.4：lite 禁用普通事务，退出前改走它自己的原生提交流程。
             * pendingLatex 可能早已清空、lastSent 也可能相同，但那只能证明「事件发过」，
             * 不能证明 MutationObserver → onChange → commit 已跑完，所以这里强制重放。 */
            try {
                const btn = panel.querySelector(
                    '[data-type="refresh"]'
                ) as HTMLElement | null;
                if (btn && !btn.classList.contains("block__icon--active")) {
                    btn.classList.add("block__icon--active");
                }
                textarea.value = lastLatex;
                textarea.dispatchEvent(inputEvt);
                lastSent = lastLatex;
            } catch (e) {
                // ignore
            }
        }
        if (exitFlush) {
            emitDiag(
                "mk:persist",
                why + " lite=" + (showProtyle && showProtyle.lite ? 1 : 0) +
                " len=" + lastLatex.length + " txn=" + txnCount +
                " current=" + (lastTxnLatex === lastLatex ? 1 : 0)
            );
        }
        if (pendingLatex === null) {
            return;
        }
        const latex = pendingLatex;
        pendingLatex = null;
        if (!textarea.isConnected) {
            emitDiag("mk:wb-lost", why + " len=" + latex.length + " detach=1");
            return;
        }
        if (latex === lastSent) {
            emitDiag("mk:wb", why + " skip=same");
            return;
        }
        lastSent = latex;
        emitDiag(
            "mk:wb",
            "flush " + why + " len=" + latex.length +
            " pd=" + (panelShown() ? 1 : 0)
        );
        try {
            textarea.dispatchEvent(inputEvt);
        } catch (e) {
            // ignore
        }
        // 下一拍复核。ok=0 有三种可能：
        //   a) 刷新按钮被关掉（思源只在 active 时才写 data-content）→ 自愈：补上类名再发一次；
        //   b) renderElement 已经脱离文档（面板已被拆）→ v0.2.6 起由直写兜住；
        //   c) 事件被更早的监听吃掉 → 直写同样兜住。
        setTimeout(() => {
            const r = probeTake(latex);
            emitDiag("mk:wb-take", why + " " + r);
            if (r.indexOf("ok=0") !== 0) {
                return;
            }
            const btn = panel.querySelector(
                '[data-type="refresh"]'
            ) as HTMLElement | null;
            if (btn && !btn.classList.contains("block__icon--active")) {
                btn.classList.add("block__icon--active");
                emitDiag("mk:wb-force", "refresh=on");
                try {
                    textarea.dispatchEvent(inputEvt);
                } catch (e) {
                    // ignore
                }
            }
            pushToNode(latex);
        }, 0);
    };

    const onMfInput = () => {
        if (syncing) {
            return;
        }
        syncing = true;
        // 先把 LaTeX 写进 textarea（思源在面板关闭时会读取它提交），
        // 但【不要】同步派发 input——同步派发会立刻触发思源重渲染块，
        // 导致 MathLive 的占位符选区被清掉（蓝底一闪即失）。
        textarea.value = mf.getValue("latex");
        pendingLatex = textarea.value;
        lastLatex = textarea.value;
        syncing = false;
        emitDiag(
            "mk:wb",
            "mf len=" + pendingLatex.length +
            " con=" + (textarea.isConnected ? 1 : 0) +
            " ro=" + (textarea.hasAttribute("readonly") ? 1 : 0) +
            " pd=" + (panelShown() ? 1 : 0) +
            " fp=" + tgtTier
        );
        // v0.3.0：每按一个键就发一次事务，会让表格每键重渲染一次，容易把
        // 焦点和面板位置一起打乱（历史上「按了没反应」多半是这个）。
        // 改成「停手 320ms 再提交」，另有三个强制提交点：点到插件 UI 之外、
        // 面板关闭前（close-hook）、清理时。
        clearTimeout(writeBackTimer);
        writeBackTimer = setTimeout(() => flushPending("t320"), 320);
    };
    const onTaInput = () => {
        if (syncing || !editingTextarea) {
            return;
        }
        const newValue = textarea.value;
        if (newValue === mf.getValue("latex")) {
            return;
        }
        syncing = true;
        try {
            mf.setValue(newValue, {
                suppressChangeNotifications: true,
            } as any);
        } catch (e) {
            // 用户输入中间态的非法 LaTeX 时忽略
        }
        syncing = false;
    };
    mf.addEventListener("input", onMfInput);
    textarea.addEventListener("input", onTaInput);
    textarea.addEventListener("focus", onTaFocus);
    textarea.addEventListener("blur", onTaBlur);

    /* ── 按键哨兵（v0.4.6）────────────────────────────────────────────
     *
     * v0.4.5 的补救全部挂在 close-hold 之后：只有「思源调过关闭回调」才开看护
     * 窗口。但现场还有另一类失效 —— 面板一直在、焦点也在 math-field 上，
     * 按键盘却什么也不进（用户只能把公式键盘关掉再打开才恢复）。这条路根本没
     * 触发 close-hold，看护窗口与 rebindKeyboard 一次都没跑过：v0.4.5 日志里
     * `mk:input-rebind` 计数为 0，而同一会话 `kbTap` 已经累到 12。
     *
     * 所以再加一条与会话同生命周期、与关闭回调完全无关的哨兵：
     * 数「虚拟键盘上的点击」，点了却没有 input 进来就判定按键没送达 ——
     * 先把键盘的编辑目标指回当前 math-field（轻量、不闪），仍不行才走
     * 「关掉再打开」的重绑（那正是用户手动恢复时做的一步）。
     */
    let keyTaps = 0;
    let lastKeyTapAt = 0;
    let lastFieldInputAt = Date.now();
    let lostStreak = 0;
    let lostTotal = 0;
    let retargetLogs = 0;
    let tapFixLogs = 0;
    let sentinelLogs = 0;
    let retargetAt = 0;
    let sentinelTimer: any = null;

    /* MathLive 收起键盘后仍保留 DOM，不能只按节点或容器高度判断。
     * 以 .is-visible 和全局 visible 为准，关闭后才能从公式块或面板重新展开。 */
    const kbVisibleNow = () => {
        if (kbContainer.querySelector(".ML__keyboard.is-visible")) {
            return true;
        }
        try {
            return !!(window.mathVirtualKeyboard as any)?.visible;
        } catch (e) {
            return false;
        }
    };

    const noteFieldInput = () => {
        lastFieldInputAt = Date.now();
        keyTaps = 0;
        lostStreak = 0;
    };

    /**
     * 把 VirtualKeyboard 的编辑目标指回当前 math-field。
     * MathLive 的全局键盘靠内部引用派发按键；面板被隐藏/搬动、字段被重建后，
     * 这个引用可能还停在上一个实例上 —— 视觉上键盘在、按键却进了回收站。
     * 属性名随版本不同（mathfield / _mathfield），两个都试，改不动就算了。
     */
    const retargetKeyboard = (tag: string) => {
        retargetAt = Date.now();
        let moved = 0;
        try {
            const svk: any = window.mathVirtualKeyboard;
            if (svk) {
                /* container setter 会重建整个键盘 DOM；只有真的换容器时才写，
                 * 否则按键哨兵的补救反而会把正要触发的 keycap 换掉。 */
                if (svk.container !== kbContainer) {
                    svk.container = kbContainer;
                }
                for (const k of ["mathfield", "_mathfield"]) {
                    try {
                        if (k in svk && svk[k] !== mf) {
                            svk[k] = mf;
                            moved++;
                        }
                    } catch (e) {
                        // ignore
                    }
                }
            }
        } catch (e) {
            // ignore
        }
        forceFocusField();
        if (retargetLogs < 6) {
            retargetLogs++;
            emitDiag(
                "mk:key-retarget",
                tag + " moved=" + moved +
                " act=" + elDesc(document.activeElement as Element | null) +
                fieldFocusDesc()
            );
        }
    };

    const stopSentinel = () => {
        if (sentinelTimer) {
            clearInterval(sentinelTimer);
            sentinelTimer = null;
        }
    };

    const startSentinel = () => {
        if (sentinelTimer) {
            return;
        }
        sentinelTimer = setInterval(() => {
            if (!sessionActive || sessionId !== mathSessionSeq || isBlockMenuSwitch()) {
                stopSentinel();
                return;
            }
            if (!keyTaps) {
                return;
            }
            const now = Date.now();
            // 用户还在连续按 / 刚有输入进来：都不算丢键
            if (now - lastKeyTapAt < 500) {
                return;
            }
            if (now - lastFieldInputAt < 500) {
                keyTaps = 0;
                lostStreak = 0;
                return;
            }
            // 面板或键盘已不可见时按键本来就该没反应，别误判
            if (!panelShown() || !kbVisibleNow()) {
                /* v0.4.7：这里必须留痕。v0.4.6 就是在这里静默清掉 keyTaps，
                 * 结果「按了不上屏」却一条日志都没有，只能靠猜。 */
                if (sentinelLogs < 3) {
                    sentinelLogs++;
                    emitDiag(
                        "mk:key-tick",
                        "skip taps=" + keyTaps +
                        " panel=" + (panelShown() ? 1 : 0) +
                        " kb=" + (kbVisibleNow() ? 1 : 0)
                    );
                }
                keyTaps = 0;
                return;
            }
            lostStreak++;
            lostTotal++;
            emitDiag(
                "mk:key-lost",
                "taps=" + keyTaps + " streak=" + lostStreak +
                " act=" + elDesc(document.activeElement as Element | null)
            );
            if (lostStreak <= 2) {
                retargetKeyboard("lost" + lostStreak);
                /* 焦点看着完全正常（activeElement 就是 math-field）却收不到按键 ——
                 * 这是原生 setWebViewFocusable(false) 残留的典型形态：
                 * DOM 焦点骗人，按键根本进不了 WebView。
                 * ensureField 只在「拿不到焦点」时才还原可聚焦，这里补一条。 */
                if (hasDeepFieldFocus()) {
                    try {
                        const rf = (window as any).__mkRestoreFocusable;
                        if (typeof rf === "function") {
                            rf("key-lost");
                        }
                    } catch (e) {
                        // ignore
                    }
                }
            } else if (now - lastRebindAt > 4000) {
                rebindKeyboard("lost");
            }
            keyTaps = 0;
        }, 500);
    };

    mf.addEventListener("input", noteFieldInput);
    textarea.addEventListener("input", noteFieldInput);
    startSentinel();

    /* v0.6.3：块菜单任务切换时，从本次会话内部一次性结束看护窗口。
     * 用 token 标识会话，避免旧会话 cleanup 把新会话刚挂上的钩子删掉。 */
    const menuSwitchToken = {};
    const onBlockMenuSwitch = () => {
        if (!sessionActive || sessionId !== mathSessionSeq) {
            return;
        }
        allowSessionClose = true;
        // 关闭弹窗前先把待派发的 LaTeX 冲进思源 textarea，保证原生
        // subElementCloseCB 读到的是最新值；表格公式尤其依赖这一步。
        flushPending("block-menu");
        resumeCtx = null;
        stopResume();
        stopSentinel();
        emitDiag("mk:gutter-kb", "session-close");
    };
    (window as any).__mkOnBlockMenuSwitch = {
        token: menuSwitchToken,
        run: onBlockMenuSwitch,
    };

    // 提交前强制冲刷：
    // window 捕获阶段**早于** document 捕获，而思源正是在 document 捕获里
    // （tableCellRichEditor.ts:447）调 finish() → commit() 的。这里先冲一次，
    // commit 序列化单元格时 data-content 就已经是新值，内容不会丢。
    // 虚拟键盘按键尤其关键：键盘挂在 body 上，思源的 belongsToEditor() 认不出来。
    const allowCloseOnce = () => {
        allowSessionClose = true;
        // 覆盖 pointerdown 后的 click 关闭路径，但不把整个后续会话永久置为可关闭。
        setTimeout(() => {
            // 块菜单的 sheet 可能异步到 800ms 之后才关面板，切换期间不能收回放行。
            if (sessionId === mathSessionSeq && !isBlockMenuSwitch()) {
                allowSessionClose = false;
            }
        }, 800);
    };
    const onPreGesture = (e: Event) => {
        const t = e.target as Element | null;
        /* v0.4.5：MathLive 的键盘层（.MLK__layer）在部分时序下会被它自己
         * 追加到容器之外并持有焦点。只认 .math-keyboard-container 会把这种
         * 「按的明明是公式键盘」的点击判成「点到了外面」，进而放行思源关闭面板。 */
        const inKb = !!(t && t.closest &&
            (t.closest(".math-keyboard-container") ||
                t.closest(".MLK__layer") ||
                /* v0.4.7：MathLive 0.106 的键盘还有 .ML__keyboard / .MLK__keyboard
                 * 两层壳，只认前两个会把「按的明明是公式键盘」判成外部点击。 */
                t.closest(".ML__keyboard") ||
                t.closest(".MLK__keyboard") ||
                t.closest("[part='keyboard']")));
        /* v0.4.6：快捷工具条 / 键盘工具条 = 同一编辑任务里的另一个入口。
         * 之前这里把它当「编辑器外面」，allowCloseOnce() 一置位，思源的
         * hideElements 就把整个面板关掉（连带 vk.hide）。 */
        const inCompanion = !inKb && isCompanionUi(t);
        if (inCompanion) {
            companionTaps++;
            if (companionTaps <= 4) {
                emitDiag(
                    "mk:companion",
                    "tap=" + companionTaps + " " + elDesc(t) +
                    " hold=" + (sessionActive && sessionId === mathSessionSeq ? 1 : 0)
                );
            }
        }
        const inUi = inKb || inCompanion || !!(
            t && t.closest &&
            (t.closest(".math-keyboard-panel") || panel.contains(t))
        );
        if (inKb) {
            kbTapCount++;
            /* v0.4.6：交给按键哨兵统计。点一次记一次，input 进来就清零；
             * 点过却没有 input → 按键没送达 → retarget / rebind。 */
            keyTaps++;
            lastKeyTapAt = Date.now();
            /* v0.5.0：只做「轻量焦点校准」，不再每键重钉容器。
             *
             * 三次迭代的教训：
             *   v0.4.7 每键 retarget（节流 300ms）→ 键盘每隔两秒闪一下；
             *   v0.4.8 改成只在焦点丢了才 retarget → 但 retarget 里有一句
             *     `svk.container = kbContainer`，而 container 的 setter 会让
             *     MathLive 重建键盘 DOM —— 按下的那枚按键正好被换掉，
             *     这一次点击就丢了。这正是「有种按键不灵的感觉」。
             *   v0.5.0 把两件事拆开：
             *     · 焦点不在 mf 上 → 只 focus（零副作用，不会重建任何东西）；
             *     · 焦点怎么都拿不回来 → 才走 retarget / ensureField（会动 DOM）。
             *     并且**不节流**：一次 activeElement 比较的代价，换每一次点击都准。 */
            if (isMobile && sessionActive && sessionId === mathSessionSeq &&
                !hasDeepFieldFocus()) {
                if (!forceFocusField()) {
                    retargetKeyboard("tap");
                    ensureField("tap");
                } else if (tapFixLogs < 5) {
                    tapFixLogs++;
                    emitDiag(
                        "mk:key-fix",
                        "tap focus back act=" +
                        elDesc(document.activeElement as Element | null) +
                        fieldFocusDesc()
                    );
                }
            }
        }
        // window 捕获早于思源自己的 pointerdown，在这里补挂 showRender，
        // 才能拿到「用户这一次点开的」那个节点。
        installSharedToolbarHooks();
        // 点在自己的面板 / 键盘上不算「离开编辑器」，不抢提交；
        // 每键提交会让表格每键重渲染一次，代价太大。
        if (inUi) {
            // 原生「关闭」按钮也算用户主动结束；IME 收起不走这里。
            if (t && t.closest && t.closest('[data-type="close"], .math-keyboard-close')) {
                allowCloseOnce();
            }
            return;
        }
        // 只有明确的向外点击才放行思源的真正关闭回调。
        allowCloseOnce();
        flushPending("gesture");
    };
    window.addEventListener("pointerdown", onPreGesture, true);
    window.addEventListener("touchstart", onPreGesture, true);
    /* 焦点看护（v0.4.4）：思源的 hideAllElements 会给 subElement 加 fn__none、
     * 收 IME 也可能让 WebView 短暂失焦，两者都会把 math-field 的焦点打掉。
     * 只要会话还在、用户没有向外点（allowSessionClose），下一拍就拉回来。 */
    const onFieldBlur = (e: Event) => {
        if (e.target !== mf || !sessionActive || allowSessionClose ||
            isBlockMenuSwitch()) {
            return;
        }
        const next = (e as FocusEvent).relatedTarget as HTMLElement | null;
        // 用户主动去点面板里的原生 textarea / 面板其他控件时不抢焦点
        if (next && (next === textarea || panel.contains(next))) {
            return;
        }
        // v0.4.7：收窄成「工具条里的输入控件」才让出焦点（见 isCompanionEditable）。
        if (next && isCompanionEditable(next)) {
            return;
        }
        /* v0.4.8：不再 rebind，改成「同步 + 一拍」把焦点拿回来。
         *
         * 两个事实决定了这里必须同步：
         *   1) MathLive 的按键派发靠 focusedMathfield() → deepActiveElement()，
         *      焦点哪怕只空一帧，这一下按键就丢进了空气；
         *   2) MathLive 自己的 focusout 监听会在这个空档里安排 300ms 后 hide()。
         * v0.4.7 在这里 rebind（hide+show 各一次），键盘每隔两秒闪一下，
         * 按键正好落在闪烁的空档 —— 这才是「按键不灵」的主因。 */
        const pull = (tag: string) => {
            if (!sessionActive || allowSessionClose ||
                sessionId !== mathSessionSeq || isBlockMenuSwitch()) {
                return;
            }
            const ae = document.activeElement as HTMLElement | null;
            if (hasDeepFieldFocus()) {
                return;
            }
            if (ae && ae !== document.body && ae !== mf &&
                (ae === textarea || panel.contains(ae) || isCompanionEditable(ae))) {
                return;
            }
            ensureField(tag);
        };
        pull("blur0");
        setTimeout(() => pull("blur1"), 32);
    };
    document.addEventListener("focusout", onFieldBlur, true);
    // 思源在 window blur / 页面隐藏时也会 commit（tableCellRichEditor.ts:476-481）
    const onPreHide = () => flushPending("hide");
    window.addEventListener("blur", onPreHide);
    window.addEventListener("pagehide", onPreHide);
    document.addEventListener("visibilitychange", onPreHide);
    // 漂移看护：思源的 autoHeight() 会在每次 input 时重排面板。正常情况「钉住」
    // 已经把它压死，这里再补一层「比对实际渲染位置」的保险 —— 万一还有未知来源
    // （祖先层叠上下文 / 布局差异）在移动面板，就按差值把坐标补回去。
    // 只在 input 之后 ~800ms 内逐帧跑；常驻的低频看护是 startPinWatch（160ms）。
    let driftRaf = 0;
    let driftUntil = 0;
    const driftTick = () => {
        driftRaf = 0;
        const st = pinState.get(panel);
        if (
            !st ||
            !panel.classList.contains(PANEL_PINNED_CLASS) ||
            !panel.isConnected
        ) {
            return;
        }
        const r = panel.getBoundingClientRect();
        const dx = st.left - r.left;
        const dy = st.top - r.top;
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
            const curL = parseFloat(panel.style.getPropertyValue("left")) || 0;
            const curT = parseFloat(panel.style.getPropertyValue("top")) || 0;
            writePin(panel, curL + dx, curT + dy);
            if (pinFixCount < 8) {
                pinFixCount++;
                emitDiag(
                    "mk:pin-fix",
                    "raf dx=" + r0(dx) + " dy=" + r0(dy)
                );
            }
        }
        if (Date.now() < driftUntil) {
            driftRaf = requestAnimationFrame(driftTick);
        }
    };
    const startDriftWatch = () => {
        driftUntil = Date.now() + 800;
        if (!driftRaf) {
            driftRaf = requestAnimationFrame(driftTick);
        }
    };

    // 思源在 textarea input 时会重算面板位置（autoHeight），把面板拉回被编辑块下方；
    // 捕获阶段（早于思源冒泡监听）先登记，延迟一拍后重新居中，覆盖思源的定位结果。
    const repositionOnTaInput = () => {
        startDriftWatch();
        scheduleReposition(panel, 0, "input");
    };
    textarea.addEventListener("input", repositionOnTaInput, true);

    // --- 挂载虚拟键盘（全局单例，指定常驻容器）---
    const vk = window.mathVirtualKeyboard;
    if (vk) {
        vk.layouts = KEYBOARD_LAYOUTS;
        vk.container = kbContainer;
        try {
            vk.show();
        } catch (e) {
            // ignore
        }
        /* v0.4.6：show() 之后立刻把键盘的编辑目标钉到本次的 math-field。
         * 全局键盘只有一份，上一个会话/面板残留的引用会让按键静默丢掉。 */
        retargetKeyboard("show");
        stabilizeEditToolbarUpdates(vk, mf, kbContainer);
        patchTabLabels(kbContainer, mf);
    }
    // 焦点策略：
    // - 桌面端：聚焦 math-field（在 mount 事件后再次聚焦，确保渲染完成后拿到焦点）；
    // - 移动端：面板打开时思源会自动 select() 原生 textarea（唤醒系统输入法），
    //   此时若立即聚焦 math-field，会与思源的焦点锁定逻辑（armKeyboardLock）形成
    //   焦点振荡，导致面板闪退。因此移动端不主动聚焦 math-field，
    //   而是 blur 掉 textarea 收起系统输入法，让虚拟键盘接管输入。
    if (isMobile) {
        // select() 已在 initMathLive 里被拦截并设为只读，这里做兜底：
        // 再次确保 textarea 只读且不保持聚焦，杜绝系统键盘被唤起
        textarea.setAttribute("readonly", "readonly");
        /* v0.4.5：给「本轮确实是公式会话」留一个显式标记。
         * .protyle-util 是所有内联浮层的单例容器，别的插件（BlockBar）无法
         * 只凭「里面有个 textarea」判断公式面板是否真的开着；标了它，
         * 对方就能精确让路，而不会因为一个残留的空壳永远关掉自己的键盘守卫。 */
        textarea.setAttribute("data-mk-math", "1");
        // inputmode="none" 是第二道保险：这个 textarea 是思源单例复用的，
        // 只读属性可能被后续流程改掉，inputmode 能让它即使被聚焦也不唤出输入法。
        textarea.setAttribute("inputmode", "none");
        textarea.blur();
        setTimeout(() => textarea.blur(), 50);
    } else {
        const focusField = () => {
            try {
                mf.focus();
            } catch (e) {
                // ignore
            }
        };
        focusField();
        mf.addEventListener("mount", () => {
            focusField();
            // math-field 渲染完成后面板高度定型，重新居中
            scheduleReposition(panel, 0, "mount");
        });
        // 渲染/布局稳定后再补一次聚焦，确保占位符选区高亮能稳定渲染
        setTimeout(focusField, 80);
    }

    // 点击/触摸 math-field 任意位置时，确保焦点落到内部 keyboard-sink
    mf.addEventListener("pointerdown", () => forceFocusField());
    mf.addEventListener("mount", installOcrButton);
    setTimeout(installOcrButton, 0);
    mf.addEventListener("mount", () => {
        muteInnerTextarea();
        if (isMobile) {
            setTimeout(() => forceFocusField(), 0);
            setTimeout(() => forceFocusField(), 90);
        }
    });

    // MathLive 内部有一个普通 <textarea>（放在 shadow root 里）。思源给
    // HTMLElement.prototype.focus 打的补丁（mobile/index.ts:142-156）会把它判成
    // 「可输入」→ callMobileAppShowKeyboard() → JSAndroid.showKeyboard()，
    // 系统输入法因此被硬拉起来 —— 这是「打开公式面板时输入法总要闪一下」的源头之一。
    // 给它 inputmode="none"：它照旧可以被聚焦（MathLive 的插入依赖焦点），
    // 但不再请求软键盘。
    const muteInnerTextarea = () => {
        try {
            const inner = mf.shadowRoot?.querySelector(
                "textarea"
            ) as HTMLTextAreaElement | null;
            if (inner && inner.getAttribute("inputmode") !== "none") {
                inner.setAttribute("inputmode", "none");
            }
            /* 思源移动端包过 HTMLElement.focus()：普通 textarea 只要可写，
             * 就会主动 JSAndroid.showKeyboard()；inputmode=none 拦不住这条补丁。
             * 移动端虚拟键盘走 MathLive executeCommand，不依赖 inner textarea
             * 的原生文本输入，所以只读既能保留 DOM 焦点，也不会再唤起 IME。 */
            if (isMobile && inner) {
                inner.setAttribute("readonly", "readonly");
            }
        } catch (e) {
            // ignore
        }
    };
    muteInnerTextarea();
    mf.addEventListener("mount", muteInnerTextarea);

    /* v0.4.2：面板接管时把焦点从表格/正文转移到 math-field。
     * 之前只 blur 思源 textarea，真正持有焦点的仍是 <table contenteditable>，
     * 所以 IME 始终与虚拟键盘同屏。这里不调用 JSAndroid.hideKeyboard()，
     * 避免它把 WebView 设为不可聚焦；blur 编辑容器即可让系统自己收 IME。
     * 收起过程若触发思源 hideElements，由 close-hold 保留公式会话。 */
    /* v0.5.3：新建公式的第一道光标。只在尚未输入任何内容时放置一次，
     * 后续延迟补聚焦绝不能把用户已经移动过的光标重新拽到末尾。 */
    let initialCaretPending = !lastLatex;
    const handoffMobileFocus = (tag: string) => {
        if (!isMobile || !sessionActive || isBlockMenuSwitch()) {
            return;
        }
        muteInnerTextarea();
        try {
            const ae = document.activeElement as HTMLElement | null;
            if (ae && ae !== document.body && ae !== document.documentElement &&
                ae !== mf && !panel.contains(ae)) {
                ae.blur();
            }
            textarea.blur();
            /* 必须同时同步 MathLive 焦点态并聚焦 Shadow DOM 内的 keyboard-sink；
             * 只调 mf.focus() 或只 focus sink，都可能留下「无光标 / 无接收方」。 */
            const focused = forceFocusField();
            if (focused && initialCaretPending && !lastLatex) {
                try {
                    /* 空公式也要显式建立一个折叠选区，否则 MathLive 已聚焦但
                     * 视觉上没有闪烁光标，用户仍以为必须再点一下输入框。 */
                    mf.executeCommand("moveToMathfieldEnd");
                    initialCaretPending = false;
                    emitDiag("mk:autofocus", tag + " ok=1" + fieldFocusDesc());
                } catch (e) {
                    emitDiag("mk:autofocus", tag + " ok=0" + fieldFocusDesc());
                }
            }
        } catch (e) {
            // ignore
        }
        emitDiag(
            "mk:ime-handoff",
            tag + " act=" + elDesc(document.activeElement as Element | null) +
            fieldFocusDesc()
        );
    };
    if (isMobile) {
        handoffMobileFocus("open");
        setTimeout(() => handoffMobileFocus("80"), 80);
        setTimeout(() => handoffMobileFocus("240"), 240);
        /* 插入公式块的菜单/事务收尾可能在 240ms 后再收一次焦点。只在光标尚未
         * 就位时补这一拍；正常会话不重复抢焦点，也不重排用户选区。 */
        setTimeout(() => {
            if (isBlockMenuSwitch()) {
                return;
            }
            if (initialCaretPending || !hasDeepFieldFocus()) {
                handoffMobileFocus("480");
            }
        }, 480);
    }

    /* ── 关闭前抢占（v0.2.9 第二道保险）─────────────────────────────
     *
     * 思源的 `subElementCloseCB`（toolbar/index.ts:1800）是唯一把面板内容
     * 写进文档的入口，但它有一个致命的空值分支（1858-1860）：
     *     if (textElement.value) { 写 data-content … }
     *     else { renderElement.outerHTML = "<wbr>"; }   // ← 公式被当场替换
     * 只要面板在「用户一个键都还没按」的时刻被关掉（收输入法、假 click、
     * 单元格重排都会），空值分支就把公式节点换成 <wbr> 并立刻 updateTransaction
     * 落库。v0.2.8 日志里 `wbtgt … nm=0 node=0` 之后一切直写全部落空，
     * 就是这个原因。
     *
     * 谁来关面板我们管不了，但能保证它**关的时候不是空的**：
     * 在原始回调执行之前，把面板里最新的 LaTeX 写回 textarea（思源正是读它），
     * 于是走的永远是非空分支 —— 内容落库、节点保留。
     * 用户真的什么都没输时 lastLatex 为空，仍然按思源原意删除，行为不变。
     *
     * 用 WeakSet 记已包装的回调：showRender 每打开一次都会赋一个新的闭包，
     * 记住旧的就不会层层套娃。
     */
    /* 主编辑器 toolbar 的兜底挂载（v0.4.0）。
       表格场景靠 showRender 钩子对 ProtyleLite 实例逐个挂（见 hookSharedCloseOn），
       这里再对「当前主编辑器」补一次，覆盖非表格场景与钩子没赶上时序的情况。 */
    const hookCloseCb = () => {
        try {
            const sy = (window as any).siyuan;
            const m = sy && sy.mobile;
            // popEditor 是「弹出式编辑器」，只有它带 protyle 时才是当前那个
            const ed =
                (m && (m.popEditor && m.popEditor.protyle ? m.popEditor : m.editor)) ||
                null;
            const tb = ed && ed.protyle && ed.protyle.toolbar;
            trackClosePatch(tb);
        } catch (e) {
            // ignore
        }
    };
    hookCloseCb();
    setTimeout(hookCloseCb, 120);
    setTimeout(hookCloseCb, 600);
    // 捕获真正的编辑目标：必须早于用户点开公式，所以在初始化与每次
    // 按下时都补一次（内部用 WeakSet 去重，成本极低）。
    installSharedToolbarHooks();
    setTimeout(installSharedToolbarHooks, 120);
    setTimeout(installSharedToolbarHooks, 600);

    // PC 端：注入完成后把面板重新居中到编辑区中心。
    // 键盘渲染是异步的，高度逐步定型，分次尝试直到稳定（最长约 800ms）；
    // 后续键盘布局切换/内容变化/窗口缩放会再次触发。
    scheduleReposition(panel, 0, "inject");
    scheduleReposition(panel, 80, "inject");
    scheduleReposition(panel, 250, "inject");
    scheduleReposition(panel, 500, "inject");
    scheduleReposition(panel, 800, "inject");
    // 常驻低频看护：位置被谁挪了就补回去（只桌面端）
    startPinWatch(panel);
    /**
     * 内联 style 观察器：记录「谁在改面板位置」。
     * 思源 autoHeight() 每次输入都会写 left/top，这里只关心首钉之后的写入 ——
     * 出现 mk:pin-write 但 mk:pin 里 r 没变 → 说明 !important 钉住了；
     * 出现写入且 r 跟着变 → 说明另有更强的定位（或包含块偏移），日志会带 2 帧调用栈。
     * 自己写的时候 pinWriting=true，直接跳过，避免自报。
     */
    let pinWriteSeen = 0;
    const pinStyleObserver = new MutationObserver(() => {
        if (!getSettings().diagnosticsEnabled || pinWriting || pinWriteSeen >= 12) {
            return;
        }
        pinWriteSeen++;
        emitDiag(
            "mk:pin-write",
            "l=" + (panel.style.getPropertyValue("left") || "-") +
            " t=" + (panel.style.getPropertyValue("top") || "-") +
            " | " + shortStack(40)
        );
    });
    try {
        pinStyleObserver.observe(panel, {
            attributes: true,
            attributeFilter: ["style"],
        });
    } catch (e) {
        // ignore
    }
    // 用户从标题栏拖拽 / 边缘缩放时，先把钉子拔掉：
    // 否则 !important 的 left/top 会压住 moveResize 写的坐标，面板拖不动。
    // 拔钉子时会把当前位置固化到内联样式，视觉零跳动，之后位置完全交给思源。
    const onPanelGrab = (e: Event) => {
        const t = e.target as HTMLElement | null;
        if (!t || !t.closest) {
            return;
        }
        if (t.closest(".resize__move") || t.closest('[class*="resize__"]')) {
            unpinPanel(panel);
        }
    };
    panel.addEventListener("pointerdown", onPanelGrab, true);
    panel.addEventListener("mousedown", onPanelGrab, true);
    const onWinResize = () => {
        if (bottomMode && isMobile) {
            syncKbHeight();
        }
        scheduleReposition(panel, 120, "resize");
    };
    // 移动端 WebView 里 window.resize 常常不触发（地址栏收放、系统键盘收起只改视觉视口），
    // visualViewport.resize 更可靠；不支持时才退回 window.resize。
    const vv = window.visualViewport;
    if (vv) {
        vv.addEventListener("resize", onWinResize);
    } else {
        window.addEventListener("resize", onWinResize);
    }

    // 自动关闭模式点击面板外收起；两种模式都允许从公式块或面板重新展开。
    const manualClose = getSettings().manualCloseKeyboard;
    const isKbVisible = () => kbVisibleNow();
    let onDocPointerdown: ((e: PointerEvent) => void) | null = (e: PointerEvent) => {
        if (isBlockMenuSwitch()) {
            hideMathKeyboardForBlockMenu("doc-pointerdown");
            return;
        }
        const t = e.target as HTMLElement | null;
        if (!t || !t.closest || isCompanionUi(t)) {
            return;
        }
        const isVirtualKeyboardToggle = e.composedPath().some(node =>
            node instanceof Element && node.getAttribute("part") === "virtual-keyboard-toggle"
        );
        if (isVirtualKeyboardToggle) {
            if (ocrContainer) {
                e.preventDefault();
                e.stopImmediatePropagation();
                closeOcr();
            }
            return;
        }
        const inPanel =
            t.closest(".math-keyboard-panel") ||
            t.closest(".math-keyboard-container") ||
            panel.contains(t);
        if (inPanel || t.closest('[data-subtype="math"]')) {
            if (vk && !isKbVisible()) {
                try {
                    vk.show();
                } catch (err) {
                    // ignore
                }
            }
        } else if (!manualClose && vk && isKbVisible()) {
            try {
                vk.hide();
            } catch (err) {
                // ignore
            }
        }
    };
    document.addEventListener("pointerdown", onDocPointerdown, true);

    // 本地化键盘 tab 标签（键盘渲染是异步的，稍等一帧再补丁；
    // 同时监听 DOM 变化，键盘重建后重新补丁）
    const patchTimer = setTimeout(() => patchTabLabels(kbContainer, mf), 50);
    // 键盘布局切换（tab 行数不同）会改变面板高度，节流后重新居中
    let repositionThrottle: any = null;
    const labelObserver = new MutationObserver(() => {
        patchTabLabels(kbContainer, mf);
        clearTimeout(repositionThrottle);
        repositionThrottle = setTimeout(() => repositionPanel(panel, "kb"), 80);
    });
    labelObserver.observe(kbContainer, { childList: true, subtree: true });
    // 观察面板头容器（.fn__flex-column）的属性变化：
    // - 用户拖拽/缩放结束时思源会设置 data-drag="true" → 下次重定位改为 clamp 模式，
    //   尊重用户位置、不再强制居中；
    // - 拖拽过程中思源连续改写 style.left/top → 节流后 clamp 防超屏（双保险）。
    labelObserver.observe(content, {
        attributes: true,
        attributeFilter: ["data-drag", "style"],
    });

    // --- 面板关闭时清理 ---
    // ⚠️ 思源的面板（.protyle-util）是【单例复用】的：关闭时只做
    //    classList.add("fn__none") 隐藏，DOM 永不移除
    //    （见 protyle/ui/hideElements.ts:50 / toolbar/index.ts 的 data-type="close" 分支
    //      → hideElements(["util"], protyle)）。
    //
    //    所以「panel.isConnected === false」这个判据在思源里基本永远不成立。
    //    「编辑器下方」模式下键盘在面板内部，面板一隐藏键盘随之不可见，看不出问题；
    //    但「底部」模式下键盘挂在 body 上，面板隐藏后键盘会孤零零留在屏幕上 ——
    //    这正是「点了关闭按钮，输入框关了但公式键盘没关」的根因。
    //
    //    因此判据必须同时覆盖「被移除」和「被隐藏」两种关闭方式。
    const isPanelClosed = () => {
        if (!panel.isConnected) {
            return true;
        }
        // 思源隐藏面板的主路径
        if (panel.classList.contains("fn__none")) {
            return true;
        }
        try {
            return getComputedStyle(panel).display === "none";
        } catch (e) {
            return false;
        }
    };
    // ⚠️ 清理必须走「二次确认」，不能一看到隐藏就拆。
    //    思源面板的隐藏并不原子：多轮实测里"面板先被 fn__none 隐藏、200~400ms 后又被
    //    代码恢复显示"是常态（IME 收起引发的假 click → hideAllElements(["util"])，
    //    而 IME guard 会在同一个微任务里把 fn__none 撤掉）。直接 cleanup() 的后果是：
    //    面板回来了、math-field 与键盘 DOM 已被删除 → 面板变成一个空壳，
    //    用户看到的就是"公式键盘一闪就没了、怎么点都打不开"。
    //    这与 v0.1.3 那次全盘不可用是同一个坑，只是触发源不同。
    let cleanupTimer: any = null;
    const scheduleCleanup = () => {
        if (cleaned) {
            return;
        }
        // 一看到"可能已关闭"就先冲一次内容：思源拆面板是同步的，
        // 等 240ms 复核完再冲，textarea 往往已经脱离文档（日志里的 detached）。
        if (isPanelClosed()) {
            flushPending("closed");
        }
        if (cleanupTimer) {
            return;
        }
        cleanupTimer = setTimeout(() => {
            cleanupTimer = null;
            if (!isPanelClosed()) {
                return;
            }
            const why = !panel.isConnected
                ? "detached"
                : panel.classList.contains("fn__none")
                  ? "fn__none"
                  : "display";
            cleanup(why);
        }, 240);
    };
    // 面板被移出 DOM
    const parent = panel.parentElement;
    const observer = new MutationObserver((recs) => {
        // 只在真的动到本面板时记一条：面板消失的**时刻**很关键 ——
        // 200ms 的状态轮询只能给出"某时刻之前就没了"，而它到底是
        // 被 finish() 连编辑器一起拆掉、还是被单独移走，看这一条 + host 值即可。
        let touched = false;
        for (const r of recs) {
            if (r.target === panel) {
                touched = true;
            }
            const removed = r.removedNodes;
            for (let i = 0; i < removed.length; i++) {
                if (removed[i] === panel) {
                    touched = true;
                }
            }
        }
        if (touched) {
            emitDiag(
                "mk:gone",
                "host=" + (document.querySelector(".table__cell-editor") ? 1 : 0) +
                " con=" + (panel.isConnected ? 1 : 0)
            );
        }
        scheduleCleanup();
    });
    if (parent) {
        observer.observe(parent, { childList: true });
    }
    // 面板被 fn__none 隐藏（关闭按钮 / Esc / 点击编辑区外 都走这条）
    // 只监听 class：面板的 style 会被 setPosition() 和 --mk-keyboard-height 频繁改写，
    // 挂上去会触发大量无谓的 getComputedStyle 布局读取。
    const hideObserver = new MutationObserver(scheduleCleanup);
    hideObserver.observe(panel, {
        attributes: true,
        attributeFilter: ["class"],
    });
    // 兜底定时检查，防止漏掉面板移除/隐藏
    const guard = setInterval(scheduleCleanup, 500);

    // 清理可能被多条路径重复触发（observer / hideObserver / guard / dispose），
    // 加一次性闸门，避免重复移除节点与重复 hide()。
    let cleaned = false;
    function cleanup(reason: string = "dispose") {
        if (cleaned) {
            return;
        }
        cleaned = true;
        sessionActive = false;
        allowSessionClose = true;
        stopResume();
        stopSentinel();
        resumeCtx = null;
        document.removeEventListener("focusout", onFieldBlur, true);
        if (activeCloseHandler === closeHandler) {
            activeCloseHandler = null;
        }
        const menuHook = (window as any).__mkOnBlockMenuSwitch;
        if (menuHook && menuHook.token === menuSwitchToken) {
            delete (window as any).__mkOnBlockMenuSwitch;
        }
        // host= : 单元格富编辑器（.table__cell-editor）还在不在。
        // detached + host=0 → 是 finish() 把整块编辑器拆了（内容只能靠冲刷救）。
        // detached + host=1 → 面板被单独移走，多半是思源自己的 hideElements。
        // kbTap= : 本次会话按了几次虚拟键盘（confirm 「键盘点击触发 finish()」）。
        emitDiag(
            "mk:cleanup",
            reason +
            " host=" + (document.querySelector(".table__cell-editor") ? 1 : 0) +
            " kbTap=" + kbTapCount +
            // comp= : 点了多少次快捷工具条（验证「工具条不算外部点击」）
            // lost= : 判过多少次「按键没送达」（0 说明一直正常）
            " comp=" + companionTaps +
            " lost=" + lostTotal
        );
        if (cleanupTimer) {
            clearTimeout(cleanupTimer);
            cleanupTimer = null;
        }
        observer.disconnect();
        hideObserver.disconnect();
        labelObserver.disconnect();
        // 钉住看护与 style 观察器必须一起停：面板是单例复用，
        // 留着 160ms 的看护会去修正下一个非公式面板的位置。
        stopPinWatch();
        try {
            pinStyleObserver.disconnect();
        } catch (e) {
            // ignore
        }
        clearTimeout(patchTimer);
        clearTimeout(repositionThrottle);
        clearInterval(guard);
        if (vv) {
            vv.removeEventListener("resize", onWinResize);
        } else {
            window.removeEventListener("resize", onWinResize);
        }
        if (kbResizeObserver) {
            kbResizeObserver.disconnect();
            kbResizeObserver = null;
        }
        // 移除「点击编辑区外收起键盘」的监听（设置：手动关闭虚拟键盘=关闭时安装）
        if (onDocPointerdown) {
            document.removeEventListener("pointerdown", onDocPointerdown, true);
            onDocPointerdown = null;
        }
        // 面板关闭前，把还没派发的回写立刻冲出去（这一步决定内容会不会丢）
        flushPending("cleanup");
        stopHunt();
        // 面板关掉之后单元格往往才重建完（重建是异步的），此时活的公式节点才出现。
        // 再补三拍持久化：只认当前代次及定位命中的节点，不写入新会话。
        if (mathTarget) {
            [150, 450, 900].forEach(d => {
                setTimeout(() => pushToNode(lastLatex, true), d);
            });
        }
        window.removeEventListener("pointerdown", onPreGesture, true);
        window.removeEventListener("touchstart", onPreGesture, true);
        window.removeEventListener("blur", onPreHide);
        window.removeEventListener("pagehide", onPreHide);
        document.removeEventListener("visibilitychange", onPreHide);
        for (const el of [wrapper, kbContainer]) {
            el.removeEventListener("click", stopProp);
            el.removeEventListener("pointerdown", stopProp);
            el.removeEventListener("pointerup", stopProp);
            el.removeEventListener("touchstart", stopProp);
            el.removeEventListener("touchend", stopProp);
        }
        mf.removeEventListener("input", onMfInput);
        mf.removeEventListener("input", noteFieldInput);
        textarea.removeEventListener("input", noteFieldInput);
        textarea.removeEventListener("input", onTaInput);
        textarea.removeEventListener("input", repositionOnTaInput, true);
        textarea.removeEventListener("focus", onTaFocus);
        textarea.removeEventListener("blur", onTaBlur);
        panel.classList.remove("math-keyboard-panel-active");
        // 还原注入时加在思源 textarea 上的移动端属性。面板是单例复用的，
        // 把 inputmode/readonly 留下去会连带掐掉下一个（非公式）面板的输入能力。
        if (isMobile) {
            try {
                textarea.removeAttribute("inputmode");
                textarea.removeAttribute("readonly");
                textarea.removeAttribute("data-mk-math");
            } catch (e) {
                // ignore
            }
        }
        // 面板是思源单例复用的，bottom sheet 的类与 CSS 变量必须还原，
        // 否则下次以「编辑器下方」模式打开时会继承上轮的贴底定位。
        panel.classList.remove("math-keyboard-panel-bottom");
        panel.style.removeProperty("--mk-keyboard-height");
        // 面板是思源单例复用的：钉住的类与坐标必须还原，
        // 否则下一个（非公式）面板会继承上轮的居中坐标，甚至被 !important 定住。
        panel.removeEventListener("pointerdown", onPanelGrab, true);
        panel.removeEventListener("mousedown", onPanelGrab, true);
        if (driftRaf) {
            cancelAnimationFrame(driftRaf);
            driftRaf = 0;
        }
        pinDiag("unpin", panel, "why=" + reason);
        unpinPanel(panel);
        pinState.delete(panel);
        pinAnchor.delete(panel);
        // 面板关闭：一并清除 data-drag 残留，恢复思源原生自动定位，
        // 下次打开面板时从「自动定位到块下方」重新开始（再由注入逻辑居中）。
        panel.firstElementChild?.removeAttribute("data-drag");
        if (sessionId === mathSessionSeq) {
            /* v0.4.9：把本会话挂上去的关闭回调收回来。
             * 思源在 hideElements 收尾时自己会置空，但 close-hold / 看护窗口
             * 会在它之后再挂回去 —— 于是「公式会话早就结束，关闭回调却还挂着」。
             * 后果有两个，都发生在别的面板上：
             *   ① 别的内联面板关闭时会走进公式的收尾逻辑（写回 + close-hold）；
             *   ② 别的插件若用「subElementCloseCB 还在」判断「公式会话在跑」，
             *      就会永久误判 → 它自己的键盘守卫全线失效。
             * 这里只清「还是自己那个 patched」的情况，不碰新会话已经装上的。 */
            // 同一数学面板仍可见时，恢复它自己的原生回调，供重注入再次包装；
            // 面板已隐藏或改作他用时才置空，避免把公式关闭链留给其他面板。
            const restoreForMathRebuild = panel.isConnected &&
                !panel.classList.contains("fn__none") && isMathPanelTitle(panel);
            for (const patch of ownedClosePatches) {
                if (patch.tb && patch.tb.subElementCloseCB === patch.patched) {
                    try {
                        patch.tb.subElementCloseCB = restoreForMathRebuild
                            ? patch.original
                            : undefined;
                    } catch (e) {
                        // ignore
                    }
                }
            }
        }
        if (vk) {
            restoreStableToolbarUpdates(vk);
            /* v0.4.6：面板是单例复用的，键盘是全局单例。若新会话已经接管
             * （sessionId 落后于 mathSessionSeq），这把 hide() 会把新会话刚
             * 打开的键盘一起关掉 —— 表现正是「键盘明明在、按键却完全不进」。
             * 所以只有「本会话仍是最新代次」时才真正收起键盘。 */
            if (sessionId === mathSessionSeq) {
                try {
                    vk.hide();
                } catch (e) {
                    // ignore
                }
            }
            if (vk.container === kbContainer) {
                vk.container = null;
            }
        }
        // 先拆「豁免壳」（.mk-exempt / display:contents），再移除本体：
        // 面板与 body 都是长期存活的容器，空壳留着会越堆越多。
        closeOcr();
        ocrButton?.remove();
        unwrapExempt(wrapper);
        wrapper.remove();
        unwrapExempt(kbContainer);
        kbContainer.remove();
        if (activeCleanup === cleanup) {
            activeCleanup = null;
        }
    }
    return cleanup;
}
