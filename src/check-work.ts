import { invocation, type Invocation } from './check-invocation'
import { batchPassed, checkResult, editSucceeded } from './check-result'
import { digest, type Requirement } from './check-command'

type Process = { kind: Requirement; score: number; task?: string }
type Pending = Invocation & { process?: Process; task?: string }
export interface Work {
  pending: Record<string, Pending>
  paired: number
  changed: boolean
  verified?: boolean
  // A round includes all overlapping checks, even after the tool returned a handle.
  active?: number
  failed?: boolean
  edits?: number
  builds?: string[]
  sessions?: Record<string, Process>
  consumed?: string[]
  ambiguous?: boolean
}

function start(w: Work, plan: Pending) {
  if (plan.kind === 'read') return
  w.verified = false
  if (plan.kind === 'edit') {
    w.edits = (w.edits ?? 0) + 1
    // Invalidate the entire overlapping round, including checks that return later.
    if (w.active) w.failed = true
    return
  }
  if (plan.kind === 'poll') {
    const process = w.sessions?.[plan.session]
    if (process && process.task === plan.task) {
      plan.process = process
      w.sessions = { ...w.sessions }
      delete w.sessions[plan.session]
    } else w.failed = true
    return
  }
  if (!w.active) w.failed = false
  w.active = (w.active ?? 0) + 1
  if (w.edits || plan.kind === 'reject' || plan.kind === 'compile' ||
      w.pending['function_call:'] || w.pending['custom_tool_call:']) w.failed = true
}

function finish(w: Work, plan: Pending, output: unknown, task?: string) {
  if (plan.kind === 'read') return
  if (plan.kind === 'edit') {
    w.edits = Math.max(0, (w.edits ?? 0) - 1)
    w.changed ||= editSucceeded(output)
    return
  }
  let passed = false
  if (plan.kind === 'batch') passed = batchPassed(output, plan.items)
  else if (plan.kind === 'compile') {
    const builds = new Set(w.builds)
    if (checkResult(output, 'known').passed) builds.delete(plan.build!)
    else builds.add(plan.build!)
    if (builds.size > 64) w.ambiguous = true
    else w.builds = [...builds]
  } else if (plan.kind !== 'reject') {
    const p = plan.kind === 'poll' ? plan.process : { kind: plan.kind, score: 0, task: plan.task }
    if (!p) return
    const result = checkResult(output, p.kind, p.score)
    if (result.session) {
      const session = result.session
      if (p.task !== task || plan.kind === 'poll' && session !== plan.session ||
          w.sessions?.[session] || w.consumed?.includes(session) || Object.keys(w.sessions ?? {}).length >= 64) {
        w.ambiguous = true
      } else {
        w.sessions = { ...w.sessions, [session]: { ...p, score: result.score ?? -1 } }
        return
      }
    }
    if (plan.kind === 'poll') {
      if ((w.consumed?.length ?? 0) >= 64) w.ambiguous = true
      else w.consumed = [...w.consumed ?? [], plan.session]
    }
    passed = result.passed && task === p.task
  }
  w.active = Math.max(0, (w.active ?? 0) - 1)
  if (!passed) w.failed = true
  w.verified = !w.active && !w.failed && !w.edits && !w.ambiguous && !w.builds?.length
}

// Incremental reads are speculative. Never mutate a previous cursor or retain input/output.
export function observeWork(old: Work, payload: Record<string, unknown>, key: string, call: boolean,
  pending: number, taskId?: string, cwd?: string): Work {
  const previous = old.pending[key]
  if (!call && !previous) return old
  const w: Work = { ...old, pending: { ...old.pending } }
  if (typeof payload.call_id !== 'string' || !payload.call_id) {
    // Legacy anonymous tools still pair globally. They cannot earn evidence,
    // or erase a future, independently paired check after they have settled.
    if (call) {
      w.pending[key] = { kind: 'reject' }
      w.verified = false
      if (w.active) w.failed = true
    } else if (pending === 1) delete w.pending[key]
    return w
  }
  if (call ? pending !== 0 : pending !== 1) {
    // A duplicate cannot substitute its receipt for an in-flight check.
    delete w.pending[key]
    w.ambiguous = true
    w.verified = false
    return w
  }
  const task = taskId && digest(taskId)
  if (call) {
    const plan = { ...invocation(payload, cwd), task }
    start(w, plan)
    w.pending[key] = plan
  } else {
    delete w.pending[key]
    w.paired++
    finish(w, previous, payload.output, task)
  }
  return w
}
