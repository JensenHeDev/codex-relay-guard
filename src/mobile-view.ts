import { translator } from './messages'
import { historyProgress, relayProgress } from './relay-progress'
// Static Files previews must also be readable as plain text. Only allowlisted
// labels, counts and fixed copy cross this boundary, never messages or links.
import { closingLabel } from './closing'
import { runtimeIssues, runtimeLabel, runtimeUsage } from './runtime'
import { waterline, windowReview, type GuardSettings, type GuardSnapshot, type MonitoredSession, type RelayRecord } from './protocol'

function labels(t: ReturnType<typeof translator>) {
  const state = { working: t('运行中'), done: t('已结束'), blocked: t('待确认'), waiting: t('等待输入') }
  const health = { normal: '', braked: t('已刹车'), interrupted: t('异常待核对'), stalled: t('疑似停滞'),
    managed: t('项目托管'), ignored: t('已忽略') }
  const outcome = { needs_review: t('投递待核对，勿重发'), chain_limit: t('已达接力上限'), blocked: t('交接受阻'),
    relayed: t('接力已投递'), done: t('交接完成'), manual_stop: t('等待手动接力') }

  return { state, health, outcome }
}

function label(raw: string | null) {
  if (!raw || /^(?:[a-z]:|[\\/]|[.~]+[\\/])|:\/\/|[\\\r\n]/i.test(raw.trim())) return ''
  return raw.replace(/[^\p{L}\p{N} _-]/gu, ' ').replace(/_{2,}/g, ' ')
    .replace(/^[ _-]+|[ _-]+$/g, '').replace(/\s+/g, ' ')
}

// Preserve a distinguishing suffix on long project and branch names.
function short(text: string, size = 16) {
  const chars = Array.from(text)
  return chars.length <= size ? text : chars.slice(0, size - 5).join('') + '…' + chars.slice(-4).join('')
}

function number(n: number) {
  return Number.isSafeInteger(n) && n >= 0 ? n.toLocaleString('en-US') : '—'
}

export function clock(at: number) {
  const d = new Date(at)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')
}

function lines(...parts: string[]) {
  return parts.filter(Boolean).join('  \n')
}

function page(...parts: string[]) {
  return parts.filter(Boolean).join('\n\n') + '\n'
}

function usage(t: ReturnType<typeof translator>, s: MonitoredSession | RelayRecord, known = true) {
  const users = 'userTurns' in s ? t(' · 用户 ') + (known ? number(s.userTurns) : '—') : ''
  return t('助手 ') + (known ? number(s.rounds) : '—') + users +
    t(' · 峰值 ') + (known && s.contextTokens ? number(s.contextTokens) : '—')
}

