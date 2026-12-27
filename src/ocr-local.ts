import OcrWorker from "./ocr-worker?worker";

let worker: Worker | null = null;
let readyPromise: Promise<void> | null = null;
let resolveReady: (() => void) | null = null;
let rejectReady: ((error: Error) => void) | null = null;
let requestSeq = 0;
const pending = new Map<number, {resolve: (latex: string) => void; reject: (error: Error) => void}>();
let loc: (key: string, fallback: string) => string = (_key, fallback) => fallback;

export function setOcrLocalizer(fn: (key: string, fallback: string) => string) {
    loc = fn;
}

function ocrMessages() {
    return {
        ocrImagePixels: loc("ocrImagePixels", "无法读取图片像素"),
        ocrLocalFailed: loc("ocrLocalFailed", "本地公式识别失败"),
    };
}

function stopWorker() {
    worker?.terminate();
    worker = null;
    readyPromise = null;
    resolveReady = null;
    rejectReady = null;
}

function fail(error: Error) {
    rejectReady?.(error);
    for (const request of pending.values()) {
        request.reject(error);
    }
    pending.clear();
    stopWorker();
}

export function prepareLocalOcr(): Promise<void> {
    if (readyPromise) {
        return readyPromise;
    }
    if (typeof Worker === "undefined" || typeof WebAssembly === "undefined" ||
        typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
        return Promise.reject(new Error(loc("ocrUnsupported", "当前 WebView 不支持本地公式识别所需的 Worker、WASM 或图片处理能力")));
    }
    worker = new OcrWorker();
    readyPromise = new Promise<void>((resolve, reject) => {
        resolveReady = resolve;
        rejectReady = reject;
    });
    worker.onmessage = event => {
        const data = event.data;
        if (data.type === "ready") {
            resolveReady?.();
            return;
        }
        if (data.type === "result") {
            const request = pending.get(data.id);
            pending.delete(data.id);
            request?.resolve(data.latex);
            return;
        }
        if (data.type === "error") {
            const error = new Error(data.error || loc("ocrLocalFailed", "本地公式识别失败"));
            const request = pending.get(data.id);
            if (request) {
                pending.delete(data.id);
                request.reject(error);
            } else {
                fail(error);
            }
        }
    };
    worker.onerror = event => {
        fail(new Error(event.message || loc("ocrWorkerFailed", "本地识别 Worker 启动失败")));
    };
    worker.postMessage({type: "init", messages: ocrMessages()});
    return readyPromise;
}

export async function recognizeLocalOcr(blob: Blob): Promise<string> {
    await prepareLocalOcr();
    if (!worker) {
        throw new Error(loc("ocrNotReady", "本地识别模型未就绪"));
    }
    const id = ++requestSeq;
    const result = new Promise<string>((resolve, reject) => {
        pending.set(id, {resolve, reject});
    });
    worker.postMessage({type: "recognize", id, blob});
    return result;
}

export function disposeLocalOcr() {
    fail(new Error(loc("ocrClosed", "公式识别已关闭")));
}
