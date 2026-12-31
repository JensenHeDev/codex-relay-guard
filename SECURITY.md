# Security and privacy · 安全与隐私

Codex Relay Guard runs as an Orca **trusted worker**. It has the local user's Node.js file and process access. The following eight capabilities describe Orca host API access. They are not a filesystem sandbox. Inspect the source and release before granting approval.

本插件的受信任 Worker 以本机用户的权限运行，可通过 Node.js 访问文件和进程。以下 8 项是 Orca 宿主 API 权限。授权前请核对插件来源和版本，并确认当前窗口允许被守护。

| Capability | Purpose | 用途 |
| --- | --- | --- |
| `workspace:read` | List local workspaces, branches and terminals | 读取本机工作区、分支与终端 |
| `workspace:write` | Locate windows and open handoffs | 定位窗口和打开交接文件 |
| `agent:read` | Observe agent state and events | 查看代理状态及变化 |
| `agent:launch` | Start approved tasks and successors | 启动任务与后继窗口 |
| `terminal:send` | Deliver a stop prompt to a verified CLI | 向已核实的终端发送收尾提醒 |
| `notifications:show` | Display alerts | 桌面通知 |
| `storage:own` | Keep private state, plans and delivery records | 保存私有状态、阶段计划和投递记录 |
| `settings:own` | Read and change Guard settings | 读写插件设置 |

## Local data

The worker reads local Codex JSONL records, including tool input and output for matching and check evidence. The historical cache stores derived state and pairing information. Private storage may include local paths, titles, branches, identifiers, alerts, follow-ups and the current stage plan. When a chain finishes or pauses, stage text in its saved plan is replaced by stage numbers. The original prompt may remain in Orca, Codex logs or local process arguments.

Chat verification reads identity metadata from the Windows Orca index in read-only mode. The worker uses the local Orca CLI to launch tasks and steer verified turns. Messages submitted to an agent are handled under the agent provider's own data policy. Guard does not operate a network service, proxy requests or query online compliance scores. A file named `HANDOFF.md` can contain sensitive work. Exclude it from public commits.

Paired phone reports expose short project and branch names, task state and usage in a registered local folder. Disable reports and verify all three pages are redacted before removing the folder, uninstalling or downgrading. Never enter credentials or confidential material into a goal or stage list.

## 数据范围

插件在本机解析 Codex 日志及工具结果，历史缓存保留派生状态与配对信息。私有存储可能包含路径、标题、分支、标识、事件、跟进记录和当前计划。计划结束或暂停后，已存阶段正文会替换为序号。原始提示仍可能出现在 Orca 对话、Codex 日志或进程参数中。不要在任务和阶段清单中输入凭据或保密资料。

原生 Chat 核验只读 Windows 本机索引中的身份信息。插件通过本机 Orca CLI 启动和引导已核实的会话。交给代理的信息适用代理服务商的数据政策。插件不代理网络请求，不查询站点评分。请将工作区交接文件排除在公开提交之外。手机报告会显示项目和分支短名。请限制文件夹访问，停用或降级前先关闭摘要并核对三页内容。

## Report a concern · 报告问题

Use the repository's private security reporting option when available, or contact the maintainer privately through their published contact method. Include affected versions, expected behavior and a synthetic reproduction. Keep live logs, screenshots of real sessions, paths, identifiers, approval fingerprints and credentials out of public issues.

优先使用仓库提供的私密安全报告渠道，或通过维护者公开的联系渠道私下报告。附上版本、预期行为和合成复现步骤。请勿在公开讨论中粘贴真实日志、会话截图、本机路径、标识、审批指纹或凭据。

[English](README.md) · [简体中文](README.zh-CN.md)
