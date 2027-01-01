// Unit tests for local rollout JSONL parsing, matching, avoidance, and HANDOFF evaluation.
// Uses isolated temporary directories and synthetic data only.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, test } from 'orca/testing'
import { DEFAULT_SETTINGS } from './protocol'
import {
  buildBrakePrompt,
  buildQuickTaskPrompt,
  buildRelayLaunchPrompt,
  evaluateHandoffText,
  isManagedByProjectRelay,
  createEmptyMeter, observeLine
} from './rollout'
import { listRecentRollouts, matchRolloutForWorkspaceAgent } from './scanner'

function parseRolloutMeter(file: string) {
  const meter = createEmptyMeter()
  for (const line of readFileSync(file, 'utf8').split('\n')) observeLine(meter, line)
  return meter
}

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

test('parses rollout rounds, peak tokens, timestamps, abort and compaction flags', () => {
  const root = makeTempDir('crg-rollout-')
  const file = join(root, 'rollout-2026-01-01-aaaa.jsonl')
  const lines = [
    JSON.stringify({
      timestamp: '2026-01-01T10:00:00.000Z',
      type: 'session_meta',
      payload: { id: '11111111-1111-4111-8111-111111111111', cwd: '/demo/project-a' }
    }),
    'not-valid-json-should-skip',
    JSON.stringify({
      timestamp: '2026-01-01T10:01:00.000Z',
      type: 'event_msg',
      payload: { type: 'task_started' }
    }),
    JSON.stringify({
      timestamp: '2026-01-01T10:01:10.000Z',
      type: 'response_item',
      payload: { type: 'function_call', name: 'read_file' }
    }),
    JSON.stringify({
      timestamp: '2026-01-01T10:01:20.000Z',
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Working on step 1' }]
      }
    }),
    JSON.stringify({
      timestamp: '2026-01-01T10:02:00.000Z',
      type: 'event_msg',
      payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 92000 } } }
    }),
    JSON.stringify({
      timestamp: '2026-01-01T10:03:00.000Z',
      type: 'event_msg',
      payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 64000 } } }
    }),
    JSON.stringify({
      timestamp: '2026-01-01T10:04:00.000Z',
      type: 'event_msg',
      payload: { type: 'turn_aborted' }
    }),
    JSON.stringify({
      timestamp: '2026-01-01T10:05:00.000Z',
      type: 'context_compacted'
    })
  ]
  writeFileSync(file, lines.join('\n') + '\n', 'utf8')

  const meter = parseRolloutMeter(file)
  assert.equal(meter.rounds, 2)
  assert.equal(meter.context, 92000)
  assert.equal(meter.meta?.id, '11111111-1111-4111-8111-111111111111')
  assert.equal(meter.toolCalls, 1)
  assert.equal(JSON.stringify(meter).includes('Working on step 1'), false)
  assert.equal(meter.interrupted, true)
  assert.equal(meter.compacted, true)
  // Compaction is a separate signal. The active rule determines whether it stops delivery.
  assert.equal(meter.failed, false)
  assert.equal(meter.lastEventAt, Date.parse('2026-01-01T10:05:00.000Z'))
})

function measure(events: unknown[]) {
  const file = join(makeTempDir('crg-meter-'), 'sample.jsonl')
  writeFileSync(file, events.map((event) => JSON.stringify(event)).join('\n'), 'utf8')
  return parseRolloutMeter(file)
}

const item = (type: string, fields: Record<string, unknown> = {}) =>
  ({ type: 'response_item', payload: { type, ...fields } })
const event = (type: string, fields: Record<string, unknown> = {}) =>
  ({ type: 'event_msg', payload: { type, ...fields } })
const usage = (last: number, total?: number) => event('token_count', { info: {
  last_token_usage: { total_tokens: last },
  total_token_usage: total === undefined ? undefined : { total_tokens: total }
} })

test('87 completed API responses stay at 87 despite 107 assistant and tool items', () => {
  const events: unknown[] = [event('task_started'), event('token_count', { info: null })]
  for (let i = 1; i <= 87; i++) {
    if (i <= 20) events.push(item('message', { role: 'assistant' }))
    events.push(item(i % 2 ? 'custom_tool_call' : 'function_call'), usage(1000, i * 1000))
  }
  const meter = measure(events)
  assert.equal(meter.rounds, 87)
  assert.equal(meter.toolCalls, 87)
  assert.equal(meter.userTurns, 1)
  assert.equal(meter.context, 1000)
})

test('usage replaces provisional replies, excludes empty and repeated snapshots and keeps peak context', () => {
  const meter = measure([
    item('message', { role: 'assistant' }), item('function_call'), item('function_call_output'),
    item('message', { role: 'assistant' }), item('custom_tool_call'),
    event('token_count'), event('token_count', { info: {} }), usage(0), usage(-1), usage(1.5),
    usage(60_000, 60_000), usage(60_000, 60_000),
    usage(60_000, 120_000), usage(45_000, 165_000),
    item('message', { role: 'assistant' }), item('function_call')
  ])
  assert.equal(meter.rounds, 3)
  assert.equal(meter.context, 60_000)
  assert.equal(meter.toolCalls, 3)
  assert.equal(measure([usage(100), usage(100)]).rounds, 2)
  assert.equal(measure([event('token_count', { info: null }), usage(0)]).rounds, 0)
})

