export const MAX_OCR_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_OCR_IMAGE_LONG_EDGE = 2200;
export const DEFAULT_OCR_MAX_TOKENS = 512;

export function normalizeOcrMaxTokens(value: unknown): number {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return DEFAULT_OCR_MAX_TOKENS;
    return Math.min(1024, Math.max(128, Math.round(numeric / 16) * 16));
}

export function isSupportedOcrImageType(type: string): boolean {
    return typeof type === "string" && type.startsWith("image/");
}

export function isOcrImageWithinSize(bytes: number, limit = MAX_OCR_IMAGE_BYTES): boolean {
    return Number.isFinite(bytes) && bytes > 0 && bytes <= limit;
}

export function shouldAcceptOcrImage(file: {size: number; type: string}): boolean {
    return isSupportedOcrImageType(file.type) && isOcrImageWithinSize(file.size);
}

export function scaledImageDimensions(
    width: number,
    height: number,
    maxEdge = MAX_OCR_IMAGE_LONG_EDGE
): {width: number; height: number} {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return {width: 0, height: 0};
    }
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    return {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
    };
}
