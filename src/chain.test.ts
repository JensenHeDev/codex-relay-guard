import { assert, test } from 'orca/testing'
import { advance as decide, chainPrompt, checkWork, expired, newChain, validChain, type Chain } from './chain'
import { createEmptyMeter, observeRolloutEvent } from './rollout'
import { DEFAULT_SETTINGS, brakeCaution, windowReview, type MonitoredSession } from './protocol'
import { assessRuntime } from './runtime'

import { acceptedSteer } from './chat'
import { planHint, TASK_PRESETS } from './launch'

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

test('self-reported checks, invalid stage templates and duplicate markers cannot advance a chain', () => {
  const c = create(), doc = report(c)
  for (const work of [undefined, { ...verified, paired: 0 }, { ...verified, verified: false }]) {
    assert.ok('stop' in decide(c, doc, now, 24, work))
  }
  for (const extra of ['<!-- codex-relay-guard: ' + c.marker + ' -->', ' <!-- guard-check: failed -->', '## 当前进度']) {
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
  call('exec_command', 'npm test')
  result('Process exited with code 0')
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
  assert.ok(work().verified)
  call('exec_command', 'npm test')
  result('Process exited with code 1\n2 passed, 1 failed')
  assert.equal(work().verified, false)
  send('additional scope')
  send(grant)
  assert.ok(m.counting.unauthorizedInput)
  assert.ok(!JSON.stringify(work()).includes('parser'))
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
