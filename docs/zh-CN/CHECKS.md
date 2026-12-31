# 连续任务测试门禁

[说明书目录](README.md) · [English](../en/CHECKS.md) · [首页](../../README.md) · v0.12.0

**测试已经通过，为什么还会暂停？** 连续任务的 `DONE` 需要同时证明本次授权、编程工作、真实检查和完整交接。插件只读本机工具记录，既不替你跑测试，也无法判定测试是否覆盖了需求。普通自动接力的 `CONTINUE` 采用[另一套条件](RELAY.md)。

## 先看四项证据

1. **哪一窗做的。** 只认本次启动或授权之后、同一任务的记录。函数或自定义调用与返回按类型和 `call_id` 配对。读取、搜索可以是编程工具，但本身不能证明验收通过。严格历史另需有效用量、至少两条用户角色证据、16–100 个已确认响应及编程工具，达到硬上限时安全规则优先。
2. **最后一次改动之后做了什么。** 已识别的 `apply_patch`、`agy_fast.apply_edits` 等编辑返回后，旧的通过结果失效。含 `HANDOFF.md` 的编辑不按代码编辑计，交接和代码应分开写。任意脚本内的写入与未知工具可能无法识别。先等编辑完成，再单独执行实际验收，检查结束后再写交接。后续识别到失败或未完成的检查会使结果失效。
3. **命令与回执能否配对。** 见下表。成功退出不代表目标覆盖完整。只看到普通输出、后台句柄或某个子进程成功时，请核查最终结果。
4. **交接是否准确。** 仅在真实验收通过时，写本阶段 `DONE`、本次唯一标记、四个非空章节及单独一行 `<!-- guard-check: passed -->`。非末阶段还要写可执行的下一步。标记不能代替工具证据。尚有可安全继续的实质开发用 `CONTINUE`，失败、审批、歧义或不安全的后台写入用 `BLOCKED`。

## 命令速查

下表说明单独调用时的静态识别。右栏中的命令仍可能是有效的项目操作。检查类型包括测试、构建、类型和静态检查。即使插件识别了 `git diff --check`，它也只能检查差异格式，无法代替约定的业务测试。

| 技术栈 | 可识别示例 | 不作为独立通过证据 |
| --- | --- | --- |
| Node / TS | `npm test` · `npm run test:unit` · `pnpm exec vitest` · `yarn build` · `npx vitest run` · `node --test` · `node node_modules/typescript/lib/tsc.js --noEmit` | `npm ci` · `npm --prefix app test` · `node scripts/verify.js` |
| Python | `py -3.12 -B -m unittest discover -s tests -v` · `python3.12 -I -m pytest` · `python -X utf8 -m unittest` · `pytest -q` | `python -c "…"` · `python tests.py` · `pytest --collect-only` |
| Python · env | `uv run --isolated --with pytest python -m pytest` · `poetry run pytest` · `conda run -n ci python -m unittest` · `pipenv run pytest` · `pdm run pytest` | `uv run echo pytest` · `tox` · `nox` |
| Java / JVM | `mvn -q clean test` · `./mvnw verify` · `gradle check` · `./gradlew :app:test` · `gradlew.bat test` | `mvn package` · `mvn test -DskipTests` · `gradle assemble` |
| Go | `go test ./...` · `go vet ./...` · `go build ./...` | `go run main.go` |
| Rust | `cargo test --workspace` · `cargo check` · `cargo build` · `cargo clippy` | `cargo fmt` · `cargo +nightly test` |
| .NET | `dotnet test` · `dotnet.exe test` · `dotnet build` | `dotnet format` · `dotnet run` |
| Bun / Deno / Make | `bun test` · `deno test` · `make test` | `make all` · `make -C api test` |
| Orca / Git | `orca plugin test .` · `orca.exe plugin validate .` · `orca plugin check .` · `git diff --check` | `orca plugin inspect .` · `git status` |

## 隔离环境和包装

```powershell
$env:PYTHONDONTWRITEBYTECODE="1"; & ".\.venv\Scripts\python.exe" -I -B -m unittest discover -s tests -v
```

```sh
PYTHONPATH=src .venv/bin/python -B -m pytest tests -q
```

上面是两种独立示例。按项目选择一条并检查依赖和导入路径，Python 的 `-I` 会忽略 `PYTHONPATH`。可用含空格的带引号路径、PowerShell 字面量环境赋值和调用运算符、简单 POSIX 赋值或 `env`。支持 Python 3 小版本、常用隔离参数、`-W`、`-X`，以及表中受限的环境管理器。可直接运行 `vitest`、`jest`、`tsc`、`eslint`、`ruff`、`mypy`。识别器不验证可执行文件来源，也不分析 npm 或 Make 内部实际做了什么。

- 原生命令工具包括 `exec_command`、`shell_command`、`shell`。支持原始命令及 JSON 字符串字段 `cmd` 或 `command`。对 `functions.exec` 只识别有限的单次字面量 `await tools.exec_command({cmd: "…"})` 形式。计算字符串、复杂转义、多个调用、任意脚本和嵌套 Shell 没有等价保证。可用工具的工作目录参数，避免拼接 `cd`。不会执行日志内容。
- 直接命令限 32,768 个字符输入、512 个参数项。拒绝管道、重定向、命令串、换行、动态展开等形式。帮助、版本、仅收集、空跑及部分跳测参数会被排除。不同工具的自定义参数无法穷举。已识别的 `agy_fast.run_checks` 使用批次回执，不能反推每条命令的意义。
- 优先保留带退出码 0 的完整工具结果。结果最多核对 65,536 个字符。也识别非零项全部通过的 `Checks: N/N passed` 或行首正数 `N passed` 等摘要。非零退出、仍在运行、显式失败、零测试等冲突证据优先拦截。Python 的 `Ran 55 tests … OK` 若没有最终退出证据，单凭这句不放行。回执中保留结构化退出码，避免包装器只返回 stdout。用 `write_stdin` 取回进程结果不会自动将早先的后台调用改判为通过。

## BLOCKED 后接续

1. 查看原窗、关键事件和交接，确认卡在哪一项。区分项目测试失败、命令无法识别、回执不完整、任务身份变化与预算耗尽。
2. 核对原进程是否仍在写入，检查真实结果与已有后继窗口。结果未知时不要并发重跑。已经通过的结果可供人工验收，不能伪造回执或补写通过标记解锁。
3. 有失败先修复。若只是格式不支持，保留隔离环境，在安全、确需再次验收时用上表等效的项目命令并保留最终回执。无法等效时走人工验收。
4. 已暂停的链不会自行恢复。确认无人重复接手后，手动继续剩余工作，或在合格的新任务里只授权剩余范围。不要复制旧标记。参见[状态字典](STATUS.md)。

源码依据为 `src/check-command.ts`、`src/rollout.ts`、`src/chain.ts`，命令和回执用例见 `src/chain.test.ts`。

---

[返回目录](README.md) · [下一章 · 状态与异常速查](STATUS.md)
