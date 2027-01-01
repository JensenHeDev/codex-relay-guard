// Named scenarios for `orca plugin check` and `orca plugin shot --scenario <name>`.
// Uses synthetic, anonymized data only.
import { defineCheck } from 'orca/testing'
import { closingLabel } from './closing'
import { DEFAULT_SETTINGS, type ComplianceSample, type GuardSnapshot } from './protocol'

const NOW = Date.now()
const samples = (passed: number, ...reasons: ComplianceSample['reason'][]): ComplianceSample[] =>
  [...Array<null>(passed).fill(null), ...reasons].map((reason, i) => ({ reason, startedAt: NOW - (i + 1) * 60_000 }))

const emptySnapshot: GuardSnapshot = {
  settings: { ...DEFAULT_SETTINGS },
  active: [],
  finished: [],
  recent: [],
  logs: [],
  workspaces: [
    { id: 'ws-demo-1', label: 'demo-service (main)', project: 'demo-service', branch: 'main' },
    { id: 'ws-demo-2', label: 'demo-web (feat/ui)', project: 'demo-web', branch: 'feat/ui' }
  ],
  summary: { activeCount: 0, warningCount: 0, alertCount: 0, maxUsagePct: 0 },
  updatedAt: NOW,
  lastError: null
}

const activeSnapshot: GuardSnapshot = {
  settings: { ...DEFAULT_SETTINGS, enabled: true, autoRelay: true },
  finished: [],
  active: [
    {
      key: 'term:t-alert',
      workspaceId: 'ws-demo-1',
      workspacePath: '/workspace/demo-api',
      project: 'demo-api',
      branch: 'feat/auth',
      terminalId: 't-alert',
      sessionId: '00000000-0000-4000-8000-000000000001',
      title: 'Codex',
      agentState: 'working',
      health: 'interrupted',
      healthReason: '检测到 turn_aborted 或异常中断',
      userTurns: 2,
      rounds: 44,
      toolCalls: 42,
      roundStatus: 'in_range',
      contextTokens: 136_000,
      lastEventAt: NOW - 180_000,
      stateStartedAt: NOW - 900_000,
      warned: false,
      warnedAt: null,
      manualBrake: false,
      ignored: false,
      managedByProjectRelay: false,
      hasHandoff: true,
      chainCount: 1,
      compacted: false
    },
    {
      key: 'term:t-stall',
      workspaceId: 'ws-demo-2',
      workspacePath: '/workspace/demo-web',
      project: 'demo-web',
      branch: 'fix/layout',
      terminalId: 't-stall',
      sessionId: '00000000-0000-4000-8000-000000000002',
      title: 'Codex',
      agentState: 'working',
      health: 'stalled',
      healthReason: '已持续 7 分钟无新会话事件',
      userTurns: 2,
      rounds: 31,
      toolCalls: 29,
      roundStatus: 'in_range',
      contextTokens: 98_000,
      lastEventAt: NOW - 420_000,
      stateStartedAt: NOW - 1_200_000,
      warned: false,
      warnedAt: null,
      manualBrake: false,
      ignored: false,
      managedByProjectRelay: false,
      hasHandoff: false,
      chainCount: 0,
      compacted: false
    },
    {
      key: 'term:t-braked',
      workspaceId: 'ws-demo-3',
      workspacePath: '/workspace/demo-cli',
      project: 'demo-cli',
      branch: 'main',
      terminalId: 't-braked',
      sessionId: '00000000-0000-4000-8000-000000000003',
      title: 'Codex',
      agentState: 'working',
      health: 'braked',
      healthReason: '已发送硬刹车，等待当前轮收尾',
      userTurns: 2,
      rounds: 51,
      toolCalls: 49,
      roundStatus: 'in_range',
      contextTokens: 182_000,
      lastEventAt: NOW - 25_000,
      stateStartedAt: NOW - 1_800_000,
      warned: true,
      warnedAt: NOW - 30_000,
      manualBrake: false,
      ignored: false,
      managedByProjectRelay: false,
      hasHandoff: true,
      chainCount: 2,
      compacted: false
    },
    {
      key: 'term:t-normal',
      workspaceId: 'ws-demo-4',
      workspacePath: '/workspace/demo-docs',
      project: 'demo-docs',
      branch: 'docs/v2',
      terminalId: 't-normal',
      sessionId: '00000000-0000-4000-8000-000000000004',
      title: 'Codex',
      agentState: 'working',
      health: 'normal',
      healthReason: null,
      userTurns: 1,
      rounds: 18,
      toolCalls: 16,
      roundStatus: 'below_minimum',
      contextTokens: 54_000,
      lastEventAt: NOW - 12_000,
      stateStartedAt: NOW - 300_000,
      warned: false,
      warnedAt: null,
      manualBrake: false,
      ignored: false,
      managedByProjectRelay: false,
      hasHandoff: false,
      chainCount: 0,
      compacted: false
    }
  ],
  recent: [
    {
      id: 'rel-1',
      project: 'demo-cli',
      workspaceId: 'ws-demo-3',
      branch: 'main',
      rounds: 50,
      contextTokens: 149_000,
      outcome: 'relayed',
      handoffStatus: 'CONTINUE',
      relayedToTerminalId: 't-braked',
      chainCount: 2,
      completedAt: NOW - 1_900_000
    },
    {
      id: 'rel-2',
      project: 'demo-sdk',
      workspaceId: 'ws-demo-5',
      branch: 'release/1.0',
      rounds: 34,
      contextTokens: 112_000,
      outcome: 'done',
      handoffStatus: 'DONE',
      relayedToTerminalId: null,
      chainCount: 1,
      completedAt: NOW - 3_600_000
    }
  ],
  logs: [
    {
      id: 'log-1',
      at: NOW - 30_000,
      level: 'warning',
      project: 'demo-cli',
      message: '触发自动刹车（51 轮 / 182K），等待写出 HANDOFF.md'
    },
    {
      id: 'log-2',
      at: NOW - 180_000,
      level: 'danger',
      project: 'demo-api',
      message: '异常中断：44 轮 / 136K（检测到 turn_aborted 或异常中断）'
    },
    {
      id: 'log-3',
      at: NOW - 1_900_000,
      level: 'success',
      project: 'demo-cli',
      message: '已自动开新窗接力（第 2 次，gpt-6.3-astra / xhigh）'
    }
  ],
  workspaces: [
    { id: 'ws-demo-1', label: 'demo-api (feat/auth)', project: 'demo-api', branch: 'feat/auth' },
    { id: 'ws-demo-2', label: 'demo-web (fix/layout)', project: 'demo-web', branch: 'fix/layout' }
  ],
  summary: { activeCount: 4, warningCount: 3, alertCount: 1, maxUsagePct: 100 },
  updatedAt: NOW,
  lastError: null
}

