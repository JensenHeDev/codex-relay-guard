// Native components panel tests using orca/testing mount + mockHost.
import { afterEach, assert, mockHost, mount, test, type TestPanel, type TreeSnapshot } from 'orca/testing'
import { Box } from 'orca'
import * as panelModule from './panel'
import { chainCard, lockCard, dashboard, manyWindows, sixWindows, relayIssues, relayWindows, sidebarDetails, standby } from './panel.check'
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
    settings: { ...DEFAULT_SETTINGS, enabled: true, autoRelay: true },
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

for (const language of ['zh-CN', 'en'] as const) {
  const en = language === 'en'
  const settings = { label: en ? 'Guard settings' : '守护设置' }
  const filters = { text: en ? 'Filter' : '筛选' }
  const search = { label: en ? 'Search windows' : '搜索窗口' }
  const show = { text: en ? 'Show all' : '全部记录' }
  const hide = { text: en ? 'Show less' : '收起记录' }
  test('window details are local to each task across refresh, language and pane reuse · ' + language, async () => {
    const snap = relayWindows(language)
    const plan = { ...snap.active[5], terminalId: null, branch: 'feature/long-branch-for-diagnostics',
      userTurns: 3, brakeTurns: 1, userRoles: 2, rounds: 38, roundStatus: 'in_range' as const,
      toolCalls: 35, programTools: 24, contextTokens: 110000 }
    const peer = { ...snap.active[0], project: 'peer' }
    const cards = { ...snap, active: [plan, peer], recent: [], settings: { ...snap.settings, warningRounds: 90, warningTokensK: 220 } }
    view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => cards } }) })
    const details = { label: (en ? 'Details' : '详情') + ' · Chat · 000006' }
    const stop = { text: en ? 'Stop chain' : '停止本链' }
    const hidden = /gpt-6\.3-astra|xhigh|本地用户记录|User records|已核验 Chat|Chat receipt|授权至|Authorized until|提交 2 次|2 submitted/
    assert.equal(view.find(stop)?.props.variant, 'outline')
    assert.ok(view.find(stop)?.props.tooltip)
    assert.ok(!hidden.test(JSON.stringify(view.tree())))
    await view.press({ text: en ? 'Full cards' : '展开卡片' })
    assert.equal(view.find(details)?.props.open, false)
    assert.ok(!hidden.test(JSON.stringify(view.tree())))
    assert.equal(view.find(stop)?.props.variant, 'outline')
    assert.equal(view.findAll({ text: en ? 'Stop' : '刹车' }).length, 2)
    assert.equal(view.find({ text: 'flux' })?.props.size, 'md')
    assert.equal(view.find({ text: 'flux' })?.props.weight, 'semibold')
    for (const text of ['38/75', '110K/180K']) {
      const value = view.find({ text })
      assert.equal(value?.props.size, 'sm')
      assert.equal(value?.props.weight, 'semibold')
    }
    assert.equal(view.find({ text: en ? 'Context' : '上下文' })?.props.muted, true)
    assert.equal(view.findAll({ type: 'Progress' }).length, 4)
    await view.toggle(details)
    const model = view.find({ text: /gpt-6\.3-astra · xhigh/ })
    assert.equal(model?.props.muted, true)
    assert.equal(model?.props.size, 'xs')
    for (const text of [plan.branch, en ? '2 submitted' : '提交 2 次', en ? 'Tools 35 · Coding 24' : '工具 35 次 · 编程 24',
      /已达标（≥2）|Local minimum met/, /已核验 Chat|Chat receipt/, /^(授权至|Authorized until) \d{4}-\d\d-\d\d \d\d:\d\d$/])
      assert.ok(view.find({ text }), String(text))
    const other = { label: (en ? 'Details' : '详情') + ' · Chat · 000001' }
    assert.equal(view.find(other)?.props.open, false)
    await view.toggle(other)
    assert.ok(view.find({ text: /首窗|First window/ }))
    await view.toggle(other)
    assert.ok(view.find(details)?.props.open)
    const refreshed: GuardSnapshot = { ...cards, active: [peer, { ...plan, rounds: 39 }],
      settings: { ...cards.settings, language: en ? 'zh-CN' : 'en' } }
    await view.post('guard.updated', refreshed)
    assert.ok(view.find({ text: en ? '助手 39 轮' : 'Assistant · 39 rounds' }))
    await view.post('guard.updated', { ...cards, active: [{ ...plan, stateStartedAt: plan.stateStartedAt + 1 }] })
    assert.equal(view.find(details)?.props.open, false)
    await view.post('guard.updated', cards)
    assert.ok(!hidden.test(JSON.stringify(view.tree())))
    assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
  })

  test('folded diagnostics keep critical evidence and pending readings visible · ' + language, async () => {
    const snap = relayWindows(language)
    const item = { ...snap.active[0], rounds: 61, contextTokens: 179999, userRoles: 2, roundStatus: 'in_range' as const,
      missingTools: 1, runtime: { ...snap.active[0].runtime!, redline: true, effortMismatch: true } }
    const single = { ...snap, active: [item], recent: [] }
    view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => single } }) })
    await view.press({ label: en ? /^Expand window / : /^展开窗口 / })
    assert.equal(view.find({ label: en ? /^Details · / : /^详情 · / })?.props.open, false)
    assert.equal(view.findAll({ text: /曾偏离 xhigh|Departed from xhigh/ }).length, 1)
    assert.equal(view.find({ text: /缺 1 个工具返回|Missing tool results/ })?.props.tone, 'danger')
    assert.equal(view.find({ text: '179K/180K' })?.props.tone, 'warning')
    assert.deepEqual(view.findAll({ type: 'Progress' }).map(p => p.props.value), [81, 99])
    await view.post('guard.updated', { ...single, active: [{ ...item, rounds: 90, contextTokens: 195000 }] })
    assert.deepEqual(view.findAll({ type: 'Progress' }).map(p => p.props.value), [100, 100])
    assert.equal(view.find({ text: '195K/180K' })?.props.tone, 'danger')
    await view.post('guard.updated', { ...single, active: [{ ...item, contextTokens: 0 }] })
    assert.ok(view.find({ text: en ? 'Pending' : '待同步' }))
    for (const update of [{ incomplete: true }, { binding: 'previous' }, { binding: 'unknown' }] as const) {
      await view.post('guard.updated', { ...single, active: [{ ...item, ...update }] })
      assert.ok(view.find({ text: en ? 'Check progress' : '进度待核对' }))
      assert.equal(view.findAll({ type: 'Progress' }).length, 0)
    }
    assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
  })

  test('compact stop targets the displayed task and disappears on stale or protected readings · ' + language, async () => {
    const snap = relayWindows(language)
    const item = { ...snap.active[0], branch: null, rounds: 42, userRoles: 2, roundStatus: 'in_range' as const }
    const single = { ...snap, active: [item], recent: [] }
    const stop = { type: 'Button', text: en ? 'Stop' : '刹车' }
    const requests: unknown[] = []
    view = await mount(panelModule, { host: mockHost({ requests: {
      'guard.snapshot': () => single,
      'guard.brake': args => {
        requests.push(args)
        return { ok: true, message: 'ok', snapshot: { ...single, active: [{ ...item, warned: true, health: 'braked' }] } }
      }
    } }) })
    const brake = view.find(stop)
    assert.equal(brake?.props.tone, 'warning')
    assert.equal(brake?.props.variant, 'outline')
    assert.equal(brake?.props.tooltip, en ? 'Ask alpha Chat · 000001 to wrap up' : '向 alpha Chat · 000001 发送收尾提醒')
    const actions = nestedBoxes(view.tree()).find(box => box.children?.some(child =>
      typeof child !== 'string' && child.props?.tooltip === brake?.props.tooltip))
    assert.equal(actions?.props?.gap, 'sm')
    assert.equal(actions?.props?.shrink, false)
    await view.press(stop)
    assert.deepEqual(requests, [{ key: item.key, sessionId: item.sessionId, stateStartedAt: item.stateStartedAt }])
    assert.equal(view.find(stop), null)
    for (const patch of [{ ignored: true }, { managedByProjectRelay: true }, { brakeUnavailable: true },
      { agentState: 'waiting' }, { incomplete: true }, { binding: 'previous' }, { binding: 'observed' },
      { health: 'interrupted' }, { rounds: 100 }, { contextTokens: 250000 }] as const) {
      await view.post('guard.updated', { ...single, active: [{ ...item, ...patch }] })
      assert.equal(view.find(stop), null)
    }
    assert.equal(requests.length, 1)
    assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
  })

  test('relay progress survives folding, history, filtering and expansion · ' + language, async () => {
    const snap = relayWindows(language)
    view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => snap } }) })
    const label = en ? 'Relay 3/24 · 21 left' : '接力 3/24 · 余21'
    assert.equal(view.find({ text: label })?.props.tone, 'accent')
    assert.equal(view.find({ text: en ? 'Relay 20/24 · 4 left' : '接力 20/24 · 余4' })?.props.tone, 'warning')
    assert.equal(view.find({ text: en ? 'Relay 23/24 · 1 left' : '接力 23/24 · 仅余1次' })?.props.weight, 'semibold')
    assert.equal(view.find({ text: en ? 'Relay 24/24 · Chain limit' : '接力 24/24 · 已达链上限' })?.props.tone, 'danger')
    assert.ok(view.find({ text: en ? 'Stage 3/8' : '阶段 3/8' }))
    assert.ok(view.find({ text: en ? 'Stop chain' : '停止本链' }))
    assert.ok(!view.find({ text: /首窗|First window|0\/24 · 24 left/ }))
    assert.equal(view.findAll({ type: 'Progress' }).length, 12)
    await view.press({ label: en ? /^Expand window beta / : /^展开窗口 beta / })
    assert.ok(view.find({ text: label }))
    assert.ok(!view.find({ text: / · #4/ }))
    await view.press(show)
    assert.ok(view.find({ text: en ? /Relay 1\/12/ : /接力 1\/12/ }))
    await view.press(hide)
    await view.press(filters)
    await view.select({ label: en ? 'Filter windows' : '窗口筛选' }, 'attention')
    assert.equal(view.findAll({ label: en ? /^Expand window / : /^展开窗口 / }).length, 3)
    assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
  })

  test('confirmed closure reads as progress while delivery errors and hard limits stay visible · ' + language, async () => {
    const snap = relayIssues(language)
    const item = snap.active[0]
    view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => snap } }) })
    assert.ok(view.find({ text: en ? 'Review relay' : '接力待核对' }))
    assert.ok(view.find({ text: en ? /Relay 3\/24 · Paused/ : /接力 3\/24 · 已暂停/ }))
    assert.ok(view.find({ text: en ? /Relay 25\/24 · Over limit/ : /接力 25\/24 · 已超链上限/ }))
    assert.ok(!view.find({ text: /20\/24/ }))
    await view.press({ label: en ? /^Expand window alpha / : /^展开窗口 alpha / })
    assert.equal(view.findAll({ text: item.healthReason! }).length, 1)
    assert.equal(view.find({ text: item.healthReason! })?.props.tone, 'accent')
    assert.ok(!view.find({ text: /刹车不可用|Stop unavailable/ }))
    const issue = en ? 'Receipt unknown' : '刹车投递结果不明'
    await view.post('guard.updated', { ...snap, active: [{ ...item, health: 'interrupted',
      healthReason: issue, brakeReason: issue, warned: false }] })
    assert.equal(view.find({ text: issue })?.props.tone, 'danger')
    await view.post('guard.updated', { ...snap, active: [{ ...item, contextTokens: 250000 }] })
    assert.ok(view.find({ text: /250K.*(勿|limit)/ }))
    assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
  })

  test('preview columns stay fixed and one excluded error is only a reason · ' + language, async () => {
    const snap = sidebarDetails(language)
    view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => snap } }) })
    const checkPreview = () => {
      const boxes = nestedBoxes(view!.tree())
      const preview = boxes.find(b => b.children?.some(child => typeof child !== 'string' &&
        child.type === 'Row' && JSON.stringify(child).includes(snap.recent[0].project)))
      const rows = preview?.children?.slice(1) as TreeSnapshot[]
      assert.equal(rows.length, 2)
      for (const row of rows) {
        const columns = row.children as TreeSnapshot[]
        assert.deepEqual(columns.map(c => c.props?.width), [undefined, 64, 80])
        assert.ok(columns.slice(1).every(c => c.props?.shrink === false && c.props.align === 'end'))
        assert.equal(columns[2].props?.paddingX, 'sm')
      }
      assert.deepEqual(view!.findAll({ type: 'RelativeTime' }).slice(0, 2).map(t => t.props.at),
        snap.recent.map(rec => rec.completedAt))
    }
    checkPreview()
    snap.recent = snap.recent.map((rec, i) => i ? rec : { ...rec, completedAt: rec.completedAt - 2 * 3_600_000 })
    await view.post('guard.updated', { ...snap, updatedAt: snap.updatedAt + 1 })
    checkPreview()
    await view.press({ type: 'ListItem' })
    for (const text of en
      ? ['100%', '19/19 sessions', 'Last 20 local sessions · 19 conclusive', 'Passed · 19', 'Below target · 0']
      : ['100%', '19/19 场', '本地近 20 场 · 可判定 19 场', '达标 19 场', '未达标 0 场'])
      assert.ok(view.find({ text }), text)
    const excluded = en ? 'Uncertain · 1 excluded from the rate' : '存疑 1 场 · 不计入分母'
    const group = view.find({ type: 'Box', text: new RegExp(excluded) })!
    assert.equal(group.props.background, 'muted')
    assert.ok(group.text.includes(en ? 'Reasons for uncertainty' : '存疑原因'))
    assert.ok(group.text.includes(en ? 'Current turn failed' : '本轮有报错'))
    assert.equal(view.find({ text: en ? '1 session' : '1 场' }), null)
    assert.equal(view.find({ text: en ? 'Why sessions fell short' : '未达标原因' }), null)
    await view.toggle({ testId: 'strict-history' })
    assert.ok(view.find({ text: en ? '1 session' : '1 场' }))
    assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
  })

  test('monitor first, persistent settings, two previews and full history · ' + language, async () => {
    const snap = dashboard(language, 30)
    const host = mockHost({ requests: {
      'guard.snapshot': () => snap,
      'guard.clearHistory': () => ({ ...snap, recent: [] })
    } })
    view = await mount(panelModule, { host })
    assert.equal(view.findAll({ type: 'Switch' }).length, 0)
    assert.equal(view.find(search), null)
    assert.equal(view.findAll({ text: /^relay-\d+$/ }).length, 2)
    const tree = JSON.stringify(view.tree())
    assert.ok(tree.indexOf('relay-2') < tree.indexOf('demo-api'))
    // One uncertain sample is excluded from the estimated rate (9/9, strict 9/10).
    assert.ok(view.find({ text: '100%' }))
    assert.ok(view.find({ text: '38.7' }))
    assert.ok(view.find({ text: '96%' }))
    await view.toggle(settings)
    assert.equal(view.findAll({ type: 'Switch' }).length, 4)
    assert.ok(view.persisted.plugin.settingsOpen)
    assert.ok(view.find({ label: en ? 'Language / 语言' : '语言 / Language' }))
    assert.equal(view.findAll({ type: 'Badge', text: en ? 'On' : '已开启' }).length, 4)
    await view.post('guard.updated', { ...snap, settings: { ...snap.settings, enabled: false, mobileReport: false } })
    assert.ok(view.find({ label: en ? 'Automatic relay' : '自动开窗接力' })?.disabled)
    assert.equal(view.findAll({ type: 'Badge', text: en ? 'Off' : '已关闭' }).length, 2)
    assert.equal(view.findAll({ type: 'Badge', text: en ? 'On' : '已开启' }).length, 1)
    await view.post('guard.updated', snap)
    assert.equal(view.findAll({ type: 'Switch' }).length, 4)
    await view.toggle(settings)
    await view.press(show)
    assert.equal(view.findAll({ text: /^relay-\d+$/ }).length, 30)
    assert.ok(view.find({ text: 'relay-30' }))
    await view.press(hide)
    assert.equal(view.find({ text: 'relay-30' }), null)
    await view.press(show)
    await view.press({ text: en ? 'Clear history' : '清空历史' })
    assert.equal(view.find(show), null)
    assert.equal(view.find({ text: 'relay-1' }), null)
    assert.equal(view.findAll({ type: 'Progress' }).length, 12)
    assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
  })

  test('hidden controls preserve searches, counts and risk alerts · ' + language, async () => {
    const snap = sixWindows(true, language)
    view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => snap } }) })
    await view.press(filters)
    await view.type(search, 'absent')
    await view.press({ text: en ? 'Hide filters' : '收起筛选' })
    await view.post('guard.updated', snap)
    assert.equal(view.find(search), null)
    assert.ok(view.find({ text: en ? /high-risk windows hidden/ : /未显示.*高风险/ }))
    assert.ok(view.find({ text: en ? 'Showing 0 · Matched 0 / 6' : '本页 0 · 匹配 0 / 6' }))
    await view.press({ text: en ? 'Filtered' : '已筛选' })
    assert.equal(view.valueOf(search), 'absent')
    await view.press({ text: en ? 'Clear filters' : '清除筛选' })
    assert.equal(view.findAll({ type: 'Progress' }).length, 12)
    assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
  })
}

