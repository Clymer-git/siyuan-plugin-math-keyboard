/**
 * 打包 package.zip（与 vite-plugin-zip-pack 的产物结构对齐）
 *
 * 规则：
 *   - 以 dist/ 为根，**不带** `dist/` 前缀（思源要求包内直接是 index.js / plugin.json ...）
 *   - 路径分隔符统一为正斜杠
 *   - 目录条目保留（与历史包一致：fonts/、i18n/ 各有一条目录项）
 *
 * 用法：node scripts/pack-zip.cjs
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");
const ZIP = path.join(ROOT, "package.zip");

const JSZip = require(path.join(ROOT, "node_modules", "jszip"));

// 收集 dist 下全部文件（相对路径，正斜杠）
const files = [];
(function walk(d, rel) {
    for (const name of fs.readdirSync(d).sort()) {
        const s = path.join(d, name);
        const r = rel ? rel + "/" + name : name;
        if (fs.statSync(s).isDirectory()) walk(s, r);
        else files.push(r);
    }
})(DIST, "");

const zip = new JSZip();
for (const r of files) {
    zip.file(r, fs.readFileSync(path.join(DIST, r.replace(/\//g, path.sep))));
}

zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 9 },
    platform: "DOS",
})
    .then((buf) => {
        fs.writeFileSync(ZIP, buf);
        const msg =
            "files packed : " + files.length + "\npackage.zip  : " + buf.length + " bytes\nDONE\n";
        // 同时落盘一份日志：本机沙盒会把 node 的 console 输出吃掉，
        // 连续跑多个 node 命令时还可能踩到提前退出，靠这个文件确认到底有没有打包成功。
        fs.writeFileSync(path.join(ROOT, "_pack.log"), msg);
        console.log(msg);
    })
    .catch((e) => {
        fs.writeFileSync(path.join(ROOT, "_pack.log"), "PACK ERROR: " + (e && e.stack ? e.stack : e));
        process.exitCode = 1;
    });