const pausedSnapshot: GuardSnapshot = {
  settings: { ...DEFAULT_SETTINGS, enabled: false, autoRelay: false },
  finished: [],
  active: [
    {
      key: 'term:t-managed',
      workspaceId: 'ws-demo-6',
      workspacePath: '/workspace/demo-core',
      project: 'demo-core',
      branch: 'main',
      terminalId: 't-managed',
      sessionId: '00000000-0000-4000-8000-000000000006',
      title: 'Codex',
      agentState: 'working',
      health: 'managed',
      healthReason: '检测到 .codex-relay/running，已自动避让',
      userTurns: 2,
      rounds: 22,
      toolCalls: 20,
      roundStatus: 'in_range',
      contextTokens: 78_000,
      lastEventAt: NOW - 20_000,
      stateStartedAt: NOW - 500_000,
      warned: false,
      warnedAt: null,
      manualBrake: false,
      ignored: false,
      managedByProjectRelay: true,
      hasHandoff: true,
      chainCount: 0,
      compacted: false
    },
    {
      key: 'term:t-ignored',
      workspaceId: 'ws-demo-7',
      workspacePath: '/workspace/demo-lab',
      project: 'demo-lab',
      branch: 'exp/bench',
      terminalId: 't-ignored',
      sessionId: '00000000-0000-4000-8000-000000000007',
      title: 'Codex',
      agentState: 'waiting',
      health: 'ignored',
      healthReason: '已手动忽略，暂停自动刹车与接力',
      userTurns: 2,
      rounds: 12,
      toolCalls: 10,
      roundStatus: 'below_minimum',
      contextTokens: 32_000,
      lastEventAt: NOW - 60_000,
      stateStartedAt: NOW - 400_000,
      warned: false,
      warnedAt: null,
      manualBrake: false,
      ignored: true,
      managedByProjectRelay: false,
      hasHandoff: false,
      chainCount: 0,
      compacted: false
    }
  ],
  recent: [],
  logs: [
    {
      id: 'log-p1',
      at: NOW - 10_000,
      level: 'info',
      project: null,
      message: '更新设置 enabled = false'
    }
  ],
  workspaces: [
    { id: 'ws-demo-6', label: 'demo-core (main)', project: 'demo-core', branch: 'main' }
  ],
  summary: { activeCount: 1, warningCount: 0, alertCount: 0, maxUsagePct: 52 },
  updatedAt: NOW,
  lastError: null
}

