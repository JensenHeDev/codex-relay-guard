// Read-only local Codex session JSONL parser, rollout matcher, project-relay avoidance,
// HANDOFF.md classifier, and Pirten-compliant prompt builders.
import { checkInvocation } from './check-command'
import { observeShell, unfinishedCommand, type ShellHints } from './background'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { GuardSettings, HandoffStatus } from './protocol'
import { isStrictModel, observeRuntime, type ModelRule, type RuntimeFacts } from './runtime'
import { targetLabel, taskTarget, type LaunchTarget, type TaskPreset } from './launch'

import { AUDIT_EN, SECTIONS_EN, englishBrake, englishLaunch } from './english-prompts'

const AUDIT_HEADER = '【Codex Relay Guard 只读审计】'

export interface RolloutMeta {
  id?: string
  sessionId?: string
  source?: 'cli' | 'other'
  subagent?: boolean
  cwd?: string
  timestamp?: string
}

export interface RolloutMeter {
  runtime?: RuntimeFacts
  rounds: number
  userTurns: number
  brakeTurns: number
  userRoles: number
  instructionRoles: number
  programTools: number
  context: number
  meta: RolloutMeta | null
  toolCalls: number
  lastEventAt: number
  ended: boolean
  interrupted: boolean
  failed: boolean
  compacted: boolean
  abnormal: boolean
  unmatchedTools: number
  input: number
  cached: number
  output: number
  responseMs: number
  turnFailure: 'filtered' | 'error' | null
}

export interface HandoffEvaluation {
  status: HandoffStatus
  sectionsFound: string[]
  validHead: boolean
  project: string | null
  marker: string | null
}

const SECTION_SETS = [['当前进度', '已改文件', '验证结果', '下一步清单'], SECTIONS_EN] as const

export function normalizePath(input: string): string {
  if (!input) return ''
  const path = resolve(String(input)).replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? path.toLowerCase() : path
}

export function isWslOrRemotePath(input: string): boolean {
  const lower = String(input || '').trim().toLowerCase()
  return (
    lower.startsWith('\\\\wsl.localhost\\') ||
    lower.startsWith('\\\\wsl$\\') ||
    lower.startsWith('//wsl.localhost/') ||
    lower.startsWith('//wsl$/')
  )
}

export function defaultCodexHome(): string {
  return process.env.CODEX_HOME || join(homedir(), '.codex')
}

function classifyTurnFailure(error: unknown): 'filtered' | 'error' {
  if (!error || typeof error !== 'object') return 'error'
  const rawMessage = (error as { message?: unknown }).message
  if (typeof rawMessage !== 'string') return 'error'
  let body: { status?: unknown; error?: { code?: unknown; message?: unknown } } | null = null
  try {
    body = JSON.parse(rawMessage)
  } catch {
    return 'error'
  }
  const message = body?.error?.message
  if (
    body?.status === 400 &&
    body?.error?.code === 'invalid_request_error' &&
    typeof message === 'string' &&
    message.includes('疑似真实密钥/私钥/凭据') &&
    message.includes('已拦截未转发') &&
    message.includes('新开会话')
  ) {
    return 'filtered'
  }
  return 'error'
}

// A task spans many API responses. Incremental scans must preserve response boundaries.
export interface RolloutCursor extends RolloutMeter {
  counting: {
    shell?: ShellHints
    pending: Map<string, number>
    userSources: Set<'task' | 'item' | 'event'>
    lastTaskId?: string
    completedTask?: string
    grantMarker?: string
    previousGrant?: string
    grantConflict?: boolean
    grantTask?: string
    unauthorizedInput?: boolean
    grantTurn?: number
    launchTurn?: number
    launchTask?: string
    // Only derived facts from matching calls made after the current grant.
    work?: { pending: Record<string, 'edit' | 'check' | 'read'>; paired: number; changed: boolean; verified?: boolean }
    // Unlike lastEventAt, this excludes reconnects, repeated usage and metadata.
    progressAt?: number
    inputAt?: number
    taskAt?: number
    completedAt?: number
    launchId?: string
    readOnlyAudit?: boolean
    firstInputSeen?: boolean
    brakeCounted?: boolean
    guardMarker?: string
    guardTask?: string
    closedGuard?: string
    closedTask?: string
    followupTo?: string
    followupAt?: number
    usageSeen: boolean
    cumulative?: number
    replyOpen: boolean
    responseId?: string
    // Historical completion includes explicit final answers. It never authorizes a relay.
    closed: boolean
    startedAt?: number
    replyAt?: number
    returnedAt?: number
    recordId?: string
    recordTotal?: number
    awaitingSnapshot?: boolean
    pendingTokens?: number
    invalidLine?: boolean
  }
}

