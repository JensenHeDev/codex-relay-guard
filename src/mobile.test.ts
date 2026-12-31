import { assert, test } from 'orca/testing'
import { DEFAULT_SETTINGS, type GuardSnapshot, type MonitoredSession, type RelayRecord } from './protocol'
import { mobilePages } from './mobile-view'

const now = 1_770_000_000_000
const snapshot: GuardSnapshot = {
  settings: { ...DEFAULT_SETTINGS, enabled: true, autoRelay: true }, updatedAt: now, lastError: null, active: [], finished: [], recent: [],
  logs: [], workspaces: [], summary: { activeCount: 0, warningCount: 0, alertCount: 0, maxUsagePct: 0 }
}

function card(project: string, fields: Partial<MonitoredSession> = {}): MonitoredSession {
  return {
    project, branch: 'main', key: 'private-key', title: 'private-title', workspaceId: 'private-id',
    workspacePath: '/private/work', sessionId: 'private-session-123456', terminalId: null,
    health: 'normal', healthReason: 'private-reason', agentState: 'working', binding: 'host',
    userTurns: 2, rounds: 30, contextTokens: 45_000, toolCalls: 21, roundStatus: 'in_range',
    stateStartedAt: now - 90_000, lastEventAt: now - 30_000, warnedAt: null,
    warned: false, manualBrake: false, ignored: false, managedByProjectRelay: false,
    hasHandoff: false, compacted: false, chainCount: 0, ...fields
  }
}

function relay(project: string, fields: Partial<RelayRecord> = {}): RelayRecord {
  return {
    project, branch: 'main', id: 'private-id', workspaceId: 'private-workspace',
    relayedToTerminalId: 'private-handle', rounds: 75, contextTokens: 100_000,
    surface: 'chat', handoffStatus: 'CONTINUE', outcome: 'relayed', chainCount: 3, completedAt: now, ...fields
  }
}

test('phone ranks by danger, then pressure, and leaves the complete list below the six-row glance', () => {
  const cards = [
    card('idle', { agentState: 'waiting' }), card('busy'), card('near', { contextTokens: 144_000 }),
    card('past', { agentState: 'done', health: 'interrupted' }),
    card('stuck', { health: 'stalled', showActivityTime: true, lastEventAt: now - 420_000 }),
    card('full', { rounds: 75 }), card('stop', { rounds: 99, pendingLimit: true }),
    card('confirm', { agentState: 'blocked' })
  ]
  const { status, alerts, relays } = mobilePages(snapshot, cards, false)
  const [top, details] = status.split('## 当前窗口 · 7')
  assert.ok(top.includes('运行 4 · 疑似停滞 1 · 待确认 1 · 等输入 1'))
  assert.ok(top.includes('关注 6 窗（已结束 1）') && top.includes('速览 · 前 6 窗'))
  const order = ['stop', 'stuck', 'confirm', 'full', 'near', 'idle']
  for (const [i, name] of order.entries()) {
    assert.ok(top.includes(name) && (i === 0 || top.indexOf(name) > top.indexOf(order[i - 1])))
  }
  assert.ok(!top.includes('busy') && details.includes('busy') && details.includes('近期结束 · 1'))
  assert.ok(alerts.includes('上次活动') && alerts.includes('异常待核对') && alerts.includes('勿续发'))
  assert.ok(!alerts.includes('idle') && !alerts.includes('busy') && !relays.includes('stop'))
  assert.equal(cards[0].project, 'idle')
})

