import { fixedMessage, translator } from './messages'
import { dispatchOpen, dispatchPanel, dispatchPending, startupMode } from './dispatch-panel'
import { historyProgress, relayProgress, type RelayProgress } from './relay-progress'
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
import { DIRECT_FIELD_LIMIT, directHint, LAUNCH_EFFORTS, featureTemplates, taskPresets, launchEffort, planHint, type EffortChoice, type TaskPreset } from './launch'
import {
  DEFAULT_SETTINGS,
  CLI_BACKGROUND_NOTICE,
  PIRTEN_LIMITS, roleEvidence, brakeCaution, relayLimits, windowLimits,
  FINAL_LIMITS,
  windowReview,
  windowRef, retireCard, type WindowRef, type EndedReview,
  compareWindows,
  windowCounts,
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
const language = () => read(snapshotAtom)?.settings.language ?? DEFAULT_SETTINGS.language
const t: ReturnType<typeof translator> = (key, ...values) => {
  return translator(language())(key, ...values)
}

const loadingAtom = atom<boolean>(true)
const refreshingAtom = atom<boolean>(false)
const actionErrorAtom = atom<string | null>(null)
const snapshotErrorAtom = atom<string | null>(null)
type ActionNotice = { message: string; warning?: boolean }
const actionNoticeAtom = atom<ActionNotice | null>(null)
const busyKeyAtom = atom<string | null>(null)
const bindingAtom = atom<{ identity: string; ticket: string; thread: string } | null>(null)

const showNewTaskAtom = atom('showNewTask', false, { persist: 'plugin' })
const selectedWorkspaceAtom = atom('')
// Keep drafts in memory only. Switching presets or receiving a new snapshot
// should never destroy edits or change the destination of an open form.
const presetAtom = atom<TaskPreset>('feature')
const draftsAtom = atom<Partial<Record<TaskPreset, string>>>({})
const taskModelAtom = atom<string | null>(null)
const taskEffortAtom = atom<EffortChoice | null>(null)
const launchingAtom = atom<boolean>(false)

const approvedPlan = atom(false)
const planFirst = atom(false)
type DirectForm = { identity: string; ticket: string; scope: string; acceptance: string }
const directForm = atom<DirectForm | null>(null)
const grantForm = atom<{ identity: string; plan: string } | null>(null)

const lockForm = atom<{ identity: string; id: string; ticket: string } | null>(null)

function directTemplate(project: string) {
  // Use only the card's display name. Never substitute a path, title or another workspace.
  const name = project.trim()
  if (!name || name.length > DIRECT_FIELD_LIMIT || /^(?:[a-z]:|\.{1,2}$)|[\\/]/i.test(name)) return null
  const scope = t('仅继续「{0}」中用户已确认的当前任务。范围不清时先询问用户。', name)
  const acceptance = t('逐项核对「{0}」的约定目标，运行相关检查，说明结果和未验证项。', name)
  if (directHint(scope, acceptance) || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(project)) return null
  return { scope, acceptance }
}

async function reviewLock(item: MonitoredSession, ticket?: string) {
  if (!item.chain || !item.canReviewLock || read(busyKeyAtom)) return
  const { id } = item.chain
  const ref = windowRef(item)
  set(busyKeyAtom, item.key)
  set(actionErrorAtom, null)
  set(actionNoticeAtom, null)
  set(lockForm, null)
  try {
    if (ticket) applySnapshot(await plugin.request('guard.unlock', { ref, id, ticket }))
    else {
      const result = await plugin.request('guard.reviewLock', { ref, id })
      set(lockForm, { identity: windowIdentity(item), id, ticket: result.ticket })
    }
  } catch (err) {
    set(actionErrorAtom, fixedMessage(language(), err instanceof Error ? err.message : String(err)))
  } finally { set(busyKeyAtom, null) }
}

async function chainAction(item: MonitoredSession, plan?: string, direct?: DirectForm) {
  if (read(busyKeyAtom)) return
  set(busyKeyAtom, item.key)
  set(actionErrorAtom, null)
  set(actionNoticeAtom, null)
  try {
    if (item.chain) {
      applySnapshot(await plugin.request('guard.stopChain', { id: item.chain.id }))
      set(actionNoticeAtom, { message: t('已停止连续开窗，当前工具可自然返回。') })
    } else if (direct && direct.ticket === item.directTicket && direct.identity === windowIdentity(item)) {
      const { ticket, scope, acceptance } = direct
      applySnapshot(await plugin.request('guard.authorizeDirect', { ref: windowRef(item), ticket, scope, acceptance }))
      set(actionNoticeAtom, { message: t('已授权后继直接执行，未向本窗发指令。') })
      set(directForm, null)
    } else if (plan && item.canAuthorize) {
      applySnapshot(await plugin.request('guard.authorize', { ref: windowRef(item), plan }))
      set(actionNoticeAtom, { message: t('已向原 Chat 提交本次计划，将在授权范围内接力。') })
      set(grantForm, null)
    }
  } catch (err) { set(actionErrorAtom, fixedMessage(language(), err instanceof Error ? err.message : String(err))) }
  finally { set(busyKeyAtom, null) }
}

function progressText(p: RelayProgress) {
  return <Text size="xs" weight={p.last || p.full ? 'semibold' : 'medium'} tone={p.tone}>{p.label}</Text>
}

function chainControls(item: MonitoredSession, cfg: GuardSettings, compact = false) {
  const c = item.chain
  const disabled = !!read(busyKeyAtom)
  const lock = read(lockForm)
  const p = relayProgress(item, cfg)
  if (c && p) return <Stack gap={compact ? 'none' : 'xs'}>
    <Row gap="sm" justify="between" align="center">
      <Box direction="row" gap="xs" align="center" grow shrink minWidth={0} wrap>
        {p.stage ? <Text size="xs" weight="medium">{compact || c.direct ? p.stage : t('连续任务') + ' · ' + p.stage}</Text> : null}
        {progressText(p)}
      </Box>
      {!c.issue && !item.detached ? (
        <Box shrink={false}>
          <Button size="xs" variant="outline" tooltip={t('停止后续接力，当前操作自然结束')}
            disabled={disabled} onPress={() => void chainAction(item)}>{t('停止本链')}</Button>
        </Box>
      ) : null}
    </Row>
    {c.issue ? <Text size="xs" tone="warning">{fixedMessage(cfg.language, c.issue)}</Text> : null}
    {item.lockNearLimit ? <Text size="xs" tone="warning">{t('接近警戒线，无法解锁。请收尾后新开会话。')}</Text> : null}
    {c.issue && item.canReviewLock && !item.detached && item.agentState === 'working' ?
      lock && lock.id === c.id && lock.identity === windowIdentity(item) ? <Stack gap="xs">
        <Text size="xs">{t('已核对原窗和补充指令，确认任务范围安全？解锁只允许重新授权，不恢复旧计划，也不发送指令。')}</Text>
        <Row gap="xs" wrap>
          <Button size="xs" variant="ghost" disabled={disabled} onPress={() => set(lockForm, null)}>{t('取消')}</Button>
          <Button size="xs" variant="outline" disabled={disabled} onPress={() => reviewLock(item, lock.ticket)}>{t('确认解锁')}</Button>
        </Row>
      </Stack> :
      <Button size="xs" variant="outline" disabled={disabled} onPress={() => reviewLock(item)}>{t('核对并解锁')}</Button>
      : null}
  </Stack>
  if (item.detached || (!item.canAuthorize && !item.directTicket)) return null
  const identity = windowIdentity(item)
  const direct = read(directForm)
  const ticket = item.directTicket
  if (ticket && direct?.identity === identity && direct.ticket === ticket) {
    const template = directTemplate(item.project)
    const fields = [direct.scope, direct.acceptance]
    const filled = fields.every(s => s.trim())
    const hint = directHint(direct.scope, direct.acceptance)
    const edit = (patch: Partial<Pick<DirectForm, 'scope' | 'acceptance'>>) => {
      const draft = read(directForm)
      if (!read(busyKeyAtom) && draft?.identity === identity && draft.ticket === ticket)
        set(directForm, { ...draft, ...patch })
    }
    return <Stack gap="xs">
      <Text size="xs" weight="medium">{t('仅在刹车后续窗，不打断本窗。')}</Text>
      {template ? <Row gap="xs" align="center" wrap>
        <Button size="xs" variant="outline" disabled={disabled || filled} onPress={() => {
          const draft = read(directForm)
          if (read(busyKeyAtom) || draft?.identity !== identity || draft.ticket !== ticket) return
          set(directForm, { ...draft,
            scope: draft.scope.trim() ? draft.scope : template.scope,
            acceptance: draft.acceptance.trim() ? draft.acceptance : template.acceptance })
        }}>{t('填入通用模板')}</Button>
        <Text size="xs" muted>{t('只填空栏，可修改。')}</Text>
      </Row> : <Text size="xs" muted>{t('项目名不可用，请手动填写。')}</Text>}
      <Textarea label={t('任务范围')} rows={3} maxLength={DIRECT_FIELD_LIMIT} disabled={disabled} value={direct.scope}
        onChange={scope => edit({ scope })} />
      <Textarea label={t('验收要求')} rows={3} maxLength={DIRECT_FIELD_LIMIT} disabled={disabled} value={direct.acceptance}
        onChange={acceptance => edit({ acceptance })} />
      <Text size="xs" muted>{t('仅在刹车后核实 CONTINUE 才执行。沿用当前模型，最多再开 {0} 窗或 12 小时。内容临时存于本机并发给后继，请勿填写敏感信息。', cfg.maxRelaysPerChain - item.chainCount)}</Text>
      {hint ? <Text size="xs" muted={!filled} tone={filled ? 'warning' : undefined}>{t(hint)}</Text> : null}
      <Row gap="xs" wrap>
        <Button size="xs" variant="ghost" disabled={disabled} onPress={() => set(directForm, null)}>{t('取消')}</Button>
        <Button size="xs" variant="solid" tone="accent" disabled={disabled || !!hint}
          onPress={() => {
            const draft = read(directForm)
            if (draft?.identity === identity && draft.ticket === ticket && !directHint(draft.scope, draft.acceptance))
              void chainAction(item, undefined, draft)
          }}>{t('仅授权后继')}</Button>
      </Row>
    </Stack>
  }
  const form = read(grantForm)
  if (form?.identity !== identity) return <Stack gap="xs">
    {item.reauthorization ? <Text size="xs" tone="accent">{t('已解锁 · 请在 10 分钟内重新授权')}</Text> : null}
    <Row gap="xs" wrap>
      {ticket ? <Button size="xs" variant="ghost" disabled={disabled}
        onPress={() => { set(grantForm, null); set(directForm, { identity, ticket, scope: '', acceptance: '' }) }}>{t('单任务 · 到限续窗')}</Button> : null}
      {item.canAuthorize ? <Button size="xs" variant="ghost" disabled={disabled}
        onPress={() => { set(directForm, null); set(grantForm, { identity, plan: '' }) }}>{t('多阶段 · 本窗开始')}</Button> : null}
    </Row>
  </Stack>
  const hint = fixedMessage(cfg.language, planHint(form.plan, cfg.maxRelaysPerChain))
  return <Stack gap="xs">
    <Text size="xs" weight="medium">{t('立即把计划发到原 Chat，每行一个阶段。')}</Text>
    <Textarea label={t('已确认的阶段清单')} rows={3} maxLength={2000} disabled={disabled} value={form.plan}
      placeholder={t('每行一个开发阶段，包含验收要求')} onChange={plan => set(grantForm, { identity, plan })} />
    <Text size="xs" muted>{hint || t('发送到原 Chat，沿用当前模型。最多接力 {0} 次或 12 小时。计划临时存于本机，请勿填入敏感信息。', cfg.maxRelaysPerChain)}</Text>
    <Row gap="xs" wrap>
      <Button size="xs" variant="ghost" disabled={disabled} onPress={() => set(grantForm, null)}>{t('取消')}</Button>
      <Button size="xs" variant="solid" tone="accent" disabled={disabled || !!hint}
        onPress={() => void chainAction(item, form.plan)}>{t('确认并在原窗执行')}</Button>
    </Row>
  </Stack>
}

function taskForm(settings: GuardSettings) {
  const preset = read(presetAtom)
  const template = taskPresets(settings.language).find(p => p.value === preset)!
  const draft = read(draftsAtom)[preset]
  const prefix = featureTemplates.find(text => draft?.startsWith(text))
  const taskPrompt = read(approvedPlan)
    ? (draft && prefix && preset === 'feature' ? draft.slice(prefix.length).trimStart() : draft ?? '')
    : draft ?? template.text
  const model = read(taskModelAtom) ?? settings.defaultModel
  const strict = isStrictModel(model, settings.strictModelAliases)
  const effort = strict ? 'xhigh' : read(taskEffortAtom) ??
    (model.trim() === settings.defaultModel ? settings.defaultEffort : 'auto')
  const needsGoal = !taskPrompt.trim() || (preset === 'feature' && featureTemplates.some(text => text === taskPrompt.trim()))
  return { preset, taskPrompt, model, strict, effort, needsGoal }
}

const complianceOpenAtom = atom('complianceOpen', false, { persist: 'plugin' })
const complianceSinceAtom = atom('complianceSince', 0, { persist: 'plugin' })
const strictOpenAtom = atom(false)
const showAllReviews = atom(false)
const settingsOpen = atom('settingsOpen', false, { persist: 'plugin' })
const fullCards = atom('fullCards', false, { persist: 'plugin' })
const filterOpen = atom(false)
const helpOpen = atom(false)
const windowFilter = atom('all')
const windowQuery = atom('')
const expandedWindow = atom<string | null>(null)
// In memory only. A reused pane must never inherit another task's disclosure.
const openDetails = atom<string[]>([])
const FILTER_AT = 5
const PAGE_SIZE = 40
const windowPage = atom(0)

function resetFilters() {
  set(windowQuery, '')
  set(windowFilter, 'all')
  set(windowPage, 0)
}

function windowIdentity(s: MonitoredSession | WindowRef) {
  return JSON.stringify([s.workspaceId, s.key, s.stateStartedAt, s.terminalId, s.sessionId, s.rolloutId, s.reauthorization])
}
const reviewsOpen = atom(false)
const followUpsOpen = atom(false)
const grantsOpen = atom(false)

function panelWindows(snap: GuardSnapshot | null) {
  const retired: MonitoredSession[] = []
  const visible = (s: MonitoredSession) => {
    if (!snap || snap.lastError || !retireCard(s, snap.updatedAt)) return true
    retired.push(s)
    return false
  }
  const active = snap?.active.filter(visible) ?? []
  const finished = snap?.finished.filter(visible) ?? []
  const windows = [...active, ...finished]
  const shown = new Set(windows.map(s => s.reviewId))
  const reviews = snap?.reviews?.filter(r => !shown.has(r.id)) ?? []
  const followUps = retired.filter(needsFollowUp)
  const grants = retired.filter(s => s.canAuthorize && !s.detached && !needsFollowUp(s))
  return { active, finished, windows, reviews, followUps, grants }
}

const recentOpenAtom = atom('recentOpen', false, { persist: 'plugin' })
const logsOpenAtom = atom('logsOpen', false, { persist: 'plugin' })

const retiredWorkers = atom<string[]>([])

function applySnapshot(snap: GuardSnapshot): void {
  // Request replies and live pushes can arrive out of order. Compare before
  // mutating drafts, including when scans share a timestamp or the clock moves.
  const current = read(snapshotAtom)?.order
  const next = snap.order
  if (current && next) {
    if (current.instance === next.instance) {
      if (next.sequence < current.sequence) return
    } else {
      const retired = read(retiredWorkers)
      if (retired.includes(next.instance)) return
      set(retiredWorkers, [...retired.slice(-7), current.instance])
    }
  }
  set(snapshotErrorAtom, null)
  const direct = read(directForm)
  if (direct && !snap.active.some(s => s.directTicket === direct.ticket && windowIdentity(s) === direct.identity))
    set(directForm, null)
  const lock = read(lockForm)
  if (lock && !snap.active.some(s => !s.detached && s.canReviewLock && s.chain?.id === lock.id &&
      windowIdentity(s) === lock.identity)) set(lockForm, null)
  const grant = read(grantForm)
  if (grant && ![...snap.active, ...snap.finished].some(s => s.canAuthorize && windowIdentity(s) === grant.identity))
    set(grantForm, null)
  const form = read(bindingAtom)
  if (form && !snap.active.some(s => s.canBind && windowIdentity(s) === form.identity))
    set(bindingAtom, null)
  const { windows, reviews, followUps, grants } = panelWindows(snap)
  if (!reviews.length) set(reviewsOpen, false)
  if (!followUps.length) set(followUpsOpen, false)
  if (!grants.length) set(grantsOpen, false)
  // Keep an in-progress authorization draft accessible across the deadline.
  if (grant && panelWindows(read(snapshotAtom)).windows.some(s => windowIdentity(s) === grant.identity)) {
    if (grants.some(s => windowIdentity(s) === grant.identity)) set(grantsOpen, true)
    if (followUps.some(s => windowIdentity(s) === grant.identity)) set(followUpsOpen, true)
  }
  const expanded = read(expandedWindow)
  if (expanded && ![...windows, ...followUps].some(s => windowIdentity(s) === expanded))
    set(expandedWindow, null)
  const details = read(openDetails)
  if (details.length) {
    const available = new Set([...windows, ...followUps, ...grants].map(windowIdentity))
    const kept = details.filter(id => available.has(id))
    if (kept.length !== details.length) set(openDetails, kept)
  }
  if (windows.length < FILTER_AT) {
    resetFilters()
    set(filterOpen, false)
  }
  set(snapshotAtom, snap)
  set(loadingAtom, false)
  if (!snap.settings.enabled || !snap.settings.autoRelay) set(approvedPlan, false)
  const currentWs = read(selectedWorkspaceAtom)
  if (currentWs && !snap.workspaces.some(w => w.id === currentWs)) {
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
    const sameWorker = snap.order && snap.order.instance === current?.order?.instance
    if (!current || current === previous || sameWorker || snap.updatedAt > current.updatedAt) applySnapshot(snap)
  } catch (err) {
    // A newer push can win the race with a failed request during hot reload.
    if (read(snapshotAtom) === previous) {
      set(loadingAtom, false)
      set(snapshotErrorAtom, fixedMessage(language(), err instanceof Error ? err.message : String(err)))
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
    set(actionNoticeAtom, { message: next ? t('已开启全局自动守护') : t('已暂停自动守护（保留只读监控）') })
  } catch (err) {
    set(actionErrorAtom, fixedMessage(language(), err instanceof Error ? err.message : String(err)))
  }
}

async function changeOption(key: 'language' | 'autoRelay' | 'launchSurface' | 'mobileReport', value: boolean | 'chat' | 'terminal' | GuardSettings['language']): Promise<void> {
  set(actionErrorAtom, null)
  try {
    const snap = await plugin.request('guard.setSetting', { key, value })
    applySnapshot(snap)
  } catch (err) {
    set(actionErrorAtom, fixedMessage(language(), err instanceof Error ? err.message : String(err)))
  }
}

// Navigation is a one-off, user-initiated operation. Do not replace a guard
// warning or put its result in the persistent monitor/error area.
const locationAtom = atom<{
  identity: string; tag: string; review: boolean; time: string; message: string
} | null>(null)
let locationTimer: ReturnType<typeof setTimeout> | undefined
let locationEpoch = 0

function clearLocation() {
  locationEpoch++
  if (locationTimer !== undefined) clearTimeout(locationTimer)
  set(locationAtom, null)
}

async function locateWindow(item: MonitoredSession | WindowRef, tag: string, review = false) {
  if (read(busyKeyAtom)) return
  clearLocation()
  const epoch = locationEpoch
  set(busyKeyAtom, item.key)
  const identity = windowIdentity(item)
  const time = new Date().toTimeString().slice(0, 8)
  let result
  try {
    result = await plugin.request('guard.locate', 'project' in item ? windowRef(item) : item)
  } catch {
    result = { focused: false, message: t('定位结果未知，请核对会话后再粘贴。') }
  } finally { set(busyKeyAtom, null) }
  if (epoch !== locationEpoch) return
  set(locationAtom, { identity, tag, review, time, message: result.message })
  locationTimer = setTimeout(() => {
    if (epoch === locationEpoch) set(locationAtom, null)
  }, result.focused ? 5000 : 10000)
}

function locationResult(item: MonitoredSession | (WindowRef & { project: string }), review = false) {
  const note = read(locationAtom)
  if (!note || note.review !== review || note.identity !== windowIdentity(item)) return null
  const action = item.terminalId ? t('定位终端') : t('定位 Chat')
  return (
    <Box background="muted" radius="sm" padding="xs" minWidth={0} gap="none">
      <Row align="center" justify="between" gap="xs">
        <Text size="xs" weight="semibold">{action} · {note.time}</Text>
        <IconButton icon="close" size="xs" variant="ghost" label={t('关闭定位结果')} onPress={clearLocation} />
      </Row>
      <Text size="xs" muted truncate>{note.tag} · {item.project}</Text>
      <Text size="xs">{note.message}</Text>
    </Box>
  )
}

async function windowAction(item: MonitoredSession, action: 'prepare' | 'bind' | 'dismiss') {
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
      set(actionNoticeAtom, { message: t('已核验本轮任务，请查看当前刹车状态') })
    } else {
      applySnapshot(await plugin.request('guard.dismissFollowUp', ref))
    }
  } catch (err) {
    set(actionErrorAtom, fixedMessage(language(), err instanceof Error ? err.message : String(err)))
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
    set(actionErrorAtom, fixedMessage(language(), err instanceof Error ? err.message : String(err)))
  } finally {
    set(busyKeyAtom, null)
  }
}

