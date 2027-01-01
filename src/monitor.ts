import { translator, fixedMessage } from './messages'
// Core Codex monitoring and automatic HANDOFF.md relay engine.
import { closingLabel, closingPhase } from './closing'
import { uuid } from './chat'
import type { ClosedLink } from './closed-chat'
import { dispatchLimit, type HistoryChoice, dispatchAdvice, matchesDestination, nearLimit, validPrompt, type DispatchRequest, type DispatchResult, type HistoryQuery, type HistoryResult } from './dispatch'
import { advance, advanceDirect, directPrompt, boundInput, chainPrompt, checkWork, expired, handoffRules, handoffSnapshot, newChain, NIGHT, validChain, type Chain } from './chain'
import { directHint, launchEffort, relayTarget, targetLabel, taskTarget, type LaunchTarget, type TaskOptions } from './launch'
import { MobileReport } from './mobile'
import { boundCli, markedPrompt, observeCli, provenCli, sameDirectory, type CliBinding, type CliLaunch } from './cli'
import type { ChatLink } from './chat'
import { isStrictModel, modelName, runtimeEffort, runtimeIssues, runtimeLabel, runtimeNotices, runtimeSummary } from './runtime'
import {
  RolloutIndex, readMeter, rolloutDigest, assessRow, expectedFor, completeRollout, matchRolloutForWorkspaceAgent, readForDirectGrant, unchanged,
  type LaunchExpectations, type RolloutCacheEntry
} from './scanner'
import { basename } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { type DesktopActions, type DesktopLaunch, desktopActions } from './desktop'
import type { OrcaWorkerApi, PluginEvents } from 'orca/worker'
import {
  DEFAULT_SETTINGS,
  FINAL_LIMITS, PIRTEN_LIMITS, relayLimits, reachedWarning,
  protection,
  roundStatus,
  windowReview,
  compareWindows,
  windowCounts,
  CLI_BACKGROUND_NOTICE,
  waterline,
  needsFollowUp,
  windowRef,
  retireCard, type EndedReview,
  type WindowRef,
  type AgentRunState,
  type GuardLogEntry,
  type GuardSettings,
  type GuardSnapshot,
  type GuardSummary,
  type HealthStatus,
  type LaunchReceipt,
  type LaunchTaskResult,
  type LocalMetrics,
  type LogLevel,
  type MonitoredSession,
  type RelayOutcome,
  type RelayRecord,
  type WorkspaceOption
} from './protocol'
import {
  buildBrakePrompt,
  buildQuickTaskPrompt,
  buildRelayLaunchPrompt,
  defaultCodexHome,
  getHandoffMtime,
  isManagedByProjectRelay,
  isWslOrRemotePath,
  normalizePath,
  evaluateHandoffText,
  type RolloutMeter
} from './rollout'

const STORAGE_KEY = 'guard.state.v1'
const MAX_RECENT_RECORDS = 30
const MAX_LOG_ENTRIES = 60
const FINISHED_NOTICE_MS = 5 * 60_000
const INTERRUPTED_CARD_MS = 10 * 60_000
// Evaluate work *before* a brake so writing HANDOFF itself cannot qualify a short Q&A.
const MIN_ROUNDS_FOR_AUTO_RELAY = NIGHT.min

interface PersistedSessionState {
  key: string
  workspaceId: string
  workspacePath: string
  project: string
  branch: string | null
  terminalId: string | null
  sessionId: string | null
  title: string
  warned: boolean
  warnedAt: number | null
  marker?: string
  cliLaunch?: CliLaunch
  cliBinding?: CliBinding
  chatLaunchMarker?: string
  observedId?: string
  viaLaunch?: boolean
  warnedUsers?: 'early' | 'done'
  waterAlert?: { id: string; level: number }
  dispatchedTask?: string
  brakePending?: boolean
  brakeError?: string
  chatId?: string
  requestId?: string
  chainId?: string
  canRelay?: boolean
  generalRelay?: boolean
  handoffIssue?: string
  stopFailed?: true
  closing?: MonitoredSession['closing']
  hostWaitNotified?: boolean
  // Pin a single completed run and the exact handoff during the short receipt grace period.
  finishWait?: { since: number; started: number; hash: string; file: string; task?: string; turns: number }
  manualBrake: boolean
  handoffMtimeBeforeWarn: number
  relayed: boolean
  ignored: boolean
  chainCount: number
  rounds: number
  contextTokens: number
  lastEventAt: number
  // Separate from the raw log clock used for interruption expiry and dismissal.
  stallSince?: number
  stateStartedAt: number
  lastState: AgentRunState
  missingSince?: number
  dismissedInterruptionAt?: number
  notifiedAlertKind: 'stalled' | 'interrupted' | null
  outcomeHint: string | null
}

interface LockReview {
  ticket: string
  stamp: string
  at: number
  confirmed: boolean
}

interface Defense {
  marker: string
  at: number
  status: 'armed' | 'pending' | 'sent' | 'unknown'
}

function pendingResponse(row: RolloutCacheEntry | null) {
  const c = row?.cursor.counting
  return c?.usageSeen && c.awaitingSnapshot ? 1 : 0
}

function contextPressure(row: RolloutCacheEntry) {
  const c = row.cursor.counting
  return Math.max(row.meter.context, c.awaitingSnapshot ? c.pendingTokens ?? 0 : 0)
}

function resumedAfterBrake(d: Defense | undefined, row: RolloutCacheEntry | null) {
  const c = row?.cursor.counting
  return !!d && d.status === 'armed' && !!c && c.followupTo === d.marker &&
    !!c.followupAt && c.followupAt > d.at && c.followupAt === c.taskAt
}

interface ChatLaunch {
  chatId: string
  workspaceId: string
  path: string
  at: number
  chainCount: number
  thread?: string
  fileIdentity?: string
}

// Keep review evidence with its one history row, never in the delivery ledger.
// Eviction and clearHistory discard it automatically.
type StoredRelay = RelayRecord & {
  pendingChat?: { marker: string; chatId: string; path: string; at: number }
}

interface PersistedStore {
  chains: Record<string, Chain>
  expectations: LaunchExpectations
  runtimeNotices: Record<string, string[]>
  chatLaunches: Record<string, ChatLaunch>
  defenses: Record<string, Defense>
  deliveries: Record<string, true>
  sessions: Record<string, PersistedSessionState>
  reviews: Record<string, Omit<EndedReview, 'ref'> & { acknowledged?: boolean }>
  followUps: Record<string, { card: MonitoredSession; dismissed?: boolean }>
  ignoredKeys: string[]
  recent: StoredRelay[]
  logs: GuardLogEntry[]
}

export interface GuardEngineOptions {
  codexHome?: () => string
  now?: () => number
  daysBack?: number
  desktop?: DesktopActions
  mobile?: MobileReport
}

// Orca can expose the pane's old start time while a new Chat is binding.
// Only an open, uniquely matched task provides evidence of inactivity. Never
// change the host's stateStartedAt: delivery checks use it as a turn identity.
function stallClock(
  rec: PersistedSessionState, row: RolloutCacheEntry | null, firstSeen: boolean, resumed: boolean, now: number
): number | undefined {
  if (rec.lastState !== 'working' || !row || row.cursor.counting.closed) return undefined
  const m = row.meter
  if (!m.userTurns && !m.rounds) return undefined
  const { progressAt: event = 0, inputAt = 0 } = row.cursor.counting
  if (resumed) return now
  if (rec.stallSince === undefined || !Number.isFinite(rec.stallSince) || rec.stallSince > now) {
    // An actual input can predate the first scan. A lone task marker or
    // previous turn still needs a fresh, full observation interval.
    return firstSeen && (m.rounds > 0 || inputAt >= rec.stateStartedAt) && rec.stateStartedAt > 0 &&
      event >= rec.stateStartedAt && event <= now ? event : now
  }
  return event > rec.stallSince && event <= now ? event : rec.stallSince
}

function emptyStore(): PersistedStore {
  return {
    chains: {},
    expectations: {},
    runtimeNotices: {},
    chatLaunches: {},
    defenses: {},
    deliveries: {},
    sessions: {},
    reviews: {},
    followUps: {},
    ignoredKeys: [],
    recent: [],
    logs: []
  }
}

function incompleteList(value: unknown): boolean {
  // Orca 1.4.329 does not advertise a truncated field for agents.list.
  return !value || typeof value !== 'object' || !('agents' in value) || !Array.isArray(value.agents) ||
    ('truncated' in value && value.truncated !== false)
}

function validSessionRecord(key: string, value: unknown): value is PersistedSessionState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Partial<PersistedSessionState>
  return rec.key === key && typeof rec.workspaceId === 'string' && rec.workspaceId.length > 0 &&
    typeof rec.workspacePath === 'string' && rec.workspacePath.length > 0 &&
    typeof rec.project === 'string' && (rec.branch === null || typeof rec.branch === 'string') &&
    (rec.terminalId === null || typeof rec.terminalId === 'string') &&
    (rec.sessionId === null || typeof rec.sessionId === 'string') && typeof rec.title === 'string' &&
    (rec.dispatchedTask === undefined || typeof rec.dispatchedTask === 'string') &&
    typeof rec.warned === 'boolean' && (rec.warnedAt === null || Number.isFinite(rec.warnedAt)) &&
    typeof rec.manualBrake === 'boolean' && Number.isFinite(rec.handoffMtimeBeforeWarn) &&
    typeof rec.relayed === 'boolean' && typeof rec.ignored === 'boolean' &&
    typeof rec.chainCount === 'number' && Number.isSafeInteger(rec.chainCount) && rec.chainCount >= 0 &&
    typeof rec.rounds === 'number' && Number.isSafeInteger(rec.rounds) && rec.rounds >= 0 &&
    typeof rec.contextTokens === 'number' && Number.isSafeInteger(rec.contextTokens) && rec.contextTokens >= 0 &&
    Number.isFinite(rec.lastEventAt) && Number.isFinite(rec.stateStartedAt) &&
    ['working', 'blocked', 'waiting', 'done'].includes(rec.lastState as string) &&
    (rec.notifiedAlertKind === null || rec.notifiedAlertKind === 'stalled' || rec.notifiedAlertKind === 'interrupted') &&
    (rec.outcomeHint === null || typeof rec.outcomeHint === 'string') &&
    (rec.stopFailed === undefined || rec.stopFailed === true) &&
    (!rec.finishWait || (Number.isFinite(rec.finishWait.since) && Number.isFinite(rec.finishWait.started) &&
      typeof rec.finishWait.hash === 'string' && typeof rec.finishWait.file === 'string' && Number.isSafeInteger(rec.finishWait.turns))) &&
    (rec.cliBinding === undefined ||
      (typeof rec.cliBinding === 'object' && rec.cliBinding !== null &&
       uuid(rec.cliBinding.thread) && uuid(rec.cliBinding.instance) &&
       rec.cliBinding.thread === rec.sessionId && !rec.cliLaunch && !!rec.terminalId &&
       (rec.cliBinding.source === 'event' || rec.cliBinding.source === 'manual') &&
       typeof rec.cliBinding.fileIdentity === 'string' && typeof rec.cliBinding.task === 'string' &&
       Number.isFinite(rec.cliBinding.started)))
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' ? Math.trunc(value) : Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(num)) return fallback
  return Math.min(max, Math.max(min, num))
}

export function normalizeSettings(raw: Record<string, unknown> | null | undefined): GuardSettings {
  const src = raw ?? {}
  const defaultModel = typeof src.defaultModel === 'string' && src.defaultModel.trim()
    ? modelName(src.defaultModel) ?? '' : DEFAULT_SETTINGS.defaultModel
  const strictModelAliases = typeof src.strictModelAliases === 'string'
    ? src.strictModelAliases.slice(0, 512).split(/[,，\s]+/).map(modelName).filter(Boolean).join(',') : ''
  return {
    language: src.language === 'en' ? 'en' : 'zh-CN',
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_SETTINGS.enabled,
    launchSurface: src.launchSurface === 'terminal' ? 'terminal' : 'chat',
    mobileReport: typeof src.mobileReport === 'boolean' ? src.mobileReport : DEFAULT_SETTINGS.mobileReport,
    autoRelay: typeof src.autoRelay === 'boolean' ? src.autoRelay : DEFAULT_SETTINGS.autoRelay,
    warningRounds: clampInt(src.warningRounds, DEFAULT_SETTINGS.warningRounds, 10, 95),
    warningTokensK: clampInt(src.warningTokensK, DEFAULT_SETTINGS.warningTokensK, 40, 240),
    stallMinutes: clampInt(src.stallMinutes, DEFAULT_SETTINGS.stallMinutes, 2, 60),
    maxRelaysPerChain: clampInt(src.maxRelaysPerChain, DEFAULT_SETTINGS.maxRelaysPerChain, 1, 48),
    pollIntervalSec: clampInt(src.pollIntervalSec, DEFAULT_SETTINGS.pollIntervalSec, 3, 60),
    notifyOnEvents:
      typeof src.notifyOnEvents === 'boolean' ? src.notifyOnEvents : DEFAULT_SETTINGS.notifyOnEvents,
    strictModelAliases,
    defaultModel,
    defaultEffort: isStrictModel(defaultModel, strictModelAliases) ? 'xhigh' : launchEffort(src.defaultEffort) ?? 'auto'
  }
}

const naturalEnd = '原窗自然结束，不自动开窗'
function naturalEndOnly(message: string | undefined) {
  return message === naturalEnd || message === fixedMessage('en', naturalEnd)
}

function threadKey(id: string): string {
  return 'thread:' + id.replace(/^orca_session_id:/, '').trim()
}

// A Chat may disappear from the pane inventory and later be restored.
// A task fence survives pane cleanup, without storing its prompt or an address.
function dispatchFence(thread: string, task: string) {
  return 'dispatch:' + createHash('sha256').update(JSON.stringify([thread, task])).digest('hex')
}

function historyTicket(stamp: string, ticket: string, link: ChatLink) {
  return createHash('sha256').update(JSON.stringify([stamp, ticket, link.chatId, link.threadId,
    link.worktreeId, link.fence, link.turnAt])).digest('hex')
}

function isLocalWorkspace(hostId: string | null, path: string): boolean {
  if (hostId !== null && hostId !== 'local') return false
  if (!path || isWslOrRemotePath(path) || /^(?:\\\\|\/\/)/.test(path)) return false
  return true
}

function isCodexAgent(agentName: string | null | undefined): boolean {
  return String(agentName ?? '').trim().toLowerCase() === 'codex'
}

function sessionKeyFor(workspaceId: string, terminalId: string | null, sessionId: string | null, title: string): string {
  if (terminalId) return `term:${terminalId}`
  if (sessionId) return `sess:${sessionId}`
  return `ws:${workspaceId}:${title || 'codex'}`
}

export function computeUsagePct(rounds: number, contextTokens: number, settings: GuardSettings): {
  roundsPct: number
  contextPct: number
  maxPct: number
} {
  const warningTokens = Math.max(1000, settings.warningTokensK * 1000)
  const roundsPct = Math.min(100, Math.floor(rounds * 100 / Math.max(1, settings.warningRounds)))
  const contextPct = Math.min(100, Math.floor(contextTokens * 100 / warningTokens))
  return {
    roundsPct,
    contextPct,
    maxPct: Math.max(roundsPct, contextPct)
  }
}

function chatStartThread(rec: Pick<PersistedSessionState, 'terminalId' | 'workspacePath'>, row: RolloutCacheEntry, path: string, at: number): string | null {
  const meta = row.meter.meta
  const start = Date.parse(meta?.timestamp ?? '')
  if (rec.terminalId || !uuid(meta?.id) || meta.source !== 'other' ||
      (meta.sessionId && meta.sessionId !== meta.id) || !row.name.endsWith('-' + meta.id + '.jsonl') ||
      !Number.isSafeInteger(at) || at < 1 || !(start >= at - 2000 && start <= at + 120_000) ||
      typeof path !== 'string' || normalizePath(path) !== normalizePath(rec.workspacePath)) return null
  return meta.id
}

function launchWarning(receipt: LaunchReceipt, t: ReturnType<typeof translator>): string | null {
  if (receipt.surface === 'chat') return receipt.chatId && receipt.promptDelivered ? null :
    t('Chat 地址或首条消息入账未确认，请检查原生对话，勿重复启动')
  if (!receipt.terminalCreated) return t('未确认窗口是否已创建，请检查工作区，勿重复启动')
  if (receipt.promptDelivered && receipt.terminalId) return null
  const delivery = receipt.promptDelivered ? t('任务已投递') : t('任务投递未确认')
  const binding = receipt.terminalId ? '' : t('，无法唯一绑定终端')
  return t('{0}检测到新终端，{1}{2}。请核对已创建的窗口，勿重复启动', receipt.fallback ? t('宿主已降级到 CLI，') : '', delivery, binding)
}

function launchLabel(receipt: LaunchReceipt, t: ReturnType<typeof translator>) {
  return receipt.surface === 'chat' ? t('原生 Chat 已入账，等待线程核验') :
    receipt.fallback ? t('宿主已降级到 CLI，请在手机切换至终端。{0}', t(CLI_BACKGROUND_NOTICE)) : t('CLI 终端')
}

type LocalWorkspace = { id: string; name: string; project?: string | null; branch: string | null; path: string }
function workspaceOption(w: LocalWorkspace): WorkspaceOption {
  const project = w.project || w.name || basename(w.path)
  return { id: w.id, name: w.name, path: w.path, project, branch: w.branch,
    label: w.branch ? `${project} (${w.branch})` : project }
}

type DispatchAgent = { agent: string | null; state: string; stateStartedAt: number; terminalId: string | null; sessionId?: string | null }

export class GuardEngine {
  private get t() { return translator(this.settings.language) }
  private readonly orca: OrcaWorkerApi
  private readonly getCodexHome: () => string
  private readonly now: () => number
  private readonly daysBack: number
  private readonly index = new RolloutIndex()
  private metrics: LocalMetrics = { cachePct: null, tokensPerSecond: null, passed: 0, total: 0, failures: {}, samples: [] }
  private panelSignature = ''
  private statusSignature = ''
  private readonly reservations = new Set<string>()
  private readonly dispatchRows = new Map<string, { ticket: string; row: RolloutCacheEntry; card: MonitoredSession; fence: string }>()
  private readonly dispatchEpoch = new Map<string, string>()
  private readonly workerId = randomUUID()
  // Recovery never resumes a chain. Only the right to submit a new grant
  // lives in memory, bound to this worker, input and verified paused chain.
  private readonly lockReviews = new Map<string, LockReview>()
  private readonly authorizable = new Map<string, RolloutCacheEntry>()
  private readonly targets = new Map<string, RolloutCacheEntry>()
  private readonly cliEvents = new Map<string, { workspace: string; started: number; thread: string | null }>()
  private ticket?: { token: string; key: string; started: number; instance: string; path: string; expires: number }
  private requested?: { key: string; started: number; instance: string; thread: string }
  private readonly outcomeHints = new Map<string, {
    outcome: string; since: number; sessionId?: string; workspace?: string; terminal?: string
  }>()
  // A second host event may arrive before the first one's refresh runs.
  // A failed outcome vetoes this grant even if the next task is already working.
  private readonly failedChains = new WeakSet<Chain>()
  // A reserved successor already owns the chain ID. Keep the original
  // source bound to its last preflight until launch returns.
  private readonly advancingSources = new WeakMap<PersistedSessionState, Chain>()

  private store: PersistedStore = emptyStore()
  private settings: GuardSettings = { ...DEFAULT_SETTINGS }
  private readonly preferences: Partial<Pick<GuardSettings, 'launchSurface' | 'mobileReport'>> = {}
  private workspaces: WorkspaceOption[] = []
  private activeSessions: MonitoredSession[] = []
  private finishedSessions: MonitoredSession[] = []
  private reviewWindows = new Map<string, MonitoredSession>()
  private lastError: string | null = null
  private updatedAt = 0
  private readonly snapshotInstance = randomUUID()
  private snapshotSequence = 0
  private readonly desktop: DesktopActions
  private readonly mobile: MobileReport
  private mobileStatus: GuardSnapshot['mobile'] = 'off'
  private readonly workspacePaths = new Map<string, string>()
  private loadPromise: Promise<void> | null = null
  private inFlightCycle: Promise<GuardSnapshot> | null = null
  private saveQueue: Promise<void> = Promise.resolve()
  private stopped = false
  private seq = 0

  constructor(orca: OrcaWorkerApi, options: GuardEngineOptions = {}) {
    this.orca = orca
    this.mobile = options.mobile ?? new MobileReport()
    this.desktop = options.desktop ?? desktopActions(orca)
    this.getCodexHome = options.codexHome ?? defaultCodexHome
    this.now = options.now ?? (() => Date.now())
    this.daysBack = options.daysBack ?? 2
  }

  // Stable across polls, invalid after a restart, another submission, a changed
  // workspace/branch, a new turn or a change to the launch defaults.
  private dispatchStamp(ws: WorkspaceOption, agents: DispatchAgent[]) {
    const s = this.settings
    const windows = agents.filter(a => isCodexAgent(a.agent)).map(a =>
      JSON.stringify([a.sessionId, a.terminalId, a.state, a.stateStartedAt])).sort()
    return createHash('sha256').update(JSON.stringify([this.workerId, this.dispatchEpoch.get(ws.id),
      ws.id, ws.path, ws.name, ws.project, ws.branch, windows, s.warningRounds, s.warningTokensK,
      s.defaultModel, s.defaultEffort, s.strictModelAliases, s.launchSurface])).digest('hex')
  }

  private nextId(prefix: string): string {
    this.seq += 1
    return `${prefix}-${this.now()}-${this.seq}`
  }

  private addLog(level: LogLevel, message: string, project: string | null = null): void {
    const entry: GuardLogEntry = {
      id: this.nextId('log'),
      at: this.now(),
      level,
      project,
      message
    }
    this.store.logs = [entry, ...this.store.logs].slice(0, MAX_LOG_ENTRIES)
    this.orca.log(`[${level}]${project ? ` [${project}]` : ''} ${message}`)
  }

  private addRecent(record: Omit<StoredRelay, 'id'>): void {
    const full: StoredRelay = { id: this.nextId('rel'), relayLimit: this.settings.maxRelaysPerChain, ...record }
    this.store.recent = [full, ...this.store.recent].slice(0, MAX_RECENT_RECORDS)
  }

  private async notify(title: string, body: string): Promise<void> {
    if (!this.settings.notifyOnEvents) return
    if (!this.orca.host.has('notifications.show')) return
    try {
      await this.orca.host.call('notifications.show', { title, body })
    } catch {
      // Non-fatal: notification failures should not halt monitoring
    }
  }

  async ensureLoaded(): Promise<void> {
    this.loadPromise ??= this.loadState().catch((err) => {
      this.loadPromise = null
      throw err
    })
    await this.loadPromise
  }

