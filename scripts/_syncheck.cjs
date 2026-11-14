// 语法粗检：去掉注释与字符串后统计括号配平；并检查代码位置是否有全角字符
const fs = require("fs");
const file = process.argv[2];
const src = fs.readFileSync(file, "utf8");
let out = [];
let i = 0,
  n = src.length,
  str = null,
  line = false,
  block = false,
  esc = false,
  codeChars = [];
// 简易 tokenizer：只处理 // /* */ ' " `
while (i < n) {
  const c = src[i];
  const c2 = i + 1 < n ? src[i + 1] : "";
  if (line) {
    if (c === "\n") line = false;
    i++;
    continue;
  }
  if (block) {
    if (c === "*" && c2 === "/") {
      block = false;
      i += 2;
      continue;
    }
    i++;
    continue;
  }
  if (str) {
    if (esc) {
      esc = false;
      i++;
      continue;
    }
    if (c === "\\") {
      esc = true;
      i++;
      continue;
    }
    if (c === str) str = null;
    i++;
    continue;
  }
  if (c === "/" && c2 === "/") {
    line = true;
    i += 2;
    continue;
  }
  if (c === "/" && c2 === "*") {
    block = true;
    i += 2;
    continue;
  }
  if (c === '"' || c === "'" || c === "`") {
    str = c;
    i++;
    continue;
  }
  codeChars.push({ ch: c, idx: i });
  i++;
}
const counts = {};
for (const { ch } of codeChars) counts[ch] = (counts[ch] || 0) + 1;
const pairs = [
  ["(", ")"],
  ["{", "}"],
  ["[", "]"],
];
for (const [a, b] of pairs) {
  out.push(`${a}${b} = ${counts[a] || 0}/${counts[b] || 0} ${(counts[a] || 0) === (counts[b] || 0) ? "OK" : "MISMATCH"}`);
}
// 代码位置的全角字符
const full = [];
for (const { ch, idx } of codeChars) {
  const code = ch.charCodeAt(0);
  if (
    (code >= 0xff01 && code <= 0xff5e) ||
    (code >= 0x3000 && code <= 0x303f) ||
    code === 0x201c ||
    code === 0x201d ||
    code === 0x2018 ||
    code === 0x2019
  ) {
    const ln = src.slice(0, idx).split("\n").length;
    full.push(`line ${ln}: U+${code.toString(16)} ${ch}`);
  }
}
out.push("fullwidth-in-code = " + full.length);
full.slice(0, 20).forEach((f) => out.push("  " + f));
out.push("bytes = " + Buffer.byteLength(src, "utf8"));
out.push("lines = " + src.split("\n").length);
fs.writeFileSync(process.argv[3], out.join("\n"), "utf8");
console.log(out.join("\n"));