test('folded guard keeps paused, error and chain controls visible across count changes', async () => {
  const snap = sixWindows()
  const item = { ...snap.active[0], chain: { id: 'sample', step: 1, total: 2, count: 0, max: 24, until: NOW + 60000 } }
  const one = makeSnapshot({ active: [item], mobile: 'error', settings: { ...DEFAULT_SETTINGS, enabled: false } })
  view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => one } }) })
  assert.equal(view.find({ label: '自动守护' }), null)
  assert.ok(view.find({ text: '已暂停' }))
  assert.ok(view.find({ text: '手机摘要更新失败，请核对目录和文件' }))
  assert.ok(view.find({ text: '停止本链' }))
  await view.press({ label: /^展开窗口 / })
  await view.post('guard.updated', { ...snap, active: [item, ...snap.active.slice(1)] })
  assert.ok(view.find({ label: /^收起窗口 .*000001$/ }))
  await view.post('guard.updated', one)
  assert.ok(view.find({ label: /^收起窗口 .*000001$/ }))
  await view.press({ text: '展开卡片' })
  assert.equal(view.persisted.plugin.fullCards, true)
  await view.press({ text: '紧凑列表' })
  assert.equal(view.persisted.plugin.fullCards, false)
  assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
})

test('language changes preserve drafts, effort locks and the selected workspace', async () => {
  const draft = '保留原文 {1} and exact IDs'
  let snap = makeSnapshot()
  const calls: string[] = []
  view = await mount(panelModule, { host: mockHost({ requests: {
    'guard.snapshot': () => snap,
    'guard.setSetting': ({ key, value }) => {
      assert.equal(key, 'language')
      calls.push(String(value))
      snap = { ...snap, settings: { ...snap.settings, language: value === 'en' ? 'en' : 'zh-CN' }, updatedAt: snap.updatedAt + 1 }
      return snap
    }
  } }) })
  await view.press({ text: '新建接力任务' })
  await view.select({ label: '目标工作区' }, 'ws-1')
  await view.type({ label: '任务目标' }, draft, { replace: true })
  await view.toggle({ label: '守护设置' })
  await view.select({ label: '语言 / Language' }, 'en')
  assert.equal(view.find({ label: 'Task goal' })!.props.value, draft)
  assert.equal(view.find({ label: 'Reasoning effort' })!.props.value, 'xhigh')
  assert.equal(view.find({ label: 'Workspace' })!.props.value, 'ws-1')
  await view.select({ label: 'Task preset' }, 'audit')
  assert.ok(String(view.find({ label: 'Task goal' })!.props.value).startsWith('Audit'))
  await view.select({ label: 'Language / 语言' }, 'zh-CN')
  await view.select({ label: '任务预设' }, 'feature')
  assert.equal(view.find({ label: '任务目标' })!.props.value, draft)
  assert.deepEqual(calls, ['en', 'zh-CN'])
  assert.deepEqual(view.errors, [])
})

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
  await view.type({ label: '任务目标' }, 'Implement schema migration', { replace: true })
  assert.equal(view.find({ label: '目标工作区' })?.props.value, '')
  assert.ok(view.find({ text: '启动 Codex' })?.props.disabled)
  await view.select({ label: '目标工作区' }, 'ws-1')
  await view.press({ text: '启动 Codex' })

  assert.equal(launchedPrompt, 'Implement schema migration')
  assert.ok(view.find({ text: '已快捷启动带接力规范的 Codex 任务' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('continuous launch consumes the switch and never splits the feature template into stages', async () => {
  const snap = makeSnapshot()
  const calls: unknown[] = []
  view = await mount(panelModule, { host: mockHost({ requests: {
    'guard.snapshot': () => snap,
    'guard.launchTask': request => {
      calls.push(request)
      return { ok: true, terminalCreated: false, promptDelivered: true, terminalId: null, message: '已启动', snapshot: snap }
    }
  } }) })
  await view.press({ text: '新建接力任务' })
  await view.select({ label: '目标工作区' }, 'ws-1')
  const choice = { label: '已确认方案，本次连续执行' }
  await view.toggle(choice)
  assert.equal(view.find({ label: '任务目标' })?.props.value, '')
  assert.ok(view.find({ text: '授权并启动' })?.props.disabled)
  await view.type({ label: '任务目标' }, 'implement\nimplement', { replace: true })
  assert.ok(view.find({ text: '授权并启动' })?.props.disabled)
  await view.type({ label: '任务目标' }, 'implement\nverify', { replace: true })
  await view.press({ text: '授权并启动' })
  assert.deepEqual(calls, [{ workspaceId: 'ws-1', taskPrompt: 'implement\nverify', preset: 'feature',
    model: 'gpt-6.3-astra', effort: 'xhigh', continuous: true }])
  await view.press({ text: '新建接力任务' })
  await view.select({ label: '目标工作区' }, 'ws-1')
  assert.equal(view.find(choice)?.props.checked, false)
  await view.select({ label: '任务预设' }, 'audit')
  assert.ok(!view.find(choice))
  assert.deepEqual([...view.errors,...view.warnings,...view.refusals], [])
})

for (const language of ['zh-CN', 'en'] as const) test('direct template fills an editable local draft for the card only · ' + language, async () => {
  const en = language === 'en'
  const project = '示例 app {0}'
  const item = { ...chainCard(), workspaceId: 'ws-2', workspacePath: '/elsewhere/checkout', project, directTicket: 'bound' }
  const snap = makeSnapshot({ active: [item], settings: { ...DEFAULT_SETTINGS, language, enabled: true, autoRelay: true } })
  const submitted: unknown[] = []
  const host = mockHost({ requests: {
    'guard.snapshot': () => snap,
    'guard.authorizeDirect': ({ ref, ticket, scope, acceptance }) => {
      submitted.push([ref.workspaceId, ticket, scope, acceptance])
      return makeSnapshot()
    }
  } })
  view = await mount({ setup: panelModule.setup, default: () =>
    <Box width={280} minWidth={0}>{panelModule.default()}</Box> }, { host, theme: en ? 'light' : 'dark' })
  const fill = { text: en ? 'Fill from template' : '填入通用模板' }
  const scope = { label: en ? 'Task scope' : '任务范围' }
  const acceptance = { label: en ? 'Acceptance criteria' : '验收要求' }
  const submit = { text: en ? 'Authorize successors only' : '仅授权后继' }
  await view.press({ text: en ? 'Full cards' : '展开卡片' })
  assert.ok(!view.find(fill))
  await view.press({ text: en ? 'One task · Continue in a new window' : '单任务 · 到限续窗' })
  assert.ok(view.find(submit)?.props.disabled)
  await view.press(fill)
  const task = String(view.find(scope)?.props.value)
  const checks = String(view.find(acceptance)?.props.value)
  for (const line of [task, checks]) {
    assert.ok(line.includes(project) && line.length <= 900)
    assert.ok(!/[\r\n]|elsewhere|demo-app|checkout/.test(line))
  }
  assert.ok(task.includes(en ? 'only the agreed task' : '仅继续'))
  assert.ok(checks.includes(en ? 'relevant checks' : '相关检查'))
  assert.ok(view.find(fill)?.props.disabled && !view.find(submit)?.props.disabled)
  assert.deepEqual(submitted, [])
  assert.ok(!JSON.stringify(view.persisted).includes(project))
  await view.type(scope, task + ' (parser)', { replace: true })
  await view.type(acceptance, '  ', { replace: true })
  await view.press(fill)
  assert.equal(view.find(scope)?.props.value, task + ' (parser)')
  assert.equal(view.find(acceptance)?.props.value, checks)
  await view.type(acceptance, 'unit tests', { replace: true })
  await view.type(scope, '', { replace: true })
  await view.press(fill)
  await view.post('guard.updated', snap)
  assert.equal(view.find(acceptance)?.props.value, 'unit tests')
  assert.deepEqual(submitted, [])
  await view.press(submit)
  assert.deepEqual(submitted, [['ws-2', 'bound', task, 'unit tests']])
  assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
})

test('direct template stays with the current grant and never reuses another project', async () => {
  const item = { ...chainCard(), project: 'alpha', directTicket: 'first' }
  const snap = makeSnapshot({ active: [item] })
  view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => snap } }) })
  const open = { text: '单任务 · 到限续窗' }, fill = { text: '填入通用模板' }
  const scope = { label: '任务范围' }
  await view.press({ text: '展开卡片' })
  await view.press(open)
  await view.press(fill)
  assert.ok(String(view.find(scope)?.props.value).includes('alpha'))
  await view.post('guard.updated', { ...snap, active: [{ ...item, directTicket: 'renewed' }] })
  assert.ok(!view.find(fill))
  await view.press(open)
  assert.equal(view.find(scope)?.props.value, '')
  await view.press(fill)
  const next = { ...item, workspaceId: 'ws-2', project: 'beta', directTicket: 'renewed' }
  await view.post('guard.updated', { ...snap, active: [next] })
  assert.ok(!view.find(fill))
  await view.press(open)
  assert.equal(view.find(scope)?.props.value, '')
  await view.press(fill)
  assert.ok(String(view.find(scope)?.props.value).includes('beta'))
  await view.press({ text: '取消' })
  await view.press(open)
  assert.equal(view.find(scope)?.props.value, '')
  assert.equal(view.find({ label: '验收要求' })?.props.value, '')
  assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
})

