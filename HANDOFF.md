# codex-relay-guard 1/1 DONE
<!-- codex-relay-guard: 3e90a0c7-e9d6-495f-bf88-f729fc0d29e4 -->

## 当前进度

Codex Relay Guard 0.9.0 已完成开发、发布前复核、回归、打包和本机正式安装验收。Orca 1.4.328 中的 local.codex-relay-guard 在重启后正常运行，非开发副本。用户已确认三项取舍，即按授权后的工具证据核验阶段、限制绑定等待时间、回执不明时暂停且不盲目重投。已沿用原有 8 项权限，不扩大授权范围。无待确认的交付事项。没有对外发布、提交或推送，保留工作区未提交改动。

普通严格首窗先讨论方案，原窗授权或快捷入口一次授权后仅推进指定阶段。严格模型固定 xhigh，保留通用轨。接力默认 24 次、可设 1–48 次，每链最多 12 小时，每阶段最多 5 窗，连续两窗无可核实进展暂停。常规连续任务警戒线不高于 65 轮和 150K，终极保护及硬上限保留。用户停止、忽略、关闭守护或自动接力、额外输入、身份冲突和进展异常均有保护。

## 已改文件

- 新增 src/chain.ts、src/chain.test.ts，负责授权、预算、任务身份、交接快照、阶段推进和证据核对。两个新增文件尚未跟踪，已纳入发行包。
- src/monitor.ts、src/worker.ts、src/desktop.ts、src/chat.ts、src/launch.ts、src/node-env.d.ts 接入原窗及快捷授权，核对工作中与已结束的响应、重启去重、绑定超时、停止与投递。
- src/rollout.ts、src/scanner.ts、src/runtime.ts、src/protocol.ts 更新用户角色与刹车计数、工具配对与检查结果、模型保护、本地存疑分类和第 8 版缓存。
- src/panel.tsx、src/mobile-view.ts、src/panel.check.ts、src/panel.test.tsx、src/scanner.test.ts、src/worker.test.ts 更新界面、移动摘要、场景与回归。3 次提交含 1 次刹车时不会仅因此误报。
- README.md、orca-plugin.json、package.json 已更新到 0.9.0。relay.config.json 已清空 stages，保留 gpt-6.3-astra / xhigh 和检查命令。HANDOFF.md 已收尾。

## 验证结果

- 源码与独立解压副本分别执行 orca plugin types、TypeScript 5.9.3 --noEmit --noUnusedLocals --noUnusedParameters，以及 orca plugin validate、inspect、test、check。两份各通过 344/344，失败、取消、跳过均为 0。各 23 个面板场景，errors、issues、warnings 均为空。已检查授权、窄侧栏、暂停与停止按钮的渲染内容。git diff --check 通过。
- 发行文件 .orca/releases/codex-relay-guard-0.9.0.zip 及同名 .zip.sha256。SHA-256 为 7b87fe5b91e3607bb2386b83b474ca77e7a4cb049fb112ecbd6c6e54d1b97b76。32 项 CRC 通过，源码、独立解压副本、干净安装副本、已安装目录均与 ZIP 逐文件一致。0.8.0 回退包及校验文件已保留并核对。
- 从未生成类型的本地发行副本正式安装。核实插件状态 running、版本 0.9.0、原有 8 权限、内容哈希、重启恢复、状态栏注册及实际显示。实装侧栏 320 像素宽截图无错误、无待处理请求，本地 OCR 验证标题和读数。截图已删除。Status.md、Alerts.md、Relays.md 在重启后均更新，未见扫描不完整提示或新增错误日志。
- 未向真实代理试发、未运行真实通宵链、未操作实体手机。Orca 窗口可见时不允许合成场景截图重放，合成界面以渲染树和交互测试验收。检查证据依赖本地可识别的调用及结果，不能证明业务覆盖或平台收录。

## 下一步清单

本次授权范围已完成，没有待接力阶段。后续如需复验，按 README.md 的开发与复验说明操作。另行发布或推送需用户明确授权。
