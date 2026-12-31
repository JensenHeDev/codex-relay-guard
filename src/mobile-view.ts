// Static Files previews must also be readable as plain text. Only allowlisted
// labels, counts and fixed copy cross this boundary, never messages or links.
import { runtimeIssues, runtimeLabel, runtimeUsage } from './runtime'
import { waterline, windowReview, type GuardSettings, type GuardSnapshot, type MonitoredSession, type RelayRecord } from './protocol'

const state = { working: '运行中', done: '已结束', blocked: '待确认', waiting: '等待输入' }
const health = { normal: '', braked: '已刹车', interrupted: '异常待核对', stalled: '疑似停滞',
  managed: '项目托管', ignored: '已忽略' }
const outcome = { needs_review: '投递待核对，勿重发', chain_limit: '已达接力上限', blocked: '交接受阻',
  relayed: '接力已投递', done: '交接完成', manual_stop: '等待手动接力' }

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

function usage(s: MonitoredSession | RelayRecord, known = true) {
  const users = 'userTurns' in s ? ' · 用户 ' + (known ? number(s.userTurns) : '—') : ''
  return '助手 ' + (known ? number(s.rounds) : '—') + users +
    ' · 峰值 ' + (known && s.contextTokens ? number(s.contextTokens) : '—')
}

function row(s: MonitoredSession, cfg: GuardSettings) {
  const done = s.agentState === 'done'
  const review = windowReview(s)
  const project = label(s.project) || '本机项目'
  const branch = label(s.branch)
  const id = (s.terminalId || s.sessionId || '').match(/.([a-z0-9]{6})$/i)?.[1] ?? '待绑定'
  const tag = (s.terminalId ? 'CLI ' : 'Chat ') + id
  const known = s.roundStatus !== 'unknown' && s.binding !== 'unknown'
  const current = known && !review.unknown
  const { rounds, tokens, intervention, level } = waterline(s, cfg)
  const peak = current ? Math.max(rounds, tokens) : 0
  const pressure = !done && peak >= 100 ? '已到警戒线' : !done && peak >= 80 ? '接近警戒线' : ''
  const quality = s.binding === 'previous' ? '上次进度' : s.binding === 'observed' ? '估算' : ''
  const activity = !done && s.health === 'stalled' && s.showActivityTime && s.lastEventAt > 0
    ? '上次活动 ' + clock(s.lastEventAt) : ''
  const pct = current ? '轮次 ' + rounds + '% · 峰值 ' + (s.contextTokens ? tokens + '%' : '—') : ''
  const info = new Set([health[s.health], ...review.issues])
  if (s.agentState === 'working' && s.brakeUnavailable && !s.warned && s.health === 'normal') info.add('仅监控')
  if (intervention && !review.hard) info.add(level >= 2 ? '需人工收尾，请核对原窗口' : '请提前核对原窗口')
  if (s.chain) info.add((s.chain.issue ? '连续任务暂停' : '连续任务') + ' · 阶段 ' + number(s.chain.step) + '/' + number(s.chain.total) + ' · 接力 ' + number(s.chain.count) + '/' + number(s.chain.max))
  if (s.warned) info.add('已刹车')
  if (s.brakeTurns && s.userTurns - s.brakeTurns < 2 && (s.userRoles ?? 0) < 2) info.add('含刹车输入 ' + number(s.brakeTurns))
  if (s.defense === 'unconfirmed') info.add('终极回执不明')
  if (s.defense === 'sent') info.add('终极刹车已发')
  if (s.defense === 'armed') info.add('刹车后续发')
  if (s.defense === 'alert') info.add('终极保护仅提醒')
  if (s.userRoles !== undefined && s.runtime?.rule !== 'general') info.add('角色 ' + number(s.userRoles) + ' · 编程工具 ' + number(s.programTools ?? 0))
  const urgent = review.hard || s.defense === 'unconfirmed'
  const changes = runtimeIssues(s.runtime)
  const problem = changes.length > 0 || (intervention && level >= 2) || review.urgent || s.health === 'interrupted' || s.health === 'stalled' ||
    s.agentState === 'blocked' || s.incomplete || s.priorAbnormal
  const watch = s.health === 'braked' || (!done && (pressure || s.warned || s.defense))
  const priority = urgent ? 0 : problem ? 1 : watch ? 2 : 3
  const status = state[s.agentState] + (done ? ' ' + clock(s.stateStartedAt) : '')
  function headline() {
    if (urgent) return '勿续发'
    if (s.health === 'interrupted' || s.health === 'stalled') return health[s.health]
    if (s.agentState === 'blocked') return '待确认'
    if (s.runtime?.redline) return '严格规则告警'
    if (review.urgent) return '请核对'
    if (changes.length) return '配置变更'
    if (s.incomplete) return '日志不全'
    if (s.priorAbnormal) return '曾有异常'
    if (done && s.health === 'braked') return '等待交接'
    if (s.warned || s.health === 'braked') return '已刹车'
    return pressure || state[s.agentState]
  }
  const flag = headline()
  if (pressure && !done && !review.hard && pressure !== flag) info.add(pressure)
  const title = '**' + short(project) + '**' + (branch ? ' / ' + short(branch, 12) : '')
  const identity = [tag, status, quality].filter(Boolean).join(' · ')
  const raw = usage(s, known)
  const notes = [...info].filter(Boolean)
  const runtime = s.runtime ? runtimeLabel(s.runtime) : ''
  const detail = lines(title, identity, runtime, s.runtime ? runtimeUsage(s.runtime) : '', raw, [pct, info.has(pressure) ? '' : pressure].filter(Boolean).join(' · '), notes.join(' · '), activity)
  const alert = lines('**' + flag + '** · ' + short(project) + (branch ? ' / ' + short(branch, 10) : ''), identity,
    runtime, raw, notes.filter(n => n !== flag).join(' · '), activity)
  const glance = lines(['**' + short(project, 11) + '**', flag, quality].filter(Boolean).join(' · '),
    tag + '　' + (pct || '待读数'))
  return { detail, glance, alert, priority, peak, done, current, at: s.stateStartedAt }
}

