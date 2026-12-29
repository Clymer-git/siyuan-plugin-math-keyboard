/**
 * 插件设置：类型、默认值、持久化与设置面板。
 *
 * 本模块只拥有设置状态和原生 DOM 控件；诊断采集的启停由 index.ts 编排，
 * 诊断操作区通过显式挂载完成，避免设置页与诊断模块互相扫描或循环依赖。
 */
import { Dialog, Plugin } from "siyuan";
import { mountDiagnosticsPanel, unmountDiagnosticsPanel } from "./diag";
import { isMobile } from "./utils";
import { DEFAULT_OCR_MAX_TOKENS, normalizeOcrMaxTokens } from "./ocr-utils";

export type KeyboardPlacement = "below-editor" | "bottom";
export type MobileInputView = "preview" | "source";
export type SettingChangeKey = keyof PluginSettings;
export type SettingsChanged = (
    key: SettingChangeKey,
    settings: PluginSettings
) => void;

export interface PluginSettings {
    /** true=仅由键盘切换按钮关闭；false=点击编辑区外自动关闭。 */
    manualCloseKeyboard: boolean;
    /** 虚拟键盘挂载位置：编辑器下方 / 屏幕底部。 */
    keyboardPlacement: KeyboardPlacement;
    /** 是否由用户明确选择过挂载位置；否则继续跟随平台默认值。 */
    keyboardPlacementUserSet: boolean;
    /** 通用诊断记录：默认关闭，状态随 settings.json 持久化。 */
    diagnosticsEnabled: boolean;
    /** 识别长度上限（最大生成 token 数），默认 512，可调至 1024。 */
    ocrMaxTokens: number;
}

/** 平台默认设置：移动端键盘贴屏幕底部，桌面端留在编辑器下方。 */
export function defaultSettings(mobile: boolean = isMobile): PluginSettings {
    return {
        manualCloseKeyboard: false,
        keyboardPlacement: mobile ? "bottom" : "below-editor",
        keyboardPlacementUserSet: false,
        diagnosticsEnabled: false,
        ocrMaxTokens: DEFAULT_OCR_MAX_TOKENS,
    };
}

export const DEFAULT_SETTINGS: PluginSettings = defaultSettings();

/** 归一化设置：旧版缺少新字段时自然回退默认值。 */
export function normalizeSettings(
    input: any,
    mobile: boolean = isMobile
): PluginSettings {
    const raw = input ?? {};
    const def = defaultSettings(mobile);
    const userSet = raw.keyboardPlacementUserSet === true;
    return {
        manualCloseKeyboard: raw.manualCloseKeyboard === true,
        keyboardPlacement: userSet
            ? raw.keyboardPlacement === "bottom"
                ? "bottom"
                : "below-editor"
            : def.keyboardPlacement,
        keyboardPlacementUserSet: userSet,
        diagnosticsEnabled: raw.diagnosticsEnabled === true,
        ocrMaxTokens: normalizeOcrMaxTokens(raw.ocrMaxTokens),
    };
}

let currentSettings: PluginSettings = DEFAULT_SETTINGS;
/** 最后一笔已成功写入 settings.json 的完整设置，也是最新失败的回滚基准。 */
let persistedSettings: PluginSettings = DEFAULT_SETTINGS;

export function setSettings(s: PluginSettings): void {
    currentSettings = s;
}

export function getSettings(): PluginSettings {
    return currentSettings;
}

const SETTINGS_FILE = "settings.json";

export async function loadSettings(plugin: Plugin): Promise<PluginSettings> {
    let data: any = null;
    try {
        data = await plugin.loadData(SETTINGS_FILE);
    } catch (e) {
        data = null;
    }
    const s = normalizeSettings(data);
    setSettings(s);
    persistedSettings = s;
    return s;
}

export interface SettingsSaveResult {
    ok: boolean;
    /** false=已有更新操作，本次异步结果不得再改界面或运行时。 */
    latest: boolean;
}

let settingsRevision = 0;
let settingsSaveQueue: Promise<void> = Promise.resolve();

/**
 * 新值立即进入内存，磁盘写入严格串行。只有最新操作失败才回滚；
 * 旧操作的迟到结果不能覆盖新选择，也不能重新启停诊断。
 */
