import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, assert, test } from 'orca/testing'
import { aggregate, listRecentRollouts, readForDirectGrant, readMeter, RolloutIndex, type RolloutCacheEntry } from './scanner'
import { createEmptyMeter, observeLine } from './rollout'
import { recentCompliance, type ComplianceReason } from './protocol'

const dirs: string[] = []
const now = Date.UTC(2026, 2, 20, 12)
function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'guard-scan-'))
  dirs.push(home)
  const dir = join(home, 'sessions', '2026', '03', '20')
  mkdirSync(dir, { recursive: true })
  return { home, dir }
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { force: true, recursive: true })
})

const line = (type: string, payload: object, timestamp = now) =>
  JSON.stringify({ type, timestamp, payload }) + '\n'
const event = (type: string, timestamp = now) => line('event_msg', { type }, timestamp)
const usage = (total: number, timestamp = now + 2000, input = 100, cached = 80, output = 40) =>
  line('event_msg', { type: 'token_count', info: {
    last_token_usage: { total_tokens: input + output, input_tokens: input, cached_input_tokens: cached, output_tokens: output },
    total_token_usage: { total_tokens: total }
  } }, timestamp)
const task = () => event('task_started') + line('response_item', { type: 'message', role: 'user', content: 'Review the change' })
const activity = (rounds = 16) => task() +
  line('response_item', { type: 'function_call', name: 'exec_command', call_id: 'work' }) +
  line('response_item', { type: 'function_call_output', call_id: 'work' }) + usage(140) +
  task() + Array.from({ length: rounds - 1 }, (_, i) => usage(280 + i * 140)).join('')
const session = (id: string, rounds = 16) => line('session_meta', { id, cwd: '/demo', model: 'gpt-6.3' }) + activity(rounds)

test('an appended poll closes only its own grant without mutating or retaining raw evidence', async () => {
  const { home, dir } = fixture()
  const file = join(dir, 'rollout-evidence.jsonl')
  const cache = new Map<string, RolloutCacheEntry>()
  const scan = async () => (await readMeter((await listRecentRollouts(home, 2, now))[0], cache))!
  const item = (payload: object) => line('response_item', payload)
  writeFileSync(file, line('session_meta', { id: 'demo', cwd: '/demo' }) +
    item({ type: 'message', role: 'user', content: '【Codex Relay Guard 本次授权｜11111111-1111-4111-8111-111111111111】\nTest' }) +
    item({ type: 'function_call', call_id: 'a', name: 'exec_command', arguments: '{"cmd":"java tests/RunjSmoke.java"}' }) +
    item({ type: 'function_call_output', call_id: 'a', output: '{"session_id":987654321,"output":"RunjSmoke OK"}' }))
  const before = await scan()
  const snapshot = JSON.stringify(before.cursor.counting.work)
  assert.ok(!/RunjSmoke|987654321|java/.test(snapshot))
  assert.equal(before.cursor.counting.work?.verified, false)
  appendFileSync(file, item({ type: 'function_call', call_id: 'b', name: 'write_stdin', arguments: '{"session_id":987654321,"chars":""}' }) +
    item({ type: 'function_call_output', call_id: 'b', output: '{"exit_code":0}' }))
  const after = await scan()
  assert.equal(after.cursor.counting.work?.verified, true)
  assert.equal(JSON.stringify(before.cursor.counting.work), snapshot)
  assert.ok(await new RolloutIndex().confirmForAction(after))
})

test('weight cache by input, speed by timed output, ignoring duplicated snapshots and tool wait', () => {
  const m = createEmptyMeter()
  assert.deepEqual(aggregate([m], []), { cachePct: null, tokensPerSecond: null, passed: 0, total: 0, failures: {}, samples: [] })
  const text = event('task_started') + usage(140) + usage(140) +
    line('response_item', { type: 'function_call_output' }, now + 90_000) +
    usage(500, now + 91_000, 300, 20, 60)
  for (const l of text.split('\n')) observeLine(m, l)
  assert.equal(m.rounds, 2)
  assert.deepEqual(aggregate([m], []), { cachePct: 25, tokensPerSecond: 33.3, passed: 0, total: 0, failures: {}, samples: [] })
  const invalid = createEmptyMeter()
  observeLine(invalid, usage(180, now, 10, 90))
  assert.equal(aggregate([invalid], []).cachePct, null)
  assert.equal(aggregate([invalid], []).tokensPerSecond, null)
})

const record = (id: string, total: number, timestamp: number, output: number, reasoning: number) =>
  line('token_usage_record', {
    response_id: id,
    usage: { output_tokens: output, reasoning_output_tokens: reasoning },
    thread_token_usage: { total_tokens: total }
  }, timestamp)