for (const language of ['zh-CN', 'en'] as const) test('direct form rejects unsafe or duplicate lines before submission · ' + language, async () => {
  const en = language === 'en'
  const item = { ...chainCard(), directTicket: 'bound' }
  const snap = makeSnapshot({ active: [item], settings: { ...DEFAULT_SETTINGS, enabled: true, autoRelay: true, language } })
  view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => snap } }) })
  await view.press({ text: en ? 'Full cards' : '展开卡片' })
  await view.press({ text: en ? 'One task · Continue in a new window' : '单任务 · 到限续窗' })
  const submit = { text: en ? 'Authorize successors only' : '仅授权后继' }
  const scope = { label: en ? 'Task scope' : '任务范围' }
  await view.type({ label: en ? 'Acceptance criteria' : '验收要求' }, 'tests')
  for (const bad of ['<!-- draft -->', 'a\u2028b', 'a\u202eb', 'a\tb', '【Codex Relay Guard', ' tests ']) {
    await view.type(scope, bad, { replace: true })
    assert.ok(view.find(submit)?.props.disabled, bad)
    assert.ok(view.find({ text: en ? /plain text|must differ/ : /纯文本|不能相同/ }))
  }
  await view.type(scope, 'parser', { replace: true })
  assert.equal(view.find(submit)?.props.disabled, false)
  assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
})

test('out-of-order snapshots cannot erase a newer draft, even with identical scan times', async () => {
  const item = { ...chainCard(), directTicket: 'fresh' }
  const snap = makeSnapshot({ active: [item] })
  const first = { ...snap, order: { instance: 'current', sequence: 2 } }
  view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => first } }) })
  await view.press({ text: '展开卡片' })
  await view.press({ text: '单任务 · 到限续窗' })
  await view.press({ text: '填入通用模板' })
  const scope = { label: '任务范围' }
  const task = view.find(scope)?.props.value
  assert.ok(task)
  const stale = { ...snap, active: [], order: { instance: 'current', sequence: 1 } }
  await view.post('guard.updated', stale)
  assert.equal(view.find(scope)?.props.value, task)
  const restarted = { ...stale, order: { instance: 'next', sequence: 1 } }
  await view.post('guard.updated', restarted)
  assert.ok(!view.find(scope))
  await view.post('guard.updated', first)
  assert.ok(!view.find({ text: '单任务 · 到限续窗' }))
})

test('an unusable project name leaves manual direct entry available', async () => {
  const item = { ...chainCard(), directTicket: 'bound' }
  const snap = makeSnapshot({ active: [item] })
  view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => snap } }) })
  await view.press({ text: '展开卡片' })
  for (const project of ['  ', '/example/demo', 'C:\\example\\demo', '../demo', 'src\\demo', '.', '..', 'a\nb', 'a\r', 'a\u2028b', '<!--', 'a'.repeat(900)]) {
    await view.post('guard.updated', { ...snap, active: [{ ...item, project }] })
    await view.press({ text: '单任务 · 到限续窗' })
    assert.ok(!view.find({ text: '填入通用模板' }))
    assert.ok(view.find({ text: '项目名不可用，请手动填写。' }))
    await view.type({ label: '任务范围' }, 'parser')
    await view.type({ label: '验收要求' }, 'unit tests')
    assert.equal(view.find({ text: '仅授权后继' })?.props.disabled, false)
    await view.press({ text: '取消' })
  }
  assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
})

for (const en of [false, true]) test('direct continuation needs both fields, then stops without a stage: ' + en, async () => {
  const item = { ...chainCard(), directTicket: 'bound', chainCount: 0 }
  const settings = { ...DEFAULT_SETTINGS, language: en ? 'en' as const : 'zh-CN' as const, enabled: true, autoRelay: true }
  let count = 0
  view = await mount(panelModule, { host: mockHost({ requests: {
    'guard.snapshot': () => makeSnapshot({ active: [item], settings }),
    'guard.authorizeDirect': ({ scope, acceptance, ticket }) => {
      assert.deepEqual([scope, acceptance, ticket], ['parser', 'unit tests', 'bound'])
      count++
      return makeSnapshot({ settings, active: [{ ...chainCard(), canAuthorize: false, relayOrigin: 'verified',
        chain: { direct: true, id: 'direct', step: 1, total: 1, count: 0, max: 24, until: NOW + 1000 } }] })
    },
    'guard.stopChain': ({ id }) => { assert.equal(id, 'direct'); count++; return makeSnapshot({ settings }) }
  } }) })
  await view.press({ text: en ? 'Full cards' : '展开卡片' })
  await view.press({ text: en ? 'One task · Continue in a new window' : '单任务 · 到限续窗' })
  const submit = { text: en ? 'Authorize successors only' : '仅授权后继' }
  await view.type({ label: en ? 'Task scope' : '任务范围' }, 'parser')
  assert.ok(view.find(submit)?.props.disabled)
  await view.type({ label: en ? 'Acceptance criteria' : '验收要求' }, 'unit tests')
  await view.press(submit)
  assert.equal(count, 1)
  assert.ok(view.find({ text: en ? 'Direct continuation' : '后继直接执行' }), JSON.stringify(view.tree()).slice(0,700))
  assert.ok(!view.find({ text: /Stage 1\/1|阶段 1\/1/ }))
  const notice = { text: en ? 'Direct continuation authorized. Nothing sent here.' : '已授权后继直接执行，未向本窗发指令。' }
  assert.ok(view.find(notice))
  assert.ok(nestedBoxes(view.tree()).some(b => b.props?.background === 'accent' &&
    b.props.paddingY === 'xs' && JSON.stringify(b).includes(notice.text)))
  await view.press({ label: en ? 'Dismiss' : '关闭提示' })
  assert.equal(view.find(notice), null)
  assert.equal(count, 1)
  await view.press({ text: en ? 'Stop chain' : '停止本链' })
  assert.equal(count, 2)
  assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
})