  private async loadState(): Promise<void> {
    // Panel preferences live outside the safety ledger and survive clearHistory.
    const [surface, mobile] = await Promise.all([
      this.orca.storage.get('guard.launchSurface'), this.orca.storage.get('guard.mobileReport')
    ])
    if (surface === 'chat' || surface === 'terminal') this.preferences.launchSurface = surface
    if (typeof mobile === 'boolean') this.preferences.mobileReport = mobile
    await this.reloadSettings()
    try { this.index.restore(await this.orca.storage.get('guard.metrics.v1')) } catch { /* optional cache */ }
    try {
      const saved = await this.orca.storage.get(STORAGE_KEY)
      if (saved != null) {
        if (typeof saved !== 'object' || Array.isArray(saved)) throw Error()
        const obj = saved as Partial<PersistedStore>
        // Missing deliveries is a legacy store. A damaged ledger cannot prove
        // that the thread has never received a brake.
        if (!obj.sessions || typeof obj.sessions !== 'object' || Array.isArray(obj.sessions) ||
            Object.entries(obj.sessions).some(([key, rec]) => !validSessionRecord(key, rec)) ||
            (obj.deliveries !== undefined && (!obj.deliveries || typeof obj.deliveries !== 'object' ||
              Array.isArray(obj.deliveries) || Object.values(obj.deliveries).some((v) => v !== true)))) throw Error()
        if (obj.chatLaunches !== undefined && (!obj.chatLaunches || typeof obj.chatLaunches !== 'object' ||
            Array.isArray(obj.chatLaunches) || Object.entries(obj.chatLaunches).some(([marker, p]) =>
              !uuid(marker) || !uuid(p?.chatId) || !p.workspaceId || typeof p.path !== 'string' || !p.path ||
              !Number.isSafeInteger(p.at) || p.at < 1 || !Number.isSafeInteger(p.chainCount) || p.chainCount < 0 ||
              ((p.thread !== undefined || p.fileIdentity !== undefined) && (!uuid(p.thread) || !p.fileIdentity))))) throw Error()
        if (obj.defenses !== undefined && (!obj.defenses || typeof obj.defenses !== 'object' ||
            Array.isArray(obj.defenses) || Object.entries(obj.defenses).some(([k, d]) =>
              !obj.deliveries?.[k] || !uuid(d?.marker) || !Number.isFinite(d.at) || d.at <= 0 ||
              !['armed', 'pending', 'sent', 'unknown'].includes(d.status)))) throw Error()
        if (obj.expectations !== undefined && (!obj.expectations || typeof obj.expectations !== 'object' ||
            Array.isArray(obj.expectations) || Object.entries(obj.expectations).some(([id, e]) =>
              !uuid(id) || !modelName(e?.model) || (e.effort !== undefined && !runtimeEffort(e.effort)) ||
              ((e.thread !== undefined || e.identity !== undefined) &&
                (!uuid(e.thread) || typeof e.identity !== 'string' || !e.identity))))) throw Error()
        const chains = obj.chains ?? {}
        if (typeof chains !== 'object' || Array.isArray(chains) ||
            Object.entries(chains).some(([id, c]) => !validChain(id, c))) throw Error()
        let recovered = false
        const paths = new Set<string>(), markers = new Set<string>()
        for (const c of Object.values(chains)) {
          if (markers.has(c.marker)) throw Error()
          markers.add(c.marker)
          if (c.phase === 'running') {
            if (paths.has(c.path)) throw Error()
            paths.add(c.path)
          }
          if (c.phase === 'reserved') {
            recovered = true
            c.stages = c.stages.map((_, i) => String(i + 1))
            c.phase = 'paused'
            c.issue = this.t('重启前投递结果不明，已暂停，勿重复启动')
          }
        }
        this.store = {
          chains,
          expectations: obj.expectations ?? {},
          runtimeNotices: Object.fromEntries(Object.entries(obj.runtimeNotices ?? {}).filter(([k, codes]) =>
            k.startsWith('thread:') && Array.isArray(codes) && codes.every(v => typeof v === 'string'))),
          chatLaunches: obj.chatLaunches ?? {},
          defenses: obj.defenses ?? {},
          deliveries: obj.deliveries ?? {},
          sessions: obj.sessions,
          reviews: Object.fromEntries(Object.entries(obj.reviews ?? {}).filter(([id, r]) =>
            /^[0-9a-f]{64}$/.test(id) && r?.id === id && Number.isFinite(r.at) && typeof r.project === 'string' &&
            typeof r.reason === 'string' && typeof r.suffix === 'string')),
          followUps: Object.fromEntries(Object.entries(obj.followUps ?? {}).filter(([id, entry]) =>
            uuid(id) && entry?.card?.userRoles !== undefined && entry.card.rolloutId === id && typeof entry.card.workspacePath === 'string' &&
            typeof entry.card.key === 'string' && needsFollowUp(entry.card))),
          ignoredKeys: Array.isArray(obj.ignoredKeys)
            ? obj.ignoredKeys.filter((x): x is string => typeof x === 'string')
            : [],
          recent: Array.isArray(obj.recent) ? obj.recent.slice(0, MAX_RECENT_RECORDS) : [],
          logs: Array.isArray(obj.logs) ? (obj.logs as GuardLogEntry[]).slice(0, MAX_LOG_ENTRIES) : []
        }
        if (recovered) await this.saveStore()
      }
      for (const rec of Object.values(this.store.sessions)) {
        if (rec.sessionId && rec.dispatchedTask)
          this.store.deliveries[dispatchFence(threadKey(rec.sessionId).slice(7), rec.dispatchedTask)] = true
        if (rec.sessionId && (rec.warned || rec.brakePending || rec.brakeError)) {
          const k = threadKey(rec.sessionId)
          this.store.deliveries[k] = true
          // Upgrade an acknowledged 0.3 brake only. An old reservation or
          // unknown receipt never grants a second send.
          if (!this.store.defenses[k] && rec.warned && !rec.brakePending && !rec.brakeError &&
              uuid(rec.marker) && rec.warnedAt && rec.warnedAt > 0 && !this.store.deliveries['final:' + k]) {
            this.store.defenses[k] = { marker: rec.marker, at: rec.warnedAt, status: 'armed' }
          }
        }
      }
    } catch {
      throw new Error(this.t('无法读取守护记录，已暂停自动操作'))
    }
  }

  async reloadSettings(): Promise<GuardSettings> {
    try {
      const raw = await this.orca.settings.get()
      this.settings = normalizeSettings({ ...raw, ...this.preferences })
    } catch {
      this.settings = { ...DEFAULT_SETTINGS, ...this.preferences, enabled: false, autoRelay: false }
    }
    return this.settings
  }

  getSettings(): GuardSettings {
    return { ...this.settings }
  }

  stop(): void {
    this.stopped = true
  }

  private async saveStore(): Promise<void> {
    // Manual actions and polling may overlap. Commit immutable snapshots in
    // order so an older write cannot undo a pending or completed delivery.
    const value = JSON.parse(JSON.stringify(this.store))
    const commit = this.saveQueue.then(async () => {
      if (this.stopped) throw Error()
      await this.orca.storage.set(STORAGE_KEY, value)
    })
    this.saveQueue = commit.catch(() => {})
    try {
      await commit
    } catch {
      throw new Error(this.t('无法保存守护记录，已停止本次操作'))
    }
  }

  // Keep eligible rows verifiable when a poll overlaps our pre-send save.
  // A reserved task must never reappear as a suggestion or a history choice.
  private suggestedTicket(card: MonitoredSession) {
    const target = this.dispatchRows.get(card.key)
    if (target && !card.detached && card.followUp && card.rounds < PIRTEN_LIMITS.minRounds &&
        !this.store.deliveries[target.fence]) return target.ticket
  }

  buildSnapshot(): GuardSnapshot {
    const summary = this.computeSummary()
    // Orca checks the entire value before transport, including nested optional
    // properties. Normalize once for both request replies and guard.updated.
    return JSON.parse(JSON.stringify({
      settings: { ...this.settings },
      mobile: this.mobileStatus,
      metrics: { ...this.metrics },
      active: this.activeSessions.map((s) => ({ ...s })),
      finished: this.finishedSessions.map(s => ({ ...s,
        dispatchTicket: this.suggestedTicket(s) })),
      reviews: Object.values(this.store.reviews).filter(r => r.acknowledged !== true).map(({ id, at, project, reason, suffix }) => {
        const current = this.reviewWindows.get(id)
        return { id, at, project, reason, suffix, ref: current && !this.lastError ? windowRef(current) : undefined }
      }).sort((a, b) => b.at - a.at),
      recent: this.store.recent.map(({ pendingChat: _private, ...record }) => record),
      logs: this.store.logs.map((l) => ({ ...l })),
      workspaces: this.workspaces.map((w) => ({ ...w })),
      summary,
      updatedAt: this.updatedAt || this.now(),
      order: { instance: this.snapshotInstance, sequence: ++this.snapshotSequence },
      lastError: this.lastError
    })) as GuardSnapshot
  }

  private computeSummary(): GuardSummary {
    const { activeCount } = windowCounts([...this.activeSessions, ...this.finishedSessions])
    let warningCount = 0
    let alertCount = 0
    let maxUsagePct = 0

    for (const s of this.activeSessions) {
      if (s.ignored || (!this.lastError && retireCard(s, this.updatedAt))) continue
      const risk = waterline(s, this.settings)
      const maxPct = risk.current ? Math.min(100, risk.peak) : 0
      if (maxPct > maxUsagePct) maxUsagePct = maxPct
      if (s.runtime?.redline || s.health === 'interrupted' || risk.level === 4 || (risk.level >= 2 && risk.intervention)) {
        alertCount += 1
      } else if (runtimeIssues(s.runtime).length || (s.roundStatus === 'below_minimum' &&
          (s.agentState !== 'working' || s.rounds >= PIRTEN_LIMITS.minRounds)) || s.health === 'stalled' || s.health === 'braked' || maxPct >= 80) {
        warningCount += 1
      }
    }

    return { activeCount, warningCount, alertCount, maxUsagePct }
  }

  private async updateStatusBar(snapshot: GuardSnapshot): Promise<void> {
    if (!this.orca.host.has('statusBar.update')) return
    const { summary, settings } = snapshot
    const displayed = (item: MonitoredSession) => snapshot.lastError || !retireCard(item, snapshot.updatedAt)
    const active = snapshot.active.filter(displayed)
    const finished = snapshot.finished.filter(displayed)
    const { finishedCount, ignoredCount } = windowCounts([...active, ...finished])
    let text = this.t('Codex 空闲')
    let tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' = 'neutral'
    let icon: 'gauge' | 'pause' | 'warning' | 'flag' = 'gauge'
    let tooltip = this.t('Codex Relay Guard — 点击切换监控侧边栏')

    const atLimit = active.some(s => !s.ignored && windowReview(s).hard)
    const attention = active.some(s => {
      const risk = waterline(s, settings)
      return risk.level >= 2 && risk.intervention
    })
    const hasInterrupted = active.some((s) => !s.ignored && s.health === 'interrupted')
    const hasStalled = active.some((s) => !s.ignored && s.health === 'stalled')
    const hasBraked = active.some((s) => !s.ignored && s.health === 'braked')

    if (!settings.enabled) {
      text = summary.activeCount > 0 ? this.t('Guard 暂停 · {0}', summary.activeCount) : this.t('Guard 暂停')
      tone = 'neutral'
      icon = 'pause'
      tooltip = this.t('全局自动守护已暂停（当前 {0} 个活跃 Codex 窗口）', summary.activeCount)
    } else if (atLimit) {
      text = this.t('Codex · 已达上限')
      tone = 'danger'
      icon = 'warning'
      tooltip = this.t('有会话达到轮数或上下文硬上限，请勿继续发送')
    } else if (attention) {
      text = this.t('Codex · 需人工收尾')
      tone = 'danger'
      icon = 'warning'
      tooltip = this.t('已到警戒线，无法自动刹车。请立即定位原窗口，核对进度并自然收尾。')
    } else if (active.some(s => !s.ignored && s.runtime?.redline)) {
      text = this.t('Codex · 模型或档位异常')
      tone = 'danger'
      icon = 'warning'
      tooltip = this.t('严格会话发生模型切换或偏离启动要求，请打开侧栏核对')
    } else if (hasInterrupted) {
      text = this.t('Codex {0} · 异常', summary.activeCount)
      tone = 'danger'
      icon = 'warning'
      tooltip = this.t('检测到 Codex 窗口异常中断（共 {0} 个活跃窗口，点击查看）', summary.activeCount)
    } else if (!summary.activeCount && snapshot.reviews?.length) {
      text = 'Codex · ' + this.t('待核对')
      tone = 'warning'
      icon = 'warning'
      tooltip = this.t('待核对记录 ({0})', snapshot.reviews.length)
    } else if (hasStalled) {
      text = this.t('Codex {0} · 停滞', summary.activeCount)
      tone = 'warning'
      icon = 'warning'
      tooltip = this.t('检测到 Codex 窗口疑似停滞（共 {0} 个活跃窗口，点击查看）', summary.activeCount)
    } else if (hasBraked) {
      text = this.t('Codex {0} · 已刹车', summary.activeCount)
      tone = 'warning'
      icon = 'flag'
      const waiting = active.find(s => s.closing && ['host', 'background', 'reply', 'verifying'].includes(s.closing.phase))
      tooltip = waiting?.healthReason ?? active.find(s => s.health === 'braked')?.healthReason ?? this.t('已发送刹车，等待收尾')
      if (waiting) text = 'Codex ' + summary.activeCount + (waiting.closing?.phase === 'verifying' ? this.t(' · 核验中') : this.t(' · 等待宿主'))
    } else if (summary.activeCount > 0) {
      text = `Codex ${summary.activeCount} · ${summary.maxUsagePct}%`
      tone = summary.maxUsagePct >= 80 ? 'warning' : 'accent'
      icon = 'gauge'
      tooltip = this.t('{0} 个活跃 Codex 窗口 · 最高额度占比 {1}%（阈值 {2}轮/{3}K）', summary.activeCount, summary.maxUsagePct, settings.warningRounds, settings.warningTokensK)
    }

    if (finishedCount) {
      const ended = this.t('已结束 {0}', finishedCount)
      text = text === this.t('Codex 空闲') ? 'Codex · ' + ended : text + ' · ' + ended
    }
    const counts = [this.t('活跃 {0} · 已结束 {1}', summary.activeCount, finishedCount),
      ignoredCount ? this.t('其中忽略 {0}', ignoredCount) : ''].filter(Boolean).join(' · ')
    tooltip = counts + '\n' + tooltip

    try {
      const update = {
        id: 'guard-summary',
        text: text.slice(0, 64),
        tone,
        icon,
        tooltip: tooltip.slice(0, 256)
      }
      const signature = JSON.stringify(update)
      if (signature === this.statusSignature) return
      await this.orca.host.call('statusBar.update', update)
      this.statusSignature = signature
    } catch {
      // Status bar update may fail in headless / check environments
    }
  }

  private broadcast(snapshot: GuardSnapshot): void {
    try {
      // Publish changes to the displayed timer, not differences of a few
      // milliseconds between two otherwise identical scans.
      // Even a completely idle scan must publish the three-minute transition.
      const retired = [...snapshot.active, ...snapshot.finished].map(s => retireCard(s, snapshot.updatedAt))
      const signature = JSON.stringify({ ...snapshot, updatedAt: 0, order: undefined, retired }, (key, value) => {
        if (key !== 'elapsedMs' || typeof value !== 'number') return value
        const unit = value < 60_000 ? 1000 : 60_000
        return Math.floor(value / unit) * unit
      })
      if (signature === this.panelSignature) return
      this.orca.panels.post('guard.updated', snapshot)
      this.panelSignature = signature
    } catch {
      // Ignore if no panels are open
    }
  }

  recordAgentStatusEvent(payload: PluginEvents['agent.status.changed']): void {
    const main = payload.mainAgent
    if (payload.terminalId && main && payload.workspaceListId) {
      const key = 'term:' + payload.terminalId
      const prior = this.cliEvents.get(key)
      const started = main.stateStartedAt
      if (started > 0 && (!prior || prior.started <= started)) {
        const id = payload.sessionId
        if (main.state === 'working' && uuid(id)) {
          const conflict = prior?.started === started &&
            (prior.thread !== id || prior.workspace !== payload.workspaceListId)
          this.cliEvents.set(key, { workspace: payload.workspaceListId, started, thread: conflict ? null : id })
        } else if (main.state !== 'working' || prior?.started !== started) this.cliEvents.delete(key)
      }
    }
    const outcome = main?.outcome
    const since = main?.stateStartedAt ?? payload.receivedAt
    const workspace = payload.workspaceListId, terminal = payload.terminalId
    const keys = [
      payload.terminalId && 'term:' + payload.terminalId,
      payload.sessionId && 'sess:' + payload.sessionId
    ]
    for (const key of keys) {
      if (!key) continue
      const prior = this.outcomeHints.get(key)
      if (prior && prior.since > since) continue
      const rec = this.store.sessions[key]
      if (rec && ((workspace && workspace !== rec.workspaceId) || (terminal && terminal !== rec.terminalId) ||
          (payload.sessionId && rec.sessionId && payload.sessionId !== rec.sessionId))) continue
      if (outcome && outcome !== 'success') {
        // A CLI record is keyed by terminal even when a status event only
        // carries its session ID. Preserve failures across the next working event.
        const sources = terminal ? (rec ? [rec] : []) : Object.values(this.store.sessions)
          .filter(s => s.sessionId === payload.sessionId && (!workspace || workspace === s.workspaceId))
        for (const source of sources) {
          if (since < source.stateStartedAt) continue
          const chain = this.advancingSources.get(source) ??
            (!source.relayed && source.chainId && this.store.chains[source.chainId])
          if (chain) this.failedChains.add(chain)
          // The host can finish before sendText/steer returns its receipt.
          if (!source.chainId && (source.warned || source.brakePending) &&
              (!source.relayed || this.reservations.has(normalizePath(source.workspacePath))))
            source.stopFailed = true
        }
      }
      if (outcome) this.outcomeHints.set(key, { outcome, since, sessionId: payload.sessionId, workspace, terminal })
      else if (payload.state === 'working') this.outcomeHints.delete(key)
    }
  }

  private outcomeFor(rec: PersistedSessionState): string | null {
    const keys = [rec.key]
    if (rec.terminalId && rec.sessionId) keys.push('sess:' + rec.sessionId)
    for (const k of keys) {
      const hint = this.outcomeHints.get(k)
      if (!hint || hint.since < rec.stateStartedAt || (hint.workspace && hint.workspace !== rec.workspaceId) ||
          (hint.terminal && hint.terminal !== rec.terminalId)) continue
      if (hint.sessionId && rec.sessionId && hint.sessionId !== rec.sessionId) continue
      return hint.outcome
    }
    return null
  }

  // Save a compact reminder before the normal desktop/mobile deadlines.
  // No prompts, paths, tickets or executable state survive in this record.
  private async rememberReview(card: MonitoredSession, windows: Map<string, MonitoredSession>,
    legacy?: { rec: PersistedSessionState; row: RolloutCacheEntry; chain: Chain }) {
    if (card.agentState !== 'done' || card.ignored || card.managedByProjectRelay) return false
    const review = windowReview(card, this.settings.language)
    // Allow late tool receipts during verification. A hard stop or a model
    // violation cannot be resolved by waiting for a receipt.
    if (card.health === 'braked' && !review.hard && !card.runtime?.redline) return false
    const interrupted = card.health === 'interrupted'
    const paused = card.chain?.issue
    if (!interrupted && !paused && !review.hard && !card.missingTools && !card.runtime?.redline &&
        !(review.urgent && !review.unknown)) return false
    // A detached follow-up uses a synthetic key. Keep the same identity when
    // the pane closes. Localized display text must not affect acknowledgments.
    const id = createHash('sha256').update(JSON.stringify([
      card.workspaceId, card.rolloutId || card.sessionId || card.key, card.stateStartedAt, card.lastEventAt,
      card.chain?.id, !!paused, interrupted, card.missingTools ?? 0, review.hard, !!card.runtime?.redline,
      card.defense, card.compacted, card.toolCalls === 0
    ])).digest('hex')
    // Older workers stored natural finishes as paused chains. Retire only the
    // exact notice when its live evidence agrees. Never unlock the stored chain,
    // acknowledge a risk, or match another event by project or display text.
    const prior = this.store.reviews[id]
    const suffix = (card.rolloutId || card.sessionId || card.terminalId || '').slice(-8)
    if (legacy && !review.issues.length && (!prior || (naturalEndOnly(prior.reason) &&
        prior.at === card.stateStartedAt && prior.suffix === suffix && prior.project === card.project))) {
      if (!prior || prior.acknowledged === true) {
        delete card.chain
        return false
      }
      // Before retiring a persisted notice, verify the full log and the host
      // again. A terminal id alone cannot identify a reused terminal instance.
      const { rec, row, chain } = legacy
      if (await this.index.confirmForAction(row) &&
          await this.currentBinding(rec, 'done', card.stateStartedAt, row, undefined, undefined, chain).catch(() => false) &&
          this.verifiedNaturalEnd(chain, rec, row) && this.store.reviews[id] === prior && !prior.acknowledged) {
        delete card.chain
        delete this.store.reviews[id]
        return true
      }
    }
    card.reviewId = id
    if (!card.detached) windows.set(id, card)
    if (prior) return false
    const reasons = [paused, interrupted && card.healthReason, ...review.issues].filter(Boolean)
    this.store.reviews[id] = {
      id, project: card.project, at: card.stateStartedAt,
      suffix,
      reason: [...new Set(reasons)].join(' · ').slice(0, 512)
    }
    return true
  }

  canPollSlowly(): boolean {
    if (this.lastError || this.activeSessions.length || this.reservations.size ||
        Object.values(this.store.chains).some(c => c.phase === 'running' || c.phase === 'reserved') ||
        this.mobileStatus === 'error' || this.mobileStatus === 'partial') return false
    const now = this.now()
    if (this.finishedSessions.some(s => !s.detached && (s.health === 'interrupted' || s.incomplete) &&
        now - s.lastEventAt <= INTERRUPTED_CARD_MS)) return false
    const cutoff = now - 120_000
    // A newly launched child or a temporarily missing braked pane may have
    // no visible card yet. Do not make a pending handoff wait for idle polling.
    return !Object.values(this.store.sessions).some(s => !s.relayed &&
      (s.warned || s.brakePending || s.brakeError || (!s.sessionId && (s.cliLaunch?.at ?? s.stateStartedAt) >= cutoff))) &&
      !Object.values(this.store.chatLaunches).some(p => !p.thread && p.at >= cutoff) &&
      !this.store.recent.some(r => r.pendingChat && r.pendingChat.at >= cutoff)
  }

  async refresh(afterCurrent = false): Promise<GuardSnapshot> {
    // A status event can arrive after the host list was read. All callers
    // waiting on that same cycle then join one fresh scan.
    if (afterCurrent && this.inFlightCycle) await this.inFlightCycle
    if (this.stopped) return this.buildSnapshot()
    if (this.inFlightCycle) return this.inFlightCycle
    this.inFlightCycle = this.runCycle().finally(() => {
      this.inFlightCycle = null
    })
    return this.inFlightCycle
  }