function measure(text: string) {
  const meter = createEmptyMeter()
  for (const row of text.split('\n')) observeLine(meter, row)
  return meter
}

test('time each response before its tool wait, subtract reasoning and ignore mirrored snapshots across appends', async () => {
  const { home, dir } = fixture()
  const file = join(dir, 'rollout-timing.jsonl')
  const cache = new Map<string, RolloutCacheEntry>()
  const scan = async () => (await readMeter((await listRecentRollouts(home, 2, now))[0], cache))!.meter
  writeFileSync(file, event('task_started') +
    line('response_item', { type: 'custom_tool_call' }, now + 3900) +
    record('one', 280, now + 4000, 180, 60))
  const first = await scan()
  assert.equal(first.output, 120)
  assert.equal(first.responseMs, 4000)
  appendFileSync(file, record('one', 280, now + 6000, 180, 60) +
    line('response_item', { type: 'custom_tool_call_output' }, now + 90_000) +
    usage(280, now + 90_001, 100, 80, 180) + usage(280, now + 90_500, 100, 80, 180) +
    record('two', 440, now + 92_000, 60, 30) + usage(440, now + 92_001, 100, 80, 60))
  const m = await scan()
  assert.equal(m.rounds, 2)
  assert.equal(m.output, 150)
  assert.equal(m.responseMs, 6000)
  assert.deepEqual(aggregate([m], []), { cachePct: 80, tokensPerSecond: 25, passed: 0, total: 0, failures: {}, samples: [] })
  assert.equal(first.output, 120)
})

test('a missing mirror does not swallow a subsequent legacy response, and a replay adds no speed sample', () => {
  const m = measure(event('task_started') + record('a', 140, now + 2000, 40, 10) +
    usage(280, now + 4000) + record('a', 140, now + 5000, 40, 10) +
    usage(280, now + 6000) + record('b', 420, now + 7000, 40, 10) +
    usage(420, now + 7001))
  assert.equal(m.output, 100)
  assert.equal(m.responseMs, 7000)
})

test('legacy counts can follow a tool return or precede it, with parallel tools and reasoning', () => {
  const reply = (type: string, ms: number) => line('response_item', { type }, now + ms)
  const m = measure(event('task_started') + reply('function_call', 1800) + reply('custom_tool_call', 2000) +
    reply('custom_tool_call_output', 4000) + reply('function_call_output', 8000) +
    line('event_msg', { type: 'token_count', info: {
      last_token_usage: { total_tokens: 200, output_tokens: 100, reasoning_output_tokens: 40 },
      total_token_usage: { total_tokens: 200 }
    } }, now + 8001) + reply('function_call', 9800) + usage(340, now + 10_000) +
    reply('function_call_output', 50_000) + usage(480, now + 51_000))
  assert.equal(m.rounds, 3)
  assert.equal(m.output, 140)
  assert.equal(m.responseMs, 5000)
  assert.equal(m.unmatchedTools, 0)
})

test('invalid timing, reasoning-only output and burst outliers do not distort the weighted mean', () => {
  const count = (total: number, ms: number, output: number, reasoning: number) =>
    event('task_started') + record('r' + total, total, now + ms, output, reasoning) +
    usage(total, now + ms + 1, 100, 80, output)
  const m = measure(count(100, 1, 80, 1) + count(200, 50, 2, 1) + count(300, 1000, 2500, 1) +
    count(400, 301_000, 200, 0) + count(500, -1000, 10, 0) + count(600, 1000, 10, 11) +
    count(700, 1500, 30, -1) + count(800, 2000, 55, 55) + count(900, 2000, 75, 5))
  assert.equal(m.rounds, 9)
  assert.equal(m.output, 70)
  assert.equal(m.responseMs, 2000)
  assert.equal(aggregate([m], []).tokensPerSecond, 35)
  assert.equal(aggregate([measure(event('task_started') + usage(140, now + 1))], []).tokensPerSecond, null)
})

