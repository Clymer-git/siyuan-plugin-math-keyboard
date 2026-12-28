import { MathfieldElement } from "mathlive";
import { KEYBOARD_LAYOUTS } from "./keyboard-layouts";
import { patchKeycapIcons } from "./keyboard-ui";
import { getSettings, type MobileInputView } from "./settings";
import { frontEnd } from "./utils";
import { createSessionScope } from "./session-scope";
import {
    type MobileEvent,
    type MobileState,
    type MobileTab,
    createMobileState,
    deriveMobileEffects,
    isMobileTransitionBusy,
    reduceMobileState,
    shouldFocusMathPreview,
} from "./mobile-state";

const FONTS_DIR = "/plugins/siyuan-plugin-math-keyboard/fonts/";
const CLIPBOARD_ICON = `<svg viewBox="0 0 512 512" fill="currentColor" aria-hidden="true"><use xlink:href="#svg-paste"/></svg>`;
const MENU_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;

export interface MobileKeyboardLabels {
    tabs: string[];
    math: string;
    system: string;
    ocr: string;
    preview: string;
    source: string;
    clipboard: string;
    menu: string;
}

type MobileOcrLauncher = (
    container: HTMLElement,
    onRecognized: (latex: string) => void,
    onClose: () => void
) => () => void;

type ActiveSession = {
    sheet: HTMLElement;
    cleanup: () => void;
};

let initialized = false;
let labels: MobileKeyboardLabels = {
    tabs: ["123", "Symbols", "ABC", "αβγ", "结构"],
    math: "Math keyboard",
    system: "System keyboard",
    ocr: "Formula OCR",
    preview: "Rendered preview",
    source: "Source view",
    clipboard: "Paste from clipboard",
    menu: "Math menu",
};
let activeSession: ActiveSession | null = null;
let ocrLauncher: MobileOcrLauncher | null = null;
let mobileSessionSeq = 0;
let sheetObserver: MutationObserver | null = null;
let scanFrame = 0;

function emitDiag(detail: string) {
    if (!getSettings().diagnosticsEnabled) {
        return;
    }
    document.dispatchEvent(new CustomEvent("mk:session", { detail: "mobile-sheet " + detail }));
}

function isMathSheet(sheet: HTMLElement): boolean {
    if (!sheet.isConnected || sheet.dataset.dialogClosing === "true" ||
        !sheet.querySelector(".editor-tool-sheet__content textarea")) {
        return false;
    }
    const languages = window.siyuan?.languages || {};
    const titles = [languages["inline-math"], languages.math].filter(Boolean);
    const title = sheet.querySelector(".b3-dialog__header")?.textContent?.trim();
    const textarea = sheet.querySelector("textarea");
    const ariaLabel = textarea?.getAttribute("aria-label")?.trim();
    return titles.includes(title) || titles.includes(ariaLabel);
}

function patchTabLabels(container: HTMLElement) {
    patchKeycapIcons(container);
    container.querySelectorAll(".MLK__toolbar .left > div").forEach((tab, index) => {
        const label = labels.tabs[index % labels.tabs.length];
        if (label && tab.textContent !== label) {
            tab.textContent = label;
        }
    });
}

function restoreTextarea(textarea: HTMLTextAreaElement, readOnly: boolean, inputMode: string | null) {
    textarea.readOnly = readOnly;
    if (inputMode === null) {
        textarea.removeAttribute("inputmode");
    } else {
        textarea.setAttribute("inputmode", inputMode);
    }
}

