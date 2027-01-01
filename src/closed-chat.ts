// Windows Orca v2. Read one consistent snapshot, projecting only identity,
// lease, queue and turn metadata. No conversation text or account credentials.
import { join } from 'node:path'
import { uuid, type ChatLink } from './chat'
import { defaultCodexHome, normalizePath } from './rollout'
import { modelName } from './runtime'

export interface ClosedLink extends ChatLink {
  turnState: 'settled'
  closed: {
    epoch: string
    sequence: number
    task: string
    suffix: string
    model: string
  }
}

export type ReadClosed = (workspace: string) => ClosedLink[] | null

// The tab table distinguishes an actual close from a stale/partial agent list.
// A background owner or pending input elsewhere in the workspace vetoes sends.
// An old handle for the same thread in another Chat is ambiguous even if that
// Chat is outside the selected workspace.
const query = `
WITH scope AS (
  SELECT session_id, record_json AS r,
    json_extract(record_json, '$.providerHandleChain[#-1]') AS h,
    NOT EXISTS (SELECT 1 FROM agent_session_tabs t WHERE t.session_id = s.session_id) AS detached
  FROM agent_session_records s
  WHERE json_extract(record_json,'$.location.workspaceId') = ?
), owners AS (
  SELECT json_extract(h.value,'$.handle.threadId') AS thread, count(DISTINCT s.session_id) AS n
  FROM agent_session_records s, json_each(s.record_json,'$.providerHandleChain') h
  WHERE json_extract(h.value,'$.handle.provider') = 'codex'
  GROUP BY thread
)
SELECT s.session_id AS chatId, json_extract(h,'$.handle.threadId') AS threadId,
  json_extract(h,'$.codexRolloutSuffix') AS suffix, json_extract(r,'$.accountHome.path') AS home,
  json_extract(r,'$.options.model') AS model, json_extract(r,'$.lease.runtimeFence') AS fence,
  json_extract(r,'$.lastTurn.at') AS turnAt, j.epoch, j.last_sequence AS sequence,
  a.codex_turn_id AS task,
  (json_extract(r,'$.lastTurn.state') IS 'open'
    OR json_extract(r,'$.lease.unreconciled') IS NOT 0
    OR json_extract(r,'$.lease.handoffStage') IS NOT NULL
    OR (detached AND json_extract(r,'$.lease.claimStatus') IS NOT 'released')
    OR EXISTS (SELECT 1 FROM agent_session_background b WHERE b.session_id=s.session_id)
    OR EXISTS (SELECT 1 FROM journal_queue_cards q WHERE q.session_id=s.session_id
      AND q.epoch=j.epoch AND q.state IS NOT 'dispatched')
    OR j.queue_held_sequence > 0 OR j.queue_mail_held_sequence > 0
    OR j.queue_lost_held_json IS NOT NULL) AS busy,
  (detached AND owners.n = 1 AND json_extract(r,'$.schemaVersion') = 2
    AND json_extract(r,'$.sessionId') = s.session_id
    AND json_extract(r,'$.provider') = 'codex'
    AND json_extract(r,'$.location.executionHostId') = 'local'
    AND json_extract(r,'$.location.wslDistro') IS NULL
    AND json_extract(r,'$.providerContextBoundary') IS NULL
    AND json_extract(r,'$.providerSwitchedAtFence') IS NULL
    AND json_extract(r,'$.chatMove') IS NULL
    AND json_extract(r,'$.lease.sessionId') = s.session_id
    AND json_extract(r,'$.lease.runtimeKind') = 'native'
    AND json_extract(r,'$.lease.claimStatus') = 'released'
    AND json_extract(r,'$.lease.ownerProcess') IS NULL
    AND json_extract(r,'$.lease.reservedSpawnToken') IS NULL
    AND json_extract(r,'$.lease.deathEvidence.kind') = 'exit-observed'
    AND json_extract(r,'$.lastRunPlacement.rootExited') = 1
    AND json_extract(r,'$.lastRunPlacement.fence') = j.highest_fence
    AND json_extract(r,'$.lease.runtimeFence') = j.highest_fence + 1
    AND json_extract(h,'$.mintedAtFence') = j.highest_fence
    AND json_extract(h,'$.handle.provider') = 'codex'
    AND json_extract(h,'$.linkId') = json_extract(r,'$.lease.provenHandleLinkId')
    AND NOT EXISTS (SELECT 1 FROM json_each(r,'$.providerHandleChain') p
      WHERE json_extract(p.value,'$.handle.threadId') IS NOT json_extract(h,'$.handle.threadId'))
    AND json_extract(r,'$.accountHome.variable') = 'CODEX_HOME'
    AND json_extract(r,'$.accountHome.path') = json_extract(r,'$.launchedAccount.accountHome.path')
    AND json_extract(r,'$.options.effort') = 'xhigh'
    AND json_extract(r,'$.lastTurn.state') = 'settled'
    AND json_extract(r,'$.lastTurn.outcome') = 'success'
    AND j.workspace_id = json_extract(r,'$.location.workspaceId')
    AND j.context_boundary = 0 AND j.queue_failure_boundary = 0
    AND j.queue_manual_stop_json IS NULL AND j.queue_latest_stop_json IS NULL
    AND a.codex_thread_id = json_extract(h,'$.handle.threadId')
    AND a.dispatch_fence = j.highest_fence AND a.dispatch_state = 'accepted'
    AND a.request_failure = 0 AND a.signed_out = 0 AND a.current = 1
    AND EXISTS (SELECT 1 FROM journal_items i WHERE i.session_id=s.session_id
      AND i.epoch=j.epoch AND i.kind='turn' AND i.turn_completed_at > 0)
    AND NOT EXISTS (SELECT 1 FROM journal_items i WHERE i.session_id=s.session_id
      AND i.kind='turn' AND (i.lifecycle_state IS NOT 'completed' OR i.queue_failed_outcome IS NOT 0
        OR i.unverified_end IS NOT 0 OR i.live_work IS NOT 0 OR i.context_clear IS NOT 0))
  ) AS eligible
FROM scope s LEFT JOIN journal_chat_state j USING(session_id)
LEFT JOIN owners ON owners.thread = json_extract(h,'$.handle.threadId')
LEFT JOIN journal_submission_attempts a ON a.session_id=s.session_id AND a.epoch=j.epoch
  AND a.submitted_at=(SELECT max(b.submitted_at) FROM journal_submission_attempts b
    WHERE b.session_id=s.session_id AND b.epoch=j.epoch)`