// Long and repeated names, both surfaces, and a common suffix on two different terminals.
export function manyWindows(count: number): GuardSnapshot {
  const active = Array.from({ length: count }, (_, index): GuardSnapshot['active'][number] => {
    const n = index + 1
    const id = String(n).padStart(6, '0')
    const sessionId = 'thread-' + id
    const terminalId = n % 2 ? null : n === 14 ? 'aux-000002' : 'term-' + id
    const strict = n % 3 !== 0
    const project = n % 4 === 0 ? 'demo-narrow-sidebar-project-with-a-long-name' : 'demo-api'
    const item: GuardSnapshot['active'][number] = {
      ...activeSnapshot.active[3], key: terminalId ? 'term:' + terminalId : 'sess:' + sessionId,
      workspaceId: 'ws-' + n, workspacePath: '/workspace/demo-' + n, project, branch: 'topic/' + id,
      sessionId, terminalId, rolloutId: sessionId, binding: 'host', userTurns: 2,
      rounds: 15 + n % 14, roundStatus: strict ? 'in_range' : 'general', contextTokens: 31_000 + n * 1000,
      runtime: { rule: strict ? 'strict' : 'general', model: strict ? 'gpt-6.3-astra' : 'local/sample',
        effort: strict ? 'xhigh' : 'medium', elapsedMs: n * 60_000, cachePct: 76 + n % 20,
        switched: n === 7, modelMismatch: false, effortMismatch: n === 7, redline: n === 7 }
    }
    if (n === 3) item.agentState = 'blocked'
    if (n === 4) Object.assign(item, { health: 'ignored', ignored: true })
    if (n === 5) item.health = 'stalled'
    if (n === 6) item.agentState = 'waiting'
    if (n === 8) Object.assign(item, { sessionId: null, binding: 'observed', brakeUnavailable: true,
      canBind: true, rounds: 75, healthReason: '缺少当前线程绑定' })
    if (n === 9) item.missingTools = 2
    if (n === 10) Object.assign(item, { warned: true, health: 'braked', rounds: 75 })
    if (n === 11) Object.assign(item, { health: 'interrupted', healthReason: '检测到异常中断' })
    if (n === 12) item.contextTokens = 250_000
    if (n === 13) Object.assign(item, { userTurns: 1, roundStatus: 'below_minimum' })
    if (n === 15) {
      item.binding = 'unknown'
      item.roundStatus = 'unknown'
      delete item.runtime
    }
    if (n === 16) item.rounds = 100
    return item
  })
  return { ...emptySnapshot, active, mobile: 'ready',
    summary: { activeCount: count, warningCount: 3, alertCount: 5, maxUsagePct: 100 } }
}

export function sixWindows(mixed = false, language: GuardSnapshot['settings']['language'] = 'zh-CN'): GuardSnapshot {
  const snap = manyWindows(6)
  const active = snap.active.map((item, i): typeof item => ({
    ...item, agentState: 'working', health: 'normal', healthReason: null, ignored: false,
    rounds: i + 1, userTurns: 1, userRoles: 1, roundStatus: 'below_minimum', toolCalls: i + 1,
    contextTokens: 4100 + 3000 * i, runtime: { ...snap.active[0].runtime! }
  }))
  if (mixed) {
    Object.assign(active[0], { rounds: 85, contextTokens: 227000, roundStatus: 'in_range', userRoles: 2 })
    Object.assign(active[1], { health: 'interrupted', missingTools: 1 })
    Object.assign(active[2], { health: 'stalled' })
    Object.assign(active[3], { health: 'braked', warned: true, closing: { phase: 'host', since: NOW - 60000 },
      healthReason: language === 'en' ? 'Reply and handoff ready. Waiting for host' : '回复和交接已就绪，等待宿主结束' })
    Object.assign(active[4], { contextTokens: 250000 })
  }
  return { ...snap, settings: { ...DEFAULT_SETTINGS, enabled: true, autoRelay: true, language }, active,
    summary: { activeCount: 6, warningCount: mixed ? 3 : 0, alertCount: mixed ? 2 : 0, maxUsagePct: mixed ? 100 : 12 } }
}

