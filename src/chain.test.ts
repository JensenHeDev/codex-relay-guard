import { assert, test } from 'orca/testing'
import { advance as decide, advanceDirect, directPrompt, chainPrompt, checkWork, expired, newChain, validChain, type Chain } from './chain'
import { createEmptyMeter, observeRolloutEvent } from './rollout'
import { DEFAULT_SETTINGS, brakeCaution, windowReview, type MonitoredSession } from './protocol'
import { assessRuntime } from './runtime'

import { acceptedSteer } from './chat'
import { planHint, TASK_PRESETS } from './launch'

import * as examples from './check-evidence.fixtures'

const verified = { pending: {}, paired: 1, changed: false, verified: true }
const advance = (c: Chain, snap: ReturnType<typeof report>, at: number, limit: number) =>
  decide(c, snap, at, limit, verified)
const now = Date.UTC(2027, 0, 1)
const create = (n = 2) => newChain('workspace', '/demo', 'main', 'demo',
  { model: 'gpt-6.3-astra', effort: 'xhigh' }, Array.from({length:n}, (_,i) => 'Implement component ' + i).join('\n'),
  { ...DEFAULT_SETTINGS, enabled: true, autoRelay: true, maxRelaysPerChain: 48 }, now, 'before')

function report(c: Chain, status = 'DONE') {
  return { time: c.at + 1, hash: c.marker,
    body: ['# demo ' + (c.index + 1) + '/' + c.stages.length + ' ' + status,
      '<!-- codex-relay-guard: ' + c.marker + ' -->', '<!-- guard-check: passed -->',
      '## 当前进度', 'fixed', '## 已改文件', 'src/parser.ts', '## 验证结果', 'tests passed', '## 下一步清单', 'verify next component'].join('\n') }
}

for (const group of Object.values(examples)) for (const [id, expected, ...items] of group) {
  test('stage evidence · ' + id, () => {
    const m = createEmptyMeter(), c = create()
    const grant = { type: 'message', role: 'user', content: chainPrompt(c, DEFAULT_SETTINGS, true) }
    for (const payload of [grant, ...items]) observeRolloutEvent(m, { type: 'response_item', payload })
    const work = m.counting.work!
    assert.equal(work.verified === true, expected, id)
    assert.equal('next' in decide(c, report(c), now, 24, work), expected, id)
  })
}

test('both languages show the effective round and context limits independently for each grant', () => {
  const c = create()
  for (const language of ['zh-CN', 'en'] as const) {
    for (const [warningRounds, warningTokensK, rounds, tokens] of [[95, 240, 75, 180], [50, 210, 50, 180], [90, 140, 75, 140]]) {
      const cfg = { ...DEFAULT_SETTINGS, language, warningRounds, warningTokensK }
      assert.ok(directPrompt({ ...c, direct: true, phase: 'reserved' }, cfg).includes(rounds + ' / ' + tokens + 'K'))
      const limit = rounds + (language === 'en' ? ' rounds / ' : ' 轮 / ') + tokens + 'K'
      const ordinary = directPrompt({ ...c, direct: true, ordinary: true }, cfg)
      assert.ok(ordinary.includes(limit))
      assert.ok(/等待用户确认或修订|Wait for confirmation or revisions/.test(ordinary))
      assert.ok(c.stages.every(line => !ordinary.includes(line)))
      assert.ok(chainPrompt(c, cfg).includes(limit))
      assert.ok(chainPrompt(c, cfg, true).includes(limit))
    }
  }
})

test('successor-only prompts retain the grant without trusting a handoff or starting a stage', () => {
  const c = { ...create(), direct: true as const, max: 3 }
  const doc = (chain: Chain) => ({ ...report(chain), body: report(chain, 'CONTINUE').body.replace('1/2', '1/1') })
  assert.ok('stop' in advanceDirect(c, report(c), now, 3))
  assert.ok('stop' in advanceDirect(c, doc(c), now + 12 * 3600000, 3))
  assert.ok('stop' in advanceDirect({ ...c, count: 1 }, doc(c), now, 1))
  const decision = advanceDirect(c, doc(c), now + 1, 3)
  if (!('next' in decision)) throw Error(decision.stop)
  const child = decision.next
  assert.ok(validChain(child.id, child))
  assert.ok('stop' in advanceDirect(child, doc(child), now + 2, 3))
  for (const language of ['zh-CN', 'en'] as const) {
    const text = directPrompt(child, { ...DEFAULT_SETTINGS, language })
    assert.ok(c.stages.every(line => text.includes(line)))
    assert.ok(text.includes('HANDOFF.md') && text.includes('xhigh') && text.includes('/compact'))
    assert.ok(!/等待用户确认|Wait for confirmation|guard-check|verify next component/.test(text))
  }
})

