// Orca plugin worker entry for Codex Relay Guard.
// Runs in Orca's isolated Node worker, monitors local Codex rollouts read-only,
// and coordinates brake/relay actions strictly via official Orca Host APIs.
import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import { GuardEngine } from './monitor'
import { desktopActions, type DesktopActions } from './desktop'

let pollTimer: ReturnType<typeof setInterval> | null = null
let disposables: Disposable[] = []
let activeEngine: GuardEngine | null = null

function clearPollTimer(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

function schedulePolling(engine: GuardEngine): void {
  if (activeEngine !== engine) return
  clearPollTimer()
  const intervalMs = Math.max(3, engine.getSettings().pollIntervalSec) * 1000
  pollTimer = setInterval(() => {
    void engine.refresh()
  }, intervalMs)
  const maybeTimer = pollTimer as unknown as { unref?: () => void }
  maybeTimer.unref?.()
}

export default function activate(orca: OrcaWorkerApi): void {
  startWorker(orca, desktopActions(orca))
}

export function startWorker(orca: OrcaWorkerApi, desktop: DesktopActions): void {
  deactivate()
  const engine = new GuardEngine(orca, { desktop })
  activeEngine = engine

  const subs: Disposable[] = [
    orca.panels.handle('guard.snapshot', async () => {
      await engine.ensureLoaded()
      return engine.refresh()
    }),
    orca.panels.handle('guard.refresh', async () => engine.refresh()),
    orca.panels.handle('guard.setSetting', async ({ key, value }) => {
      const snap = await engine.setSetting(key, value)
      if (key === 'pollIntervalSec') schedulePolling(engine)
      return snap
    }),
    orca.panels.handle('guard.brake', async ({ key, sessionId, stateStartedAt }) =>
      engine.manualBrake(key, sessionId, stateStartedAt)),
    orca.panels.handle('guard.prepareCli', ({ key, stateStartedAt }) => engine.prepareCli(key, stateStartedAt)),
    orca.panels.handle('guard.bindCli', ({ ticket, thread }) => engine.bindCli(ticket, thread)),
    orca.panels.handle('guard.locate', (ref) => engine.locate(ref)),
    orca.panels.handle('guard.dismissFollowUp', (ref) => engine.dismissFollowUp(ref)),
    orca.panels.handle('guard.dismissInterrupted', async ({ key, lastEventAt }) =>
      engine.dismissInterrupted(key, lastEventAt)
    ),
    orca.panels.handle('guard.toggleIgnore', async ({ key, ignored }) =>
      engine.toggleIgnore(key, ignored)
    ),
    orca.panels.handle('guard.focusTerminal', async ({ terminalId }) =>
      engine.focusTerminal(terminalId)
    ),
    orca.panels.handle('guard.openHandoff', async ({ workspaceId }) =>
      engine.openHandoff(workspaceId)
    ),
    orca.panels.handle('guard.launchTask', async ({ workspaceId, taskPrompt }) =>
      engine.launchTask(workspaceId, taskPrompt)
    ),
    orca.panels.handle('guard.clearHistory', async () => engine.clearHistory()),

    orca.commands.register('codex-relay-guard.openPanel', async () => {
      await desktop.openPanel()
      return '已打开 Codex 监控面板'
    }),
    orca.commands.register('codex-relay-guard.refresh', async () => {
      const snap = await engine.refresh()
      return `已刷新：${snap.summary.activeCount} 个活跃 Codex 窗口`
    }),
    orca.commands.register('codex-relay-guard.toggleGuard', async () => {
      await engine.ensureLoaded()
      const next = !engine.getSettings().enabled
      await engine.setSetting('enabled', next)
      return next ? '已恢复 Codex 全局自动守护' : '已暂停 Codex 全局自动守护'
    }),

    orca.events.on('agent.status.changed', async (payload) => {
      engine.recordAgentStatusEvent(payload)
      await engine.refresh()
    }),
    orca.events.on('workspace.changed', async () => {
      await engine.refresh()
    }),
    orca.events.on('workspace.created', async () => {
      await engine.refresh()
    }),
    orca.events.on('workspace.removed', async () => {
      await engine.refresh()
    }),
    orca.settings.onDidChange(async ({ key }) => {
      await engine.reloadSettings()
      if (key === 'pollIntervalSec') schedulePolling(engine)
      await engine.refresh()
    })
  ]

  disposables = subs

  void engine
    .refresh()
    .then(() => {
      if (activeEngine === engine) {
        schedulePolling(engine)
      }
    })
    .catch((err) => {
      orca.log(`initial refresh failed: ${err instanceof Error ? err.message : String(err)}`)
    })
}

export function deactivate(): void {
  activeEngine?.stop()
  clearPollTimer()
  for (const d of disposables) {
    try {
      d.dispose()
    } catch {
      // ignore
    }
  }
  disposables = []
  activeEngine = null
}