export function createEmptyMeter(): RolloutCursor {
  return {
    rounds: 0,
    userTurns: 0,
    brakeTurns: 0, userRoles: 0, instructionRoles: 0, programTools: 0,
    counting: { pending: new Map(), userSources: new Set(), usageSeen: false, replyOpen: false, closed: false },
    context: 0,
    meta: null,
    toolCalls: 0,
    lastEventAt: 0,
    ended: false,
    interrupted: false,
    failed: false,
    compacted: false,
    abnormal: false, unmatchedTools: 0,
    input: 0, cached: 0, output: 0, responseMs: 0,
    turnFailure: null
  }
}

function firstText(content: unknown): string {
  const value = Array.isArray(content) ? content[0] : content
  return (typeof value === 'string' ? value : typeof value?.text === 'string' ? value.text : '').trimStart()
}

function brakeInput(text: string) {
  return /^【Codex Relay Guard (?:(?:自动|手动|终极)刹车|Automatic stop|Manual stop|Final stop)｜[^\r\n]+】/.test(text) ||
    /^(?:接近本窗口交接预算|用户要求暂停接力)。请立即收尾，完成当前验证/.test(text)
}

// Inspect only the tool identifier or the orchestration wrapper's invocation.
// No tool arguments, user content or result bodies are retained.
function programmingCall(payload: Record<string, unknown>) {
  const name = String(payload.name ?? '')
  if (/^(?:(?:functions\.)?(?:apply_patch|exec_command|shell_command|shell|read_file|grep_files|list_dir|write_stdin)|(?:mcp__)?agy_fast(?:__|\.)(?:read_slices|quick_outline|apply_edits|batch_search|run_checks))$/.test(name)) return true
  if (!/^(?:functions\.)?exec$/.test(name)) return false
  const body = payload.input ?? payload.arguments
  return typeof body === 'string' && /\btools\.(?:exec_command|apply_patch|write_stdin|mcp__agy_fast__(?:read_slices|quick_outline|apply_edits|batch_search|run_checks))\s*\(/.test(body)
}

function workKind(payload: Record<string, unknown>): 'edit' | 'check' | 'read' {
  const name = String(payload.name ?? '')
  const input = String(payload.input ?? payload.arguments ?? '')
  const raw = input.slice(0, 32768)
  const wrapper = /^(?:functions\.)?exec$/.test(name)
  if (/^(?:mcp__)?agy_fast(?:__|\.)run_checks$/.test(name) ||
      (wrapper && /\btools\.mcp__agy_fast__run_checks\s*\(/.test(raw))) return 'check'
  if (/^(?:functions\.)?(?:shell_command|shell|exec_command)$/.test(name) ||
      (wrapper && /\btools\.exec_command\s*\(/.test(raw))) {
    if (input.length === raw.length && checkInvocation(raw, wrapper)) return 'check'
  }
  if (!/HANDOFF\.md/i.test(raw) && (/(?:^|[._])(?:apply_patch|apply_edits)$/.test(name) ||
      (wrapper && /\btools\.(?:apply_patch|mcp__agy_fast__apply_edits)\s*\(/.test(raw)))) return 'edit'
  return 'read'
}

// Classify bounded result metadata in memory. Never persist commands or output.
// An unfamiliar result cannot attest a successful check.
function successfulResult(output: unknown, edit = false) {
  if (typeof output !== 'string' || !output || output.length > 65536) return false
  let text = output.replace(/^Script completed\r?\n(?:Wall time: [^\r\n]+\r?\n)?Output:\s*/, '').trim()
  if (unfinishedCommand(text)) return false
  let exited = false
  if (text.startsWith('{')) {
    try {
      const result = JSON.parse(text)
      if (result.isError || result.ok === false || result.success === false || result.session_id != null) return false
      if ('exit_code' in result) {
        if (result.exit_code !== 0) return false
        exited = true
        text = typeof result.output === 'string' ? result.output : ''
      }
    } catch { return false }
  }
  if (unfinishedCommand(text) || /^(?:BUILD FAILED|# tests 0|# cancelled [1-9]|\s*FATAL\b)/im.test(text) ||
      /\b(?:Ran 0 tests?|no tests? (?:ran|collected|found)|collected 0 items|Tests run: 0|0 passed(?!,\s*[1-9])|no tests to run|tests are skipped)\b/i.test(text) ||
      /\b(?:failures|errors)\s*[:=]\s*[1-9]|\bBUILD FAILURE\b|\b[1-9]\d* (?:failed|errors?)\b/i.test(text) ||
      /exit(?:ed with)?[_ ]code["']?\s*[:=]?\s*-?[1-9]|"isError"\s*:\s*true|"ok"\s*:\s*false/i.test(text) ||
      /^not ok\b|^\s*(?:FAIL(?:ED)?|ERROR)\b|# fail [1-9]/im.test(text)) return false
  const summaries = [...text.matchAll(/^(?:Checks:\s*)?(\d+)\/(\d+) passed\b/gim)]
  if (summaries.length) return summaries.every(([, passed, total]) => +passed > 0 && +passed === +total)
  if (exited || /^(?:Chunk ID: [^\r\n]+\r?\n)?(?:Wall time: [^\r\n]+\r?\n)?(?:Process exited with code 0|exit[_ ]code\s*[:=]\s*0)\b/i.test(text)) return true
  return edit ? /(?:"success"\s*:\s*true|^Success\. Updated the following files|^Applied edits to [1-9])/im.test(text)
    : /^\s*[1-9]\d* passed\b/im.test(text)
}

function recordWork(c: RolloutCursor['counting'], payload: Record<string, unknown>, key: string,
  call: boolean, pending: number) {
  if (!c.work || typeof payload.call_id !== 'string' || !payload.call_id) return
  const kind = c.work.pending[key]
  if (call && !pending && !programmingCall(payload)) return
  if (!call && !kind) return
  // A cursor can be cloned for a speculative incremental read.
  const w = c.work = { ...c.work, pending: { ...c.work.pending } }
  if (call && !pending) w.pending[key] = workKind(payload)
  else {
    delete w.pending[key]
    if (call || pending !== 1) return
    w.paired++
    if (kind === 'check') w.verified = successfulResult(payload.output)
    if (kind === 'edit') {
      w.changed ||= successfulResult(payload.output, true)
      w.verified = undefined
    }
  }
}

function isUserInput(content: unknown): boolean {
  // Older rollouts may only have role markers. Codex also wraps project and
  // environment instructions in user-role items before the actual request.
  if (content === undefined) return true
  const parts = Array.isArray(content) ? content : [content]
  return parts.some((part) => {
    if (part?.type === 'input_image') return true
    const text = typeof part === 'string' ? part : part?.text
    return typeof text === 'string' && text.trim() !== '' &&
      !/^(?:# AGENTS\.md instructions\b|<(?:environment_context|instructions|permissions|system|developer|subagent_notification|turn_aborted|skill|collaboration_mode)\b)/i.test(text.trimStart())
  })
}

function startResponse(meter: RolloutCursor, timestamp: number): void {
  const c = meter.counting
  c.startedAt = timestamp > 0 ? timestamp : undefined
  c.replyAt = c.returnedAt = undefined
}

function markProgress(meter: RolloutCursor, at: number) {
  if (Number.isFinite(at) && at > (meter.counting.progressAt ?? 0)) meter.counting.progressAt = at
}

function observeUserTurn(meter: RolloutCursor, source: 'task' | 'item' | 'event', timestamp: number, content?: unknown): void {
  const c = meter.counting
  markProgress(meter, timestamp)
  if (source !== 'task' && Number.isFinite(timestamp) && timestamp > 0) c.inputAt = timestamp
  // A submission can appear in three streams. Pair only adjacent representations,
  // so a missing stream in a later turn cannot hide a real follow-up.
  if (c.userSources.has(source)) c.userSources.clear()
  if (!c.userSources.size) {
    meter.userTurns++
    c.brakeCounted = false
    c.taskAt = timestamp > 0 ? timestamp : undefined
    c.completedAt = undefined
  }
  if (source !== 'task') {
    const first = Array.isArray(content) ? content[0] : content
    const text = typeof first === 'string' ? first : first?.text
    if (typeof text === 'string') {
      // Only a standalone Guard header in the first real submission can
      // identify a launch. Never search assistant text, tool output or quotes.
      if (!c.firstInputSeen && meter.userTurns === 1) {
        c.launchId = /^【Codex Relay Guard (?:启动标记|Launch ID)｜([\da-f-]{36})】\r?\n【[^\r\n]+(?:自动接力窗口|接力规范任务|Relay window|Guarded task)｜Codex Relay Guard】\r?\n/.exec(text)?.[1]
        // This header can only restrict writing. It never grants delivery authority.
        if (c.launchId) {
          c.launchTurn = meter.userTurns
          c.launchTask = c.lastTaskId
          c.work = { pending: {}, paired: 0, changed: false }
        }
        if (c.launchId && [AUDIT_HEADER, AUDIT_EN].includes(text.split(/\r?\n/, 3)[2])) c.readOnlyAudit = true
      }
      const grant = /^【Codex Relay Guard (?:本次授权|Authorization)｜([\da-f-]{36})】\r?\n/.exec(text)?.[1]
      if (grant) {
        // A replacement grant has a new marker. The worker must also prove
        // its exact predecessor. Duplicate or competing inputs stay fenced.
        if (grant !== c.grantMarker) {
          if (c.grantMarker && c.grantTurn === meter.userTurns) c.grantConflict = true
          c.previousGrant = c.grantMarker
          c.grantMarker = grant
          c.grantTask = c.lastTaskId
          c.grantTurn = meter.userTurns
          c.unauthorizedInput = false
          c.work = { pending: {}, paired: 0, changed: false }
        } else if (c.grantTurn !== meter.userTurns) c.grantConflict = c.unauthorizedInput = true
      } else if ((c.launchId || c.grantMarker) && c.firstInputSeen && !brakeInput(text.trimStart()) &&
          !(c.launchTurn === meter.userTurns && ['启动标记', 'Launch ID'].some(label => text.startsWith('【Codex Relay Guard ' + label + '｜' + c.launchId + '】'))))
        c.unauthorizedInput = true
      if (brakeInput(text.trimStart())) {
        if (!c.brakeCounted) meter.brakeTurns++
        c.brakeCounted = true
        c.guardTask = c.lastTaskId
        c.guardMarker = /<!-- codex-relay-guard: ([\da-f-]{36}) -->/.exec(text)?.[1]
        c.closedGuard = c.followupTo = undefined
      } else if (text.trim() && c.closedGuard && c.lastTaskId && c.closedTask !== c.lastTaskId &&
          c.taskAt && timestamp >= c.taskAt && !/^【(?:Codex Relay Guard|[^\n】]+｜Codex Relay Guard】)/.test(text.trimStart())) {
        c.followupTo = c.closedGuard
        c.followupAt = c.taskAt
      }
    }
    if (c.work && (typeof text !== 'string' || (Array.isArray(content) && content.slice(1).some(part =>
        part?.type === 'input_image' || part?.text?.trim())))) c.unauthorizedInput = true
    c.firstInputSeen = true
  }
  c.userSources.add(source)
  // Some resumed logs omit task_started. A previous completion cannot authorize
  // a relay or suppress braking the new request.
  meter.ended = false
  c.closed = false
  c.awaitingSnapshot = false
  startResponse(meter, timestamp)
  c.replyOpen = false
  c.responseId = undefined
}

function positiveCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

interface TokenUsage {
  total_tokens?: unknown
  input_tokens?: unknown
  cached_input_tokens?: unknown
  output_tokens?: unknown
  reasoning_output_tokens?: unknown
}

// Current Codex writes token_usage_record at response completion, then the
// tool result, then a token_count snapshot of the SAME response. Older logs
// may only have the latter two. In that case time up to the call itself.
function timeOutput(meter: RolloutCursor, tokens: TokenUsage | undefined, timestamp: number): void {
  const c = meter.counting
  const end = c.returnedAt === undefined ? timestamp : c.replyAt
  const elapsed = (end ?? NaN) - (c.startedAt ?? NaN)
  startResponse(meter, c.returnedAt ?? timestamp)

  const output = tokens?.output_tokens
  const reasoning = tokens?.reasoning_output_tokens === undefined ? 0 : tokens.reasoning_output_tokens
  if (!positiveCount(output) || !(reasoning === 0 || positiveCount(reasoning)) || reasoning >= output) return
  const visible = output - reasoning
  // Reject batched timestamps, idle gaps and implausible bursts, never clamp.
  if (!(elapsed >= 500 && elapsed <= 5 * 60_000) || visible * 1000 > elapsed * 500) return
  meter.output += visible
  meter.responseMs += elapsed
}

function observeRecord(meter: RolloutCursor, payload: Record<string, unknown>, timestamp: number): void {
  const c = meter.counting
  const id = typeof payload.response_id === 'string' ? payload.response_id : undefined
  const total = (payload.thread_token_usage as TokenUsage | undefined)?.total_tokens
  const tokens = payload.usage as TokenUsage | undefined
  if (!positiveCount(tokens?.output_tokens) || (id && id === c.recordId)) return
  if (positiveCount(total) && total <= Math.max(c.recordTotal ?? 0, c.cumulative ?? 0)) return
  markProgress(meter, timestamp)
  c.recordTotal = positiveCount(total) ? total : undefined
  c.recordId = id
  c.awaitingSnapshot = true
  c.pendingTokens = positiveCount(tokens.total_tokens) ? tokens.total_tokens : undefined
  timeOutput(meter, tokens, timestamp)
}

function observeUsage(meter: RolloutCursor, info: unknown, timestamp: number): void {
  const usage = info as {
    last_token_usage?: TokenUsage
    total_token_usage?: { total_tokens?: unknown }
  } | null
  const last = usage?.last_token_usage?.total_tokens
  const total = usage?.total_token_usage?.total_tokens
  if (positiveCount(last)) meter.context = Math.max(meter.context, last)
  if (!positiveCount(last) && (last !== undefined || !positiveCount(total))) return

  // Codex can re-emit the previous cumulative snapshot on a rate-limit update.
  // Equal per-response sizes alone are NOT duplicates.
  const c = meter.counting
  if (positiveCount(total)) {
    if (total === c.cumulative) return
    c.cumulative = total
  }
  markProgress(meter, timestamp)
  c.userSources.clear()
  meter.rounds = c.usageSeen ? meter.rounds + 1 : 1
  c.usageSeen = true
  const tokens = usage?.last_token_usage
  const input = tokens?.input_tokens
  const cached = tokens?.cached_input_tokens
  if (positiveCount(input) && (cached === 0 || positiveCount(cached)) && cached <= input) {
    meter.input += input
    meter.cached += cached
  }
  // Keep cache accounting and the guard's round counter on the original stream.
  const covered = positiveCount(total) && c.recordTotal !== undefined
    ? total <= c.recordTotal : c.awaitingSnapshot
  if (!covered) timeOutput(meter, tokens, timestamp)
  c.awaitingSnapshot = false
}

export function observeRolloutEvent(meter: RolloutCursor, event: Record<string, unknown>): void {
  const tsRaw = event.timestamp
  const ts = typeof tsRaw === 'string' ? Date.parse(tsRaw) : typeof tsRaw === 'number' ? tsRaw : NaN
  if (Number.isFinite(ts) && ts > meter.lastEventAt) meter.lastEventAt = ts

  const type = event.type
  const payload =
    event.payload && typeof event.payload === 'object'
      ? (event.payload as Record<string, unknown>)
      : {}

  if (type === 'turn_context' || type === 'token_usage_record' || (type === 'session_meta' && !meter.meta)) {
    meter.runtime = observeRuntime(meter.runtime, type, payload, ts)
  }
  if (type === 'session_meta' && !meter.meta) {
    // A fork can replay the parent's session_meta after its own header.
    const source = payload.source
    meter.meta = {
      id: typeof payload.id === 'string' ? payload.id : undefined,
      sessionId: typeof payload.session_id === 'string' ? payload.session_id : undefined,
      source: source === 'cli' ? 'cli' : source == null ? undefined : 'other',
      subagent: source === 'subagent' || payload.thread_source === 'subagent' ||
        !!(source && typeof source === 'object' && 'subagent' in source) || !!payload.parent_thread_id,
      cwd: typeof payload.cwd === 'string' ? payload.cwd : undefined,
      timestamp: typeof payload.timestamp === 'string' ? payload.timestamp : undefined
    }
    return
  }

  if (type === 'token_usage_record') {
    observeRecord(meter, payload, ts)
    return
  }

  if (type === 'response_item') {
    const itemType = payload.type
    const c = meter.counting
    const tool = itemType === 'function_call' || itemType === 'custom_tool_call' || itemType === 'web_search_call'
    const assistant = itemType === 'message' && payload.role === 'assistant'
    // Keep the original function/custom-call signal for relay eligibility.
    const call = itemType === 'function_call' || itemType === 'custom_tool_call'
    const result = itemType === 'function_call_output' || itemType === 'custom_tool_call_output'
    if (call || result) {
      // Parallel tools may finish out of order. Never let a foreign or duplicate
      // result close another call. Older logs pair anonymous calls only by kind.
      const kind = String(itemType).replace(/_output$/, '')
      const key = kind + ':' + (typeof payload.call_id === 'string' ? payload.call_id : '')
      const pending = c.pending.get(key) ?? 0
      c.shell = observeShell(c.shell, payload, key, call, pending)
      recordWork(c, payload, key, call, pending)
      if (call) {
        meter.toolCalls++
        if (programmingCall(payload)) meter.programTools++
        meter.unmatchedTools++
        c.pending.set(key, pending + 1)
      } else if (pending) {
        meter.unmatchedTools--
        if (pending === 1) c.pending.delete(key)
        else c.pending.set(key, pending - 1)
      }
    }
    if (assistant || tool || result || itemType === 'reasoning') markProgress(meter, ts)
    if (assistant || tool || itemType === 'reasoning') meter.ended = false
    if (assistant || tool) {
      c.userSources.clear()
      if (c.returnedAt !== undefined) startResponse(meter, c.returnedAt)
      c.replyAt = ts
      c.closed = assistant && payload.phase === 'final_answer' &&
        (payload.status == null || payload.status === 'completed')
    }
    if (itemType === 'reasoning') c.closed = false
    if (itemType === 'message' && payload.role === 'user') {
      const input = firstText(payload.content)
      if (isUserInput(payload.content)) {
        if (payload.content !== undefined && !brakeInput(input)) meter.userRoles++
        observeUserTurn(meter, 'item', ts, payload.content)
      } else if (!c.firstInputSeen && !meter.rounds && !meter.instructionRoles &&
          /^# AGENTS\.md instructions\b/i.test(input) && /<INSTRUCTIONS>\s*\S[\s\S]*<\/INSTRUCTIONS>/i.test(input)) {
        meter.instructionRoles++
        meter.userRoles++
      }
    } else if (result) {
      if (c.replyAt !== undefined) c.returnedAt = ts
      else startResponse(meter, ts)
      c.replyOpen = false
      c.responseId = undefined
    } else if (!c.usageSeen && (assistant || tool)) {
      // Without usage, group introductory text and parallel calls until a
      // result or a new assistant reply. An explicit response ID takes priority.
      const id = typeof payload.response_id === 'string' ? payload.response_id : undefined
      const startsReply = id && c.responseId ? id !== c.responseId : assistant || !c.replyOpen
      if (startsReply) meter.rounds++
      c.replyOpen = true
      c.responseId = id
    }
    return
  }

  if (type === 'event_msg') {
    const msgType = payload.type
    if (msgType === 'task_started' || msgType === 'task_complete' || msgType === 'turn_aborted') {
      meter.runtime = observeRuntime(meter.runtime, msgType, payload, ts)
    }
    if (msgType === 'agent_message' || msgType === 'agent_reasoning' ||
        msgType === 'exec_command_begin' || msgType === 'exec_command_end' ||
        msgType === 'patch_apply_end' || msgType === 'mcp_tool_call_end') markProgress(meter, ts)
    if (msgType === 'token_count') {
      observeUsage(meter, payload.info, ts)
    }
    if (msgType === 'user_message' && isUserInput(payload.message)) {
      observeUserTurn(meter, 'event', ts, payload.message)
    }
    if (msgType === 'task_started') {
      const id = typeof payload.turn_id === 'string' ? payload.turn_id : undefined
      if (!id || id !== meter.counting.lastTaskId) {
        meter.counting.shell = undefined
        meter.counting.followupTo = undefined
        meter.counting.followupAt = undefined
        observeUserTurn(meter, 'task', ts)
      }
      meter.counting.lastTaskId = id
      meter.ended = false
      meter.interrupted = false
      meter.failed = false
      meter.turnFailure = null
    }
    if (msgType === 'task_complete' || msgType === 'turn_aborted') {
      meter.counting.userSources.clear()
      meter.counting.closed = true
      meter.counting.completedAt = ts > 0 ? ts : undefined
      meter.counting.completedTask = typeof payload.turn_id === 'string' ? payload.turn_id : undefined
      startResponse(meter, 0)
      meter.counting.replyOpen = false
      meter.counting.responseId = undefined
    }
    if (msgType === 'turn_aborted') {
      meter.ended = false
      meter.interrupted = true
      meter.counting.guardMarker = undefined
      meter.abnormal = true
    }
    if (msgType === 'task_complete' && !meter.interrupted) {
      if (payload.error != null) {
        meter.counting.guardMarker = undefined
        meter.ended = false
        meter.abnormal = true
        meter.turnFailure = classifyTurnFailure(payload.error)
      } else if (!meter.turnFailure) {
        meter.ended = true
        const c = meter.counting
        if (c.guardMarker && c.guardTask === c.lastTaskId && c.lastTaskId &&
            (!payload.turn_id || payload.turn_id === c.lastTaskId)) {
          c.closedGuard = c.guardMarker
          c.closedTask = c.lastTaskId
          c.guardMarker = undefined
        }
      }
    }
    if (msgType === 'context_compacted' || msgType === 'compacted') {
      meter.compacted = true
    }
    if (msgType === 'error') {
      meter.abnormal = meter.failed = true
    }
    return
  }

  if (type === 'compacted' || type === 'context_compacted') {
    meter.compacted = true
  }
}

export function observeLine(cursor: RolloutCursor, line: string): boolean {
  if (!line.trim()) return true
  try {
    const value = JSON.parse(line)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    observeRolloutEvent(cursor, value)
    return true
  } catch {
    return false
  }
}

export async function isManagedByProjectRelay(workspacePath: string, _sessionId?: string | null): Promise<boolean> {
  if (!workspacePath) return false
  const relayDir = join(workspacePath, '.codex-relay')
  try {
    await stat(join(relayDir, 'running'))
  } catch (error) {
    return (error as { code?: string }).code !== 'ENOENT'
  }
  try {
    return JSON.parse(await readFile(join(relayDir, 'state.json'), 'utf8'))?.status !== 'complete'
  } catch {
    return true
  }
}

export async function getHandoffMtime(workspacePath: string): Promise<number> {
  try {
    return (await stat(join(workspacePath, 'HANDOFF.md'))).mtimeMs
  } catch {
    return 0
  }
}

export async function readWorkspaceHandoff(workspacePath: string): Promise<HandoffEvaluation | null> {
  try {
    return evaluateHandoffText(await readFile(join(workspacePath, 'HANDOFF.md'), 'utf8'))
  } catch {
    return null
  }
}

export function evaluateHandoffText(text: string): HandoffEvaluation {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/)
  const head = /^#\s+(.+?)\s+([1-9]\d*)\/([1-9]\d*)\s+(DONE|CONTINUE|BLOCKED)$/.exec(lines[0].trim())
  const validHead = Boolean(head && Number(head[2]) <= Number(head[3]))
  const markers = lines.map((line) => /^<!-- codex-relay-guard: ([\da-f-]+) -->$/.exec(line.trim()))
    .filter((match) => match !== null)
  const sectionsFound: string[] = []
  const headers = lines.map(x => x.trim()).filter(x => /^##\s/.test(x))
  const required = SECTION_SETS.find(set => headers.length === set.length &&
    set.every((heading, i) => headers[i] === '## ' + heading))
  for (const heading of required ?? []) {
    const at = lines.findIndex((line) => line.trim() === `## ${heading}`)
    if (at < 0) continue
    const body = lines.slice(at + 1).find((line) => line.trim() && !line.trim().startsWith('<!--'))
    if (body && !/^#/.test(body.trim())) {
      sectionsFound.push(heading)
    }
  }

  return {
    status: validHead && head ? (head[4] as HandoffStatus) : 'NONE',
    project: validHead && head ? head[1] : null,
    marker: markers.length === 1 ? markers[0]?.[1] ?? null : null,
    sectionsFound,
    validHead
  }
}

export const CLOSE_TOOLS = '先取得每次已发工具调用的对应回执，不强行中断。已返回后台运行标识的命令无需等到退出，禁止反复轮询或重跑。短命令至多再做一次短时确认。未见最终结果要注明验证待核实、后续核对方法和并发风险，不得报通过或写 DONE。可能继续修改工作区且无法安全接续时标为 BLOCKED。'

export function buildBrakePrompt(
  rounds: number,
  contextTokens: number,
  project: string,
  reason: 'auto' | 'manual' | 'final',
  marker?: string,
  rule: ModelRule = 'unknown',
  readOnlyAudit = false,
  language: GuardSettings['language'] = 'zh-CN'
): string {
  const contextK = Math.round(contextTokens / 1000)
  if (language === 'en') return englishBrake(rounds, contextK, project, reason, marker, rule, readOnlyAudit)
  const header =
    reason === 'final'
      ? `【Codex Relay Guard 终极刹车｜${project}】续发后已达最后防线（${rounds} 轮 / ${contextK}K）。`
      : reason === 'manual'
      ? `【Codex Relay Guard 手动刹车｜${project}】用户要求提前收尾并交接（当前 ${rounds} 轮 / ${contextK}K 上下文）。`
      : `【Codex Relay Guard 自动刹车｜${project}】当前窗口已达到安全阈值（${rounds} 轮 / ${contextK}K 上下文）。`
  const stop = [
    header,
    CLOSE_TOOLS + '本提醒只用于安全收尾，不代表用户追加需求。',
    '立即停止开发、新增测试或重复编译。' + (rule === 'general' ? '' : '请勿执行 /compact 或切换模型。')
  ]
  if (readOnlyAudit) return [...stop,
    '只读审计到此结束。仅在对话中汇报发现、证据和未覆盖范围，禁止写入任何文件或自行开窗。',
    ...(marker ? [`<!-- codex-relay-guard: ${marker} -->`] : [])
  ].join('\n')
  return [
    ...stop,
    '只读任务仅在对话中汇报后结束，禁止写文件。其他任务请在 1～2 次调用内完成以下交接。',
    `1. 将当前进度、已改文件、验证结果与下一步清单写入根目录 HANDOFF.md（首行严格写为 # ${project} 1/1 CONTINUE；若已全部完成写 DONE，遇阻塞写 BLOCKED）。`,
    ...(marker ? [`首行下方单独一行原样写入交接标记 <!-- codex-relay-guard: ${marker} -->，替换旧标记。`] : []),
    '四节分别使用 ## 当前进度、## 已改文件、## 验证结果、## 下一步清单 作为标题，每节填写实质内容。',
    reason === 'final'
      ? '2. 仅写交接并简短汇报，随后自然结束。请勿自行开窗、继续发消息、压缩或强行中断进程。此轮留待人工复核。'
      : '2. 写完 HANDOFF.md 后简短汇报并立刻结束本轮回复，不要继续调用工具，等待自动开新窗口接力。'
  ].join('\n')
}

function launchGuidance(settings: GuardSettings, target: LaunchTarget, audit: boolean, planFirst = false): string[] {
  const strict = isStrictModel(target.model, settings.strictModelAliases)
  const request = `启动请求为 ${targetLabel(target)}。`
  return [
    request + (strict ? '严格保护固定 xhigh，禁止 /compact 或中途切换模型。' : ''),
    ...(planFirst ? [
      '首轮只做必要的只读了解，结合已有交接与当前目标，给出可执行方案、关键取舍、推荐理由及验收范围。',
      '先汇报并结束首轮，等待用户确认或修订方案后再' + (audit ? '开展只读审计并汇报。' : '实施与验收。确认前不改文件，不运行构建或测试。')
    ] : [
      '遵循用户明确指定的步骤和确认要求。默认可直接推进，' +
        (audit ? '完成只读审计并汇报。' : '在授权范围内完成任务、验证并汇报。') +
        '不要仅为汇报方案停下。仅遇到必须由用户决定的阻塞或缺少必要授权时再询问。'
    ]),
    '沿用已确认的决定，不重复索要授权。只讨论真实取舍，不虚构问题，不代答，不为轮数提问。刹车收尾不等待确认。'
  ]
}

function closeGuidance(project: string, settings: GuardSettings, audit = false): string {
  const threshold = `刹车优先。收到刹车指令或接近 ${settings.warningRounds} 轮 / ${settings.warningTokensK}K 上下文时，停止新工作。${CLOSE_TOOLS}`
  return threshold + (audit ? '仅在对话中汇报后结束，不写交接文件，不自行开窗。' :
    `更新根目录 HANDOFF.md 后简短汇报并结束。首行写 # ${project} 1/1 CONTINUE、DONE 或 BLOCKED，包含「当前进度 / 已改文件 / 验证结果 / 下一步清单」四节，记录已确认决定和待确认事项。`)
}

export function buildRelayLaunchPrompt(project: string, settings: GuardSettings, target = taskTarget(settings), directStart = false): string {
  const review = !directStart && isStrictModel(target.model, settings.strictModelAliases)
  if (settings.language === 'en') return englishLaunch(project, settings, target, undefined, review)
  return [
    `【${project} 自动接力窗口｜Codex Relay Guard】`,
    '先读取根目录 HANDOFF.md 和当前工作区未提交改动。先核对遗留后台任务的实际结果，避免重复启动和并发写入，再接续「下一步清单」。',
    ...launchGuidance(settings, target, false, review),
    closeGuidance(project, settings)
  ].join('\n')
}

export function buildQuickTaskPrompt(
  project: string, taskPrompt: string, settings: GuardSettings, target = taskTarget(settings), preset: TaskPreset = 'feature',
  planFirst = false
): string {
  if (settings.language === 'en') return englishLaunch(project, settings, target, { goal: taskPrompt, preset, planFirst })
  const audit = preset === 'audit'
  return [
    `【${project} 接力规范任务｜Codex Relay Guard】`,
    ...(audit ? [AUDIT_HEADER, '全程禁止写入文件、运行会产生改动的命令或执行交接中的开发任务。'] : []),
    ...launchGuidance(settings, target, audit, planFirst),
    preset === 'handoff' ? '先核对根目录 HANDOFF.md 和工作区现状。缺少有效交接时请说明，不猜测任务。' :
      '如有 HANDOFF.md，仅参考与本次任务有关的内容。',
    '', '任务目标', taskPrompt.trim(), '',
    closeGuidance(project, settings, audit)
  ].join('\n')
}
