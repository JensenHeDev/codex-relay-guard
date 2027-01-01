import { assert, test } from 'orca/testing'
import { DEFAULT_SETTINGS, type MonitoredSession, type RelayRecord } from './protocol'
import { historyProgress, relayProgress } from './relay-progress'

const base = { binding: 'launch', relayOrigin: 'verified', agentState: 'working', chainCount: 3 } as MonitoredSession
test('remaining counts use exact thresholds and never make a first window noisy', () => {
  for (const limit of [1, 2, 5, 12, 24, 48]) {
    const cfg = { ...DEFAULT_SETTINGS, maxRelaysPerChain: limit }
    assert.equal(relayProgress({ ...base, relayOrigin: 'first', chainCount: 0 }, cfg), undefined)
    for (let count = 1; count <= 48; count++) {
      const p = relayProgress({ ...base, chainCount: count }, cfg)!
      assert.equal(p.full, count >= limit)
      assert.equal(p.last, count === limit - 1)
      assert.equal(p.attention, count >= limit * .8 || count >= limit - 1)
      assert.ok(p.label.includes(count + '/' + limit) && !p.label.includes('余-'))
    }
  }
})

test('stage budget honors the grant and current cap independently of the originating window', () => {
  const chain = { id: 'x', step: 1, total: 4, count: 0, max: 12, until: 1 }
  const plan = { ...base, chain }
  assert.equal(relayProgress(plan, DEFAULT_SETTINGS)?.label, '接力 0/12 · 余12')
  chain.count = 8
  const lower = { ...DEFAULT_SETTINGS, maxRelaysPerChain: 5 }
  assert.equal(relayProgress(plan, lower)?.label, '接力 8/5 · 已超链上限')
  assert.equal(relayProgress(plan, DEFAULT_SETTINGS)?.stage, '阶段 1/4')
  const resumed = { ...base, chain: { ...chain, total: 1, direct: true as const, ordinary: true as const } }
  assert.equal(relayProgress(resumed, DEFAULT_SETTINGS)?.stage, '普通自动接力')
  assert.equal(relayProgress(resumed, { ...DEFAULT_SETTINGS, language: 'en' })?.stage, 'Automatic relay')
  for (const binding of ['unknown','previous','observed'] as const)
    assert.ok(relayProgress({ ...plan, binding }, lower)?.pending)
  for (const patch of [{ relayOrigin: undefined }, { incomplete: true }, { chainCount: -1 }, { chainCount: 99 }])
    assert.ok(relayProgress({ ...base, ...patch }, lower)?.pending)
  assert.ok(relayProgress({ ...plan, chain: { ...chain, step: 5 } }, lower)?.pending)
})

test('ended and detached stages cannot pick up a new budget or a live warning', () => {
  const chain = { id: 'demo', step: 2, total: 3, count: 3, max: 4, until: 1 }
  for (const patch of [{ detached: true }, { agentState: 'done' as const }]) {
    const old = { ...base, chain, ...patch }
    const p = relayProgress(old, { ...DEFAULT_SETTINGS, maxRelaysPerChain: 1 })!
    assert.equal(p.label, '接力 3 · 上次记录')
    assert.equal(p.stage, '阶段 2/3')
    assert.ok(!p.attention && !p.last && !p.full)
    assert.equal(p.tone, 'neutral')
  }
  assert.ok(relayProgress({ ...base, binding: undefined }, DEFAULT_SETTINGS)?.pending)
})

test('records use only captured limits, never a speculative stage or an unconfirmed delivery', () => {
  const r = { outcome: 'relayed', chainCount: 2 } as RelayRecord
  assert.equal(historyProgress(r, 'zh-CN'), '链内 2 次')
  assert.equal(historyProgress({ ...r, relayLimit: 12 }, 'en'), 'Relay 2/12')
  assert.equal(historyProgress({ ...r, outcome: 'needs_review' }, 'en'), '')
  assert.equal(historyProgress({ ...r, unconfirmedStage: true }, 'en'), 'Review relay')
  assert.equal(historyProgress({ ...r, relayLimit: NaN }, 'zh-CN'), '链内 2 次')
})
