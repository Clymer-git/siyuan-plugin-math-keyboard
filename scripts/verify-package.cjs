/**
 * 交付前校验：package.zip ↔ dist 一致性 + 关键改动抽查 + 真实加载测试
 *
 * 用法：node scripts/verify-package.cjs
 *
 * 「真实加载测试」逐字复刻思源 app/src/plugin/loader.ts 的加载链路：
 *   const exportsObj = {};
 *   const moduleObj = { exports: exportsObj };
 *   runCode(item.js)(requireFunc, moduleObj, exportsObj);
 *   const pluginClass = (moduleObj.exports || exportsObj).default || moduleObj.exports;
 *   typeof pluginClass === "function" && pluginClass.prototype instanceof Plugin
 *
 * 注意：不要手写复刻打包器 helper（__toCommonJS 等）去验证导出形态 ——
 * 只要拿真实产物跑真实链路，否则 helper 写偏了会误报。
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");
const ZIP = path.join(ROOT, "package.zip");

const JSZip = require(path.join(ROOT, "node_modules", "jszip"));

const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const out = [];
const say = (s) => {
    out.push(s);
    console.log(s);
};

// 必须存在的关键字符串（随功能演进更新）
const JS_KEYS = [
    "math-keyboard-panel-bottom",
    "--mk-keyboard-height",
    "visualViewport",
    "ResizeObserver",
    "fn__none", // 面板隐藏判据（关闭按钮能关掉键盘）
    "keyboardPlacementUserSet",
    "diagnosticsEnabled", // 可选诊断设置及持久化（v0.6.0）
    "mk:ime", // IME 守卫直接进入诊断通道，不再维护隐式全局日志数组
    "mk:input-restore", // close-hold 后恢复输入会话（v0.4.3）
    "focusable-pending", // IME 晚退场时仍需恢复 WebView 可聚焦
    "__mkRestoreFocusable", // 看护窗口复用 guard 的「确认 IME 已走再还焦点」判据（v0.4.4）
    "mk:close-hold", // 关闭被拦下时保留会话（v0.4.2 起，v0.4.4 附带调用栈）
    "mk:input-rebind", // 焦点救不回来时重绑键盘（v0.4.5）
    "data-mk-math", // 公式会话显式标记，供其它插件精确让路（v0.4.5）
    "mk:companion", // 快捷工具条不再被当成「编辑器外面」（v0.4.6）
    "syMobileToolbarSheet", // BlockBar 面板选择器（v0.4.6）
    "mk:key-lost", // 按键哨兵：点了键盘却没 input（v0.4.6）
    "mk:key-retarget", // 丢键时先把编辑目标指回当前字段（v0.4.6）
    "mk:key-tick", // 哨兵被跳过时留痕，避免「按了不上屏却无日志」（v0.4.7）
    "mk:stale-ta", // 新建公式时清掉复用的残留 value（v0.4.6）
    "mk:session", // 会话开始时记录 policy/attr 实况（v0.4.8）
    "math-virtual-keyboard-policy", // manual 策略双写，掐掉自动收起（v0.4.8）
    "sy-mb:kb", // 转发块捷坞的键盘决策，让「谁收的键盘」有据可查（v0.4.9）
    "mk:key-fix", // 按键前无节流校准焦点，纯 focus 不动 DOM（v0.5.0）
    "mk:autofocus", // 新建公式后自动聚焦并放置首光标（v0.5.3）
    "moveToMathfieldEnd", // 新公式的折叠选区 / 光标（v0.5.3）
    "mk:persist", // 退出前强制提交表格公式（v0.5.4）
    "mk:wb-txn", // 正式事务是否进入思源提交链（v0.5.5）
    "getInstance", // IProtyle → 外层 Protyle 实例（v0.5.5）
    "mk:gutter-kb", // 打开块菜单时收起公式键盘，避免全屏菜单与键盘重叠（v0.5.6 / v0.6.3）
    "protyle-gutters__line", // 框线转发按钮也覆盖（v0.6.3）
    "block-single", // 块菜单 sheet 的 data-name（v0.6.3）
    "block-multi", // 多选块菜单 sheet 的 data-name（v0.6.3）
    "b3-menu--sheet", // 移动端异步 fullscreen sheet（v0.6.3）
    "sheet-open", // 菜单 sheet 出现后补一次强制 hide（v0.6.3）
    "panel-close", // 块菜单切换时同步关闭公式块弹窗（v0.6.4）
    ".protyle-util:not(.fn__none) .math-keyboard-panel", // 定位当前公式弹窗（v0.6.4）
    "data-mk-ocr-dropzone", // 本地公式识别面板（v1.2.0）
    "math-ocr-inline", // 桌面端与移动端内联识别容器（v1.2.0）
    "ocrModelPreparing", // 识别模型加载提示（v1.2.0）
];
const CSS_KEYS = [
    "math-keyboard-panel-bottom",
    "--mk-keyboard-height",
    "safe-area-inset-bottom",
    "data-tooltip", // tab 黑底气泡的屏蔽规则
    "math-ocr-dropzone", // 本地公式识别拖放区（v1.2.0）
];
const REQUIRED_FILES = [
    "assets/ocr-worker.js",
    "models/texo/config.json",
    "models/texo/tokenizer.json",
    "models/texo/LICENSE",
    "models/texo/onnx/encoder_model.onnx",
    "models/texo/onnx/decoder_model_merged.onnx",
    "CHANGELOG.md",
    "CHANGELOG_en.md",
];

(async () => {
    let pass = true;

    // ---------- 1. zip 结构 ----------
    const zip = await JSZip.loadAsync(fs.readFileSync(ZIP));
    const names = Object.keys(zip.files).sort();
    const bad = names.filter((n) => n.startsWith("dist/") || n.includes("\\"));
    say("=== package.zip ===");
    say("size    : " + fs.statSync(ZIP).size + " bytes");
    say("entries : " + names.length);
    say("非法路径: " + (bad.length ? JSON.stringify(bad) : "无"));
    if (bad.length) pass = false;
    const missingRequired = REQUIRED_FILES.filter(f => !zip.file(f));
    say("必需文件: " + (missingRequired.length ? "缺失 " + JSON.stringify(missingRequired) : "齐备"));
    if (missingRequired.length) pass = false;

    // ---------- 2. 与 dist 逐字节比对 ----------
    const mism = [];
    const missing = [];
    let fileCount = 0;
    for (const n of names) {
        if (zip.files[n].dir) continue;
        fileCount++;
        const disk = path.join(DIST, n.replace(/\//g, path.sep));
        if (!fs.existsSync(disk)) {
            missing.push(n);
            continue;
        }
        const a = await zip.files[n].async("nodebuffer");
        const b = fs.readFileSync(disk);
        if (sha(a) !== sha(b) || a.length !== b.length) {
            mism.push(n + " (zip=" + a.length + " / disk=" + b.length + ")");
        }
    }
    const diskFiles = [];
    (function walk(d, rel) {
        for (const name of fs.readdirSync(d)) {
            const s = path.join(d, name);
            const r = rel ? rel + "/" + name : name;
            if (fs.statSync(s).isDirectory()) walk(s, r);
            else diskFiles.push(r);
        }
    })(DIST, "");
    const notPacked = diskFiles.filter((f) => !names.includes(f));

    say("");
    say("=== 与 dist/ 一致性 ===");
    say("文件数(不含目录): " + fileCount);
    say("dist 中缺失     : " + (missing.length ? JSON.stringify(missing) : "无"));
    say("内容不一致      : " + (mism.length ? JSON.stringify(mism) : "无"));
    say("dist 有但未打包 : " + (notPacked.length ? JSON.stringify(notPacked) : "无"));
    if (missing.length || mism.length || notPacked.length) pass = false;

    // ---------- 3. 关键字符串 ----------
    const js = (await zip.file("index.js").async("nodebuffer")).toString("utf8");
    const css = (await zip.file("index.css").async("nodebuffer")).toString("utf8");
    const pkg = JSON.parse((await zip.file("plugin.json").async("nodebuffer")).toString("utf8"));

    say("");
    say("=== 关键字符串抽查（包内）===");
    for (const k of JS_KEYS) {
        const ok = js.includes(k);
        say((ok ? "  OK   " : "  MISS ") + "js  " + k);
        if (!ok) pass = false;
    }
    for (const k of CSS_KEYS) {
        const ok = css.includes(k);
        say((ok ? "  OK   " : "  MISS ") + "css " + k);
        if (!ok) pass = false;
    }

    // ---------- 4. 真实加载测试 ----------
    say("");
    say("=== 真实加载测试（复刻 loader.ts）===");

    const noop = () => {};
    const fakeEl = () => ({
        style: { setProperty: noop, removeProperty: noop },
        classList: { add: noop, remove: noop, contains: () => false, toggle: noop },
        addEventListener: noop, removeEventListener: noop,
        appendChild: (c) => c, removeChild: noop, insertBefore: (c) => c,
        remove: noop, after: noop, before: noop,
        setAttribute: noop, getAttribute: () => null, hasAttribute: () => false, removeAttribute: noop,
        querySelector: () => null, querySelectorAll: () => [],
        getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
        cloneNode: () => fakeEl(), contains: () => false,
        focus: noop, blur: noop, click: noop,
        innerHTML: "", textContent: "", children: [], parentElement: null,
    });

    const sandbox = {};
    Object.assign(sandbox, {
        window: sandbox, self: sandbox, globalThis: sandbox,
        console, setTimeout, clearTimeout, setInterval, clearInterval,
        requestAnimationFrame: (cb) => setTimeout(cb, 0), cancelAnimationFrame: noop,
        navigator: {
            userAgent: "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36",
            platform: "Linux armv8l", vendor: "", maxTouchPoints: 5,
            language: "zh-CN", languages: ["zh-CN", "zh", "en-US", "en"],
            hardwareConcurrency: 8, userAgentData: { platform: "Android", mobile: true, brands: [] },
            clipboard: { writeText: () => Promise.resolve(), readText: () => Promise.resolve("") },
            vibrate: () => true, onLine: true,
        },
        document: {
            body: fakeEl(), head: fakeEl(), documentElement: fakeEl(),
            createElement: () => fakeEl(), createElementNS: () => fakeEl(),
            createTextNode: (t) => ({ textContent: t }),
            querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
            addEventListener: noop, removeEventListener: noop, execCommand: noop, activeElement: null,
        },
        location: { href: "http://127.0.0.1/", origin: "http://127.0.0.1" },
        MathFieldElement: class MathFieldElement { static fontsDirectory = ""; static soundsDirectory = ""; },
        customElements: { define: noop, get: () => undefined, whenDefined: () => Promise.resolve() },
        localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
        MutationObserver: class { observe() {} disconnect() {} },
        ResizeObserver: class { observe() {} disconnect() {} unobserve() {} },
        visualViewport: { addEventListener: noop, removeEventListener: noop, height: 800, width: 400, offsetTop: 0 },
        getComputedStyle: () => ({ getPropertyValue: () => "", display: "block" }),
        URL, fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
        performance: { now: () => Date.now() },
        process: { env: { NODE_ENV: "production" }, platform: "browser" },
        Event: class { constructor(t) { this.type = t; } },
        CustomEvent: class extends (globalThis.Event || Object) { },
        HTMLElement: class HTMLElement {},
        Node: class Node {},
        DOMParser: class { parseFromString() { return fakeEl(); } },
    });

    const ctx = vm.createContext(sandbox);
    let PluginBase = null;

    function makeRequire() {
        let mod = null;
        return function requireFunc(key) {
            if (key !== "siyuan") throw new Error("unexpected require: " + key);
            if (!mod) {
                class Plugin {
                    constructor(o) {
                        this.app = (o && o.app) || {};
                        this.name = (o && o.name) || "";
                        this.displayName = (o && o.displayName) || "";
                        this.i18n = (o && o.i18n) || {};
                        this.eventBus = { on: noop, off: noop, emit: noop };
                    }
                    async onload() {}
                    onLayoutReady() {}
                    onunload() {}
                }
                mod = {
                    Plugin, Dialog: class { constructor() { this.element = fakeEl(); } destroy() {} },
                    fetchSyncPost: () => Promise.resolve({ code: 0, data: {} }),
                    fetchPost: () => Promise.resolve({ code: 0, data: {} }),
                    showMessage: noop, Protyle: class {}, Menu: class {},
                    getAllEditor: () => [], adaptHotkey: (x) => x,
                    getFrontend: () => "mobile", getBackend: () => "windows",
                    isMobile: () => true, openTab: noop,
                    confirm: () => Promise.resolve(true), platformUtils: {},
                    Constants: { SIYUAN_VERSION: "3.1.0" },
                    setStorageVal: noop, getStorageVal: () => null,
                    loadAssets: noop, addScript: noop, ProtyleMethod: {},
                };
                PluginBase = Plugin;
            }
            return mod;
        };
    }

    const exportsObj = {};
    const moduleObj = { exports: exportsObj };
    let err = null;
    try {
        const wrapped =
            "(function anonymous(require, module, exports){\n" + js + "\n})\n//# sourceURL=plugin%3Averify\n";
        const fn = new vm.Script(wrapped, { filename: "plugin-verify.js" }).runInContext(ctx);
        fn(makeRequire(), moduleObj, exportsObj);
    } catch (e) {
        err = e;
    }
    if (err) {
        say("EXEC ERROR: " + (err.stack || String(err)).split("\n").slice(0, 4).join("\n"));
        pass = false;
    }

    const pluginClass = (moduleObj.exports || exportsObj).default || moduleObj.exports;
    if (typeof pluginClass === "function") {
        const isSub = pluginClass.prototype instanceof PluginBase;
        let couldConstruct = false;
        try {
            new pluginClass({ app: {}, name: "siyuan-plugin-math-keyboard", displayName: "Math Keyboard", i18n: {} });
            couldConstruct = true;
        } catch (e) {
            say("实例化失败: " + e.message);
        }
        say("  typeof module.exports    : " + typeof moduleObj.exports);
        say("  prototype instanceof    : " + isSub);
        say("  prototype.onload        : " + typeof pluginClass.prototype.onload);
        say("  new 实例化              : " + (couldConstruct ? "OK" : "FAIL"));
        if (!isSub || !couldConstruct) pass = false;
    } else {
        say("  loader 取到的不是函数 —— 思源会报 'has no export'");
        pass = false;
    }

    say("");
    say("version    : " + pkg.version);
    say("RESULT     : " + (pass ? "PASS" : "CHECK NEEDED"));
    fs.writeFileSync(path.join(ROOT, "_verify_report.txt"), out.join("\n") + "\n");
})();