for (const n of [16, 24, 48, 49]) test('persists a bounded ' + n + '-window plan without re-confirming', () => {
  let c = create(n)
  const markers = new Set<string>()
  for (let i = 0; i < n; i++) {
    assert.ok(validChain(c.id, c))
    assert.ok(!markers.has(c.marker))
    markers.add(c.marker)
    assert.equal(c.count, i)
    assert.ok(!chainPrompt(c, DEFAULT_SETTINGS).includes('等待用户确认'))
    const decision = advance(c, report(c), c.at + 100, 48)
    if ('next' in decision) c = JSON.parse(JSON.stringify(decision.next))
    else { assert.equal(i, n - 1); assert.ok(decision.done) }
  }
})

test('reject stale handoffs, missing validation, wrong stage, exhausted budgets, BLOCKED and repeat work', () => {
  const c = create()
  const snap = report(c)
  for (const changed of [{ hash: c.before }, { time: now - 5000 }, { body: snap.body.replace('1/2', '2/2') },
    { body: snap.body.replace('passed -->','failed -->') }, { body: snap.body.replace(c.marker, 'invalid') },
    { body: snap.body.replace('demo','foreign') }, { body: snap.body.replace('## 验证结果','') }, report(c,'BLOCKED')]) {
    assert.ok('stop' in advance(c, { ...snap, ...changed }, now, 24))
  }
  assert.ok(expired(c, now + 12 * 3600000))
  assert.ok('stop' in advance(c, snap, now, 0))
  assert.ok('stop' in advance({ ...c, attempt: 5 }, report(c,'CONTINUE'), now, 24))
  let same = c
  for (let i = 0; i < 3; i++) {
    const result = advance(same, report(same, 'CONTINUE'), now, 24)
    assert.equal('stop' in result, i === 2)
    if ('next' in result) same = result.next
  }
})

test('handoff examples, comments and ambiguous markers cannot advance a stage or a direct grant', () => {
  const c = create(), doc = report(c)
  const check = '<!-- guard-check: passed -->'
  const marker = '<!-- codex-relay-guard: ' + c.marker + ' -->'
  for (const bad of [doc.body.replace(check, '~~~md\n' + check + '\n~~~'),
    doc.body.replace(check, '<!-- example\n' + check + '\n-->'),
    doc.body.replace(check, '    ' + check)]) {
    assert.ok('stop' in advance(c, { ...doc, body: bad }, now, 24))
  }
  for (const bad of [doc.body.replace(marker, '```md\n' + marker + '\n```'),
    doc.body.replace('## 当前进度', '~~~\n## 当前进度') + '\n~~~',
    doc.body.replace('src/parser.ts', '<!-- draft\nsrc/parser.ts\n-->'),
    doc.body.replace('tests passed', '<!-- pending -->'),
    doc.body + '\n<!-- codex-relay-guard: invalid -->']) {
    assert.ok('stop' in advance(c, { ...doc, body: bad }, now, 24))
    const body = bad.replace('1/2 DONE', '1/1 CONTINUE')
    assert.ok('stop' in advanceDirect({ ...c, direct: true }, { ...doc, body }, now, 24))
  }
  const example = doc.body.replace('tests passed', 'tests passed\n```text\n## output\n```')
  assert.ok('next' in advance(c, { ...doc, body: example }, now, 24))
})

