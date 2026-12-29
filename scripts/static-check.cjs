/**
 * 静态防回归约束。
 *
 * 锁定共享单层钩子、会话代次、深度焦点、表格定位、正式事务、
 * 可选诊断生命周期等「改回去就会复发」的结构边界。
 */
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8").replace(/\r\n/g, "\n");
const mathliveSrc = read("src/mathlive.ts");
const imeGuardSrc = read("src/math/ime-guard.ts");
const toolbarHooksSrc = read("src/math/toolbar-hooks.ts");
const panelPositionSrc = read("src/math/panel-position.ts");
const sessionPersistenceSrc = read("src/math/session-persistence.ts");
const src = [mathliveSrc, imeGuardSrc, toolbarHooksSrc, panelPositionSrc, sessionPersistenceSrc].join("\n");
const diag = read("src/diag.ts");
const settings = read("src/settings.ts");
const index = read("src/index.ts");
const plugin = JSON.parse(fs.readFileSync(path.join(root, "plugin.json"), "utf8"));
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const mobile = read("src/mobile.ts");
const ocr = read("src/ocr.ts");
const ocrLocal = read("src/ocr-local.ts");
const ocrWorker = read("src/ocr-worker.ts");
const sessionScope = read("src/session-scope.ts");
const changelog = read("CHANGELOG.md");
const changelogEn = read("CHANGELOG_en.md");
const readme = read("README.md");
const readmeZh = read("README_zh_CN.md");
const licenseText = read("LICENSE");
const modelLicense = read("models/texo/LICENSE");
const viteConfig = read("vite.config.ts");
const i18nZh = JSON.parse(fs.readFileSync(path.join(root, "public", "i18n", "zh_CN.json"), "utf8"));
const i18nEn = JSON.parse(fs.readFileSync(path.join(root, "public", "i18n", "en_US.json"), "utf8"));

const count = (re) => (src.match(re) || []).length;

