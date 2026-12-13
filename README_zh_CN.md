# 公式键·鲤跃（Math Keyboard）

> 🎯 告别手写 LaTeX，用虚拟键盘可视化输入数学公式。
> 点击已有公式块或新建公式块，即可弹出计算器式数学键盘。分式、根式、矩阵、积分求和等符号点选录入，内容实时回写文档，**桌面端、移动端全部支持**。

## 更新记录

**1.1.0-beta.9** · 2026-12-14

- 新增：适配思源 3.9 移动端公式抽屉，点击或新建公式块时可在抽屉内直接编辑。
- 新增：公式抽屉顶部支持「公式键盘 / 系统输入法」自由切换。
- 新增：公式抽屉提供从剪贴板粘贴和公式菜单入口。
- 新增：确认或关闭公式抽屉时保存内容，取消时放弃修改。
- 优化：移动端设置界面精简，只保留诊断记录与移动端操作说明。
- 优化：升级 MathLive 到 0.111.4。
- 优化：Shift 与退格键帽改用统一矢量图标，显示更稳定。

📖 [查看完整更新日志 (CHANGELOG.md)](https://github.com/Clymer-git/siyuan-plugin-math-keyboard/blob/main/CHANGELOG.md)

## 功能特性

- ✨ 开箱即用：点击 / 新建公式块自动唤起键盘，无需额外配置
- ⌨️ 可视化点按插入分式、根式、上下标、积分求和、矩阵，占位符自动定位输入点
- 🔄 **可视化界面 ↔ LaTeX 源码双向实时同步**，两种编辑模式无缝切换
- 📱 适配思源 3.9 移动端公式抽屉，可在公式键盘与系统输入法之间自由切换；确认或关闭抽屉保存，取消放弃修改
- 🎨 自动跟随思源笔记深浅色主题

## 兼容性

- 思源笔记 3.9.0 及以上版本
- 当前测试版本：`1.1.0-beta.9`
- 移动端覆盖安装本地内测包后需要重启思源 APP 才会加载新代码；禁用再启用不能替代重启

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
