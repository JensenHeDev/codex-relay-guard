import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { checkCommand, commandPlan, isCheck } from './check-command'
import { invocation } from './check-invocation'
import { literal } from './check-literal'
import { checkResult } from './check-result'
import { createEmptyMeter, observeRolloutEvent } from './rollout'

// Read the published examples as data only. Never run commands from a manual.
test('both manuals classify the same commands and paired receipts correctly', () => {
  function replay(locale: string) {
    const manual = readFileSync(new URL('../docs/' + locale + '/CHECKS.md', import.meta.url), 'utf8')
    const rows = manual.split(/\r?\n/).filter(line => line.startsWith('| ') && line.includes('`'))
    const receipts: string[][] = [], commands: string[][] = []
    const snippets = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map(match => match[1])
    for (const row of rows) {
      const cells = row.slice(2, -2).split(' | ')
      assert.equal(cells.length, 4, row)
      if (cells[0].startsWith('`')) {
        const [cmd] = snippets(cells[0]), [receipt] = snippets(cells[1])
        const check = commandPlan(cmd)
        assert.ok(isCheck(check) && !!receipt && ['✓', '✗'].includes(cells[2]), row)
        assert.equal(checkResult(receipt, check.kind).passed, cells[2] === '✓', row)
        receipts.push([cmd, receipt, cells[2]])
      } else {
        for (const [i, cell] of cells.slice(1).entries()) {
          const examples = snippets(cell)
          assert.ok(cell === '—' || examples.length > 0, row)
          for (const cmd of examples) {
            const check = commandPlan(cmd)
            const level = !isCheck(check) ? 'excluded' : check.kind === 'go' || check.kind === 'rust' ? 'known' : check.kind
            assert.equal(level, ['known', 'named', 'excluded'][i], cmd)
            commands.push([cmd, level])
          }
        }
      }
    }
    const isolation = [...manual.matchAll(/^```(?:powershell|sh)\r?\n([^\r\n]+)\r?\n```/gm)].map(m => m[1])
    assert.equal(isolation.length, 2)
    for (const cmd of isolation) assert.equal(commandPlan(cmd).kind, 'known', cmd)
    assert.ok(receipts.length >= 8 && commands.length >= 50)
    return { receipts, commands, isolation }
  }
  assert.deepEqual(replay('zh-CN'), replay('en'))
})

test('bounded decoding rejects duplicate, dynamic, malformed and deeply nested data', () => {
  for (const raw of ['{"cmd":"echo","c\\u006dd":"pytest"}', '{"a":1,}', '{"__proto__":{}}',
    '{"x":[1,,2]}', '{"a":false}{}', '['.repeat(100) + ']'.repeat(100)]) assert.equal(literal(raw), undefined)
  for (const raw of ["{cmd:'echo',cmd:'pytest'}", '{cmd: \x60npm \x24{task}\x60}', '{cmd:"npm test", ...x}',
    '{cmd:make()}', '{[key]:"pytest"}']) assert.equal(literal(raw, true), undefined)
  assert.equal(invocation({ name: 'exec_command', arguments: '{"cmd":"pytest","shell":"custom"}' }).kind, 'reject')
  assert.equal(invocation({ name: 'shell', arguments: '{"command":["sh","-c","echo ok"]}' }).kind, 'reject')
  assert.equal(invocation({ name: 'shell', arguments: '{"command":["pytest",42]}' }).kind, 'reject')
  assert.equal(invocation({ name: 'functions.exec', input: "text(await tools.exec_command({cmd:'java tests\\\\RunjSmoke.java'}))" }).kind, 'named')
})

test('check limits apply to the whole command and the original receipt before trimming', () => {
  assert.ok(checkCommand('pytest'.padEnd(32768)))
  assert.ok(!checkCommand('pytest'.padEnd(32769)))
  assert.ok(checkCommand('pytest' + ' a'.repeat(511)))
  assert.ok(!checkCommand('pytest' + ' a'.repeat(512)))
  assert.ok(checkCommand('CI=1 '.repeat(16) + 'pytest'))
  assert.ok(!checkCommand('CI=1 '.repeat(17) + 'pytest'))
  assert.ok(checkResult('{"exit_code":0}'.padEnd(65536), 'known').passed)
  assert.ok(!checkResult('{"exit_code":0}'.padEnd(65537), 'known').passed)
})

