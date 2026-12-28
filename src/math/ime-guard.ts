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
export interface ImeGuardShared {
    forceVkHide: boolean;
    lastCellEl: HTMLElement | null;
    lastCellAt: number;
    lastCellRange: Range | null;
    lastCellRangeAt: number;
    lastCellBlockId: string;
    lastCellIdx: number;
}

export interface ImeGuardDeps {
    shared: ImeGuardShared;
    registerGlobalPatch: (dispose: () => void) => void;
    isBlockMenuSwitch: () => boolean;
    rememberCellIndex: (cell: HTMLElement) => void;
    emitDiag: (name: string, detail?: string) => void;
    getSettings: () => any;
    companionUiSelector: string;
    reattachCurrentPanel: () => boolean;
    elDesc: (el: Element | null) => string;
}

export function installMobileImeGuard(deps: ImeGuardDeps) {
    const {
        shared,
        registerGlobalPatch,
        isBlockMenuSwitch,
        rememberCellIndex,
        emitDiag,
        getSettings,
        reattachCurrentPanel,
        elDesc,
    } = deps;
    const COMPANION_UI_SELECTOR = deps.companionUiSelector;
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
                shared.lastCellEl = realCell;
                shared.lastCellAt = Date.now();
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
    // shared.lastCellEl 的「单元格末尾」兜底）。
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
            shared.lastCellRange = r.cloneRange();
            shared.lastCellRangeAt = Date.now();
            // 注意：这里**不**覆盖 shared.lastCellEl / shared.lastCellAt —— 点选单元格才是用户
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
            if (now() < guardUntil && !shared.forceVkHide && !isBlockMenuSwitch()) {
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
