// Worker integration tests using orca/testing mountWorker + isolated temp directories.
// All workspaces, session IDs, and rollout logs are synthetically generated.
import { appendFileSync, existsSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import { deactivate, startWorker } from './worker'
import { GuardEngine, normalizeSettings } from './monitor'
import { retireCard, windowRef } from './protocol'
import type { Chain } from './chain'
import { MobileReport, mobileContent } from './mobile'
import type { OrcaWorkerApi } from 'orca/worker'
import { desktopActions, parseCliResult, type CliRunner } from './desktop'
import type { ClosedLink } from './closed-chat'

// Inject a stand-in for the desktop. Tests and checks never invoke the real CLI.
const workerModule = {
  default: (orca: OrcaWorkerApi) => startWorker(orca, {
    launch: async ({ workspaceId, prompt }) => {
      const { terminalId } = await orca.host.call('agent.launch', { workspaceId, agent: 'codex', prompt })
      return { terminalCreated: true, promptDelivered: true, terminalId }
    },
    openPanel: async () => {}
  }),
  deactivate
}

function continueDoc(host: ReturnType<typeof mockHost>, project: string, terminalId: string): string {
  const calls = host.callsOf('terminal.sendText') as { terminalId: string; text: string }[]
  const text = calls.find((c) => c.terminalId === terminalId)?.text ?? ''
  const marker = text.match(/<!-- codex-relay-guard: [\da-f-]+ -->/)?.[0]
  assert.ok(marker)
  return [
    '# ' + project + ' 1/1 CONTINUE', marker,
    '## 当前进度', 'Stage one', '## 已改文件', '- demo.ts',
    '## 验证结果', '- ok', '## 下一步清单', '- Stage two'
  ].join('\n')
}

const tempDirs: string[] = []
const originalCodexHome = process.env.CODEX_HOME

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeSyntheticRollout(
  codexHome: string,
  threadId: string,
  cwd: string,
  opts: {
    rounds: number
    tokens: number
    userTurns?: number
    timestampMs: number
    interrupted?: boolean
    compacted?: boolean
  }
): string {
  const dt = new Date(opts.timestampMs)
  const dayDir = join(
    codexHome,
    'sessions',
    String(dt.getFullYear()),
    String(dt.getMonth() + 1).padStart(2, '0'),
    String(dt.getDate()).padStart(2, '0')
  )
  mkdirSync(dayDir, { recursive: true })
  const iso = new Date(opts.timestampMs).toISOString()
  const lines = [
    JSON.stringify({ timestamp: iso, type: 'session_meta', payload: { id: threadId, cwd } })
  ]
  const emit = (type: string, payload: object) => lines.push(JSON.stringify({ timestamp: iso, type, payload }))
  for (let i = 0; i < opts.rounds; i++) {
    if (i < (opts.userTurns ?? 2)) {
      emit('event_msg', { type: 'task_started', turn_id: String(i) })
      emit('response_item', { type: 'message', role: 'user', content: 'Check sample' })
    }
    emit('response_item', { type: 'message', role: 'assistant' })
    emit('response_item', { type: 'function_call', name: 'exec_command' })
    emit('response_item', { type: 'function_call_output' })
    emit('event_msg', { type: 'token_count', info: {
      last_token_usage: { total_tokens: opts.tokens },
      total_token_usage: { total_tokens: opts.tokens * (i + 1) }
    } })
  }
  if (opts.interrupted) {
    lines.push(
      JSON.stringify({ timestamp: iso, type: 'event_msg', payload: { type: 'turn_aborted' } })
    )
  }
  if (opts.compacted) {
    lines.push(JSON.stringify({ timestamp: iso, type: 'context_compacted' }))
  }
  const file = join(dayDir, `rollout-test-${threadId}.jsonl`)
  writeFileSync(file, lines.join('\n') + '\n', 'utf8')
  return file
}

afterEach(() => {
  if (originalCodexHome === undefined) {
    delete (process.env as Record<string, string | undefined>).CODEX_HOME
  } else {
    ;(process.env as Record<string, string | undefined>).CODEX_HOME = originalCodexHome
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

test('auto-brakes at threshold and auto-relays when fresh CONTINUE HANDOFF.md is written', async () => {
  const codexHome = makeTempDir('crg-home-')
  const wsDir = makeTempDir('crg-proj-')
  ;(process.env as Record<string, string | undefined>).CODEX_HOME = codexHome

  const now = Date.now()
  const threadId = '44444444-4444-4444-8444-444444444444'
  writeSyntheticRollout(codexHome, threadId, wsDir, {
    rounds: 52,
    tokens: 186_000,
    timestampMs: now - 5000
  })

  // Seed an older HANDOFF.md that must NOT trigger premature relay
  const handoffPath = join(wsDir, 'HANDOFF.md')
  writeFileSync(handoffPath, '# demo-proj 1/1 CONTINUE\nold', 'utf8')
  const oldTime = new Date(now - 60_000)
  utimesSync(handoffPath, oldTime, oldTime)

  let agentState: 'working' | 'done' = 'working'
  const host = mockHost({
    settings: { enabled: true, autoRelay: true },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'demo-proj',
            project: 'demo-proj',
            path: wsDir,
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'agents.list': () => ({
        agents: [
          {
            terminalId: 'term-1',
            title: 'Codex',
            agent: 'codex',
            state: agentState,
            stateStartedAt: now - 30_000,
            sessionId: threadId
          }
        ]
      }),
      'workspace.readContext': { branch: 'main', displayName: 'demo',
        terminals: ['term-1', 'term-done', 'term-managed', 'term-stall', 'term-abort', 'term-blocked', 'term-limit'].map(id => ({ id })) },
      'terminal.sendText': { accepted: true },
      'agent.launch': { terminalId: 'term-2' },
      'notifications.show': { delivered: true },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(workerModule, { host })

  // The context threshold alone should fire the hard brake exactly once.
  const snap1 = await worker.request('guard.snapshot')
  assert.equal(snap1.active.length, 1)
  assert.equal(snap1.active[0].health, 'braked')
  assert.equal(snap1.active[0].warned, true)
  assert.equal(host.callsOf('terminal.sendText').length, 1)
  assert.equal(host.callsOf('agent.launch').length, 0)

  // Refresh again while still working -> must NOT double-send brake
  await worker.request('guard.refresh')
  assert.equal(host.callsOf('terminal.sendText').length, 1)

  // Agent transitions to done, but HANDOFF.md has NOT been updated yet -> must NOT launch
  agentState = 'done'
  await worker.request('guard.refresh')
  assert.equal(host.callsOf('agent.launch').length, 0)

  // Now agent writes a fresh CONTINUE HANDOFF.md -> should auto-launch new window once
  writeFileSync(
    handoffPath,
    continueDoc(host, 'demo-proj', 'term-1'),
    'utf8'
  )
  const freshTime = new Date(now + 10_000)
  utimesSync(handoffPath, freshTime, freshTime)

  const snap2 = await worker.request('guard.refresh')
  assert.equal(host.callsOf('agent.launch').length, 1)
  const launchParams = host.callsOf('agent.launch')[0] as {
    workspaceId: string
    agent: string
    prompt: string
  }
  assert.equal(launchParams.workspaceId, 'ws-1')
  assert.equal(launchParams.agent, 'codex')
  assert.ok(launchParams.prompt.includes('gpt-6.3-astra'))
  assert.ok(launchParams.prompt.includes('xhigh'))
  assert.equal(snap2.recent.length, 1)
  assert.equal(snap2.recent[0].outcome, 'relayed')
  assert.equal(snap2.recent[0].chainCount, 1)

  // Another refresh must NOT re-launch (idempotent)
  await worker.request('guard.refresh')
  assert.equal(host.callsOf('agent.launch').length, 1)
  assert.deepEqual(worker.refusals, [])

  await worker.deactivate()
})

test('stops chain on DONE or BLOCKED handoff and respects .codex-relay/running avoidance', async () => {
  const codexHome = makeTempDir('crg-home-2-')
  const wsDone = makeTempDir('crg-done-')
  const wsManaged = makeTempDir('crg-managed-')
  ;(process.env as Record<string, string | undefined>).CODEX_HOME = codexHome

  const now = Date.now()
  const threadDone = '55555555-5555-4555-8555-555555555555'
  const threadManaged = '66666666-6666-4666-8666-666666666666'

  writeSyntheticRollout(codexHome, threadDone, wsDone, {
    rounds: 55,
    tokens: 190_000,
    timestampMs: now - 3000
  })
  writeSyntheticRollout(codexHome, threadManaged, wsManaged, {
    rounds: 60,
    tokens: 200_000,
    timestampMs: now - 3000
  })

  // wsManaged has an active project-level .codex-relay/running lock
  mkdirSync(join(wsManaged, '.codex-relay'), { recursive: true })
  writeFileSync(join(wsManaged, '.codex-relay', 'running'), '12345\n', 'utf8')

  let doneState: 'working' | 'done' = 'working'
  const host = mockHost({
    settings: { enabled: true, autoRelay: true },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-done',
            kind: 'worktree',
            name: 'done-app',
            project: 'done-app',
            path: wsDone,
            branch: 'main',
            hostId: 'local'
          },
          {
            id: 'ws-managed',
            kind: 'worktree',
            name: 'managed-app',
            project: 'managed-app',
            path: wsManaged,
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'agents.list': (params: { workspaceId?: string }) => {
        if (params?.workspaceId === 'ws-done') {
          return {
            agents: [
              {
                terminalId: 'term-done',
                title: 'Codex',
                agent: 'codex',
                state: doneState,
                stateStartedAt: now - 20_000,
                sessionId: threadDone
              }
            ]
          }
        }
        return {
          agents: [
            {
              terminalId: 'term-managed',
              title: 'Codex',
              agent: 'codex',
              state: 'working',
              stateStartedAt: now - 20_000,
              sessionId: threadManaged
            }
          ]
        }
      },
      'workspace.readContext': { branch: 'main', displayName: 'demo',
        terminals: ['term-1', 'term-done', 'term-managed', 'term-stall', 'term-abort', 'term-blocked', 'term-limit'].map(id => ({ id })) },
      'terminal.sendText': { accepted: true },
      'agent.launch': { terminalId: 'term-should-not-happen' },
      'notifications.show': { delivered: true },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(workerModule, { host })
  const snap1 = await worker.request('guard.snapshot')

  // Only ws-done receives a brake; ws-managed is skipped due to .codex-relay/running
  assert.equal(host.callsOf('terminal.sendText').length, 1)
  assert.equal(
    (host.callsOf('terminal.sendText')[0] as { terminalId: string }).terminalId,
    'term-done'
  )
  const managedRow = snap1.active.find((a) => a.workspaceId === 'ws-managed')
  assert.equal(managedRow?.health, 'managed')

  // ws-done finishes and writes DONE handoff -> must NOT launch a new window
  doneState = 'done'
  writeFileSync(join(wsDone, 'HANDOFF.md'), '# done-app 1/1 DONE\nAll complete.\n', 'utf8')
  const snap2 = await worker.request('guard.refresh')

  assert.equal(host.callsOf('agent.launch').length, 0)
  assert.equal(snap2.recent.length, 1)
  assert.equal(snap2.recent[0].outcome, 'done')
  assert.deepEqual(worker.refusals, [])

  await worker.deactivate()
})

test('detects stalled and interrupted sessions, supports ignore, manual brake, and quick launch', async () => {
  const codexHome = makeTempDir('crg-home-3-')
  const wsStall = makeTempDir('crg-stall-')
  const wsAbort = makeTempDir('crg-abort-')
  ;(process.env as Record<string, string | undefined>).CODEX_HOME = codexHome

  const now = Date.now()
  const threadStall = '77777777-7777-4777-8777-777777777777'
  const threadAbort = '88888888-8888-4888-8888-888888888888'

  writeSyntheticRollout(codexHome, threadStall, wsStall, {
    rounds: 15,
    tokens: 45_000,
    timestampMs: now - 10 * 60_000 // 10 minutes stale -> stalled
  })
  writeSyntheticRollout(codexHome, threadAbort, wsAbort, {
    rounds: 20,
    tokens: 60_000,
    timestampMs: now - 10_000,
    interrupted: true
  })

  const host = mockHost({
    settings: { enabled: true, autoRelay: true },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-stall',
            kind: 'worktree',
            name: 'stall-app',
            project: 'stall-app',
            path: wsStall,
            branch: 'dev',
            hostId: 'local'
          },
          {
            id: 'ws-abort',
            kind: 'worktree',
            name: 'abort-app',
            project: 'abort-app',
            path: wsAbort,
            branch: 'fix',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'agents.list': (params: { workspaceId?: string }) => {
        if (params?.workspaceId === 'ws-stall') {
          return {
            agents: [
              {
                terminalId: 'term-stall',
                title: 'Codex',
                agent: 'codex',
                state: 'working',
                stateStartedAt: now - 12 * 60_000,
                sessionId: threadStall
              }
            ]
          }
        }
        return {
          agents: [
            {
              terminalId: 'term-abort',
              title: 'Codex',
              agent: 'codex',
              state: 'working',
              stateStartedAt: now - 60_000,
              sessionId: threadAbort
            }
          ]
        }
      },
      'workspace.readContext': { branch: 'main', displayName: 'demo',
        terminals: ['term-1', 'term-done', 'term-managed', 'term-stall', 'term-abort', 'term-blocked', 'term-limit'].map(id => ({ id })) },
      'terminal.sendText': { accepted: true },
      'terminal.focus': { focused: true },
      'agent.launch': { terminalId: 'term-quick' },
      'commands.run': { ran: true },
      'notifications.show': { delivered: true },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(workerModule, { host })
  const snap = await worker.request('guard.snapshot')

  assert.equal(snap.active.find((s) => s.workspaceId === 'ws-stall')?.health, 'stalled')
  assert.equal(snap.active.find((s) => s.workspaceId === 'ws-abort')?.health, 'interrupted')

  // Ignore stalled window
  const afterIgnore = await worker.request('guard.toggleIgnore', {
    key: 'term:term-stall',
    ignored: true
  })
  assert.equal(afterIgnore.active.find((s) => s.key === 'term:term-stall')?.health, 'ignored')

  assert.equal(afterIgnore.summary.activeCount, afterIgnore.active.length)
  assert.ok(JSON.stringify(host.callsOf('statusBar.update')).includes('其中忽略 1'))

  // A stale working flag must not override an abort. Explicitly resume first.
  const refused = await worker.request('guard.brake', { key: 'term:term-abort' })
  assert.equal(refused.ok, false)
  writeSyntheticRollout(codexHome, threadAbort, wsAbort, {
    rounds: 21, tokens: 60_000, timestampMs: now
  })
  const braked = await worker.request('guard.brake', { key: 'term:term-abort' })
  assert.equal(braked.ok, true)
  assert.equal(braked.snapshot.active.find((s) => s.key === 'term:term-abort')?.health, 'braked')

  // Quick launch task
  const launched = await worker.request('guard.launchTask', {
    workspaceId: 'ws-stall',
    taskPrompt: 'Add telemetry unit tests'
  })
  assert.equal(launched.ok, true)
  assert.equal(launched.terminalId, 'term-quick')

  // Command palette toggleGuard
  const toggleMsg = await worker.command('codex-relay-guard.toggleGuard')
  assert.ok(typeof toggleMsg === 'string' && toggleMsg.includes('暂停'))
  assert.deepEqual(worker.refusals, [])

  await worker.deactivate()
})

test('stops on BLOCKED handoff and enforces maxRelaysPerChain limit', async () => {
  const codexHome = makeTempDir('crg-home-4-')
  const wsBlocked = makeTempDir('crg-blocked-')
  const wsLimit = makeTempDir('crg-limit-')
  ;(process.env as Record<string, string | undefined>).CODEX_HOME = codexHome

  const now = Date.now()
  const threadBlocked = '99999999-9999-4999-8999-999999999999'
  const threadLimit = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

  writeSyntheticRollout(codexHome, threadBlocked, wsBlocked, {
    rounds: 51,
    tokens: 181_000,
    timestampMs: now - 4000
  })
  writeSyntheticRollout(codexHome, threadLimit, wsLimit, {
    rounds: 51,
    tokens: 181_000,
    timestampMs: now - 4000
  })

  let stateBlocked: 'working' | 'done' = 'working'
  let stateLimit: 'working' | 'done' = 'working'

  const host = mockHost({
    settings: { enabled: true, autoRelay: true, maxRelaysPerChain: 1 },
    storage: {
      'guard.state.v1': {
        sessions: {
          'term:term-limit': {
            key: 'term:term-limit',
            workspaceId: 'ws-limit',
            workspacePath: wsLimit,
            project: 'limit-app',
            branch: 'main',
            terminalId: 'term-limit',
            sessionId: threadLimit,
            title: 'Codex',
            warned: false,
            warnedAt: null,
            manualBrake: false,
            handoffMtimeBeforeWarn: 0,
            relayed: false,
            ignored: false,
            chainCount: 1,
            rounds: 0,
            contextTokens: 0,
            lastEventAt: now - 10_000,
            stateStartedAt: now - 10_000,
            lastState: 'working',
            notifiedAlertKind: null,
            outcomeHint: null
          }
        },
        ignoredKeys: [],
        recent: [],
        logs: []
      }
    },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-blocked',
            kind: 'worktree',
            name: 'blocked-app',
            project: 'blocked-app',
            path: wsBlocked,
            branch: 'main',
            hostId: 'local'
          },
          {
            id: 'ws-limit',
            kind: 'worktree',
            name: 'limit-app',
            project: 'limit-app',
            path: wsLimit,
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'agents.list': (params: { workspaceId?: string }) => {
        if (params?.workspaceId === 'ws-blocked') {
          return {
            agents: [
              {
                terminalId: 'term-blocked',
                title: 'Codex',
                agent: 'codex',
                state: stateBlocked,
                stateStartedAt: now - 20_000,
                sessionId: threadBlocked
              }
            ]
          }
        }
        return {
          agents: [
            {
              terminalId: 'term-limit',
              title: 'Codex',
              agent: 'codex',
              state: stateLimit,
              stateStartedAt: now - 20_000,
              sessionId: threadLimit
            }
          ]
        }
      },
      'workspace.readContext': { branch: 'main', displayName: 'demo',
        terminals: ['term-1', 'term-done', 'term-managed', 'term-stall', 'term-abort', 'term-blocked', 'term-limit'].map(id => ({ id })) },
      'terminal.sendText': { accepted: true },
      'agent.launch': { terminalId: 'term-never' },
      'notifications.show': { delivered: true },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(workerModule, { host })
  await worker.request('guard.snapshot')
  assert.equal(host.callsOf('terminal.sendText').length, 2)

  // Both finish and write fresh HANDOFF.md
  stateBlocked = 'done'
  stateLimit = 'done'
  writeFileSync(join(wsBlocked, 'HANDOFF.md'), '# blocked-app 1/1 BLOCKED\nMissing API spec\n', 'utf8')
  writeFileSync(join(wsLimit, 'HANDOFF.md'), continueDoc(host, 'limit-app', 'term-limit'), 'utf8')
  const fresh = new Date(now + 15_000)
  utimesSync(join(wsBlocked, 'HANDOFF.md'), fresh, fresh)
  utimesSync(join(wsLimit, 'HANDOFF.md'), fresh, fresh)

  // Emit real agent.status.changed event to trigger cycle
  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-blocked',
    paneKey: 'pane-1',
    terminalId: 'term-blocked',
    state: 'done',
    receivedAt: now + 16_000
  })

  const snap = await worker.request('guard.snapshot')
  assert.equal(host.callsOf('agent.launch').length, 0)
  assert.ok(snap.recent.some((r) => r.project === 'blocked-app' && r.outcome === 'blocked'))
  assert.ok(snap.recent.some((r) => r.project === 'limit-app' && r.outcome === 'chain_limit'))
  assert.deepEqual(worker.refusals, [])
  const blocked = snap.reviews!.find(r => r.project === 'blocked-app')
  const limit = snap.reviews!.find(r => r.project === 'limit-app')
  assert.ok(blocked?.reason.includes('BLOCKED') && blocked.ref?.terminalId === 'term-blocked')
  assert.ok(limit?.reason.includes('上限') && limit.ref?.terminalId === 'term-limit')
  assert.equal(snap.reviews!.length, 2)
  assert.equal((await worker.request('guard.clearHistory')).reviews!.length, 2)
  await worker.request('guard.acknowledgeReview', { id: blocked!.id })
  await worker.deactivate()

  const next = await mountWorker(workerModule, { host })
  const restored = await next.request('guard.refresh')
  assert.deepEqual(restored.reviews!.map(r => r.id), [limit!.id])
  assert.equal(restored.reviews![0].ref?.terminalId, 'term-limit')
  await next.request('guard.acknowledgeReview', { id: limit!.id })
  await next.request('guard.setSetting', { key: 'maxRelaysPerChain', value: 4 })
  const cleared = await next.request('guard.refresh')
  assert.equal(cleared.reviews!.length + cleared.recent.length, 0)
  assert.equal(host.callsOf('agent.launch').length, 0)
  assert.equal(host.callsOf('terminal.sendText').length, 2)
  await next.deactivate()
})

function makeFixture(opts: {
  fresh?: boolean
  rounds?: number
  userTurns?: number
  tokens?: number
  warningRounds?: number
  warningTokensK?: number
  launchSurface?: 'chat' | 'terminal'
  ageMs?: number
  interrupted?: boolean
  accepted?: boolean
  session?: string | null
} = {}) {
  const home = makeTempDir('crg-safe-home-')
  const path = makeTempDir('crg-safe-ws-')
  process.env.CODEX_HOME = home
  const time = Date.now() - (opts.ageMs ?? 5000)
  const id = '11111111-1111-4111-8111-000000000001'
  const addLog = (sessionId: string, rounds = 52, userTurns = opts.userTurns) => writeSyntheticRollout(
    home, sessionId, path, {
      rounds, userTurns, tokens: opts.tokens ?? 185_000, timestampMs: time, interrupted: opts.interrupted
    }
  )
  addLog(id, opts.rounds)
  const agent = {
    terminalId: 'fixture-t1' as string | null, agent: 'codex', title: 'Codex',
    state: 'working', stateStartedAt: time,
    sessionId: opts.session === undefined ? id : opts.session
  }
  const agents = [agent]
  const host = mockHost({ settings: { ...(!opts.fresh && { enabled: true, autoRelay: true }), launchSurface: opts.launchSurface ?? 'chat', ...(opts.warningRounds ? { warningRounds: opts.warningRounds } : {}),
    ...(opts.warningTokensK ? { warningTokensK: opts.warningTokensK } : {}) }, results: {
    'workspace.list': {
      workspaces: [{ id: 'fixture', kind: 'worktree', project: 'demo', name: 'demo',
        path, branch: 'main', hostId: 'local' }], truncated: false
    },
    'agents.list': () => ({ agents }),
    'workspace.readContext': () => ({ workspaceId: 'fixture', branch: 'main', displayName: 'demo',
      terminals: agents.flatMap(a => a.terminalId ? [{ id: a.terminalId }] : []) }),
    'terminal.sendText': { accepted: opts.accepted ?? true },
    'agent.launch': { terminalId: 'fixture-next' },
    'notifications.show': { delivered: true },
    'statusBar.update': { ok: true }
  } })
  function writeDoc(text = continueDoc(host, 'demo', 'fixture-t1')) {
    const file = join(path, 'HANDOFF.md')
    writeFileSync(file, text, 'utf8')
    const fresh = new Date(Date.now() + 2000)
    utimesSync(file, fresh, fresh)
  }
  return { host, agent, agents, addLog, path, writeDoc, home }
}

function installedGuard(publisher: string, status = 'running') {
  return { pluginKey: publisher + '.codex-relay-guard', status, panels: [{ id: 'codex-relay-guard' }] }
}

test('panel command resolves the running publisher and rejects ambiguous installations', async () => {
  const f = makeFixture({ fresh: true })
  const commands: string[][] = []
  let plugins = [installedGuard('local', 'disabled'), installedGuard('jensenhedev')]
  const worker = await mountWorker({ default: orca => startWorker(orca, desktopActions(orca, async args => {
    commands.push(args)
    return { plugins }
  })), deactivate }, { host: f.host })
  await worker.command('codex-relay-guard.openPanel')
  assert.deepEqual(commands[1], ['plugin', 'open', 'jensenhedev.codex-relay-guard', '--panel', 'codex-relay-guard'])
  for (const others of [[installedGuard('local'), installedGuard('jensenhedev')], [], [installedGuard('unknown')]]) {
    plugins = others
    await assert.rejects(worker.command('codex-relay-guard.openPanel'))
  }
  assert.equal(commands.filter(c => c[1] === 'open').length, 1)
  await worker.deactivate()
})

for (const chat of [true, false]) {
  test('fresh install only monitors high usage, including duplicate titles · ' + (chat ? 'Chat' : 'CLI'), async () => {
    const f = makeFixture({ fresh: true, rounds: 80, tokens: 155_000 })
    if (chat) f.agent.terminalId = null
    f.host.respond('workspace.open', { opened: true })
    const calls: string[] = []
    const worker = await mountWorker({ default: orca => startWorker(orca, desktopActions(orca,
      async args => { calls.push(args[0]); return {} }, () => [])), deactivate }, { host: f.host })
    const snap = await worker.request('guard.refresh')
    assert.equal(snap.settings.enabled, false)
    assert.equal(snap.settings.autoRelay, false)
    if (chat) {
      f.agents.push({ ...f.agent, sessionId: 'different-session' })
      const result = await worker.request('guard.locate', windowRef(snap.active[0]))
      assert.equal(result.focused, false)
      assert.match(result.message, /仅打开工作区，未选择 Chat 标签/)
      assert.equal(f.host.callsOf('workspace.open').length, 1)
      assert.equal(f.host.callsOf('terminal.focus').length, 0)
    }
    assert.deepEqual(calls, [])
    for (const verb of ['terminal.sendText', 'agent.launch', 'settings.set'] as const)
      assert.equal(f.host.callsOf(verb).length, 0)
    await worker.deactivate()
  })
}

test('explicit user choices survive updates independently', () => {
  for (const enabled of [false, true]) for (const autoRelay of [false, true]) {
    const cfg = normalizeSettings({ enabled, autoRelay })
    assert.deepEqual([cfg.enabled, cfg.autoRelay], [enabled, autoRelay])
  }
  assert.equal(normalizeSettings({ enabled: 'true' }).enabled, false)
  assert.equal(normalizeSettings({ enabled: true }).autoRelay, false)
})

test('the worker wakes on host events, operations and launches, keeping pending or partial scans responsive', async () => {
  const f = makeFixture()
  f.agents.length = 0
  let delay = 0, run!: () => Promise<void>
  const worker = await mountWorker({ default: orca => startWorker(orca, {
    launch: async () => ({ terminalCreated: true, terminalId: cliTerminal, instance: cliInstance, promptDelivered: true }),
    openPanel: async () => {}
  }, (ms, callback) => {
    run = callback
    delay = ms
    return () => { delay = 0 }
  }), deactivate }, { host: f.host })
  await worker.request('guard.snapshot')
  const advance = async () => { for (let i = 0; i < 4; i++) await run() }
  await advance()
  assert.ok(delay > 5000)
  const prior = f.host.callsOf('workspace.list').length
  await worker.emit('workspace.changed', { context: null })
  assert.equal(f.host.callsOf('workspace.list').length, prior + 1)
  assert.equal(delay, 5000)
  await advance()
  await worker.request('guard.refresh')
  assert.equal(delay, 5000)
  await advance()
  await worker.request('guard.launchTask', { workspaceId: 'fixture', taskPrompt: 'synthetic work' })
  assert.equal(delay, 5000)
  f.agent.terminalId = cliTerminal
  f.agents.push(f.agent)
  await advance()
  assert.equal(delay, 5000)
  f.agent.state = 'done'
  await advance()
  assert.equal(delay, 5000)
  f.host.respond('workspace.list', { workspaces: [], truncated: true })
  await advance()
  assert.equal(delay, 5000)
  await worker.deactivate()
  assert.equal(delay, 0)
  await run()
  assert.equal(delay, 0)
})

test('a burst of events during an in-flight list joins exactly one follow-up scan', async () => {
  const f = makeFixture({ tokens: 5000 })
  const worker = await mountWorker(workerModule, { host: f.host })
  await worker.request('guard.snapshot')
  let release!: () => void, started!: () => void
  const firstRead = new Promise<void>(resolve => { started = resolve })
  const paused = new Promise<void>(resolve => { release = resolve })
  let count = 0
  f.host.respond('agents.list', async () => {
    if (++count === 1) {
      started()
      await paused
      return { agents: [] }
    }
    return { agents: f.agents }
  })
  const read = worker.request('guard.refresh')
  await firstRead
  const burst = [1, 2, 3].map(() => worker.emit('workspace.changed', { context: null }))
  await Promise.resolve()
  release()
  await Promise.all([read, ...burst])
  assert.equal(count, 2)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  await worker.deactivate()
})

test('reloading during a poll discards the old scan, timer and subscriptions', async () => {
  const f = makeFixture({ rounds: 20, tokens: 5000 })
  const pending = new Set<() => Promise<void>>()
  const desktop = { openPanel: async () => {}, launch: async () => { throw Error() } }
  const start = (orca: OrcaWorkerApi) => startWorker(orca, desktop, (_, run) => {
    pending.add(run)
    return () => pending.delete(run)
  })
  let api!: OrcaWorkerApi
  const worker = await mountWorker({ default: orca => { api = orca; start(orca) }, deactivate }, { host: f.host })
  await worker.request('guard.snapshot')
  assert.equal(pending.size, 1)
  let release!: () => void, started!: () => void
  const paused = new Promise<void>(resolve => { release = resolve })
  const listing = new Promise<void>(resolve => { started = resolve })
  f.host.respond('agents.list', async () => {
    started()
    await paused
    return { agents: f.agents }
  })
  const staleTick = [...pending][0]()
  await listing
  f.host.respond('agents.list', { agents: [] })
  const posts = worker.posts.length
  start(api)
  release()
  await staleTick
  const fresh = await worker.request('guard.snapshot')
  assert.equal(fresh.active.length, 0)
  assert.equal(worker.posts.length, posts + 1)
  assert.equal(pending.size, 1)
  const before = f.host.callsOf('workspace.list').length
  await worker.emit('workspace.changed', { context: null })
  assert.equal(f.host.callsOf('workspace.list').length, before + 1)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  await worker.deactivate()
  assert.equal(pending.size, 0)
})

// A fake clock lets a full stall interval elapse without launching a real Chat.
async function stallFixture(rounds: number, ageMs = 130 * 60_000) {
  const f = makeFixture({ rounds, tokens: 1000, ageMs })
  f.agent.terminalId = null
  let clock = f.agent.stateStartedAt + ageMs
  let engine!: GuardEngine
  const worker = await mountWorker({ default: (orca: OrcaWorkerApi) => {
    engine = new GuardEngine(orca, { now: () => clock })
  } }, { host: f.host })
  const file = f.addLog(f.agent.sessionId!, rounds)
  function event(type: string, at = clock) {
    appendFileSync(file, JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type } }) + '\n')
  }
  return { ...f, worker, file, event, now: () => clock, tick: (ms: number) => { clock += ms },
    scan: () => engine.refresh() }
}

async function reportFixture() {
  const f = makeFixture({ rounds: 20, tokens: 125_345, userTurns: 3 })
  let clock = Date.now()
  let engine!: GuardEngine
  const mobile = new MobileReport(f.path)
  const worker = await mountWorker({ default: orca => {
    engine = new GuardEngine(orca, { mobile, now: () => clock })
  } }, { host: f.host })
  const file = join(f.path, 'Status.md')
  return { ...f, worker, engine, mobile, file, text: () => readFileSync(file, 'utf8'),
    tick: (n: number) => { clock += n }, now: () => clock }
}

test('idle and active worker snapshots contain no undefined fields before host serialization', async () => {
  const f = makeFixture({ tokens: 1000 })
  let engine!: GuardEngine
  const worker = await mountWorker({ default: orca => { engine = new GuardEngine(orca) } }, { host: f.host })
  const initial = engine.buildSnapshot()
  assert.deepEqual(initial, JSON.parse(JSON.stringify(initial)))
  const active = await engine.refresh()
  assert.equal(active.active.length, 1)
  assert.deepEqual(active, JSON.parse(JSON.stringify(active)))
  await worker.deactivate()
})

test('phone and launch choices persist separately across history clear and restart', async () => {
  const f = makeFixture({ tokens: 1000 })
  const w = await mountWorker(workerModule, { host: f.host })
  await w.request('guard.snapshot')
  await w.request('guard.setSetting', { key: 'mobileReport', value: false })
  await w.request('guard.setSetting', { key: 'launchSurface', value: 'terminal' })
  await w.request('guard.clearHistory')
  await w.deactivate()
  const again = await mountWorker(workerModule, { host: f.host })
  const snap = await again.request('guard.refresh')
  assert.equal(snap.settings.launchSurface, 'terminal')
  assert.equal(snap.settings.mobileReport, false)
  assert.equal(snap.mobile, 'off')
  assert.equal(snap.settings.defaultModel, 'gpt-6.3-astra')
  assert.equal(snap.settings.defaultEffort, 'xhigh')
  assert.equal(f.host.callsOf('settings.set').length, 0)
  await again.deactivate()
})

test('switching language updates the three owned phone files immediately and preserves foreign files', async () => {
  const f = await reportFixture()
  const snap = await f.engine.refresh()
  const alerts = join(f.path, 'Alerts.md')
  const relays = join(f.path, 'Relays.md')
  const english = { ...snap, settings: { ...snap.settings, language: 'en' as const } }
  const cards = snap.active.map(s => ({ ...s, healthReason: 'private-message', closing: {
    phase: 'background' as const, since: snap.updatedAt } }))
  assert.equal(await f.mobile.sync(english, cards, [f.path], false), 'ready')
  const pages = [f.file, alerts, relays].map(p => readFileSync(p, 'utf8'))
  assert.ok(pages[0].includes('Background exit unverified'))
  assert.ok(pages[1].startsWith('# Alerts\n') && pages[2].startsWith('# Relays\n'))
  assert.ok(!pages.some(page => /private-message|\p{Script=Han}/u.test(page)))
  assert.equal(await f.mobile.sync(snap, cards, [f.path], false), 'ready')
  assert.ok(readFileSync(alerts, 'utf8').startsWith('# 关注提醒\n'))
  writeFileSync(relays, '# Relays\nunrelated')
  assert.equal(await f.mobile.sync(english, cards, [f.path], false), 'partial')
  assert.equal(readFileSync(relays, 'utf8'), '# Relays\nunrelated')
  f.engine.stop()
  await f.worker.deactivate()
})

test('mobile report is opt-in by registered folder, throttled and isolated from delivery', async () => {
  const f = await reportFixture()
  const snap = f.engine.buildSnapshot()
  assert.equal(await f.mobile.sync(snap, [], [f.home], false), 'missing')
  assert.equal(existsSync(f.file), false)
  f.agent.title = 'sensitive task title'
  f.agent.terminalId = null
  const first = await f.engine.refresh()
  assert.equal(first.mobile, 'ready')
  const before = f.text()
  assert.ok(before.includes('Chat 000001'))
  assert.ok(before.includes('助手 20 · 用户 3 · 峰值 125,345'))
  assert.ok(!before.includes(f.path) && !before.includes(f.agent.title) && !before.includes(f.agent.sessionId!))
  f.tick(4900)
  f.agent.state = 'waiting'
  await f.engine.refresh()
  assert.equal(f.text(), before)
  f.tick(5200)
  await f.engine.refresh()
  const changed = f.text()
  assert.ok(changed.includes('等待输入'))
  f.tick(59_000)
  await f.engine.refresh()
  assert.equal(f.text(), changed)
  f.tick(1100)
  await f.engine.refresh()
  assert.ok(f.text() !== changed)
  assert.equal(readdirSync(f.path).some(n => n.endsWith('.tmp')), false)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  assert.equal(f.host.callsOf('agent.launch').length, 0)
  assert.equal(f.host.callsOf('notifications.show').length, 0)
  await f.engine.setSetting('mobileReport', false)
  assert.ok(f.text().includes('已关闭') && !f.text().includes('demo'))
  await f.worker.deactivate()
})

test('phone shortcuts upgrade Status v1 in place and clear all owned data when disabled', async () => {
  const f = await reportFixture()
  const header = '# Codex Relay Guard\n\n<!-- codex-relay-guard:mobile-v1 -->\n'
  writeFileSync(f.file, header + 'old snapshot')
  const pages = ['Status.md', 'Alerts.md', 'Relays.md'].map(name => join(f.path, name))
  const read = () => pages.map(path => readFileSync(path, 'utf8'))
  f.agent.state = 'blocked'
  assert.equal((await f.engine.refresh()).mobile, 'ready')
  const [status, alerts, relays] = read()
  assert.ok(status.startsWith(header) && !status.includes('old snapshot'))
  assert.ok(status.includes('Alerts.md') && status.includes('Relays.md'))
  assert.ok(alerts.includes('待确认') && alerts.includes('助手 20'))
  assert.ok(relays.includes('暂无接力记录') && !relays.includes('助手 20'))
  assert.equal(new Set(read().map(s => s.match(/桌面更新 .+/)?.[0])).size, 1)
  f.tick(5_000)
  f.agent.state = 'working'
  await f.engine.refresh()
  assert.deepEqual(read(), [status, alerts, relays])
  f.tick(5_000)
  await f.engine.refresh()
  assert.ok(!read()[1].includes('待确认'))
  assert.equal(read()[2], relays)
  await f.engine.setSetting('mobileReport', false)
  for (const page of read()) assert.ok(page.includes('已关闭') && !page.includes('助手 20'))
  await f.engine.setSetting('mobileReport', true)
  assert.ok(read().every(p => !p.includes('已关闭')))
  assert.equal(f.host.callsOf('terminal.sendText').length + f.host.callsOf('agent.launch').length, 0)
  await f.worker.deactivate()
})

test('a conflicting shortcut never takes down Status, another view, or off-mode redaction', async () => {
  const f = await reportFixture()
  const alerts = join(f.path, 'Alerts.md')
  const relays = join(f.path, 'Relays.md')
  const foreign = '# Codex Relay Guard\n\n<!-- codex-relay-guard:mobile-v1 -->\nwrong view'
  writeFileSync(alerts, foreign)
  const snap = await f.engine.refresh()
  assert.equal(snap.mobile, 'partial')
  assert.equal(snap.lastError, null)
  assert.ok(f.text().includes('助手 20') && existsSync(relays))
  assert.equal(readFileSync(alerts, 'utf8'), foreign)
  rmSync(alerts)
  f.tick(15_000)
  f.agent.state = 'waiting'
  assert.equal((await f.engine.refresh()).mobile, 'partial')
  assert.ok(f.text().includes('等待输入') && !existsSync(alerts))
  f.tick(15_000)
  assert.equal((await f.engine.refresh()).mobile, 'ready')
  assert.ok(readFileSync(alerts, 'utf8').includes('桌面更新'))
  writeFileSync(relays, 'unrelated')
  await f.engine.setSetting('mobileReport', false)
  assert.ok(f.text().includes('已关闭') && readFileSync(alerts, 'utf8').includes('已关闭'))
  assert.equal(readFileSync(relays, 'utf8'), 'unrelated')
  assert.equal(readdirSync(f.path).some(n => n.endsWith('.tmp')), false)
  await f.worker.deactivate()
})

test('an unregistered folder, disabled first scan or foreign Status creates no shortcuts', async () => {
  const f = await reportFixture()
  const snap = f.engine.buildSnapshot()
  const before = readdirSync(f.path)
  assert.equal(await f.mobile.sync(snap, [], [], false), 'missing')
  assert.equal(await f.mobile.sync({ ...snap, settings: { ...snap.settings, mobileReport: false } },
    [], [f.path], false), 'off')
  assert.deepEqual(readdirSync(f.path), before)
  writeFileSync(f.file, 'foreign')
  assert.equal(await f.mobile.sync(snap, [], [f.path], false), 'error')
  assert.equal(existsSync(join(f.path, 'Alerts.md')), false)
  assert.equal(existsSync(join(f.path, 'Relays.md')), false)
  await f.worker.deactivate()
})

test('turning off redacts both shortcuts even when Status was replaced by an unrelated file', async () => {
  const f = await reportFixture()
  await f.engine.refresh()
  writeFileSync(f.file, 'foreign')
  const off = await f.engine.setSetting('mobileReport', false)
  assert.equal(off.mobile, 'error')
  assert.equal(f.text(), 'foreign')
  for (const name of ['Alerts.md', 'Relays.md']) {
    const body = readFileSync(join(f.path, name), 'utf8')
    assert.ok(body.includes('已关闭') && !body.includes('demo'))
  }
  await f.worker.deactivate()
})

test('all phone pages flag partial scans and recover on the very next complete scan', async () => {
  const f = await reportFixture()
  const snap = await f.engine.refresh()
  const read = () => ['Status.md', 'Alerts.md', 'Relays.md'].map(n => readFileSync(join(f.path, n), 'utf8'))
  const sync = (ms: number, partial: boolean) => f.mobile.sync({ ...snap, updatedAt: snap.updatedAt + ms },
    snap.active, [f.path], partial)
  await sync(1_000, true)
  assert.ok(read().every(s => s.includes('扫描不完整')))
  await sync(2_000, false)
  assert.ok(read().every(s => !s.includes('扫描不完整')))
  const before = read()
  await sync(61_999, false)
  assert.deepEqual(read(), before)
  await sync(62_000, false)
  assert.ok(read().every((s, i) => s !== before[i]))
  await f.worker.deactivate()
})

test('phone keeps ended interruptions in the focus view until expiry or a resumed session', async () => {
  const f = await reportFixture()
  const snapshot = await f.engine.refresh()
  const read = () => readFileSync(join(f.path, 'Alerts.md'), 'utf8')
  const live = { ...snapshot.active[0], contextTokens: 20_000 }
  const ended = { ...live, agentState: 'done' as const, health: 'interrupted' as const, lastEventAt: snapshot.updatedAt }
  const sync = (ms: number, cards: typeof live[]) => f.mobile.sync({ ...snapshot, updatedAt: snapshot.updatedAt + ms },
    cards, [f.path], false)
  await sync(10_000, [ended])
  assert.ok(read().includes('异常待核对'))
  await sync(20_000, [live])
  assert.ok(!read().includes('异常待核对'))
  await sync(30_000, [ended])
  await sync(589_000, [])
  assert.ok(read().includes('异常待核对'))
  await sync(600_000, [])
  assert.ok(!read().includes('异常待核对'))
  await f.worker.deactivate()
})

test('healthy completion remains on phone after tab disappears then expires, without desktop review', async () => {
  const f = await reportFixture()
  f.agent.state = 'done'
  f.agent.stateStartedAt = f.now()
  const snapshot = await f.engine.refresh()
  assert.equal(snapshot.finished.length, 0)
  assert.ok(f.text().includes('近期结束 · 1'))
  assert.ok(f.text().includes('助手 20 · 用户 3'))
  f.agents.length = 0
  f.tick(60_000)
  await f.engine.refresh()
  assert.ok(f.text().includes('近期结束 · 1'))
  f.tick(240_000)
  await f.engine.refresh()
  assert.ok(f.text().includes('近期结束 · 0'))
  await f.worker.deactivate()
})

test('phone shows only recent relay outcomes, with fallback and no private handles', async () => {
  const f = await reportFixture()
  const snap = await f.engine.refresh()
  const record = { id: 'private-record', project: 'demo', workspaceId: 'local', branch: null,
    rounds: 75, contextTokens: 120_000, chainCount: 1, relayedToTerminalId: 'private-handle',
    handoffStatus: 'CONTINUE' as const, completedAt: snap.updatedAt }
  const body = mobileContent({ ...snap, recent: [
    { ...record, outcome: 'relayed', surface: 'terminal', fallback: true },
    { ...record, outcome: 'needs_review', surface: 'chat' },
    { ...record, outcome: 'blocked', completedAt: snap.updatedAt - 610_000 }
  ] }, [], false)
  assert.ok(body.includes('降级 CLI') && body.includes('Chat · 投递待核对，勿重发'))
  assert.ok(!body.includes('private') && !body.includes('交接受阻'))
  await f.worker.deactivate()
})

test('mobile errors and unrelated files stay isolated from the Guard cycle', async () => {
  const f = await reportFixture()
  writeFileSync(f.file, 'unrelated document')
  const snap = await f.engine.refresh()
  assert.equal(snap.mobile, 'error')
  assert.equal(snap.lastError, null)
  assert.equal(snap.active[0].rounds, 20)
  assert.equal(f.text(), 'unrelated document')
  rmSync(f.file)
  f.tick(20_000)
  assert.equal((await f.engine.refresh()).mobile, 'error')
  assert.equal(existsSync(f.file), false)
  f.tick(10_000)
  assert.equal((await f.engine.refresh()).mobile, 'ready')
  assert.ok(f.text().includes('助手 20'))
  await f.worker.deactivate()
})

test('phone uses allowlisted labels and shows uncertainty, high water and brake states', async () => {
  const f = await reportFixture()
  const snapshot = await f.engine.refresh()
  const c = { ...snapshot.active[0], healthReason: 'sensitive reason', title: 'sensitive title',
    project: 'sample\n![pic](https://host)', branch: 'main\n## x', terminalId: 'term_123456' }
  const body = mobileContent({ ...snapshot, lastError: 'sensitive error' }, [
    { ...c, health: 'stalled', binding: 'observed' },
    { ...c, terminalId: null, agentState: 'done', health: 'interrupted', missingTools: 2 },
    { ...c, health: 'braked', defense: 'sent', rounds: 100, brakeTurns: 1, userTurns: 2, userRoles: 1 },
    { ...c, binding: 'previous', defense: 'unconfirmed', incomplete: true },
    { ...c, binding: 'unknown', roundStatus: 'unknown' }
  ], true)
  for (const value of ['扫描不完整', 'CLI 123456', 'Chat 000001', '疑似停滞', '估算', '已刹车', '终极刹车已发',
    '终极回执不明', '缺 2 个工具返回', '异常待核对', '勿续发', '日志不完整', '助手 —', '含刹车输入 1']) {
    assert.ok(body.includes(value), value)
  }
  for (const value of ['sensitive', 'https:', '![', '## x', c.workspacePath, c.sessionId!]) {
    assert.equal(body.includes(value), false)
  }
  await f.worker.deactivate()
})

test('new Chat never reports 130 minutes of idle time from an unmatched or header-only log', async () => {
  const f = await stallFixture(0)
  const id = f.agent.sessionId
  f.agent.sessionId = 'missing'
  for (const sessionId of ['missing', id]) {
    f.agent.sessionId = sessionId
    const snap = await f.scan()
    assert.equal(snap.active[0].health, 'normal')
    assert.equal(snap.active[0].showActivityTime, false)
    assert.equal(snap.active[0].rounds, 0)
    assert.equal(snap.active[0].contextTokens, 0)
    assert.equal(snap.logs.length, 0)
    f.tick(6 * 60_000)
    assert.equal((await f.scan()).active[0].health, 'normal')
  }
  assert.equal(f.host.callsOf('notifications.show').length, 0)
  await f.worker.deactivate()
})

test('first response wait gets a full observation interval, alerts once, then recovers on activity', async () => {
  const f = await stallFixture(0)
  f.event('task_started', f.agent.stateStartedAt)
  const first = await f.scan()
  assert.equal(first.active[0].health, 'normal')
  assert.equal(first.active[0].showActivityTime, false)
  f.tick(299_999)
  assert.equal((await f.scan()).active[0].health, 'normal')
  f.tick(1)
  const stalled = await f.scan()
  assert.equal(stalled.active[0].health, 'stalled')
  assert.equal(stalled.active[0].healthReason, '已持续 5 分钟无新进展，请核对原窗口')
  assert.equal((await f.scan()).logs.length, 1)
  assert.equal(f.host.callsOf('notifications.show').length, 1)
  f.event('user_message')
  assert.equal((await f.scan()).active[0].health, 'normal')
  f.tick(300_000)
  assert.equal((await f.scan()).active[0].health, 'stalled')
  assert.equal(f.host.callsOf('notifications.show').length, 2)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  assert.equal(f.host.callsOf('agent.launch').length, 0)
  await f.worker.deactivate()
})

test('a verified unanswered message can already be stalled on first scan', async () => {
  const f = await stallFixture(0, 360_000)
  f.event('user_message', f.agent.stateStartedAt)
  f.event('stream_error')
  const [row] = (await f.scan()).active
  assert.equal(row.health, 'stalled')
  assert.equal(row.lastEventAt, f.agent.stateStartedAt)
  assert.equal(row.rounds, 0)
  await f.worker.deactivate()
})

test('retry chatter and repeated usage do not mask an idle turn, real progress recovers', async () => {
  const f = await stallFixture(3, 1000)
  f.event('user_message')
  assert.equal((await f.scan()).active[0].health, 'normal')
  for (let i = 1; i <= 6; i++) {
    f.tick(60_000)
    f.event('stream_error')
    f.event('warning')
    appendFileSync(f.file, JSON.stringify({ timestamp: f.now(), type: 'event_msg',
      payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 3000 } } } }) + '\n')
    const [row] = (await f.scan()).active
    assert.equal(row.health, i < 5 ? 'normal' : 'stalled')
    assert.equal(row.rounds, 3)
  }
  assert.equal(f.host.callsOf('notifications.show').length, 1)
  for (const type of ['reasoning', 'function_call', 'function_call_output']) {
    appendFileSync(f.file, JSON.stringify({ timestamp: f.now(), type: 'response_item',
      payload: { type, call_id: 'demo' } }) + '\n')
    assert.equal((await f.scan()).active[0].health, 'normal')
    f.tick(290_000)
  }
  assert.equal((await f.scan()).active[0].health, 'normal')
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  assert.equal(f.host.callsOf('agent.launch').length, 0)
  await f.worker.deactivate()
})

test('resuming from waiting, blocked, done or a missing pane never inherits idle time', async () => {
  const f = await stallFixture(2, 1000)
  await f.scan()
  for (const state of ['waiting', 'blocked', 'done', 'missing']) {
    if (state === 'missing') f.agents.pop()
    else f.agent.state = state
    await f.scan()
    f.tick(8 * 60_000)
    if (state === 'missing') f.agents.push(f.agent)
    f.agent.state = 'working' // Host may reuse the exact previous stateStartedAt.
    const resumed = await f.scan()
    assert.equal(resumed.active[0].health, 'normal', state)
    assert.equal(resumed.active[0].showActivityTime, false, state)
    assert.equal(resumed.active[0].rounds, 2)
    assert.equal(resumed.active[0].stateStartedAt, f.agent.stateStartedAt)
  }
  assert.equal(f.host.callsOf('notifications.show').length, 0)
  f.tick(300_000)
  assert.equal((await f.scan()).active[0].health, 'stalled')
  await f.worker.deactivate()
})

test('new working generation outranks prior log times, delayed events and completed logs', async () => {
  const f = await stallFixture(3)
  f.agent.stateStartedAt = f.now() - 2000
  assert.equal((await f.scan()).active[0].health, 'normal')
  f.tick(290_000)
  f.agent.stateStartedAt = f.now()
  f.event('user_message', f.now() - 60 * 60_000)
  const fresh = await f.scan()
  assert.equal(fresh.active[0].showActivityTime, false)
  f.tick(290_000)
  assert.equal((await f.scan()).active[0].health, 'normal')
  f.event('task_complete')
  f.tick(310_000)
  assert.equal((await f.scan()).active[0].health, 'normal')
  assert.equal(f.host.callsOf('notifications.show').length, 0)
  await f.worker.deactivate()
})

test('ambiguous, incomplete and just rebound work cannot borrow an old stall clock', async () => {
  const f = await stallFixture(4)
  f.agents.push({ ...f.agent, terminalId: 'other' })
  assert.equal((await f.scan()).active.some(s => s.health === 'stalled'), false)
  f.agents.pop()
  appendFileSync(f.file, '{"type":"event_msg","payload":')
  f.tick(600_000)
  assert.equal((await f.scan()).active[0].health, 'normal')
  appendFileSync(f.file, '{"type":"user_message"}}\n')
  assert.equal((await f.scan()).active[0].health, 'normal')
  assert.equal(f.host.callsOf('notifications.show').length, 0)
  f.tick(300_000)
  assert.equal((await f.scan()).active[0].health, 'stalled')
  await f.worker.deactivate()
})

test('worker restart preserves a verified first-response timer and does not repeat the alert', async () => {
  const f = await stallFixture(0)
  f.event('task_started', f.agent.stateStartedAt)
  await f.scan()
  f.tick(280_000)
  await f.worker.deactivate()
  const restart = async () => {
    let engine!: GuardEngine
    const worker = await mountWorker({ default: (orca: OrcaWorkerApi) => {
      engine = new GuardEngine(orca, { now: f.now })
    } }, { host: f.host })
    const snap = await engine.refresh()
    await worker.deactivate()
    return snap
  }
  assert.equal((await restart()).active[0].health, 'normal')
  f.tick(20_000)
  assert.equal((await restart()).active[0].health, 'stalled')
  assert.equal((await restart()).logs.length, 1)
  assert.equal(f.host.callsOf('notifications.show').length, 1)
})

test('idle scans publish the three-minute cutoff exactly once without losing the one-hour grant', async () => {
  const f = makeFixture({ rounds: 18, tokens: 12_000 })
  f.agent.state = 'done'
  f.agent.terminalId = null
  const at = f.agent.stateStartedAt
  const file = f.addLog(cliThread, 18)
  appendModel(file, 'gpt-6.3-astra', 'xhigh', at)
  appendFileSync(file, logEvent('task_complete', at, { turn_id: '1' }))
  let now = at + 179999, engine!: GuardEngine
  const w = await mountWorker({ default: orca => {
    engine = new GuardEngine(orca, { now: () => now, desktop: {
      openPanel: async () => {}, launch: async () => { throw Error() },
      submitPlan: async () => { throw Error() }, resolveChat: async () => null
    } })
  } }, { host: f.host })
  const before = await engine.refresh()
  assert.ok(before.finished[0].canAuthorize)
  assert.equal(retireCard(before.finished[0], before.updatedAt), false)
  assert.equal(engine.canPollSlowly(), true)
  const posts = w.posts.length
  now++
  const after = await engine.refresh()
  assert.ok(after.finished[0].canAuthorize && retireCard(after.finished[0], after.updatedAt))
  assert.equal(w.posts.length, posts + 1)
  now += 60000
  await engine.refresh()
  assert.equal(w.posts.length, posts + 1)
  now = at + 3600000
  assert.equal((await engine.refresh()).finished.length, 0)
  assert.equal(f.host.callsOf('agent.launch').length, 0)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  await w.deactivate()
})

test('an unseen interruption survives tab loss and restart, stale acknowledgments never hide the new event', async () => {
  const f = makeFixture({ interrupted: true, ageMs: 7200000, tokens: 10000 })
  f.agent.state = 'done'
  f.host.respond('terminal.focus', { focused: true })
  const w = await mountWorker(workerModule, { host: f.host })
  const snap = await w.request('guard.snapshot')
  const old = snap.reviews![0]
  assert.equal(snap.active.length + snap.finished.length, 0)
  assert.ok(old.reason.includes('中断') && old.ref)
  assert.ok((await w.request('guard.locate', old.ref!)).focused)
  f.agents.pop()
  const removed = await w.request('guard.refresh')
  assert.equal(removed.reviews![0].id, old.id)
  assert.equal(removed.reviews![0].ref, undefined)
  assert.ok(!JSON.stringify(removed.reviews).includes(f.path))
  await w.deactivate()
  const next = await mountWorker(workerModule, { host: f.host })
  assert.equal((await next.request('guard.snapshot')).reviews![0].id, old.id)
  f.agents.push(f.agent)
  f.agent.stateStartedAt += 1000
  const both = await next.request('guard.refresh')
  assert.equal(both.reviews!.length, 2)
  const cycles = f.host.callsOf('workspace.list').length
  const ack = () => next.request('guard.acknowledgeReview', { id: old.id })
  assert.equal((await ack()).reviews!.length, 1)
  assert.equal((await ack()).reviews![0].id, both.reviews![0].id)
  assert.equal(f.host.callsOf('workspace.list').length, cycles)
  await next.deactivate()
  const last = await mountWorker(workerModule, { host: f.host })
  assert.equal((await last.request('guard.snapshot')).reviews!.length, 1)
  assert.equal(f.host.callsOf('terminal.sendText').length + f.host.callsOf('agent.launch').length, 0)
  await last.deactivate()
})

test('missing tool results survive the ordinary notice deadline and no review is inferred from a clean close', async () => {
  const f = makeFixture({ rounds: 18, tokens: 12000, ageMs: 7200000 })
  f.agent.state = 'done'
  const at = f.agent.stateStartedAt
  const file = f.addLog(cliThread, 18)
  appendFileSync(file, JSON.stringify({ timestamp: at, type: 'response_item', payload: {
    type: 'function_call', name: 'exec_command', call_id: 'missing' } }) + '\n' +
    logEvent('task_complete', at, { turn_id: '1' }))
  const other = '11111111-1111-4111-8111-000000000002'
  f.agents.push({ ...f.agent, terminalId: 'another', sessionId: other })
  appendFileSync(f.addLog(other, 20), logEvent('task_complete', at, { turn_id: '1' }))
  const worker = await mountWorker(workerModule, { host: f.host })
  const snap = await worker.request('guard.snapshot')
  assert.equal(snap.reviews!.length, 1)
  assert.ok(snap.reviews![0].reason.includes('缺 1 个工具返回'))
  assert.equal(snap.reviews![0].ref?.rolloutId, cliThread)
  assert.equal(snap.finished.length, 0)
  await worker.deactivate()
})

test('failed review persistence keeps the notice visible and delivery fences intact', async () => {
  const f = makeFixture({ interrupted: true, ageMs: 900000, tokens: 10000 })
  f.agent.state = 'done'
  const worker = await mountWorker(workerModule, { host: f.host })
  const { id } = (await worker.request('guard.snapshot')).reviews![0]
  f.host.respond('storage.set', () => { throw Error('synthetic failure') })
  const failed = await worker.request('guard.acknowledgeReview', { id }).then(() => false, () => true)
  assert.ok(failed)
  assert.equal((await worker.request('guard.refresh')).reviews![0].id, id)
  assert.equal(f.host.callsOf('agent.launch').length, 0)
  await worker.deactivate()
})

test('expired interruptions leave the live queue with a durable notice, keeping terminals intact', async () => {
  const { host, agent } = makeFixture({ interrupted: true, ageMs: 601_000 })
  const worker = await mountWorker(workerModule, { host })
  const active = (await worker.request('guard.snapshot')).active[0]
  assert.equal(active.health, 'interrupted')
  const unchanged = await worker.request('guard.dismissInterrupted', {
    key: active.key, lastEventAt: active.lastEventAt
  })
  assert.equal(unchanged.active.length, 1)
  agent.state = 'done'
  agent.stateStartedAt = Date.now()
  const expired = await worker.request('guard.refresh')
  assert.equal(expired.active.length, 0)
  assert.equal(expired.finished.length, 0)
  assert.equal(expired.summary.alertCount, 0)
  assert.equal(expired.reviews?.length, 1)
  assert.equal(host.callsOf('terminal.sendText').length, 0)
  assert.equal(host.callsOf('agent.launch').length, 0)
  await worker.deactivate()
})

test('dismiss a recent done interruption once, persist across restart and show it again on resume', async () => {
  const { host, agent } = makeFixture({ interrupted: true, ageMs: 120_000 })
  agent.state = 'done'
  const worker = await mountWorker(workerModule, { host })
  const snap = await worker.request('guard.snapshot')
  const card = snap.active[0]
  assert.equal(card.health, 'interrupted')
  assert.equal(snap.summary.activeCount, 0)
  assert.equal(snap.summary.alertCount, 1)
  assert.ok(JSON.stringify(host.callsOf('statusBar.update')).includes('活跃 0 · 已结束 1'))
  const input = { key: card.key, lastEventAt: card.lastEventAt }
  const wrongEvent = await worker.request('guard.dismissInterrupted', { ...input, reviewId: 'another-event' })
  assert.equal(wrongEvent.active.length, 1)
  assert.equal(wrongEvent.reviews?.length, 1)
  const stale = await worker.request('guard.dismissInterrupted', { ...input, lastEventAt: 1 })
  assert.equal(stale.active.length, 1)
  const cycles = host.callsOf('workspace.list').length
  const removed = await worker.request('guard.dismissInterrupted', input)
  assert.equal(removed.active.length, 0)
  assert.equal(removed.summary.alertCount, 0)
  assert.equal(removed.reviews?.length, 0)
  assert.equal(host.callsOf('workspace.list').length, cycles)
  assert.equal((await worker.request('guard.refresh')).active.length, 0)
  await worker.deactivate()
  const restarted = await mountWorker(workerModule, { host })
  assert.equal((await restarted.request('guard.snapshot')).active.length, 0)
  agent.state = 'working'
  assert.equal((await restarted.request('guard.refresh')).active[0].health, 'interrupted')
  assert.equal(host.callsOf('agent.launch').length, 0)
  assert.equal(host.callsOf('terminal.sendText').length, 0)
  assert.deepEqual(restarted.refusals, [])
  await restarted.deactivate()
})

test('counts API responses at the default threshold and honors a saved 50-round setting', async () => {
  for (const threshold of [75, 50]) {
    const { host, agent, addLog } = makeFixture({
      rounds: threshold - 1, tokens: 40_000, warningRounds: threshold === 50 ? 50 : undefined
    })
    const worker = await mountWorker(workerModule, { host })
    const before = await worker.request('guard.snapshot')
    assert.equal(before.settings.warningRounds, threshold)
    assert.equal(before.settings.warningTokensK, 180)
    assert.equal(before.active[0].rounds, threshold - 1)
    assert.equal(before.active[0].toolCalls, threshold - 1)
    assert.equal(host.callsOf('terminal.sendText').length, 0)
    addLog(agent.sessionId!, threshold)
    const at = await worker.request('guard.refresh')
    assert.equal(at.active[0].rounds, threshold)
    assert.equal(at.active[0].warned, true)
    assert.equal(host.callsOf('terminal.sendText').length, 1)
    await worker.deactivate()
  }
})

test('both Pirten minima apply independently and a new user turn clears the notice', async () => {
  const { host, agent, addLog } = makeFixture({ rounds: 15, userTurns: 1, tokens: 12_000 })
  const worker = await mountWorker(workerModule, { host })
  let snap = await worker.request('guard.snapshot')
  assert.equal(snap.active[0].userTurns, 1)
  assert.equal(snap.active[0].roundStatus, 'below_minimum')
  assert.equal(snap.summary.warningCount, 1)
  addLog(agent.sessionId!, 14, 2)
  snap = await worker.request('guard.refresh')
  assert.equal(snap.active[0].userTurns, 2)
  assert.equal(snap.active[0].roundStatus, 'below_minimum')
  addLog(agent.sessionId!, 16, 2)
  snap = await worker.request('guard.refresh')
  assert.equal(snap.active[0].roundStatus, 'in_range')
  assert.equal(snap.summary.warningCount, 0)
  agent.state = 'done'
  snap = await worker.request('guard.refresh')
  assert.equal(snap.finished.length, 0)
  assert.equal(host.callsOf('terminal.sendText').length, 0)
  assert.equal(host.callsOf('agent.launch').length, 0)
  await worker.deactivate()
})

test('a short completion leaves on resumption and a new shortfall survives the old expiry', async () => {
  const { host, agent, addLog } = makeFixture({ rounds: 14, tokens: 25_000 })
  const worker = await mountWorker(workerModule, { host })
  await worker.request('guard.snapshot')
  agent.state = 'done'
  let snap = await worker.request('guard.refresh')
  assert.equal(snap.active.length, 0)
  assert.equal(snap.summary.activeCount, 0)
  assert.equal(snap.finished[0].roundStatus, 'below_minimum')
  assert.equal(snap.finished[0].agentState, 'done')
  agent.state = 'working'
  addLog(agent.sessionId!, 15)
  snap = await worker.request('guard.refresh')
  assert.equal(snap.finished.length, 0)
  assert.equal(snap.active[0].roundStatus, 'in_range')
  agent.state = 'done'
  agent.stateStartedAt = Date.now() - 301_000
  addLog(agent.sessionId!, 16, 1)
  snap = await worker.request('guard.refresh')
  assert.equal(snap.finished.length, 1)
  assert.ok(snap.finished[0].followUp)
  await worker.deactivate()
})

test('100 is inclusive but neither manual nor automatic brakes may add another round', async () => {
  const { host, agent, addLog } = makeFixture({ rounds: 100 })
  const worker = await mountWorker(workerModule, { host })
  const snap = await worker.request('guard.snapshot')
  assert.equal(snap.active[0].roundStatus, 'in_range')
  assert.equal(snap.active[0].brakeUnavailable, true)
  assert.equal(snap.summary.alertCount, 1)
  assert.equal((await worker.request('guard.brake', { key: snap.active[0].key })).ok, false)
  addLog(agent.sessionId!, 101)
  assert.equal((await worker.request('guard.refresh')).active[0].roundStatus, 'over_limit')
  assert.equal(host.callsOf('terminal.sendText').length, 0)
  assert.equal(host.callsOf('agent.launch').length, 0)
  await worker.deactivate()
})

test('rejects malformed, incomplete, foreign and mismatched handoffs, then consumes a valid one once', async () => {
  const { host, agent, writeDoc } = makeFixture()
  const worker = await mountWorker(workerModule, { host })
  await worker.request('guard.snapshot')
  const valid = continueDoc(host, 'demo', 'fixture-t1')
  agent.state = 'done'
  for (const invalid of ['work in progress', valid.replace('# demo', '# other'),
    valid.replace('## 已改文件', '## files'), valid.replace('guard: ', 'guard: a'),
    valid.replace('## 已改文件', '```md\n## 已改文件') + '\n```',
    valid.replace('## 下一步清单', '## 下一步清单\n<!-- draft') + '\n-->']) {
    writeDoc(invalid)
    const snap = await worker.request('guard.refresh')
    assert.equal(snap.active[0].health, 'interrupted')
    assert.equal(host.callsOf('agent.launch').length, 0)
  }
  writeDoc(valid)
  await Promise.all([worker.request('guard.refresh'), worker.request('guard.refresh')])
  await worker.deactivate()
  const restarted = await mountWorker(workerModule, { host })
  await restarted.request('guard.refresh')
  assert.equal(host.callsOf('agent.launch').length, 1)
  assert.equal(host.callsOf('terminal.sendText').length, 1)
  await restarted.deactivate()
})

test('paused guard never launches a pending handoff on completion or after re-enable', async () => {
  const { host, agent, writeDoc } = makeFixture()
  const worker = await mountWorker(workerModule, { host })
  await worker.request('guard.snapshot')
  await worker.request('guard.setSetting', { key: 'enabled', value: false })
  writeDoc()
  agent.state = 'done'
  const snap = await worker.request('guard.refresh')
  assert.equal(snap.recent[0].outcome, 'manual_stop')
  await worker.request('guard.setSetting', { key: 'enabled', value: true })
  assert.equal(host.callsOf('agent.launch').length, 0)
  await worker.deactivate()
})

for (const mode of ['strict-99', 'strict-100', 'general-101', 'strict-250k', 'general-250k', 'past-error', 'pending-100']) {
  test('ordinary relay rechecks the source after the brake · ' + mode, async () => {
    const general = mode.startsWith('general')
    const rounds = mode.endsWith('250k') || mode === 'past-error' ? 20 : 98
    const f = makeFixture({ rounds })
    const file = f.addLog(cliThread, rounds)
    const at = Date.now()
    appendModel(file, general ? 'lab/general' : 'gpt-6.3-astra', general ? 'medium' : 'xhigh', at)
    const w = await mountWorker(workerModule, { host: f.host })
    assert.ok((await w.request('guard.snapshot')).active[0].warned)
    if (mode === 'past-error') appendFileSync(file, logEvent('error', at + 1) +
      logEvent('task_started', at + 2, { turn_id: 'new' }))
    const end = mode === 'strict-100' ? 100 : mode === 'general-101' ? 101 : rounds + 1
    for (let n = rounds + 1; n <= end; n++)
      appendFileSync(file, usageEvent(at + n, n, mode.endsWith('250k') ? 250000 : 190000))
    if (mode === 'pending-100') appendFileSync(file, JSON.stringify({ type: 'token_usage_record',
      payload: { response_id: 'last', usage: { output_tokens: 1, total_tokens: 190000 } } }) + '\n')
    appendFileSync(file, logEvent('task_complete', at + 110, { turn_id: mode === 'past-error' ? 'new' : '1' }))
    f.writeDoc()
    f.agent.state = 'done'
    const snap = await w.request('guard.refresh')
    const allow = mode === 'strict-99' || mode === 'general-101'
    assert.equal(snap.recent[0]?.outcome, allow ? 'relayed' : 'manual_stop')
    if (!allow) {
      assert.equal(snap.reviews!.length, 1)
      assert.match(snap.reviews![0].reason, /100 轮|250K|中断|报错/)
    }
    await w.deactivate()
    const next = await mountWorker(workerModule, { host: f.host })
    assert.equal((await next.request('guard.refresh')).recent.length, 1)
    assert.equal(f.host.callsOf('agent.launch').length, Number(allow))
    assert.equal(f.host.callsOf('terminal.sendText').length, 1)
    await next.deactivate()
  })
}

for (const mode of ['before-done', 'before-launch', 'before-brake']) {
  test('ordinary handoff stays on the branch that received the stop · ' + mode, async () => {
    const f = makeFixture()
    let engine!: GuardEngine, branch = 'main', launches = 0, reads = 0
    f.host.respond('workspace.list', () => {
      if (++reads === 2 && mode === 'before-brake') branch = 'other'
      return { workspaces: [{ id: 'fixture', kind: 'worktree', project: 'demo', name: 'demo',
        path: f.path, branch, hostId: 'local' }], truncated: false }
    })
    const worker = await mountWorker({ default: orca => {
      engine = new GuardEngine(orca, { desktop: {
        openPanel: async () => {},
        launch: async spec => {
          if (mode === 'before-launch') branch = 'other'
          if (!await spec.canLaunch?.()) throw Error('cancelled')
          launches++
          return { terminalId: 'synthetic-next', terminalCreated: true, promptDelivered: true }
        }
      } })
    } }, { host: f.host })
    const first = await engine.refresh()
    if (mode === 'before-brake') {
      assert.equal(f.host.callsOf('terminal.sendText').length, 0)
      assert.ok((await engine.refresh()).active[0].warned)
    } else {
      assert.ok(first.active[0].warned)
      if (mode === 'before-done') branch = 'other'
      f.writeDoc()
      f.agent.state = 'done'
      const end = await engine.refresh()
      assert.equal(launches, 0)
      if (mode === 'before-done') assert.match(end.reviews![0].reason, /分支/)
      branch = 'main'
      await engine.refresh()
      assert.equal(launches, 0)
    }
    assert.equal(f.host.callsOf('terminal.sendText').length, 1)
    engine.stop()
    await worker.deactivate()
  })
}

for (const mode of ['current', 'sending', 'session-only', 'late', 'stale', 'foreign', 'other-workspace', 'other-terminal']) {
  test('ordinary relay keeps a matching failure across a burst of host events · ' + mode, async () => {
    const f = makeFixture()
    let engine!: GuardEngine, attempts = 0
    const report = () => {
      const since = f.agent.stateStartedAt - Number(mode === 'stale')
      const event = { workspaceId: 'fixture', paneKey: 'synthetic',
        workspaceListId: mode === 'other-workspace' ? 'other' : 'fixture',
        terminalId: mode === 'session-only' ? undefined : mode === 'other-terminal' ? 'other' : f.agent.terminalId!,
        sessionId: mode === 'foreign' ? successorThread : cliThread, receivedAt: since }
      engine.recordAgentStatusEvent({ ...event, state: 'done',
        mainAgent: { state: 'done', stateStartedAt: since, outcome: 'failure' } })
      // Leave the mismatched hint visible through the final launch check.
      if (!mode.startsWith('other-')) engine.recordAgentStatusEvent({ ...event, state: 'working',
        mainAgent: { state: 'working', stateStartedAt: since + 1 } })
    }
    const worker = await mountWorker({ default: orca => {
      engine = new GuardEngine(orca, { desktop: {
        openPanel: async () => {},
        launch: async spec => {
          if (mode === 'late') report()
          if (!await spec.canLaunch?.()) throw Error('cancelled')
          attempts++
          return { terminalId: 'synthetic-next', terminalCreated: true, promptDelivered: true }
        }
      } })
    } }, { host: f.host })
    if (mode === 'sending') f.host.respond('terminal.sendText', () => {
      report()
      return { accepted: true }
    })
    assert.ok((await engine.refresh()).active[0].warned)
    f.writeDoc()
    f.agent.state = 'done'
    if (mode !== 'late' && mode !== 'sending') report()
    const end = await engine.refresh()
    const allow = mode === 'stale' || mode === 'foreign' || mode.startsWith('other-')
    assert.equal(attempts, Number(allow))
    if (!allow) assert.equal(end.reviews!.length, 1)
    await worker.deactivate()
    const next = await mountWorker(workerModule, { host: f.host })
    const restored = await next.request('guard.refresh')
    assert.equal(restored.reviews!.length, Number(!allow))
    assert.equal(f.host.callsOf('agent.launch').length, 0)
    assert.equal(f.host.callsOf('terminal.sendText').length, 1)
    await next.deactivate()
  })
}

test('a token-heavy short task cannot qualify itself by writing the handoff', async () => {
  const { host, agent, addLog, writeDoc } = makeFixture({ rounds: 2 })
  const worker = await mountWorker(workerModule, { host })
  await worker.request('guard.snapshot')
  addLog(agent.sessionId!, 20)
  writeDoc()
  agent.state = 'done'
  const snap = await worker.request('guard.refresh')
  assert.equal(snap.recent[0].outcome, 'manual_stop')
  assert.equal(host.callsOf('agent.launch').length, 0)
  await worker.deactivate()
})

test('does not send to waiting, blocked, unbound or mismatched sessions, or reuse old metrics', async () => {
  const { host, agent } = makeFixture()
  agent.state = 'waiting'
  const worker = await mountWorker(workerModule, { host })
  await worker.request('guard.snapshot')
  agent.state = 'blocked'
  const manual = await worker.request('guard.brake', { key: 'term:fixture-t1' })
  assert.equal(manual.ok, false)
  agent.state = 'working'
  agent.sessionId = null
  await worker.request('guard.refresh')
  agent.sessionId = '11111111-1111-4111-8111-000000000002'
  const snap = await worker.request('guard.refresh')
  assert.equal(snap.active[0].rounds, 0)
  assert.equal(host.callsOf('terminal.sendText').length, 0)
  await worker.deactivate()
})

test('only one Codex terminal can write a workspace handoff at once', async () => {
  const { host, agent, agents, addLog } = makeFixture()
  const otherId = '11111111-1111-4111-8111-000000000003'
  addLog(otherId)
  agents.push({ ...agent, terminalId: 'fixture-t2', sessionId: otherId })
  const worker = await mountWorker(workerModule, { host })
  const snap = await worker.request('guard.snapshot')
  assert.equal(snap.active.length, 2)
  assert.equal(snap.active.filter((s) => s.warned).length, 1)
  const manual = await worker.request('guard.brake', { key: 'term:fixture-t2' })
  assert.equal(manual.ok, false)
  assert.equal(host.callsOf('terminal.sendText').length, 1)
  await worker.deactivate()
})

test('a rejected send stays unconfirmed, never retries blindly and cannot authorize relay', async () => {
  const { host, agent, writeDoc } = makeFixture({ accepted: false })
  const worker = await mountWorker(workerModule, { host })
  const snap = await worker.request('guard.snapshot')
  assert.equal(snap.active[0].warned, false)
  assert.equal(snap.active[0].health, 'interrupted')
  await worker.request('guard.refresh')
  writeDoc()
  agent.state = 'done'
  await worker.request('guard.refresh')
  assert.equal(host.callsOf('terminal.sendText').length, 1)
  assert.equal(host.callsOf('agent.launch').length, 0)
  await worker.deactivate()
})

test('storage failure stops delivery and does not mark a brake as sent', async () => {
  const { host } = makeFixture()
  host.respond('storage.set', () => { throw new Error('fixture write failure') })
  const worker = await mountWorker(workerModule, { host })
  const snap = await worker.request('guard.snapshot')
  assert.ok(snap.lastError)
  assert.equal(host.callsOf('terminal.sendText').length, 0)
  assert.equal(host.callsOf('agent.launch').length, 0)
  await worker.deactivate()
})

test('uses the exact model, effort, workspace, terminal and panel via the official CLI adapter', async () => {
  const { host, path } = makeFixture({ session: null })
  let created = false
  host.respond('terminal.list', () => ({
    terminals: created ? [{ id: 'previous' }, { id: 'new-panel-terminal' }] : [{ id: 'previous' }],
    truncated: false
  }))
  const commands: string[][] = []
  const worker = await mountWorker({
    default: (orca) => startWorker(orca, desktopActions(orca, async (args) => {
      commands.push(args)
      if (args[0] === 'plugin') return { plugins: [installedGuard('local')] }
      created = true
      return terminalReply('handed-to-terminal')
    })),
    deactivate
  }, { host })
  await worker.request('guard.snapshot')
  const launch = await worker.request('guard.launchTask', {
    workspaceId: 'fixture', taskPrompt: 'test "quoted" & multiline\ninput'
  })
  assert.equal(launch.ok, true)
  assert.equal(launch.promptDelivered, true)
  assert.equal(launch.terminalId, 'new-panel-terminal')
  assert.deepEqual(commands[0].slice(0, -1), [
    'agent', 'launch', '--agent', 'codex', '--worktree', 'path:' + path,
    '--surface', 'chat', '--model', 'gpt-6.3-astra', '--effort', 'xhigh', '--prompt'
  ])
  assert.ok(commands[0].at(-1)?.includes('test "quoted" & multiline\ninput'))
  await worker.command('codex-relay-guard.openPanel')
  assert.deepEqual(commands[1], ['plugin', 'list'])
  assert.deepEqual(commands[2], ['plugin', 'open', 'local.codex-relay-guard', '--panel', 'codex-relay-guard'])
  assert.equal(host.callsOf('agent.launch').length, 0)
  assert.equal(host.callsOf('commands.run').length, 0)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

function cliFixture(
  run: CliRunner,
  newIds = ['fixture-next'],
  lookup: 'complete' | 'truncated' | 'unavailable' = 'complete'
) {
  const fixture = makeFixture({ launchSurface: 'terminal' })
  const { host } = fixture
  let launches = 0
  host.respond('terminal.list', () => {
    if (launches && lookup === 'unavailable') throw new Error('synthetic lookup failure')
    return {
      terminals: [fixture.agent.terminalId, ...(launches ? newIds : [])].map((id) => ({ id })),
      truncated: launches > 0 && lookup === 'truncated'
    }
  })
  const mount = () => mountWorker({
    default: (orca) => startWorker(orca, desktopActions(orca, async (args) => {
      launches++
      return run(args)
    })),
    deactivate
  }, { host })
  async function relay() {
    const worker = await mount()
    await worker.request('guard.snapshot')
    fixture.writeDoc()
    fixture.agent.state = 'done'
    const snap = await worker.request('guard.refresh')
    await worker.deactivate()
    return snap
  }
  return { ...fixture, mount, relay, launches: () => launches }
}

function terminalReply(delivery: string) {
  return { launch: {
    outcome: { kind: 'terminal', handle: 'opaque-cli-handle' },
    prompt: { outcome: delivery }
  } }
}

function directTerminalReply(delivery: string) {
  return {
    worktreeId: 'fixture',
    outcome: { kind: 'terminal', handle: 'opaque-cli-handle' },
    receipt: { detail: 'synthetic detail' },
    prompt: { outcome: delivery }
  }
}

test('standalone agent launch confirms the quick task from result.outcome and result.prompt', async () => {
  const stdout = JSON.stringify({ ok: true, result: directTerminalReply('handed-to-terminal') }) + '\n'
  const f = cliFixture(async () => parseCliResult(stdout) ?? {})
  const worker = await f.mount()
  await worker.request('guard.snapshot')
  const result = await worker.request('guard.launchTask', { workspaceId: 'fixture', taskPrompt: 'demo' })
  await worker.deactivate()
  assert.equal(result.promptDelivered, true)
  assert.equal(result.ok, true)
  assert.equal(result.terminalId, 'fixture-next')
  assert.equal(result.snapshot.logs[0].level, 'success')
  assert.equal(JSON.stringify(f.host.data().storage).includes('opaque-cli-handle'), false)
  assert.equal(JSON.stringify(f.host.data().storage).includes('synthetic detail'), false)
  assert.equal(f.launches(), 1)
})

test('standalone journaled launch persists one successful relay across restart', async () => {
  const f = cliFixture(async () => directTerminalReply('journaled'))
  const snap = await f.relay()
  const worker = await f.mount()
  const restored = await worker.request('guard.refresh')
  await worker.deactivate()
  assert.equal(snap.recent[0].outcome, 'relayed')
  assert.equal(snap.recent[0].chainCount, 1)
  assert.equal(snap.recent[0].relayedToTerminalId, 'fixture-next')
  assert.deepEqual(restored.recent, snap.recent)
  assert.equal(f.launches(), 1)
})

test('CLI envelope rejects invalid output and unsuccessful responses even with a complete payload', () => {
  const result = directTerminalReply('handed-to-terminal')
  for (const stdout of [
    'incomplete synthetic output{',
    JSON.stringify({ ok: false, result }),
    JSON.stringify({ result }),
    JSON.stringify({ ok: true, result: [result] }),
    JSON.stringify({ ok: true, result: null })
  ]) {
    assert.equal(parseCliResult(stdout), null)
  }
})

const successorChat = '88888888-8888-4888-8888-000000000001'
const successorThread = '99999999-9999-4999-8999-000000000002'
const chatReceipt = () => ({
  outcome: { kind: 'structured', sessionId: successorChat, handle: 'orca_session_id:' + successorChat },
  receipt: { mode: 'structured' },
  prompt: { outcome: 'journaled', delivery: 'submit', messageId: 'local-message-id' }
})

function chatRelayFixture(mode: 'ok' | 'wrong' | 'lost' | 'unconfirmed' | 'wrapped' |
  'structured' | 'wrapped-structured' | 'wrong-structured' | 'draft' | 'missing-message' |
  'mixed' | 'conflict' | 'denied' = 'ok') {
  const f = makeFixture()
  let prompt = ''
  let address = successorChat
  let linked = successorThread
  let settled = false
  const calls: string[][] = []
  const link = () => ({ chatId: address, threadId: linked, worktreeId: 'cli-workspace', fence: 2, turnAt: 1000 })
  f.host.respond('terminal.list', () => ({ truncated: false,
    terminals: [{ id: 'fixture-t1' }, ...(prompt ? [{ id: 'unrelated' }] : [])] }))
  const mount = () => mountWorker({ default: orca => startWorker(orca, desktopActions(orca, async args => {
    calls.push(args)
    const place = { kind: 'chat', agent: 'codex', mainAgentState: 'working', state: 'working',
      hostId: 'local', paneKey: 'new-chat', worktreeId: 'cli-workspace', orcaSessionId: address }
    switch (args[1]) {
      case 'list': return { agents: [place], truncated: false }
      case 'show': return { kind: 'chat', orcaSessionId: address, places: [place] }
      case 'wait': return { status: 'done', outcome: 'success', orcaSessionId: address, requestId: args[2] }
      case 'send': return { status: 'accepted', receipt: { orcaSessionId: address,
        delivery: 'admitted_queued', requestId: '33333333-3333-4333-8333-000000000003' } }
      case 'launch': {
        prompt = args.at(-1)!
        const receipt = chatReceipt()
        if (mode === 'lost') throw Error('private task content')
        if (mode === 'wrong') receipt.outcome.handle = 'orca_session_id:' + successorThread
        if (mode === 'unconfirmed') receipt.prompt.outcome = 'unconfirmed'
        if (mode === 'structured' || mode === 'wrapped-structured') {
          receipt.outcome.handle = 'structured-agent-session-' + successorChat
        }
        if (mode === 'wrong-structured') receipt.outcome.handle = 'structured-agent-session-' + successorThread
        if (mode === 'denied') receipt.prompt.outcome = 'not-delivered'
        if (mode === 'draft') receipt.prompt.delivery = 'draft'
        if (mode === 'missing-message') receipt.prompt.messageId = ''
        if (mode === 'mixed') return { ...receipt, launch: receipt }
        if (mode === 'conflict') return { ...receipt, orcaSessionId: successorThread }
        return mode === 'wrapped' || mode === 'wrapped-structured' ? { launch: receipt } : receipt
      }
      default: throw Error()
    }
  }, (ids, includeSettled = false) => ids.includes(address) && (!settled || includeSettled)
    ? [link()] : [])), deactivate }, { host: f.host })
  const relay = async () => {
    const worker = await mount()
    await worker.request('guard.snapshot')
    f.writeDoc()
    f.agent.state = 'done'
    const snap = await worker.request('guard.refresh')
    await worker.deactivate()
    return snap
  }
  const addChild = (marker = prompt, id = successorThread, path = f.path) => {
    const at = Date.now()
    const file = f.addLog(id, 0)
    writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: {
      id, cwd: path, timestamp: new Date(at).toISOString(), source: 'vscode'
    } }) + '\n' + logEvent('task_started', at, { turn_id: 'fresh-task' }) +
      inputEvent(marker, at) + usageEvent(at, 1))
    const child = { ...f.agent, terminalId: null, sessionId: id, state: 'working', stateStartedAt: at }
    f.agents.push(child)
    return { file, child }
  }
  return { ...f, mount, relay, calls, addChild, settle: () => { settled = true },
    setLink: (id: string) => { linked = id },
    setAddress: (id: string) => { address = id }, prompt: () => prompt }
}

for (const mode of ['ok', 'wrapped', 'structured', 'wrapped-structured'] as const) {
  test('native Chat relay persists its chain, then binds by marker and link: ' + mode, async () => {
    const f = chatRelayFixture(mode)
    const initial = await f.relay()
    assert.equal(initial.recent[0].surface, 'chat')
    assert.equal(initial.recent[0].outcome, 'relayed')
    assert.equal(initial.recent[0].chainCount, 1)
    assert.equal(initial.recent[0].relayedToTerminalId, null)
    assert.equal(f.calls[0][f.calls[0].indexOf('--surface') + 1], 'chat')
    assert.equal(JSON.stringify(initial).includes(successorChat), false)
    assert.equal(JSON.stringify(f.host.data().storage).includes('local-message-id'), false)
    const { child } = f.addChild()
    f.setLink(successorChat)
    const w = await f.mount()
    const waiting = (await w.request('guard.snapshot')).active[0]
    assert.equal(waiting.brakeUnavailable, true)
    assert.equal(waiting.chainCount, 0)
    assert.equal(waiting.relayOrigin, 'pending')
    f.setLink(successorThread)
    const card = (await w.request('guard.refresh')).active[0]
    assert.equal(card.binding, 'launch')
    assert.equal(card.chainCount, 1)
    assert.equal(card.brakeUnavailable, false)
    await w.deactivate()
    const restored = await f.mount()
    const bound = (await restored.request('guard.snapshot')).active[0]
    assert.equal(bound.chainCount, 1)
    assert.equal(bound.relayOrigin, 'verified')
    assert.equal(initial.recent[0].relayLimit, initial.settings.maxRelaysPerChain)
    const result = await restored.request('guard.brake', {
      key: bound.key, sessionId: successorThread, stateStartedAt: child.stateStartedAt
    })
    assert.equal(result.ok, true)
    assert.equal(f.calls.filter(c => c[1] === 'launch').length, 1)
    assert.equal(f.calls.filter(c => c[1] === 'send').length, 1)
    assert.equal(f.calls.find(c => c[1] === 'send')?.[2], 'orca_session_id:' + successorChat)
    await restored.deactivate()
  })
}

for (const mode of ['lost', 'wrong', 'wrong-structured', 'draft', 'denied', 'mixed', 'conflict'] as const) {
  test('uncertain Chat never reissues, takes a concurrent terminal or authorizes marked child: ' + mode, async () => {
    const f = chatRelayFixture(mode)
    const snap = await f.relay()
    assert.equal(snap.recent[0].outcome, 'needs_review')
    assert.equal(snap.recent[0].relayedToTerminalId, null)
    assert.equal(JSON.stringify(snap).includes('private task content'), false)
    f.addChild()
    const w = await f.mount()
    const refreshed = await w.request('guard.refresh')
    assert.deepEqual(refreshed.recent, snap.recent)
    assert.equal(refreshed.active[0].brakeUnavailable, true)
    assert.equal(f.calls.length, 1)
    await w.deactivate()
  })
}

test('late Chat evidence updates just the original relay, without granting a brake or a chain', async () => {
  const f = chatRelayFixture('unconfirmed')
  const before = await f.relay()
  const original = before.recent[0]
  assert.equal(original.outcome, 'needs_review')
  assert.equal(original.chainCount, 1)
  const marker = f.prompt().split('】')[0].split('｜')[1]
  const { child } = f.addChild()
  f.setLink(successorChat)
  const w = await f.mount()
  const waiting = await w.request('guard.snapshot')
  assert.deepEqual(waiting.recent, before.recent)
  assert.ok(mobileContent(waiting, [], false).includes('Chat · 投递待核对'))
  f.setLink(successorThread)
  f.agents.push({ ...child })
  assert.deepEqual((await w.request('guard.refresh')).recent, before.recent)
  f.agents.pop()
  const next = await w.request('guard.refresh')
  assert.deepEqual(next.recent, [{ ...original, outcome: 'relayed' }])
  assert.equal(next.recent[0].relayLimit, before.settings.maxRelaysPerChain)
  assert.ok(mobileContent(next, [], false).includes('Chat · 接力已投递'))
  assert.equal(next.active[0].brakeUnavailable, true)
  assert.equal(next.active[0].chainCount, 0)
  assert.equal(next.active[0].relayOrigin, 'pending')
  assert.equal((await w.request('guard.brake', { key: next.active[0].key })).ok, false)
  for (const snapshot of [before, waiting, next]) {
    assert.ok(!JSON.stringify(snapshot).includes(marker))
    assert.ok(!JSON.stringify(snapshot).includes(successorChat))
  }
  await w.deactivate()
  const again = await f.mount()
  assert.deepEqual((await again.request('guard.snapshot')).recent, next.recent)
  assert.equal(f.calls.length, 1)
  await again.deactivate()
})

test('Chat review can first see a settled child after restart, even when the finished card is hidden', async () => {
  const f = chatRelayFixture('missing-message')
  const before = await f.relay()
  assert.equal(before.recent[0].outcome, 'needs_review')
  const { file, child } = f.addChild()
  const at = Date.now()
  appendFileSync(file, logEvent('task_complete', at) + logEvent('task_started', at + 1, { turn_id: 'second' }) +
    inputEvent('Check the results', at + 1) + JSON.stringify({ type: 'response_item', payload: { type: 'function_call', name: 'exec_command' } }) + '\n' + JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output' } }) + '\n')
  for (let i = 2; i <= 20; i++) appendFileSync(file, usageEvent(at + i, i))
  appendFileSync(file, logEvent('task_complete', at + 21))
  child.state = 'done'
  f.settle()
  const w = await f.mount()
  const next = await w.request('guard.snapshot')
  assert.equal(next.finished.some(item => item.sessionId === successorThread), false)
  assert.deepEqual(next.recent, [{ ...before.recent[0], outcome: 'relayed' }])
  assert.equal(f.calls.length, 1)
  await w.deactivate()
})

test('Chat review ignores a newer same-workspace legacy row, a different marker and an incomplete log', async () => {
  const f = chatRelayFixture('unconfirmed')
  const before = await f.relay()
  const state = f.host.data().storage['guard.state.v1'] as { recent: unknown[] }
  const legacy = { ...before.recent[0], id: 'legacy', completedAt: Date.now() + 10 }
  state.recent.unshift(legacy)
  f.host.respond('storage.get', ({ key }: { key: string }) => ({ value: key === 'guard.state.v1' ? state : null }))
  const { file } = f.addChild(f.prompt().replace(/[\da-f-]{36}/, successorChat))
  const w = await f.mount()
  const pending = [legacy, ...before.recent]
  assert.deepEqual((await w.request('guard.snapshot')).recent, pending)
  const clean = readFileSync(file, 'utf8').replace(successorChat, f.prompt().split('】')[0].split('｜')[1])
  writeFileSync(file, clean + '{"type":')
  assert.deepEqual((await w.request('guard.refresh')).recent, pending)
  appendFileSync(file, '"unknown"}\n')
  const confirmed = await w.request('guard.refresh')
  assert.deepEqual(confirmed.recent, [legacy, { ...before.recent[0], outcome: 'relayed' }])
  assert.equal(f.calls.length, 1)
  await w.deactivate()
})

test('clearHistory discards pending Chat evidence and does not reopen a relay', async () => {
  const f = chatRelayFixture('unconfirmed')
  await f.relay()
  const w = await f.mount()
  await w.request('guard.clearHistory')
  await w.deactivate()
  f.addChild()
  const again = await f.mount()
  const restored = await again.request('guard.refresh')
  assert.deepEqual(restored.recent, [])
  assert.equal(restored.active[0].brakeUnavailable, true)
  assert.equal(f.calls.length, 1)
  await again.deactivate()
})

test('a known launch address without its first marker cannot silently become an ordinary steer target', async () => {
  const f = chatRelayFixture()
  await f.relay()
  f.addChild('a different input')
  const w = await f.mount()
  const card = (await w.request('guard.snapshot')).active[0]
  assert.equal((await w.request('guard.brake', { key: card.key })).ok, false)
  assert.equal(f.calls.some(c => c[1] === 'send'), false)
  await w.deactivate()
})

test('a completed Chat successor respects the inherited chain limit after restart', async () => {
  const f = chatRelayFixture()
  await f.relay()
  const { file, child } = f.addChild()
  const w = await f.mount()
  await w.request('guard.snapshot')
  await w.request('guard.setSetting', { key: 'maxRelaysPerChain', value: 1 })
  const at = Date.now()
  appendFileSync(file, inputEvent('Verify the implementation', at))
  for (const type of ['function_call', 'function_call_output']) {
    appendFileSync(file, JSON.stringify({ timestamp: at, type: 'response_item', payload: { type, name: 'exec_command', call_id: 'tool' } }) + '\n')
  }
  for (let n = 2; n <= 16; n++) appendFileSync(file, usageEvent(at + n, n))
  const card = (await w.request('guard.refresh')).active[0]
  assert.equal(card.chainCount, 1)
  assert.ok(card.rounds >= 10)
  assert.equal((await w.request('guard.brake', { key: card.key })).ok, true)
  const marker = f.calls.find(c => c[1] === 'send')![3].match(/<!-- codex-relay-guard: [\da-f-]+ -->/)![0]
  appendFileSync(file, logEvent('task_complete', at + 20))
  f.writeDoc(['# demo 1/1 CONTINUE', marker, '## 当前进度', 'done', '## 已改文件', 'demo.ts',
    '## 验证结果', 'pass', '## 下一步清单', 'continue'].join('\n'))
  utimesSync(join(f.path, 'HANDOFF.md'), new Date(at + 6000), new Date(at + 6000))
  child.state = 'done'
  const next = await w.request('guard.refresh')
  assert.equal(next.recent[0].outcome, 'chain_limit')
  assert.equal(next.recent[0].chainCount, 1)
  const review = next.reviews!.find(r => r.ref?.sessionId === child.sessionId)
  assert.ok(review?.reason.includes('上限'))
  await w.request('guard.clearHistory')
  await w.request('guard.acknowledgeReview', { id: review!.id })
  assert.equal((await w.request('guard.refresh')).reviews!.length, 0)
  assert.equal(f.calls.filter(c => c[1] === 'launch').length, 1)
  await w.deactivate()
})

test('bound Chat cannot be steered through a different Orca address', async () => {
  const f = chatRelayFixture()
  await f.relay()
  f.addChild()
  const w = await f.mount()
  const card = (await w.request('guard.snapshot')).active[0]
  assert.equal(card.binding, 'launch')
  f.setAddress('aaaaaaaa-aaaa-4aaa-8aaa-000000000123')
  assert.equal((await w.request('guard.brake', { key: card.key })).ok, false)
  assert.equal(f.calls.some(c => c[1] === 'send'), false)
  await w.deactivate()
})

test('replaying a bound Chat marker in another thread cannot transfer a chain', async () => {
  const f = chatRelayFixture()
  await f.relay()
  f.addChild()
  const w = await f.mount()
  assert.equal((await w.request('guard.snapshot')).active[0].binding, 'launch')
  const other = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000123'
  f.addChild(f.prompt(), other)
  f.setLink(other)
  const replay = (await w.request('guard.refresh')).active.find(c => c.sessionId === other)!
  assert.equal(replay.brakeUnavailable, true)
  assert.equal(replay.chainCount, 0)
  await w.deactivate()
})

for (const mode of ['draft', 'missing-message', 'terminal-delivery', 'mixed', 'bad-mode', 'missing-id']) {
  test('Chat quick launch rejects inconsistent receipt: ' + mode, async () => {
    const f = makeFixture({ tokens: 1000 })
    f.host.respond('terminal.list', { terminals: [], truncated: false })
    let launches = 0
    const w = await mountWorker({ default: orca => startWorker(orca, desktopActions(orca, async () => {
      launches++
      const r = chatReceipt()
      if (mode === 'draft') r.prompt.delivery = 'draft'
      if (mode === 'missing-message') r.prompt.messageId = ' '
      if (mode === 'terminal-delivery') r.prompt.outcome = 'handed-to-terminal'
      if (mode === 'bad-mode') r.receipt.mode = 'terminal'
      if (mode === 'missing-id') r.outcome.sessionId = ''
      return mode === 'mixed' ? { ...r, launch: r } : r
    })), deactivate }, { host: f.host })
    await w.request('guard.snapshot')
    const result = await w.request('guard.launchTask', { workspaceId: 'fixture', taskPrompt: 'sample' })
    assert.equal(result.ok, false)
    assert.equal(result.promptDelivered, false)
    assert.equal(result.terminalId, null)
    assert.equal(JSON.stringify(result).includes(successorChat), false)
    assert.equal(launches, 1)
    await w.deactivate()
  })
}

test('Chat quick task confirms journaled delivery without exposing the private address', async () => {
  const f = chatRelayFixture()
  const w = await f.mount()
  await w.request('guard.snapshot')
  const res = await w.request('guard.launchTask', { workspaceId: 'fixture', taskPrompt: 'sample' })
  assert.equal(res.ok, true)
  assert.equal(res.terminalId, null)
  assert.equal(res.terminalCreated, false)
  assert.equal(res.promptDelivered, true)
  assert.equal(JSON.stringify(res).includes(successorChat), false)
  f.addChild()
  const next = (await w.request('guard.refresh')).active.find(c => c.sessionId === successorThread)!
  assert.equal(next.binding, 'launch')
  assert.equal(next.chainCount, 0)
  await w.deactivate()
})

test('terminal compatibility mode is explicit and fallback never launches twice', async () => {
  for (const surface of ['chat', 'terminal'] as const) {
    const f = makeFixture({ launchSurface: surface, tokens: 1000 })
    const calls: string[][] = []
    f.host.respond('terminal.list', () => ({ terminals: calls.length ? [{ id: 'fresh' }] : [], truncated: false }))
    const w = await mountWorker({ default: orca => startWorker(orca, desktopActions(orca, async args => {
      calls.push(args)
      return directTerminalReply('handed-to-terminal')
    })), deactivate }, { host: f.host })
    await w.request('guard.snapshot')
    const res = await w.request('guard.launchTask', { workspaceId: 'fixture', taskPrompt: 'test' })
    assert.equal(res.ok, true)
    assert.equal(res.fallback, surface === 'chat')
    assert.equal(res.message.includes('CLI 后台请求'), surface === 'chat')
    assert.equal(res.message.includes('降级'), surface === 'chat')
    assert.equal(calls.length, 1)
    assert.equal(calls[0][calls[0].indexOf('--surface') + 1], surface)
    await w.deactivate()
  }
})

test('a standalone chat receipt never adopts an unrelated new terminal', async () => {
  const f = cliFixture(async () => ({
    outcome: { kind: 'structured', handle: 'opaque-chat' },
    prompt: { outcome: 'journaled' }
  }))
  const snap = await f.relay()
  assert.equal(snap.recent[0].outcome, 'needs_review')
  assert.equal(snap.recent[0].relayedToTerminalId, null)
  assert.equal(snap.recent[0].chainCount, 0)
  assert.equal(f.launches(), 1)
})

test('a direct receipt confirms delivery but cannot pick between concurrent terminals', async () => {
  const f = cliFixture(async () => directTerminalReply('handed-to-terminal'), ['other', 'fixture-next'])
  const snap = await f.relay()
  assert.equal(snap.recent[0].outcome, 'needs_review')
  assert.equal(snap.recent[0].relayedToTerminalId, null)
  assert.equal(snap.recent[0].chainCount, 1)
  assert.ok(snap.logs[0].message.includes('任务已投递，无法唯一绑定终端'))
  assert.equal(f.launches(), 1)
})

test('an unconfirmed direct receipt records creation even before a new host ID is visible', async () => {
  const f = cliFixture(async () => directTerminalReply('unconfirmed'), [])
  const snap = await f.relay()
  assert.equal(snap.recent[0].outcome, 'needs_review')
  assert.equal(snap.recent[0].chainCount, 1)
  assert.equal(snap.recent[0].relayedToTerminalId, null)
  assert.ok(snap.logs[0].message.includes('任务投递未确认'))
  assert.equal(f.launches(), 1)
})

test('journaled delivery and a unique new host ID confirm one automatic relay', async () => {
  const f = cliFixture(async () => terminalReply('journaled'))
  const snap = await f.relay()
  assert.equal(snap.recent[0].outcome, 'relayed')
  assert.equal(snap.recent[0].relayedToTerminalId, 'fixture-next')
  assert.equal(snap.recent[0].chainCount, 1)
  assert.equal(snap.logs[0].level, 'success')
  assert.equal(f.launches(), 1)
})

for (const [label, reply] of [
  ['empty result', {}],
  ['explicitly unconfirmed prompt', directTerminalReply('unconfirmed')],
  ['blank standalone handle', { outcome: { kind: 'terminal', handle: ' ' }, prompt: { outcome: 'journaled' } }],
  ['split receipt', { outcome: directTerminalReply('journaled').outcome, launch: { prompt: { outcome: 'journaled' } } }],
  ['conflicting receipts', { ...directTerminalReply('unconfirmed'), ...terminalReply('handed-to-terminal') }],
  ['conflicting wrapped denial', { ...directTerminalReply('handed-to-terminal'), ...terminalReply('unconfirmed') }],
  ['missing prompt', { launch: { outcome: { kind: 'terminal', handle: 'opaque' } } }],
  ['blank handle', { launch: {
    outcome: { kind: 'terminal', handle: '  ' }, prompt: { outcome: 'handed-to-terminal' }
  } }],
  ['unknown kind', { launch: {
    outcome: { kind: 'unknown', handle: 'opaque' }, prompt: { outcome: 'journaled' }
  } }]
] as const) {
  test(`a unique new terminal preserves the chain without proving delivery for ${label}`, async () => {
    const f = cliFixture(async () => reply)
    const snap = await f.relay()
    assert.equal(snap.recent[0].outcome, 'needs_review')
    assert.equal(snap.recent[0].relayedToTerminalId, 'fixture-next')
    assert.equal(snap.recent[0].chainCount, 1)
    assert.equal(snap.logs[0].level, 'warning')
    assert.ok(snap.logs[0].message.includes('任务投递未确认'))
    assert.equal(f.launches(), 1)
  })
}

test('a legacy handle proves creation only, even when no host ID is visible yet', async () => {
  const f = cliFixture(async () => ({ agentTerminalHandle: 'opaque-legacy' }), [])
  const snap = await f.relay()
  assert.equal(snap.recent[0].outcome, 'needs_review')
  assert.equal(snap.recent[0].relayedToTerminalId, null)
  assert.equal(snap.recent[0].chainCount, 1)
  assert.equal(snap.logs[0].level, 'warning')
  assert.ok(snap.logs[0].message.includes('任务投递未确认'))
  assert.ok(snap.logs[0].message.includes('无法唯一绑定'))
  assert.equal(JSON.stringify(f.host.data().storage).includes('opaque-legacy'), false)
  assert.equal(f.launches(), 1)
})

test('an unknown delivery stays pending and the child inherits the limit across worker restart', async () => {
  const f = cliFixture(async () => terminalReply('unknown'))
  const snap = await f.relay()
  assert.equal(snap.recent[0].outcome, 'needs_review')
  assert.equal(snap.recent[0].relayedToTerminalId, 'fixture-next')
  assert.equal(snap.recent[0].chainCount, 1)
  assert.equal(snap.logs[0].level, 'warning')
  assert.ok(snap.logs[0].message.includes('勿重复启动'))
  assert.equal(snap.logs.some((entry) => entry.message.includes('接力失败')), false)

  const nextId = '22222222-2222-4222-8222-000000000002'
  f.addLog(nextId)
  const child = { ...f.agent, terminalId: 'fixture-next', state: 'working', sessionId: nextId }
  f.agents.push(child)
  const worker = await f.mount()
  const restored = await worker.request('guard.snapshot')
  assert.equal(restored.active.find((item) => item.terminalId === child.terminalId)?.chainCount, 1)
  assert.equal(restored.active.find((item) => item.terminalId === child.terminalId)?.relayOrigin, 'pending')
  assert.equal(restored.recent.length, 1)
  await worker.request('guard.setSetting', { key: 'maxRelaysPerChain', value: 1 })
  f.writeDoc(continueDoc(f.host, 'demo', child.terminalId))
  const fresh = new Date(Date.now() + 10_000)
  utimesSync(join(f.path, 'HANDOFF.md'), fresh, fresh)
  child.state = 'done'
  const done = await worker.request('guard.refresh')
  assert.equal(done.recent[0].outcome, 'chain_limit')
  assert.equal(f.launches(), 1)
  assert.equal(f.host.callsOf('agent.launch').length, 0)
  await worker.deactivate()
})

test('a lost reply still accounts for the only new terminal, without leaking the error or retrying', async () => {
  let committedAtLaunch = false
  const f = cliFixture(async () => {
    const stored = f.host.data().storage['guard.state.v1'] as { sessions: Record<string, { relayed: boolean }> }
    committedAtLaunch = stored.sessions['term:fixture-t1'].relayed
    throw new Error('synthetic-prompt-echo')
  })
  const snap = await f.relay()
  assert.equal(committedAtLaunch, true)
  assert.equal(snap.recent[0].outcome, 'needs_review')
  assert.equal(snap.recent[0].relayedToTerminalId, 'fixture-next')
  assert.equal(snap.recent[0].chainCount, 1)
  assert.equal(snap.logs[0].level, 'warning')
  assert.equal(JSON.stringify(f.host.data().storage).includes('synthetic-prompt-echo'), false)
  const worker = await f.mount()
  await worker.request('guard.refresh')
  const restored = await worker.request('guard.refresh')
  assert.deepEqual(restored.recent, snap.recent)
  assert.equal(f.launches(), 1)
  await worker.deactivate()
})

for (const lookup of ['concurrent', 'truncated', 'unavailable'] as const) {
  test(`a confirmed prompt with ${lookup} terminal lookup never binds a guessed ID`, async () => {
    const f = cliFixture(
      async () => terminalReply('handed-to-terminal'),
      lookup === 'concurrent' ? ['opaque-cli-handle', 'other'] : ['only-visible'],
      lookup === 'concurrent' ? 'complete' : lookup
    )
    const snap = await f.relay()
    assert.equal(snap.recent[0].outcome, 'needs_review')
    assert.equal(snap.recent[0].relayedToTerminalId, null)
    assert.equal(snap.recent[0].chainCount, 1)
    assert.ok(snap.logs[0].message.includes('任务已投递'))
    assert.ok(snap.logs[0].message.includes('无法唯一绑定'))
    const stored = f.host.data().storage['guard.state.v1'] as { sessions: Record<string, unknown> }
    assert.deepEqual(Object.keys(stored.sessions), ['term:fixture-t1'])
    assert.equal(f.launches(), 1)
  })
}

test('quick launch reports the new terminal without claiming unconfirmed prompt delivery', async () => {
  const f = cliFixture(async () => ({ agentTerminalHandle: 'opaque-legacy' }))
  const worker = await f.mount()
  await worker.request('guard.snapshot')
  const result = await worker.request('guard.launchTask', { workspaceId: 'fixture', taskPrompt: 'demo task' })
  assert.equal(result.ok, false)
  assert.equal(result.terminalCreated, true)
  assert.equal(result.promptDelivered, false)
  assert.equal(result.terminalId, 'fixture-next')
  assert.ok(result.message.includes('核对已创建的窗口'))
  assert.equal(result.snapshot.logs[0].level, 'warning')
  assert.equal(f.launches(), 1)
  await worker.deactivate()
})

test('a chat receipt cannot claim a concurrent terminal or deliver a terminal prompt', async () => {
  const f = cliFixture(async () => ({ launch: {
    outcome: { kind: 'structured', handle: 'opaque-chat' },
    prompt: { outcome: 'journaled' }
  } }))
  const snap = await f.relay()
  assert.equal(snap.recent[0].outcome, 'needs_review')
  assert.equal(snap.recent[0].relayedToTerminalId, null)
  assert.equal(snap.recent[0].chainCount, 0)
  assert.equal(f.launches(), 1)
})

test('a truncated baseline stops before invoking the launcher', async () => {
  const f = cliFixture(async () => terminalReply('handed-to-terminal'))
  f.host.respond('terminal.list', { terminals: [], truncated: true })
  const snap = await f.relay()
  assert.equal(f.launches(), 0)
  assert.equal(snap.recent.length, 0)
  assert.ok(snap.logs[0].message.includes('终端列表不完整'))
})

test('a missing reply with no new terminal remains unconfirmed after restart', async () => {
  const f = cliFixture(async () => ({}), [])
  await f.relay()
  const worker = await f.mount()
  const snap = await worker.request('guard.refresh')
  assert.equal(f.launches(), 1)
  assert.equal(snap.logs[0].level, 'danger')
  assert.equal(snap.recent.length, 1)
  assert.equal(snap.recent[0].outcome, 'needs_review')
  assert.equal(snap.recent[0].chainCount, 0)
  assert.equal(snap.recent[0].relayedToTerminalId, null)
  await worker.deactivate()
})


function testEvidence(at: number, native?: 'pass' | 'empty') {
  const cmd = native ? 'java tests/RunjSmoke.java' : 'npm test'
  const output = native ? JSON.stringify({ exit_code: 0, output: native === 'pass' ? 'RunjSmoke OK' : 'Ran 0 tests' })
    : 'Process exited with code 0'
  return [{ type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd }) },
    { type: 'function_call_output', output }].map(payload =>
      JSON.stringify({ timestamp: at, type: 'response_item', payload: { ...payload, call_id: 'verify' } }) + '\n').join('')
}

// All send and launch paths below are in-memory fakes. No real agent is addressed.
for (const mode of ['done', 'working', 'empty-native']) {
  const start = mode === 'empty-native' ? 'done' : mode
  test('ordinary Chat verifies a naturally finished stage exactly once · ' + mode, async () => {
    const f = makeFixture({ rounds: 18, tokens: 12000 })
    const now = Date.now()
    f.agent.terminalId = null
    f.agent.state = start
    const file = f.addLog(cliThread, 18)
    const model = JSON.stringify({ type: 'turn_context', timestamp: now,
      payload: { model: 'gpt-6.3-astra', effort: 'xhigh' } }) + '\n'
    appendFileSync(file, model + (start === 'done' ? logEvent('task_complete', now, { turn_id: '1' }) : ''))
    let submitted = '', launch = '', launches = 0
    const requestId = '12345678-1234-4321-8888-111111111111'
    const w = await mountWorker({ default: orca => startWorker(orca, {
      openPanel: async () => {},
      resolveChat: async () => ({ threadId: cliThread, chatId: successorChat, worktreeId: 'fixture', fence: 1, turnAt: now }),
      linkedThread: chat => chat === successorChat ? cliThread : successorThread,
      completed: async (_, id) => id === requestId,
      steer: async (_, text) => { submitted = text; return { attempted: true, requestId } },
      submitPlan: async (_, __, text) => { submitted = text; return requestId },
      launch: async spec => {
        assert.ok(await spec.canLaunch?.())
        launch = spec.prompt
        launches++
        return { surface: 'chat', terminalId: null, terminalCreated: false, promptDelivered: true, chatId: requestId }
      }
    }), deactivate }, { host: f.host })
    const current = await w.request('guard.snapshot')
    const card = [...current.active,...current.finished][0]
    assert.ok(card?.canAuthorize)
    await w.request('guard.authorize', { ref: windowRef(card), plan: 'Implement parser and tests\nIntegrate and verify' })
    assert.ok(submitted.includes('Implement parser'))
    assert.equal(launches, 0)
    const turn_id = start === 'done' ? 'implementation' : '1'
    if (start === 'done') appendFileSync(file, logEvent('task_started', now, { turn_id }) + model)
    const marker = submitted.match(/<!-- codex-relay-guard: [\da-f-]+ -->/)![0]
    appendFileSync(file, inputEvent(submitted, now) + testEvidence(now, mode === 'empty-native' ? 'empty' : 'pass') + usageEvent(now + 1, 22) + logEvent('task_complete', now + 2, { turn_id }))
    const doc = (step: number, mark: string) => ['# demo ' + step + '/2 DONE', mark, '<!-- guard-check: passed -->',
      '## 当前进度','implemented','## 已改文件','src/demo.ts','## 验证结果','tests passed','## 下一步清单',
      step === 1 ? 'Integrate and verify' : '无'].join('\n')
    f.writeDoc(doc(1, marker))
    f.agent.state = 'done'
    f.agent.stateStartedAt = now + 2
    const next = await w.request('guard.refresh')
    if (mode === 'empty-native') {
      assert.equal(next.recent[0].outcome, 'blocked')
      assert.equal(launches, 0)
      await w.request('guard.refresh')
      assert.equal(launches, 0)
      await w.deactivate()
      return
    }
    assert.equal(launches, 1, next.logs[0]?.message)
    assert.ok(launch.includes('当前阶段 2/2 Integrate and verify'))
    assert.ok(!launch.includes('等待用户确认'))
    await w.request('guard.refresh')
    assert.equal(launches, 1)
    const at = Date.now()
    const child = { ...f.agent, state: 'working', sessionId: successorThread, stateStartedAt: at }
    f.agents.push(child)
    const childFile = f.addLog(successorThread, 0)
    const synthetic = readFileSync(f.addLog(successorThread, 18, 1), 'utf8').trim().split('\n').slice(3).join('\n')
    writeFileSync(childFile, JSON.stringify({ type: 'session_meta', timestamp: at, payload: {
      id: successorThread, timestamp: new Date(at).toISOString(), cwd: f.path, source: 'vscode'
    } }) + '\n' + logEvent('task_started', at, { turn_id: 'child' }) +
      inputEvent('# AGENTS.md instructions\n<INSTRUCTIONS>Workspace rules</INSTRUCTIONS>', at) +
      inputEvent(launch, at) + model.replace(String(now), String(at)) + synthetic + '\n' + testEvidence(at))
    const running = await w.request('guard.refresh')
    assert.equal(running.active[0]?.chain?.step, 2)
    assert.equal(running.active[0].relayOrigin, 'verified')
    assert.equal(running.recent[0].stage, 2)
    assert.equal(running.recent[0].stageTotal, 2)
    assert.equal(running.recent[0].relayLimit, running.settings.maxRelaysPerChain)
    f.writeDoc(doc(2, launch.match(/<!-- codex-relay-guard: [\da-f-]+ -->/)![0]))
    appendFileSync(childFile, logEvent('task_complete', at + 1, { turn_id: 'child' }))
    child.state = 'done'
    child.stateStartedAt = at + 1
    const final = await w.request('guard.refresh')
    assert.equal(final.recent[0].outcome, 'done', final.logs[0]?.message)
    assert.equal(final.recent[0].stage, 2)
    assert.equal(final.recent[0].chainCount, 1)
    assert.ok(![...final.active, ...final.finished].some(item => item.chain?.issue))
    assert.equal(launches, 1)
    assert.equal(f.host.callsOf('terminal.sendText').length, 0)
    await w.deactivate()
  })
}

for (const mode of ['stream', 'refreshed', 'overlap', 'partial', 'duplicate', 'input', 'thread', 'task',
  'effort', 'model', 'closed', 'brake', 'disabled', 'limit', 'replaced', 'rewrite', 'unlinked', 'conflict',
  'late-input', 'late-partial', 'late-thread', 'late-stop', 'late-unlinked', 'late-agent', 'late-limit', 'late-disabled',
  'during-brake', 'aborted', 'compact', 'bad-line', 'late-task', 'late-effort', 'late-restart']) {
  test('live Chat successor grant during polling and log writes: ' + mode, async () => {
    const f = makeFixture({ rounds: 18, tokens: 11000 })
    f.agent.terminalId = null
    const file = f.addLog(cliThread, 18)
    let time = Date.now(), sends = 0, reads = 0, linked = true
    appendModel(file, 'gpt-6.3-astra', 'xhigh', time)
    let engine!: GuardEngine
    const worker = await mountWorker({ default: orca => {
      engine = new GuardEngine(orca, { now: () => time, desktop: {
        openPanel: async () => {},
        resolveChat: async () => ({ threadId: cliThread, chatId: successorChat, worktreeId: 'fixture', fence: 1, turnAt: time }),
        linkedThread: () => linked ? cliThread : successorThread,
        completed: async () => true,
        steer: async () => { sends++; return { attempted: true, requestId: cliInstance } },
        launch: async () => { sends++; throw Error('unexpected launch') }
      } })
    } }, { host: f.host })
    const card = (await engine.refresh()).active[0]
    assert.ok(card.directTicket)
    const grant = () => engine.authorizeDirect(windowRef(card), card.directTicket!, 'Fix parser', 'Run tests')
    let usage = 18
    const advance = () => appendFileSync(file, logEvent('agent_reasoning', ++time) +
      testEvidence(++time) + usageEvent(++time, ++usage))
    const clean = () => {
      const state = f.host.data().storage['guard.state.v1'] as {
        sessions: Record<string, { chainId?: string }>, chains: Record<string, Chain>
      }
      assert.equal(state.sessions[card.key].chainId, undefined, 'failed preflight must not claim the source')
      assert.equal(Object.keys(state.chains).length, 0)
      assert.equal(engine.buildSnapshot().recent.length, 0)
    }
    if (mode === 'refreshed') {
      advance()
      const next = (await engine.refresh()).active[0]
      assert.ok(next.lastEventAt !== card.lastEventAt && next.directTicket === card.directTicket)
    }
    const partial = logEvent('agent_reasoning', ++time)
    if (mode === 'partial') {
      appendFileSync(file, partial.slice(0, -4))
      assert.ok(await grant().then(() => false, () => true))
      clean()
      appendFileSync(file, partial.slice(-4))
    }
    let late = false
    f.host.respond('agents.list', async () => {
      // Mutate at deterministic async boundaries, including the final host lookup.
      if (++reads <= 3 && mode === 'stream') advance()
      if (mode.startsWith('late-') && !late && savedChain(f.host)?.phase === 'reserved') {
        late = true
        if (mode === 'late-input') appendFileSync(file, inputEvent('changed scope', ++time))
        if (mode === 'late-partial') appendFileSync(file, partial.slice(0, -4))
        if (mode === 'late-thread') f.agent.sessionId = successorThread
        if (mode === 'late-restart') f.agent.stateStartedAt++
        if (mode === 'late-task') appendFileSync(file, logEvent('task_started', ++time, { turn_id: 'other' }))
        if (mode === 'late-stop') await engine.stopChain(savedChain(f.host).id)
        if (mode === 'late-disabled') await engine.setSetting('autoRelay', false)
        if (mode === 'late-unlinked') linked = false
        if (mode === 'late-agent') f.agents.push({ ...f.agent, sessionId: successorThread })
        if (mode === 'late-effort') appendModel(file, 'gpt-6.3-astra', 'high', ++time)
        if (mode === 'late-limit') appendFileSync(file, usageEvent(++time, 45, 180000))
      }
      if (reads === 1) {
        if (mode === 'during-brake') assert.ok((await engine.manualBrake(card.key)).ok)
        if (mode === 'aborted') appendFileSync(file, logEvent('turn_aborted', ++time))
        if (mode === 'compact') appendFileSync(file, JSON.stringify({ type: 'context_compacted' }) + '\n')
        if (mode === 'bad-line') appendFileSync(file, '{invalid}\n')
        if (mode === 'input') appendFileSync(file, inputEvent('new scope', ++time))
        if (mode === 'thread') f.agent.sessionId = successorThread
        if (mode === 'task') appendFileSync(file, logEvent('task_started', ++time, { turn_id: 'new' }))
        if (mode === 'effort') appendModel(file, 'gpt-6.3-astra', 'high', ++time)
        if (mode === 'model') appendModel(file, 'lab/general', 'xhigh', ++time)
        if (mode === 'closed') appendFileSync(file, logEvent('task_complete', ++time, { turn_id: '1' }))
        if (mode === 'unlinked') linked = false
        if (mode === 'limit') appendFileSync(file, usageEvent(++time, 40, 180000))
        if (mode === 'replaced') { rmSync(file); f.addLog(cliThread, 18); appendModel(file, 'gpt-6.3-astra', 'xhigh', ++time) }
        if (mode === 'rewrite') {
          const old = readFileSync(file, 'utf8')
          writeFileSync(file, old.replace('exec_command', 'other_action') + logEvent('agent_reasoning', ++time))
        }
        if (mode === 'conflict') f.agents.push({ ...f.agent, sessionId: successorThread })
      }
      return { agents: f.agents }
    })
    if (mode === 'overlap') {
      advance()
      const pending = engine.refresh()
      await Promise.all([pending, grant()])
    } else if (mode === 'duplicate') {
      const attempts = await Promise.allSettled([grant(), grant()])
      assert.equal(attempts.filter(a => a.status === 'fulfilled').length, 1)
    } else if (['stream', 'refreshed', 'partial'].includes(mode)) {
      await grant()
    } else {
      if (mode === 'brake') assert.ok((await engine.manualBrake(card.key)).ok)
      if (mode === 'disabled') await engine.setSetting('autoRelay', false)
      assert.ok(await grant().then(() => false, () => true), 'invalid source must be rejected')
      if (mode.startsWith('late-')) assert.ok(late, 'must exercise the durable reservation')
      if (mode === 'late-stop' || mode === 'late-disabled') {
        assert.equal(savedChain(f.host).phase, 'paused')
        assert.ok(!JSON.stringify(savedChain(f.host)).includes('Fix parser'))
      } else clean()
      if (mode === 'late-partial') {
        appendFileSync(file, partial.slice(-4))
        await grant()
        assert.equal(savedChain(f.host).phase, 'running')
        assert.equal(engine.buildSnapshot().recent.length, 0)
      }
    }
    if (['stream', 'refreshed', 'overlap', 'duplicate', 'partial'].includes(mode)) {
      const result = await engine.refresh()
      assert.equal(savedChain(f.host).phase, 'running')
      assert.equal(result.active[0].relayOrigin, 'verified')
      assert.ok(result.active[0].chain?.direct)
      assert.equal(result.recent.length, 0)
      if (mode === 'stream') assert.ok(reads >= 3 && result.active[0].rounds > card.rounds)
    }
    assert.equal(sends, Number(mode === 'brake' || mode === 'during-brake'))
    assert.equal(f.host.callsOf('terminal.sendText').length, 0)
    await worker.deactivate()
  })
}

for (const mode of ['chat', 'cli', 'restart', 'stale', 'stop', 'ignore', 'switch', 'approval', 'input', 'conflicting-agent',
  'natural', 'blocked', 'done', 'model', 'instance', 'missing', 'foreign', 'timeout', 'race', 'budget',
  'default-context', 'capped-context', 'capped-rounds', 'lower-context',
  'source-failure', 'other-failure', 'late-deadline', 'before-deadline']) {
  test('successor-only grant is scoped, bounded and never submits to the source: ' + mode, async () => {
    const f = makeFixture({ rounds: 18, tokens: 11000 })
    const cli = mode === 'cli' || mode === 'instance'
    if (!cli) f.agent.terminalId = null
    let time = Date.now(), brake = '', instance = cliInstance, waiting = mode.endsWith('-deadline')
    let deadline = 0
    let stopping: Promise<unknown> | undefined
    const file = f.addLog(cliThread, 18)
    appendModel(file, 'gpt-6.3-astra', 'xhigh', time)
    let engine!: GuardEngine
    const launches: string[] = []
    const mount = () => mountWorker({ default: orca => {
      engine = new GuardEngine(orca, { now: () => time, desktop: {
        openPanel: async () => {},
        terminalInstance: async () => instance,
        resolveChat: async () => ({ threadId: cliThread, chatId: successorChat, worktreeId: 'fixture', fence: 1, turnAt: time }),
        linkedThread: chat => chat === successorChat ? cliThread : successorThread,
        completed: async (_, request) => waiting ? 'pending' : mode !== 'missing' && request === cliInstance,
        steer: async (_, text) => { brake = text; return { attempted: true, requestId: cliInstance } },
        launch: async spec => {
          if (mode === 'race') stopping = engine.stopChain(savedChain(f.host).id)
          if (deadline) time = deadline - Number(mode === 'before-deadline')
          if (mode === 'source-failure' || mode === 'other-failure') {
            assert.equal(savedChain(f.host).phase, 'reserved')
            const event = { workspaceId: 'fixture', workspaceListId: 'fixture', paneKey: 'synthetic',
              sessionId: mode === 'source-failure' ? cliThread : successorThread, receivedAt: time }
            engine.recordAgentStatusEvent({ ...event, state: 'done',
              mainAgent: { state: 'done', stateStartedAt: time, outcome: 'failure' } })
            engine.recordAgentStatusEvent({ ...event, state: 'working',
              mainAgent: { state: 'working', stateStartedAt: time + 1 } })
          }
          if (!await spec.canLaunch?.()) throw Error('cancelled')
          launches.push(spec.prompt)
          return { surface: 'chat', terminalId: null, terminalCreated: false, promptDelivered: true, chatId: cliInstance }
        }
      } })
    } }, { host: f.host })
    let worker = await mount()
    if (mode === 'budget') await engine.setSetting('maxRelaysPerChain', 1)
    if (mode.startsWith('capped-')) {
      await engine.setSetting('warningRounds', 95)
      await engine.setSetting('warningTokensK', 240)
    }
    if (mode === 'lower-context') await engine.setSetting('warningTokensK', 160)
    const card = (await engine.refresh()).active[0]
    assert.ok(card.directTicket)
    const grant = (ticket: string) => engine.authorizeDirect(windowRef(card), ticket, 'Implement parser', 'Pass parser tests')
    assert.ok(await grant('old').then(() => false, () => true))
    if (mode === 'stale') {
      appendFileSync(file, inputEvent('changed scope', ++time))
      assert.ok(await grant(card.directTicket!).then(() => false, () => true))
      assert.equal(brake, '')
      await worker.deactivate()
      return
    }
    if (mode === 'chat') {
      for (const scope of ['a\u2028b', 'a\u202eb', 'a\tb', '【Codex Relay Guard', ' Pass parser tests ']) {
        await assert.rejects(engine.authorizeDirect(windowRef(card), card.directTicket!, scope, 'Pass parser tests'))
        assert.ok(!savedChain(f.host))
      }
    }
    const running = await grant(card.directTicket!)
    const c = savedChain(f.host)
    assert.equal(c.phase, 'running', c.issue)
    assert.ok(c.direct && running.active[0].chain?.direct)
    assert.equal(running.active[0].relayOrigin, 'verified')
    assert.ok(!JSON.stringify(running).includes('Implement parser'))
    assert.ok(await grant(card.directTicket!).then(() => false, () => true))
    assert.equal(brake, '')
    assert.equal(f.host.callsOf('terminal.sendText').length, 0)
    if (mode.endsWith('-context') || mode === 'capped-rounds') {
      const limit = mode === 'lower-context' ? 160_000 : 180_000
      let count = 18
      const progress = async (rounds: number, tokens: number) => {
        while (count < rounds) appendFileSync(file, usageEvent(++time, ++count, tokens))
        return (await engine.refresh()).active[0]
      }
      const early = await progress(33, 152_000)
      assert.equal(early.rounds, 33)
      assert.equal(early.contextTokens, 152_000)
      assert.equal(early.warned, false)
      assert.equal((await progress(74, limit - 1)).warned, false)
      assert.equal(brake, '')
      if (mode === 'capped-rounds') {
        assert.ok((await progress(75, limit - 1)).warned)
      } else {
        // Cross the context line without also reaching the round limit.
        appendFileSync(file, JSON.stringify({ type: 'token_usage_record', payload: {
          response_id: 'pending', usage: { output_tokens: 2, total_tokens: limit }
        } }) + '\n')
        const at = (await engine.refresh()).active[0]
        assert.equal(at.rounds, 74)
        assert.ok(at.warned)
      }
      assert.ok(brake.includes('自动刹车'))
      await worker.deactivate()
      return
    }
    if (mode === 'restart') { await worker.deactivate(); worker = await mount(); await engine.refresh() }
    if (mode === 'stop') await engine.stopChain(c.id)
    if (mode === 'ignore') await engine.toggleIgnore(card.key, true)
    if (mode === 'switch') await engine.setSetting('autoRelay', false)
    if (mode === 'input') appendFileSync(file, inputEvent('change the goal', ++time))
    if (mode === 'approval') f.agent.state = 'waiting'
    if (mode === 'conflicting-agent') {
      const ws = await engine.refresh()
      assert.equal(ws.active[0]?.branch, 'main')
      f.agents.push({ ...f.agent, sessionId: successorThread })
    }
    if (mode === 'timeout') time += 12 * 3600000
    if (mode === 'instance') instance = successorThread
    if (mode === 'model') appendModel(file, 'gpt-6.3-astra', 'high', ++time)
    if (mode === 'natural') {
      appendFileSync(file, logEvent('task_complete', ++time, { turn_id: '1' }))
      f.agent.state = 'done'
    }
    await engine.refresh()
    if (savedChain(f.host).phase === 'running') {
      const sent = await engine.manualBrake(card.key)
      assert.ok(sent.ok, sent.message)
      if (cli) brake = (f.host.callsOf('terminal.sendText')[0] as { text: string }).text
      assert.ok(brake && !brake.includes('guard-check'))
      const marker = brake.match(/<!-- codex-relay-guard: [\da-f-]+ -->/)![0]
      appendFileSync(file, inputEvent(brake, ++time) + logEvent('task_complete', ++time, { turn_id: '1' }))
      f.agent.state = 'done'
      f.agent.stateStartedAt = time
      f.writeDoc(['# demo 1/1 ' + (mode === 'done' || mode === 'blocked' ? mode.toUpperCase() : 'CONTINUE'),
        mode === 'foreign' ? marker.replace(c.marker, cliInstance) : marker, '## 当前进度', 'fixed',
        '## 已改文件', 'src/parser.ts', '## 验证结果', 'passed', '## 下一步清单', 'test parser'].join('\n'))
      if (mode === 'budget') await engine.setSetting('maxRelaysPerChain', 10)
    }
    await engine.refresh()
    if (waiting) {
      // The first wait can start in the post-brake scan, before the log catches up.
      const since = savedChain(f.host).pendingAt!
      assert.ok(since > 0 && since <= time)
      deadline = since + 120_000
      waiting = false
    }
    await engine.refresh()
    await stopping
    const end = savedChain(f.host)
    const allowed = ['chat','cli','restart','budget','other-failure','before-deadline'].includes(mode)
    assert.equal(launches.length, Number(allowed), end.issue ?? end.phase)
    if (allowed) {
      assert.ok(launches[0].includes('Implement parser') && launches[0].includes('Pass parser tests'))
      assert.ok(launches[0].includes('xhigh') && !launches[0].includes('等待用户确认'))
      assert.equal(end.count, 1)
      assert.equal(end.max, mode === 'budget' ? 1 : 24)
      assert.ok(!end.parent && !end.file && end.marker !== c.marker && end.direct)
    } else {
      if (mode === 'blocked' || mode === 'foreign') {
        const paused = await engine.refresh()
        assert.equal(paused.reviews?.length, 1)
        assert.ok(paused.reviews![0].reason.includes(end.issue!))
        await worker.deactivate()
        worker = await mount()
        assert.equal((await engine.refresh()).reviews![0].id, paused.reviews![0].id)
        assert.equal(launches.length, 0)
      }
      assert.equal(end.phase, mode === 'done' || mode === 'natural' ? 'done' : 'paused', end.issue)
      assert.ok(!JSON.stringify(end).includes('Implement parser'))
    }
    await worker.deactivate()
  })
}

for (const mode of ['chat', 'terminal', 'short', 'abort', 'error', 'unconfirmed', 'wrong-link', 'missing-tool', 'hard',
  'legacy-zh', 'legacy-en', 'legacy-mixed', 'legacy-other', 'legacy-removed', 'legacy-error', 'legacy-locked',
  'legacy-wrong-link', 'legacy-acknowledged', 'legacy-pending', 'legacy-unknown', 'legacy-handoff',
  'legacy-warned-at', 'legacy-manual', 'legacy-request', 'legacy-review', 'legacy-time', 'legacy-suffix', 'legacy-peer',
  'legacy-chat-id', 'legacy-host-wait', 'legacy-receipt', 'legacy-delivery']) {
  test('only verified clean direct completions avoid pending reviews · ' + mode, async () => {
    const f = makeFixture({ rounds: 18, tokens: 11000 })
    if (mode !== 'terminal') f.agent.terminalId = null
    const file = f.addLog(cliThread, mode === 'short' ? 8 : 18)
    let time = Date.now(), linked = cliThread
    appendModel(file, 'gpt-6.3-astra', 'xhigh', time)
    let engine!: GuardEngine, actions = 0
    const mount = () => mountWorker({ default: orca => {
      engine = new GuardEngine(orca, { now: () => time, desktop: {
        openPanel: async () => {},
        terminalInstance: async () => cliInstance,
        resolveChat: async () => ({ threadId: cliThread, chatId: successorChat, worktreeId: 'fixture', fence: 1, turnAt: time }),
        linkedThread: () => linked,
        completed: async () => true,
        steer: async () => { actions++; throw Error('unexpected stop') },
        launch: async () => { actions++; throw Error('unexpected launch') }
      } })
    } }, { host: f.host })
    let worker = await mount()
    const card = (await engine.refresh()).active[0]
    await engine.authorizeDirect(windowRef(card), card.directTicket!, 'Review changes', 'Check results')
    if (mode === 'wrong-link') linked = successorThread
    if (mode === 'missing-tool') appendFileSync(file, JSON.stringify({ timestamp: ++time, type: 'response_item',
      payload: { type: 'function_call', name: 'exec_command', call_id: 'pending' } }) + '\n')
    if (mode === 'hard') appendFileSync(file, usageEvent(++time, 19, 250000))
    if (mode !== 'unconfirmed') appendFileSync(file, logEvent(mode === 'abort' ? 'turn_aborted' : 'task_complete',
      ++time, { turn_id: '1', ...(mode === 'error' ? { error: 'failed' } : {}) }))
    f.agent.state = 'done'
    f.agent.stateStartedAt = time
    let closed = await engine.refresh()
    if (mode.startsWith('legacy-')) {
      await worker.deactivate()
      const state = JSON.parse(JSON.stringify(f.host.data().storage['guard.state.v1']))
      const id = state.sessions[card.key].chainId
      const issue = mode === 'legacy-en' ? 'Window ended without a stop. No successor opened.' :
        mode === 'legacy-locked' ? '用户已停止本链，当前操作自然结束' : '原窗自然结束，不自动开窗'
      Object.assign(state.chains[id], { phase: 'paused', recovery: 'blocked', issue })
      const reviewId = createHash('sha256').update(JSON.stringify([
        'fixture', cliThread, time, time, id, true, false, 0, false, false, undefined, false, false
      ])).digest('hex')
      const notice = { id: reviewId, at: time, project: 'demo', suffix: cliThread.slice(-8),
        reason: mode === 'legacy-mixed' ? issue + ' · 缺 1 个工具返回' : issue }
      state.reviews[reviewId] = notice
      if (mode === 'legacy-other') state.reviews['a'.repeat(64)] = { ...notice, id: 'a'.repeat(64), at: time - 1 }
      if (mode === 'legacy-acknowledged') state.reviews[reviewId].acknowledged = true
      if (mode === 'legacy-wrong-link') linked = successorThread
      if (mode === 'legacy-pending') state.sessions[card.key].brakePending = true
      if (mode === 'legacy-unknown') state.sessions[card.key].outcomeHint = 'unknown'
      if (mode === 'legacy-handoff') state.sessions[card.key].handoffIssue = 'Unconfirmed handoff'
      if (mode === 'legacy-warned-at') state.sessions[card.key].warnedAt = time
      if (mode === 'legacy-manual') state.sessions[card.key].manualBrake = true
      if (mode === 'legacy-request') state.chains[id].request = cliInstance
      if (mode === 'legacy-chat-id') state.sessions[card.key].chatId = successorChat
      if (mode === 'legacy-host-wait') state.sessions[card.key].hostWaitNotified = true
      if (mode === 'legacy-receipt') state.sessions[card.key].requestId = cliInstance
      if (mode === 'legacy-delivery') state.deliveries['thread:' + cliThread] = true
      if (mode === 'legacy-review') state.chains[id].recovery = 'review'
      if (mode === 'legacy-time') notice.at--
      if (mode === 'legacy-suffix') notice.suffix = successorThread.slice(-8)
      if (mode === 'legacy-peer') f.agents.push({ ...f.agent, state: 'working', sessionId: successorThread })
      if (mode === 'legacy-error') appendFileSync(file, logEvent('error', ++time))
      if (mode === 'legacy-removed') f.agents.pop()
      f.host.respond('storage.get', ({ key }: { key: string }) => ({ value: key === 'guard.state.v1' ? state : null }))
      worker = await mount()
      closed = await engine.refresh()
      const clean = ['legacy-zh', 'legacy-en', 'legacy-other'].includes(mode)
      assert.equal(closed.reviews!.some(r => r.id === reviewId), !clean && mode !== 'legacy-acknowledged')
      if (mode === 'legacy-acknowledged') assert.equal(state.reviews[reviewId].acknowledged, true)
      if (clean) {
        assert.equal(closed.reviews!.length, Number(mode === 'legacy-other'))
        assert.ok(!closed.finished.some(c => c.chain?.issue))
        assert.equal(savedChain(f.host).recovery, 'blocked')
        assert.equal(savedChain(f.host).phase, 'paused')
      }
    } else {
      const clean = ['chat', 'terminal', 'short'].includes(mode)
      time += 121000
      closed = await engine.refresh()
      assert.equal(closed.reviews!.length, Number(!clean))
      assert.equal(savedChain(f.host).phase, clean ? 'done' : 'paused')
      assert.equal(closed.recent[0].outcome, clean ? 'done' : 'blocked')
      if (mode === 'short') assert.ok(closed.finished.some(c => c.followUp))
      if (mode === 'terminal') {
        assert.ok(!savedChain(f.host).recovery)
        assert.equal(closed.recent[0].rounds, 18)
        assert.equal(closed.recent[0].contextTokens, 11000)
      }
      if (!clean) assert.ok(!closed.reviews![0].reason.includes('原窗自然结束'))
      await worker.deactivate()
      worker = await mount()
      assert.equal((await engine.refresh()).reviews!.length, Number(!clean))
    }
    assert.equal(actions + f.host.callsOf('terminal.sendText').length, 0)
    await worker.deactivate()
  })
}

for (const mode of ['rounds', 'context', 'restart', 'fast', 'late-input', 'second', 'hard-rounds', 'hard-context',
  'no-input', 'same-task', 'wrong-completion', 'abort', 'peer', 'foreign-chat', 'unlinked', 'stopped', 'disabled',
  'ignored', 'expired', 'unknown-send', 'stale-handoff', 'after-brake', 'replaced-log', 'model', 'plan-header',
  'fast-split', 'restart-active', 'first-at-limit', 'delayed-close', 'wrong-thread', 'moved', 'late-peer', 'late-thread',
  'late-abort', 'late-hard', 'malformed', 'extra-input', 'waiting', 'event-only', 'legacy-blocked',
  'lost-pane', 'lost-stopped', 'orphan-lock', 'fast-failure', 'late-failure', 'fast-bad-time', 'reused-completion',
  'child', 'child-fast', 'child-unseen', 'child-budget', 'child-restart', 'child-conflict', 'child-extra', 'child-no-tools']) {
  test('a new Chat task after a natural direct finish · ' + mode, async () => {
    const delay = mode === 'delayed-close' ? 180_000 : 0
    const absence = mode.startsWith('lost-') ? 700000 : 0
    const f = makeFixture({ rounds: 18, tokens: 11000, ageMs: 5000 + delay + absence })
    f.agent.terminalId = null
    const file = f.addLog(cliThread, 18)
    let time = Date.now() - delay - absence, linked = cliThread, chat = successorChat, duringStop = false
    appendModel(file, 'gpt-6.3-astra', 'xhigh', time)
    let engine!: GuardEngine, inChild = false
    const stops: string[] = [], launches: string[] = []
    const mount = () => mountWorker({ default: orca => {
      engine = new GuardEngine(orca, { now: () => time, desktop: {
        openPanel: async () => {},
        resolveChat: async () => {
          if (duringStop) {
            if (mode === 'late-peer') f.agents.push({ ...f.agent, sessionId: successorThread })
            if (mode === 'late-thread') linked = successorThread
            if (mode === 'late-abort') appendFileSync(file, logEvent('turn_aborted', ++time))
            if (mode === 'late-hard') appendFileSync(file, usageEvent(++time, 76, 250000))
          }
          if (inChild) return { threadId: successorThread, chatId: cliInstance, worktreeId: 'fixture', fence: 2, turnAt: time }
          return { threadId: mode === 'wrong-thread' && chat === cliInstance ? successorThread : cliThread,
            chatId: mode === 'wrong-thread' ? successorChat : chat,
            worktreeId: mode === 'moved' && chat === cliInstance ? 'elsewhere' : 'fixture', fence: 1, turnAt: time }
        },
        linkedThread: id => id === cliInstance ? successorThread : linked,
        completed: async (id, request) => (id === successorChat || id === cliInstance) && request === cliInstance,
        steer: async (link, text) => {
          stops.push(text)
          assert.equal(link.chatId, inChild ? cliInstance : successorChat)
          return mode === 'unknown-send' ? { attempted: true, requestId: null } : { attempted: true, requestId: cliInstance }
        },
        launch: async spec => {
          if (!await spec.canLaunch?.()) throw Error('cancelled')
          launches.push(spec.prompt)
          return { surface: 'chat', terminalId: null, terminalCreated: false, promptDelivered: true,
            chatId: inChild ? '77777777-7777-4777-8777-000000000007' : cliInstance }
        }
      } })
    } }, { host: f.host })
    let worker = await mount()
    if (mode === 'child-budget') await engine.setSetting('maxRelaysPerChain', 1)
    const first = (await engine.refresh()).active[0]
    await engine.authorizeDirect(windowRef(first), first.directTicket!, 'Old private scope', 'Old acceptance')
    const original = savedChain(f.host)
    const finish = (turn_id: string) => {
      appendFileSync(file, logEvent(mode === 'abort' ? 'turn_aborted' : 'task_complete', ++time, { turn_id }))
      f.agent.state = 'done'
      f.agent.stateStartedAt = time
    }
    const start = (turn_id: string) => {
      f.agent.state = 'working'
      f.agent.stateStartedAt = ++time
      appendFileSync(file, logEvent('task_started', time, { turn_id }))
      appendModel(file, mode === 'model' ? 'lab/general' : 'gpt-6.3-astra', 'xhigh', ++time)
    }
    if (delay) {
      f.agent.state = 'done'
      f.agent.stateStartedAt = ++time
      await engine.refresh()
      assert.ok(savedChain(f.host).pendingAt)
    }
    if (mode === 'fast-bad-time') time -= 30000
    finish(mode === 'wrong-completion' ? 'foreign' : '1')
    if (mode === 'fast-bad-time') time += 30000
    if (mode === 'reused-completion') appendFileSync(file, logEvent('task_complete', ++time, { turn_id: 'foreign' }))
    if (!mode.startsWith('fast')) {
      const closed = await engine.refresh()
      assert.equal(stops.length + launches.length, 0)
      assert.ok(!JSON.stringify(savedChain(f.host)).includes('Old private scope'))
      if (mode === 'rounds') {
        assert.equal(closed.recent[0].outcome, 'done')
        assert.ok(!closed.reviews?.length)
      }
    }
    time += delay
    if (mode === 'lost-pane' || mode === 'lost-stopped') {
      if (mode === 'lost-stopped') await engine.stopChain(original.id)
      f.agents.pop()
      await engine.refresh()
      time += absence
      await engine.refresh()
      f.agents.push(f.agent)
      await worker.deactivate()
      worker = await mount()
    }
    if (mode === 'legacy-blocked' || mode === 'orphan-lock') {
      await worker.deactivate()
      const stored = JSON.parse(JSON.stringify(f.host.data().storage['guard.state.v1']))
      Object.assign(stored.chains[original.id], { phase: 'paused', recovery: 'blocked' })
      if (mode === 'orphan-lock') delete stored.sessions[first.key]
      f.host.respond('storage.get', ({ key }: { key: string }) => ({ value: key === 'guard.state.v1' ? stored : null }))
      worker = await mount()
    }
    if (mode === 'restart') { await worker.deactivate(); worker = await mount() }
    if (mode === 'stopped') await engine.stopChain(original.id)
    if (mode === 'disabled') {
      await engine.setSetting('autoRelay', false)
      await engine.setSetting('autoRelay', true)
    }
    if (mode === 'ignored') {
      await engine.toggleIgnore(first.key, true)
      await engine.toggleIgnore(first.key, false)
    }
    if (mode === 'expired') time += 12 * 3600000
    if (mode === 'peer') f.agents.push({ ...f.agent, sessionId: successorThread, state: 'working' })
    if (['foreign-chat', 'wrong-thread', 'moved'].includes(mode)) chat = cliInstance
    if (mode === 'unlinked') linked = successorThread
    if (mode === 'replaced-log') {
      const prior = readFileSync(file, 'utf8')
      rmSync(file)
      writeFileSync(file, prior)
    }
    let current = mode === 'same-task' ? '1' : 'review'
    if (mode === 'fast-failure' || mode === 'late-failure') {
      engine.recordAgentStatusEvent({ workspaceId: 'fixture', paneKey: 'chat', sessionId: cliThread,
        state: 'done', receivedAt: time, mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: time } })
    }
    start(current)
    if (mode === 'fast-failure') engine.recordAgentStatusEvent({ workspaceId: 'fixture', paneKey: 'chat',
      sessionId: cliThread, state: 'working', receivedAt: time, mainAgent: { state: 'working', stateStartedAt: time } })
    if (mode === 'waiting') {
      f.agent.state = 'waiting'
      await engine.refresh()
      f.agent.state = 'working'
    }
    if (mode === 'late-input' || mode === 'fast-split') assert.ok((await engine.refresh()).active[0].brakeUnavailable)
    if (mode === 'malformed') appendFileSync(file, '{broken}\n')
    if (mode === 'extra-input') appendFileSync(file, inputEvent('Change scope', ++time))
    if (mode === 'event-only' || mode === 'rounds') appendFileSync(file, logEvent('user_message', ++time, { message: 'Review changes' }))
    if (mode !== 'no-input' && mode !== 'event-only') appendFileSync(file, inputEvent(mode === 'plan-header'
      ? '【Codex Relay Guard Launch ID｜' + cliInstance + '】\nGuard message' : 'Review changes', ++time))
    let count = 18
    const advance = async (rounds: number, tokens: number) => {
      while (count < rounds) appendFileSync(file, usageEvent(++time, ++count, tokens))
      return (await engine.refresh()).active[0]
    }
    const expected = mode.startsWith('child') || ['rounds', 'context', 'restart', 'fast', 'late-input', 'second', 'unknown-send',
      'stale-handoff', 'after-brake', 'fast-split', 'restart-active', 'first-at-limit', 'delayed-close', 'lost-pane'].includes(mode)
    if (!mode.startsWith('hard-') && mode !== 'first-at-limit') {
      const near = await advance(67, 137000)
      assert.equal(stops.length + launches.length, 0)
      if (expected || ['late-thread', 'late-peer', 'late-abort', 'late-hard'].includes(mode)) {
        assert.ok(near.chain?.ordinary)
        assert.equal(near.rounds, 67)
        assert.equal(near.brakeUnavailable, false, near.brakeReason)
        assert.ok(!near.lockNearLimit && !near.canReviewLock && !near.chain?.issue)
        assert.equal(savedChain(f.host).started, original.started)
      }
    }
    if (mode === 'second') {
      finish(current)
      await engine.refresh()
      start(current = 'polish')
      appendFileSync(file, inputEvent('Polish changes', ++time))
    }
    if (mode === 'restart-active') { await worker.deactivate(); worker = await mount() }
    duringStop = true
    const at = await advance(mode === 'context' ? 68 : mode === 'hard-rounds' ? 100 : 75,
      mode === 'hard-context' ? 250000 : mode === 'context' ? 180000 : 137000)
    await engine.refresh()
    if (mode === 'lost-pane') assert.ok(at.chain?.ordinary)
    assert.equal(stops.length, Number(expected), at.brakeReason)
    assert.equal(launches.length, 0)
    if (expected) {
      assert.ok(stops[0].includes('自动刹车') && !stops[0].includes(original.marker))
      const marker = stops[0].match(/<!-- codex-relay-guard: [\da-f-]+ -->/)![0]
      appendFileSync(file, inputEvent(stops[0], ++time))
      finish(current)
      f.writeDoc(['# demo 1/1 CONTINUE', mode === 'stale-handoff' ? marker.replace(savedChain(f.host).marker, original.marker) : marker,
        '## 当前进度', 'reviewed', '## 已改文件', 'parser.ts', '## 验证结果', 'passed', '## 下一步清单', 'check parser'].join('\n'))
      if (mode === 'after-brake') {
        start('another')
        appendFileSync(file, inputEvent('New request', ++time))
      }
      await engine.refresh()
      await engine.refresh()
      assert.equal(stops.length, 1)
      assert.equal(launches.length, Number(!['unknown-send', 'stale-handoff', 'after-brake'].includes(mode)), savedChain(f.host).issue)
      if (launches.length) {
        assert.ok(!launches[0].includes('Old private scope') && launches[0].includes('等待用户确认或修订'))
        assert.equal(savedChain(f.host).count, 1)
      }
      if (mode.startsWith('child')) {
        // Keep the previous pane in the list. The successor asks for a plan
        // confirmation and the user can reply before the next poll.
        inChild = true
        const child = { ...f.agent, state: 'working', sessionId: successorThread, stateStartedAt: ++time }
        f.agents.push(child)
        const log = f.addLog(successorThread, 0)
        const prompt = mode === 'child-conflict' ? launches[0].replace(savedChain(f.host).marker, original.marker) : launches[0]
        writeFileSync(log, JSON.stringify({ type: 'session_meta', payload: { id: successorThread, cwd: f.path,
          timestamp: new Date(time).toISOString(), source: 'vscode' } }) + '\n' +
          logEvent('task_started', ++time, { turn_id: 'plan' }) + inputEvent(prompt, ++time))
        appendModel(log, 'gpt-6.3-astra', 'xhigh', ++time)
        const useTool = () => {
          for (const type of ['function_call', 'function_call_output'])
            appendFileSync(log, JSON.stringify({ timestamp: ++time, type: 'response_item',
              payload: { type, name: 'exec_command', call_id: 'paired' } }) + '\n')
        }
        if (mode !== 'child-no-tools') useTool()
        appendFileSync(log, usageEvent(++time, 1))
        if (mode !== 'child-unseen') await engine.refresh()
        if (mode === 'child-extra') appendFileSync(log, inputEvent('Change plan in progress', ++time))
        appendFileSync(log, logEvent('task_complete', ++time, { turn_id: 'plan' }))
        child.state = 'done'
        child.stateStartedAt = time
        if (!['child-fast', 'child-unseen', 'child-extra'].includes(mode)) await engine.refresh()
        child.state = 'working'
        child.stateStartedAt = ++time
        appendFileSync(log, logEvent('task_started', time, { turn_id: 'confirm' }) + inputEvent('Proceed with the plan', ++time))
        appendModel(log, 'gpt-6.3-astra', 'xhigh', ++time)
        useTool()
        for (let i = 2; i <= 75; i++) appendFileSync(log, usageEvent(++time, i))
        if (mode === 'child-restart') { await worker.deactivate(); worker = await mount() }
        const observed = await engine.refresh()
        await engine.refresh()
        const blocked = mode === 'child-conflict' || mode === 'child-extra'
        assert.equal(stops.length, blocked ? 1 : 2, savedChain(f.host).issue)
        if (!blocked) {
          const active = observed.active.find(s => s.sessionId === successorThread)!
          assert.ok(active.chain?.ordinary && active.warned && active.chain.count === 1)
          assert.ok(!stops[1].includes(marker))
          const nextMarker = stops[1].match(/<!-- codex-relay-guard: [\da-f-]+ -->/)![0]
          appendFileSync(log, inputEvent(stops[1], ++time) + logEvent('task_complete', ++time, { turn_id: 'confirm' }))
          child.state = 'done'
          child.stateStartedAt = time
          f.writeDoc(['# demo 1/1 CONTINUE', nextMarker, '## 当前进度', 'implemented', '## 已改文件', 'worker.ts',
            '## 验证结果', 'typechecked', '## 下一步清单', 'verify receipts'].join('\n'))
          const updated = new Date(Date.now() + 5000)
          utimesSync(join(f.path, 'HANDOFF.md'), updated, updated)
          await engine.refresh()
          await worker.deactivate()
          worker = await mount()
          const final = await engine.refresh()
          const full = mode === 'child-budget'
          assert.equal(launches.length, full ? 1 : 2, savedChain(f.host).issue)
          assert.equal(stops.length, 2)
          assert.equal(savedChain(f.host).started, original.started)
          assert.equal(savedChain(f.host).count, full ? 1 : 2)
          assert.equal(final.reviews?.length, Number(full || mode === 'child-no-tools'), final.reviews?.[0]?.reason)
          if (mode === 'child-no-tools') assert.ok(final.reviews![0].reason.includes('无工具调用'))
          if (full) assert.ok(final.reviews![0].reason.includes('接力次数上限'))
          if (!full) assert.ok(launches[1].includes('等待用户确认或修订') && !launches[1].includes('Old private scope'))
        }
      }
    }
    await worker.deactivate()
  })
}

for (const mode of ['direct', 'stages', 'stages-to-direct', 'direct-to-stages', 'terminal', 'waiting', 'replay',
  'concurrent', 'safe-margin', 'new-input', 'restart', 'foreign-chat', 'unlinked', 'instance', 'stop', 'brake', 'compact',
  'aborted', 'bad-line', 'done', 'closed', 'effort', 'model', 'plan-marker', 'peer', 'thread', 'task',
  'threshold', 'rounds', 'context', 'expired', 'disabled', 'late-peer', 'late-input', 'late-model', 'late-context',
  'expired-grant', 'wrong-ticket', 'wrong-id', 'manual-click', 'stale-grant', 'late-duplicate',
  'legacy-done', 'reused', 'changed-instance', 'late-save-direct', 'late-save-plan', 'late-expiry-plan', 'late-expiry-direct']) {
  test('paused window requires two fresh checks and a separate grant: ' + mode, async () => {
    const f = makeFixture({ rounds: 18, tokens: 11000 })
    const cli = mode === 'terminal' || mode === 'instance' || mode === 'changed-instance'
    const stages = mode === 'stages' || mode === 'stages-to-direct' || mode === 'plan-marker'
    if (!cli) f.agent.terminalId = null
    const file = f.addLog(cliThread, 18)
    let time = Date.now(), chat = successorChat, linked = true, instance = cliInstance
    let switchInstance = false, expireDuringGrant = false
    appendModel(file, 'gpt-6.3-astra', 'xhigh', time)
    let engine!: GuardEngine
    const sent: string[] = []
    const mount = () => mountWorker({ default: orca => {
      engine = new GuardEngine(orca, { now: () => time, desktop: {
        openPanel: async () => {},
        terminalInstance: async () => {
          const observed = instance
          if (switchInstance) instance = successorThread
          return observed
        },
        resolveChat: async () => {
          if (expireDuringGrant) time += 300001
          return { threadId: cliThread, chatId: chat, worktreeId: 'fixture', fence: 1, turnAt: time }
        },
        linkedThread: () => linked ? cliThread : successorThread,
        completed: async () => true,
        submitPlan: async () => { throw Error('unexpected new turn') },
        steer: async (_, text) => { sent.push(text); return { attempted: true, requestId: cliInstance } },
        launch: async () => { throw Error('unexpected launch') }
      } })
    } }, { host: f.host })
    let worker = await mount()
    const start = (await engine.refresh()).active[0]
    if (stages) {
      await engine.authorize(windowRef(start), 'Test original scope')
      appendFileSync(file, inputEvent(sent[0], ++time) + testEvidence(++time))
      await engine.refresh()
    } else await engine.authorizeDirect(windowRef(start), start.directTicket!, 'Original scope', 'Run tests')
    const id = savedChain(f.host).id
    if (mode === 'stop') await engine.stopChain(id)
    if (mode === 'brake') {
      assert.ok((await engine.manualBrake(start.key)).ok)
      appendFileSync(file, inputEvent(sent[0], ++time) + testEvidence(++time))
    }
    if (mode === 'waiting') {
      f.agent.state = 'waiting'
      await engine.refresh()
      f.agent.state = 'working'
      f.agent.stateStartedAt = ++time
    } else appendFileSync(file, inputEvent('updated requirement', ++time))
    const pause = (await engine.refresh()).active[0]
    let ref = windowRef(pause)
    const rejected = (p: Promise<unknown>) => p.then(() => false, () => true)
    assert.equal(savedChain(f.host).phase, 'paused')
    assert.ok(!pause.canAuthorize && !pause.directTicket)
    if (mode === 'stop' || mode === 'brake') {
      assert.ok(!pause.canReviewLock && await rejected(engine.reviewLock(ref, id)))
      await worker.deactivate()
      return
    }
    assert.ok(pause.canReviewLock, savedChain(f.host).issue)
    assert.ok(await rejected(engine.unlock(ref, id, 'forged')))
    assert.ok(await rejected(engine.authorize(ref, 'try prematurely')))
    const { ticket } = await engine.reviewLock(ref, id)
    assert.equal(savedChain(f.host).phase, 'paused')
    const unlock = () => engine.unlock(ref, mode === 'wrong-id' ? cliThread : id, mode === 'wrong-ticket' ? cliThread : ticket)
    const mutate = (event: string) => {
      if (event === 'thread') f.agent.sessionId = successorThread
      if (event === 'peer') f.agents.push({ ...f.agent, sessionId: successorThread })
      if (event === 'task') appendFileSync(file, logEvent('task_started', ++time, { turn_id: 'other' }))
      if (event === 'model') appendModel(file, 'lab/general', 'xhigh', ++time)
      if (event === 'effort') appendModel(file, 'gpt-6.3-astra', 'high', ++time)
      if (event === 'input') appendFileSync(file, inputEvent('another scope', ++time))
      if (event === 'context') appendFileSync(file, usageEvent(++time, 19, 144000))
    }
    mutate(mode)
    if (mode === 'new-input') mutate('input')
    if (mode === 'foreign-chat') chat = cliInstance
    if (mode === 'unlinked') linked = false
    if (mode === 'instance') instance = successorThread
    if (mode === 'changed-instance') switchInstance = true
    if (mode === 'legacy-done' || mode === 'reused') {
      f.agent.state = 'done'
      f.agent.stateStartedAt = ++time
      if (mode === 'legacy-done') {
        engine.stop()
        await worker.deactivate()
        const stored = JSON.parse(JSON.stringify(f.host.data().storage['guard.state.v1']))
        delete stored.chains[id].recovery
        Object.assign(stored.sessions[pause.key], { lastState: 'done', stateStartedAt: time, outcomeHint: 'success' })
        const before = JSON.stringify(stored.chains)
        f.host.respond('storage.get', ({ key }: { key: string }) => ({ value: key === 'guard.state.v1' ? stored : null }))
        worker = await mount()
        await engine.refresh()
        assert.equal(JSON.stringify(stored.chains), before)
      } else await engine.refresh()
      f.agent.state = 'working'
      f.agent.stateStartedAt = ++time
      const reused = (await engine.refresh()).active[0]
      assert.ok(!reused.canReviewLock && !reused.directTicket && !reused.canAuthorize)
      assert.ok(await rejected(engine.reviewLock(windowRef(reused), id)))
      assert.equal(savedChain(f.host).recovery, 'blocked')
    }
    if (mode === 'expired') time += 120000
    if (mode === 'done') f.agent.state = 'done'
    if (mode === 'closed') appendFileSync(file, logEvent('task_complete', ++time, { turn_id: '1' }))
    if (mode === 'plan-marker') appendFileSync(file, inputEvent(sent[0], ++time))
    if (mode === 'compact') appendFileSync(file, JSON.stringify({ type: 'context_compacted' }) + '\n')
    if (mode === 'aborted') appendFileSync(file, logEvent('turn_aborted', ++time))
    if (mode === 'bad-line') appendFileSync(file, '{broken}\n')
    if (mode === 'rounds' || mode === 'safe-margin') {
      const last = mode === 'rounds' ? 60 : 59
      for (let i = 19; i <= last; i++) appendFileSync(file, usageEvent(++time, i, 143_999))
      const current = (await engine.refresh()).active[0]
      assert.equal(current.rounds, last)
      assert.equal(current.contextTokens, 143_999)
      assert.equal(!!current.canReviewLock, mode === 'safe-margin')
      assert.ok(await rejected(unlock()), 'an old card cannot confirm after usage changes')
      ref = windowRef(current)
    }
    if (mode === 'context') {
      const current = (await engine.refresh()).active[0]
      assert.equal(current.contextTokens, 144_000)
      assert.ok(current.lockNearLimit && !current.canReviewLock)
      ref = windowRef(current)
    }
    if (mode === 'disabled') await engine.setSetting('autoRelay', false)
    if (mode === 'threshold') await engine.setSetting('warningRounds', 22)
    if (mode === 'manual-click') await engine.manualBrake(pause.key)
    if (mode === 'restart') {
      engine.stop()
      await worker.deactivate()
      worker = await mount()
      await engine.refresh()
    }
    const allowed = ['direct','stages','stages-to-direct','direct-to-stages','terminal','waiting','replay',
      'concurrent','safe-margin','expired-grant','stale-grant'].includes(mode) || mode.startsWith('late-')
    if (!allowed) {
      assert.ok(await rejected(unlock()), mode)
      assert.equal(savedChain(f.host).phase, 'paused')
      assert.equal(sent.length, Number(stages))
      await worker.deactivate()
      return
    }
    // Either request can finish its asynchronous identity check first.
    const confirmOnce = async () => {
      if (mode !== 'concurrent') return unlock()
      const attempts = await Promise.allSettled([unlock(), unlock()])
      const opened = attempts.filter(result => result.status === 'fulfilled')
      assert.equal(opened.length, 1)
      return opened[0].value
    }
    const fresh = (await confirmOnce()).active[0]
    assert.ok(fresh.reauthorization && !fresh.chain && fresh.directTicket && (cli || fresh.canAuthorize))
    assert.ok(await rejected(unlock()))
    assert.equal(sent.length, Number(stages))
    assert.equal(f.host.callsOf('terminal.sendText').length, 0)
    assert.equal(savedChain(f.host).phase, 'paused')
    assert.ok(await rejected(engine.authorizeDirect(windowRef(start), start.directTicket!, 'old scope', 'old check')))
    if (mode === 'expired-grant') time += 600000
    if (mode === 'stale-grant') assert.ok(await rejected(engine.authorize(ref, 'old plan')))
    if (mode.startsWith('late-')) mutate(mode.slice(5))
    if (mode.startsWith('late-save-')) f.host.respond('storage.set', () => { throw Error('synthetic failure') })
    if (mode.startsWith('late-expiry-')) expireDuringGrant = true
    const plan = mode === 'stages' || mode === 'direct-to-stages' || mode.endsWith('-plan')
    const grant = () => plan ? engine.authorize(windowRef(fresh), 'Build updated scope') :
      engine.authorizeDirect(windowRef(fresh), fresh.directTicket!, 'Updated scope', 'Check changes')
    if (mode === 'late-duplicate') {
      const results = await Promise.allSettled([grant(), grant()])
      assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
    } else if (mode.startsWith('late-') || mode === 'expired-grant') {
      assert.ok(await rejected(grant()), 'stale reauthorization')
      assert.equal(savedChain(f.host).phase, 'paused')
      assert.equal(sent.length, Number(stages))
      await worker.deactivate()
      return
    } else await grant()
    if (plan) appendFileSync(file, testEvidence(++time) + inputEvent(sent.at(-1)!, ++time))
    const live = (await engine.refresh()).active[0]
    assert.ok(live.chain && live.chain.id !== id && !live.chain.issue, live.chain?.issue)
    assert.equal(live.relayOrigin, 'verified')
    assert.equal(savedChain(f.host).phase, 'paused')
    assert.equal(sent.length, Number(stages) + Number(plan))
    assert.ok(!JSON.stringify(live).includes('Original scope'))
    await worker.deactivate()
  })
}

function savedChain(host: ReturnType<typeof mockHost>) {
  const state = host.data().storage['guard.state.v1'] as { chains: Record<string, Chain> }
  return Object.values(state.chains)[0]
}

for (const mode of ['late', 'timeout', 'restart', 'wait-ok', 'wait-expired', 'wait-foreign', 'wrong-task', 'input', 'duplicate', 'foreign', 'lost',
  'enabled', 'autoRelay', 'ignore', 'stop', 'conflict', 'managed', 'changed-effort', 'no-check', 'empty-work']) {
  test('scoped Chat authority through the desktop adapter: ' + mode, async () => {
    const f = makeFixture({ rounds: 18, tokens: 11000 })
    f.agent.terminalId = null
    let time = Date.now(), sends = 0, launches = 0, prompt = ''
    let pending = mode.startsWith('wait-')
    const file = f.addLog(cliThread, 18)
    appendModel(file, 'lab/general', 'medium', time)
    const place = { kind: 'chat', agent: 'codex', state: 'working', mainAgentState: 'working', hostId: 'local',
      worktreeId: 'fixture', paneKey: 'chat', orcaSessionId: successorChat }
    const run: CliRunner = async args => {
      if (args[1] === 'list') return { agents: [place], truncated: false }
      if (args[1] === 'show') return { kind: 'chat', orcaSessionId: successorChat, places: [place] }
      if (args[1] === 'wait' && pending) return { status: 'timed_out', orcaSessionId: successorChat,
        requestId: mode === 'wait-foreign' ? cliThread : cliInstance }
      if (args[1] === 'wait') return { status: 'done', outcome: 'success', orcaSessionId: successorChat, requestId: cliInstance }
      if (args[1] === 'launch') { launches++; throw Error() }
      if (args[1] !== 'send' || args.at(-1) !== '--now') throw Error()
      sends++
      prompt = args[3]
      if (mode === 'lost') throw Error()
      return { status: 'accepted', receipt: { delivery: 'admitted_queued',
        orcaSessionId: mode === 'foreign' ? cliThread : successorChat, requestId: cliInstance } }
    }
    let engine!: GuardEngine
    const mount = () => mountWorker({ default: orca => {
      engine = new GuardEngine(orca, { now: () => time, desktop: desktopActions(orca, run, () => [
        { threadId: cliThread, chatId: successorChat, worktreeId: 'fixture', fence: 1, turnAt: 1000 }
      ]) })
    } }, { host: f.host })
    let worker = await mount()
    const card = (await engine.refresh()).active[0]
    assert.ok(card.canAuthorize)
    const plan = 'Build synthetic parser and test'
    const grant = () => engine.authorize(windowRef(card), plan)
    const accepted = await grant().then(() => true, () => false)
    assert.equal(accepted, !['lost','foreign'].includes(mode))
    assert.equal(sends, 1)
    assert.ok(prompt.includes('lab/general / medium'))
    const id = savedChain(f.host).id
    if (mode === 'lost' || mode === 'foreign' || mode === 'restart') {
      engine.stop()
      await worker.deactivate()
      worker = await mount()
      await engine.refresh()
      assert.equal(await grant().then(() => true, () => false), false)
    }
    if (mode === 'timeout') time += 120001
    else if (accepted) {
      if (mode === 'late') time += 90000
      if (mode === 'wrong-task') {
        appendFileSync(file, logEvent('task_started', time, { turn_id: 'other' }))
        appendModel(file, 'lab/general', 'medium', time)
      }
      appendFileSync(file, inputEvent(prompt, time))
      if (mode === 'input') appendFileSync(file, inputEvent('do something else', time))
      if (mode === 'duplicate') appendFileSync(file, inputEvent(prompt, time))
      if (mode === 'changed-effort') appendModel(file, 'lab/general', 'low', time)
      if (mode === 'conflict') f.agents.push({ ...f.agent, sessionId: successorThread })
      if (mode === 'managed') {
        mkdirSync(join(f.path, '.codex-relay'))
        writeFileSync(join(f.path, '.codex-relay', 'running'), 'occupied')
      }
      if (mode === 'enabled' || mode === 'autoRelay') await engine.setSetting(mode, false)
      if (mode === 'ignore') await engine.toggleIgnore(card.key, true)
      if (mode === 'stop') await engine.stopChain(id)
      if (pending || mode === 'late' || mode === 'restart' || mode === 'empty-work' || mode === 'no-check') {
        const verified = (await engine.refresh()).active[0]
        assert.equal(verified.relayOrigin, 'verified')
        assert.equal(verified.chain?.count, 0)
        assert.equal(savedChain(f.host).phase, 'running')
        time += 130000
        if (mode !== 'empty-work') appendFileSync(file, mode === 'no-check' ?
          testEvidence(time).replace('npm test','git status') : testEvidence(time))
        appendFileSync(file, logEvent('task_complete', time, { turn_id: '1' }))
        f.agent.state = 'done'
        f.agent.stateStartedAt = time
        f.writeDoc(['# demo 1/1 DONE', prompt.match(/<!-- codex-relay-guard: [\da-f-]+ -->/)![0],
          '<!-- guard-check: passed -->','## 当前进度','ok','## 已改文件','demo.ts',
          '## 验证结果','ok','## 下一步清单','无'].join('\n'))
      }
    }
    await engine.refresh()
    if (pending && mode !== 'wait-foreign') {
      assert.equal(savedChain(f.host).phase, 'running')
      pending = false
      time += mode === 'wait-ok' ? 119999 : 120000
      await engine.refresh()
    }
    const chain = savedChain(f.host)
    assert.equal(chain.phase, mode === 'late' || mode === 'restart' || mode === 'wait-ok' ? 'done' : 'paused', chain.issue)
    assert.ok(!JSON.stringify(f.host.data().storage).includes(plan))
    assert.equal(sends, 1)
    assert.equal(launches, 0)
    await worker.deactivate()
  })
}

function logEvent(type: string, at: number, extra: object = {}) {
  return JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type, ...extra } }) + '\n'
}