test('only the real entry point and test-producing flags count', () => {
  for (const cmd of ['npm run build && npm test', 'go build ./... && go test ./...', 'cargo build && cargo test',
    'dotnet build && dotnet test --no-build', 'make -C app test', 'node --test tests/a.test.js',
    'npx tsx scripts/check.ts']) {
    assert.ok(checkCommand(cmd), cmd)
  }
  for (const cmd of ['npm test --ignore-scripts=true', 'make test -sn', 'go test -exec=true', 'ruff check --exit-zero',
    'gradle test -x :app:test', 'npm test -- --listTests', './build/SmokeTests.exe --gtest_list_tests',
    'pytest --setup-only', 'pytest --fixtures', 'pytest --version', 'node --test -e x', 'python -m unrelated pytest',
    'echo "pytest"', 'pytest || exit 0', 'foo && pytest', 'javac -d a Smoke.java && java -cp b Smoke',
    'javac Smoke.java && java Smoke --help', 'javac Smoke.java && java OtherSmoke', 'gcc -c a.c -o test && ./test',
    'go test --list .', 'dotnet test -p:IsTestProject=false', 'python tests/print.py',
    'env NODE_OPTIONS=--eval npm test', 'npm test && npm test', 'npm test && echo ok', 'npm test >nul',
    'java tests/RunjSmoke.java; exit 0', '"pytest"', 'pytest --help=true']) assert.equal(checkCommand(cmd), false, cmd)
})

test('terminal metadata and all streams outrank positive lines', () => {
  for (const raw of [
    '{"exit_code":0,"output":"2 passed\\nRunjSmoke FAILED"}',
    '{"exit_code":0,"output":"Ran 2 tests\\n\\nOK (skipped=2)"}',
    '{"exit_code":0,"output":"0 passing"}', '{"exit_code":0,"status":{}}',
    '{"exit_code":0,"sessionId":76}', '{"exit_code":0,"running":true}',
    '{"exit_code":0,"result":{"exit_code":1}}', '{"exit_code":0,"completed":false}',
    '{"exit_code":0,"stderr":"2 failed"}', '{"exit_code":0,"exitCode":1}', '{"metadata":{"exit_code":null}}',
    '{"exit_code":0,"metadata":{"timed_out":true}}', '{"exit_code":0,"output":"no tests found"}',
    '{"exit_code":0,"output":"0 tests run"}', '{"exit_code":0,"output":"2 passed","stderr":"ERROR: broken"}',
    'Process exited with code 01', 'Process exited with code 0\nOutput:\nProcess running with session ID 1',
    'Process exited with code 0\nOutput:\n1 passed\n1 failed', 'Script completed\nOutput:\n2 passed'
  ]) assert.equal(checkResult(raw, 'known').passed, false, raw)
  for (const text of ['2 passed, 0 failed', '0 failures, 0 errors', 'Ran 3 tests\n\nOK (skipped=1)', '100% tests passed, 0 tests failed out of 4'])
    assert.ok(checkResult(JSON.stringify({ exit_code: 0, output: text }), 'known').passed, text)
  assert.equal(checkResult('Process exited with code 0\nok demo 0.01s [no tests to run]', 'go').passed, false)
  assert.equal(checkResult('Process exited with code 0\nok demo 0.01s\n? cmd [no test files]', 'go').passed, true)
})

test('native summaries and partial receipt boundaries cannot override failed output', () => {
  for (const output of ['RunjSmoke passed (12 checks)', 'RunjSmoke: PASS', '19 assertions passed'])
    assert.ok(checkResult(JSON.stringify({ exit_code: 0, output }), 'named').passed, output)
  for (const output of ['not passed', 'RunjSmoke: FAIL', 'RunjSmoke OK\n1 failed']) {
    assert.equal(checkResult(JSON.stringify({ exit_code: 0, output }), 'named').passed, false, output)
  }
  const part = checkResult('{"session_id":66,"output":"2 passed\\n1 fai"}', 'known')
  assert.equal(checkResult('{"exit_code":0,"output":"led"}', 'known', part.score).passed, false)
})