test('byte cursor resumes a split UTF-8 line, unchanged files reuse the meter, truncation and replacement reset it', async () => {
  const { home, dir } = fixture()
  const file = join(dir, 'rollout-test.jsonl')
  const cache = new Map<string, RolloutCacheEntry>()
  const scan = async () => (await readMeter((await listRecentRollouts(home, 2, now))[0], cache))!
  const prefix = session('a', 15)
  const bytes = new TextEncoder().encode(line('event_msg', { type: 'user_message', message: '验证' }))
  const cut = bytes.findIndex((x) => x > 127) + 1
  writeFileSync(file, prefix)
  appendFileSync(file, bytes.slice(0, cut))
  const first = await scan()
  assert.equal(first.offset, new TextEncoder().encode(prefix).length)
  assert.equal(first.meter.rounds, 15)
  assert.equal(first, await scan())
  appendFileSync(file, bytes.slice(cut))
  appendFileSync(file, usage(2100) + usage(2240).trim())
  const next = await scan()
  assert.equal(next.meter.rounds, 16)
  assert.equal(next.meter.userTurns, 3)
  assert.equal(next.offset, next.size)
  assert.equal(JSON.stringify(next).includes('验证'), false)
  writeFileSync(file, session('b', 3))
  assert.equal((await scan()).meter.rounds, 3)
  writeFileSync(file, session('c', 3))
  utimesSync(file, new Date(now), new Date(now))
  assert.equal((await scan()).meter.meta?.id, 'c')
})

test('history spans older dates, caps at 50, excludes live sessions and reuses persisted summaries', async () => {
  const { home, dir } = fixture()
  const archive = join(home, 'sessions', '2025', '01', '02')
  mkdirSync(archive, { recursive: true })
  for (let i = 0; i < 52; i++) {
    const file = join(archive, 'rollout-' + i + '.jsonl')
    const rounds = i === 1 ? 101 : i === 2 ? 100 : i === 3 ? 14 : 16
    const end = i === 4 ? event('turn_aborted') :
      (i === 5 ? event('context_compacted') : '') + event('task_complete')
    writeFileSync(file, session('history-' + i, rounds) + end)
    const time = new Date(now - (i + 1) * 1000)
    utimesSync(file, time, time)
  }
  const file = join(dir, 'rollout-live.jsonl')
  writeFileSync(file, session('live'))
  const index = new RolloutIndex()
  async function scan(target: RolloutIndex, ids = new Set<string>()) {
    await target.scan(home, 2, now, ids)
    return target.metrics(ids, [])
  }
  const meta = await scan(index, new Set(['live']))
  assert.equal(meta.passed, 46)
  assert.deepEqual(meta.failures, { overLimit: 1, fewRounds: 1, interrupted: 1, compacted: 1 })
  assert.equal(meta.total, 50)
  assert.equal(meta.cachePct, 80)
  assert.equal(index.cache.size, 51)
  let saved: unknown
  let writes = 0
  const save = async (rows: unknown) => { saved = JSON.parse(JSON.stringify(rows)); writes++ }
  await index.persist(save)
  const original = index.cache.get(join(archive, 'rollout-0.jsonl'))
  await scan(index, new Set(['live']))
  await index.persist(save)
  assert.equal(writes, 1)
  assert.equal(index.cache.get(join(archive, 'rollout-0.jsonl')), original)
  const restarted = new RolloutIndex()
  restarted.restore(saved)
  assert.equal(restarted.cache.size, 50)
  const before = restarted.cache.get(join(archive, 'rollout-0.jsonl'))
  appendFileSync(file, event('turn_aborted'))
  const updated = await scan(restarted)
  assert.equal(updated.total, 50)
  assert.equal(updated.passed, 45)
  assert.equal(restarted.cache.get(join(archive, 'rollout-0.jsonl')), before)
})

test('recent outcomes separate uncertain endings without upgrading single-user or hard failures', () => {
  const reasons: (ComplianceReason | null)[] = [
    null, 'fewUsers', 'error', 'priorAbnormal', 'fewRounds', 'overLimit',
    'compacted', 'missingTool', 'interrupted', 'error', null
  ]
  const stats = recentCompliance(reasons.map(reason => ({ reason, startedAt: null })))
  assert.deepEqual(stats, {
    passed: 2, missed: 4, unknown: 5, before: 0, undated: 0, counted: 6, percent: 33,
    failures: { fewRounds: 1, overLimit: 1, compacted: 1, missingTool: 1 },
    uncertain: { fewUsers: 1, error: 2, priorAbnormal: 1, interrupted: 1 }
  })
  assert.equal(recentCompliance([]).percent, null)
  assert.equal(recentCompliance([{ reason: 'error', startedAt: now }]).percent, null)
  assert.equal(recentCompliance([{ reason: 'fewUsers', startedAt: now }]).percent, null)
})

