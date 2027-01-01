import { assert, test } from 'orca/testing'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readClosedChats } from './closed-chat'

// Exercise the production read-only SQL against a disposable v2 database.
// No real Orca directory, chat text, CLI process or user setting is involved.
if (process.platform === 'win32') test('closed native Chat requires one consistent v2 record and idle journal', () => {
  const sqlite = process.getBuiltinModule?.('node:sqlite')
  if (!sqlite) throw Error('Windows history tests require node:sqlite')
  const dir = mkdtempSync(join(tmpdir(), 'crg-index-'))
  const file = join(dir, 'fixture.db')
  const db = new sqlite.DatabaseSync(file, { readOnly: false })
  const chat = '10000000-0000-4000-8000-000000000001'
  const thread = '20000000-0000-4000-8000-000000000002'
  const epoch = '30000000-0000-4000-8000-000000000003'
  const task = '40000000-0000-4000-8000-000000000004'
  const home = 'C:/synthetic/home'
  const record = {
    schemaVersion: 2, provider: 'codex', sessionId: chat,
    location: { executionHostId: 'local', workspaceId: 'w' },
    accountHome: { variable: 'CODEX_HOME', path: home }, launchedAccount: { accountHome: { path: home } },
    options: { model: 'gpt-6.3-astra', effort: 'xhigh' },
    lease: { runtimeKind: 'native', sessionId: chat, runtimeFence: 3, unreconciled: false,
      claimStatus: 'released', deathEvidence: { kind: 'exit-observed' }, provenHandleLinkId: 'link' },
    providerHandleChain: [{ handle: { provider: 'codex', threadId: thread }, linkId: 'link', mintedAtFence: 2,
      codexRolloutSuffix: '2026/01/01/rollout-test-' + thread + '.jsonl' }],
    lastTurn: { state: 'settled', outcome: 'success', at: 1234 }, lastRunPlacement: { rootExited: true, fence: 2 }
  }
  const read = () => readClosedChats('w', file, home)
  try {
    db.exec(`
      CREATE TABLE agent_session_records(session_id PRIMARY KEY,record_json);
      CREATE TABLE agent_session_tabs(session_id);
      CREATE TABLE agent_session_background(session_id);
      CREATE TABLE journal_queue_cards(session_id,epoch,state);
      CREATE TABLE journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence,
        queue_held_sequence,queue_mail_held_sequence,queue_lost_held_json,context_boundary,
        queue_failure_boundary,queue_manual_stop_json,queue_latest_stop_json);
      CREATE TABLE journal_submission_attempts(session_id,epoch,codex_turn_id,codex_thread_id,dispatch_fence,
        dispatch_state,request_failure,signed_out,current,submitted_at);
      CREATE TABLE journal_items(session_id,epoch,kind,turn_completed_at,lifecycle_state,queue_failed_outcome,
        unverified_end,live_work,context_clear);
      INSERT INTO agent_session_records VALUES ('${chat}','${JSON.stringify(record)}');
      INSERT INTO journal_chat_state VALUES ('${chat}','w','${epoch}',10,2,0,0,NULL,0,0,NULL,NULL);
      INSERT INTO journal_submission_attempts VALUES ('${chat}','${epoch}','${task}','${thread}',2,'accepted',0,0,1,1000);
      INSERT INTO journal_items VALUES ('${chat}','${epoch}','turn',1234,'completed',0,0,0,0);
    `)
    const good = read()
    assert.equal(good?.length, 1)
    assert.equal(good?.[0].closed.task, task)
    assert.equal(good?.[0].threadId, thread)
    assert.deepEqual(readClosedChats('w', file, home + '-other'), [])
    assert.deepEqual(readClosedChats('other', file, home), [])
    for (const sql of [
      `INSERT INTO agent_session_tabs VALUES ('${chat}')`,
      `INSERT INTO agent_session_background VALUES ('${chat}')`,
      `INSERT INTO journal_queue_cards VALUES ('${chat}','${epoch}','pending')`,
      `INSERT INTO agent_session_records SELECT 'other', json_set(record_json,'$.location.workspaceId','other') FROM agent_session_records`,
      "UPDATE journal_chat_state SET queue_held_sequence=2",
      "UPDATE journal_chat_state SET context_boundary=1",
      "UPDATE journal_chat_state SET highest_fence=9",
      "UPDATE journal_items SET lifecycle_state='interrupted'",
      "UPDATE journal_items SET queue_failed_outcome=1",
      "UPDATE journal_submission_attempts SET request_failure=1",
      "UPDATE journal_submission_attempts SET codex_thread_id='different'",
      ...['lease.unreconciled', 'lease.handoffStage', 'lease.provenHandleLinkId', 'lease.claimStatus',
        'lastTurn.state', 'lastTurn.outcome', 'providerContextBoundary', 'options.effort', 'location.wslDistro',
        'location.executionHostId', 'chatMove', 'lease.ownerProcess', 'schemaVersion'].map(k =>
          `UPDATE agent_session_records SET record_json=json_set(record_json,'$.${k}','changed')`)
    ]) {
      // Re-open a clean copy of the schema after each committed mutation.
      db.exec(sql)
      assert.equal(read()?.length ?? 0, 0, sql)
      db.exec(`DELETE FROM agent_session_tabs; DELETE FROM agent_session_background; DELETE FROM journal_queue_cards;
        DELETE FROM agent_session_records; INSERT INTO agent_session_records VALUES ('${chat}','${JSON.stringify(record)}');
        UPDATE journal_chat_state SET queue_held_sequence=0,context_boundary=0,highest_fence=2;
        UPDATE journal_items SET lifecycle_state='completed',queue_failed_outcome=0;
        UPDATE journal_submission_attempts SET request_failure=0,codex_thread_id='${thread}';`)
      assert.deepEqual(read(), good)
    }
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
