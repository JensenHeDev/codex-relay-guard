// Synthetic response_item payloads for a fresh stage grant. Replay in order,
// never execute these strings. The boolean is the expected DONE gate outcome.
type Call = { type: 'function_call'; name: string; call_id: string; arguments: string }
type Result = { type: 'function_call_output'; call_id: string; output: string }
type Item = Call | Result |
  { type: 'custom_tool_call'; name: string; call_id: string; input: string } |
  { type: 'custom_tool_call_output'; call_id: string; output: string }
type Example = readonly [id: string, expected: boolean, ...items: Item[]]

const call = (id: string, name: string, args: string): Call =>
  ({ type: 'function_call', call_id: id, name, arguments: args })
const result = (id: string, output: string): Result => ({ type: 'function_call_output', call_id: id, output })
const exec = (id: string, cmd: string) => call(id, 'exec_command', JSON.stringify({ cmd }))
const zero = (output: string) => JSON.stringify({ exit_code: 0, output })
const pass = zero('2 checks passed')
const java = 'java tests/RunjSmoke.java'
const example = (id: string, expected: boolean, cmd: string, output = pass): Example =>
  [id, expected, exec('a', cmd), result('a', output)]

export const commandExamples: readonly Example[] = [
  example('java-source', true, java, zero('RunjSmoke OK')),
  example('java-class', true, 'java -ea -cp "out dir" demo.RunjSmoke --quick'),
  example('java-jar', true, 'java -Dfile.encoding=UTF-8 -jar build/smoke-tests.jar'),
  example('java-path', true, '$env:CI="1"; & "C:\\Program Files\\JDK\\bin\\java.exe" --source 21 .\\tests\\RunjSmoke.java'),
  example('java-compile', true, 'javac -d out tests/RunjSmoke.java && java -ea -cp out RunjSmoke'),
  example('java-plain', false, 'java Main.java tests/RunjSmoke.java'),
  example('java-only-compile', false, 'javac -d out tests/RunjSmoke.java'),
  example('python-script', true, 'env CI=1 python3.12 -I -B tests/test_parser.py -q'),
  example('python-module', true, 'PYTHONPATH=src python -X utf8 -m tests.smoke'),
  example('python-venv', true, 'uv run --isolated python scripts/verify.py'),
  example('python-neutral', true, 'python tests/roundtrip.py', zero('Ran 4 tests in 0.01s\nOK')),
  example('python-neutral-no-count', false, 'python tests/roundtrip.py', zero('OK')),
  example('python-plain', false, 'python tools/export.py --test'),
  example('node-script', true, 'node --enable-source-maps ./test/parser.spec.mjs'),
  example('node-native', true, 'node --import tsx --test tests/parser.test.ts', zero('# tests 2\n# pass 2\n# fail 0')),
  example('ts-script', true, 'tsx scripts/smoke.ts'),
  example('ts-loader', true, 'node --import tsx scripts/verify.ts'),
  example('npm-prefix', true, 'npm --prefix app test', zero('')),
  example('node-argument', false, 'node app.js --test'),
  example('node-literal', false, 'node --test --test-only --help'),
  example('node-directory-decoy', false, 'node ./tests/print.js', zero('OK')),
  example('go-script', true, 'go run ./tests/smoke.go'),
  example('go-package', true, 'go test -count=1 ./...', zero('ok  demo/lib  0.2s')),
  example('go-plain', false, 'go run main.go'),
  example('rust-harness', true, 'rustc --test src/lib.rs -o out/unit && ./out/unit', zero('test result: ok. 3 passed; 0 failed')),
  example('rust-bin', true, 'cargo run --bin smoke -- --quick'),
  example('rust-toolchain', true, 'cargo +stable test --workspace', zero('test result: ok. 2 passed; 0 failed')),
  example('c-compile', true, 'cc -Wall tests/smoke.c -o out/smoke && ./out/smoke'),
  example('cpp-compile', true, 'g++ -std=c++20 -o "out/unit test" tests/unit.cpp && "./out/unit test"'),
  example('cpp-binary', true, '.\\build\\ParserTests.exe --quick'),
  example('compiler-output-mismatch', false, 'gcc tests/test.c -o out/a && ./out/smoke'),
  example('compiler-no-run', false, 'clang++ -c tests/smoke.cpp'),
  example('compiler-msvc', true, 'cl /EHsc tests\\smoke.cpp /Fe:out\\smoke.exe && .\\out\\smoke.exe'),
  example('compiler-sequence', false, 'javac tests/RunjSmoke.java; java tests/RunjSmoke.java'),
  example('compiler-print', false, 'echo javac tests/RunjSmoke.java && java tests/RunjSmoke.java'),
  example('ctest', true, 'ctest --test-dir build --output-on-failure', zero('100% tests passed, 0 tests failed out of 3')),
  example('dotnet-project', true, 'dotnet run --project tests/Smoke/Smoke.csproj -c Release'),
  example('dotnet-assembly', true, 'dotnet ./out/SmokeTests.dll'),
  example('dotnet-test', true, 'dotnet test --no-build', zero('Passed! - Failed: 0, Passed: 4, Skipped: 0, Total: 4')),
  example('dotnet-plain', false, 'dotnet run --project app/App.csproj'),
  example('sh-file', true, 'bash -eu ./scripts/smoke.sh'),
  example('sh-executable', true, './scripts/run-tests.sh'),
  example('ps-file', true, 'pwsh -NoProfile -NonInteractive -File .\\scripts\\verify.ps1'),
  example('ps-direct', true, '& ".\\test suite\\smoke.ps1"'),
  example('ps-inline', false, 'pwsh -Command "Write-Output PASS"'),
  example('unrelated-path', false, 'node ./latest/contest.js'),
  example('shell-builtin', false, 'test -f tests/RunjSmoke.java'),
  example('read-only', false, 'Get-Content tests/RunjSmoke.java'),
  example('read-git', false, 'git status --short'),
  example('print-java', false, 'echo java tests/RunjSmoke.java'),
  example('print-python', false, 'python -c "print(123)" tests/test_a.py'),
  example('print-node', false, 'node -p "42" test.js'),
  example('print-shell', false, 'bash -c "echo PASS" tests/smoke.sh'),
  example('mask-or', false, 'npm test || true'),
  example('mask-exit', false, 'python tests/test_parser.py; exit 0'),
  example('mask-pipe', false, 'go test ./... | tee log'),
  example('mask-and', false, 'npm test && echo PASS'),
  example('mask-literal', false, 'java tests/RunjSmoke.java && exit 0'),
  example('mask-env', false, 'PYTEST_ADDOPTS=--collect-only pytest'),
  example('mask-make-env', false, 'MAKEFLAGS=-n make test'),
  example('mask-subshell', false, 'CI=$(echo 1) pytest'),
  example('mask-comment', false, 'pytest # test'),
  example('mask-newline', false, 'pytest\nexit 0'),
  example('mask-redirect', false, 'python tests/test_a.py 2> errors.txt'),
  example('mask-ignore', false, 'make test -i'),
  example('mask-maven', false, 'mvn -fn test'),
  example('mask-node', false, 'node --eval "console.log(1)" --test'),
  example('mask-embedded', false, 'npm run test:dry-run'),
  example('skip-help', false, 'java --help tests/RunjSmoke.java'),
  example('skip-version', false, 'node -v tests/main.test.js'),
  example('skip-collect', false, 'pytest --collectonly'),
  example('skip-list', false, 'npx jest --listTests=true'),
  example('skip-no-tests', false, 'npm test -- --passWithNoTests=true'),
  example('skip-maven', false, 'mvn clean verify -Dmaven.test.skip=true'),
  example('skip-gradle', false, './gradlew build --exclude-task=:app:test'),
  example('skip-go', false, 'go test ./... -run=^$'),
  example('skip-rust', false, 'cargo test -- --list'),
  example('skip-dotnet', false, 'dotnet test --list-tests'),
  example('skip-make', false, 'make test -n'),
  example('skip-gradle-short', false, 'gradle test -m'),
  example('skip-go-compile', false, 'go test -c ./pkg'),
  example('skip-go-command', false, 'go test -n ./...'),
  example('skip-lint-config', false, 'eslint --print-config src/file.ts'),
  example('skip-ctest', false, 'ctest --test-dir build -N'),
  example('skip-tsc', false, 'tsc --listFilesOnly'),
  example('skip-shell', false, 'bash -n scripts/test.sh'),
  example('skip-powershell', false, 'pwsh -File verify.ps1 -WhatIf'),
]

