import { translator } from './messages'
// Shared panel <-> worker contract and domain models for Codex Relay Guard.

import { runtimeIssues, type ModelRule, type RuntimeSummary } from './runtime'
import type { EffortChoice, TaskOptions } from './launch'
import type { DispatchRequest, DispatchResult, HistoryQuery, HistoryResult } from './dispatch'

export type HealthStatus =
  | 'normal'
  | 'stalled'
  | 'interrupted'
  | 'braked'
  | 'managed'
  | 'ignored'

export const CLI_BACKGROUND_NOTICE = '单模型站点可能把 CLI 后台请求转给主模型。请先核对辅助功能，未落盘的请求无法跟进。'

export const PIRTEN_LIMITS = { minUsers: 2, minRounds: 15, maxRounds: 100 } as const
export const RELAY_LIMITS = { warningRounds: 75, warningTokensK: 180 } as const
export const FINAL_LIMITS = { rounds: 85, tokens: 225_000, hardTokens: 250_000 } as const

// Unknown legacy logs retain the safety fences. Only verified model evidence
// can place a closed session in the strict historical denominator.
export function protection(rule: ModelRule | undefined, rounds: number, tokens: number, pending = 0) {
  const guarded = rule !== 'general'
  const roundLimit = guarded && rounds + pending >= PIRTEN_LIMITS.maxRounds
  const hard = roundLimit || tokens >= FINAL_LIMITS.hardTokens
  const high = guarded && (rounds >= FINAL_LIMITS.rounds || tokens >= FINAL_LIMITS.tokens)
  return { guarded, roundLimit, hard, high, canDefend: high && !hard && rounds + pending < PIRTEN_LIMITS.maxRounds - 1 }
}

export type RoundStatus = 'general' | 'unknown' | 'below_minimum' | 'in_range' | 'over_limit'

export function roundStatus(userTurns: number, rounds: number, rule?: ModelRule): RoundStatus {
  if (rule === 'general') return 'general'
  if (rounds > PIRTEN_LIMITS.maxRounds) return 'over_limit'
  if (userTurns < PIRTEN_LIMITS.minUsers || rounds < PIRTEN_LIMITS.minRounds) return 'below_minimum'
  return 'in_range'
}

export type AgentRunState = 'working' | 'blocked' | 'waiting' | 'done'
export type ClosingPhase = 'responding' | 'tools' | 'handoff' | 'reply' | 'background' | 'host' | 'document' | 'verifying'
export type HandoffStatus = 'CONTINUE' | 'DONE' | 'BLOCKED' | 'NONE'
export type RelayOutcome = 'relayed' | 'needs_review' | 'done' | 'blocked' | 'chain_limit' | 'manual_stop'
export type LogLevel = 'info' | 'warning' | 'danger' | 'success'

export type Language = 'zh-CN' | 'en'

export interface GuardSettings {
  language: Language
  enabled: boolean
  autoRelay: boolean
  launchSurface: 'chat' | 'terminal'
  mobileReport: boolean
  warningRounds: number
  warningTokensK: number
  stallMinutes: number
  maxRelaysPerChain: number
  pollIntervalSec: number
  notifyOnEvents: boolean
  strictModelAliases: string
  defaultModel: string
  defaultEffort: EffortChoice
}

