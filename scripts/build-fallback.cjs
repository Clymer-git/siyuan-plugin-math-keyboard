/**
 * 构建回退脚本（vite 在当前沙盒环境不可用时的替代方案）
 *
 * ── 什么时候需要它 ──────────────────────────────────────────────
 * 正常情况请用 `npm run build`（走 vite）。
 * 但在受限环境（如 WorkBuddy 沙盒）里，`vite.build()` 会在 rollup 阶段被强杀：
 * 进程直接消失，连 `process.on('exit')` / `beforeExit` 都不触发，日志停在
 * `calling build`。此时用本脚本，它只依赖 esbuild + sass 的 JS API，两者都正常。
 *
 * ── 产物与 vite 的对应关系 ──────────────────────────────────────
 *   dist/index.js    ← esbuild bundle（cjs / minify / external: siyuan, process）
 *   dist/index.css   ← sass 编译 src/index.scss（compressed）
 *   dist/README*.md  ← 根目录 README*.md
 *   dist/{plugin.json, preview.png, icon.png}
 *   dist/i18n/*.json ← public/i18n
 *   dist/fonts/*     ← node_modules/mathlive/fonts
 *
 * ── 导出形态 ────────────────────────────────────────────────────
 * esbuild 的 cjs 输出是 `module.exports = __toCommonJS({ default: 类 })`，
 * 而 rollup 是 `module.exports = 类`。
 *
 * 思源 `app/src/plugin/loader.ts:58` 写的是：
 *   const pluginClass = (moduleObj.exports || exportsObj).default || moduleObj.exports;
 * 也就是说两种形态它都认。但为了让产物形态与历史版本保持一致、避免踩边角，
 * 这里用 footer 压平回「module.exports 直接是插件类」。
 *
 * ── 用法 ────────────────────────────────────────────────────────
 *   node scripts/build-fallback.cjs
 *   （打包 zip 见 scripts/pack-zip.cjs）
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");

/** 把 .scss 的 import 变成空模块（样式由 sass 单独编译成 index.css） */
const scssStub = {
    name: "scss-stub",
    setup(build) {
        build.onResolve({ filter: /\.s[ac]ss$/ }, (args) => ({
            path: args.path,
            namespace: "scss-stub",
        }));
        build.onLoad({ filter: /.*/, namespace: "scss-stub" }, () => ({
            contents: "export default {}",
            loader: "js",
        }));
    },
};

function copyDir(src, dst) {
    fs.mkdirSync(dst, { recursive: true });
    let n = 0;
    for (const name of fs.readdirSync(src)) {
        const s = path.join(src, name);
        const d = path.join(dst, name);
        if (fs.statSync(s).isDirectory()) {
            n += copyDir(s, d);
        } else {
            fs.copyFileSync(s, d);
            n++;
        }
    }
    return n;
}

function copyGlob(dir, pattern, dst) {
    const re = new RegExp("^" + pattern.replace(/\./g, "\\.").replace(/\*/g, ".*") + "$");
    const names = fs.readdirSync(dir).filter((n) => re.test(n));
    fs.mkdirSync(dst, { recursive: true });
    for (const name of names) fs.copyFileSync(path.join(dir, name), path.join(dst, name));
    return names.length;
}

(async () => {
    process.chdir(ROOT);
    fs.mkdirSync(DIST, { recursive: true });

    // ---- 1. SCSS → dist/index.css ----
    const sass = require(path.join(ROOT, "node_modules/sass"));
    const css = sass.compile(path.join(ROOT, "src/index.scss"), {
        style: "compressed",
        loadPaths: [ROOT],
        silenceDeprecations: ["import", "global-builtin", "slash-div"],
    });
    fs.writeFileSync(path.join(DIST, "index.css"), css.css, "utf8");
    console.log("index.css  " + Buffer.byteLength(css.css, "utf8") + " bytes");

    // ---- 2. TS → dist/index.js ----
    const esbuild = require(path.join(ROOT, "node_modules/esbuild"));
    const r = await esbuild.build({
        entryPoints: [path.join(ROOT, "src/index.ts")],
        bundle: true,
        format: "cjs",
        platform: "browser",
        target: "es2020",
        outfile: path.join(DIST, "index.js"),
        external: ["siyuan", "process"],
        minify: true,
        charset: "utf8",
        define: { "process.env.NODE_ENV": JSON.stringify("production") },
        plugins: [scssStub],
        footer: {
            js:
                "var __mk_def = module.exports && module.exports.default;" +
                " if (__mk_def) module.exports = __mk_def;",
        },
        logLevel: "silent",
    });
    if (r.errors && r.errors.length) {
        throw new Error("esbuild errors: " + JSON.stringify(r.errors));
    }
    console.log("index.js   " + fs.statSync(path.join(DIST, "index.js")).size + " bytes");

    // ---- 3. 静态文件 ----
    copyGlob(ROOT, "README*.md", DIST);
    copyGlob(ROOT, "CHANGELOG*.md", DIST);
    for (const f of ["plugin.json", "preview.png", "icon.png"]) {
        const s = path.join(ROOT, f);
        if (fs.existsSync(s)) fs.copyFileSync(s, path.join(DIST, f));
        else console.warn("MISSING " + f);
    }
    copyGlob(path.join(ROOT, "public/i18n"), "*.json", path.join(DIST, "i18n"));
    const docsImages = path.join(ROOT, "docs", "images");
    if (fs.existsSync(docsImages)) {
        copyGlob(docsImages, "*.png", path.join(DIST, "docs", "images"));
    }

    const fontsSrc = path.join(ROOT, "node_modules/mathlive/fonts");
    if (fs.existsSync(fontsSrc)) {
        const n = copyDir(fontsSrc, path.join(DIST, "fonts"));
        console.log("fonts      " + n + " files");
    } else {
        console.warn("MISSING node_modules/mathlive/fonts");
    }

    console.log("BUILD OK");
})().catch((e) => {
    console.error("BUILD ERROR:", e);
    process.exitCode = 1;
});