function inputEvent(text: string, at: number) {
  return JSON.stringify({ timestamp: at, type: 'response_item', payload: {
    type: 'message', role: 'user', content: [{ type: 'input_text', text }]
  } }) + '\n'
}

function usageEvent(at: number, num: number, tokens = 12_000) {
  return logEvent('token_count', at, { info: {
    last_token_usage: { total_tokens: tokens }, total_token_usage: { total_tokens: num * 1_000_000 }
  } })
}

const cliThread = '11111111-1111-4111-8111-000000000001'
const cliTerminal = 'term_22222222-2222-4222-8222-000000000001'
const cliInstance = '33333333-3333-4333-8333-000000000001'

async function launchFixture(options: import('./launch').TaskOptions = {}) {
  const f = makeFixture({ session: null, rounds: 0, tokens: 11_000, launchSurface: options.continuous ? 'terminal' : 'chat' })
  f.agents.pop()
  f.agent.terminalId = cliTerminal
  let prompt = '', probes = 0, changedAt = Infinity
  f.host.respond('terminal.list', () => ({
    truncated: false, terminals: prompt ? [{ id: cliTerminal }] : []
  }))
  const run: CliRunner = async (args) => {
    if (args[0] === 'terminal' && args[1] === 'show') {
      probes++
      return { terminal: { handle: cliTerminal, incarnationId: probes >= changedAt ? cliThread : cliInstance,
        orphaned: false, connected: true, writable: true, executionHostId: 'local',
        worktreePath: f.path, agentIdentity: 'codex' } }
    }
    assert.equal(args[1], 'launch')
    const successor = !!prompt
    prompt = args.at(-1)!
    if (successor && !options.continuous) return chatReceipt()
    return { outcome: { kind: 'terminal', handle: cliTerminal }, prompt: { outcome: 'handed-to-terminal' } }
  }
  const mount = () => mountWorker({
    default: (orca) => startWorker(orca, desktopActions(orca, run)), deactivate
  }, { host: f.host })
  const worker = await mount()
  await worker.request('guard.snapshot')
  const receipt = await worker.request('guard.launchTask', { workspaceId: 'fixture', taskPrompt: 'Check sample', ...options })
  assert.ok(receipt.ok)
  assert.equal(receipt.instance, undefined)
  assert.ok(prompt.startsWith('【Codex Relay Guard 启动标记'))
  const at = f.agent.stateStartedAt = Date.now()
  const body = (id: string, text: string, tokens = 22_000) =>
    JSON.stringify({ type: 'session_meta', payload: { id, cwd: f.path, timestamp: new Date(at).toISOString(), source: 'cli' } }) +
    '\n' + logEvent('task_started', at, { turn_id: 'a' }) + inputEvent(text, at) + usageEvent(at, 1, tokens)
  const file = f.addLog(cliThread, 0)
  writeFileSync(file, body(cliThread, prompt))
  f.agents.push(f.agent)
  return { ...f, at, mount, worker, file, prompt, body, latestPrompt: () => prompt, changeAfter(n: number) { changedAt = probes + n } }
}