test('without usable token counts, merge assistant text and parallel calls until a reply boundary', () => {
  const together = [item('message', { role: 'assistant' }), item('custom_tool_call'), item('function_call')]
  const meter = measure(together)
  assert.equal(meter.rounds, 1)
  assert.equal(meter.toolCalls, 2)
  const next = measure([...together, item('function_call_output'), item('custom_tool_call_output'),
    item('function_call'), item('function_call_output'), item('message', { role: 'assistant' })])
  assert.equal(next.rounds, 3)
  assert.equal(next.toolCalls, 3)
  assert.equal(measure([
    item('function_call', { response_id: 'a' }), item('custom_tool_call', { response_id: 'b' })
  ]).rounds, 2)
})

test('count a task, user item and user event once, ignoring environment and developer injections', () => {
  const message = (role: string, text: string) => item('message', {
    role, content: [{ type: 'input_text', text }]
  })
  const injections = [
    message('system', 'setup'), message('developer', 'rules'),
    message('user', '# AGENTS.md instructions for demo\n<INSTRUCTIONS>example</INSTRUCTIONS>'),
    message('user', '<environment_context>demo</environment_context>'),
    message('user', '<subagent_notification>done</subagent_notification>'),
    message('user', '  ')
  ]
  assert.equal(measure(injections).userTurns, 0)
  const real = message('user', 'Verify sample')
  const first = [event('task_started', { turn_id: 'a' }), ...injections, real,
    event('user_message', { message: 'Verify sample' }), usage(100)]
  assert.equal(measure(first).userTurns, 1)
  const meter = measure([...first, event('task_complete'), event('task_started', { turn_id: 'b' }),
    event('task_started', { turn_id: 'b' }), real, usage(200)])
  assert.equal(meter.userTurns, 2)
  assert.equal(measure([real, ...injections, real]).userTurns, 2)
  assert.equal(measure([event('task_started'), event('task_complete'), real]).userTurns, 2)
  assert.equal(measure([real, item('message', { role: 'assistant' }), event('user_message', { message: 'Review' })]).userTurns, 2)
  assert.equal(measure([event('task_started'), event('task_started')]).userTurns, 2)
  assert.equal(JSON.stringify(meter).includes('Verify sample'), false)
})

test('matches rollout by exact sessionId first and falls back to normalized cwd', async () => {
  const codexHome = makeTempDir('crg-codex-home-')
  const wsDir = makeTempDir('crg-ws-')
  const nowMs = Date.UTC(2026, 5, 15, 12, 0, 0)
  const dayDir = join(codexHome, 'sessions', '2026', '06', '15')
  mkdirSync(dayDir, { recursive: true })

  const threadA = '22222222-2222-4222-8222-222222222222'
  const threadB = '33333333-3333-4333-8333-333333333333'
  writeFileSync(
    join(dayDir, `rollout-a-${threadA}.jsonl`),
    JSON.stringify({ type: 'session_meta', payload: { id: threadA, cwd: wsDir } }) + '\n',
    'utf8'
  )
  writeFileSync(
    join(dayDir, `rollout-b-${threadB}.jsonl`),
    JSON.stringify({ type: 'session_meta', payload: { id: threadB, cwd: wsDir } }) + '\n',
    'utf8'
  )

  const rollouts = await listRecentRollouts(codexHome, 2, nowMs)
  assert.equal(rollouts.length, 2)

  const cache = new Map()
  const exact = await matchRolloutForWorkspaceAgent(
    { workspacePath: wsDir, sessionId: threadB, stateStartedAt: nowMs },
    rollouts,
    cache
  )
  assert.equal(exact?.meter.meta?.id, threadB)

  assert.equal(await matchRolloutForWorkspaceAgent(
    { workspacePath: wsDir, sessionId: 'missing', stateStartedAt: nowMs }, rollouts, cache
  ), null)
  assert.equal(await matchRolloutForWorkspaceAgent(
    { workspacePath: wsDir, sessionId: null, stateStartedAt: nowMs }, rollouts, cache
  ), null)
  assert.equal(await matchRolloutForWorkspaceAgent(
    { workspacePath: codexHome, sessionId: threadB, stateStartedAt: nowMs }, rollouts, cache
  ), null)
  const claimed = new Set<string>([exact!.file])
  const fallback = await matchRolloutForWorkspaceAgent(
    { workspacePath: wsDir, sessionId: null, stateStartedAt: nowMs, claimedFiles: claimed },
    rollouts,
    cache
  )
  assert.equal(fallback?.meter.meta?.id, threadA)
})