for (const language of ['zh-CN', 'en'] as const) {
  test('verified relay budgets in glance, alerts and historical records · ' + language, () => {
    const en = language === 'en'
    const verified = { relayOrigin: 'verified', binding: 'launch' } as const
    const snap = { ...snapshot, settings: { ...snapshot.settings, language, maxRelaysPerChain: 12 },
      recent: [relay('prior', { relayLimit: 24, stage: 2, stageTotal: 5 }), relay('legacy'),
        relay('uncertain', { outcome: 'needs_review', chainCount: 4, relayLimit: 12 })] }
    const { status, alerts, relays } = mobilePages(snap, [
      card('first', { relayOrigin: 'first' }), card('ordinary', { ...verified, chainCount: 10 }),
      card('plan', { ...verified, chainCount: 3, chain: { id: 'private', step: 2, total: 4, count: 3, max: 5, until: now } }),
      card('paused', { ...verified, chain: { id: 'private', step: 1, total: 2, count: 0, max: 24, issue: 'private', until: now } }),
      card('uncertain', { relayOrigin: 'pending', chainCount: 9 })], false)
    const ordinary = en ? 'Relay 10/12 · 2 left' : '接力 10/12 · 余2'
    assert.ok(status.split('## ')[1].includes(ordinary) && alerts.includes(ordinary))
    assert.ok(status.includes(en ? 'Stage 2/4 · Relay 3/5 · 2 left' : '阶段 2/4 · 接力 3/5 · 余2'))
    assert.ok(alerts.includes(en ? 'Relay 0/12 · Paused' : '接力 0/12 · 已暂停'))
    assert.ok(alerts.includes(en ? 'Review relay' : '接力待核对'))
    assert.ok(relays.includes(en ? 'Stage 2/5 · Relay 3/24' : '阶段 2/5 · 接力 3/24'))
    assert.ok(!/private|9\/12|4\/12/.test(status + alerts + relays))
    assert.ok(!/3\/12/.test(relays))
  })
}

test('a stalled window is not labeled as running in either language', () => {
  for (const language of ['zh-CN', 'en'] as const) {
    const { status, alerts } = mobilePages({ ...snapshot, settings: { ...snapshot.settings, language } },
      [card('demo', { health: 'stalled' })], false)
    assert.ok(status.includes(language === 'en' ? 'Possible stall 1' : '疑似停滞 1'))
    assert.ok(!/运行中|Running ·/.test(status + alerts))
  }
})

test('watermarks use each configured warning line, round down and expose overage without hiding absolute counts', () => {
  const snap = { ...snapshot, settings: { ...DEFAULT_SETTINGS, enabled: false, warningRounds: 50, warningTokensK: 120 } }
  const { status, alerts } = mobilePages(snap, [
    card('below', { rounds: 39, contextTokens: 95_999 }),
    card('approach', { rounds: 40, contextTokens: 119_999 }),
    card('cross', { rounds: 51, contextTokens: 120_000 }),
    card('missing', { contextTokens: 0 })
  ], false)
  for (const term of ['只读监控', '50 轮 / 120K', '轮次 80% · 峰值 99%', '轮次 102% · 峰值 100%',
    '轮次 60% · 峰值 —', '助手 40 · 用户 2 · 峰值 119,999']) assert.ok(status.includes(term), term)
  assert.ok(!alerts.includes('below') && !alerts.includes('missing'))
  assert.ok(alerts.includes('接近警戒线') && alerts.includes('已到警戒线'))
})

test('uncertain values cannot look like current pressure or create an all-clear message', () => {
  const { status, alerts } = mobilePages(snapshot, [
    card('earlier', { binding: 'previous', rounds: 80 }),
    card('partial', { incomplete: true, contextTokens: 170_000 }),
    card('unbound', { roundStatus: 'unknown', binding: 'unknown' })
  ], false)
  assert.ok(!status.includes('%') && !status.includes('速览'))
  assert.ok(status.includes('上次进度') && status.includes('助手 — · 用户 — · 峰值 —'))
  assert.ok(alerts.includes('日志不全') && alerts.includes('3 窗待读数') && !alerts.includes('暂无'))
  const estimate = mobilePages(snapshot, [card('guess', { binding: 'observed', rounds: 60 })], false)
  assert.ok(estimate.status.includes('估算') && estimate.alerts.includes('估算'))
})