  private async runCycle(): Promise<GuardSnapshot> {
    try {
      await this.ensureLoaded()
      await this.reloadSettings()
    } catch {
      this.lastError = this.t('无法载入记录，已暂停自动操作。请检查插件存储。')
      const snapshot = this.buildSnapshot()
      if (!this.stopped) this.broadcast(snapshot)
      return snapshot
    }

    if (this.stopped) return this.buildSnapshot()
    const nowMs = this.now()
    const settings = this.settings
    const relay = relayLimits(settings)
    const stallThresholdMs = settings.stallMinutes * 60_000
    let dirty = false
    const mobileCards: MonitoredSession[] = []
    const reviewWindows = new Map<string, MonitoredSession>()
    let partial = true

    try {
      if (!settings.enabled || !settings.autoRelay) {
        await Promise.all(Object.values(this.store.chains).map(c => this.finishChain(c, this.t('已关闭自动守护或接力'))))
      }
      const wsResp = await this.orca.host.call('workspace.list', { includeStatus: true }).catch(() => null)
      const rawWorkspaces = Array.isArray(wsResp?.workspaces) ? wsResp.workspaces : []
      const localWorkspaces = rawWorkspaces.filter((w) => isLocalWorkspace(w.hostId, w.path))

      this.workspacePaths.clear()
      this.workspaces = localWorkspaces.map((w) => {
        this.workspacePaths.set(w.id, w.path)
        return workspaceOption(w)
      })

      // Snapshot all local bindings before considering any action. A second
      // pane on the same thread must block the first, regardless of list order.
      let complete = wsResp?.truncated === false && Array.isArray(wsResp.workspaces)
      const groups = await Promise.all(localWorkspaces.map(async (ws) => {
        try {
          const response = await this.orca.host.call('agents.list', { workspaceId: ws.id })
          const agents = response?.agents
          if (incompleteList(response)) throw Error()
          return { ws, agents: agents.filter((a) => isCodexAgent(a.agent)) }
        } catch {
          complete = false
          return { ws, agents: [] }
        }
      }))
      if (this.stopped) return this.buildSnapshot()
      partial = !complete
      this.dispatchRows.clear()
      if (complete) groups.forEach(({ agents }, i) => {
        const option = this.workspaces[i]
        option.dispatchStamp = this.dispatchStamp(option, agents)
      })
      const counts = new Map<string, number>()
      const sessions = new Set<string>()
      const live = new Set<string>()
      const activeMeters: RolloutMeter[] = []
      for (const { agents } of groups) for (const a of agents) {
        if (a.terminalId) counts.set('term:' + a.terminalId, (counts.get('term:' + a.terminalId) ?? 0) + 1)
        if (!a.sessionId) continue
        const thread = threadKey(a.sessionId)
        counts.set(thread, (counts.get(thread) ?? 0) + 1)
        const id = thread.slice(7)
        sessions.add(id)
        if (a.state !== 'done') live.add(id)
      }
      // A remembered display thread extends cross-day discovery only. It
      // never contributes to the authoritative host binding counts above.
      const watch = new Set([...sessions, ...Object.keys(this.store.followUps)])
      const claims = new Map<string, string[]>()
      const terminalThreads = new Map<string, string>()
      const context = await this.focusedTerminals()
      const cliPaths = new Set<string>()
      const unbound = new Map<string, number>()
      for (const { ws, agents } of groups) for (const a of agents) {
        if (!a.terminalId) continue
        const path = normalizePath(ws.path)
        if (a.sessionId) {
          const proof = this.store.sessions['term:' + a.terminalId]?.cliLaunch
          const expected = proof && this.store.expectations[proof.marker]
          if (expected && !expected.thread) cliPaths.add(path)
          continue
        }
        if (a.state !== 'done') unbound.set(path, (unbound.get(path) ?? 0) + 1)
        const key = 'term:' + a.terminalId
        const old = this.store.sessions[key]
        // A delayed event for a previous task cannot veto the new run. Keep
        // conflicts for this run and newer events while the host catches up.
        let event = this.cliEvents.get(key)
        if (event && a.state === 'working' && event.started < a.stateStartedAt) {
          this.cliEvents.delete(key)
          event = undefined
        }
        const request = this.requested?.key === key ? this.requested : null
        const proof = old?.cliBinding
        const id = event && event.workspace === ws.id && event.started === a.stateStartedAt && a.state === 'working'
          ? event.thread : request?.thread ?? (proof && (a.state === 'done' || proof.started === a.stateStartedAt)
            ? proof.thread : null)
        if (id && !old?.cliLaunch) {
          terminalThreads.set(key, id)
          claims.set(id, [...(claims.get(id) ?? []), key])
          watch.add(id)
        }
        cliPaths.add(path)
        const prior = old?.cliLaunch?.thread ?? old?.observedId ?? old?.sessionId
        if (prior) watch.add(threadKey(prior).slice(7))
      }
      const rollouts = localWorkspaces.length
        ? await this.index.scan(this.getCodexHome(), this.daysBack, nowMs, watch) : []
      const cliRows = await this.index.cliRows(rollouts, cliPaths)
      this.authorizable.clear()
      const reviewed = new Set<string>()
      this.targets.clear()
      const observedChains = new Set<string>()
      const claimedFiles = new Set<string>()
      const nextActive: MonitoredSession[] = []
      const nextFinished: MonitoredSession[] = []
      const seenKeys = new Set<string>()
      const visibleThreads = new Set<string>()

      for (const { ws, agents } of groups) {
        const codexAgents = agents
          .sort((a, b) => Number(Boolean(b.sessionId)) - Number(Boolean(a.sessionId)) ||
            Number(a.state === 'done') - Number(b.state === 'done') ||
            (a.terminalId ?? '').localeCompare(b.terminalId ?? ''))
        if (codexAgents.length === 0) continue

        const project = ws.project || ws.name || basename(ws.path)
        const handoffMtime = await getHandoffMtime(ws.path)
        const managedByProjectRelay = await isManagedByProjectRelay(ws.path)

        for (const agent of codexAgents) {
          const title = agent.title?.trim() || 'Codex'
          const key = sessionKeyFor(ws.id, agent.terminalId, agent.sessionId ?? null, title)
          if (seenKeys.has(key)) continue
          seenKeys.add(key)

          // A terminal can be reused by a completely different Codex session.
          const existing = this.store.sessions[key]
          if (existing && (existing.workspaceId !== ws.id ||
              normalizePath(existing.workspacePath) !== normalizePath(ws.path) ||
              (agent.sessionId && existing.sessionId && existing.sessionId !== agent.sessionId))) {
            delete this.store.sessions[key]
            this.outcomeHints.delete(key)
            this.store.ignoredKeys = this.store.ignoredKeys.filter((k) => k !== key)
            dirty = true
          }
          let rec = this.store.sessions[key]
          if (!rec && agent.state === 'done' && ((!agent.sessionId && !agent.terminalId) ||
              !agent.stateStartedAt)) continue
          if (rec?.cliBinding && (agent.sessionId || (agent.state === 'working' &&
              rec.cliBinding.started !== agent.stateStartedAt))) {
            delete rec.cliBinding
            if (!agent.sessionId && !rec.warned) rec.sessionId = null
            dirty = true
          }

          const firstSeen = !rec
          const wasDone = rec?.lastState === 'done'
          const stateChanged = !firstSeen && (rec.lastState !== agent.state ||
            Boolean(agent.stateStartedAt && agent.stateStartedAt !== rec.stateStartedAt))
          const resumed = !firstSeen && (stateChanged || rec.missingSince !== undefined ||
            Boolean(agent.sessionId && rec.sessionId !== agent.sessionId))
          if (!rec) {
            rec = {
              key,
              workspaceId: ws.id,
              workspacePath: ws.path,
              project,
              branch: ws.branch,
              terminalId: agent.terminalId,
              sessionId: agent.sessionId ?? null,
              title,
              warned: false,
              warnedAt: null,
              manualBrake: false,
              handoffMtimeBeforeWarn: 0,
              relayed: false,
              ignored: this.store.ignoredKeys.includes(key),
              chainCount: 0,
              rounds: 0,
              contextTokens: 0,
              lastEventAt: agent.stateStartedAt || nowMs,
              stateStartedAt: agent.stateStartedAt || nowMs,
              lastState: agent.state,
              notifiedAlertKind: null,
              outcomeHint: null
            }
            this.store.sessions[key] = rec
            dirty = true
          } else {
            if (rec.terminalId !== agent.terminalId) {
              rec.terminalId = agent.terminalId
              dirty = true
            }
            if (agent.sessionId && rec.sessionId !== agent.sessionId) {
              rec.sessionId = agent.sessionId
              dirty = true
            }
            if (rec.title !== title) {
              rec.title = title
              dirty = true
            }
            if (rec.branch !== ws.branch) {
              if (rec.warned && !rec.relayed && !rec.chainId)
                this.cancelFinish(rec, this.t('刹车后工作区分支已变化，已取消本次接力'))
              rec.branch = ws.branch
              dirty = true
            }
            if (stateChanged) {
              if (rec.finishWait) {
                this.cancelFinish(rec, this.t('核验期间原窗口状态变化，已取消本次接力'))
              }
              delete rec.dismissedInterruptionAt
              rec.lastState = agent.state
              rec.stateStartedAt = agent.stateStartedAt || nowMs
              dirty = true
            }
            const ignoredNow = this.store.ignoredKeys.includes(key)
            if (rec.ignored !== ignoredNow) {
              rec.ignored = ignoredNow
              dirty = true
            }
          }

          const previousFailure = !!rec.outcomeHint && rec.outcomeHint !== 'success'
          const hint = this.outcomeFor(rec)
          if (rec.outcomeHint !== hint && (hint || agent.state === 'working')) {
            rec.outcomeHint = hint
            dirty = true
          }

          let matched: RolloutCacheEntry | null = null
          let launchBound = false
          let cliBound = false
          let previous = false
          let overlap = false
          const path = normalizePath(ws.path)
          if (agent.terminalId && !agent.sessionId) {
            const candidates = sameDirectory(cliRows, path)
            const peers = groups.flatMap(g => normalizePath(g.ws.path) === path ? g.agents : [])
              .filter(a => a !== agent && a.terminalId && !a.sessionId)
            const alone = (unbound.get(path) ?? 0) === (agent.state === 'done' ? 0 : 1)
            overlap = peers.some(a => (a.state === 'done') === (agent.state === 'done') &&
              Math.abs(a.stateStartedAt - agent.stateStartedAt) <= 30_000)
            const proof = rec.cliLaunch
            const proven = proof && alone && !overlap && complete && counts.get(key) === 1
              ? provenCli(candidates, proof, agent) : null
            const id = proven?.meter.meta?.id
            if (proof && proven && id && (!rec.sessionId || rec.sessionId === id) &&
                !counts.has(threadKey(id)) && !claimedFiles.has(proven.file) &&
                rollouts.filter((f) => f.name.endsWith('-' + id + '.jsonl')).length === 1 &&
                await this.desktop.terminalInstance?.(agent.terminalId, ws.path).catch(() => null) === proof.instance) {
              matched = proven
              launchBound = true
              counts.set(threadKey(id), 1)
              if (agent.state !== 'done') live.add(id)
              if (!proof.thread) {
                proof.thread = rec.sessionId = id
                proof.fileIdentity = proven.identity
                dirty = true
              }
            } else {
              const thread = terminalThreads.get(key)
              const event = this.cliEvents.get(key)
              const request = this.requested?.key === key ? this.requested : null
              const saved = rec.cliBinding
              const unique = thread && !proof && complete && counts.get(key) === 1 &&
                claims.get(thread)?.length === 1 && !counts.has(threadKey(thread)) &&
                (!rec.sessionId || rec.sessionId === thread || (!rec.warned && !saved)) &&
                (!event || (event.thread === thread && event.workspace === ws.id &&
                  event.started === (saved?.started ?? agent.stateStartedAt))) &&
                (!request || (request.thread === thread && request.started === agent.stateStartedAt)) &&
                (!!event || saved?.source === 'event' || !overlap) &&
                rollouts.filter(f => f.name.endsWith('-' + thread + '.jsonl')).length === 1
              const bound = thread && unique ? boundCli(candidates, thread, agent, saved) : null
              const instance = bound && await this.desktop.terminalInstance?.(agent.terminalId, ws.path).catch(() => null)
              if (thread && bound && instance && !claimedFiles.has(bound.file) &&
                  (!saved || saved.instance === instance) && (!request || request.instance === instance)) {
                matched = bound
                cliBound = true
                counts.set(threadKey(thread), 1)
                if (agent.state !== 'done') live.add(thread)
                if (!saved) {
                  rec.cliBinding = { thread, instance, source: event ? 'event' : 'manual',
                    fileIdentity: bound.identity, task: bound.cursor.counting.lastTaskId!, started: agent.stateStartedAt }
                  rec.sessionId = thread
                  dirty = true
                }
              } else {
                const free = candidates.filter(r => {
                  const id = r.meter.meta!.id!
                  return !counts.has(threadKey(id)) && (!claims.has(id) || claims.get(id)?.[0] === key)
                })
                const prior = rec.observedId ?? rec.sessionId ?? undefined
                const observed = overlap ? null : observeCli(free, agent, prior, alone && agent.state !== 'done')
                if (observed && !claimedFiles.has(observed.row.file)) {
                  matched = observed.row
                  previous = observed.previous
                }
              }
            }
            if (proof && agent.state === 'done') {
              const log = candidates.find((r) => r.cursor.counting.launchId === proof.marker &&
                (!proof.thread || proof.thread === r.meter.meta?.id))
              const task = log?.cursor.counting.lastTaskId
              if (task && task !== proof.doneTask) {
                proof.doneTask = task
                dirty = true
              }
            }
            if (matched && !previous && completeRollout(matched) && rec.observedId !== matched.meter.meta?.id) {
              rec.observedId = matched.meter.meta?.id
              dirty = true
            }
          } else if (agent.sessionId) {
            matched = await matchRolloutForWorkspaceAgent({
              workspacePath: ws.path, sessionId: agent.sessionId, stateStartedAt: rec.stateStartedAt, claimedFiles
            }, rollouts, this.index.cache)
          }

          let compacted = false
          let interrupted = false
          let failed = false

          if (matched) {
            claimedFiles.add(matched.file)
            if (
              rec.rounds !== matched.meter.rounds ||
              rec.contextTokens !== matched.meter.context ||
              (matched.meter.lastEventAt > 0 && rec.lastEventAt !== matched.meter.lastEventAt)
            ) {
              rec.rounds = matched.meter.rounds
              rec.contextTokens = matched.meter.context
              if (matched.meter.lastEventAt > 0) {
                rec.lastEventAt = matched.meter.lastEventAt
              }
              dirty = true
            }
            compacted = matched.meter.compacted
            interrupted = matched.meter.interrupted || matched.meter.turnFailure != null
            failed = matched.meter.failed
          }

          const thread = agent.sessionId ? threadKey(agent.sessionId) :
            (launchBound || cliBound) && rec.sessionId ? threadKey(rec.sessionId) : null
          let exact = Boolean(complete && matched && completeRollout(matched) && !matched.meter.meta?.subagent &&
            thread && counts.get(thread) === 1 && matched.meter.meta?.id === thread.slice(7) &&
            (!agent.terminalId || counts.get('term:' + agent.terminalId) === 1))
          const launchMarker = matched?.cursor.counting.launchId
          const chatLaunch = rec.chatLaunchMarker || (launchMarker &&
            (!agent.terminalId || this.store.chatLaunches[launchMarker]))
          if (chatLaunch && exact && matched) {
            const bound = rec.chatLaunchMarker
            exact = this.bindChatLaunch(rec, matched)
            if (exact && !bound) dirty = true
            if (!exact && !bound && launchMarker && this.reviewChatRelay(rec, matched, launchMarker)) dirty = true
          }
          if (!!rec.viaLaunch !== launchBound) {
            rec.viaLaunch = launchBound
            dirty = true
          }
          const meter = matched?.meter
          const expected = launchMarker && this.store.expectations[launchMarker]
          if (matched && exact && expected && !expected.thread && uuid(meter?.meta?.id)) {
            // Some hosts supply the CLI thread immediately. Verify its launch
            // separately without granting any extra delivery authority.
            const proof = rec.cliLaunch
            const verified = launchBound || rec.chatLaunchMarker === launchMarker ||
              (agent.sessionId && agent.terminalId && proof && proof.marker === launchMarker &&
                provenCli(sameDirectory(cliRows, path), proof, agent)?.file === matched.file &&
                await this.desktop.terminalInstance?.(agent.terminalId, ws.path).catch(() => null) === proof.instance)
            if (verified) {
              expected.thread = meter.meta.id
              expected.identity = matched.identity
              dirty = true
            }
          }
          // Only interpolate a verified running task. Waiting or provisional
          // cards must not accumulate idle time or force periodic UI writes.
          const runtimeAt = exact && agent.state === 'working' && !matched?.cursor.counting.closed
            ? nowMs : meter?.lastEventAt ?? 0
          const runtime = matched && meter ? runtimeSummary(meter, runtimeAt,
            settings.strictModelAliases, expectedFor(matched, this.store.expectations)) : undefined
          const pendingRound = pendingResponse(matched)
          const pressure = matched ? contextPressure(matched) : 0
          const limits = protection(runtime?.rule, rec.rounds, pressure, pendingRound)
          if (limits.guarded && compacted) failed = true
          const stallSince = stallClock(rec, exact ? matched : null, firstSeen, resumed, nowMs)
          if (rec.stallSince !== stallSince) {
            rec.stallSince = stallSince
            dirty = true
          }
          if (matched && exact && agent.state !== 'done') activeMeters.push(matched.meter)
          const owned = rec.chainId ? this.store.chains[rec.chainId] : launchMarker ?
            Object.values(this.store.chains).find(c => c.marker === launchMarker &&
              (!!c.chat && rec!.chatLaunchMarker === launchMarker || !!c.terminal && c.terminal === rec!.terminalId)) : undefined
          if (owned && !rec.chainId && exact) { rec.chainId = owned.id; dirty = true }
          // Losing a pane record must never turn a known, locked thread into
          // an ordinary first window. A thread match alone cannot grant access.
          const orphan = !rec.chainId && !!thread &&
            Object.values(this.store.chains).some(c => c.thread === thread.slice(7))
          // A consumed BLOCKED or invalid handoff is still a pause on its
          // source card. Never show the new successor's state on that source.
          const pausedSource = owned?.phase === 'paused' && !!rec.marker && rec.marker === owned.marker &&
            owned.thread === matched?.meter.meta?.id && owned.file === matched?.identity
          const chain = owned && (!rec.relayed || pausedSource) && (owned.parent ? owned.parent === matched?.meter.meta?.id :
            owned.marker === launchMarker || (!!rec.terminalId && rec.terminalId === owned.terminal)) ? owned : undefined
          // A clean direct Chat completion is classified in observeChain. Pauses
          // and unconfirmed outcomes must never become new task permissions.
          const ended = agent.state === 'done'
          const chainFailure = owned && !rec.relayed && (previousFailure || this.failedChains.has(owned))
          const outcomeInterrupted = !!rec.outcomeHint && rec.outcomeHint !== 'success'
          if (chainFailure && owned.phase === 'running') {
            owned.recovery = 'blocked'
            await this.finishChain(owned, this.t('宿主报告异常或未确认结束'))
          }
          if (owned && !rec.relayed && owned.recovery !== 'blocked') {
            const direct = owned.phase === 'running' && owned.direct
            const block = owned.recovery === 'natural'
              ? chainFailure || outcomeInterrupted || limits.hard || agent.state === 'blocked' || agent.state === 'waiting'
              : owned.phase !== 'done' && (chainFailure || outcomeInterrupted || (ended
                ? !wasDone && !firstSeen && !direct
                : wasDone && owned.phase === 'paused'))
            if (block) {
              owned.recovery = 'blocked'
              dirty = true
            }
          }
          const recorded = Boolean(thread && this.store.deliveries[thread])
          const inactive = !!agent.terminalId && !context.has(agent.terminalId)
          const route = agent.terminalId ? this.orca.host.has('terminal.sendText') && !inactive
            : Boolean(this.desktop.resolveChat && this.desktop.steer)
          // The usage record precedes its mirrored token_count, sometimes by
          // an entire tool wait. Do not add a turn in that last-response gap.
          const defense = thread ? this.store.defenses[thread] : undefined
          const finalFence = !!thread && !!this.store.deliveries['final:' + thread]
          const followup = exact && resumedAfterBrake(defense, matched)
          // A new request supersedes an unconsumed HANDOFF from the earlier
          // task. Never launch the stale continuation on its next done event.
          if (followup && rec.warned && !rec.relayed) {
            rec.relayed = true
            delete rec.finishWait
            delete rec.handoffIssue
            dirty = true
          }
          const safe = exact && route && !limits.hard &&
            !rec.brakeError && !rec.brakePending && !managedByProjectRelay && !rec.ignored &&
            !interrupted && !failed && !matched?.meter.ended && !matched?.cursor.counting.closed && agent.state === 'working'
          if (!rec.warned && !rec.brakePending && !rec.brakeError) {
            const hasWork = !!(exact && meter && meter.toolCalls > 0)
            rec.canRelay = hasWork && rec.rounds >= MIN_ROUNDS_FOR_AUTO_RELAY
            rec.generalRelay = hasWork && !limits.guarded
          }
          const otherBrake = this.hasOtherBrake(rec)
          const canSend = safe && !otherBrake && !rec.outcomeHint
          const exclusive = !agents.some(a => a !== agent && a.state !== 'done')
          // Rebind before computing eligibility. The first poll of the new task
          // can already be at the stop threshold, or have missed 'done' entirely.
          if (chain?.direct && chain.chat && matched && canSend && exclusive && !recorded && !finalFence &&
              await this.bindNextChatTask(chain, rec, matched, nowMs)) dirty = true
          const continuous = chain?.phase === 'running'
          const launchOwner = launchMarker && Object.values(this.store.chains).find(c => c.marker === launchMarker)
          const authorized = !orphan && (!launchOwner || ((launchOwner === chain || (chain?.replaces && launchOwner.phase === 'paused' &&
              chain.parent === launchOwner.thread && chain.file === launchOwner.file)) && !!expected && expected.thread === meter?.meta?.id &&
            expected.identity === matched?.identity)) && (!rec.chainId || (!!chain && continuous && !!matched &&
            boundInput(chain, matched.cursor, !!rec.warned) && !expired(chain, nowMs) &&
            exclusive && chain.branch === ws.branch && (!chain.ordinary || !chain.parent || this.sameChatTask(chain, rec, matched))))
          const eligible = canSend && authorized && !recorded && !rec.relayed && !rec.warned
          const high = limits.high
          const canDefend = canSend && recorded && followup && !finalFence &&
            limits.canDefend && !matched?.meter.abnormal
          let deliveryIssue: string | null = null
          if ((eligible || canDefend) && matched) {
            if (eligible) this.targets.set(key, matched)
            if (settings.enabled && (canDefend || reachedWarning(rec.rounds, pressure, continuous ? relay : settings))) {
              dirty = true
              const result = await this.triggerBrake(rec, canDefend ? 'final' : 'auto', nowMs, matched)
              if (!result.ok) deliveryIssue = result.message
            }
          }

          const finalSent = defense?.status === 'sent'
          const finalUnknown = defense?.status === 'pending' || defense?.status === 'unknown' ||
            (finalFence && !finalSent)
          const finalAlert = high && agent.state === 'working' && matched && !previous &&
            (recorded || !eligible || rec.contextTokens >= FINAL_LIMITS.hardTokens) && !finalSent
          if (chain && complete && continuous) {
            observedChains.add(chain.id)
            const stamp = JSON.stringify(chain)
            try {
              if (managedByProjectRelay || followup || finalFence || this.hasOtherBrake(rec) ||
                  agents.some(a => a !== agent && a.state !== 'done'))
                await this.finishChain(chain, this.t('项目托管、人工续发或终极保护已接管'))
              else await this.observeChain(chain, rec, exact ? matched : null, nowMs)
            } catch {
              await this.finishChain(chain, this.t('接力核验失败，已暂停，请检查原窗口'))
            }
            if (JSON.stringify(chain) !== stamp) dirty = true
          }
          if (rec.stopFailed && rec.warned && !rec.relayed && !rec.chainId) {
            this.cancelFinish(rec, this.t('宿主报告异常或未确认结束'))
            dirty = true
          }
          if (rec.finishWait && (rec.ignored || managedByProjectRelay || !settings.autoRelay || !settings.enabled ||
              nowMs < rec.finishWait.since || nowMs - rec.finishWait.since >= NIGHT.bindingMs ||
              (complete && (handoffMtime <= rec.handoffMtimeBeforeWarn || otherBrake || interrupted || failed ||
                outcomeInterrupted || agents.some(a => a !== agent && a.state !== 'done'))))) {
            this.cancelFinish(rec, this.t('交接核验超时或条件已变化，已停止自动接力'))
            dirty = true
          }
          // 2) After brake + window done, inspect fresh HANDOFF.md for relay decision
          if (
            !rec.chainId && !this.busyPath(rec.workspacePath) && rec.warned && !rec.brakePending && !rec.brakeError &&
            !rec.relayed &&
            !rec.ignored &&
            !managedByProjectRelay &&
            agent.state === 'done'
          ) {
            // An incomplete scan cannot verify the end of the task. Leave
            // the handoff pending instead of consuming it as a manual stop.
            if (complete && handoffMtime > rec.handoffMtimeBeforeWarn && !this.reservations.has(path)) {
              dirty = true
              this.reservations.add(path)
              try {
                await this.handleHandoffAfterBrake(rec, nowMs, handoffMtime,
                  exact && !otherBrake && !interrupted && !failed && !outcomeInterrupted ? matched : null)
              } finally {
                this.reservations.delete(path)
              }
            }
          }

          // Determine visible health status
          let health: HealthStatus = 'normal'
          let healthReason: string | null = null

          if (managedByProjectRelay) {
            health = 'managed'
            healthReason = this.t('检测到 .codex-relay/running，已自动避让')
          } else if (rec.ignored) {
            health = 'ignored'
            healthReason = this.t('已手动忽略，暂停自动刹车与接力')
          } else if (finalUnknown) {
            health = 'interrupted'
            healthReason = this.t('终极刹车回执不明，请人工核对，已禁止重发')
          } else if (finalSent && agent.state === 'working') {
            health = 'braked'
            healthReason = this.t('本线程已用完终极刹车，请核对收尾，不再重发')
          } else if (rec.brakeError || rec.brakePending || rec.handoffIssue) {
            health = 'interrupted'
            healthReason = rec.brakeError || rec.handoffIssue || this.t('上次刹车投递结果不明，请人工核对')
          } else if (rec.warned && matched?.cursor.counting.readOnlyAudit && agent.state === 'working') {
            health = 'braked'
            healthReason = this.t('只读审计已刹车，等待对话汇报')
          } else if ((rec.warned && !rec.relayed || (chain?.phase === 'running' && matched?.cursor.counting.closed)) &&
              !interrupted && !failed && !outcomeInterrupted && (agent.state === 'working' || agent.state === 'done') &&
              (!chain || chain.phase === 'running')) {
            health = 'braked'
            // A closed CLI turn no longer qualifies as a live delivery target.
            // Preserve its display only for the same saved thread, file and PTY.
            let display = exact ? matched : null
            const proof = rec.cliBinding ?? rec.cliLaunch
            if (!display && matched && complete && !previous && !overlap && completeRollout(matched) &&
                agent.state === 'working' && agent.terminalId && !agent.sessionId && proof?.thread &&
                proof.thread === matched.meter.meta?.id && proof.fileIdentity === matched.identity &&
                matched.cursor.counting.closed && ('marker' in proof
                  ? proof.marker === matched.cursor.counting.launchId
                  : proof.task === matched.cursor.counting.lastTaskId && proof.started === agent.stateStartedAt) &&
                await this.desktop.terminalInstance?.(agent.terminalId, ws.path).catch(() => null) === proof.instance)
              display = matched
            const closing = await this.describeClosing(rec, display, handoffMtime, nowMs, chain)
            if (closing !== rec.closing) {
              rec.closing = closing
              dirty = true
            }
            healthReason = closingLabel(closing.phase, closing.since, nowMs, settings.language)
            if ((closing.phase === 'background' || closing.phase === 'host' || closing.phase === 'reply') &&
                !rec.hostWaitNotified && nowMs - closing.since >= 60_000 && settings.enabled) {
              rec.hostWaitNotified = true
              dirty = true
              this.addLog('info', healthReason, rec.project)
              await this.notify(this.t('Codex 等待宿主 · ') + rec.project, healthReason)
            }
          } else if (interrupted || failed || outcomeInterrupted) {
            health = 'interrupted'
            healthReason = compacted
              ? this.t('检测到上下文压缩或错误，请人工复核')
              : this.t('检测到 turn_aborted 或异常中断')
          } else if (stallSince !== undefined && nowMs - stallSince >= stallThresholdMs) {
            health = 'stalled'
            const mins = Math.floor((nowMs - stallSince) / 60_000)
            healthReason = this.t('已持续 {0} 分钟无新进展，请核对原窗口', mins)
          }

          if (health !== 'braked' && rec.closing) {
            delete rec.closing
            dirty = true
          }
          if (health === 'normal' && agent.state === 'working') {
            if (deliveryIssue) healthReason = deliveryIssue
            else if (chatLaunch && !exact) healthReason = this.t('Chat 启动回执或线程尚未核验，仅监控')
            else if (overlap && !exact) healthReason = this.t('同目录有时间重叠的 CLI 任务，无法唯一核对，仅监控')
            else if (previous) healthReason = this.t('上次进度 · 等待本轮日志同步，仅监控')
            else if (!exact && matched && agent.terminalId && !agent.sessionId) healthReason = this.t('CLI 进度估算 · 缺少当前线程绑定，仅监控')
            else if (!exact) healthReason = this.t('会话或日志无法唯一匹配，仅监控')
            else if (followup && !limits.guarded) healthReason = this.t('已在刹车后续发，常规刹车不会重复发送')
            else if (followup && !high) healthReason = this.t('已在刹车后续发 · 终极保护 85 轮 / 225K')
            else if (recorded) healthReason = this.t('已有刹车记录，未核实新的续发任务，仅监控')
            else if (inactive) healthReason = this.t('终端不在当前工作区，请先定位原终端')
            else if (!route) healthReason = this.t('当前环境不支持安全投递，仅监控')
            else if (pendingRound && limits.roundLimit) {
              healthReason = this.t('已检测到第 100 次响应，等待用量快照同步')
            } else if (matched?.cursor.counting.closed || matched?.meter.ended) healthReason = this.t('日志显示已收尾，等待状态同步')
            else if (otherBrake) healthReason = this.t('同目录已有窗口交接，暂缓刹车')
          }

          // A dismissed/expired interruption only leaves the display. Keep the
          // session's safety state and never touch the terminal or workspace.
          const status = meter ? roundStatus(meter.userRoles, meter.rounds, runtime?.rule) : 'unknown'
          const short = matched && completeRollout(matched) && !previous && !rec.ignored &&
            status === 'below_minimum' && !limits.hard
          const endedInterruption = !short && agent.state === 'done' && health === 'interrupted'
          if (endedInterruption && rec.dismissedInterruptionAt === rec.lastEventAt) continue

          // Deduplicated alert notifications for stalled / interrupted windows
          if (
            (health === 'interrupted' || health === 'stalled') &&
            !(agent.state === 'done' && nowMs - rec.lastEventAt > INTERRUPTED_CARD_MS) &&
            rec.notifiedAlertKind !== health
          ) {
            rec.notifiedAlertKind = health
            dirty = true
            const label = health === 'interrupted' ? this.t('异常中断') : this.t('疑似停滞')
            this.addLog(
              health === 'interrupted' ? 'danger' : 'warning',
              this.t('{0}：{1} 轮 / {2}K（{3}）', label, rec.rounds, Math.round(rec.contextTokens / 1000), healthReason ?? ''),
              rec.project
            )
            await this.notify(
              `Codex ${label} · ${rec.project}`,
              this.t('{0}（{1} 轮 / {2}K）', healthReason ?? label, rec.rounds, Math.round(rec.contextTokens / 1000))
            )
          } else if (health === 'normal' && rec.notifiedAlertKind !== null) {
            rec.notifiedAlertKind = null
            dirty = true
          }

          const finished = agent.state === 'done' &&
            (rec.relayed || (!rec.warned && (health !== 'interrupted' || short)))
          const recent = nowMs - rec.stateStartedAt < FINISHED_NOTICE_MS
          const rolloutId = meter?.meta?.id
          if (rolloutId && !previous && matched && completeRollout(matched)) {
            visibleThreads.add(rolloutId)
            if (this.store.followUps[rolloutId] && (status !== 'below_minimum' || limits.hard)) {
              delete this.store.followUps[rolloutId]
              dirty = true
            }
          }
          const paused = chain?.phase === 'paused' ? chain : undefined
          const reviewable = !!(paused && matched && canSend && health === 'normal' &&
            !agents.some(a => a !== agent && a.state !== 'done') &&
            this.recoverySafe(paused, rec, matched))
          const lockReview = this.lockReviews.get(key)
          const release = reviewable && lockReview && this.reviewMatches(lockReview, paused!, rec, matched!) ? lockReview : undefined
          if (release) reviewed.add(key)
          const reauthorization = release?.confirmed ? release.ticket : undefined
          const priorGrant = reauthorization ? matched?.cursor.counting.grantMarker : undefined
          const canAuthorize = !!(!orphan && exact && matched && !agent.terminalId && rec.sessionId && settings.enabled && settings.autoRelay &&
            !managedByProjectRelay && !rec.ignored && !rec.warned && !rec.brakePending && !rec.brakeError && !rec.relayed &&
            (!rec.chainId || reauthorization) && !recorded && !this.busyPath(rec.workspacePath) && !matched.cursor.counting.readOnlyAudit &&
            !limits.hard && !high && !reachedWarning(rec.rounds, pressure, relay) && !meter?.abnormal && !meter?.compacted &&
            !!runtime?.model && !runtime.redline && !runtime.switched && !runtime.effortChanged && !outcomeInterrupted &&
            !!matched.cursor.counting.lastTaskId && matched.cursor.counting.grantMarker === priorGrant && !meter?.failed && !meter?.interrupted &&
            (agent.state === 'working' ? !matched.cursor.counting.closed : agent.state === 'done' && meter?.ended &&
              nowMs - rec.stateStartedAt < 3600000 && matched.cursor.counting.completedTask && matched.cursor.counting.completedTask === matched.cursor.counting.lastTaskId &&
              !meter.unmatchedTools && !pendingRound) && this.desktop.submitPlan && this.desktop.resolveChat)
          // Bind the open form to this task, not to a reused tab or to its display name.
          const directTicket = (eligible || reauthorization) && complete && matched && rec.sessionId && settings.enabled && settings.autoRelay &&
            (!rec.chainId || reauthorization) && !this.busyPath(rec.workspacePath) && this.directEvidence(matched, settings, priorGrant) &&
            rec.chainCount < settings.maxRelaysPerChain && !agents.some(a => a !== agent && a.state !== 'done') &&
            (!launchMarker || (expected && expected.thread === matched.meter.meta?.id && expected.identity === matched.identity &&
              (agent.terminalId ? rec.cliLaunch?.marker : rec.chatLaunchMarker) === launchMarker)) &&
            (agent.terminalId ? this.desktop.terminalInstance : this.desktop.linkedThread && this.desktop.completed)
            ? createHash('sha256').update(JSON.stringify([key, rec.workspaceId, rec.workspacePath, rec.branch, rec.sessionId,
              rec.stateStartedAt, matched.identity, matched.cursor.counting.lastTaskId, matched.meter.userTurns, matched.meter.userRoles,
              matched.meter.runtime?.model, matched.meter.runtime?.effort, rec.chainCount, settings.maxRelaysPerChain, reauthorization])).digest('hex') : undefined
          if ((canAuthorize || directTicket || reviewable) && matched) this.authorizable.set(key, matched)
          const expiredCard = (endedInterruption && nowMs - rec.lastEventAt > INTERRUPTED_CARD_MS) ||
            (finished && !recent && !short && !continuous && !canAuthorize)

          const activityAt = agent.state === 'working' && (health === 'normal' || health === 'stalled')
            ? stallSince : rec.lastEventAt
          const cards = finished ? nextFinished : nextActive
          // A receipt can reserve budget before a thread is known. Only label the
          // current window after matching its launch (or an in-place plan grant).
          const verifiedLaunch = !!(exact && matched && launchMarker && expected &&
            expected.thread === matched.meter.meta?.id && expected.identity === matched.identity &&
            (agent.terminalId ? rec.cliLaunch?.marker === launchMarker : rec.chatLaunchMarker === launchMarker))
          const verifiedGrant = !!(exact && chain?.parent && matched && (chain.direct ?
            boundInput(chain, matched.cursor, rec.warned) : matched.cursor.counting.grantMarker === chain.marker) &&
            chain.file === matched.identity && chain.thread === matched.meter.meta?.id)
          const relayOrigin: MonitoredSession['relayOrigin'] = chain && (!rec.relayed || paused)
            ? (chain.parent ? verifiedGrant : verifiedLaunch && chain.marker === launchMarker) ? 'verified' : 'pending'
            : rec.chainCount > 0 ? verifiedLaunch ? 'verified' : 'pending'
            : rec.chainId ? undefined
            : (launchMarker || rec.cliLaunch || rec.chatLaunchMarker) && !verifiedLaunch ? 'pending'
            : exact ? 'first' : undefined
          const card: MonitoredSession = {
            relayOrigin,
            key: rec.key,
            canAuthorize, ...(directTicket ? { directTicket } : {}),
            ...(reauthorization ? { reauthorization } : reviewable ? { canReviewLock: true } :
              paused && agent.state === 'working' && matched && this.recoveryNearLimit(matched) ? { lockNearLimit: true } : {}),
            chain: chain && !reauthorization && (!rec.relayed || paused) && chain.phase !== 'done' ? { id: chain.id,
              ...(chain.direct ? { direct: true as const } : {}), ...(chain.ordinary ? { ordinary: true as const } : {}),
              step: chain.index + 1, total: chain.direct ? 1 : chain.stages.length,
              count: chain.count, max: chain.max, until: chain.started + NIGHT.hours * 3600000,
              issue: chain.issue || (chain.phase === 'paused' ? this.t('连续任务暂停') : undefined) } : undefined,
            workspaceId: rec.workspaceId,
            workspacePath: rec.workspacePath,
            project: rec.project,
            branch: rec.branch,
            terminalId: rec.terminalId,
            sessionId: exact ? rec.sessionId : agent.sessionId ?? null,
            rolloutId: matched?.meter.meta?.id ?? null,
            title: rec.title,
            agentState: agent.state,
            health,
            healthReason,
            userTurns: meter?.userTurns ?? 0,
            userRoles: meter?.userRoles, instructionRoles: meter?.instructionRoles, programTools: meter?.programTools,
            rounds: meter?.rounds ?? 0,
            toolCalls: meter?.toolCalls ?? 0,
            roundStatus: status,
            runtime,
            contextTokens: meter ? pressure : 0,
            lastEventAt: activityAt ?? rec.lastEventAt,
            showActivityTime: activityAt !== undefined && nowMs - activityAt >= 60_000,
            stateStartedAt: rec.stateStartedAt,
            warned: rec.warned,
            brakeUnavailable: !eligible || Boolean(deliveryIssue || rec.warned || rec.brakePending || rec.brakeError),
            warnedAt: rec.warnedAt,
            closing: health === 'braked' ? rec.closing : undefined,
            manualBrake: rec.manualBrake,
            ignored: rec.ignored,
            managedByProjectRelay,
            hasHandoff: handoffMtime > 0,
            chainCount: rec.chainCount,
            compacted,
            binding: exact ? (launchBound || chatLaunch ? 'launch' : cliBound ? rec.cliBinding!.source : 'host')
              : previous ? 'previous' : matched ? 'observed' : 'unknown',
            canBind: !!(complete && !overlap && !exact && agent.terminalId && !agent.sessionId && !rec.cliLaunch &&
              !rec.cliBinding && !rec.warned && !rec.brakePending && !rec.brakeError &&
              !managedByProjectRelay && !rec.ignored && agent.state === 'working' &&
              this.desktop.terminalInstance && counts.get(key) === 1 && !this.cliEvents.has(key)),
            brakeTurns: meter?.brakeTurns ?? 0,
            missingTools: agent.state === 'done' && matched?.cursor.counting.closed && completeRollout(matched)
              ? meter?.unmatchedTools : 0,
            priorAbnormal: meter?.abnormal,
            incomplete: !!matched && !completeRollout(matched),
            defense: finalUnknown ? 'unconfirmed' : finalSent ? 'sent' :
              finalAlert ? 'alert' : limits.guarded && followup ? 'armed' : undefined,
            pendingLimit: Boolean(pendingRound && limits.roundLimit)
          }
          // A paused ordinary handoff has no Chain. Its review survives
          // history cleanup, but navigation belongs only to this source event.
          if (ended && exact && rec.relayed && rec.warned && !rec.chainId) {
            const id = this.handoffReviewId(rec)
            if (this.store.reviews[id]) reviewWindows.set(id, card)
          }
          const cleanLegacyEnd = ended && health === 'normal' && paused?.direct && naturalEndOnly(paused.issue) &&
            paused.recovery !== 'review' && !paused.request && exclusive && exact && matched && thread &&
            !recorded && !finalFence && !defense && !otherBrake && this.noStopEvidence(rec) &&
            paused.workspace === ws.id && paused.branch === ws.branch && paused.path === path &&
            paused.file === matched.identity && paused.thread === rolloutId && paused.task === matched.cursor.counting.lastTaskId &&
            paused.target.model === meter?.runtime?.model && paused.target.effort === meter?.runtime?.effort &&
            boundInput(paused, matched.cursor, false) && this.verifiedNaturalEnd(paused, rec, matched)
          if (await this.rememberReview(card, reviewWindows, cleanLegacyEnd ? { rec, row: matched!, chain: paused! } : undefined)) dirty = true
          // Index clean settled turns before applying display expiry, follow-up
          // dismissal or short-session suggestions. No saved card grants access.
          const completed = matched?.cursor.counting
          if (finished && health === 'normal' && exact && matched && meter && uuid(rolloutId) &&
              completed?.closed && completed.lastTaskId && completed.completedTask === completed.lastTaskId &&
              completed.completedAt && Math.abs(completed.completedAt - agent.stateStartedAt) <= 30_000 &&
              !completed.readOnlyAudit && !completed.grantMarker && !completed.grantConflict && !completed.awaitingSnapshot &&
              !agent.terminalId && rec.sessionId && !rec.chainId && !orphan && !rec.relayed && !rec.brakePending &&
              !rec.brakeError && !recorded && !finalFence && !otherBrake && !outcomeInterrupted && !managedByProjectRelay &&
              !rec.ignored && !rec.warned && !meter.failed && !meter.interrupted && meter.ended && !meter.abnormal &&
              !meter.turnFailure && !meter.unmatchedTools && !meter.compacted && !meter.brakeTurns && meter.rounds > 0 &&
              pressure > 0 && !nearLimit(card, settings) && runtime?.model && runtime.effort === 'xhigh' &&
              runtime.rule === 'strict' && !runtime.redline && !runtime.switched && !runtime.effortChanged &&
              this.desktop.resolveChat && this.desktop.submitPlan) {
            const ticket = createHash('sha256').update(JSON.stringify([key, rolloutId, matched.identity,
              matched.size, matched.ctimeMs, matched.mtimeMs, completed.lastTaskId, completed.completedAt,
              meter.rounds, meter.toolCalls, pressure, runtime.model, rec.stateStartedAt])).digest('hex')
            this.dispatchRows.set(key, { ticket, row: matched, card, fence: dispatchFence(rolloutId, completed.lastTaskId) })
          }
          if (expiredCard) continue
          const review = windowReview(card)
          if (card.brakeUnavailable && agent.state !== 'done') {
            card.brakeReason = review.hard ? this.t('已到硬上限，禁止续发') :
              health === 'managed' || health === 'ignored' || health === 'interrupted' || health === 'braked'
                ? healthReason ?? this.t('请先检查窗口状态') :
              agent.state !== 'working' ? this.t('正在等待输入或确认，不能向此窗口发送指令') :
              !complete ? this.t('窗口列表不完整，等待重新扫描') :
              card.incomplete ? this.t('日志不完整，等待同步') :
              healthReason ?? this.t('当前任务或投递状态未确认')
          }
          const risk = waterline(card, settings)
          const noticeId = rolloutId ?? key
          if (runtime && exact && rolloutId && !rec.ignored && !managedByProjectRelay &&
              settings.enabled && settings.notifyOnEvents && (!finished || recent)) {
            const issues = runtimeNotices(runtime, settings.language)
            const noticeKey = threadKey(rolloutId)
            const seen = this.store.runtimeNotices[noticeKey] ?? []
            const added = issues.filter(issue => !seen.includes(issue.code) && !seen.includes(issue.legacy))
            if (added.length) {
              this.store.runtimeNotices[noticeKey] = [...seen, ...added.map(issue => issue.code)]
              dirty = true
              const label = runtime.redline ? this.t('严格规则告警') : this.t('运行配置变更')
              const detail = added.map(issue => issue.label).join(' · ') + ' · ' + runtimeLabel(runtime, settings.language)
              this.addLog(runtime.redline ? 'danger' : 'warning', label + ' · ' + detail, project)
              await this.notify('Codex ' + label + ' · ' + project + ' · ' + rolloutId.slice(-6), detail)
            }
          }
          if (risk.level && risk.current && agent.state === 'working' && settings.enabled && settings.notifyOnEvents &&
              !rec.ignored && !managedByProjectRelay && !finalSent && !finalUnknown &&
              (risk.intervention || finalAlert || review.hard) &&
              (rec.waterAlert?.id !== noticeId || rec.waterAlert.level < risk.level)) {
            rec.waterAlert = { id: noticeId, level: risk.level }
            dirty = true
            const action = review.hard ? this.t('勿续发，等待工具返回。') : rec.warned ? this.t('请核对收尾，勿重复发送。') :
              this.t('无法自动刹车，请定位原窗口核对并自然收尾。')
            const detail = (exact ? '' : this.t('估算 · ')) + card.rounds + this.t(' 轮 / ') +
              Math.floor(card.contextTokens / 1000) + 'K · ' + action
            await this.notify('Codex ' + risk.label + ' · ' + project + ' · ' +
              (agent.terminalId || rolloutId || '').slice(-6), detail)
            this.addLog(risk.level >= 2 ? 'danger' : 'warning', risk.label + ' · ' + detail, project)
          }
          if (!finished || recent) mobileCards.push(card)
          if (finished && !review.issues.length && !card.canAuthorize && !card.chain) continue
          if (finished && needsFollowUp(card) && uuid(rolloutId)) {
            const old = this.store.followUps[rolloutId]
            if (!complete) {
              if (old && !old.dismissed) nextFinished.push({ ...old.card, detached: true, hasHandoff: false })
              continue
            }
            if (old?.dismissed && old.card.lastEventAt === card.lastEventAt &&
                old.card.stateStartedAt === card.stateStartedAt) continue
            card.followUp = true
            if (!old || JSON.stringify(old.card) !== JSON.stringify(card)) {
              this.store.followUps[rolloutId] = { card }
              dirty = true
            }
          }
          cards.push(card)

          // Once before the usual brake and once at completion. A desktop
          // notice is never routed through either agent input channel.
          const early = agent.state === 'working' && !rec.warned &&
            (card.rounds >= 10 || computeUsagePct(card.rounds, card.contextTokens, settings).maxPct >= 70)
          if (settings.enabled && settings.notifyOnEvents && !rec.ignored && !managedByProjectRelay &&
              health === 'normal' && !review.urgent && !review.unknown && !card.brakeTurns &&
              !chain && limits.guarded && card.userRoles === 1 && card.userTurns === 1 && (exact || (card.binding === 'observed' && !!matched?.cursor.counting.taskAt)) &&
              !risk.intervention && ((early && !rec.warnedUsers) || (finished && recent && rec.warnedUsers !== 'done'))) {
            rec.warnedUsers = finished ? 'done' : 'early'
            dirty = true
            await this.notify(`Codex ${finished ? this.t('已结束') : this.t('进行中')} · ${project}`,
              this.t('{0}用户角色证据不足。只在有真实需求时继续，勿为轮数补发。', exact ? '' : this.t('估算 · ')))
          }
        }
      }

      // Follow-ups outlive a pane. An archived file can resume under a new
      // handle. Only complete measurements remove a shortfall.
      for (const [id, entry] of Object.entries(this.store.followUps)) {
        if (visibleThreads.has(id)) continue
        const card = entry.card
        const row = await matchRolloutForWorkspaceAgent({ workspacePath: card.workspacePath, sessionId: id,
          stateStartedAt: card.stateStartedAt }, rollouts, this.index.cache)
        const rule = row && this.assessment(row).rule
        if (row && rule && completeRollout(row) && (roundStatus(row.meter.userRoles, row.meter.rounds, rule) !== 'below_minimum' ||
            protection(rule, row.meter.rounds, contextPressure(row), pendingResponse(row)).hard)) {
          delete this.store.followUps[id]
          dirty = true
        } else if (!entry.dismissed && !nextFinished.some(s => s.rolloutId === id) &&
            !nextActive.some(s => s.rolloutId === id)) {
          const history = { ...card, key: 'history:' + id, detached: true, hasHandoff: false }
          if (await this.rememberReview(history, reviewWindows)) dirty = true
          nextFinished.push(history)
        }
      }
      if (!complete) {
        for (const old of this.activeSessions) {
          if (!seenKeys.has(old.key)) nextActive.push({ ...old, detached: true, binding: 'previous',
            brakeUnavailable: true, canBind: false, brakeReason: this.t('扫描不完整，保留上次进度') })
        }
      }

      if (complete) for (const c of Object.values(this.store.chains)) {
        if (c.phase !== 'running' || observedChains.has(c.id)) continue
        // A successor may have been launched after this scan took its host snapshot.
        if (nowMs < c.at) continue
        if (!c.pendingAt) { c.pendingAt = c.task ? nowMs : c.at; dirty = true }
        if (expired(c, nowMs) || nowMs - c.pendingAt >= NIGHT.bindingMs)
          await this.finishChain(c, this.t('连续任务未能绑定或窗口已消失'))
      }
      // A closed pane may disappear without a final done event. Keep transient
      // absences and newly launched children, but never hold a workspace forever.
      // Delivery fences outlive the heavier per-pane state.
      if (complete) {
        for (const [k, rec] of Object.entries(this.store.sessions)) {
          if (seenKeys.has(k)) {
            if (rec.missingSince !== undefined) {
              delete rec.missingSince
              dirty = true
            }
          } else if (!this.reservations.has(normalizePath(rec.workspacePath))) {
            if (rec.relayed || (rec.lastState === 'done' && !rec.warned && !rec.chainId) ||
                (rec.missingSince !== undefined && nowMs - rec.missingSince >= INTERRUPTED_CARD_MS &&
                  ((!rec.chainId && !rec.chainCount) || rec.warned || rec.brakePending || rec.brakeError))) {
              delete this.store.sessions[k]
              this.cliEvents.delete(k)
              dirty = true
            } else if (rec.missingSince === undefined) {
              rec.missingSince = nowMs
              dirty = true
            }
          }
        }
        for (const k of this.outcomeHints.keys()) {
          if (!seenKeys.has(k) && !(k.startsWith('sess:') && sessions.has(threadKey(k.slice(5)).slice(7)))) {
            this.outcomeHints.delete(k)
          }
        }
      }

      for (const key of this.lockReviews.keys()) if (!reviewed.has(key)) this.lockReviews.delete(key)
      nextActive.sort((a, b) => compareWindows(a, b, settings))

      if (localWorkspaces.length) {
        this.metrics = await this.index.metrics(live, activeMeters, settings.strictModelAliases, this.store.expectations)
        await this.index.persist((rows) => this.orca.storage.set('guard.metrics.v1',
          JSON.parse(JSON.stringify(rows)))).catch(() => {})
      }
      this.reviewWindows = reviewWindows
      this.activeSessions = nextActive
      this.finishedSessions = nextFinished.sort((a, b) => b.stateStartedAt - a.stateStartedAt)
      this.lastError = complete ? null : this.t('窗口列表不完整，已暂停投递，等待下次扫描')
      this.updatedAt = nowMs

      if (dirty) {
        await this.saveStore()
      }
    } catch (err) {
      this.lastError = fixedMessage(this.settings.language, err instanceof Error ? err.message : String(err))
      this.updatedAt = nowMs
      this.orca.log(`monitor cycle error: ${this.lastError}`)
    }

    // A hot reload may stop this engine while an in-flight host/filesystem
    // cycle is finishing. Do not publish the old engine's late snapshot.
    if (this.stopped) return this.buildSnapshot()
    const snapshot = this.buildSnapshot()
    if (!this.stopped) {
      try {
        this.mobileStatus = await this.mobile.sync(snapshot, mobileCards, this.workspacePaths.values(), partial)
      } catch { this.mobileStatus = 'error' }
      snapshot.mobile = this.mobileStatus
    }
    if (!this.stopped) await this.updateStatusBar(snapshot)
    if (!this.stopped) this.broadcast(snapshot)
    return snapshot
  }