for (const en of [false, true]) test('local user minimum and explicit lock review: ' + en, async () => {
  const language = en ? 'en' : 'zh-CN'
  const snap = lockCard(language)
  const card = snap.active[0]
  const review = { text: en ? 'Review lock' : '核对并解锁' }
  const confirm = { text: en ? 'Confirm unlock' : '确认解锁' }
  let checks = 0, releases = 0
  view = await mount(panelModule, { host: mockHost({ requests: {
    'guard.snapshot': () => snap,
    'guard.reviewLock': ({ id, ref }) => {
      assert.equal(id, card.chain?.id)
      assert.equal(ref.key, card.key)
      return { ticket: 'review-' + ++checks }
    },
    'guard.unlock': ({ id, ticket }) => {
      assert.equal(id, card.chain?.id)
      assert.equal(ticket, 'review-3')
      releases++
      const fresh = { ...card, reauthorization: ticket, directTicket: 'fresh', canAuthorize: true }
      delete fresh.chain
      delete fresh.canReviewLock
      return { ...snap, active: [fresh] }
    }
  } }) })
  assert.ok(!view.find(confirm))
  await view.press(review)
  assert.ok(view.find(confirm))
  await view.press({ text: en ? 'Cancel' : '取消' })
  assert.ok(!view.find(confirm))
  await view.press(review)
  await view.post('guard.updated', lockCard(language, true))
  assert.ok(!view.find(review) && !view.find(confirm))
  assert.ok(view.find({ text: /Near the limit|接近警戒线，无法解锁/ }))
  await view.post('guard.updated', snap)
  assert.equal(releases, 0)
  await view.press({ text: en ? 'Full cards' : '展开卡片' })
  await view.toggle({ label: en ? /^Details · / : /^详情 · / })
  assert.ok(view.find({ text: en ? '1 submitted' : '提交 1 次' }))
  assert.ok(view.find({ text: /已达标（≥2）|Local minimum met/ }))
  assert.ok(view.find({ text: /含项目指令 1 条|Includes 1 project instruction/ }))
  assert.ok(!view.find({ text: /用户 1 轮|User · 1|用户角色 2|User roles 2/ }))
  await view.press(review)
  assert.equal(releases, 0)
  await view.press(confirm)
  assert.equal(releases, 1)
  assert.ok(!view.find(confirm) && !view.find(review))
  assert.ok(view.find({ text: /单任务 · 到限续窗|One task · Continue/ }))
  const stages = { text: en ? 'Stage plan · Start here' : '多阶段 · 本窗开始' }
  assert.ok(view.find(stages))
  await view.press(stages)
  await view.type({ label: en ? 'Approved stages' : '已确认的阶段清单' }, 'Check earlier scope')
  await view.post('guard.updated', { ...snap, active: [{ ...card, chain: undefined, canReviewLock: false,
    canAuthorize: true, directTicket: 'new', reauthorization: 'review-4' }] })
  assert.ok(view.find(stages) && !view.find({ text: /确认并在原窗执行|Confirm and run here/ }))
  await view.post('guard.updated', { ...snap, active: [{ ...card, userRoles: 1, instructionRoles: 0,
    roundStatus: 'below_minimum', agentState: 'waiting', canReviewLock: false }] })
  await view.toggle({ label: en ? /^Details · / : /^详情 · / })
  assert.ok(view.find({ text: /本地用户记录 1\/2 条 · 未达标|Below local minimum/ }))
  assert.ok(!view.find(review))
  assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
})

test('original Chat grant, stop and 3 submissions minus 1 brake render without a false warning', async () => {
  const item = chainCard(), original = makeSnapshot({ active: [item] })
  const chain = { id: 'demo', step: 1, total: 2, count: 0, max: 24, until: NOW + 3600000 }
  const running = { ...item, canAuthorize: false, chain, relayOrigin: 'verified' as const }
  let granted = '', stopped = ''
  view = await mount(panelModule, { host: mockHost({ requests: {
    'guard.snapshot': () => original,
    'guard.authorize': ({ plan }) => { granted = plan; return makeSnapshot({ active: [running] }) },
    'guard.stopChain': ({ id }) => {
      stopped = id
      return makeSnapshot({ active: [{ ...running, chain: { ...chain, issue: '已停止本链' } }] })
    }
  } }) })
  await view.press({ text: '展开卡片' })
  assert.ok(!view.find({ text: /用户记录含|含刹车，需核对|角色证据不足/ }))
  await view.press({ text: '多阶段 · 本窗开始' })
  assert.ok(view.find({ text: '确认并在原窗执行' })?.props.disabled)
  await view.type({ label: '已确认的阶段清单' }, 'parser\nvalidation')
  await view.press({ text: '确认并在原窗执行' })
  assert.equal(granted, 'parser\nvalidation')
  assert.ok(view.find({ text: /连续任务 · 阶段 1\/2/ }))
  await view.press({ text: '停止本链' })
  assert.equal(stopped, 'demo')
  assert.ok(!view.find({ text: '停止本链' }))
  assert.deepEqual([...view.errors,...view.warnings,...view.refusals], [])
})

