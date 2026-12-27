import type { Plugin } from "siyuan";
import { MathfieldElement } from "mathlive";
import pkg from "../plugin.json";

/**
 * 仅用于验证「安装新版后是否需要重启」：记录本次真正被执行的代码版本。
 *
 * 插件每次 onload 都会把当前运行的构建版本写进插件存储 runtime.json，
 * 外部可直接读取该文件判断窗口里跑的是哪一版代码；
 * 同时记录页面上已注册的公式组件是否来自本次构建，用来判断新旧组件是否并存。
 *
 * 只读检测 + 写一个标记文件，不参与任何业务逻辑，可随时删除本文件与调用点。
 */
export function writeRuntimeMark(plugin: Plugin) {
    try {
        const registered = (window as any).customElements?.get?.("math-field");
        const mark = {
            version: (pkg as any).version,
            loadedAt: new Date().toISOString(),
            mathFieldRegistered: !!registered,
            mathFieldFromThisBuild: registered === MathfieldElement,
            virtualKeyboardPresent: !!(window as any).mathVirtualKeyboard,
            userAgent: navigator.userAgent,
        };
        void (plugin as any).saveData?.("runtime.json", JSON.stringify(mark));
    } catch (e) {
        // 标记失败不得影响插件运行。
    }
}
