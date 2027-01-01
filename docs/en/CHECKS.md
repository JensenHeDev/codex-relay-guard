# Stage verification

[Manual](README.md) · [简体中文](../zh-CN/CHECKS.md) · [Home](../../README.en.md) · v0.14.0

**Why would a passing suite pause a stage?** Staged `DONE` requires a current grant, paired coding tools, a verifiable check and a valid handoff. Guard reads local tool records. It never executes commands from a log and cannot judge test coverage. See [Choose a relay mode](RELAY.md) for regular and single-task continuation.

## From the last edit to the handoff

1. **Wait for edits to finish.** Starting a recognized edit invalidates earlier results. Even if the edit fails or a test started earlier finishes later, run acceptance checks after the edit ends. An editor’s built-in `verify` cannot replace an independent check.
2. **Run the agreed checks separately.** Keep complete tool receipts with final exit status and actual output. Overlapping checks must all finish and pass, in any order. Investigate failures and wait for that round to end before retrying. Passing an unrelated check cannot establish that the original problem is fixed.
3. **Write root `HANDOFF.md` separately, last.** Guard preserves success only when it can verify that every edit target is that file. Mixed edits, moves elsewhere, nested namesakes, a mention in the body or an attached command do not qualify for this exception. Use an explicit patch or editing tool and avoid shell redirection.
4. **Report the actual outcome.** Use `DONE` only after successful validation in this window. Preserve the supplied marker and add `<!-- guard-check: passed -->` exactly once on its own line. Fill all four sections in order and give an actionable next step unless this is the final stage. Use `CONTINUE` for substantive work that can proceed safely and `BLOCKED` for failure, approval, ambiguity or unsafe background writes. Record unknown results as pending.

## Which receipts count?

Each row shows one paired check after authorization. These records are synthetic. Typing or printing the examples cannot establish success.

| Command | Tool receipt (synthetic) | Counts | Reason |
| --- | --- | --- | --- |
| `java tests/RunjSmoke.java` | `{"exit_code":0,"output":"RunjSmoke OK"}` | ✓ | The named test reports success. |
| `java tests/RunjSmoke.java` | `{"exit_code":0}` | ✗ | The standalone test produced no passing output. |
| `java tests/RunjSmoke.java` | `{"exit_code":0,"output":"Ran 0 tests\nOK"}` | ✗ | Zero tests override OK. |
| `python tests/roundtrip.py` | `{"exit_code":0,"output":"Ran 4 tests in 0.01s\nOK"}` | ✓ | The generic filename requires a positive count. |
| `python tests/roundtrip.py` | `{"exit_code":0,"output":"OK"}` | ✗ | The count is missing. |
| `npm --prefix app test` | `{"exit_code":0}` | ✓ | The known command exited cleanly. |
| `npm test` | `2 passed` | ✗ | The summary lacks an exit status. |
| `npm test` | `{"exit_code":0,"output":"2 passed","stderr":"1 failed"}` | ✗ | Standard error reports a failure. |

## Command reference

- **Known checks** include tests, builds, type checks and static analysis. A clear exit code of 0 can qualify in the absence of conflicts. `git diff --check` checks diff formatting only. Run the agreed functional tests too.
- **Named tests** have a word such as `test`, `spec`, `smoke`, `verify` or `check` in the actual filename, module, class or target. Common separators and camel case work. Exit 0 also needs a clear passing line such as `RunjSmoke: PASS`, `Smoke test passed` or a positive pass count. A test path passed to an ordinary application does not qualify.
- **Generic filenames** in test directories such as `tests/` or `spec/` require a positive test count. No new build manifest is needed. Guard cannot audit script assertions, executable provenance or arbitrary external writes.

| Stack | Known check | Named test | Does not qualify |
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