test('explicit plan review reaches the actual quick launch, and never authorizes stages', async () => {
  const f = await launchFixture({ planFirst: true, preset: 'verify' })
  assert.ok(f.prompt.includes('等待用户确认或修订') && f.prompt.includes('固定 xhigh'))
  assert.equal(Object.keys((f.host.data().storage['guard.state.v1'] as { chains: object }).chains).length, 0)
  await f.worker.deactivate()
})

test('a launched CLI keeps the original launch proof after an explicit replacement grant', async () => {
  const f = await launchFixture({ continuous: true })
  appendModel(f.file, 'gpt-6.3-astra', 'xhigh', f.at + 1)
  const original = (await f.worker.request('guard.refresh')).active[0]
  assert.equal(original.relayOrigin, 'verified')
  appendFileSync(f.file, inputEvent('Revised acceptance check', f.at + 2))
  const paused = (await f.worker.request('guard.refresh')).active[0]
  assert.ok(paused.canReviewLock && paused.chain?.issue, paused.chain?.issue)
  const review = { ref: windowRef(paused), id: paused.chain!.id }
  const { ticket } = await f.worker.request('guard.reviewLock', review)
  const opened = (await f.worker.request('guard.unlock', { ...review, ticket })).active[0]
  assert.ok(opened.directTicket && !opened.canAuthorize)
  const granted = await f.worker.request('guard.authorizeDirect', { ref: windowRef(opened),
    ticket: opened.directTicket!, scope: 'Check sample', acceptance: 'Verify sample' })
  assert.equal(granted.active[0].relayOrigin, 'verified')
  assert.ok(granted.active[0].chain?.direct && granted.active[0].chain?.id !== review.id)
  assert.equal(savedChain(f.host).phase, 'paused')
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  assert.ok((await f.worker.request('guard.brake', { key: opened.key })).ok)
  assert.equal(f.host.callsOf('terminal.sendText').length, 1)
  await f.worker.deactivate()
})

