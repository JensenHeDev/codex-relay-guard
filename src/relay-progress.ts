import { translator } from './messages'
import type { GuardSettings, Language, MonitoredSession, RelayRecord } from './protocol'

type Tone = 'accent' | 'neutral' | 'warning' | 'danger'
export interface RelayProgress {
  stage: string
  label: string
  tone: Tone
  attention: boolean
  last: boolean
  full: boolean
  pending: boolean
}

function valid(n: number | undefined, min: number, max = 48): n is number {
  return Number.isSafeInteger(n) && n! >= min && n! <= max
}

// No history lookups or inferred links. Only the worker can establish origin.
export function relayProgress(s: MonitoredSession, cfg: GuardSettings): RelayProgress | undefined {
  const t = translator(cfg.language)
  const c = s.chain
  const count = c ? c.count : s.chainCount
  const pending: RelayProgress = { stage: '', label: t('接力待核对'), tone: 'warning',
    attention: true, last: false, full: false, pending: true }
  if (!c && s.relayOrigin !== 'pending' && !count) return undefined
  if (s.relayOrigin !== 'verified' || s.incomplete || !s.binding ||
      !['host', 'launch', 'event', 'manual'].includes(s.binding) || !valid(count, c ? 0 : 1) ||
      !valid(cfg.maxRelaysPerChain, 1) || (c && (!valid(c.max, 1) || count > c.max ||
        !valid(c.total, 1, c.max + 1) || !valid(c.step, 1, Math.min(count + 1, c.total))))) return pending
  const limit = c ? Math.min(c.max, cfg.maxRelaysPerChain) : cfg.maxRelaysPerChain
  const left = Math.max(0, limit - count)
  const past = s.detached || s.agentState === 'done'
  const paused = !!c?.issue
  const full = !past && !paused && !left
  const last = !past && !paused && left === 1
  const near = !past && (last || count * 5 >= limit * 4)
  const suffix = paused ? t('已暂停') : past ? t('上次记录') :
    count > limit ? t('已超链上限') : full ? t('已达链上限') : last ? t('仅余1次') : t('余{0}', left)
  return {
    stage: c?.ordinary ? t('普通自动接力') : c?.direct ? t('后继直接执行') : c ? t('阶段 {0}/{1}', c.step, c.total) : '',
    label: (past ? t('接力 {0}', count) : t('接力 {0}/{1}', count, limit)) + ' · ' + suffix,
    tone: full ? 'danger' : near || paused ? 'warning' : past ? 'neutral' : 'accent',
    attention: paused || near, last, full, pending: false
  }
}

export function historyProgress(r: RelayRecord, language: Language, brief = false): string {
  const t = translator(language)
  // A failed reservation can contain the proposed next stage, never a confirmed launch.
  if (r.unconfirmedStage) return t('接力待核对')
  if (r.outcome === 'needs_review' || !valid(r.chainCount, 0)) return ''
  const stage = valid(r.stageTotal, 1, 49) && valid(r.stage, 1, Math.min(r.stageTotal, r.chainCount + 1))
    ? t('阶段 {0}/{1}', r.stage, r.stageTotal) : ''
  if (!stage && !r.chainCount) return ''
  const label = valid(r.relayLimit, 1) ? t('接力 {0}/{1}', r.chainCount, r.relayLimit)
    : brief ? t('接力 {0}', r.chainCount) : t('链内 {0} 次', r.chainCount)
  return !brief && stage ? stage + ' · ' + label : label
}
