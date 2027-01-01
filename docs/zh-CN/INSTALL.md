# 安装、升级与回退

[说明书目录](README.md) · [English](../en/INSTALL.md) · [首页](../../README.md) · v0.14.0

Windows 本机 Orca 桌面版，清单最低 1.4.300，本版核对环境 1.4.329。开启设置中的插件系统，使用同机 CLI、本地工作区和可读 Codex 日志。原生 Chat 核验依赖 Windows 索引与内置 SQLite。远程和 WSL 工作区不受接管。

## 社区插件商店

在 Orca 设置 → 插件中搜索 **Codex Relay Guard**，核对来源 `JensenHeDev/codex-relay-guard`、版本和权限再安装。没搜到或版本落后时，先用 `orca plugin list --json` 查现有副本。新装可选下方一种渠道。已有目录源副本用商店更新或按实际键执行下方 update，跟随目录提供的版本。发布到 GitHub 不保证商店立即同步。

## 从 GitHub 安装与升级

首次安装可选 GitHub 直装或下方的 ZIP。**已经使用本地目录版时，请继续用 ZIP 覆盖安装。** GitHub 版以仓库所有者为发布者，目录版的键为 `local.codex-relay-guard`。两者可同时存在，可能重复刹车、开窗或写入摘要。切换渠道前先等接力完成，核对并停用旧副本。不要为升级而卸载，卸载可能删除设置、历史和投递记录。不同插件键之间不会自动迁移数据。

```powershell
orca plugin install https://github.com/JensenHeDev/codex-relay-guard --json
orca plugin list --json
```

不指定版本时，Orca 优先安装最新版本标签。核对发布者 `JensenHeDev`、仓库、版本和 [8 项权限](../../SECURITY.md)。如需批准，只用本次响应给出的完整命令。以后用列表返回的实际 `pluginKey` 替换下方占位符，即可更新该副本。

```powershell
orca plugin update "<pluginKey>" --json
```

按版本标签安装可跟随新标签，指定分支则跟随分支，固定提交不会自动前进。更新后核对版本，确保只有一个守护 Worker 在运行。社区插件商店的收录与同步可能滞后，请核对来源及版本。通过目录源安装的副本跟随该目录提供的版本，避免再次直装。
## 本地 ZIP 与源码

从 [v0.14.0](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.14.0) 同时下载 ZIP 和同名校验文件。确认下载来源可信，再在下载目录中执行。源码安装只对干净目录执行最后两行。无需安装开发依赖。

```powershell
$zip = 'codex-relay-guard-0.14.0.zip'
$expected = ((Get-Content -Raw "$zip.sha256") -split '\s+')[0]
if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $expected) { throw 'SHA-256 mismatch' }
Expand-Archive $zip -DestinationPath ./guard-0.14.0
Set-Location ./guard-0.14.0
orca plugin inspect . --json
orca plugin install . --json
```

首次安装含代码的插件时，Orca 通常返回 `approval_required` 和退出码 3，此时尚未安装。确认权限后，执行这次响应中 `error.data.command` 给出的原安装命令。以下示例中的占位符需换成本次安装返回的审批指纹。不要使用内容哈希或其他命令的指纹。

```powershell
orca plugin install . --approve "<本次安装指纹>" --json
orca plugin open local.codex-relay-guard --panel codex-relay-guard --json
```

如果插件已安装但被禁用，执行 `orca plugin enable local.codex-relay-guard --json`。如再次要求批准，核对并使用此次 enable 响应中的命令。若插件系统未开启，请在 Orca 设置的插件页开启。关闭插件可执行 `orca plugin disable local.codex-relay-guard --json`。

## 升级与回退

0.13.0 默认使用 75 轮和 180K 上下文。若曾显式保存 150K，升级后仍按 150K 执行。要采用新默认值，请在 Orca 设置中将 `warningTokensK` 调为 180。接力链按每项设置与对应上限的较低值执行。

先等所有接力、收尾和投递结束，关闭手机摘要并确认三个文件都已替换为关闭提示，记录显式设置。保留 [v0.12.0 原件](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.12.0) 及校验文件。回退代码不会还原旧数据，别把清空历史当成恢复设置。

- 本地版升级或回退都用相同流程，在空目录重新解压，将示例中的版本全部替换为目标版本，再覆盖同一个本地键。
- GitHub 版回退使用下方标签。目录源优先使用商店可用的旧版本。没有历史版本选择时，先确认来源和键完全一致，了解切换来源可能改变更新轨道，再使用对应 Git 标签。键不同则先停用原副本，设置不会迁移。

```powershell
orca plugin install JensenHeDev/codex-relay-guard@v0.12.0 --json
```

最后运行 `orca plugin list --json` 核对版本、来源、运行状态、无开发覆盖，且仅一份 Worker 启用。打开侧栏核对设置、原窗口和历史后再恢复摘要。若返回 `approval_stale`，用最新响应重新核对授权。安装失败时先看列表，避免重复安装。

---

[返回目录](README.md) · [下一章 · 侧栏与全部设置](PANEL.md)