function relayRow(r: RelayRecord) {
  const project = short(label(r.project) || '本机项目')
  const branch = short(label(r.branch))
  const route = r.fallback ? '降级 CLI' : r.surface === 'chat' ? 'Chat' : r.surface === 'terminal' ? 'CLI' : ''
  const result = [route, outcome[r.outcome]].filter(Boolean).join(' · ')
  const time = clock(r.completedAt)
  const chain = r.chainCount ? ' · 链内 ' + number(r.chainCount) + ' 次' : ''
  const attention = r.outcome !== 'relayed' && r.outcome !== 'done'
  return {
    attention, pending: r.outcome === 'needs_review', fallback: r.fallback,
    brief: lines(time + ' · ' + project, result),
    detail: lines('**' + project + '**' + (branch ? ' / ' + branch : ''), time + chain, result, usage(r))
  }
}

// Build all views from the same scan. The dedicated relay view can show the
// whole ten-minute slice, even when an unresolved row left the five-row digest.
export function mobilePages(snap: GuardSnapshot, cards: MonitoredSession[], partial: boolean) {
  const cfg = snap.settings
  const incomplete = partial || !!snap.lastError
  const warning = incomplete ? '**扫描不完整，请核对桌面端**' : ''
  const limits = (cfg.enabled ? '自动守护' : '只读监控') + ' · 警戒线 ' + cfg.warningRounds + ' 轮 / ' + cfg.warningTokensK + 'K'
  const rows = cards.map(c => row(c, cfg))
  const byRisk = (a: typeof rows[number], b: typeof rows[number]) => a.priority - b.priority || b.peak - a.peak
  const live = rows.filter(r => !r.done).sort(byRisk)
  const done = rows.filter(r => r.done).sort((a, b) => b.at - a.at)
  const focus = rows.filter(r => r.priority < 3).sort(byRisk)
  const urgent = focus.filter(r => r.priority === 0)
  const others = focus.filter(r => r.priority !== 0)
  const records = snap.recent.filter(r => r.completedAt >= snap.updatedAt - 600_000 && r.completedAt <= snap.updatedAt)
    .sort((a, b) => b.completedAt - a.completedAt).map(relayRow)
  const review = records.filter(r => r.attention).sort((a, b) => Number(b.pending) - Number(a.pending))
  const pending = review.filter(r => r.pending).length
  const unread = live.filter(r => !r.current).length
  const waiting = unread ? '有 ' + unread + ' 窗待读数，请核对原窗口。' : ''
  const reminder = pending ? '**投递待核对 ' + pending + ' 条，勿重发**' : ''
  const count = (key: MonitoredSession['agentState']) => cards.filter(c => c.agentState === key).length
  const finished = focus.filter(r => r.done).length
  const summary = '关注 ' + focus.length + ' 窗' + (finished ? '（已结束 ' + finished + '）' : '') +
    ' · 接力提醒 ' + review.length + ' 条'
  const scan = '运行 ' + count('working') + ' · 待确认 ' + count('blocked') + ' · 等输入 ' + count('waiting')
  const meterNote = lines('百分比按警戒线计算。', '峰值为上下文 Token 数。', '用户轮可能含自动输入。')
  const refresh = '超过 2 分钟请重开并检查桌面端。'
  const relayNote = lines('已投递只表示任务已送达。', '请核对原窗口，勿重复启动。')
  const quick = live.length >= 4 ? lines('**速览 · 前 ' + Math.min(6, live.length) + ' 窗**',
    ...live.slice(0, 6).map(r => r.glance)) : ''
  const status = page(warning, lines('**' + scan + '**', summary, limits, reminder, waiting),
    '提醒见 `Alerts.md` · 记录见 `Relays.md`', quick,
    '## 当前窗口 · ' + live.length, ...live.map(r => r.detail),
    ...(records.length ? ['## 最近接力', ...records.slice(0, 5).map(r => r.brief)] : []),
    '## 近期结束 · ' + done.length, ...done.map(r => r.detail), meterNote, refresh)
  const alerts = page(warning, lines('**' + summary + '**', limits, reminder, waiting),
    !incomplete && !unread && !focus.length && !review.length ? '暂无需要关注的窗口或接力。' : '',
    ...(urgent.length ? ['## 优先核对', ...urgent.map(r => r.alert)] : []),
    ...(review.length ? ['## 接力提醒', ...review.map(r => r.brief)] : []),
    ...(others.length ? ['## 窗口提醒', ...others.map(r => r.alert)] : []),
    '回到 Files 看 `Status.md` 全览。', refresh)
  const relays = page(warning,
    lines('**近 10 分钟 · ' + records.length + ' 条**', '需留意 ' + review.length + ' 条', reminder),
    !incomplete && !records.length ? '暂无接力记录。' : '', ...records.map(r => r.detail),
    records.length ? relayNote : '', records.some(r => r.fallback) ?
      lines('降级 CLI 时，长按原标签页', '切换到 Terminal 查看。') : '', refresh)
  return { status, alerts, relays }
}

export function mobileContent(snap: GuardSnapshot, cards: MonitoredSession[], partial: boolean) {
  return mobilePages(snap, cards, partial).status
}
