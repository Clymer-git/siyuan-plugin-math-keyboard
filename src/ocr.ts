import { showMessage } from "siyuan";
import type { Plugin } from "siyuan";
import {
    OcrCancelledError,
    OcrTimeoutError,
    cancelLocalOcr,
    disposeLocalOcr,
    prepareLocalOcr,
    recognizeLocalOcr,
    setOcrLocalizer,
} from "./ocr-local";
import { shouldAcceptOcrImage, isOcrImageWithinSize, normalizeOcrMaxTokens } from "./ocr-utils";
import { getSettings, saveSettings, setSettings } from "./settings";

export interface OcrPanelOptions {
    onRecognized?: (latex: string) => void;
    onClose: () => void;
    mobile?: boolean;
}

const activeCleanups = new Set<() => void>();

function fallbackCopy(value: string): void {
    const textarea = document.createElement("textarea");
    textarea.value = value;
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    document.execCommand("copy");
    textarea.remove();
}

export function mountOcrPanel(
    plugin: Plugin,
    container: HTMLElement,
    options: OcrPanelOptions
): () => void {
    const i = plugin.i18n as any;
    const t = (key: string, fallback: string) => i[key] || fallback;
    setOcrLocalizer(t);
    const dropTitle = options.mobile
        ? t("ocrMobileDropTitle", "点击上传公式截图")
        : t("ocrDropTitle", "拖入图片，或点击上传");
    container.innerHTML = `<div class="math-ocr">
    <div class="math-ocr-dropzone" data-mk-ocr-dropzone role="button" tabindex="0" aria-label="${dropTitle}">
        <svg class="math-ocr-upload-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m0 0L7 9m5-5 5 5M5 14v5h14v-5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <div class="math-ocr-upload-title">${dropTitle}</div>
        <button type="button" class="b3-button b3-button--outline" data-mk-ocr-pick>${t("ocrSelectImage", "选择图片")}</button>
        <div class="math-ocr-hint">${t(options.mobile ? "ocrMobileHint" : "ocrDesktopHint", "")}</div>
        <input type="file" accept="image/*" data-mk-ocr-file hidden />
        <img class="math-ocr-image" data-mk-ocr-image alt="" hidden />
    </div>
    <div class="math-ocr-status-row">
        <div class="math-ocr-status" data-mk-ocr-status aria-live="polite"></div>
        <button type="button" class="math-ocr-cancel b3-button b3-button--text" data-mk-ocr-cancel hidden>${t("ocrCancel", "取消识别")}</button>
    </div>
    <div class="math-ocr-length">
        <div class="math-ocr-length-main">
            <span class="math-ocr-length-label">${t("ocrMaxTokens", "识别长度上限")}</span>
            <input class="mk-ocr-range" type="range" min="128" max="1024" step="16" data-mk-ocr-length aria-label="${t("ocrMaxTokens", "识别长度上限")}" />
            <span class="math-ocr-length-value" data-mk-ocr-length-value></span>
        </div>
        <div class="math-ocr-length-tip">${t("ocrMaxTokensTip", "默认 512，长公式识别不完整时可向右调大；数值越大识别越慢。")}</div>
    </div>
    <div class="math-ocr-actions">
        <button type="button" class="b3-button b3-button--text" data-mk-ocr-copy disabled>${t("ocrCopy", "复制 LaTeX")}</button>
        <span class="fn__flex-1"></span>
        <button type="button" class="b3-button b3-button--cancel" data-mk-ocr-close>${t("ocrBackKeyboard", "返回公式键盘")}</button>
        <button type="button" class="b3-button b3-button--text" data-mk-ocr-clear disabled>${t("ocrClearCurrent", "清除当前公式")}</button>
    </div>
</div>`;

    const root = container;
    const dropzone = root.querySelector("[data-mk-ocr-dropzone]") as HTMLElement;
    const pickButton = root.querySelector("[data-mk-ocr-pick]") as HTMLButtonElement;
    const fileInput = root.querySelector("[data-mk-ocr-file]") as HTMLInputElement;
    const image = root.querySelector("[data-mk-ocr-image]") as HTMLImageElement;
    const status = root.querySelector("[data-mk-ocr-status]") as HTMLElement;
    const cancelButton = root.querySelector("[data-mk-ocr-cancel]") as HTMLButtonElement;
    const copyButton = root.querySelector("[data-mk-ocr-copy]") as HTMLButtonElement;
    const closeButton = root.querySelector("[data-mk-ocr-close]") as HTMLButtonElement;
    const clearButton = root.querySelector("[data-mk-ocr-clear]") as HTMLButtonElement;
    const lengthInput = root.querySelector("[data-mk-ocr-length]") as HTMLInputElement;
    const lengthValue = root.querySelector("[data-mk-ocr-length-value]") as HTMLElement;

    let resultLatex = "";
    let closed = false;
    let busy = false;
    let imageUrl = "";
    let requestSeq = 0;
    let lengthSaveTimer: ReturnType<typeof setTimeout> | null = null;

    const syncLengthSlider = () => {
        const current = getSettings().ocrMaxTokens;
        lengthInput.value = String(current);
        lengthValue.textContent = String(current);
        lengthInput.style.setProperty("--fill", (((current - 128) / (1024 - 128)) * 100).toFixed(1) + "%");
    };
    syncLengthSlider();

    const onLengthInput = () => {
        const value = normalizeOcrMaxTokens(lengthInput.value);
        lengthInput.value = String(value);
        lengthValue.textContent = String(value);
        lengthInput.style.setProperty("--fill", (((value - 128) / (1024 - 128)) * 100).toFixed(1) + "%");
        if (closed) {
            return;
        }
        // 立即更新内存设置，下一次识别即生效；停手后再合并落盘，避免拖动过程频繁写盘。
        setSettings({ ...getSettings(), ocrMaxTokens: value });
        if (lengthSaveTimer) {
            clearTimeout(lengthSaveTimer);
        }
        lengthSaveTimer = setTimeout(() => {
            lengthSaveTimer = null;
            if (closed) {
                return;
            }
            void saveSettings(plugin, { ...getSettings(), ocrMaxTokens: value }).then(result => {
                if (!result.ok && !closed) {
                    syncLengthSlider();
                }
            });
        }, 350);
    };
    lengthInput.addEventListener("input", onLengthInput);

    const clearImage = () => {
        if (imageUrl) {
            URL.revokeObjectURL(imageUrl);
            imageUrl = "";
        }
        image.removeAttribute("src");
        image.hidden = true;
    };

    const setBusy = (value: boolean) => {
        busy = value;
        pickButton.disabled = value;
        fileInput.disabled = value;
        lengthInput.disabled = value;
        cancelButton.hidden = !value;
        copyButton.disabled = value || !resultLatex;
        clearButton.disabled = value || !resultLatex;
        dropzone.classList.toggle("math-ocr-dropzone--busy", value);
    };

    const syncResult = () => {
        copyButton.disabled = busy || !resultLatex;
        clearButton.disabled = busy || !resultLatex;
    };

    const validationMessage = (file: {type: string; size: number}) => {
        if (!isOcrImageWithinSize(file.size)) {
            return t("ocrImageTooLarge", "图片超过 8MB 大小限制，请压缩后重试");
        }
        if (!shouldAcceptOcrImage(file)) {
            return t("ocrInvalidImage", "请选择有效的图片文件");
        }
        return "";
    };

    const dispose = () => {
        if (closed) {
            return;
        }
        closed = true;
        requestSeq++;
        if (lengthSaveTimer) {
            clearTimeout(lengthSaveTimer);
            lengthSaveTimer = null;
        }
        lengthInput.removeEventListener("input", onLengthInput);
        cancelLocalOcr();
        clearImage();
        resultLatex = "";
        document.removeEventListener("paste", onPaste, true);
        activeCleanups.delete(dispose);
    };
    const close = () => {
        dispose();
        options.onClose();
    };

    const recognize = async (blob: Blob) => {
        if (closed || busy) {
            return;
        }
        const invalid = validationMessage(blob);
        if (invalid) {
            status.textContent = invalid;
            return;
        }
        clearImage();
        resultLatex = "";
        syncResult();
        const requestId = ++requestSeq;
        imageUrl = URL.createObjectURL(blob);
        image.src = imageUrl;
        image.hidden = false;
        setBusy(true);
        try {
            status.textContent = t("ocrModelPreparing", "正在加载内置识别模型…");
            await prepareLocalOcr();
            if (closed || requestId !== requestSeq) {
                return;
            }
            status.textContent = t("ocrRecognizing", "正在识别…");
            const latex = await recognizeLocalOcr(blob, {
                timeoutMs: 45000,
                maxTokens: getSettings().ocrMaxTokens,
            });
            if (closed || requestId !== requestSeq) {
                return;
            }
            resultLatex = latex;
            options.onRecognized?.(latex);
            syncResult();
            status.textContent = t("ocrRecognized", "识别完成，图片数据已释放");
        } catch (error: any) {
            if (!closed && requestId === requestSeq) {
                if (error instanceof OcrTimeoutError || error?.name === "OcrTimeoutError") {
                    status.textContent = t("ocrTimeout", "识别超时，已停止本次任务");
                } else if (error instanceof OcrCancelledError || error?.name === "OcrCancelledError") {
                    status.textContent = t("ocrCancelled", "已取消识别");
                } else {
                    status.textContent = `${t("ocrFailed", "识别失败")}：${error?.message || String(error)}`;
                }
            }
        } finally {
            if (requestId === requestSeq) {
                clearImage();
                setBusy(false);
            }
        }
    };

    const selectFile = (file?: File) => {
        fileInput.value = "";
        if (!file || busy || closed) {
            return;
        }
        void recognize(file);
    };

    const onPaste = (event: ClipboardEvent) => {
        if (busy) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        const item = Array.from(event.clipboardData?.items || [])
            .find(entry => entry.kind === "file" && entry.type.startsWith("image/"));
        const file = item?.getAsFile() || Array.from(event.clipboardData?.files || [])
            .find(entry => entry.type.startsWith("image/"));
        if (file) {
            event.preventDefault();
            event.stopPropagation();
            selectFile(file);
        }
    };

    dropzone.addEventListener("click", event => {
        const target = event.target as Element;
        if (!target.closest("button, input")) {
            fileInput.click();
        }
    });
    dropzone.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            fileInput.click();
        }
    });
    pickButton.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => selectFile(fileInput.files?.[0]));
    closeButton.addEventListener("click", close);
    cancelButton.addEventListener("click", () => {
        if (!busy) {
            return;
        }
        requestSeq++;
        cancelLocalOcr();
        clearImage();
        setBusy(false);
        status.textContent = t("ocrCancelled", "已取消识别");
    });
    copyButton.addEventListener("click", async () => {
        const value = resultLatex;
        if (!value) {
            return;
        }
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(value);
            } else {
                fallbackCopy(value);
            }
            status.textContent = t("ocrCopied", "LaTeX 已复制");
        } catch {
            fallbackCopy(value);
            status.textContent = t("ocrCopied", "LaTeX 已复制");
        }
    });
    clearButton.addEventListener("click", () => {
        if (!resultLatex || busy) {
            return;
        }
        try {
            options.onRecognized?.("");
            resultLatex = "";
            syncResult();
            showMessage(t("ocrClearedCurrent", "已清除当前公式"));
            close();
        } catch (error: any) {
            status.textContent = error?.message || String(error);
        }
    });

    if (!options.mobile) {
        document.addEventListener("paste", onPaste, true);
        dropzone.addEventListener("dragover", event => {
            event.preventDefault();
            dropzone.classList.add("math-ocr-dropzone--active");
        });
        dropzone.addEventListener("dragleave", () => dropzone.classList.remove("math-ocr-dropzone--active"));
        dropzone.addEventListener("drop", event => {
            event.preventDefault();
            dropzone.classList.remove("math-ocr-dropzone--active");
            selectFile(event.dataTransfer?.files?.[0]);
        });
    }

    status.textContent = t("ocrModelPreparing", "正在加载内置识别模型…");
    void prepareLocalOcr().then(() => {
        if (!closed && !busy) {
            status.textContent = t("ocrModelReady", "内置识别模型已就绪");
        }
    }).catch((error: any) => {
        if (!closed && !busy) {
            status.textContent = error?.message || String(error);
        }
    });

    activeCleanups.add(dispose);
    dropzone.focus({preventScroll: true});
    return dispose;
}

export function disposeOcrDialogs() {
    disposeLocalOcr();
    for (const close of Array.from(activeCleanups)) {
        close();
    }
    activeCleanups.clear();
}
