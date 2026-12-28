/**
 * 公式会话持久化的纯辅助函数：字段转义、公式宿主查找、外层 Protyle 解析、
 * 事务宿主定位与「改动前 HTML」构造。不持有会话闭包状态。
 */

export const escDecode = (s: string) =>
    s
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&");

export const escAttr = (s: string) =>
    s.replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

    // 公式节点的选择器有三档，按「可靠性」从高到低：
    //   1. data-subtype="math"      —— 思源自己的判据（mathRender.ts:29）
    //   2. data-type~="inline-math" —— Lute 输出的行级公式标记
    //   3. .katex                   —— KaTeX 渲染出的根节点
    // 第 3 档是 v0.2.8 新加的兜底：移动端表格单元格里的行级公式在**部分状态**下
    // 会丢掉前两个属性（v0.2.7 日志里的 `nm=0 all=3` 就是这种现象 —— 单元格里
    // 明明画着公式，`[data-subtype="math"]` 却一个都查不到）。KaTeX 只要渲染了
    // 就一定在，所以从 `.katex` 反推它包着的那个 span 最稳。
export const MATH_SEL =
        '[data-type~="inline-math"], [data-subtype="math"], [data-type~="NodeMathBlock"]';
    /** 从 .katex 反推出的公式宿主元素（行级公式的外层 span） */
export const katexHost = (k: Element): HTMLElement => {
        let node: Element | null = k;
        for (let i = 0; i < 3 && node; i++) {
            if (node.hasAttribute && node.hasAttribute("data-content")) {
                return node as HTMLElement;
            }
            if (
                node.matches &&
                node.matches(MATH_SEL) &&
                node !== k
            ) {
                return node as HTMLElement;
            }
            node = node.parentElement;
        }
        // 走到头也没找到带 data-content 的宿主：退回 .katex 的直接父元素
        return ((k.parentElement || k) as HTMLElement) || (k as HTMLElement);
    };
export const mathNodesIn = (root: ParentNode | null): HTMLElement[] => {
        if (!root) {
            return [];
        }
        const out: HTMLElement[] = [];
        const seen = new Set<Element>();
        const push = (el: Element | null) => {
            if (!el || seen.has(el)) {
                return;
            }
            seen.add(el);
            out.push(el as HTMLElement);
        };
        try {
            (Array.from(root.querySelectorAll(MATH_SEL)) as Element[]).forEach(
                push
            );
            (
                Array.from(root.querySelectorAll(".katex")) as Element[]
            ).forEach(k => push(katexHost(k)));
        } catch (e) {
            // ignore
        }
        return out;
    };

/** showRender 提供 IProtyle 数据对象；updateTransactionElement 属于 getInstance() 返回的外层 Protyle。 */
export function resolveOuterProtyle(model: any): any {
    let pr = model;
    try {
        if (model && typeof model.getInstance === "function") {
            pr = model.getInstance();
        }
    } catch (e) {
        pr = null;
    }
    return pr;
}

export function resolveTransactionHost(node: HTMLElement): HTMLElement | null {
    return (
        (node.closest('[data-type="NodeTable"]') as HTMLElement | null) ||
        (node.closest("[data-node-id]") as HTMLElement | null)
    );
}

/** 从当前宿主克隆一份，把目标公式子节点恢复成上一笔已提交值，作为事务 oldHTML。 */
export function buildOldTxnHtml(host: HTMLElement, node: HTMLElement, lastTxnLatex: string): string | null {
    const oldHost = host.cloneNode(true) as HTMLElement;
    const path: number[] = [];
    let cur: HTMLElement | null = node;
    while (cur && cur !== host) {
        const parent = cur.parentElement;
        if (!parent) {
            return null;
        }
        path.unshift(Array.prototype.indexOf.call(parent.children, cur));
        cur = parent;
    }
    let oldNode: Element = oldHost;
    for (const index of path) {
        const next = oldNode.children[index];
        if (!next) {
            return null;
        }
        oldNode = next;
    }
    oldNode.setAttribute("data-content", escAttr(lastTxnLatex));
    return oldHost.outerHTML;
}
