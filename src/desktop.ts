// Use the local CLI for native Chat, launch options and panel selection. Never use a shell.
import { acceptedSteer, currentLink, readLocalLinks, resolveChat, uuid,
  type ChatLink, type ChatReply, type ReadLinks } from './chat'
import { normalizePath } from './rollout'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { AgentRunState, LaunchReceipt } from './protocol'
import { launchEffort, type LaunchTarget } from './launch'
import { modelName } from './runtime'

export interface LaunchSpec extends LaunchTarget {
  workspaceId: string
  path: string
  prompt: string
  surface?: 'chat' | 'terminal'
  canLaunch?: () => Promise<boolean>
}

export type DesktopLaunch = LaunchReceipt & { reviewableChat?: boolean }

export interface DesktopActions {
  launch(spec: LaunchSpec): Promise<DesktopLaunch>
  openPanel(): Promise<void>
  focusChat?(path: string, threadId: string, workspaceId: string, current: () => boolean, state: AgentRunState): Promise<boolean>
  linkedThread?(chatId: string, includeSettled?: boolean): string | null
  terminalInstance?(terminalId: string, path: string, launching?: boolean): Promise<string | null>
  submitPlan?(path: string, link: ChatLink, prompt: string, current: () => Promise<boolean>): Promise<string | null>
  resolveChat?(path: string, threadId: string, done?: boolean): Promise<ChatLink | null>
  steer?(link: ChatLink, prompt: string): Promise<{ attempted: false } | { attempted: true; requestId: string | null }>
  completed?(chatId: string, requestId: string): Promise<boolean | 'pending'>
}

type LaunchFields = {
  outcome?: { kind?: string; handle?: string; sessionId?: string }
  receipt?: ChatReply['receipt']
  prompt?: { outcome?: string; delivery?: string; messageId?: string }
}

interface TabSnapshot {
  app?: { bundleId?: string; pid?: number }
  window?: { id?: number; isMinimized?: boolean; isOffscreen?: boolean }
  truncation?: { truncated?: boolean }
  treeText?: string
  disabledElementIndexes?: number[]
}

type CliResult = ChatReply & Pick<LaunchFields, 'prompt'> & {
  snapshot?: TabSnapshot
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
    // agent wait uses exit 2 for an explicit "still running" receipt. Never
    // generalize this exception to sends, launches or ambiguous CLI failures.
    if (args[0] === 'agent' && args[1] === 'wait' && (err as { code?: number } | null)?.code === 2) {
      const wait = parseCliResult(stdout)
      if (wait?.status === 'timed_out') return resolve(wait)
    }
    const result = !err && parseCliResult(stdout)
    if (result) return resolve(result)
    reject(new Error('Orca CLI 未确认操作结果，请检查窗口和 CLI 配置，避免重复启动'))
  })
})