test('one header parser handles stage-like project names and both languages with CRLF', () => {
  const c = { ...create(), project: 'demo 2/3 app' }, doc = report(c)
  const body = doc.body.replace('demo', c.project).replace('当前进度', 'Current Progress')
    .replace('已改文件', 'Changed Files').replace('验证结果', 'Validation Results')
    .replace('下一步清单', 'Next Steps').replace(/\n/g, '\r\n')
  assert.ok('next' in advance(c, { ...doc, body }, now, 24))
  const direct = { ...c, direct: true as const }
  assert.ok('next' in advanceDirect(direct, { ...doc, body: body.replace('1/2 DONE', '1/1 CONTINUE') }, now, 24))
})

test('self-reported checks, invalid stage templates and duplicate markers cannot advance a chain', () => {
  const c = create(), doc = report(c)
  for (const work of [undefined, { ...verified, paired: 0 }, { ...verified, verified: false }]) {
    assert.ok('stop' in decide(c, doc, now, 24, work))
  }
  for (const extra of ['<!-- codex-relay-guard: ' + c.marker + ' -->', ' <!-- guard-check: failed -->',
    'result <!-- guard-check: passed -->', '<!-- guard-check: passed -->', '## 当前进度']) {
    assert.ok('stop' in advance(c, { ...doc, body: doc.body + '\n' + extra }, now, 24))
  }
  for (const template of TASK_PRESETS) assert.ok(planHint(template.text + '\nImplement parser', 24))
  const first = decide(c, report(c, 'CONTINUE'), now, 24, { ...verified, verified: false })
  assert.ok('next' in first)
  if ('next' in first) {
    const second = report(first.next, 'CONTINUE')
    second.body = second.body.replace('fixed', 'unverified claim')
    assert.ok('stop' in decide(first.next, second, now, 24, { ...verified, verified: false }))
  }
})

test('accept only a matching queued steer or submitted personal turn', () => {
  const chat = create().id, request = create().id
  const link = { chatId: chat, threadId: create().id, worktreeId: 'test', fence: 1, turnAt: now }
  for (const settled of [false, true]) {
    const receipt = { delivery: settled ? 'admitted_submitted' : 'admitted_queued', orcaSessionId: chat, requestId: request }
    const result = { status: 'accepted', receipt }
    assert.equal(acceptedSteer(result, link, settled), request)
    assert.equal(acceptedSteer(result, link, !settled), null)
    for (const invalid of [{ status: 'refused' }, { receipt: undefined }, { orcaSessionId: request },
      { requestId: chat }, { receipt: { ...receipt, requestId: '' } }])
      assert.equal(acceptedSteer({ ...result, ...invalid }, link, settled), null)
  }
})

test('only matched post-grant work is credited and invalidated by a later edit or failed check', () => {
  const m = createEmptyMeter(), c = create()
  const emit = (payload: object) => observeRolloutEvent(m, { type: 'response_item', payload })
  const send = (content: string) => emit({ type: 'message', role: 'user', content })
  const call = (name: string, args: string, id = 'v') => emit({ type: 'function_call', name, arguments: args, call_id: id })
  const result = (output: string, id = 'v') => emit({ type: 'function_call_output', output, call_id: id })
  send('start')
  call('exec_command', 'npm test')
  const grant = chainPrompt(c, DEFAULT_SETTINGS, true)
  send(grant)
  result('Process exited with code 0')
  const work = () => m.counting.work!
  assert.equal(work().paired, 0)
  call('unknown_wrapper', 'npm test')
  result('exit_code: 0')
  assert.equal(work().paired, 0)
  call('functions.exec', 'await tools.exec_command({cmd:"npm test"})')
  result('exit_code: 0', 'foreign')
  assert.ok(!work().verified)
  result('{"exit_code":0}')
  assert.equal(work().verified, true)
  call('exec_command', 'npm test')
  result('Process running with session ID 9123\nOutput:\n21 passed')
  assert.equal(m.unmatchedTools, 0)
  assert.equal(work().verified, false)
  call('exec_command', 'npm test')
  result('{"session_id":73,"output":"3 passed"}')
  assert.equal(work().verified, false)
  for (const session_id of [9123, 73]) {
    call('write_stdin', JSON.stringify({ session_id, chars: '' }))
    result('Process exited with code 0')
  }
  assert.ok(work().verified)
  call('exec_command', 'echo npm test')
  result('Process exited with code 1')
  assert.equal(work().verified, true)
  call('apply_patch', '*** Update File: src/parser.ts')
  result('Success. Updated the following files')
  assert.ok(work().changed && !work().verified)
  call('mcp__agy_fast__run_checks', '{}')
  result('Checks: 1/2 passed, 1 failed')
  assert.equal(work().verified, false)
  call('mcp__agy_fast__run_checks', '{}')
  result('Checks: 2/2 passed')
  assert.equal(work().verified, false)
  call('mcp__agy_fast__run_checks', '{"commands":[{"command":"npm test"},{"command":"go vet ./..."}]}')
  result('Checks: 2/2 passed')
  assert.ok(work().verified)
  call('exec_command', 'npm test')
  result('Process exited with code 1\n2 passed, 1 failed')
  assert.equal(work().verified, false)
  send('additional scope')
  send(grant)
  assert.ok(m.counting.unauthorizedInput)
  assert.ok(!JSON.stringify(work()).includes('parser'))
})