test('recent window uses event order, never backfills, and preserves the original 50 and performance', async () => {
  const { home, dir } = fixture()
  for (let i = 0; i < 50; i++) {
    const stamp = now - i * 60_000
    const head = line('session_meta', { id: 'private-' + i, model: 'gpt-6.3', timestamp: new Date(stamp - 500).toISOString() })
    const body = i < 3 || (i >= 20 && i < 32)
      ? activity(i < 2 ? 10 : 16).replace(task(), '') : activity(i === 3 ? 14 : 16)
    const errorEnd = line('event_msg', { type: 'task_complete', error: { message: 'example' } })
    const end = i === 4 || (i >= 32 && i < 37) ? errorEnd :
      i === 5 ? event('turn_aborted') :
      (i === 6 || i === 37 || i === 38 ? event('turn_aborted') + event('task_started') : '') + event('task_complete')
    const path = join(dir, 'rollout-' + i + '.jsonl')
    writeFileSync(path, (head + body + end).replace(/"timestamp":\d+/g, '"timestamp":' + stamp))
    // An old file was copied today. It must not displace a recent event.
    const modified = new Date(i === 22 ? now + 1000 : stamp)
    utimesSync(path, modified, modified)
  }
  const index = new RolloutIndex()
  await index.scan(home, 2, now, new Set())
  const metrics = await index.metrics(new Set(), [])
  assert.equal(metrics.total, 50)
  assert.equal(metrics.passed, 24)
  assert.deepEqual(metrics.failures, { fewUsers: 15, fewRounds: 1, error: 6, interrupted: 1, priorAbnormal: 3 })
  assert.equal(metrics.cachePct, 80)
  assert.equal(metrics.samples.length, 20)
  assert.equal(JSON.stringify(metrics).includes('private-'), false)
  const recent = recentCompliance(metrics.samples)
  assert.equal(recent.passed, 13)
  assert.equal(recent.counted, 16)
  assert.equal(recent.percent, 81)
  assert.deepEqual(recent.failures, { fewBoth: 2, fewRounds: 1 })
  assert.deepEqual(recent.uncertain, { fewUsers: 1, error: 1, interrupted: 1, priorAbnormal: 1 })
  const cutoff = now - 6 * 60_000 - 500
  const calibrated = recentCompliance(metrics.samples, cutoff)
  assert.equal(calibrated.before, 13)
  assert.equal(calibrated.counted, 3)
  assert.equal(calibrated.unknown, 4)
  assert.equal(calibrated.percent, 0)
  assert.deepEqual(recentCompliance(metrics.samples), recent)
  const restarted = new RolloutIndex()
  await index.persist(async rows => restarted.restore(JSON.parse(JSON.stringify(rows))))
  await restarted.scan(home, 2, now, new Set())
  assert.deepEqual(await restarted.metrics(new Set(), []), metrics)
})

test('a cutoff uses the original start, never a later resume, missing date or file timestamp', async () => {
  const { home, dir } = fixture()
  const dates = [undefined, 'invalid', now - 1, now, now + 1, now + 10_000]
  for (const [i, date] of dates.entries()) {
    const timestamp = typeof date === 'number' ? new Date(date).toISOString() : date
    writeFileSync(join(dir, 'rollout-' + i + '.jsonl'),
      line('session_meta', { id: 'x' + i, model: 'gpt-6.3', timestamp }) + activity() + event('task_complete', now + 2500))
  }
  const index = new RolloutIndex()
  await index.scan(home, 2, now, new Set())
  const { samples } = await index.metrics(new Set(), [])
  const calibrated = recentCompliance(samples, now)
  assert.equal(calibrated.undated, 3)
  assert.equal(calibrated.before, 1)
  assert.equal(calibrated.passed, 2)
  assert.equal(recentCompliance(samples).passed, 6)
})

test('only independent sessions with real work count, retaining short submissions and errors after work', async () => {
  const { home, dir } = fixture()
  const save = (name: string, text: string, age: number) => {
    const path = join(dir, 'rollout-' + name + '.jsonl')
    writeFileSync(path, text)
    const d = new Date(now - age * 1000)
    utimesSync(path, d, d)
  }
  const header = (id: string, extra: object = {}) => line('session_meta', { id, model: 'gpt-6.3', model_provider: 'Pirten', ...extra })
  const end = event('task_complete')
  const failure = line('event_msg', { type: 'task_complete', error: { message: 'Rejected' } })
  const body = activity()
  save('child', header('child', { session_id: 'main', source: { subagent: { thread_spawn: {} } } }) +
    header('main') + body + event('turn_aborted'), 1)
  save('other-child', header('child-2', { parent_thread_id: 'parent' }) + body + end, 2)
  save('other-provider', header('unrelated', { model_provider: 'other', model: 'general' }) + body + end, 3)
  save('rejected', header('rejected') + event('task_started') + failure, 4)
  save('empty', header('empty') + end, 5)
  save('main', header('main') + body + end, 6)
  save('short', header('short') + event('task_started') + usage(140) + end, 7)
  save('failure', header('failed') + body + failure, 8)
  const index = new RolloutIndex()
  await index.scan(home, 2, now, new Set())
  const stats = await index.metrics(new Set(), [])
  assert.equal(stats.total, 3)
  assert.equal(stats.passed, 1)
  // The one-turn short session counts once even though it misses both minima.
  assert.deepEqual(stats.failures, { noTools: 1, error: 1 })
  let saved: unknown
  await index.persist(async rows => { saved = rows.map(({ schema: _, ...row }) => row) })
  const fresh = new RolloutIndex()
  fresh.restore(saved)
  assert.equal(fresh.cache.size, 0)
})