test('a legacy paused chain folds without changing authority, history or the original pane', async () => {
  const f = await launchFixture({ continuous: true })
  await f.worker.request('guard.refresh')
  await f.worker.request('guard.stopChain', { id: savedChain(f.host).id })
  f.agent.state = 'done'
  f.agent.stateStartedAt = Date.now() - 7_200_000
  await f.worker.deactivate()
  const w = await f.mount()
  const snap = await w.request('guard.snapshot')
  const review = snap.reviews![0]
  assert.ok(review && review.reason.includes('用户已停止本链'))
  const before = JSON.stringify(savedChain(f.host))
  const ack = await w.request('guard.acknowledgeReview', { id: review.id })
  assert.deepEqual(ack.recent, snap.recent)
  assert.ok(ack.recent.length)
  assert.equal((await w.request('guard.refresh')).reviews!.length, 0)
  assert.equal(JSON.stringify(savedChain(f.host)), before)
  assert.equal(savedChain(f.host).phase, 'paused')
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  await w.deactivate()
})

for (const mode of ['confirmed', 'queued', 'stale']) {
  test('settled Chat uses a fresh personal turn receipt and rechecks the linked turn before sending: ' + mode, async () => {
    const f = makeFixture({ rounds: 18, tokens: 12000 })
    f.agent.terminalId = null
    f.agent.state = 'done'
    const at = Date.now(), file = f.addLog(cliThread, 18)
    appendModel(file, 'gpt-6.3-astra', 'xhigh', at)
    appendFileSync(file, logEvent('task_complete', at, { turn_id: '1' }))
    let sends = 0, reads = 0
    const place = { kind: 'chat', agent: 'codex', state: 'done', hostId: 'local', paneKey: 'chat',
      worktreeId: 'fixture', orcaSessionId: successorChat }
    const run: CliRunner = async args => {
      if (args[1] === 'list') return { agents: [place], truncated: false }
      if (args[1] === 'show') return { kind: 'chat', orcaSessionId: successorChat, places: [place] }
      if (args[1] !== 'send' || args.includes('--now')) throw Error()
      sends++
      return { status: 'accepted', requestId: cliInstance, receipt: { requestId: cliInstance,
        orcaSessionId: successorChat, delivery: mode === 'queued' ? 'admitted_queued' : 'admitted_submitted' } }
    }
    const worker = await mountWorker({ default: orca => startWorker(orca, desktopActions(orca, run, (_, done) => {
      if (!done) return []
      reads++
      return [{ chatId: successorChat, threadId: cliThread, worktreeId: 'fixture', fence: 1,
        turnAt: mode === 'stale' && reads >= 3 ? at + 1 : at }]
    })), deactivate }, { host: f.host })
    const card = (await worker.request('guard.snapshot')).finished[0]
    assert.ok(card.canAuthorize)
    const ok = await worker.request('guard.authorize', { ref: windowRef(card), plan: 'test parser changes' })
      .then(() => true, () => false)
    assert.equal(ok, mode === 'confirmed')
    assert.equal(sends, mode === 'stale' ? 0 : 1)
    assert.equal(savedChain(f.host).phase, ok ? 'running' : 'paused')
    await worker.deactivate()
  })
}