function activateSheet(sheet: HTMLElement): boolean {
    emitDiag("activate enter");
    if (activeSession?.sheet === sheet || sheet.querySelector(".math-keyboard-mobile-switch")) {
        return activeSession?.sheet === sheet;
    }
    const content = sheet.querySelector(".editor-tool-sheet__content") as HTMLElement | null;
    const dialogBody = sheet.querySelector(".b3-dialog__body") as HTMLElement | null;
    const textarea = content?.querySelector("textarea") as HTMLTextAreaElement | null;
    if (!content || !dialogBody || !textarea || textarea.readOnly) {
        emitDiag("activate reject content=" + !!content + " body=" + !!dialogBody +
            " textarea=" + !!textarea + " readonly=" + (textarea?.readOnly ? 1 : 0));
        return false;
    }
    emitDiag("activate dom-ready");

    disposeActiveSession();

    const sessionId = ++mobileSessionSeq;
    const originalReadOnly = textarea.readOnly;
    const originalInputMode = textarea.getAttribute("inputmode");
    const originalAriaLabel = textarea.getAttribute("aria-label");
    let state: MobileState = createMobileState(false);
    let sessionActive = true;
    const sessionScope = createSessionScope();
    const later = (callback: () => void, delay: number) => sessionScope.later(callback, delay);

    sheet.classList.add("math-keyboard-mobile-sheet");
    sheet.dataset.mkInputMode = state.tab;
    sheet.dataset.mkView = state.view;
    textarea.classList.add("math-keyboard-mobile-source");

    const switcher = document.createElement("div");
    switcher.className = "math-keyboard-mobile-switch";
    switcher.setAttribute("role", "group");
    switcher.setAttribute("aria-label", labels.math + " / " + labels.ocr + " / " + labels.system);

    const mathButton = document.createElement("button");
    mathButton.type = "button";
    mathButton.className = "math-keyboard-mobile-switch__button";
    mathButton.textContent = labels.math;
    mathButton.setAttribute("aria-label", labels.math);

    const ocrButton = document.createElement("button");
    ocrButton.type = "button";
    ocrButton.className = "math-keyboard-mobile-switch__button";
    ocrButton.textContent = labels.ocr;
    ocrButton.setAttribute("aria-label", labels.ocr);

    const systemButton = document.createElement("button");
    systemButton.type = "button";
    systemButton.className = "math-keyboard-mobile-switch__button";
    systemButton.textContent = labels.system;
    systemButton.setAttribute("aria-label", labels.system);
    switcher.append(mathButton, ocrButton, systemButton);

    const inputToolbar = document.createElement("div");
    inputToolbar.className = "math-keyboard-mobile-input-toolbar";
    const nativeIcons = content.querySelector(".block__icons") as HTMLElement | null;
    const nativeIconsNext = nativeIcons?.nextSibling || null;

    const viewSwitch = document.createElement("div");
    viewSwitch.className = "math-keyboard-mobile-view-switch";
    viewSwitch.setAttribute("role", "group");
    viewSwitch.setAttribute("aria-label", labels.preview + " / " + labels.source);

    const createViewButton = (view: MobileInputView, text: string) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "math-keyboard-mobile-view-option";
        button.dataset.mkViewOption = view;
        button.textContent = text;
        button.setAttribute("aria-label", text);
        return button;
    };
    const previewButton = createViewButton("preview", labels.preview);
    const sourceButton = createViewButton("source", labels.source);
    viewSwitch.append(previewButton, sourceButton);
    inputToolbar.append(viewSwitch);
    if (nativeIcons) {
        inputToolbar.prepend(nativeIcons);
    }

    emitDiag("activate before-field");
    const mathField = new MathfieldElement();
    emitDiag("activate field-created");
    mathField.className = "math-keyboard-field math-keyboard-mobile-field";
    mathField.mathVirtualKeyboardPolicy = "manual";
    mathField.setAttribute("math-virtual-keyboard-policy", "manual");
    mathField.value = textarea.value;
    const fieldControlStyle = document.createElement("style");
    fieldControlStyle.textContent = "[part=virtual-keyboard-toggle],[part=menu-toggle]{display:none!important}";
    mathField.shadowRoot?.appendChild(fieldControlStyle);

    const keyboardContainer = document.createElement("div");
    keyboardContainer.className = "math-keyboard-container math-keyboard-mobile-keyboard";
    const keyboardHost = document.createElement("div");
    keyboardHost.className = "math-keyboard-mobile-keyboard-host";
    const accessoryBar = document.createElement("div");
    accessoryBar.className = "math-keyboard-mobile-accessory";

    const clipboardButton = document.createElement("button");
    clipboardButton.type = "button";
    clipboardButton.className = "math-keyboard-mobile-accessory__button";
    clipboardButton.innerHTML = CLIPBOARD_ICON;
    clipboardButton.setAttribute("aria-label", labels.clipboard);

    const menuButton = document.createElement("button");
    menuButton.type = "button";
    menuButton.className = "math-keyboard-mobile-accessory__button";
    menuButton.innerHTML = MENU_ICON;
    menuButton.setAttribute("aria-label", labels.menu);
    accessoryBar.append(clipboardButton, menuButton);
    keyboardContainer.append(keyboardHost, accessoryBar);

    let ocrContainer: HTMLElement | null = null;
    let ocrDispose: (() => void) | null = null;
    const closeOcrPanel = () => {
        ocrDispose?.();
        ocrDispose = null;
        ocrContainer?.remove();
        ocrContainer = null;
    };

    const focusState = () => " s=" + sessionId +
        " host=" + (document.activeElement === mathField ? 1 : 0) +
        " deep=" + (mathField.shadowRoot?.activeElement ? 1 : 0) +
        " len=" + textarea.value.length;
    let syncing = false;
    const onMathInput = () => {
        if (syncing) {
            return;
        }
        syncing = true;
        textarea.value = mathField.getValue("latex");
        syncing = false;
        emitDiag("input" + focusState());
    };
    const onSourceInput = () => {
        if (syncing) {
            return;
        }
        const value = textarea.value;
        if (value === mathField.getValue("latex")) {
            return;
        }
        syncing = true;
        try {
            mathField.setValue(value, { suppressChangeNotifications: true } as any);
        } catch (error) {
            emitDiag("source-sync " + String(error));
        }
        syncing = false;
    };
    mathField.addEventListener("input", onMathInput);
    textarea.addEventListener("input", onSourceInput);

    const configureInnerInput = () => {
        const inner = mathField.shadowRoot?.querySelector(
            ".ML__keyboard-sink, [part='keyboard-sink'], textarea"
        ) as HTMLElement | null;
        const allowSystemInput = state.tab === "system" && state.view === "preview";
        if (allowSystemInput) {
            inner?.removeAttribute("inputmode");
            if (inner instanceof HTMLTextAreaElement) {
                inner.readOnly = false;
            }
        } else {
            inner?.setAttribute("inputmode", "none");
            if (inner instanceof HTMLTextAreaElement) {
                inner.readOnly = true;
            }
        }
    };

    const focusMathField = () => {
        if (!sessionActive || !shouldFocusMathPreview(state.tab, state.view)) {
            return;
        }
        configureInnerInput();
        try {
            mathField.focus();
            const sink = mathField.shadowRoot?.querySelector(
                ".ML__keyboard-sink, [part='keyboard-sink'], textarea"
            ) as HTMLElement | null;
            sink?.focus({ preventScroll: true });
        } catch (error) {
            emitDiag("focus " + String(error));
        }
        return document.activeElement === mathField && !!mathField.shadowRoot?.activeElement;
    };

    const onMount = () => {
        configureInnerInput();
        patchTabLabels(keyboardContainer);
        focusMathField();
        emitDiag("mount" + focusState());
    };
    mathField.addEventListener("mount", onMount);
    mathField.addEventListener("pointerdown", focusMathField);

    content.prepend(switcher);
    switcher.after(inputToolbar);
    textarea.after(mathField);
    dialogBody.append(keyboardContainer);

    const keyboard = window.mathVirtualKeyboard;
    if (keyboard) {
        keyboard.layouts = KEYBOARD_LAYOUTS;
        keyboard.container = keyboardHost;
    }

    const labelObserver = sessionScope.observe(new MutationObserver(() => patchTabLabels(keyboardHost)));
    labelObserver.observe(keyboardHost, { childList: true, subtree: true });

    let pendingTab: MobileTab | null = null;
    let pendingAttempts = 0;
    const flushPendingTab = () => {
        if (!sessionActive || !pendingTab) {
            return;
        }
        if (sheet.dataset.dialogClosing === "true") {
            pendingTab = null;
            return;
        }
        if (isMobileTransitionBusy({dialogClosing: sheet.dataset.dialogClosing, ariaBusy: sheet.getAttribute("aria-busy")}) && pendingAttempts < 20) {
            pendingAttempts++;
            later(flushPendingTab, 120);
            return;
        }
        const target = pendingTab;
        pendingTab = null;
        pendingAttempts = 0;
        if (target === "ocr") dispatchMobile({type: "OCR_OPENED"});
        else dispatchMobile({type: "SELECT_TAB", tab: target});
    };
    const requestTab = (tab: MobileTab) => {
        if (!sessionActive || sheet.dataset.dialogClosing === "true") {
            return;
        }
        if (isMobileTransitionBusy({dialogClosing: sheet.dataset.dialogClosing, ariaBusy: sheet.getAttribute("aria-busy")})) {
            pendingTab = tab;
            pendingAttempts = 0;
            later(flushPendingTab, 120);
            return;
        }
        pendingTab = null;
        pendingAttempts = 0;
        if (tab === "ocr") dispatchMobile({type: "OCR_OPENED"});
        else dispatchMobile({type: "SELECT_TAB", tab});
    };
    const transitionObserver = sessionScope.observe(new MutationObserver(flushPendingTab));
    transitionObserver.observe(sheet, {attributes: true, attributeFilter: ["aria-busy", "data-dialog-closing"]});

    const updateModeUi = () => {
        sheet.dataset.mkInputMode = state.tab;
        sheet.dataset.mkView = state.view;
        const flags = deriveMobileEffects(state);
        const mathActive = state.tab === "math";
        const ocrActive = state.tab === "ocr";
        const previewActive = flags.mathFieldVisible;
        mathButton.classList.toggle("math-keyboard-mobile-switch__button--active", mathActive);
        ocrButton.classList.toggle("math-keyboard-mobile-switch__button--active", ocrActive);
        systemButton.classList.toggle("math-keyboard-mobile-switch__button--active", state.tab === "system");
        mathButton.setAttribute("aria-pressed", String(mathActive));
        ocrButton.setAttribute("aria-pressed", String(ocrActive));
        systemButton.setAttribute("aria-pressed", String(state.tab === "system"));
        previewButton.classList.toggle("math-keyboard-mobile-view-option--active", previewActive);
        sourceButton.classList.toggle("math-keyboard-mobile-view-option--active", !previewActive);
        previewButton.setAttribute("aria-pressed", String(previewActive));
        sourceButton.setAttribute("aria-pressed", String(!previewActive));
        mathField.hidden = !flags.mathFieldVisible;
        keyboardContainer.hidden = !flags.formulaKeyboardVisible;
        textarea.hidden = !flags.sourceVisible;
        textarea.readOnly = flags.sourceReadOnly;
        if (flags.sourceInputMode === null) {
            textarea.removeAttribute("inputmode");
        } else {
            textarea.setAttribute("inputmode", flags.sourceInputMode);
        }
        configureInnerInput();
        if (ocrContainer) {
            ocrContainer.hidden = !flags.ocrVisible;
        }
    };

    const restoreWebViewFocus = () => {
        const bridge = (window as any).JSAndroid || (window as any).JSHarmony;
        try {
            bridge?.setWebViewFocusable?.(true);
        } catch (error) {
            emitDiag("focusable " + String(error));
        }
        focusMathField();
    };

    const hideSystemKeyboard = () => {
        textarea.blur();
        try {
            (window as any).hideKeyboardToolbar?.();
        } catch (error) {
            emitDiag("toolbar-hide " + String(error));
        }
        const bridge = (window as any).JSAndroid || (window as any).JSHarmony;
        try {
            bridge?.hideKeyboard?.();
        } catch (error) {
            emitDiag("ime-hide " + String(error));
        }
        if (bridge) {
            later(restoreWebViewFocus, 80);
        }
    };

    const focusSystemMode = () => {
        const bridge = (window as any).JSAndroid || (window as any).JSHarmony;
        try {
            bridge?.setWebViewFocusable?.(true);
            if (state.view === "preview") {
                focusMathField();
            } else {
                mathField.blur();
                textarea.focus({ preventScroll: true });
                const end = textarea.value.length;
                textarea.setSelectionRange(end, end);
            }
            bridge?.showKeyboard?.();
        } catch (error) {
            emitDiag("ime-show " + String(error));
        }
    };

    const ensureOcrPanel = () => {
        if (ocrContainer || !ocrLauncher) {
            return;
        }
        ocrContainer = document.createElement("div");
        ocrContainer.className = "math-keyboard-container math-ocr-inline math-keyboard-mobile-ocr";
        dialogBody.append(ocrContainer);
        const applyLatex = (latex: string) => {
            mathField.setValue(latex);
            onMathInput();
        };
        ocrDispose = ocrLauncher(ocrContainer, applyLatex, () => {
            dispatchMobile({type: "OCR_CLOSED"});
        });
    };

    const applyStateEffects = (previous: MobileState, next: MobileState, event: MobileEvent) => {
        if (previous.tab === "ocr" && next.tab !== "ocr") {
            closeOcrPanel();
        }
        updateModeUi();
        const full = event.type === "RESET_FOR_OPEN" || previous.tab !== next.tab;
        if (next.tab === "math") {
            if (keyboard) {
                keyboard.container = keyboardHost;
                keyboard.show();
            }
            patchTabLabels(keyboardContainer);
            if (full || event.type === "SET_VIEW") {
                hideSystemKeyboard();
                if (state.view === "preview") {
                    focusMathField();
                    later(focusMathField, 100);
                }
            }
        } else if (next.tab === "ocr") {
            keyboard?.hide();
            mathField.blur();
            if (full) {
                hideSystemKeyboard();
                ensureOcrPanel();
            }
        } else {
            keyboard?.hide();
            if (full || event.type === "SET_VIEW" || event.type === "SOURCE_POINTER_DOWN") {
                focusSystemMode();
            }
        }
        emitDiag(`state=${next.tab}/${next.view}` + focusState());
    };

    const dispatchMobile = (event: MobileEvent) => {
        if (!sessionActive) {
            return;
        }
        const previous = state;
        if (event.type === "SELECT_TAB" || event.type === "OCR_OPENED" ||
            (event.type === "SET_VIEW" && event.view === "preview")) {
            try {
                mathField.setValue(textarea.value, { suppressChangeNotifications: true } as any);
            } catch (error) {
                emitDiag("math-sync " + String(error));
            }
        } else if (event.type === "SET_VIEW" && event.view === "source") {
            textarea.value = mathField.getValue("latex");
        }
        const next = reduceMobileState(state, event);
        if (next === state) {
            return;
        }
        state = next;
        applyStateEffects(previous, next, event);
    };

    const onSourcePointerdown = () => dispatchMobile({type: "SOURCE_POINTER_DOWN"});
    textarea.addEventListener("pointerdown", onSourcePointerdown);

    let lastNativeFocusAt = 0;
    const executeKeycapDirectly = (keycap: any): boolean => {
        if (!keycap) {
            return false;
        }
        try {
            if (typeof keycap.latex === "string") {
                mathField.executeCommand(["insert", keycap.latex]);
                return true;
            }
            if (typeof keycap.key === "string") {
                mathField.executeCommand(["insert", keycap.key]);
                return true;
            }
            const command = keycap.command;
            const wrapped = typeof command === "string"
                ? command.match(/^performWithFeedback\(([^)]+)\)$/)
                : null;
            if (wrapped) {
                mathField.executeCommand(wrapped[1] as any);
                return true;
            }
            if (Array.isArray(command) && command[0] === "performWithFeedback" && command[1]) {
                mathField.executeCommand(command[1]);
                return true;
            }
            if (typeof keycap.label === "string" && /^[a-zA-Z0-9]$/.test(keycap.label)) {
                mathField.executeCommand(["insert", keycap.label]);
                return true;
            }
        } catch (error) {
            emitDiag("key-direct " + String(error));
        }
        return false;
    };
    const onKeyboardPointerDown = (event: PointerEvent) => {
        if (state.tab !== "math") {
            return;
        }
        const target = (event.target as Element | null)?.closest(
            ".MLK__keycap, .action, .fnbutton, .bigfnbutton"
        ) as HTMLElement | null;
        if (!target || !keyboardContainer.contains(target)) {
            return;
        }
        const keycap = keyboard?.getKeycap(target.id);
        if (executeKeycapDirectly(keycap)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            emitDiag("key-direct id=" + target.id + focusState());
            return;
        }
        if (document.activeElement !== mathField || !mathField.shadowRoot?.activeElement) {
            const bridge = (window as any).JSAndroid || (window as any).JSHarmony;
            if (Date.now() - lastNativeFocusAt > 250) {
                lastNativeFocusAt = Date.now();
                try {
                    bridge?.setWebViewFocusable?.(true);
                } catch (error) {
                    emitDiag("key-focusable " + String(error));
                }
            }
        }
        focusMathField();
        emitDiag("key-original id=" + target.id + focusState());
    };
    keyboardContainer.addEventListener("pointerdown", onKeyboardPointerDown, true);

    clipboardButton.addEventListener("pointerdown", event => event.stopPropagation());
    clipboardButton.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        focusMathField();
        try {
            mathField.executeCommand("pasteFromClipboard");
        } catch (error) {
            emitDiag("clipboard " + String(error));
        }
    });
    menuButton.addEventListener("pointerdown", event => {
        event.preventDefault();
        event.stopPropagation();
        focusMathField();
        const bounds = menuButton.getBoundingClientRect();
        try {
            void mathField.menuItems;
            mathField.showMenu({
                location: { x: bounds.left, y: bounds.top },
                modifiers: {
                    shift: event.shiftKey,
                    control: event.ctrlKey,
                    alt: event.altKey,
                    meta: event.metaKey,
                },
            });
        } catch (error) {
            emitDiag("menu " + String(error));
        }
    });
    menuButton.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
    });

    previewButton.addEventListener("click", () => dispatchMobile({type: "SET_VIEW", view: "preview"}));
    sourceButton.addEventListener("click", () => dispatchMobile({type: "SET_VIEW", view: "source"}));
    mathButton.addEventListener("click", () => requestTab("math"));
    ocrButton.addEventListener("click", () => requestTab("ocr"));
    systemButton.addEventListener("click", () => requestTab("system"));

    const cleanup = () => {
        if (!sessionActive) {
            return;
        }
        sessionActive = false;
        state = {...state, sessionActive: false};
        closeOcrPanel();
        pendingTab = null;
        sessionScope.dispose();
        const scopeStats = sessionScope.stats();
        keyboardContainer.removeEventListener("pointerdown", onKeyboardPointerDown, true);
        mathField.removeEventListener("input", onMathInput);
        mathField.removeEventListener("mount", onMount);
        mathField.removeEventListener("pointerdown", focusMathField);
        textarea.removeEventListener("input", onSourceInput);
        textarea.removeEventListener("pointerdown", onSourcePointerdown);
        restoreTextarea(textarea, originalReadOnly, originalInputMode);
        if (originalAriaLabel === null) {
            textarea.removeAttribute("aria-label");
        } else {
            textarea.setAttribute("aria-label", originalAriaLabel);
        }
        textarea.classList.remove("math-keyboard-mobile-source");
        textarea.hidden = false;
        sheet.classList.remove("math-keyboard-mobile-sheet");
        delete sheet.dataset.mkInputMode;
        delete sheet.dataset.mkView;
        if (keyboard) {
            keyboard.hide();
            if (keyboard.container === keyboardHost) {
                keyboard.container = null;
            }
        }
        switcher.remove();
        if (nativeIcons && inputToolbar.contains(nativeIcons)) {
            if (nativeIconsNext?.parentNode === content) {
                content.insertBefore(nativeIcons, nativeIconsNext);
            } else {
                content.insertBefore(nativeIcons, textarea);
            }
        }
        inputToolbar.remove();
        mathField.remove();
        keyboardContainer.remove();
        if (activeSession?.sheet === sheet) {
            activeSession = null;
        }
        emitDiag("cleanup timers=" + scopeStats.timers + " resources=" + scopeStats.resources + focusState());
    };

    activeSession = { sheet, cleanup };
    dispatchMobile({type: "RESET_FOR_OPEN"});
    emitDiag("open" + focusState());
    return true;
}

