// Use the local CLI for native Chat, launch options and panel selection. Never use a shell.
import { acceptedSteer, currentLink, readLocalLinks, resolveChat, uuid,
  type ChatLink, type ChatReply, type ReadLinks } from './chat'
import { normalizePath } from './rollout'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { EffortLevel, LaunchReceipt } from './protocol'

export interface LaunchSpec {
  workspaceId: string
  path: string
  model: string
  effort: EffortLevel
  prompt: string
  canLaunch?: () => Promise<boolean>
}

export interface DesktopActions {
  launch(spec: LaunchSpec): Promise<LaunchReceipt>
  openPanel(): Promise<void>
  terminalInstance?(terminalId: string, path: string, launching?: boolean): Promise<string | null>
  resolveChat?(path: string, threadId: string): Promise<ChatLink | null>
  steer?(link: ChatLink, prompt: string): Promise<{ attempted: false } | { attempted: true; requestId: string | null }>
  completed?(chatId: string, requestId: string): Promise<boolean>
}

type LaunchFields = {
  outcome?: { kind?: string; handle?: string }
  prompt?: { outcome?: string }
}

type CliResult = ChatReply & Pick<LaunchFields, 'prompt'> & {
  terminal?: { handle?: string; incarnationId?: string; worktreePath?: string; executionHostId?: string
    orphaned?: boolean; connected?: boolean; writable?: boolean; agentIdentity?: string }
  launch?: LaunchFields
  agentTerminalHandle?: string
}

export type CliRunner = (args: string[]) => Promise<CliResult>

