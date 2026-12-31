# Changelog · 版本变更

## [0.10.0](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.10.0)

### Monitoring and handoffs

- Track actual progress independently of log traffic. Connection retries, metadata and repeated cumulative usage no longer reset the stall timer. Verified messages can time out before the first response.
- Count active and finished cards by host state across the sidebar, filters and status bar. Ignored live rows stay in the total. Ended action cards stay visible without inflating the active count.
- Stack the filter and search on separate lines in narrow sidebars. Show per-page and matched counts alongside hidden risk warnings. Keep two compact meters and expand for early shortfalls.
- Distinguish tool receipts, unverified background exits, reply completion and host completion. Show the current closing phase and reconcile qualifying late evidence for up to about two minutes without resending.

### Language and upgrade

- Add English for the sidebar, notices, new prompts and three phone pages. Simplified Chinese remains the default. Accept complete, ordered Chinese or English handoff sections. Preserve drafts and historical text.
- Add bilingual guides, banners and social previews. The twelve host settings include the new language choice. The two private preferences and eight capabilities remain separate. Historical summaries rebuild under schema 9.

### 中文摘要

- 连接重试、普通警告与重复用量不再掩盖停滞。已核实的首条输入久等也可提示。
- 筛选与搜索分行，显示本页、匹配和隐藏风险数。侧栏与底栏按宿主状态统计，已结束待处理卡片归入已结束，忽略中的活跃卡片仍计入总数。
- 区分后台工具回执、进程退出、模型回复和宿主结束。新增收尾计时与约两分钟的补核，避免重复投递。
- 新增英语界面、指令、手机报告、双语主页与指南。默认简体中文，完整有序的中英文四节交接均可识别。共 12 项宿主设置、2 项私有偏好和 8 项权限。旧历史摘要自动按 schema 9 重算。

[Compare with 0.9.0](https://github.com/JensenHeDev/codex-relay-guard/compare/v0.9.0...v0.10.0)

## [0.9.0](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.9.0)

Previous release with one-time stage authorization, native Chat and CLI monitoring, and phone reports. The original release assets and checksums remain available.

上一版支持一次授权的阶段接力、原生 Chat 和 CLI 监控与手机报告。原发行包和校验文件保留供回退。

[English](README.md) · [简体中文](README.zh-CN.md)