const terminal = (body: string) => 'Chunk ID: ab\nWall time: 0.1 seconds\nProcess exited with code 0\nOutput:\n' + body
const framework = (id: string, expected: boolean, output: string) => example(id, expected, 'npm test', output)

export const receiptExamples: readonly Example[] = [
  example('native-text', true, java, terminal('RunjSmoke: PASS')),
  example('native-json', true, java, zero('Smoke test passed')),
  example('native-count', true, java, zero('3/3 passed')),
  example('native-cjk', true, java, zero('冒烟测试通过，共 3 项')),
  example('native-silent', false, java, zero('')),
  example('native-vague', false, java, zero('ready')),
  example('native-bare-summary', false, java, '2 passed'),
  framework('exit-only', true, '{"exit_code":0}'),
  framework('exit-legacy', true, '{"output":"2 passed","metadata":{"exit_code":0,"duration_seconds":0.1}}'),
  framework('exit-legacy-conflict', false, '{"exit_code":0,"output":"2 passed","metadata":{"exit_code":1}}'),
  framework('exit-data-only', false, '{"output":"{\\"metadata\\":{\\"exit_code\\":0}}"}'),
  framework('exit-cancelled', false, '{"exit_code":0,"status":"cancelled","output":"2 passed"}'),
  framework('exit-running', false, '{"exit_code":0,"status":"running","output":"2 passed"}'),
  framework('exit-embedded-error', false, '{"exit_code":0,"output":"{\\"ok\\":false}"}'),
  framework('exit-text', true, 'Process exited with code 0'),
  framework('summary-only', false, '2 passed'),
  framework('foreign-summary', false, 'Checks: 2/2 passed'),
  framework('exit-nonzero', false, '{"exit_code":1,"output":"2 passed"}'),
  framework('exit-conflict', false, '{"exit_code":0,"success":false,"output":"2 passed"}'),
  framework('stderr-conflict', false, '{"exit_code":0,"output":"2 passed","stderr":"FAILED (errors=1)"}'),
  framework('exit-missing', false, '{"output":"Process exited with code 0"}'),
  framework('exit-string', false, '{"exit_code":"0","output":"2 passed"}'),
  framework('exit-duplicate', false, '{"exit_code":1,"exit_code":0}'),
  framework('exit-prefix', false, 'Output:\nProcess exited with code 0\n2 passed'),
  framework('running', false, 'Process running with session ID 42\nOutput:\n2 passed'),
  framework('running-and-exit', false, '{"exit_code":0,"session_id":42,"output":"2 passed"}'),
  framework('cell', false, 'Script running with cell ID 4\n2 passed'),
  framework('timeout', false, '{"exit_code":0,"timed_out":true}'),
  framework('truncated', false, terminal('2 passed\n... output truncated ...')),
  framework('oversize', false, zero('2 passed\n' + ' '.repeat(65536))),
  framework('ansi-error', false, zero('\x1b[31mFAIL\x1b[0m suite\n2 passed')),
  framework('tap-failure', false, terminal('not ok 1 - parser\n# pass 2\n# fail 1')),
  framework('tap-skip-all', false, zero('# tests 3\n# pass 0\n# fail 0\n# skipped 3')),
  framework('tap-pass', true, zero('# tests 4\n# pass 3\n# fail 0\n# cancelled 0\n# skipped 1')),
  framework('not-run', false, zero('No tests were executed.')),
  framework('zero-unittest', false, zero('Ran 0 tests in 0.000s\nOK')),
  framework('zero-pytest', false, zero('collected 5 items / 5 deselected / 0 selected')),
  framework('mixed-failure', false, zero('2 passed\n1/2 passed')),
  framework('zero-maven', false, zero('Tests run: 2, Failures: 0, Errors: 0, Skipped: 2')),
  framework('fail-dotnet', false, zero('Failed! - Failed: 1, Passed: 2, Skipped: 0, Total: 3')),
  framework('fail-json', false, zero('{"passed":2,"failed":1,"total":3}')),
  framework('fail-cjk', false, zero('通过 2 项，失败 1 项')),
  framework('zero-errors', true, zero('Tests run: 2, Failures: 0, Errors: 0, Skipped: 0')),
  example('go-empty', false, 'go test ./...', zero('? demo [no test files]')),
  example('go-mixed', true, 'go test ./...', zero('? demo/cli [no test files]\nok demo/lib 0.24s')),
  example('rust-empty', false, 'cargo test', zero('running 0 tests\ntest result: ok. 0 passed; 0 failed')),
  example('rust-mixed', true, 'cargo test', zero('test result: ok. 3 passed; 0 failed\ntest result: ok. 0 passed; 0 failed')),
]