test('an interrupted reservation is scrubbed on restart and never redelivered', async () => {
  const f = makeFixture({ rounds: 0, tokens: 1000 })
  f.agents.pop()
  let launches = 0, engine!: GuardEngine
  const worker = await mountWorker({ default: orca => {
    const desktop = { openPanel: async () => {}, launch: async () => {
      launches++
      engine.stop()
      throw Error()
    } }
    engine = new GuardEngine(orca, { desktop })
  } }, { host: f.host })
  await engine.refresh()
  await engine.launchTask('fixture', 'Synthetic restart plan', { continuous: true }).catch(() => {})
  assert.equal(savedChain(f.host).phase, 'reserved')
  await worker.deactivate()
  const again = await mountWorker(workerModule, { host: f.host })
  await again.request('guard.refresh')
  assert.equal(savedChain(f.host).phase, 'paused')
  assert.ok(!JSON.stringify(f.host.data().storage).includes('Synthetic restart plan'))
  assert.equal(launches, 1)
  assert.equal(f.host.callsOf('agent.launch').length, 0)
  await again.deactivate()
})

test('continuous CLI brake uses its stage marker and closes only after a matching completed task', async () => {
  const f = await launchFixture({ continuous: true, model: 'lab/general', effort: 'medium' })
  appendModel(f.file, 'lab/general', 'medium', f.at)
  appendFileSync(f.file, testEvidence(f.at))
  const card = (await f.worker.request('guard.refresh')).active[0]
  assert.equal(card.relayOrigin, 'verified')
  assert.equal(card.chain?.step, 1)
  assert.equal(card.chain?.count, 0)
  const result = await f.worker.request('guard.brake', { key: card.key, sessionId: card.sessionId!,
    stateStartedAt: card.stateStartedAt })
  assert.ok(result.ok, result.message)
  const marker = f.prompt.match(/<!-- codex-relay-guard: [\da-f-]+ -->/)![0]
  const calls = f.host.callsOf('terminal.sendText') as { text: string }[]
  assert.equal(calls.length, 1)
  assert.ok(calls[0].text.includes(marker))
  appendFileSync(f.file, logEvent('task_started', f.at + 1, { turn_id: 'b' }) +
    inputEvent(calls[0].text, f.at + 2))
  appendModel(f.file, 'lab/general', 'medium', f.at + 3)
  const preview = ['# demo 1/1 CONTINUE', marker, '## 当前进度', 'ok', '## 已改文件', 'demo.ts',
    '## 验证结果', 'ok', '## 下一步清单', 'review'].join('\n')
  f.writeDoc(preview.replace('1/1', '1/2'))
  assert.equal((await f.worker.request('guard.refresh')).active[0].closing?.phase, 'responding')
  f.writeDoc(preview)
  assert.equal((await f.worker.request('guard.refresh')).active[0].closing?.phase, 'handoff')
  appendFileSync(f.file, logEvent('task_complete', f.at + 4, { turn_id: 'b' }))
  f.agent.state = 'done'
  f.agent.stateStartedAt = f.at + 4
  f.writeDoc(['# demo 1/1 DONE', marker,'<!-- guard-check: passed -->','## 当前进度','ok',
    '## 已改文件','demo.ts','## 验证结果','ok','## 下一步清单','无'].join('\n'))
  const end = await f.worker.request('guard.refresh')
  assert.equal(savedChain(f.host).phase, 'done', end.logs[0]?.message)
  assert.equal(f.host.callsOf('terminal.sendText').length, 1)
  await f.worker.deactivate()
})

test('a copied CLI launch prompt cannot inherit delivery or consume the owner’s plan', async () => {
  const f = await launchFixture({ continuous: true, model: 'lab/general', effort: 'medium' })
  const foreign = f.addLog(successorThread, 0)
  writeFileSync(foreign, f.body(successorThread, f.prompt, 190_000))
  appendModel(foreign, 'lab/general', 'medium', f.at)
  f.agents.push({ ...f.agent, terminalId: 'foreign', sessionId: successorThread })
  const result = await f.worker.request('guard.refresh')
  const other = result.active.find(a => a.terminalId === 'foreign')
  assert.ok(other?.brakeUnavailable)
  assert.equal(other?.chain, undefined)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  await f.worker.deactivate()
})