function disposeActiveSession() {
    const session = activeSession;
    activeSession = null;
    session?.cleanup();
}

function scanSheets() {
    scanFrame = 0;
    if (!initialized) {
        return;
    }
    if (activeSession && !activeSession.sheet.isConnected) {
        disposeActiveSession();
    }
    const sheets = Array.from(document.querySelectorAll(".editor-tool-sheet")) as HTMLElement[];
    for (const sheet of sheets) {
        emitDiag("scan candidate math=" + isMathSheet(sheet) +
            " active=" + (activeSession?.sheet === sheet ? 1 : 0) +
            " closing=" + (sheet.dataset.dialogClosing || "-"));
        if (isMathSheet(sheet) && activateSheet(sheet)) {
            return;
        }
    }
}

function scheduleScan() {
    if (!initialized || scanFrame) {
        return;
    }
    scanFrame = requestAnimationFrame(scanSheets);
}

function startSheetObserver() {
    if (!initialized || sheetObserver) {
        return;
    }
    if (!document.body) {
        document.addEventListener("DOMContentLoaded", startSheetObserver, { once: true });
        return;
    }
    sheetObserver = new MutationObserver(scheduleScan);
    sheetObserver.observe(document.body, { childList: true, subtree: true });
    scheduleScan();
}

export function initMobileMathKeyboard(
    nextLabels: MobileKeyboardLabels,
    launchOcr?: MobileOcrLauncher
) {
    labels = nextLabels;
    ocrLauncher = launchOcr || null;
    emitDiag("init frontend=" + frontEnd);
    if (initialized) {
        return;
    }
    initialized = true;
    MathfieldElement.fontsDirectory = FONTS_DIR;
    MathfieldElement.soundsDirectory = null;
    startSheetObserver();
}

export function openMobileMathKeyboard() {
    scheduleScan();
}

export function disposeMobileMathKeyboard() {
    initialized = false;
    document.removeEventListener("DOMContentLoaded", startSheetObserver);
    if (scanFrame) {
        cancelAnimationFrame(scanFrame);
        scanFrame = 0;
    }
    sheetObserver?.disconnect();
    sheetObserver = null;
    disposeActiveSession();
    ocrLauncher = null;
}
