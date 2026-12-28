import test from "node:test";
import assert from "node:assert/strict";
import {
    createMobileState,
    deriveMobileViewFlags,
    initialMobileInputView,
    isMobileTransitionBusy,
    reduceMobileState,
    shouldFocusMathPreview,
    shouldSwitchSourceToSystem,
} from "../src/mobile-state.ts";

test("首次打开固定渲染预览", () => {
    assert.equal(initialMobileInputView(), "preview");
});

test("三种标签和两种视图的显隐、只读及输入模式", () => {
    for (const tab of ["math", "ocr", "system"]) {
        const preview = deriveMobileViewFlags(tab, "preview");
        assert.equal(preview.mathFieldVisible, true);
        assert.equal(preview.sourceVisible, false);
        assert.equal(preview.sourceReadOnly, true);
        assert.equal(preview.sourceInputMode, "none");
        assert.equal(preview.formulaKeyboardVisible, tab === "math");
        assert.equal(shouldSwitchSourceToSystem(tab, "preview"), false);

        const source = deriveMobileViewFlags(tab, "source");
        assert.equal(source.mathFieldVisible, false);
        assert.equal(source.sourceVisible, true);
        assert.equal(source.sourceReadOnly, false);
        assert.equal(source.sourceInputMode, tab === "system" ? null : "none");
        assert.equal(source.formulaKeyboardVisible, tab === "math");
        assert.equal(shouldSwitchSourceToSystem(tab, "source"), tab !== "system");
    }
});

test("预览模式焦点目标只限公式键盘或系统输入法", () => {
    assert.equal(shouldFocusMathPreview("math", "preview"), true);
    assert.equal(shouldFocusMathPreview("system", "preview"), true);
    assert.equal(shouldFocusMathPreview("ocr", "preview"), false);
    assert.equal(shouldFocusMathPreview("math", "source"), false);
    assert.equal(shouldFocusMathPreview("system", "source"), false);
});

test("reducer 统一处理标签、视图和源码点击，重开完全重置", () => {
    let state = createMobileState();
    state = reduceMobileState(state, {type: "SET_VIEW", view: "source"});
    state = reduceMobileState(state, {type: "OCR_OPENED"});
    assert.deepEqual(state, {tab: "ocr", view: "source", sessionActive: true});
    state = reduceMobileState(state, {type: "SOURCE_POINTER_DOWN"});
    assert.equal(state.tab, "system");
    assert.equal(deriveMobileViewFlags(state.tab, state.view).formulaKeyboardVisible, false);
    state = reduceMobileState(state, {type: "SELECT_TAB", tab: "math"});
    assert.equal(state.view, "source");
    state = reduceMobileState(state, {type: "RESET_FOR_OPEN"});
    assert.deepEqual(state, {tab: "math", view: "preview", sessionActive: true});
});

test("连续标签事件按派发顺序收敛到最后一个", () => {
    let state = createMobileState();
    for (const tab of ["ocr", "system", "math", "ocr", "system", "math"]) {
        state = reduceMobileState(state, {type: "SELECT_TAB", tab});
    }
    assert.equal(state.tab, "math");
});

test("抽屉关闭或忙碌状态被识别为过渡中", () => {
    assert.equal(isMobileTransitionBusy({dialogClosing: "true", ariaBusy: null}), true);
    assert.equal(isMobileTransitionBusy({ariaBusy: "true"}), true);
    assert.equal(isMobileTransitionBusy({dialogClosing: "false", ariaBusy: "false"}), false);
    assert.equal(isMobileTransitionBusy({ariaBusy: null}), false);
});
