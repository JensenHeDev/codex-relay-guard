// Native Orca components sidebar panel for Codex Relay Guard.
// Strictly uses Orca's native component catalog, theme-adaptive tones, and atom state.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Collapsible,
  EmptyState,
  Heading,
  Grid,
  IconButton,
  Input,
  List,
  ListItem,
  plugin,
  Progress,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  Spinner,
  Stack,
  Switch,
  Text,
  Textarea,
  update,
  type PanelContext,
  type Tone
} from 'orca'
import { isStrictModel, modelName, runtimeIssues, runtimeLabel, runtimeUsage } from './runtime'
import { LAUNCH_EFFORTS, TASK_PRESETS, launchEffort, planHint, type EffortChoice, type TaskPreset } from './launch'
import {
  DEFAULT_SETTINGS,
  CLI_BACKGROUND_NOTICE,
  PIRTEN_LIMITS, roleEvidence, brakeCaution, windowLimits,
  FINAL_LIMITS,
  windowReview,
  windowRef,
  compareWindows,
  windowPriority,
  waterline,
  needsFollowUp,
  type GuardSettings,
  recentCompliance,
  RECENT_LIMIT,
  type ComplianceReason,
  type ReasonCounts,
  type GuardLogEntry,
  type GuardSnapshot,
  type HealthStatus,
  type MonitoredSession,
  type RelayOutcome,
  type RelayRecord
} from './protocol'

const snapshotAtom = atom<GuardSnapshot | null>(null)
const loadingAtom = atom<boolean>(true)
const refreshingAtom = atom<boolean>(false)
const actionErrorAtom = atom<string | null>(null)
const snapshotErrorAtom = atom<string | null>(null)
const actionNoticeAtom = atom<{ message: string; warning?: boolean } | null>(null)
const busyKeyAtom = atom<string | null>(null)
const bindingAtom = atom<{ identity: string; ticket: string; thread: string } | null>(null)

const showNewTaskAtom = atom('showNewTask', false, { persist: 'plugin' })
const selectedWorkspaceAtom = atom<string | null>('launchWorkspace', null)
// Keep drafts in memory only. Switching presets or receiving a new snapshot
// should never destroy edits or change the destination of an open form.
const presetAtom = atom<TaskPreset>('feature')
const draftsAtom = atom<Partial<Record<TaskPreset, string>>>({})
const taskModelAtom = atom<string | null>(null)
const taskEffortAtom = atom<EffortChoice | null>(null)
const launchingAtom = atom<boolean>(false)

const approvedPlan = atom(false)
const grantForm = atom<{ identity: string; plan: string } | null>(null)

async function chainAction(item: MonitoredSession, plan?: string) {
  if (read(busyKeyAtom)) return
  set(busyKeyAtom, item.key)
  set(actionErrorAtom, null)
  set(actionNoticeAtom, null)
  try {
    if (item.chain) {
      applySnapshot(await plugin.request('guard.stopChain', { id: item.chain.id }))
      set(actionNoticeAtom, { message: '已停止连续开窗，当前工具可自然返回。' })
    } else if (plan && item.canAuthorize) {
      applySnapshot(await plugin.request('guard.authorize', { ref: windowRef(item), plan }))
      set(actionNoticeAtom, { message: '已向原 Chat 提交本次计划，将在授权范围内接力。' })
      set(grantForm, null)
    }
  } catch (err) { set(actionErrorAtom, err instanceof Error ? err.message : String(err)) }
  finally { set(busyKeyAtom, null) }
}

function chainControls(item: MonitoredSession, cfg: GuardSettings) {
  const c = item.chain
  const disabled = !!read(busyKeyAtom)
  if (c) return <Stack gap="xs">
    <Text size="xs" weight="medium">{`连续任务 · 阶段 ${c.step}/${c.total} · 已接力 ${c.count}/${c.max}`}</Text>
    {c.issue ? <Text size="xs" tone="warning">{c.issue}</Text> :
      <Row gap="xs" align="center" wrap>
        <Text size="xs" muted>{`授权至 ${localTime(c.until)}`}</Text>
        <Button size="xs" variant="ghost" disabled={disabled} onPress={() => void chainAction(item)}>停止本链</Button>
      </Row>}
  </Stack>
  if (!item.canAuthorize || item.detached) return null
  const identity = windowIdentity(item)
  const form = read(grantForm)
  if (form?.identity !== identity) return <Button size="xs" variant="ghost" disabled={disabled}
    onPress={() => set(grantForm, { identity, plan: '' })}>授权本窗连续接力</Button>
  const hint = planHint(form.plan, cfg.maxRelaysPerChain)
  return <Stack gap="xs">
    <Textarea label="已确认的阶段清单" rows={3} maxLength={2000} disabled={disabled} value={form.plan}
      placeholder="每行一个开发阶段，包含验收要求" onChange={plan => set(grantForm, { identity, plan })} />
    <Text size="xs" muted>{hint || `发送到原 Chat，沿用当前模型。最多接力 ${cfg.maxRelaysPerChain} 次或 12 小时。计划临时存于本机，请勿填入敏感信息。`}</Text>
    <Row gap="xs" wrap>
      <Button size="xs" variant="ghost" disabled={disabled} onPress={() => set(grantForm, null)}>取消</Button>
      <Button size="xs" variant="solid" tone="accent" disabled={disabled || !!hint}
        onPress={() => void chainAction(item, form.plan)}>确认并在原窗执行</Button>
    </Row>
  </Stack>
}

function taskForm(settings: GuardSettings) {
  const preset = read(presetAtom)
  const template = TASK_PRESETS.find(p => p.value === preset)!
  const draft = read(draftsAtom)[preset]
  const taskPrompt = read(approvedPlan)
    ? (draft?.startsWith(template.text) && preset === 'feature' ? draft.slice(template.text.length).trimStart() : draft ?? '')
    : draft ?? template.text
  const model = read(taskModelAtom) ?? settings.defaultModel
  const strict = isStrictModel(model, settings.strictModelAliases)
  const effort = strict ? 'xhigh' : read(taskEffortAtom) ??
    (model.trim() === settings.defaultModel ? settings.defaultEffort : 'auto')
  const needsGoal = !taskPrompt.trim() || (preset === 'feature' && taskPrompt.trim() === template.text)
  return { preset, taskPrompt, model, strict, effort, needsGoal }
}

const complianceOpenAtom = atom('complianceOpen', false, { persist: 'plugin' })
const complianceSinceAtom = atom('complianceSince', 0, { persist: 'plugin' })
const strictOpenAtom = atom(false)
const showAllReviews = atom(false)
const helpOpen = atom(false)
const windowFilter = atom('all')
const windowQuery = atom('')
const expandedWindow = atom<string | null>(null)
const COMPACT_AT = 5
const PAGE_SIZE = 40
const windowPage = atom(0)

function resetFilters() {
  set(windowQuery, '')
  set(windowFilter, 'all')
  set(windowPage, 0)
}

function windowIdentity(s: MonitoredSession) {
  return JSON.stringify([s.workspaceId, s.key, s.stateStartedAt, s.terminalId, s.sessionId, s.rolloutId])
}
const recentOpenAtom = atom('recentOpen', false, { persist: 'plugin' })
const logsOpenAtom = atom('logsOpen', false, { persist: 'plugin' })