test('continuous CLI requires the launch proof, locks a general effort and consumes a completed handoff once', async () => {
  const f = await launchFixture({ continuous: true, model: 'lab/general', effort: 'auto' })
  appendModel(f.file, 'lab/general', 'medium', f.at)
  const card = (await f.worker.request('guard.refresh')).active[0]
  assert.equal(card.binding, 'launch')
  assert.equal(card.chain?.step, 1)
  assert.equal(savedChain(f.host).target.effort, 'medium')
  await f.worker.deactivate()
  const again = await f.mount()
  appendFileSync(f.file, testEvidence(f.at) + logEvent('task_complete', f.at + 2, { turn_id: 'a' }))
  f.agent.state = 'done'
  f.agent.stateStartedAt = f.at + 2
  f.writeDoc(['# demo 1/1 DONE', f.prompt.match(/<!-- codex-relay-guard: [\da-f-]+ -->/)![0],
    '<!-- guard-check: passed -->','## 当前进度','ok','## 已改文件','demo.ts','## 验证结果','ok','## 下一步清单','无'].join('\n'))
  const end = await again.request('guard.refresh')
  assert.equal(savedChain(f.host).phase, 'done', end.logs[0]?.message)
  assert.equal((await again.request('guard.refresh')).recent.filter(r => r.outcome === 'done').length, 1)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  await again.deactivate()
})

for (const policy of ['direct', 'plan', 'different-input', 'insufficient-evidence']) {
  test('regular strict relay carries direct execution only for the same verified launch · ' + policy, async () => {
    const f = await launchFixture({ planFirst: policy === 'plan' })
    const at = f.at
    if (policy !== 'insufficient-evidence') {
      const header = inputEvent('# AGENTS.md instructions\n<INSTRUCTIONS>Workspace rules</INSTRUCTIONS>', at)
      writeFileSync(f.file, f.body(cliThread, f.prompt).replace(inputEvent(f.prompt, at), header + inputEvent(f.prompt, at)))
    }
    appendModel(f.file, 'gpt-6.3-astra', 'xhigh', at)
    if (policy === 'different-input') appendFileSync(f.file, inputEvent('User revised the task', at + 1))
    appendFileSync(f.file, testEvidence(at) +
      Array.from({ length: 19 }, (_, i) => usageEvent(at + i + 2, i + 2, i === 18 ? 185000 : 12000)).join(''))
    const card = (await f.worker.request('guard.refresh')).active[0]
    assert.equal(card.binding, 'launch')
    assert.ok(card.warned)
    const stop = (f.host.callsOf('terminal.sendText') as { text: string }[])[0].text
    appendFileSync(f.file, logEvent('task_started', at + 21, { turn_id: 'b' }) + inputEvent(stop, at + 22))
    appendModel(f.file, 'gpt-6.3-astra', 'xhigh', at + 23)
    appendFileSync(f.file, logEvent('task_complete', at + 24, { turn_id: 'b' }))
    f.writeDoc(continueDoc(f.host, 'demo', cliTerminal))
    f.agent.state = 'done'
    f.agent.stateStartedAt = at + 24
    const result = await f.worker.request('guard.refresh')
    if (policy === 'insufficient-evidence') {
      assert.equal(result.recent[0]?.outcome, 'manual_stop')
      assert.equal(f.latestPrompt(), f.prompt)
      await f.worker.deactivate()
      return
    }
    assert.equal(result.recent[0]?.outcome, 'relayed', result.logs[0]?.message)
    const prompt = f.latestPrompt()
    assert.ok(prompt.includes('自动接力窗口') && prompt.includes('固定 xhigh') && prompt.includes('刹车优先'))
    assert.equal(prompt.includes('等待用户确认或修订'), policy !== 'direct')
    assert.equal(f.host.callsOf('terminal.sendText').length, 1)
    await f.worker.deactivate()
  })
}

test('proved CLI survives done, delayed append, unchanged mtime, restarts and a second task', async () => {
  const f = await launchFixture()
  const first = (await f.worker.request('guard.refresh')).active[0]
  assert.equal(first.binding, 'launch')
  assert.equal(first.brakeUnavailable, false)
  appendFileSync(f.file, logEvent('task_complete', f.at + 50))
  f.agent.state = 'done'
  f.agent.stateStartedAt = f.at + 50
  const ended = await f.worker.request('guard.refresh')
  assert.equal(ended.finished[0].userTurns, 1)
  await f.worker.deactivate()
  f.agent.state = 'working'
  f.agent.stateStartedAt = f.at + 180_000
  const again = await f.mount()
  const waiting = (await again.request('guard.snapshot')).active[0]
  assert.equal(waiting.binding, 'previous')
  assert.equal(waiting.rounds, 1)
  assert.equal(waiting.contextTokens, 22_000)
  assert.equal(waiting.brakeUnavailable, true)
  const t = f.agent.stateStartedAt
  appendFileSync(f.file, logEvent('task_started', t, { turn_id: 'b' }) +
    inputEvent('Review changes', t) + usageEvent(t, 2, 185_000))
  utimesSync(f.file, new Date(f.at), new Date(f.at))
  const resumed = (await again.request('guard.refresh')).active[0]
  assert.equal(resumed.binding, 'launch')
  assert.equal(resumed.rounds, 2)
  assert.equal(resumed.userTurns, 2)
  assert.equal(resumed.contextTokens, 185_000)
  assert.equal(resumed.warned, true)
  assert.equal(f.host.callsOf('terminal.sendText').length, 1)
  assert.equal(f.host.callsOf('agent.launch').length, 0)
  await again.deactivate()
})

for (const mode of ['copy', 'switched', 'concurrent', 'reused', 'untrusted', 'closed']) {
  test('no CLI authority from stale or conflicting launch evidence: ' + mode, async () => {
    const f = await launchFixture()
    writeFileSync(f.file, f.body(cliThread, mode === 'untrusted' ? 'A different task' : f.prompt, 190_000))
    if (mode === 'copy') {
      const other = '11111111-1111-4111-8111-000000000002'
      writeFileSync(f.addLog(other), f.body(other, f.prompt))
    }
    if (mode === 'concurrent') f.agents.push({ ...f.agent, terminalId: 'competing' })
    if (mode === 'switched') f.changeAfter(2)
    if (mode === 'reused') f.changeAfter(1)
    if (mode === 'closed') appendFileSync(f.file, logEvent('task_complete', f.at))
    const card = (await f.worker.request('guard.refresh')).active[0]
    assert.equal(card.warned, false)
    assert.equal((await f.worker.request('guard.brake', {
      key: card.key, stateStartedAt: card.stateStartedAt, sessionId: card.sessionId
    })).ok, false)
    assert.equal(f.host.callsOf('terminal.sendText').length, 0)
    await f.worker.deactivate()
  })
}

async function defenseFixture(mode = 'normal', native = false) {
  const chat = native ? nativeFixture() : null
  const f = chat ?? makeFixture({ rounds: 75, tokens: 40_000 })
  const module = chat?.module ?? workerModule
  const worker = await mountWorker(module, { host: f.host })
  const first = (await worker.request('guard.snapshot')).active[0]
  assert.ok(first.warned)
  const messages = () => chat ? chat.sends().map((v) => v[3]) :
    (f.host.callsOf('terminal.sendText') as { text: string }[]).map((v) => v.text)
  const brake = messages()[0]
  const at = Date.now() + 500
  const file = f.addLog(cliThread, native ? 67 : 75)
  if (mode !== 'no-marker') {
    appendFileSync(file, inputEvent(mode === 'wrong-marker' ? brake.replace(/guard: [\da-f-]+/, 'guard: ' + cliInstance) : brake, at))
  }
  if (mode !== 'same-task') {
    appendFileSync(file, logEvent(mode === 'abort' ? 'turn_aborted' : 'task_complete', at + 1))
    f.agent.state = 'done'
    f.agent.stateStartedAt = at + 1
    await worker.request('guard.refresh')
    f.agent.state = 'working'
    f.agent.stateStartedAt = at + 2000
    appendFileSync(file, logEvent('task_started', at + 2000, { turn_id: 'new' }))
    if (mode !== 'task-only') appendFileSync(file, inputEvent(mode === 'guard' ? brake : 'Please check the migration', at + 2001))
  }
  let count = native ? 67 : 75
  const progress = (to: number, tokens = 44_000) => {
    while (count < to) appendFileSync(file, usageEvent(at + 3000 + count, ++count, tokens))
  }
  return { ...f, file, module, worker, messages, progress, scan: () => worker.request('guard.refresh') }
}

for (const mode of ['rounds', 'tokens', 'chat']) {
  test('one final gentle brake after an acknowledged close and real follow-up: ' + mode, async () => {
    const f = await defenseFixture('normal', mode === 'chat')
    f.progress(83, 224_999)
    const below = (await f.scan()).active[0]
    assert.equal(below.defense, 'armed')
    assert.equal(below.brakeUnavailable, true)
    assert.equal(below.brakeTurns, 1)
    assert.equal(f.messages().length, 1)
    f.progress(mode === 'rounds' ? 85 : 84, mode === 'rounds' ? 30_000 : 225_000)
    const high = await Promise.all([f.scan(), f.scan()])
    assert.equal(high[0].active[0].defense, 'sent')
    assert.equal(f.messages().length, 2)
    assert.ok(f.messages()[1].includes('终极刹车'))
    for (const rule of ['每次已发工具调用的对应回执', '禁止反复轮询', '不得报通过', '不强行中断'])
      assert.ok(f.messages()[1].includes(rule))
    f.progress(90, 232_000)
    await f.scan()
    await f.worker.deactivate()
    const restarted = await mountWorker(f.module, { host: f.host })
    const card = (await restarted.request('guard.refresh')).active[0]
    assert.equal(card.defense, 'sent')
    assert.equal(f.messages().length, 2)
    assert.equal(f.host.callsOf('agent.launch').length, 0)
    assert.equal(f.host.callsOf('terminal.close').length, 0)
    await restarted.deactivate()
  })
}

for (const mode of ['no-marker', 'wrong-marker', 'same-task', 'task-only', 'guard', 'abort',
  'paused', 'ignored', 'duplicate', 'blocked', 'foreign', 'cap', 'tokens-hard', 'near-cap', 'compaction', 'partial']) {
  test('high water never bypasses a missing safety condition: ' + mode, async () => {
    const f = await defenseFixture(mode)
    if (mode === 'paused') await f.worker.request('guard.setSetting', { key: 'enabled', value: false })
    if (mode === 'ignored') await f.worker.request('guard.toggleIgnore', { key: 'term:fixture-t1', ignored: true })
    if (mode === 'duplicate') f.agents.push({ ...f.agent, terminalId: 'other' })
    if (mode === 'blocked') f.agent.state = 'blocked'
    if (mode === 'foreign') f.agent.sessionId = 'missing'
    f.progress(mode === 'cap' ? 100 : mode === 'near-cap' ? 99 : 86, mode === 'tokens-hard' ? 250_000 : 225_100)
    if (mode === 'compaction') appendFileSync(f.file, logEvent('context_compacted', Date.now()))
    if (mode === 'partial') appendFileSync(f.file, '{"type":')
    await f.scan()
    await f.scan()
    assert.equal(f.messages().length, 1)
    assert.equal(f.host.callsOf('agent.launch').length, 0)
    await f.worker.deactivate()
  })
}

test('unknown final receipt stays fenced, including after restart and clearing display history', async () => {
  const f = await defenseFixture()
  f.host.respond('terminal.sendText', () => { throw Error('synthetic transport error') })
  f.progress(85)
  assert.equal((await f.scan()).active[0].defense, 'unconfirmed')
  await f.worker.request('guard.clearHistory')
  await f.worker.deactivate()
  const again = await mountWorker(f.module, { host: f.host })
  assert.equal((await again.request('guard.refresh')).active[0].defense, 'unconfirmed')
  assert.equal(f.messages().length, 2)
  await again.deactivate()
})

test('CLI without an address keeps provisional progress over done and excludes sibling Chat', async () => {
  const f = makeFixture({ session: null, rounds: 16, userTurns: 1 })
  const file = f.addLog(cliThread, 16, 1)
  const at = f.agent.stateStartedAt
  const chat = '11111111-1111-4111-8111-000000000002'
  const other = f.addLog(chat, 88)
  writeFileSync(other, readFileSync(other, 'utf8').replace('"cwd":', '"source":"vscode","cwd":'))
  const worker = await mountWorker(workerModule, { host: f.host })
  const first = (await worker.request('guard.snapshot')).active[0]
  assert.equal(first.binding, 'observed')
  assert.equal(first.rounds, 16)
  assert.equal(first.sessionId, null)
  assert.ok(first.brakeUnavailable)
  appendFileSync(file, logEvent('task_complete', at + 100))
  f.agent.state = 'done'
  f.agent.stateStartedAt = at + 100
  assert.equal((await worker.request('guard.refresh')).finished[0].rounds, 16)
  await worker.deactivate()
  const t = f.agent.stateStartedAt = at + 200_000
  f.agent.state = 'working'
  const again = await mountWorker(workerModule, { host: f.host })
  assert.equal((await again.request('guard.snapshot')).active[0].binding, 'previous')
  appendFileSync(file, logEvent('task_started', t, { turn_id: 'new' }) + inputEvent('Review', t) + usageEvent(t, 17, 190_000))
  utimesSync(file, new Date(at), new Date(at))
  const second = (await again.request('guard.refresh')).active[0]
  assert.equal(second.rounds, 17)
  assert.equal(second.userTurns, 2)
  assert.equal(second.binding, 'observed')
  assert.equal(second.roundStatus, 'in_range')
  assert.equal((await again.request('guard.brake', { key: second.key })).ok, false)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  await again.deactivate()
})

test('low-user reminders are passive, deduplicated across restarts and respect settings', async () => {
  const f = makeFixture({ rounds: 10, userTurns: 1, tokens: 20_000 })
  const w = await mountWorker(workerModule, { host: f.host })
  await w.request('guard.refresh')
  await w.request('guard.refresh')
  assert.equal(f.host.callsOf('notifications.show').length, 1)
  await w.deactivate()
  const again = await mountWorker(workerModule, { host: f.host })
  await again.request('guard.refresh')
  assert.equal(f.host.callsOf('notifications.show').length, 1)
  f.agent.state = 'done'
  await again.request('guard.refresh')
  await again.request('guard.refresh')
  assert.equal(f.host.callsOf('notifications.show').length, 2)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  assert.equal(f.host.callsOf('agent.launch').length, 0)
  await again.deactivate()
  const silent = makeFixture({ rounds: 5, userTurns: 1, tokens: 1000 })
  const sw = await mountWorker(workerModule, { host: silent.host })
  await sw.request('guard.setSetting', { key: 'notifyOnEvents', value: false })
  silent.agent.state = 'done'
  assert.equal((await sw.request('guard.refresh')).finished[0].userTurns, 1)
  assert.equal(silent.host.callsOf('notifications.show').length, 0)
  await sw.deactivate()
})

test('only closed tool gaps become live review failures, late returns clear the card', async () => {
  const f = makeFixture({ rounds: 15, tokens: 30_000 })
  const file = f.addLog(cliThread, 16)
  const tool = (type: string) => JSON.stringify({ type: 'response_item', payload: { type, call_id: 'x' } }) + '\n'
  appendFileSync(file, tool('function_call'))
  const w = await mountWorker(workerModule, { host: f.host })
  assert.equal((await w.request('guard.snapshot')).active[0].missingTools, 0)
  f.agent.state = 'done'
  appendFileSync(file, logEvent('task_complete', Date.now()))
  assert.equal((await w.request('guard.refresh')).finished[0].missingTools, 1)
  appendFileSync(file, tool('function_call_output'))
  assert.equal((await w.request('guard.refresh')).finished.length, 0)
  await w.deactivate()
})

for (const tokens of [225_000, 250_000]) {
  test('unmirrored context already protects the final threshold at ' + tokens, async () => {
    const f = await defenseFixture()
    appendFileSync(f.file, JSON.stringify({ timestamp: Date.now() + 5000, type: 'token_usage_record',
      payload: { response_id: 'next', usage: { total_tokens: tokens, output_tokens: 100 } } }) + '\n')
    const card = (await f.scan()).active[0]
    assert.equal(card.contextTokens, tokens)
    assert.equal(card.defense, tokens === 225_000 ? 'sent' : 'alert')
    assert.equal(f.messages().length, tokens === 225_000 ? 2 : 1)
    await f.worker.deactivate()
  })
}

test('a late duplicate in another workspace cancels the final reservation but retains the original fence', async () => {
  const f = await defenseFixture()
  f.progress(85)
  let reads = 0
  const ws = { kind: 'worktree', project: 'demo', name: 'demo', path: f.path, branch: 'main', hostId: 'local' }
  f.host.respond('workspace.list', () => ({
    workspaces: (++reads > 1 ? ['fixture', 'second'] : ['fixture']).map(id => ({ ...ws, id })),
    truncated: false
  }))
  await f.scan()
  assert.equal(f.messages().length, 1)
  const state = f.host.data().storage['guard.state.v1'] as { deliveries: Record<string, true> }
  assert.deepEqual(Object.keys(state.deliveries), ['thread:' + cliThread])
  f.host.respond('workspace.list', () => ({ workspaces: [{ ...ws, id: 'fixture' }], truncated: false }))
  assert.equal((await f.scan()).active[0].defense, 'sent')
  assert.equal(f.messages().length, 2)
  await f.worker.deactivate()
})

test('a resumed regular brake cannot launch from its earlier marked file', async () => {
  const f = await defenseFixture()
  await f.scan()
  f.writeDoc()
  f.agent.state = 'done'
  appendFileSync(f.file, logEvent('task_complete', Date.now() + 5000))
  await f.scan()
  assert.equal(f.host.callsOf('agent.launch').length, 0)
  await f.worker.deactivate()
})

test('the automatic successor receives the same bound launch protection as a quick task', async () => {
  const f = makeFixture({ rounds: 75, tokens: 20_000 })
  let prompt = ''
  f.host.respond('terminal.list', () => ({
    truncated: false, terminals: [{ id: f.agent.terminalId }, ...(prompt ? [{ id: cliTerminal }] : [])]
  }))
  const worker = await mountWorker({ default: orca => startWorker(orca, desktopActions(orca, async args => {
    if (args[0] === 'terminal') return { terminal: {
      handle: cliTerminal, incarnationId: cliInstance, orphaned: false, connected: true,
      writable: true, executionHostId: 'local', worktreePath: f.path, agentIdentity: 'codex'
    } }
    assert.equal(args[1], 'launch')
    prompt = args.at(-1)!
    return { outcome: { kind: 'terminal', handle: cliTerminal }, prompt: { outcome: 'journaled' } }
  })), deactivate }, { host: f.host })
  await worker.request('guard.snapshot')
  f.writeDoc()
  f.agent.state = 'done'
  appendFileSync(f.addLog(cliThread, 75), logEvent('task_complete', Date.now()))
  await worker.request('guard.refresh')
  assert.ok(prompt.includes('自动接力窗口'))
  const at = Date.now()
  const id = '11111111-1111-4111-8111-000000000099'
  const file = f.addLog(id, 0)
  writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: {
    id, cwd: f.path, timestamp: new Date(at).toISOString(), source: 'cli'
  } }) + '\n' + logEvent('task_started', at, { turn_id: 'cli' }) + inputEvent(prompt, at) + usageEvent(at, 1))
  f.agents.push({ ...f.agent, terminalId: cliTerminal, sessionId: null, state: 'working', stateStartedAt: at })
  const child = (await worker.request('guard.refresh')).active.find((x) => x.terminalId === cliTerminal)!
  assert.equal(child.chainCount, 1)
  assert.equal(child.binding, 'launch')
  assert.equal(child.brakeUnavailable, false)
  assert.equal(f.host.callsOf('terminal.sendText').length, 1)
  await worker.deactivate()
})

test('a fast done-to-working flip cannot reuse a still-open previous task as send authority', async () => {
  const f = await launchFixture()
  assert.equal((await f.worker.request('guard.refresh')).active[0].binding, 'launch')
  f.agent.state = 'done'
  await f.worker.request('guard.refresh')
  f.agent.state = 'working'
  f.agent.stateStartedAt += 500
  appendFileSync(f.file, usageEvent(f.at + 10, 2, 188_000))
  assert.equal((await f.worker.request('guard.refresh')).active[0].brakeUnavailable, true)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  await f.worker.deactivate()
})

function nativeFixture(mode = 'ok', threshold = 150, rounds = 67) {
  const f = makeFixture({ warningTokensK: threshold, rounds, tokens: 153_516 })
  f.agent.terminalId = null
  const orcaSessionId = '00000000-0000-4000-8000-000000000025'
  const requestId = '00000000-0000-4000-8000-000000000026'
  const place = { kind: 'chat', agent: 'codex', mainAgentState: 'working', state: 'working',
    hostId: 'local', paneKey: 'chat-one', worktreeId: 'cli-worktree', orcaSessionId }
  const link = { threadId: f.agent.sessionId!, chatId: orcaSessionId, worktreeId: place.worktreeId, fence: 3, turnAt: 1000 }
  const commands: string[][] = []
  let lookups = 0
  let pending = mode === 'pending'
  const run: CliRunner = async (args) => {
    commands.push(args)
    switch (args[1]) {
      case 'list': return { agents: [place], truncated: mode === 'truncated' }
      case 'show': return { kind: 'chat', orcaSessionId, places: mode === 'duplicate' ? [place, place] :
        [{ ...place, state: mode === 'gone' ? 'done' : 'working' }] }
      case 'send':
        if (mode === 'lost') throw Error('synthetic-private-prompt')
        return { status: 'accepted', orcaSessionId: mode === 'conflict' ? requestId : orcaSessionId,
          receipt: { delivery: 'admitted_queued',
          requestId: mode === 'missing' ? '' : requestId, orcaSessionId: mode === 'foreign' ? requestId : orcaSessionId } }
      case 'wait':
        if (pending)
          return { status: 'timed_out', orcaSessionId, requestId }
        if (mode === 'resume-on-wait') f.agent.state = 'working'
        return { status: 'done', outcome: mode === 'failed' ? 'failure' : 'success', orcaSessionId,
          requestId: mode === 'wrong-request' ? orcaSessionId : requestId }
      case 'launch': return terminalReply('journaled')
      default: throw Error('Unexpected command')
    }
  }
  const desktop = (orca: OrcaWorkerApi) => desktopActions(orca, run, () => {
    lookups++
    if (mode === 'clear' && lookups % 2 === 0) return [{ ...link, fence: 4 }]
    if (mode === 'fence-once' && lookups === 2) return [{ ...link, fence: 4 }]
    if (mode === 'turn-once' && lookups === 2) return [{ ...link, turnAt: 2000 }]
    if (mode === 'read-once' && lookups === 2) throw Error('temporary lookup failure')
    if (mode === 'ambiguous') return [link, link]
    if (mode === 'mismatch') return [{ ...link, threadId: requestId }]
    return [link]
  })
  const module = { default: (orca: OrcaWorkerApi) => startWorker(orca, desktop(orca)), deactivate }
  f.host.respond('terminal.list', () => ({ terminals: commands.some((c) => c[1] === 'launch')
    ? [{ id: 'next' }] : [], truncated: false }))
  const sends = () => commands.filter((c) => c[1] === 'send')
  return { ...f, module, desktop, commands, sends, orcaSessionId, requestId, complete: () => { pending = false } }
}

test('native Chat steers the mapped Orca address once at an explicitly saved 150K, including after restart', async () => {
  const f = nativeFixture()
  const worker = await mountWorker(f.module, { host: f.host })
  const snap = await worker.request('guard.snapshot')
  assert.equal(snap.active[0].warned, true)
  assert.equal(snap.active[0].terminalId, null)
  assert.equal(f.sends().length, 1)
  const send = f.sends()[0]
  assert.deepEqual(send.slice(0, 3), ['agent', 'send', 'orca_session_id:' + f.orcaSessionId])
  assert.ok(send[3].includes('自动刹车'))
  assert.equal(send[4], '--now')
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  await worker.deactivate()
  const again = await mountWorker(f.module, { host: f.host })
  await again.request('guard.brake', { key: snap.active[0].key })
  assert.equal(f.sends().length, 1)
  await again.deactivate()
})

test('saved 180K leaves 153516 alone, concurrent manual Chat brakes deliver once', async () => {
  const f = nativeFixture('ok', 180)
  const worker = await mountWorker(f.module, { host: f.host })
  const snap = await worker.request('guard.snapshot')
  assert.equal(snap.settings.warningTokensK, 180)
  assert.equal(f.commands.length, 0)
  const { key, sessionId, stateStartedAt } = snap.active[0]
  assert.equal((await worker.request('guard.brake', { key, sessionId: 'stale' })).ok, false)
  const press = () => worker.request('guard.brake', { key, sessionId, stateStartedAt })
  await Promise.all([press(), press()])
  assert.equal(f.sends().length, 1)
  assert.ok(f.sends()[0][3].includes('手动刹车'))
  await worker.deactivate()
})

for (const mode of ['duplicate', 'truncated', 'mismatch', 'gone', 'ambiguous', 'clear']) {
  test('Chat refuses unsafe mapping: ' + mode, async () => {
    const f = nativeFixture(mode)
    const worker = await mountWorker(f.module, { host: f.host })
    const snap = await worker.request('guard.snapshot')
    assert.equal(snap.active[0].warned, false)
    assert.equal((await worker.request('guard.brake', { key: snap.active[0].key })).ok, false)
    assert.equal(f.sends().length, 0)
    assert.equal(f.host.callsOf('terminal.sendText').length, 0)
    await worker.deactivate()
  })
}

for (const mode of ['missing', 'foreign', 'lost', 'conflict']) {
  test('uncertain Chat receipt remains fenced across disappearance and restart: ' + mode, async () => {
    const f = nativeFixture(mode)
    const w = await mountWorker(f.module, { host: f.host })
    const card = (await w.request('guard.snapshot')).active[0]
    assert.equal(card.warned, false)
    assert.equal(card.health, 'interrupted')
    f.agent.state = 'done'
    await w.request('guard.refresh')
    f.agents.pop()
    await w.request('guard.refresh')
    await w.deactivate()
    f.agents.push({ ...f.agent, state: 'working', terminalId: 'another-surface' })
    const again = await mountWorker(f.module, { host: f.host })
    await again.request('guard.refresh')
    assert.equal(f.sends().length, 1)
    assert.equal(f.host.callsOf('terminal.sendText').length, 0)
    assert.equal(JSON.stringify(f.host.data().storage).includes('synthetic-private-prompt'), false)
    await again.deactivate()
  })
}

test('duplicate host thread blocks both paths and unchanged scans do not republish', async () => {
  const f = nativeFixture()
  f.agents.push({ ...f.agent, terminalId: 'resumed' })
  const w = await mountWorker(f.module, { host: f.host })
  const first = await w.request('guard.snapshot')
  const before = w.posts.length
  const updates = f.host.callsOf('statusBar.update').length
  const second = await w.request('guard.refresh')
  assert.ok(first.order && second.order && first.order.instance === second.order.instance &&
    first.order.sequence < second.order.sequence)
  assert.equal(w.posts.length, before)
  assert.equal(f.host.callsOf('statusBar.update').length, updates)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  assert.equal(f.commands.length, 0)
  await w.deactivate()
})

test('native Chat also refuses to add a 101st round', async () => {
  const f = nativeFixture('ok', 180, 100)
  const w = await mountWorker(f.module, { host: f.host })
  const { key } = (await w.request('guard.snapshot')).active[0]
  assert.equal((await w.request('guard.brake', { key })).ok, false)
  assert.equal(f.sends().length, 0)
  await w.deactivate()
})

for (const mode of ['ok', 'failed', 'wrong-request']) {
  test('native relay requires a matched completed turn, full marked handoff and successful wait: ' + mode, async () => {
    const f = nativeFixture(mode)
    const w = await mountWorker(f.module, { host: f.host })
    await w.request('guard.snapshot')
    const marker = f.sends()[0][3].match(/<!-- codex-relay-guard: [\da-f-]+ -->/)?.[0]
    assert.ok(marker)
    const file = f.addLog(f.agent.sessionId!, 67)
    appendFileSync(file, JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }) + '\n')
    f.writeDoc(['# demo 1/1 CONTINUE', marker, '## 当前进度', 'done', '## 已改文件', 'demo.ts',
      '## 验证结果', 'pass', '## 下一步清单', 'continue'].join('\n'))
    f.agent.state = 'done'
    await w.request('guard.refresh')
    await w.request('guard.refresh')
    assert.ok(f.commands.some((c) => c[1] === 'wait' && c[2] === f.requestId))
    assert.equal(f.commands.filter((c) => c[1] === 'launch').length, mode === 'ok' ? 1 : 0)
    await w.deactivate()
  })
}

test('terminal reuse rejects the old card and a pending restart cannot resend', async () => {
  const f = makeFixture({ tokens: 1000, rounds: 20 })
  const w = await mountWorker(workerModule, { host: f.host })
  const { key, sessionId, stateStartedAt } = (await w.request('guard.snapshot')).active[0]
  f.agent.sessionId = '11111111-1111-4111-8111-000000000077'
  f.addLog(f.agent.sessionId, 20)
  assert.equal((await w.request('guard.brake', { key, sessionId, stateStartedAt })).ok, false)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  const state = f.host.data().storage['guard.state.v1'] as { sessions: Record<string, { brakePending?: boolean }> }
  state.sessions[key].brakePending = true
  await w.deactivate()
  f.host.respond('storage.get', ({ key }: { key: string }) => ({ value: key === 'guard.state.v1' ? state : null }))
  const again = await mountWorker(workerModule, { host: f.host })
  const card = (await again.request('guard.snapshot')).active[0]
  assert.equal(card.health, 'interrupted')
  assert.equal((await again.request('guard.brake', { key })).ok, false)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  await again.deactivate()
})

for (const mode of ['fence-once', 'turn-once', 'read-once']) {
  test('Chat preflight did not send, so the next proven binding may brake once: ' + mode, async () => {
    const f = nativeFixture(mode, 180)
    const worker = await mountWorker(f.module, { host: f.host })
    const { key, sessionId, stateStartedAt } = (await worker.request('guard.snapshot')).active[0]
    const refused = await worker.request('guard.brake', { key, sessionId, stateStartedAt })
    assert.equal(refused.ok, false)
    assert.equal(f.sends().length, 0)
    await worker.deactivate()
    const again = await mountWorker(f.module, { host: f.host })
    const accepted = await again.request('guard.brake', { key, sessionId, stateStartedAt })
    assert.equal(accepted.ok, true)
    assert.equal(f.sends().length, 1)
    await again.deactivate()
  })
}

test('a previously verified CLI final reply is visible while working without authorizing further input', async () => {
  const f = await launchFixture()
  appendFileSync(f.file, usageEvent(f.at + 10, 2, 189_000))
  const card = (await f.worker.request('guard.refresh')).active[0]
  assert.ok(card.warned)
  f.writeDoc(continueDoc(f.host, 'demo', cliTerminal))
  appendFileSync(f.file, JSON.stringify({ type: 'response_item', payload: {
    type: 'message', role: 'assistant', phase: 'final_answer' } }) + '\n')
  const view = (await f.worker.request('guard.refresh')).active[0]
  assert.equal(view.closing?.phase, 'host')
  assert.ok(view.brakeUnavailable)
  assert.equal(f.host.callsOf('terminal.sendText').length, 1)
  await f.worker.deactivate()
})

test('nine-minute command: a returned handle and a final answer show host wait without relaunch or polling the model', async () => {
  const f = makeFixture({ rounds: 75, tokens: 158000, ageMs: 480000 })
  const file = f.addLog(f.agent.sessionId!, 75)
  let now = Date.now()
  const item = (payload: object) => appendFileSync(file, JSON.stringify({ timestamp: now, type: 'response_item', payload }) + '\n')
  item({ type: 'function_call', name: 'exec_command', call_id: 'slow', arguments: '{"cmd":"npm test"}' })
  let engine!: GuardEngine
  const w = await mountWorker({ default: orca => {
    engine = new GuardEngine(orca, { now: () => now, desktop: {
      openPanel: async () => {}, launch: async ({ workspaceId, prompt }) => {
        const { terminalId } = await orca.host.call('agent.launch', { workspaceId, agent: 'codex', prompt })
        return { terminalId, promptDelivered: true, terminalCreated: true }
      }
    } })
  } }, { host: f.host })
  const scan = async () => (await engine.refresh()).active[0]
  assert.equal((await scan()).closing?.phase, 'tools')
  const prompt = (f.host.callsOf('terminal.sendText') as { text: string }[])[0].text
  assert.ok(prompt.includes('禁止反复轮询'))
  item({ type: 'function_call_output', call_id: 'slow', output: 'Process running with session ID 7812\nOutput:\n1 passed' })
  assert.equal((await scan()).closing?.phase, 'responding')
  f.writeDoc()
  assert.equal((await scan()).closing?.phase, 'handoff')
  item({ type: 'message', role: 'assistant', phase: 'final_answer', status: 'completed' })
  const card = await scan()
  assert.equal(card.closing?.phase, 'background')
  assert.equal(card.missingTools, 0)
  const snap = await engine.refresh()
  assert.ok(mobileContent(snap, [{ ...card, healthReason: 'private-danger' }], false).includes('后台命令'))
  assert.ok(!mobileContent(snap, [{ ...card, healthReason: 'private-danger' }], false).includes('private-danger'))
  assert.ok(JSON.stringify(f.host.callsOf('statusBar.update')).includes('等待宿主'))
  now += 60001
  assert.ok((await scan()).healthReason?.includes('1 分钟'))
  await scan()
  assert.equal((await engine.refresh()).logs.filter(l => l.message.includes('后台命令')).length, 1)
  assert.equal(f.host.callsOf('terminal.sendText').length, 1)
  assert.equal(f.host.callsOf('terminal.close').length, 0)
  assert.equal(f.host.callsOf('agent.launch').length, 0)
  item({ type: 'function_call', name: 'write_stdin', arguments: '{"session_id":7812}', call_id: 'last' })
  assert.equal((await scan()).closing?.phase, 'tools')
  item({ type: 'function_call_output', call_id: 'last', output: 'Process exited with code 0' })
  item({ type: 'message', role: 'assistant', phase: 'final_answer' })
  assert.equal((await scan()).closing?.phase, 'host')
  appendFileSync(file, logEvent('task_complete', now, { turn_id: '1' }))
  assert.equal((await scan()).closing?.phase, 'host')
  assert.equal(f.host.callsOf('agent.launch').length, 0)
  f.agent.state = 'done'
  f.agent.stateStartedAt = now
  await engine.refresh()
  await engine.refresh()
  assert.equal(f.host.callsOf('agent.launch').length, 1)
  await w.deactivate()
})

test('ordinary Chat keeps a host interruption observed before the stop receipt across restart', async () => {
  const f = nativeFixture()
  let engine!: GuardEngine
  const w = await mountWorker({ default: orca => {
    const desktop = f.desktop(orca)
    engine = new GuardEngine(orca, { desktop: { ...desktop, steer: async (link, text) => {
      const receipt = await desktop.steer!(link, text)
      const since = f.agent.stateStartedAt
      const event = { workspaceId: 'fixture', paneKey: 'chat-one', sessionId: cliThread, receivedAt: since }
      engine.recordAgentStatusEvent({ ...event, state: 'done',
        mainAgent: { state: 'done', stateStartedAt: since, outcome: 'interruption' } })
      engine.recordAgentStatusEvent({ ...event, state: 'working',
        mainAgent: { state: 'working', stateStartedAt: since + 1 } })
      return receipt
    } } })
  } }, { host: f.host })
  assert.ok((await engine.refresh()).active[0].warned)
  engine.stop()
  await w.deactivate()
  const marker = f.sends()[0][3].match(/<!-- codex-relay-guard: [\da-f-]+ -->/)![0]
  f.writeDoc(['# demo 1/1 CONTINUE', marker, '## 当前进度', 'a', '## 已改文件', 'b',
    '## 验证结果', 'c', '## 下一步清单', 'd'].join('\n'))
  appendFileSync(f.addLog(cliThread, 67), logEvent('task_complete', Date.now(), { turn_id: '1' }))
  f.agent.state = 'done'
  const restarted = await mountWorker(f.module, { host: f.host })
  const end = await restarted.request('guard.refresh')
  assert.equal(end.reviews!.length, 1)
  assert.match(end.reviews![0].reason, /宿主报告异常/)
  assert.equal(f.commands.filter(a => a[1] === 'launch').length, 0)
  assert.equal(f.sends().length, 1)
  await restarted.deactivate()
})

