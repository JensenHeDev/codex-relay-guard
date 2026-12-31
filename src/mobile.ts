// A single local Markdown file for the paired phone's Files view.
// Only the dedicated, registered folder is a sink. No workspace edits or agent input.
import { homedir } from 'node:os'
import { join } from 'node:path'
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { normalizePath } from './rollout'
import { windowReview, type GuardSnapshot, type MonitoredSession } from './protocol'

const HEADER = '# Codex Relay Guard\n\n<!-- codex-relay-guard:mobile-v1 -->\n'
const GAP = 10_000
const HEARTBEAT = 60_000
const state = { working: '运行中', done: '已结束', blocked: '待确认', waiting: '等待输入' }
const health = { normal: '', braked: '已刹车', interrupted: '异常待核对', stalled: '疑似停滞',
  managed: '项目托管', ignored: '已忽略' }

// Keep user-controlled labels inert even in a renderer that autolinks Markdown.
function label(s: string) {
  if (/^(?:[a-z]:|[\\/])|:\/\//i.test(s.trim())) return ''
  return Array.from(s.replace(/[^\p{L}\p{N} _-]/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, 32).join('')
}

function number(n: number) {
  return Number.isSafeInteger(n) && n >= 0 ? n.toLocaleString('en-US') : '—'
}

function clock(at: number) {
  const d = new Date(at)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')
}

function row(s: MonitoredSession) {
  const id = (s.terminalId || s.sessionId || '').match(/[a-z0-9]{6}$/i)?.[0] ?? '待绑定'
  const branch = s.branch && label(s.branch)
  const project = label(s.project) || '本机项目'
  const review = windowReview(s)
  const known = s.roundStatus !== 'unknown'
  const info = new Set([health[s.health], ...review.issues])
  if (s.binding === 'observed') info.add('估算')
  if (s.binding === 'previous') info.add('上次进度')
  if (s.agentState === 'working' && s.brakeUnavailable && !s.warned && s.health === 'normal') info.add('仅监控')
  if (s.warned) info.add('已刹车')
  if (s.brakeTurns) info.add('含刹车输入 ' + number(s.brakeTurns))
  if (s.defense === 'unconfirmed') info.add('终极回执不明')
  if (s.defense === 'sent') info.add('终极刹车已发')
  if (s.defense === 'armed') info.add('刹车后续发')
  const alerts = [...info].filter(Boolean).join(' · ')
  const usage = known ? '助手 ' + number(s.rounds) + ' · 用户 ' + number(s.userTurns) +
    ' · 峰值 ' + (s.contextTokens ? number(s.contextTokens) : '—') : '助手 — · 用户 — · 峰值 —'
  const detail = [
    '**' + project + '**' + (branch ? ' / ' + branch : ''),
    (s.terminalId ? 'CLI ' : 'Chat ') + id + ' · ' + state[s.agentState] +
      (s.agentState === 'done' ? ' ' + clock(s.stateStartedAt) : ''),
    usage, alerts
  ].filter(Boolean).join('  \n')
  return { detail, urgent: review.urgent || s.health === 'interrupted' || s.health === 'stalled' }
}

export function mobileContent(snap: GuardSnapshot, cards: MonitoredSession[], partial: boolean) {
  const live = cards.filter(c => c.agentState !== 'done').map(row)
    .sort((a, b) => Number(b.urgent) - Number(a.urgent))
  const done = cards.filter(c => c.agentState === 'done').sort((a, b) => b.stateStartedAt - a.stateStartedAt).map(row)
  const cfg = snap.settings
  const relay = snap.recent.filter(r => r.completedAt >= snap.updatedAt - 600_000)
    .slice(0, 5).map(r => {
      const status = { needs_review: '投递待核对，勿重发', chain_limit: '已达接力上限', blocked: '交接受阻',
        relayed: '接力已投递', done: '交接完成', manual_stop: '等待手动接力' }[r.outcome]
      const route = r.fallback ? ' · 降级 CLI' : r.surface === 'chat' ? ' · Chat' : r.surface === 'terminal' ? ' · CLI' : ''
      return clock(r.completedAt) + ' · ' + (label(r.project) || '本机项目') + route + ' · ' + status
    })
  const body = [
    partial || snap.lastError ? '**扫描不完整，请核对桌面端**' : '',
    (cfg.enabled ? '自动守护' : '只读监控') + ' · ' + cfg.warningRounds + ' 轮 / ' + cfg.warningTokensK + 'K',
    '## 当前窗口 · ' + live.length, ...live.map(r => r.detail),
    ...(relay.length ? ['## 最近接力', ...relay] : []),
    '## 近期结束 · ' + done.length, ...done.map(r => r.detail),
    '上下文按 Token 峰值显示。用户轮可能含自动输入。',
    '数据超过 2 分钟，请重新打开文件并检查桌面端。'
  ].filter(Boolean).join('\n\n')
  return body + '\n'
}

async function publish(folder: string, content: string, enabled: boolean) {
  const dir = await lstat(folder)
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw Error()
  const file = join(folder, 'Status.md')
  try {
    const st = await lstat(file)
    if (!st.isFile() || st.isSymbolicLink() || st.size > 1_000_000 ||
        !(await readFile(file, 'utf8')).startsWith(HEADER)) throw Error()
  } catch (err) {
    if ((err as { code?: string }).code !== 'ENOENT') throw err
    if (!enabled) return
  }
  const temp = join(folder, '.' + randomUUID() + '.tmp')
  await writeFile(temp, content, { flag: 'wx', mode: 0o600 })
  try { await rename(temp, file) }
  finally { await unlink(temp).catch(() => {}) }
}

export class MobileReport {
  private last = ''
  private lastAt = 0
  private retryAt = 0
  private readonly recent = new Map<string, MonitoredSession>()

  constructor(readonly folder = join(homedir(), 'Codex Relay Guard')) {}

  async sync(snap: GuardSnapshot, cards: MonitoredSession[], paths: Iterable<string>,
    partial: boolean): Promise<GuardSnapshot['mobile']> {
    const now = snap.updatedAt
    const enabled = snap.settings.mobileReport
    const folder = normalizePath(this.folder)
    if (![...paths].some(p => normalizePath(p) === folder)) {
      this.last = ''
      this.recent.clear()
      return enabled ? 'missing' : 'off'
    }
    if (!enabled) this.recent.clear()
    if (now < this.retryAt && now >= this.retryAt - 30_000) return 'error'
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
    const body = enabled ? mobileContent(snap, all, partial) : '手机摘要已关闭。\n'
    const age = now - this.lastAt
    const status = enabled ? 'ready' : 'off'
    if (this.last && age >= 0 && (body === this.last ? !enabled || age < HEARTBEAT :
        enabled && age < GAP && !partial && !snap.lastError)) return status
    try {
      const date = new Date(now)
      const stamp = date.getFullYear() + '/' + (date.getMonth() + 1) + '/' + date.getDate() + ' ' + clock(now)
      await publish(this.folder, HEADER + '\n桌面更新 ' + stamp + '\n\n' + body, enabled)
      this.last = body
      this.lastAt = now
      this.retryAt = 0
      return status
    } catch {
      this.retryAt = now + 30_000
      return 'error'
    }
  }
}