function nonBlank(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

class CliUnavailable extends Error {}

function executable(): string {
  const command = process.env.ORCA_CLI_COMMAND
  const bin = process.platform === 'win32' ? 'orca.exe' : 'orca'
  const resources = process.resourcesPath || join(dirname(process.execPath), 'resources')
  const file = command || join(resources, 'bin', bin)
  // Never search the workspace or fall back to an unrelated executable on PATH.
  if (!isAbsolute(file) || !existsSync(file)) {
    throw new CliUnavailable('未找到本机 Orca CLI，请检查 ORCA_CLI_COMMAND')
  }
  return file
}

// Keep the CLI envelope separate from the launch payload. Never expose parse
// errors, which can contain parts of stdout or the original task.
export function parseCliResult(stdout: string): CliResult | null {
  try {
    const response = JSON.parse(stdout)
    const result = response?.result
    if (response?.ok === true && result && typeof result === 'object' && !Array.isArray(result)) {
      return result
    }
  } catch {
    // An incomplete response provides no delivery evidence.
  }
  return null
}

const runLocal: CliRunner = (args) => new Promise((resolve, reject) => {
  execFile(executable(), [...args, '--environment', 'local', '--json'], {
    windowsHide: true, shell: false, timeout: 15_000, encoding: 'utf8'
  }, (err, stdout) => {
    // Child-process errors can contain the entire prompt. Never expose them in logs.
    const result = !err && parseCliResult(stdout)
    if (result) return resolve(result)
    reject(new Error('Orca CLI 未确认操作结果，请检查窗口和 CLI 配置，避免重复启动'))
  })
})

export function desktopActions(
  orca: OrcaWorkerApi, run: CliRunner = runLocal, links: ReadLinks = readLocalLinks
): DesktopActions {
  const canChat = () => ['agent:read', 'terminal:send'].every((cap) =>
    orca.grantedCapabilities.some((grant) => grant === cap))
  async function terminalInstance(terminalId: string, path: string, launching = false) {
    if (!canChat() || !orca.grantedCapabilities.includes('workspace:read') ||
        !/^term_[\da-f-]{36}$/i.test(terminalId) || !isAbsolute(path)) return null
    const { terminal: t } = await run(['terminal', 'show', '--terminal', terminalId])
    return t?.handle === terminalId && t.executionHostId === 'local' && t.worktreePath &&
      normalizePath(t.worktreePath) === normalizePath(path) && t.orphaned === false &&
      t.connected === true && t.writable === true && uuid(t.incarnationId) &&
      (t.agentIdentity === 'codex' || (launching && !t.agentIdentity)) ? t.incarnationId : null
  }
  return {
    terminalInstance,
    async resolveChat(path, threadId) {
      if (!canChat() || !isAbsolute(path)) return null
      return resolveChat(run, links, path, threadId)
    },
    async steer(link, prompt) {
      // Only the synchronous preflight can prove no send was attempted. Once
      // the CLI starts, even a timeout or a malformed receipt must stay fenced.
      try {
        if (!canChat() || !uuid(link.chatId) || !currentLink(links, link)) return { attempted: false }
      } catch {
        return { attempted: false }
      }
      try {
        const result = await run(['agent', 'send', 'orca_session_id:' + link.chatId, prompt, '--now'])
        return { attempted: true, requestId: acceptedSteer(result, link) }
      } catch (err) {
        if (err instanceof CliUnavailable) return { attempted: false }
        throw err
      }
    },
    async completed(chatId, requestId) {
      if (!canChat() || !uuid(chatId) || !uuid(requestId)) return false
      const result = await run(['agent', 'wait', requestId, '--timeout', '1'])
      return result.status === 'done' && result.outcome === 'success' && result.orcaSessionId === chatId &&
        (result.requestId === undefined || result.requestId === requestId)
    },
    async launch({ workspaceId, path, model, effort, prompt, canLaunch }) {
      if (!orca.grantedCapabilities.includes('agent:launch') || !orca.host.has('terminal.list')) {
        throw new Error('缺少启动代理或查看工作区终端的权限')
      }
      if (!isAbsolute(path) || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,63}$/.test(model)) {
        throw new Error('工作区路径或接力模型无效')
      }
      const list = () => orca.host.call('terminal.list', { workspaceId })
      const before = await list()
      if (before.truncated !== false) throw new Error('终端列表不完整，已停止启动')
      const ids = new Set(before.terminals.map((t) => t.id))
      // terminal.list is asynchronous. The originating turn may have resumed
      // or the guard may have stopped while the baseline was being collected.
      if (canLaunch && !await canLaunch()) throw new Error('会话或守护状态已变化，已取消启动')
      let reply: CliResult | undefined
      try {
        reply = await run([
          'agent', 'launch', '--agent', 'codex', '--worktree', 'path:' + path,
          '--surface', 'terminal', '--model', model, '--effort', effort, '--prompt', prompt
        ])
      } catch (err) {
        if (err instanceof CliUnavailable) throw err
        // The process may have launched before the reply was lost. Never reissue it.
      }

      // Standalone agent launch returns result.outcome and result.prompt.
      // Also accept a wrapped launch, but never combine evidence across levels.
      const direct = reply?.outcome !== undefined || reply?.prompt !== undefined
      const mixed = direct && reply?.launch !== undefined
      const launch = direct && typeof reply?.outcome !== 'string' ? reply : reply?.launch
      const outcome = typeof launch?.outcome === 'string' ? undefined : launch?.outcome
      const terminal = !mixed && outcome?.kind === 'terminal' && nonBlank(outcome.handle)
      const legacy = !launch && nonBlank(reply?.agentTerminalHandle)
      const delivery = launch?.prompt?.outcome
      const promptDelivered = terminal && (delivery === 'handed-to-terminal' || delivery === 'journaled')

      // CLI handles are opaque. A single new host ID can preserve the chain, but
      // cannot prove delivery. Never adopt another terminal for an explicit chat.
      let terminalId: string | null = null
      if ((typeof reply?.outcome === 'string' || reply?.outcome?.kind !== 'structured') && reply?.launch?.outcome?.kind !== 'structured') {
        try {
          const after = await list()
          const created = after.terminals.filter((t) => !ids.has(t.id))
          if (after.truncated === false && created.length === 1 && nonBlank(created[0].id)) {
            terminalId = created[0].id
          }
        } catch {
          // A failed lookup cannot invalidate the CLI receipt or establish a binding.
        }
      }
      // A list delta preserves chain accounting only. A launch proof additionally
      // requires the receipt to name that exact Host terminal and live PTY.
      const instance = promptDelivered && terminalId && outcome?.handle === terminalId
        ? await terminalInstance(terminalId, path, true).catch(() => null) : null
      return { terminalCreated: terminal || legacy || terminalId !== null, promptDelivered, terminalId,
        ...(instance ? { instance } : {}) }
    },
    async openPanel() {
      if (!orca.grantedCapabilities.includes('workspace:write')) throw new Error('缺少工作区操作权限')
      await run(['plugin', 'open', 'local.codex-relay-guard', '--panel', 'codex-relay-guard'])
    }
  }
}