for (const delay of [119999, 120000]) {
  test('ordinary Chat accepts the original receipt strictly before two minutes: ' + delay, async () => {
    const f = nativeFixture('pending')
    let now = Date.now(), engine!: GuardEngine
    const w = await mountWorker({ default: orca => {
      engine = new GuardEngine(orca, { now: () => now, desktop: f.desktop(orca) })
    } }, { host: f.host })
    await engine.refresh()
    const marker = f.sends()[0][3].match(/<!-- codex-relay-guard: [\da-f-]+ -->/)![0]
    f.writeDoc(['# demo 1/1 CONTINUE', marker, '## 当前进度', 'a', '## 已改文件', 'b',
      '## 验证结果', 'c', '## 下一步清单', 'd'].join('\n'))
    appendFileSync(f.addLog(cliThread, 67), logEvent('task_complete', now, { turn_id: '1' }))
    f.agent.state = 'done'
    assert.equal((await engine.refresh()).active[0].closing?.phase, 'verifying')
    now += delay
    f.complete()
    await engine.refresh()
    await engine.refresh()
    assert.equal(f.commands.filter(a => a[1] === 'launch').length, Number(delay < 120000))
    assert.equal(f.sends().length, 1)
    engine.stop()
    await w.deactivate()
  })
}

for (const mode of ['late', 'resumed', 'changed', 'restart', 'input', 'ignored', 'conflict', 'late-log', 'late-tool', 'branch']) {
  test('a timed-out Chat wait pins the same completed turn and handoff: ' + mode, async () => {
    const f = nativeFixture('pending')
    let w = await mountWorker(f.module, { host: f.host })
    await w.request('guard.snapshot')
    const file = f.addLog(f.agent.sessionId!, 67)
    const marker = f.sends()[0][3].match(/<!-- codex-relay-guard: [\da-f-]+ -->/)![0]
    const doc = ['# demo 1/1 CONTINUE', marker, '## 当前进度', 'a', '## 已改文件', 'b',
      '## 验证结果', 'c', '## 下一步清单', 'd'].join('\n')
    f.writeDoc(doc)
    const item = (type: string) => JSON.stringify({ type: 'response_item', payload: { type, call_id: 'late' } }) + '\n'
    if (mode === 'late-tool') appendFileSync(file, item('function_call'))
    const done = logEvent('task_complete', Date.now(), { turn_id: '1' })
    if (mode !== 'late-log') appendFileSync(file, done)
    f.agent.state = 'done'
    const first = await w.request('guard.refresh')
    assert.equal(first.active[0]?.closing?.phase, 'verifying')
    assert.equal(f.commands.filter(a => a[1] === 'launch').length, 0)
    assert.ok(f.commands.filter(a => a[1] === 'wait').every(a => a[2] === f.requestId))
    if (mode === 'late-log' || mode === 'late-tool') {
      assert.equal(f.commands.filter(a => a[1] === 'wait').length, 0)
      appendFileSync(file, mode === 'late-log' ? done : item('function_call_output'))
    }
    if (mode === 'input') appendFileSync(file, inputEvent('new request', Date.now()))
    if (mode === 'conflict') f.agents.push({ ...f.agent, sessionId: successorThread, state: 'working' })
    if (mode === 'ignored') {
      const key = first.active[0].key
      await w.request('guard.toggleIgnore', { key, ignored: true })
      await w.request('guard.toggleIgnore', { key, ignored: false })
    }
    f.complete()
    if (mode === 'resumed') f.agent.state = 'working'
    if (mode === 'branch') f.host.respond('workspace.list', {
      workspaces: [{ id: 'fixture', kind: 'worktree', project: 'demo', name: 'demo',
        path: f.path, branch: 'other', hostId: 'local' }], truncated: false
    })
    if (mode === 'changed') f.writeDoc(doc + ' different')
    if (mode === 'restart') {
      await w.deactivate()
      w = await mountWorker(f.module, { host: f.host })
    }
    await w.request('guard.refresh')
    f.agent.state = 'done'
    await w.request('guard.refresh')
    assert.equal(f.sends().length, 1)
    assert.equal(f.commands.filter(a => a[1] === 'launch').length, +['late', 'restart', 'late-log', 'late-tool'].includes(mode))
    await w.deactivate()
  })
}

test('a second local binding appearing after the scan prevents delivery', async () => {
  const f = nativeFixture('ok', 180)
  let workspaceLists = 0
  const ws = { kind: 'worktree', project: 'demo', name: 'demo', path: f.path, branch: 'main', hostId: 'local' }
  f.host.respond('workspace.list', () => ({
    workspaces: (++workspaceLists > 1 ? ['fixture', 'other'] : ['fixture']).map(id => ({ ...ws, id })),
    truncated: false
  }))
  const worker = await mountWorker(f.module, { host: f.host })
  const card = (await worker.request('guard.snapshot')).active[0]
  workspaceLists = 0
  const result = await worker.request('guard.brake', { key: card.key, sessionId: card.sessionId,
    stateStartedAt: card.stateStartedAt })
  assert.equal(result.ok, false)
  assert.equal(f.sends().length, 0)
  await worker.deactivate()
})

test('a Chat resuming while wait is pending cannot launch a successor', async () => {
  const f = nativeFixture('resume-on-wait')
  const worker = await mountWorker(f.module, { host: f.host })
  await worker.request('guard.snapshot')
  const marker = f.sends()[0][3].match(/<!-- codex-relay-guard: [\da-f-]+ -->/)?.[0]
  assert.ok(marker)
  const file = f.addLog(f.agent.sessionId!, 67)
  appendFileSync(file, JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }) + '\n')
  f.writeDoc(['# demo 1/1 CONTINUE', marker, '## 当前进度', 'ok', '## 已改文件', 'demo.ts',
    '## 验证结果', 'pass', '## 下一步清单', 'continue'].join('\n'))
  f.agent.state = 'done'
  await worker.request('guard.refresh')
  assert.ok(f.commands.some((c) => c[1] === 'wait'))
  assert.equal(f.commands.filter((c) => c[1] === 'launch').length, 0)
  await worker.deactivate()
})

test('closed working pane ages out without erasing its persistent delivery fence', async () => {
  const f = makeFixture()
  let now = Date.now()
  let engine!: GuardEngine
  const worker = await mountWorker({ default: (orca: OrcaWorkerApi) => {
    engine = new GuardEngine(orca, { now: () => now })
  } }, { host: f.host })
  await engine.refresh()
  f.agents.pop()
  await engine.refresh()
  now += 20 * 60_000
  await engine.refresh()
  const saved = f.host.data().storage['guard.state.v1'] as { sessions: object; deliveries: object }
  assert.equal(Object.keys(saved.sessions).length, 0)
  assert.equal(Object.keys(saved.deliveries).length, 1)
  f.agents.push(f.agent)
  await engine.refresh()
  assert.equal(f.host.callsOf('terminal.sendText').length, 1)
  await worker.deactivate()
})

test('overlapping saves cannot commit an older snapshot after a brake reservation', async () => {
  const f = makeFixture({ rounds: 20, tokens: 1000 })
  let engine!: GuardEngine
  let release!: () => void
  let signal!: () => void
  const paused = new Promise<void>((resolve) => { release = resolve })
  const entered = new Promise<void>((resolve) => { signal = resolve })
  let delayNext = false
  let writes = 0
  let maxConcurrent = 0
  const worker = await mountWorker({ default: (orca: OrcaWorkerApi) => {
    engine = new GuardEngine({ ...orca, storage: { ...orca.storage,
      get: (key) => orca.storage.get(key),
      set: async (key, value) => {
        if (key !== 'guard.state.v1') return orca.storage.set(key, value)
        const snapshot = JSON.parse(JSON.stringify(value))
        maxConcurrent = Math.max(maxConcurrent, ++writes)
        if (delayNext) {
          delayNext = false
          signal()
          await paused
        }
        await orca.storage.set(key, snapshot)
        writes--
      }
    } })
  } }, { host: f.host })
  const card = (await engine.refresh()).active[0]
  delayNext = true
  const slow = engine.clearHistory()
  await entered
  const brake = engine.manualBrake(card.key, card.sessionId, card.stateStartedAt)
  await new Promise((resolve) => setTimeout(resolve, 60))
  release()
  await Promise.all([slow, brake])
  assert.equal(maxConcurrent, 1)
  await worker.deactivate()
  const restarted = await mountWorker(workerModule, { host: f.host })
  await restarted.request('guard.brake', { key: card.key })
  assert.equal(f.host.callsOf('terminal.sendText').length, 1)
  await restarted.deactivate()
})

test('a corrupt complete record cannot hide a turn boundary or authorize a brake', async () => {
  const f = makeFixture()
  const file = f.addLog(f.agent.sessionId!)
  appendFileSync(file, '{"type":"event_msg","payload":\n' +
    JSON.stringify({ type: 'event_msg', payload: { type: 'token_count' } }) + '\n')
  const worker = await mountWorker(workerModule, { host: f.host })
  const card = (await worker.request('guard.snapshot')).active[0]
  assert.equal(card.brakeUnavailable, true)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  f.addLog(f.agent.sessionId!)
  await worker.request('guard.refresh')
  assert.equal(f.host.callsOf('terminal.sendText').length, 1)
  await worker.deactivate()
})

test('a middle rewrite with identical sampled regions cannot authorize a stale manual brake', async () => {
  const f = makeFixture({ rounds: 60, tokens: 1000 })
  const file = f.addLog(f.agent.sessionId!, 60)
  const worker = await mountWorker(workerModule, { host: f.host })
  const card = (await worker.request('guard.snapshot')).active[0]
  const lines = readFileSync(file, 'utf8').split('\n')
  const replacement = JSON.stringify({ type: 'event_msg', payload: { type: 'turn_aborted' } })
  const at = lines.findIndex((s, i) => i > lines.length / 2 && s.includes('token_count'))
  lines[at] = replacement.padEnd(lines[at].length)
  writeFileSync(file, lines.join('\n') + '\n')
  const result = await worker.request('guard.brake', { key: card.key, sessionId: card.sessionId,
    stateStartedAt: card.stateStartedAt })
  assert.equal(result.ok, false)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  assert.equal((await worker.request('guard.refresh')).active[0].health, 'interrupted')
  await worker.deactivate()
})

test('the last unmirrored usage record blocks a potential 101st response', async () => {
  const f = nativeFixture('ok', 180, 99)
  const file = f.addLog(f.agent.sessionId!, 99)
  appendFileSync(file, JSON.stringify({ type: 'token_usage_record', payload: {
    response_id: 'last', usage: { output_tokens: 2 }, thread_token_usage: { total_tokens: 15351600 }
  } }) + '\n')
  const worker = await mountWorker(f.module, { host: f.host })
  const card = (await worker.request('guard.snapshot')).active[0]
  assert.equal(card.brakeUnavailable, true)
  assert.equal(f.sends().length, 0)
  await worker.deactivate()
})

test('worker stop while the Chat binding is being resolved cancels the outstanding brake', async () => {
  const f = nativeFixture('ok', 180)
  let engine!: GuardEngine
  let sends = 0
  const worker = await mountWorker({ default: (orca: OrcaWorkerApi) => {
    engine = new GuardEngine(orca, { desktop: {
      openPanel: async () => {}, launch: async () => { throw Error() },
      resolveChat: async (_, threadId) => {
        engine.stop()
        return { threadId, chatId: f.orcaSessionId, worktreeId: 'demo', fence: 1, turnAt: 10 }
      },
      steer: async () => { sends++; return { attempted: true, requestId: f.requestId } }
    } })
  } }, { host: f.host })
  const card = (await engine.refresh()).active[0]
  const result = await engine.manualBrake(card.key, card.sessionId, card.stateStartedAt)
  assert.equal(result.ok, false)
  assert.equal(sends, 0)
  await worker.deactivate()
})

test('a corrupted delivery ledger stops automatic actions before any state overwrite', async () => {
  const f = makeFixture()
  f.host.respond('storage.get', ({ key }: { key: string }) =>
    ({ value: key === 'guard.state.v1' ? { sessions: {}, deliveries: [] } : null }))
  const worker = await mountWorker(workerModule, { host: f.host })
  const snap = await worker.request('guard.refresh')
  assert.ok(snap.lastError)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  assert.equal(f.host.callsOf('storage.set').length, 0)
  await worker.deactivate()
})

test('a resumed agent during the terminal baseline lookup cancels the pending auto-launch', async () => {
  const f = cliFixture(async () => terminalReply('journaled'))
  f.host.respond('terminal.list', () => {
    f.agent.state = 'working'
    return { terminals: [{ id: f.agent.terminalId }], truncated: false }
  })
  const snap = await f.relay()
  assert.equal(f.launches(), 0)
  assert.equal(snap.recent.some((r) => r.outcome === 'relayed'), false)
})

test('a late failure event from an older Chat turn cannot disable a fresh turn', async () => {
  const f = nativeFixture('ok', 180)
  const worker = await mountWorker(f.module, { host: f.host })
  const { key, sessionId, stateStartedAt } = (await worker.request('guard.snapshot')).active[0]
  await worker.emit('agent.status.changed', {
    workspaceId: 'fixture', paneKey: 'chat-one', sessionId: f.agent.sessionId!, state: 'done',
    receivedAt: Date.now(), mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: stateStartedAt - 3000 }
  })
  const result = await worker.request('guard.brake', { key, sessionId, stateStartedAt })
  assert.equal(result.ok, true)
  assert.equal(f.sends().length, 1)
  await worker.deactivate()
})

test('a current interruption hint still prevents delivery when the host list is behind', async () => {
  const f = nativeFixture('ok', 180)
  const worker = await mountWorker(f.module, { host: f.host })
  const { key, sessionId, stateStartedAt } = (await worker.request('guard.snapshot')).active[0]
  await worker.emit('agent.status.changed', {
    workspaceId: 'fixture', paneKey: 'chat-one', sessionId: f.agent.sessionId!, state: 'done',
    receivedAt: Date.now(), mainAgent: { state: 'done', outcome: 'interruption', stateStartedAt: stateStartedAt + 1 }
  })
  const result = await worker.request('guard.brake', { key, sessionId, stateStartedAt })
  assert.equal(result.ok, false)
  assert.equal(f.sends().length, 0)
  await worker.deactivate()
})

for (const outcome of ['unconfirmed', 'superseded'] as const) {
  test('a non-success terminal outcome cannot authorize auto-relay: ' + outcome, async () => {
    const f = makeFixture()
    const worker = await mountWorker(workerModule, { host: f.host })
    await worker.request('guard.snapshot')
    f.writeDoc()
    f.agent.state = 'done'
    await worker.emit('agent.status.changed', {
      workspaceId: 'fixture', paneKey: 'pane-one', terminalId: 'fixture-t1', sessionId: f.agent.sessionId!,
      state: 'done', receivedAt: Date.now(), mainAgent: { state: 'done', outcome, stateStartedAt: f.agent.stateStartedAt }
    })
    assert.equal(f.host.callsOf('agent.launch').length, 0)
    await worker.deactivate()
  })
}

async function historicalCli(rounds = 76, tokens = 36_000) {
  const f = makeFixture({ session: null, rounds, tokens, warningTokensK: 180 })
  f.agent.terminalId = cliTerminal
  const file = f.addLog(cliThread, rounds)
  const write = (n: number) => {
    f.addLog(cliThread, n)
    writeFileSync(file, readFileSync(file, 'utf8').replace('"cwd":', '"source":"cli","cwd":'))
  }
  write(rounds)
  let instance = cliInstance
  f.host.respond('terminal.focus', { focused: true })
  const mount = () => mountWorker({ default: orca => startWorker(orca, {
    launch: async ({ workspaceId, prompt }) => {
      const { terminalId } = await orca.host.call('agent.launch', { workspaceId, agent: 'codex', prompt })
      return { terminalId, terminalCreated: true, promptDelivered: true }
    },
    terminalInstance: async id => id === cliTerminal ? instance : null,
    openPanel: async () => {}
  }), deactivate }, { host: f.host })
  const worker = await mount()
  const card = (await worker.request('guard.snapshot')).active[0]
  const prepare = () => worker.request('guard.prepareCli', { key: card.key, stateStartedAt: card.stateStartedAt })
  const bind = (ticket: string, thread = cliThread) => worker.request('guard.bindCli', { ticket, thread })
  const event = (id = cliThread, at = f.agent.stateStartedAt) => worker.emit('agent.status.changed', {
    workspaceId: 'fixture', workspaceListId: 'fixture', paneKey: 'pane', terminalId: cliTerminal,
    sessionId: id, state: 'working', receivedAt: Date.now(), mainAgent: { state: 'working', stateStartedAt: at }
  })
  return { ...f, card, bind, prepare, event, worker, mount, file, write, swap() { instance = cliThread },
    sent: () => f.host.callsOf('terminal.sendText').length }
}

test('manual confirmation pins a single historical PTY task, brakes once and relays only its marked handoff', async () => {
  const f = await historicalCli()
  assert.equal(f.card.binding, 'observed')
  assert.ok(f.card.canBind && f.card.brakeUnavailable)
  assert.equal(f.sent(), 0)
  f.agents.unshift({ ...f.agent, terminalId: 'old', state: 'done', stateStartedAt: Date.now() - 600_001 })
  const { ticket } = await f.prepare()
  assert.equal(f.host.callsOf('terminal.focus').length, 1)
  assert.equal(f.sent(), 0)
  const card = (await f.bind(ticket)).active[0]
  assert.equal(card.binding, 'manual')
  assert.equal(card.warned, true)
  assert.equal(f.sent(), 1)
  assert.ok(!JSON.stringify(card).includes(cliInstance))
  await f.worker.deactivate()
  const w = await f.mount()
  assert.equal((await w.request('guard.snapshot')).active[0].binding, 'manual')
  f.agent.state = 'done'
  f.agent.stateStartedAt = Date.now()
  appendFileSync(f.file, logEvent('task_complete', f.agent.stateStartedAt))
  f.writeDoc(continueDoc(f.host, 'demo', cliTerminal))
  await w.request('guard.refresh')
  await w.request('guard.refresh')
  assert.equal(f.sent(), 1)
  assert.equal(f.host.callsOf('agent.launch').length, 1)
  await w.deactivate()
})

for (const mode of ['bad-id', 'sibling', 'reused', 'changed', 'peer', 'waiting-peer', 'header', 'partial', 'truncated']) {
  test('historical CLI refuses mismatched proof: ' + mode, async () => {
    const f = await historicalCli()
    const { ticket } = await f.prepare()
    if (mode === 'sibling') f.agents.push({ ...f.agent, terminalId: null, sessionId: cliThread, state: 'done' })
    if (mode === 'reused') f.swap()
    if (mode === 'changed') f.agent.stateStartedAt++
    if (mode === 'peer' || mode === 'waiting-peer') f.agents.push({ ...f.agent, terminalId: 'other',
      state: mode === 'peer' ? 'working' : 'waiting' })
    if (mode === 'header') writeFileSync(f.file, readFileSync(f.file, 'utf8').replace('"cli"', '"vscode"'))
    if (mode === 'partial') appendFileSync(f.file, '{"type":')
    if (mode === 'truncated') f.host.respond('workspace.list', {
      workspaces: [{ id: 'fixture', kind: 'worktree', project: 'demo', name: 'demo',
        path: f.path, branch: 'main', hostId: 'local' }], truncated: true
    })
    let rejected = false
    try { await f.bind(ticket, mode === 'bad-id' ? cliInstance : cliThread) } catch { rejected = true }
    assert.ok(rejected)
    assert.equal(f.sent(), 0)
    await f.worker.deactivate()
  })
}

function appendModel(file: string, model: string, effort?: string, timestamp = Date.now()) {
  appendFileSync(file, JSON.stringify({ timestamp, type: 'turn_context', payload: { model, effort } }) + '\n')
}

for (const effort of [undefined, 'minimal', 'max'] as const) {
  test('terminal relay never passes a stale or unsupported effort after a model change: ' + effort, async () => {
    let launch: string[] = []
    const f = cliFixture(async args => {
      launch = args
      return directTerminalReply('handed-to-terminal')
    })
    const file = f.addLog(cliThread)
    appendModel(file, 'lab/old', 'high')
    appendModel(file, 'lab/current', effort)
    const snapshot = await f.relay()
    assert.equal(snapshot.recent[0].outcome, 'relayed')
    assert.equal(f.launches(), 1)
    assert.equal(launch[launch.indexOf('--model') + 1], 'lab/current')
    assert.equal(launch.includes('--effort'), effort === 'max')
    const label = 'lab/current / ' + (effort === 'max' ? 'max' : '模型默认')
    assert.ok(launch.at(-1)?.includes(label))
    assert.ok(snapshot.logs.some(row => row.message.includes(label)))
    const brake = (f.host.callsOf('terminal.sendText')[0] as { text: string }).text
    assert.ok(brake.includes('HANDOFF.md') && !brake.includes('/compact'))
  })
}

test('new Chat uses the strict alias from the request, without changing defaults or storing the prompt', async () => {
  const f = chatRelayFixture()
  const w = await f.mount()
  await w.request('guard.snapshot')
  await w.request('guard.setSetting', { key: 'strictModelAliases', value: 'lab/locked' })
  const res = await w.request('guard.launchTask', { workspaceId: 'fixture', taskPrompt: 'synthetic custom goal',
    model: 'lab/LOCKED', effort: 'low', preset: 'verify' })
  assert.ok(res.ok && res.message.includes('请求 lab/LOCKED / xhigh'))
  assert.equal(res.snapshot.settings.defaultModel, 'gpt-6.3-astra')
  const args = f.calls.find(c => c[1] === 'launch')!
  assert.equal(args[args.indexOf('--effort') + 1], 'xhigh')
  assert.ok(args.at(-1)?.includes('可直接推进') && !args.at(-1)?.includes('等待用户确认或修订'))
  f.addChild()
  const child = (await w.request('guard.refresh')).active.find(c => c.sessionId === successorThread)!
  assert.equal(child.runtime?.expectedModel, 'lab/LOCKED')
  assert.equal(child.runtime?.expectedEffort, 'xhigh')
  assert.equal(child.runtime?.model, undefined)
  assert.ok(!JSON.stringify(f.host.data().storage).includes('synthetic custom goal'))
  await w.deactivate()
})

test('invalid task overrides fail before launch and a lost general receipt cannot create expectations', async () => {
  const f = chatRelayFixture('lost')
  const w = await f.mount()
  await w.request('guard.snapshot')
  const request = { workspaceId: 'fixture', taskPrompt: 'synthetic goal' }
  for (const bad of [{ model: '../../bad' }, { model: 'a'.repeat(65) }, { model: '--prompt' },
    { model: '' }, { effort: 'invalid' }, { preset: 'unsupported' }, { planFirst: 'false' },
    { planFirst: true, continuous: true }]) {
    let rejected = false
    try { await w.request('guard.launchTask', { ...request, ...bad } as typeof request) } catch { rejected = true }
    assert.ok(rejected)
  }
  assert.equal(f.calls.filter(a => a[1] === 'launch').length, 0)
  const failed = await w.request('guard.launchTask', { ...request, model: 'lab/plain', effort: 'auto' })
  assert.equal(failed.ok, false)
  assert.ok(failed.message.includes('勿重复启动') && failed.message.includes('lab/plain / 模型默认'))
  await w.request('guard.refresh')
  const launches = f.calls.filter(c => c[1] === 'launch')
  assert.equal(launches.length, 1)
  assert.ok(!launches[0].includes('--effort'))
  assert.deepEqual((f.host.data().storage['guard.state.v1'] as { expectations: object }).expectations, {})
  await w.deactivate()
})

test('Chat relay pins the verified model and effort across restart instead of the configured defaults', async () => {
  const f = chatRelayFixture()
  const file = f.addLog(cliThread, 52)
  appendModel(file, 'lab/worker', 'low')
  const snap = await f.relay()
  const launch = f.calls.find(args => args[1] === 'launch')!
  assert.equal(launch[launch.indexOf('--model') + 1], 'lab/worker')
  assert.equal(launch[launch.indexOf('--effort') + 1], 'low')
  assert.ok(f.prompt().includes('lab/worker') && f.prompt().includes('可直接推进'))
  assert.ok(snap.logs.some(e => e.message.includes('lab/worker / low')))
  f.addChild()
  const worker = await f.mount()
  const runtime = (await worker.request('guard.snapshot')).active[0].runtime
  assert.equal(runtime?.expectedModel, 'lab/worker')
  assert.equal(runtime?.expectedEffort, 'low')
  assert.equal(runtime?.model, undefined)
  await worker.deactivate()
})

test('general quick launch omits effort and never treats a requested model as observed', async () => {
  const f = await launchFixture({ model: 'lab/alpha', effort: 'auto' })
  const runtime = (await f.worker.request('guard.refresh')).active[0].runtime
  assert.equal(runtime?.expectedModel, 'lab/alpha')
  assert.equal(runtime?.expectedEffort, undefined)
  assert.equal(runtime?.model, undefined)
  assert.ok(f.prompt.includes('模型默认'))
  await f.worker.deactivate()
})

test('a read-only audit never waits for a file or relays even on a fresh HANDOFF after a restart', async () => {
  const f = await launchFixture({ preset: 'audit' })
  assert.ok(f.prompt.includes('只读审计') && f.prompt.includes('禁止写入'))
  appendModel(f.file, 'gpt-6.3-astra', 'xhigh', f.at + 1)
  const card = (await f.worker.request('guard.refresh')).active[0]
  assert.ok(!card.directTicket && !card.canAuthorize && !card.canReviewLock)
  await f.worker.deactivate()
  const worker = await f.mount()
  await worker.request('guard.snapshot')
  const brake = await worker.request('guard.brake', { key: 'term:' + cliTerminal })
  assert.ok(brake.ok)
  const calls = f.host.callsOf('terminal.sendText') as { text: string }[]
  assert.ok(calls[0].text.includes('仅在对话中') && !calls[0].text.includes('写入根目录'))
  f.agent.state = 'done'
  appendFileSync(f.file, logEvent('task_complete', Date.now()))
  f.writeDoc('# demo 1/1 CONTINUE')
  const done = await worker.request('guard.refresh')
  assert.equal(done.active.length, 0)
  assert.equal(done.recent.length, 0)
  assert.ok(!done.logs.some(l => l.message.includes('等待写出')))
  await worker.deactivate()
})

test('exact aliases force xhigh without overriding general defaults', () => {
  const raw = { strictModelAliases: 'Alt, sample/gpt， bad*', defaultEffort: 'medium' }
  assert.equal(normalizeSettings(raw).defaultEffort, 'xhigh')
  assert.equal(normalizeSettings({ ...raw, defaultModel: 'alt' }).defaultEffort, 'xhigh')
  assert.equal(normalizeSettings({ ...raw, defaultModel: 'alt-2' }).defaultEffort, 'medium')
})

test('provider-independent manual CLI proof permits a general brake above 100 rounds only once', async () => {
  const f = await historicalCli(103)
  writeFileSync(f.file, readFileSync(f.file, 'utf8').replace('"cwd":', '"model_provider":"other","cwd":'))
  appendModel(f.file, 'local/small', 'low')
  const { ticket } = await f.prepare()
  const card = (await f.bind(ticket)).active[0]
  assert.equal(card.binding, 'manual')
  assert.equal(card.runtime?.rule, 'general')
  assert.equal(card.runtime?.model, 'local/small')
  assert.equal(card.runtime?.effort, 'low')
  assert.equal(card.roundStatus, 'general')
  assert.ok(card.warned)
  await f.worker.request('guard.refresh')
  assert.equal(f.sent(), 1)
  await f.worker.deactivate()
})

test('general short work can relay with proof, has no minimum reminders and never occupies strict history', async () => {
  const f = makeFixture({ rounds: 2, userTurns: 1 })
  const file = f.addLog(cliThread, 2)
  appendModel(file, 'general', 'medium')
  const w = await mountWorker(workerModule, { host: f.host })
  const card = (await w.request('guard.snapshot')).active[0]
  assert.ok(card.warned)
  assert.equal(card.roundStatus, 'general')
  assert.ok((card.runtime?.elapsedMs ?? 0) >= 4000)
  f.agent.state = 'done'
  f.writeDoc()
  appendFileSync(file, logEvent('task_complete', Date.now()))
  const done = await w.request('guard.refresh')
  assert.equal(done.recent[0].outcome, 'relayed')
  assert.equal(done.metrics?.total, 0)
  assert.equal(done.finished.length, 0)
  assert.ok(!JSON.stringify(f.host.callsOf('notifications.show')).includes('用户仅'))
  assert.equal(f.host.callsOf('agent.launch').length, 1)
  await w.deactivate()
})

test('a strict switch and drift stay visible and notify once per issue across restart', async () => {
  const f = makeFixture({ rounds: 18, tokens: 20_000 })
  const file = f.addLog(cliThread, 18)
  appendModel(file, 'gpt-6.3', 'high')
  const w = await mountWorker(workerModule, { host: f.host })
  const first = (await w.request('guard.snapshot')).active[0]
  assert.equal(first.runtime?.redline, true)
  assert.equal(f.host.callsOf('notifications.show').length, 1)
  const changed = await w.request('guard.setSetting', { key: 'language', value: 'en' })
  assert.equal(changed.settings.language, 'en')
  assert.equal(f.host.callsOf('notifications.show').length, 1)
  appendModel(file, 'general', 'xhigh')
  const switched = await w.request('guard.refresh')
  assert.ok(JSON.stringify(f.host.callsOf('notifications.show')).includes('Model switched'))
  assert.equal(switched.active[0].runtime?.rule, 'strict')
  assert.equal(switched.summary.alertCount, 1)
  assert.equal(f.host.callsOf('notifications.show').length, 2)
  appendModel(file, 'gpt-6.3', 'xhigh')
  await w.deactivate()
  const again = await mountWorker(workerModule, { host: f.host })
  const snap = await again.request('guard.refresh')
  assert.ok(snap.active[0].runtime?.switched)
  assert.equal(f.host.callsOf('notifications.show').length, 2)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  await again.deactivate()
})

test('confirmed CLI launch expectation is distinct from model evidence, even after setting changes', async () => {
  const f = await launchFixture()
  const first = (await f.worker.request('guard.refresh')).active[0]
  assert.equal(first.runtime?.model, undefined)
  assert.equal(first.runtime?.expectedModel, 'gpt-6.3-astra')
  await f.worker.request('guard.setSetting', { key: 'defaultModel', value: 'other' })
  appendModel(f.file, 'other', 'medium')
  const result = await f.worker.request('guard.refresh')
  assert.equal(result.active[0].runtime?.modelMismatch, true)
  assert.equal(result.active[0].runtime?.rule, 'strict')
  assert.equal(result.active[0].runtime?.effortMismatch, true)
  assert.equal(f.host.callsOf('notifications.show').length, 1)
  await f.worker.deactivate()
})

for (const validInstance of [true, false]) {
  test('a CLI with a host ID still needs matching launch proof to inherit expectations: ' + validInstance, async () => {
    const f = await launchFixture()
    f.agent.sessionId = cliThread
    if (!validInstance) f.changeAfter(1)
    writeFileSync(f.file, f.body(cliThread, f.prompt).replace('"cwd":', '"model_provider":"other","cwd":'))
    appendModel(f.file, 'local/other', 'medium')
    const c = (await f.worker.request('guard.refresh')).active[0]
    assert.equal(c.binding, 'host')
    assert.equal(c.runtime?.expectedModel, validInstance ? 'gpt-6.3-astra' : undefined)
    assert.equal(c.runtime?.redline, validInstance)
    assert.equal(f.host.callsOf('terminal.sendText').length, 0)
    await f.worker.deactivate()
  })
}

test('a different provider does not weaken Chat binding or erase launch expectation after restart', async () => {
  const f = chatRelayFixture()
  await f.relay()
  const { file, child } = f.addChild()
  writeFileSync(file, readFileSync(file, 'utf8').replace('"cwd":', '"model_provider":"other","cwd":'))
  appendModel(file, 'general', 'medium')
  f.setLink(successorChat)
  const w = await f.mount()
  const waiting = (await w.request('guard.snapshot')).active[0]
  assert.equal(waiting.runtime?.expectedModel, undefined)
  assert.ok(waiting.brakeUnavailable)
  f.setLink(successorThread)
  const bound = (await w.request('guard.refresh')).active[0]
  assert.equal(bound.binding, 'launch')
  assert.equal(bound.runtime?.expectedModel, 'gpt-6.3-astra')
  assert.equal(bound.runtime?.redline, true)
  assert.equal(bound.runtime?.modelMismatch, true)
  assert.equal(f.calls.filter(c => c[1] === 'send').length, 0)
  await w.deactivate()
  child.state = 'done'
  appendFileSync(file, logEvent('task_complete', Date.now()))
  const again = await f.mount()
  const snap = await again.request('guard.refresh')
  assert.equal(snap.metrics?.failures.modelMismatch, 1)
  assert.equal(snap.finished[0].runtime?.modelMismatch, true)
  await again.deactivate()
})

test('active alias changes reclassify a shortfall and remove archived general follow-ups', async () => {
  const f = makeFixture({ rounds: 10, userTurns: 1, tokens: 2000 })
  const file = f.addLog(cliThread, 10)
  appendModel(file, 'local/alias', 'xhigh')
  const w = await mountWorker(workerModule, { host: f.host })
  const snap = await w.request('guard.snapshot')
  assert.equal(snap.active[0].runtime?.rule, 'general')
  assert.equal(snap.summary.warningCount, 0)
  assert.equal(f.host.callsOf('notifications.show').length, 0)
  await w.request('guard.setSetting', { key: 'strictModelAliases', value: 'LOCAL/alias' })
  f.agent.state = 'done'
  appendFileSync(file, logEvent('task_complete', Date.now()))
  const closed = await w.request('guard.refresh')
  assert.equal(closed.metrics?.total, 1)
  assert.ok(closed.finished[0].followUp)
  f.agents.length = 0
  assert.equal((await w.request('guard.refresh')).finished[0].detached, true)
  const general = await w.request('guard.setSetting', { key: 'strictModelAliases', value: '' })
  assert.equal(general.metrics?.total, 0)
  assert.equal(general.finished.length, 0)
  await w.deactivate()
})

test('general follow-up invalidates a stale handoff without arming the strict one-time defense', async () => {
  const f = await defenseFixture()
  appendModel(f.file, 'general', 'high', f.agent.stateStartedAt + 500)
  f.progress(87, 226000)
  const live = (await f.scan()).active[0]
  assert.equal(live.runtime?.rule, 'general')
  assert.equal(live.defense, undefined)
  assert.equal(f.messages().length, 1)
  f.writeDoc()
  f.agent.state = 'done'
  await f.scan()
  assert.equal(f.host.callsOf('agent.launch').length, 0)
  await f.worker.deactivate()
})

test('an unmirrored raw threshold can brake general work after compaction, but never at 250K', async () => {
  for (const n of [179999, 180000, 250000]) {
    const f = makeFixture({ rounds: 18, tokens: 2000 })
    const file = f.addLog(cliThread, 18)
    appendModel(file, 'general', 'medium')
    appendFileSync(file, logEvent('context_compacted', Date.now()) +
      JSON.stringify({ type: 'token_usage_record', payload: { response_id: 'pending',
        usage: { output_tokens: 2, total_tokens: n } } }) + '\n')
    const w = await mountWorker(workerModule, { host: f.host })
    const card = (await w.request('guard.snapshot')).active[0]
    assert.equal(card.contextTokens, n)
    assert.equal(card.warned, n === 180000)
    assert.equal(f.host.callsOf('terminal.sendText').length, n === 180000 ? 1 : 0)
    assert.equal(card.brakeUnavailable, n >= 180000)
    assert.ok(card.health !== 'interrupted')
    await w.deactivate()
  }
})

test('strict model changes after brake require review instead of launching a continuation', async () => {
  const f = makeFixture({ rounds: 20 })
  const file = f.addLog(cliThread, 20)
  appendModel(file, 'gpt-6.3-astra', 'xhigh')
  const w = await mountWorker(workerModule, { host: f.host })
  assert.ok((await w.request('guard.snapshot')).active[0].warned)
  appendModel(file, 'general')
  f.writeDoc()
  f.agent.state = 'done'
  appendFileSync(file, logEvent('task_complete', Date.now()))
  const snap = await w.request('guard.refresh')
  assert.equal(snap.recent[0].outcome, 'manual_stop')
  assert.equal(snap.finished[0].runtime?.redline, true)
  assert.equal(f.host.callsOf('agent.launch').length, 0)
  assert.equal(f.host.callsOf('terminal.sendText').length, 1)
  await w.deactivate()
})

test('a late event for an older run cannot prevent manual verification of the current CLI', async () => {
  const f = await historicalCli(33)
  await f.event(cliInstance, f.agent.stateStartedAt - 1)
  assert.equal((await f.worker.request('guard.refresh')).active[0].canBind, true)
  const { ticket } = await f.prepare()
  assert.equal((await f.bind(ticket)).active[0].binding, 'manual')
  assert.equal(f.sent(), 0)
  await f.worker.deactivate()
})

test('current status event can bind but cannot carry across another task or a PTY swap', async () => {
  const f = await historicalCli(33)
  await f.event(cliThread, f.agent.stateStartedAt - 1)
  assert.ok((await f.worker.request('guard.refresh')).active[0].brakeUnavailable)
  await f.event()
  const live = (await f.worker.request('guard.refresh')).active[0]
  assert.equal(live.binding, 'event')
  assert.equal(live.brakeUnavailable, false)
  f.swap()
  f.write(78)
  assert.ok((await f.worker.request('guard.refresh')).active[0].brakeUnavailable)
  f.agent.stateStartedAt += 90_000
  assert.equal((await f.worker.request('guard.refresh')).active[0].binding, 'previous')
  assert.equal(f.sent(), 0)
  await f.worker.deactivate()
})