  private busyPath(path: string) {
    return Object.values(this.store.chains).some(c => c.path === normalizePath(path) &&
      (c.phase === 'running' || c.phase === 'reserved'))
  }

  private async reserve(c: Chain, prior?: Chain) {
    if (this.reservations.has(normalizePath(c.path))) throw Error(this.t('此工作区已有连续任务或交接操作'))
    if (prior ? (this.store.chains[c.id] !== prior || prior.phase !== 'running') : this.busyPath(c.path))
      throw Error(this.t('此工作区已有连续任务，或原任务已停止'))
    this.store.chains[c.id] = c
    try { await this.saveStore() }
    catch (e) {
      c.phase = 'paused'
      c.stages = c.stages.map((_, i) => String(i + 1))
      c.issue = this.t('保存授权失败')
      throw e
    }
  }

  private async finishChain(c: Chain, issue: string, done = false) {
    issue = fixedMessage(this.settings.language, issue)
    if (this.store.chains[c.id] !== c || c.phase === 'paused') return
    if (c.phase === 'done') {
      if (c.recovery === 'natural') {
        c.recovery = 'blocked'
        await this.saveStore()
      }
      return
    }
    const unconfirmedStage = c.phase === 'reserved'
    c.phase = done ? 'done' : 'paused'
    c.issue = issue
    // Keep only fences and a redacted result once authority has ended.
    c.stages = c.stages.map((_, i) => String(i+1))
    this.addLog(done ? 'success' : 'warning', issue, c.project)
    const source = Object.values(this.store.sessions).find(rec => rec.chainId === c.id &&
      rec.sessionId && threadKey(rec.sessionId) === 'thread:' + c.thread && rec.terminalId === (c.terminal ?? null))
    this.addRecent({ project: c.project, workspaceId: c.workspace, branch: c.branch,
      rounds: source?.rounds ?? 0, contextTokens: source?.contextTokens ?? 0,
      outcome: done ? 'done' : 'blocked', handoffStatus: done ? 'DONE' : 'BLOCKED',
      relayedToTerminalId: null, chainCount: c.count, completedAt: this.now(),
      relayLimit: Math.min(c.max, this.settings.maxRelaysPerChain), ...(c.direct ? {} : { stage: c.index + 1, stageTotal: c.stages.length }),
      ...(unconfirmedStage ? { unconfirmedStage: true } : {}) })
    await this.saveStore()
    const label = c.ordinary ? this.t('普通自动接力') : c.direct ? this.t('后继直接执行') : this.t('Codex 连续任务')
    await this.notify(label + (done ? this.t('完成') : this.t('暂停')) + ' · ' + c.project, issue)
  }