test('a partial header and a rejected first request can become a real session on append', async () => {
  const { home, dir } = fixture()
  const file = join(dir, 'rollout-partial-00000000-0000-4000-8000-000000000002.jsonl')
  const header = line('session_meta', { session_id: 'logical', model: 'gpt-6.3' })
  const index = new RolloutIndex()
  async function scan() {
    await index.scan(home, 2, now, new Set())
    return index.metrics(new Set(), [])
  }
  writeFileSync(file, header.slice(0, 8))
  assert.equal((await scan()).total, 0)
  appendFileSync(file, header.slice(8) + event('task_started') +
    line('event_msg', { type: 'task_complete', error: { message: 'Rejected' } }))
  assert.equal((await scan()).total, 0)
  appendFileSync(file, activity() + event('task_complete'))
  assert.equal((await scan()).total, 1)
  const live = createEmptyMeter()
  live.meta = { id: 'thread', sessionId: 'logical' }
  assert.equal((await index.metrics(new Set(['thread']), [live])).total, 0)
})

test('newest logical session wins, including live, open and partially written copies', async () => {
  const { home, dir } = fixture()
  const copy = (suffix: string, id: string, text: string, age: number) => {
    const path = join(dir, 'rollout-' + suffix + '.jsonl')
    writeFileSync(path, line('session_meta', { id: suffix, session_id: id, model: 'gpt-6.3' }) +
      activity() + text)
    const d = new Date(now - age * 1000)
    utimesSync(path, d, d)
  }
  const end = event('task_complete')
  for (const id of ['duplicate', 'partial', 'open', 'live']) copy(id + '-old', id, end, 10)
  copy('new', 'duplicate', event('turn_aborted'), 1)
  copy('broken', 'partial', end + '{"type":', 2)
  copy('resumed', 'open', end + event('task_started'), 3)
  copy('working', 'live', end, 4)
  const index = new RolloutIndex()
  const live = new Set(['live'])
  await index.scan(home, 2, now, live)
  const stats = await index.metrics(live, [])
  assert.equal(stats.total, 1)
  assert.equal(stats.passed, 0)
})

test('completed final answers can close history only, and later work reopens it without a task marker', async () => {
  const { home, dir } = fixture()
  const file = join(dir, 'rollout-test-00000000-0000-4000-8000-000000000001.jsonl')
  const answer = (phase: string, status: string) =>
    line('response_item', { type: 'message', role: 'assistant', phase, status })
  const final = answer('final_answer', 'completed')
  writeFileSync(file, session('sample') + final + usage(2100))
  writeFileSync(join(dir, 'rollout-note.jsonl'), session('note') + answer('commentary', 'completed'))
  writeFileSync(join(dir, 'rollout-pending.jsonl'), session('pending') + answer('final_answer', 'in_progress'))
  writeFileSync(join(dir, 'rollout-call.jsonl'), session('call') + final +
    line('response_item', { type: 'function_call' }))
  const index = new RolloutIndex()
  async function scan(live = new Set<string>()) {
    await index.scan(home, 2, now, live)
    return index.metrics(live, [])
  }
  assert.equal((await scan(new Set(['sample']))).total, 0)
  const result = await scan()
  assert.equal(result.total, 1)
  assert.equal(result.passed, 1)
  assert.equal(index.cache.get(file)?.meter.ended, false)
  appendFileSync(file, line('event_msg', { type: 'user_message', message: 'Follow up' }))
  assert.equal((await scan()).total, 0)
  appendFileSync(file, final + event('task_complete'))
  assert.equal((await scan()).passed, 1)
})

test('unfinished work is excluded and an abort stays disqualifying after a successful resume', async () => {
  const { home, dir } = fixture()
  const file = join(dir, 'rollout-local.jsonl')
  writeFileSync(file, session('local') + event('turn_aborted') + event('task_started'))
  const index = new RolloutIndex()
  await index.scan(home, 2, now, new Set())
  assert.equal((await index.metrics(new Set(), [])).total, 0)
  appendFileSync(file, event('task_complete'))
  await index.scan(home, 2, now, new Set())
  const stats = await index.metrics(new Set(), [])
  assert.equal(stats.total, 1)
  assert.equal(stats.passed, 0)
  assert.deepEqual(stats.failures, { priorAbnormal: 1 })
})

