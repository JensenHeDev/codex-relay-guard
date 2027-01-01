import { commandPlan, digest, isCheck, type Command, type Requirement } from './check-command'
import { fields, literal, type Fields } from './check-literal'

export type BatchItem = { hash: string; kind: Requirement }
export type Invocation = Command | { kind: 'batch'; items: BatchItem[] } | { kind: 'poll'; session: string }
const reject: Command = { kind: 'reject' }
const read: Invocation = { kind: 'read' }
const edit: Command = { kind: 'edit' }
const batchName = /^(?:mcp__)?agy_fast(?:__|\.)run_checks$/
const editor = /^(?:apply_patch|(?:mcp__)?agy_fast(?:__|\.)apply_edits)$/
const shell = /^(?:shell|shell_command|exec_command)$/

export function handle(value: unknown) {
  if ((typeof value === 'number' || typeof value === 'string') && /^[1-9]\d{0,14}$/.test(String(value)))
    return digest('session:' + value)
}

function rootNote(path: unknown) {
  return typeof path === 'string' && /^(?:\.[\\/])?HANDOFF\.md$/.test(path)
}

function noteOnly(name: string, data: unknown, cwd?: string) {
  if (name === 'apply_patch') {
    if (fields(data)) {
      if ('patch' in data && 'input' in data) return false
      data = data.patch ?? data.input
    }
    if (typeof data !== 'string') return false
    const lines = data.split(/\r?\n/).filter(line => /^\*\*\* /.test(line) && !/^\*\*\* (?:Begin Patch|End Patch|End of File)$/.test(line))
    return !!lines.length && lines.every(line => rootNote(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/.exec(line)?.[1]))
  }
  const pathKey = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
  // An attached command may change the workspace even if every edit names the note.
  return fields(data) && !('verify' in data) && (data.cwd == null || data.cwd === '.' ||
    !!cwd && typeof data.cwd === 'string' && pathKey(data.cwd) === pathKey(cwd)) &&
    Array.isArray(data.edits) && data.edits.length > 0 && data.edits.every(item => fields(item) && rootNote(item.path))
}

function batch(data: Fields): Invocation {
  if (!Array.isArray(data.commands) || !data.commands.length || data.commands.length > 64) return reject
  const items: BatchItem[] = []
  for (const row of data.commands) {
    if (!fields(row) || typeof row.command !== 'string' || 'cmd' in row ||
        row.name != null && (typeof row.name !== 'string' || /[\r\n]/.test(row.name))) return reject
    const plan = commandPlan(row.command)
    if (!isCheck(plan)) return reject
    items.push({ hash: digest(row.command), kind: plan.kind })
  }
  return { kind: 'batch', items }
}

function wrapped(raw: string) {
  const prefix = /^(?:(?:const|let|var)\s+\w+\s*=\s*)?(text\s*\(\s*)?await\s+tools\.(exec_command|write_stdin|apply_patch|mcp__agy_fast__(?:apply_edits|run_checks))\s*\(\s*/.exec(raw)
  if (!prefix) return
  const tail = prefix[1] ? /\)\s*\)\s*;?$/ : /\)\s*;?$/
  const end = tail.exec(raw)
  if (!end) return
  return { name: prefix[2], data: literal(raw.slice(prefix[0].length, end.index), true) }
}

function command(data: unknown, argv: boolean): Command {
  if (fields(data)) {
    if ('cmd' in data && 'command' in data || data.shell != null || data.env != null ||
        data.background === true || data.async === true) return reject
    data = data.cmd ?? data.command
  }
  if (typeof data === 'string') {
    // Explicit shell writes invalidate evidence even if they also mention a check.
    if (/(?:^|[\s;|&])(?:Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|apply_patch|tee|sed\s+-i|touch|rm|mv|cp)\s|>{1,2}\s*[^&]/i.test(data))
      return edit
    return commandPlan(data)
  }
  return argv && Array.isArray(data) ? commandPlan(data) : reject
}

export function invocation(payload: Fields, cwd?: string): Invocation {
  let name = String(payload.name ?? '').replace(/^functions\./, '')
  const input = payload.input ?? payload.arguments
  const raw = typeof input === 'string' ? input : ''
  const wrapper = name === 'exec'
  const writes = editor.test(name) || wrapper && /\btools\.(?:apply_patch|mcp__agy_fast__apply_edits)\s*\(/.test(raw)
  const fallback = writes ? edit : reject
  if (raw.length > 32768 || payload.input != null && payload.arguments != null) return fallback
  let data: unknown = input
  if (wrapper) {
    const call = wrapped(raw.trim())
    if (!call) {
      if (!writes && !/\btools\.(?:exec_command|write_stdin|mcp__agy_fast__run_checks)\s*\(/.test(raw)) return read
      return fallback
    }
    name = call.name
    data = call.data
  } else if (typeof input === 'string' && /^\s*[{[]/.test(input)) {
    data = literal(input)
  } else if (fields(input)) {
    try {
      if (JSON.stringify(input).length > 32768) return fallback
    } catch { return fallback }
  }
  if (editor.test(name)) return noteOnly(name, data, cwd) ? read : edit
  if (name === 'write_stdin') {
    if (!fields(data) || 'chars' in data && data.chars !== '') return reject
    const session = handle(data.session_id)
    return session ? { kind: 'poll', session } : reject
  }
  if (batchName.test(name)) return fields(data) ? batch(data) : reject
  if (shell.test(name)) return wrapper && !fields(data) ? reject : command(data, name === 'shell')
  return read
}