test('empty or partial counts and truncated output override a passing line', () => {
  for (const text of ['0 checks passed', '0 assertions passed', '1 of 3 tests passed', '1 / 2 checks passed',
    'RunjSmoke: FAILED (1 check)', '... [truncated: showed 128 of 500 chars]', '... 17 lines truncated ...']) {
    const receipt = JSON.stringify({ exit_code: 0, output: 'RunjSmoke OK', stderr: text })
    assert.equal(checkResult(receipt, 'named').passed, false, text)
    assert.equal(checkResult(receipt, 'known').passed, false, text)
  }
  for (const text of ['3 of 3 tests passed', '2 / 2 checks passed', '3 assertions passed, 0 failures'])
    assert.ok(checkResult(JSON.stringify({ exit_code: 0, output: text }), 'counted').passed, text)
})

test('Chinese zero and all-skipped counts outweigh passing lines without matching ten as zero', () => {
  for (const summary of ['0 项测试通过', '0 个用例通过', '通过：0', '运行 0 个用例', '测试全部跳过', '所有用例均已跳过']) {
    const receipt = JSON.stringify({ exit_code: 0, output: '冒烟测试通过\n' + summary })
    assert.equal(checkResult(receipt, 'named').passed, false, summary)
    assert.equal(checkResult(JSON.stringify({ exit_code: 0, output: summary }), 'known').passed, false, summary)
  }
  for (const output of ['10 项测试通过，失败 0 项', '10 个用例通过，未通过：0', '通过：10，失败：0'])
    assert.ok(checkResult(JSON.stringify({ exit_code: 0, output }), 'counted').passed, output)
})

test('only unambiguous handoff-only edits preserve prior evidence', () => {
  const edits = [{ path: 'HANDOFF.md', create: 'progress' }]
  const edit = (data: object) => invocation({ name: 'mcp__agy_fast__apply_edits', arguments: JSON.stringify(data) }, '/demo')
  assert.equal(edit({ cwd: '/demo', edits }).kind, 'read')
  assert.equal(edit({ cwd: '/demo/sub', edits }).kind, 'edit')
  assert.equal(edit({ edits, verify: 'npm test' }).kind, 'edit')
  const patch = '*** Begin Patch\n*** Update File: HANDOFF.md\n@@\n-old\n+new\n*** End Patch'
  const apply = (data: object) => invocation({ name: 'apply_patch', arguments: JSON.stringify(data) })
  assert.equal(apply({ patch }).kind, 'read')
  assert.equal(apply({ patch, input: patch.replace('HANDOFF.md', 'src/main.ts') }).kind, 'edit')
  assert.equal(apply({ patch: patch.replace('@@', '*** Move to: docs/HANDOFF.md\n@@') }).kind, 'edit')
})

test('anonymous records cannot verify or poison a later fresh round', () => {
  const m = createEmptyMeter()
  const emit = (payload: object) => observeRolloutEvent(m, { type: 'response_item', payload })
  const grant = (digit: string) => emit({ type: 'message', role: 'user',
    content: '【Codex Relay Guard 本次授权｜' + digit.repeat(36) + '】\nCheck' })
  const run = (id?: string) => emit({ type: 'function_call', name: 'exec_command', arguments: 'npm test', call_id: id })
  const close = (id?: string, output = '{"exit_code":0}') => emit({ type: 'function_call_output', call_id: id, output })
  grant('1')
  run()
  run('overlap')
  close()
  close('overlap')
  assert.ok(!m.counting.work?.verified)
  run('new')
  close('new')
  assert.ok(m.counting.work?.verified)
  run('background')
  close('background', '{"session_id":555,"output":"2 passed"}')
  grant('2')
  emit({ type: 'function_call', name: 'write_stdin', call_id: 'poll', arguments: '{"session_id":555,"chars":""}' })
  close('poll')
  assert.ok(!m.counting.work?.verified)
})
