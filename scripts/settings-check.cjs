/**
 * 设置持久化行为回归：旧设置兼容、立即应用、串行写入、连续失败回滚。
 * 直接执行 settings.ts 的 TypeScript 转译结果，不依赖浏览器或思源进程。
 */
const fs = require("fs");
const path = require("path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const source = fs.readFileSync(path.join(root, "src", "settings.ts"), "utf8");
const js = ts.transpileModule(source, {
    compilerOptions: {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.CommonJS,
        esModuleInterop: true,
    },
}).outputText;

const mod = { exports: {} };
const requireStub = (name) => {
    if (name === "siyuan") {
        return { Dialog: class {}, Plugin: class {} };
    }
    if (name === "./diag") {
        return {
            mountDiagnosticsPanel: () => undefined,
            unmountDiagnosticsPanel: () => undefined,
        };
    }
    if (name === "./utils") {
        return { isMobile: true };
    }
    if (name === "./ocr-utils") {
        const pureJs = ts.transpileModule(fs.readFileSync(path.join(root, "src", "ocr-utils.ts"), "utf8"), {
            compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
        }).outputText;
        const pureModule = { exports: {} };
        new Function("require", "module", "exports", pureJs)(requireStub, pureModule, pureModule.exports);
        return pureModule.exports;
    }
    throw new Error("unexpected require: " + name);
};
new Function("require", "module", "exports", js)(requireStub, mod, mod.exports);

const {
    defaultSettings,
    normalizeSettings,
    loadSettings,
    saveSettings,
    getSettings,
} = mod.exports;

const assert = (condition, message) => {
    if (!condition) {
        throw new Error(message);
    }
    console.log("PASS " + message);
};

const clone = (value) => JSON.parse(JSON.stringify(value));
const drain = async () => {
    for (let i = 0; i < 6; i++) {
        await Promise.resolve();
    }
};

(async () => {
    const legacy = normalizeSettings(undefined, true);
    assert(legacy.diagnosticsEnabled === false, "旧设置缺省时诊断默认关闭");
    assert(legacy.keyboardPlacement === "bottom", "移动端默认挂载位置保持底部");
    assert(legacy.ocrMaxTokens === 512, "OCR 最大生成 token 默认 512");
    assert(normalizeSettings({ ocrMaxTokens: 20000 }, true).ocrMaxTokens === 1024, "OCR token 上限归一化为 1024");
    assert(
        !("mobileInputView" in legacy) && !("mobileInputView" in normalizeSettings({ mobileInputView: "source" }, true)),
        "旧视图设置值不再被记忆或恢复"
    );
    assert(
        normalizeSettings({ diagnosticsEnabled: true }, true).diagnosticsEnabled === true,
        "已保存的诊断开启状态可以恢复"
    );

    let disk = null;
    const writes = [];
    const gates = [];
    const plugin = {
        loadData: async () => clone(disk),
        saveData: (_file, data) => {
            const snapshot = clone(data);
            writes.push(snapshot);
            return new Promise((resolve, reject) => {
                gates.push({
                    resolve: () => {
                        disk = snapshot;
                        resolve();
                    },
                    reject,
                });
            });
        },
    };

    await loadSettings(plugin);
    assert(getSettings().diagnosticsEnabled === false, "空存储首次加载使用默认关闭");

    const first = saveSettings(plugin, {
        ...getSettings(),
        diagnosticsEnabled: true,
    });
    assert(getSettings().diagnosticsEnabled === true, "开启操作立即进入内存");
    const second = saveSettings(plugin, {
        ...getSettings(),
        diagnosticsEnabled: false,
    });
    assert(getSettings().diagnosticsEnabled === false, "后一次关闭立即覆盖前一次开启");
    await drain();
    assert(writes.length === 1, "第二次磁盘写入必须等待第一次完成");

    gates[0].resolve();
    await drain();
    assert(writes.length === 2, "第一次完成后才启动第二次写入");
    gates[1].resolve();
    const results = await Promise.all([first, second]);
    assert(results[0].latest === false && results[1].latest === true, "只有最后一次操作属于最新代次");
    assert(getSettings().diagnosticsEnabled === false, "连续切换后的内存状态以最后选择为准");
    assert(disk.diagnosticsEnabled === false, "连续切换后的磁盘状态以最后选择为准");

    await loadSettings(plugin);
    assert(getSettings().diagnosticsEnabled === false, "重新加载后保持最后保存的关闭状态");

    // 两笔都失败：第二笔不能以“包含第一笔未保存值”的内存快照作为回滚基准。
    const failA = saveSettings(plugin, {
        ...getSettings(),
        diagnosticsEnabled: true,
    });
    const failB = saveSettings(plugin, {
        ...getSettings(),
        manualCloseKeyboard: true,
    });
    await drain();
    const gateA = gates[2];
    gateA.reject(new Error("simulated write failure A"));
    await drain();
    const gateB = gates[3];
    gateB.reject(new Error("simulated write failure B"));
    const failed = await Promise.all([failA, failB]);
    assert(failed[0].latest === false && failed[1].latest === true, "过期失败不会接管最新状态");
    assert(
        getSettings().diagnosticsEnabled === false && getSettings().manualCloseKeyboard === false,
        "连续失败回滚到最后成功落盘的完整设置"
    );
    assert(
        disk.diagnosticsEnabled === false && disk.manualCloseKeyboard === false,
        "连续失败不会污染磁盘设置"
    );

    console.log("\n设置持久化行为检查全部通过");
})().catch((error) => {
    console.error(error.stack || String(error));
    process.exit(1);
});
