<p align="center">
  <strong>简体中文</strong> &nbsp;|&nbsp; <a href="README.en.md">English</a>
</p>

<p align="center">
  <img src="assets/github/crg-hero-banner-zh.jpg" width="100%" alt="Codex Relay Guard · Orca 本地 Codex 会话监控与接力">
</p>

<p align="center">
  <a href="https://github.com/JensenHeDev/codex-relay-guard/releases/latest"><img alt="最新版本" src="https://img.shields.io/github/v/release/JensenHeDev/codex-relay-guard?color=2463eb"></a>
  <a href="https://github.com/JensenHeDev/codex-relay-guard/releases"><img alt="发行包下载总量" src="https://img.shields.io/github/downloads/JensenHeDev/codex-relay-guard/total?color=07856b"></a>
  <a href="https://github.com/JensenHeDev/codex-relay-guard"><img alt="Windows 桌面版 Orca" src="https://img.shields.io/badge/Orca-Windows-495abf"></a>
  <a href="https://github.com/JensenHeDev/codex-relay-guard/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/JensenHeDev/codex-relay-guard?color=b77812"></a>
  <a href="https://github.com/JensenHeDev/codex-relay-guard/blob/main/LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-516173"></a>
</p>

<p align="center">
  <a href="docs/zh-CN/QUICKSTART.md"><strong>核心必读 · 快速上手</strong></a> &nbsp;·&nbsp;
  <a href="https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.14.0"><strong>下载 v0.14.0</strong></a> &nbsp;·&nbsp;
  <a href="docs/zh-CN/README.md">详细指南</a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md">版本变更</a> &nbsp;·&nbsp;
  <a href="SECURITY.md">安全与权限</a> &nbsp;·&nbsp;
  <a href="LICENSE">MIT</a>
</p>

# Codex Relay Guard

**非官方社区插件，不隶属于 OpenAI，也未获得 OpenAI 认可。**

在 Orca 原生侧栏查看本机 Codex Chat 和 CLI 的助手轮数、上下文峰值与任务状态。达到警戒线时，守护可向已核实的窗口发送收尾提醒。只有交接文件、完成状态和投递证据全部通过核验，才会在同一工作区接力开窗。

[安装、升级与回退](docs/zh-CN/INSTALL.md) · [看懂侧栏和设置](docs/zh-CN/PANEL.md) · [选择接力方式](docs/zh-CN/RELAY.md) · [阶段验收与命令识别](docs/zh-CN/CHECKS.md) · [状态与处理办法](docs/zh-CN/STATUS.md) · [在手机查看进度](docs/zh-CN/MOBILE.md)

**新装只监控。** 在底部点 **Codex** 展开侧栏，核对窗口后再开启自动守护和接力。

## 先核对派发目标

点 **智能派发**，粘贴包含项目名或目录名的任务。先核对工作区路径，再确认新开窗口或续接符合条件的原 Chat。没有唯一匹配时需要手动选择工作区。标签已关闭时，可在 **指定历史 Chat** 中选择记录，或粘贴完整 Chat ID / threadId 核验。投递结果不明时，请先检查 Orca 历史，勿重复发送。

默认在 **75 轮或 180K 上下文**时请求收尾。33 轮、152K 时只显示接近警戒线。接力链会遵守更低的自定义设置。[查看解锁余量与接力条件](docs/zh-CN/RELAY.md)

## 三种接力方式

**普通自动接力**只在刹车和交接核验通过后续窗。经核实属于同一「直接执行」任务的后继会继续执行。无法核实该偏好或任务已变化时，普通严格续窗仍先对齐方案。

**单任务 · 到限续窗**适合单个已确认、可能跨窗的任务。开启两个开关，在已核实且运行中的 Chat 或 CLI 卡片上打开授权表单。点 **填入通用模板**，即可用该卡片的项目名补齐任务范围和验收要求，保留已写内容。也可手动填写。核对两栏，按需修改后点 **仅授权后继**。原窗不会收到指令。刹车后，只有本次 `CONTINUE` 和结束证据通过核验，后继才会先核对工作区并直接实施。智能派发新窗和新建任务默认直接执行，也可选「先对齐方案」。启动方式不会授予连续执行权限。

**多阶段 · 本窗开始**在原生 Chat 发出分阶段计划。每阶段验收后可自然推进，也可在刹车后接续。

卡片的**提交**次数已扣除刹车。**本地用户记录**可能包含一条项目指令，达到两条只表示满足本地这一项条件。若任务暂停后出现 **核对并解锁**，请先查看原窗。确认解锁只允许[重新授权](docs/zh-CN/RELAY.md)，不会发送指令或恢复旧计划。

