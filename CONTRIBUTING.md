# Development and verification · 开发与验收

Use a clean checkout, a local Orca Desktop CLI, Node.js with npm and TypeScript 5.9.3. Orca loads TypeScript directly. There is no transpilation step for release. The generated host types are specific to the installed Orca version. If the host exports `ORCA_CLI_COMMAND`, use that executable for each Orca command. The examples assume `orca` resolves to the matching desktop CLI.

请使用干净的源码副本、本机 Orca 桌面版 CLI、Node.js 和 npm。开发依赖固定 TypeScript 5.9.3，宿主直接读取 TypeScript。以下示例假定 `orca` 指向当前宿主版本。在 Orca 会话提供 `ORCA_CLI_COMMAND` 时，请优先使用它指定的可执行文件。

## Checks · 检查

Run `inspect` on a clean source export before adding dependencies or generating types. Orca hashes the directory, including local files, and applies a 50 MiB limit. For an existing checkout with local artifacts, stage the reviewed files and use `git checkout-index --all --prefix=./.orca/source-review/` to populate a new, empty directory. Run `inspect` there. Run the Git checks from the original checkout.

请在安装开发依赖或生成类型前，对干净的源码目录执行 `inspect`。宿主会计算整个目录的哈希，包含本地产物，上限 50 MiB。已有本地产物时，可在暂存审阅过的文件后用上述 `git checkout-index` 命令导出到新建空目录，单独检查。Git 差异检查在原仓库执行。

```powershell
orca plugin inspect . --json
npm install --ignore-scripts --no-package-lock
orca plugin types . --json
node node_modules/typescript/lib/tsc.js --noEmit --noUnusedLocals --noUnusedParameters
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
git diff --check
git diff --cached --check
```

Tests and scenarios execute local code. Review unfamiliar changes before running them. Use synthetic workspaces, identifiers, event streams and receipts. Never exercise a live agent to test a delivery rule. Check stale references, partial scans, restarts, cancellations and duplicate receipts. A mocked success does not establish that a specific account or model is available.

测试和场景会在本机执行代码，请先审阅来源。测试仅用合成工作区、标识、事件和回执。覆盖旧引用、部分扫描、重启、取消与重复回执，避免向实际会话发指令。模拟结果无法验证账号或模型是否可用。

## Panel checks · 界面验收

Keep new text in `src/messages.ts` and add tests in both languages. Preserve wire identifiers and user text. Exercise 1, 4, 5, 6, 16, 32 and 80 cards, hidden risk notices, filters, pagination and expanded identity. The component tree tests cover widths of 280, 320, 340 and 400 in both themes. Pixel inspection requires an already minimized or hidden desktop window. Replay the synthetic scenarios without loading a second worker.

新增文案请放在 `src/messages.ts`，同时覆盖中英文，保留协议标识与输入原文。检查不同窗口数、筛选、分页、展开身份和隐藏风险。组件树检查与真实截图分别验收。以下场景截图要求桌面已隐藏或最小化，不会启动第二套守护。

```powershell
foreach ($scene in 'direct','direct_en','relay_windows','relay_windows_en','relay_history','relay_history_en','relay_issues','relay_issues_en','closing_card','closing_card_en','dashboard','dashboard_en','settings_open','settings_open_en','history_full','windows_6_start','windows_6_mixed','windows_6_start_en','windows_6_mixed_en') {
  foreach ($theme in 'light','dark') {
    orca plugin shot . --scenario $scene --theme $theme --width 280 --out ".orca/shots/$scene-$theme.png" --json
  }
}
```

Use `dashboard` and `dashboard_en` at 280, 320, 340 and 400 px in both themes. Verify the rendered text and theme in each frame. Inspect stop controls, ambiguous identifiers, long branches, late receipts and the distinction between direct continuation and stages. Use only synthetic data for public previews.

用 `dashboard` 和 `dashboard_en` 在上述四种宽度、两种主题下分别核对实际画面、语言和主题。检查同尾号标识、长分支、停止入口、延迟回执及后继授权和阶段计划的区别。仅使用合成数据制作公开预览。

Run `python scripts/check-docs.py <clean-directory>` from the checkout for both exports. Install `markdown-it-py` and `Pillow` for this check. It validates local links, badge sources and image files offline.

在仓库中对干净源码和解压包分别运行 `python scripts/check-docs.py <目录>`。该检查需要 `markdown-it-py` 和 `Pillow`，离线核对本地链接、徽章来源和图片。

## Store assets · 商店素材

Keep the manifest ID, unofficial disclosure, eight capabilities and both off-by-default switches intact. Use the approved 1600 × 1000 cover. Rebuild the light and dark previews from settled native scenario captures with synthetic data only. Check the entire frame, caption, alternative text and theme. Never publish live workspace images. Validate screenshots in both the clean export and the extracted ZIP.

商店封面和深浅截图放在 `assets/store/`。核对清单、相对路径、图片尺寸、主题与替代文本。截图仅使用合成场景，排除本机路径和真实会话。正式标签发布后核对 GitHub 发行文件和目录索引状态。保留上一个版本及其校验文件。

## Package · 打包

From the Git checkout, review and stage release files, including any new source files. Use Python 3.10+ with the standard library. The script reads the Git index and refuses unstaged edits to release files. It emits an allowlisted archive and a SHA-256 sidecar in `.orca/releases/`. Existing different artifacts are never overwritten.

在 Git 仓库中审阅并暂存发布文件，包含新增源码和测试。使用 Python 3.10 以上版本运行仓库脚本。脚本仅从 Git 暂存区读取白名单文件，遇到待发布文件有未暂存改动时停止。在 `.orca/releases/` 生成 ZIP 和校验文件，不覆盖内容不同的同名资产。

```powershell
python scripts/package-release.py
Get-FileHash .orca/releases/codex-relay-guard-0.13.0.zip -Algorithm SHA256
```

Extract into an empty directory and repeat the type, validate, inspect, test and check steps there. Verify the same eight capabilities and all documentation links. For installation, extract the ZIP a second time without adding dependencies or generated types. Review the exact installation response. Keep previous tags, archives and checksums unchanged.

独立解压后重新生成类型，执行类型检查、校验、权限审查、测试和场景检查。核对 8 项权限与文档链接。正式安装使用另一个未经写入的解压副本。审批只使用本次安装响应给出的命令。保留旧标签、发行包与校验文件。

[简体中文](README.md) · [English](README.en.md) · [Security](SECURITY.md)