  async stopChain(id: string) {
    await this.ensureLoaded()
    const c = uuid(id) && this.store.chains[id]
    if (!c) throw Error(this.t('连续任务已变化'))
    c.recovery = 'blocked'
    if (c.phase === 'paused' || c.phase === 'done') await this.saveStore()
    await this.finishChain(c, this.t('用户已停止本链，当前操作自然结束'))
    return this.refresh(true)
  }

  private async chainReady(c: Chain, path: string, excluding?: string, terminal?: string) {
    if (this.stopped || this.lastError || !this.settings.enabled || !this.settings.autoRelay || this.reservations.has(c.path) ||
        (taskTarget(this.settings, { model: c.target.model, effort: c.target.effort ?? 'auto' }).effort !== c.target.effort) ||
        this.store.chains[c.id] !== c || c.phase !== 'reserved' || expired(c, this.now()) ||
        c.count > this.settings.maxRelaysPerChain || await isManagedByProjectRelay(path)) return false
    const list = await this.orca.host.call('workspace.list', { includeStatus: true })
    const matches = list.workspaces.filter(w => isLocalWorkspace(w.hostId, w.path) && normalizePath(w.path) === c.path)
    if (list.truncated !== false || matches.length !== 1 || matches[0].id !== c.workspace || matches[0].branch !== c.branch) return false
    const live = await this.orca.host.call('agents.list', { workspaceId: c.workspace })
    if (incompleteList(live) || live.agents.some(a => a.state !== 'done' && (terminal ? a.terminalId !== terminal : a.sessionId !== excluding || !excluding))) return false
    return (await handoffSnapshot(path)).hash === c.before && c.phase === 'reserved' && !this.stopped &&
      this.settings.enabled && this.settings.autoRelay && this.store.chains[c.id] === c
  }

  private async launchChain(c: Chain, path: string, verify: () => Promise<boolean>) {
    const workspaceId = c.workspace
    const surface = this.settings.launchSurface
    try {
      const permitted = async () => await this.chainReady(c, path) && await verify() &&
        surface === this.settings.launchSurface &&
        this.settings.enabled && this.settings.autoRelay && c.phase === 'reserved' && !this.stopped &&
        !expired(c, this.now()) && c.count <= this.settings.maxRelaysPerChain
      if (!await permitted()) throw Error()
      const receipt = await this.desktop.launch({
        workspaceId, path, ...c.target, surface,
        prompt: markedPrompt(c.marker, c.direct ? directPrompt(c, this.settings) : chainPrompt(c, this.settings), this.settings.language), canLaunch: permitted
      })
      if (c.phase !== 'reserved' || !receipt.promptDelivered || receipt.fallback || receipt.surface !== surface) throw Error()
      const { terminalId, instance } = receipt
      if (surface === 'chat' && uuid(receipt.chatId) && !terminalId) c.chat = receipt.chatId
      else if (surface === 'terminal' && terminalId && uuid(instance) && receipt.terminalCreated) {
        const key = 'term:' + terminalId
        if (this.store.sessions[key]) throw Error()
        this.store.sessions[key] = {
          key, workspaceId, workspacePath: path, project: c.project, branch: c.branch, title: 'Codex',
          terminalId, sessionId: null, warned: false, warnedAt: null, manualBrake: false, handoffMtimeBeforeWarn: 0,
          relayed: false, ignored: false, chainCount: c.count, rounds: 0, contextTokens: 0, lastEventAt: c.at,
          stateStartedAt: c.at, lastState: 'working', notifiedAlertKind: null, outcomeHint: null,
          cliLaunch: { marker: c.marker, instance, at: c.at }, chainId: c.id
        }
        c.terminal = terminalId
      } else throw Error()
      this.rememberLaunch(receipt, c.marker, c.at, c.target, workspaceId, path, c.count)
      c.phase = 'running'
      await this.saveStore()
      return receipt
    } catch {
      await this.finishChain(c, this.t('启动条件变化或回执不明，已停止本链，请核对原窗口，勿重复启动'))
      throw Error(this.t('连续启动未确认，请先核对原窗口'))
    }
  }

  private sameChatTask(c: Chain, rec: PersistedSessionState, row: RolloutCacheEntry) {
    const m = row.meter, k = row.cursor.counting
    const runtime = this.assessment(row)
    return !!c.chat && !rec.terminalId && c.workspace === rec.workspaceId && c.path === normalizePath(rec.workspacePath) &&
      c.branch === rec.branch && !!rec.sessionId && c.thread === threadKey(rec.sessionId).slice(7) &&
      c.thread === m.meta?.id && c.file === row.identity &&
      !!m.meta?.cwd && normalizePath(m.meta.cwd) === c.path && !m.meta.subagent && !m.abnormal && !m.compacted &&
      !m.failed && !m.turnFailure && !m.interrupted && !k.readOnlyAudit && !k.grantConflict &&
      m.runtime?.model === c.target.model && m.runtime.effort === c.target.effort && !m.runtime.effortChanged &&
      m.runtime.turnId === k.lastTaskId && !runtime.switched && !runtime.modelMismatch && !runtime.effortMismatch &&
      this.desktop.linkedThread?.(c.chat) === c.thread
  }

  private nextChatBoundary(c: Chain, rec: PersistedSessionState, row: RolloutCacheEntry) {
    const m = row.meter, k = row.cursor.counting
    const previous = k.completedBeforeStart
    if (!c.direct || !c.chat || !previous || !k.lastTaskId || k.lastTaskId === previous ||
        (c.task && previous !== c.task) || m.brakeTurns || k.guardMarker || k.closedGuard ||
        k.grantMarker !== c.priorGrant) return
    const input = Number(k.userTask === k.lastTaskId)
    if (c.parent) {
      if (c.task === previous && c.priorTurns && c.priorRoles !== undefined &&
          m.userTurns === c.priorTurns + 1 && m.userRoles === c.priorRoles + input) return c
      return
    }
    const launch = this.store.chatLaunches[c.marker]
    const expected = this.store.expectations[c.marker]
    const thread = m.meta?.id, prior = m.runtime?.previousSelection
    if (k.completedLaunch !== c.marker || rec.chatLaunchMarker !== c.marker ||
        !thread || launch?.chatId !== c.chat || launch.thread !== thread || launch.fileIdentity !== row.identity ||
        expected?.thread !== thread || expected.identity !== row.identity || (c.thread && c.thread !== thread) ||
        (c.file && c.file !== row.identity) || prior?.model !== c.target.model || prior.effort !== c.target.effort ||
        m.userTurns !== 2 || m.userRoles !== m.instructionRoles + 1 + input) return
    return { ...c, thread, file: row.identity }
  }

  private async bindNextChatTask(c: Chain, rec: PersistedSessionState, row: RolloutCacheEntry, now: number) {
    const m = row.meter, k = row.cursor.counting
    const task = k.lastTaskId
    if (!task || k.userTask !== task) return false
    const boundary = this.nextChatBoundary(c, rec, row)
    if (!boundary?.thread) return false
    const thread = threadKey(boundary.thread)
    const available = () => (c.phase === 'done' ? c.recovery === 'natural' : c.phase === 'running' && !c.recovery) &&
      this.store.chains[c.id] === c && rec.chainId === c.id && this.store.sessions[rec.key] === rec &&
      !this.stopped && this.settings.enabled && this.settings.autoRelay && !expired(c, this.now()) &&
      (c.pendingAt === undefined || (this.now() >= c.pendingAt && this.now() - c.pendingAt < NIGHT.bindingMs)) &&
      // The last window still needs its stop. advanceDirect enforces the
      // launch budget after verifying the fresh handoff.
      rec.chainCount === c.count && c.count <= Math.min(c.max, this.settings.maxRelaysPerChain) &&
      rec.lastState === 'working' && !rec.ignored && this.noStopEvidence(rec) && !c.request && !this.failedChains.has(c) &&
      !rec.outcomeHint && !this.outcomeFor(rec) && !this.hasOtherBrake(rec) && !this.reservations.has(c.path) &&
      !this.store.deliveries[thread] && !this.store.deliveries['final:' + thread] && !this.store.defenses[thread] &&
      (c.phase === 'running' || !this.busyPath(c.path)) && this.sameChatTask(boundary, rec, row)
    if (!available()) return false
    const started = rec.stateStartedAt
    const link = await this.desktop.resolveChat?.(rec.workspacePath, boundary.thread).catch(() => null)
    if (!link || link.chatId !== c.chat || link.threadId !== boundary.thread || link.worktreeId !== c.workspace ||
        !await this.currentBinding(rec, 'working', started, row, undefined, undefined, c).catch(() => false) ||
        !available()) return false

    // No grant is submitted to the source. Pin this input just like a direct
    // source, with a fresh stop marker and only ordinary successor privileges.
    c.phase = 'running'
    c.ordinary = true
    c.stages = ['1', '2']
    c.marker = randomUUID()
    c.at = now
    c.parent = c.thread = boundary.thread
    c.file = row.identity
    c.task = c.priorTask = task
    c.priorTurns = m.userTurns
    c.priorRoles = m.userRoles
    c.priorBrakes = 0
    c.startDone = false
    delete c.pendingAt
    delete c.recovery
    delete c.issue
    return true
  }

  private recoveryNearLimit(row: RolloutCacheEntry) {
    const { warningRounds, warningTokensK } = relayLimits(this.settings)
    return (row.meter.rounds + pendingResponse(row)) * 100 >= 80 * warningRounds ||
      contextPressure(row) >= 800 * warningTokensK
  }

  private recoverySafe(c: Chain, rec: PersistedSessionState, row: RolloutCacheEntry) {
    const m = row.meter, k = row.cursor.counting, cfg = this.settings
    const thread = rec.sessionId && threadKey(rec.sessionId)
    // Older workers persisted only the localized reason. Unknown, user-stop
    // and delivery-uncertain pauses never acquire a recovery path.
    const legacy = c.recovery === undefined && ['当前任务需要人工处理', '输入、任务或线程发生变化，请核对范围']
      .some(reason => c.issue === reason || c.issue === fixedMessage('en', reason))
    if (c.phase !== 'paused' || (c.recovery !== 'review' && !legacy) || !thread ||
        rec.chainId !== c.id || this.store.chains[c.id] !== c || this.store.sessions[rec.key] !== rec ||
        this.stopped || !cfg.enabled || !cfg.autoRelay || rec.lastState !== 'working' || !rec.stateStartedAt ||
        rec.relayed || rec.ignored || rec.warned || rec.warnedAt || rec.manualBrake || rec.brakeError ||
        rec.brakePending || rec.marker || rec.handoffIssue || rec.finishWait || rec.outcomeHint || this.outcomeFor(rec) ||
        this.store.deliveries[thread] || this.store.deliveries['final:' + thread] || this.store.defenses[thread] ||
        this.hasOtherBrake(rec) || this.busyPath(c.path) || this.reservations.has(c.path) ||
        expired(c, this.now()) || Math.max(c.count, rec.chainCount) >= Math.min(c.max, cfg.maxRelaysPerChain) ||
        c.workspace !== rec.workspaceId || c.path !== normalizePath(rec.workspacePath) || c.branch !== rec.branch ||
        !uuid(c.thread) || c.thread !== thread.slice(7) || c.thread !== m.meta?.id || c.file !== row.identity ||
        !m.meta.cwd || normalizePath(m.meta.cwd) !== c.path || c.target.model !== m.runtime?.model ||
        c.target.effort !== 'xhigh' || m.runtime?.effort !== 'xhigh' || m.runtime.nonXhigh ||
        !k.usageSeen || !m.rounds || !m.context || this.recoveryNearLimit(row) ||
        !this.directEvidence(row, cfg, c.parent && !c.direct ? c.marker : c.priorGrant)) return false
    const assessment = this.assessment(row)
    if (assessment.modelMismatch || assessment.effortMismatch || k.guardMarker || k.closedGuard ||
        (c.task ?? (c.startDone ? k.grantTask : c.priorTask)) !== k.lastTaskId) return false
    if (c.parent && !c.direct && (!uuid(c.request) || k.grantTask !== k.lastTaskId ||
        k.grantTurn !== (c.priorTurns ?? 0) + 1 || k.previousGrant !== c.priorGrant)) return false
    if (!c.parent && (k.launchId !== c.marker || k.launchTask !== k.lastTaskId)) return false
    if (k.launchId) {
      const expected = this.store.expectations[k.launchId]
      if (!expected || expected.thread !== c.thread || expected.identity !== row.identity ||
          (rec.terminalId ? rec.cliLaunch?.marker : rec.chatLaunchMarker) !== k.launchId) return false
    }
    return rec.terminalId ? rec.terminalId === c.terminal && !c.chat && uuid(c.instance ?? rec.cliLaunch?.instance) :
      !c.terminal && uuid(c.chat) && !!this.desktop.resolveChat && this.desktop.linkedThread?.(c.chat) === c.thread
  }

  private reviewStamp(c: Chain, rec: PersistedSessionState, row: RolloutCacheEntry) {
    const { meter: m, cursor: { counting: k } } = row
    return JSON.stringify([c.id, c.marker, rec.stateStartedAt, row.identity, k.lastTaskId,
      m.userTurns, m.userRoles, k.taskAt, k.inputAt, k.grantMarker, k.launchId, m.runtime?.turnId])
  }

  private reviewMatches(review: LockReview, c: Chain, rec: PersistedSessionState, row: RolloutCacheEntry) {
    const age = this.now() - review.at
    return age >= 0 && age < (review.confirmed ? 600_000 : 120_000) &&
      review.stamp === this.reviewStamp(c, rec, row)
  }

  private confirmedReview(ref: WindowRef, c: Chain, rec: PersistedSessionState, row: RolloutCacheEntry) {
    const review = this.lockReviews.get(ref.key)
    return !!review?.confirmed && review.ticket === ref.reauthorization && c.phase === 'paused' &&
      c.recovery !== 'blocked' && this.store.chains[c.id] === c && !expired(c, this.now()) &&
      this.reviewMatches(review, c, rec, row)
  }

  private async verifyLock(ref: WindowRef, id: string) {
    if (this.inFlightCycle) await this.inFlightCycle
    const c = this.store.chains[id], rec = this.store.sessions[ref.key], row = this.authorizable.get(ref.key)
    const valid = () => {
      const card = this.findCard(ref)
      return !this.lastError && card?.agentState === 'working' && !card.detached && card.health === 'normal' &&
        (ref.reauthorization ? card.reauthorization === ref.reauthorization : card.canReviewLock && card.chain?.id === id) &&
        c && rec && row && this.authorizable.get(ref.key) === row && this.recoverySafe(c, rec, row)
    }
    const denied = () => Error(this.t('无法安全解锁，请刷新并核对原窗口。'))
    if (!valid() || !row) throw denied()
    if (rec.terminalId) {
      if (await this.desktop.terminalInstance?.(rec.terminalId, rec.workspacePath) !== (c.instance ?? rec.cliLaunch?.instance))
        throw denied()
    } else {
      const link = await this.desktop.resolveChat?.(rec.workspacePath, c.thread!)
      if (!link || link.chatId !== c.chat || link.threadId !== c.thread) throw denied()
    }
    if (!await this.index.confirmForAction(row) ||
        !await this.currentBinding(rec, 'working', ref.stateStartedAt, row, undefined, undefined, c).catch(() => false) ||
        !valid()) throw denied()
    return { c, rec, row }
  }

  async reviewLock(ref: WindowRef, id: string) {
    if (ref.reauthorization) throw Error(this.t('窗口不再可授权，请刷新'))
    const { c, rec, row } = await this.verifyLock(ref, id)
    const ticket = randomUUID()
    this.lockReviews.set(ref.key, { ticket, stamp: this.reviewStamp(c, rec, row), at: this.now(), confirmed: false })
    return { ticket }
  }

  async unlock(ref: WindowRef, id: string, ticket: string) {
    const review = this.lockReviews.get(ref.key)
    const denied = () => Error(this.t('核对已失效，请重新核对原窗口。'))
    if (!review || review.confirmed || review.ticket !== ticket || ref.reauthorization) throw denied()
    const { c, rec, row } = await this.verifyLock(ref, id)
    if (this.lockReviews.get(ref.key) !== review || review.confirmed || !this.reviewMatches(review, c, rec, row)) throw denied()
    review.confirmed = true
    review.at = this.now()
    const snap = await this.refresh(true)
    if (snap.lastError || !snap.active.some(s => s.key === ref.key && s.reauthorization === ticket)) {
      if (this.lockReviews.get(ref.key) === review) this.lockReviews.delete(ref.key)
      throw denied()
    }
    return snap
  }

  private async replacement(ref: WindowRef, rec: PersistedSessionState) {
    if (rec.chainId && ref.reauthorization) {
      const { c, row } = await this.verifyLock(ref, rec.chainId)
      if (this.confirmedReview(ref, c, rec, row)) return c
    }
    throw Error(this.t('核对已失效，请重新核对原窗口。'))
  }

  private directEvidence(row: RolloutCacheEntry, settings: GuardSettings, priorGrant?: string) {
    const m = row.meter, k = row.cursor.counting
    const runtime = assessRow(row, settings.strictModelAliases, this.store.expectations)
    const pressure = contextPressure(row)
    const limits = protection(runtime.rule, m.rounds, pressure, pendingResponse(row))
    return completeRollout(row) && !m.meta?.subagent && !k.readOnlyAudit && !k.grantConflict && k.grantMarker === priorGrant && !!k.lastTaskId &&
      !m.ended && !k.closed && !m.abnormal && !m.compacted && !m.interrupted && !m.turnFailure && !m.failed && !m.brakeTurns &&
      !!m.runtime?.model && !runtime.redline && !runtime.switched && !m.runtime.effortChanged &&
      !!m.runtime.effort && relayTarget(settings, m.runtime).effort === m.runtime.effort &&
      !limits.hard && !limits.high && !reachedWarning(m.rounds, pressure, relayLimits(settings))
  }

  // The ticket pins the task and input. Only this form may outlive activity
  // timestamps. All action and navigation references stay timestamp-strict.
  private directCard(ref: WindowRef, ticket: string) {
    const card = this.activeSessions.find(s => s.key === ref.key)
    if (!card?.directTicket || card.directTicket !== ticket || card.agentState !== 'working') return
    return this.findCard({ ...ref, lastEventAt: card.lastEventAt })
  }

  private async verifyDirectLog(c: Chain, row: RolloutCacheEntry) {
    const fresh = await readForDirectGrant(row)
    if (!fresh || !this.directEvidence(fresh, this.settings, c.priorGrant) ||
        (c.replaces && this.recoveryNearLimit(fresh)) || !boundInput(c, fresh.cursor, false)) return false
    const { meta, runtime } = fresh.meter
    const prior = row.cursor.counting, current = fresh.cursor.counting
    return fresh.identity === c.file && meta?.id === c.thread && !!meta?.cwd && normalizePath(meta.cwd) === c.path &&
      meta.source === row.meter.meta?.source && meta.sessionId === row.meter.meta?.sessionId &&
      meta.timestamp === row.meter.meta?.timestamp && current.launchId === prior.launchId &&
      current.taskAt === prior.taskAt && current.completedAt === prior.completedAt &&
      current.unauthorizedInput === prior.unauthorizedInput && runtime?.turnId === row.meter.runtime?.turnId &&
      runtime?.model === c.target.model && runtime.effort === c.target.effort
  }

  async authorizeDirect(ref: WindowRef, ticket: string, scope: string, acceptance: string) {
    await this.ensureLoaded()
    // Polling rebuilds the per-cycle maps before publishing its cards.
    if (this.inFlightCycle) await this.inFlightCycle
    const card = this.directCard(ref, ticket)
    const rec = this.store.sessions[ref.key]
    const row = this.authorizable.get(ref.key)
    const invalid = () => Error(this.t('窗口不再可授权，请刷新'))
    if (!card?.sessionId || !rec || !row || this.lastError || this.stopped ||
        rec.relayed || rec.warned || rec.brakePending ||
        rec.brakeError || this.hasOtherBrake(rec) || (!ref.reauthorization && this.targets.get(ref.key) !== row) ||
        this.store.deliveries[threadKey(card.sessionId)] || !row.cursor.counting.lastTaskId) throw invalid()
    const hint = directHint(scope, acceptance)
    if (hint) throw Error(this.t(hint))
    const old = rec.chainId || ref.reauthorization ? await this.replacement(windowRef(card), rec) : undefined
    const target = relayTarget(this.settings, row.meter.runtime)
    const id = threadKey(card.sessionId).slice(7)
    if (!uuid(id) || !target.effort || row.meter.runtime?.model !== target.model ||
        row.meter.runtime.effort !== target.effort) throw invalid()
    const c = newChain(card.workspaceId, card.workspacePath, card.branch, card.project, target,
      scope + '\n' + acceptance, this.settings, this.now(), (await handoffSnapshot(card.workspacePath)).hash)
    c.direct = true
    if (old) {
      c.replaces = old.id
      c.priorGrant = row.cursor.counting.grantMarker
    }
    c.count = rec.chainCount
    c.parent = c.thread = id
    c.file = row.identity
    c.task = c.priorTask = row.cursor.counting.lastTaskId
    c.priorTurns = row.meter.userTurns
    c.priorBrakes = row.meter.brakeTurns
    c.priorRoles = row.meter.userRoles
    c.startDone = false
    if (card.terminalId) {
      const instance = await this.desktop.terminalInstance?.(card.terminalId, card.workspacePath)
      if (!uuid(instance)) throw invalid()
      c.terminal = card.terminalId
      c.instance = instance
    } else {
      const link = await this.desktop.resolveChat?.(card.workspacePath, id)
      if (!link || link.threadId !== id || !uuid(link.chatId)) throw invalid()
      c.chat = link.chatId
    }
    const current = () => this.currentBinding(rec, 'working', ref.stateStartedAt, row, undefined, c).catch(() => false)
    const available = () => this.store.sessions[ref.key] === rec && !this.stopped && !this.lastError &&
      rec.terminalId === card.terminalId && rec.workspaceId === c.workspace && normalizePath(rec.workspacePath) === c.path && rec.branch === c.branch &&
      rec.sessionId === card.sessionId && rec.stateStartedAt === ref.stateStartedAt && rec.lastState === 'working' &&
      !rec.ignored && !rec.relayed && !rec.warned && !rec.brakePending && !rec.brakeError && !this.hasOtherBrake(rec) &&
      !this.reservations.has(c.path) && !this.store.deliveries[threadKey(id)] && !this.outcomeFor(rec) &&
      this.settings.enabled && this.settings.autoRelay && c.max === this.settings.maxRelaysPerChain &&
      c.count === rec.chainCount && c.count < c.max && !expired(c, this.now()) &&
      (!old || (this.confirmedReview(ref, old, rec, row) && old.chat === c.chat && old.terminal === c.terminal &&
        (!c.terminal || (old.instance ?? rec.cliLaunch?.instance) === c.instance) && old.file === c.file &&
        old.thread === id && old.target.model === target.model && target.effort === 'xhigh')) &&
      (!c.chat || this.desktop.linkedThread?.(c.chat) === id)
    // Do not claim the window or suppress its brake while checking a stale form.
    // Recheck everything after the durable reservation, including any later append.
    if (!validChain(c.id, c) || !boundInput(c, row.cursor, false) || !await current() ||
        !available() || rec.chainId !== old?.id || this.busyPath(c.path) || !this.directCard(ref, ticket) ||
        (old && !this.recoverySafe(old, rec, row))) throw invalid()
    rec.chainId = c.id
    await this.reserve(c)
    try {
      if (!await this.chainReady(c, card.workspacePath, card.sessionId, c.terminal) ||
          (c.terminal && await this.desktop.terminalInstance?.(c.terminal, card.workspacePath) !== c.instance) ||
          !await current() || !available() || rec.chainId !== c.id ||
          this.store.chains[c.id] !== c || c.phase !== 'reserved') throw invalid()
      c.phase = 'running'
      await this.saveStore()
    } catch {
      // No command or launch is issued by this grant. Release only our own
      // uncommitted reservation. Never undo an explicit stop or an uncertain write.
      if (this.store.chains[c.id] === c && c.phase === 'reserved' && rec.chainId === c.id) {
        if (old) rec.chainId = old.id
        else delete rec.chainId
        delete this.store.chains[c.id]
        await this.saveStore()
      } else {
        await this.finishChain(c, this.t('窗口不再可授权，请刷新'))
      }
      throw invalid()
    }
    return this.refresh(true)
  }