test('each editable preset keeps its draft across updates and launches only the displayed selection', async () => {
  const snap = makeSnapshot({ settings: { ...DEFAULT_SETTINGS, strictModelAliases: 'lab/strict' } })
  const calls: unknown[] = []
  const host = mockHost({ requests: {
    'guard.snapshot': () => snap,
    'guard.launchTask': request => {
      calls.push(request)
      return { ok: true, terminalCreated: true, promptDelivered: true, terminalId: 'next',
        message: '已启动', snapshot: snap }
    }
  } })
  view = await mount(panelModule, { host })
  await view.press({ text: '新建接力任务' })
  await view.select({ label: '目标工作区' }, 'ws-1')
  const field = (label: string) => view!.find({ label })!.props
  assert.ok(field('推理档位').disabled)
  assert.equal(field('推理档位').value, 'xhigh')
  assert.ok(view.find({ text: '启动 Codex' })?.props.disabled)
  for (const [preset, phrase] of [['handoff', 'HANDOFF.md'], ['feature', '需求'], ['audit', '只读'], ['verify', '验收']]) {
    await view.select({ label: '任务预设' }, preset)
    assert.ok(String(field('任务目标').value).includes(phrase))
    await view.type({ label: '任务目标' }, 'draft-' + preset, { replace: true })
  }
  await view.select({ label: '任务预设' }, 'audit')
  await view.type({ label: '启动模型 ID' }, 'lab/STRICT', { replace: true })
  assert.ok(field('推理档位').disabled)
  await view.type({ label: '启动模型 ID' }, '../invalid', { replace: true })
  assert.ok(field('启动模型 ID').invalid)
  assert.ok(view.find({ text: '启动 Codex' })?.props.disabled)
  await view.type({ label: '启动模型 ID' }, 'lab/general', { replace: true })
  assert.equal(field('推理档位').value, 'auto')
  assert.ok(!field('推理档位').disabled)
  await view.select({ label: '推理档位' }, 'low')
  await view.post('guard.updated', { ...snap, updatedAt: NOW + 1000 })
  assert.equal(field('任务目标').value, 'draft-audit')
  assert.ok(JSON.stringify(view.tree()).includes('不写文件'))
  assert.equal(calls.length, 0)
  await view.press({ text: '启动 Codex' })
  assert.deepEqual(calls, [{ workspaceId: 'ws-1', taskPrompt: 'draft-audit', model: 'lab/general', effort: 'low', preset: 'audit' }])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('failed launch keeps edits and a vanished destination never switches a draft to another workspace', async () => {
  const snapshot = makeSnapshot()
  let calls = 0
  const host = mockHost({ requests: {
    'guard.snapshot': () => snapshot,
    'guard.launchTask': () => { calls++; throw Error('无效的启动请求') }
  } })
  view = await mount(panelModule, { host })
  await view.press({ text: '新建接力任务' })
  await view.select({ label: '目标工作区' }, 'ws-1')
  await view.type({ label: '任务目标' }, 'my draft', { replace: true })
  await view.type({ label: '启动模型 ID' }, 'lab/general', { replace: true })
  await view.press({ text: '启动 Codex' })
  const changed = makeSnapshot({ workspaces: [{ ...snapshot.workspaces[0], id: 'ws-2' }] })
  await view.post('guard.updated', changed)
  await view.post('guard.updated', changed)
  assert.ok(view.find({ text: '启动 Codex' })?.props.disabled)
  assert.equal(view.find({ label: '任务目标' })?.props.value, 'my draft')
  assert.equal(view.find({ label: '启动模型 ID' })?.props.value, 'lab/general')
  assert.equal(calls, 1)
  assert.deepEqual(view.errors, [])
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
  await view.toggle({ label: '守护设置' })
  await view.toggle({ label: '自动守护' })
  assert.ok(JSON.stringify(view.tree()).includes('设置保存失败'))
  await view.post('guard.updated', makeSnapshot())
  assert.ok(JSON.stringify(view.tree()).includes('设置保存失败'))
})

test('CLI launch guidance is local to the form and never submits a background task', async () => {
  let launches = 0
  const snap = makeSnapshot({ settings: { ...DEFAULT_SETTINGS, launchSurface: 'terminal' } })
  view = await mount(panelModule, { host: mockHost({ requests: {
    'guard.snapshot': () => snap,
    'guard.launchTask': () => { launches++; throw Error('unexpected submission') }
  } }) })
  const notice = { type: 'Text', text: /CLI 后台请求.*未落盘/ }
  assert.equal(view.find(notice), null)
  await view.press({ label: '新建接力任务' })
  assert.equal(view.find(notice)?.props.tone, 'warning')
  await view.post('guard.updated', makeSnapshot())
  assert.equal(view.find(notice), null)
  assert.equal(launches, 0)
  assert.deepEqual(view.errors, [])
})

test('exposes the phone report location, launch mode and sync errors in the panel', async () => {
  const snapshot = makeSnapshot({ mobile: 'ready' })
  const changes: unknown[] = []
  view = await mount(panelModule, { host: mockHost({ requests: {
    'guard.snapshot': () => snapshot,
    'guard.setSetting': input => { changes.push(input); return snapshot }
  } }) })
  await view.toggle({ label: '守护设置' })
  const switches = view.findAll({ type: 'Switch' })
  assert.deepEqual(switches.map(s => s.props.label), ['自动守护', '自动开窗接力', '优先原生 Chat', '手机端窗口摘要'])
  const group = nestedBoxes(view.tree()).find(box => box.props?.columns === 1)
  assert.equal(group?.props?.width, '100%')
  assert.equal(group?.props?.align, 'stretch')
  const rows = group?.children?.slice(1) as TreeSnapshot[]
  assert.equal(rows.length, switches.length)
  assert.ok(rows.every(row => row.type === 'Row' && (row.children?.[1] as TreeSnapshot)?.type === 'Badge'))
  assert.equal(view.findAll({ type: 'Badge', text: '已开启' }).length, 4)
  assert.equal(view.find({ type: 'Text', text: /手机摘要 · Codex Relay Guard|本地参考/ }), null)
  await view.toggle({ label: '规则与路径' })
  assert.ok(view.find({ text: /手机可对话/ }))
  assert.ok(view.find({ text: /本地参考/ }))
  await view.toggle({ label: '自动开窗接力' })
  await view.toggle({ label: '优先原生 Chat' })
  await view.toggle({ label: '手机端窗口摘要' })
  assert.deepEqual(changes, [{ key: 'autoRelay', value: false }, { key: 'launchSurface', value: 'terminal' },
    { key: 'mobileReport', value: false }])
  assert.ok(view.find({ text: '手机摘要 · Codex Relay Guard / Status.md' }))
  assert.ok(view.find({ text: '提醒 Alerts.md · 接力 Relays.md' }))
  await view.toggle({ label: '规则与路径' })
  await view.post('guard.updated', makeSnapshot({ mobile: 'partial' }))
  assert.ok(view.find({ text: 'Status.md 可用，请检查提醒或接力文件' }))
  assert.equal(view.find({ text: '提醒 Alerts.md · 接力 Relays.md' }), null)
  await view.post('guard.updated', makeSnapshot({ mobile: 'error',
    settings: { ...DEFAULT_SETTINGS, launchSurface: 'terminal' } }))
  assert.ok(view.find({ text: '手机摘要更新失败，请核对目录和文件' }))
  await view.toggle({ label: '规则与路径' })
  assert.ok(view.find({ text: '新窗口用 CLI' }))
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
  await view.select({ label: '目标工作区' }, 'ws-1')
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
  const notice = { text: '用户角色证据不足' }
  const confirm = { text: '请核对原会话，仅在有真实开发任务时继续。' }
  const host = mockHost({ requests: {
    'guard.snapshot': () => makeSnapshot({ active: [item] }),
    'guard.dismissInterrupted': ({ key, lastEventAt }) => {
      assert.equal(key, item.key)
      assert.equal(lastEventAt, NOW)
      return makeSnapshot()
    }
  } })
  view = await mount(panelModule, { host })
  await view.press({ text: '展开卡片' })
  await view.toggle({ label: /^详情 · / })
  assert.ok(view.find({ text: '提交 1 次' }))
  assert.ok(view.find({ text: '助手 15 轮' }))
  assert.ok(view.find(notice))
  assert.equal(view.find(confirm), null)

  await view.post('guard.updated', makeSnapshot({
    finished: [{ ...item, userTurns: 2, rounds: 14, agentState: 'done' }]
  }))
  assert.ok(view.find({ text: '待跟进 · 轮数未达标 (1)' }))
  assert.ok(view.find({ text: '助手 14 轮' }))
  assert.ok(view.find({ text: '助手差 1 轮' }))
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
    'guard.locate': ({ key }) => { focused.push(key.slice(5)); return { focused: true, message: '已定位' } }
  } })
  view = await mount(panelModule, { host })
  await view.press({ text: '展开卡片' })
  assert.ok(view.find({ text: '待核对窗口 · 4' }))
  assert.ok(view.find({ text: '其中已结束 1 · 每 5 秒' }))
  assert.ok(view.find({ text: '运行中 · 估算 · 用户角色证据不足 · 助手差 5 轮' }))
  assert.ok(view.find({ text: '已结束 · 缺 1 个工具返回 · 用户角色证据不足 · 助手差 1 轮' }))
  assert.ok(view.find({ text: '运行中 · 终极刹车已发 · 含刹车，需核对用户轮' }))
  assert.equal(view.find({ text: '运行中 · 尚未匹配' }), null)
  await view.press({ text: '查看全部 4 个窗口' })
  await view.post('guard.updated', snapshot)
  assert.ok(view.find({ text: '运行中 · 尚未匹配' }))
  await view.press({ label: '定位待核对窗口 demo-app CLI · window' })
  assert.deepEqual(focused, ['window'])
  await view.press({ text: '收起列表' })
  await view.post('guard.updated', makeSnapshot({
    active: [{ ...item, userTurns: 2, rounds: 16, roundStatus: 'in_range' }]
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
          settings: { ...activeSnap.settings, enabled: Boolean(input.value) }
        })
      }
    }
  })

  view = await mount(panelModule, { host })
  await view.press({ text: '展开卡片' })
  assert.ok(view.find({ text: 'demo-app' }))
  await view.toggle({ label: /^详情 · / })
  assert.ok(view.find({ text: '提交 2 次' }))
  assert.ok(view.find({ text: '助手 38 轮' }))
  assert.ok(view.find({ text: '工具 35 次' }))
  assert.equal(view.find({ text: '用户角色证据不足' }), null)
  assert.ok(view.find({ text: '110K/180K' }))

  await view.press({ text: '刹车' })
  assert.equal(brakedKey, 'term:t-1')
  assert.ok(view.find({ text: '收尾中' }))

  await view.press({ label: '忽略窗口 demo-app' })
  assert.deepEqual(toggledIgnore, { key: 'term:t-1', ignored: true })

  await view.toggle({ label: '守护设置' })
  await view.toggle({ label: '自动守护' })
  assert.deepEqual(settingChanged, { key: 'enabled', value: false })
  assert.ok(view.find({ label: '自动开窗接力' })?.disabled)
  assert.ok(view.find({ type: 'Badge', text: '已关闭' }))
  assert.equal(view.find({ type: 'Badge', text: '已暂停' })?.props.tone, 'neutral')

  // Worker pushes a live update event
  await view.post(
    'guard.updated',
    makeSnapshot({
      active: [
        {
          ...activeSnap.active[0],
          health: 'stalled',
          healthReason: '已持续 6 分钟无新进展，请核对原窗口'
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
  for (const text of ['估算达标', '▾', '67%']) assert.ok(view.find({ text }))
  assert.equal(view.find({ text: '2/3 场' }), null)
  assert.equal(view.find({ text: '用户角色证据不足' }), null)
  await view.press({ type: 'ListItem' })
  for (const text of ['估算合规', '2/3 场', '本地近 6 场 · 可判定 3 场', '达标 2 场', '未达标 1 场', '未达标原因',
    '用户角色证据不足', '工具结果缺失', '存疑 3 场 · 不计入分母', '存疑原因',
    '此前曾中断或出错', '本轮有报错']) assert.ok(view.find({ text }), text)
  await view.toggle({ testId: 'strict-history' })
  assert.ok(view.find({ text: '近 6 场均按当前规则复核，含存疑场次，不受统计起点影响。' }))
  await view.toggle({ testId: 'strict-history' })
  await view.post('guard.updated', makeSnapshot({ metrics: sampleMetrics('error', 'interrupted') }))
  assert.ok(view.find({ text: '全部存疑' }))
  assert.ok(view.find({ text: '暂无可判定样本' }))
  assert.equal(view.find({ text: '0%' }), null)
  assert.equal(view.find({ text: '用户角色证据不足' }), null)
  await view.post('guard.updated', makeSnapshot({ metrics: sampleMetrics(null, null, null) }))
  assert.ok(view.find({ text: '100%' }))
  assert.ok(view.find({ text: '达标 3 场' }))
  assert.equal(view.find({ text: '存疑原因' }), null)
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
  assert.ok(view.find({ text: '1/2 场' }))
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
  assert.ok(view.find({ text: '用户角色证据不足' }))
  await view.press({ text: '恢复默认统计' })
  assert.ok(view.find({ text: '2/3 场' }))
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
  await view.press({ text: '展开卡片' })
  assert.ok(view.find({ text: '—' }))
  await view.post('guard.updated', makeSnapshot({ active: [item],
    metrics: { ...sampleMetrics(null, null, 'fewUsers'), cachePct: 82, tokensPerSecond: 39.8 } }))
  await view.press({ type: 'ListItem' })
  for (const text of ['82%', '39.8', '100%', '2/2 场']) assert.ok(view.find({ text }))
  await view.press({ text: '刹车' })
  assert.equal(pressed, true)
  assert.deepEqual(view.warnings, [])
})

test('window totals count ended action cards and ignored live rows consistently with filters', async () => {
  const snap = manyWindows(6)
  Object.assign(snap.active[0], { agentState: 'done', health: 'interrupted' })
  const ended = snap.active.pop()!
  snap.finished = [{ ...ended, agentState: 'done', roundStatus: 'below_minimum', stateStartedAt: snap.updatedAt - 1000 }]
  view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => snap } }) })
  assert.ok(view.find({ text: '活跃 4 · 已结束 2 · 其中忽略 1' }))
  assert.ok(view.find({ text: /其中忽略 1/ }))
  await view.press({ text: '筛选' })
  for (const [filter, count] of [['active', 4], ['finished', 2]] as const) {
    await view.select({ label: '窗口筛选' }, filter)
    assert.equal(view.findAll({ label: /^展开窗口 / }).length, count)
    assert.ok(view.find({ text: '本页 ' + count + ' · 匹配 ' + count + ' / 6' }))
    assert.ok(view.find({ text: '活跃 4 · 已结束 2 · 其中忽略 1' }))
  }
  await view.type({ label: '搜索窗口' }, 'missing')
  assert.ok(view.find({ text: '本页 0 · 匹配 0 / 6' }))
  assert.ok(view.find({ text: /未显示.*高风险/ }))
})

test('stalled windows never say running in review, detail or compact view', async () => {
  const snap = sixWindows()
  const item = { ...snap.active[0], health: 'stalled' as const, healthReason: '已持续 6 分钟无新进展，请核对原窗口' }
  view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => makeSnapshot({ active: [item] }) } }) })
  assert.ok(!JSON.stringify(view.tree()).includes('运行中'))
  await view.post('guard.updated', { ...snap, active: snap.active.map(s => ({ ...s, health: item.health,
    healthReason: item.healthReason })) })
  assert.equal(view.findAll({ text: item.healthReason }).length, 6)
  await view.press({ label: view.findAll({ label: /^展开窗口 / })[0].label! })
  assert.ok(!JSON.stringify(view.tree()).includes('运行中'))
})

for (const width of [280, 320, 340, 400]) {
  for (const language of ['zh-CN', 'en'] as const) for (const theme of ['light', 'dark'] as const) {
    test('six starting windows and mixed risks · ' + [width, language, theme].join(' / '), async () => {
      const snap = sixWindows(false, language)
      view = await mount({
        setup: panelModule.setup,
        default: () => <Box width={width} minWidth={0}>{panelModule.default()}</Box>
      }, { theme, host: mockHost({ requests: { 'guard.snapshot': () => snap } }) })
      const en = language === 'en'
      const filter = en ? 'Filter windows' : '窗口筛选'
      const expand = en ? /^Expand window / : /^展开窗口 /
      assert.equal(view.find({ label: filter }), null)
      await view.press({ text: en ? 'Filter' : '筛选' })
      const controls = nestedBoxes(view.tree()).find(b => (b.children?.[0] as TreeSnapshot)?.props?.label === filter)
      assert.equal(controls?.props?.direction, 'column')
      assert.equal(controls?.props?.width, '100%')
      assert.equal(controls?.props?.align, 'stretch')
      assert.equal(view.findAll({ label: expand }).length, 6)
      assert.equal(view.findAll({ type: 'Progress' }).length, 12)
      assert.equal(view.findAll({ type: 'Progress' }).filter(p => p.props.value === 100).length, 0)
      assert.ok(view.findAll({ type: 'Separator' }).length >= 6)
      const shortage = en ? /more assistant rounds|Insufficient user roles/ : /助手差|用户角色证据不足/
      assert.ok(!shortage.test(JSON.stringify(view.tree())))
      assert.ok(view.findAll({ text: en ? 'Running' : '运行中' }).every(s => s.props.tone === 'neutral'))
      await view.select({ label: filter }, 'attention')
      assert.ok(view.find({ text: en ? 'No matching windows' : '没有匹配的窗口' }))
      await view.select({ label: filter }, 'all')
      const first = snap.active[0]
      const meters = () => nestedBoxes(view!.tree()).filter(b => b.props?.columns === 2 &&
        JSON.stringify(b).includes('"type":"Progress"'))
      assert.equal(meters().length, 6)
      assert.ok(meters().every(b => b.props?.minWidth === 0 && b.props.width === '100%'))
      assert.equal(view.find({ text: '1/75' })?.props.weight, 'semibold')
      assert.equal(view.find({ text: '4K/180K' })?.props.size, 'sm')
      await view.press({ label: view.findAll({ label: expand })[0].label! })
      assert.equal(view.findAll({ text: first.project, type: 'Text' }).length,
        snap.active.filter(s => s.project === first.project).length)
      assert.equal(meters().length, 6)
      assert.ok(!shortage.test(JSON.stringify(view.tree())))
      await view.toggle({ label: en ? /^Details · / : /^详情 · / })
      assert.ok(shortage.test(JSON.stringify(view.tree())))
      await view.toggle({ label: en ? /^Details · / : /^详情 · / })
      assert.ok(!shortage.test(JSON.stringify(view.tree())))
      await view.press({ label: en ? /^Collapse window / : /^收起窗口 / })
      await view.post('guard.updated', sixWindows(true, language))
      assert.ok(view.findAll({ label: expand })[0].label!.endsWith('000005'))
      assert.ok(view.find({ text: en ? /250K reached/ : /已达 250K/ }))
      assert.ok(view.find({ text: en ? /Missing tool results/ : /缺 1 个工具返回/ }))
      assert.ok(view.find({ text: en ? /Waiting for host/ : /等待宿主结束/ }))
      await view.press({ label: view.findAll({ label: expand })[0].label! })
      assert.equal(view.find({ label: en ? /^Details · / : /^详情 · / })?.props.open, false)
      assert.ok(view.find({ text: en ? /250K limit reached/ : /已达 250K 上限/ }))
      assert.equal(view.find({ text: en ? 'Stop' : '刹车' })?.disabled, true)
      assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
    })
  }
}

