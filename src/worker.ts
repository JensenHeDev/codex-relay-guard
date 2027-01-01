import { translator } from './messages'
// Orca plugin worker entry for Codex Relay Guard.
// Runs in Orca's isolated Node worker, monitors local Codex rollouts read-only,
// and coordinates brake/relay actions strictly via official Orca Host APIs.
import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import { GuardEngine } from './monitor'
import { desktopActions, type DesktopActions } from './desktop'
import { GuardPoller, type Schedule } from './polling'

let disposables: Disposable[] = []
let activeEngine: GuardEngine | null = null
let activePoller: GuardPoller | null = null

export default function activate(orca: OrcaWorkerApi): void {
  startWorker(orca, desktopActions(orca))
}

export function startWorker(orca: OrcaWorkerApi, desktop: DesktopActions, schedule?: Schedule): void {
  deactivate()
  const engine = new GuardEngine(orca, { desktop })
  activeEngine = engine
  const messages = () => translator(engine.getSettings().language)
  const poller = new GuardPoller(async () => {
    await engine.refresh()
    return engine.canPollSlowly()
  }, () => engine.getSettings().pollIntervalSec, () => orca.log(messages()('监控扫描失败，将按正常间隔重试')), schedule)
  activePoller = poller

  function wake() {
    poller.wake()
    return engine
  }
  async function changed() {
    await wake().refresh(true)
  }

  const subs: Disposable[] = [
    orca.panels.handle('guard.snapshot', () => wake().refresh()),
    orca.panels.handle('guard.refresh', () => wake().refresh(true)),
    orca.panels.handle('guard.setSetting', async ({ key, value }) => {
      const snap = await wake().setSetting(key, value)
      if (key === 'pollIntervalSec') poller.wake()
      return snap
    }),
    orca.panels.handle('guard.brake', async ({ key, sessionId, stateStartedAt }) =>
      wake().manualBrake(key, sessionId, stateStartedAt)),
    orca.panels.handle('guard.reviewLock', ({ ref, id }) => wake().reviewLock(ref, id)),
    orca.panels.handle('guard.unlock', ({ ref, id, ticket }) => wake().unlock(ref, id, ticket)),
    orca.panels.handle('guard.authorize', ({ ref, plan }) => wake().authorize(ref, plan)),
    orca.panels.handle('guard.authorizeDirect', ({ ref, ticket, scope, acceptance }) =>
      wake().authorizeDirect(ref, ticket, scope, acceptance)),
    orca.panels.handle('guard.stopChain', ({ id }) => wake().stopChain(id)),
    orca.panels.handle('guard.prepareCli', ({ key, stateStartedAt }) => wake().prepareCli(key, stateStartedAt)),
    orca.panels.handle('guard.bindCli', ({ ticket, thread }) => wake().bindCli(ticket, thread)),
    orca.panels.handle('guard.locate', (ref) => wake().locate(ref)),
    orca.panels.handle('guard.dismissFollowUp', (ref) => wake().dismissFollowUp(ref)),
    orca.panels.handle('guard.acknowledgeReview', ({ id }) => wake().acknowledgeReview(id)),
    orca.panels.handle('guard.dismissInterrupted', async ({ key, lastEventAt, reviewId }) =>
      wake().dismissInterrupted(key, lastEventAt, reviewId)
    ),
    orca.panels.handle('guard.toggleIgnore', async ({ key, ignored }) =>
      wake().toggleIgnore(key, ignored)
    ),
    orca.panels.handle('guard.openHandoff', async ({ workspaceId }) =>
      wake().openHandoff(workspaceId)
    ),
    orca.panels.handle('guard.dispatchHistory', query => wake().dispatchHistory(query)),
    orca.panels.handle('guard.dispatch', request => wake().dispatch(request)),
    orca.panels.handle('guard.launchTask', async ({ workspaceId, taskPrompt, ...options }) =>
      wake().launchTask(workspaceId, taskPrompt, options)
    ),
    orca.panels.handle('guard.clearHistory', async () => wake().clearHistory()),

    orca.commands.register('codex-relay-guard.openPanel', async () => {
      poller.wake()
      await desktop.openPanel()
      return messages()('已打开 Codex 监控面板')
    }),
    orca.commands.register('codex-relay-guard.refresh', async () => {
      const snap = await wake().refresh(true)
      return messages()('已刷新：{0} 个活跃 Codex 窗口', snap.summary.activeCount)
    }),
    orca.commands.register('codex-relay-guard.toggleGuard', async () => {
      await wake().ensureLoaded()
      const next = !engine.getSettings().enabled
      await engine.setSetting('enabled', next)
      return next ? messages()('已恢复 Codex 全局自动守护') : messages()('已暂停 Codex 全局自动守护')
    }),

    orca.events.on('agent.status.changed', async (payload) => {
      engine.recordAgentStatusEvent(payload)
      await changed()
    }),
    orca.events.on('workspace.changed', changed),
    orca.events.on('workspace.created', changed),
    orca.events.on('workspace.removed', changed),
    orca.settings.onDidChange(async () => {
      await engine.reloadSettings()
      await changed()
    })
  ]

  disposables = subs
  void poller.tick()
}

export function deactivate(): void {
  activeEngine?.stop()
  activePoller?.stop()
  activePoller = null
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