export function saveSettings(
    plugin: Plugin,
    s: PluginSettings
): Promise<SettingsSaveResult> {
    const revision = ++settingsRevision;
    setSettings(s);
    const write = async (): Promise<SettingsSaveResult> => {
        try {
            await plugin.saveData(SETTINGS_FILE, s);
            persistedSettings = s;
            return { ok: true, latest: revision === settingsRevision };
        } catch (e) {
            const latest = revision === settingsRevision;
            if (latest) {
                setSettings(persistedSettings);
            }
            return { ok: false, latest };
        }
    };
    const result = settingsSaveQueue.then(write, write);
    settingsSaveQueue = result.then(() => undefined, () => undefined);
    return result;
}

/** 打开设置对话框；只有真正影响公式面板外观/行为的设置才需要重置会话。 */
export function openSettingsDialog(
    plugin: Plugin,
    onChanged?: SettingsChanged
): void {
    const i = (plugin.i18n || {}) as any;
    const s = getSettings();
    const t = (key: string, fallback: string) => i[key] || fallback;

    const dialog = new Dialog({
        title: t("settingsTitle", "Math Keyboard Settings"),
        content: `
<div class="math-keyboard-settings">
    ${isMobile ? "" : `<div class="b3-label">
        <div class="b3-label__text">${t("manualCloseKeyboard", "是否手动关闭虚拟键盘")}</div>
        <div class="b3-label__tip">${t("manualCloseKeyboardTip", "")}</div>
        <input type="checkbox" class="b3-switch fn__flex-center"${s.manualCloseKeyboard ? " checked" : ""} data-key="manualCloseKeyboard" aria-label="${t("manualCloseKeyboard", "是否手动关闭虚拟键盘")}"/>
    </div>
    <div class="b3-label">
        <div class="b3-label__text">${t("keyboardPlacement", "虚拟键盘挂载位置")}</div>
        <div class="b3-label__tip">${t("keyboardPlacementTip", "")}</div>
        <select class="b3-select" data-key="keyboardPlacement">
            <option value="below-editor"${s.keyboardPlacement === "below-editor" ? " selected" : ""}>${t("placementBelowEditor", "编辑器下方")}</option>
            <option value="bottom"${s.keyboardPlacement === "bottom" ? " selected" : ""}>${t("placementBottom", "底部")}</option>
        </select>
    </div>`}
    <details class="b3-label math-keyboard-settings__advanced">
        <summary>${t("ocrAdvancedSettings", "高级识别设置")}</summary>
        <div class="b3-label math-ocr-length">
            <div class="math-ocr-length-main">
                <span class="math-ocr-length-label">${t("ocrMaxTokens", "识别长度上限")}</span>
                <input class="mk-ocr-range" type="range" min="128" max="1024" step="16" data-key="ocrMaxTokens" aria-label="${t("ocrMaxTokens", "识别长度上限")}" value="${s.ocrMaxTokens}" />
                <span class="math-ocr-length-value" data-key-value="ocrMaxTokens">${s.ocrMaxTokens}</span>
            </div>
            <div class="math-ocr-length-tip">${t("ocrMaxTokensTip", "默认 512，长公式识别不完整时可向右调大；数值越大识别越慢。")}</div>
        </div>
    </details>
    <div class="b3-label">
        <div class="b3-label__text">${t("diagnosticsEnabled", "诊断记录")}</div>
        <div class="b3-label__tip">${t("diagnosticsEnabledTip", "默认关闭。需要排障时开启，状态会保存；关闭后停止采集并清空本次记录。")}</div>
        <input type="checkbox" class="b3-switch fn__flex-center"${s.diagnosticsEnabled ? " checked" : ""} data-key="diagnosticsEnabled" aria-label="${t("diagnosticsEnabled", "诊断记录")}"/>
    </div>
    <div data-mk-diagnostics-slot></div>
    <div class="b3-label__tip math-keyboard-settings__note">${t(isMobile ? "settingsMobileNote" : "settingsNote", "")}</div>
</div>`,
        width: "520px",
    });

    const el = dialog.element;
    const note = el.querySelector(".math-keyboard-settings__note") as HTMLElement | null;
    const defaultNote = note ? note.textContent || "" : "";
    const diagSlot = el.querySelector("[data-mk-diagnostics-slot]") as HTMLElement | null;

    const syncDiagnosticsPanel = () => {
        if (!diagSlot) {
            return;
        }
        if (getSettings().diagnosticsEnabled) {
            mountDiagnosticsPanel(diagSlot);
        } else {
            unmountDiagnosticsPanel();
        }
    };

    const showSaveResult = (ok: boolean) => {
        if (note) {
            note.textContent = ok
                ? defaultNote
                : t("settingsSaveError", "设置保存失败，请重试");
        }
    };

    const manualInput = el.querySelector(
        '[data-key="manualCloseKeyboard"]'
    ) as HTMLInputElement | null;
    const select = el.querySelector(
        '[data-key="keyboardPlacement"]'
    ) as HTMLSelectElement | null;
    const diagnosticsInput = el.querySelector(
        '[data-key="diagnosticsEnabled"]'
    ) as HTMLInputElement | null;
    const ocrMaxTokensInput = el.querySelector(
        '[data-key="ocrMaxTokens"]'
    ) as HTMLInputElement | null;
    const ocrMaxTokensValue = el.querySelector(
        '[data-key-value="ocrMaxTokens"]'
    ) as HTMLElement | null;
    const syncOcrRangeFill = (value: number) => {
        if (ocrMaxTokensInput) {
            const pct = ((value - 128) / (1024 - 128)) * 100;
            ocrMaxTokensInput.style.setProperty("--fill", pct.toFixed(1) + "%");
        }
        if (ocrMaxTokensValue) {
            ocrMaxTokensValue.textContent = String(value);
        }
    };
    const syncControls = () => {
        const current = getSettings();
        if (manualInput) {
            manualInput.checked = current.manualCloseKeyboard;
        }
        if (select) {
            select.value = current.keyboardPlacement;
        }
        if (diagnosticsInput) {
            diagnosticsInput.checked = current.diagnosticsEnabled;
        }
        if (ocrMaxTokensInput) {
            ocrMaxTokensInput.value = String(current.ocrMaxTokens);
            syncOcrRangeFill(current.ocrMaxTokens);
        }
    };

    const saveChange = async (
        key: SettingChangeKey,
        next: PluginSettings
    ): Promise<void> => {
        const pending = saveSettings(plugin, next);
        // 运行时立即响应；诊断面板必须在 installDiagnostics() 之后挂载。
        onChanged?.(key, next);
        if (key === "diagnosticsEnabled") {
            syncDiagnosticsPanel();
        }
        const result = await pending;
        if (!result.latest) {
            return;
        }
        showSaveResult(result.ok);
        if (!result.ok) {
            // saveSettings 已恢复最新操作之前的完整设置，运行时同步回该值。
            onChanged?.(key, getSettings());
        }
        syncControls();
        if (key === "diagnosticsEnabled") {
            syncDiagnosticsPanel();
        }
    };

    manualInput?.addEventListener("change", () => {
        void saveChange("manualCloseKeyboard", {
            ...getSettings(),
            manualCloseKeyboard: manualInput.checked,
        });
    });

    select?.addEventListener("change", () => {
        void saveChange("keyboardPlacement", {
            ...getSettings(),
            keyboardPlacement: select.value === "bottom" ? "bottom" : "below-editor",
            keyboardPlacementUserSet: true,
        });
    });

    ocrMaxTokensInput?.addEventListener("input", () => {
        const value = normalizeOcrMaxTokens(ocrMaxTokensInput.value);
        syncOcrRangeFill(value);
        setSettings({ ...getSettings(), ocrMaxTokens: value });
    });

    ocrMaxTokensInput?.addEventListener("change", () => {
        const value = normalizeOcrMaxTokens(ocrMaxTokensInput.value);
        void saveChange("ocrMaxTokens", {
            ...getSettings(),
            ocrMaxTokens: value,
        });
    });

    diagnosticsInput?.addEventListener("change", () => {
        void saveChange("diagnosticsEnabled", {
            ...getSettings(),
            diagnosticsEnabled: diagnosticsInput.checked,
        });
    });

    syncControls();
    syncDiagnosticsPanel();
}