for (const count of [1, 4, 5]) test('compact list by default, filters from five windows · ' + count, async () => {
  const snap = manyWindows(count)
  view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => snap } }) })
  assert.equal(view.findAll({ label: /^展开窗口 / }).length, count)
  assert.equal(view.find({ label: '搜索窗口' }), null)
  assert.equal(!!view.find({ text: '筛选' }), count >= 5)
  assert.equal(!!view.find({ text: '展开卡片' }), count < 5)
  assert.equal(view.findAll({ type: 'Progress' }).length, count * 2)
  assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
})

for (const fullCards of [true, false]) test('old cards leave both desktop layouts, retaining history and valid actions · ' + fullCards, async () => {
  const snap = standby('zh-CN')
  const old = snap.finished[0]
  const recent = { ...old, stateStartedAt: snap.updatedAt - 179999 }
  const before = { ...snap, finished: [recent, snap.finished[1]] }
  view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => before } }) })
  if (fullCards) {
    await view.press({ text: '展开卡片' })
    assert.ok(view.find({ text: '近期结束 · 状态记录' }))
  }
  assert.ok(view.find({ text: '活跃 0 · 已结束 1' }))
  await view.post('guard.updated', { ...before, updatedAt: snap.updatedAt + 1 })
  assert.ok(view.find({ text: '待命' }))
  assert.ok(view.find({ label: '暂无活跃 Codex 窗口' }))
  assert.ok(view.find({ text: '最近接力记录 (30)' }))
  assert.equal(view.find({ text: 'relay-1' }), null)
  await view.press({ text: '全部记录' })
  assert.ok(view.find({ text: 'relay-1' }))
  await view.press({ text: '收起记录' })
  assert.equal(view.find({ text: /近期结束 ·|待核对窗口 ·|活跃 0 ·/ }), null)
  assert.equal(view.findAll({ label: /^展开窗口 / }).length, 0)
  assert.equal(view.find({ text: '多阶段 · 本窗开始' }), null)
  await view.toggle({ label: '可授权的已结束窗口 (1)' })
  await view.press({ text: '多阶段 · 本窗开始' })
  await view.type({ label: '已确认的阶段清单' }, 'keep my plan')
  await view.post('guard.updated', { ...before, updatedAt: snap.updatedAt + 2000 })
  assert.equal(view.find({ label: '已确认的阶段清单' })?.props.value, 'keep my plan')
  await view.post('guard.updated', snap)
  assert.equal(view.find({ label: '已确认的阶段清单' }), null)
  await view.toggle({ label: '待跟进 (1)' })
  assert.ok(view.find({ text: '清除跟进' }))
  await view.post('guard.updated', { ...snap, active: [{ ...old, agentState: 'working' }], finished: [] })
  assert.equal(view.find({ label: '暂无活跃 Codex 窗口' }), null)
  assert.equal(view.find({ label: '已确认的阶段清单' }), null)
  assert.ok(view.find({ text: '活跃 1 · 已结束 0' }))
  assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
})

test('historical pauses collapse to a review, confirmation leaves the relay history alone', async () => {
  const snap = standby('zh-CN', true)
  const archived = { ...snap.finished[0], canAuthorize: false, warned: true, reviewId: 'old',
    chain: { id: 'stopped', step: 1, total: 2, count: 0, max: 24, until: NOW, issue: '连续任务暂停' } }
  snap.active = [archived]
  snap.finished = []
  const calls: string[] = []
  view = await mount(panelModule, { host: mockHost({ requests: {
    'guard.snapshot': () => snap,
    'guard.acknowledgeReview': ({ id }) => { calls.push(id); return { ...snap, reviews: [] } }
  } }) })
  assert.ok(view.find({ text: '待核对记录 (1)' }))
  assert.equal(view.find({ text: '连续任务暂停' }), null)
  await view.press({ text: '查看核对记录' })
  assert.ok(view.find({ text: '连续任务暂停' }))
  await view.press({ text: '已核对' })
  assert.deepEqual(calls, ['old'])
  assert.equal(view.find({ text: /待核对记录/ }), null)
  assert.ok(view.find({ text: '待命' }))
  assert.ok(view.find({ text: '最近接力记录 (30)' }))
  assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
})

test('retirement resets filters and never hides pending handoffs or incomplete inventory', async () => {
  const snap = standby('zh-CN')
  const rows = Array.from({ length: 5 }, (_, i) => ({ ...snap.finished[0], key: String(i), canAuthorize: false }))
  snap.finished = rows
  const early = { ...snap, updatedAt: snap.updatedAt - 90000 }
  view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => early } }) })
  await view.press({ text: '筛选' })
  await view.type({ label: '搜索窗口' }, 'unmatched')
  await view.post('guard.updated', snap)
  assert.ok(view.find({ label: '暂无活跃 Codex 窗口' }))
  assert.equal(view.find({ text: '筛选' }), null)
  await view.post('guard.updated', { ...snap, lastError: 'partial' })
  assert.equal(view.findAll({ label: /^展开窗口 / }).length, 5)
  await view.post('guard.updated', { ...snap, active: [
    { ...rows[0], health: 'braked', warned: true },
    { ...rows[1], chain: { id: 'live', step: 1, total: 1, count: 0, max: 20, until: NOW } },
    { ...rows[2], agentState: 'blocked' }, { ...rows[3], agentState: 'waiting' }
  ], finished: [rows[4]] })
  assert.ok(view.find({ text: '活跃 2 · 已结束 2' }))
  assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
})

function dispatchSample(language: 'zh-CN' | 'en') {
  const project = 'demo-api'
  const card = { ...manyWindows(1).active[0], project, branch: 'main', workspaceId: 'ws-1',
    agentState: 'done' as const, followUp: true, rounds: 6, dispatchTicket: 'turn-1', roundStatus: 'below_minimum' as const }
  return makeSnapshot({ settings: { ...DEFAULT_SETTINGS, language }, finished: [card], workspaces: [
    { id: 'ws-1', label: 'demo-api (main)', project, branch: 'main', path: '/example/a-long-folder-name/demo-api', dispatchStamp: 'one' },
    { id: 'ws-2', label: 'demo-web (dev)', project: 'demo-web', branch: 'dev', path: '/example/demo-web', dispatchStamp: 'two' }
  ] })
}

for (const [language, width, theme] of [['zh-CN', 280, 'dark'], ['en', 280, 'light'], ['en', 320, 'dark'], ['zh-CN', 320, 'light']] as const) {
  test('smart dispatch is folded, narrow, bilingual and explicit · ' + [language, width, theme].join('/'), async () => {
    const en = language === 'en'
    const snap = dispatchSample(language)
    const submitted: unknown[] = []
    const host = mockHost({ requests: {
      'guard.snapshot': () => snap,
      'guard.dispatch': request => {
        submitted.push(request)
        return { status: 'sent', message: 'accepted', snapshot: snap }
      }
    } })
    view = await mount({ setup: panelModule.setup, default: () =>
      <Box width={width} minWidth={0}>{panelModule.default()}</Box> }, { host, theme })
    const field = { label: en ? 'Prompt' : '提示词' }
    const dest = { label: en ? 'Destination' : '派发工作区' }
    const launch = { text: en ? 'Confirm new session' : '确认新开并发送' }
    const follow = { text: en ? 'Confirm follow-up' : '确认续接原窗' }
    assert.equal(view.find(field), null)
    await view.press({ label: en ? 'Smart dispatch' : '智能派发' })
    const box = nestedBoxes(view.tree()).find(b => (b.children?.[0] as TreeSnapshot)?.props?.label === field.label)
    assert.equal(box?.props?.width, '100%')
    assert.equal(box?.props?.align, 'stretch')
    assert.ok(view.find(launch)?.props.disabled)
    await view.type(field, 'demo-api fix the parser', { replace: true })
    assert.equal(view.find(dest)?.props.value, 'ws-1')
    assert.ok(view.find({ text: en ? 'Unique match' : '唯一命中' }))
    assert.ok(view.find({ text: en ? /6 rounds \/ 32K/ : /6 轮 \/ 32K/ }))
    assert.equal(view.find(follow)?.props.disabled, false)
    const mode = { label: en ? 'Start mode' : '启动方式' }
    assert.equal(view.find(mode), null)
    await view.type(field, 'demo-api compare demo-web', { replace: true })
    assert.ok(view.find({ text: en ? /2 matches/ : /命中 2 个工作区/ }))
    assert.equal(view.find(dest)?.props.value, '')
    assert.ok(view.find(launch)?.props.disabled)
    await view.select(dest, 'ws-2')
    assert.equal(view.find(launch)?.props.disabled, false)
    assert.equal(view.find(mode)?.props.value, 'direct')
    await view.select(mode, 'plan')
    await view.type(field, 'add regression tests', { replace: true })
    assert.ok(view.find({ text: en ? /No project matched/ : /未命中项目/ }))
    assert.equal(view.find(dest)?.props.value, '')
    assert.ok(view.find(launch)?.props.disabled)
    await view.select(dest, 'ws-1')
    assert.deepEqual(submitted, [])
    await view.press(follow)
    assert.deepEqual(submitted, [{ prompt: 'add regression tests', manual: true, workspaceId: 'ws-1', route: 'turn-1', stamp: 'one' }])
    assert.equal(view.find(field), null)
    assert.ok(view.find({ text: 'accepted' }))
    assert.deepEqual([...view.errors,...view.warnings,...view.refusals], [])
  })
}