test('relay review survives the digest cutoff, reconciles in place and expires at the original time', () => {
  const pending = relay('pending', { outcome: 'needs_review', completedAt: now - 600_000 })
  const recent = [pending, relay('expired', { completedAt: now - 600_001 }),
    relay('newer', { fallback: true, surface: 'terminal' }), relay('limit', { outcome: 'chain_limit' }),
    relay('manual', { outcome: 'manual_stop' }), relay('blocked', { outcome: 'blocked' }),
    relay('done', { outcome: 'done' })]
  const pages = mobilePages({ ...snapshot, recent }, [card('stop', { contextTokens: 250_000 })], false)
  assert.ok(!pages.status.includes('pending') && pages.status.includes('投递待核对 1 条，勿重发'))
  assert.ok(pages.alerts.indexOf('勿续发') < pages.alerts.indexOf('pending'))
  assert.ok(pages.alerts.includes('pending') && !pages.alerts.includes('newer'))
  for (const term of ['近 10 分钟 · 6 条', '链内 3 次', '降级 CLI', '接力已投递', '已达接力上限',
    '等待手动接力', '交接完成', '交接受阻', '投递待核对，勿重发']) assert.ok(pages.relays.includes(term), term)
  assert.ok(!pages.relays.includes('expired') && pages.relays.indexOf('newer') < pages.relays.indexOf('pending'))
  assert.equal(recent[0], pending)
  pending.outcome = 'relayed'
  const fixed = mobilePages({ ...snapshot, recent }, [], false)
  assert.ok(fixed.relays.includes('pending') && !fixed.alerts.includes('pending'))
  for (const body of Object.values(fixed)) assert.ok(!body.includes('投递待核对'))
  assert.ok(!mobilePages({ ...snapshot, recent, updatedAt: now + 1 }, [], false).relays.includes('pending'))
})

test('all phone views keep external links, Markdown payloads, raw errors and private metadata out', () => {
  const text = '![img](https://invalid.test/private)'
  const pages = mobilePages({ ...snapshot, lastError: 'private-error', recent: [
    relay(text, { branch: 'C:\\private\\path', outcome: 'needs_review' }),
    relay('/private/x', { branch: 'feature\n# private', outcome: 'blocked' })
  ] }, [
    card('private\n## heading', { terminalId: 'secret', health: 'interrupted' }),
    card('可读项目' + 'a'.repeat(200) + 'test', { branch: text, health: 'stalled' })
  ], false)
  for (const body of Object.values(pages)) {
    assert.ok(body.includes('扫描不完整'))
    for (const value of ['private', 'secret', '![', 'http', '<', '|', 'aaaa'.repeat(5)]) {
      assert.equal(body.includes(value), false, value)
    }
  }
  assert.ok(pages.status.includes('…test') && pages.alerts.includes('CLI 待绑定'))
})

test('phone reports model risks without leaking launch data or applying strict shortfalls to general work', () => {
  const general = card('ordinary', { userTurns: 1, rounds: 2, roundStatus: 'general',
    runtime: { rule: 'general', model: 'local/sample', effort: 'low', switched: true,
      redline: false, effortChanged: true, effortMismatch: false, modelMismatch: false, elapsedMs: 126000, cachePct: 0 }
  })
  const strict = card('strict', { runtime: { rule: 'strict', model: '/private/task.md', expectedModel: 'private-label',
    switched: true, redline: true, effortMismatch: true, modelMismatch: true, elapsedMs: null, cachePct: null } })
  const pages = mobilePages(snapshot, [general, strict], false)
  for (const page of [pages.status, pages.alerts]) {
    for (const label of ['通用 · local/sample · low', '推理档位已变更', '严格 · 模型未核实', '曾切换模型',
      '曾偏离启动模型', '曾偏离 xhigh']) assert.ok(page.includes(label), label)
    for (const label of ['用户差', '助手差', 'private', '任务目标']) assert.ok(!page.includes(label), label)
  }
  assert.ok(pages.status.includes('累计 2 分 · 缓存 0%'))
  assert.ok(pages.alerts.includes('严格规则告警'))
  const high = mobilePages(snapshot, [{ ...general, rounds: 104, compacted: true }], false)
  for (const label of ['勿续发', '高水位', '已压缩', '100 轮']) assert.ok(!high.status.includes(label), label)
  assert.ok(high.alerts.includes('已到警戒线'))
})

test('a completed brake waiting for handoff stays in focus, a resolved brake leaves it', () => {
  const done = card('closed', { agentState: 'done', warned: true, rounds: 75 })
  const { alerts } = mobilePages(snapshot, [done, { ...done, project: 'pending', health: 'braked' }], false)
  assert.ok(alerts.includes('等待交接') && alerts.includes('pending') && !alerts.includes('closed'))
})

test('incomplete scans override empty messages on every page, including the relay view', () => {
  const complete = mobilePages(snapshot, [], false)
  assert.ok(complete.alerts.includes('暂无需要关注') && complete.relays.includes('暂无接力记录'))
  for (const body of Object.values(mobilePages(snapshot, [], true))) {
    assert.ok(body.startsWith('**扫描不完整') && !body.includes('暂无'))
  }
})