  async authorize(ref: WindowRef, plan: string) {
    await this.ensureLoaded()
    const card = this.findCard(ref)
    const rec = this.store.sessions[ref.key]
    const row = this.authorizable.get(ref.key)
    if (!card?.canAuthorize || !rec || !row || !card.sessionId || !this.desktop.resolveChat ||
        (ref.agentState !== 'working' && ref.agentState !== 'done')) throw Error(this.t('窗口不再可授权，请刷新'))
    const old = rec.chainId || ref.reauthorization ? await this.replacement(ref, rec) : undefined
    const state = ref.agentState
    const done = state === 'done'
    const id = threadKey(card.sessionId).slice(7)
    const m = row.meter
    const target = relayTarget(this.settings, m.runtime)
    if (m.runtime?.model !== target.model || m.runtime?.effort !== target.effort || !uuid(id) ||
        rec.warned || rec.brakePending || rec.brakeError || rec.chainId !== old?.id || rec.relayed || this.hasOtherBrake(rec) ||
        this.store.deliveries[threadKey(id)]) throw Error(this.t('无法锁定当前模型、档位或交接状态'))
    const link = await this.desktop.resolveChat(card.workspacePath, id, done)
    if (!link || link.threadId !== id || !uuid(link.chatId)) throw Error(this.t('无法唯一核实原生 Chat'))
    const c = newChain(card.workspaceId, card.workspacePath, card.branch, card.project, target, plan,
      this.settings, this.now(), (await handoffSnapshot(card.workspacePath)).hash)
    if (!row.cursor.counting.lastTaskId) throw Error(this.t('缺少原窗口任务标识'))
    c.parent = c.thread = id
    c.startDone = done
    c.priorTask = row.cursor.counting.lastTaskId
    c.priorTurns = m.userTurns
    c.priorBrakes = m.brakeTurns
    c.file = row.identity
    c.chat = link.chatId
    if (old) {
      if (old.chat !== link.chatId || !this.confirmedReview(ref, old, rec, row) || !this.recoverySafe(old, rec, row) || done ||
          old.target.model !== target.model || target.effort !== 'xhigh') throw Error(this.t('窗口不再可授权，请刷新'))
      c.replaces = old.id
      c.priorGrant = row.cursor.counting.grantMarker
      c.count = rec.chainCount
    }
    if (rec.chainId !== old?.id || this.reservations.has(c.path) || this.busyPath(card.workspacePath)) throw Error(this.t('已有连续任务'))
    rec.chainId = c.id
    await this.reserve(c)
    try {
      const current = async () => await this.chainReady(c, card.workspacePath, card.sessionId!) &&
        await this.index.confirmForAction(row) && await this.currentBinding(rec, state, ref.stateStartedAt, row, undefined, undefined, old) &&
        !rec.warned && !rec.brakePending && !rec.brakeError && c.phase === 'reserved' &&
        (!old || (this.confirmedReview(ref, old, rec, row) && !this.recoveryNearLimit(row) &&
          this.desktop.linkedThread?.(link.chatId) === id && !this.lastError && rec.chainId === c.id)) &&
        this.settings.enabled && this.settings.autoRelay
      if (!await current()) throw Error()
      const prompt = chainPrompt(c, this.settings, true)
      const response = done ? await this.desktop.submitPlan?.(card.workspacePath, link, prompt, current) :
        await this.desktop.steer?.(link, prompt).then(v => v.attempted ? v.requestId : null)
      if (!uuid(response) || c.phase !== 'reserved') throw Error()
      c.request = response
      c.phase = 'running'
      await this.saveStore()
    } catch {
      await this.finishChain(c, this.t('原窗口授权投递未确认，请核对，勿重复提交'))
      throw Error(this.t('授权未确认，已停止自动接力'))
    }
    return this.refresh(true)
  }

  private noStopEvidence(rec: PersistedSessionState) {
    return !rec.warned && rec.warnedAt === null && !rec.manualBrake && !rec.relayed && !rec.brakePending &&
      !rec.brakeError && !rec.marker && !rec.chatId && !rec.requestId && !rec.handoffIssue && !rec.finishWait &&
      !rec.hostWaitNotified && !rec.stopFailed
  }

  private verifiedNaturalEnd(c: Chain, rec: PersistedSessionState, row: RolloutCacheEntry) {
    const m = row.meter, k = row.cursor.counting
    if (!this.noStopEvidence(rec) || c.request || this.failedChains.has(c) || !m.ended || !k.closed || !k.lastTaskId ||
        k.completedTask !== k.lastTaskId || !k.taskAt || !k.completedAt || k.completedAt < k.taskAt ||
        k.awaitingSnapshot || m.unmatchedTools || m.abnormal || m.compacted || m.failed || m.interrupted ||
        m.turnFailure || m.brakeTurns || k.guardMarker || k.closedGuard || k.readOnlyAudit) return false
    if (c.terminal) return c.terminal === rec.terminalId && !c.chat
    try {
      return !!c.chat && !rec.terminalId && this.desktop.linkedThread?.(c.chat, true) === m.meta?.id
    } catch { return false }
  }

  private async observeChain(c: Chain, rec: PersistedSessionState, row: RolloutCacheEntry | null, now: number) {
    if (c.phase !== 'running' || rec.relayed) return
    const stop = (message: string, reviewable = false) => {
      if (c.recovery !== 'blocked') c.recovery = reviewable && rec.lastState !== 'done' ? 'review' : 'blocked'
      return this.finishChain(c, message)
    }
    if (c.workspace !== rec.workspaceId || c.path !== normalizePath(rec.workspacePath) || c.branch !== rec.branch ||
        rec.ignored || rec.brakeError || !this.settings.enabled || !this.settings.autoRelay || expired(c, now))
      return stop(this.t('连续授权已失效或达到 12 小时时限'))
    if (rec.lastState === 'blocked' || rec.lastState === 'waiting') return stop(this.t('当前任务需要人工处理'), true)
    if (this.failedChains.has(c) || (rec.outcomeHint && rec.outcomeHint !== 'success'))
      return stop(this.t('宿主报告异常或未确认结束'))
    const m = row?.cursor
    const k = m?.counting
    const done = rec.lastState === 'done'
    const overdue = () => c.pendingAt !== undefined &&
      (this.now() < c.pendingAt || this.now() - c.pendingAt >= NIGHT.bindingMs)
    if (done && overdue()) return stop(this.t('无法核实完成状态、绑定或工具返回'), !done)
    const late = () => {
      c.pendingAt ??= c.task ? now : c.at
      if (c.pendingAt && now - c.pendingAt >= NIGHT.bindingMs) return stop(this.t('无法核实完成状态、绑定或工具返回'), !done)
    }
    if (!row || !m || !k || !rec.sessionId || !m.meta?.id) return late()
    const check = this.assessment(row)
    if (protection(check.rule, m.rounds, contextPressure(row), pendingResponse(row)).hard)
      return stop(this.t('已到守护硬上限，禁止继续自动投递'))
    if (m.abnormal || m.compacted || m.turnFailure || m.interrupted || m.failed || check.redline)
      return stop(this.t('模型、档位或历史完整性异常'))
    if (rec.brakePending) return late()
    const thread = m.meta.id
    if (c.parent ? !c.direct && k.grantMarker !== c.marker : k.launchId !== c.marker ||
        this.store.expectations[c.marker]?.thread !== thread || this.store.expectations[c.marker]?.identity !== row.identity)
      return late()
    if (!k.lastTaskId || !m.runtime?.model || (rec.warned && !k.guardMarker && !k.closedGuard)) return late()
    // The host can skip 'done' between polls. Allow the input or the live
    // binding to catch up without accepting extra input or sending anything.
    if (!rec.warned && !done && this.nextChatBoundary(c, rec, row)) return late()
    if (!boundInput(c, m, rec.warned) || (c.thread && c.thread !== thread) || (c.file && c.file !== row.identity))
      return stop(this.t('输入、任务或线程发生变化，请核对范围'), true)
    c.thread = thread
    c.file = row.identity
    c.task ??= k.lastTaskId
    if (check.switched || check.modelMismatch || check.effortMismatch || m.runtime.effortChanged || m.runtime.model !== c.target.model ||
        (c.target.effort && m.runtime.effort && c.target.effort !== m.runtime.effort))
      return stop(this.t('模型、档位或历史完整性异常'))
    if (!c.target.effort && m.runtime.effort) {
      const effort = launchEffort(m.runtime.effort)
      if (!effort) return stop(this.t('当前推理档位无法继承'))
      c.target = { ...c.target, effort }
    }
    if (c.direct && (c.count > this.settings.maxRelaysPerChain || m.runtime.effort !== c.target.effort ||
        (c.parent && c.terminal && await this.desktop.terminalInstance?.(c.terminal, rec.workspacePath) !== c.instance)))
      return stop(this.t('输入、任务或线程发生变化，请核对范围'), true)
    if (!done) { delete c.pendingAt; return }
    if (c.direct && !rec.warned) {
      if (c.recovery === 'blocked' || m.failed || m.interrupted || m.turnFailure || rec.requestId ||
          m.brakeTurns || k.guardMarker || k.closedGuard || k.readOnlyAudit)
        return stop(this.t('无法核实完成状态、绑定或工具返回'))
      if (m.ended && k.completedTask && k.completedTask !== k.lastTaskId)
        return stop(this.t('输入、任务或线程发生变化，请核对范围'))
      if (!this.verifiedNaturalEnd(c, rec, row)) return late()
      // Retain only the exact boundary. finishChain redacts scope and acceptance.
      c.priorTurns = m.userTurns
      c.priorRoles = m.userRoles
      delete c.pendingAt
      // Only Chat supports automatic rebinding. CLI completion is history only.
      if (c.chat) c.recovery = 'natural'
      return this.finishChain(c, this.t(naturalEnd), true)
    }
    if (!m.ended || !k.closed || k.completedTask !== k.lastTaskId || k.awaitingSnapshot || m.unmatchedTools ||
        (c.target.effort && m.runtime.effort !== c.target.effort) || (rec.warned && k.closedGuard !== rec.marker))
      return late()
    if (c.chat && this.desktop.linkedThread?.(c.chat, true) !== thread) return late()
    for (const request of new Set([c.request, rec.requestId])) {
      if (c.chat && request) {
        const result = await this.desktop.completed?.(c.chat, request).catch(() => false)
        if (result === 'pending') return late()
        if (result !== true) return stop(this.t('当前 Chat 的完成回执不匹配或未成功'))
      }
    }
    const reason = checkWork(m, check.rule !== 'general')
    if (reason || (rec.warned && !(check.rule === 'general' ? rec.generalRelay : rec.canRelay)))
      return stop(reason ?? this.t('刹车前工作量不足'))
    const snap = await handoffSnapshot(rec.workspacePath)
    if (!snap.hash || snap.hash === c.before || (c.direct && snap.time <= rec.handoffMtimeBeforeWarn)) return late()
    const verify = async () => await this.index.confirmForAction(row) &&
      await this.currentBinding(rec, 'done', rec.stateStartedAt, row, snap.time) &&
      (await handoffSnapshot(rec.workspacePath)).hash === snap.hash && !rec.brakeError && !rec.brakePending && !this.failedChains.has(c) &&
      (!c.chat || this.desktop.linkedThread?.(c.chat, true) === thread) &&
      (!c.direct || ((!c.terminal || !c.instance ||
        await this.desktop.terminalInstance?.(c.terminal, rec.workspacePath) === c.instance) &&
        !rec.ignored && rec.chainId === c.id && rec.marker === c.marker))
    if (!await verify() || c.phase !== 'running') return late()
    if (overdue()) return stop(this.t('无法核实完成状态、绑定或工具返回'), !done)
    if (expired(c, this.now())) return stop(this.t('连续授权已过期'))
    const decision = c.direct ? advanceDirect(c, snap, now, this.settings.maxRelaysPerChain)
      : advance(c, snap, now, this.settings.maxRelaysPerChain, k.work)
    rec.relayed = true
    if ('stop' in decision) return this.finishChain(c, decision.stop, decision.done)
    const next = decision.next
    this.advancingSources.set(rec, c)
    try {
      await this.reserve(next, c)
      await this.launchChain(next, rec.workspacePath, async () =>
        await verify() && !this.failedChains.has(c) && !overdue() && !expired(c, this.now()))
    } finally {
      this.advancingSources.delete(rec)
    }
    this.addRecent({ project: c.project, workspaceId: c.workspace, branch: c.branch,
      rounds: m.rounds, contextTokens: m.context, outcome: 'relayed', handoffStatus: next.index > c.index ? 'DONE' : 'CONTINUE',
      relayedToTerminalId: next.terminal ?? null, chainCount: next.count, completedAt: now,
      relayLimit: Math.min(next.max, this.settings.maxRelaysPerChain), ...(next.direct ? {} : { stage: next.index + 1, stageTotal: next.stages.length }),
      surface: next.chat ? 'chat' : 'terminal' })
    await this.saveStore()
  }

  private assessment(row: RolloutCacheEntry) {
    return assessRow(row, this.settings.strictModelAliases, this.store.expectations)
  }

  private rememberLaunch(receipt: LaunchReceipt, marker: string, at: number,
    target: LaunchTarget,
    workspaceId: string, path: string, chainCount: number, directStart = false) {
    if (!receipt.promptDelivered) return
    const chat = receipt.surface === 'chat' && uuid(receipt.chatId)
    if (!chat && !(receipt.terminalCreated && receipt.terminalId && uuid(receipt.instance))) return
    this.store.expectations[marker] = { ...target, ...(directStart ? { directStart: true } : {}) }
    if (!chat || !receipt.chatId) return
    this.store.chatLaunches[marker] = { chatId: receipt.chatId, workspaceId, path, at, chainCount }
  }

  // Called only after the complete, unique host + rollout match. This is
  // evidence of delivery, never authority to steer or inherit a chain.
  private reviewChatRelay(rec: PersistedSessionState, row: RolloutCacheEntry, marker: string): boolean {
    const matches = this.store.recent.filter(r => r.pendingChat?.marker === marker)
    const record = matches[0]
    const proof = record?.pendingChat
    if (matches.length !== 1 || !proof || !uuid(marker) || !uuid(proof.chatId) ||
        record.workspaceId !== rec.workspaceId || record.surface !== 'chat' || record.fallback ||
        record.outcome !== 'needs_review' || record.handoffStatus !== 'CONTINUE' || record.relayedToTerminalId) return false
    const thread = chatStartThread(rec, row, proof.path, proof.at)
    if (!thread) return false
    try {
      if (this.desktop.linkedThread?.(proof.chatId, rec.lastState === 'done') !== thread) return false
    } catch { return false }
    record.outcome = 'relayed'
    delete record.pendingChat
    this.addLog('success', this.t('已通过原生 Chat 启动标记和线程核对接力投递'), record.project)
    return true
  }

  // The journal receipt can arrive well before the first provider event.
  // Never use a pane delta or a timestamp to guess which Chat got the task.
  private bindChatLaunch(rec: PersistedSessionState, row: RolloutCacheEntry): boolean {
    const marker = row.cursor.counting.launchId
    if (!marker || (rec.chatLaunchMarker && rec.chatLaunchMarker !== marker)) return false
    const p = this.store.chatLaunches[marker]
    if (!p || p.workspaceId !== rec.workspaceId) return false
    const thread = chatStartThread(rec, row, p.path, p.at)
    if (!thread) return false
    if (p.thread) {
      if (p.thread !== thread || p.fileIdentity !== row.identity) return false
    } else {
      try {
        if (this.desktop.linkedThread?.(p.chatId, rec.lastState === 'done') !== thread) return false
      } catch { return false }
      p.thread = thread
      p.fileIdentity = row.identity
    }
    rec.chatLaunchMarker = marker
    rec.chainCount = p.chainCount
    return true
  }

  // On this Orca version terminal.sendText rejects panes outside the
  // focused workspace. Avoid consuming a delivery reservation for that case.
  private async focusedTerminals() {
    const ctx = this.orca.host.has('workspace.readContext')
      ? await this.orca.host.call('workspace.readContext', {}).catch(() => null) : null
    return new Set(ctx?.terminals?.map(t => t.id) ?? [])
  }

  private async canTypeHere(terminal: string) {
    const ctx = await this.focusedTerminals()
    return ctx.has(terminal)
  }

  private hasOtherBrake(rec: PersistedSessionState): boolean {
    return Object.values(this.store.sessions).some((other) =>
      other.key !== rec.key && !other.relayed && !other.ignored &&
      (other.warned || other.brakePending || other.brakeError) &&
      normalizePath(other.workspacePath) === normalizePath(rec.workspacePath))
  }

  // Recheck across all local workspaces. A second pane can attach to the
  // thread while Chat resolution, storage or a completion receipt is pending.
  private async currentBinding(
    rec: PersistedSessionState, state: 'working' | 'done', started: number,
    target: RolloutCacheEntry, handoffTime?: number, directGrant?: Chain, recovery?: Chain
  ): Promise<boolean> {
    const id = rec.sessionId
    if (this.stopped || !id || !started || target.meter.meta?.id !== threadKey(id).slice(7)) return false
    if (rec.chatLaunchMarker && (!this.bindChatLaunch(rec, target) ||
        (rec.chatId && this.store.chatLaunches[rec.chatLaunchMarker].chatId !== rec.chatId))) return false
    const viaLaunch = !!rec.viaLaunch
    if (viaLaunch) {
      const proof = rec.cliLaunch
      if (!proof || !rec.terminalId || proof.thread !== id ||
          proof.fileIdentity !== target.identity) return false
      const index = new RolloutIndex()
      const files = await index.scan(this.getCodexHome(), this.daysBack, this.now(), new Set([id]))
      if (files.filter((f) => f.name.endsWith('-' + id + '.jsonl')).length !== 1) return false
      const rows = await index.cliRows(files, new Set([normalizePath(rec.workspacePath)]))
      if (provenCli(rows, proof, { state, stateStartedAt: started })?.file !== target.file ||
          await this.desktop.terminalInstance?.(rec.terminalId, rec.workspacePath) !== proof.instance) return false
    }
    const proof = rec.cliBinding
    if (proof) {
      if (!rec.terminalId || proof.thread !== id || proof.fileIdentity !== target.identity) return false
      const index = new RolloutIndex()
      const files = await index.scan(this.getCodexHome(), this.daysBack, this.now(), new Set([id]))
      if (files.filter(f => f.name.endsWith('-' + id + '.jsonl')).length !== 1) return false
      const rows = await index.cliRows(files, new Set([normalizePath(rec.workspacePath)]))
      if (boundCli(rows, id, { state, stateStartedAt: started }, proof)?.file !== target.file ||
          await this.desktop.terminalInstance?.(rec.terminalId, rec.workspacePath) !== proof.instance) return false
    }
    // List all workspaces last, after the slower CLI and filesystem checks.
    const list = await this.orca.host.call('workspace.list', { includeStatus: true })
    if (list.truncated !== false) return false
    const local = list.workspaces.filter((ws) => isLocalWorkspace(ws.hostId, ws.path))
    const groups = await Promise.all(local.map(async (ws) => {
      // Both the thread and the current terminal must be unique.
      const response = await this.orca.host.call('agents.list', { workspaceId: ws.id })
      if (incompleteList(response)) throw Error()
      const agents = response.agents
      const exclusive = directGrant ?? recovery
      if (exclusive && normalizePath(ws.path) === exclusive.path &&
          (ws.id !== exclusive.workspace || ws.branch !== exclusive.branch ||
            agents.some(a => a.state !== 'done' && (rec.terminalId ? a.terminalId !== rec.terminalId : a.sessionId !== id))))
        throw Error()
      if (handoffTime !== undefined && normalizePath(ws.path) === normalizePath(rec.workspacePath) &&
          agents.some(a => a.state !== 'done')) throw Error(this.t('工作区仍有其他任务'))
      return agents.filter((a) => (a.sessionId && threadKey(a.sessionId) === threadKey(id)) ||
        ((viaLaunch || proof) && !a.sessionId && a.terminalId && isCodexAgent(a.agent) &&
          normalizePath(ws.path) === normalizePath(rec.workspacePath) && a.state !== 'done' &&
          (viaLaunch || this.cliEvents.get('term:' + a.terminalId)?.thread === id ||
            this.store.sessions['term:' + a.terminalId]?.cliBinding?.thread === id ||
            (proof?.source === 'manual' && Math.abs(a.stateStartedAt - proof.started) <= 30_000))) ||
        (rec.terminalId && a.terminalId === rec.terminalId)).map((agent) => ({ ws, agent }))
    }))
    const matches = groups.flat()
    if (matches.length !== 1) return false
    const { ws, agent } = matches[0]
    if (ws.id !== rec.workspaceId || normalizePath(ws.path) !== normalizePath(rec.workspacePath) ||
        ws.branch !== rec.branch || !isCodexAgent(agent.agent) || agent.terminalId !== rec.terminalId ||
        agent.state !== state || agent.stateStartedAt !== started) return false
    if (viaLaunch !== !!rec.viaLaunch || proof !== rec.cliBinding ||
        (viaLaunch || proof ? !!agent.sessionId : agent.sessionId !== id)) return false
    const event = this.cliEvents.get(rec.key)
    if (proof && event && (event.thread !== id || event.workspace !== ws.id || event.started !== proof.started)) return false
    if (state === 'working' && rec.terminalId && !await this.canTypeHere(rec.terminalId)) return false
    if (handoffTime !== undefined && await getHandoffMtime(rec.workspacePath) !== handoffTime) return false
    if (await isManagedByProjectRelay(rec.workspacePath)) return false
    if (recovery && rec.terminalId &&
        await this.desktop.terminalInstance?.(rec.terminalId, rec.workspacePath) !== (recovery.instance ?? rec.cliLaunch?.instance)) return false
    if (directGrant ? !await this.verifyDirectLog(directGrant, target) : !await unchanged(target)) return false
    const hint = this.outcomeFor(rec)
    return !this.stopped && this.store.sessions[rec.key] === rec && !rec.ignored &&
      !this.hasOtherBrake(rec) && rec.sessionId === id && rec.stateStartedAt === started &&
      rec.lastState === state && (!hint || (state === 'done' && hint === 'success'))
  }

  private async triggerBrake(
    rec: PersistedSessionState,
    reason: 'auto' | 'manual' | 'final',
    nowMs: number,
    target: RolloutCacheEntry
  ): Promise<{ ok: boolean; message: string }> {
    const deny = (message: string) => ({ ok: false, message })
    const path = normalizePath(rec.workspacePath)
    const id = rec.sessionId
    if (!id) return deny(this.t('缺少会话标识'))
    const thread = threadKey(id)
    const final = reason === 'final'
    const fence = final ? 'final:' + thread : thread
    const defense = this.store.defenses[thread]
    const context = contextPressure(target)
    const eligibleNow = () => {
      const limits = protection(this.assessment(target).rule, target.meter.rounds, context, pendingResponse(target))
      return !limits.hard && !(limits.guarded && target.meter.compacted) && (!final || limits.canDefend)
    }
    const allowed = final
      ? this.store.deliveries[thread] && resumedAfterBrake(defense, target) &&
        !target.meter.abnormal
      : !rec.warned && !rec.relayed && this.targets.get(rec.key) === target
    if (this.stopped || !allowed || !eligibleNow() || rec.ignored ||
        rec.lastState !== 'working' || rec.brakePending || rec.brakeError ||
        this.hasOtherBrake(rec) || this.store.deliveries[fence] || this.reservations.has(path) ||
        target.meter.meta?.id !== thread.slice(7)) {
      return deny(this.t('会话已变化、已达上限或存在交接记录，已停止投递'))
    }
    this.reservations.add(path)
    const started = rec.stateStartedAt
    const terminal = rec.terminalId
    try {
      let link: ChatLink | null = null
      if (!terminal) {
        link = await this.desktop.resolveChat?.(rec.workspacePath, threadKey(id).slice(7)).catch(() => null) ?? null
        // If the host returns a known launch address but its original first
        // input is missing, never treat that thread as an ordinary Chat.
        const knownChat = link && Object.values(this.store.chatLaunches).some(p =>
          p.chatId === link!.chatId && (!p.thread || p.thread === link!.threadId))
        if (!link || !this.desktop.steer || link.threadId !== threadKey(id).slice(7) ||
            (knownChat && !rec.chatLaunchMarker) ||
            (rec.chatLaunchMarker && this.store.chatLaunches[rec.chatLaunchMarker]?.chatId !== link.chatId)) {
          return deny(this.t('无法确认唯一的本机 Chat 绑定，仅监控'))
        }
      }
      if (!final) rec.handoffMtimeBeforeWarn = await getHandoffMtime(rec.workspacePath)
      if (this.stopped || this.store.sessions[rec.key] !== rec || rec.ignored || this.hasOtherBrake(rec) ||
          this.store.deliveries[fence]) return deny(this.t('会话绑定已变化，已停止投递'))
      const owned = rec.chainId ? this.store.chains[rec.chainId] : undefined
      const chain = !final && owned?.phase === 'running' ? owned : undefined
      if (!final && rec.chainId && !chain) return deny(this.t('会话绑定已变化，已停止投递'))
      const resumedChat = chain?.ordinary && chain.parent ? chain : undefined
      if (resumedChat && (link?.worktreeId !== resumedChat.workspace || !this.sameChatTask(resumedChat, rec, target)))
        return deny(this.t('无法确认唯一的本机 Chat 绑定，仅监控'))
      if (chain?.direct && (this.assessment(target).redline || target.meter.runtime?.effortChanged ||
          chain.branch !== rec.branch || chain.path !== path ||
          chain.workspace !== rec.workspaceId || chain.target.model !== target.meter.runtime?.model ||
          chain.target.effort !== target.meter.runtime.effort || expired(chain, this.now()) ||
          (chain.chat && chain.chat !== link?.chatId) || (chain.terminal && chain.terminal !== terminal) ||
          (chain.instance && terminal && await this.desktop.terminalInstance?.(terminal, rec.workspacePath) !== chain.instance)))
        return deny(this.t('窗口不再可授权，请刷新'))
      const marker = chain?.marker ?? randomUUID()
      if (final) defense.status = 'pending'
      else {
        rec.marker = marker
        rec.manualBrake = reason === 'manual'
        if (link) rec.chatId = link.chatId
      }
      rec.brakePending = true
      this.store.deliveries[fence] = true
      const release = () => {
        rec.brakePending = false
        if (final) defense.status = 'armed'
        else {
          delete rec.chatId
          delete rec.marker
          delete rec.stopFailed
          rec.manualBrake = false
        }
        delete this.store.deliveries[fence]
      }
      try {
        await this.saveStore()
      } catch (err) {
        release()
        throw err
      }

      // Recheck the host after the durable reservation. A changed log can
      // already contain a 100th response, abort or compaction.
      const cancelUnsent = async () => {
        release()
        await this.saveStore()
        return deny(this.t('投递前会话或日志发生变化，等待重新核对'))
      }
      if (!await this.index.confirmForAction(target) ||
          !await this.currentBinding(rec, 'working', started, target, undefined, undefined, resumedChat).catch(() => false) ||
          rec.stopFailed || (resumedChat && (!this.sameChatTask(resumedChat, rec, target) || expired(resumedChat, this.now()))) ||
          (chain && (chain.phase !== 'running' || this.store.chains[chain.id] !== chain || this.failedChains.has(chain) ||
            !this.settings.autoRelay || !boundInput(chain, target.cursor, false))) ||
          (final && (!this.settings.enabled || defense.status !== 'pending' ||
            this.store.defenses[thread] !== defense)) || !eligibleNow() ||
          (reason === 'auto' && (!this.settings.enabled ||
            !reachedWarning(rec.rounds, context, chain ? relayLimits(this.settings) : this.settings)))) return await cancelUnsent()
      const audit = !!target.cursor.counting.readOnlyAudit
      const standard = buildBrakePrompt(rec.rounds, context, rec.project, reason, marker, this.assessment(target).rule, audit, this.settings.language)
      const prompt = chain && !chain.direct && !audit ? [standard.split('\n').slice(0, 3).join('\n'),
        this.settings.language === 'en' ? 'Write root HANDOFF.md within one or two necessary calls and finish. Do not continue development or open a window.' :
          '请在 1～2 次必要调用内写根目录 HANDOFF.md 并结束，不要继续开发或自行开窗。', ...handoffRules(chain, this.settings.language)].join('\n') : standard
      try {
        if (terminal) {
          const sent = await this.orca.host.call('terminal.sendText', { terminalId: terminal, text: prompt, enter: true })
          if (sent?.accepted !== true) rec.brakeError = this.t('终端未接受刹车，请人工核对')
        } else {
          const result = await this.desktop.steer!(link!, prompt)
          if (!result.attempted) return cancelUnsent()
          if (result.requestId) {
            if (!final) rec.requestId = result.requestId
          } else rec.brakeError = this.t('Chat 引导回执不完整，请人工核对，已禁止重发')
        }
      } catch {
        rec.brakeError = this.t('刹车投递结果不明，请人工核对，已禁止自动重发')
      }
      rec.brakePending = false
      if (final) defense.status = rec.brakeError ? 'unknown' : 'sent'
      if (rec.brakeError) {
        this.addLog('danger', rec.brakeError, rec.project)
        await this.saveStore()
        return deny(rec.brakeError)
      }
      if (!final) {
        rec.warned = true
        rec.warnedAt = nowMs
        // An audit ends in chat. Never consume an unrelated file or block a sibling.
        if (audit) rec.relayed = true
        this.store.defenses[thread] = { marker, at: nowMs, status: 'armed' }
      }
      const label = final ? this.t('终极刹车 · 仅此一次') : reason === 'manual' ? this.t('手动提前刹车') : this.t('触发自动刹车')
      const detail = this.t('{0}（{1} 轮 / {2}K），', label, rec.rounds, Math.round(context / 1000)) +
        (audit ? this.t('只读审计仅在对话中收尾') : this.t('等待写出 HANDOFF.md'))
      this.addLog('warning', detail, rec.project)
      await this.saveStore()
      if (!chain) await this.notify(`Codex ${label} · ${rec.project}`, detail)
      return { ok: true, message: detail }
    } finally {
      this.reservations.delete(path)
    }
  }

