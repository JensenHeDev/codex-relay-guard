import { translator } from './messages'
import type { Language } from './protocol'
// Only explicit structured rollout fields are evidence. Never infer a model
// from prompt text, the workspace, or a provider's name.
export type ModelRule = 'strict' | 'general' | 'unknown'
export type RuntimeEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

// Captured from the successful launch, then pinned once the independent
// Chat/CLI binding is verified. A marker in prompt text alone grants nothing.
export interface LaunchExpectation {
  // Prompt preference only, never delivery authority.
  directStart?: true
  model: string
  effort?: RuntimeEffort
  thread?: string
  identity?: string
}

export interface RuntimeFacts {
  model?: string
  effort?: RuntimeEffort
  models: string[]
  pirten?: boolean
  // A new task (including the brake itself) can end without new model data.
  // Retain the most recent observed pair for relay only, never as current usage.
  previousSelection?: { model: string; effort?: RuntimeEffort }
  lastEffort?: RuntimeEffort
  effortChanged?: boolean
  nonXhigh?: boolean
  overflow?: boolean
  completedMs?: number
  activeSince?: number
  turnId?: string
  evidenceAt?: number
  responseModel?: boolean
}

export function modelName(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  const name = value.trim()
  if (!/^[a-z0-9][a-z0-9._/-]{0,63}$/i.test(name) || /(?:^|\/)(?:sk-|ghp_|github_pat_)/i.test(name) ||
      name.split('/').some(part => !part || part === '.' || part === '..')) return
  return name
}

export function runtimeEffort(value: unknown): RuntimeEffort | undefined {
  if (typeof value !== 'string') return
  const label = value.trim().toLowerCase()
  return /^(none|minimal|low|medium|high|xhigh|max)$/.test(label) ? label as RuntimeEffort : undefined
}

// Aliases extend the strict family by exact model ID. Arbitrary regular
// expressions or prefixes cannot silently turn a future 6.30 into a 6.3.
export function isStrictModel(name: string, aliases = ''): boolean {
  const id = modelName(name)?.toLowerCase()
  return !!id && (/(?:^|\/)gpt-6\.3(?:$|[-_])/.test(id) ||
    aliases.split(/[,，\s]+/).some(a => modelName(a)?.toLowerCase() === id))
}

export function assessRuntime(facts: RuntimeFacts | undefined, aliases = '', expectedModel?: string,
  expectedEffort?: RuntimeEffort) {
  const expected = modelName(expectedModel)
  const actual = facts?.model
  const models = facts?.models ?? []
  const strict = !!facts?.overflow || models.some(m => isStrictModel(m, aliases)) ||
    !!(expected && isStrictModel(expected, aliases))
  const rule: ModelRule = strict || facts?.pirten ? 'strict' : actual || models.length ? 'general' : 'unknown'
  const switched = !!facts?.overflow || models.length > 1
  const modelMismatch = !!expected && models.some(m => m.toLowerCase() !== expected.toLowerCase())
  const effortMismatch = strict ? !!facts?.nonXhigh : !!(expectedEffort && facts?.lastEffort &&
    (facts.effortChanged || facts.lastEffort !== expectedEffort))
  return { rule, switched, modelMismatch, effortMismatch, redline: rule === 'strict' && (switched || modelMismatch || effortMismatch) }
}

export type RuntimeSummary = ReturnType<typeof assessRuntime> & {
  model?: string
  effort?: RuntimeEffort
  expectedModel?: string
  expectedEffort?: RuntimeEffort
  effortChanged?: boolean
  elapsedMs: number | null
  cachePct: number | null
}

export function runtimeSummary(meter: { runtime?: RuntimeFacts; input: number; cached: number },
  now: number, aliases: string, expected?: LaunchExpectation): RuntimeSummary {
  const facts = meter.runtime
  return {
    ...assessRuntime(facts, aliases, expected?.model, expected?.effort),
    ...runtimeStats(meter, now),
    model: modelName(facts?.model), effort: runtimeEffort(facts?.effort),
    expectedModel: modelName(expected?.model), expectedEffort: runtimeEffort(expected?.effort),
    effortChanged: facts?.effortChanged
  }
}

// Shared copy is deliberately fixed. Even a malformed restored card cannot
// insert free-form labels, command arguments or paths into a phone alert.
const issueLabels = {
  switched: '曾切换模型', model: '曾偏离启动模型', strictEffort: '曾偏离 xhigh',
  effort: '曾偏离启动档位', changed: '推理档位已变更'
} as const

export function runtimeNotices(r: RuntimeSummary, language: Language) {
  const keys: (keyof typeof issueLabels)[] = []
  if (r.switched) keys.push('switched')
  if (r.modelMismatch) keys.push('model')
  if (r.effortMismatch) keys.push(r.rule === 'strict' ? 'strictEffort' : 'effort')
  else if (r.effortChanged && r.rule === 'general') keys.push('changed')
  const t = translator(language)
  return keys.map(key => ({ code: r.rule + '/' + key, legacy: r.rule + '/' + issueLabels[key], label: t(issueLabels[key]) }))
}

