# Changelog · 版本变更

## [0.14.0](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.14.0)

### 指定历史 Chat 原线程续发与侧栏精修

- **指定历史 Chat 续发**：智能派发支持将任务投递到已结束或已关闭标签页的原生 Chat 原线程。仅在明确选择历史投递时按需只读核验本机 Orca v2 索引、Codex 完整日志与 CLI 工作区状态，拦截运行中、待审批、异常中断、凭据拦截或接近上限的会话。
- **侧栏排版与交互精修**：
  - 紧凑列表与卡片统一边缘对齐；折叠态「最近接力记录」固定右侧两列对齐。
  - 紧凑行「刹车」改用带文字的警示按钮，「停止本链」独立靠右成描边按钮。
  - 「估算合规」明确区分可判定场次与存疑不计入分母原因，避免分母误解。
  - 补充高对比度开关状态标识、中英文设置标题本地化与紧凑可关闭操作提示。
- 沿用原有八项权限，默认开关与模型安全规则不变。

### Historical Chat follow-ups and sidebar polish

- **Historical Chat dispatch**: Smart dispatch supports continuing settled or closed-tab native Codex Chat threads on demand after read-only v2 index, rollout log, and CLI workspace verification, blocking busy, pending-approval, aborted, credential-flagged, or near-limit sessions.
- **Sidebar polish**:
  - Aligned collapsed recent relays, compact row actions, and card edges cleanly.
  - Added a labeled warning **Stop** button on compact rows and an outlined **Stop chain** button.
  - Clarified **Estimated compliance** denominators (`judged` vs `uncertain`, excluded from denominator).
  - Localized settings headings, added high-contrast switch state labels, and compacted dismissible action banners.
- Preserves the eight host capabilities, off-by-default automatic switches, and model safety rules.

## [0.13.0](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.13.0)

### 智能派发、暂停恢复与接力警戒线

- **智能派发**在本机匹配项目和目录。没有唯一目标时手动选择，确认后再次核验工作区和窗口。可新开会话，或续接符合条件的短 Chat。投递结果不明时不自动重试。
- 新窗默认**直接执行**，可选**先对齐方案**。单任务只授权后继，多阶段计划从原 Chat 开始。授权期间允许原任务继续产生进度，输入、身份或权限变化仍会阻止提交。
- 已结束卡片约 3 分钟后退出主列表，待核对记录单独保留。卡片分开显示实际提交次数和本地用户记录，并标明计入的项目指令。
- 可核实的运行中窗口暂停后，可在 2 分钟内二次确认解锁，再于 10 分钟内重新授权。解锁不发送指令，也不恢复旧计划。
- 默认警戒线和接力链上限统一为 **75 轮或 180K**，按两项设置分别取低值。默认 **60 轮或 144K** 起不再允许解锁。保留严格窗口的 85 轮 / 225K 终极提醒、100 轮上限及所有模型的 250K 投递上限。
- 沿用原有八项权限。新安装默认关闭自动守护和自动接力，升级保留显式设置。

### Smart dispatch, recovery and relay thresholds

- **Smart dispatch** matches projects and folders locally. Choose the workspace when the match is missing or ambiguous. Guard rechecks the destination after confirmation, then opens a session or follows up in an eligible short Chat. It never retries an uncertain delivery automatically.
- New tasks default to **Run directly**, with **Review plan first** available. A single task authorizes successors only. A stage plan starts in the original Chat. Ordinary progress can continue during authorization, while changed input, identity or permissions block the grant.
- Finished cards leave the main list after about three minutes. Pending reviews remain available. Cards distinguish submissions from local user records and identify included project instructions.
- Eligible paused windows that are still working support a two-minute unlock confirmation and a ten-minute window to grant permission again. Unlocking sends nothing and leaves the old plan paused.
- Default stop thresholds and relay caps are **75 responses or 180K tokens**. Lower settings apply independently. Unlocking closes at **60 responses or 144K** by default. Protected sessions keep the 85-response / 225K final reminder and 100-response limit. The 250K delivery limit still applies to all models.
- The eight capabilities are unchanged. Both automatic switches stay off for new installations. Upgrades keep explicit settings.

## [0.12.0](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.12.0)

### Verified relays and the community listing

- A verified working Chat or CLI can authorize direct successors for one task. The original turn receives no extra input. A matching stop and fresh `CONTINUE` are required. Strict first windows, read-only audits and stage plans keep their own rules.
- The sidebar and phone reports distinguish window origin, relay budget, stage, pending verification and closing progress. History retains the budget at the time of the event.
- Stage verification recognizes isolated Python checks and additional wrappers. Failed, unfinished and conflicting receipts cannot establish success.
- Added a bilingual cover, native light and dark previews and linked nine-chapter manuals. The eight host capabilities and both off-by-default switches are unchanged.

### 可核验的接力与商店展示

- 已核实的运行中 Chat 或 CLI 可按任务范围与验收要求单独授权后继。不会向原窗追加输入，只有刹车后核实本次 `CONTINUE` 才直接执行。保留严格首窗确认、只读审计与阶段计划规则。
- 侧栏和手机摘要区分首窗、接力次数与预算、阶段、待核对和收尾状态，历史记录保留当时预算。
- 阶段验收支持隔离 Python 和更多常见包装方式，拒绝失败、未结束和互相矛盾的回执。
- 加入双语封面、原生深浅色预览和九章双语说明书。沿用八项宿主权限，新装默认关闭自动守护与接力。

## [0.11.0](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.11.0)

### Community directory review and quick start

- Start new installations with automatic protection and successor launches off. Preserve explicit settings on upgrade.
- Limit Chat navigation to opening the workspace via the host. Remove desktop UI automation. Show short-lived, dismissible results on the target row.
- Resolve the running local or community installation when opening the panel. Clarify the unofficial community status and add quick starts in both languages.

### Sidebar monitoring

- Make Simplified Chinese the default homepage, retain an English landing page and document GitHub installation, updates and local rollback.

- See two recent relay outcomes above a risk-first window list. Open **Show all** for up to 30 records with handoff links.
- Open **Settings / 守护设置** for language, the four switches, rules and report paths. Select the compact metrics row for compliance details.
- Expand individual rows or switch to **Full cards** with one to four windows. From five windows, **Filter** reveals separate filter and search fields. Hidden high-risk counts and **Clear filters** stay visible.
- Keeps the same 12 host settings, two worker preferences and eight capabilities. No changes to scanning, guard thresholds or relay decisions.

### 中文摘要

- 新装默认只读监控，自动守护与自动开窗接力均需手动开启。同一副本升级保留显式设置。
- 移除桌面自动化。定位 Chat 仅通过宿主打开工作区，请手动核对目标标签。定位反馈随卡片显示，可关闭并自动消退。
- 打开侧栏兼容本地和社区安装，补充非官方声明与中英文快速上手。
- 默认首页改为简体中文，保留英文首页，新增项目徽章、GitHub 直装、升级和回退说明。
- 最近两条接力结果移至窗口上方，点“全部记录”可查看最多 30 条历史和交接文件入口。
- “守护设置 / Settings”收纳语言、四个开关和规则与路径。点击统计摘要查看合规明细。
- 默认按风险展示紧凑列表。1～4 个窗口可切换完整卡片，5 个及以上按需展开筛选和搜索。隐藏的高风险数量和清除筛选入口持续可见。
- 保留 12 项宿主设置、2 项 Worker 偏好和 8 项权限，扫描、守护阈值与接力判定保持不变。

[Compare with 0.10.0](https://github.com/JensenHeDev/codex-relay-guard/compare/v0.10.0...v0.11.0)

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
