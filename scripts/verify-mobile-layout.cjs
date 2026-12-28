/**
 * 在真实思源 browser-mobile 中执行布局与切换回归。
 * 需要桌面思源以 --remote-debugging-port=9222 启动；只读操作专用测试文档并恢复关闭状态。
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const APP_PORT = Number(process.env.MK_APP_PORT || 9222);
const BROWSER_PORT = Number(process.env.MK_BROWSER_PORT || 9223);
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), "mk-layout-test-"));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

let edgeProcess = null;
let pageCdp = null;
let browserCdp = null;

class Cdp {
    constructor(url) {
        this.ws = new WebSocket(url);
        this.seq = 0;
        this.pending = new Map();
        this.opened = new Promise((resolve, reject) => {
            this.ws.addEventListener("open", resolve, { once: true });
            this.ws.addEventListener("error", reject, { once: true });
        });
        this.ws.addEventListener("close", () => {
            for (const entry of this.pending.values()) entry.reject(new Error("CDP 连接已关闭"));
            this.pending.clear();
        });
        this.ws.addEventListener("message", event => {
            const data = JSON.parse(event.data);
            if (data.method === "Runtime.exceptionThrown") {
                console.error("页面异常:", JSON.stringify(data.params.exceptionDetails.exception?.description || data.params.exceptionDetails.text));
            }
            const entry = this.pending.get(data.id);
            if (!entry) return;
            this.pending.delete(data.id);
            if (data.error) entry.reject(new Error(`${data.error.message}: ${JSON.stringify(data.error.data || "")}`));
            else entry.resolve(data.result || {});
        });
    }

    async call(method, params = {}) {
        await this.opened;
        const id = ++this.seq;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`CDP 超时: ${method}`));
            }, 20000);
            this.pending.set(id, {
                resolve: value => { clearTimeout(timer); resolve(value); },
                reject: error => { clearTimeout(timer); reject(error); },
            });
            this.ws.send(JSON.stringify({ id, method, params }));
        });
    }

    async evaluate(expression, arg) {
        const source = typeof expression === "function" ? expression.toString() : expression;
        const input = typeof expression === "function"
            ? `(${source})(${typeof arg === "undefined" ? "" : JSON.stringify(arg)})`
            : source;
        const result = await this.call("Runtime.evaluate", {
            expression: input,
            awaitPromise: true,
            returnByValue: true,
        });
        if (result.exceptionDetails) {
            throw new Error("页面脚本异常: " + JSON.stringify(result.exceptionDetails.exception?.description || result.exceptionDetails.text));
        }
        return result.result?.value;
    }

    close() {
        try { this.ws.close(); } catch {}
    }
}

async function fetchJson(url, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    let lastError;
    while (Date.now() < deadline) {
        try {
            const response = await fetch(url);
            if (response.ok) return response.json();
            lastError = new Error(`HTTP ${response.status}`);
        } catch (error) {
            lastError = error;
        }
        await sleep(300);
    }
    throw lastError || new Error("获取失败: " + url);
}

async function waitFor(check, label, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const value = await check();
        if (value) return value;
        await sleep(250);
    }
    throw new Error("等待超时: " + label);
}

function edgeExecutable() {
    const candidates = [
        "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
        "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
        "C:/Program Files/Google/Chrome/Application/chrome.exe",
        "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    ];
    const found = candidates.find(file => fs.existsSync(file));
    if (!found) throw new Error("未找到 Edge 或 Chrome");
    return found;
}

async function rectOf(selector, text) {
    return pageCdp.evaluate(input => {
        const items = Array.from(document.querySelectorAll(input.selector));
        const element = input.text
            ? items.find(item => (item.textContent || "").trim() === input.text)
            : items.find(item => {
                const rect = item.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
            });
        if (!element) return null;
        element.scrollIntoView({ block: "center", inline: "nearest" });
        const rect = element.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }, { selector, text });
}

async function click(selector, text) {
    const rect = await rectOf(selector, text);
    if (!rect || rect.width <= 0 || rect.height <= 0) {
        throw new Error(`找不到可点击目标: ${selector} ${text || ""}`);
    }
    const x = rect.x + Math.min(rect.width / 2, 40);
    const y = rect.y + rect.height / 2;
    await pageCdp.call("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await pageCdp.call("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    await sleep(180);
}

function assertTrue(condition, message) {
    if (!condition) throw new Error("断言失败: " + message);
}

async function geometrySnapshot() {
    return pageCdp.evaluate(() => {
        const rect = selector => {
            const el = document.querySelector(selector);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
        };
        const isHitSelf = selector => {
            const el = document.querySelector(selector);
            if (!el) return false;
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return Boolean(hit && el.contains(hit));
        };
        const field = document.querySelector(".math-keyboard-mobile-field");
        const source = document.querySelector(".math-keyboard-mobile-source");
        return {
            tabs: rect(".math-keyboard-mobile-switch"),
            toolbar: rect(".math-keyboard-mobile-input-toolbar"),
            icons: rect(".math-keyboard-mobile-input-toolbar > .block__icons"),
            viewSwitch: rect(".math-keyboard-mobile-view-switch"),
            preview: rect("[data-mk-view-option=preview]"),
            sourceButton: rect("[data-mk-view-option=source]"),
            inputTop: field && !field.hidden ? field.getBoundingClientRect().top : source?.getBoundingClientRect().top,
            view: document.querySelector(".editor-tool-sheet")?.dataset.mkView,
            labels: Array.from(document.querySelectorAll(".math-keyboard-mobile-view-option")).map(el => el.textContent),
            previewHit: isHitSelf("[data-mk-view-option=preview]"),
            sourceHit: isHitSelf("[data-mk-view-option=source]"),
        };
    });
}

function checkGeometry(g, expectedView) {
    for (const key of ["tabs", "toolbar", "icons", "viewSwitch", "preview", "sourceButton"]) {
        assertTrue(g[key] && g[key].width > 0 && g[key].height > 0, `${key} 几何存在`);
    }
    assertTrue(g.tabs.bottom <= g.toolbar.top, `主标签与工具行不重叠 (${g.tabs.bottom} <= ${g.toolbar.top})`);
    assertTrue(g.icons.right <= g.viewSwitch.left, `小图标与视图按钮不重叠 (${g.icons.right} <= ${g.viewSwitch.left})`);
    const iconCenter = (g.icons.top + g.icons.bottom) / 2;
    const viewCenter = (g.viewSwitch.top + g.viewSwitch.bottom) / 2;
    assertTrue(Math.abs(iconCenter - viewCenter) < 8, "小图标与视图按钮在同一行");
    assertTrue(g.preview.right <= g.sourceButton.left, "两个视图按钮相邻不重叠");
    assertTrue(g.inputTop >= g.toolbar.bottom - 1, `输入框不被工具行覆盖 (${g.inputTop} >= ${g.toolbar.bottom})`);
    assertTrue(g.labels.join("|") === "渲染预览|源码视图", "按钮名称固定");
    assertTrue(g.previewHit && g.sourceHit, "两个视图按钮可直接命中");
    assertTrue(g.view === expectedView, `视图状态为 ${expectedView}，实际 ${g.view}`);
}

async function currentTab() {
    return pageCdp.evaluate(() => document.querySelector(".math-keyboard-mobile-switch__button--active")?.textContent || "");
}

async function virtualKeyboardVisible() {
    return pageCdp.evaluate(() => Boolean(window.mathVirtualKeyboard?.visible || document.querySelector(".ML__keyboard.is-visible")));
}

async function openMathSheet() {
    await pageCdp.evaluate(() => {
        const el = document.querySelector('[data-subtype="math"]');
        const r = el.getBoundingClientRect();
        const clientX = r.left + Math.min(r.width / 2, 40);
        const clientY = r.top + r.height / 2;
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window, clientX, clientY }));
    });
    await waitFor(() => pageCdp.evaluate(() => Boolean(document.querySelector(".math-keyboard-mobile-switch"))), "插件移动公式面板打开");
    await sleep(700);
}

async function closeMathSheet() {
    await pageCdp.evaluate(() => document.querySelector(".editor-tool-sheet [data-action=cancel]")?.click());
    await waitFor(() => pageCdp.evaluate(() => !document.querySelector(".math-keyboard-mobile-switch")), "插件面板关闭", 10000);
    await sleep(500);
}

async function runScenario(round) {
    console.log(`=== 第 ${round} 轮 ===`);
    await openMathSheet();
    let g = await geometrySnapshot();
    checkGeometry(g, "preview");

    await click("[data-mk-view-option=source]");
    await sleep(250);
    g = await geometrySnapshot();
    checkGeometry(g, "source");

    await click(".math-keyboard-mobile-source");
    assertTrue((await currentTab()) === "系统输入法", "公式键盘源码点击切到系统输入法");
    assertTrue(!(await virtualKeyboardVisible()), "公式键盘已收起");

    await click(".math-keyboard-mobile-switch__button", "公式键盘");
    await sleep(350);
    assertTrue(await virtualKeyboardVisible(), "切回公式键盘后键盘恢复显示");
    await click(".math-keyboard-mobile-source");
    assertTrue((await currentTab()) === "系统输入法", "源码视图重进后点击仍切到系统输入法");
    assertTrue(!(await virtualKeyboardVisible()), "再次切回后公式键盘已收起");

    await click(".math-keyboard-mobile-switch__button", "公式识别");
    await sleep(300);
    await click("[data-mk-view-option=source]");
    await sleep(200);
    await click(".math-keyboard-mobile-source");
    assertTrue((await currentTab()) === "系统输入法", "公式识别源码点击切到系统输入法");
    assertTrue(!(await virtualKeyboardVisible()), "公式识别源码点击无公式键盘重叠");

    if (round === 1) {
        await click(".math-keyboard-mobile-switch__button", "公式键盘");
        await sleep(350);
        await pageCdp.evaluate(() => document.querySelector(".editor-tool-sheet").setAttribute("aria-busy", "true"));
        await click(".math-keyboard-mobile-switch__button", "系统输入法");
        await click(".math-keyboard-mobile-switch__button", "公式识别");
        assertTrue((await currentTab()) === "公式键盘", "aria-busy 期间不立即切换");
        await pageCdp.evaluate(() => document.querySelector(".editor-tool-sheet").removeAttribute("aria-busy"));
        await sleep(400);
        assertTrue((await currentTab()) === "公式识别", "解除忙碌后只应用最后一个意图");
        const ocrCount = await pageCdp.evaluate(() => document.querySelectorAll(".math-keyboard-mobile-ocr").length);
        assertTrue(ocrCount === 1, "过渡队列不会重复挂载 OCR 容器");
    }

    const sequence = ["公式识别", "系统输入法", "公式键盘", "公式识别", "公式键盘", "系统输入法", "公式键盘", "系统输入法", "公式识别", "公式键盘"];
    for (const label of sequence) {
        await click(".math-keyboard-mobile-switch__button", label);
        await sleep(60);
    }
    await sleep(1200);
    assertTrue((await currentTab()) === sequence[sequence.length - 1], "快速连点后停在最后标签");
    g = await geometrySnapshot();
    checkGeometry(g, "source");

    await closeMathSheet();
    await openMathSheet();
    g = await geometrySnapshot();
    checkGeometry(g, "preview");

    await closeMathSheet();
    const nativeState = await pageCdp.evaluate(() => ({
        viewSwitches: document.querySelectorAll(".math-keyboard-mobile-view-switch").length,
        switchers: document.querySelectorAll(".math-keyboard-mobile-switch").length,
    }));
    assertTrue(nativeState.switchers === 0 && nativeState.viewSwitches === 0, "关闭后视图组件已清理");
}

async function main() {
    const targets = await fetchJson(`http://127.0.0.1:${APP_PORT}/json`).catch(() => null);
    if (!targets) {
        throw new Error(`未找到思源调试端口 ${APP_PORT}，请先使用 --remote-debugging-port=${APP_PORT} 启动思源`);
    }
    const appPage = targets.find(item => item.type === "page" && item.url.includes("/stage/build/app/"));
    if (!appPage) throw new Error("未找到桌面思源页面");
    const origin = new URL(appPage.url).origin;

    edgeProcess = spawn(edgeExecutable(), [
        `--remote-debugging-port=${BROWSER_PORT}`,
        `--user-data-dir=${PROFILE}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--ignore-certificate-errors",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
        "--disable-backgrounding-occluded-windows",
        "--user-agent=Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
        `${origin}/stage/build/mobile/`,
    ], { stdio: "ignore", windowsHide: true });

    const browserTargets = await fetchJson(`http://127.0.0.1:${BROWSER_PORT}/json`);
    const pageTarget = browserTargets.find(item => item.type === "page");
    pageCdp = new Cdp(pageTarget.webSocketDebuggerUrl);
    const version = await fetchJson(`http://127.0.0.1:${BROWSER_PORT}/json/version`);
    browserCdp = new Cdp(version.webSocketDebuggerUrl);
    await pageCdp.call("Page.enable");
    await pageCdp.call("Runtime.enable");
    await pageCdp.call("Emulation.setUserAgentOverride", {
        userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    });
    await pageCdp.call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await pageCdp.call("Page.bringToFront");
    await sleep(9000);
    await pageCdp.call("Page.reload", { ignoreCache: true });
    await sleep(10000);
    await pageCdp.call("Emulation.setUserAgentOverride", {
        userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    });
    await pageCdp.call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await pageCdp.call("Page.bringToFront");
    await pageCdp.evaluate(() => {
        const mobile = window.siyuan.mobile || (window.siyuan.mobile = {});
        mobile.size ||= {
            isLandscape: false,
            portrait: { height1: window.innerHeight },
            landscape: { height1: window.innerWidth },
        };
    });

    const title = process.env.MK_TEST_DOC_TITLE || "公式键盘测试";
    const hasMath = () => pageCdp.evaluate(() => Boolean(document.querySelector('[data-subtype="math"]')));
    if (!(await hasMath())) {
        const hasTitle = () => pageCdp.evaluate(titleArg => Array.from(document.querySelectorAll(".b3-list-item__text")).some(el => el.textContent.trim() === titleArg), title);
        if (!(await hasTitle())) {
            await click(".b3-menu__item, .b3-list-item, button", "文档");
            await sleep(800);
        }
        await waitFor(hasTitle, "测试文档出现在文件树", 15000);
        await click(".b3-list-item__text", title);
    }
    await waitFor(hasMath, "测试公式块加载", 20000);
    const beforeFormula = await pageCdp.evaluate(() => Array.from(document.querySelectorAll('[data-subtype="math"]')).map(el => el.getAttribute("data-content")));

    for (let round = 1; round <= 3; round++) {
        await runScenario(round);
    }
    console.log("=== 10 次快速开关压力检查 ===");
    for (let i = 0; i < 10; i++) {
        await openMathSheet();
        await pageCdp.evaluate(index => {
            const labels = ["公式识别", "系统输入法", "公式键盘"];
            Array.from(document.querySelectorAll(".math-keyboard-mobile-switch__button"))
                .find(el => el.textContent === labels[index % 3])?.dispatchEvent(new MouseEvent("click", {bubbles: true, clientX: 30, clientY: 90}));
        }, i);
        await closeMathSheet();
    }
    assertTrue(!(await virtualKeyboardVisible()), "压力开关结束后无残留公式键盘");
    const afterFormula = await pageCdp.evaluate(() => Array.from(document.querySelectorAll('[data-subtype="math"]')).map(el => el.getAttribute("data-content")));
    assertTrue(JSON.stringify(beforeFormula) === JSON.stringify(afterFormula), "测试文档公式内容未被修改");
    console.log("\n移动布局与切换自动回归：3 轮全部通过，文档内容未改动");
}

main().catch(async error => {
    console.error(error.stack || String(error));
    try {
        const state = await pageCdp?.evaluate(() => {
            const sheet = document.querySelector(".editor-tool-sheet");
            const tabs = document.querySelector(".math-keyboard-mobile-switch");
            return {
                url: location.href,
                sheetClass: sheet?.className,
                sheetDisplay: sheet ? getComputedStyle(sheet).display : null,
                containerVisibility: document.querySelector(".editor-tool-sheet .b3-dialog__container")?.style.visibility,
                tabsCount: document.querySelectorAll(".math-keyboard-mobile-switch").length,
                tabsDisplay: tabs ? getComputedStyle(tabs).display : null,
                mathBlocks: document.querySelectorAll('[data-subtype="math"]').length,
                bodyText: document.body.innerText.slice(0, 300),
            };
        });
        console.error("失败时页面状态:", JSON.stringify(state));
    } catch (debugError) {
        console.error("读取失败状态时出错:", debugError.message || debugError);
    }
    process.exitCode = 1;
}).finally(async () => {
    try {
        await pageCdp?.evaluate(() => document.querySelector(".editor-tool-sheet [data-action=cancel]")?.click());
    } catch {}
    pageCdp?.close();
    try {
        await browserCdp?.call("Browser.close");
    } catch {}
    browserCdp?.close();
    try { edgeProcess?.kill(); } catch {}
    await sleep(800);
    try {
        fs.rmSync(PROFILE, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch (error) {
        console.error("清理浏览器 profile 失败:", error.message || error);
        process.exitCode = 1;
    }
});