test('additional runner and isolation forms with only a final zero exit', () => {
  const cases = [
    [true, ['npm test', 'npm --prefix app test', 'npm run test:unit', 'pnpm run typecheck', 'yarn build', 'npx vitest run',
      'node --test', 'node node_modules/typescript/lib/tsc.js --noEmit', 'bun test', 'deno test', 'pnpm exec vitest',
      'pytest -q', 'uv run pytest', 'python3 -m unittest discover', 'python -m pytest', 'ruff check .', 'mypy src',
      'python3.12 -m pytest', 'py -3.12 -B -m unittest discover -s tests -v', 'uv run python -m pytest',
      'uv run --project app --isolated --with pytest python -I -m pytest tests', 'python -m mypy app',
      'poetry run pytest -q', 'pipenv run python -X utf8 -B -m unittest', 'pdm run pytest',
      'env PYTHONPATH=src python3 -W error -m unittest', 'PYTHONDONTWRITEBYTECODE=1 .venv/bin/python -B -m pytest',
      '$env:PYTHONPATH="src"; & "C:\\Program Files\\Python\\python.exe" -I -B -m unittest discover -s "test suite" -v',
      'mvn test', './gradlew test', 'gradlew.bat test', './mvnw test', 'mvn clean test', 'mvn verify', 'mvn -q test',
      'gradle test', 'go test ./...', 'go vet ./...', 'cargo test --workspace', 'cargo check', 'cargo clippy',
      'dotnet test', 'dotnet.exe test', 'dotnet build', 'git diff --check', 'make test', 'orca plugin check .',
      'orca.exe plugin validate .', '/tools/pytest -q']],
    [false, ['npm ci', 'npx jest-cli --help && npm test', 'pytest.exe -q | tee log',
      'python -c "print(55)"', 'python -m unrelated pytest', 'pytest --collect-only', 'pytest --help', 'cargo test --no-run', 'npm test --if-present',
      'gradle build -x test', 'gradle test --dry-run',
      'mvn test -DskipTests', 'uv run echo pytest', 'npm test || true', 'python -m pytest; exit 0',
      '$env:X=$(echo foo); python -m pytest', 'python -m unittest > out', 'python -m pytest "x"; echo ok',
      'dotnet format', 'make all', 'orca plugin inspect .', 'git status', 'cd server && npm test', 'echo pytest',
      'pwsh -File verify.ps1', 'pytest-custom', 'py -c "pytest"', 'python -m unittest.mock']]
  ] as const
  for (const [accepted, examples] of cases) for (const cmd of examples) {
    const m = createEmptyMeter()
    const emit = (payload: object) => observeRolloutEvent(m, { type: 'response_item', payload })
    emit({ type: 'message', role: 'user', content: chainPrompt(create(), DEFAULT_SETTINGS, true) })
    emit({ type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd }), call_id: 'test' })
    emit({ type: 'function_call_output', output: 'Process exited with code 0', call_id: 'test' })
    assert.equal(m.counting.work?.verified === true, accepted, cmd)
  }
})