function row(s: MonitoredSession, cfg: GuardSettings, now: number) {
  const t = translator(cfg.language)
  const { health, state } = labels(t)
  const done = s.agentState === 'done'
  const review = windowReview(s, cfg.language)
  const project = label(s.project) || t('本机项目')
  const branch = label(s.branch)
  const id = (s.terminalId || s.sessionId || '').match(/.([a-z0-9]{6})$/i)?.[1] ?? t('待绑定')
  const tag = (s.terminalId ? 'CLI ' : 'Chat ') + id
  const known = s.roundStatus !== 'unknown' && s.binding !== 'unknown'
  const current = known && !review.unknown
  const { rounds, tokens, intervention, level } = waterline(s, cfg)
  const peak = current ? Math.max(rounds, tokens) : 0
  const pressure = !done && peak >= 100 ? t('已到警戒线') : !done && peak >= 80 ? t('接近警戒线') : ''
  const quality = s.binding === 'previous' ? t('上次进度') : s.binding === 'observed' ? t('估算') : ''
  const activity = !done && s.health === 'stalled' && s.showActivityTime && s.lastEventAt > 0
    ? t('上次活动 ') + clock(s.lastEventAt) : ''
  const pct = current ? t('轮次 ') + rounds + t('% · 峰值 ') + (s.contextTokens ? tokens + '%' : '—') : ''
  const info = new Set([health[s.health], ...review.issues])
  if (s.agentState === 'working' && s.brakeUnavailable && !s.warned && s.health === 'normal') info.add(t('仅监控'))
  if (intervention && !review.hard) info.add(level >= 2 ? t('需人工收尾，请核对原窗口') : t('请提前核对原窗口'))
  const relay = relayProgress(s, cfg)
  const progress = relay ? [relay.stage, relay.label].filter(Boolean).join(' · ') : ''
  if (progress) info.add(progress)
  if (relay?.attention && !relay.full && !relay.pending && !s.chain?.issue) info.add(t('接近链上限'))
  if (s.closing) info.add(closingLabel(s.closing.phase, s.closing.since, now, cfg.language))
  else if (s.warned) info.add(t('已刹车'))
  if (s.brakeTurns && s.userTurns - s.brakeTurns < 2 && (s.userRoles ?? 0) < 2) info.add(t('含刹车输入 ') + number(s.brakeTurns))
  if (s.defense === 'unconfirmed') info.add(t('终极回执不明'))
  if (s.defense === 'sent') info.add(t('终极刹车已发'))
  if (s.defense === 'armed') info.add(t('刹车后续发'))
  if (s.defense === 'alert') info.add(t('终极保护仅提醒'))
  if (s.userRoles !== undefined && s.runtime?.rule !== 'general') info.add(t('角色 ') + number(s.userRoles) + t(' · 编程工具 ') + number(s.programTools ?? 0))
  const urgent = review.hard || s.defense === 'unconfirmed'
  const changes = runtimeIssues(s.runtime)
  const problem = changes.length > 0 || (intervention && level >= 2) || review.urgent || s.health === 'interrupted' || s.health === 'stalled' ||
    s.agentState === 'blocked' || s.incomplete || s.priorAbnormal
  const watch = relay?.attention || s.health === 'braked' || (!done && (pressure || s.warned || s.defense))
  const priority = urgent ? 0 : problem ? 1 : watch ? 2 : 3
  const stalled = !done && s.health === 'stalled'
  const status = stalled ? health.stalled : state[s.agentState] + (done ? ' ' + clock(s.stateStartedAt) : '')
  if (stalled) info.delete(health.stalled)
  function headline() {
    if (urgent) return t('勿续发')
    if (s.health === 'interrupted' || s.health === 'stalled') return health[s.health]
    if (s.agentState === 'blocked') return t('待确认')
    if (s.runtime?.redline) return t('严格规则告警')
    if (review.urgent) return t('请核对')
    if (changes.length) return t('配置变更')
    if (s.incomplete) return t('日志不全')
    if (s.priorAbnormal) return t('曾有异常')
    if (s.closing) return s.closing.phase === 'background' ? t('后台待核实') :
      ['reply', 'host'].includes(s.closing.phase) ? t('等待宿主') :
      s.closing.phase === 'verifying' ? t('核验交接') : s.closing.phase === 'tools' ? t('等待工具') : t('收尾中')
    if (done && s.health === 'braked') return t('等待交接')
    if (s.warned || s.health === 'braked') return t('已刹车')
    return pressure || state[s.agentState]
  }
  const flag = headline()
  if (pressure && !done && !review.hard && pressure !== flag) info.add(pressure)
  const title = '**' + short(project) + '**' + (branch ? ' / ' + short(branch, 12) : '')
  const identity = [tag, status, quality].filter(Boolean).join(' · ')
  const raw = usage(t, s, known)
  const notes = [...info].filter(Boolean)
  const runtime = s.runtime ? runtimeLabel(s.runtime, cfg.language) : ''
  const detail = lines(title, identity, runtime, s.runtime ? runtimeUsage(s.runtime, cfg.language) : '', raw, [pct, info.has(pressure) ? '' : pressure].filter(Boolean).join(' · '), notes.join(' · '), activity)
  const alert = lines('**' + flag + '** · ' + short(project) + (branch ? ' / ' + short(branch, 10) : ''), identity,
    runtime, raw, notes.filter(n => n !== flag).join(' · '), activity)
  const glance = lines(['**' + short(project, 11) + '**', flag, quality].filter(Boolean).join(' · '),
    tag + '　' + (pct || t('待读数')), progress)
  return { detail, glance, alert, priority, peak, done, current, at: s.stateStartedAt }
}

function relayRow(t: ReturnType<typeof translator>, r: RelayRecord, cfg: GuardSettings) {
  const { outcome } = labels(t)
  const project = short(label(r.project) || t('本机项目'))
  const branch = short(label(r.branch))
  const route = r.fallback ? t('降级 CLI') : r.surface === 'chat' ? 'Chat' : r.surface === 'terminal' ? 'CLI' : ''
  const result = [route, outcome[r.outcome]].filter(Boolean).join(' · ')
  const time = clock(r.completedAt)
  const chain = historyProgress(r, cfg.language)
  const attention = r.outcome !== 'relayed' && r.outcome !== 'done'
  return {
    attention, pending: r.outcome === 'needs_review', fallback: r.fallback,
    brief: lines(time + ' · ' + project, [result, historyProgress(r, cfg.language, true)].filter(Boolean).join(' · ')),
    detail: lines('**' + project + '**' + (branch ? ' / ' + branch : ''), [time, chain].filter(Boolean).join(' · '), result, usage(t, r))
  }
}

