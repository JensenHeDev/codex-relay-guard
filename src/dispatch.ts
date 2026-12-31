// Shared, local-only decisions. The panel can suggest a route. Only the worker
// has live workspace, rollout and Chat evidence to actually use it.
import { PIRTEN_LIMITS, RELAY_LIMITS, reachedWarning, waterline, type GuardSnapshot, type MonitoredSession, type WorkspaceOption } from './protocol'

export interface DispatchRequest {
  prompt: string
  workspaceId: string
  manual: boolean
  planFirst?: boolean
  stamp: string
  route: string // "new" or a specific settled turn
}

export type DispatchResult = {
  status: 'sent' | 'blocked' | 'unknown'
  message: string
  snapshot: GuardSnapshot
}

const fold = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\\/g, '/').trim()

// Compare literal identifiers, including inside paths and beside Chinese prose.
// A shorter repo must not steal "demo-web", "demo_api" or "demo.js".
function mentions(text: string, raw: string) {
  const name = fold(raw)
  if (!name || !/[\p{L}\p{N}]/u.test(name)) return false
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
    const end = i + name.length
    if (/[a-z0-9_.-]/.test(text[i - 1] ?? '') || /[a-z0-9_-]/.test(text[end] ?? '')) continue
    if (text[end] === '.' && /[a-z0-9_-]/.test(text[end + 1] ?? '') &&
        !/^\.git(?![a-z0-9_.-])/.test(text.slice(end, end + 5))) continue
    return true
  }
  return false
}

export function matchWorkspaces(prompt: string, workspaces: readonly WorkspaceOption[]) {
  const text = fold(prompt)
  return workspaces.filter(w => {
    const dir = w.path?.replace(/[\\/]+$/, '').split(/[\\/]/).pop()
    // A worktree often uses its branch as a display name. "main" alone
    // does not identify the project that owns it.
    const alias = (s?: string) => s && (!w.branch || fold(s) !== fold(w.branch)) && mentions(text, s)
    return mentions(text, w.project) || alias(w.name) || alias(dir)
  })
}

export function matchesDestination(request: DispatchRequest, workspaces: readonly WorkspaceOption[]) {
  const hits = matchWorkspaces(request.prompt, workspaces)
  return hits.length === 1 ? hits[0].id === request.workspaceId : request.manual === true
}

export function nearLimit(card: MonitoredSession, settings: GuardSnapshot['settings']) {
  // Finished cards intentionally have no live warning badge. Keep the raw
  // ratios here so a completed high-context turn is never offered for reuse.
  const { peak } = waterline(card, settings)
  return peak >= 80 || reachedWarning(card.rounds, card.contextTokens, RELAY_LIMITS) || !!card.pendingLimit
}

export function dispatchAdvice(snapshot: GuardSnapshot, workspaceId: string) {
  const cards = [...snapshot.active, ...snapshot.finished].filter(s => s.workspaceId === workspaceId)
  const busy = cards.filter(s => s.agentState === 'working')
  const waiting = cards.filter(s => s.agentState === 'blocked' || s.agentState === 'waiting')
  const high = cards.filter(s => nearLimit(s, snapshot.settings))
  const protectedWorkspace = cards.some(s => !s.detached && (s.managedByProjectRelay || s.chain && !s.chain.issue))
  const candidates = cards.filter(s => s.followUp && s.dispatchTicket && s.agentState === 'done' &&
    !s.terminalId && !s.detached && (s.binding === 'host' || s.binding === 'launch') &&
    s.health === 'normal' && !s.ignored && !s.warned && !s.compacted && !s.chain && !s.incomplete &&
    !s.missingTools && !s.priorAbnormal && !s.brakeTurns && s.rounds > 0 && s.contextTokens > 0 &&
    s.rounds < PIRTEN_LIMITS.minRounds && !high.includes(s))
  const detached = cards.filter(s => s.detached)
  const terminals = cards.filter(s => s.followUp && !s.detached && s.terminalId)
  const unverified = cards.filter(s => !s.detached && !terminals.includes(s) && (s.incomplete ||
    s.binding === 'previous' || s.binding === 'unknown' || s.binding === 'observed' ||
    s.health === 'interrupted' || (s.followUp && !candidates.includes(s) && !high.includes(s))))
  const available = !snapshot.lastError && !protectedWorkspace
  const choices = available && !busy.length && !waiting.length ? candidates : []
  const suggested = choices.length > 1 ? '' : choices[0]?.dispatchTicket ?? 'new'
  return { available, protectedWorkspace, busy, waiting, high, unverified, choices, suggested,
    detached, terminals, deferred: candidates.length - choices.length }
}

export const MAX_PROMPT = 2000
export function validPrompt(text: string) {
  return typeof text === 'string' && !!text.trim() && text.length <= MAX_PROMPT && !text.includes('\0')
}