function applySnapshot(snap: GuardSnapshot): void {
  set(snapshotErrorAtom, null)
  const grant = read(grantForm)
  if (grant && ![...snap.active, ...snap.finished].some(s => s.canAuthorize && windowIdentity(s) === grant.identity))
    set(grantForm, null)
  const form = read(bindingAtom)
  if (form && !snap.active.some(s => s.canBind && windowIdentity(s) === form.identity))
    set(bindingAtom, null)
  const expanded = read(expandedWindow)
  const compact = snap.active.length + snap.finished.length >= COMPACT_AT
  if (expanded && (!compact || ![...snap.active, ...snap.finished].some(s => windowIdentity(s) === expanded)))
    set(expandedWindow, null)
  if (!compact) resetFilters()
  set(snapshotAtom, snap)
  set(loadingAtom, false)
  if (!snap.settings.enabled || !snap.settings.autoRelay) set(approvedPlan, false)
  const currentWs = read(selectedWorkspaceAtom)
  if (currentWs === null) {
    if (snap.workspaces.length) set(selectedWorkspaceAtom, snap.workspaces[0].id)
  } else if (currentWs && !snap.workspaces.some(w => w.id === currentWs)) {
    set(approvedPlan, false)
    set(selectedWorkspaceAtom, '')
  }
}

async function fetchSnapshot(refresh = false): Promise<void> {
  if (refresh) set(refreshingAtom, true)
  const previous = read(snapshotAtom)
  try {
    const snap = await plugin.request(refresh ? 'guard.refresh' : 'guard.snapshot')
    const current = read(snapshotAtom)
    if (!current || current === previous || snap.updatedAt > current.updatedAt) applySnapshot(snap)
  } catch (err) {
    // A newer push can win the race with a failed request during hot reload.
    if (read(snapshotAtom) === previous) {
      set(loadingAtom, false)
      set(snapshotErrorAtom, err instanceof Error ? err.message : String(err))
    }
  } finally {
    set(refreshingAtom, false)
  }
}

async function toggleEnabled(next: boolean): Promise<void> {
  set(actionErrorAtom, null)
  try {
    const snap = await plugin.request('guard.setSetting', { key: 'enabled', value: next })
    applySnapshot(snap)
    set(actionNoticeAtom, { message: next ? '已开启全局自动守护' : '已暂停自动守护（保留只读监控）' })
  } catch (err) {
    set(actionErrorAtom, err instanceof Error ? err.message : String(err))
  }
}

async function changeOption(key: 'autoRelay' | 'launchSurface' | 'mobileReport', value: boolean | 'chat' | 'terminal'): Promise<void> {
  set(actionErrorAtom, null)
  try {
    const snap = await plugin.request('guard.setSetting', { key, value })
    applySnapshot(snap)
  } catch (err) {
    set(actionErrorAtom, err instanceof Error ? err.message : String(err))
  }
}

async function windowAction(item: MonitoredSession, action: 'prepare' | 'bind' | 'locate' | 'dismiss') {
  if (read(busyKeyAtom)) return
  const { key, stateStartedAt } = item
  const ref = windowRef(item)
  set(busyKeyAtom, key)
  set(actionErrorAtom, null)
  set(actionNoticeAtom, null)
  try {
    if (action === 'prepare') {
      const { ticket } = await plugin.request('guard.prepareCli', { key, stateStartedAt })
      const identity = windowIdentity(item)
      if (read(snapshotAtom)?.active.some(s => s.canBind && windowIdentity(s) === identity))
        set(bindingAtom, { identity, ticket, thread: '' })
    } else if (action === 'bind') {
      const form = read(bindingAtom)
      if (!form || form.identity !== windowIdentity(item)) return
      set(bindingAtom, null)
      const snap = await plugin.request('guard.bindCli', { ticket: form.ticket, thread: form.thread.trim() })
      applySnapshot(snap)
      set(actionNoticeAtom, { message: '已核验本轮任务，请查看当前刹车状态' })
    } else if (action === 'locate') {
      const result = await plugin.request('guard.locate', ref)
      set(actionNoticeAtom, { message: result.message, warning: !result.focused })
    } else {
      applySnapshot(await plugin.request('guard.dismissFollowUp', ref))
    }
  } catch (err) {
    set(actionErrorAtom, err instanceof Error ? err.message : String(err))
  } finally { set(busyKeyAtom, null) }
}

async function brakeWindow(item: MonitoredSession): Promise<void> {
  const { key, sessionId, stateStartedAt } = item
  set(busyKeyAtom, key)
  set(actionErrorAtom, null)
  set(actionNoticeAtom, null)
  try {
    const res = await plugin.request('guard.brake', { key, sessionId, stateStartedAt })
    applySnapshot(res.snapshot)
    if (res.ok) set(actionNoticeAtom, { message: res.message })
    else set(actionErrorAtom, res.message)
  } catch (err) {
    set(actionErrorAtom, err instanceof Error ? err.message : String(err))
  } finally {
    set(busyKeyAtom, null)
  }
}

async function dismissInterrupted(item: MonitoredSession): Promise<void> {
  set(busyKeyAtom, item.key)
  set(actionErrorAtom, null)
  try {
    applySnapshot(await plugin.request('guard.dismissInterrupted', {
      key: item.key, lastEventAt: item.lastEventAt
    }))
  } catch (err) {
    set(actionErrorAtom, err instanceof Error ? err.message : String(err))
  } finally {
    set(busyKeyAtom, null)
  }
}

async function toggleIgnoreWindow(key: string, ignored: boolean): Promise<void> {
  set(busyKeyAtom, key)
  set(actionErrorAtom, null)
  try {
    const snap = await plugin.request('guard.toggleIgnore', { key, ignored })
    applySnapshot(snap)
  } catch (err) {
    set(actionErrorAtom, err instanceof Error ? err.message : String(err))
  } finally {
    set(busyKeyAtom, null)
  }
}

async function openHandoffFile(workspaceId: string): Promise<void> {
  set(actionErrorAtom, null)
  try {
    const { opened } = await plugin.request('guard.openHandoff', { workspaceId })
    if (!opened) set(actionErrorAtom, '无法打开该工作区的 HANDOFF.md')
  } catch (err) {
    set(actionErrorAtom, err instanceof Error ? err.message : String(err))
  }
}

async function submitQuickTask(): Promise<void> {
  if (read(launchingAtom)) return
  const workspaceId = read(selectedWorkspaceAtom)
  const snapshot = read(snapshotAtom)
  if (!snapshot) return
  const { preset, taskPrompt, model, effort, needsGoal } = taskForm(snapshot.settings)
  if (!modelName(model)) {
    set(actionErrorAtom, '请输入有效的模型 ID')
    return
  }
  if (!workspaceId || !snapshot.workspaces.some(w => w.id === workspaceId) || needsGoal) {
    set(actionErrorAtom, '请先选择工作区并填写任务目标')
    return
  }
  const continuous = read(approvedPlan) && preset !== 'audit'
  if (continuous && (!snapshot.settings.enabled || !snapshot.settings.autoRelay ||
      planHint(taskPrompt, snapshot.settings.maxRelaysPerChain))) return
  set(approvedPlan, false)
  set(launchingAtom, true)
  set(actionErrorAtom, null)
  set(actionNoticeAtom, null)
  try {
    const res = await plugin.request('guard.launchTask', {
      workspaceId, taskPrompt: taskPrompt.trim(), preset, model: model.trim(), effort,
      ...(continuous ? { continuous: true } : {})
    })
    applySnapshot(res.snapshot)
    if (res.promptDelivered) {
      update(draftsAtom, drafts => {
        const next = { ...drafts }
        delete next[preset]
        return next
      })
      set(taskModelAtom, null)
      set(taskEffortAtom, null)
      set(presetAtom, 'feature')
    }
    set(showNewTaskAtom, false)
    set(actionNoticeAtom, { message: res.message, warning: !res.ok })
  } catch (err) {
    set(actionErrorAtom, err instanceof Error ? err.message : String(err))
  } finally {
    set(launchingAtom, false)
  }
}

async function clearHistory(): Promise<void> {
  set(actionErrorAtom, null)
  try {
    const snap = await plugin.request('guard.clearHistory')
    applySnapshot(snap)
  } catch (err) {
    set(actionErrorAtom, err instanceof Error ? err.message : String(err))
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('guard.updated', (snap) => {
      applySnapshot(snap)
    })
  )
  void fetchSnapshot(false)
}

