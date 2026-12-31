# Stage verification

[Manual](README.md) · [简体中文](../zh-CN/CHECKS.md) · [Home](../../README.en.md) · v0.12.0

**Why would a passing suite pause a stage?** Staged `DONE` needs evidence of this grant, coding work, an actual check and a valid handoff. Guard reads local tool records. It cannot run your tests or decide whether they cover the requirements. Regular `CONTINUE` follows [different rules](RELAY.md).

## Four checks

1. **Which window did the work?** Evidence must belong to this task after launch or authorization. Function and custom calls pair by type and `call_id`. Reads and searches can count as coding activity without proving validation. Strict history also needs usage snapshots, at least two user-role records, 16–100 confirmed responses and a coding tool. Hard stops take priority.
2. **Was the last edit checked?** Recognized edits such as `apply_patch` and `agy_fast.apply_edits` invalidate previous success when they return. Edits mentioning `HANDOFF.md` do not count as code edits. Write the handoff separately. Shell writes and unknown tools can be invisible. Finish edits first, run the actual check separately, then write the handoff. A later recognized failed or unfinished check invalidates success.
3. **Does the receipt match a recognized command?** Use the table below. A successful exit alone cannot establish coverage. Inspect the final result if all you have is stdout, a background handle or one successful subprocess.
4. **Is the report accurate?** Only after real acceptance, write the current stage's `DONE`, the supplied unique marker, four nonempty sections and the standalone line `<!-- guard-check: passed -->`. Include an actionable next step unless this is the final stage. Markers cannot replace tool evidence. Use `CONTINUE` for remaining substantive work that can proceed safely. Use `BLOCKED` for failure, approval, ambiguity or unsafe background writes.

## Command reference

The table describes static recognition of separate commands. Entries on the right may still be valid project operations. Tests, builds, type checks and static checks can qualify. Even when recognized, `git diff --check` only checks the diff format. Run the agreed functional tests.

| Stack | Recognized examples | Insufficient on their own |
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

## Isolation and wrappers

```powershell
$env:PYTHONDONTWRITEBYTECODE="1"; & ".\.venv\Scripts\python.exe" -I -B -m unittest discover -s tests -v
```

```sh
PYTHONPATH=src .venv/bin/python -B -m pytest tests -q
```

These are independent examples. Choose an appropriate environment and check dependencies and import paths. Python `-I` ignores `PYTHONPATH`. Quoted executable paths, literal PowerShell environment assignments and call operator, simple POSIX assignments and `env` are supported. Python 3 minor versions, common isolation flags, `-W`, `-X` and limited environment manager forms are recognized. Direct runners include `vitest`, `jest`, `tsc`, `eslint`, `ruff` and `mypy`. Guard cannot attest executable provenance or inspect the commands inside npm scripts or Make targets.

- Direct tools include `exec_command`, `shell_command` and `shell`. Raw commands and JSON string fields named `cmd` or `command` work. For `functions.exec`, only limited single literal calls like `await tools.exec_command({cmd: "…"})` are recognized. Computed strings, complex escaping, multiple calls, arbitrary scripts and nested shells are unreliable. Pass the working directory as a tool option instead of chaining `cd`. Log content is never executed.
- Direct command input is bounded at 32,768 characters and 512 command words. Pipes, redirection, command lists, newlines and dynamic expansions are rejected. Help, version, collection-only, dry runs and some test-skipping flags are excluded. Project-specific options cannot be exhaustively detected. Recognized `agy_fast.run_checks` batches use a batch receipt. That receipt cannot establish the purpose of each command.
- Preserve a complete result with exit code 0. Results are bounded at 65,536 characters. Positive all-passed summaries such as `Checks: N/N passed` or a line starting with positive `N passed` can also qualify. Conflicting evidence such as nonzero exit, still running, explicit failure or zero tests takes precedence. Python's `Ran 55 tests … OK` alone does not establish final exit. Keep the structured exit code instead of returning only stdout from a wrapper. A later `write_stdin` receipt does not automatically upgrade an earlier background call.

## Recovery after BLOCKED

1. Check the original window, key events and handoff. Distinguish a failing suite from an unrecognized command, an incomplete receipt, an identity change or a depleted budget.
2. Verify whether the process is still writing, its actual result and whether a successor exists. Never run a duplicate while the outcome is unknown. Previously passing results can inform manual review. Do not manufacture receipts or add a pass marker to unlock a chain.
3. Fix genuine failures first. For unsupported syntax, preserve isolation and use an equivalent project command above with final receipt only when another run is safe and needed. If no equivalent exists, verify manually.
4. A paused plan does not restart itself. Check for other owners, then resume manually or authorize only the remaining scope in an eligible new task. Never reuse a marker. See [status and recovery](STATUS.md).

See `src/check-command.ts`, `src/rollout.ts`, `src/chain.ts` and the command and receipt cases in `src/chain.test.ts`.

---

[All topics](README.md) · [Next · Status and recovery](STATUS.md)
