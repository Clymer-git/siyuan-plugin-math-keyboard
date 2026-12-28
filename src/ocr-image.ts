import { Image, readCanvas } from "image-js";
import { scaledImageDimensions } from "./ocr-utils";

const MEAN = 0.7931;
const STD = 0.1738;
const SIZE = 384;

function reverseColor(image: Image): Image {
    const histogram = image.histogram();
    const threshold = 200;
    const dark = histogram.slice(0, threshold).reduce((sum, value) => sum + value, 0);
    const light = histogram.slice(threshold).reduce((sum, value) => sum + value, 0);
    return dark >= light ? image.invert() : image;
}

function cropMargin(image: Image): Image {
    const data = image.getRawImage().data;
    let max = -Infinity;
    let min = Infinity;
    for (const value of data) {
        max = Math.max(max, value);
        min = Math.min(min, value);
    }
    if (max === min) {
        return image;
    }
    let minX = image.width;
    let minY = image.height;
    let maxX = 0;
    let maxY = 0;
    for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) {
            const value = data[y * image.width + x];
            const normalized = (value - min) / (max - min) * 255;
            if (normalized < 200) {
                minX = Math.min(minX, x);
                minY = Math.min(minY, y);
                maxX = Math.max(maxX, x);
                maxY = Math.max(maxY, y);
            }
        }
    }
    if (maxX < minX || maxY < minY) {
        return image;
    }
    return image.crop({
        origin: {row: minY, column: minX},
        width: maxX - minX + 1,
        height: maxY - minY + 1,
    });
}

function resize(image: Image): Image {
    const scale = SIZE / Math.min(image.height, image.width);
    let width = Math.round(image.width * scale);
    let height = Math.round(image.height * scale);
    if (width > SIZE || height > SIZE) {
        const ratio = Math.min(SIZE / width, SIZE / height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
    }
    const resized = image.resize({width, height});
    const resizedData = resized.getRawImage().data;
    const output = new Image(SIZE, SIZE, {colorModel: "RGB"});
    output.fill(0);
    const outputData = output.getRawImage().data;
    const offsetX = Math.floor((SIZE - width) / 2);
    const offsetY = Math.floor((SIZE - height) / 2);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            for (let channel = 0; channel < resized.components; channel++) {
                const source = (y * width + x) * resized.components + Math.min(channel, resized.components - 1);
                const target = ((y + offsetY) * SIZE + x + offsetX) * output.components + channel;
                outputData[target] = resizedData[source];
            }
        }
    }
    return output;
}

export async function preprocessOcrImage(blob: Blob): Promise<Float32Array> {
    const bitmap = await createImageBitmap(blob, {imageOrientation: "from-image"});
    try {
        const size = scaledImageDimensions(bitmap.width, bitmap.height);
        const canvas = new OffscreenCanvas(size.width, size.height);
        const context = canvas.getContext("2d");
        if (!context || !size.width || !size.height) {
            throw new Error("OCR_IMAGE_PIXELS");
        }
        context.fillStyle = "white";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(bitmap, 0, 0, size.width, size.height);
        let image = readCanvas(canvas as unknown as HTMLCanvasElement).grey();
        image = cropMargin(reverseColor(image));
        image = resize(image).grey();
        const data = image.getRawImage().data;
        const normalized = new Float32Array(data.length);
        for (let i = 0; i < data.length; i++) {
            normalized[i] = (data[i] / 255 - MEAN) / STD;
        }
        return normalized;
    } finally {
        bitmap.close();
    }
}