两种单独授权均可用 **停止本链** 结束，最长 12 小时。查看[完整说明书](docs/zh-CN/README.md)了解模型规则、上限和停止条件。

## 从 GitHub 安装与升级

首次安装可选 GitHub 直装或下方的 ZIP。**已经使用本地目录版时，请继续用 ZIP 覆盖安装。** GitHub 版以仓库所有者为发布者，目录版的键为 `local.codex-relay-guard`。两者可同时存在，可能重复刹车、开窗或写入摘要。切换渠道前先等接力完成，核对并停用旧副本。不要为升级而卸载，卸载可能删除设置、历史和投递记录。不同插件键之间不会自动迁移数据。

```powershell
orca plugin install https://github.com/JensenHeDev/codex-relay-guard --json
orca plugin list --json
```

不指定版本时，Orca 优先安装最新版本标签。核对发布者 `JensenHeDev`、仓库、版本和 [8 项权限](SECURITY.md)。如需批准，只用本次响应给出的完整命令。以后用列表返回的实际 `pluginKey` 替换下方占位符，即可更新该副本。

```powershell
orca plugin update "<pluginKey>" --json
```

按版本标签安装可跟随新标签，指定分支则跟随分支，固定提交不会自动前进。更新后核对版本，确保只有一个守护 Worker 在运行。社区插件商店的收录与同步可能滞后，请核对来源及版本。通过目录源安装的副本跟随该目录提供的版本，避免再次直装。

## 安装发行版

需要启用插件的 Orca 桌面版。清单最低版本为 **1.4.300**，本版在 Windows 上使用 **1.4.329** 验证。原生 Chat 核验依赖 Windows 本机只读索引，远程与 WSL 工作区不在支持范围内。

1. 从 [v0.14.0 发布页](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.14.0) 下载 ZIP 和 SHA-256 文件。比对哈希，确认一致后解压到空目录。
2. 进入含 `orca-plugin.json` 的目录，核对来源、版本与 [8 项权限](SECURITY.md)，确认可信后安装。发行版无需安装开发依赖。
3. 如返回 `approval_required`，核对授权内容后使用**本次安装响应**给出的完整命令。确认 `local.codex-relay-guard` 已运行。

```powershell
Get-FileHash ./codex-relay-guard-0.14.0.zip -Algorithm SHA256
Get-Content ./codex-relay-guard-0.14.0.zip.sha256
Expand-Archive ./codex-relay-guard-0.14.0.zip -DestinationPath ./guard-0.14.0
Set-Location ./guard-0.14.0
orca plugin inspect . --json
orca plugin install . --json
```

**新装默认只读监控。** 自动守护和自动开窗接力默认均关闭。核对活跃窗口后，在“守护设置”开启自动守护即可接收收尾提醒。需要核验后自动续窗时再开启自动开窗接力。同一副本升级保留已显式保存的选项，未设置的开关按新默认值关闭。受信任的 Worker 以本机用户权限运行。

## 开始使用

- 点击底部 Codex 状态栏项。展开 **守护设置**，在 **语言 / Language** 切换语言。这里还可以调整四个开关，或查看“规则与路径”。暂停状态和异常提醒在收起设置后仍可见。
- 在窗口列表上方查看最近两条接力结果。点 **全部记录** 查看最多 30 条历史及交接文件，点统计摘要查看合规明细。
- 窗口按风险排序。展开单项查看模型、进度和操作。1～4 个窗口可切换到完整卡片，5 个及以上点 **筛选** 打开筛选与搜索。定位不发送消息。
- 正常结束的卡片约 3 分钟后收起，未处理的异常保留在 **待核对记录**。连接重试不会掩盖无进展超时，疑似停滞只提示核对原窗口。
- 已确认阶段和验收目标时，可授权已有 Chat 或新建连续任务。默认模型为 `gpt-6.3-astra`，严格模型固定 `xhigh`。只读审计在对话中汇报。
- 收尾时区分工具回执和后台进程退出结果。完成证据迟到时，可限时补核约两分钟。请先核对原窗口，避免重复启动。

合规指标仅为本机日志估计。插件不读取平台判卷结果，也无法保证收录或通过率。[MIT 许可](LICENSE)

<details>
<summary>分享项目 · 中英文社交预览图</summary>

[English PNG](assets/github/crg-social-preview-en.png) · [中文 PNG](assets/github/crg-social-preview-zh.png) · 1280 × 640

![Codex Relay Guard 中文分享预览](assets/github/crg-social-preview-zh.png)

</details>