export interface MonitoredSession {
  key: string
  workspaceId: string
  workspacePath: string
  project: string
  branch: string | null
  terminalId: string | null
  sessionId: string | null
  // Local rollout identity is useful when a CLI pane has no host thread ID.
  // It is display-only until the terminal binding is independently verified.
  rolloutId?: string | null
  canAuthorize?: boolean
  directTicket?: string
  canReviewLock?: boolean
  reauthorization?: string
  lockNearLimit?: boolean
  chain?: { direct?: true; ordinary?: true; id: string; step: number; total: number; count: number; max: number; until: number; issue?: string }
  canBind?: boolean
  detached?: boolean
  brakeReason?: string
  followUp?: boolean
  dispatchTicket?: string
  reviewId?: string
  title: string
  agentState: AgentRunState
  health: HealthStatus
  healthReason: string | null
  closing?: { phase: ClosingPhase; since: number }
  userTurns: number
  userRoles?: number
  instructionRoles?: number
  programTools?: number
  rounds: number
  toolCalls: number
  roundStatus: RoundStatus
  runtime?: RuntimeSummary
  contextTokens: number
  lastEventAt: number
  stateStartedAt: number
  warned: boolean
  brakeUnavailable?: boolean
  showActivityTime?: boolean
  warnedAt: number | null
  manualBrake: boolean
  ignored: boolean
  managedByProjectRelay: boolean
  hasHandoff: boolean
  chainCount: number
  // Display only. A reserved count alone does not prove a successor's identity.
  relayOrigin?: 'first' | 'verified' | 'pending'
  compacted: boolean
  binding?: 'host' | 'launch' | 'event' | 'manual' | 'observed' | 'previous' | 'unknown'
  brakeTurns?: number
  missingTools?: number
  priorAbnormal?: boolean
  incomplete?: boolean
  pendingLimit?: boolean
  defense?: 'armed' | 'sent' | 'unconfirmed' | 'alert'
}

// Live reminders are deliberately independent of the rolling historical
// denominator. Guard input is visible in raw counts, never proof of a reply.
export function roleEvidence(s: Pick<MonitoredSession, 'userTurns' | 'userRoles' | 'brakeTurns'>) {
  return s.userRoles ?? Math.max(0, s.userTurns - (s.brakeTurns ?? 0))
}

export function brakeCaution(s: MonitoredSession) {
  return s.runtime?.rule !== 'general' && !!s.brakeTurns && s.userTurns - s.brakeTurns < 2 && roleEvidence(s) < 2
}

export function windowReview(s: MonitoredSession, language: Language = 'zh-CN') {
  const t = translator(language)
  const issues: string[] = []
  const unknown = s.roundStatus === 'unknown' || s.binding === 'previous' || s.incomplete
  const limits = protection(s.runtime?.rule, s.rounds, s.contextTokens)
  const { guarded, high } = limits
  const hard = limits.hard || (guarded && !!s.pendingLimit)
  if (hard) issues.push(s.contextTokens >= FINAL_LIMITS.hardTokens ? t('已达 250K，勿续发') :
    s.rounds > PIRTEN_LIMITS.maxRounds ? t('超过 100 轮，勿续发') : t('已到 100 轮边界，勿续发'))
  else if (high && s.agentState !== 'done') issues.push(s.defense === 'sent' ? t('终极刹车已发') : t('高水位，请自然收尾'))
  issues.push(...runtimeIssues(s.runtime, language))
  if (guarded && s.compacted) issues.push(t('已压缩'))
  if (s.missingTools) issues.push(t('缺 {0} 个工具返回', s.missingTools))
  if (s.health === 'interrupted') issues.push(t('异常待核对'))
  else if (s.priorAbnormal) issues.push(t('曾中断或报错'))
  if (unknown) issues.push(s.incomplete ? t('日志不完整') : s.binding === 'previous' ? t('等待本轮日志') : t('尚未匹配'))
  // In a live row, an early shortfall is useful detail, not a warning.
  const alerts = issues.slice()
  if (!unknown && guarded) {
    if (roleEvidence(s) < PIRTEN_LIMITS.minUsers) issues.push(brakeCaution(s) ? t('含刹车，需核对用户轮') : t('用户角色证据不足'))
    // Tool and boundary warnings stay visible even when the local counts are folded.
    const attention = []
    if (s.agentState === 'done' && s.programTools === 0) attention.push(s.toolCalls ? t('编程工具待核对') : t('无工具调用'))
    if (s.rounds === PIRTEN_LIMITS.minRounds) attention.push(t('15 轮临界，历史待核对'))
    issues.push(...attention)
    alerts.push(...attention)
    if (s.rounds < PIRTEN_LIMITS.minRounds) issues.push(t('助手差 {0} 轮', PIRTEN_LIMITS.minRounds - s.rounds))
  }
  const urgent = !!(hard || s.runtime?.redline || (guarded && s.compacted) || s.missingTools || (guarded && s.agentState === 'done' && s.toolCalls === 0) || (high && s.agentState !== 'done'))
  const compactIssues = s.agentState === 'working' && s.rounds < PIRTEN_LIMITS.minRounds
    ? alerts : issues
  return { issues, alerts, compactIssues, urgent, hard, high, unknown, priority: urgent ? 0 : s.agentState === 'done' ? 1 : unknown ? 3 : 2 }
}