function healthMeta(health: HealthStatus): { label: string; tone: Tone; border: boolean | Tone } {
  switch (health) {
    case 'interrupted':
      return { label: '异常中断', tone: 'danger', border: 'danger' }
    case 'stalled':
      return { label: '疑似停滞', tone: 'warning', border: 'warning' }
    case 'braked':
      return { label: '已发刹车', tone: 'warning', border: 'warning' }
    case 'managed':
      return { label: '项目托管', tone: 'accent', border: true }
    case 'ignored':
      return { label: '已忽略', tone: 'neutral', border: true }
    case 'normal':
    default:
      return { label: '正常', tone: 'success', border: true }
  }
}

function stateShortLabel(state: MonitoredSession['agentState']): string {
  switch (state) {
    case 'working':
      return '运行中'
    case 'waiting':
      return '等待中'
    case 'blocked':
      return '需确认'
    case 'done':
      return '已结束'
  }
}

function outcomeMeta(outcome: RelayOutcome): { label: string; tone: Tone } {
  switch (outcome) {
    case 'relayed':
      return { label: '已接力', tone: 'accent' }
    case 'needs_review':
      return { label: '待核对', tone: 'warning' }
    case 'done':
      return { label: 'DONE', tone: 'success' }
    case 'blocked':
      return { label: 'BLOCKED', tone: 'danger' }
    case 'chain_limit':
      return { label: '达上限', tone: 'warning' }
    case 'manual_stop':
      return { label: '待手动', tone: 'neutral' }
  }
}

function metricTone(pct: number): Tone {
  if (pct >= 100) return 'danger'
  if (pct >= 80) return 'warning'
  return 'neutral'
}

function shortfall(item: MonitoredSession): string {
  const missing = []
  if (roleEvidence(item) < 2) missing.push('用户角色证据不足')
  if (item.rounds < PIRTEN_LIMITS.minRounds) missing.push(`助手 ${PIRTEN_LIMITS.minRounds - item.rounds} 轮`)
  return missing.join(' · ')
}

const reasonLabels: Record<ComplianceReason, string> = {
  modelSwitch: '会话中切换模型',
  modelMismatch: '偏离启动模型',
  effortMismatch: '偏离 xhigh 档位',
  compacted: '上下文已压缩',
  missingTool: '工具结果缺失',
  overLimit: `助手超过 ${PIRTEN_LIMITS.maxRounds} 轮`,
  error: '本轮有报错',
  interrupted: '中断结束',
  priorAbnormal: '此前曾中断或出错',
  fewBoth: '用户和助手轮数均不足',
  fewUsers: '用户角色证据不足',
  noTools: '无工具调用',
  unknownTool: '编程工具待核对',
  boundary: '15 轮临界',
  fewRounds: `助手不足 ${PIRTEN_LIMITS.minRounds} 轮`
}

function reasonRows(counts: ReasonCounts) {
  return (Object.keys(reasonLabels) as ComplianceReason[])
    .map((key) => ({ key, count: counts[key] ?? 0 }))
    .filter(({ count }) => count > 0)
    .sort((a, b) => b.count - a.count)
    .map(({ key, count }) => (
      <Row key={key} justify="between" align="center">
        <Text size="sm">{reasonLabels[key]}</Text>
        <Text size="sm" weight="medium">{`${count} 场`}</Text>
      </Row>
    ))
}

