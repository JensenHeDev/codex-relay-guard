import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { buildBrakePrompt, buildQuickTaskPrompt, buildRelayLaunchPrompt, createEmptyMeter,
  evaluateHandoffText, observeRolloutEvent } from './rollout'
import { markedPrompt } from './cli'
import { DEFAULT_SETTINGS } from './protocol'
import { taskPresets, planHint } from './launch'
import { newChain, chainPrompt, advance, boundInput } from './chain'
import { SECTIONS_EN } from './english-prompts'
import { normalizeSettings } from './monitor'
import { translator } from './messages'

const optedIn = { ...DEFAULT_SETTINGS, enabled: true, autoRelay: true }
const english = { ...optedIn, language: 'en' as const }
const marker = '22222222-2222-4222-8222-222222222222'
const target = { model: 'gpt-6.3-astra', effort: 'xhigh' as const }

function submit(text: string) {
  const m = createEmptyMeter()
  observeRolloutEvent(m, { type: 'event_msg', payload: { type: 'task_started', turn_id: 'a' } })
  observeRolloutEvent(m, { type: 'response_item', payload: { type: 'message', role: 'user', content: text } })
  return m
}

test('only English is opt-in and interpolation preserves model and project values verbatim', () => {
  for (const language of [null, undefined, 'EN', 'other']) assert.equal(normalizeSettings({ language }).language, 'zh-CN')
  assert.equal(normalizeSettings({ language: 'en' }).language, 'en')
  assert.equal(translator('en')('定位 {0} {1}', '本机项目 {1}', 'T6'), 'Locate 本机项目 {1} T6')
})