  private cancelFinish(rec: PersistedSessionState, reason: string) {
    rec.relayed = true
    delete rec.finishWait
    rec.handoffIssue = reason
  }

  private async describeClosing(rec: PersistedSessionState, row: RolloutCacheEntry | null,
    modified: number, now: number, chain?: Chain) {
    const marker = rec.marker ?? chain?.marker
    let ready = false
    if (row && marker && modified > rec.handoffMtimeBeforeWarn && rec.lastState !== 'done') {
      const snap = await handoffSnapshot(rec.workspacePath).catch(() => null)
      if (snap && snap.time === modified && snap.hash && (!chain || snap.hash !== chain.before)) {
        const doc = evaluateHandoffText(snap.body)
        const stageMatches = !chain || (doc.stage === chain.index + 1 &&
          doc.total === (chain.direct ? 1 : chain.stages.length))
        ready = doc.validHead && stageMatches && doc.project === rec.project &&
          doc.marker === marker && doc.sectionsFound.length === 4
      }
    }
    const phase = closingPhase(rec.lastState, row?.cursor, ready, !!rec.finishWait || !!chain)
    return rec.closing?.phase === phase && rec.closing.since <= now ? rec.closing : { phase, since: now }
  }

  private handoffReviewId(rec: PersistedSessionState) {
    return createHash('sha256').update(JSON.stringify([
      'handoff', rec.workspaceId, rec.key, rec.sessionId, rec.marker, rec.stateStartedAt
    ])).digest('hex')
  }

  private rememberHandoffPause(rec: PersistedSessionState, reason: string) {
    const id = this.handoffReviewId(rec)
    this.store.reviews[id] ??= { id, project: rec.project, reason, at: rec.stateStartedAt,
      suffix: (rec.sessionId || rec.terminalId || '').slice(-8) }
  }

  private async handleHandoffAfterBrake(
    rec: PersistedSessionState, nowMs: number, handoffTime: number, target: RolloutCacheEntry | null
  ): Promise<void> {
    const snap = await handoffSnapshot(rec.workspacePath).catch(() => null)
    if (rec.finishWait && (!snap || snap.hash !== rec.finishWait.hash || snap.time !== handoffTime)) {
      this.cancelFinish(rec, this.t('核验期间交接文件发生变化，已停止自动接力'))
      return
    }
    if (!snap || !snap.hash || snap.time !== handoffTime) {
      rec.handoffIssue = this.t('交接文件不可安全读取或已变化')
      return
    }
    const doc = evaluateHandoffText(snap.body)
    if (!doc.validHead || doc.project !== rec.project || doc.status === 'NONE') {
      rec.handoffIssue = this.t('交接首行或项目不匹配，等待修正')
      return
    }
    const status = doc.status
    if (status === 'CONTINUE' &&
        (!rec.marker || doc.marker !== rec.marker || doc.sectionsFound.length !== 4)) {
      rec.handoffIssue = this.t('交接标记或四节内容不完整，等待修正')
      return
    }
    delete rec.handoffIssue
    const wait = rec.finishWait
    if (wait && (wait.hash !== snap.hash || wait.started !== rec.stateStartedAt ||
        wait.file !== target?.identity || wait.task !== target?.cursor.counting.lastTaskId ||
        wait.turns !== target?.meter.userTurns || nowMs < wait.since || nowMs - wait.since >= NIGHT.bindingMs)) target = null
    // Check the final reading, including a raw response still waiting for
    // its usage snapshot. A later task cannot erase an earlier error.
    const hardLimit = (row: RolloutCacheEntry, rule = this.assessment(row).rule) =>
      protection(rule, row.meter.rounds, contextPressure(row), pendingResponse(row)).hard
    // A late log or an explicit timed_out receipt can settle asynchronously.
    // Only re-read the same request. Never retry a send or a launch.
    if (status === 'CONTINUE' && target && !hardLimit(target) && !target.meter.abnormal &&
        !rec.stopFailed && this.settings.enabled && this.settings.autoRelay) {
      const k = target.cursor.counting
      const chat = !rec.terminalId
      const conflict = (k.completedTask && k.lastTaskId && k.completedTask !== k.lastTaskId) ||
        (k.closedGuard && k.closedGuard !== rec.marker)
      const pending = target.meter.unmatchedTools > 0 || k.awaitingSnapshot || (chat && !target.meter.ended)
      const result = conflict ? false : pending ? 'pending' : !chat ? true : rec.chatId && rec.requestId &&
        await this.desktop.completed?.(rec.chatId, rec.requestId).catch(() => false)
      if (result === 'pending') {
        rec.finishWait ??= { since: nowMs, started: rec.stateStartedAt, hash: snap.hash,
          file: target.identity, task: k.lastTaskId, turns: target.meter.userTurns }
        return
      }
      if (result !== true) target = null
    }
    delete rec.finishWait
    // Commit the decision and its review together. A launch additionally
    // requires a durable claim before handing control to the desktop.
    rec.relayed = true

    if (status === 'DONE' || status === 'BLOCKED') {
      const outcome: RelayOutcome = status === 'DONE' ? 'done' : 'blocked'
      this.addRecent({
        project: rec.project,
        workspaceId: rec.workspaceId,
        branch: rec.branch,
        rounds: rec.rounds,
        contextTokens: rec.contextTokens,
        outcome,
        handoffStatus: status,
        relayedToTerminalId: null,
        chainCount: rec.chainCount,
        completedAt: nowMs
      })
      const level: LogLevel = status === 'DONE' ? 'success' : 'danger'
      const msg =
        status === 'DONE'
          ? this.t('任务交接标记为 DONE，停止自动接力（{0} 轮）', rec.rounds)
          : this.t('任务交接标记为 BLOCKED，已暂停接力等待人工介入')
      if (status === 'BLOCKED') this.rememberHandoffPause(rec, msg)
      this.addLog(level, msg, rec.project)
      await this.saveStore()
      await this.notify(this.t('Codex 交接 {0} · {1}', status, rec.project), msg)
      return
    }

    const started = rec.stateStartedAt
    const relayEligible = () => {
      if (!target) return false
      const { rule, redline } = this.assessment(target)
      return !rec.stopFailed && !redline && !hardLimit(target, rule) && !target.meter.abnormal &&
        !target.meter.unmatchedTools && !target.cursor.counting.awaitingSnapshot &&
        (rule === 'general' || (!target.meter.compacted && target.meter.userRoles >= 2 &&
          target.meter.programTools > 0 && target.cursor.counting.usageSeen)) &&
        (rec.canRelay || (rule === 'general' && rec.generalRelay))
    }
    const stillDone = async () => !!target &&
      await this.currentBinding(rec, 'done', started, target, handoffTime).catch(() => false) &&
      await handoffSnapshot(rec.workspacePath).then(s => s.hash === snap.hash, () => false) &&
      (!wait || (this.now() >= wait.since && this.now() - wait.since < NIGHT.bindingMs)) &&
      this.settings.enabled && this.settings.autoRelay && !!relayEligible()
    const verified = target && relayEligible() && this.settings.enabled && this.settings.autoRelay &&
      await this.index.confirmForAction(target) && await stillDone()
    if (!target || !verified || !this.settings.enabled || !this.settings.autoRelay) {
      this.addRecent({
        project: rec.project,
        workspaceId: rec.workspaceId,
        branch: rec.branch,
        rounds: rec.rounds,
        contextTokens: rec.contextTokens,
        outcome: 'manual_stop',
        handoffStatus: status,
        relayedToTerminalId: null,
        chainCount: rec.chainCount,
        completedAt: nowMs
      })
      const hard = target && hardLimit(target)
      const msg = hard ? this.t('已到守护硬上限，禁止继续自动投递')
        : rec.stopFailed ? this.t('宿主报告异常或未确认结束')
        : target?.meter.abnormal ? this.t('曾中断或报错')
        : !this.settings.enabled || !this.settings.autoRelay
        ? this.t('自动守护或自动开窗已关闭，交接文件留待手动处理')
        : target && this.assessment(target).redline ? this.t('严格会话模型或档位异常，请人工核对后接力')
        : target && !relayEligible() ? (this.assessment(target).rule === 'general' ? this.t('刹车前无工具调用，跳过自动续窗')
          : this.t('刹车前不足 16 轮或历史、工具证据不足，跳过自动续窗'))
        : this.t('会话归属或结束状态未确认，请人工检查交接文件')
      // The window already records hard limits and current interruptions.
      if (!hard && (rec.stopFailed || target?.meter.abnormal)) this.rememberHandoffPause(rec, msg)
      this.addLog('info', msg, rec.project)
      await this.saveStore()
      await this.notify(this.t('HANDOFF 就绪 · {0}', rec.project), msg)
      return
    }

    if (rec.chainCount >= this.settings.maxRelaysPerChain) {
      this.addRecent({
        project: rec.project,
        workspaceId: rec.workspaceId,
        branch: rec.branch,
        rounds: rec.rounds,
        contextTokens: rec.contextTokens,
        outcome: 'chain_limit',
        handoffStatus: status,
        relayedToTerminalId: null,
        chainCount: rec.chainCount,
        completedAt: nowMs
      })
      const msg = this.t('已达单链连续接力上限 ({0} 次)，暂停自动开窗', this.settings.maxRelaysPerChain)
      this.rememberHandoffPause(rec, msg)
      this.addLog('warning', msg, rec.project)
      await this.saveStore()
      await this.notify(this.t('接力达到上限 · {0}', rec.project), msg)
      return
    }

    try {
      await this.saveStore()
    } catch (err) {
      rec.relayed = false
      throw err
    }
    const launchId = randomUUID()
    const launchAt = this.now()
    const launchSettings = this.settings
    let launched: DesktopLaunch
    const expected = expectedFor(target, this.store.expectations)
    const input = target.cursor.counting
    // Only the original task of a verified launch carries this preference.
    const directStart = expected?.directStart === true && !!input.launchTask &&
      !input.unauthorizedInput && !input.grantMarker && (input.launchTask === input.lastTaskId ||
        (!!rec.marker && input.closedGuard === rec.marker && input.closedTask === input.lastTaskId &&
          input.guardTask === input.lastTaskId && target.meter.userTurns === (input.launchTurn ?? 0) + 1))
    let choice: LaunchTarget
    try {
      choice = relayTarget(launchSettings, target.meter.runtime, expected)
      launched = await this.desktop.launch({
        workspaceId: rec.workspaceId,
        path: rec.workspacePath,
        surface: launchSettings.launchSurface,
        ...choice,
        prompt: markedPrompt(launchId, buildRelayLaunchPrompt(rec.project, launchSettings, choice, directStart), launchSettings.language),
        canLaunch: async () => await stillDone() && !this.stopped && !rec.ignored &&
          !this.busyPath(rec.workspacePath) && rec.chainCount < this.settings.maxRelaysPerChain &&
          this.settings.launchSurface === launchSettings.launchSurface &&
          this.settings.strictModelAliases === launchSettings.strictModelAliases
      })
    } catch (err) {
      if (rec.stopFailed) this.rememberHandoffPause(rec, this.t('宿主报告异常或未确认结束'))
      const msg = this.t('自动开新窗接力失败：{0}', fixedMessage(this.settings.language, err instanceof Error ? err.message : String(err)))
      this.addLog('danger', msg, rec.project)
      await this.notify(this.t('Codex 接力失败 · {0}', rec.project), msg)
      await this.saveStore()
      return
    }

    const nextTerminalId = launched.terminalId
    const nextChain = rec.chainCount + (launched.terminalCreated || launched.chatId ? 1 : 0)
    this.rememberLaunch(launched, launchId, launchAt, choice, rec.workspaceId, rec.workspacePath, nextChain, directStart)
    if (nextTerminalId) {
      const nextKey = sessionKeyFor(rec.workspaceId, nextTerminalId, null, 'Codex')
      this.store.sessions[nextKey] = {
        key: nextKey,
        workspaceId: rec.workspaceId,
        workspacePath: rec.workspacePath,
        project: rec.project,
        branch: rec.branch,
        terminalId: nextTerminalId,
        sessionId: null,
        cliLaunch: launched.instance && launched.promptDelivered && launched.terminalCreated
          ? { marker: launchId, instance: launched.instance, at: launchAt } : undefined,
        title: `Codex #${nextChain + 1}`,
        warned: false,
        warnedAt: null,
        manualBrake: false,
        handoffMtimeBeforeWarn: 0,
        relayed: false,
        ignored: false,
        chainCount: nextChain,
        rounds: 0,
        contextTokens: 0,
        lastEventAt: nowMs,
        stateStartedAt: nowMs,
        lastState: 'working',
        notifiedAlertKind: null,
        outcomeHint: null
      }
    }

    const warning = launchWarning(launched, this.t)
    this.addRecent({
      project: rec.project,
      workspaceId: rec.workspaceId,
      branch: rec.branch,
      rounds: rec.rounds,
      contextTokens: rec.contextTokens,
      outcome: warning ? 'needs_review' : 'relayed',
      handoffStatus: 'CONTINUE',
      relayedToTerminalId: nextTerminalId,
      surface: launched.surface,
      fallback: launched.fallback,
      pendingChat: launched.reviewableChat && launched.chatId && warning
        ? { marker: launchId, chatId: launched.chatId, path: rec.workspacePath, at: launchAt } : undefined,
      chainCount: nextChain, relayLimit: launchSettings.maxRelaysPerChain,
      completedAt: nowMs
    })
    const msg = warning ? this.t('{0}（请求 {1}）', warning, targetLabel(choice, launchSettings.language)) : this.t('已自动开新窗接力 · {0}（第 {1} 次，请求 {2}）', launchLabel(launched, this.t), nextChain, targetLabel(choice, launchSettings.language))
    this.addLog(warning ? (launched.terminalCreated || launched.chatId ? 'warning' : 'danger') : 'success', msg, rec.project)
    await this.saveStore()
    await this.notify(`Codex ${warning ? this.t('接力待核对') : this.t('自动接力成功')} · ${rec.project}`, msg)
  }

  async prepareCli(key: string, started: number) {
    const card = this.activeSessions.find(s => s.key === key && s.stateStartedAt === started)
    if (!card?.canBind || !card.terminalId || !this.desktop.terminalInstance || this.stopped || this.lastError)
      throw Error(this.t('窗口已变化，请刷新后重新定位'))
    const instance = await this.desktop.terminalInstance(card.terminalId, card.workspacePath).catch(() => null)
    if (!uuid(instance) || !(await this.focusTerminal(card.terminalId)).focused)
      throw Error(this.t('无法定位可写的本机 Codex 终端，请直接核对原窗口'))
    const token = randomUUID()
    this.ticket = { token, key, started, instance, path: card.workspacePath, expires: this.now() + 120_000 }
    return { ticket: token }
  }

  async bindCli(token: string, raw: string) {
    const ticket = this.ticket
    const thread = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
    if (!ticket || token !== ticket.token || ticket.expires < this.now() || !uuid(thread) || this.requested)
      throw Error(this.t('请重新定位终端，并在两分钟内填写完整会话 ID'))
    this.ticket = undefined
    if (this.inFlightCycle) await this.inFlightCycle
    const { key, started, instance } = ticket
    const card = this.activeSessions.find(s => s.key === key && s.stateStartedAt === started)
    if (!card?.canBind || !card.terminalId || card.workspacePath !== ticket.path || this.stopped || this.lastError)
      throw Error(this.t('原任务已变化，请重新定位终端'))
    this.requested = { key, started, instance, thread }
    try {
      const snapshot = await this.refresh()
      if (snapshot.lastError || !snapshot.active.some(s => s.key === key && s.stateStartedAt === started &&
          s.sessionId === thread && s.binding === 'manual'))
        throw Error(this.t('未能唯一核实本轮任务、终端或日志。请在原窗口核对 ID 和进度，必要时手动收尾。'))
      return snapshot
    } finally { this.requested = undefined }
  }

  private findCard(ref: WindowRef, navigation = false) {
    const all = new Set([...this.activeSessions, ...this.finishedSessions])
    if (navigation) for (const card of this.reviewWindows.values()) all.add(card)
    const cards = [...all].filter(s => s.key === ref.key &&
      s.workspaceId === ref.workspaceId && s.agentState === ref.agentState &&
      (navigation || s.reauthorization === ref.reauthorization) &&
      s.terminalId === ref.terminalId && s.sessionId === ref.sessionId &&
      s.stateStartedAt === ref.stateStartedAt && s.lastEventAt === ref.lastEventAt &&
      (s.rolloutId ?? null) === ref.rolloutId)
    return cards.length === 1 ? cards[0] : undefined
  }

  async locate(ref: WindowRef) {
    const card = this.findCard(ref, true)
    const missing = { focused: false, message: this.t('原窗口已变化或未打开，请按会话标识在 Orca 历史中查找。') }
    if (!card || card.detached || this.stopped || this.lastError ||
        this.workspacePaths.get(card.workspaceId) !== card.workspacePath) return missing
    // Read only the live host inventory. A full guard refresh could send a
    // brake or start a handoff, neither of which belongs to navigation.
    const inventory = await this.orca.host.call('workspace.list', { includeStatus: true })
    if (inventory.truncated !== false || !Array.isArray(inventory.workspaces)) return missing
    const local = inventory.workspaces.filter(w => isLocalWorkspace(w.hostId, w.path))
    const groups = await Promise.all(local.map(async ws => {
      const list = await this.orca.host.call('agents.list', { workspaceId: ws.id }).catch(() => null)
      if (!list || incompleteList(list)) return null
      return list.agents.filter(a => (card.terminalId && a.terminalId === card.terminalId) ||
        (card.sessionId && a.sessionId && threadKey(a.sessionId) === threadKey(card.sessionId)))
        .map(agent => ({ agent, ws }))
    }))
    if (groups.some(group => !group)) return missing
    const matches = groups.flat()
    if (matches.length !== 1 || !matches[0]) return missing
    const { agent, ws } = matches[0]
    if (ws.id !== card.workspaceId || ws.path !== card.workspacePath || !isCodexAgent(agent.agent) ||
        agent.terminalId !== card.terminalId || agent.stateStartedAt !== card.stateStartedAt ||
        agent.state !== card.agentState || (agent.sessionId ? agent.sessionId !== card.sessionId :
          !card.terminalId || card.binding === 'host')) return missing
    const current = () => {
      const latest = this.findCard(ref, true)
      return !this.stopped && !this.lastError && !!latest && !latest.detached && latest.agentState === card.agentState &&
        latest.sessionId === card.sessionId && latest.terminalId === card.terminalId &&
        latest.workspaceId === card.workspaceId && this.workspacePaths.get(card.workspaceId) === card.workspacePath
    }
    if (!current()) return missing
    if (card.terminalId) {
      const record = this.store.sessions[card.key]
      const instance = record?.cliBinding?.instance ?? record?.cliLaunch?.instance
      if (instance && (await this.desktop.terminalInstance?.(card.terminalId, card.workspacePath)
        .catch(() => null) !== instance || !current())) return missing
      const { focused } = await this.focusTerminal(card.terminalId)
      return focused ? { focused, message: this.t('已定位原终端') } : missing
    }
    if (!card.sessionId || !this.orca.host.has('workspace.open')) return missing
    const opened = await this.orca.host.call('workspace.open', { workspaceId: card.workspaceId })
    if (!opened?.opened || !current()) return missing
    // Orca can open the workspace, but does not expose native Chat selection.
    return { focused: false, message: this.t('仅打开工作区，未选择 Chat 标签。请核对会话后再粘贴。') }
  }

  async dismissFollowUp(ref: WindowRef) {
    const card = this.findCard(ref)
    const entry = ref.rolloutId && this.store.followUps[ref.rolloutId]
    if (!entry || !card?.followUp || entry.card.lastEventAt !== ref.lastEventAt ||
        entry.card.stateStartedAt !== ref.stateStartedAt) return this.buildSnapshot()
    entry.dismissed = true
    try { await this.saveStore() } catch (err) { delete entry.dismissed; throw err }
    this.finishedSessions = this.finishedSessions.filter(s => s.rolloutId !== ref.rolloutId)
    const snapshot = this.buildSnapshot()
    this.broadcast(snapshot)
    await this.updateStatusBar(snapshot)
    return snapshot
  }

  async manualBrake(key: string, sessionId?: string | null, startedAt?: number): Promise<{ ok: boolean; message: string; snapshot: GuardSnapshot }> {
    const snapshot = await this.refresh()
    const rec = this.store.sessions[key]
    if (!rec || snapshot.lastError || !snapshot.active.some((s) => s.key === key && s.agentState === 'working')) {
      return { ok: false, message: this.t('未找到可刹车的运行中窗口'), snapshot }
    }
    if (rec.warned) {
      return { ok: true, message: this.t('该窗口已发送过刹车指令'), snapshot: this.buildSnapshot() }
    }
    const current = rec.chainId && this.store.chains[rec.chainId]
    if (current && current.recovery !== 'blocked' && (sessionId === undefined || sessionId === rec.sessionId) &&
        (startedAt === undefined || startedAt === rec.stateStartedAt)) {
      current.recovery = 'blocked'
      this.lockReviews.delete(key)
      await this.saveStore()
    }
    const target = this.targets.get(key)
    if (!target || (sessionId !== undefined && rec.sessionId !== sessionId) ||
        (startedAt !== undefined && rec.stateStartedAt !== startedAt)) {
      return {
        ok: false,
        message: this.t('会话已变化或当前受保护，无法刹车'),
        snapshot: this.buildSnapshot()
      }
    }
    const result = await this.triggerBrake(rec, 'manual', this.now(), target)
    return { ...result, snapshot: await this.refresh(true) }
  }