function localTime(ms: number) {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function complianceDetails(metrics: GuardSnapshot['metrics'], stats: ReturnType<typeof recentCompliance>, since: number) {
  const { passed, missed, counted, unknown, before, undated } = stats
  const strict = metrics?.total ? Math.round(100 * metrics.passed / metrics.total) : null
  return (
    <Stack gap="xs">
      {counted ? (
        <Row justify="between" align="center">
          <Text size="sm" weight="semibold">{`达标 ${passed} 场`}</Text>
          <Text size="sm" weight="semibold">{`未达标 ${missed} 场`}</Text>
        </Row>
      ) : (
        <Text size="sm">{unknown ? '暂无可判定样本' : since ? '起点后暂无新会话结束' : '暂无可统计的已结束会话'}</Text>
      )}
      {reasonRows(stats.failures)}
      {unknown ? (
        <Stack gap="xs">
          <Separator />
          <Row justify="between" align="center">
            <Text size="sm" weight="semibold">存疑 · 不计入比例</Text>
            <Text size="sm" weight="semibold">{`${unknown} 场`}</Text>
          </Row>
          {reasonRows(stats.uncertain)}
        </Stack>
      ) : null}
      <Text size="xs" muted>只统计有模型证据的严格会话，每场归入一类。收录、豁免和判卷以 Pirten 官网为准。</Text>
      <Separator />
      {since ? (
        <Stack gap="xs">
          <Text size="xs">{`仅统计 ${localTime(since)} 起新开的会话`}</Text>
          {before || undated ? <Text size="xs" muted>{`起点前 ${before} 场 · 开始时间未知 ${undated} 场`}</Text> : null}
        </Stack>
      ) : <Text size="xs" muted>规则变更后，可从现在起只看新开的会话。</Text>}
      <Button size="sm" variant="outline" onPress={() => set(complianceSinceAtom, since ? 0 : Date.now())}>
        {since ? '恢复默认统计' : '从现在起统计'}
      </Button>
      {metrics && strict !== null ? (
        <Collapsible key="strict-history" title={`严格对照 · ${metrics.passed}/${metrics.total} 场 (${strict}%)`}
          open={read(strictOpenAtom)} onChange={(value) => set(strictOpenAtom, value)}>
          <Stack gap="xs">
            <Text size="xs" muted>{`近 ${metrics.total} 场均按当前规则复核，含存疑场次，不受统计起点影响。`}</Text>
            {reasonRows(metrics.failures)}
          </Stack>
        </Collapsible>
      ) : null}
    </Stack>
  )
}

function overview(metrics: GuardSnapshot['metrics']) {
  const open = read(complianceOpenAtom)
  const speed = metrics?.tokensPerSecond
  const since = read(complianceSinceAtom)
  const stats = recentCompliance(metrics?.samples ?? [], since)
  const { percent, passed, counted, unknown } = stats
  const scope = since ? `起点后 ${counted + unknown} 场` : `本地近 ${counted + unknown} 场`
  const note = unknown ? `${unknown} 场存疑未计` : counted > 0 && counted < 5 ? '样本较少' : '按当前规则估算'
  const columns = [
    ['缓存命中', metrics?.cachePct == null ? '—' : metrics.cachePct + '%', '输入占比'],
    ['平均输出', speed == null ? '—' : speed >= 10000 ? '≥10k' : speed.toFixed(speed >= 100 ? 0 : 1), 'tokens/s']
  ]
  return (
    <Box padding="xs" gap="xs" border radius="md" background="card" minWidth={0}>
      <Grid columns={3} gap="none">
        {columns.map(([label, value, detail]) => (
          <Box key={label} gap="none" align="center" justify="center" minWidth={0}>
            <Text size="xs" muted>{label}</Text>
            <Text size="md" weight="semibold">{value}</Text>
            <Text size="xs" muted>{detail}</Text>
          </Box>
        ))}
        <List label={open ? '收起合规明细' : '展开合规明细'}>
          <ListItem onPress={() => update(complianceOpenAtom, (value) => !value)}>
            <Box gap="none" align="center" minWidth={0} grow>
              <Row gap="none" align="center">
                <Text size="xs" tone="accent">估算合规</Text>
                <Text size="xs" tone="accent">{open ? '▴' : '▾'}</Text>
              </Row>
              <Text size="md" weight="semibold">{percent === null ? '—' : percent + '%'}</Text>
              <Text size="xs" muted>{counted ? `${passed}/${counted} 场` : unknown ? '全部存疑' : since ? '等待新场次' : `近 ${RECENT_LIMIT} 场`}</Text>
            </Box>
          </ListItem>
        </List>
      </Grid>
      {metrics?.total || since ? (
        <Box align="center"><Text size="xs" muted>{`${scope} · ${note}`}</Text></Box>
      ) : null}
      {open ? <Separator /> : null}
      {open ? <Box padding="xs">{complianceDetails(metrics, stats, since)}</Box> : null}
    </Box>
  )
}

function windowTag(item: MonitoredSession) {
  const short = (item.terminalId || item.sessionId || '').slice(-6)
  return (item.terminalId ? 'CLI' : 'Chat') + (short ? ' · ' + short : '')
}

// Assign disambiguators before filtering, independent of risk and arrival order.
function windowTags(items: MonitoredSession[]) {
  const groups = new Map<string, MonitoredSession[]>()
  const tags = new Map<MonitoredSession, string>()
  for (const item of items) {
    const tag = windowTag(item)
    const peers = groups.get(tag) ?? []
    peers.push(item)
    groups.set(tag, peers)
  }
  for (const [tag, peers] of groups) {
    if (peers.length > 1) peers.sort((a, b) => windowIdentity(a).localeCompare(windowIdentity(b)))
    peers.forEach((item, i) => tags.set(item, peers.length === 1 ? tag : `${tag} #${i + 1}`))
  }
  return tags
}

function compactRow(item: MonitoredSession, tag: string, settings: GuardSettings, busyKey: string | null) {
  const identity = windowIdentity(item)
  const open = read(expandedWindow) === identity
  const review = windowReview(item)
  const risk = waterline(item, settings, review)
  const done = item.agentState === 'done'
  const meta = healthMeta(item.health)
  const state = needsFollowUp(item) ? '待跟进' : stateShortLabel(item.agentState)
  const status = review.hard ? '已达上限' : risk.intervention && risk.level >= 2 ? '需人工收尾'
    : item.health !== 'normal' ? meta.label : item.runtime?.redline ? '严格告警'
    : risk.label || (item.brakeUnavailable && item.agentState === 'working' ? '仅监控' : state)
  const tone: Tone = review.urgent || item.health === 'interrupted' || (risk.intervention && risk.level >= 2)
    ? 'danger' : risk.level || item.agentState === 'blocked' || review.issues.length ? 'warning'
    : item.health !== 'normal' ? meta.tone : 'neutral'
  const progress = review.unknown ? '进度待核对' :
    `${item.binding === 'observed' ? '估算 ' : ''}${item.rounds} 轮 · ${Math.floor(item.contextTokens / 1000)}K`
  return (
    <Box key={item.key} minWidth={0} gap="none" paddingY="xs">
      <Row gap="xs" align="center">
        <Box minWidth={0} grow shrink>
          <Text size="sm" weight="semibold" truncate>{item.project}{item.branch ? ' / ' + item.branch : ''}</Text>
        </Box>
        <Text size="xs" muted>{tag}</Text>
        {!open && !item.detached && (item.terminalId || item.sessionId) ? (
          <IconButton label={`定位 ${item.project} ${tag}`} icon={item.terminalId ? 'terminal' : 'search'}
            tooltip="核对并定位原窗口，不发送消息" variant="ghost" size="xs"
            disabled={!!busyKey} onPress={() => windowAction(item, 'locate')} />
        ) : null}
        <IconButton label={`${open ? '收起' : '展开'}窗口 ${item.project} ${tag}`}
          icon={open ? 'collapse' : 'expand'} variant="ghost" size="xs"
          onPress={() => set(expandedWindow, open ? null : identity)} />
      </Row>
      {open ? (
        <Stack gap="xs">
          {review.issues.length && (item.missingTools || item.compacted || item.incomplete || item.priorAbnormal) ? (
            <Text size="xs" tone={tone}>{review.issues.join(' · ')}</Text>
          ) : null}
          {renderSessionCard(item, settings, busyKey, tag)}
        </Stack>
      ) : (
        <Stack gap="none">
          <Row align="center" gap="xs" wrap>
            <Text size="xs" tone={tone} weight="medium">{status}</Text>
            {status !== state && (done || item.agentState === 'blocked') ? <Text size="xs">{state}</Text> : null}
            <Text size="xs" muted>{progress}</Text>
          </Row>
          {review.issues.length ? <Text size="xs" tone={tone}>{review.issues.join(' · ')}</Text> : null}
        </Stack>
      )}
    </Box>
  )
}

function compactWindows(items: MonitoredSession[], settings: GuardSettings, busyKey: string | null,
  tags: Map<MonitoredSession, string>) {
  const filter = read(windowFilter)
  const query = read(windowQuery)
  const needle = query.trim().toLowerCase()
  const rows = items.sort((a, b) => compareWindows(a, b, settings)).map(item => {
    const tag = tags.get(item)!
    const review = windowReview(item)
    const priority = windowPriority(item, settings, review)
    const high = priority <= 2
    return { item, tag, high, attention: high || priority <= 4 || !!review.issues.length }
  })
  const matches = rows.filter(({ item, tag, attention }) => {
    if (filter === 'attention' && !attention || filter === 'active' && item.agentState === 'done' ||
        filter === 'finished' && item.agentState !== 'done' || filter === 'follow' && !needsFollowUp(item) ||
        filter === 'chat' && item.terminalId || filter === 'cli' && !item.terminalId) return false
    return !needle || [item.project, item.branch, tag, item.terminalId, item.sessionId, item.rolloutId,
      item.runtime?.model, item.runtime?.effort].some(field => field?.toLowerCase().includes(needle))
  })
  const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE))
  const page = Math.min(read(windowPage), pages - 1)
  const shown = matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  const hidden = rows.filter(r => r.high).length - shown.filter(r => r.high).length
  const follow = rows.filter(r => needsFollowUp(r.item)).length
  return (
    <Box gap="xs" minWidth={0}>
      <Grid minItemWidth="xs" gap="xs">
        <Select label="窗口筛选" labelHidden value={filter}
          options={[
            { value: 'all', label: `全部窗口 (${rows.length})` },
            { value: 'attention', label: `待核对 (${rows.filter(r => r.attention).length})` },
            { value: 'active', label: '未结束' }, { value: 'finished', label: '已结束' },
            { value: 'follow', label: `待跟进 (${follow})` },
            { value: 'chat', label: '原生 Chat' }, { value: 'cli', label: 'CLI 终端' }
          ]} onChange={value => { set(windowFilter, value); set(windowPage, 0) }} />
        <Input label="搜索窗口" labelHidden type="search" maxLength={80} placeholder="项目、标识或模型"
          value={query} onChange={value => { set(windowQuery, value); set(windowPage, 0) }} />
      </Grid>
      {filter !== 'all' || query || hidden || pages > 1 ? (
        <Row align="center" justify="between" gap="xs" wrap>
          <Text size="xs" tone={hidden ? 'danger' : 'neutral'}>
            {hidden ? `未显示 ${hidden} 个高风险窗口` : `匹配 ${matches.length} / ${rows.length}`}
          </Text>
          {filter !== 'all' || query ? <Button size="xs" variant="outline" onPress={resetFilters}>清除筛选</Button> : null}
        </Row>
      ) : null}
      {pages > 1 ? (
        <Row align="center" justify="between" gap="xs" wrap>
          <Button size="xs" variant="ghost" disabled={!page} onPress={() => set(windowPage, page - 1)}>上一页</Button>
          <Text size="xs">{`${page + 1} / ${pages}`}</Text>
          <Button size="xs" variant="ghost" disabled={page + 1 >= pages} onPress={() => set(windowPage, page + 1)}>下一页</Button>
        </Row>
      ) : null}
      {!shown.length ? <Text size="sm" muted>没有匹配的窗口</Text> : null}
      {shown.map(({ item, tag }) => compactRow(item, tag, settings, busyKey))}
    </Box>
  )
}

