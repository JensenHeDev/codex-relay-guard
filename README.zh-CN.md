<p align="center">
  <a href="README.md">English</a> &nbsp;·&nbsp; <strong>简体中文</strong>
</p>

<p align="center">
  <img src="assets/github/crg-hero-banner-zh.jpg" width="100%" alt="Codex Relay Guard · Orca 本地 Codex 会话监控与接力">
</p>

<p align="center">
  <a href="https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.10.0"><strong>下载 v0.10.0</strong></a> &nbsp;·&nbsp;
  <a href="docs/zh-CN/README.md">详细指南</a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md">版本变更</a> &nbsp;·&nbsp;
  <a href="SECURITY.md">安全与权限</a> &nbsp;·&nbsp;
  <a href="LICENSE">MIT</a>
</p>

# Codex Relay Guard

在 Orca 原生侧栏查看本机 Codex Chat 和 CLI 的助手轮数、上下文峰值与任务状态。达到警戒线时，守护可向已核实的窗口发送收尾提醒。只有交接文件、完成状态和投递证据全部通过核验，才会在同一工作区接力开窗。

## 安装发行版

需要启用插件的 Orca 桌面版。清单最低版本为 **1.4.300**，本版在 Windows 上使用 **1.4.329** 验证。原生 Chat 核验依赖 Windows 本机只读索引，远程与 WSL 工作区不在支持范围内。

1. 从 [v0.10.0 发布页](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.10.0) 下载 ZIP 和 SHA-256 文件。比对哈希，确认一致后解压到空目录。
2. 进入含 `orca-plugin.json` 的目录，核对来源、版本与 [8 项权限](SECURITY.md)，确认可信后安装。发行版无需安装开发依赖。
3. 如返回 `approval_required`，核对授权内容后使用**本次安装响应**给出的完整命令。确认 `local.codex-relay-guard` 已运行。

```powershell
Get-FileHash ./codex-relay-guard-0.10.0.zip -Algorithm SHA256
Get-Content ./codex-relay-guard-0.10.0.zip.sha256
Expand-Archive ./codex-relay-guard-0.10.0.zip -DestinationPath ./guard-0.10.0
Set-Location ./guard-0.10.0
orca plugin inspect . --json
orca plugin install . --json
```

**自动守护和自动开窗接力默认开启。** 启用前请核对活跃窗口。只想观察时关闭自动守护。只需要收尾提醒时关闭自动开窗接力。受信任的 Worker 以本机用户权限运行。

## 开始使用

- 点击底部 Codex 状态栏项。首项语言默认简体中文，切换为 English 后，界面、新指令、通知和手机报告随之切换。
- 窗口达到 5 个后进入紧凑列表。筛选和搜索各占一行，展开卡片查看模型、进度及操作。定位不发送消息。
- 默认在 **75 个助手响应或 150K 上下文**时提醒收尾。连接重试不会掩盖无进展超时，疑似停滞只提示核对原窗口。
- 已确认阶段和验收目标时，可授权已有 Chat 或新建连续任务。默认模型为 `gpt-6.3-astra`，严格模型固定 `xhigh`。只读审计在对话中汇报。
- 收尾时区分工具回执和后台进程退出结果。完成证据迟到时，可限时补核约两分钟。请先核对原窗口，避免重复启动。

[中文详细指南](docs/zh-CN/README.md) 包含全部设置、授权接力、日志解析、双轨保护、手机摘要和故障处理。[开发与打包](CONTRIBUTING.md) 说明复验步骤。

合规指标仅为本机日志估计。插件不读取平台判卷结果，也无法保证收录或通过率。[MIT 许可](LICENSE)

<details>
<summary>分享项目 · 中英文社交预览图</summary>

[English PNG](assets/github/crg-social-preview-en.png) · [中文 PNG](assets/github/crg-social-preview-zh.png) · 1280 × 640

![Codex Relay Guard 中文分享预览](assets/github/crg-social-preview-zh.png)

</details>