// Shared by the screenshot baseline and the bilingual density/interaction tests.
export function dashboard(language: GuardSnapshot['settings']['language'] = 'zh-CN', count = 2): GuardSnapshot {
  const snap = sixWindows(false, language)
  return {
    ...snap,
    metrics: { cachePct: 96, tokensPerSecond: 38.7, passed: 9, total: 10,
      failures: { fewUsers: 1 }, samples: samples(9, 'fewUsers') },
    recent: Array.from({ length: count }, (_, i) => ({
      ...activeSnapshot.recent[i % 2], project: 'relay-' + (i + 1), id: 'record-' + i,
      completedAt: NOW - (i + 1) * 60000
    }))
  }
}

// Distinct time lengths and a single excluded error exercise the sidebar's two breakdowns.
export function sidebarDetails(language: GuardSnapshot['settings']['language']): GuardSnapshot {
  const snap = directCards(language)
  snap.recent[0] = { ...snap.recent[0], project: 'release-automation-with-a-long-name', outcome: 'done',
    completedAt: NOW - 60_000, chainCount: 0 }
  snap.recent[1] = { ...snap.recent[1], outcome: 'blocked', completedAt: NOW - 52 * 60_000, chainCount: 12, relayLimit: 24 }
  snap.metrics = { cachePct: 93, tokensPerSecond: 31, passed: 19, total: 20,
    failures: { error: 1 }, samples: samples(19, 'error') }
  return snap
}

export function chainCard(): GuardSnapshot['active'][number] {
  return { ...activeSnapshot.active[3], key: 'sess:demo', terminalId: null, userTurns: 3, brakeTurns: 1,
    userRoles: 2, instructionRoles: 0, programTools: 8, binding: 'host', roundStatus: 'in_range', canAuthorize: true }
}

export function relayWindows(language: GuardSnapshot['settings']['language'] = 'zh-CN') {
  const snap = dashboard(language)
  const [first, regular, near, last, full, plan] = snap.active
  for (const [i, item] of snap.active.entries()) {
    item.binding = i ? 'launch' : 'host'
    item.relayOrigin = i ? 'verified' : 'first'
    item.chainCount = [0, 3, 20, 23, 24, 5][i]
    item.project = ['alpha', 'beta', 'catalog', 'delta', 'export', 'flux'][i]
  }
  regular.branch = 'feature/export-large-collections-2026'
  near.project = 'catalog-with-a-very-long-project-name'
  last.project = language === 'en' ? 'delta' : '多窗口数据导入和导出工具测试项目'
  last.terminalId = 'other-000002'
  full.branch = 'release'
  first.branch = 'main'
  plan.chain = { id: 'plan', step: 3, total: 8, count: 5, max: 24, until: NOW + 3600000 }
  snap.recent = snap.recent.map((r, i) => ({ ...r, relayLimit: i ? 12 : 24 }))
  return snap
}

export function relayIssues(language: GuardSnapshot['settings']['language'] = 'zh-CN') {
  const snap = relayWindows(language)
  const [closing, paused, pending, over] = snap.active
  const reason = closingLabel('responding', NOW, NOW, language)
  Object.assign(closing, { health: 'braked', warned: true, rounds: 75, roundStatus: 'in_range',
    userRoles: 2, brakeUnavailable: true, healthReason: reason, brakeReason: reason,
    closing: { phase: 'responding', since: NOW } })
  paused.chain = { id: 'paused', step: 2, total: 8, count: 3, max: 24, until: NOW,
    issue: language === 'en' ? 'Check the original window.' : '请核对原窗口' }
  pending.relayOrigin = 'pending'
  pending.binding = 'observed'
  pending.brakeUnavailable = true
  over.chainCount = 25
  snap.active = [closing, paused, pending, over]
  snap.summary = { activeCount: 4, warningCount: 2, alertCount: 1, maxUsagePct: 100 }
  return snap
}

function relayHistory(language: GuardSnapshot['settings']['language']) {
  const snap = dashboard(language, 30)
  snap.recent[0] = { ...snap.recent[0], stage: 3, stageTotal: 8, chainCount: 5, relayLimit: 24, surface: 'chat' }
  snap.recent[1] = { ...snap.recent[1], chainCount: 21, relayLimit: 24, outcome: 'needs_review' }
  snap.recent[2] = { ...snap.recent[2], chainCount: 12, relayLimit: 12, outcome: 'chain_limit' }
  return snap
}

function closingCard(language: GuardSnapshot['settings']['language']) {
  const snap = relayIssues(language)
  snap.active = snap.active.slice(0, 1)
  snap.summary = { activeCount: 1, warningCount: 1, alertCount: 0, maxUsagePct: 100 }
  return snap
}