function reviewList(windows: MonitoredSession[], settings: GuardSettings, tags: Map<MonitoredSession, string>) {
  const cadence = windows.some(s => s.agentState !== 'done') ? `每 ${settings.pollIntervalSec} 秒` : '空闲时降频'
  const rows = windows.map(item => {
    const review = windowReview(item)
    const risk = waterline(item, settings)
    if (risk.intervention && risk.level < 4 && !item.defense) {
      review.issues.unshift(risk.level >= 2 ? '需人工收尾' : '接近警戒线，请核对原窗口')
      review.urgent ||= risk.level >= 2
      review.priority = -risk.level
    }
    return { item, ...review }
  })
    .filter((r) => r.issues.length)
    .sort((a, b) => a.priority - b.priority || compareWindows(a.item, b.item, settings))
  if (!rows.length) return null
  const all = read(showAllReviews)
  const finished = rows.filter((r) => r.item.agentState === 'done').length
  return (
    <Box padding="sm" gap="xs" border radius="md" background="card" minWidth={0}>
      <Row justify="between" align="center" wrap>
        <Text size="sm" weight="semibold">{`待核对窗口 · ${rows.length}`}</Text>
        <Text size="xs" muted>{`已结束 ${finished} · ${cadence}`}</Text>
      </Row>
      {(all ? rows : rows.slice(0, 3)).map(({ item, urgent, issues }) => (
        <Box key={item.key} gap="none" minWidth={0}>
          <Row align="center" gap="xs">
            <Box grow shrink minWidth={0}>
              <Text size="sm" weight="medium" truncate>{item.project}{item.branch ? ' / ' + item.branch : ''}</Text>
            </Box>
            <Text size="xs" muted>{tags.get(item)}</Text>
            {(item.terminalId || item.sessionId) && !item.detached ? (
              <IconButton icon={item.terminalId ? 'terminal' : 'search'} variant="ghost" size="xs"
                label={`定位待核对窗口 ${item.project} ${tags.get(item)}`} tooltip="核对并定位原窗口，不发送消息"
                onPress={() => windowAction(item, 'locate')} />
            ) : null}
          </Row>
          <Text size="xs" tone={urgent ? 'danger' : 'warning'}>
            {[stateShortLabel(item.agentState), ...(item.binding === 'observed' ? ['估算'] : []), ...issues].join(' · ')}
          </Text>
        </Box>
      ))}
      {rows.length > 3 ? (
        <Button size="xs" variant="outline" onPress={() => set(showAllReviews, !all)}>
          {all ? '收起列表' : `查看全部 ${rows.length} 个窗口`}
        </Button>
      ) : null}
      <Separator />
      <Text size="xs" muted>只在有实际需求或验收反馈时沟通。刹车不代表本人追问，请勿凑轮或强行中断。</Text>
    </Box>
  )
}

