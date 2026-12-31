# codex-relay-guard 1/1 DONE

## 当前进度

0.5.0 已完成开发、回归测试和本地打包。自动接力和快捷任务默认优先原生 Chat，保留显式 CLI 模式。启动只请求一次，只有宿主在同次请求中明确返回终端时才按降级处理。Chat 首条消息入账后，仍需核验启动标记、线程和工作区才能继承链长。投递不明时请核对现有窗口，勿重复启动。

手机端可在配对的 Orca 中打开 Codex Relay Guard → Files → Status.md 查看本机窗口摘要。插件只写入已登记的专用文件夹。侧栏收到新快照时会清除热重载期间的临时请求错误，保留真实监控异常和手动操作错误。沿用原有 8 项权限和 10 项宿主设置。

## 已改文件

- `src/desktop.ts`、`src/chat.ts`、`src/monitor.ts`、`src/protocol.ts`、`src/scanner.ts` 增加 Chat 回执和线程核验、链长继承、偏好存储及快照序列化。
- `src/mobile.ts`、`src/node-env.d.ts` 实现摘要字段筛选、写入节流、结束记录留存和文件保护。
- `src/panel.tsx`、`src/panel.check.ts`、`src/panel.test.tsx`、`src/worker.test.ts` 更新设置、投递状态、错误提示和匿名回归场景。
- `README.md`、`package.json`、`orca-plugin.json` 更新使用说明和版本。接力配置未改。

## 验证结果

- 源码及 ZIP 解压副本各通过 TypeScript 5.9.3 的 `tsc --noEmit` 和 Orca 的 `plugin validate`、`plugin inspect`、`plugin test`、`plugin check`。两份各通过 186 项测试，13 个面板场景均无问题或警告。
- 本地发布包 `codex-relay-guard-0.5.0.zip` 含 22 个文件，共 162889 字节，逐文件与源码一致。SHA-256 为 `4A3E7A5DC50A8BD4DE3E76D1B21A263C5F0749099A4005DD7C02BA89607DBE94`。包内不含交接文档、会话状态、截图或本机配置。
- 已在桌面端核对独立摘要文件的计量和更新时间。未使用实体手机验收，也未主动向真实代理投递任务或新开测试窗口。

## 下一步清单

本阶段无剩余开发项。后续如做跨端验收，可用已配对手机核对原生对话与摘要刷新。宿主未提供原子化的核验与发送接口，请避免在投递期间复用终端或清空对话。
