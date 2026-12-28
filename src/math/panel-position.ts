import { isMobile } from "../utils";
import { getSettings } from "../settings";

export interface PanelPositionDeps {
    emitDiag: (name: string, detail?: string) => void;
}

let positionDeps: PanelPositionDeps = { emitDiag: () => {} };

export function configurePanelPosition(deps: PanelPositionDeps) {
    positionDeps = deps;
}

function emitDiag(name: string, detail = "") {
    positionDeps.emitDiag(name, detail);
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
export function elDesc(el: Element | null): string {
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
export function panelUid(el: Element | null): number {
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
export function panelTitleText(panel: HTMLElement | null): string {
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

export function pinDiag(tag: string, panel: HTMLElement, extra = "") {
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
export function unpinPanel(panel: HTMLElement) {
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
export function repositionPanel(panel: HTMLElement, why = "call") {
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
export function startPinWatch(panel: HTMLElement) {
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

export function stopPinWatch() {
    if (pinWatchTimer) {
        clearInterval(pinWatchTimer);
        pinWatchTimer = null;
    }
}

/** 延迟一拍重新居中面板（等思源 autoHeight / MathLive 键盘渲染先执行完） */
export function scheduleReposition(panel: HTMLElement, delay = 0, why = "timer") {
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
export function exemptFromCellEditorFinish(el: HTMLElement) {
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
export function unwrapExempt(el: HTMLElement) {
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

export function resetPanelPinCounters() {
    pinDiagCount = 0;
    pinFixCount = 0;
    pinStuckCount = 0;
}

export function preparePanelPinSession(panel: HTMLElement) {
    pinState.delete(panel);
    pinAnchor.set(panel, panel.closest(".table__cell-editor") || panel);
    resetPanelPinCounters();
}

export function releasePanelPinState(panel: HTMLElement) {
    pinState.delete(panel);
    pinAnchor.delete(panel);
}

export function isPinWriting(): boolean {
    return pinWriting;
}

export function runPinDriftCheck(panel: HTMLElement) {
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
}