function renderSessionCard(
  item: MonitoredSession,
  settings: GuardSettings,
  busyKey: string | null,
  tag = windowTag(item)
) {
  const { warningRounds, warningTokensK } = windowLimits(item, settings)
  const meta = healthMeta(item.health)
  const known = item.roundStatus !== 'unknown'
  const runtime = item.runtime
  const changes = runtimeIssues(runtime)
  const below = runtime?.rule !== 'general' && item.roundStatus === 'below_minimum'
  const atLimit = !!windowReview(item).hard
  const done = item.agentState === 'done'
  const risk = waterline(item, settings)
  const tone: Tone = risk.level >= 2 ? 'danger' : 'warning'
  const badge = atLimit ? { tone: 'danger' as const, label: '已达上限' }
    : item.health !== 'normal' ? meta
    : runtime?.redline ? { tone: 'danger' as const, label: '严格规则告警' }
    : changes.length && !risk.level ? { tone: 'warning' as const, label: '配置变更' }
    : done ? { tone: 'neutral' as const, label: below ? '未达标' : '已结束' }
    : risk.level ? { tone, label: risk.label }
    : item.brakeUnavailable || !item.sessionId || !settings.enabled ? { tone: 'neutral' as const, label: '仅监控' }
    : below ? { tone: 'neutral' as const, label: '未达线' }
    : meta
  const roundsPct = Math.min(100, risk.rounds)
  const contextK = Math.floor(item.contextTokens / 1000)
  const contextPct = Math.min(100, risk.tokens)
  const form = read(bindingAtom)
  const isBusy = busyKey === item.key
  const canBrake =
    !isBusy &&
    !item.warned &&
    !atLimit &&
    item.agentState === 'working' &&
    !item.brakeUnavailable &&
    !item.ignored &&
    !item.managedByProjectRelay &&
    Boolean(item.sessionId && known) && item.health !== 'interrupted'

  const reason = canBrake || done ? '' : isBusy ? '正在核对窗口' : item.brakeReason ||
    (atLimit ? '已达上限，禁止续发' : item.warned ? '已发送过刹车提醒' :
      item.healthReason || (item.agentState !== 'working' ? '正在等待输入或确认' : '尚未核实当前线程，仅监控'))
  const canBind = item.canBind && !done && !atLimit
  return (
    <Box
      key={item.key}
      padding="sm"
      gap="xs"
      border={runtime?.redline ? 'danger' : risk.level && item.health === 'normal' || atLimit ? tone : meta.border}
      minWidth={0}
      radius="md"
      background="card"
    >
      {/* Line 1: Workspace identity + Health badge */}
      <Row justify="between" align="center" gap="xs">
        <Box direction="row" gap="xs" align="center" grow shrink minWidth={0}>
          <Text size="sm" weight="semibold" truncate>
            {item.project}
          </Text>
          {item.branch ? (
            <Text size="xs" muted truncate>
              {item.branch}
            </Text>
          ) : null}
        </Box>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </Row>

      {runtime ? (
        <Stack gap="none">
          <Text size="xs" weight="medium">{runtimeLabel(runtime)}</Text>
          <Text size="xs" muted>{runtimeUsage(runtime)}</Text>
          {runtime.expectedModel && (!runtime.model || runtime.modelMismatch || runtime.effortMismatch) ? (
            <Text size="xs" muted>{['启动要求', runtime.expectedModel, runtime.expectedEffort].filter(Boolean).join(' · ')}</Text>
          ) : null}
          {changes.length ? <Text size="xs" tone={runtime.redline ? 'danger' : 'warning'}>{changes.join(' · ')}</Text> : null}
        </Stack>
      ) : null}
      {done && item.title && item.title !== 'Codex' ? (
        <Text size="sm" truncate>{item.title.replace(/【Codex Relay Guard 启动标记[^】]*(】|$)/g, '接力任务')}</Text>
      ) : null}
      {known ? (
        <Stack gap="xs">
          <Stack gap="none">
            <Row justify="between" align="center" gap="xs" wrap>
              <Text size="xs" weight="medium">{`用户 ${item.userTurns} 轮`}</Text>
              <Text size="xs" weight="semibold" tone={metricTone(roundsPct)}>
                {`助手 ${item.rounds} 轮`}
              </Text>
              <Text size="xs" muted>{`工具 ${item.toolCalls} 次`}</Text>
            </Row>
            <Progress label={`${item.project} 助手轮数相对 ${warningRounds} 轮警戒线`} labelHidden value={roundsPct} />
          </Stack>
          <Stack gap="none">
            <Row justify="between" align="center" gap="xs" wrap>
              <Text size="xs" muted>上下文</Text>
              <Text size="xs" weight="medium" tone={metricTone(contextPct)}>
                {`${contextK}K/${warningTokensK}K`}
              </Text>
            </Row>
            <Progress label={`${item.project} 上下文进度`} labelHidden value={contextPct} />
          </Stack>
        </Stack>
      ) : (
        <Text size="xs" muted>等待匹配会话记录</Text>
      )}

      {atLimit ? (
        <Box padding="xs" radius="sm" background="danger">
          <Text size="xs" weight="semibold">
            {item.contextTokens >= FINAL_LIMITS.hardTokens ? '已达 250K 上限，请勿继续发送。' :
              item.pendingLimit ? '第 100 次响应待同步，请勿继续发送。' :
              item.roundStatus === 'over_limit' ? '已超过 100 轮上限，请勿继续发送。' : '已达 100 轮上限，请勿继续发送。'}
          </Text>
        </Box>
      ) : below && item.binding !== 'previous' && !item.incomplete ? (
        <Stack gap="none">
          <Text size="xs" muted>{shortfall(item)}</Text>
          {done ? <Text size="xs" tone="warning">请核对原会话，仅在有真实开发任务时继续。</Text> : null}
        </Stack>
      ) : null}

      {known && item.userRoles !== undefined && runtime?.rule !== 'general' ?
        <Text size="xs" muted>{`提交 ${Math.max(0,item.userTurns - (item.brakeTurns ?? 0))} · 用户角色 ${item.userRoles}（含指令 ${item.instructionRoles ?? 0}） · 编程工具 ${item.programTools ?? 0}`}</Text> : null}
      {brakeCaution(item) ? <Text size="xs" tone="warning">{`用户记录含 ${item.brakeTurns} 次刹车，不能据此确认真实交互。`}</Text> : null}
      {chainControls(item, settings)}
      {item.binding === 'launch' ? <Text size="xs" muted>{item.terminalId ? '已核验接力终端与启动标记' : '已核验 Chat 回执与线程'}</Text> : null}
      {item.binding === 'manual' || item.binding === 'event' ? (
        <Text size="xs" muted>{item.binding === 'manual' ? '已人工核验本轮终端' : '已核验本轮终端事件'}</Text>
      ) : null}
      {item.binding === 'observed' ? <Text size="xs" muted>{'估算 · 日志 ' + (item.rolloutId?.slice(-6) || '待核对')}</Text> : null}
      {item.detached && done ? <Text size="xs" tone="warning">原窗口未列出，请在 Orca 历史中按标题和会话标识查找。</Text> : null}
      {item.healthReason && item.healthReason !== reason ? (
        <Text
          size="xs"
          tone={item.health === 'interrupted' ? 'danger' : item.health === 'stalled' || item.health === 'braked' ? 'warning' : 'neutral'}
          muted={item.health === 'ignored' || item.health === 'managed'}
        >
          {item.healthReason}
        </Text>
      ) : null}

      {risk.intervention && !atLimit ? (
        <Text size="sm" weight="semibold" tone={tone}>
          {risk.level >= 2 ? '需人工收尾 · ' : '请提前核对 · '}
          {settings.enabled ? '无法自动刹车' : '自动守护已暂停'}
        </Text>
      ) : null}
      {reason ? <Text size="xs" tone={risk.level ? tone : 'neutral'}>{'刹车不可用 · ' + reason}</Text> : null}
      {canBind && form?.identity === windowIdentity(item) ? (
        <Box gap="xs" padding="xs" border radius="sm">
          <Text size="xs">请在刚定位的终端用 /status 查看 Session，2 分钟内贴入完整 ID。仅绑定本轮，达到警戒线时可能立即自动刹车。</Text>
          <Input label="本轮会话 ID" maxLength={38} value={form.thread} placeholder="完整 UUID，不能只填末六位"
            onChange={thread => set(bindingAtom, { ...form, thread })} />
          <Row gap="xs" wrap>
            <Button size="xs" disabled={isBusy || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(form.thread.trim())}
              onPress={() => windowAction(item, 'bind')}>确认绑定本轮</Button>
            <Button size="xs" variant="ghost" onPress={() => set(bindingAtom, null)}>取消</Button>
          </Row>
        </Box>
      ) : canBind ? (
        <Button size="xs" variant="outline" disabled={isBusy}
          onPress={() => windowAction(item, 'prepare')}>定位并核对会话</Button>
      ) : null}
      {!done && item.terminalId && !item.sessionId && !item.warned && !atLimit && !item.ignored &&
        !item.managedByProjectRelay && item.agentState === 'working' ? (
        <Text size="xs" muted>无法绑定时，请核对原终端，等工具返回后手动收尾。只读任务仅在对话中汇报。请勿强停或重复发送。</Text>
      ) : null}
      {/* Let the action group wrap as a unit on narrow sidebars. */}
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center">
          <Text size="xs" muted>
            {tag} · {stateShortLabel(item.agentState)}
            {item.chainCount > 0 ? ` · #${item.chainCount + 1}` : ''}
          </Text>
          {item.showActivityTime ? <RelativeTime at={item.lastEventAt} format="short" muted /> : null}
        </Row>
        <Row gap="xs" align="center" wrap>
          {!done && !item.detached && (item.terminalId || item.sessionId) ? (
            <IconButton
              icon={item.terminalId ? 'terminal' : 'search'}
              label={`定位 ${item.project} ${tag}`}
              tooltip="核对并定位原窗口，不发送消息"
              size="xs"
              variant="ghost"
              onPress={() => windowAction(item, 'locate')}
            />
          ) : null}
          {item.hasHandoff ? (
            <IconButton
              icon="file-text"
              label={`打开 ${item.project} HANDOFF.md`}
              tooltip="打开 HANDOFF.md"
              size="xs"
              variant="ghost"
              onPress={() => openHandoffFile(item.workspaceId)}
            />
          ) : null}
          {done && !item.detached ? (
            <Button size="xs" variant="outline" disabled={isBusy}
              tooltip={item.terminalId ? '核对并聚焦原终端' : '在 Orca 工作区内核对并选择唯一的原 Chat 标签'}
              onPress={() => windowAction(item, 'locate')}>{item.terminalId ? '定位终端' : '定位 Chat'}</Button>
          ) : null}
          {item.followUp ? (
            <Button size="xs" variant="ghost" disabled={isBusy} tooltip="仅移除此条跟进，不关闭会话"
              onPress={() => windowAction(item, 'dismiss')}>清除跟进</Button>
          ) : done && item.health === 'interrupted' ? (
            <Button
              size="xs"
              variant="outline"
              tooltip="只移除此卡片，保留终端和工作区"
              disabled={isBusy}
              onPress={() => dismissInterrupted(item)}
            >
              清除卡片
            </Button>
          ) : !done ? (
          <Button
            size="xs"
            variant="outline"
            tone={item.warned ? 'neutral' : 'warning'}
            icon="stop"
            tooltip={reason || '提前提醒当前窗口收尾'}
            disabled={!canBrake}
            onPress={() => brakeWindow(item)}
          >
            {item.warned ? '已刹车' : '刹车'}
          </Button>
          ) : null}
          {!done ? <IconButton
            icon={item.ignored ? 'play' : 'pause'}
            label={item.ignored ? `恢复监控 ${item.project}` : `忽略窗口 ${item.project}`}
            tooltip={item.ignored ? '恢复监控' : '忽略此窗口'}
            size="xs"
            variant="ghost"
            disabled={isBusy}
            onPress={() => toggleIgnoreWindow(item.key, !item.ignored)}
          /> : null}
        </Row>
      </Row>
    </Box>
  )
}

