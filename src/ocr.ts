import { getActiveEditor, getAllEditor, showMessage } from "siyuan";
import type { Plugin } from "siyuan";
import { disposeLocalOcr, prepareLocalOcr, recognizeLocalOcr, setOcrLocalizer } from "./ocr-local";

export interface OcrPanelOptions {
    onRecognized?: (latex: string) => void;
    onInsert?: (latex: string) => void | Promise<void>;
    onClose: () => void;
    mobile?: boolean;
}

const activeCleanups = new Set<() => void>();
let ocrT: (key: string, fallback: string) => string = (_key, fallback) => fallback;

async function kernelPost(path: string, payload: Record<string, unknown>): Promise<any> {
    const token = String(window.siyuan?.config?.api?.token || "");
    const response = await fetch(path, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            ...(token ? {Authorization: `Token ${token}`} : {}),
        },
        body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => ({code: -1, msg: `HTTP ${response.status}`}));
    if (!response.ok || result.code !== 0) {
        throw new Error(result.msg || `HTTP ${response.status}`);
    }
    return result.data;
}

async function insertFormulaBlock(latex: string, preferredEditor?: any): Promise<void> {
    const editor = preferredEditor?.protyle?.wysiwyg?.element?.isConnected
        ? preferredEditor
        : getActiveEditor() || getAllEditor()[0];
    if (!editor) {
        throw new Error(ocrT("ocrNoDocument", "请先打开一个思源文档"));
    }
    const rootId = String(editor.protyle?.block?.rootID || "");
    const blockId = String(editor.protyle?.block?.id || "");
    if (!rootId) {
        throw new Error(ocrT("ocrNoCurrentDoc", "无法确定当前文档"));
    }
    const payload: Record<string, unknown> = {
        dataType: "markdown",
        data: `$$\n${latex}\n$$`,
    };
    if (blockId && blockId !== rootId) {
        payload.previousID = blockId;
    } else {
        payload.parentID = rootId;
    }
    await kernelPost("/api/block/insertBlock", payload);
}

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
    ocrT = t;
    setOcrLocalizer(t);
    const preferredEditor = getActiveEditor() || getAllEditor()[0];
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
    <div class="math-ocr-status" data-mk-ocr-status aria-live="polite"></div>
    <div class="math-ocr-actions">
        <button type="button" class="b3-button b3-button--outline" data-mk-ocr-copy disabled>${t("ocrCopy", "复制 LaTeX")}</button>
        <span class="fn__flex-1"></span>
        <button type="button" class="b3-button b3-button--cancel" data-mk-ocr-close>${t("ocrBackKeyboard", "返回公式键盘")}</button>
        <button type="button" class="b3-button b3-button--text" data-mk-ocr-insert disabled>${t(options.onInsert ? "ocrClearCurrent" : "ocrInsert", options.onInsert ? "清除当前公式" : "插入公式块")}</button>
    </div>
</div>`;

    const root = container;
    const dropzone = root.querySelector("[data-mk-ocr-dropzone]") as HTMLElement;
    const pickButton = root.querySelector("[data-mk-ocr-pick]") as HTMLButtonElement;
    const fileInput = root.querySelector("[data-mk-ocr-file]") as HTMLInputElement;
    const image = root.querySelector("[data-mk-ocr-image]") as HTMLImageElement;
    const status = root.querySelector("[data-mk-ocr-status]") as HTMLElement;
    const copyButton = root.querySelector("[data-mk-ocr-copy]") as HTMLButtonElement;
    const closeButton = root.querySelector("[data-mk-ocr-close]") as HTMLButtonElement;
    const insertButton = root.querySelector("[data-mk-ocr-insert]") as HTMLButtonElement;

    let resultLatex = "";
    let closed = false;
    let busy = false;
    let imageUrl = "";
    let requestSeq = 0;
    let modelReady: Promise<void>;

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
        copyButton.disabled = value || !resultLatex;
        insertButton.disabled = value || !resultLatex;
        dropzone.classList.toggle("math-ocr-dropzone--busy", value);
    };

    const syncResult = () => {
        copyButton.disabled = busy || !resultLatex;
        insertButton.disabled = busy || !resultLatex;
    };

    const dispose = () => {
        if (closed) {
            return;
        }
        closed = true;
        requestSeq++;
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
        if (closed || !blob.type.startsWith("image/")) {
            return;
        }
        clearImage();
        const requestId = ++requestSeq;
        imageUrl = URL.createObjectURL(blob);
        image.src = imageUrl;
        image.hidden = false;
        status.textContent = t("ocrRecognizing", "正在识别…");
        setBusy(true);
        try {
            status.textContent = t("ocrModelPreparing", "正在加载内置识别模型…");
            await modelReady;
            if (closed || requestId !== requestSeq) {
                return;
            }
            status.textContent = t("ocrRecognizing", "正在识别…");
            const latex = await recognizeLocalOcr(blob);
            if (closed || requestId !== requestSeq) {
                return;
            }
            resultLatex = latex;
            options.onRecognized?.(latex);
            syncResult();
            status.textContent = t("ocrRecognized", "识别完成");
        } catch (error: any) {
            if (!closed && requestId === requestSeq && error?.name !== "AbortError") {
                status.textContent = `${t("ocrFailed", "识别失败")}：${error?.message || String(error)}`;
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
        if (file && !busy) {
            void recognize(file);
        }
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
    insertButton.addEventListener("click", async () => {
        const value = resultLatex;
        try {
            if (options.onInsert) {
                options.onRecognized?.("");
                resultLatex = "";
                await options.onInsert("");
                showMessage(t("ocrClearedCurrent", "已清除当前公式"));
            } else {
                if (!value) {
                    return;
                }
                await insertFormulaBlock(value, preferredEditor);
                showMessage(t("ocrInserted", "公式块已插入"));
            }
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
    modelReady = prepareLocalOcr().then(() => {
        if (!closed) {
            status.textContent = t("ocrModelReady", "内置识别模型已就绪");
        }
    }).catch((error: any) => {
        if (!closed) {
            status.textContent = error?.message || String(error);
        }
        throw error;
    });
    void modelReady.catch(() => undefined);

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
