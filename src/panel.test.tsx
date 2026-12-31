// Native components panel tests using orca/testing mount + mockHost.
import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panelModule from './panel'
import { DEFAULT_SETTINGS, type ComplianceSample, type LocalMetrics, type GuardSnapshot } from './protocol'

const NOW = 1_770_000_000_000

let view: TestPanel | undefined
afterEach(async () => {
  if (view) {
    await view.unmount()
    view = undefined
  }
})

function makeSnapshot(overrides: Partial<GuardSnapshot> = {}): GuardSnapshot {
  return {
    settings: { ...DEFAULT_SETTINGS },
    active: [],
    finished: [],
    recent: [],
    logs: [],
    workspaces: [
      { id: 'ws-1', label: 'demo-app (main)', project: 'demo-app', branch: 'main' }
    ],
    summary: { activeCount: 0, warningCount: 0, alertCount: 0, maxUsagePct: 0 },
    updatedAt: NOW,
    lastError: null,
    ...overrides
  }
}

test('renders empty state and launches a new relay-norm Codex task', async () => {
  let launchedPrompt = ''
  const empty = makeSnapshot()
  const host = mockHost({
    requests: {
      'guard.snapshot': () => empty,
      'guard.launchTask': ({ taskPrompt }: { workspaceId: string; taskPrompt: string }) => {
        launchedPrompt = taskPrompt
        return {
          ok: true, terminalCreated: true, promptDelivered: true, terminalId: 't-new',
          message: '已快捷启动带接力规范的 Codex 任务', snapshot: empty
        }
      }
    }
  })

  view = await mount(panelModule, { host })
  assert.ok(view.find({ label: '暂无活跃 Codex 窗口' }))

  await view.press({ text: '新建接力任务' })
  await view.type({ label: '任务目标' }, 'Implement schema migration')
  await view.press({ text: '启动 Codex' })

  assert.equal(launchedPrompt, 'Implement schema migration')
  assert.ok(view.find({ text: '已快捷启动带接力规范的 Codex 任务' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('fresh snapshots clear a failed hot reload request and preserve actual monitor failures', async () => {
  const error = 'guard.snapshot answered with a non-JSON value'
  const host = mockHost({ requests: {
    'guard.snapshot': () => { throw new Error(error) },
    'guard.refresh': () => makeSnapshot()
  } })
  view = await mount(panelModule, { host })
  assert.ok(JSON.stringify(view.tree()).includes(error))
  await view.post('guard.updated', makeSnapshot({ lastError: '本地日志暂不可用' }))
  assert.ok(view.find({ text: '本地日志暂不可用' }))
  assert.equal(JSON.stringify(view.tree()).includes(error), false)
  await view.post('guard.updated', makeSnapshot())
  assert.equal(JSON.stringify(view.tree()).includes('监控提示'), false)
})

test('successful push does not hide an unrelated action error', async () => {
  const host = mockHost({ requests: {
    'guard.snapshot': () => makeSnapshot(),
    'guard.setSetting': () => { throw new Error('设置保存失败') }
  } })
  view = await mount(panelModule, { host })
  await view.toggle({ label: '自动守护' })
  assert.ok(JSON.stringify(view.tree()).includes('设置保存失败'))
  await view.post('guard.updated', makeSnapshot())
  assert.ok(JSON.stringify(view.tree()).includes('设置保存失败'))
})

test('exposes the phone report location, launch mode and sync errors in the panel', async () => {
  const snapshot = makeSnapshot({ mobile: 'ready' })
  const changes: unknown[] = []
  view = await mount(panelModule, { host: mockHost({ requests: {
    'guard.snapshot': () => snapshot,
    'guard.setSetting': input => { changes.push(input); return snapshot }
  } }) })
  assert.ok(view.find({ text: '手机可对话' }))
  await view.toggle({ label: '优先原生 Chat' })
  await view.toggle({ label: '手机端窗口摘要' })
  assert.deepEqual(changes, [{ key: 'launchSurface', value: 'terminal' }, { key: 'mobileReport', value: false }])
  assert.ok(view.find({ text: '手机摘要 · Codex Relay Guard / Status.md' }))
  assert.ok(view.find({ text: '提醒 Alerts.md · 接力 Relays.md' }))
  await view.post('guard.updated', makeSnapshot({ mobile: 'partial' }))
  assert.ok(view.find({ text: 'Status.md 可用，请检查提醒或接力文件' }))
  assert.equal(view.find({ text: '提醒 Alerts.md · 接力 Relays.md' }), null)
  await view.post('guard.updated', makeSnapshot({ mobile: 'error',
    settings: { ...DEFAULT_SETTINGS, launchSurface: 'terminal' } }))
  assert.ok(view.find({ text: '新窗口用 CLI' }))
  assert.ok(view.find({ text: '手机摘要更新失败，请核对目录和文件' }))
  assert.equal(view.find({ text: '手机摘要 · Codex Relay Guard / Status.md' }), null)
  assert.deepEqual(view.errors, [])
})

test('guard.updated replaces the pending Chat badge in the open recent list', async () => {
  const pending = makeSnapshot({ recent: [{
    id: 'chat-relay', project: 'demo-app', workspaceId: 'ws-1', branch: 'main', rounds: 51,
    contextTokens: 150_000, outcome: 'needs_review', handoffStatus: 'CONTINUE', surface: 'chat',
    relayedToTerminalId: null, chainCount: 1, completedAt: NOW
  }] })
  const host = mockHost({ requests: { 'guard.snapshot': () => pending } })
  view = await mount(panelModule, { host, persisted: { plugin: { recentOpen: true } } })
  assert.ok(view.find({ text: '待核对' }))
  await view.post('guard.updated', makeSnapshot({ updatedAt: NOW + 5000,
    recent: [{ ...pending.recent[0], outcome: 'relayed' }] }))
  assert.equal(view.find({ text: '待核对' }), null)
  assert.ok(view.find({ text: '已接力' }))
  assert.deepEqual(view.errors, [])
})

test('an unconfirmed launch closes the form and shows the warning and review badge', async () => {
  let launches = 0
  const snapshot = makeSnapshot({
    recent: [{
      id: 'r1', project: 'demo-app', workspaceId: 'ws-1', branch: 'main', rounds: 51,
      contextTokens: 150_000, outcome: 'needs_review', handoffStatus: 'CONTINUE',
      relayedToTerminalId: 't-new', chainCount: 1, completedAt: NOW
    }]
  })
  const message = '检测到新终端，任务投递未确认。请核对已创建的窗口，勿重复启动'
  const host = mockHost({ requests: {
    'guard.snapshot': () => snapshot,
    'guard.launchTask': () => {
      launches++
      return { ok: false, terminalCreated: true, promptDelivered: false, terminalId: 't-new', message, snapshot }
    }
  } })
  view = await mount(panelModule, { host, persisted: { plugin: { recentOpen: true } } })
  await view.press({ text: '新建接力任务' })
  await view.type({ label: '任务目标' }, 'demo task')
  await view.press({ text: '启动 Codex' })
  await view.post('guard.updated', snapshot)
  assert.ok(view.find({ text: message }))
  assert.ok(view.find({ text: '待核对' }))
  assert.equal(view.find({ text: '启动 Codex' }), null)
  assert.equal(view.find({ text: '监控提示' }), null)
  assert.equal(launches, 1)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('Pirten notices follow either shortfall, a recent completion, recovery and the hard cap', async () => {
  const item: GuardSnapshot['active'][number] = {
    key: 'term:sample', workspaceId: 'ws-1', workspacePath: '/demo', project: 'demo',
    branch: null, terminalId: 'sample', sessionId: 'sample', title: 'Codex',
    agentState: 'working', health: 'normal', healthReason: null,
    userTurns: 1, rounds: 15, toolCalls: 12, roundStatus: 'below_minimum',
    contextTokens: 20_000, lastEventAt: NOW, stateStartedAt: NOW, warned: false,
    warnedAt: null, manualBrake: false, ignored: false, managedByProjectRelay: false,
    hasHandoff: false, chainCount: 0, compacted: false
  }
  const notice = { text: '距合格线还差用户 1 轮' }
  const confirm = { text: '请在原会话核对，勿关闭或撤回。' }
  const host = mockHost({ requests: {
    'guard.snapshot': () => makeSnapshot({ active: [item] }),
    'guard.dismissInterrupted': ({ key, lastEventAt }) => {
      assert.equal(key, item.key)
      assert.equal(lastEventAt, NOW)
      return makeSnapshot()
    }
  } })
  view = await mount(panelModule, { host })
  assert.ok(view.find({ text: '用户 1 轮' }))
  assert.ok(view.find({ text: '助手 15 轮' }))
  assert.ok(view.find(notice))
  assert.equal(view.find(confirm), null)

  await view.post('guard.updated', makeSnapshot({
    finished: [{ ...item, userTurns: 2, rounds: 14, agentState: 'done' }]
  }))
  assert.ok(view.find({ text: '待跟进 · 轮数未达标 (1)' }))
  assert.ok(view.find({ text: '助手 14 轮' }))
  assert.ok(view.find({ text: '距合格线还差助手 1 轮' }))
  assert.ok(view.find(confirm))
  assert.equal(view.find({ label: '暂无活跃 Codex 窗口' }), null)

  await view.post('guard.updated', makeSnapshot({
    active: [{ ...item, userTurns: 2, roundStatus: 'in_range' }]
  }))
  assert.equal(view.find(notice), null)
  await view.post('guard.updated', makeSnapshot({ active: [{ ...item, rounds: 100 }] }))
  assert.equal(view.find(notice), null)
  assert.ok(view.find({ text: '已达 100 轮上限，请勿继续发送。' }))
  assert.equal(view.find(confirm), null)
  await view.post('guard.updated', makeSnapshot({
    active: [{ ...item, rounds: 101, roundStatus: 'over_limit' }]
  }))
  assert.ok(view.find({ text: '已超过 100 轮上限，请勿继续发送。' }))
  assert.equal(view.find(confirm), null)
  await view.post('guard.updated', makeSnapshot({
    active: [{ ...item, rounds: 0, roundStatus: 'unknown' }]
  }))
  assert.ok(view.find({ text: '等待匹配会话记录' }))
  assert.equal(view.find(notice), null)
  const interrupted = { ...item, health: 'interrupted' as const }
  await view.post('guard.updated', makeSnapshot({ active: [interrupted] }))
  assert.equal(view.find({ text: '清除卡片' }), null)
  await view.post('guard.updated', makeSnapshot({ active: [{ ...interrupted, agentState: 'done' }] }))
  assert.ok(view.find({ text: '清除卡片' }))
  assert.equal(view.find({ text: '刹车' }), null)
  await view.press({ text: '清除卡片' })
  assert.equal(view.find({ text: '清除卡片' }), null)
  assert.ok(view.find({ label: '暂无活跃 Codex 窗口' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('window review groups finished and active risks, expands, locates and clears on live updates', async () => {
  const item: GuardSnapshot['active'][number] = {
    key: 'term:window', workspaceId: 'ws-1', workspacePath: '/demo', project: 'demo-app',
    branch: 'main', terminalId: 'window', sessionId: null, title: 'Codex',
    agentState: 'working', health: 'normal', healthReason: null,
    userTurns: 1, rounds: 10, toolCalls: 8, roundStatus: 'below_minimum', binding: 'observed',
    contextTokens: 20_000, lastEventAt: NOW, stateStartedAt: NOW, warned: false,
    warnedAt: null, manualBrake: false, ignored: false, managedByProjectRelay: false,
    hasHandoff: false, chainCount: 0, compacted: false, brakeUnavailable: true
  }
  const snapshot = makeSnapshot({
    active: [item, { ...item, key: 'term:other', terminalId: 'other', rounds: 85, userTurns: 2,
      defense: 'sent', binding: 'launch', brakeTurns: 1, roundStatus: 'in_range' },
      { ...item, key: 'sess:new', terminalId: null, sessionId: 'new', binding: 'unknown', roundStatus: 'unknown' }],
    finished: [{ ...item, key: 'term:closed', terminalId: 'closed', binding: 'host', agentState: 'done',
      rounds: 14, missingTools: 1 }]
  })
  const focused: string[] = []
  const host = mockHost({ requests: {
    'guard.snapshot': () => snapshot,
    'guard.focusTerminal': ({ terminalId }) => { focused.push(terminalId); return { focused: true } }
  } })
  view = await mount(panelModule, { host })
  assert.ok(view.find({ text: '待核对窗口 · 4' }))
  assert.ok(view.find({ text: '已结束 1 · 每 5 秒' }))
  assert.ok(view.find({ text: '运行中 · 估算 · 用户差 1 轮 · 助手差 5 轮' }))
  assert.ok(view.find({ text: '已结束 · 缺 1 个工具返回 · 用户差 1 轮 · 助手差 1 轮' }))
  assert.ok(view.find({ text: '运行中 · 终极刹车已发 · 含刹车，需核对用户轮' }))
  assert.equal(view.find({ text: '运行中 · 尚未匹配' }), null)
  await view.press({ text: '查看全部 4 个窗口' })
  await view.post('guard.updated', snapshot)
  assert.ok(view.find({ text: '运行中 · 尚未匹配' }))
  await view.press({ label: '定位待核对窗口 demo-app CLI · window' })
  assert.deepEqual(focused, ['window'])
  await view.press({ text: '收起列表' })
  await view.post('guard.updated', makeSnapshot({
    active: [{ ...item, userTurns: 2, rounds: 15, roundStatus: 'in_range' }]
  }))
  assert.equal(view.find({ text: '待核对窗口 · 4' }), null)
  assert.equal(view.find({ text: '待核对窗口 · 1' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('renders active cards, triggers manual brake, ignore toggle, and receives live posts', async () => {
  let brakedKey = ''
  let toggledIgnore: { key: string; ignored: boolean } | null = null
  let settingChanged: { key: string; value: unknown } | null = null

  const activeSnap = makeSnapshot({
    active: [
      {
        key: 'term:t-1',
        workspaceId: 'ws-1',
        workspacePath: '/workspace/demo-app',
        project: 'demo-app',
        branch: 'main',
        terminalId: 't-1',
        sessionId: 'sess-1',
        title: 'Codex',
        agentState: 'working',
        health: 'normal',
        healthReason: null,
        userTurns: 2,
        rounds: 38,
        toolCalls: 35,
        roundStatus: 'in_range',
        contextTokens: 110_000,
        lastEventAt: NOW - 15_000,
        stateStartedAt: NOW - 200_000,
        warned: false,
        warnedAt: null,
        manualBrake: false,
        ignored: false,
        managedByProjectRelay: false,
        hasHandoff: true,
        chainCount: 0,
        compacted: false
      }
    ],
    summary: { activeCount: 1, warningCount: 0, alertCount: 0, maxUsagePct: 76 }
  })

  const host = mockHost({
    requests: {
      'guard.snapshot': () => activeSnap,
      'guard.brake': ({ key }: { key: string }) => {
        brakedKey = key
        return {
          ok: true,
          message: '手动提前刹车已发送',
          snapshot: makeSnapshot({
            ...activeSnap,
            active: [{ ...activeSnap.active[0], warned: true, health: 'braked' }]
          })
        }
      },
      'guard.toggleIgnore': (input: { key: string; ignored: boolean }) => {
        toggledIgnore = input
        return makeSnapshot({
          ...activeSnap,
          active: [{ ...activeSnap.active[0], ignored: input.ignored, health: 'ignored' }]
        })
      },
      'guard.setSetting': (input: { key: string; value: unknown }) => {
        settingChanged = input
        return makeSnapshot({
          ...activeSnap,
          settings: { ...DEFAULT_SETTINGS, enabled: Boolean(input.value) }
        })
      }
    }
  })

  view = await mount(panelModule, { host })
  assert.ok(view.find({ text: 'demo-app' }))
  assert.ok(view.find({ text: '用户 2 轮' }))
  assert.ok(view.find({ text: '助手 38 轮' }))
  assert.ok(view.find({ text: '工具 35 次' }))
  assert.equal(view.find({ text: '距合格线还差用户 1 轮' }), null)
  assert.ok(view.find({ text: '110K/150K' }))

  await view.press({ text: '刹车' })
  assert.equal(brakedKey, 'term:t-1')
  assert.ok(view.find({ text: '已发刹车' }))

  await view.press({ label: '忽略窗口 demo-app' })
  assert.deepEqual(toggledIgnore, { key: 'term:t-1', ignored: true })

  await view.toggle({ label: '自动守护' })
  assert.deepEqual(settingChanged, { key: 'enabled', value: false })

  // Worker pushes a live update event
  await view.post(
    'guard.updated',
    makeSnapshot({
      active: [
        {
          ...activeSnap.active[0],
          health: 'stalled',
          healthReason: '已持续 6 分钟无新会话事件'
        }
      ],
      summary: { activeCount: 1, warningCount: 1, alertCount: 0, maxUsagePct: 76 }
    })
  )
  assert.ok(view.find({ text: '疑似停滞' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

function sampleMetrics(...reasons: ComplianceSample['reason'][]): LocalMetrics {
  const failures: LocalMetrics['failures'] = {}
  for (const reason of reasons) if (reason) failures[reason] = (failures[reason] ?? 0) + 1
  return { cachePct: 90, tokensPerSecond: 31, passed: reasons.filter(r => !r).length,
    total: reasons.length, failures, samples: reasons.slice(0, 20).map((reason, i) => ({ reason, startedAt: NOW - i })) }
}

test('compliance stays open on updates and separates recent risks, unknowns and strict history', async () => {
  const metrics = sampleMetrics(null, null, 'fewUsers', 'missingTool', 'priorAbnormal', 'error')
  const host = mockHost({ requests: { 'guard.snapshot': () => makeSnapshot({ metrics }) } })
  view = await mount(panelModule, { host })
  for (const text of ['估算合规', '▾', '50%', '2/4 场', '本地近 6 场 · 2 场存疑未计']) assert.ok(view.find({ text }))
  assert.equal(view.find({ text: '用户不足 2 轮' }), null)
  await view.press({ type: 'ListItem' })
  for (const text of ['达标 2 场', '未达标 2 场', '用户不足 2 轮', '工具结果缺失', '存疑 · 不计入比例',
    '此前曾中断或出错', '本轮有报错']) assert.ok(view.find({ text }), text)
  await view.toggle({ testId: 'strict-history' })
  assert.ok(view.find({ text: '近 6 场均按当前规则复核，含存疑场次，不受统计起点影响。' }))
  await view.toggle({ testId: 'strict-history' })
  await view.post('guard.updated', makeSnapshot({ metrics: sampleMetrics('error', 'interrupted') }))
  assert.ok(view.find({ text: '全部存疑' }))
  assert.ok(view.find({ text: '暂无可判定样本' }))
  assert.equal(view.find({ text: '0%' }), null)
  assert.equal(view.find({ text: '用户不足 2 轮' }), null)
  await view.post('guard.updated', makeSnapshot({ metrics: sampleMetrics(null, null, null) }))
  assert.ok(view.find({ text: '100%' }))
  assert.ok(view.find({ text: '达标 3 场' }))
  assert.equal(view.find({ text: '存疑 · 不计入比例' }), null)
  await view.post('guard.updated', makeSnapshot())
  assert.ok(view.find({ text: '暂无可统计的已结束会话' }))
  assert.ok(view.find({ text: '▴' }))
  await view.press({ type: 'ListItem' })
  assert.equal(view.find({ text: '暂无可统计的已结束会话' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
})

test('calibration persists locally, excludes undated and prior starts and can be undone without changing history', async () => {
  const metrics = sampleMetrics('fewUsers', null, 'overLimit')
  metrics.samples[2].startedAt = null
  const host = mockHost({ requests: { 'guard.snapshot': () => makeSnapshot({ metrics }) } })
  view = await mount(panelModule, { host, persisted: { plugin: { complianceOpen: true } } })
  assert.ok(view.find({ text: '1/3 场' }))
  await view.press({ text: '从现在起统计' })
  const since = Number(view.persisted.plugin.complianceSince)
  assert.ok(since > NOW)
  assert.ok(view.find({ text: '起点后暂无新会话结束' }))
  assert.ok(view.find({ text: '起点前 2 场 · 开始时间未知 1 场' }))
  const persisted = view.persisted
  await view.unmount()
  view = await mount(panelModule, { host, persisted })
  assert.ok(view.find({ text: '恢复默认统计' }))
  const next = { ...metrics, samples: [{ startedAt: since + 1, reason: null }, ...metrics.samples],
    total: 4, passed: 2 }
  await view.post('guard.updated', makeSnapshot({ metrics: next }))
  for (const text of ['1/1 场', '100%', '90%', '31.0']) assert.ok(view.find({ text }), text)
  assert.equal(view.find({ testId: 'strict-history' })?.props.title, '严格对照 · 2/4 场 (50%)')
  await view.toggle({ testId: 'strict-history' })
  assert.ok(view.find({ text: '用户不足 2 轮' }))
  await view.press({ text: '恢复默认统计' })
  assert.ok(view.find({ text: '2/4 场' }))
  assert.equal(view.persisted.plugin.complianceSince, 0)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
})

test('local overview and native manual brake use the exact displayed thread and turn', async () => {
  const item: GuardSnapshot['active'][number] = {
    key: 'sess:demo', workspaceId: 'ws', workspacePath: '/demo', project: 'demo',
    branch: null, terminalId: null, sessionId: 'demo', title: 'Codex', agentState: 'working',
    health: 'normal', healthReason: null, userTurns: 2, rounds: 20, toolCalls: 10,
    roundStatus: 'in_range', contextTokens: 30_000, lastEventAt: NOW, stateStartedAt: NOW,
    warned: false, warnedAt: null, manualBrake: false, ignored: false, managedByProjectRelay: false,
    hasHandoff: false, chainCount: 0, compacted: false
  }
  let pressed = false
  const host = mockHost({ requests: {
    'guard.snapshot': () => makeSnapshot({ active: [item] }),
    'guard.brake': (args) => {
      assert.deepEqual(args, { key: item.key, sessionId: item.sessionId, stateStartedAt: NOW })
      pressed = true
      return { ok: true, message: 'accepted', snapshot: makeSnapshot() }
    }
  } })
  view = await mount(panelModule, { host })
  assert.ok(view.find({ text: '—' }))
  await view.post('guard.updated', makeSnapshot({ active: [item],
    metrics: { ...sampleMetrics(null, null, 'fewUsers'), cachePct: 82, tokensPerSecond: 39.8 } }))
  for (const text of ['82%', '39.8', '67%', '2/3 场']) assert.ok(view.find({ text }))
  await view.press({ text: '刹车' })
  assert.equal(pressed, true)
  assert.deepEqual(view.warnings, [])
})

const unbound: GuardSnapshot['active'][number] = {
  key: 'term:one', workspaceId: 'ws-1', workspacePath: '/demo', project: 'demo',
  branch: 'main', terminalId: 'terminal-000001', sessionId: null, title: 'test tab',
  agentState: 'working', health: 'normal', healthReason: '缺少当前线程绑定，仅监控',
  userTurns: 2, rounds: 52, toolCalls: 12, roundStatus: 'in_range', contextTokens: 155_000,
  lastEventAt: NOW, stateStartedAt: NOW, warned: false, warnedAt: null, manualBrake: false,
  ignored: false, managedByProjectRelay: false, hasHandoff: false, chainCount: 0, compacted: false,
  binding: 'observed', brakeUnavailable: true, canBind: true
}

test('monitor-only cards explain disabled controls and escalate 155K and 83 rounds without a green badge', async () => {
  const settings = { ...DEFAULT_SETTINGS, warningTokensK: 180 }
  const snap = makeSnapshot({ settings, active: [unbound] })
  const thread = '11111111-1111-4111-8111-000000000001'
  let bound = false
  const host = mockHost({ requests: {
    'guard.snapshot': () => snap,
    'guard.prepareCli': () => ({ ticket: 'one-use' }),
    'guard.bindCli': input => {
      assert.equal(input.ticket, 'one-use')
      assert.equal(input.thread, thread)
      bound = true
      return makeSnapshot({ settings, active: [{ ...unbound, binding: 'manual', sessionId: thread,
        canBind: false, healthReason: null, brakeUnavailable: false }] })
    }
  } })
  view = await mount(panelModule, { host })
  assert.ok(view.find({ text: '接近警戒线' }))
  assert.ok(view.find({ text: '刹车不可用 · 缺少当前线程绑定，仅监控' }))
  assert.equal(view.find({ text: '正常' }), null)
  assert.ok(view.find({ text: '刹车' })?.props.disabled)
  await view.press({ text: '定位并核对会话' })
  await view.type({ label: '本轮会话 ID' }, '000001')
  assert.ok(view.find({ text: '确认绑定本轮' })?.props.disabled)
  await view.type({ label: '本轮会话 ID' }, thread, { replace: true })
  await view.press({ text: '确认绑定本轮' })
  assert.ok(bound)
  assert.ok(view.find({ text: '已人工核验本轮终端' }))
  await view.post('guard.updated', { ...snap, active: [{ ...unbound, rounds: 83, contextTokens: 188_000 }] })
  assert.ok(view.find({ text: '已到警戒线' }))
  assert.ok(JSON.stringify(view.tree()).includes('需人工收尾'))
  assert.equal(view.find({ text: '正常' }), null)
  await view.post('guard.updated', { ...snap, active: [{ ...unbound, rounds: 100 }] })
  assert.equal(view.find({ text: '定位并核对会话' }), null)
  assert.equal(view.find({ text: '本轮会话 ID' }), null)
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.errors, [])
})

test('follow-up controls separate original Chat from information-only past interruptions', async () => {
  const ended = { ...unbound, agentState: 'done' as const, binding: 'host' as const, canBind: false,
    healthReason: null, terminalId: null, sessionId: 'chat', rolloutId: 'chat', userTurns: 1,
    roundStatus: 'below_minimum' as const, followUp: true }
  const info = { ...ended, key: 'old', followUp: false, userTurns: 2, priorAbnormal: true,
    roundStatus: 'in_range' as const, detached: true }
  const calls: string[] = []
  const host = mockHost({ requests: {
    'guard.snapshot': () => makeSnapshot({ finished: [ended, info] }),
    'guard.locate': ref => { calls.push(ref.rolloutId!); return { focused: true, message: '已定位' } },
    'guard.dismissFollowUp': ref => { calls.push(ref.key); return makeSnapshot({ finished: [info] }) }
  } })
  view = await mount(panelModule, { host })
  assert.ok(view.find({ text: '待跟进 · 轮数未达标 (1)' }))
  assert.ok(view.find({ text: '近期结束 · 状态记录' }))
  await view.press({ text: '定位 Chat' })
  await view.press({ text: '清除跟进' })
  assert.deepEqual(calls, ['chat', ended.key])
  assert.equal(view.find({ text: '清除跟进' }), null)
  assert.ok(view.find({ text: '近期结束 · 状态记录' }))
  assert.deepEqual(view.errors, [])
})
