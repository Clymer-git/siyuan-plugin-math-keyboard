import { MathfieldElement } from "mathlive";

/**
 * 只读自检：页面上已注册的公式组件是否来自本次构建。
 *
 * 浏览器里 `<math-field>` 只能注册一次，且注册后不能撤销或覆盖。覆盖安装新版后
 * 重载插件时，新版会带着一套新的公式组件与全局键盘进入页面，但注册表里仍是旧组件，
 * 页面上已有的公式输入框也仍由旧组件构造 —— 新旧并存，新版的键盘布局、字体目录与
 * 渲染钩子都落在没人用的新对象上，界面仍由旧组件驱动，表现为「装了新版却没生效」。
 * 只有重启后页面与注册表重建，新版才能完整接管。
 *
 * 返回 true 表示同页仍存在旧版组件，调用方应提示用户重启思源。
 * 本函数只读，不写任何文件，不参与业务逻辑。
 */
export function hasStaleFormulaComponent(): boolean {
    try {
        const registered = (window as any).customElements?.get?.("math-field");
        return !!registered && registered !== MathfieldElement;
    } catch (e) {
        // 自检失败不得影响插件加载。
        return false;
    }
}
