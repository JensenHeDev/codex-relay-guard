# 连续任务测试门禁

[说明书目录](README.md) · [English](../en/CHECKS.md) · [首页](../../README.md) · v0.14.0

**测试通过了，为什么阶段还会暂停？** 多阶段计划的 `DONE` 同时要求本次授权、配对的编程工具、可核实的验收和有效交接。插件只读本机工具记录，不会执行日志里的命令，也无法判断测试是否覆盖需求。普通接力和单任务续窗见[选择接力方式](RELAY.md)。

## 从最后一次修改到交接

1. **等编辑完成。** 发起可识别的编辑就会清除旧结果。即使编辑失败，或之前启动的检查在修改后才通过，也要等编辑结束后再验收。编辑工具内置的 `verify` 不能代替独立检查。
2. **单独运行约定的检查。** 保留包含最终退出状态和实际输出的完整工具回执。并行检查必须全部结束且全部通过，返回顺序不影响结论。失败后先排查，等上一轮结束再开始新一轮。无关检查通过不能证明原问题已解决。
3. **最后单独写根目录 `HANDOFF.md`。** 只有能确认所有编辑目标均为这个文件时，才保留验收结果。混改、移动到其他路径、子目录同名文件、正文提及文件名或附带执行命令均不享受豁免。用明确的补丁或编辑工具，避免重定向写交接。
4. **如实报告。** 只有本窗验收通过才写 `DONE`，原样保留本次标记，另起一行写一次 `<!-- guard-check: passed -->`。按顺序填满四节，非末阶段还要写可执行的下一步。有可安全继续的实质工作写 `CONTINUE`。遇到失败、审批、歧义或不安全的后台写入用 `BLOCKED`。结果未知时写明待核实项，不能报通过。

## 同一条命令，哪些回执算数

下表只判断这一项验收。每条命令都假定来自本次授权后的配对调用。示例均为合成记录，手写或打印这些文字不会产生有效回执。

| 命令 | 工具回执（合成示例） | 计入 | 原因 |
| --- | --- | --- | --- |
| `java tests/RunjSmoke.java` | `{"exit_code":0,"output":"RunjSmoke OK"}` | ✓ | 具名入口有明确通过行。 |
| `java tests/RunjSmoke.java` | `{"exit_code":0}` | ✗ | 独立入口缺少通过输出。 |
| `java tests/RunjSmoke.java` | `{"exit_code":0,"output":"Ran 0 tests\nOK"}` | ✗ | 零用例优先于 OK。 |
| `python tests/roundtrip.py` | `{"exit_code":0,"output":"Ran 4 tests in 0.01s\nOK"}` | ✓ | 文件名中性，有非零用例统计。 |
| `python tests/roundtrip.py` | `{"exit_code":0,"output":"OK"}` | ✗ | 没有用例数。 |
| `npm --prefix app test` | `{"exit_code":0}` | ✓ | 已知命令，退出明确且无冲突。 |
| `npm test` | `2 passed` | ✗ | 只有摘要，没有退出状态。 |
| `npm test` | `{"exit_code":0,"output":"2 passed","stderr":"1 failed"}` | ✗ | 错误流报告失败。 |

## 命令速查

- **已知检查**包括测试、构建、类型和静态检查。明确退出码 0 且无冲突时可以计入。`git diff --check` 只查差异格式，仍需完成约定的业务测试。
- **具名测试入口**的文件名、模块、类或目标含独立的 `test`、`spec`、`smoke`、`verify`、`check` 等词，支持驼峰和常见分隔符。除退出码 0 外，还须有明确的通过行，如 `RunjSmoke: PASS`、`冒烟测试通过` 或非零通过数。普通应用带测试路径参数也不算。
- **名称中性的入口**在 `tests/`、`spec/` 等测试目录下还需非零用例统计。无需为了识别而新增构建清单。插件无法审计脚本内部的断言、可执行文件来源或任意外部写入。

| 技术栈 | 已知检查 | 具名测试入口 | 不计入验收 |
| --- | --- | --- | --- |
| Node / TS | `npm test` · `npm --prefix app test` · `pnpm exec vitest` · `node --test` · `node node_modules/typescript/lib/tsc.js --noEmit` | `node scripts/verify.js` · `node --import tsx scripts/verify.ts` · `tsx scripts/smoke.ts` | `npm ci` · `node app.js --test` · `npx jest --listTests` · `npm test -- --passWithNoTests` |
| Python | `py -3.12 -B -m unittest discover -s tests -v` · `python3.12 -I -m pytest` · `ruff check .` · `mypy src` | `python tests.py` · `python -X utf8 -m tests.smoke` | `python tools/export.py --test` · `pytest --collect-only` |
| Python · env | `uv run --isolated --with pytest python -m pytest` · `poetry run pytest` · `conda run -n ci python -m unittest` · `pipenv run pytest` · `pdm run pytest` | `uv run --isolated python scripts/verify.py` | `uv run echo pytest` · `PYTEST_ADDOPTS=--collect-only pytest` |
| Java / JVM | `mvn -q clean test` · `./mvnw verify` · `./gradlew :app:test` | `java tests/RunjSmoke.java` · `java -ea -cp "out dir" demo.RunjSmoke` · `java -jar build/smoke-tests.jar` | `java Main.java tests/RunjSmoke.java` · `mvn test -DskipTests` · `gradle test -x test` |
| Go | `go test ./...` · `go vet ./...` · `go build ./...` | `go run ./tests/smoke.go` | `go run main.go` · `go test -c ./pkg` |
| Rust | `cargo +stable test --workspace` · `cargo check` · `cargo clippy` | `cargo run --bin smoke` | `cargo test --no-run` · `cargo test -- --list` |
| C / C++ | `ctest --test-dir build --output-on-failure` | `./build/ParserTests.exe` · `cc tests/smoke.c -o out/smoke && ./out/smoke` | `ctest -N` · `gcc -c tests/smoke.c` |
| .NET | `dotnet test --no-build` · `dotnet build` | `dotnet run --project tests/Smoke/Smoke.csproj` · `dotnet ./out/SmokeTests.dll` | `dotnet test --list-tests` · `dotnet format` |
| Shell / PowerShell | — | `bash -eu ./scripts/smoke.sh` · `pwsh -NoProfile -File scripts/verify.ps1` | `bash -n scripts/test.sh` · `pwsh -File verify.ps1 -WhatIf` · `echo PASS` |
| Bun / Deno / Make | `bun test` · `deno test` · `make -C api test` | — | `make all` · `make test -n` |
| Orca / Git | `orca plugin test .` · `orca.exe plugin validate .` · `orca plugin check .` · `git diff --check` | — | `orca plugin inspect .` · `git status` |