function renderRecentRow(rec: RelayRecord) {
  const meta = outcomeMeta(rec.outcome)
  const ctxK = Math.round(rec.contextTokens / 1000)
  return (
    <Box key={rec.id} padding="xs" gap="none" border radius="sm" background="muted">
      <Row justify="between" align="center" gap="xs">
        <Text size="xs" weight="medium" truncate>
          {rec.project}
        </Text>
        <Badge tone={meta.tone}>{meta.label}</Badge>
      </Row>
      <Row justify="between" align="center" gap="xs">
        <Text size="xs" muted>
          {rec.surface === 'chat' ? 'Chat · ' : rec.fallback ? '降级 CLI · ' : ''}{rec.rounds}轮 · {ctxK}K{rec.chainCount > 0 ? ` · 第${rec.chainCount}次接力` : ''}
        </Text>
        <Row gap="xs" align="center">
          <RelativeTime at={rec.completedAt} format="short" muted />
          <IconButton
            icon="file-text"
            label={`查看 ${rec.project} 交接`}
            tooltip="打开 HANDOFF.md"
            size="xs"
            variant="ghost"
            onPress={() => openHandoffFile(rec.workspaceId)}
          />
        </Row>
      </Row>
    </Box>
  )
}

function renderLogRow(entry: GuardLogEntry) {
  const tone: Tone =
    entry.level === 'danger'
      ? 'danger'
      : entry.level === 'warning'
        ? 'warning'
        : entry.level === 'success'
          ? 'success'
          : 'neutral'
  return (
    <Box key={entry.id} paddingX="xs" paddingY="xs" gap="none" border radius="sm">
      <Row justify="between" align="center" gap="xs">
        <Text size="xs" weight="medium" tone={tone} truncate>
          {entry.project ?? '系统'}
        </Text>
        <RelativeTime at={entry.at} format="short" muted />
      </Row>
      <Text size="xs" muted>
        {entry.message}
      </Text>
    </Box>
  )
}