const batch = (commands: string[]) => JSON.stringify({ commands: commands.map(command => ({ command })) })
const batchTool = 'mcp__agy_fast__run_checks'
const summary = 'Checks: 2/2 passed (wall: 20ms)'
const compact = summary + '\n\n- [PASS 12ms] test (`npm test`): OK\n\n- [PASS 9ms] vet (`go vet ./...`): OK'
const checks = batch(['npm test', 'go vet ./...'])
const withJava = batch([java, 'go vet ./...'])
const full = summary + '\n\n## [PASS] smoke (14ms)\n$ ' + java + '\nRunjSmoke OK\n\n## [PASS] vet (9ms)\n$ go vet ./...\n(no output)'
const mcp = (text: string) => JSON.stringify({ content: [{ type: 'text', text }], isError: false })
const script = (output: string) => 'Script completed\nWall time: 0.2 seconds\nOutput:\n' + output
const wrapper = 'text(await tools.exec_command({cmd:"java tests/RunjSmoke.java"}))'
const wrapped = (input: string): Item => ({ type: 'custom_tool_call', name: 'functions.exec', input, call_id: 'a' })
const returned = (output: string): Item => ({ type: 'custom_tool_call_output', call_id: 'a', output })

export const channelExamples: readonly Example[] = [
  ['shell-argv', true, call('a', 'shell', '{"command":["java","tests/RunjSmoke.java"]}'), result('a', pass)],
  ['shell-direct', true, call('a', 'shell_command', '{"command":"java tests/RunjSmoke.java"}'), result('a', terminal('RunjSmoke OK'))],
  ['shell-raw', true, call('a', 'exec_command', java), result('a', pass)],
  ['shell-ambiguous', false, call('a', 'shell', '{"cmd":"pytest","command":"echo ok"}'), result('a', pass)],
  ['shell-duplicate', false, call('a', 'exec_command', '{"cmd":"echo ok","cmd":"npm test"}'), result('a', pass)],
  ['wrapped-literal', true, wrapped(wrapper), returned(script(pass))],
  ['wrapped-options', true, wrapped("text(await tools.exec_command({workdir: '.', cmd:'java tests/RunjSmoke.java', yield_time_ms: 5000}))"), returned(script(pass))],
  ['wrapped-false-exit', false, wrapped('text((await tools.exec_command({cmd:"npm test"})).output)'), returned(script('{"exit_code":0}'))],
  ['wrapped-expression', false, wrapped('text(await tools.exec_command({cmd:"npm test" + arg}))'), returned(script(pass))],
  ['wrapped-stdout', false, wrapped('text((await tools.exec_command({cmd:"npm test"})).output)'), returned(script('2 passed'))],
  ['wrapped-spread', false, wrapped('text(await tools.exec_command({cmd:"npm test", ...more}))'), returned(script(pass))],
  ['wrapped-print', false, wrapped(wrapper + '; text("2 passed")'), returned(script(pass))],
  ['batch-summary', true, call('a', batchTool, checks), result('a', summary)],
  ['batch-compact', true, call('a', batchTool, checks), result('a', mcp(compact))],
  ['batch-row-conflict', false, call('a', batchTool, checks), result('a', mcp(compact.replace('PASS 9ms', 'FAIL 9ms')))],
  ['batch-full', true, call('a', 'agy_fast.run_checks', withJava), result('a', mcp(full))],
  ['batch-wrapper', true, wrapped('text(await tools.mcp__agy_fast__run_checks(' + withJava + '))'), returned(script(mcp(full)))],
  ['batch-missing', false, call('a', batchTool, '{}'), result('a', summary)],
  ['batch-count', false, call('a', batchTool, checks), result('a', 'Checks: 1/1 passed')],
  ['batch-mixed', false, call('a', batchTool, batch(['npm test', 'echo PASS'])), result('a', summary)],
  ['batch-read', false, call('a', batchTool, batch(['git status', 'cat tests/test.py'])), result('a', summary)],
  ['batch-masked', false, call('a', batchTool, batch(['npm test || true', 'go vet ./...'])), result('a', summary)],
  ['batch-no-detail', false, call('a', batchTool, withJava), result('a', summary)],
  ['batch-cmd-mismatch', false, call('a', batchTool, withJava), result('a', mcp(full.replace(java, 'echo ok')))],
  ['batch-cross-credit', false, call('a', batchTool, withJava), result('a', mcp(full.replace('RunjSmoke OK', '').replace('(no output)', '2 passed')))],
  ['batch-empty', false, call('a', batchTool, withJava), result('a', mcp(full.replace('RunjSmoke OK', '0 tests ran')))],
  ['batch-partial', false, call('a', batchTool, checks), result('a', 'Checks: 1/2 passed, 1 not run')],
  ['batch-extra', false, call('a', batchTool, checks), result('a', summary + '\nChecks: 2/2 passed')],
  ['batch-error', false, call('a', batchTool, checks), result('a', mcp(summary).replace('false', 'true'))],
  ['batch-foreign', false, call('a', batchTool, checks), result('a', '{"exit_code":0}')],
  ['batch-comment', false, wrapped('// tools.mcp__agy_fast__run_checks({})\ntext("Checks: 2/2 passed")'), returned(script(summary))],
]