export function directCards(language: GuardSnapshot['settings']['language']) {
  const snap = relayWindows(language)
  const [first, regular, , , , plan] = snap.active
  first.directTicket = 'sample'
  first.canAuthorize = true
  first.terminalId = null
  regular.chain = { direct: true, id: 'direct', count: 3, max: 24, step: 1, total: 1, until: NOW + 3600000 }
  regular.branch = 'feature/export'
  snap.active = [first, regular, plan]
  return snap
}

export function lockCard(language: 'zh-CN' | 'en', near = false): GuardSnapshot {
  const card = { ...chainCard(), canAuthorize: false, canReviewLock: !near, lockNearLimit: near,
    userTurns: 1, userRoles: 2, instructionRoles: 1, brakeTurns: 0, rounds: near ? 60 : 18,
    chainCount: 0, brakeUnavailable: true, contextTokens: 24000,
    chain: { id: 'paused', direct: true as const, step: 1, total: 1, count: 0, max: 24, until: NOW + 600000,
      issue: '输入、任务或线程发生变化，请核对范围' } }
  return { ...emptySnapshot, settings: { ...DEFAULT_SETTINGS, language, enabled: true, autoRelay: true },
    active: [card], summary: { ...emptySnapshot.summary, activeCount: 1, maxUsagePct: near ? 80 : 24 } }
}

export function standby(language: 'zh-CN' | 'en', attention = false): GuardSnapshot {
  const snap = dashboard(language, 30)
  const ended = { ...snap.active[0], agentState: 'done' as const, stateStartedAt: NOW - 240000,
    health: 'normal' as const, roundStatus: 'in_range' as const, terminalId: null, sessionId: 'closed',
    userTurns: 2, userRoles: 2, rounds: 32, toolCalls: 20, programTools: 20, chainCount: 0,
    binding: 'host' as const, relayOrigin: 'first' as const, canAuthorize: true, priorAbnormal: true }
  snap.active = []
  snap.finished = [ended, { ...ended, key: 'offline', sessionId: 'offline', canAuthorize: false,
    roundStatus: 'below_minimum', rounds: 6, followUp: true, detached: true }]
  snap.summary = { activeCount: 0, warningCount: 0, alertCount: 0, maxUsagePct: 0 }
  snap.updatedAt = NOW
  snap.reviews = attention ? [{ id: 'old', project: 'demo', at: NOW - 86400000, suffix: 'archived',
    reason: language === 'en' ? 'Plan paused' : '连续任务暂停' }] : []
  return snap
}