export default function Panel() {
  const snapshot = read(snapshotAtom)
  const loading = read(loadingAtom)
  const refreshing = read(refreshingAtom)
  const actionError = read(actionErrorAtom)
  const monitorError = read(snapshotErrorAtom) ?? snapshot?.lastError
  const actionNotice = read(actionNoticeAtom)
  const busyKey = read(busyKeyAtom)
  const showNewTask = read(showNewTaskAtom)
  const selectedWorkspace = read(selectedWorkspaceAtom) ?? ''
  const launching = read(launchingAtom)
  const recentOpen = read(recentOpenAtom)
  const logsOpen = read(logsOpenAtom)

  const settings = snapshot?.settings ?? DEFAULT_SETTINGS
  const form = taskForm(settings)
  const active = snapshot?.active ?? []
  const finished = snapshot?.finished ?? []
  const compact = active.length + finished.length >= COMPACT_AT
  const tags = windowTags([...active, ...finished])
  const pending = finished.filter(needsFollowUp)
  const notices = finished.filter(s => !needsFollowUp(s))
  const recent = snapshot?.recent ?? []
  const logs = snapshot?.logs ?? []
  const workspaces = snapshot?.workspaces ?? []
  const summary = snapshot?.summary ?? {
    activeCount: 0,
    warningCount: 0,
    alertCount: 0,
    maxUsagePct: 0
  }

  const ignoredCount = active.filter((s) => s.ignored).length
  const guardTone: Tone = !settings.enabled
    ? 'neutral'
    : summary.alertCount > 0
      ? 'danger'
      : summary.warningCount > 0
        ? 'warning'
        : summary.activeCount > 0
          ? 'success'
          : 'accent'
  const guardLabel = !settings.enabled
    ? '已暂停'
    : active.some(item => !item.ignored && windowReview(item).hard)
    ? '已达上限'
    : active.some(item => {
      const risk = waterline(item, settings)
      return risk.level >= 2 && risk.intervention
    }) ? '需人工收尾'
    : summary.alertCount > 0
      ? `${summary.alertCount} 异常`
      : summary.activeCount > 0
        ? `最高 ${summary.maxUsagePct}%`
        : '待命'

  const workspaceOptions = workspaces.map((w) => ({
    value: w.id,
    label: w.label
  }))

  return (
    <Stack gap="sm">
      {/* Top master control bar */}
      <Box padding="sm" gap="xs" border radius="md" background="card" minWidth={0}>
        <Row justify="between" align="center" gap="xs" wrap>
          <Row gap="xs" align="center" wrap>
            <Heading level={3}>Codex 守护</Heading>
            <Badge tone={guardTone}>{guardLabel}</Badge>
          </Row>
          <Row gap="xs" align="center">
            <IconButton
              icon="refresh"
              label="立即刷新"
              tooltip="刷新活跃窗口与本地会话"
              size="xs"
              variant="ghost"
              disabled={refreshing}
              onPress={() => fetchSnapshot(true)}
            />
            <IconButton
              icon={showNewTask ? 'close' : 'add'}
              label={showNewTask ? '关闭新建任务' : '新建接力任务'}
              tooltip={showNewTask ? '收起新建表单' : '发起带接力规范的 Codex 任务'}
              size="xs"
              variant={showNewTask ? 'outline' : 'ghost'}
              onPress={() => update(showNewTaskAtom, (v) => !v)}
            />
          </Row>
        </Row>

        <Box columns={1} width="100%" minWidth={0} align="stretch" gap="xs">
          <Switch label="自动守护" checked={settings.enabled}
            onChange={v => void toggleEnabled(v)} />
          <Switch label="自动开窗接力" checked={settings.autoRelay} disabled={!settings.enabled}
            onChange={v => void changeOption('autoRelay', v)} />
          <Switch label="优先原生 Chat" checked={settings.launchSurface === 'chat'}
            onChange={v => void changeOption('launchSurface', v ? 'chat' : 'terminal')} />
          <Switch label="手机端窗口摘要" checked={settings.mobileReport}
            onChange={v => void changeOption('mobileReport', v)} />
        </Box>
        {!settings.defaultModel ? <Text size="xs" tone="warning">默认模型 ID 无效</Text> : null}
        {snapshot?.mobile === 'partial' ? <Text size="xs" tone="warning">Status.md 可用，请检查提醒或接力文件</Text> :
          snapshot?.mobile === 'error' ? <Text size="xs" tone="warning">手机摘要更新失败，请核对目录和文件</Text> :
          snapshot?.mobile === 'missing' ? <Text size="xs" muted>手机摘要 · 尚未添加专用文件夹</Text> : null}
        <Collapsible title="规则与路径" open={read(helpOpen)} onChange={open => set(helpOpen, open)}>
          <Stack gap="xs">
            <Text size="xs">{`警戒线 · ${settings.warningRounds} 轮或 ${settings.warningTokensK}K · 每链最多 ${settings.maxRelaysPerChain} 次`}</Text>
            <Text size="xs" muted>接力优先沿用原模型和档位。严格模型固定 xhigh。</Text>
            <Text size="xs" muted>{settings.launchSurface === 'chat' ? '优先原生 Chat，手机可对话' : '新窗口用 CLI'}</Text>
            <Text size="xs" muted>{`连续任务 · ${Math.min(65, settings.warningRounds)} 轮或 ${Math.min(150, settings.warningTokensK)}K 收尾，严格续窗至少 16 轮`}</Text>
            <Text size="xs" muted>本地参考 · 用户角色 ≥2，助手 15–100 轮，编程工具返回完整</Text>
            <Text size="xs" muted>严格会话续发 · 85 轮或 225K 仅再提醒一次</Text>
            <Text size="xs" muted>通用模型无轮数限制。所有模型达到 250K 后停止投递。</Text>
            {snapshot?.mobile === 'ready' ? (
              <Stack gap="none">
                <Text size="xs" muted>手机摘要 · Codex Relay Guard / Status.md</Text>
                <Text size="xs" muted>提醒 Alerts.md · 接力 Relays.md</Text>
              </Stack>
            ) : null}
          </Stack>
        </Collapsible>
      </Box>

      {overview(snapshot?.metrics)}
      {!compact ? reviewList([...active, ...finished.filter(s => !s.followUp || windowReview(s).urgent)], settings, tags) : null}

      {/* Quick launch new relay-aware Codex task */}
      {showNewTask ? (
        <Card title="新建接力任务" description="本次选择仅用于新窗口，实际模型和档位以运行日志为准。">
          <Stack gap="xs">
            {settings.launchSurface === 'terminal' ? (
              <Text size="xs" tone="warning">{CLI_BACKGROUND_NOTICE}</Text>
            ) : null}
            <Select
              label="目标工作区"
              placeholder={workspaceOptions.length > 0 ? '选择工作区' : '暂无可用本地工作区'}
              options={workspaceOptions}
              value={selectedWorkspace}
              disabled={workspaceOptions.length === 0 || launching}
              onChange={(value) => { set(approvedPlan, false); set(selectedWorkspaceAtom, value) }}
            />
            <Select label="任务预设" value={form.preset} disabled={launching}
              options={TASK_PRESETS.map(({ value, label }) => ({ value, label }))}
              onChange={value => { set(approvedPlan, false); set(presetAtom, value as TaskPreset) }} />
            {form.preset !== 'audit' ? <Switch label="已确认方案，本次连续执行" checked={read(approvedPlan)}
              disabled={launching || !settings.enabled || !settings.autoRelay}
              onChange={value => set(approvedPlan, value)} /> : null}
            <Textarea label="任务目标" placeholder="写下要完成的任务和验收要求"
              rows={4} maxLength={2000} value={form.taskPrompt} disabled={launching}
              onChange={value => update(draftsAtom, drafts => ({ ...drafts, [form.preset]: value }))} />
            {form.needsGoal ? <Text size="xs" muted>请补充具体任务目标。</Text> : null}
            {form.preset === 'audit' ? (
              <Text size="xs" tone="warning">只读审计仅在对话中汇报，不写文件，不自动续窗。此限制由提示词约定。</Text>
            ) : null}
            <Input label="启动模型 ID" maxLength={64} value={form.model} invalid={!modelName(form.model)}
              disabled={launching} onChange={value => {
                set(taskModelAtom, value)
                set(taskEffortAtom, null)
              }} />
            {!modelName(form.model) ? (
              <Text size="xs" tone="danger">请填写有效的模型 ID，例如 lab/model。不要填写密钥。</Text>
            ) : null}
            <Select label="推理档位" value={form.effort} disabled={launching || form.strict}
              options={[{ value: 'auto', label: '模型默认' }, ...LAUNCH_EFFORTS.map(value => ({ value, label: value }))]}
              onChange={value => set(taskEffortAtom, launchEffort(value) ?? 'auto')} />
            <Text size="xs" muted>{read(approvedPlan) ? planHint(form.taskPrompt, settings.maxRelaysPerChain) || `每行一个已确认阶段，直接执行。最多接力 ${settings.maxRelaysPerChain} 次或 12 小时，计划临时存于本机。` : form.strict
              ? '严格保护固定 xhigh。首轮先对齐方案与验收范围，等你确认后继续。'
              : '通用任务可直接推进。选「模型默认」时不传档位，请核对模型支持情况。'}</Text>
            <Row justify="end" gap="xs">
              <Button
                size="xs"
                variant="ghost"
                disabled={launching}
                onPress={() => set(showNewTaskAtom, false)}
              >
                取消
              </Button>
              <Button
                size="xs"
                variant="solid"
                tone="accent"
                icon="rocket"
                disabled={launching || !selectedWorkspace || form.needsGoal || !modelName(form.model) || (read(approvedPlan) && (!settings.enabled || !settings.autoRelay || !!planHint(form.taskPrompt, settings.maxRelaysPerChain)))}
                onPress={() => void submitQuickTask()}
              >
                {launching ? '启动中...' : read(approvedPlan) ? '授权并启动' : '启动 Codex'}
              </Button>
            </Row>
          </Stack>
        </Card>
      ) : null}

      {/* Feedback callouts */}
      {actionError || monitorError ? (
        <Callout tone="danger" title="监控提示" icon="error">
          <Text size="xs">{actionError ?? monitorError}</Text>
        </Callout>
      ) : null}

      {actionNotice ? (
        <Callout tone={actionNotice.warning ? 'warning' : 'accent'} icon="info">
          <Row justify="between" align="center" gap="xs">
            <Text size="xs">{actionNotice.message}</Text>
            <IconButton
              icon="close"
              label="关闭提示"
              size="xs"
              variant="ghost"
              onPress={() => set(actionNoticeAtom, null)}
            />
          </Row>
        </Callout>
      ) : null}

      {/* Active Codex windows stream */}
      <Row justify="between" align="center" wrap>
        <Text size="xs" weight="semibold" muted>
          活跃窗口 ({summary.activeCount})
        </Text>
        <Text size="xs" muted>
          {[ignoredCount ? `已忽略 ${ignoredCount}` : '', finished.length ? `已结束 ${finished.length}` : '',
            `${settings.warningRounds} 轮 / ${settings.warningTokensK}K`].filter(Boolean).join(' · ')}
        </Text>
      </Row>

      {loading && !snapshot ? (
        <Box padding="md" align="center">
          <Spinner label="正在加载 Codex 会话..." />
        </Box>
      ) : active.length === 0 && finished.length === 0 ? (
        <EmptyState
          icon="bot"
          title="暂无活跃 Codex 窗口"
          description="运行中的本地 Codex 窗口会自动出现在此处，可实时追踪轮数、上下文与停滞状态。"
        >
          <Button
            size="xs"
            variant="outline"
            icon="add"
            onPress={() => set(showNewTaskAtom, true)}
          >
            新建接力任务
          </Button>
        </EmptyState>
      ) : compact ? compactWindows([...active, ...finished], settings, busyKey, tags) : (
        <Stack gap="xs">
          {active.slice().sort((a, b) => compareWindows(a, b, settings)).map((item) =>
            renderSessionCard(item, settings, busyKey, tags.get(item))
          )}
        </Stack>
      )}

      {!compact && pending.length > 0 ? (
        <Stack gap="xs">
          <Text size="sm" weight="semibold">{'待跟进 · 轮数未达标 (' + pending.length + ')'}</Text>
          <Text size="xs" muted>有实际需求时再回原会话。达标后自动移出，清除只影响此列表。</Text>
          {pending.map(item => renderSessionCard(item, settings, busyKey, tags.get(item)))}
        </Stack>
      ) : null}
      {!compact && notices.length > 0 ? (
        <Stack gap="xs">
          <Text size="sm" weight="semibold">近期结束 · 状态记录</Text>
          <Text size="xs" muted>曾中断或报错仅供核对，无需为此补轮数。</Text>
          {notices.map((item) =>
            renderSessionCard(item, settings, busyKey, tags.get(item))
          )}
        </Stack>
      ) : null}

      <Separator />

      {/* Bottom collapsible sections: Recent relays & Key logs */}
      <Collapsible
        title={`最近接力记录 (${recent.length})`}
        open={recentOpen}
        onChange={(open) => set(recentOpenAtom, open)}
      >
        {recent.length === 0 ? (
          <Text size="xs" muted>
            暂无自动接力或结束交接记录。
          </Text>
        ) : (
          <Stack gap="xs">
            {recent.slice(0, 8).map((rec) => renderRecentRow(rec))}
            <Row justify="end">
              <Button size="xs" variant="ghost" onPress={() => void clearHistory()}>
                清空历史
              </Button>
            </Row>
          </Stack>
        )}
      </Collapsible>

      <Collapsible
        title={`关键事件日志 (${logs.length})`}
        open={logsOpen}
        onChange={(open) => set(logsOpenAtom, open)}
      >
        {logs.length === 0 ? (
          <Text size="xs" muted>
            尚无监控事件日志。
          </Text>
        ) : (
          <Stack gap="xs">{logs.slice(0, 12).map((entry) => renderLogRow(entry))}</Stack>
        )}
      </Collapsible>
    </Stack>
  )
}