export function readClosedChats(worktreeId: string, file = join(process.env.APPDATA ?? '', 'Orca', 'agent-session-domain.db'),
  home = defaultCodexHome()): ClosedLink[] | null {
  const sqlite = process.getBuiltinModule?.('node:sqlite')
  if (!sqlite || !worktreeId || !/^[a-z]:[\\/]/i.test(file) || process.platform !== 'win32') throw Error()
  const db = new sqlite.DatabaseSync(file, { readOnly: true })
  try {
    const rows = db.prepare(query).all(worktreeId) as Array<{
      busy: number; eligible: number; chatId: string; threadId: string; fence: number; turnAt: number; home: string
    } & ClosedLink['closed']>
    if (rows.some(r => r.busy !== 0)) return null
    return rows.flatMap(({ eligible, chatId, threadId, fence, turnAt, epoch, sequence, task, suffix, model, home: account }) =>
      eligible === 1 && uuid(chatId) && uuid(threadId) && uuid(epoch) && uuid(task) &&
      Number.isSafeInteger(sequence) && sequence > 0 && Number.isSafeInteger(fence) && fence > 0 &&
      Number.isSafeInteger(turnAt) && turnAt > 0 && modelName(model) === model && !!model &&
      typeof suffix === 'string' && typeof account === 'string' && normalizePath(account) === normalizePath(home)
        ? [{ chatId, threadId, worktreeId, fence, turnAt, turnState: 'settled' as const,
          closed: { epoch, sequence, task, suffix, model } }] : [])
  } finally { db.close() }
}