const pastChat = { chatId: 'aaaaaaaa-1111-4111-8111-000000000001',
  threadId: 'bbbbbbbb-1111-4111-8111-000000000002', ticket: 'proof', title: 'Parser tests',
  rounds: 24, contextTokens: 48000, completedAt: NOW, model: 'gpt-6.3-astra' }

for (const [en, byId, width] of [[false, false, 280], [true, true, 320], [false, true, 320], [true, false, 280]] as const) {
  test('review existing Chat without defaulting or starting a new task · ' + [en, byId, width].join('/'), async () => {
    const snap = dispatchSample(en ? 'en' : 'zh-CN')
    snap.finished = []
    const queries: unknown[] = [], sent: unknown[] = []
    const host = mockHost({ requests: {
      'guard.snapshot': () => snap,
      'guard.dispatchHistory': query => { queries.push(query); return { choices: [{ ...pastChat, closed: byId }], message: '' } },
      'guard.dispatch': req => { sent.push(req); return { status: 'sent', message: 'accepted', snapshot: snap } }
    } })
    view = await mount({ setup: panelModule.setup, default: () =>
      <Box width={width} minWidth={0}>{panelModule.default()}</Box> }, { host, theme: byId ? 'light' : 'dark' })
    const prompt = 'demo-api verify the parser fix'
    const field = { label: en ? 'Chat ID or threadId' : 'Chat ID 或 threadId' }
    const confirm = { text: en ? 'Confirm follow-up' : '确认续接原窗' }
    await view.press({ label: en ? 'Smart dispatch' : '智能派发' })
    await view.type({ label: en ? 'Prompt' : '提示词' }, prompt)
    assert.deepEqual(queries, [])
    await view.select({ label: en ? 'Send to' : '投递方式' }, 'history')
    assert.deepEqual(queries, [{ workspaceId: 'ws-1', stamp: 'one' }])
    assert.equal(view.find({ label: en ? 'Start mode' : '启动方式' }), null)
    assert.ok(view.find({ text: en ? 'Choose a Chat' : '请选择原会话' })?.props.disabled)
    assert.equal(view.find(field)?.props.value, '')
    await view.type(field, pastChat.threadId.slice(-8))
    assert.ok(view.find(field)?.props.invalid)
    assert.equal(view.find(confirm), null)
    if (byId) await view.type(field, '  ' + pastChat.threadId.toUpperCase() + '  ', { replace: true })
    else await view.select({ label: en ? 'Eligible Chats' : '可续接的 Chat' }, pastChat.chatId)
    assert.ok(view.find({ text: /Parser tests/ }))
    assert.equal(!!view.find({ text: en ? /tab may stay closed/ : /标签可能保持关闭/ }), byId)
    assert.ok(view.find({ text: en ? '24 rounds / 48K' : '24 轮 / 48K' }))
    assert.equal(view.find(confirm)?.props.disabled, false)
    assert.deepEqual(sent, [])
    await view.press(confirm)
    const { chatId, threadId, ticket } = pastChat
    assert.deepEqual(sent, [{ prompt, workspaceId: 'ws-1', manual: false, stamp: 'one', route: 'history',
      history: { chatId, threadId, ticket } }])
    assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
  })
}

test('history selection does not leak to another workspace or fall back after a lookup failure', async () => {
  const snap = dispatchSample('en')
  let queries = 0
  view = await mount(panelModule, { host: mockHost({ requests: {
    'guard.snapshot': () => snap,
    'guard.dispatchHistory': () => {
      if (++queries > 1) throw Error('private host detail')
      return { choices: [pastChat], message: '' }
    }
  } }) })
  await view.press({ label: 'Smart dispatch' })
  await view.type({ label: 'Prompt' }, 'demo-api validate')
  await view.select({ label: 'Send to' }, 'history')
  await view.type({ label: 'Chat ID or threadId' }, pastChat.chatId)
  assert.equal(view.find({ text: 'Confirm follow-up' })?.props.disabled, false)
  await view.type({ label: 'Prompt' }, 'demo-web validate', { replace: true })
  assert.equal(view.find({ label: 'Send to' })?.props.value, 'history')
  assert.equal(view.find({ text: 'Confirm new session' }), null)
  assert.ok(!JSON.stringify(view.tree()).includes(pastChat.chatId))
  await view.press({ text: 'Check again' })
  assert.ok(view.find({ text: /Unverified inventory/ }))
  assert.ok(!JSON.stringify(view.tree()).includes('private host detail'))
  assert.ok(view.find({ text: 'Choose a Chat' })?.props.disabled)
  await view.post('guard.updated', { ...snap, workspaces: [{ ...snap.workspaces[1], dispatchStamp: 'changed' }] })
  assert.equal(view.find({ label: 'Chat ID or threadId' }), null)
  assert.ok(view.find({ text: 'Choose a Chat' })?.props.disabled)
  assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
})

for (const dispatch of [false, true]) test('plan review is opt-in for one launch only · dispatch ' + dispatch, async () => {
  const snap = dispatchSample('zh-CN')
  const calls: unknown[] = []
  const host = mockHost({ requests: {
    'guard.snapshot': () => snap,
    'guard.dispatch': req => { calls.push(req); return { status: 'sent', snapshot: snap, message: 'ok' } },
    'guard.launchTask': req => {
      calls.push(req)
      return { ok: true, promptDelivered: true, terminalCreated: false, terminalId: null, snapshot: snap, message: 'ok' }
    }
  } })
  view = await mount(panelModule, { host })
  const mode = { label: '启动方式' }
  for (const plan of [true, false]) {
    await view.press({ label: dispatch ? '智能派发' : '新建接力任务' })
    if (!dispatch) await view.select({ label: '目标工作区' }, 'ws-2')
    const goal = plan ? 'demo-web 先汇报方案' : 'demo-web 请直接实施，无需二次确认'
    await view.type({ label: dispatch ? '提示词' : '任务目标' }, goal, { replace: true })
    assert.equal(view.find(mode)?.props.value, 'direct')
    if (plan) await view.select(mode, 'plan')
    await view.post('guard.updated', snap)
    assert.equal(view.find(mode)?.props.value, plan ? 'plan' : 'direct')
    await view.press({ text: dispatch ? '确认新开并发送' : '启动 Codex' })
    const request = calls.at(-1) as { prompt?: string; taskPrompt?: string; planFirst?: boolean; continuous?: boolean }
    assert.equal(request.prompt ?? request.taskPrompt, goal)
    assert.equal(request.planFirst, plan || undefined)
    assert.equal(request.continuous, undefined)
  }
  assert.equal(calls.length, 2)
  assert.deepEqual([...view.errors, ...view.warnings, ...view.refusals], [])
})

test('dispatch never silently substitutes a refreshed route, and a lost reply keeps the draft without replay', async () => {
  const snap = dispatchSample('en')
  let count = 0
  view = await mount(panelModule, { host: mockHost({ requests: {
    'guard.snapshot': () => snap,
    'guard.dispatch': () => { count++; throw Error('synthetic private draft') }
  } }) })
  await view.press({ label: 'Smart dispatch' })
  const field = { label: 'Prompt' }
  const send = { text: 'Confirm new session' }
  await view.type(field, 'demo-api test')
  await view.post('guard.updated', { ...snap, finished: [], active: [{ ...snap.finished[0], agentState: 'working' }],
    workspaces: [{ ...snap.workspaces[0], dispatchStamp: 'changed' }] })
  assert.ok(view.find({ text: /Workspace or session changed/ }))
  assert.ok(view.find(send)?.props.disabled)
  assert.equal(view.find(field)?.props.value, 'demo-api test')
  await view.select({ label: 'Destination' }, 'ws-1')
  assert.ok(view.find({ text: /1 running/ }))
  await view.press(send)
  assert.equal(count, 1)
  assert.equal(view.find(field)?.props.value, 'demo-api test')
  assert.ok(view.find(send)?.props.disabled)
  assert.ok(view.find({ text: /Delivery uncertain/ }))
  assert.ok(!JSON.stringify(view.tree()).includes('synthetic private draft'))
  assert.deepEqual([...view.errors,...view.warnings,...view.refusals], [])
})

test('dispatch ambiguity never picks the first Chat, including after editing the prompt', async () => {
  const snap = dispatchSample('zh-CN')
  snap.finished.push({ ...snap.finished[0], key: 'second', sessionId: 'two', rolloutId: 'two', dispatchTicket: 'turn-2' })
  view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => snap } }) })
  await view.press({ label: '智能派发' })
  const prompt = { label: '提示词' }, route = { label: '投递方式' }
  await view.type(prompt, 'demo-api')
  assert.ok(view.find({ label: '派发工作区' })?.props.disabled)
  assert.equal(view.find(route)?.props.value, '')
  assert.ok(view.find({ text: '请选择投递方式' })?.props.disabled)
  await view.select(route, 'turn-2')
  assert.equal(view.find({ text: '确认续接原窗' })?.props.disabled, false)
  await view.select(route, 'new')
  assert.equal(view.find({ text: '确认新开并发送' })?.props.disabled, false)
  await view.type(prompt, ' change')
  assert.equal(view.find(route)?.props.value, '')
  await view.type(prompt, 'demo-api ' + 'a'.repeat(2001), { replace: true })
  assert.ok(view.find(prompt)?.props.invalid)
  assert.ok(view.find({ text: /最多 2000 字/ }))
  assert.deepEqual([...view.errors,...view.warnings,...view.refusals], [])
})

function nestedBoxes(node: TreeSnapshot | string | null): TreeSnapshot[] {
  if (!node || typeof node === 'string') return []
  return [...(node.type === 'Box' ? [node] : []), ...(node.children ?? []).flatMap(nestedBoxes)]
}

