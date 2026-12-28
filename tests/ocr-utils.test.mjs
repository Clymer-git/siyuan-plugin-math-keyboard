import test from "node:test";
import assert from "node:assert/strict";
import {
    MAX_OCR_IMAGE_BYTES,
    isOcrImageWithinSize,
    normalizeOcrMaxTokens,
    scaledImageDimensions,
    shouldAcceptOcrImage,
} from "../src/ocr-utils.ts";

test("图片类型与大小边界", () => {
    assert.equal(shouldAcceptOcrImage({type: "image/png", size: MAX_OCR_IMAGE_BYTES}), true);
    assert.equal(isOcrImageWithinSize(MAX_OCR_IMAGE_BYTES + 1), false);
    assert.equal(isOcrImageWithinSize(0), false);
    assert.equal(isOcrImageWithinSize(Number.NaN), false);
    assert.equal(shouldAcceptOcrImage({type: "text/plain", size: 100}), false);
});

test("长边缩放保持比例且不放大小图", () => {
    assert.deepEqual(scaledImageDimensions(4400, 2200), {width: 2200, height: 1100});
    assert.deepEqual(scaledImageDimensions(1100, 4400), {width: 550, height: 2200});
    assert.deepEqual(scaledImageDimensions(800, 600), {width: 800, height: 600});
    assert.deepEqual(scaledImageDimensions(0, 600), {width: 0, height: 0});
});

test("最大生成 token 限制在 128–1024 并按 16 对齐", () => {
    assert.equal(normalizeOcrMaxTokens(undefined), 512);
    assert.equal(normalizeOcrMaxTokens("abc"), 512);
    assert.equal(normalizeOcrMaxTokens(1), 128);
    assert.equal(normalizeOcrMaxTokens(5000), 1024);
    assert.equal(normalizeOcrMaxTokens(250), 256);
});
