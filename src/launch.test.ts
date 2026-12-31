import { assert, test } from 'orca/testing'
import { LAUNCH_EFFORTS, TASK_PRESETS, relayTarget, taskTarget, targetLabel } from './launch'
import { DEFAULT_SETTINGS } from './protocol'
import { buildQuickTaskPrompt } from './rollout'
import { observeRuntime, runtimeEffort, runtimeSummary } from './runtime'

const settings = { ...DEFAULT_SETTINGS, strictModelAliases: 'test/locked' }
const general = { ...settings, defaultModel: 'test/general', defaultEffort: 'high' as const }

test('strict model and exact alias always lock xhigh even for a conflicting quick request', () => {
  for (const model of ['gpt-6.3-astra', 'test/GPT-6.3', 'TEST/locked']) {
    for (const effort of ['auto', 'low', 'max'] as const)
      assert.deepEqual(taskTarget(general, { model, effort }), { model, effort: 'xhigh' })
    assert.deepEqual(relayTarget(general, { models: [model], model }), { model, effort: 'xhigh' })
  }
  assert.deepEqual(taskTarget(general, { model: 'test/locked-v2' }), { model: 'test/locked-v2' })
})

test('only launchable effort values cross the CLI boundary, missing model evidence falls back as a pair', () => {
  const model = 'test/local'
  assert.deepEqual(relayTarget(general), { model: 'test/general', effort: 'high' })
  assert.deepEqual(relayTarget(general, undefined, { model, effort: 'medium' }), { model, effort: 'medium' })
  assert.deepEqual(relayTarget(general, { models: [], effort: 'low' }), taskTarget(general))
  for (const effort of LAUNCH_EFFORTS) {
    assert.equal(runtimeEffort(effort), effort)
    assert.deepEqual(relayTarget(settings, { models: [model], model, effort }), { model, effort })
  }
  for (const effort of [undefined, 'none', 'minimal'] as const) {
    const target = relayTarget(settings, { models: [model], model, effort }, { model, effort: 'high' })
    assert.deepEqual(target, { model })
    assert.equal(targetLabel(target), 'test/local / 模型默认')
  }
})

test('a metadata-free brake can inherit the previous verified pair without inventing current evidence', () => {
  let facts = observeRuntime(undefined, 'turn_context', { model: 'test/a', effort: 'low' }, 1)
  facts = observeRuntime(facts, 'task_started', { turn_id: 'b' }, 2)
  assert.deepEqual(relayTarget(settings, facts), { model: 'test/a', effort: 'low' })
  const summary = runtimeSummary({ runtime: facts, input: 0, cached: 0 }, 3, '')
  assert.equal(summary.model, undefined)
  assert.equal(summary.effort, undefined)
  facts = observeRuntime(facts, 'token_usage_record', { model: 'test/b', turn_id: 'b' }, 4)
  assert.deepEqual(relayTarget(settings, facts), { model: 'test/b' })
  facts = observeRuntime(facts, 'task_started', { turn_id: 'c' }, 5)
  assert.deepEqual(relayTarget(settings, facts), { model: 'test/b' })
})

test('the startup choice is independent of preset, model and the read-only boundary', () => {
  assert.equal(new Set(TASK_PRESETS.map(p => p.value)).size, 4)
  for (const preset of TASK_PRESETS) {
    for (const config of [settings, general]) {
      const text = buildQuickTaskPrompt('demo', 'custom goal', config, taskTarget(config), preset.value)
      assert.ok(text.includes('custom goal') && !text.includes(preset.text))
      assert.ok(text.includes('可直接推进') && !text.includes('等待用户确认或修订'))
      const plan = buildQuickTaskPrompt('demo', 'custom goal', config, taskTarget(config), preset.value, true)
      assert.ok(plan.includes('等待用户确认或修订') && !plan.includes('可直接推进'))
      assert.equal(plan.includes('全程禁止写入'), preset.value === 'audit')
      assert.equal(plan.includes('确认前不改文件'), preset.value !== 'audit')
      assert.equal(plan.includes('固定 xhigh'), config === settings)
      assert.equal(text.includes('全程禁止写入'), preset.value === 'audit')
      assert.equal(text.includes('更新根目录 HANDOFF.md'), preset.value !== 'audit')
      if (preset.value === 'audit') assert.ok(!text.includes('实施与验收'))
    }
  }
})
