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
  <a href="https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.11.0"><strong>下载 v0.11.0</strong></a> &nbsp;·&nbsp;
  <a href="docs/zh-CN/README.md">详细指南</a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md">版本变更</a> &nbsp;·&nbsp;
  <a href="SECURITY.md">安全与权限</a> &nbsp;·&nbsp;
  <a href="LICENSE">MIT</a>
</p>

# Codex Relay Guard

**非官方社区插件，不隶属于 OpenAI，也未获得 OpenAI 认可。**

在 Orca 原生侧栏查看本机 Codex Chat 和 CLI 的助手轮数、上下文峰值与任务状态。达到警戒线时，守护可向已核实的窗口发送收尾提醒。只有交接文件、完成状态和投递证据全部通过核验，才会在同一工作区接力开窗。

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

1. 从 [v0.11.0 发布页](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.11.0) 下载 ZIP 和 SHA-256 文件。比对哈希，确认一致后解压到空目录。
2. 进入含 `orca-plugin.json` 的目录，核对来源、版本与 [8 项权限](SECURITY.md)，确认可信后安装。发行版无需安装开发依赖。
3. 如返回 `approval_required`，核对授权内容后使用**本次安装响应**给出的完整命令。确认 `local.codex-relay-guard` 已运行。

```powershell
Get-FileHash ./codex-relay-guard-0.11.0.zip -Algorithm SHA256
Get-Content ./codex-relay-guard-0.11.0.zip.sha256
Expand-Archive ./codex-relay-guard-0.11.0.zip -DestinationPath ./guard-0.11.0
Set-Location ./guard-0.11.0
orca plugin inspect . --json
orca plugin install . --json
```

**新装默认只读监控。** 自动守护和自动开窗接力默认均关闭。核对活跃窗口后，在“守护设置”开启自动守护即可接收收尾提醒。需要核验后自动续窗时再开启自动开窗接力。同一副本升级保留已显式保存的选项，未设置的开关按新默认值关闭。受信任的 Worker 以本机用户权限运行。

## 开始使用

- 点击底部 Codex 状态栏项。展开 **守护设置 / Settings** 可切换语言、调整四个开关，或查看“规则与路径”。暂停状态和异常提醒在收起设置后仍可见。
- 在窗口列表上方查看最近两条接力结果。点 **全部记录** 查看最多 30 条历史及交接文件，点统计摘要查看合规明细。
- 窗口按风险排序。展开单项查看模型、进度和操作。1～4 个窗口可切换到完整卡片，5 个及以上点 **筛选** 打开筛选与搜索。定位不发送消息。
- 默认在 **75 个助手响应或 150K 上下文**时提醒收尾。连接重试不会掩盖无进展超时，疑似停滞只提示核对原窗口。
- 已确认阶段和验收目标时，可授权已有 Chat 或新建连续任务。默认模型为 `gpt-6.3-astra`，严格模型固定 `xhigh`。只读审计在对话中汇报。
- 收尾时区分工具回执和后台进程退出结果。完成证据迟到时，可限时补核约两分钟。请先核对原窗口，避免重复启动。

## 先选接力方式

两种方式都需要同时开启“自动守护”和“自动开窗接力”。普通自动接力适合范围仍可能变化的普通任务。它在当前窗口收到收尾请求后，只有交接文件、完成状态、工具回执、工作区和投递证据都能核实，才会为同一工作区开一个后继窗口。它不会预先批准一串阶段，`DONE` 或 `BLOCKED` 会结束这次接力并留给你处理。

**授权本窗连续接力 / Authorize stages here** 适合已经讨论清楚范围和验收条件的连续工作。你在符合条件的原生 Chat 卡片中逐行填写阶段，每行同时写清开发结果和检查方式。授权会绑定当前工作区、分支、Chat、模型和推理档位。插件只推进这份清单，阶段之间最多使用 5 个窗口，整条计划最长 12 小时，接力次数受设置中的 1～48 上限约束，默认 24 次。

### 什么时候点击授权

适合在原 Chat 中确认方案和验收结果之后点击。先确认卡片显示的工作区、分支、会话标识、模型和档位都正确，两个开关已开启，当前窗口没有收尾告警或未完成工具，且还没有接近连续任务的 **65 轮或 150K 上下文**限制。当前回合正在工作时，授权会引导这个回合。已核实结束的 Chat 仍在列表中时，授权会提交一个新的回合，入口最长保留一小时。

遇到审批或范围歧义、额外输入、失败或阻塞、只读审计、无法唯一绑定 Chat、已有其他连续任务或未确认投递时，请不要点击。也不要复制授权标记来重启。入口缺失表示插件无法安全核实条件，应先检查原窗口和接力记录。

### 授权后的护栏与中止

每个阶段都会收到固定范围和唯一标记。后继窗口必须在同一工作区继续，不能切换模型、压缩对话、自行开窗、代答审批或扩大范围。插件要求授权后有已配对的编程工具调用，最后一次代码编辑后有可识别的成功检查，并核对带标记的四节 `HANDOFF.md`。身份、任务、分支、文件版本、回执或工具结果有任何歧义，都会暂停而不盲目重试。连续两窗没有可核实进展、阶段使用 5 个窗口、达到 12 小时或接力上限，也会暂停。

需要中止时点击 **停止本链**。也可以忽略当前窗口，或关闭“自动守护”与“自动开窗接力”，这些操作都会终止当前授权。正在执行的工具可以自然返回，重新打开开关不会恢复旧计划。停止后请查看原窗口和交接文件，再决定是否手动继续。

[中文详细指南](docs/zh-CN/README.md) 包含全部设置、授权接力、日志解析、双轨保护、手机摘要和故障处理。[开发与打包](CONTRIBUTING.md) 说明复验步骤。

合规指标仅为本机日志估计。插件不读取平台判卷结果，也无法保证收录或通过率。[MIT 许可](LICENSE)

<details>
<summary>分享项目 · 中英文社交预览图</summary>

[English PNG](assets/github/crg-social-preview-en.png) · [中文 PNG](assets/github/crg-social-preview-zh.png) · 1280 × 640

![Codex Relay Guard 中文分享预览](assets/github/crg-social-preview-zh.png)

</details>