test('hanging tool calls fail compliance until the exact return arrives, even after cache restore', async () => {
  const { home, dir } = fixture()
  const file = join(dir, 'rollout-risk.jsonl')
  const call = (type: string, call_id: string) => line('response_item', { type, call_id })
  writeFileSync(file, session('risk') + call('function_call', 'a') + call('custom_tool_call', 'b') +
    call('custom_tool_call_output', 'b') + call('function_call_output', 'b') +
    call('function_call_output', 'unknown') + event('task_complete'))
  const index = new RolloutIndex()
  await index.scan(home, 2, now, new Set())
  const risk = await index.metrics(new Set(), [])
  assert.equal(risk.total, 1)
  assert.equal(risk.passed, 0)
  assert.deepEqual(risk.failures, { missingTool: 1 })
  assert.equal(index.cache.get(file)?.meter.unmatchedTools, 1)
  const restored = new RolloutIndex()
  await index.persist(async (rows) => restored.restore(JSON.parse(JSON.stringify(rows))))
  appendFileSync(file, call('function_call_output', 'a'))
  await restored.scan(home, 2, now, new Set())
  const repaired = await restored.metrics(new Set(), [])
  assert.equal(repaired.passed, 1)
  assert.deepEqual(repaired.failures, {})
  assert.equal(restored.cache.get(file)?.meter.unmatchedTools, 0)
})

test('preflight rereads the audit restriction and the previous model pair before an external action', async () => {
  const { home, dir } = fixture()
  const file = join(dir, 'rollout-preflight.jsonl')
  writeFileSync(file, line('session_meta', { id: 'demo', cwd: '/demo' }) +
    event('task_started') + line('turn_context', { model: 'lab/general', effort: 'medium' }, now + 10) +
    usage(140) + event('task_started', now + 3000) + event('task_complete', now + 4000))
  const index = new RolloutIndex()
  const row = (await readMeter((await listRecentRollouts(home, 2, now))[0], index.cache))!
  assert.ok(await index.confirmForAction(row))
  assert.deepEqual(row.meter.runtime?.previousSelection, { model: 'lab/general', effort: 'medium' })
  assert.equal(await index.confirmForAction({ ...row, meter: { ...row.meter,
    runtime: { ...row.meter.runtime!, previousSelection: { model: 'lab/other', effort: 'medium' } } } }), false)
  assert.equal(await index.confirmForAction({ ...row, cursor: { ...row.cursor,
    counting: { ...row.cursor.counting, readOnlyAudit: true } } }), false)
})

test('only direct grants catch up across split writes, without changing a cached action target', async () => {
  const { home, dir } = fixture()
  const file = join(dir, 'rollout-live.jsonl')
  const index = new RolloutIndex()
  const scan = async () => (await readMeter((await listRecentRollouts(home, 2, now))[0], index.cache))!
  writeFileSync(file, session('live'))
  const first = await scan()
  appendFileSync(file, usage(5000))
  const row = await scan()
  const last = new TextEncoder().encode(line('event_msg', { type: 'agent_reasoning', text: '进度' }))
  const split = last.indexOf(0xe8) + 1
  assert.ok(split > 1)
  appendFileSync(file, last.subarray(0, split))
  let attempts = 0
  const fresh = await readForDirectGrant(row, async () => {
    attempts++
    appendFileSync(file, last.subarray(split))
    appendFileSync(file, usage(6000))
  })
  assert.equal(attempts, 1)
  assert.equal(fresh?.meter.rounds, first.meter.rounds + 2)
  assert.equal(row.meter.rounds, first.meter.rounds + 1)
  assert.equal(index.cache.get(file), row)
  assert.equal(await index.confirmForAction(row), false)
  assert.equal((await readForDirectGrant(first))?.meter.rounds, fresh?.meter.rounds)
})

test('a direct grant rejects an interior rewrite even with identical counts, head, tail and later growth', async () => {
  const { home, dir } = fixture()
  const file = join(dir, 'rollout-middle.jsonl')
  const padding = line('event_msg', { type: 'agent_reasoning', text: 'x'.repeat(6000) })
  const text = padding + session('live') + padding
  writeFileSync(file, text)
  const row = (await readMeter((await listRecentRollouts(home, 2, now))[0], new Map()))!
  writeFileSync(file, text.replace('Review the change', 'Change the branch') + usage(5000))
  assert.equal(await readForDirectGrant(row), null)
})