test('80%, threshold and final alerts escalate once each, survive restart and never send input', async () => {
  const f = await historicalCli(50, 155_000)
  assert.equal(f.card.rounds, 50)
  assert.equal(f.host.callsOf('notifications.show').length, 1)
  await f.worker.request('guard.refresh')
  await f.worker.deactivate()
  const w = await f.mount()
  assert.equal((await w.request('guard.snapshot')).summary.maxUsagePct, 86)
  f.write(83)
  const snap = await w.request('guard.refresh')
  assert.equal(snap.summary.alertCount, 1)
  assert.equal(f.host.callsOf('notifications.show').length, 2)
  f.write(85)
  await w.request('guard.refresh')
  await w.request('guard.refresh')
  assert.equal(f.host.callsOf('notifications.show').length, 3)
  assert.equal(f.sent(), 0)
  await w.deactivate()
})

test('an inactive workspace does not consume a delivery or send to a sibling', async () => {
  const f = makeFixture()
  f.host.respond('workspace.readContext', { branch: 'main', displayName: 'other', terminals: [{ id: 'other' }] })
  const w = await mountWorker(workerModule, { host: f.host })
  const card = (await w.request('guard.snapshot')).active[0]
  assert.ok(card.brakeUnavailable && card.brakeReason?.includes('定位'))
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  f.host.respond('workspace.readContext', { branch: 'main', displayName: 'demo', terminals: [{ id: f.agent.terminalId }] })
  assert.equal((await w.request('guard.refresh')).active[0].warned, true)
  assert.equal(f.host.callsOf('terminal.sendText').length, 1)
  await w.deactivate()
})

test('a failed workspace listing preserves old data without leaving the CLI actionable', async () => {
  const f = await historicalCli(33)
  assert.ok(f.card.canBind)
  f.host.respond('workspace.list', () => { throw Error('unavailable') })
  const old = await f.worker.request('guard.refresh')
  assert.ok(old.lastError && old.active[0].detached && old.active[0].brakeUnavailable)
  assert.equal(old.active[0].canBind, false)
  assert.equal(old.active[0].rounds, 33)
  assert.equal(f.sent(), 0)
  await f.worker.deactivate()
})

test('partial agent scan keeps the previous card read-only and preflight never treats truncation as absence', async () => {
  const f = makeFixture({ rounds: 33, tokens: 12_000 })
  const w = await mountWorker(workerModule, { host: f.host })
  const card = (await w.request('guard.snapshot')).active[0]
  f.host.respond('agents.list', () => { throw Error('host unavailable') })
  const partial = await w.request('guard.refresh')
  assert.ok(partial.lastError && partial.active[0].brakeUnavailable)
  assert.equal(partial.active[0].binding, 'previous')
  assert.equal(partial.active[0].rounds, 33)
  let reads = 0
  f.host.respond('agents.list', () => ({ agents: f.agents }))
  f.host.respond('workspace.list', () => ({
    workspaces: [{ id: 'fixture', kind: 'worktree', project: 'demo', name: 'demo',
      path: f.path, branch: 'main', hostId: 'local' }], truncated: ++reads >= 2
  }))
  assert.equal((await w.request('guard.brake', { key: card.key })).ok, false)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  await w.deactivate()
})

test('idle eligibility distinguishes a pending brake, a vanished pane, a partial list and a settled handoff', async () => {
  const f = makeFixture()
  let engine!: GuardEngine
  const worker = await mountWorker({ default: orca => {
    engine = new GuardEngine(orca, { desktop: {
      openPanel: async () => {}, launch: async () => { throw Error('unexpected launch') }
    } })
  } }, { host: f.host })
  assert.equal((await engine.refresh()).active[0].warned, true)
  f.agent.state = 'done'
  await engine.refresh()
  assert.equal(engine.canPollSlowly(), false)
  f.agents.pop()
  assert.equal((await engine.refresh()).active.length, 0)
  assert.equal(engine.canPollSlowly(), false)
  f.agents.push(f.agent)
  f.writeDoc(continueDoc(f.host, 'demo', 'fixture-t1').replace('1/1 CONTINUE', '1/1 DONE'))
  assert.equal((await engine.refresh()).recent[0]?.outcome, 'done')
  assert.equal(engine.canPollSlowly(), true)
  f.host.respond('workspace.list', { workspaces: [], truncated: true })
  assert.ok((await engine.refresh()).lastError)
  assert.equal(engine.canPollSlowly(), false)
  f.host.respond('workspace.list', { workspaces: [], truncated: false })
  await engine.refresh()
  assert.equal(engine.canPollSlowly(), true)
  assert.equal(f.host.callsOf('terminal.sendText').length, 1)
  await worker.deactivate()
})

test('a recent interruption in finished follow-ups keeps the normal cadence only while fresh', async () => {
  const f = makeFixture({ rounds: 8, tokens: 12_000, interrupted: true })
  f.agent.state = 'done'
  let engine!: GuardEngine, now = Date.now()
  const worker = await mountWorker({ default: orca => {
    engine = new GuardEngine(orca, { now: () => now })
  } }, { host: f.host })
  assert.equal((await engine.refresh()).finished[0].health, 'interrupted')
  assert.equal(engine.canPollSlowly(), false)
  now += 11 * 60_000
  await engine.refresh()
  assert.equal(engine.canPollSlowly(), true)
  await worker.deactivate()
})

test('partial scans and a missing pane do not consume a pending handoff', async () => {
  const f = makeFixture()
  const w = await mountWorker(workerModule, { host: f.host })
  assert.equal((await w.request('guard.snapshot')).active[0].warned, true)
  f.agent.state = 'done'
  await w.request('guard.refresh')
  f.agents.pop()
  await w.request('guard.refresh')
  f.agents.push(f.agent)
  f.writeDoc()
  let partial = true
  // The 1.4.328 host schema strips unknown fields from agents.list.
  f.host.respond('workspace.list', () => ({
    workspaces: [{ id: 'fixture', kind: 'worktree', project: 'demo', name: 'demo',
      path: f.path, branch: 'main', hostId: 'local' }], truncated: partial
  }))
  const waiting = await w.request('guard.refresh')
  assert.ok(waiting.lastError)
  assert.equal(waiting.recent.length, 0)
  assert.equal(f.host.callsOf('agent.launch').length, 0)
  partial = false
  await w.request('guard.refresh')
  await w.request('guard.refresh')
  assert.equal(f.host.callsOf('agent.launch').length, 1)
  await w.deactivate()
})

for (const surface of ['cli', 'chat']) {
  test('live ' + surface + ' navigation rejects stale and duplicate identities without delivery', async () => {
    const f = makeFixture({ rounds: 20, tokens: 10_000 })
    if (surface === 'chat') f.agent.terminalId = null
    f.host.respond('workspace.open', { opened: true })
    f.host.respond('terminal.focus', { focused: true })
    let sends = 0
    const worker = await mountWorker({ default: orca => startWorker(orca, {
      openPanel: async () => {},
      launch: async () => { sends++; throw Error() },
      steer: async () => { sends++; return { attempted: false } }
    }), deactivate }, { host: f.host })
    const card = (await worker.request('guard.snapshot')).active[0]
    const ref = windowRef(card)
    const locate = (args = ref) => worker.request('guard.locate', args)
    f.addLog(cliThread, 90) // A full scan would now see a threshold crossing.
    assert.equal((await locate()).focused, surface === 'cli')
    for (const changed of [{ workspaceId: 'other' }, { lastEventAt: 1 }, { sessionId: null }, { rolloutId: null }])
      assert.equal((await locate({ ...ref, ...changed })).focused, false)
    f.agent.stateStartedAt++
    assert.equal((await locate()).focused, false)
    f.agent.stateStartedAt--
    f.agents.push({ ...f.agent, terminalId: 'another-pane' })
    assert.equal((await locate()).focused, false)
    f.agents.pop()
    const ws = { id: 'fixture', kind: 'worktree', project: 'demo', name: 'demo', path: f.path,
      branch: 'main', hostId: 'local' }
    f.host.respond('workspace.list', { workspaces: [ws, { ...ws, id: 'other' }], truncated: false })
    assert.equal((await locate()).focused, false)
    f.host.respond('workspace.list', { workspaces: [ws], truncated: true })
    assert.equal((await locate()).focused, false)
    assert.equal(f.host.callsOf('terminal.focus').length, surface === 'cli' ? 1 : 0)
    assert.equal(f.host.callsOf('workspace.open').length, surface === 'chat' ? 1 : 0)
    assert.equal(sends, 0)
    assert.equal(f.host.callsOf('terminal.sendText').length, 0)
    assert.equal(f.host.callsOf('agent.launch').length, 0)
    await worker.deactivate()
  })

  test('old shortfall follows the original thread across restart, tab removal, completion: ' + surface, async () => {
    const f = makeFixture({ rounds: 18, userTurns: 1, tokens: 12_000, ageMs: 7_200_000 })
    if (surface === 'chat') f.agent.terminalId = null
    f.agent.state = 'done'
    f.host.respond('workspace.open', { opened: true })
    f.host.respond('terminal.focus', { focused: true })
    const mount = () => mountWorker({ default: orca => startWorker(orca, {
      openPanel: async () => {}, launch: async () => { throw Error() }
    }), deactivate }, { host: f.host })
    const w = await mount()
    const card = (await w.request('guard.snapshot')).finished[0]
    assert.equal(card.followUp, true)
    const ref = windowRef(card)
    assert.equal((await w.request('guard.locate', ref)).focused, surface === 'cli')
    assert.equal(f.host.callsOf('terminal.focus').length, surface === 'cli' ? 1 : 0)
    assert.equal(f.host.callsOf('workspace.open').length, surface === 'chat' ? 1 : 0)
    await w.deactivate()
    f.agents.pop()
    const next = await mount()
    const old = (await next.request('guard.snapshot')).finished[0]
    assert.equal(old.detached, true)
    assert.equal((await next.request('guard.locate', { ...ref, key: old.key })).focused, false)
    f.addLog(cliThread, 20, 2)
    assert.equal((await next.request('guard.refresh')).finished.length, 0)
    assert.equal(f.host.callsOf('terminal.sendText').length, 0)
    assert.equal(f.host.callsOf('agent.launch').length, 0)
    await next.deactivate()
  })
}

test('a shortfall cannot return from the archive after reaching the hard limit', async () => {
  const f = makeFixture({ rounds: 12, tokens: 12_000, userTurns: 1 })
  f.agent.state = 'done'
  const w = await mountWorker(workerModule, { host: f.host })
  assert.equal((await w.request('guard.snapshot')).finished[0].followUp, true)
  f.addLog(cliThread, 100, 1)
  const hard = (await w.request('guard.refresh')).finished[0]
  assert.equal(hard.rounds, 100)
  assert.ok(!hard.followUp)
  const saved = f.host.data().storage['guard.state.v1'] as { followUps: object }
  assert.equal(Object.keys(saved.followUps).length, 0)
  await w.deactivate()
})

test('clearing a shortfall is durable, stale-safe and does not ignore the next task', async () => {
  const f = makeFixture({ rounds: 8, tokens: 12_000, interrupted: true })
  f.agent.state = 'done'
  const w = await mountWorker(workerModule, { host: f.host })
  const c = (await w.request('guard.snapshot')).finished[0]
  const ref = windowRef(c)
  assert.equal((await w.request('guard.dismissFollowUp', { ...ref, lastEventAt: 1 })).finished.length, 1)
  assert.equal((await w.request('guard.dismissFollowUp', ref)).finished.length, 0)
  assert.ok(JSON.stringify(f.host.callsOf('statusBar.update').slice(-1)).includes('活跃 0 · 已结束 0'))
  let partial = true
  f.host.respond('workspace.list', () => ({
    workspaces: [{ id: 'fixture', kind: 'worktree', project: 'demo', name: 'demo',
      path: f.path, branch: 'main', hostId: 'local' }], truncated: partial
  }))
  const waiting = await w.request('guard.refresh')
  assert.ok(waiting.lastError)
  assert.equal(waiting.finished.length, 0)
  partial = false
  await w.deactivate()
  const again = await mountWorker(workerModule, { host: f.host })
  assert.equal((await again.request('guard.snapshot')).finished.length, 0)
  f.agent.state = 'working'
  assert.equal((await again.request('guard.refresh')).active[0].ignored, false)
  await again.deactivate()
})

// Exercise the production matching, scanner, native Chat resolver, CLI argument
// builder and receipt parser. Only the host, local index and subprocess are fakes.
async function detachedFixture(mode = 'ok') {
  const f = makeFixture({ fresh: true, tokens: mode === 'pressure' ? 144000 : 12000, ageMs: 70 * 86_400_000 })
  const at = f.agent.stateStartedAt
  f.agents.length = 0
  const file = f.addLog(cliThread, mode === 'rounds' ? 60 : 5, 1)
  const base = readFileSync(file, 'utf8').replace('"turn_id":"0"', '"turn_id":"' + cliInstance + '"')
  writeFileSync(file, base.replace('"cwd":', '"source":"vscode","originator":"orca_desktop","cwd":'))
  appendModel(file, 'gpt-6.3-astra', 'xhigh', at)
  appendFileSync(file, logEvent('task_complete', at, { turn_id: cliInstance }))
  const link: ClosedLink = { chatId: successorChat, threadId: cliThread, turnAt: at, worktreeId: 'local-id',
    fence: 4, turnState: 'settled', closed: { epoch: successorChat, sequence: 20, task: cliInstance,
      suffix: file.replace(/\\/g, '/').split('/sessions/')[1], model: 'gpt-6.3-astra' } }
  const calls: string[][] = []
  let changed = false
  const run: CliRunner = async args => {
    if (args[0] === 'worktree') return { worktree: { id: 'local-id', hostId: 'local', path: f.path } }
    if (args[1] === 'list') return { agents: [], truncated: mode === 'partial' }
    if (args[1] === 'show') {
      changed = true
      if (mode === 'copy') writeFileSync(file.replace('rollout-test-', 'rollout-copy-'), readFileSync(file, 'utf8'))
      if (mode === 'grew') appendFileSync(file, logEvent('task_started', at + 100, { turn_id: 'next' }))
      if (mode === 'waiting') f.agents.push({ ...f.agent, agent: 'other', state: 'waiting' })
      return { kind: 'chat', orcaSessionId: mode === 'wrong-id' ? cliInstance : successorChat,
        places: mode === 'restored' ? [{ paneKey: 'unexpected' }] : [] }
    }
    calls.push(args)
    if (mode === 'lost') throw Error('private task body')
    return { status: 'accepted', receipt: { requestId: cliInstance, orcaSessionId: successorChat,
      delivery: mode === 'queued' ? 'admitted_queued' : 'admitted_submitted',
      chat: { sessionId: mode === 'redirect' ? cliInstance : successorChat,
        fence: mode === 'fence' ? 5 : 4, epoch: mode === 'epoch' ? cliInstance : successorChat } } }
  }
  const mount = () => mountWorker({ default: orca => startWorker(orca, desktopActions(orca, run, () => [], id => {
    if (mode === 'held' || id !== 'local-id') return null
    if (mode === 'ambiguous') return [link, { ...link, chatId: cliInstance }]
    return [{ ...link, closed: { ...link.closed, sequence: changed && mode === 'race' ? 21 : link.closed.sequence } }]
  })), deactivate }, { host: f.host })
  const worker = await mount()
  const snap = await worker.request('guard.snapshot')
  const query = { workspaceId: 'fixture', stamp: snap.workspaces[0].dispatchStamp! }
  const review = () => worker.request('guard.dispatchHistory', query)
  const request = { ...query, prompt: 'demo verify the parser fix', route: 'history', manual: false }
  return { ...f, file, link, at, calls, worker, mount, review, request }
}

for (const mode of ['ok', 'lost', 'queued', 'redirect', 'fence', 'epoch']) {
  test('closed Chat uses one original thread submission, persists even on uncertainty · ' + mode, async () => {
    const f = await detachedFixture(mode)
    const { choices } = await f.review()
    assert.equal(choices.length, 1)
    const [history] = choices
    assert.equal(history.closed, true)
    assert.equal(history.threadId, cliThread)
    assert.ok(!JSON.stringify(choices).includes(f.home))
    assert.deepEqual(f.calls, [])
    for (const bad of [{ ticket: history.ticket.slice(7) }, { chatId: cliThread }, { threadId: cliInstance }])
      assert.equal((await f.worker.request('guard.dispatch', { ...f.request, history: { ...history, ...bad } })).status, 'blocked')
    const request = { ...f.request, history }
    const results = await Promise.all([1, 2].map(() => f.worker.request('guard.dispatch', request)))
    assert.deepEqual(results.map(r => r.status).sort(), ['blocked', mode === 'ok' ? 'sent' : 'unknown'])
    assert.deepEqual(f.calls, [['agent', 'send', 'orca_session_id:' + successorChat, request.prompt]])
    assert.equal(f.host.callsOf('agent.resume').length + f.host.callsOf('terminal.sendText').length, 0)
    assert.ok(!JSON.stringify([results, f.host.data().storage]).includes(request.prompt))
    await f.worker.request('guard.clearHistory')
    await f.worker.deactivate()
    const again = await f.mount()
    const stamp = (await again.request('guard.snapshot')).workspaces[0].dispatchStamp!
    assert.deepEqual((await again.request('guard.dispatchHistory', { workspaceId: 'fixture', stamp })).choices, [])
    assert.equal((await again.request('guard.dispatch', { ...request, stamp })).status, 'blocked')
    assert.equal(f.calls.length, 1)
    await again.deactivate()
  })
}

for (const mode of ['rounds', 'pressure', 'held', 'partial', 'ambiguous', 'missing', 'cut', 'filtered', 'aborted',
  'model', 'task', 'stale', 'duplicate', 'cli', 'tools', 'effort', 'unfinished', 'compacted', 'busy', 'permission']) {
  test('closed Chat requires complete, safe and exclusive history · ' + mode, async () => {
    const f = await detachedFixture(mode)
    const { at, file, link } = f
    const body = readFileSync(file, 'utf8')
    if (mode === 'cut') appendFileSync(file, '{"payload":')
    if (mode === 'missing') writeFileSync(file, body.replace('function_call_output', 'missing'))
    if (mode === 'cli') writeFileSync(file, body.replace('"vscode"', '"cli"'))
    if (mode === 'duplicate') writeFileSync(file.replace('rollout-test-', 'rollout-copy-'), body)
    if (mode === 'aborted') appendFileSync(file, logEvent('turn_aborted', at))
    if (mode === 'filtered') appendFileSync(file, logEvent('task_complete', at, { turn_id: cliInstance,
      error: { message: 'credential filter' } }) + logEvent('task_started', at, { turn_id: cliInstance }) +
      logEvent('task_complete', at, { turn_id: cliInstance }))
    if (mode === 'model') link.closed.model = 'gpt-6.3-other'
    if (mode === 'effort') appendModel(file, link.closed.model, 'high', at)
    if (mode === 'task') link.closed.task = successorChat
    if (mode === 'stale') link.turnAt += 31000
    if (mode === 'busy') f.agents.push({ ...f.agent, agent: 'other', state: 'blocked' })
    if (mode === 'permission') f.host.respond('workspace.list', () => ({ truncated: false, workspaces: [
      { id: 'fixture', kind: 'worktree', project: 'demo', name: 'demo', branch: 'main', path: f.path, hostId: 'local',
        status: { state: 'permission', unread: false, terminalCount: 0, lastActivityAt: null } }
    ] }))
    if (mode === 'compacted') appendFileSync(file, logEvent('context_compacted', at))
    if (mode === 'unfinished') appendFileSync(file, logEvent('task_started', at, { turn_id: 'x' }))
    if (mode === 'tools') {
      const pair = body.split('\n').filter(l => l.includes('function_call')).slice(0, 2).join('\n') + '\n'
      writeFileSync(file, body.replace(/(?=\{[^\n]*"task_complete")/, () => pair.repeat(70)))
    }
    const result = await f.review()
    assert.deepEqual(result.choices, [])
    assert.ok(result.message)
    assert.deepEqual(f.calls, [])
    await f.worker.deactivate()
  })
}

for (const mode of ['race', 'wrong-id', 'restored', 'grew', 'copy', 'waiting', 'replaced', 'slash']) {
  test('closed Chat final recheck never falls back · ' + mode, async () => {
    const f = await detachedFixture(mode)
    const [history] = (await f.review()).choices
    assert.ok(history)
    if (mode === 'replaced') f.link.closed.sequence++
    if (mode === 'slash') Object.assign(f.request, { prompt: '/clear', manual: true })
    assert.equal((await f.worker.request('guard.dispatch', { ...f.request, history })).status, 'blocked')
    assert.deepEqual(f.calls, [])
    await f.worker.deactivate()
  })
}

async function dispatchFixture(mode = 'ok', rounds = 6, ageMs = 5_000) {
  const f = makeFixture({ fresh: true, rounds, ageMs, tokens: mode === 'high' ? 144_000 : 12_000 })
  f.agent.terminalId = mode === 'terminal' ? 'fixture-t1' : null
  f.agent.state = mode === 'busy' ? 'working' : mode === 'waiting' ? 'waiting' : 'done'
  const at = f.agent.stateStartedAt
  const file = f.addLog(cliThread, rounds)
  appendModel(file, 'gpt-6.3-astra', mode === 'effort' ? 'high' : 'xhigh', at)
  if (mode !== 'unfinished') appendFileSync(file, logEvent('task_complete', at, { turn_id: '1' }))
  const otherPath = makeTempDir('crg-other-')
  const spaces = [{ id: 'fixture', kind: 'worktree', project: 'demo', name: 'demo',
    path: f.path, branch: 'main', hostId: 'local' },
    { id: 'other', kind: 'worktree', project: 'sample-web', name: 'sample-web',
      path: otherPath, branch: 'main', hostId: 'local' }]
  f.host.respond('workspace.list', () => ({ workspaces: spaces, truncated: false }))
  f.host.respond('agents.list', ({ workspaceId }: { workspaceId: string }) => ({ agents: workspaceId === 'fixture' ? f.agents : [] }))
  f.host.respond('terminal.list', () => {
    if (mode === 'late-change') spaces[0].branch = 'different'
    return { terminals: [], truncated: false }
  })
  const place = { kind: 'chat', agent: 'codex', state: 'done', hostId: 'local', paneKey: 'one',
    worktreeId: 'fixture', orcaSessionId: successorChat }
  const calls: string[][] = []
  let reads = 0
  const run: CliRunner = async args => {
    if (args[1] === 'list') return { agents: mode === 'closed' ? [] : mode === 'two-panes'
      ? [place, { ...place, paneKey: 'two' }] : [place], truncated: mode === 'partial' }
    if (args[1] === 'show') {
      if (mode === 'resumed') f.agent.state = 'working'
      if (mode === 'new-log') appendFileSync(file, logEvent('task_started', at + 1, { turn_id: 'next' }))
      return { kind: 'chat', orcaSessionId: successorChat, places: mode === 'vanished' ? [] : [place] }
    }
    calls.push(args)
    if (mode === 'lost') throw Error('synthetic prompt must stay private')
    if (args[1] === 'launch') return chatReceipt()
    return { status: 'accepted', receipt: { requestId: cliInstance,
      orcaSessionId: successorChat, delivery: mode === 'queue' ? 'admitted_queued' : 'admitted_submitted' } }
  }
  const mount = () => mountWorker({ default: orca => startWorker(orca, desktopActions(orca, run, (_, done) =>
    done ? [{ chatId: successorChat, threadId: cliThread, worktreeId: 'fixture', fence: 1,
      turnState: mode === 'open' ? 'open' : 'settled',
      turnAt: mode === 'stale-turn' ? at - 31_000 : mode === 'moved' && ++reads > 1 ? at + 1 : at }] : [])), deactivate }, { host: f.host })
  const worker = await mount()
  const snap = await worker.request('guard.snapshot')
  const request = { prompt: 'demo · synthetic prompt must stay private', manual: false, workspaceId: 'fixture',
    stamp: snap.workspaces[0].dispatchStamp!, route: snap.finished[0]?.dispatchTicket ?? 'new' }
  const review = () => worker.request('guard.dispatchHistory', { workspaceId: 'fixture', stamp: request.stamp })
  return { ...f, worker, snap, request, calls, spaces, mount, file, review, place }
}

for (const mode of ['ok', 'lost', 'queue']) test('history follows an older, unlisted settled Chat once · ' + mode, async () => {
  const f = await dispatchFixture(mode, 24, 5 * 86_400_000)
  assert.equal(f.snap.finished.length, 0)
  assert.equal(f.request.route, 'new')
  const { choices } = await f.review()
  assert.equal(choices.length, 1)
  const { chatId, threadId, ticket, rounds, model } = choices[0]
  assert.deepEqual([chatId, threadId, rounds, model], [successorChat, cliThread, 24, 'gpt-6.3-astra'])
  const request = { ...f.request, route: 'history', history: { chatId, threadId, ticket } }
  for (const invalid of [{ route: 'new' }, { history: undefined }, { planFirst: false },
    { history: { ...request.history, ticket: ticket + '0' } }, { history: { chatId: threadId, threadId: chatId, ticket } },
    { history: { ...request.history, chatId: cliInstance } }, { prompt: 'sample-web' }]) {
    assert.equal((await f.worker.request('guard.dispatch', { ...request, ...invalid })).status, 'blocked')
  }
  assert.deepEqual(f.calls, [])
  const answers = await Promise.all([1, 2].map(() => f.worker.request('guard.dispatch', request)))
  assert.deepEqual(answers.map(a => a.status).sort(), ['blocked', mode === 'ok' ? 'sent' : 'unknown'])
  assert.deepEqual(f.calls, [['agent', 'send', 'orca_session_id:' + successorChat, request.prompt]])
  assert.ok(!JSON.stringify([answers, f.host.data().storage]).includes(request.prompt))
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  f.agents.length = 0
  await f.worker.request('guard.refresh')
  await f.worker.deactivate()
  f.agents.push(f.agent)
  const worker = await f.mount()
  const stamp = (await worker.request('guard.snapshot')).workspaces[0].dispatchStamp!
  assert.deepEqual((await worker.request('guard.dispatchHistory', { workspaceId: 'fixture', stamp })).choices, [])
  assert.equal((await worker.request('guard.dispatch', { ...request, stamp })).status, 'blocked')
  assert.equal(f.calls.length, 1)
  await worker.deactivate()
})

for (const mode of ['high', 'busy', 'waiting', 'terminal', 'unfinished', 'effort', 'open', 'stale-turn',
  'closed', 'partial', 'two-panes', '60', '100', 'sibling', 'other-agent', 'aborted', 'missing', 'filtered', 'prior-filter']) {
  test('history does not offer an unsafe Chat · ' + mode, async () => {
    const f = await dispatchFixture(mode, Number(mode) || 8)
    const at = f.agent.stateStartedAt
    if (mode === 'sibling' || mode === 'other-agent') {
      f.agents.push({ ...f.agent, sessionId: cliInstance, state: 'blocked', agent: mode === 'sibling' ? 'codex' : 'other' })
    }
    if (mode === 'aborted') appendFileSync(f.file, logEvent('turn_aborted', at, { turn_id: '1' }))
    if (mode === 'missing') appendFileSync(f.file, JSON.stringify({ timestamp: at, type: 'response_item',
      payload: { type: 'function_call', name: 'exec_command', call_id: 'no-result' } }) + '\n' +
      logEvent('task_complete', at, { turn_id: '1' }))
    if (mode === 'filtered' || mode === 'prior-filter') {
      const message = JSON.stringify({ status: 400, error: { code: 'invalid_request_error',
        message: '疑似真实密钥/私钥/凭据，已拦截未转发，请新开会话' } })
      appendFileSync(f.file, logEvent('task_complete', at, { turn_id: '1', error: { message } }))
      if (mode === 'prior-filter') appendFileSync(f.file, logEvent('task_started', at, { turn_id: 'next' }) +
        logEvent('task_complete', at, { turn_id: 'next' }))
    }
    const history = await f.review()
    assert.deepEqual(history.choices, [])
    assert.ok(history.message)
    assert.deepEqual(f.calls, [])
    await f.worker.deactivate()
  })
}

for (const mode of ['resumed', 'new-log', 'moved', 'vanished', 'foreign-path', 'concurrent', 'swapped', 'new-worker']) {
  test('history rechecks reviewed IDs, workspace and task at send time · ' + mode, async () => {
    const f = await dispatchFixture(mode, 20)
    const [history] = (await f.review()).choices
    assert.ok(history)
    if (mode === 'foreign-path') f.spaces[0].path = f.spaces[1].path
    if (mode === 'concurrent') f.agents.push({ ...f.agent, sessionId: cliInstance, agent: 'other', state: 'working' })
    if (mode === 'swapped') f.place.orcaSessionId = cliInstance
    let worker = f.worker
    let stamp = f.request.stamp
    if (mode === 'new-worker') {
      await worker.deactivate()
      worker = await f.mount()
      stamp = (await worker.request('guard.snapshot')).workspaces[0].dispatchStamp!
    }
    assert.equal((await worker.request('guard.dispatch', { ...f.request, stamp, route: 'history', history })).status, 'blocked')
    assert.deepEqual(f.calls, [])
    await worker.deactivate()
  })
}

for (const planFirst of [false, true]) test('dispatch new session honors only the selected startup policy · ' + planFirst, async () => {
  const f = await dispatchFixture()
  const prompt = planFirst ? 'demo 先做方案' : 'demo 无需停下请求二次确认，请直接实施、验证并交付'
  const newRequest = { ...f.request, prompt, route: 'new', ...(planFirst ? { planFirst } : {}) }
  assert.equal((await f.worker.request('guard.dispatch', { ...f.request, planFirst: true })).status, 'blocked')
  assert.equal((await f.worker.request('guard.dispatch', newRequest)).status, 'sent')
  assert.equal(f.calls.length, 1)
  const launch = f.calls[0].at(-1)!
  assert.ok(launch.includes(prompt) && launch.includes('固定 xhigh') && launch.includes('刹车优先'))
  assert.equal(launch.includes('等待用户确认或修订'), planFirst)
  assert.equal(launch.includes('确认前不改文件'), planFirst)
  assert.equal(launch.includes('可直接推进'), !planFirst)
  assert.ok(!JSON.stringify(f.host.data().storage).includes(prompt))
  await f.worker.deactivate()
})

for (const mode of ['ok', 'lost', 'queue']) test('dispatch follows a verified short Chat exactly once · ' + mode, async () => {
  const f = await dispatchFixture(mode)
  assert.equal(f.snap.settings.enabled, false)
  assert.equal(f.snap.settings.autoRelay, false)
  assert.ok(f.snap.finished[0]?.dispatchTicket)
  assert.equal(f.calls.length, 0)
  const answer = await f.worker.request('guard.dispatch', f.request)
  assert.equal(answer.status, mode === 'ok' ? 'sent' : 'unknown')
  assert.ok(!answer.snapshot.finished[0]?.dispatchTicket)
  assert.deepEqual((await f.worker.request('guard.dispatchHistory', { workspaceId: 'fixture',
    stamp: answer.snapshot.workspaces[0].dispatchStamp! })).choices, [])
  assert.deepEqual(f.calls, [['agent', 'send', 'orca_session_id:' + successorChat, f.request.prompt]])
  assert.equal(JSON.stringify([answer, f.host.data().storage]).includes('synthetic prompt must stay private'), false)
  assert.equal((await f.worker.request('guard.dispatch', f.request)).status, 'blocked')
  await f.worker.deactivate()
  const next = await f.mount()
  const after = await next.request('guard.snapshot')
  assert.ok(!after.finished[0]?.dispatchTicket)
  assert.equal((await next.request('guard.dispatch', { ...f.request, stamp: after.workspaces[0].dispatchStamp! })).status, 'blocked')
  assert.equal(f.calls.length, 1)
  assert.equal(f.host.callsOf('terminal.sendText').length, 0)
  await next.deactivate()
})

for (const mode of ['high', 'busy', 'waiting', 'terminal', 'unfinished']) {
  test('unsafe original is never sent to, explicit new task launches once · ' + mode, async () => {
    const f = await dispatchFixture(mode)
    assert.equal(f.request.route, 'new')
    assert.equal((await f.worker.request('guard.dispatch', { ...f.request, route: 'bogus' })).status, 'blocked')
    const results = await Promise.all([1, 2].map(() => f.worker.request('guard.dispatch', f.request)))
    assert.equal(results.filter(r => r.status === 'sent').length, 1)
    assert.equal(f.calls.length, 1)
    assert.deepEqual(f.calls[0].slice(0, 6), ['agent', 'launch', '--agent', 'codex', '--worktree', 'path:' + f.path])
    assert.ok(f.calls[0].at(-1)?.includes(f.request.prompt))
    assert.equal(f.host.callsOf('terminal.sendText').length, 0)
    await f.worker.deactivate()
  })
}

for (const mode of ['resumed', 'new-log', 'moved', 'open', 'late-change', 'branch', 'restart', 'foreign', 'duplicate']) {
  test('stale dispatch is never redirected or retried · ' + mode, async () => {
    const f = await dispatchFixture(mode)
    let w = f.worker
    if (mode === 'restart') { await w.deactivate(); w = await f.mount() }
    if (mode === 'foreign') f.agent.agent = 'other'
    if (mode === 'duplicate') f.spaces[1].path = f.path
    if (mode === 'branch') f.spaces[0].branch = 'another'
    if (mode === 'late-change') f.request.route = 'new'
    assert.equal((await w.request('guard.dispatch', f.request)).status, 'blocked')
    assert.deepEqual(f.calls, [])
    await w.deactivate()
  })
}

test('worker rejects implicit zero, multiple, wrong and oversized matches, then accepts manual choice', async () => {
  const f = await dispatchFixture()
  for (const prompt of ['no project', 'demo and sample-web', 'sample-web', 'demo ' + 'x'.repeat(2000)])
    assert.equal((await f.worker.request('guard.dispatch', { ...f.request, prompt })).status, 'blocked')
  assert.equal(f.calls.length, 0)
  assert.equal((await f.worker.request('guard.dispatch', { ...f.request, prompt: 'sample-web', manual: true })).status, 'blocked')
  assert.equal((await f.worker.request('guard.dispatch', { ...f.request, prompt: 'demo and sample-web', manual: true })).status, 'sent')
  assert.equal(f.calls.length, 1)
  await f.worker.deactivate()
})

test('explicit new route honors the selected workspace and consumes a lost launch once', async () => {
  const f = await dispatchFixture('lost')
  const request = { ...f.request, manual: true, prompt: 'add tests', workspaceId: 'other',
    route: 'new', stamp: f.snap.workspaces[1].dispatchStamp! }
  const first = await f.worker.request('guard.dispatch', request)
  assert.equal(first.status, 'unknown')
  assert.equal((await f.worker.request('guard.dispatch', request)).status, 'blocked')
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0][5], 'path:' + f.spaces[1].path)
  assert.ok(!JSON.stringify([first, f.host.data().storage]).includes('synthetic prompt must stay private'))
  await f.worker.deactivate()
})

test('a raw follow-up cannot turn a pasted flag into a CLI option', async () => {
  const f = await dispatchFixture()
  const result = await f.worker.request('guard.dispatch', { ...f.request, manual: true, prompt: '--now' })
  assert.equal(result.status, 'sent')
  assert.deepEqual(f.calls[0].slice(3), ['\n--now'])
  await f.worker.deactivate()
})

test('dispatch rejects an external relay and a truncated inventory even with a previous valid review', async () => {
  const f = await dispatchFixture()
  const relay = join(f.path, '.codex-relay')
  mkdirSync(relay)
  writeFileSync(join(relay, 'running'), '')
  assert.equal((await f.worker.request('guard.dispatch', f.request)).status, 'blocked')
  assert.equal((await f.worker.request('guard.dispatch', { ...f.request, route: 'new' })).status, 'blocked')
  writeFileSync(join(relay, 'state.json'), '{"status":"complete"}')
  f.host.respond('workspace.list', { workspaces: f.spaces, truncated: true })
  assert.equal((await f.worker.request('guard.dispatch', f.request)).status, 'blocked')
  assert.deepEqual(f.calls, [])
  await f.worker.deactivate()
})

test('locating a bound active CLI refuses a reused terminal instance', async () => {
  const f = await historicalCli(21, 12_000)
  const { ticket } = await f.prepare()
  const ref = windowRef((await f.bind(ticket)).active[0])
  assert.ok((await f.worker.request('guard.locate', ref)).focused)
  f.swap()
  assert.equal((await f.worker.request('guard.locate', ref)).focused, false)
  assert.equal(f.host.callsOf('terminal.focus').length, 2)
  assert.equal(f.sent(), 0)
  await f.worker.deactivate()
})
