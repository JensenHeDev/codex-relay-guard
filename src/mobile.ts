// Only the registered folder is a sink. No workspace edits or agent input.
import { fixedMessage, translator } from './messages'
import type { Language } from './protocol'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { normalizePath } from './rollout'
import type { GuardSnapshot, MonitoredSession } from './protocol'
import { clock, mobilePages } from './mobile-view'

export { mobileContent } from './mobile-view'

const files = {
  status: { name: 'Status.md', header: '# Codex Relay Guard\n\n<!-- codex-relay-guard:mobile-v1 -->\n' },
  alerts: { name: 'Alerts.md', header: '# 关注提醒\n\n<!-- codex-relay-guard:alerts-v1 -->\n' },
  relays: { name: 'Relays.md', header: '# 接力记录\n\n<!-- codex-relay-guard:relays-v1 -->\n' }
}
type View = keyof typeof files
const GAP = 10_000
const HEARTBEAT = 60_000
const RETRY = 30_000
const MAX_BYTES = 1_000_000

async function publish(folder: string, view: View, content: string, enabled: boolean, language: Language) {
  const dir = await lstat(folder)
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw Error()
  const { name, header } = files[view]
  const translated = fixedMessage('en', header)
  const file = join(folder, name)
  try {
    const st = await lstat(file)
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_BYTES) throw Error()
    const prior = await readFile(file, 'utf8')
    if (!prior.startsWith(header) && !prior.startsWith(translated)) throw Error()
  } catch (err) {
    if ((err as { code?: string }).code !== 'ENOENT') throw err
    if (!enabled) return
  }
  const data = (language === 'en' ? translated : header) + '\n' + content
  if (new TextEncoder().encode(data).length > MAX_BYTES) throw Error()
  const temp = join(folder, '.' + randomUUID() + '.tmp')
  await writeFile(temp, data, { flag: 'wx', mode: 0o600 })
  try { await rename(temp, file) }
  finally { await unlink(temp).catch(() => {}) }
}

interface Published {
  body: string
  at: number
  failed: boolean
  partial: boolean
}

export class MobileReport {
  private readonly last = new Map<View, Published>()
  private readonly recent = new Map<string, MonitoredSession>()
  private enabled?: boolean
  private language: Language = 'zh-CN'

  constructor(readonly folder = join(homedir(), 'Codex Relay Guard')) {}

  private async update(view: View, body: string, now: number, enabled: boolean, partial: boolean) {
    const language = this.language
    const prev = this.last.get(view)
    if (prev && now >= prev.at) {
      const age = now - prev.at
      if (prev.failed && age < RETRY) return false
      if (!prev.failed && partial === prev.partial) {
        if (body === prev.body ? !enabled || age < HEARTBEAT : !partial && age < GAP) return true
      }
    }
    const date = new Date(now)
    const stamp = date.getFullYear() + '/' + (date.getMonth() + 1) + '/' + date.getDate() + ' ' + clock(now)
    try {
      await publish(this.folder, view, translator(language)('桌面更新 ') + stamp + '\n\n' + body, enabled, language)
      this.last.set(view, { body, at: now, failed: false, partial })
      return true
    } catch {
      this.last.set(view, { body: '', at: now, failed: true, partial })
      return false
    }
  }

  async sync(snap: GuardSnapshot, cards: MonitoredSession[], paths: Iterable<string>,
    partial: boolean): Promise<GuardSnapshot['mobile']> {
    const now = snap.updatedAt
    const enabled = snap.settings.mobileReport
    const folder = normalizePath(this.folder)
    if (![...paths].some(p => normalizePath(p) === folder)) {
      this.last.clear()
      this.recent.clear()
      return enabled ? 'missing' : 'off'
    }
    if (snap.settings.language !== this.language) {
      this.language = snap.settings.language
      this.last.clear()
    }
    // Turning the report off must bypass every view's throttle and retry timer.
    if (enabled !== this.enabled) {
      this.last.clear()
      this.recent.clear()
      this.enabled = enabled
    }
    // Retain finished rows briefly even if a tab is closed before the phone reads it.
    if (enabled) for (const c of cards) {
      if (c.agentState === 'done') this.recent.set(c.key, c)
      else this.recent.delete(c.key)
    }
    for (const [key, c] of this.recent) {
      const end = c.health === 'interrupted' ? c.lastEventAt + 600_000 : c.stateStartedAt + 300_000
      if (now >= end) this.recent.delete(key)
    }
    const all = [...cards.filter(c => c.agentState !== 'done'), ...this.recent.values()]
    const pages = enabled ? mobilePages(snap, all, partial) : null
    const send = (view: View) => this.update(view, pages?.[view] ?? translator(this.language)('手机摘要已关闭。\n'),
      now, enabled, enabled && (partial || !!snap.lastError))
    const primary = await send('status')
    // Require the original sink before publishing new data. On disable, still
    // redact all owned shortcuts even if the primary file is missing or foreign.
    if (enabled && !primary) return 'error'
    const shortcuts = await Promise.all([send('alerts'), send('relays')])
    if (!primary || !shortcuts.every(Boolean)) return enabled && primary ? 'partial' : 'error'
    return enabled ? 'ready' : 'off'
  }
}
