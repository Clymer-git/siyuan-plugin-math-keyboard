# 公式键·鲤跃（Math Keyboard）

> 🎯 告别手写 LaTeX，用虚拟键盘可视化输入数学公式。
> 点击已有公式块或新建公式块，即可弹出计算器式数学键盘。分式、根式、矩阵、积分求和等符号点选录入，内容实时回写文档，**桌面端、移动端全部支持**。

## 更新记录

**1.2.0-beta.26** · 2026-12-27

- 新增：覆盖安装新版后若检测到页面上仍是旧版公式组件，会明确提示「重启思源后新版才会完全生效」。
- 优化：插件卸载时彻底撤销全部全局补丁与键盘布局，并清理残留的公式输入容器，避免重载后新旧叠加。
- 新增：本地公式识别，支持选图、拖图与 Ctrl+V 粘贴，识别结果可复制 LaTeX、写入当前公式或插入公式块；图片仅用于当次识别，不保存记录。
- 优化：内置 Texo 识别模型与推理运行时，识别全程在本机完成，无需 Python、外置服务或联网下载。
- 优化：桌面端公式键盘编辑工具栏统一为撤销、重做、粘贴，并抑制重绘闪烁；中英文界面文案统一。

📖 [查看完整更新日志 (CHANGELOG.md)](https://github.com/Clymer-git/siyuan-plugin-math-keyboard/blob/main/CHANGELOG.md)

## 功能特性

- ✨ 开箱即用：点击 / 新建公式块自动唤起键盘，无需额外配置
- ⌨️ 可视化点按插入分式、根式、上下标、积分求和、矩阵，占位符自动定位输入点
- 🔄 **可视化界面 ↔ LaTeX 源码双向实时同步**，两种编辑模式无缝切换
- 📱 适配思源 3.9 移动端公式抽屉，可在公式键盘与系统输入法之间自由切换；确认或关闭抽屉保存，取消放弃修改
- 🎨 自动跟随思源笔记深浅色主题

## 兼容性

- 思源笔记 3.9.0 及以上版本
- 当前测试版本：`1.2.0-beta.26`
- 移动端覆盖安装本地内测包后需要重启思源 APP 才会加载新代码；禁用再启用不能替代重启

## 公式识别

- PC 端入口位于公式输入框内的键盘开关旁，支持选择图片、拖拽和 Ctrl+V 粘贴；移动端在「公式键盘 / 公式识别 / 系统输入法」标签中切换，可上传手机中的公式截图。识别结果可写入当前公式并返回键盘调整。
- 插件内置 Texo FP32 ONNX 模型（约 80MB）、分词器与 Transformers.js 推理运行时，在 PC 和移动端的 Web Worker 中本地完成识别；无需 Python、外置服务、模型目录配置或联网下载。
- 识别结果可编辑、复制 LaTeX、预览并插入公式块。
- 图片仅用于当次识别，换图、完成、失败或关闭面板时立即释放，不保存图片、Base64 或识别历史。

## 链接

- 仓库：https://github.com/Clymer-git/siyuan-plugin-math-keyboard
- 作者：[Clymer-git](https://github.com/Clymer-git)

## 构建

```bash
npm install
npm run build   # 产出 dist/ 与 package.zip
```

## 致谢与参考

- 插件模板：https://github.com/siyuan-note/plugin-sample-vite-svelte
- MathLive：https://github.com/arnog/mathlive
- Texo 模型与 Web 推理实现（AGPL-3.0）：https://github.com/alephpi/Texo 、https://github.com/alephpi/Texo-web
- Transformers.js：https://github.com/huggingface/transformers.js
- image-js：https://github.com/image-js/image-js

### 许可说明

本插件主体代码以 MIT 许可发布（见 [LICENSE](LICENSE)）。内置 Texo 公式识别模型与 Texo-web 推理实现遵循 **AGPL-3.0**，其许可全文随包附于 `models/texo/LICENSE`；分发或使用内置识别功能时，请同时遵守该组件的 AGPL-3.0 许可条款。
