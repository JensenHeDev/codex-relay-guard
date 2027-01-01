// Orca 1.4.328 exposes the provider thread to agents.list and the chat address to
// the CLI. Neither ID can substitute for the other. Only project the current,
// proven link from the local v2 session index. Never read prompts or credentials.
import { join } from 'node:path'

export interface ChatLink {
  chatId: string
  threadId: string
  worktreeId: string
  fence: number
  turnAt: number
  turnState?: 'open' | 'settled'
}

export type ReadLinks = (ids: string[], includeSettled?: boolean) => ChatLink[]

// Settled links can confirm a finished Chat or an explicit new turn. Steering still requires an open turn.
const projection = (includeSettled: boolean) => `
  SELECT r.session_id AS chatId,
         json_extract(h.value, '$.handle.threadId') AS threadId,
         json_extract(r.record_json, '$.location.workspaceId') AS worktreeId,
         json_extract(r.record_json, '$.lease.runtimeFence') AS fence,
         json_extract(r.record_json, '$.lastTurn.at') AS turnAt,
         json_extract(r.record_json, '$.lastTurn.state') AS turnState
  FROM agent_session_records r, json_each(r.record_json, '$.providerHandleChain') h
  WHERE r.session_id = ?
    AND json_extract(r.record_json, '$.sessionId') = r.session_id
    AND json_extract(r.record_json, '$.schemaVersion') = 2
    AND json_extract(r.record_json, '$.provider') = 'codex'
    AND json_extract(r.record_json, '$.location.executionHostId') = 'local'
    AND json_extract(r.record_json, '$.location.wslDistro') IS NULL
    AND json_extract(r.record_json, '$.lastTurn.state') ${includeSettled ? "IN ('open', 'settled')" : "= 'open'"}
    AND json_extract(r.record_json, '$.lease.sessionId') = r.session_id
    AND json_extract(r.record_json, '$.lease.unreconciled') = 0
    AND json_extract(r.record_json, '$.lease.handoffStage') IS NULL
    AND json_extract(h.value, '$.handle.provider') = 'codex'
    AND json_extract(h.value, '$.linkId') = json_extract(r.record_json, '$.lease.provenHandleLinkId')
    AND h.key = json_array_length(r.record_json, '$.providerHandleChain') - 1`

export function readLocalLinks(ids: string[], includeSettled = false): ChatLink[] {
  const base = process.env.APPDATA
  if (process.platform !== 'win32' || !base || !/^[a-z]:[\\/]/i.test(base)) return []
  const sqlite = process.getBuiltinModule?.('node:sqlite')
  if (!sqlite) return []
  // Indexed point reads at first binding or brake time, no busy wait or database creation.
  const db = new sqlite.DatabaseSync(join(base, 'Orca', 'agent-session-domain.db'), { readOnly: true })
  try {
    const statement = db.prepare(projection(includeSettled))
    return ids.flatMap((id) => statement.all(id) as ChatLink[])
  } finally {
    db.close()
  }
}

interface Place {
  title?: string
  kind?: string
  agent?: string
  hostId?: string
  state?: string
  mainAgentState?: string
  worktreeId?: string
  orcaSessionId?: string
  paneKey?: string
}

export interface ChatReply {
  agents?: Place[]
  truncated?: boolean
  places?: Place[]
  kind?: string
  orcaSessionId?: string
  status?: string
  requestId?: string
  outcome?: string | { kind?: string; handle?: string; sessionId?: string }
  receipt?: { mode?: string; detail?: string; orcaSessionId?: string; requestId?: string; delivery?: string
    chat?: { sessionId?: string; epoch?: string; fence?: number } }
}

export const uuid = (id: unknown): id is string =>
  typeof id === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)

function running(p: Place, state = 'working'): boolean {
  return p.kind === 'chat' && p.agent === 'codex' && p.hostId === 'local' &&
    p.state === state && (p.mainAgentState === state || (state === 'done' && p.mainAgentState === undefined)) && !!p.paneKey &&
    !!p.worktreeId && uuid(p.orcaSessionId)
}

// Only CLI IDs from this exact local workspace reach the point-read index.
// History is opt-in. A pane in the list is a candidate, never authority to send.
export async function chatInventory(
  run: (args: string[]) => Promise<ChatReply>, links: ReadLinks, path: string, done: boolean, exclusive = false
) {
  const list = await run(['agent', 'list', '--worktree', 'path:' + path])
  if (list.truncated !== false || !Array.isArray(list.agents)) return []
  if (exclusive && list.agents.some(a => a.state !== 'done' ||
      (a.mainAgentState !== undefined && a.mainAgentState !== 'done'))) return []
  const rows = list.agents.filter(a => a.kind === 'chat' && a.agent === 'codex')
  if (!rows.length || rows.some(a => !uuid(a.orcaSessionId))) return []
  const state = done ? 'done' : 'working'
  const bindings = links(rows.map(a => a.orcaSessionId!), done)
  return bindings.flatMap(link => {
    if (!uuid(link.threadId) || !Number.isSafeInteger(link.fence) ||
        !Number.isSafeInteger(link.turnAt) || link.turnAt <= 0 ||
        (done && link.turnState === 'open') || (exclusive && link.turnState !== 'settled') ||
        bindings.some(b => b !== link && (b.threadId === link.threadId || b.chatId === link.chatId))) return []
    const found = rows.filter(a => a.orcaSessionId === link.chatId)
    return found.length === 1 && running(found[0], state) && found[0].worktreeId === link.worktreeId
      ? [{ link, paneKey: found[0].paneKey }] : []
  })
}

export async function resolveChat(
  run: (args: string[]) => Promise<ChatReply>, links: ReadLinks, path: string, threadId: string, done = false,
  exclusive = false
): Promise<ChatLink | null> {
  if (!uuid(threadId)) return null
  const matches = (await chatInventory(run, links, path, done, exclusive)).filter(x => x.link.threadId === threadId)
  if (matches.length !== 1) return null
  const { link, paneKey } = matches[0]
  const state = done ? 'done' : 'working'
  const show = await run(['agent', 'show', 'orca_session_id:' + link.chatId])
  if (show.kind !== 'chat' || show.orcaSessionId !== link.chatId ||
      !Array.isArray(show.places) || show.places.length !== 1) return null
  const place = show.places[0]
  return running(place, state) && place.orcaSessionId === link.chatId &&
    place.worktreeId === link.worktreeId && place.paneKey === paneKey ? link : null
}

export function currentLink(links: ReadLinks, expected: ChatLink, done = false): boolean {
  const rows = links([expected.chatId], done)
  return rows.length === 1 && rows[0].chatId === expected.chatId &&
    rows[0].threadId === expected.threadId && rows[0].worktreeId === expected.worktreeId &&
    rows[0].fence === expected.fence && rows[0].turnAt === expected.turnAt &&
    rows[0].turnState === expected.turnState
}

export function acceptedSteer(reply: ChatReply, link: ChatLink, settled = false): string | null {
  const receipt = reply.receipt
  // A fresh personal turn is not evidence that the running turn was steered.
  return reply.status === 'accepted' && receipt?.orcaSessionId === link.chatId &&
    (reply.orcaSessionId === undefined || reply.orcaSessionId === link.chatId) &&
    (reply.requestId === undefined || reply.requestId === receipt.requestId) &&
    receipt.delivery === (settled ? 'admitted_submitted' : 'admitted_queued') && uuid(receipt.requestId) ? receipt.requestId : null
}