test('truncate and regrow with the same old tail must discard the previous thread and cursor', async () => {
  const { home, dir } = fixture()
  const file = join(dir, 'rollout-rewrite.jsonl')
  const cache = new Map<string, RolloutCacheEntry>()
  const scan = async () => (await readMeter((await listRecentRollouts(home, 2, now))[0], cache))!
  writeFileSync(file, session('old'))
  const before = await scan()
  writeFileSync(file, session('new') + usage(2240))
  const after = await scan()
  assert.equal(after.meter.meta?.id, 'new')
  assert.equal(after.meter.rounds, 16)
  assert.equal(before.meter.meta?.id, 'old')
})

test('a resumed task clears old completion with no task_started and can close again', async () => {
  const { home, dir } = fixture()
  const file = join(dir, 'rollout-resume.jsonl')
  const index = new RolloutIndex()
  const scan = async () => {
    await index.scan(home, 2, now, new Set())
    return index.metrics(new Set(), [])
  }
  writeFileSync(file, session('demo') + event('task_complete'))
  assert.equal((await scan()).total, 1)
  appendFileSync(file, line('event_msg', { type: 'user_message', message: 'Next' }))
  assert.equal((await scan()).total, 0)
  assert.equal(index.cache.get(file)?.meter.ended, false)
  appendFileSync(file, event('task_complete'))
  assert.equal((await scan()).total, 1)
  appendFileSync(file, line('response_item', { type: 'function_call', call_id: 'next' }))
  assert.equal((await scan()).total, 0)
  assert.equal(index.cache.get(file)?.meter.ended, false)
})

test('indexed live thread crosses dates and a 128 KiB UTF-8 boundary, then disappears cleanly', async () => {
  const { home, dir } = fixture()
  const id = '00000000-0000-4000-8000-000000000051'
  const file = join(dir, 'rollout-' + id + '.jsonl')
  const index = new RolloutIndex()
  const ids = new Set([id])
  const nextWeek = now + 7 * 86400000
  const header = line('session_meta', { id, cwd: '中文', model: 'gpt-6.3' })
  const padding = ' '.repeat(128 * 1024 - header.indexOf('中') - 1)
  writeFileSync(file, padding + header + activity())
  await index.scan(home, 1, now, ids)
  await index.metrics(ids, [])
  assert.equal(index.cache.get(file)?.meter.meta?.cwd, '中文')
  appendFileSync(file, usage(2240) + event('task_complete'))
  assert.equal((await index.scan(home, 1, nextWeek, ids))[0].file, file)
  assert.equal((await index.metrics(new Set(), [])).passed, 1)
  assert.equal(index.cache.get(file)?.meter.rounds, 16)
  rmSync(file)
  const sameTick = new Date(now - 1000)
  utimesSync(dir, sameTick, sameTick)
  assert.equal((await index.scan(home, 1, nextWeek, ids)).length, 0)
  assert.equal((await index.metrics(new Set(), [])).total, 0)
  assert.equal(index.cache.size, 0)
  writeFileSync(file, session(id, 3))
  // Force the delete and replacement into one directory timestamp tick.
  utimesSync(dir, sameTick, sameTick)
  assert.equal((await index.scan(home, 1, nextWeek, ids)).length, 1)
})

test('a previously unselected UUID can re-enter the last 50 by append even after a date change', async () => {
  const { home, dir } = fixture()
  const index = new RolloutIndex()
  let oldest = ''
  for (let i = 0; i <= 50; i++) {
    const id = '00000000-0000-4000-8000-' + String(i).padStart(12, '0')
    oldest = join(dir, 'rollout-' + id + '.jsonl')
    writeFileSync(oldest, session(id) + event('task_complete'))
    const time = new Date(now - (i + 1) * 1000)
    utimesSync(oldest, time, time)
  }
  const scan = async (time = now) => {
    await index.scan(home, 2, time, new Set())
    return index.metrics(new Set(), [])
  }
  assert.equal((await scan()).passed, 50)
  appendFileSync(oldest, event('task_started') + event('turn_aborted'))
  assert.equal((await scan(now + 7 * 86400000)).passed, 49)
})