  async acknowledgeReview(id: string): Promise<GuardSnapshot> {
    await this.ensureLoaded()
    if (this.inFlightCycle) await this.inFlightCycle
    const review = typeof id === 'string' && /^[0-9a-f]{64}$/.test(id) && this.store.reviews[id]
    if (!review || review.acknowledged || this.stopped) return this.buildSnapshot()
    review.acknowledged = true
    try { await this.saveStore() } catch (err) { delete review.acknowledged; throw err }
    const snapshot = this.buildSnapshot()
    this.broadcast(snapshot)
    return snapshot
  }

  async dismissInterrupted(key: string, lastEventAt: number, reviewId?: string): Promise<GuardSnapshot> {
    await this.ensureLoaded()
    const rec = this.store.sessions[key]
    const card = this.activeSessions.find((s) => s.key === key)
    if (!rec || !card || card.health !== 'interrupted' || card.agentState !== 'done' ||
        (reviewId !== undefined && card.reviewId !== reviewId) ||
        rec.lastState !== 'done' || rec.lastEventAt !== lastEventAt || card.lastEventAt !== lastEventAt) {
      return this.buildSnapshot()
    }
    rec.dismissedInterruptionAt = lastEventAt
    const review = card.reviewId && this.store.reviews[card.reviewId]
    const pending = review && !review.acknowledged ? review : undefined
    if (pending) pending.acknowledged = true
    try {
      await this.saveStore()
    } catch (err) {
      delete rec.dismissedInterruptionAt
      if (pending) delete pending.acknowledged
      throw err
    }
    // A display action must not trigger a monitoring/relay cycle.
    this.activeSessions = this.activeSessions.filter((s) => s !== card)
    const snapshot = this.buildSnapshot()
    this.broadcast(snapshot)
    await this.updateStatusBar(snapshot)
    return snapshot
  }

  async toggleIgnore(key: string, ignored: boolean): Promise<GuardSnapshot> {
    await this.ensureLoaded()
    const set = new Set(this.store.ignoredKeys)
    if (ignored) set.add(key)
    else set.delete(key)
    this.store.ignoredKeys = Array.from(set)
    const rec = this.store.sessions[key]
    if (rec) {
      rec.ignored = ignored
      if (ignored && rec.finishWait) this.cancelFinish(rec, this.t('核验期间已忽略窗口，已停止自动接力'))
      if (ignored && rec.chainId && !rec.relayed && this.store.chains[rec.chainId])
        await this.finishChain(this.store.chains[rec.chainId], this.t('已忽略本窗口，停止连续任务'))
      this.addLog('info', ignored ? this.t('已忽略该窗口的自动监控') : this.t('已恢复该窗口的自动监控'), rec.project)
    }
    await this.saveStore()
    return this.refresh(true)
  }

  async setSetting(
    key: keyof GuardSettings,
    value: string | number | boolean
  ): Promise<GuardSnapshot> {
    await this.ensureLoaded()
    if (key === 'launchSurface' || key === 'mobileReport') {
      if (key === 'launchSurface' && (value === 'chat' || value === 'terminal')) {
        await this.orca.storage.set('guard.launchSurface', value)
        this.preferences.launchSurface = value
      } else if (key === 'mobileReport' && typeof value === 'boolean') {
        await this.orca.storage.set('guard.mobileReport', value)
        this.preferences.mobileReport = value
      } else throw new Error(this.t('无效的接力或摘要选项'))
      await this.reloadSettings()
      // A cycle already collecting cards may still have the earlier options.
      if (this.inFlightCycle) await this.inFlightCycle
      return this.refresh()
    }
    if ((key === 'enabled' || key === 'autoRelay') && value === false) {
      this.settings[key] = false
      await Promise.all(Object.values(this.store.chains).map(c => this.finishChain(c, this.t('已关闭自动守护或接力'))))
    }
    await this.orca.settings.set(key, value)
    await this.reloadSettings()
    this.addLog('info', this.t('已更新设置 {0}', key))
    await this.saveStore()
    return this.refresh(true)
  }

  private async focusTerminal(terminalId: string): Promise<{ focused: boolean }> {
    if (!terminalId || !this.orca.host.has('terminal.focus')) return { focused: false }
    const res = await this.orca.host.call('terminal.focus', { terminalId })
    return { focused: Boolean(res?.focused) }
  }

  async openHandoff(workspaceId: string): Promise<{ opened: boolean }> {
    if (!workspaceId || !this.orca.host.has('editor.open')) return { opened: false }
    const res = await this.orca.host.call('editor.open', {
      workspaceId,
      path: 'HANDOFF.md'
    })
    return { opened: Boolean(res?.opened) }
  }

  private chatMatches(rec: PersistedSessionState, link: ChatLink) {
    return uuid(link.chatId) && (!rec.chatId || rec.chatId === link.chatId) &&
      (rec.chatLaunchMarker ? this.store.chatLaunches[rec.chatLaunchMarker]?.chatId === link.chatId
        : !Object.values(this.store.chatLaunches).some(p => p.chatId === link.chatId))
  }

  private historyBusy(path: string) {
    const key = normalizePath(path)
    return this.busyPath(path) || Object.values(this.store.sessions).some(s =>
      normalizePath(s.workspacePath) === key && !s.relayed && !s.ignored &&
      (s.warned || s.brakePending || s.brakeError || s.finishWait || s.lastState !== 'done')) ||
      this.store.recent.some(r => r.pendingChat && normalizePath(r.pendingChat.path) === key &&
        this.now() - r.pendingChat.at < NIGHT.bindingMs)
  }

  // Detached records never become monitored panes, relay grants or suggestions.
  // A retained launch receipt is an additional constraint, never a substitute
  // for the live index, the final provider turn and a complete native rollout.
  private closedAllowed(ws: WorkspaceOption, link: ClosedLink, row: RolloutCacheEntry) {
    const { chatId, threadId, closed } = link
    const key = threadKey(threadId)
    const m = row.meter, c = row.cursor.counting
    const marker = c.launchId
    const launches = Object.entries(this.store.chatLaunches).filter(([id, p]) =>
      id === marker || p.chatId === chatId || p.thread === threadId)
    if (marker || launches.length) {
      const p = launches[0]?.[1]
      if (!marker || launches.length !== 1 || launches[0][0] !== marker || p.chatId !== chatId ||
          p.workspaceId !== ws.id || p.thread !== threadId || p.fileIdentity !== row.identity ||
          chatStartThread({ terminalId: null, workspacePath: ws.path! }, row, p.path, p.at) !== threadId) return false
    }
    const check = assessRow(row, this.settings.strictModelAliases, this.store.expectations)
    return !this.stopped && !this.historyBusy(ws.path!) && link.turnState === 'settled' &&
      !this.store.ignoredKeys.some(k => k === 'sess:' + threadId || k === 'sess:orca_session_id:' + threadId) &&
      !this.store.deliveries[key] && !this.store.deliveries['final:' + key] && !this.store.defenses[key] &&
      !Object.values(this.store.sessions).some(s => s.chatId === chatId || s.sessionId && threadKey(s.sessionId) === key) &&
      !Object.values(this.store.chains).some(c => c.thread === threadId || c.parent === threadId || c.chat === chatId) &&
      !this.store.recent.some(r => r.pendingChat?.chatId === chatId) &&
      completeRollout(row) && c.nativeChat && !c.brokenHistory && !m.meta?.subagent &&
      m.meta?.id === threadId && (!m.meta.sessionId || m.meta.sessionId === threadId) &&
      !!m.meta.cwd && normalizePath(m.meta.cwd) === normalizePath(ws.path!) &&
      c.closed && c.lastTaskId === closed.task && c.completedTask === closed.task &&
      !!c.taskAt && !!c.completedAt && c.taskAt <= c.completedAt && Math.abs(c.completedAt - link.turnAt) <= 30_000 &&
      !c.readOnlyAudit && !c.grantMarker && !c.grantConflict && !c.guardMarker && !c.closedGuard && !c.awaitingSnapshot &&
      !m.failed && !m.interrupted && m.ended && !m.abnormal && !m.turnFailure && !m.unmatchedTools &&
      !m.compacted && !m.brakeTurns && m.rounds > 0 && m.context > 0 && m.userTurns > 0 &&
      !dispatchLimit(m.rounds, m.context, m.toolCalls, this.settings) &&
      m.runtime?.model === closed.model && m.runtime.effort === 'xhigh' && !m.runtime.effortChanged &&
      check.rule === 'strict' && !check.redline && !check.switched && !m.runtime.nonXhigh
  }

  private async closedTargets(ws: WorkspaceOption, stamp: string, links: ClosedLink[], reserved?: string) {
    const targets: { choice: HistoryChoice; row: RolloutCacheEntry; fence: string; link: ClosedLink }[] = []
    if (!links.length) return targets
    // A separate index includes old date folders and detects duplicate files
    // without changing polling caches, even during a concurrent refresh.
    const index = new RolloutIndex()
    const files = await index.scan(this.getCodexHome(), 0, this.now(), new Set(links.map(l => l.threadId)))
    for (const link of links) {
      const { threadId, chatId, closed, turnAt } = link
      const fence = dispatchFence(threadId, closed.task)
      if (this.store.deliveries[fence] && fence !== reserved) continue
      const matches = files.filter(f => f.name.endsWith('-' + threadId + '.jsonl'))
      if (matches.length !== 1 || !matches[0].file.replace(/\\/g, '/').endsWith('/sessions/' + closed.suffix)) continue
      const row = await readMeter(matches[0], new Map())
      if (!row || !this.closedAllowed(ws, link, row)) continue
      const digest = rolloutDigest(row)
      if (!digest) continue
      const ticket = 'closed.' + historyTicket(stamp, JSON.stringify([closed, row.identity, row.size,
        row.ctimeMs, row.mtimeMs, digest]), link)
      const title = this.t('已关标签 · {0}', new Date(turnAt).toLocaleString(this.settings.language))
      const choice: HistoryChoice = { chatId, threadId, ticket, title, model: closed.model, closed: true,
        rounds: row.meter.rounds, contextTokens: row.meter.context, completedAt: turnAt }
      targets.push({ choice, row, fence, link })
    }
    return targets
  }

  // Return only selectable metadata from the requested workspace. The prompt
  // never crosses the panel bridge during review. CLI and Host workspace IDs
  // use different namespaces, so both inventories are scoped by the same path.
  async dispatchHistory(query: HistoryQuery): Promise<HistoryResult> {
    const unavailable = () => ({ choices: [], message: this.t('工作区或窗口已变化，请重新选择。') })
    if (!query?.workspaceId || !query.stamp || this.stopped || !this.desktop.dispatchChats) return unavailable()
    try {
      const snapshot = await this.refresh(true)
      const ws = snapshot.workspaces.find(w => w.id === query.workspaceId)
      if (!ws?.path || ws.dispatchStamp !== query.stamp) return unavailable()
      const advice = dispatchAdvice(snapshot, ws.id)
      if (!advice.available || advice.waiting.length || advice.busy.length || this.historyBusy(ws.path) ||
          this.reservations.has(normalizePath(ws.path)) || await isManagedByProjectRelay(ws.path))
        return { choices: [], message: this.t('工作区有活动任务、待确认操作或接力，暂不能续发。') }
      const links = await this.desktop.dispatchChats(ws.path)
      const closed = await this.desktop.closedChats?.(ws.path)
      if (closed === null) return { choices: [], message: this.t('工作区有活动任务、待确认操作或接力，暂不能续发。') }
      const choices = (await this.closedTargets(ws, query.stamp, (closed ?? []).filter(c =>
        !links.some(l => l.chatId === c.chatId || l.threadId === c.threadId)))).map(t => t.choice)
      if (!await this.dispatchCurrent(query, ws.path) || this.reservations.has(normalizePath(ws.path))) return unavailable()
      for (const { card, ticket, fence } of this.dispatchRows.values()) {
        if (this.store.deliveries[fence] || card.workspaceId !== ws.id || card.workspacePath !== ws.path) continue
        const rec = this.store.sessions[card.key]
        const matches = links.filter(l => l.threadId === card.rolloutId)
        const link = matches[0]
        if (matches.length !== 1 || !rec || !card.runtime?.model || !this.chatMatches(rec, link) || link.turnState !== 'settled' ||
            Math.abs(link.turnAt - card.stateStartedAt) > 30_000) continue
        choices.push({ chatId: link.chatId, threadId: link.threadId, ticket: historyTicket(query.stamp, ticket, link),
          title: card.title.slice(0, 120), model: card.runtime.model, rounds: card.rounds,
          contextTokens: card.contextTokens, completedAt: card.stateStartedAt })
      }
      choices.sort((a, b) => b.completedAt - a.completedAt)
      return { choices, message: choices.length ? '' : this.t('此工作区没有可核验的历史 Chat。') }
    } catch {
      return { choices: [], message: this.t('窗口列表未核实，请刷新后重试。') }
    }
  }

  // Check the complete inventory again after slow filesystem / CLI work. A
  // path selector must resolve to exactly the workspace the user reviewed.
  private async dispatchCurrent(request: DispatchRequest | HistoryQuery, path: string, detached?: string) {
    const list = await this.orca.host.call('workspace.list', { includeStatus: true })
    if (list.truncated !== false) return false
    if (!('route' in request && request.route === 'new') && (list.statusTruncated ||
        list.workspaces.some(w => w.id === request.workspaceId &&
          (w.status?.state === 'working' || w.status?.state === 'permission')))) return false
    const local = list.workspaces.filter(w => isLocalWorkspace(w.hostId, w.path)).map(workspaceOption)
    const targets = local.filter(w => w.id === request.workspaceId || normalizePath(w.path!) === normalizePath(path))
    if (targets.length !== 1 || targets[0].id !== request.workspaceId || targets[0].path !== path) return false
    if ('prompt' in request && !matchesDestination(request, local)) return false
    if (detached) {
      const others = await Promise.all(local.filter(w => w.id !== request.workspaceId).map(w =>
        this.orca.host.call('agents.list', { workspaceId: w.id })))
      if (others.some(r => incompleteList(r) || r.agents.some(a => a.sessionId && threadKey(a.sessionId) === threadKey(detached)))) return false
    }
    const response = await this.orca.host.call('agents.list', { workspaceId: request.workspaceId })
    return !incompleteList(response) && !this.stopped && !this.lastError && !this.busyPath(path) &&
      (('route' in request && request.route === 'new') || (!this.historyBusy(path) &&
        response.agents.every(a => a.state === 'done' && (!detached || !a.sessionId || threadKey(a.sessionId) !== threadKey(detached))))) &&
      this.dispatchStamp(targets[0], response.agents) === request.stamp
  }

  async dispatch(request: DispatchRequest): Promise<DispatchResult> {
    const result = (status: DispatchResult['status'], message: string): DispatchResult =>
      ({ status, message, snapshot: this.buildSnapshot() })
    const blocked = () => result('blocked', request?.route === 'history'
      ? this.t('历史记录或工作区状态未核实，未发送。请刷新后重试。') : this.t('未发送。请刷新并重新核对工作区和窗口。'))
    const unknown = () => result('unknown', request?.route === 'history'
      ? this.t('原线程投递未确认，请核对 Orca 历史，勿重复发送。') : this.t('投递未确认，请先检查目标窗口，勿重复发送。'))
    if (!request || !validPrompt(request.prompt) || typeof request.manual !== 'boolean' ||
        (request.planFirst !== undefined && (request.route !== 'new' || typeof request.planFirst !== 'boolean')) ||
        !request.workspaceId || !request.stamp || !request.route || this.stopped) return blocked()
    const { prompt, workspaceId, route, history } = request
    if (route === 'history' ? !history || !uuid(history.chatId) || !uuid(history.threadId) ||
        typeof history.ticket !== 'string' : history !== undefined) return blocked()
    const snapshot = await this.refresh(true)
    const ws = snapshot.workspaces.find(w => w.id === workspaceId)
    const path = ws?.path
    const advice = dispatchAdvice(snapshot, workspaceId)
    if (!path || ws.dispatchStamp !== request.stamp || !advice.available || this.stopped ||
        this.busyPath(path) || this.reservations.has(normalizePath(path))) return blocked()
    if (!matchesDestination(request, snapshot.workspaces)) return blocked()
    const lock = normalizePath(path)
    this.reservations.add(lock)
    let attempted = false
    const consume = () => {
      attempted = true
      this.dispatchEpoch.set(workspaceId, randomUUID())
      // Invalidate all views of this workspace before the CLI starts, even
      // when the process or the panel loses its response.
      const option = this.workspaces.find(w => w.id === workspaceId)
      if (option) delete option.dispatchStamp
    }
    try {
      if (await isManagedByProjectRelay(path) || !await this.dispatchCurrent(request, path)) return blocked()
      if (route === 'new') {
        const launch = await this.launchTask(workspaceId, prompt, { planFirst: request.planFirst }, async () => {
          if (!await this.dispatchCurrent(request, path)) return false
          consume()
          return true
        })
        return result(launch.ok ? 'sent' : 'unknown', launch.message)
      }

      if (advice.busy.length || advice.waiting.length || !this.desktop.submitPlan ||
          /^\/(?:compact|clear|new|resume)(?:\s|$)/i.test(prompt.trim())) return blocked()

      // Open and closed paths share one durable, per-provider-task reservation.
      // Only a verified pre-send refusal may release it. Never retry a send.
      const deliver = async (link: ChatLink | ClosedLink, fence: string, current: (final?: boolean) => Promise<boolean>, key?: string) => {
        if (this.store.deliveries[fence] || !await current()) return blocked()
        this.store.deliveries[fence] = true
        await this.saveStore()
        const receipt = await this.desktop.submitPlan!(path, link, prompt, async prove => {
          if (!await current(true) || (prove && !prove())) return false
          consume()
          return true
        }, true)
        if (!attempted) {
          delete this.store.deliveries[fence]
          await this.saveStore()
          return blocked()
        }
        if (key) this.dispatchRows.delete(key)
        await this.refresh(true)
        return uuid(receipt) ? result('sent', this.t('原 Chat 已接收 · {0}', ws.label)) : unknown()
      }
      if (history?.ticket.startsWith('closed.')) {
        const records = await this.desktop.closedChats?.(path)
        const hits = records?.filter(l => l.chatId === history.chatId && l.threadId === history.threadId)
        if (!hits || hits.length !== 1) return blocked()
        const [target] = await this.closedTargets(ws, request.stamp, hits)
        if (!target || target.choice.ticket !== history.ticket) return blocked()
        const { row, link, fence } = target
        return await deliver(link, fence, async final => {
          // Repeat discovery after agent show and storage. A second file for
          // the same UUID invalidates the review even if the first is unchanged.
          if (final && (await this.closedTargets(ws, request.stamp, hits, fence))[0]?.choice.ticket !== history.ticket)
            return false
          return !await isManagedByProjectRelay(path) && await this.dispatchCurrent(request, path, link.threadId) &&
            await unchanged(row) && !!this.closedAllowed(ws, link, row)
        })
      }

      const suggested = advice.choices.find(s => s.dispatchTicket === route)
      const target = history ? [...this.dispatchRows.values()].find(({ card }) =>
        card.workspaceId === workspaceId && card.rolloutId === history.threadId)
        : suggested && this.dispatchRows.get(suggested.key)
      const card = target?.card
      const rec = card && this.store.sessions[card.key]
      if (!card?.sessionId || !target || (!history && target.ticket !== route) || !rec ||
          rec.workspaceId !== workspaceId || rec.workspacePath !== path ||
          !this.desktop.resolveChat || !this.desktop.submitPlan) return blocked()
      const row = target.row
      const task = row.cursor.counting.lastTaskId
      const thread = threadKey(card.sessionId).slice(7)
      if (!task || !uuid(thread)) return blocked()
      const { fence } = target
      if (fence !== dispatchFence(thread, task) || this.store.deliveries[fence]) return blocked()
      const link = await this.desktop.resolveChat(path, thread, true)
      if (!link || link.turnState !== 'settled' || link.threadId !== thread || !this.chatMatches(rec, link) ||
          (history && (link.chatId !== history.chatId || Math.abs(link.turnAt - card.stateStartedAt) > 30_000 ||
            historyTicket(request.stamp, target.ticket, link) !== history.ticket))) return blocked()
      const current = async () => await this.index.confirmForAction(row) &&
        await this.currentBinding(rec, 'done', card.stateStartedAt, row) &&
        await this.dispatchCurrent(request, path) && await unchanged(row) &&
        !this.stopped && !rec.warned && !rec.ignored && !rec.brakePending && !rec.brakeError && !rec.chainId &&
        !rec.relayed && !this.store.deliveries[threadKey(thread)] && this.chatMatches(rec, link) &&
        this.dispatchRows.get(card.key)?.ticket === target.ticket &&
        (!!history || this.findCard(windowRef(card))?.followUp === true)
      return await deliver(link, fence, current, card.key)
    } catch {
      // CLI errors may contain command arguments. Never return or log them.
      if (attempted) await this.refresh(true).catch(() => {})
      return attempted ? unknown() : blocked()
    } finally {
      this.reservations.delete(lock)
    }
  }

  async launchTask(
    workspaceId: string,
    taskPrompt: string,
    options: TaskOptions = {},
    beforeDispatch?: () => Promise<boolean>
  ): Promise<LaunchTaskResult> {
    await this.ensureLoaded()
    const cleanPrompt = typeof taskPrompt === 'string' ? taskPrompt.trim() : ''
    if (!workspaceId || !cleanPrompt) {
      throw Object.assign(new Error(this.t('请选择工作区并填写任务目标')), { code: 'invalid_params' })
    }
    const ws = this.workspaces.find((w) => w.id === workspaceId)
    const path = this.workspacePaths.get(workspaceId)
    if (!ws || !path || cleanPrompt.length > 2000 || await isManagedByProjectRelay(path)) {
      throw new Error(this.t('请选择未被项目接力托管的本地工作区，任务限 2000 字'))
    }
    if (this.busyPath(path) || (!beforeDispatch && this.reservations.has(normalizePath(path)))) throw Error(this.t('此工作区已有连续任务或交接操作'))
    const project = ws.project
    const launchId = randomUUID()
    const launchAt = this.now()
    const launchSettings = this.settings
    const choice = taskTarget(launchSettings, options)
    if (options.continuous === true) {
      if (options.preset === 'audit') throw Error(this.t('只读审计不支持连续执行'))
      const c = newChain(workspaceId, path, ws.branch, project, choice, cleanPrompt, launchSettings,
        launchAt, (await handoffSnapshot(path)).hash)
      await this.reserve(c)
      const result = await this.launchChain(c, path, async () => this.workspacePaths.get(workspaceId) === path)
      return { terminalId: result.terminalId, terminalCreated: result.terminalCreated, promptDelivered: true,
        surface: result.surface, ok: true, message: this.t('本次连续任务已启动，授权仅限所列阶段'), snapshot: await this.refresh(true) }
    }
    const prompt = markedPrompt(launchId, buildQuickTaskPrompt(project, cleanPrompt, launchSettings, choice, options.preset, options.planFirst), launchSettings.language)
    const launched = await this.desktop.launch({
      workspaceId, path, prompt, surface: launchSettings.launchSurface,
      ...choice,
      canLaunch: async () => !await isManagedByProjectRelay(path) && !this.stopped && !this.busyPath(path) &&
        this.workspacePaths.get(workspaceId) === path && this.settings.strictModelAliases === launchSettings.strictModelAliases &&
        (beforeDispatch ? await beforeDispatch() : !this.reservations.has(normalizePath(path)))
    })
    this.rememberLaunch(launched, launchId, launchAt, choice, workspaceId, path, 0, !options.planFirst && options.preset !== 'audit')
    const { instance, chatId: _privateChatId, reviewableChat: _review, ...receipt } = launched
    if (instance && launched.terminalId && launched.promptDelivered && launched.terminalCreated) {
      const key = 'term:' + launched.terminalId
      const existing = this.store.sessions[key]
      if (!existing) {
        this.store.sessions[key] = {
          key, workspaceId, workspacePath: path, project, branch: ws.branch, title: 'Codex',
          terminalId: launched.terminalId, sessionId: null, warned: false, warnedAt: null,
          manualBrake: false, handoffMtimeBeforeWarn: 0, relayed: false, ignored: false,
          chainCount: 0, rounds: 0, contextTokens: 0, lastEventAt: launchAt, stateStartedAt: launchAt,
          lastState: 'working', notifiedAlertKind: null, outcomeHint: null
        }
      }
      const child = this.store.sessions[key]
      if (child.workspaceId === workspaceId && !child.sessionId && !child.cliLaunch && !child.warned) {
        child.cliLaunch = { marker: launchId, instance, at: launchAt }
      }
    }
    const warning = launchWarning(launched, this.t)
    const message = warning ? this.t('{0}（请求 {1}）', warning, targetLabel(choice, launchSettings.language)) : this.t('已快捷启动 Codex 任务 · {0}（请求 {1}）', launchLabel(launched, this.t), targetLabel(choice, launchSettings.language))
    this.addLog(warning ? 'warning' : 'success', message, project)
    await this.saveStore()
    const snapshot = await this.refresh(true)
    return { ...JSON.parse(JSON.stringify(receipt)), ok: !warning, message, snapshot }
  }

  async clearHistory(): Promise<GuardSnapshot> {
    await this.ensureLoaded()
    this.store.recent = []
    this.store.logs = []
    await this.saveStore()
    const snapshot = this.buildSnapshot()
    this.broadcast(snapshot)
    return snapshot
  }
}
