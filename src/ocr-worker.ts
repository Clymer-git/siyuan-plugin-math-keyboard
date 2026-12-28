import {
    PreTrainedTokenizer,
    Tensor,
    VisionEncoderDecoderModel,
    cat,
    env,
} from "@huggingface/transformers";
import { preprocessOcrImage } from "./ocr-image";

const MODEL_ID = "texo";
const PLUGIN_ROOT = String((self as any).location?.pathname || "/plugins/siyuan-plugin-math-keyboard/assets/ocr-worker.js")
    .replace(/\/assets\/[^/]*$/, "")
    .replace(/\/$/, "");

env.allowLocalModels = true;
env.allowRemoteModels = false;
env.localModelPath = `${PLUGIN_ROOT}/models/`;
env.backends.onnx.wasm.wasmPaths = `${PLUGIN_ROOT}/onnx/`;
env.backends.onnx.wasm.numThreads = 1;
env.backends.onnx.wasm.proxy = false;

let model: VisionEncoderDecoderModel;
let tokenizer: PreTrainedTokenizer;
let queue: Promise<void> = Promise.resolve();
let messages: Record<string, string> = {};

function localError(error: any): string {
    const code = String(error?.message || "");
    if (code === "OCR_IMAGE_PIXELS") {
        return messages.ocrImagePixels || "无法读取图片像素";
    }
    if (code === "OCR_NO_FORMULA") {
        return messages.ocrNoFormula || "没有识别到有效公式";
    }
    return code || messages.ocrLocalFailed || "本地公式识别失败";
}

async function initialize() {
    if (model && tokenizer) {
        return;
    }
    const loaded = await VisionEncoderDecoderModel.from_pretrained(MODEL_ID, {dtype: "fp32"});
    const loadedTokenizer = await PreTrainedTokenizer.from_pretrained(MODEL_ID);
    model = loaded;
    tokenizer = loadedTokenizer;
}

async function recognize(blob: Blob, maxTokens: number): Promise<string> {
    const array = await preprocessOcrImage(blob);
    const tensor = new Tensor("float32", array, [1, 1, 384, 384]);
    const pixelValues = cat([tensor, tensor, tensor], 1);
    const outputs = await model.generate({
        inputs: pixelValues,
        max_new_tokens: maxTokens,
    } as Parameters<typeof model.generate>[0]);
    const latex = tokenizer.batch_decode(outputs as Tensor, {skip_special_tokens: true})[0]?.trim() || "";
    if (!latex) {
        throw new Error("OCR_NO_FORMULA");
    }
    return latex;
}

async function handle(data: {type: string; id?: number; blob?: Blob; maxTokens?: number; messages?: Record<string, string>}) {
    if (data.type === "init") {
        if (data.messages) {
            messages = data.messages;
        }
        await initialize();
        self.postMessage({type: "ready"});
        return;
    }
    if (data.type === "recognize" && data.blob) {
        try {
            const latex = await recognize(data.blob, data.maxTokens || 512);
            self.postMessage({type: "result", id: data.id, latex});
        } catch (error: any) {
            self.postMessage({type: "error", id: data.id, error: localError(error)});
        }
    }
}

self.onmessage = (event: MessageEvent) => {
    const data = event.data;
    queue = queue.then(() => handle(data)).catch((error: any) => {
        self.postMessage({
            type: "error",
            id: data.id,
            error: localError(error),
        });
    });
};