export default defineCheck({
  lock_review: { theme: 'dark', persisted: { plugin: { fullCards: true } },
    requests: { 'guard.snapshot': () => lockCard('zh-CN') } },
  lock_review_en: { theme: 'light', persisted: { plugin: { fullCards: true } },
    requests: { 'guard.snapshot': () => lockCard('en') } },
  lock_near_limit: { requests: { 'guard.snapshot': () => lockCard('zh-CN', true) } },
  lock_near_limit_en: { requests: { 'guard.snapshot': () => lockCard('en', true) } },
  standby: { requests: { 'guard.snapshot': () => standby('zh-CN') } },
  standby_en: { theme: 'light', requests: { 'guard.snapshot': () => standby('en') } },
  archived_review: { theme: 'dark', requests: { 'guard.snapshot': () => standby('zh-CN', true) } },
  archived_review_en: { requests: { 'guard.snapshot': () => standby('en', true) } },
  startup_direct: { persisted: { plugin: { showNewTask: true } }, requests: { 'guard.snapshot': () => standby('zh-CN') } },
  startup_direct_en: { persisted: { plugin: { showNewTask: true } }, requests: { 'guard.snapshot': () => standby('en') } },
  direct: { persisted: { plugin: { fullCards: true } }, requests: { 'guard.snapshot': () => directCards('zh-CN') } },
  direct_en: { persisted: { plugin: { fullCards: true } }, requests: { 'guard.snapshot': () => directCards('en') } },
  relay_windows: { requests: { 'guard.snapshot': () => relayWindows() } },
  relay_windows_en: { requests: { 'guard.snapshot': () => relayWindows('en') } },
  relay_issues: { requests: { 'guard.snapshot': () => relayIssues() } },
  relay_issues_en: { requests: { 'guard.snapshot': () => relayIssues('en') } },
  closing_card: { persisted: { plugin: { fullCards: true } }, requests: { 'guard.snapshot': () => closingCard('zh-CN') } },
  closing_card_en: { persisted: { plugin: { fullCards: true } }, requests: { 'guard.snapshot': () => closingCard('en') } },
  dashboard: { requests: { 'guard.snapshot': () => dashboard() } },
  dashboard_en: { requests: { 'guard.snapshot': () => dashboard('en') } },
  relay_history: { persisted: { plugin: { recentOpen: true } },
    requests: { 'guard.snapshot': () => relayHistory('zh-CN') } },
  relay_history_en: { persisted: { plugin: { recentOpen: true } },
    requests: { 'guard.snapshot': () => relayHistory('en') } },
  history_full: { persisted: { plugin: { recentOpen: true } },
    requests: { 'guard.snapshot': () => dashboard('en', 30) } },
  settings_open: { persisted: { plugin: { settingsOpen: true } },
    requests: { 'guard.snapshot': () => dashboard() } },
  settings_open_en: { persisted: { plugin: { settingsOpen: true } },
    requests: { 'guard.snapshot': () => dashboard('en') } },
  windows_6_start: { theme: 'light', requests: { 'guard.snapshot': () => sixWindows() } },
  windows_6_mixed: { theme: 'dark', requests: { 'guard.snapshot': () => sixWindows(true) } },
  windows_6_start_en: { theme: 'dark', requests: { 'guard.snapshot': () => sixWindows(false, 'en') } },
  windows_6_mixed_en: { theme: 'light', requests: { 'guard.snapshot': () => sixWindows(true, 'en') } },
  windows_5: { theme: 'light', requests: { 'guard.snapshot': () => manyWindows(5) } },
  windows_80: { theme: 'dark', requests: { 'guard.snapshot': () => manyWindows(80) } },
  continuous_chat: { theme: 'light', requests: { 'guard.snapshot': (): GuardSnapshot => ({
    ...emptySnapshot, active: [chainCard()], summary: { activeCount: 1, warningCount: 0, alertCount: 0, maxUsagePct: 36 }
  }) } },
  continuous_narrow: { theme: 'dark', requests: { 'guard.snapshot': (): GuardSnapshot => ({
    ...emptySnapshot, active: [undefined, '本窗未核实成功的检查结果，请人工复核'].map((issue, i) => ({
      ...chainCard(), key: 'sess:chain-' + i, project: 'demo-parser-' + i,
      sessionId: '00000000-0000-4000-8000-00000000000' + i, canAuthorize: false,
      chainCount: 17, relayOrigin: 'verified', binding: 'launch',
      chain: { id: 'chain-' + i, step: 16, total: 24, count: 17, max: 48, until: NOW + 3600000, ...(issue ? { issue } : {}) }
    })), summary: { activeCount: 2, warningCount: 1, alertCount: 0, maxUsagePct: 36 }
  }) } },

  windows_16: { theme: 'light', requests: { 'guard.snapshot': () => manyWindows(16) } },
  windows_32_narrow: { theme: 'dark', requests: { 'guard.snapshot': () => manyWindows(32) } },
  runtime_rules: {
    requests: {
      'guard.snapshot': (): GuardSnapshot => ({
        ...emptySnapshot, mobile: 'ready',
        metrics: { passed: 17, total: 20, cachePct: 86, tokensPerSecond: 51.2,
          failures: { modelSwitch: 1, modelMismatch: 1, effortMismatch: 1 },
          samples: samples(17, 'modelSwitch', 'modelMismatch', 'effortMismatch') },
        active: [
          { ...activeSnapshot.active[3], key: 'sess:strict', project: 'demo-service', terminalId: null,
            userTurns: 2, rounds: 41, roundStatus: 'in_range', binding: 'launch', contextTokens: 97_000,
            runtime: { rule: 'strict', model: 'local/other', effort: 'high', expectedModel: 'gpt-6.3-astra',
              expectedEffort: 'xhigh', switched: true, modelMismatch: true, effortMismatch: true,
              redline: true, elapsedMs: 746000, cachePct: 93 } },
          { ...activeSnapshot.active[3], key: 'term:general', project: 'demo-web', rounds: 7,
            userTurns: 1, roundStatus: 'general', contextTokens: 36_000, binding: 'host',
            runtime: { rule: 'general', model: 'local/sample', effort: 'medium', switched: false,
              modelMismatch: false, effortMismatch: false, redline: false, elapsedMs: 81000, cachePct: 58 } }
        ],
        summary: { activeCount: 2, warningCount: 0, alertCount: 1, maxUsagePct: 64 }
      })
    }
  },
  cli_attention: {
    requests: {
      'guard.snapshot': (): GuardSnapshot => ({
        ...emptySnapshot,
        settings: { ...DEFAULT_SETTINGS, warningTokensK: 180 },
        active: [83, 54].map((rounds, i) => ({
          ...activeSnapshot.active[3], key: 'term:sample' + i, terminalId: 'terminal-00000' + i, sessionId: null,
          binding: 'observed', userTurns: 2, roundStatus: 'in_range', rounds, contextTokens: i ? 155_000 : 188_000,
          brakeUnavailable: true, canBind: true, healthReason: 'CLI 进度估算 · 缺少当前线程绑定，仅监控'
        })),
        summary: { activeCount: 2, warningCount: 1, alertCount: 1, maxUsagePct: 100 }
      })
    }
  },
  follow_ups: {
    requests: {
      'guard.snapshot': (): GuardSnapshot => ({
        ...emptySnapshot,
        finished: [
          { ...activeSnapshot.active[3], agentState: 'done', title: '继续核对回归测试', followUp: true },
          { ...activeSnapshot.active[3], key: 'sess:chat', terminalId: null, agentState: 'done',
            title: '完成发布检查', followUp: true, userTurns: 2, rounds: 8 },
          { ...activeSnapshot.active[3], key: 'sess:record', terminalId: null, agentState: 'done',
            userTurns: 2, roundStatus: 'in_range', priorAbnormal: true }
        ]
      })
    }
  },
  window_review: {
    requests: {
      'guard.snapshot': (): GuardSnapshot => ({
        ...activeSnapshot,
        active: [
          { ...activeSnapshot.active[3], project: 'demo-long-project-name-for-narrow-sidebars', binding: 'observed',
            brakeUnavailable: true, sessionId: null },
          { ...activeSnapshot.active[2], rounds: 86, contextTokens: 228_000, defense: 'sent', brakeTurns: 1,
            healthReason: '终极刹车已发送一次，等待自然收尾，不再重发' },
          { ...activeSnapshot.active[1], terminalId: null, binding: 'unknown', roundStatus: 'unknown',
            health: 'normal', healthReason: '会话或日志无法唯一匹配，仅监控', brakeUnavailable: true }
        ],
        finished: [{ ...activeSnapshot.active[0], agentState: 'done', health: 'normal', healthReason: null,
          missingTools: 1, userTurns: 1, rounds: 13, roundStatus: 'below_minimum' }],
        summary: { activeCount: 3, warningCount: 2, alertCount: 0, maxUsagePct: 100 }
      })
    }
  },
  local_overview: {
    requests: {
      'guard.snapshot': (): GuardSnapshot => ({
        ...emptySnapshot,
        settings: { ...DEFAULT_SETTINGS, warningTokensK: 180 },
        metrics: { cachePct: 87, tokensPerSecond: 42.6, passed: 47, total: 50, failures: { fewUsers: 3 },
          samples: samples(19, 'fewUsers') },
        active: [
          { ...activeSnapshot.active[3], key: 'sess:sample', terminalId: null, project: 'demo-service',
            rounds: 3, toolCalls: 2, contextTokens: 12_000, lastEventAt: NOW, branch: 'main' },
          { ...activeSnapshot.active[1], showActivityTime: true, rounds: 63, contextTokens: 158_000 }
        ],
        summary: { activeCount: 2, warningCount: 2, alertCount: 0, maxUsagePct: 88 }
      })
    }
  },
  sidebar_details: { theme: 'dark', persisted: { plugin: { complianceOpen: true } },
    requests: { 'guard.snapshot': () => sidebarDetails('zh-CN') } },
  sidebar_details_en: { theme: 'light', persisted: { plugin: { complianceOpen: true } },
    requests: { 'guard.snapshot': () => sidebarDetails('en') } },
  compliance_details: {
    persisted: { plugin: { complianceOpen: true } },
    requests: {
      'guard.snapshot': (): GuardSnapshot => ({
        ...emptySnapshot,
        metrics: {
          cachePct: 91, tokensPerSecond: 32.8, passed: 24, total: 50,
          failures: { fewUsers: 15, error: 6, priorAbnormal: 3, interrupted: 1, fewRounds: 1 },
          samples: samples(13, 'fewBoth', 'fewBoth', 'fewUsers', 'fewRounds', 'error', 'interrupted', 'priorAbnormal')
        }
      })
    }
  },
  compliance_calibrated: {
    persisted: { plugin: { complianceOpen: true, complianceSince: NOW - 150_000 } },
    requests: {
      'guard.snapshot': (): GuardSnapshot => ({
        ...emptySnapshot,
        metrics: { cachePct: 96, tokensPerSecond: 38.7, passed: 1, total: 4,
          failures: { interrupted: 1, error: 1, fewUsers: 1 },
          samples: [...samples(0, 'error', 'interrupted', 'fewUsers'), { startedAt: null, reason: null }] }
      })
    }
  },
  chat_starting: {
    requests: {
      'guard.snapshot': (): GuardSnapshot => ({
        ...emptySnapshot,
        active: [{ ...activeSnapshot.active[3], terminalId: null, key: 'sess:first', health: 'normal',
          healthReason: '会话或日志无法唯一匹配，仅监控', project: 'demo-service', branch: 'main',
          rounds: 0, contextTokens: 0, toolCalls: 0, userTurns: 0, roundStatus: 'unknown', brakeUnavailable: true,
          stateStartedAt: NOW - 130 * 60_000, lastEventAt: NOW - 130 * 60_000, showActivityTime: false }],
        summary: { activeCount: 1, warningCount: 0, alertCount: 0, maxUsagePct: 0 }
      })
    }
  },
  worker_idle: {
    results: {
      'workspace.list': { workspaces: [], truncated: false },
      'statusBar.update': { ok: true }
    }
  },
  empty: {
    requests: {
      'guard.snapshot': () => emptySnapshot
    }
  },
  interrupted_done: {
    requests: {
      'guard.snapshot': (): GuardSnapshot => ({
        ...emptySnapshot,
        active: [{ ...activeSnapshot.active[0], agentState: 'done', stateStartedAt: NOW - 180_000 }],
        summary: { activeCount: 1, warningCount: 0, alertCount: 1, maxUsagePct: 91 }
      })
    }
  },
  pirten_thresholds: {
    requests: {
      'guard.snapshot': (): GuardSnapshot => ({
        ...emptySnapshot,
        active: [{ ...activeSnapshot.active[3], hasHandoff: true }],
        finished: [{
          ...activeSnapshot.active[3], key: 'term:t-done', terminalId: 't-done',
          project: 'demo-api', branch: 'main', agentState: 'done', userTurns: 2,
          rounds: 14, toolCalls: 11, contextTokens: 38_000, stateStartedAt: NOW - 12_000
        }],
        summary: { activeCount: 1, warningCount: 1, alertCount: 0, maxUsagePct: 36 }
      })
    }
  },
  active_mixed: {
    persisted: {
      plugin: { recentOpen: true, logsOpen: true }
    },
    requests: {
      'guard.snapshot': () => activeSnapshot
    }
  },
  mobile_chat: {
    persisted: { plugin: { recentOpen: true } },
    requests: {
      'guard.snapshot': (): GuardSnapshot => ({
        ...activeSnapshot, mobile: 'ready',
        active: [{ ...activeSnapshot.active[3], terminalId: null, binding: 'launch' }],
        recent: [{ ...activeSnapshot.recent[0], surface: 'chat' },
          { ...activeSnapshot.recent[0], id: 'fallback', surface: 'terminal', fallback: true }]
      })
    }
  },
  mobile_partial: {
    requests: {
      'guard.snapshot': (): GuardSnapshot => ({ ...emptySnapshot, mobile: 'partial' })
    }
  },
  unconfirmed_relay: {
    persisted: { plugin: { recentOpen: true, logsOpen: true } },
    requests: {
      'guard.snapshot': (): GuardSnapshot => ({
        ...emptySnapshot,
        recent: [{ ...activeSnapshot.recent[0], outcome: 'needs_review' }],
        logs: [{
          id: 'log-review', at: NOW, level: 'warning', project: 'demo-cli',
          message: '检测到新终端，任务投递未确认。请核对已创建的窗口，勿重复启动'
        }]
      })
    }
  },
  cli_background_notice: {
    persisted: { plugin: { showNewTask: true } },
    requests: {
      'guard.snapshot': (): GuardSnapshot => ({
        ...emptySnapshot, settings: { ...DEFAULT_SETTINGS, launchSurface: 'terminal' }
      })
    }
  },
  general_new_task: {
    persisted: { plugin: { showNewTask: true } },
    requests: {
      'guard.snapshot': (): GuardSnapshot => ({
        ...emptySnapshot, settings: { ...DEFAULT_SETTINGS, defaultModel: 'lab/general', defaultEffort: 'auto' }
      })
    }
  },
  paused_and_new_task: {
    persisted: {
      plugin: { recentOpen: false, logsOpen: false, showNewTask: true }
    },
    requests: {
      'guard.snapshot': () => pausedSnapshot
    }
  }
})