**Compile and run.** Standalone `javac`, `rustc` and C/C++ compiler calls are preparation only. Supported two-step forms include `javac -d out tests/RunjSmoke.java && java -ea -cp out RunjSmoke`, `rustc --test src/lib.rs -o out/unit && ./out/unit` and `npm run build && npm test`. Guard checks the entry point and output target for the language. The Rust harness also needs a positive count. With separate calls, a failed compile requires a successful rebuild with the same command before testing. Keep dependent steps out of parallel batches.

## Isolation and command syntax

```powershell
$env:PYTHONDONTWRITEBYTECODE="1"; & ".\.venv\Scripts\python.exe" -I -B -m unittest discover -s tests -v
```

```sh
PYTHONPATH=src .venv/bin/python -B -m pytest tests -q
```

These PowerShell and POSIX examples are independent. Choose the appropriate environment and check dependencies and import paths. Python `-I` ignores `PYTHONPATH`. Guard recognizes quoted paths, literal PowerShell assignments and the call operator, simple POSIX assignments and `env`. Only a limited set of variables and options qualify. Overrides such as `MAKEFLAGS`, `PYTEST_ADDOPTS` and `NODE_OPTIONS` are excluded.

Direct input is limited to 32,768 characters and 512 command words, with up to 16 environment assignments per segment. Pass the working directory as a tool option. Split commands except for supported compile or build chains. Pipes, redirection, newlines, dynamic expansions, nested shells, `|| true` and `; exit 0` cannot establish success. Guard excludes known help, version, listing, collection-only, dry-run, test-skipping and failure-masking options.

## Keep the complete receipt

- **Terminal tools.** `exec_command`, `shell_command` and `shell` take a raw command or one string field, `cmd` or `command`. `shell` also accepts an array of string arguments. Preserve a top-level numeric `exit_code: 0`, legacy `metadata.exit_code: 0` or a runner header such as `Process exited with code 0`. Exit codes embedded in output, echoed commands and standalone pass summaries do not qualify.
- **Wrappers.** `functions.exec` accepts a limited single literal call such as `text(await tools.exec_command({cmd:"java tests/RunjSmoke.java"}))`. Keep the entire return object. Forwarding only `.output`, concatenation, interpolation, spread, duplicate keys, multiple statements and the outer script finishing cannot establish subprocess success.
- **Batches.** `agy_fast.run_checks` checks each of 1–64 commands. The first line must be the only `Checks: N/N passed` summary, with N equal to the request count. A summary alone works only for a batch of known checks. Details, when present, must match the order, exact commands, count and status. Each standalone test needs its own passing output in full detail. A neighboring result cannot supply it. Use `outputMode: "full"` or run the check separately. Reads, prints, skipped commands or unrun items invalidate the batch.
- **Background commands.** A handle confirms only that the tool returned. An empty-input `write_stdin` can supply the final result for the original check’s unique active `session_id` in the same grant and task. An earlier failed chunk, intervening edit or handle conflict invalidates the check. Another process cannot settle it. Guard never polls. When closing, allow at most one brief follow-up for a short command. Never rerun an uncertain job.

**Conflicts take priority.** A receipt is limited to 65,536 characters. Nonzero exits, running states, timeouts, cancellation, truncation, failures on stderr, partial passes, zero tests and all-skipped runs prevent success. In Chinese output, `通过：0` and `0 项测试通过` mean zero passes, while `未通过：0` means zero failures. Go and Rust can include empty packages or documentation tests alongside a passing package or target in the same receipt. Any actual failure still takes priority.

## Recovery after a pause

Inspect the source window and events. Verify the task, paired receipts, possible background writes and any existing successor. Strict history also requires valid usage, at least two user-role records, 16–100 confirmed responses and a coding tool. Hard stops take priority. Keep unsupported results for manual review. Run an equivalent check again only when safe and necessary. A paused chain does not resume automatically. Check for other owners, then continue manually or authorize only the remaining work. Never reuse an old marker. See [Status and recovery](STATUS.md) and [How verification works](INTERNALS.md).

---

[All topics](README.md) · [Next · Status and recovery](STATUS.md)