async function dismissInterrupted(item: MonitoredSession): Promise<void> {
  set(busyKeyAtom, item.key)
  set(actionErrorAtom, null)
  try {
    applySnapshot(await plugin.request('guard.dismissInterrupted', {
      key: item.key, lastEventAt: item.lastEventAt, ...(item.reviewId ? { reviewId: item.reviewId } : {})
    }))
  } catch (err) {
    set(actionErrorAtom, fixedMessage(language(), err instanceof Error ? err.message : String(err)))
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
    set(actionErrorAtom, fixedMessage(language(), err instanceof Error ? err.message : String(err)))
  } finally {
    set(busyKeyAtom, null)
  }
}

async function openHandoffFile(workspaceId: string): Promise<void> {
  set(actionErrorAtom, null)
  try {
    const { opened } = await plugin.request('guard.openHandoff', { workspaceId })
    if (!opened) set(actionErrorAtom, t('无法打开该工作区的 HANDOFF.md'))
  } catch (err) {
    set(actionErrorAtom, fixedMessage(language(), err instanceof Error ? err.message : String(err)))
  }
}

async function submitQuickTask(): Promise<void> {
  if (read(launchingAtom)) return
  const workspaceId = read(selectedWorkspaceAtom)
  const snapshot = read(snapshotAtom)
  if (!snapshot) return
  const { preset, taskPrompt, model, effort, needsGoal } = taskForm(snapshot.settings)
  if (!modelName(model)) {
    set(actionErrorAtom, t('请输入有效的模型 ID'))
    return
  }
  if (!workspaceId || !snapshot.workspaces.some(w => w.id === workspaceId) || needsGoal) {
    set(actionErrorAtom, t('请先选择工作区并填写任务目标'))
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
      ...(continuous ? { continuous: true } : read(planFirst) ? { planFirst: true } : {})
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
      set(planFirst, false)
    }
    set(showNewTaskAtom, false)
    set(selectedWorkspaceAtom, '')
    set(actionNoticeAtom, { message: res.message, warning: !res.ok })
  } catch (err) {
    set(actionErrorAtom, fixedMessage(language(), err instanceof Error ? err.message : String(err)))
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
    set(actionErrorAtom, fixedMessage(language(), err instanceof Error ? err.message : String(err)))
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    { dispose: () => { locationEpoch++; clearTimeout(locationTimer) } },
    plugin.on('guard.updated', (snap) => {
      applySnapshot(snap)
    })
  )
  void fetchSnapshot(false)
}