// Build all views from the same scan. The dedicated relay view can show the
// whole ten-minute slice, even when an unresolved row left the five-row digest.
export function mobilePages(snap: GuardSnapshot, cards: MonitoredSession[], partial: boolean) {
  const cfg = snap.settings
  const t = translator(cfg.language)
  const incomplete = partial || !!snap.lastError
  const warning = incomplete ? t('**扫描不完整，请核对桌面端**') : ''
  const limits = (cfg.enabled ? t('自动守护') : t('只读监控')) + t(' · 警戒线 ') + cfg.warningRounds + t(' 轮 / ') + cfg.warningTokensK + 'K'
  const rows = cards.map(c => row(c, cfg, snap.updatedAt))
  const byRisk = (a: typeof rows[number], b: typeof rows[number]) => a.priority - b.priority || b.peak - a.peak
  const live = rows.filter(r => !r.done).sort(byRisk)
  const done = rows.filter(r => r.done).sort((a, b) => b.at - a.at)
  const focus = rows.filter(r => r.priority < 3).sort(byRisk)
  const urgent = focus.filter(r => r.priority === 0)
  const others = focus.filter(r => r.priority !== 0)
  const records = snap.recent.filter(r => r.completedAt >= snap.updatedAt - 600_000 && r.completedAt <= snap.updatedAt)
    .sort((a, b) => b.completedAt - a.completedAt).map(r => relayRow(t, r, cfg))
  const review = records.filter(r => r.attention).sort((a, b) => Number(b.pending) - Number(a.pending))
  const pending = review.filter(r => r.pending).length
  const unread = live.filter(r => !r.current).length
  const waiting = unread ? t('有 ') + unread + t(' 窗待读数，请核对原窗口。') : ''
  const reminder = pending ? t('**投递待核对 ') + pending + t(' 条，勿重发**') : ''
  const count = (key: MonitoredSession['agentState']) => cards.filter(c => c.agentState === key).length
  const finished = focus.filter(r => r.done).length
  const summary = t('关注 ') + focus.length + t(' 窗') + (finished ? t('（已结束 ') + finished + (cfg.language === 'en' ? ')' : '）') : '') +
    t(' · 接力提醒 ') + review.length + t(' 条')
  const stalled = cards.filter(c => c.agentState === 'working' && c.health === 'stalled').length
  const scan = t('运行 ') + (count('working') - stalled) + (stalled ? ' · ' + t('疑似停滞') + ' ' + stalled : '') +
    t(' · 待确认 ') + count('blocked') + t(' · 等输入 ') + count('waiting')
  const meterNote = lines(t('百分比按警戒线计算。'), t('峰值为上下文 Token 数。'), t('用户轮可能含自动输入。'))
  const refresh = t('超过 2 分钟请重开并检查桌面端。')
  const relayNote = lines(t('已投递只表示任务已送达。'), t('请核对原窗口，勿重复启动。'))
  const quick = live.length >= 4 ? lines(t('**速览 · 前 ') + Math.min(6, live.length) + t(' 窗**'),
    ...live.slice(0, 6).map(r => r.glance)) : ''
  const status = page(warning, lines('**' + scan + '**', summary, limits, reminder, waiting),
    t('提醒见 `Alerts.md` · 记录见 `Relays.md`'), quick,
    t('## 当前窗口 · ') + live.length, ...live.map(r => r.detail),
    ...(records.length ? [t('## 最近接力'), ...records.slice(0, 5).map(r => r.brief)] : []),
    t('## 近期结束 · ') + done.length, ...done.map(r => r.detail), meterNote, refresh)
  const alerts = page(warning, lines('**' + summary + '**', limits, reminder, waiting),
    !incomplete && !unread && !focus.length && !review.length ? t('暂无需要关注的窗口或接力。') : '',
    ...(urgent.length ? [t('## 优先核对'), ...urgent.map(r => r.alert)] : []),
    ...(review.length ? [t('## 接力提醒'), ...review.map(r => r.brief)] : []),
    ...(others.length ? [t('## 窗口提醒'), ...others.map(r => r.alert)] : []),
    t('回到 Files 看 `Status.md` 全览。'), refresh)
  const relays = page(warning,
    lines(t('**近 10 分钟 · ') + records.length + t(' 条**'), t('需留意 ') + review.length + t(' 条'), reminder),
    !incomplete && !records.length ? t('暂无接力记录。') : '', ...records.map(r => r.detail),
    records.length ? relayNote : '', records.some(r => r.fallback) ?
      lines(t('降级 CLI 时，长按原标签页'), t('切换到 Terminal 查看。')) : '', refresh)
  return { status, alerts, relays }
}

export function mobileContent(snap: GuardSnapshot, cards: MonitoredSession[], partial: boolean) {
  return mobilePages(snap, cards, partial).status
}
