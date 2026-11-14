/**
 * 虚拟键盘布局配置。
 *
 * numeric / symbols / greek 为 MathLive 官方内置布局；
 * alphabetic（字母）改为自定义 4 行布局（去掉内置布局的第 1 行数字键，见下）；
 * 最后追加自定义「结构」页，放带 #? 占位符的公式模板键。
 */

/** 字母键：label 小写，shift 大写，hide-shift 隐藏 shift 角标（字母 shift 即大写） */
const letterKey = (k: string) => ({
    label: k,
    class: "hide-shift",
    shift: { label: k.toUpperCase() },
});

/**
 * 自定义「字母」布局（QWERTY，4 行，无数字行）。
 * MathLive 内置 alphabetic 是 5 行（含第 1 行数字键 1-0），比其它键盘（4 行）多一行。
 * 在移动端「底部挂载」模式下，切换键盘导致的高度突变会让 WebView 重新 focus
 * 编辑区（protyle-wysiwyg），唤醒系统键盘。数字键在数字键盘里已有，这里去掉
 * 数字行统一为 4 行，使各键盘高度一致、切换不触发系统键盘。
 */
const ALPHABETIC_LAYOUT: any = (() => {
    const rows: any[][] = [];
    // QWERTY 三行字母（模板符号：^=shift 键, ~=backspace, 空格=分隔符）
    const template = ["qwertyuiop", " asdfghjkl ", "^zxcvbnm~"];
    for (const templateRow of template) {
        const row: any[] = [];
        for (const k of templateRow) {
            if (/[a-z]/.test(k)) {
                row.push(letterKey(k));
            } else if (k === "~") {
                row.push("[backspace]");
            } else if (k === "^") {
                row.push("[shift]");
            } else if (k === " ") {
                row.push("[separator-5]");
            }
        }
        rows.push(row);
    }
    // 功能键行（与 MathLive alphabetic 一致）
    rows.push([
        "[-]",
        "[+]",
        "[=]",
        { label: " ", width: 1.5 },
        { label: ",", shift: ";", variants: ".", class: "hide-shift" },
        "[.]",
        "[left]",
        "[right]",
        { label: "[action]", width: 1.5 },
    ]);
    return {
        label: "abc",
        tooltip: "Alphabetic",
        rows,
    };
})();

const STRUCTURE_LAYOUT: any = {
    label: "结构",
    tooltip: "Structures",
    rows: [
        [
            // 基础结构 + 上下标 + 上下标模板
            { latex: "\\frac{#@}{#?}" },
            { latex: "\\dfrac{#@}{#?}" },
            { latex: "\\sqrt{#?}" },
            { latex: "\\sqrt[#?]{#?}" },
            { latex: "#@^{#?}" },
            { latex: "#@_{#?}" },
            { latex: "#@_{#?}^{#?}" },
            // 预格式化的下标/上标模板：用 \phantom{+} / \phantom{-} 给数字预留位置
            // （常见于化学式 H₂O、上下标符号等场景）。用 #? 让占位符渲染成蓝色框
            { latex: "#?_{\\phantom{+}0}^{#?}" },
            { latex: "#?_{#?}^{\\phantom{-}0}" },
        ],
        [
            // 大运算符
            { latex: "\\sum_{#?}^{#?}", class: "small" },
            { latex: "\\prod_{#?}^{#?}", class: "small" },
            { latex: "\\int_{#?}^{#?}", class: "small" },
            { latex: "\\iint_{#?}", class: "small" },
            { latex: "\\oint", class: "small" },
            { latex: "\\lim_{#?\\to#?}", class: "small" },
            { latex: "\\binom{#?}{#?}", class: "small" },
        ],
        [
            // 对数与修饰符
            { latex: "\\log_{#?}#@", class: "small" },
            { latex: "\\ln#@" },
            { latex: "\\lg#@" },
            { latex: "\\vec{#@}" },
            { latex: "\\hat{#@}" },
            { latex: "\\overline{#@}" },
            { latex: "\\underline{#@}" },
        ],
        [
            // 矩阵类（用 label 文字）+ 行首方向键 + 行尾删除键
            "[left]",
            "[right]",
            { latex: "\\begin{pmatrix}#?\\end{pmatrix}", label: "(▦)" },
            { latex: "\\begin{bmatrix}#?\\end{bmatrix}", label: "[▦]" },
            { latex: "\\begin{vmatrix}#?\\end{vmatrix}", label: "|▦|" },
            { latex: "\\begin{cases}#?\\end{cases}", label: "{▦" },
            { latex: "\\begin{aligned}#?\\end{aligned}", label: "≡" },
            { label: "[backspace]", width: 2 },
        ],
    ],
};

export const KEYBOARD_LAYOUTS: any[] = [
    "numeric",
    "symbols",
    ALPHABETIC_LAYOUT,
    "greek",
    STRUCTURE_LAYOUT,
];