test('isolated Python test receipts require a real command and reject conflicting evidence', () => {
  const cmd = 'conda run -n ci python -I -B -m unittest discover -s tests -v'
  const completed = 'Ran 55 tests in 0.314s\n\nOK'
  const wrapper = 'text(await tools.exec_command({ cmd: ' + JSON.stringify(cmd) + ' }))'
  const good = JSON.stringify({ exit_code: 0, output: completed })
  function accepted(input: string, output: string) {
    const m = createEmptyMeter()
    const emit = (payload: object) => observeRolloutEvent(m, { type: 'response_item', payload })
    emit({ type: 'message', role: 'user', content: chainPrompt(create(), DEFAULT_SETTINGS, true) })
    emit({ type: 'function_call', name: 'functions.exec', input, call_id: 'ci' })
    emit({ type: 'function_call_output', output, call_id: 'ci' })
    return m.counting.work?.verified === true
  }
  assert.ok(accepted(wrapper, good))
  assert.ok(accepted(wrapper, 'Process exited with code 0\nOutput:\n' + completed))
  for (const body of [completed, 'Process running with session ID 11\n55 passed',
    JSON.stringify({ exit_code: 1, output: completed }), JSON.stringify({ exit_code: 0, session_id: 12 }),
    JSON.stringify({ exit_code: 0, output: 'Ran 0 tests in 0s\nOK' }),
    JSON.stringify({ exit_code: 0, output: completed + '\nFAILED (failures=1)' }),
    'Script running with cell ID 9\n55 passed', '{"output":"exit_code: 0"}', 'Process exited with code 0\n1/2 passed', 'Checks: 2/2 passed\nChecks: 0/1 passed',
    'Process exited with code 0\n# tests 0', 'Process exited with code 0\nBUILD FAILED'])
    assert.equal(accepted(wrapper, body), false, body)
  for (const input of ['// ' + wrapper, wrapper + '; text("exit_code: 0")',
    wrapper + '\nawait tools.exec_command({cmd:"echo ok"})',
    'await tools.exec_command({cmd:"pytest" + suffix})', 'await tools.exec_command({cmd:"pytest", ...other})',
    'await tools.exec_command({cmd:"pytest", cmd:"echo ok"})'])
    assert.equal(accepted(input, good), false, input)
})

test('separate instruction evidence, business submission, tool evidence and Pirten provider', () => {
  const m = createEmptyMeter()
  const user = (text: string) => observeRolloutEvent(m, { type: 'response_item',
    payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })
  observeRolloutEvent(m, { type: 'session_meta', payload: { model_provider: 'pirten', model: 'gpt-6.2-sol', effort: 'medium' } })
  const result = assessRuntime(m.runtime)
  assert.equal(result.rule, 'strict')
  assert.equal(result.redline, false)
  user('<environment_context>ignored</environment_context>')
  user('# AGENTS.md instructions\n<INSTRUCTIONS>Real project instructions</INSTRUCTIONS>')
  user('Implement parser')
  assert.equal(m.userTurns, 1)
  assert.equal(m.userRoles, 2)
  assert.equal(m.instructionRoles, 1)
  m.counting.usageSeen = true
  m.rounds = 16
  assert.ok(checkWork(m, true))
  const tool = (type: string) => observeRolloutEvent(m, { type: 'response_item', payload: { type, name: 'apply_patch', call_id: 'a' } })
  tool('function_call')
  assert.ok(checkWork(m, true))
  tool('function_call_output')
  for (const n of [14, 15, 16, 85, 99, 100, 101]) {
    m.rounds = n
    assert.equal(checkWork(m, true) === null, n >= 16 && n <= 100)
  }
  m.rounds = 99
  m.counting.awaitingSnapshot = true
  assert.ok(checkWork(m, true))
})

test('a brake never erases two independent submissions or creates a second user role', () => {
  const card = { userTurns: 3, brakeTurns: 1, rounds: 20, toolCalls: 9, agentState: 'working', roundStatus: 'in_range' } as MonitoredSession
  assert.equal(brakeCaution(card), false)
  assert.deepEqual(windowReview(card).issues, [])
  assert.equal(brakeCaution({ ...card, userTurns: 2, userRoles: 1 }), true)
  assert.equal(brakeCaution({ ...card, userTurns: 2, userRoles: 2 }), false)
})