test('strict history and cross-provider performance have independent quotas, including after restart', async () => {
  const { dir, home } = fixture()
  for (let i = 0; i < 103; i++) {
    const id = 'mixed-' + i
    const path = join(dir, 'rollout-' + id + '.jsonl')
    const model = i < 50 ? 'general' : i === 50 ? undefined : i <= 52 ? 'local/alias' : 'gpt-6.3'
    const sample = activity().replace(/"cached_input_tokens":80/g, '"cached_input_tokens":' + (i < 50 ? 17 : 90))
    writeFileSync(path, line('session_meta', { id, model, model_provider: i < 51 ? 'general-provider' : 'other' }) +
      sample + (i === 51 ? event('turn_aborted') : event('task_complete')))
    const stamp = new Date(now - i * 1000)
    utimesSync(path, stamp, stamp)
  }
  const index = new RolloutIndex()
  await index.scan(home, 2, now, new Set())
  const first = await index.metrics(new Set(), [])
  assert.equal(first.cachePct, 17)
  assert.equal(first.passed, 50)
  assert.equal(first.total, 50)
  const alias = await index.metrics(new Set(), [], 'local/alias')
  assert.equal(alias.passed, 49)
  assert.equal(alias.failures.interrupted, 1)
  const fresh = new RolloutIndex()
  await index.persist(async rows => fresh.restore(JSON.parse(JSON.stringify(rows))))
  assert.equal(fresh.cache.size, 100)
  await fresh.scan(home, 2, now, new Set())
  assert.deepEqual(await fresh.metrics(new Set(), [], 'local/alias'), alias)
  assert.deepEqual(await fresh.metrics(new Set(), []), first)
})

test('sparse strict history reuses unchanged general classifications and revisits a growing archive', async () => {
  const { home, dir } = fixture()
  const index = new RolloutIndex()
  let oldest = ''
  for (let i = 0; i < 51; i++) {
    oldest = join(dir, 'rollout-sparse-' + i + '.jsonl')
    writeFileSync(oldest, line('session_meta', { id: 'general-' + i, model: 'small' }) + activity() + event('task_complete'))
    const stamp = new Date(now - i * 1000)
    utimesSync(oldest, stamp, stamp)
  }
  await index.scan(home, 2, now, new Set())
  assert.equal((await index.metrics(new Set(), [])).total, 0)
  assert.equal(index.cache.has(oldest), false)
  let probes = 0
  const lookup = index.cache.get.bind(index.cache)
  index.cache.get = key => {
    if (key === oldest) probes++
    return lookup(key)
  }
  const live = new Set(['unrelated-live'])
  assert.equal((await index.metrics(live, [])).total, 0)
  assert.equal(probes, 0)
  appendFileSync(oldest, line('turn_context', { model: 'gpt-6.3' }, now + 4000))
  await index.scan(home, 2, now, live)
  const result = await index.metrics(live, [])
  assert.ok(probes > 0)
  assert.equal(result.total, 1)
  assert.equal(result.failures.modelSwitch, 1)
})

test('an overflowing trail of general models alone cannot create a strict compliance failure', async () => {
  const { dir, home } = fixture()
  const models = Array.from({ length: 35 }, (_, i) => line('turn_context', { model: 'other-' + i })).join('')
  writeFileSync(join(dir, 'rollout-overflow.jsonl'), line('session_meta', { id: 'overflow' }) + models +
    activity() + event('task_complete'))
  const index = new RolloutIndex()
  await index.scan(home, 2, now, new Set())
  assert.equal((await index.metrics(new Set(), [])).total, 0)
  assert.equal((await index.metrics(new Set(), [], 'other-1')).failures.modelSwitch, 1)
})

test('only verified strict history counts and appended redlines survive cache restoration', async () => {
  const { dir, home } = fixture()
  const index = new RolloutIndex()
  const path = join(dir, 'rollout-legacy.jsonl')
  writeFileSync(path, line('session_meta', { id: 'legacy', model_provider: 'pirten' }) + activity() + event('task_complete'))
  const scan = async (target = index) => {
    await target.scan(home, 2, now, new Set())
    return target.metrics(new Set(), [])
  }
  const legacy = await scan()
  assert.equal(legacy.total, 0)
  assert.equal(legacy.cachePct, 80)
  const context = (model: string, effort = 'xhigh') => line('turn_context', { model, effort }, now + 3000)
  appendFileSync(path, context('gpt-6.3', 'medium'))
  const drift = await scan()
  assert.deepEqual(drift.failures, { effortMismatch: 1 })
  const restored = new RolloutIndex()
  await index.persist(async rows => restored.restore(JSON.parse(JSON.stringify(rows))))
  appendFileSync(path, context('other') + context('gpt-6.3'))
  const changed = await scan(restored)
  assert.equal(changed.passed, 0)
  assert.deepEqual(changed.failures, { modelSwitch: 1 })
  assert.equal(changed.samples[0].reason, 'modelSwitch')
  assert.equal(recentCompliance(changed.samples).missed, 1)
})

test('abandoned incomplete sessions do not grow the cursor cache without limit', async () => {
  const { home, dir } = fixture()
  for (let i = 0; i < 160; i++) writeFileSync(join(dir, 'rollout-' + i + '.jsonl'), session(String(i), 1))
  const index = new RolloutIndex()
  await index.scan(home, 2, now, new Set())
  assert.equal((await index.metrics(new Set(), [])).total, 0)
  assert.ok(index.cache.size <= 128)
})