for (const cfg of [optedIn, english]) {
  test('the documented stage handoff needs both the live marker and paired receipt in ' + cfg.language, () => {
    const manual = readFileSync(new URL('../docs/' + cfg.language + '/RELAY.md', import.meta.url), 'utf8')
    const example = /^```markdown\r?\n(# demo-app 1\/2 DONE[\s\S]*?)\r?\n```/m.exec(manual)?.[1]
    const output = /`(\{"exit_code":0,"output":"RunjSmoke OK"\})`/.exec(manual)?.[1]
    const cmd = 'java tests/RunjSmoke.java'
    assert.ok(example && output && example.includes(cmd))
    const c = newChain('ws', '/demo', null, 'demo-app', target, 'Parser\nCLI', cfg, 1000, 'before')
    const m = submit(chainPrompt(c, cfg, true))
    const check = (body: string) => advance(c, { body, hash: 'new', time: 1100 }, 1200, 24, m.counting.work)
    const marked = example.replace(/^\[.+\]$/m, '<!-- codex-relay-guard: ' + c.marker + ' -->')
    assert.ok('stop' in check(marked))
    observeRolloutEvent(m, { type: 'response_item', payload: {
      type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd }), call_id: 'smoke'
    } })
    observeRolloutEvent(m, { type: 'response_item', payload: { type: 'function_call_output', call_id: 'smoke', output } })
    assert.ok('stop' in check(example))
    assert.ok('next' in check(marked))
  })

  test('launch, audit, grant and brake recognition in ' + cfg.language, () => {
    const mark = (s: string) => markedPrompt(marker, s, cfg.language)
    assert.ok(/等待用户确认|Wait for confirmation/.test(buildRelayLaunchPrompt('demo', cfg, target)))
    const relay = mark(buildRelayLaunchPrompt('demo', cfg, target, true))
    assert.equal(submit(relay).counting.launchId, marker)
    assert.ok(!/等待用户确认|Wait for confirmation|end the turn/.test(relay))
    assert.ok(relay.includes('xhigh') && relay.includes('/compact'))
    assert.equal(submit('quote\n' + relay).counting.launchId, undefined)
    if (cfg.language === 'en') assert.ok(!/\p{Script=Han}/u.test(relay))
    for (const preset of taskPresets(cfg.language)) {
      assert.ok(planHint(preset.text, 24))
      const prompt = mark(buildQuickTaskPrompt('demo', '原文 {0} goal', cfg, target, preset.value))
      const c = submit(prompt).counting
      assert.equal(c.launchId, marker)
      assert.equal(!!c.readOnlyAudit, preset.value === 'audit')
      assert.ok(prompt.includes('原文 {0} goal'))
      assert.ok(!/等待用户确认|Wait for confirmation|end the turn/.test(prompt))
      const plan = mark(buildQuickTaskPrompt('demo', 'review', cfg, target, preset.value, true))
      assert.ok(/等待用户确认|Wait for confirmation/.test(plan))
      assert.equal(!!submit(plan).counting.readOnlyAudit, preset.value === 'audit')
      assert.equal(submit(plan).counting.launchId, marker)
    }
    for (const reason of ['manual', 'auto', 'final'] as const) {
      const prompt = buildBrakePrompt(75, 150000, 'demo', reason, marker, 'strict', false, cfg.language)
      const m = submit(prompt)
      assert.equal(m.counting.guardMarker, marker)
      assert.equal(m.userRoles, 0)
      assert.equal(m.brakeTurns, 1)
      const audit = buildBrakePrompt(75, 150000, 'demo', reason, marker, 'strict', true, cfg.language)
      assert.ok(!audit.includes('HANDOFF.md'))
      if (cfg.language === 'en') assert.ok(!/\p{Script=Han}/u.test(prompt + audit))
    }
    const c = newChain('ws', '/demo', null, 'demo', target, '任务A\nTask B', cfg, 1000, 'before')
    const prompt = chainPrompt(c, cfg)
    assert.ok(prompt.includes('任务A') && prompt.includes('Task B') && prompt.includes('xhigh'))
    for (const text of [prompt, chainPrompt(c, cfg, true)]) {
      const expected = cfg.language === 'en'
        ? ['last edit finishes', 'complete tool receipts', 'final exit codes', 'explicit passing output',
          'positive test count', 'each batch item', 'empty input', 'same handle', 'unknown results', 'For DONE only']
        : ['最后一次编辑完成后', '完整工具回执', '最终退出码', '明确的通过输出', '非零用例统计', '逐项完整输出',
          '空输入', '原句柄', '结果未知', '仅在 DONE 时']
      for (const term of [...expected, 'java tests/RunjSmoke.java', 'python -I -B -m unittest discover -s tests', 'write_stdin'])
        assert.ok(text.includes(term), term)
      for (const marker of ['<!-- guard-check: passed -->', '<!-- codex-relay-guard: ' + c.marker + ' -->'])
        assert.equal(text.split(marker).length, 2)
    }
    assert.ok(boundInput(c, submit(markedPrompt(c.marker, prompt, cfg.language)), false))
    assert.equal(submit(chainPrompt(c, cfg, true)).counting.grantMarker, c.marker)
  })
}

test('a language switch accepts a complete English stage with evidence but rejects mixed or reordered headings', () => {
  const c = newChain('ws', '/demo', null, 'demo', target, 'A\nB', optedIn, 1000, 'before')
  const body = ['# demo 1/2 DONE', '<!-- codex-relay-guard: ' + c.marker + ' -->', '<!-- guard-check: passed -->',
    ...SECTIONS_EN.map(x => '## ' + x + '\ncomplete work')].join('\n')
  const check = (value: string) => advance(c, { body: value, hash: 'new', time: 1100 }, 1200, 24,
    { pending: {}, paired: 1, changed: true, verified: true })
  assert.ok('next' in check(body))
  for (const bad of [body.replace('Next Steps', '下一步清单'), body.replace('Validation Results', 'Current Progress'),
    body + '\n## Next Steps\nx', body.replace('## Changed Files\ncomplete work', '## Changed Files'),
    body.replace('Current Progress', 'changed').replace('Changed Files','Current Progress').replace('changed','Changed Files')]) {
    assert.ok(evaluateHandoffText(bad).sectionsFound.length < 4)
    assert.ok('stop' in check(bad))
  }
  for (const bad of [body.replace('1/2', '2/2'), body.replace('guard-check: passed', 'guard-check: pending'),
    body + '\n<!-- codex-relay-guard: ' + c.marker + ' -->']) assert.ok('stop' in check(bad))
})