// 1.4.328 exposes terminal.focus but no Chat focus verb. Only a user
// pressing "定位 Chat" may request this exact local, background tab action.
// Never click a close child, use coordinates or restore a window.
function tabTarget(snapshot: TabSnapshot | undefined, title: string) {
  const win = snapshot?.window
  if (snapshot?.app?.bundleId !== 'Orca' || !win?.id || !Number.isSafeInteger(win.id) ||
      win.isMinimized || win.isOffscreen || snapshot.truncation?.truncated !== false ||
      !snapshot.treeText || !Array.isArray(snapshot.disabledElementIndexes)) return null
  const lines = snapshot.treeText.split(/\r?\n/)
  const tabs = lines.flatMap(line => {
    const match = /^\s*(\d+) sortable (.+)$/.exec(line)
    if (!match || !match[2].includes(title)) return []
    return [{ index: Number(match[1]), label: match[2] }]
  })
  if (tabs.length !== 1) return null
  const { index, label } = tabs[0]
  if (!Number.isSafeInteger(index) || snapshot.disabledElementIndexes.includes(index) ||
      lines.filter(line => Number(/^\s*(\d+)\s/.exec(line)?.[1]) === index).length !== 1 ||
      !['关闭选项卡', 'Close tab'].some(close => label === title + ' ' + close + ' ' + title)) return null
  return { id: win.id, index }
}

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
    async focusChat(path, threadId, workspaceId, current, expectedState) {
      if (!current() || !workspaceId || !isAbsolute(path) || !uuid(threadId) ||
          !['workspace:read', 'workspace:write', 'agent:read'].every(c => orca.grantedCapabilities.some(g => g === c)))
        return false
      const list = await run(['agent', 'list', '--worktree', 'path:' + path])
      if (list.truncated !== false || !Array.isArray(list.agents)) return false
      const chats = list.agents.filter(a => a.kind === 'chat' && a.agent === 'codex' &&
        a.hostId === 'local' && uuid(a.orcaSessionId))
      const ids = chats.map(a => a.orcaSessionId!)
      const lookup = () => links(ids, expectedState === 'done').filter(l => l.threadId === threadId)
      const addresses = lookup()
      if (addresses.length !== 1) return false
      const { chatId, worktreeId, fence, turnAt } = addresses[0]
      if (!worktreeId || !Number.isSafeInteger(fence) || !Number.isSafeInteger(turnAt) || turnAt <= 0) return false
      const places = chats.filter(a => a.orcaSessionId === chatId && a.worktreeId === worktreeId)
      const title = places[0]?.title
      if (places.length !== 1 || places[0].state !== expectedState || !title?.trim() ||
          /[\r\n]/.test(title) || list.agents.filter(a => a.title === title).length !== 1) return false
      const show = await run(['agent', 'show', 'orca_session_id:' + chatId])
      const place = show.places?.[0]
      if (show.kind !== 'chat' || show.orcaSessionId !== chatId || show.places?.length !== 1 ||
          place?.kind !== 'chat' || place.agent !== 'codex' || place.hostId !== 'local' || place.worktreeId !== worktreeId ||
          place.orcaSessionId !== chatId || !place.paneKey || place.paneKey !== places[0].paneKey ||
          place.title !== title || place.state !== expectedState) return false
      const here = async () => (await orca.host.call('workspace.readContext', {}))?.workspaceId === workspaceId
      if (!await here() || !current()) return false
      const app = ['--app', 'Orca', '--no-screenshot']
      const state = await run(['computer', 'get-app-state', ...app, '--query', 'sortable'])
      const target = tabTarget(state.snapshot, title)
      if (!target || !await here() || !current()) return false
      const fresh = lookup()
      if (fresh.length !== 1 || fresh[0].chatId !== chatId || fresh[0].worktreeId !== worktreeId ||
          fresh[0].fence !== fence || fresh[0].turnAt !== turnAt) return false
      const result = await run(['computer', 'click', ...app, '--window-id', String(target.id),
        '--element-index', String(target.index)])
      return result.snapshot?.app?.bundleId === 'Orca' && result.snapshot.window?.id === target.id
    },
    linkedThread(chatId, includeSettled) {
      if (!canChat() || !uuid(chatId)) return null
      const rows = links([chatId], includeSettled)
      return rows.length === 1 && rows[0].chatId === chatId && uuid(rows[0].threadId)
        ? rows[0].threadId : null
    },
    async submitPlan(path, link, prompt, current) {
      if (!canChat()) return null
      const fresh = await resolveChat(run, links, path, link.threadId, true)
      if (!fresh || fresh.chatId !== link.chatId || fresh.worktreeId !== link.worktreeId ||
          fresh.turnAt !== link.turnAt || fresh.fence !== link.fence || !await current() || !currentLink(links, link, true)) return null
      const result = await run(['agent', 'send', 'orca_session_id:' + link.chatId, prompt])
      return acceptedSteer(result, link, true)
    },
    async resolveChat(path, threadId, done = false) {
      if (!canChat() || !isAbsolute(path)) return null
      return resolveChat(run, links, path, threadId, done)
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
      if (result.status === 'timed_out' && (result.requestId === undefined || result.requestId === requestId) &&
          (result.orcaSessionId === undefined || result.orcaSessionId === chatId) && !result.outcome) return 'pending'
      return result.status === 'done' && result.outcome === 'success' && result.orcaSessionId === chatId &&
        (result.requestId === undefined || result.requestId === requestId)
    },
    async launch({ workspaceId, path, model, effort, prompt, surface = 'chat', canLaunch }) {
      if (!orca.grantedCapabilities.includes('agent:launch') || !orca.host.has('terminal.list')) {
        throw new Error('缺少启动代理或查看工作区终端的权限')
      }
      if (!isAbsolute(path) || !model || modelName(model) !== model || (effort !== undefined && !launchEffort(effort))) {
        throw new Error('工作区路径、模型或推理档位无效')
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
          '--surface', surface, '--model', model, ...(effort ? ['--effort', effort] : []), '--prompt', prompt
        ])
      } catch (err) {
        if (err instanceof CliUnavailable) throw err
        // The process may have launched before the reply was lost. Never reissue it.
      }

      // Standalone agent launch returns result.outcome and result.prompt.
      // Also accept a wrapped launch, but never combine evidence across levels.
      const direct = reply?.outcome !== undefined || reply?.prompt !== undefined
      const mixed = reply?.launch !== undefined && (direct || reply.receipt !== undefined)
      const launch = direct && typeof reply?.outcome !== 'string' ? reply : reply?.launch
      const outcome = typeof launch?.outcome === 'string' ? undefined : launch?.outcome
      // A Chat receipt is never evidence about a concurrent terminal. The
      // Orca address is NOT a provider thread or a Host terminal ID.
      if ((typeof reply?.outcome === 'object' && reply.outcome?.kind === 'structured') ||
          reply?.launch?.outcome?.kind === 'structured') {
        const id = outcome?.sessionId
        const chatId = !mixed && surface === 'chat' && !reply?.agentTerminalHandle &&
          uuid(id) && (outcome?.handle === 'orca_session_id:' + id ||
            outcome?.handle === 'structured-agent-session-' + id) &&
          (launch?.receipt?.mode === undefined || launch.receipt.mode === 'structured') &&
          (launch?.receipt?.orcaSessionId === undefined || launch.receipt.orcaSessionId === id) &&
          (reply?.orcaSessionId === undefined || reply.orcaSessionId === id) ? id : undefined
        const first = launch?.prompt
        const promptDelivered = !!chatId && first?.delivery === 'submit' &&
          first.outcome === 'journaled' && nonBlank(first.messageId)
        // Incomplete submission evidence may be corroborated later. A draft,
        // contradictory route or explicit refusal must never be promoted.
        const reviewableChat = !!chatId && !promptDelivered &&
          (first?.delivery === undefined || first.delivery === 'submit') &&
          (first?.outcome === undefined || first.outcome === 'unconfirmed' || first.outcome === 'journaled')
        return { surface: 'chat', terminalCreated: false, terminalId: null, chatId, promptDelivered, reviewableChat }
      }
      const terminal = !mixed && outcome?.kind === 'terminal' && nonBlank(outcome.handle)
      const legacy = !launch && nonBlank(reply?.agentTerminalHandle)
      const delivery = launch?.prompt?.outcome
      const promptDelivered = terminal && (launch?.receipt?.mode === undefined || launch.receipt.mode === 'terminal') &&
        (launch?.prompt?.delivery === undefined || launch.prompt.delivery === 'submit') &&
        (delivery === 'handed-to-terminal' || delivery === 'journaled')

      // CLI handles are opaque. A single new host ID can preserve the chain, but
      // cannot prove delivery. Never adopt another terminal for an explicit chat.
      let terminalId: string | null = null
      if (surface === 'terminal' || terminal || legacy) {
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
        ...(terminal || legacy || terminalId ? { surface: 'terminal', fallback: surface === 'chat' } : {}),
        ...(instance ? { instance } : {}) }
    },
    async openPanel() {
      if (!orca.grantedCapabilities.includes('workspace:write')) throw new Error('缺少工作区操作权限')
      await run(['plugin', 'open', 'local.codex-relay-guard', '--panel', 'codex-relay-guard'])
    }
  }
}