const checks = [
    ["plugin.json 版本为 1.2.2-beta.2", plugin.version === "1.2.2-beta.2"],
    ["plugin.json 最低兼容版本为 3.8.12", plugin.minAppVersion === "3.8.12"],
    ["介绍页兼容性说明与 plugin.json 一致", readmeZh.includes("思源笔记 3.8.12 及以上版本") && readme.includes("SiYuan 3.8.12 or later")],
    ["介绍页版本标注与 plugin.json 一致", readmeZh.includes("`" + plugin.version + "`") && readme.includes("`" + plugin.version + "`")],
    ["plugin.json 与 package.json 版本一致", plugin.version === pkg.version],
    ["diag 版本与 plugin.json 一致", diag.includes(`const DIAG_VERSION = "${plugin.version}";`)],
    ["诊断默认关闭且纳入设置归一化", /diagnosticsEnabled: false/.test(settings) && /diagnosticsEnabled: raw\.diagnosticsEnabled === true/.test(settings)],
    ["设置先于公式运行时加载", index.indexOf("await loadSettings(this)") < index.indexOf("initMathLive(")],
    ["诊断按设置差异即时启停", index.includes("previous.diagnosticsEnabled !== settings.diagnosticsEnabled") && index.includes("installDiagnostics(getSettings)") && index.includes("uninstallDiagnostics()")],
    ["诊断面板显式挂载且无 DOM 扫描注入", settings.includes("mountDiagnosticsPanel(diagSlot)") && !diag.includes("scanSettings")],
    ["诊断事件使用统一协议表", diag.includes("const DIAG_RELAY_EVENTS") && diag.includes("Object.entries(DIAG_RELAY_EVENTS)")],
    ["诊断监听器与轮询可注销", diag.includes("const disposers") && diag.includes("window.clearInterval(tickTimer)") && diag.includes("export function uninstallDiagnostics")],
    ["关闭诊断后不产生采集开销", src.includes('if (!getSettings().diagnosticsEnabled) {\n        return;\n    }\n    try {\n        document.dispatchEvent') && diag.includes("if (!installed)")],
    ["切换诊断不重置公式会话", index.includes("previous.manualCloseKeyboard !== settings.manualCloseKeyboard") && index.includes("previous.keyboardPlacement !== settings.keyboardPlacement") && !/diagnosticsEnabled[\s\S]{0,180}disposeMathKeyboard/.test(index)],
    ["showRender 原型只包一次", count(/\(proto as any\)\.showRender = patchedShowRender/g) === 1 && src.includes("sharedToolbarPrototypePatches.set(proto, prototypePatch)")],
    ["setInlineMark 原型只包一次", count(/\(proto as any\)\.setInlineMark = patchedSetInlineMark/g) === 1],
    ["没有跨会话 capture", !src.includes("activeShowCapture")],
    ["没有旧的 resumeInput 三段补丁", !src.includes('resumeInput("hold0")')],
    ["会话代次写入保护在位", src.includes("if (sessionId !== mathSessionSeq)")],
    ["共享钩子在面板监视之前安装", src.indexOf("installSharedToolbarHooks();") < src.indexOf("installPanelWatcher();")],
    ["close-hold 后有看护窗口", src.includes("const startResume") && src.includes("resumeUntil = Date.now() + 4000")],
    ["看护会补回关闭回调", src.includes("const ensureCloseCb")],
    ["看护会撤掉祖先 fn__none", src.includes("const unhidePanel")],
    ["焦点丢失后按 80ms 重试", src.includes("resumeTimer = setInterval(") && /\}, 80\);/.test(src)],
    ["焦点分层恢复到 Shadow DOM 输入接收元素", src.includes("const forceFocusField") && src.includes("const hasDeepFieldFocus") && src.includes(".ML__keyboard-sink, [part='keyboard-sink'], textarea")],
    ["救不回焦点就重绑键盘", src.includes('rebindKeyboard("end")') && src.includes('rebindKeyboard("lost")')],
    ["按虚拟键盘时焦点真丢了才补救", src.includes('retargetKeyboard("tap")') && !src.includes("if (isMobile && sessionActive && sessionId === mathSessionSeq) {")],
    ["公式面板留显式标记", src.includes('setAttribute("data-mk-math", "1")')],
    ["WebView 可聚焦延迟恢复", src.includes('restoreFocusable("deferred")')],
    ["focusout 兜底监听存在", src.includes('document.addEventListener("focusout", onFieldBlur, true)')],
    ["点选单元格优先于残留选区", toolbarHooksSrc.includes("t - shared.lastCellAt < 20000 && valid(shared.lastCellEl)")],
    ["选区与点选不一致时会搬到目标格", src.includes('"rec " + (startCell ? sharedCellDesc(block, startCell) : "out")')],
    ["表格重渲染后按块 id + 序号找回", toolbarHooksSrc.includes("shared.lastCellBlockId === (block.getAttribute(\"data-node-id\") || \"\")")],
    ["show 日志带 tap= 便于对照", src.includes('" tap=" + tapCell')],
    ["close-hold 记录调用栈", src.includes('"len=" + lastLatex.length + " " + shortStack()')],
    ["没有遗留的第二套单元格定位", !src.includes("const pickTargetCell =")],
    /* ── v0.4.6：快捷工具条不算「外部点击」+ 按键哨兵 ───────────────── */
    ["伴随 UI（快捷工具条）选择器存在", src.includes("const COMPANION_UI_SELECTOR") && src.includes("#syMobileToolbarSheet")],
    ["伴随 UI 用前缀通配覆盖整个面板", src.includes('"[class*=\'sy-mb\']"') || src.includes("[class*='sy-mb']")],
    ["伴随 UI 判定函数存在", src.includes("function isCompanionUi(")],
    ["点面板外关键盘时豁免工具条", src.includes("!t || !t.closest || isCompanionUi(t)") && src.includes("const inPanel =")],
    ["外部手势判定里工具条算 UI", src.includes("const inCompanion = !inKb && isCompanionUi(t)")],
    ["假 click 拦截放行工具条", src.includes("t.closest(COMPANION_UI_SELECTOR)")],
    ["看护只让位给工具条里的输入控件", src.includes("if (ae0 && isCompanionEditable(ae0))") && src.includes("function isCompanionEditable(")],
    ["按键哨兵按 500ms 巡检", src.includes("sentinelTimer = setInterval(") && src.includes("}, 500);")],
    ["丢键先重定向再重绑键盘", src.includes('retargetKeyboard("lost" + lostStreak)') && src.includes('rebindKeyboard("lost")')],
    ["键盘挂载后钉住编辑目标", src.includes('retargetKeyboard("show")')],
    ["旧会话不再关掉新会话的键盘", src.includes("if (sessionId === mathSessionSeq) {\n                try {\n                    vk.hide();")],
    ["新建公式会清掉残留 textarea", src.includes('"mk:stale-ta"')],
    /* ── v0.4.7：按键不上屏的兜底 ─────────────────────────────────── */
    ["键盘命中判定认 MathLive 多层壳", src.includes('t.closest(".MLK__keyboard")')],
    /* v0.5.0：按键补救拆成两层 —— 先纯 focus（零副作用），救不回来才动 DOM。
       纯 focus 那条**不能节流**，否则连按时第 2、3 下仍然落空。 */
    ["按键盘时无节流校准焦点", src.includes('if (!forceFocusField()) {') && src.includes('retargetKeyboard("tap")') && !src.includes("Date.now() - lastTapRetargetAt > 300")],
    ["焦点校准有日志出口", src.includes('"mk:key-fix"') && diag.includes('"mk:key-fix":')],
    ["键盘可见性同时认多层与 vk.visible", src.includes('".ML__keyboard, .MLK__keyboard, [part=\'keyboard\'], .MLK__layer"') || src.includes("MLK__keyboard")],
    ["哨兵跳过时会留痕", src.includes('"mk:key-tick"')],
    /* ── v0.4.8：从源头掐掉「键盘自动收起」 ──────────────────────── */
    ["manual 策略属性与 attribute 双写", src.includes("math-virtual-keyboard-policy") && src.includes('mathVirtualKeyboardPolicy = "manual"')],
    /* v0.5.0：v0.4.8 那道「会话期拒绝一切 hide」的总闸已删除 ——
       它连键盘自己的折叠按钮一起拒掉了。这里改成反向断言：必须不再有总闸，
       只保留收 IME 假点击用的 guardUntil 窗口。 */
    ["不再拦截第三方收键盘（折叠键可用）", !src.includes("sessionGuard") && !src.includes("veto-hide")],
    ["只保留收 IME 窗口内的 hide 拦截", imeGuardSrc.includes("if (now() < guardUntil && !shared.forceVkHide && !isBlockMenuSwitch()) {")],
    ["focusout 不再重绑键盘", !src.includes('rebindKeyboard("blur")')],
    ["重绑节流 1.5s", src.includes("lastRebindAt < 1500")],
    /* v0.5.1：setWebViewFocusable(true) 会清掉正落在 math-field 上的 DOM 焦点
       （日志 +45502 g:focusable → +45503 fo math-field）。还完必须当场校验并补回。 */
    ["还焦点后校验并补回", src.includes('dbg("focusable-back"') && src.includes("MathLive 的字段在 focus 状态没复位时会「假接受」")],
    ["新增事件码都有日志出口", diag.includes('"mk:key-lost":') && diag.includes('"mk:input-rebind":') && diag.includes('"mk:session":')],
    /* ── v0.4.9：别把「公式会话」的判据留在别人的工具栏上 ──────────── */
    ["收尾时按补丁身份回收共享关闭回调", src.includes("const ownedClosePatches") && src.includes("for (const patch of ownedClosePatches)") && src.includes("restoreForMathRebuild") && src.includes("? patch.original") && !src.includes("sharedCloseCallbacks.add(cur)")],
    ["转发块捷坞的键盘决策", diag.includes('"sy-mb:kb": "mb"')],
    /* v0.5.2：宿主 activeElement 不等于 MathLive 可接收按键；必须 deep focus。 */
    ["焦点判定要求 Shadow DOM 内部聚焦", src.includes("document.activeElement === mf && !!mf.shadowRoot?.activeElement")],
    ["移动端交接聚焦 keyboard-sink", src.includes("const focused = forceFocusField();") && src.includes('mf.addEventListener("pointerdown", () => forceFocusField())')],
    ["重钉目标不无条件重建键盘 DOM", src.includes("if (svk.container !== kbContainer)")],
    ["焦点日志包含 deep/sink/hf 实况", src.includes('" deep=" + (hasDeepFieldFocus() ? 1 : 0)')],
    /* v0.5.3：插入公式块后无需再手点可视化输入框。 */
    ["自动聚焦同步 MathLive 内部焦点态", src.includes('(mf as any).focus({ preventScroll: true });')],
    ["新公式自动放置首光标", src.includes('mf.executeCommand("moveToMathfieldEnd")') && src.includes("let initialCaretPending = !lastLatex")],
    ["插入收尾后仅在需要时补聚焦", src.includes('handoffMobileFocus("480")') && src.includes("if (initialCaretPending || !hasDeepFieldFocus())")],
    ["自动聚焦结果有日志出口", src.includes('"mk:autofocus"') && diag.includes('"mk:autofocus":')],
    /* v0.5.4：DOM 已更新不等于事务已落库，退出重进不能丢表格公式。 */
    ["分别记录 DOM 值与已提交事务值", src.includes("let lastTxnLatex = mathTarget ? escDecode(mathTarget.orig) : textarea.value")],
    ["DOM 已更新但事务未交时仍补交", src.includes("if (domAlreadyCurrent && lastTxnLatex === latex)") && src.includes("commitViaTransaction(node, latex, domAlreadyCurrent)")],
    ["强制事务使用克隆旧 HTML", src.includes("const oldHost = host.cloneNode(true) as HTMLElement") && src.includes('oldNode.setAttribute("data-content", escAttr(lastTxnLatex))')],
    ["退出时 lite 强制重放原生提交", src.includes('why === "hide" || why === "closed" || why === "cleanup"') && src.includes("showProtyle.lite && textarea.isConnected")],
    ["持久化结果有日志出口", src.includes('"mk:persist"') && diag.includes('"mk:persist":')],
    /* v0.5.5：showRender 给的是 IProtyle，必须经 getInstance 取得外层 Protyle。 */
    ["事务入口经 getInstance 解析外层实例", src.includes('typeof model.getInstance === "function"') && src.includes("pr = model.getInstance()")],
    ["事务提交覆盖公式块与行级公式宿主", src.includes("pr.updateTransactionElement(host, oldHTML)") && src.includes('node.closest(\'[data-type="NodeTable"]\')') && src.includes('node.closest("[data-node-id]")')],
    ["事务失败不再静默返回", src.includes('"mk:wb-txn"') && src.includes('"skip model="') && src.includes('"error " + String')],
    ["事务日志有诊断出口", diag.includes('"mk:wb-txn":')],
    /* v0.5.6 / v0.6.3：块菜单是全屏任务切换，公式键盘必须让位且不拦原生点击。 */
    ["块菜单打开前收起公式键盘", src.includes("function patchGutterMenuKeyboard()") && src.includes("patchGutterMenuKeyboard();") && src.includes('button.getAttribute("data-node-id")')],
    ["块菜单处理不误伤折叠与添加行", /type === "fold"[\s\S]{0,180}gutterPlusAfter/.test(src) && src.includes('type === "NodeAttributeViewRow"')],
    ["块菜单收起结果有日志出口", src.includes('"mk:gutter-kb"') && diag.includes('"mk:gutter-kb":')],
    /* v0.6.0：诊断成为可持久化的可选模块，清理路径不再含失效分支。 */
    ["移动端 textarea 清理完整还原 readonly", src.includes('textarea.removeAttribute("readonly")')],
    ["自建重注入任务可覆盖且次数有上限", src.includes("clearTimeout(reattachTimer)") && src.includes("reattachLeft--") && src.includes("reattachLeft = 3")],
    ["延迟重注入复核身份且不覆盖新会话", src.includes("lastInjection !== lj || activeCleanup") && src.includes("!isMathPanelTitle(panel)")],
    ["设置写入串行且旧代次不得回滚", settings.includes("settingsSaveQueue.then(write, write)") && settings.includes("revision === settingsRevision")],
    ["移动端每次默认渲染预览且不持久化视图", mobile.includes("let state: MobileState = createMobileState(false)") && mobile.includes('type: "RESET_FOR_OPEN"') && !mobile.includes("persistInputView") && !settings.includes("mobileInputView")],
    ["OCR 取消超时终止 Worker 且迟到结果按代次忽略", ocrLocal.includes("worker?.terminate()") && ocrLocal.includes("export function cancelLocalOcr()") && ocrLocal.includes("OcrTimeoutError") && ocr.includes("requestId !== requestSeq")],
    ["OCR 生成长度受控且不静默写入空结果", ocrWorker.includes("max_new_tokens: maxTokens") && ocrWorker.includes("if (!latex)")],
    ["移动端过渡意图队列与会话作用域关闭归零", mobile.includes("const requestTab =") && mobile.includes("isMobileTransitionBusy") && sessionScope.includes("export function createSessionScope") && src.includes("sessionScope.dispose()")],
    ["卸载后保存回调不得重启诊断", index.includes("private unloaded = false") && index.includes("if (this.unloaded)")],
    ["诊断协议包含 stale-ta 且移除无效 wb-poke", diag.includes('"mk:stale-ta": "stale-ta"') && !diag.includes("mk:wb-poke")],
    ["诊断包装停用时不强拆外层守卫", diag.includes("vkWrapToken.active = false") && diag.includes("wrappedVk.hide === vkWrappedHide") && diag.includes("const originalHide = vk.hide")],
    ["IME 诊断不再劫持全局日志数组", diag.includes('"mk:ime": "g"') && !diag.includes("__mkImeLog") && src.includes('emitDiag(\n            "mk:ime"')],
    ["最新设置保存失败回滚到最后成功落盘值", /if \(latest\) \{\s*setSettings\(persistedSettings\);/.test(settings) && settings.includes("persistedSettings = s")],
    /* v0.6.2：resize 型 IME 同样与公式键盘争用屏幕，必须在会话保护下收起。 */
    ["resize 型 IME 不再直接跳过", !src.includes("if (!imeOverlaysKeyboard())") && !src.includes('"skip-ime-resize"')],
    ["收起日志区分 resize 与 overlay", src.includes('" type=" + (imeOverlaysKeyboard() ? "overlay" : "resize")')],
    ["原生收 IME 前先布置面板保护", src.indexOf('armWindows(p, "collapse", 800, 1500)') > 0 && src.indexOf('armWindows(p, "collapse", 800, 1500)') < src.indexOf("bridge.hideKeyboard();")],
    ["收 IME 仍由 close-hold 防空公式误删", src.includes("if (isMobile && !allowSessionClose && !isBlockMenuSwitch())") && src.includes('startResume("hold")') && src.includes("return { handled: true };")],
    /* v0.6.3：块菜单间歇性重叠的三条竞态必须同时被覆盖。 */
    ["块标框线转发路径也被识别", src.includes('"protyle-gutters__line"') && src.includes('closest(".protyle-gutters")')],
    ["菜单入口覆盖 pointerdown/click/contextmenu", src.includes('["pointerdown", "click", "contextmenu"]') && src.includes("window.addEventListener(type, onGutterMenuGesture, true)")],
    ["异步块菜单 sheet 与 common-menu-open 均被观察", src.includes('"block-single"') && src.includes('"block-multi"') && src.includes('"commonMenu"') && src.includes('".b3-menu--sheet.b3-menu--fullscreen[data-name]"') && src.includes('"common-menu-open"')],
    ["块菜单切换可绕过 IME hide 拦截", imeGuardSrc.includes("!shared.forceVkHide && !isBlockMenuSwitch()") && mathliveSrc.includes("imeGuardShared.forceVkHide = true")],
    ["切换期间 IME 守卫与 close-hold 全部停手", src.includes("__mkCancelImeGuardForMenu") && src.includes("__mkResumeImeGuardAfterMenu") && /const collapse = \(p: HTMLElement, why: string\) => \{\s*if \(isBlockMenuSwitch\(\)/.test(src) && /const watchPanel = \(p: HTMLElement\) => \{\s*if \(isBlockMenuSwitch\(\)/.test(src) && /const restoreFocusable = \(tag: string\) => \{\s*if \(isBlockMenuSwitch\(\)/.test(src)],
    ["PC 菜单与 OCR 入口再次点击可收起", /if \(ocrContainer\) \{\s*closeOcr\(\);\s*\} else \{\s*openOcr\(\);/.test(mathliveSrc) && mathliveSrc.includes("menuToggleEl?.addEventListener(\"pointerdown\", onMenuTogglePointerdown, true)") && mathliveSrc.includes('if (!menu || menu.state === "closed")')],
    ["关闭回调在菜单切换时不再复活面板", src.includes("if (isMobile && !allowSessionClose && !isBlockMenuSwitch())") && /const startResume = \(why: string\) => \{\s*\/\/[\s\S]{0,120}?if \(isBlockMenuSwitch\(\)\)/.test(src) && /const ensureField = \(tag: string, forceLog = false\): boolean => \{\s*if \(sessionId !== mathSessionSeq \|\| !sessionActive \|\| isBlockMenuSwitch\(\)\)/.test(src)],
    ["会话放行窗口不提前收回", src.includes("sessionId === mathSessionSeq && !isBlockMenuSwitch()") && src.includes("const onBlockMenuSwitch") && src.includes("token: menuSwitchToken")],
    ["菜单切换时不再抢回焦点或重绑键盘", src.includes("!sessionActive || sessionId !== mathSessionSeq || isBlockMenuSwitch()") && src.includes("sessionId !== mathSessionSeq || isBlockMenuSwitch()") && src.includes("isBlockMenuSwitch()) {")],
    ["块菜单 hide 有短窗重试且菜单关闭即撤销", src.includes("[60, 180, 420]") && src.includes("if (!isBlockMenuSwitch())") && src.includes("if (!blockMenuWasVisible)") && src.includes("clearBlockMenuSwitch()")],
    /* v0.6.4：块菜单切换时公式块弹窗也要一起关闭，且必须走原生关闭回调。 */
    ["块菜单切换同时关闭公式弹窗", src.includes("function closeMathPanelForBlockMenu") && src.includes('".protyle-util:not(.fn__none) .math-keyboard-panel"') && src.includes("closeMathPanelForBlockMenu(reason)")],
    ["公式弹窗走原生关闭按钮", src.includes('.block__icons button[data-type="close"]') && src.includes("closeButton.click()") && src.includes('"panel-close "')],
    ["关面板前先冲刷公式内容", src.includes('flushPending("block-menu")') && src.includes('"session-close"') && /flushPending\("block-menu"\);[\s\S]{0,220}?emitDiag\(\s*"mk:gutter-kb",\s*"session-close"/.test(src)],
    ["先执行会话钩子再关闭面板", /hook\.run\(reason\);[\s\S]{0,400}?closeMathPanelForBlockMenu\(reason\);/.test(src)],
    /* 更新日志规范：中英文各一份、当前版本置顶、README 展示最新变化并链接完整日志。 */
    ["中英文更新日志均包含当前版本 1.2.2 及历史版本", changelog.includes("## 1.2.2 ·") && changelogEn.includes("## 1.2.2 ·") && changelog.includes("## 1.2.0 ·") && changelogEn.includes("## 1.2.0 ·")],
    ["README 顶部展示当前版本更新记录并链接日志", readmeZh.includes("**1.2.2** ·") && readmeZh.includes("CHANGELOG.md") && readme.includes("**1.2.2** ·") && readme.includes("CHANGELOG_en.md")],
    ["更新日志按版本倒序", changelog.indexOf("## 1.2.2 ·") < changelog.indexOf("## 1.2.0 ·") && changelog.indexOf("## 1.2.0 ·") < changelog.indexOf("## 1.0.0 ·") && changelogEn.indexOf("## 1.2.2 ·") < changelogEn.indexOf("## 1.2.0 ·") && changelogEn.indexOf("## 1.2.0 ·") < changelogEn.indexOf("## 1.0.0 ·")],
    /* 1.2.0：本地公式识别、双语文案与第三方许可说明。 */
    ["OCR 模块齐备且图片当次释放", ocr.includes("URL.revokeObjectURL(imageUrl)") && ocr.includes("data-mk-ocr-dropzone") && fs.existsSync(path.join(root, "src", "ocr-utils.ts"))],
    ["OCR 模型与运行库随包提供", fs.existsSync(path.join(root, "models", "texo", "onnx", "encoder_model.onnx")) && fs.existsSync(path.join(root, "models", "texo", "onnx", "decoder_model_merged.onnx")) && fs.existsSync(path.join(root, "models", "texo", "tokenizer.json"))],
    ["中英文 OCR 文案键完整且无硬编码英文 tooltip", ["ocrTitle", "ocrUndo", "ocrRedo", "ocrPaste", "ocrEntryLabel", "ocrCancel", "ocrTimeout", "ocrMaxTokens", "ocrUnsupported", "ocrImagePixels"].every(k => i18nZh[k] && i18nEn[k]) && !src.includes('data-tooltip="Undo"') && !src.includes('aria-label="公式识别 / Formula OCR"')],
    ["内置模型 AGPL-3.0 许可随包并已说明", modelLicense.includes("GNU AFFERO GENERAL PUBLIC LICENSE") && licenseText.includes("AGPL-3.0") && readme.includes("AGPL-3.0") && readmeZh.includes("AGPL-3.0")],
    ["OCR 资源路径按插件目录推导", ocrWorker.includes("location?.pathname") && !ocrWorker.includes('const PLUGIN_ROOT = "/plugins/siyuan-plugin-math-keyboard"')],
    ["更新后需重启有明确提示", index.includes("hasStaleFormulaComponent()") && index.includes("updateRestartTip") && !!i18nZh.updateRestartTip && !!i18nEn.updateRestartTip],
    ["自检只读且不写任何文件", !index.includes("saveData") && !fs.existsSync(path.join(root, "src", "runtime-mark.ts")) && fs.existsSync(path.join(root, "src", "component-check.ts"))],
    ["全局补丁成对登记并可在卸载时撤销", src.includes("function registerGlobalPatch") && src.includes("disposeGlobalPatches();") && src.includes("HTMLTextAreaElement.prototype.select === patchedSelect")],
    ["卸载时还原键盘布局并清理残留容器", src.includes("vkLayoutsBackup") && src.includes('.math-keyboard-container, .math-ocr-inline')],
    /* 1.2.0-beta.33：合并 KimiCode 分支更新。 */
    ["OCR 入口图标与键盘开关尺寸对齐", fs.existsSync(path.join(root, "src", "ocr-icon.ts")) && src.includes("OCR_ENTRY_ICON") && src.includes("keyboardSvg.getBoundingClientRect()")],
    ["清除当前公式文案与行为齐备", !!i18nZh.ocrClearCurrent && !!i18nEn.ocrClearCurrent && !!i18nZh.ocrClearedCurrent && !!i18nEn.ocrClearedCurrent && ocr.includes("ocrClearedCurrent")],
    ["移动端抽屉观察器兼容 DOM 就绪并可注销", mobile.includes("DOMContentLoaded") && mobile.includes("startSheetObserver")],
    ["界面预览图齐备且随包复制", ["desktop-keyboard.png", "desktop-ocr.png", "mobile-keyboard.png", "mobile-ocr.png"].every(f => fs.existsSync(path.join(root, "docs", "images", f))) && viteConfig.includes("./docs/images/*") && readme.includes("docs/images/desktop-keyboard.png") && readmeZh.includes("docs/images/desktop-keyboard.png")],
    /* 1.2.1：合并 KimiCode 分支维护更新。 */
    ["OCR 统一由识别回调写入当前公式", ocr.includes("data-mk-ocr-clear") && !ocr.includes("insertFormulaBlock") && !ocr.includes("onInsert")],
    /* 1.2.2：识别面板与设置面板共用识别长度上限滑块。 */
    ["识别长度上限滑块在识别面板与设置页同步", ocr.includes("data-mk-ocr-length") && ocr.includes("syncLengthSlider") && settings.includes('data-key="ocrMaxTokens"') && settings.includes('type="range"') && fs.readFileSync(path.join(root, "src", "index.scss"), "utf8").includes(".mk-ocr-range")],
];

let bad = 0;
for (const [name, ok] of checks) {
    if (!ok) {
        bad++;
    }
    console.log((ok ? "PASS " : "FAIL ") + name);
}
if (bad) {
    console.error("\n" + bad + " 项未通过");
    process.exit(1);
}
console.log("\n全部 " + checks.length + " 项通过");
