# codex-relay-guard 1/1 DONE

## 当前进度

基于 0.7.0（`a46330b`）完成 0.8.0 的开发、离线验收、打包和本机升级。Windows Orca 1.4.328 已从发行包的干净解压目录安装并运行 `local.codex-relay-guard`。保留原有 8 项权限，设置增加至 11 项。已清空 `relay.config.json` 的阶段，保留 5 项检查。

## 已改文件

- `src/runtime.ts`、`src/rollout.ts`、`src/scanner.ts`、`src/protocol.ts` 和 `src/mobile-view.ts` 区分启动请求与运行证据，分开统计严格模型与通用模型，显示模型变更、累计用时和按输入量加权的缓存命中率。
- `src/launch.ts`、`src/cli.ts`、`src/desktop.ts`、`src/monitor.ts`、`src/worker.ts` 和 `src/polling.ts` 处理启动与接力的模型和档位选择、分级保护、只读审计、空闲降频和事件唤醒。GPT-6.3 系列及配置的严格别名固定使用 `xhigh`，通用模型默认档位为 `auto`。
- `src/panel.tsx` 增加快捷预设、多窗风险筛选、紧凑列表和 CLI 后台请求风险提示。`src/panel.check.ts` 和相关单元测试覆盖这些行为。新增的 launch、polling、runtime 模块和各自的测试均已纳入发行包。
- `README.md`、`package.json` 和 `orca-plugin.json` 更新到 0.8.0。`relay.config.json` 与本交接文件记录阶段收尾。

## 验证结果

- 源码与独立解压副本各自生成 Orca 类型，均通过 TypeScript 的 `--noEmit --noUnusedLocals --noUnusedParameters` 以及 Orca 的 validate、inspect、test、check。两套测试各通过 306/306，无取消或跳过。各 21 个面板场景，均无问题或警告。
- 本机 `.orca/releases/codex-relay-guard-0.8.0.zip` 共 30 个文件，219136 字节，SHA-256 为 `07abdd54d8a9ddaa52ad829efe0479a0ef56a8da80461d5b79dc770b033a8f22`。源码、ZIP、干净安装副本和独立验证副本逐文件一致。发行包、校验文件和开发报告保留在本机。
- `orca plugin list` 确认 0.8.0 为 `running`，非开发加载，无需重新授权，Worker 重启 0 次，`guard-summary` 状态栏有内容。安装内容哈希与干净目录的 inspect 结果一致，为 `135dda67186dcd00db29f49a0b711d0ab3e104f33a08fce83aaf3796be614744`。
- 未对真实代理试发消息或操作实体手机。Orca 窗口可见时宿主拒绝场景截图，未进行像素核对。站点静默回退且没有写入本地会话日志的请求，插件无法发现、统计或恢复。

## 下一步清单

本次发布没有待接力的开发阶段。复验时可按 `README.md` 的开发与复验说明运行检查，并用同名 `.zip.sha256` 文件核对本机发行包。
