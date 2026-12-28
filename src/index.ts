import { Plugin, showMessage } from "siyuan";
import "./index.scss";
import {
    initMathLive,
    openMathKeyboard,
    disposeMathKeyboard,
    uninstallMathLive,
} from "./mathlive";
import {
    initMobileMathKeyboard,
    openMobileMathKeyboard,
    disposeMobileMathKeyboard,
} from "./mobile";
import { isMobile } from "./utils";
import {
    getSettings,
    loadSettings,
    openSettingsDialog,
} from "./settings";
import type { PluginSettings } from "./settings";
import { installDiagnostics, uninstallDiagnostics } from "./diag";
import { disposeOcrDialogs, mountOcrPanel } from "./ocr";
import { hasStaleFormulaComponent } from "./component-check";

/**
 * 顶栏 ∑ 使用固定 SVG 轮廓，不依赖设备字体。
 * 坐标已按 24×24 viewBox 居中并横向拉宽，运行时不再做字体测量。
 */
const SIGMA_ICON = `<svg><symbol id="iconMathKeyboard" viewBox="0 0 24 24"><path d="M 22.2 15.85 L 20.05 21.8 L 1.8 21.8 L 1.8 20.81 L 11.69 12.4 L 2 3.28 L 2 2.2 L 19.97 2.2 L 20.59 6.83 L 19.45 6.83 Q 18.3 5.24 17.51 4.46 Q 16.72 3.68 16.1 3.48 Q 15.64 3.32 14.87 3.25 Q 14.1 3.18 13.02 3.18 L 7.9 3.18 L 15.56 10.31 L 15.56 10.65 L 6.11 18.66 L 16.89 18.66 Q 17.69 18.66 18.36 18.39 Q 19.02 18.1 19.5 17.67 Q 19.98 17.26 20.41 16.72 Q 20.82 16.19 21.12 15.61 Z" fill="currentColor"/></symbol></svg>`;

export default class MathKeyboardPlugin extends Plugin {
    private unloaded = false;
    /** 已应用到运行时的完整设置；保存回滚也按同一份差异重新协调。 */
    private appliedSettings: PluginSettings | null = null;

    async onload() {
        this.unloaded = false;
        const i = this.i18n;
        // 只读自检：覆盖安装后若页面上仍是旧版公式组件，明确提示需重启。
        if (hasStaleFormulaComponent()) {
            try {
                showMessage(
                    (i as any).updateRestartTip ||
                        "检测到旧版公式组件仍在运行，重启思源后新版才会完全生效。",
                    8000
                );
            } catch (e) {
                // 提示失败不得影响插件加载。
            }
        }
        // 先加载设置，再启动任何面板监视器，避免首轮注入误用平台默认值。
        const settings = await loadSettings(this);
        if (this.unloaded) {
            return;
        }
        this.appliedSettings = { ...settings };
        // 诊断必须先于 IME guard 安装；默认关闭时不注册任何诊断监听或轮询。
        if (settings.diagnosticsEnabled) {
            installDiagnostics(getSettings);
        }
        const tabLabels = [
            i.tabNumeric,
            i.tabSymbols,
            i.tabAlphabetic,
            i.tabGreek,
            i.tabStructures,
        ];
        if (isMobile) {
            initMobileMathKeyboard(
                {
                    tabs: tabLabels,
                    math: i.mathKeyboardMode || "Math keyboard",
                    system: i.systemKeyboardMode || "System keyboard",
                    ocr: i.ocrTitle || "Formula OCR",
                    preview: i.mobileInputPreview || "渲染预览",
                    source: i.mobileInputSource || "源码视图",
                    clipboard: i.pasteFromClipboard || "Paste from clipboard",
                    menu: i.mathMenu || "Math menu",
                },
                (container, onRecognized, onClose) =>
                    mountOcrPanel(this, container, { onRecognized, onClose, mobile: true })
            );
            this.eventBus.on("open-noneditableblock", openMobileMathKeyboard);
        } else {
            initMathLive(
                tabLabels,
                (container, onRecognized, onClose) =>
                    mountOcrPanel(this, container, { onRecognized, onClose }),
                {
                    undo: i.ocrUndo || "Undo",
                    redo: i.ocrRedo || "Redo",
                    paste: i.ocrPaste || "Paste from Clipboard",
                    ocr: i.ocrEntryLabel || "Formula OCR",
                }
            );
            this.eventBus.on("open-noneditableblock", openMathKeyboard);
        }
    }

    onLayoutReady() {
        this.addIcons(SIGMA_ICON);
        this.addTopBar({
            icon: "iconMathKeyboard",
            title: (this.i18n as any).settingsTitle || "Math Keyboard Settings",
            position: "right",
            callback: () => this.openSetting(),
        });
    }

    onunload() {
        this.unloaded = true;
        this.eventBus.off(
            "open-noneditableblock",
            isMobile ? openMobileMathKeyboard : openMathKeyboard
        );
        // 先结束会话并完成最终回写，再停止诊断采集。
        if (isMobile) {
            disposeMobileMathKeyboard();
        } else {
            uninstallMathLive();
        }
        disposeOcrDialogs();
        uninstallDiagnostics();
    }

    openSetting() {
        openSettingsDialog(this, (_key, settings) => {
            // 卸载前尚未完成的保存不能在回调里重新安装诊断或重置会话。
            if (this.unloaded) {
                return;
            }
            const previous = this.appliedSettings;
            this.appliedSettings = { ...settings };
            if (!previous || previous.diagnosticsEnabled !== settings.diagnosticsEnabled) {
                if (settings.diagnosticsEnabled) {
                    installDiagnostics(getSettings);
                } else {
                    uninstallDiagnostics();
                }
            }
            // 按完整设置的差异协调；跨字段连续失败时也能完整回滚运行时。
            if (previous && (
                previous.manualCloseKeyboard !== settings.manualCloseKeyboard ||
                previous.keyboardPlacement !== settings.keyboardPlacement
            )) {
                this.disposeKeyboard();
            }
        });
    }

    private disposeKeyboard() {
        if (isMobile) {
            disposeMobileMathKeyboard();
        } else {
            disposeMathKeyboard();
        }
    }
}