// A lower user setting wins independently on each axis. Only a live chain
// caps higher settings, including the last check just before delivery.
export function relayLimits(cfg: GuardSettings) {
  return {
    warningRounds: Math.min(cfg.warningRounds, RELAY_LIMITS.warningRounds),
    warningTokensK: Math.min(cfg.warningTokensK, RELAY_LIMITS.warningTokensK)
  }
}

export function reachedWarning(rounds: number, tokens: number, limits: ReturnType<typeof relayLimits>) {
  return rounds >= limits.warningRounds || tokens >= limits.warningTokensK * 1000
}

export function windowLimits(s: MonitoredSession, cfg: GuardSettings) {
  return s.chain && !s.chain.issue ? relayLimits(cfg) : cfg
}

// Use raw counts for decisions. Rounding 179,999 up to 180K would
// contradict the delivery threshold and the phone's percentages.
export function waterline(s: MonitoredSession, cfg: GuardSettings, review = windowReview(s, cfg.language)) {
  const limits = windowLimits(s, cfg)
  const rounds = Math.floor(s.rounds * 100 / Math.max(1, limits.warningRounds))
  const tokens = Math.floor(s.contextTokens * 100 / Math.max(1000, limits.warningTokensK * 1000))
  const peak = Math.max(rounds, tokens)
  const { hard, high, unknown } = review
  const current = !unknown && s.binding !== 'unknown' && s.agentState !== 'done'
  const level = hard ? 4 : !current ? 0 : high ? 3 : peak >= 100 ? 2 : peak >= 80 ? 1 : 0
  const intervention = level > 0 && !s.ignored && !s.managedByProjectRelay &&
    !s.warned && s.health !== 'braked' && (s.brakeUnavailable || !cfg.enabled || !!s.brakeReason)
  const t = translator(cfg.language)
  const label = hard ? t('已达上限') : level === 3 ? t('高水位') : level === 2 ? t('已到警戒线') :
    level === 1 ? t('接近警戒线') : ''
  return { rounds, tokens, peak, current, level, intervention, label }
}

// Keep peers in a deterministic order while usage and timers change.
export function windowPriority(s: MonitoredSession, cfg: GuardSettings, review = windowReview(s)): number {
  const risk = waterline(s, cfg, review)
  if (review.hard) return 0
  if (review.urgent || (risk.intervention && risk.level >= 2) || s.health === 'interrupted') return 1
  if (s.ignored || s.managedByProjectRelay) return 7
  if (s.health === 'stalled' || s.agentState === 'blocked' || s.incomplete) return 2
  if (s.warned || s.health === 'braked') return 3
  if (risk.level || runtimeIssues(s.runtime).length || s.priorAbnormal) return 4
  if (s.agentState === 'waiting' || review.unknown) return 5
  return 6
}

export function compareWindows(a: MonitoredSession, b: MonitoredSession, cfg: GuardSettings) {
  return windowPriority(a, cfg) - windowPriority(b, cfg) ||
    Number(a.agentState === 'done') - Number(b.agentState === 'done') ||
    a.project.localeCompare(b.project) || a.workspaceId.localeCompare(b.workspaceId) || a.key.localeCompare(b.key)
}

export function needsFollowUp(s: MonitoredSession) {
  return s.runtime?.rule !== 'general' && s.agentState === 'done' && s.roundStatus === 'below_minimum' && !s.ignored &&
    !s.incomplete && s.binding !== 'previous' && s.binding !== 'unknown' && !windowReview(s).hard
}

export type WindowRef = Pick<MonitoredSession,
  'key' | 'workspaceId' | 'terminalId' | 'sessionId' | 'agentState' | 'stateStartedAt' | 'lastEventAt' | 'reauthorization'> &
  { rolloutId: string | null }

export function windowRef(item: MonitoredSession): WindowRef {
  const { key, workspaceId, terminalId, sessionId, agentState, stateStartedAt, lastEventAt } = item
  return { key, workspaceId, terminalId, sessionId, agentState, stateStartedAt, lastEventAt, rolloutId: item.rolloutId ?? null,
    ...(item.reauthorization ? { reauthorization: item.reauthorization } : {}) }
}

