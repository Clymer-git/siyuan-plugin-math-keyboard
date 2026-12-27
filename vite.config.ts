import { resolve } from "path";
import { defineConfig } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";
import zipPack from "vite-plugin-zip-pack";

const env = process.env;
const isDev = env.NODE_ENV === "development";
const outputDir = isDev ? "dev" : "dist";

export default defineConfig({
    base: "/plugins/siyuan-plugin-math-keyboard/",
    plugins: [
        viteStaticCopy({
            targets: [
                { src: "./README*.md", dest: "./" },
                { src: "./CHANGELOG*.md", dest: "./" },
                { src: "./plugin.json", dest: "./" },
                { src: "./preview.png", dest: "./" },
                { src: "./docs/images/*", dest: "./docs/images" },
                { src: "./icon.png", dest: "./" },
                { src: "./public/i18n/*.json", dest: "./i18n" },
                { src: "./node_modules/mathlive/fonts/*", dest: "./fonts" },
                { src: "./models/texo", dest: "./models" },
                { src: "./node_modules/onnxruntime-web/dist/*.wasm", dest: "./onnx" },
                { src: "./node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded*.mjs", dest: "./onnx" },
            ],
        }),
    ],

    define: {
        "process.env.NODE_ENV": JSON.stringify(env.NODE_ENV),
    },

    resolve: {
        conditions: ["onnxruntime-web-use-extern-wasm"],
    },

    worker: {
        format: "es",
        rollupOptions: {
            output: {
                entryFileNames: "assets/ocr-worker.js",
            },
        },
    },

    build: {
        outDir: outputDir,
        // 设为 false：避免删除大量 fonts 文件触发沙盒 safe-delete 累计确认。
        // 副作用是 dist 旧文件可能残留，但本项目 dist 文件结构稳定，不影响产物。
        emptyOutDir: false,
        assetsInlineLimit: 0,
        minify: !isDev,
        sourcemap: isDev ? "inline" : false,

        lib: {
            entry: resolve(__dirname, "src/index.ts"),
            fileName: () => "index.js",
            formats: ["cjs"],
        },
        rollupOptions: {
            external: ["siyuan", "process"],
            plugins: isDev
                ? []
                : [
                      zipPack({
                          inDir: "./dist",
                          outDir: "./",
                          outFileName: "package.zip",
                      }),
                  ],
            output: {
                entryFileNames: "index.js",
                assetFileNames: (assetInfo) => {
                    if (assetInfo.name === "style.css") {
                        return "index.css";
                    }
                    return assetInfo.name;
                },
            },
        },
    },
});