function healthMeta(health: HealthStatus): { label: string; tone: Tone; border: boolean | Tone } {
  switch (health) {
    case 'interrupted':
      return { label: t('异常中断'), tone: 'danger', border: 'danger' }
    case 'stalled':
      return { label: t('疑似停滞'), tone: 'warning', border: 'warning' }
    case 'braked':
      return { label: t('已发刹车'), tone: 'warning', border: 'warning' }
    case 'managed':
      return { label: t('项目托管'), tone: 'accent', border: true }
    case 'ignored':
      return { label: t('已忽略'), tone: 'neutral', border: true }
    case 'normal':
    default:
      return { label: t('正常'), tone: 'success', border: true }
  }
}

function stateShortLabel(item: MonitoredSession): string {
  if (item.agentState === 'working' && item.health === 'stalled') return t('疑似停滞')
  switch (item.agentState) {
    case 'working':
      return t('运行中')
    case 'waiting':
      return t('等待中')
    case 'blocked':
      return t('需确认')
    case 'done':
      return t('已结束')
  }
}

function outcomeMeta(outcome: RelayOutcome): { label: string; tone: Tone } {
  switch (outcome) {
    case 'relayed':
      return { label: t('已接力'), tone: 'accent' }
    case 'needs_review':
      return { label: t('待核对'), tone: 'warning' }
    case 'done':
      return { label: 'DONE', tone: 'success' }
    case 'blocked':
      return { label: 'BLOCKED', tone: 'danger' }
    case 'chain_limit':
      return { label: t('达上限'), tone: 'warning' }
    case 'manual_stop':
      return { label: t('待手动'), tone: 'neutral' }
  }
}

function metricTone(pct: number): Tone {
  if (pct >= 100) return 'danger'
  if (pct >= 80) return 'warning'
  return 'neutral'
}

function userProgress(item: MonitoredSession) {
  if (item.userRoles === undefined || item.runtime?.rule === 'general') return null
  if (item.binding === 'previous' || item.incomplete || item.binding === 'unknown')
    return <Text size="xs" muted>{t('本地用户记录待核对')}</Text>
  const met = item.userRoles >= PIRTEN_LIMITS.minUsers
  return <Row gap="xs" wrap>
    <Text size="xs" tone={met ? 'neutral' : 'warning'}>{met
      ? t('本地用户记录 {0} 条 · 已达标（≥2）', item.userRoles)
      : t('本地用户记录 {0}/2 条 · 未达标', item.userRoles)}</Text>
    {item.instructionRoles ? <Text size="xs" muted>{t('含项目指令 {0} 条', item.instructionRoles)}</Text> : null}
  </Row>
}

function shortfall(item: MonitoredSession): string {
  const missing = []
  if (item.userRoles === undefined && roleEvidence(item) < 2) missing.push(t('用户角色证据不足'))
  if (item.rounds < PIRTEN_LIMITS.minRounds) missing.push(t('助手差 {0} 轮', PIRTEN_LIMITS.minRounds - item.rounds))
  return missing.join(' · ')
}

function reasonLabels(): Record<ComplianceReason, string> {
  return {
  modelSwitch: t('会话中切换模型'),
  modelMismatch: t('偏离启动模型'),
  effortMismatch: t('偏离 xhigh 档位'),
  compacted: t('上下文已压缩'),
  missingTool: t('工具结果缺失'),
  overLimit: t('助手超过 {0} 轮', PIRTEN_LIMITS.maxRounds),
  error: t('本轮有报错'),
  interrupted: t('中断结束'),
  priorAbnormal: t('此前曾中断或出错'),
  fewBoth: t('用户和助手轮数均不足'),
  fewUsers: t('用户角色证据不足'),
  noTools: t('无工具调用'),
  unknownTool: t('编程工具待核对'),
  boundary: t('15 轮临界'),
  fewRounds: t('助手不足 {0} 轮', PIRTEN_LIMITS.minRounds)
}

}