export interface LaunchReceipt {
  surface?: 'chat' | 'terminal'
  chatId?: string
  fallback?: boolean
  instance?: string
  terminalCreated: boolean
  promptDelivered: boolean
  terminalId: string | null
}

export interface LaunchTaskResult extends LaunchReceipt {
  ok: boolean
  message: string
  snapshot: GuardSnapshot
}

export interface RelayRecord {
  id: string
  project: string
  workspaceId: string
  branch: string | null
  rounds: number
  contextTokens: number
  outcome: RelayOutcome
  handoffStatus: HandoffStatus
  relayedToTerminalId: string | null
  surface?: 'chat' | 'terminal'
  fallback?: boolean
  chainCount: number
  // Historical observations never borrow the current settings.
  relayLimit?: number
  stage?: number
  stageTotal?: number
  unconfirmedStage?: boolean
  completedAt: number
}

export interface GuardLogEntry {
  id: string
  at: number
  level: LogLevel
  project: string | null
  message: string
}

export interface WorkspaceOption {
  id: string
  name?: string
  path?: string
  dispatchStamp?: string
  label: string
  project: string
  branch: string | null
}

// The worker retains some ended cards in its action queue (e.g. dismissible
// interruptions). Counts and filters describe the cards, not queue membership.
export function windowCounts(items: readonly MonitoredSession[]) {
  let finishedCount = 0
  let ignoredCount = 0
  for (const item of items) {
    if (item.agentState === 'done') finishedCount++
    else if (item.ignored) ignoredCount++
  }
  return { activeCount: items.length - finishedCount, finishedCount, ignoredCount }
}

export interface GuardSummary {
  activeCount: number
  warningCount: number
  alertCount: number
  maxUsagePct: number
}

export type ComplianceReason = 'modelSwitch' | 'modelMismatch' | 'effortMismatch' | 'compacted' | 'missingTool' | 'overLimit' | 'error' |
  'interrupted' | 'priorAbnormal' | 'noTools' | 'unknownTool' | 'boundary' | 'fewUsers' | 'fewRounds' | 'fewBoth'

export const RECENT_LIMIT = 20
export const HISTORY_LIMIT = 50
export type ReasonCounts = Partial<Record<ComplianceReason, number>>
export interface ComplianceSample {
  startedAt: number | null
  reason: ComplianceReason | null
}

export interface LocalMetrics {
  cachePct: number | null
  tokensPerSecond: number | null
  // Strict history remains comparable with earlier versions.
  passed: number
  total: number
  failures: ReasonCounts
  samples: ComplianceSample[]
}

// Apply the optional local boundary *after* taking the recent window. Neither
// uncertain outcomes nor older sessions pull in replacements from the archive.
export function recentCompliance(samples: readonly ComplianceSample[], since = 0) {
  const failures: ReasonCounts = {}
  const uncertain: ReasonCounts = {}
  let passed = 0, missed = 0, unknown = 0, before = 0, undated = 0
  for (const { startedAt, reason } of samples) {
    if (since > 0 && startedAt === null) undated++
    else if (since > 0 && startedAt !== null && startedAt < since) before++
    else if (reason === null) passed++
    else if (reason === 'error' || reason === 'interrupted' || reason === 'priorAbnormal' ||
      reason === 'fewUsers' || reason === 'unknownTool' || reason === 'boundary') {
      unknown++
      uncertain[reason] = (uncertain[reason] ?? 0) + 1
    } else {
      missed++
      failures[reason] = (failures[reason] ?? 0) + 1
    }
  }
  const counted = passed + missed
  return { passed, missed, unknown, before, undated, counted, failures, uncertain,
    percent: counted ? Math.round(100 * passed / counted) : null }
}

// Desktop only. Never remove an authorization or a dispatch candidate from
// the worker just because the main list has stopped showing its card.
export const PANEL_GRACE_MS = 3 * 60_000