export function runtimeIssues(r?: RuntimeSummary, language: Language = 'zh-CN'): string[] {
  return r ? runtimeNotices(r, language).map(n => n.label) : []
}

export function runtimeLabel(r: RuntimeSummary, language: Language = 'zh-CN') {
  const t = translator(language)
  const rule = r.rule === 'strict' ? t('严格') : r.rule === 'general' ? t('通用') : t('暂按严格保护')
  return [rule, modelName(r.model) ?? t('模型未核实'), runtimeEffort(r.effort) ?? t('档位未知')].join(' · ')
}

export function runtimeUsage(r: RuntimeSummary, language: Language = 'zh-CN') {
  const t = translator(language)
  const seconds = r.elapsedMs != null && Number.isFinite(r.elapsedMs) && r.elapsedMs >= 0
    ? Math.floor(r.elapsedMs / 1000) : null
  const elapsed = seconds === null ? '—' : seconds < 60 ? seconds + t(' 秒') : seconds < 3600
    ? Math.floor(seconds / 60) + t(' 分') : Math.floor(seconds / 3600) + t(' 时 ') + Math.floor(seconds % 3600 / 60) + t(' 分')
  const cache = r.cachePct != null && Number.isInteger(r.cachePct) && r.cachePct >= 0 && r.cachePct <= 100
    ? r.cachePct + '%' : '—'
  return t('累计 ') + elapsed + t(' · 缓存 ') + cache
}

// The cursor and the last published snapshot may share the same facts.
// Replace them immutably so an append cannot change old action evidence.
export function observeRuntime(previous: RuntimeFacts | undefined, kind: string,
  payload: Record<string, unknown>, at: number): RuntimeFacts | undefined {
  const old: RuntimeFacts = kind === 'session_meta' && typeof payload.model_provider === 'string' &&
    payload.model_provider.trim().toLowerCase() === 'pirten'
    ? { ...(previous ?? { models: [] }), pirten: true } : previous ?? { models: [] }
  const turnId = typeof payload.turn_id === 'string' && payload.turn_id ? payload.turn_id : undefined
  const stamped = Number.isFinite(at) && at > 0
  if (kind === 'task_started') {
    if ((turnId && old.turnId === turnId) || (stamped && at < (old.evidenceAt ?? 0))) return previous
    const elapsed = old.activeSince && old.evidenceAt ? Math.max(0, old.evidenceAt - old.activeSince) : 0
    return { ...old, turnId, activeSince: stamped ? at : undefined, evidenceAt: stamped ? at : undefined,
      completedMs: elapsed ? (old.completedMs ?? 0) + elapsed : old.completedMs,
      previousSelection: old.model ? { model: old.model, effort: old.effort } : old.previousSelection,
      model: undefined, effort: undefined, responseModel: false }
  }
  if (turnId && old.turnId && turnId !== old.turnId) return previous
  if (kind === 'task_complete' || kind === 'turn_aborted') {
    if (!old.activeSince || (stamped && at < old.activeSince)) return previous
    const reported = payload.duration_ms
    const duration = typeof reported === 'number' && Number.isSafeInteger(reported) && reported >= 0
      ? reported : stamped ? at - old.activeSince : undefined
    return { ...old, activeSince: undefined, evidenceAt: stamped ? at : old.evidenceAt,
      completedMs: duration === undefined ? old.completedMs : (old.completedMs ?? 0) + duration }
  }
  if (kind !== 'turn_context' && kind !== 'token_usage_record' && kind !== 'session_meta') return previous
  if (stamped && old.evidenceAt && at < old.evidenceAt) return previous
  const model = modelName(payload.model)
  const effort = runtimeEffort(payload.effort) ?? runtimeEffort(payload.reasoning_effort)
  if (!model && !effort) return old.pirten ? old : previous
  const facts = { ...old }
  if (stamped) facts.evidenceAt = at
  if (model) {
    const known = old.models.some(m => m.toLowerCase() === model.toLowerCase())
    if (!known && old.models.length < 32) facts.models = [...old.models, model]
    else if (!known) facts.overflow = true
    if (kind === 'token_usage_record' || !old.responseModel) {
      if (old.model && old.model.toLowerCase() !== model.toLowerCase()) facts.effort = undefined
      facts.model = model
      facts.responseModel = kind === 'token_usage_record'
    }
  }
  if (effort && (!model || facts.model?.toLowerCase() === model.toLowerCase())) {
    if (old.lastEffort && old.lastEffort !== effort) facts.effortChanged = true
    facts.lastEffort = effort
    if (effort !== 'xhigh') facts.nonXhigh = true
    facts.effort = effort
  }
  return facts
}

export function runtimeStats(meter: { runtime?: RuntimeFacts; input: number; cached: number }, now: number) {
  const { completedMs, activeSince } = meter.runtime ?? {}
  const elapsedMs = activeSince && Number.isFinite(now) && now >= activeSince
    ? (completedMs ?? 0) + now - activeSince : completedMs ?? null
  const cachePct = meter.input > 0 && meter.cached >= 0 && meter.cached <= meter.input
    ? Math.round(meter.cached * 100 / meter.input) : null
  return { elapsedMs, cachePct }
}
