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
import {
  DEFAULT_SETTINGS,
  PIRTEN_LIMITS,
  FINAL_LIMITS,
  windowReview,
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
const bindingAtom = atom<{ key: string; started: number; ticket: string; thread: string } | null>(null)

const showNewTaskAtom = atom('showNewTask', false, { persist: 'plugin' })
const selectedWorkspaceAtom = atom('selectedWorkspace', '')
const taskPromptAtom = atom('taskPrompt', '')
const launchingAtom = atom<boolean>(false)

const complianceOpenAtom = atom('complianceOpen', false, { persist: 'plugin' })
const complianceSinceAtom = atom('complianceSince', 0, { persist: 'plugin' })
const strictOpenAtom = atom(false)
const showAllReviews = atom(false)
const recentOpenAtom = atom('recentOpen', false, { persist: 'plugin' })
const logsOpenAtom = atom('logsOpen', false, { persist: 'plugin' })

function applySnapshot(snap: GuardSnapshot): void {
  set(snapshotErrorAtom, null)
  const form = read(bindingAtom)
  if (form && !snap.active.some(s => s.key === form.key && s.canBind && s.stateStartedAt === form.started))
    set(bindingAtom, null)
  set(snapshotAtom, snap)
  set(loadingAtom, false)
  const currentWs = read(selectedWorkspaceAtom)
  if (snap.workspaces.length > 0 && !snap.workspaces.some((w) => w.id === currentWs)) {
    set(selectedWorkspaceAtom, snap.workspaces[0].id)
  }
}

async function fetchSnapshot(refresh = false): Promise<void> {
  if (refresh) set(refreshingAtom, true)
  const previous = read(snapshotAtom)
  try {
    const snap = await plugin.request(refresh ? 'guard.refresh' : 'guard.snapshot')
    applySnapshot(snap)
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
  const { key, stateStartedAt, lastEventAt } = item
  const ref = { key, stateStartedAt, lastEventAt, rolloutId: item.rolloutId ?? null }
  set(busyKeyAtom, key)
  set(actionErrorAtom, null)
  set(actionNoticeAtom, null)
  try {
    if (action === 'prepare') {
      const { ticket } = await plugin.request('guard.prepareCli', { key, stateStartedAt })
      set(bindingAtom, { key, started: stateStartedAt, ticket, thread: '' })
    } else if (action === 'bind') {
      const form = read(bindingAtom)
      if (!form || form.key !== key || form.started !== stateStartedAt) return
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

async function focusWindow(terminalId: string): Promise<void> {
  set(actionErrorAtom, null)
  try {
    const { focused } = await plugin.request('guard.focusTerminal', { terminalId })
    if (!focused) set(actionErrorAtom, '未找到该终端，请刷新窗口列表')
  } catch (err) {
    set(actionErrorAtom, err instanceof Error ? err.message : String(err))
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
  const taskPrompt = read(taskPromptAtom).trim()
  if (!workspaceId || !taskPrompt) {
    set(actionErrorAtom, '请先选择工作区并填写任务目标')
    return
  }
  set(launchingAtom, true)
  set(actionErrorAtom, null)
  set(actionNoticeAtom, null)
  try {
    const res = await plugin.request('guard.launchTask', { workspaceId, taskPrompt })
    applySnapshot(res.snapshot)
    if (res.promptDelivered) set(taskPromptAtom, '')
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
  if (item.userTurns < PIRTEN_LIMITS.minUsers) missing.push(`用户 ${PIRTEN_LIMITS.minUsers - item.userTurns} 轮`)
  if (item.rounds < PIRTEN_LIMITS.minRounds) missing.push(`助手 ${PIRTEN_LIMITS.minRounds - item.rounds} 轮`)
  return '距合格线还差' + missing.join(' · ')
}

const reasonLabels: Record<ComplianceReason, string> = {
  compacted: '上下文已压缩',
  missingTool: '工具结果缺失',
  overLimit: `助手超过 ${PIRTEN_LIMITS.maxRounds} 轮`,
  error: '本轮有报错',
  interrupted: '中断结束',
  priorAbnormal: '此前曾中断或出错',
  fewBoth: '用户和助手轮数均不足',
  fewUsers: `用户不足 ${PIRTEN_LIMITS.minUsers} 轮`,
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
      <Text size="xs" muted>每场归入一类。收录、豁免和判卷以 Pirten 官网为准。</Text>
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

function reviewList(windows: MonitoredSession[], settings: GuardSettings) {
  const poll = settings.pollIntervalSec
  const rows = windows.map(item => {
    const review = windowReview(item)
    const risk = waterline(item, settings)
    if (risk.intervention && risk.level < 4 && !item.defense) {
      review.issues.unshift(risk.level >= 2 ? '需人工收尾' : '接近警戒线，请核对原窗口')
      review.urgent = risk.level >= 2
      review.priority = -risk.level
    }
    return { item, ...review }
  })
    .filter((r) => r.issues.length)
    .sort((a, b) => a.priority - b.priority || b.item.lastEventAt - a.item.lastEventAt)
  if (!rows.length) return null
  const all = read(showAllReviews)
  const finished = rows.filter((r) => r.item.agentState === 'done').length
  return (
    <Box padding="sm" gap="xs" border radius="md" background="card" minWidth={0}>
      <Row justify="between" align="center" wrap>
        <Text size="sm" weight="semibold">{`待核对窗口 · ${rows.length}`}</Text>
        <Text size="xs" muted>{`已结束 ${finished} · 每 ${poll} 秒`}</Text>
      </Row>
      {(all ? rows : rows.slice(0, 3)).map(({ item, urgent, issues }) => (
        <Box key={item.key} gap="none" minWidth={0}>
          <Row align="center" gap="xs">
            <Box grow shrink minWidth={0}>
              <Text size="sm" weight="medium" truncate>{item.project}{item.branch ? ' / ' + item.branch : ''}</Text>
            </Box>
            <Text size="xs" muted>{windowTag(item)}</Text>
            {item.terminalId && !item.detached ? (
              <IconButton icon="terminal" variant="ghost" size="xs"
                label={`定位待核对窗口 ${item.project} ${windowTag(item)}`} tooltip="定位终端"
                onPress={() => item.agentState === 'done' ? windowAction(item, 'locate') : focusWindow(item.terminalId!)} />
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
  busyKey: string | null
) {
  const { warningRounds, warningTokensK } = settings
  const meta = healthMeta(item.health)
  const known = item.roundStatus !== 'unknown'
  const below = item.roundStatus === 'below_minimum'
  const atLimit = !!windowReview(item).hard
  const done = item.agentState === 'done'
  const risk = waterline(item, settings)
  const tone: Tone = risk.level >= 2 ? 'danger' : 'warning'
  const badge = atLimit ? { tone: 'danger' as const, label: '已达上限' }
    : item.health !== 'normal' ? meta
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
      border={risk.level && item.health === 'normal' || atLimit ? tone : meta.border}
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
          {done ? <Text size="xs" tone="warning">请在原会话核对，勿关闭或撤回。</Text> : null}
        </Stack>
      ) : null}

      {item.brakeTurns ? <Text size="xs" tone="warning">{`用户记录含 ${item.brakeTurns} 次刹车，不能据此确认真实交互。`}</Text> : null}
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
      {canBind && form?.key === item.key && form.started === item.stateStartedAt ? (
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
        <Text size="xs" muted>无法绑定时，核对原终端后手动要求“等工具返回，更新 HANDOFF.md 并收尾”。请勿强停或重复发送。</Text>
      ) : null}
      {/* Let the action group wrap as a unit on narrow sidebars. */}
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center">
          <Text size="xs" muted>
            {windowTag(item)} · {stateShortLabel(item.agentState)}
            {item.chainCount > 0 ? ` · #${item.chainCount + 1}` : ''}
          </Text>
          {item.showActivityTime ? <RelativeTime at={item.lastEventAt} format="short" muted /> : null}
        </Row>
        <Row gap="xs" align="center">
          {item.terminalId && !done && !item.detached ? (
            <IconButton
              icon="terminal"
              label={`定位 ${item.project} 终端`}
              tooltip="定位到该 Codex 终端"
              size="xs"
              variant="ghost"
              onPress={() => focusWindow(item.terminalId!)}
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
            tooltip={reason || '提前发送硬刹车写入 HANDOFF.md'}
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
  const selectedWorkspace = read(selectedWorkspaceAtom)
  const taskPrompt = read(taskPromptAtom)
  const launching = read(launchingAtom)
  const recentOpen = read(recentOpenAtom)
  const logsOpen = read(logsOpenAtom)

  const settings = snapshot?.settings ?? DEFAULT_SETTINGS
  const active = snapshot?.active ?? []
  const finished = snapshot?.finished ?? []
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
      <Box padding="sm" gap="xs" border radius="md" background="card">
        <Row justify="between" align="center" gap="xs">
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

        <Row justify="between" align="center" gap="xs" wrap>
          <Switch
            label="自动守护"
            checked={settings.enabled}
            onChange={(checked) => void toggleEnabled(checked)}
          />
          <Text size="xs" muted>
            {settings.warningRounds}轮 / {settings.warningTokensK}K
          </Text>
        </Row>

        <Row justify="between" align="center" gap="xs" wrap>
          <Switch
            label="自动开窗接力"
            checked={settings.autoRelay}
            disabled={!settings.enabled}
            onChange={(checked) => void changeOption('autoRelay', checked)}
          />
          <Text size="xs" muted>
            {settings.defaultModel}
          </Text>
        </Row>
        <Row justify="between" align="center" gap="xs" wrap>
          <Switch label="优先原生 Chat" checked={settings.launchSurface === 'chat'}
            onChange={v => void changeOption('launchSurface', v ? 'chat' : 'terminal')} />
          <Text size="xs" muted>{settings.launchSurface === 'chat' ? '手机可对话' : '新窗口用 CLI'}</Text>
        </Row>
        <Switch label="手机端窗口摘要" checked={settings.mobileReport}
          onChange={v => void changeOption('mobileReport', v)} />
        {snapshot?.mobile === 'ready' ? (
          <Box gap="xs">
            <Text size="xs" muted>手机摘要 · Codex Relay Guard / Status.md</Text>
            <Text size="xs" muted>提醒 Alerts.md · 接力 Relays.md</Text>
          </Box>
        ) : snapshot?.mobile === 'partial' ? <Text size="xs" tone="warning">Status.md 可用，请检查提醒或接力文件</Text> :
          snapshot?.mobile === 'error' ? <Text size="xs" tone="warning">手机摘要更新失败，请核对目录和文件</Text> :
          snapshot?.mobile === 'missing' ? <Text size="xs" muted>手机摘要 · 尚未添加专用文件夹</Text> : null}
        <Text size="xs" muted>合格线 · 用户 ≥2 轮，助手 15–100 轮</Text>
        <Text size="xs" muted>刹车后续发 · 85 轮或 225K 仅再提醒一次</Text>
      </Box>

      {overview(snapshot?.metrics)}
      {reviewList([...active, ...finished.filter(s => !s.followUp || windowReview(s).urgent)], settings)}

      {/* Quick launch new relay-aware Codex task */}
      {showNewTask ? (
        <Card
          title="新建接力规范任务"
          description={`自动注入 HANDOFF.md 规范与 ${settings.defaultModel} (${settings.defaultEffort})`}
        >
          <Stack gap="xs">
            <Select
              label="目标工作区"
              placeholder={workspaceOptions.length > 0 ? '选择工作区' : '暂无可用本地工作区'}
              options={workspaceOptions}
              value={selectedWorkspace}
              disabled={workspaceOptions.length === 0 || launching}
              onChange={(value) => set(selectedWorkspaceAtom, value)}
            />
            <Textarea
              label="任务目标"
              placeholder="输入开发/重构/测试目标，达到阈值将自动刹车写 HANDOFF.md 并接力..."
              rows={3}
              maxLength={2000}
              value={taskPrompt}
              disabled={launching}
              onChange={(value) => set(taskPromptAtom, value)}
              onSubmit={() => void submitQuickTask()}
            />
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
                disabled={launching || !selectedWorkspace || taskPrompt.trim().length === 0}
                onPress={() => void submitQuickTask()}
              >
                {launching ? '启动中...' : '启动 Codex'}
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
      <Row justify="between" align="center">
        <Text size="xs" weight="semibold" muted>
          活跃窗口 ({summary.activeCount})
        </Text>
        <Text size="xs" muted>
          {ignoredCount > 0 ? `已忽略 ${ignoredCount} 个` : `每链最多 ${settings.maxRelaysPerChain} 次`}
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
      ) : (
        <Stack gap="xs">
          {active.map((item) =>
            renderSessionCard(item, settings, busyKey)
          )}
        </Stack>
      )}

      {pending.length > 0 ? (
        <Stack gap="xs">
          <Text size="sm" weight="semibold">{'待跟进 · 轮数未达标 (' + pending.length + ')'}</Text>
          <Text size="xs" muted>有实际需求时再回原会话。达标后自动移出，清除只影响此列表。</Text>
          {pending.map(item => renderSessionCard(item, settings, busyKey))}
        </Stack>
      ) : null}
      {notices.length > 0 ? (
        <Stack gap="xs">
          <Text size="sm" weight="semibold">近期结束 · 状态记录</Text>
          <Text size="xs" muted>曾中断或报错仅供核对，无需为此补轮数。</Text>
          {notices.map((item) =>
            renderSessionCard(item, settings, busyKey)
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