export function retireCard(s: MonitoredSession, now: number) {
  if (s.agentState !== 'done' || s.health === 'braked' || s.closing || (s.chain && !s.chain.issue && !s.detached)) return false
  if (s.detached && s.followUp) return true
  if (!s.stateStartedAt || now - s.stateStartedAt < PANEL_GRACE_MS) return false
  if (s.ignored || s.managedByProjectRelay) return true
  // Do not discard unresolved evidence or an error from an older worker
  // unless the separate review entry can carry it.
  if (!s.reviewId && (s.incomplete || s.health === 'interrupted' || s.chain?.issue || windowReview(s).urgent)) return false
  return true
}

export interface EndedReview {
  id: string
  at: number
  project: string
  reason: string
  suffix: string
  // Only attached by a fresh scan. Historical notices carry no controls.
  ref?: WindowRef
}

export interface GuardSnapshot {
  reviews?: EndedReview[]
  mobile?: 'off' | 'missing' | 'ready' | 'partial' | 'error'
  metrics?: LocalMetrics
  settings: GuardSettings
  active: MonitoredSession[]
  finished: MonitoredSession[]
  recent: RelayRecord[]
  logs: GuardLogEntry[]
  workspaces: WorkspaceOption[]
  summary: GuardSummary
  updatedAt: number
  /** Volatile publication order. Older workers and synthetic scenes may omit it. */
  order?: { instance: string; sequence: number }
  lastError: string | null
}

export const DEFAULT_SETTINGS: GuardSettings = {
  language: 'zh-CN',
  enabled: false,
  autoRelay: false,
  launchSurface: 'chat',
  mobileReport: true,
  ...RELAY_LIMITS,
  stallMinutes: 5,
  maxRelaysPerChain: 24,
  pollIntervalSec: 5,
  notifyOnEvents: true,
  strictModelAliases: '',
  defaultModel: 'gpt-6.3-astra',
  defaultEffort: 'xhigh'
}

declare module 'orca' {
  interface PluginRequests {
    'guard.snapshot': { output: GuardSnapshot }
    'guard.refresh': { output: GuardSnapshot }
    'guard.setSetting': {
      input: { key: keyof GuardSettings; value: string | number | boolean }
      output: GuardSnapshot
    }
    'guard.brake': {
      input: { key: string; sessionId?: string | null; stateStartedAt?: number }
      output: { ok: boolean; message: string; snapshot: GuardSnapshot }
    }
    'guard.reviewLock': { input: { ref: WindowRef; id: string }; output: { ticket: string } }
    'guard.unlock': { input: { ref: WindowRef; id: string; ticket: string }; output: GuardSnapshot }
    'guard.authorize': { input: { ref: WindowRef; plan: string }; output: GuardSnapshot }
    'guard.authorizeDirect': { input: { ref: WindowRef; ticket: string; scope: string; acceptance: string }; output: GuardSnapshot }
    'guard.stopChain': { input: { id: string }; output: GuardSnapshot }
    'guard.prepareCli': {
      input: { key: string; stateStartedAt: number }
      output: { ticket: string }
    }
    'guard.bindCli': {
      input: { ticket: string; thread: string }
      output: GuardSnapshot
    }
    'guard.locate': {
      input: WindowRef
      output: { focused: boolean; message: string }
    }
    'guard.dismissFollowUp': {
      input: WindowRef
      output: GuardSnapshot
    }
    'guard.acknowledgeReview': { input: { id: string }; output: GuardSnapshot }
    'guard.dismissInterrupted': {
      input: { key: string; lastEventAt: number; reviewId?: string }
      output: GuardSnapshot
    }
    'guard.toggleIgnore': {
      input: { key: string; ignored: boolean }
      output: GuardSnapshot
    }
    'guard.openHandoff': {
      input: { workspaceId: string }
      output: { opened: boolean }
    }
    'guard.dispatchHistory': { input: HistoryQuery; output: HistoryResult }
    'guard.dispatch': { input: DispatchRequest; output: DispatchResult }
    'guard.launchTask': {
      input: { workspaceId: string; taskPrompt: string } & TaskOptions
      output: LaunchTaskResult
    }
    'guard.clearHistory': {
      output: GuardSnapshot
    }
  }

  interface PluginPanelEvents {
    'guard.updated': GuardSnapshot
  }
}
