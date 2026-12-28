import type { MobileInputView } from "./settings";

export type MobileTab = "math" | "ocr" | "system";
export type MobileFocusTarget = "math-sink" | "source" | "ocr-dropzone" | "none";

export interface MobileState {
    tab: MobileTab;
    view: MobileInputView;
    sessionActive: boolean;
}

export type MobileEvent =
    | {type: "SELECT_TAB"; tab: MobileTab}
    | {type: "SET_VIEW"; view: MobileInputView}
    | {type: "SOURCE_POINTER_DOWN"}
    | {type: "OCR_OPENED"}
    | {type: "OCR_CLOSED"}
    | {type: "RESET_FOR_OPEN"};

export interface MobileViewFlags {
    mathFieldVisible: boolean;
    sourceVisible: boolean;
    formulaKeyboardVisible: boolean;
    sourceReadOnly: boolean;
    sourceInputMode: string | null;
    ocrVisible: boolean;
    focusTarget: MobileFocusTarget;
}

export function createMobileState(sessionActive = true): MobileState {
    return {tab: "math", view: initialMobileInputView(), sessionActive};
}

export function initialMobileInputView(): MobileInputView {
    return "preview";
}

export function reduceMobileState(current: MobileState, event: MobileEvent): MobileState {
    if (event.type === "RESET_FOR_OPEN") {
        return createMobileState(true);
    }
    if (!current.sessionActive) {
        return current;
    }
    switch (event.type) {
        case "SELECT_TAB":
            return current.tab === event.tab ? current : {...current, tab: event.tab};
        case "SET_VIEW":
            return current.view === event.view ? current : {...current, view: event.view};
        case "SOURCE_POINTER_DOWN":
            return shouldSwitchSourceToSystem(current.tab, current.view)
                ? {...current, tab: "system"}
                : current;
        case "OCR_OPENED":
            return current.tab === "ocr" ? current : {...current, tab: "ocr"};
        case "OCR_CLOSED":
            return current.tab === "math" ? current : {...current, tab: "math"};
    }
}

export function deriveMobileViewFlags(tab: MobileTab, view: MobileInputView): MobileViewFlags {
    return deriveMobileEffects({tab, view, sessionActive: true});
}

export function deriveMobileEffects(state: MobileState): MobileViewFlags {
    const preview = state.view === "preview";
    let focusTarget: MobileFocusTarget = "none";
    if (state.sessionActive) {
        if (!preview) {
            focusTarget = state.tab === "system" ? "source" : "none";
        } else if (state.tab === "math" || state.tab === "system") {
            focusTarget = "math-sink";
        } else {
            focusTarget = "ocr-dropzone";
        }
    }
    return {
        mathFieldVisible: preview,
        sourceVisible: !preview,
        formulaKeyboardVisible: state.tab === "math",
        sourceReadOnly: preview,
        sourceInputMode: state.tab === "system" && !preview ? null : "none",
        ocrVisible: state.tab === "ocr",
        focusTarget,
    };
}

export function shouldFocusMathPreview(tab: MobileTab, view: MobileInputView): boolean {
    return view === "preview" && (tab === "math" || tab === "system");
}

export function shouldSwitchSourceToSystem(tab: MobileTab, view: MobileInputView): boolean {
    return view === "source" && tab !== "system";
}

export function isMobileTransitionBusy(input: {dialogClosing?: string; ariaBusy: string | null}): boolean {
    return input.dialogClosing === "true" || input.ariaBusy === "true";
}
