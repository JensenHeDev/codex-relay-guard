// CLI display continuity and action authority are deliberately separate.
import { uuid } from './chat'
import { normalizePath } from './rollout'
import { completeRollout, type RolloutCacheEntry } from './scanner'
import type { AgentRunState, Language } from './protocol'

export interface CliLaunch {
  marker: string
  instance: string
  at: number
  thread?: string
  fileIdentity?: string
  doneTask?: string
}

// A shell may retain its incarnation while Codex switches threads.
export interface CliBinding {
  source: 'event' | 'manual'
  thread: string
  instance: string
  fileIdentity: string
  task: string
  started: number
}

export function markedPrompt(marker: string, prompt: string, language: Language = 'zh-CN') {
  if (language === 'en') return `【Codex Relay Guard Launch ID｜${marker}】\n${prompt}`
  return `【Codex Relay Guard 启动标记｜${marker}】\n${prompt}`
}

type Run = { state: AgentRunState; stateStartedAt: number }
type Row = RolloutCacheEntry

function nearTurn(row: Row, run: Run): boolean {
  const c = row.cursor.counting
  const at = run.state === 'done' ? c.completedAt : c.taskAt
  return !!at && run.stateStartedAt > 0 && Math.abs(at - run.stateStartedAt) <= 15_000
}

export function sameDirectory(rows: Row[], path: string): Row[] {
  const cwd = normalizePath(path)
  return rows.filter((r) => r.meter.meta?.cwd && normalizePath(r.meter.meta.cwd) === cwd)
}

// A time correlation, old thread ID or matching directory can only supply
// display data. An older task stays visibly provisional during log catch-up.
export function observeCli(rows: Row[], run: Run, previous: string | undefined, alone: boolean) {
  const unique = (r: Row) => rows.filter((x) => x.meter.meta?.id === r.meter.meta?.id).length === 1
  const recent = rows.filter((r) => nearTurn(r, run))
  if (recent.length === 1 && unique(recent[0])) return { row: recent[0], previous: false }
  const saved = previous && rows.find((r) => r.meter.meta?.id === previous)
  if (saved && unique(saved)) return { row: saved, previous: true }
  if (!alone || recent.length) return null
  const fresh = rows.filter((r) => Math.max(r.meter.lastEventAt, r.mtimeMs) >= run.stateStartedAt - 60_000)
  return fresh.length === 1 && unique(fresh[0]) ? { row: fresh[0], previous: false } : null
}

// The receipt and terminal incarnation live in private worker storage. Only
// the first user input may echo the randomly generated launch marker. No
// title, nearest file or time heuristic can substitute for these checks.
export function provenCli(rows: Row[], proof: CliLaunch, run: Run): Row | null {
  if (!uuid(proof.marker) || !uuid(proof.instance) || !(proof.at > 0)) return null
  const matches = rows.filter((r) => r.cursor.counting.launchId === proof.marker)
  if (matches.length !== 1) return null
  const row = matches[0]
  const { meta } = row.meter
  const c = row.cursor.counting
  const start = Date.parse(meta?.timestamp ?? '')
  if (!completeRollout(row) || meta?.source !== 'cli' || meta.subagent ||
      !uuid(meta.id) || (meta.sessionId && meta.sessionId !== meta.id) ||
      !row.name.endsWith('-' + meta.id + '.jsonl') || !c.lastTaskId ||
      !(start >= proof.at - 2000 && start <= proof.at + 120_000) ||
      (proof.thread && proof.thread !== meta.id) ||
      (proof.fileIdentity && proof.fileIdentity !== row.identity) ||
      rows.some((r) => r !== row && (r.meter.meta?.id === meta.id || r.meter.meta?.sessionId === meta.id)) ||
      !nearTurn(row, run)) return null
  if (run.state === 'working') {
    if (c.lastTaskId === proof.doneTask || c.closed || row.meter.ended || !c.taskAt || row.meter.lastEventAt < c.taskAt) return null
    // Concurrent unowned CLI activity in this directory is never settled by
    // timestamps, even if one of the files contains our launch marker.
    if (rows.some((r) => r !== row && !r.cursor.counting.closed &&
        r.meter.lastEventAt >= run.stateStartedAt - 15_000)) return null
  } else if (run.state !== 'done' || !row.meter.ended || !c.closed) return null
  return row
}

// The caller separately verifies a host event or a user-confirmed thread
// and the live PTY. A time match alone never grants authority.
export function boundCli(rows: Row[], thread: string, run: Run, proof?: CliBinding): Row | null {
  if (!uuid(thread)) return null
  const matches = rows.filter(r => r.meter.meta?.id === thread || r.meter.meta?.sessionId === thread)
  if (matches.length !== 1) return null
  const row = matches[0], meta = row.meter.meta, c = row.cursor.counting
  if (!completeRollout(row) || meta?.source !== 'cli' || meta.subagent ||
      meta.id !== thread || (meta.sessionId && meta.sessionId !== thread) ||
      !row.name.endsWith('-' + thread + '.jsonl') || !c.lastTaskId || !c.taskAt || !nearTurn(row, run) ||
      row.meter.lastEventAt < c.taskAt || (proof && (proof.thread !== thread ||
        proof.fileIdentity !== row.identity || proof.task !== c.lastTaskId))) return null
  if (run.state === 'working') {
    if (c.closed || row.meter.ended || (proof && proof.started !== run.stateStartedAt)) return null
  } else if (!proof || run.state !== 'done' || !row.meter.ended || !c.closed) return null
  return row
}