function reasonRows(counts: ReasonCounts, grouped = false) {
  const labels = reasonLabels()
  return (Object.keys(labels) as ComplianceReason[])
    .map((key) => ({ key, count: counts[key] ?? 0 }))
    .filter(({ count }) => count > 0)
    .sort((a, b) => b.count - a.count)
    .map(({ key, count }, _, reasons) => (
      <Row key={key} justify="between" align="center" gap="xs">
        <Box grow shrink minWidth={0}><Text size="xs">{labels[key]}</Text></Box>
        {grouped && reasons.length === 1 ? null : (
          <Box shrink={false}><Text size="xs" weight="medium">{count === 1 ? t('1 场') : t('{0} 场', count)}</Text></Box>
        )}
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
          <Text size="sm" weight="semibold">{t('达标 {0} 场', passed)}</Text>
          <Text size="sm" weight="semibold">{t('未达标 {0} 场', missed)}</Text>
        </Row>
      ) : (
        <Text size="sm">{unknown ? t('暂无可判定样本') : since ? t('起点后暂无新会话结束') : t('暂无可统计的已结束会话')}</Text>
      )}
      {missed ? (
        <Box gap="none" paddingX="sm">
          <Text size="xs" muted>{t('未达标原因')}</Text>
          {reasonRows(stats.failures, true)}
        </Box>
      ) : null}
      {unknown ? (
        <Box padding="xs" gap="xs" background="muted" radius="sm">
          <Text size="sm" weight="semibold">{t('存疑 {0} 场 · 不计入分母', unknown)}</Text>
          <Box gap="none" paddingX="sm">
            <Text size="xs" muted>{t('存疑原因')}</Text>
            {reasonRows(stats.uncertain, true)}
          </Box>
        </Box>
      ) : null}
      <Text size="xs" muted>{t('达标率 = 达标场数 ÷ 可判定场数。仅统计有模型证据的严格会话，收录、豁免和判卷以 Pirten 官网为准。')}</Text>
      <Separator />
      {since ? (
        <Stack gap="xs">
          <Text size="xs">{t('仅统计 {0} 起新开的会话', localTime(since))}</Text>
          {before || undated ? <Text size="xs" muted>{t('起点前 {0} 场 · 开始时间未知 {1} 场', before, undated)}</Text> : null}
        </Stack>
      ) : <Text size="xs" muted>{t('规则变更后，可从现在起只看新开的会话。')}</Text>}
      <Button size="sm" variant="outline" onPress={() => set(complianceSinceAtom, since ? 0 : Date.now())}>
        {since ? t('恢复默认统计') : t('从现在起统计')}
      </Button>
      {metrics && strict !== null ? (
        <Collapsible key="strict-history" title={t('严格对照 · {0}/{1} 场 ({2}%)', metrics.passed, metrics.total, strict)}
          open={read(strictOpenAtom)} onChange={(value) => set(strictOpenAtom, value)}>
          <Stack gap="xs">
            <Text size="xs" muted>{t('近 {0} 场均按当前规则复核，含存疑场次，不受统计起点影响。', metrics.total)}</Text>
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
  const scope = since ? t('起点后 {0} 场', counted + unknown) : t('本地近 {0} 场', counted + unknown)
  const note = unknown ? t('可判定 {0} 场', counted) : counted > 0 && counted < 5 ? t('样本较少') : t('按当前规则估算')
  const columns = [
    [t('缓存命中'), metrics?.cachePct == null ? '—' : metrics.cachePct + '%'],
    [t('输出 t/s'), speed == null ? '—' : speed >= 10000 ? '≥10k' : speed.toFixed(speed >= 100 ? 0 : 1)]
  ]
  return (
    <Box minWidth={0} gap="xs">
      <List label={open ? t('收起合规明细') : t('展开合规明细')}>
        <ListItem onPress={() => update(complianceOpenAtom, value => !value)}>
          <Box grow minWidth={0} columns={3} gap="none" width="100%">
            {columns.map(([label, value]) => (
              <Box key={label} gap="none" align="center" minWidth={0}>
                <Text size="xs" muted>{label}</Text>
                <Text size="sm" weight="semibold">{value}</Text>
              </Box>
            ))}
            <Box gap="none" align="center" minWidth={0}>
              <Row gap="none" align="center">
                <Text size="xs" tone="accent">{t('估算达标')}</Text>
                <Text size="xs" tone="accent">{open ? '▴' : '▾'}</Text>
              </Row>
              <Text size="sm" weight="semibold">{percent === null ? '—' : percent + '%'}</Text>
            </Box>
          </Box>
        </ListItem>
      </List>
      {open ? (
        <Box padding="xs" gap="xs" border radius="md" background="card" minWidth={0}>
          <Text size="xs" muted>{t('缓存命中')} · {t('输入占比')} / {t('平均输出')} · tokens/s</Text>
          <Row justify="between" align="center" wrap>
            <Text size="sm" weight="semibold">{t('估算合规')}</Text>
            <Text size="xs" muted>{counted ? t('{0}/{1} 场', passed, counted) : unknown ? t('全部存疑') : since ? t('等待新场次') : t('近 {0} 场', RECENT_LIMIT)}</Text>
          </Row>
          {metrics?.total || since ? <Text size="xs" muted>{scope} · {note}</Text> : null}
          {complianceDetails(metrics, stats, since)}
        </Box>
      ) : null}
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

function closingNormally(item: MonitoredSession) {
  return item.health === 'braked' && (item.warned || !!item.closing) && !item.defense &&
    !item.runtime?.redline && !item.missingTools && !item.incomplete && !item.chain?.issue
}

// Keep the distinguishing suffix of long project and branch names.
function compactName(value: string, limit: number) {
  const chars = Array.from(value)
  const budget = /[^\x00-\x7f]/.test(value) ? Math.ceil(limit * .65) : limit
  return chars.length > budget ? chars.slice(0, budget - 5).join('') + '…' + chars.slice(-4).join('') : value
}

function canRequestBrake(item: MonitoredSession, atLimit: boolean) {
  return !item.warned && !atLimit && item.agentState === 'working' && !item.brakeUnavailable &&
    !item.ignored && !item.managedByProjectRelay && !!item.sessionId &&
    item.roundStatus !== 'unknown' && item.health !== 'interrupted'
}

function sessionMeters(item: MonitoredSession, settings: GuardSettings, tag: string,
  risk: ReturnType<typeof waterline>, compact = false) {
  const limits = windowLimits(item, settings)
  const contextK = Math.floor(item.contextTokens / 1000)
  const roundsLabel = t('轮数 {0}/{1}', item.rounds, limits.warningRounds)
  const contextLabel = item.contextTokens ? t('上下文 {0}K/{1}K', contextK, limits.warningTokensK) : t('上下文待同步')
  const meter = (name: string, value: string, percent: number, label: string) => (
    <Box minWidth={0} gap="none" justify="end">
      <Row gap="xs" align="center" justify="between" wrap>
        <Text size="xs" muted>{name}</Text>
        <Text size="sm" weight="semibold" tone={metricTone(percent)}>{value}</Text>
      </Row>
      <Progress label={label} labelHidden value={Math.min(100, Math.max(0, percent))} />
    </Box>
  )
  return <Box columns={2} gap="sm" minWidth={0} width="100%">
    {meter(t('轮数'), `${item.rounds}/${limits.warningRounds}`, risk.rounds,
      compact ? tag + ' · ' + roundsLabel : t('{0} 助手轮数相对 {1} 轮警戒线', item.project, limits.warningRounds))}
    {meter(t('上下文'), item.contextTokens ? `${contextK}K/${limits.warningTokensK}K` : t('待同步'), risk.tokens,
      compact ? tag + ' · ' + contextLabel : t('{0} 上下文进度', item.project))}
  </Box>
}

function compactRow(item: MonitoredSession, tag: string, settings: GuardSettings, busyKey: string | null) {
  const identity = windowIdentity(item)
  if (read(expandedWindow) === identity) return renderSessionCard(item, settings, busyKey, tag, true)
  const review = windowReview(item, settings.language)
  const risk = waterline(item, settings, review)
  const done = item.agentState === 'done'
  const meta = healthMeta(item.health)
  const relay = !item.chain && relayProgress(item, settings)
  const closing = closingNormally(item) && !review.hard
  const state = needsFollowUp(item) ? t('已结束 · 待跟进') : stateShortLabel(item)
  const status = review.hard ? t('已达上限') : risk.intervention && risk.level >= 2 ? t('需人工收尾')
    : closing ? risk.level >= 3 ? risk.label : t('收尾中') : item.health !== 'normal' ? meta.label : item.runtime?.redline ? t('严格告警')
    : risk.label || (item.brakeUnavailable && item.agentState === 'working' ? t('仅监控') : state)
  const tone: Tone = review.urgent || item.health === 'interrupted' || (risk.intervention && risk.level >= 2)
    ? 'danger' : closing && !review.compactIssues.length ? 'accent'
    : risk.level || item.agentState === 'blocked' || review.compactIssues.length ? 'warning'
    : item.health !== 'normal' ? meta.tone : 'neutral'
  return (
    <Box key={item.key} minWidth={0} gap="none" paddingY="xs">
      <Row gap="xs" align="center">
        <Box direction="row" align="center" gap="xs" minWidth={0} grow shrink>
          <Box minWidth={0} shrink>
            <Text size="md" weight="semibold" truncate>{compactName(item.project, 22)}</Text>
          </Box>
          {item.branch ? <Box minWidth={0} maxWidth="40%" shrink>
            <Text size="xs" muted truncate>{compactName(item.branch, 12)}</Text>
          </Box> : null}
        </Box>
        <Box direction="row" gap="sm" align="center" shrink={false}>
          {!item.detached && risk.current && !item.brakeReason && item.binding !== 'observed' && canRequestBrake(item, review.hard) ? (
            <Button size="xs" variant="outline" tone="warning" tooltip={t('向 {0} {1} 发送收尾提醒', item.project, tag)}
              disabled={!!busyKey} onPress={() => brakeWindow(item)}>{t('刹车')}</Button>
          ) : null}
          <Row gap="xs" align="center">
            {!item.detached && (item.terminalId || item.sessionId) ? (
              <IconButton label={t('定位 {0} {1}', item.project, tag)} icon={item.terminalId ? 'terminal' : 'search'}
                tooltip={item.terminalId ? t('核对并聚焦原终端') : t('仅打开工作区，不选择 Chat 标签或发送消息')} variant="ghost" size="xs"
                disabled={!!busyKey} onPress={() => locateWindow(item, tag)} />
            ) : null}
            <IconButton label={t('{0}窗口 {1} {2}', t('展开'), item.project, tag)}
              icon="expand" variant="ghost" size="xs" onPress={() => set(expandedWindow, identity)} />
          </Row>
        </Box>
      </Row>
      <Row justify="between" align="start" gap="xs">
        <Box direction="row" align="center" gap="xs" wrap grow shrink minWidth={0}>
          <Text size="xs" tone={tone} weight="medium">{status}</Text>
          {status !== state && (done || item.agentState === 'blocked') ? <Text size="xs">{state}</Text> : null}
          {item.binding === 'observed' ? <Text size="xs" muted>{t('估算')}</Text> : null}
          {relay ? <Box maxWidth="100%" shrink={false}>{progressText(relay)}</Box> : null}
        </Box>
        <Box shrink={false}><Text size="xs" muted>{tag}</Text></Box>
      </Row>
      {review.unknown || item.binding === 'unknown' ? <Text size="xs" muted>{t('进度待核对')}</Text>
        : sessionMeters(item, settings, tag, risk, true)}
      {item.chain || item.reauthorization ? chainControls(item, settings, true) : null}
      {(item.health === 'braked' || item.health === 'stalled' || item.health === 'interrupted') && item.healthReason ?
        <Text size="xs" muted={closing} tone={closing ? 'neutral' : item.health === 'interrupted' ? 'danger' : 'warning'}>{item.healthReason}</Text> : null}
      {review.compactIssues.length ? <Text size="xs" tone={tone}>{review.compactIssues.join(' · ')}</Text> : null}
      {locationResult(item)}
      <Separator />
    </Box>
  )
}

function compactWindows(items: MonitoredSession[], settings: GuardSettings, busyKey: string | null,
  tags: Map<MonitoredSession, string>, archived: MonitoredSession[]) {
  const filter = read(windowFilter)
  const query = read(windowQuery)
  const needle = query.trim().toLowerCase()
  const filtered = filter !== 'all' || !!needle
  // An explicit follow-up search also includes archived rows. Keep the
  // default list and its count independent of retained history.
  const includeArchived = filter === 'follow' && items.length >= FILTER_AT
  const candidates = includeArchived ? [...items, ...archived] : items
  const rows = candidates.sort((a, b) => compareWindows(a, b, settings)).map(item => {
    const tag = tags.get(item)!
    const review = windowReview(item, settings.language)
    const priority = windowPriority(item, settings, review)
    const high = priority <= 2
    return { item, tag, high, attention: high || priority <= 4 || !!review.compactIssues.length ||
      !!relayProgress(item, settings)?.attention }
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
  const follow = items.filter(needsFollowUp).length + archived.length
  return (
    <Box gap="xs" minWidth={0}>
      {items.length >= FILTER_AT && read(filterOpen) ? (
        <Box direction="column" align="stretch" width="100%" minWidth={0} gap="xs">
          <Select label={t('窗口筛选')} labelHidden value={filter}
            options={[
              { value: 'all', label: t('全部窗口 ({0})', items.length) },
              { value: 'attention', label: t('待核对 ({0})', rows.filter(r => r.attention).length) },
              { value: 'active', label: t('未结束') }, { value: 'finished', label: t('已结束') },
              { value: 'follow', label: t('待跟进 ({0})', follow) },
              { value: 'chat', label: t('原生 Chat') }, { value: 'cli', label: t('CLI 终端') }
            ]} onChange={value => { set(windowFilter, value); set(windowPage, 0) }} />
          <Input label={t('搜索窗口')} labelHidden type="search" maxLength={80} placeholder={t('项目、标识或模型')}
            value={query} onChange={value => { set(windowQuery, value); set(windowPage, 0) }} />
        </Box>
      ) : null}
      {filtered || hidden || pages > 1 ? (
        <Row align="center" justify="between" gap="xs" wrap>
          <Text size="xs" muted>{t('本页 {0} · 匹配 {1} / {2}', shown.length, matches.length, rows.length)}</Text>
          {hidden ? <Text size="xs" tone="danger">{t('未显示 {0} 个高风险窗口', hidden)}</Text> : null}
          {filtered ? <Button size="xs" variant="outline" onPress={resetFilters}>{t('清除筛选')}</Button> : null}
        </Row>
      ) : null}
      {pages > 1 ? (
        <Row align="center" justify="between" gap="xs" wrap>
          <Button size="xs" variant="ghost" disabled={!page} onPress={() => set(windowPage, page - 1)}>{t('上一页')}</Button>
          <Text size="xs">{`${page + 1} / ${pages}`}</Text>
          <Button size="xs" variant="ghost" disabled={page + 1 >= pages} onPress={() => set(windowPage, page + 1)}>{t('下一页')}</Button>
        </Row>
      ) : null}
      {!shown.length ? <Text size="sm" muted>{t('没有匹配的窗口')}</Text> : null}
      {shown.map(({ item, tag }) => compactRow(item, tag, settings, busyKey))}
    </Box>
  )
}

function reviewList(windows: MonitoredSession[], settings: GuardSettings, tags: Map<MonitoredSession, string>) {
  const cadence = windows.some(s => s.agentState !== 'done') ? t('每 {0} 秒', settings.pollIntervalSec) : t('空闲时降频')
  const rows = windows.map(item => {
    const review = windowReview(item, settings.language)
    const risk = waterline(item, settings, review)
    const relay = relayProgress(item, settings)
    // A healthy new task does not need a duplicate local-minimum reminder above the cards.
    if (item.health === 'normal' && !item.brakeUnavailable && item.binding !== 'observed')
      review.issues = [...review.compactIssues]
    if (relay?.attention) review.issues.push([relay.stage, relay.label].filter(Boolean).join(' · '))
    if (risk.intervention && risk.level < 4 && !item.defense) {
      review.issues.unshift(risk.level >= 2 ? t('需人工收尾') : t('接近警戒线，请核对原窗口'))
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
        <Text size="sm" weight="semibold">{t('待核对窗口 · {0}', rows.length)}</Text>
        <Text size="xs" muted>{t('其中已结束 {0} · {1}', finished, cadence)}</Text>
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
                label={t('定位待核对窗口 {0} {1}', item.project, tags.get(item))} tooltip={item.terminalId ? t('核对并聚焦原终端') : t('仅打开工作区，不选择 Chat 标签或发送消息')}
                disabled={!!read(busyKeyAtom)} onPress={() => locateWindow(item, tags.get(item) ?? windowTag(item), true)} />
            ) : null}
          </Row>
          <Text size="xs" tone={urgent ? 'danger' : 'warning'}>
            {[stateShortLabel(item), ...(item.binding === 'observed' ? [t('估算')] : []), ...issues].join(' · ')}
          </Text>
          {locationResult(item, true)}
        </Box>
      ))}
      {rows.length > 3 ? (
        <Button size="xs" variant="outline" onPress={() => set(showAllReviews, !all)}>
          {all ? t('收起列表') : t('查看全部 {0} 个窗口', rows.length)}
        </Button>
      ) : null}
      <Separator />
      <Text size="xs" muted>{t('只在有实际需求或验收反馈时沟通。刹车不代表本人追问，请勿凑轮或强行中断。')}</Text>
    </Box>
  )
}

function sessionDetails(item: MonitoredSession, settings: GuardSettings, tag: string, atLimit: boolean) {
  const identity = windowIdentity(item)
  const open = read(openDetails).includes(identity)
  const runtime = item.runtime
  const known = item.roundStatus !== 'unknown'
  const first = !item.chain && item.relayOrigin === 'first' && !relayProgress(item, settings)
  const until = item.chain && !item.chain.issue && !item.detached ? item.chain.until : undefined
  const receipt = item.binding === 'launch' ? item.terminalId ? t('已核验接力终端与启动标记') : t('已核验 Chat 回执与线程')
    : item.binding === 'manual' ? t('已人工核验本轮终端') : item.binding === 'event' ? t('已核验本轮终端事件')
    : item.binding === 'observed' ? t('估算 · 日志 ') + (item.rolloutId?.slice(-6) || t('待核对')) : ''
  const deficit = !atLimit && runtime?.rule !== 'general' && item.roundStatus === 'below_minimum' &&
    item.binding !== 'previous' && !item.incomplete ? shortfall(item) : ''
  if (!item.branch && !runtime && !known && !receipt && !first && until === undefined)
    return <Text size="xs" muted>{tag}</Text>
  return <Collapsible title={t('详情 · {0}', tag)} open={open}
    onChange={show => update(openDetails, ids => show ? [...ids, identity] : ids.filter(id => id !== identity))}>
    {open ? <Box minWidth={0} gap="xs">
      {item.branch ? <Text size="xs" muted>{item.branch}</Text> : null}
      {runtime ? <Stack gap="none">
        <Text size="xs" muted>{runtimeLabel(runtime, settings.language)}</Text>
        {runtime.expectedModel && (!runtime.model || runtime.modelMismatch || runtime.effortMismatch) ? (
          <Text size="xs" muted>{[t('启动要求'), runtime.expectedModel, runtime.expectedEffort].filter(Boolean).join(' · ')}</Text>
        ) : null}
        <Text size="xs" muted>{runtimeUsage(runtime, settings.language)}</Text>
      </Stack> : null}
      {known ? <Stack gap="none">
        <Row gap="xs" wrap>
          <Text size="xs" muted>{t('提交 {0} 次', Math.max(0, item.userTurns - (item.brakeTurns ?? 0)))}</Text>
          <Text size="xs" muted>{t('助手 {0} 轮', item.rounds)}</Text>
          <Text size="xs" muted>{runtime?.rule !== 'general' && item.programTools !== undefined
            ? t('工具 {0} 次 · 编程 {1}', item.toolCalls, item.programTools) : t('工具 {0} 次', item.toolCalls)}</Text>
        </Row>
        {userProgress(item)}
        {deficit ? <Text size="xs" muted>{deficit}</Text> : null}
      </Stack> : null}
      {receipt ? <Text size="xs" muted>{receipt}</Text> : null}
      {first ? <Text size="xs" muted>{t('首窗 · 尚未接力')}</Text> : null}
      {until !== undefined ? <Text size="xs" muted>{t('授权至 {0}', localTime(until))}</Text> : null}
    </Box> : null}
  </Collapsible>
}

function renderSessionCard(
  item: MonitoredSession,
  settings: GuardSettings,
  busyKey: string | null,
  tag = windowTag(item),
  inList = false
) {
  const review = windowReview(item, settings.language)
  const meta = healthMeta(item.health)
  const known = item.roundStatus !== 'unknown'
  const runtime = item.runtime
  const changes = runtimeIssues(runtime, settings.language)
  const below = runtime?.rule !== 'general' && item.roundStatus === 'below_minimum'
  const atLimit = review.hard
  const done = item.agentState === 'done'
  const state = stateShortLabel(item)
  const risk = waterline(item, settings, review)
  // The hard limit has its own prominent callout below.
  const alerts = atLimit ? review.alerts.slice(1) : review.alerts
  const tone: Tone = risk.level >= 2 ? 'danger' : 'warning'
  const closing = closingNormally(item) && !atLimit
  const relay = relayProgress(item, settings)
  const badge: { tone: Tone; label: string } = atLimit ? { tone: 'danger', label: t('已达上限') }
    : closing && risk.level >= 3 ? { tone: 'danger', label: risk.label }
    : closing ? { tone: 'accent', label: t('收尾中') }
    : item.health !== 'normal' ? meta
    : runtime?.redline ? { tone: 'danger', label: t('严格规则告警') }
    : changes.length && !risk.level ? { tone: 'warning', label: t('配置变更') }
    : done ? { tone: 'neutral', label: below ? t('未达标') : t('已结束') }
    : risk.level ? { tone, label: risk.label }
    : item.brakeUnavailable || !item.sessionId || !settings.enabled || !risk.current ? { tone: 'neutral', label: t('仅监控') }
    : below && item.rounds >= PIRTEN_LIMITS.minRounds ? { tone: 'neutral', label: t('未达线') }
    : { tone: item.agentState === 'blocked' ? 'warning' : item.agentState === 'working' ? meta.tone : 'neutral', label: state }
  const form = read(bindingAtom)
  const isBusy = busyKey === item.key
  const canBrake = !isBusy && canRequestBrake(item, atLimit)

  const reason = canBrake || done || closing ? '' : isBusy ? t('正在核对窗口') : item.brakeReason ||
    (atLimit ? t('已达上限，禁止续发') : item.warned ? t('已发送过刹车提醒') :
      item.healthReason || (item.agentState !== 'working' ? t('正在等待输入或确认') : t('尚未核实当前线程，仅监控')))
  const canBind = item.canBind && !done && !atLimit
  return (
    <Box
      key={item.key}
      padding="sm"
      gap="xs"
      border={runtime?.redline || (closing && risk.level >= 3) ? 'danger' : closing ? true : risk.level && item.health === 'normal' || atLimit ? tone : meta.border}
      minWidth={0}
      radius="md"
      background="card"
    >
      <Row justify="between" align="center" gap="xs">
        <Box grow shrink minWidth={0}>
          <Text size="md" weight="semibold">{item.project}</Text>
        </Box>
        <Box shrink={false} maxWidth="100%"><Badge tone={badge.tone}>{badge.label}</Badge></Box>
        {inList ? <IconButton label={t('{0}窗口 {1} {2}', t('收起'), item.project, tag)}
          icon="collapse" variant="ghost" size="xs" onPress={() => set(expandedWindow, null)} /> : null}
      </Row>
      {done && item.title && item.title !== 'Codex' ? (
        <Text size="sm" truncate>{item.title.replace(/【Codex Relay Guard (?:启动标记|Launch ID)[^】]*(】|$)/g, t('接力任务'))}</Text>
      ) : null}
      {review.unknown || item.binding === 'unknown'
        ? <Text size="xs" muted>{known ? t('进度待核对') : t('等待匹配会话记录')}</Text>
        : sessionMeters(item, settings, tag, risk)}

      {atLimit ? (
        <Box padding="xs" radius="sm" background="danger">
          <Text size="xs" weight="semibold">
            {item.contextTokens >= FINAL_LIMITS.hardTokens ? t('已达 250K 上限，请勿继续发送。') :
              item.pendingLimit ? t('第 100 次响应待同步，请勿继续发送。') :
              item.roundStatus === 'over_limit' ? t('已超过 100 轮上限，请勿继续发送。') : t('已达 100 轮上限，请勿继续发送。')}
          </Text>
        </Box>
      ) : done && below && !review.unknown ? (
        <Text size="xs" tone="warning">{t('请核对原会话，仅在有真实开发任务时继续。')}</Text>
      ) : null}
      {alerts.length ? <Text size="xs" tone={review.urgent ? 'danger' : 'warning'}>{alerts.join(' · ')}</Text> : null}
      {brakeCaution(item) ? <Text size="xs" tone="warning">{t('用户记录含 {0} 次刹车，不能据此确认真实交互。', item.brakeTurns)}</Text> : null}
      {!item.chain && relay ? progressText(relay) : null}
      {chainControls(item, settings)}
      {relay?.full && !atLimit ? <Text size="xs" tone="warning">{t('接力次数已满，当前窗口可正常收尾。')}</Text> : null}
      {item.detached && done ? <Text size="xs" tone="warning">{t('原窗口未列出，请在 Orca 历史中按标题和会话标识查找。')}</Text> : null}
      {item.healthReason && item.healthReason !== reason ? (
        <Text
          size="xs"
          tone={closing ? 'accent' : item.health === 'interrupted' ? 'danger' : item.health === 'stalled' || item.health === 'braked' ? 'warning' : 'neutral'}
          muted={item.health === 'ignored' || item.health === 'managed'}
        >
          {item.healthReason}
        </Text>
      ) : null}

      {risk.intervention && !atLimit ? (
        <Text size="sm" weight="semibold" tone={tone}>
          {risk.level >= 2 ? t('需人工收尾 · ') : t('请提前核对 · ')}
          {settings.enabled ? t('无法自动刹车') : t('自动守护已暂停')}
        </Text>
      ) : null}
      {reason ? <Text size="xs" tone={item.health === 'interrupted' ? 'danger' : risk.level ? tone : 'neutral'}>
        {item.health === 'braked' || item.health === 'interrupted' ? reason : t('刹车不可用 · ') + reason}
      </Text> : null}
      {canBind && form?.identity === windowIdentity(item) ? (
        <Box gap="xs" padding="xs" border radius="sm">
          <Text size="xs">{t('请在刚定位的终端用 /status 查看 Session，2 分钟内贴入完整 ID。仅绑定本轮，达到警戒线时可能立即自动刹车。')}</Text>
          <Input label={t('本轮会话 ID')} maxLength={38} value={form.thread} placeholder={t('完整 UUID，不能只填末六位')}
            onChange={thread => set(bindingAtom, { ...form, thread })} />
          <Row gap="xs" wrap>
            <Button size="xs" disabled={isBusy || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(form.thread.trim())}
              onPress={() => windowAction(item, 'bind')}>{t('确认绑定本轮')}</Button>
            <Button size="xs" variant="ghost" onPress={() => set(bindingAtom, null)}>{t('取消')}</Button>
          </Row>
        </Box>
      ) : canBind ? (
        <Button size="xs" variant="outline" disabled={isBusy}
          onPress={() => windowAction(item, 'prepare')}>{t('定位并核对会话')}</Button>
      ) : null}
      {!done && item.terminalId && !item.sessionId && !item.warned && !atLimit && !item.ignored &&
        !item.managedByProjectRelay && item.agentState === 'working' ? (
        <Text size="xs" muted>{t('无法绑定时，请核对原终端，等工具返回后手动收尾。只读任务仅在对话中汇报。请勿强停或重复发送。')}</Text>
      ) : null}
      {/* Let the action group wrap as a unit on narrow sidebars. */}
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center" wrap>
          {badge.label !== state ? <Text size="xs" muted>{state}</Text> : null}
          {item.binding === 'observed' ? <Text size="xs" muted>{t('估算')}</Text> : null}
          {item.showActivityTime ? <RelativeTime at={item.lastEventAt} format="short" muted /> : null}
        </Row>
        <Row gap="xs" align="center" wrap>
          {!done && !item.detached && (item.terminalId || item.sessionId) ? (
            <IconButton
              icon={item.terminalId ? 'terminal' : 'search'}
              label={t('定位 {0} {1}', item.project, tag)}
              tooltip={item.terminalId ? t('核对并聚焦原终端') : t('仅打开工作区，不选择 Chat 标签或发送消息')}
              size="xs"
              variant="ghost"
              disabled={!!busyKey} onPress={() => locateWindow(item, tag)}
            />
          ) : null}
          {item.hasHandoff ? (
            <IconButton
              icon="file-text"
              label={t('打开 {0} HANDOFF.md', item.project)}
              tooltip={t('打开 HANDOFF.md')}
              size="xs"
              variant="ghost"
              onPress={() => openHandoffFile(item.workspaceId)}
            />
          ) : null}
          {done && !item.detached ? (
            <Button size="xs" variant="outline" disabled={!!busyKey}
              tooltip={item.terminalId ? t('核对并聚焦原终端') : t('仅打开工作区，不选择 Chat 标签或发送消息')}
              onPress={() => locateWindow(item, tag)}>{item.terminalId ? t('定位终端') : t('定位 Chat')}</Button>
          ) : null}
          {item.followUp ? (
            <Button size="xs" variant="ghost" disabled={isBusy} tooltip={t('仅移除此条跟进，不关闭会话')}
              onPress={() => windowAction(item, 'dismiss')}>{t('清除跟进')}</Button>
          ) : done && item.health === 'interrupted' ? (
            <Button
              size="xs"
              variant="outline"
              tooltip={t('只移除此卡片，保留终端和工作区')}
              disabled={isBusy}
              onPress={() => dismissInterrupted(item)}
            >
              {t('清除卡片')}</Button>
          ) : !done ? (
          <Button
            size="xs"
            variant="outline"
            tone={item.warned ? 'neutral' : 'warning'}
            icon="stop"
            tooltip={closing ? item.healthReason || t('收尾中') : reason || t('提前提醒当前窗口收尾')}
            disabled={!canBrake}
            onPress={() => brakeWindow(item)}
          >
            {item.warned ? t('已刹车') : t('刹车')}
          </Button>
          ) : null}
          {!done ? <IconButton
            icon={item.ignored ? 'play' : 'pause'}
            label={item.ignored ? t('恢复监控 {0}', item.project) : t('忽略窗口 {0}', item.project)}
            tooltip={item.ignored ? t('恢复监控') : t('忽略此窗口')}
            size="xs"
            variant="ghost"
            disabled={isBusy}
            onPress={() => toggleIgnoreWindow(item.key, !item.ignored)}
          /> : null}
        </Row>
      </Row>
      {locationResult(item)}
      {sessionDetails(item, settings, tag, atLimit)}
    </Box>
  )
}

async function acknowledge(id: string) {
  if (read(busyKeyAtom)) return
  set(busyKeyAtom, id)
  set(actionErrorAtom, null)
  try {
    applySnapshot(await plugin.request('guard.acknowledgeReview', { id }))
  } catch (err) {
    set(actionErrorAtom, fixedMessage(language(), err instanceof Error ? err.message : String(err)))
  } finally {
    set(busyKeyAtom, null)
  }
}

function endedReviews(rows: EndedReview[], busy: string | null) {
  if (!rows.length) return null
  const open = read(reviewsOpen)
  return <Box gap="xs" minWidth={0}>
    <Row justify="between" align="center" wrap gap="xs">
      <Text tone="warning" weight="semibold" size="xs">{t('待核对记录 ({0})', rows.length)}</Text>
      <Button size="xs" variant="ghost" onPress={() => set(reviewsOpen, !open)}>
        {open ? t('收起核对记录') : t('查看核对记录')}
      </Button>
    </Row>
    {open ? <Box gap="xs" maxHeight={280} scroll="y" minWidth={0}>
      {rows.map(({ id, project, at, reason, suffix, ref }) =>
        <Box key={id} padding="xs" gap="xs" border radius="sm" minWidth={0}>
          <Row justify="between" align="center" wrap gap="xs">
            <Text size="xs" weight="semibold" truncate>{project} · {suffix}</Text>
            <RelativeTime at={at} format="short" muted />
          </Row>
          <Text tone="warning" size="xs">{fixedMessage(language(), reason)}</Text>
          <Row wrap gap="xs" justify="end">
            {ref ? <Button size="xs" variant="ghost" disabled={!!busy}
              onPress={() => locateWindow(ref, suffix, true)}>{ref.terminalId ? t('定位终端') : t('定位 Chat')}</Button> : null}
            <Button size="xs" variant="outline" disabled={!!busy}
              tooltip={t('仅收起本次提醒，保留历史和接力状态')} onPress={() => acknowledge(id)}>{t('已核对')}</Button>
          </Row>
          {ref ? locationResult({ ...ref, project }, true) : null}
        </Box>)}
    </Box> : null}
  </Box>
}

function archivedCards(rows: MonitoredSession[], follow: boolean, settings: GuardSettings, busy: string | null) {
  if (!rows.length) return null
  const state = follow ? followUpsOpen : grantsOpen
  const tags = windowTags(rows)
  return <Collapsible title={follow ? t('待跟进 ({0})', rows.length) : t('可授权的已结束窗口 ({0})', rows.length)}
    open={read(state)} onChange={value => set(state, value)}>
    {read(state) ? <Box maxHeight={380} scroll="y" minWidth={0} gap="xs">
      {rows.map(s => renderSessionCard(s, settings, busy, tags.get(s)))}
    </Box> : null}
  </Collapsible>
}

function recentRelays(recent: RelayRecord[], idle: boolean) {
  if (!recent.length) return null
  const open = read(recentOpenAtom)
  return (
    <Box gap="none" minWidth={0}>
      <Row justify="between" align="center" gap="xs" wrap>
        <Text size="xs" weight="semibold">{t('最近接力记录 ({0})', recent.length)}</Text>
        <Button size="xs" variant="ghost" onPress={() => set(recentOpenAtom, !open)}>
          {open ? t('收起记录') : t('全部记录')}
        </Button>
      </Row>
      {open ? (
        <Box gap="xs" maxHeight={232} scroll="y" minWidth={0}>
          {recent.map(renderRecentRow)}
          <Row justify="end">
            <Button size="xs" variant="ghost" onPress={() => void clearHistory()}>{t('清空历史')}</Button>
          </Row>
        </Box>
      ) : recent.slice(0, 2).filter(rec => !idle || rec.outcome === 'needs_review').map(rec => {
        const meta = outcomeMeta(rec.outcome)
        const progress = historyProgress(rec, language(), true)
        return (
          <Row key={rec.id} align="center" gap="none">
            <Box direction="row" grow shrink minWidth={0} gap="xs" align="center" wrap>
              <Box width={44} grow shrink minWidth={0}><Text size="xs" truncate>{rec.project}</Text></Box>
              {progress ? <Text size="xs" muted>{progress}</Text> : null}
            </Box>
            <Box width={64} shrink={false} align="end">
              <Text size="xs" weight="medium" tone={meta.tone}>{meta.label}</Text>
            </Box>
            {/* Match the xs button's text inset and keep live time changes inside one column. */}
            <Box width={80} paddingX="sm" shrink={false} align="end">
              <Text size="xs" muted><RelativeTime at={rec.completedAt} format="short" /></Text>
            </Box>
          </Row>
        )
      })}
    </Box>
  )
}

function renderRecentRow(rec: RelayRecord) {
  const meta = outcomeMeta(rec.outcome)
  const ctxK = Math.round(rec.contextTokens / 1000)
  const progress = historyProgress(rec, language())
  return (
    <Box key={rec.id} padding="xs" gap="none" border radius="sm" background="muted">
      <Row justify="between" align="center" gap="xs">
        <Box grow shrink minWidth={0}><Text size="xs" weight="medium">{rec.project}</Text></Box>
        <Badge tone={meta.tone}>{meta.label}</Badge>
      </Row>
      <Row justify="between" align="center" gap="xs" wrap>
        <Text size="xs" muted>
          {rec.surface === 'chat' ? 'Chat · ' : rec.fallback ? t('降级 CLI · ') : ''}{rec.rounds}{t('轮 ·')}{ctxK}K{progress ? ' · ' + progress : ''}
        </Text>
        <Row gap="xs" align="center">
          <RelativeTime at={rec.completedAt} format="short" muted />
          <IconButton
            icon="file-text"
            label={t('查看 {0} 交接', rec.project)}
            tooltip={t('打开 HANDOFF.md')}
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
          {entry.project ?? t('系统')}
        </Text>
        <RelativeTime at={entry.at} format="short" muted />
      </Row>
      <Text size="xs" muted>
        {entry.message}
      </Text>
    </Box>
  )
}

// Orca owns the switch track color. Keep the native control and make its state readable in both themes.
function settingSwitch(label: string, checked: boolean, onChange: (value: boolean) => void, disabled = false) {
  return (
    <Row align="center" gap="sm">
      <Box grow shrink minWidth={0}>
        <Switch label={label} checked={checked} disabled={disabled} onChange={onChange} />
      </Box>
      <Badge tone={checked && !disabled ? 'success' : 'neutral'}>
        {checked ? disabled ? t('已暂停') : t('已开启') : t('已关闭')}
      </Badge>
    </Row>
  )
}

function feedbackNotice(notice: ActionNotice) {
  const content = (
    <Row justify="between" align="center" gap="xs">
      <Box grow shrink minWidth={0}><Text size="xs">{notice.message}</Text></Box>
      <IconButton icon="close" label={t('关闭提示')} size="xs" variant="ghost" onPress={() => set(actionNoticeAtom, null)} />
    </Row>
  )
  return notice.warning ? <Callout tone="warning" icon="info">{content}</Callout>
    : <Box paddingX="sm" paddingY="xs" radius="sm" background="accent">{content}</Box>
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
  const showDispatch = read(dispatchOpen)
  const selectedWorkspace = read(selectedWorkspaceAtom) ?? ''
  const launching = read(launchingAtom)
  const logsOpen = read(logsOpenAtom)

  const settings = snapshot?.settings ?? DEFAULT_SETTINGS
  const relay = relayLimits(settings)
  const form = taskForm(settings)
  const { active, finished, windows, reviews, followUps, grants } = panelWindows(snapshot)
  const { activeCount, finishedCount, ignoredCount } = windowCounts(windows)
  const canFilter = windows.length >= FILTER_AT
  const compact = canFilter || !read(fullCards)
  const filtered = read(windowFilter) !== 'all' || !!read(windowQuery).trim()
  const searchingFollowUps = canFilter && read(windowFilter) === 'follow'
  const tags = windowTags(searchingFollowUps ? [...windows, ...followUps] : windows)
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

  const idle = !windows.length
  const needsReview = !!(snapshot?.reviews?.length || monitorError)
  const guardTone: Tone = !settings.enabled
    ? 'neutral'
    : idle ? needsReview ? 'warning' : 'accent'
    : summary.alertCount > 0
      ? 'danger'
      : summary.warningCount > 0
        ? 'warning'
        : activeCount > 0
          ? 'success'
          : 'accent'
  const guardLabel = !settings.enabled
    ? t('已暂停')
    : idle ? needsReview ? t('待核对') : t('待命')
    : active.some(item => !item.ignored && windowReview(item, settings.language).hard)
    ? t('已达上限')
    : active.some(item => {
      const risk = waterline(item, settings)
      return risk.level >= 2 && risk.intervention
    }) ? t('需人工收尾')
    : summary.alertCount > 0
      ? t('{0} 异常', summary.alertCount)
      : activeCount > 0
        ? t('最高 {0}%', summary.maxUsagePct)
        : needsReview ? t('待核对') : t('待命')

  const workspaceOptions = workspaces.map((w) => ({
    value: w.id,
    label: w.label
  }))

  return (
    <Stack gap="xs">
      <Box gap="none" minWidth={0}>
        <Row justify="between" align="center" gap="xs" wrap>
          <Row gap="xs" align="center" wrap>
            <Heading level={3}>{t('Codex 守护')}</Heading>
            <Badge tone={guardTone}>{guardLabel}</Badge>
          </Row>
          <Row gap="xs" align="center">
            <IconButton
              icon="refresh"
              label={t('立即刷新')}
              tooltip={t('刷新活跃窗口与本地会话')}
              size="xs"
              variant="ghost"
              disabled={refreshing}
              onPress={() => fetchSnapshot(true)}
            />
            <IconButton icon={showDispatch ? 'close' : 'branch'}
              label={showDispatch ? t('收起智能派发') : t('智能派发')}
              tooltip={showDispatch ? t('收起智能派发') : t('识别工作区，核对后发送')}
              size="xs" variant={showDispatch ? 'outline' : 'ghost'} tone="accent"
              disabled={!snapshot || launching || read(dispatchPending)}
              onPress={() => { set(showNewTaskAtom, false); set(selectedWorkspaceAtom, ''); set(dispatchOpen, !showDispatch) }} />
            <IconButton
              icon={showNewTask ? 'close' : 'add'}
              label={showNewTask ? t('关闭新建任务') : t('新建接力任务')}
              tooltip={showNewTask ? t('收起新建表单') : t('发起带接力规范的 Codex 任务')}
              size="xs"
              variant={showNewTask ? 'outline' : 'ghost'}
              disabled={launching || read(dispatchPending)}
              onPress={() => { set(dispatchOpen, false); set(selectedWorkspaceAtom, ''); set(showNewTaskAtom, !showNewTask) }}
            />
          </Row>
        </Row>

        <Collapsible title={t('守护设置')} open={read(settingsOpen)}
          onChange={value => set(settingsOpen, value)}>
          {read(settingsOpen) ? (
            <Stack gap="xs">
              <Box columns={1} width="100%" minWidth={0} align="stretch" gap="xs">
                <Select label={t('语言 / Language')} value={settings.language}
                  options={[{ value: 'zh-CN', label: '简体中文' }, { value: 'en', label: 'English' }]}
                  onChange={v => void changeOption('language', v === 'en' ? 'en' : 'zh-CN')} />
                {settingSwitch(t('自动守护'), settings.enabled, v => void toggleEnabled(v))}
                {settingSwitch(t('自动开窗接力'), settings.autoRelay, v => void changeOption('autoRelay', v), !settings.enabled)}
                {settingSwitch(t('优先原生 Chat'), settings.launchSurface === 'chat',
                  v => void changeOption('launchSurface', v ? 'chat' : 'terminal'))}
                {settingSwitch(t('手机端窗口摘要'), settings.mobileReport, v => void changeOption('mobileReport', v))}
              </Box>
              <Collapsible title={t('规则与路径')} open={read(helpOpen)} onChange={open => set(helpOpen, open)}>
                <Stack gap="xs">
                  <Text size="xs">{t('警戒线 · {0} 轮或 {1}K · 每链最多 {2} 次', settings.warningRounds, settings.warningTokensK, settings.maxRelaysPerChain)}</Text>
                  <Text size="xs" muted>{t('接力优先沿用原模型和档位。严格模型固定 xhigh。')}</Text>
                  <Text size="xs" muted>{settings.launchSurface === 'chat' ? t('优先原生 Chat，手机可对话') : t('新窗口用 CLI')}</Text>
                  <Text size="xs" muted>{t('连续任务 · {0} 轮或 {1}K 收尾，严格续窗至少 16 轮', relay.warningRounds, relay.warningTokensK)}</Text>
                  <Text size="xs" muted>{t('本地参考 · 用户角色 ≥2，助手 15–100 轮，编程工具返回完整')}</Text>
                  <Text size="xs" muted>{t('严格会话续发 · 85 轮或 225K 仅再提醒一次')}</Text>
                  <Text size="xs" muted>{t('通用模型无轮数限制。所有模型达到 250K 后停止投递。')}</Text>
                  {snapshot?.mobile === 'ready' ? (
                    <Stack gap="none">
                      <Text size="xs" muted>{t('手机摘要 · Codex Relay Guard / Status.md')}</Text>
                      <Text size="xs" muted>{t('提醒 Alerts.md · 接力 Relays.md')}</Text>
                    </Stack>
                  ) : null}
                </Stack>
              </Collapsible>
            </Stack>
          ) : null}
        </Collapsible>
        {!settings.defaultModel ? <Text size="xs" tone="warning">{t('默认模型 ID 无效')}</Text> : null}
        {snapshot?.mobile === 'partial' ? <Text size="xs" tone="warning">{t('Status.md 可用，请检查提醒或接力文件')}</Text> :
          snapshot?.mobile === 'error' ? <Text size="xs" tone="warning">{t('手机摘要更新失败，请核对目录和文件')}</Text> :
          snapshot?.mobile === 'missing' ? <Text size="xs" muted>{t('手机摘要 · 尚未添加专用文件夹')}</Text> : null}
      </Box>

      {showDispatch && snapshot ? dispatchPanel(snapshot, applySnapshot, (message, warning) => {
        set(actionErrorAtom, null)
        set(actionNoticeAtom, { message, warning })
      }) : null}

      {/* Quick launch new relay-aware Codex task */}
      {showNewTask ? (
        <Card title={t('新建接力任务')} description={t('本次选择仅用于新窗口，实际模型和档位以运行日志为准。')}>
          <Stack gap="xs">
            {settings.launchSurface === 'terminal' ? (
              <Text size="xs" tone="warning">{t(CLI_BACKGROUND_NOTICE)}</Text>
            ) : null}
            {!selectedWorkspace ? <Text size="xs" muted>{t('手动新建，请先选择工作区。')}</Text> : null}
            <Select
              label={t('目标工作区')}
              placeholder={workspaceOptions.length > 0 ? t('选择工作区') : t('暂无可用本地工作区')}
              options={workspaceOptions}
              value={selectedWorkspace}
              disabled={workspaceOptions.length === 0 || launching}
              onChange={(value) => { set(approvedPlan, false); set(selectedWorkspaceAtom, value) }}
            />
            <Select label={t('任务预设')} value={form.preset} disabled={launching}
              options={taskPresets(settings.language).map(({ value, label }) => ({ value, label }))}
              onChange={value => { set(approvedPlan, false); set(presetAtom, value as TaskPreset) }} />
            {form.preset !== 'audit' ? <Switch label={t('已确认方案，本次连续执行')} checked={read(approvedPlan)}
              disabled={launching || !settings.enabled || !settings.autoRelay}
              onChange={value => { set(planFirst, false); set(approvedPlan, value) }} /> : null}
            {!read(approvedPlan) && snapshot ? startupMode(snapshot, read(planFirst), launching, value => set(planFirst, value)) : null}
            <Textarea label={t('任务目标')} placeholder={t('写下要完成的任务和验收要求')}
              rows={4} maxLength={2000} value={form.taskPrompt} disabled={launching}
              onChange={value => update(draftsAtom, drafts => ({ ...drafts, [form.preset]: value }))} />
            {form.needsGoal ? <Text size="xs" muted>{t('请补充具体任务目标。')}</Text> : null}
            {form.preset === 'audit' ? (
              <Text size="xs" tone="warning">{t('只读审计仅在对话中汇报，不写文件，不自动续窗。此限制由提示词约定。')}</Text>
            ) : null}
            <Input label={t('启动模型 ID')} maxLength={64} value={form.model} invalid={!modelName(form.model)}
              disabled={launching} onChange={value => {
                set(taskModelAtom, value)
                set(taskEffortAtom, null)
              }} />
            {!modelName(form.model) ? (
              <Text size="xs" tone="danger">{t('请填写有效的模型 ID，例如 lab/model。不要填写密钥。')}</Text>
            ) : null}
            <Select label={t('推理档位')} value={form.effort} disabled={launching || form.strict}
              options={[{ value: 'auto', label: t('模型默认') }, ...LAUNCH_EFFORTS.map(value => ({ value, label: value }))]}
              onChange={value => set(taskEffortAtom, launchEffort(value) ?? 'auto')} />
            <Text size="xs" muted>{read(approvedPlan) ? fixedMessage(settings.language, planHint(form.taskPrompt, settings.maxRelaysPerChain)) || t('每行一个已确认阶段，直接执行。最多接力 {0} 次或 12 小时，计划临时存于本机。', settings.maxRelaysPerChain) : form.strict
              ? t('严格保护固定 xhigh。')
              : t('选「模型默认」时不传档位，请核对模型支持情况。')}</Text>
            <Row justify="end" gap="xs">
              <Button
                size="xs"
                variant="ghost"
                disabled={launching}
                onPress={() => { set(showNewTaskAtom, false); set(selectedWorkspaceAtom, '') }}
              >
                {t('取消')}</Button>
              <Button
                size="xs"
                variant="solid"
                tone="accent"
                icon="rocket"
                disabled={launching || !selectedWorkspace || form.needsGoal || !modelName(form.model) || (read(approvedPlan) && (!settings.enabled || !settings.autoRelay || !!planHint(form.taskPrompt, settings.maxRelaysPerChain)))}
                onPress={() => void submitQuickTask()}
              >
                {launching ? t('启动中...') : read(approvedPlan) ? t('授权并启动') : t('启动 Codex')}
              </Button>
            </Row>
          </Stack>
        </Card>
      ) : null}

      {/* Feedback callouts */}
      {actionError || monitorError ? (
        <Callout tone="danger" title={t('监控提示')} icon="error">
          <Text size="xs">{actionError ?? monitorError}</Text>
        </Callout>
      ) : null}

      {actionNotice ? feedbackNotice(actionNotice) : null}

      {overview(snapshot?.metrics)}
      {recentRelays(recent, idle)}
      {endedReviews(reviews, busyKey)}
      {!searchingFollowUps ? archivedCards(followUps, true, settings, busyKey) : null}
      {archivedCards(grants, false, settings, busyKey)}

      {!idle ? <Row justify="between" align="center" gap="xs" wrap>
        <Text size="xs" weight="semibold">
          {t('活跃 {0} · 已结束 {1}', activeCount, finishedCount)}
          {ignoredCount ? ' · ' + t('其中忽略 {0}', ignoredCount) : ''}
        </Text>
        {canFilter ? (
          <Button size="xs" icon="filter" variant={filtered ? 'outline' : 'ghost'}
            tone={filtered ? 'accent' : 'neutral'} onPress={() => update(filterOpen, value => !value)}>
            {read(filterOpen) ? t('收起筛选') : filtered ? t('已筛选') : t('筛选')}
          </Button>
        ) : windows.length ? (
          <Button size="xs" variant="ghost" onPress={() => update(fullCards, value => !value)}>
            {compact ? t('展开卡片') : t('紧凑列表')}
          </Button>
        ) : null}
      </Row> : null}
      {!compact ? reviewList([...active, ...finished.filter(s => !s.followUp || windowReview(s).urgent)], settings, tags) : null}

      {loading && !snapshot ? (
        <Box padding="md" align="center">
          <Spinner label={t('正在加载 Codex 会话...')} />
        </Box>
      ) : idle ? (
        <EmptyState
          icon="bot"
          title={t('暂无活跃 Codex 窗口')}
          description={t('运行中的本地 Codex 窗口会自动出现在此处，可实时追踪轮数、上下文与停滞状态。')}
        >
          <Button
            size="xs"
            variant="outline"
            icon="add"
            disabled={read(dispatchPending)}
            onPress={() => { set(dispatchOpen, false); set(showNewTaskAtom, true) }}
          >
            {t('新建接力任务')}</Button>
        </EmptyState>
      ) : compact ? compactWindows(windows, settings, busyKey, tags, followUps) : (
        <Stack gap="xs">
          {active.slice().sort((a, b) => compareWindows(a, b, settings)).map((item) =>
            renderSessionCard(item, settings, busyKey, tags.get(item))
          )}
        </Stack>
      )}

      {!compact && pending.length > 0 ? (
        <Stack gap="xs">
          <Text size="sm" weight="semibold">{t('待跟进 · 轮数未达标 (') + pending.length + ')'}</Text>
          <Text size="xs" muted>{t('有实际需求时再回原会话。达标后自动移出，清除只影响此列表。')}</Text>
          {pending.map(item => renderSessionCard(item, settings, busyKey, tags.get(item)))}
        </Stack>
      ) : null}
      {!compact && notices.length > 0 ? (
        <Stack gap="xs">
          <Text size="sm" weight="semibold">{t('近期结束 · 状态记录')}</Text>
          <Text size="xs" muted>{t('曾中断或报错仅供核对，无需为此补轮数。')}</Text>
          {notices.map((item) =>
            renderSessionCard(item, settings, busyKey, tags.get(item))
          )}
        </Stack>
      ) : null}

      <Separator />


      <Collapsible
        title={t('关键事件日志 ({0})', logs.length)}
        open={logsOpen}
        onChange={(open) => set(logsOpenAtom, open)}
      >
        {logs.length === 0 ? (
          <Text size="xs" muted>
            {t('尚无监控事件日志。')}</Text>
        ) : (
          <Stack gap="xs">{logs.slice(0, 12).map((entry) => renderLogRow(entry))}</Stack>
        )}
      </Collapsible>
    </Stack>
  )
}
