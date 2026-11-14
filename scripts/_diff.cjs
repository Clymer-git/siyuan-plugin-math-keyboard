// 逐行 diff：输出到文件，避免 PowerShell 管道编码问题
const fs = require("fs");
const a = fs.readFileSync(process.argv[2], "utf8").split(/\r?\n/);
const b = fs.readFileSync(process.argv[3], "utf8").split(/\r?\n/);
const out = [];
out.push(`A(旧) = ${process.argv[2]}  ${a.length} 行`);
out.push(`B(新) = ${process.argv[3]}  ${b.length} 行`);
out.push("");
// 简单 LCS diff（文件不大，O(n*m) 可接受）
const n = a.length, m = b.length;
const dp = new Uint16Array((n + 1) * (m + 1));
const W = m + 1;
for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
        dp[i * W + j] = a[i] === b[j]
            ? dp[(i + 1) * W + j + 1] + 1
            : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
    }
}
let i = 0, j = 0, add = 0, del = 0;
while (i < n && j < m) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) {
        out.push(`- ${i + 1}: ${a[i]}`); del++; i++;
    } else {
        out.push(`+ ${j + 1}: ${b[j]}`); add++; j++;
    }
}
while (i < n) { out.push(`- ${i + 1}: ${a[i]}`); del++; i++; }
while (j < m) { out.push(`+ ${j + 1}: ${b[j]}`); add++; j++; }
out.unshift(`新增 ${add} 行 / 删除 ${del} 行`, "");
fs.writeFileSync(process.argv[4], out.join("\n"), "utf8");
console.log(`ok add=${add} del=${del} -> ${process.argv[4]}`);
