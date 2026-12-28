import OcrWorker from "./ocr-worker?worker";
import { normalizeOcrMaxTokens } from "./ocr-utils";

let worker: Worker | null = null;
let readyPromise: Promise<void> | null = null;
let resolveReady: (() => void) | null = null;
let rejectReady: ((error: Error) => void) | null = null;
let initTimer: number | null = null;
let requestSeq = 0;
let loc: (key: string, fallback: string) => string = (_key, fallback) => fallback;

type PendingRequest = {
    resolve: (latex: string) => void;
    reject: (error: Error) => void;
    timer: number;
};
const pending = new Map<number, PendingRequest>();

export class OcrCancelledError extends Error {
    constructor() {
        super("OCR_CANCELLED");
        this.name = "OcrCancelledError";
    }
}

export class OcrTimeoutError extends Error {
    constructor() {
        super("OCR_TIMEOUT");
        this.name = "OcrTimeoutError";
    }
}

export function setOcrLocalizer(fn: (key: string, fallback: string) => string) {
    loc = fn;
}

function stopWorker() {
    if (initTimer !== null) {
        window.clearTimeout(initTimer);
        initTimer = null;
    }
    for (const request of pending.values()) {
        window.clearTimeout(request.timer);
    }
    pending.clear();
    worker?.terminate();
    worker = null;
    readyPromise = null;
    resolveReady = null;
    rejectReady = null;
}

function fail(error: Error) {
    const readyReject = rejectReady;
    rejectReady = null;
    readyReject?.(error);
    const requests = Array.from(pending.values());
    pending.clear();
    for (const request of requests) {
        window.clearTimeout(request.timer);
        request.reject(error);
    }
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
        resolveReady = () => {
            if (initTimer !== null) {
                window.clearTimeout(initTimer);
                initTimer = null;
            }
            resolve();
        };
        rejectReady = reject;
    });
    initTimer = window.setTimeout(() => fail(new OcrTimeoutError()), 60000);
    const currentWorker = worker;
    currentWorker.onmessage = event => {
        if (currentWorker !== worker) return;
        const data = event.data;
        if (data.type === "ready") {
            resolveReady?.();
            return;
        }
        if (data.type === "result") {
            const request = pending.get(data.id);
            if (request) {
                pending.delete(data.id);
                window.clearTimeout(request.timer);
                request.resolve(data.latex);
            }
            return;
        }
        if (data.type === "error") {
            const request = pending.get(data.id);
            if (request) {
                pending.delete(data.id);
                window.clearTimeout(request.timer);
                request.reject(new Error(data.error || loc("ocrLocalFailed", "本地公式识别失败")));
            } else {
                fail(new Error(data.error || loc("ocrLocalFailed", "本地公式识别失败")));
            }
        }
    };
    currentWorker.onerror = event => {
        fail(new Error(event.message || loc("ocrWorkerFailed", "本地识别 Worker 启动失败")));
    };
    currentWorker.postMessage({
        type: "init",
        messages: {
            ocrImagePixels: loc("ocrImagePixels", "无法读取图片像素"),
            ocrLocalFailed: loc("ocrLocalFailed", "本地公式识别失败"),
            ocrNoFormula: loc("ocrNoFormula", "没有识别到有效公式"),
        },
    });
    return readyPromise;
}

export async function recognizeLocalOcr(
    blob: Blob,
    options: {timeoutMs?: number; maxTokens?: number} = {}
): Promise<string> {
    await prepareLocalOcr();
    if (!worker) {
        throw new Error(loc("ocrNotReady", "本地识别模型未就绪"));
    }
    const id = ++requestSeq;
    const timeoutMs = options.timeoutMs ?? 45000;
    const currentWorker = worker;
    const result = new Promise<string>((resolve, reject) => {
        const timer = window.setTimeout(() => fail(new OcrTimeoutError()), timeoutMs);
        pending.set(id, {resolve, reject, timer});
    });
    currentWorker.postMessage({
        type: "recognize",
        id,
        blob,
        maxTokens: normalizeOcrMaxTokens(options.maxTokens),
    });
    return result;
}

export function cancelLocalOcr() {
    fail(new OcrCancelledError());
}

export function disposeLocalOcr() {
    fail(new OcrCancelledError());
}