const edit = (input: string) => call('e', 'apply_patch', '*** Begin Patch\n' + input + '\n*** End Patch')
const code = edit('*** Update File: src/a.ts\n@@\n-old\n+new')
const handoff = '*** Add File: HANDOFF.md\n+progress'
const edited = result('e', 'Success. Updated the following files:\nM src/a.ts')
const run = exec('a', 'npm test')
const ok = result('a', pass)
const fail = result('b', '{"exit_code":1,"output":"1 failed"}')
const running = result('a', '{"session_id":42,"output":"2 passed"}')
const poll = call('b', 'write_stdin', '{"session_id":42,"chars":""}')

export const sequenceExamples: readonly Example[] = [
  ['edit-after', false, run, ok, code, edited],
  ['edit-before', true, code, edited, run, ok],
  ['edit-late-result', false, run, code, edited, ok],
  ['edit-overlap', false, code, run, edited, ok],
  ['edit-mixed', false, run, ok, edit('*** Update File: src/a.ts\n@@\n-old\n+new\n' + handoff), edited],
  ['edit-mention', false, run, ok, edit('*** Update File: src/a.ts\n@@\n+// HANDOFF.md'), edited],
  ['edit-nested', false, run, ok, edit('*** Update File: docs/HANDOFF.md\n@@\n+text'), edited],
  ['edit-root', true, run, ok, edit(handoff), result('e', 'Success. Updated the following files:\nA HANDOFF.md')],
  ['edit-batch', false, run, ok, call('e', 'mcp__agy_fast__apply_edits',
    '{"edits":[{"path":"HANDOFF.md","create":"doc"},{"path":"src/a.ts","create":"code"}]}'), result('e', 'Applied edits to 2 files')],
  ['read-after', true, run, ok, exec('b', 'git status'), result('b', zero(''))],
  ['later-native-failure', false, run, ok, exec('b', java), fail],
  ['later-skip', false, run, ok, exec('b', 'pytest --collect-only'), result('b', zero('2 collected'))],
  ['later-masked', false, run, ok, exec('b', 'npm test || true'), result('b', pass)],
  ['parallel-failure-first', false, run, exec('b', 'pytest'), fail, ok],
  ['parallel-failure-last', false, run, exec('b', 'pytest'), ok, fail],
  ['parallel-pass', true, run, exec('b', 'pytest'), result('b', pass), ok],
  ['retry-after-failure', true, exec('b', 'pytest'), fail, run, ok],
  ['wrong-call', false, run, result('b', pass)],
  ['wrong-kind', false, run, returned(pass)],
  ['duplicate-inflight', false, run, run, ok, ok],
  ['receipt-replay', false, run, result('a', '{"exit_code":1}'), ok],
  ['compile-separate', true, exec('c', 'javac -d out tests/RunjSmoke.java'), result('c', zero('')),
    exec('j', 'java -cp out RunjSmoke'), result('j', zero('RunjSmoke OK'))],
  ['compile-failed', false, exec('c', 'javac -d out tests/RunjSmoke.java'), result('c', '{"exit_code":1}'),
    exec('j', 'java -cp out RunjSmoke'), result('j', zero('RunjSmoke OK'))],
  ['handle-only', false, run, running],
  ['handle-paired', true, run, running, poll, result('b', pass)],
  ['handle-wrong', false, run, running, call('b', 'write_stdin', '{"session_id":43,"chars":""}'), result('b', pass)],
  ['handle-input', false, run, running, call('b', 'write_stdin', '{"session_id":42,"chars":"y"}'), result('b', pass)],
  ['handle-native', true, exec('a', java), result('a', '{"session_id":42,"output":"RunjSmoke OK"}'), poll, result('b', zero(''))],
  ['handle-exit-failed', false, run, running, poll, fail],
  ['handle-edited', false, run, running, code, edited, poll, result('b', pass)],
  ['handle-earlier-error', false, run, result('a', '{"session_id":42,"output":"1 failed"}'), poll, result('b', pass)],
  ['handle-outstanding', false, run, running, exec('b', 'pytest'), result('b', pass)],
  ['handle-unrelated', false, exec('a', 'git status'), running, poll, result('b', pass)],
  ['handle-collision', false, run, running, exec('c', java), result('c', '{"session_id":42}'), poll, result('b', pass)],
  ['handle-detached', false, poll, result('b', pass)],
]
