/**
 * 备份：把源码 + package.zip 复制到 backup/<时间戳-标识>/
 *
 * 用法：node scripts/backup.cjs "siyuan-plugin-math-keyboard-20261101-1400-xxx"
 *      （标识省略时自动用当前时间）
 *
 * 约定（见项目 MEMORY.md）：
 *   - 目录命名 syzuan-plugin-math-keyboard-<YYYYMMDD>-<HHMM>-<标识>
 *   - 每次备份手写一份 BACKUP_MANIFEST.md（时间/版本/文件清单/与上一备份差异/还原方式）
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const BACKUP_ROOT = path.resolve(ROOT, "..", "backup");

const tag = process.argv[2] || "backup-" + new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const DST = path.join(BACKUP_ROOT, tag);

const FILES = [
    "icon.png",
    "package-lock.json",
    "package.json",
    "plugin.json",
    "preview.png",
    "README.md",
    "README_zh_CN.md",
    "tsconfig.json",
    "vite.config.ts",
    "package.zip",
    "preview-topbar-icon.html",
    "public/i18n/en_US.json",
    "public/i18n/zh_CN.json",
    "src/index.scss",
    "src/index.ts",
    "src/diag.ts",
    "src/keyboard-layouts.ts",
    "src/mathlive.ts",
    "src/settings.ts",
    "src/utils.ts",
    "scripts/build-fallback.cjs",
    "scripts/pack-zip.cjs",
    "scripts/static-check.cjs",
    "scripts/settings-check.cjs",
    "scripts/verify-package.cjs",
];

fs.mkdirSync(DST, { recursive: true });
let total = 0;
let n = 0;
const skipped = [];
for (const rel of FILES) {
    const s = path.join(ROOT, rel.replace(/\//g, path.sep));
    if (!fs.existsSync(s)) {
        skipped.push(rel);
        continue;
    }
    const d = path.join(DST, rel.replace(/\//g, path.sep));
    fs.mkdirSync(path.dirname(d), { recursive: true });
    fs.copyFileSync(s, d);
    total += fs.statSync(d).size;
    n++;
}

const report = [
    "dir    : " + DST,
    "files  : " + n,
    "bytes  : " + total,
    "skipped: " + (skipped.length ? skipped.join(", ") : "无"),
].join("\n");
fs.writeFileSync(path.join(ROOT, "_backup.log"), report);
console.log(report);