**编译与执行。** 单独的 `javac`、`rustc` 或 C/C++ 编译器只作准备。支持有限的两段组合，如 `javac -d out tests/RunjSmoke.java && java -ea -cp out RunjSmoke`、`rustc --test src/lib.rs -o out/unit && ./out/unit` 和 `npm run build && npm test`。按语言核对入口和产物，Rust 测试程序还需非零统计。分开调用时，编译失败须先以相同编译命令成功重建，再运行测试。不要并行提交有先后依赖的步骤。

## 隔离环境与命令边界

```powershell
$env:PYTHONDONTWRITEBYTECODE="1"; & ".\.venv\Scripts\python.exe" -I -B -m unittest discover -s tests -v
```

```sh
PYTHONPATH=src .venv/bin/python -B -m pytest tests -q
```

两条命令分别演示 PowerShell 和 POSIX 环境。按项目选用并核对依赖和导入路径，Python 的 `-I` 会忽略 `PYTHONPATH`。支持带引号的路径、PowerShell 字面量赋值和调用运算符、简单 POSIX 赋值或 `env`。仅识别有限的环境变量和参数，不能用 `MAKEFLAGS`、`PYTEST_ADDOPTS` 或 `NODE_OPTIONS` 改写执行方式。

直接命令输入最多 32,768 个字符、512 个参数项，单段最多 16 个环境赋值。用工具参数指定工作目录。除上述有限的编译或构建链外，请拆开命令。管道、重定向、换行、动态展开、嵌套 Shell、`|| true` 和 `; exit 0` 都不能证明验收。帮助、版本、仅列举、仅收集、干跑、跳测及忽略失败等已知参数会被排除。

## 如何保留回执

- **终端。** `exec_command`、`shell_command`、`shell` 支持原始命令或唯一的 `cmd` / `command` 字符串字段。`shell` 也支持字符串参数数组。回执需有顶层数值 `exit_code: 0`、旧版 `metadata.exit_code: 0` 或工具开头的 `Process exited with code 0` 等明确证据。输出正文内嵌的退出码、命令回显和单独的通过摘要均不算。
- **包装。** `functions.exec` 仅支持受限的单次字面量调用，如 `text(await tools.exec_command({cmd:"java tests/RunjSmoke.java"}))`。保留完整返回对象。只转发 `.output`、拼接参数、插值、展开、重复键、多条语句或外层脚本完成均不能证明子进程成功。
- **批次。** `agy_fast.run_checks` 逐项核对 1–64 条命令。首行必须是唯一的 `Checks: N/N passed` 汇总，N 与请求数一致。只有全为已知检查时才接受纯汇总。若有明细，顺序、命令原文、数量和状态都要匹配。独立入口必须在自己的完整明细中提供正向输出，不能借用相邻项的结果。选 `outputMode: "full"` 或单独运行。混入只读、打印、跳过或未执行项，整个批次均不通过。
- **后台。** 句柄只说明调用已返回。只有同一授权、同一任务、原检查的唯一有效 `session_id`，才可用空输入 `write_stdin` 续取最终结果。早先分片的失败、期间编辑、句柄冲突或其他进程的成功都不能补成通过。插件不会主动轮询。收尾时短命令至多短暂确认一次，结果未明时不要重跑。

**冲突优先。** 单份回执最多 65,536 个字符。非零退出、运行中、超时、取消、截断、错误流失败、部分通过、零用例或全部跳过都会阻止通过。例如，`通过：0` 和 `0 项测试通过` 都表示没有用例通过，`未通过：0` 则表示没有失败。Go 和 Rust 在同一份回执中有实际通过的包或目标时，可以同时有空包或空文档测试。任何真实失败仍优先。

## 暂停后怎么处理

先检查原窗和关键事件，核对任务、配对回执、进程是否仍在写入及是否已有后继。严格历史还要求有效用量、至少两条用户角色证据、16–100 个已确认响应和编程工具，硬上限优先。格式不受支持时保留原始结果供人工验收。只在安全且确有必要时重新执行等效检查。已暂停的链不会自行恢复，确认无人重复接手后手动继续或仅授权剩余范围。不要复制旧标记。参见[状态字典](STATUS.md)和[核验原理](INTERNALS.md)。

---

[返回目录](README.md) · [下一章 · 状态与异常速查](STATUS.md)