test('detects active project-level .codex-relay/running lockfile and yields', async () => {
  const wsDir = makeTempDir('crg-relay-lock-')
  assert.equal(await isManagedByProjectRelay(wsDir, 'sess-1'), false)

  const relayDir = join(wsDir, '.codex-relay')
  mkdirSync(relayDir, { recursive: true })
  writeFileSync(join(relayDir, 'running'), '99999\n', 'utf8')
  writeFileSync(
    join(relayDir, 'state.json'),
    JSON.stringify({ chat: 'sess-1', status: 'working' }),
    'utf8'
  )
  assert.equal(await isManagedByProjectRelay(wsDir, 'sess-1'), true)

  writeFileSync(
    join(relayDir, 'state.json'),
    JSON.stringify({ chat: 'sess-1', status: 'complete' }),
    'utf8'
  )
  assert.equal(await isManagedByProjectRelay(wsDir, 'sess-1'), false)
})

test('evaluates HANDOFF.md status and required sections', () => {
  const continueDoc = [
    '\uFEFF# demo-app 1/1 CONTINUE',
    '## 当前进度',
    'Completed stage 1.',
    '## 已改文件',
    '- src/index.ts',
    '## 验证结果',
    '- unit tests passed',
    '## 下一步清单',
    '- wire UI panel'
  ].join('\n')
  const res = evaluateHandoffText(continueDoc)
  assert.equal(res.status, 'CONTINUE')
  assert.equal(res.validHead, true)
  assert.equal(res.sectionsFound.length, 4)

  assert.equal(evaluateHandoffText('# demo-app 1/1 DONE\nDone').status, 'DONE')
  assert.equal(evaluateHandoffText('# demo-app 1/1 BLOCKED\nNeed key').status, 'BLOCKED')
  for (const text of ['   ', 'CONTINUE', '# demo-app 2/1 CONTINUE', '# demo 9007199254740993/9007199254740992 CONTINUE', 'prose mentioning DONE', '# demo 1/1 CONTINUE later']) {
    assert.equal(evaluateHandoffText(text).status, 'NONE')
  }
  assert.equal(evaluateHandoffText('# DONE 1/1 BLOCKED').status, 'BLOCKED')
})

test('strict and general launches run directly, including automatic successors', () => {
  const alias = { ...DEFAULT_SETTINGS, defaultModel: 'local/review', strictModelAliases: 'Local/Review' }
  const general = { ...alias, strictModelAliases: '', defaultEffort: 'auto' as const }
  for (const settings of [DEFAULT_SETTINGS, alias, general]) {
    assert.equal(buildRelayLaunchPrompt('demo', settings).includes('等待用户确认或修订'), settings !== general)
    for (const prompt of [buildQuickTaskPrompt('demo', 'Check changes', settings), buildRelayLaunchPrompt('demo', settings, undefined, true)]) {
      assert.ok(prompt.includes('HANDOFF.md'))
      assert.ok(prompt.includes('刹车优先'))
      assert.ok(!prompt.includes('undefined'))
      if (settings === general) {
        assert.ok(prompt.includes('可直接推进'))
        assert.ok(prompt.includes('模型默认'))
        assert.ok(!/xhigh|首轮|禁止压缩|\/compact|凑轮数/.test(prompt))
      } else {
        for (const text of ['可直接推进', '沿用已确认', '不代答', '不为轮数', '固定 xhigh', '禁止 /compact']) assert.ok(prompt.includes(text), text)
        assert.ok(!/首轮只做|等待用户确认|确认前不改文件/.test(prompt))
      }
    }
  }
})

test('brakes never add a confirmation gate and general brakes omit strict restrictions', () => {
  for (const reason of ['auto', 'manual', 'final'] as const) {
    const strict = buildBrakePrompt(72, 180000, 'demo', reason, 'marker', 'strict')
    assert.ok(strict.includes('<!-- codex-relay-guard: marker -->'))
    assert.ok(strict.includes('/compact'))
    assert.ok(!/等待用户确认|关键取舍|首轮/.test(strict))
  }
  const general = buildBrakePrompt(102, 150000, 'demo', 'auto', 'marker', 'general')
  assert.ok(general.includes('HANDOFF.md'))
  assert.ok(!/切换模型|\/compact|等待用户确认/.test(general))
})

test('builds Pirten-compliant brake, relay, and quick-task prompts', () => {
  const brake = buildBrakePrompt(50, 152_000, 'demo-app', 'auto')
  assert.ok(brake.includes('HANDOFF.md'))
  assert.ok(brake.includes('50 轮'))
  assert.ok(brake.includes('/compact'))

  const relay = buildRelayLaunchPrompt('demo-app', DEFAULT_SETTINGS)
  assert.ok(relay.includes('gpt-6.3-astra'))
  assert.ok(relay.includes('xhigh'))
  assert.ok(relay.includes('HANDOFF.md'))

  const task = buildQuickTaskPrompt('demo-app', 'Refactor auth module', DEFAULT_SETTINGS)
  assert.ok(task.includes('Refactor auth module'))
  assert.ok(task.includes('gpt-6.3-astra'))
})