for (const count of [16, 32]) {
  test('compact windows stay distinguishable and risk-first at ' + count, async () => {
    const snap = manyWindows(count)
    const refs: unknown[] = []
    const width = count === 16 ? 320 : 280
    view = await mount({
      setup: panelModule.setup,
      default: () => <Box width={width} minWidth={0}>{panelModule.default()}</Box>
    }, { theme: count === 16 ? 'light' : 'dark', host: mockHost({ requests: {
      'guard.snapshot': () => snap,
      'guard.locate': ref => { refs.push(ref); return { focused: true, message: '已定位' } }
    } }) })
    await view.press({ text: '筛选' })
    const root = view.tree()
    assert.ok(root && typeof root !== 'string' && root.type === 'Box' && root.props?.width === width)
    const controls = nestedBoxes(root).find(g => g.props?.direction === 'column' && g.props.width === '100%' &&
      (g.children?.[0] as TreeSnapshot)?.type === 'Select')
    assert.ok(controls)
    const fields = (controls.children ?? []).filter((b): b is TreeSnapshot => typeof b !== 'string')
    assert.equal(controls.props?.align, 'stretch')
    assert.equal(controls.props?.minWidth, 0)
    assert.deepEqual(fields.map(b => b.type), ['Select', 'Input'])
    const labels = () => view!.findAll({ type: 'IconButton', label: /^展开窗口 / }).map(b => b.label!)
    const initial = labels()
    assert.equal(new Set(initial).size, count)
    assert.ok(initial.slice(0, 2).every(label => /000012|000016/.test(label)))
    assert.equal(view.find({ text: /待核对窗口 ·/ }), null)
    const meterCount = 2 * (count - 1) // the pending log has no verified readings
    assert.equal(view.findAll({ type: 'Progress' }).length, meterCount)
    for (const issue of ['已达 250K，勿续发', '曾偏离 xhigh', '缺 2 个工具返回', '需人工收尾', '疑似停滞'])
      assert.ok(JSON.stringify(view.tree()).includes(issue), issue)
    const reversed = snap.active.slice().reverse().map(s => ({ ...s, contextTokens: s.contextTokens + 5 }))
    await view.post('guard.updated', { ...snap, active: reversed })
    assert.deepEqual(labels(), initial)
    await view.press({ label: /^展开窗口 .*Chat · 000007$/ })
    await view.toggle({ label: /^详情 · / })
    assert.ok(view.find({ text: '严格 · gpt-6.3-astra · xhigh' }))
    assert.ok(view.find({ text: '累计 7 分 · 缓存 83%' }))
    await view.press({ label: /^展开窗口 .*CLI · 000006$/ })
    assert.equal(view.findAll({ type: 'Progress' }).length, meterCount)
    assert.equal(view.findAll({ label: /上下文进度$/ }).length, 1)
    await view.toggle({ label: /^详情 · / })
    assert.ok(view.find({ text: '通用 · local/sample · medium' }))
    assert.equal(view.find({ text: '累计 7 分 · 缓存 83%' }), null)
    await view.press({ label: /^定位 .*CLI · 000006$/ })
    await view.press({ label: /^定位 .*Chat · 000007$/ })
    assert.deepEqual(refs.map(ref => (ref as { key: string }).key), ['term:term-000006', 'sess:thread-000007'])
    const tree = JSON.stringify(view.tree())
    assert.ok((tree.match(/"type":/g) ?? []).length < 5000)
    assert.ok(encodeURIComponent(tree).replace(/%../g, 'x').length < 512 * 1024)
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
  })
}

test('a live refresh keeps filters and only the original expanded task, with a way back to hidden alerts', async () => {
  const snap = manyWindows(32)
  view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => snap } }) })
  await view.press({ text: '筛选' })
  await view.select({ label: '窗口筛选' }, 'chat')
  await view.type({ label: '搜索窗口' }, 'TOPIC/000007')
  assert.equal(view.findAll({ label: /^展开窗口 / }).length, 1)
  assert.ok(view.find({ text: /未显示.*高风险/ }))
  await view.press({ label: /^展开窗口 .*000007$/ })
  const items = snap.active.map(s => ({ ...s, lastEventAt: s.lastEventAt + 1, rounds: 33 }))
  await view.toggle({ label: /^详情 · / })
  await view.post('guard.updated', { ...snap, active: items })
  assert.ok(view.find({ text: '助手 33 轮' }))
  assert.equal(view.valueOf({ label: '窗口筛选' }), 'chat')
  await view.post('guard.updated', { ...snap, active: items.map(s => ({ ...s, stateStartedAt: NOW + 100 })) })
  assert.equal(view.find({ text: '助手 33 轮' }), null)
  await view.type({ label: '搜索窗口' }, 'no-such-window', { replace: true })
  assert.ok(view.find({ text: '没有匹配的窗口' }))
  await view.press({ text: '清除筛选' })
  assert.equal(view.findAll({ label: /^展开窗口 / }).length, 32)
  await view.select({ label: '窗口筛选' }, 'attention')
  assert.ok(view.find({ label: /^展开窗口 .*000012$/ }))
  assert.equal(view.find({ label: /^展开窗口 .*000001$/ }), null)
  await view.post('guard.updated', { ...snap, active: items.slice(0, 4) })
  assert.equal(view.find({ label: '搜索窗口' }), null)
  assert.equal(view.findAll({ type: 'Progress' }).length, 8)
  await view.post('guard.updated', snap)
  await view.press({ text: '筛选' })
  assert.equal(view.valueOf({ label: '窗口筛选' }), 'all')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
})

test('large lists bound the live tree and keep ended follow-ups searchable without duplicating cards', async () => {
  const snap = manyWindows(80)
  const closed = snap.active.pop()!
  snap.finished = [{ ...closed, agentState: 'done', title: 'archived example', followUp: true,
    userTurns: 1, roundStatus: 'below_minimum', detached: true }]
  view = await mount(panelModule, { host: mockHost({ requests: { 'guard.snapshot': () => snap } }) })
  assert.ok(view.find({ text: '1 / 2' }))
  assert.equal(view.findAll({ label: /^展开窗口 / }).length, 40)
  assert.equal(view.find({ text: '清除跟进' }), null)
  await view.press({ text: '下一页' })
  assert.ok(view.find({ text: '2 / 2' }))
  assert.ok(view.find({ text: /未显示.*高风险/ }))
  await view.press({ text: '筛选' })
  await view.select({ label: '窗口筛选' }, 'follow')
  assert.equal(view.findAll({ label: /^展开窗口 / }).length, 1)
  assert.equal(view.find({ label: /^定位 / }), null)
  await view.press({ label: /^展开窗口 .*000080$/ })
  assert.ok(view.find({ text: '清除跟进' }))
  assert.equal(view.find({ text: '刹车' }), null)
  assert.equal(view.find({ text: '定位终端' }), null)
  await view.press({ text: '清除筛选' })
  assert.ok(view.find({ text: '1 / 2' }))
  await view.press({ label: /^展开窗口 .*000009$/ })
  assert.ok(view.find({ text: /缺 2 个工具返回/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
})

test('reusing a pane cannot inherit expanded data or a CLI confirmation field', async () => {
  const snap = manyWindows(16)
  const target = snap.active[7]
  view = await mount(panelModule, { host: mockHost({ requests: {
    'guard.snapshot': () => snap, 'guard.prepareCli': () => ({ ticket: 'test-ticket' })
  } }) })
  await view.press({ label: /^展开窗口 .*000008$/ })
  await view.press({ text: '定位并核对会话' })
  await view.type({ label: '本轮会话 ID' }, 'synthetic')
  const active = snap.active.map(s => s === target ? { ...s, workspaceId: 'another-workspace' } : s)
  await view.post('guard.updated', { ...snap, active })
  assert.equal(view.find({ label: '本轮会话 ID' }), null)
  await view.press({ label: /^展开窗口 .*000008$/ })
  assert.equal(view.find({ label: '本轮会话 ID' }), null)
  assert.ok(view.find({ text: '定位并核对会话' }))
  await view.post('guard.updated', snap)
  assert.equal(view.find({ label: /^收起窗口 / }), null)
  assert.deepEqual(view.errors, [])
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

test('cards distinguish verified model, launch expectation, general work and persistent strict violations', async () => {
  const runtime = { rule: 'strict' as const, expectedModel: 'gpt-6.3-astra', expectedEffort: 'xhigh' as const,
    modelMismatch: false, effortMismatch: false, redline: false, switched: false, elapsedMs: 3605000, cachePct: 87 }
  const item = { ...unbound, binding: 'host' as const, userTurns: 1, rounds: 2, contextTokens: 4500,
    roundStatus: 'below_minimum' as const, runtime }
  view = await mount(panelModule, { host: mockHost({ requests: {
    'guard.snapshot': () => makeSnapshot({ active: [item] })
  } }) })
  await view.press({ text: '展开卡片' })
  await view.toggle({ label: /^详情 · / })
  assert.ok(view.find({ text: '严格 · 模型未核实 · 档位未知' }))
  assert.ok(view.find({ text: '启动要求 · gpt-6.3-astra · xhigh' }))
  assert.ok(view.find({ text: '累计 1 时 0 分 · 缓存 87%' }))
  await view.post('guard.updated', makeSnapshot({ active: [{ ...item, runtime: {
    ...runtime, model: 'small', effort: 'medium', redline: true, switched: true, modelMismatch: true, effortMismatch: true
  } }] }))
  assert.ok(view.find({ text: '严格规则告警' }))
  assert.ok(view.find({ text: '曾切换模型 · 曾偏离启动模型 · 曾偏离 xhigh' }))
  await view.post('guard.updated', makeSnapshot({ active: [{ ...item, roundStatus: 'general', runtime: {
    ...runtime, rule: 'general', model: 'small', effort: 'medium', expectedModel: undefined, expectedEffort: undefined
  } }] }))
  assert.ok(view.find({ text: '通用 · small · medium' }))
  for (const text of ['距合格线还差', '用户差', '助手差', '严格规则告警']) assert.ok(!JSON.stringify(view.tree()).includes(text))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
})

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
  await view.press({ text: '展开卡片' })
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
  await view.toggle({ label: /^详情 · / })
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

test('locate feedback stays local, expires and never hides a monitor error', async () => {
  const item = { ...unbound, terminalId: null, key: 'chat', sessionId: 'chat-123456' }
  const snap = makeSnapshot({ active: [item], settings: { ...DEFAULT_SETTINGS, language: 'en' }, lastError: 'Monitor offline' })
  let attempts = 0
  view = await mount(panelModule, { host: mockHost({ requests: {
    'guard.snapshot': () => snap,
    'guard.locate': () => {
      if (++attempts === 1) throw Error('request failed')
      return { focused: false, message: 'Workspace only' }
    }
  } }) })
  const button = { label: 'Locate demo Chat · 123456' }
  await view.press(button)
  assert.ok(view.find({ text: /Location unconfirmed/ }))
  await view.press(button)
  assert.equal(view.find({ text: /Location unconfirmed/ }), null)
  assert.ok(view.find({ text: 'Workspace only' }))
  assert.ok(view.find({ text: 'Chat · 123456 · demo' }))
  assert.ok(view.find({ text: /^Locate Chat · / }))
  assert.ok(view.find({ text: 'Monitor offline' }))
  await new Promise(resolve => setTimeout(resolve, 10100))
  await view.settled()
  assert.equal(view.find({ label: 'Dismiss location result' }), null)
  assert.ok(view.find({ text: 'Monitor offline' }))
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
  await view.press({ text: '展开卡片' })
  assert.ok(view.find({ text: '待跟进 · 轮数未达标 (1)' }))
  assert.ok(view.find({ text: '近期结束 · 状态记录' }))
  await view.press({ text: '定位 Chat' })
  assert.ok(view.find({ text: /^定位 Chat · \d\d:\d\d:\d\d$/ }))
  assert.ok(view.find({ text: /^Chat · chat #\d · demo$/ }))
  await view.press({ label: '关闭定位结果' })
  assert.equal(view.find({ text: '已定位' }), null)
  await view.press({ text: '清除跟进' })
  assert.deepEqual(calls, ['chat', ended.key])
  assert.equal(view.find({ text: '清除跟进' }), null)
  assert.ok(view.find({ text: '近期结束 · 状态记录' }))
  assert.deepEqual(view.errors, [])
})
