import type { Plugin } from "siyuan";
import { MathfieldElement } from "mathlive";
import pkg from "../plugin.json";

export interface RuntimeMark {
    /** 本次真正被执行的构建版本。 */
    version: string;
    /** 插件 onload 的时刻（ISO）。 */
    loadedAt: string;
    /** 页面上是否已经注册过公式组件。 */
    mathFieldRegistered: boolean;
    /** 已注册的公式组件是否来自本次构建；false 说明同页存在旧版组件。 */
    mathFieldFromThisBuild: boolean;
    /** 同页存在旧版公式组件：必须重启思源后新版才能完整接管。 */
    stale: boolean;
    virtualKeyboardPresent: boolean;
    userAgent: string;
}

/**
 * 记录并返回本次真正被执行的构建版本。
 *
 * 浏览器里 `<math-field>` 只能注册一次：覆盖安装新版后重载插件时，新版会带着
 * 一套新的公式组件与全局键盘进入页面，但已注册的组件仍属于旧构建，于是新旧并存，
 * 新版的键盘布局、字体目录与渲染钩子都落在新对象上，界面仍由旧组件驱动 —— 表现就是
 * 「装了新版却没生效」，只有重启后页面与注册表重建才能让新版接管。
 *
 * 这里在 onload 时做一次只读比对并写入插件存储 runtime.json，供外部核验；
 * `stale` 为 true 时由调用方给出「需重启」的明确提示。标记不参与任何业务逻辑。
 */
export function writeRuntimeMark(plugin: Plugin): RuntimeMark | null {
    try {
        const registered = (window as any).customElements?.get?.("math-field");
        const fromThisBuild = registered === MathfieldElement;
        const mark: RuntimeMark = {
            version: (pkg as any).version,
            loadedAt: new Date().toISOString(),
            mathFieldRegistered: !!registered,
            mathFieldFromThisBuild: fromThisBuild,
            stale: !!registered && !fromThisBuild,
            virtualKeyboardPresent: !!(window as any).mathVirtualKeyboard,
            userAgent: navigator.userAgent,
        };
        void (plugin as any).saveData?.("runtime.json", JSON.stringify(mark));
        return mark;
    } catch (e) {
        // 标记失败不得影响插件运行。
        return null;
    }
}
