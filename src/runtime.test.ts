import { assert, test } from 'orca/testing'
import { createEmptyMeter, observeRolloutEvent } from './rollout'
import { assessRuntime, isStrictModel, modelName, runtimeEffort, runtimeStats } from './runtime'

function sample() {
  const meter = createEmptyMeter()
  const log = (type: string, timestamp: number, payload: Record<string, unknown>) =>
    observeRolloutEvent(meter, { type, timestamp, payload })
  const task = (type: string, at: number, id: string, duration_ms?: number) =>
    log('event_msg', at, { type, turn_id: id, duration_ms })
  const start = (at: number, id: string) => task('task_started', at, id)
  const context = (at: number, turn_id: string, model: string, effort?: string) =>
    log('turn_context', at, { turn_id, model, effort })
  const record = (at: number, turn_id: string, model: string) =>
    log('token_usage_record', at, { turn_id, model })
  return { meter, log, task, start, context, record }
}

test('strict aliases are additive, exact and independent of provider and model casing', () => {
  for (const id of ['gpt-6.3', 'GPT-6.3-Astra', 'local/gpt-6.3-2026']) assert.ok(isStrictModel(id))
  for (const id of ['gpt-6.30', 'gpt-6.3beta', 'other-gpt-6.3', 'example-v2']) assert.ok(!isStrictModel(id, 'example'))
  assert.ok(isStrictModel('Example-v2', 'demo, EXAMPLE-v2，other'))
  assert.ok(!isStrictModel('example-v2', 'example-.*'))
  assert.equal(assessRuntime(undefined).rule, 'unknown')
  assert.equal(assessRuntime(undefined, '', 'gpt-6.3').rule, 'strict')
})

test('a strict to general to strict switch remains a redline after a restart', () => {
  const f = sample()
  f.start(100, 'a')
  f.context(110, 'a', 'gpt-6.3-astra', 'xhigh')
  f.record(120, 'a', 'GPT-6.3-ASTRA')
  assert.equal(assessRuntime(f.meter.runtime).redline, false)
  const prior = f.meter.runtime
  f.record(130, 'a', 'other-model')
  assert.equal(prior?.models.length, 1)
  assert.equal(f.meter.runtime?.model, 'other-model')
  assert.equal(f.meter.runtime?.effort, undefined)
  assert.equal(assessRuntime(f.meter.runtime).rule, 'strict')
  f.start(200, 'b')
  f.context(210, 'b', 'gpt-6.3-astra', 'xhigh')
  const restored = JSON.parse(JSON.stringify(f.meter.runtime))
  assert.equal(assessRuntime(restored).redline, true)
  assert.equal(assessRuntime(restored).switched, true)
})

test('a late previous turn and repeated context cannot override a current response', () => {
  const f = sample()
  f.start(100, 'a')
  f.context(101, 'a', 'general-a', 'medium')
  f.start(200, 'b')
  assert.equal(f.meter.runtime?.effort, undefined)
  f.record(220, 'b', 'general-b')
  f.context(230, 'b', 'general-a', 'high')
  f.record(240, 'a', 'gpt-6.3')
  f.record(190, 'b', 'gpt-6.3')
  assert.equal(f.meter.runtime?.model, 'general-b')
  assert.equal(f.meter.runtime?.effort, undefined)
  assert.equal(assessRuntime(f.meter.runtime).rule, 'general')
  assert.ok(assessRuntime(f.meter.runtime).switched)
  assert.ok(!assessRuntime(f.meter.runtime).redline)
  assert.ok(assessRuntime(f.meter.runtime, 'general-a').redline)
  assert.ok(assessRuntime(f.meter.runtime, '', 'gpt-6.3').modelMismatch)
})

test('strict effort drift survives correction, missing effort alone is not a violation', () => {
  const f = sample()
  f.start(100, 'a')
  f.context(110, 'a', 'gpt-6.3')
  assert.equal(assessRuntime(f.meter.runtime).effortMismatch, false)
  f.context(120, 'a', 'gpt-6.3', 'high')
  f.start(130, 'b')
  f.log('turn_context', 140, { turn_id: 'b', model: 'gpt-6.3', reasoning_effort: 'xhigh' })
  assert.equal(f.meter.runtime?.effort, 'xhigh')
  assert.equal(f.meter.runtime?.effortChanged, true)
  assert.equal(assessRuntime(f.meter.runtime).effortMismatch, true)
})

test('elapsed work excludes idle gaps and duplicate completions, including an aborted task', () => {
  const f = sample()
  assert.deepEqual(runtimeStats(f.meter, 10), { elapsedMs: null, cachePct: null })
  f.start(100, 'a')
  f.start(110, 'a')
  assert.equal(runtimeStats(f.meter, 200).elapsedMs, 100)
  f.task('task_complete', 300, 'a', 180)
  f.task('task_complete', 310, 'a', 180)
  assert.equal(runtimeStats(f.meter, 50000).elapsedMs, 180)
  f.start(50000, 'b')
  f.task('task_complete', 50010, 'a', 180)
  assert.equal(runtimeStats(f.meter, 50020).elapsedMs, 200)
  f.task('turn_aborted', 50100, 'b', -1)
  assert.equal(runtimeStats(f.meter, 90000).elapsedMs, 280)
})

test('cache uses valid token-weighted samples and accepts a genuine zero', () => {
  const f = sample()
  const emit = (input: number, cached: number, total: number) => f.log('event_msg', total, {
    type: 'token_count', info: { total_token_usage: { total_tokens: total },
      last_token_usage: { total_tokens: input, input_tokens: input, cached_input_tokens: cached } }
  })
  emit(100, 0, 100)
  assert.equal(runtimeStats(f.meter, 100).cachePct, 0)
  emit(300, 200, 400)
  emit(300, 200, 400)
  emit(1, 2, 401)
  assert.equal(runtimeStats(f.meter, 500).cachePct, 50)
})

test('text, malformed labels, and unrelated fields cannot become runtime evidence', () => {
  const f = sample()
  f.log('response_item', 10, { type: 'message', role: 'user', model: 'gpt-6.3', content: 'effort xhigh' })
  f.context(20, 'a', 'bad name', 'unrecognised')
  assert.equal(f.meter.runtime, undefined)
  for (const value of ['--model', 'ab/../cd', 'bad\nname', 'a'.repeat(65), 123]) assert.equal(modelName(value), undefined)
  assert.equal(runtimeEffort('default'), undefined)
})
