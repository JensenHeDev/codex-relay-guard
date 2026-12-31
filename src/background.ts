// Display hints only. A returned command session pairs the tool call, but
// cannot attest the command's exit or grant permission to open a window.
export interface ShellHints {
  calls: Record<string, string>
  sessions: string[]
}

function session(value: unknown): string | undefined {
  return (typeof value === 'string' || typeof value === 'number') && /^[1-9]\d{0,14}$/.test(String(value))
    ? String(value) : undefined
}

// Only runner metadata counts. Standard output can quote a banner.
function shellReceipt(output: unknown): { running?: string; exited?: boolean } | undefined {
  if (typeof output !== 'string') return
  const header = output.slice(0, 2048).split(/\r?\nOutput:[ \t]*(?:\r?\n|$)/, 1)[0].trim()
  const match = /^(?:Chunk ID: [^\r\n]+\r?\n)?(?:Wall time: [^\r\n]+\r?\n)?(?:Process running with session ID (\d+)|Process exited with code -?\d+)(?:\r?\nOriginal token count: \d+)?$/i.exec(header)
  if (match) return match[1] ? { running: session(match[1]) } : { exited: true }
  if (output.length > 65536) return
  const body = output.trimStart().replace(/^Script completed\r?\n(?:Wall time: [^\r\n]+\r?\n)?Output:\s*/, '')
  if (!body.startsWith('{')) return
  try {
    const data = JSON.parse(body)
    if (data.exit_code == null) return { running: session(data.session_id) }
    if (data.session_id == null && Number.isInteger(data.exit_code)) return { exited: true }
  } catch { /* Incomplete output carries no reliable handle. */ }
}

// Reject partial validation summaries even in ambiguous or truncated wrappers.
export function unfinishedCommand(text: string) {
  return /^(?:Script running with cell ID|Process running with session ID)\b|"session_id"\s*:\s*"?\d+|"exit_code"\s*:\s*null/im.test(text)
}

export function observeShell(old: ShellHints | undefined, payload: Record<string, unknown>, key: string,
  call: boolean, pending: number): ShellHints | undefined {
  if (typeof payload.call_id !== 'string' || !payload.call_id) return old
  const name = String(payload.name ?? '').replace(/^functions\./, '')
  if (call && !pending) {
    const args = String(payload.arguments ?? payload.input ?? '').slice(0, 32768)
    const wrapper = name === 'exec' && /\btools\.(?:exec_command|write_stdin)\s*\(/.test(args)
    if (!wrapper && name !== 'exec_command' && name !== 'write_stdin') return old
    const poll = (name === 'write_stdin' || wrapper && /\btools\.write_stdin\s*\(/.test(args)) &&
      /["']?\bsession_id["']?\s*:\s*["']?(\d+)\b/.exec(args)
    if (old && Object.keys(old.calls).length >= 64) return old
    return { calls: { ...old?.calls, [key]: poll && session(poll[1]) || '' }, sessions: old?.sessions ?? [] }
  }
  if (!old || old.calls[key] === undefined) return old
  const calls = { ...old.calls }
  const poll = calls[key]
  delete calls[key]
  const sessions = new Set(old.sessions)
  if (!call && pending === 1) {
    const receipt = shellReceipt(payload.output)
    if (receipt?.running && sessions.size < 64) sessions.add(receipt.running)
    else if (poll && receipt?.exited) sessions.delete(poll)
  }
  return sessions.size || Object.keys(calls).length ? { calls, sessions: [...sessions] } : undefined
}
