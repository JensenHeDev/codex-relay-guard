import { atom, Badge, Box, Button, Card, Input, plugin, read, RelativeTime, Row, Select, set, Text, Textarea } from 'orca'
import { dispatchAdvice, historyChoice, matchesDestination, matchWorkspaces, MAX_PROMPT, validPrompt,
  type DispatchRequest, type HistoryResult } from './dispatch'
import { translator } from './messages'
import { targetLabel, taskTarget } from './launch'
import type { GuardSnapshot, MonitoredSession } from './protocol'

// Unkeyed atoms keep the draft and confirmation out of persisted panel state.
export const dispatchOpen = atom(false)
export const dispatchPending = atom(false)
const draft = atom('')
const selection = atom<DispatchRequest | null>(null)
const uncertain = atom(false)
const planFirst = atom(false)
const historyMode = atom(false)
const checking = atom(false)
const historyList = atom<HistoryResult | null>(null)
const historyId = atom('')

function resetHistory(enabled: boolean) {
  set(historyMode, enabled)
  set(historyList, null)
  set(historyId, '')
}

async function loadHistory(request: DispatchRequest) {
  if (read(checking) || read(dispatchPending)) return
  set(checking, true)
  resetHistory(true)
  try {
    const { workspaceId, stamp } = request
    const result = await plugin.request('guard.dispatchHistory', { workspaceId, stamp })
    if (read(selection) === request) set(historyList, result)
  } catch {
    if (read(selection) === request) set(historyList, { choices: [], message: '' })
  } finally {
    set(checking, false)
  }
}

export function startupMode(snapshot: GuardSnapshot, review: boolean, disabled: boolean, change: (review: boolean) => void) {
  const t = translator(snapshot.settings.language)
  return <>
    <Select label={t('启动方式')} disabled={disabled} value={review ? 'plan' : 'direct'}
      options={[{ value: 'direct', label: t('直接执行') }, { value: 'plan', label: t('先对齐方案') }]}
      onChange={mode => change(mode === 'plan')} />
    <Text size="xs" muted>{review ? t('先只读了解并汇报方案，等你确认后继续。')
      : t('按提示词直接完成任务，仅在需要你决定或授权时暂停。')}</Text>
  </>
}

function choose(snapshot: GuardSnapshot, prompt: string, manualId?: string) {
  set(draft, prompt)
  if (!prompt.trim()) set(planFirst, false)
  set(uncertain, false)
  const matches = matchWorkspaces(prompt, snapshot.workspaces)
  const ws = manualId ? snapshot.workspaces.find(w => w.id === manualId) : matches.length === 1 ? matches[0] : null
  const previous = read(selection)
  // Replacing text emits an intermediate empty value. Only an explicit
  // reset or route change may switch a history draft back to a new launch.
  const history = read(historyMode)
  if (!history || !ws || previous?.workspaceId !== ws.id || previous.stamp !== ws.dispatchStamp)
    resetHistory(history)
  set(selection, ws?.dispatchStamp ? {
    prompt, workspaceId: ws.id, manual: !!manualId, stamp: ws.dispatchStamp,
    route: history ? 'history' : dispatchAdvice(snapshot, ws.id).suggested
  } : null)
}

// Annotate equal labels and allow long path segments to wrap in narrow panels.
const wrap = (text: string) => text.replace(/([\\/._-]|[^\s]{16})/gu, '$1\u200b')

export function dispatchPanel(snapshot: GuardSnapshot,
  apply: (snap: GuardSnapshot) => void, notify: (message: string, warning: boolean) => void) {
  const t = translator(snapshot.settings.language)
  const text = read(draft)
  const request = read(selection)
  const loading = read(checking)
  const pending = read(dispatchPending) || loading
  const matches = matchWorkspaces(text, snapshot.workspaces)
  const target = snapshot.workspaces.find(w => w.id === request?.workspaceId)
  const changed = request && (target?.dispatchStamp !== request.stamp ||
    !matchesDestination(request, snapshot.workspaces))
  const ws = changed ? undefined : target
  const advice = ws && dispatchAdvice(snapshot, ws.id)
  const follow = advice?.choices.find(s => s.dispatchTicket === request?.route)
  const fresh = request?.route === 'new'
  const history = request?.route === 'history'
  const list = read(historyList)
  const id = read(historyId)
  const idle = advice && !advice.busy.length && !advice.waiting.length
  const original = history && idle && list ? historyChoice(list.choices, id) : undefined
  const valid = validPrompt(text)
  const config = snapshot.settings
  const canSend = !!(valid && request && ws && advice?.available && !pending && !read(uncertain) &&
    (original || follow || fresh && config.defaultModel))
  const usage = (s: Pick<MonitoredSession, 'rounds' | 'contextTokens'>) => t('{0} 轮 / {1}K', s.rounds, Math.floor(s.contextTokens / 1000))
  const chat = (s: MonitoredSession) => t('原 Chat · {0}', s.rolloutId?.slice(-8)) + ' · ' + usage(s)
  const options = snapshot.workspaces.map(w => ({
    value: w.id,
    label: snapshot.workspaces.some(other => other !== w && other.label === w.label)
      ? w.label + ' · ' + w.path : w.label
  }))
  const hint = !text.trim() ? t('仅在本机匹配，确认后才会发送。') :
    !valid ? t('最多 {0} 字，请精简后重新粘贴。', MAX_PROMPT) :
    snapshot.lastError ? t('窗口列表未核实，请刷新后重试。') :
    changed || !request && matches.length === 1 ? t('工作区或窗口已变化，请重新选择。') :
    request?.manual ? t('手动指定') : !matches.length ? t('未命中项目，请手动指定工作区。') :
    matches.length > 1 ? t('命中 {0} 个工作区，请手动指定。', matches.length) : t('唯一命中')

  async function send() {
    if (!canSend || !request || request !== read(selection) || read(dispatchPending) || read(checking) ||
        (history && (read(historyList) !== list || id !== read(historyId)))) return
    set(dispatchPending, true)
    try {
      const payload = original ? { ...request, history: {
        chatId: original.chatId, threadId: original.threadId, ticket: original.ticket
      } } : fresh && read(planFirst) ? { ...request, planFirst: true } : request
      const response = await plugin.request('guard.dispatch', payload)
      apply(response.snapshot)
      notify(response.message, response.status !== 'sent')
      if (response.status === 'sent') {
        set(draft, '')
        set(planFirst, false)
        set(dispatchOpen, false)
      }
      set(uncertain, response.status === 'unknown')
    } catch {
      set(uncertain, true)
      notify(t('投递未确认，请先检查目标窗口，勿重复发送。'), true)
    } finally {
      resetHistory(history && !!read(draft))
      set(selection, null)
      set(dispatchPending, false)
    }
  }

  return (
    <Card title={t('智能派发')}>
      <Box columns={1} width="100%" minWidth={0} align="stretch" gap="xs">
        <Textarea label={t('提示词')} rows={4} placeholder={t('粘贴任务，包含项目名或目录名')}
          value={text} maxLength={MAX_PROMPT + 1} disabled={pending} invalid={!!text && !valid}
          onChange={value => choose(snapshot, value)} />
        <Text size="xs" tone={!ws && text.trim() || snapshot.lastError || text && !valid ? 'warning' : 'neutral'}>
          {hint}
        </Text>
        {matches.length > 1 && !ws ?
          <Text size="xs" muted>{wrap(matches.slice(0, 4).map(w => w.label).join(' · '))}</Text> : null}
        <Select label={t('派发工作区')} options={options} value={ws?.id ?? ''}
          placeholder={options.length ? t('选择工作区') : t('暂无可用本地工作区')}
          disabled={!valid || !options.length || pending || !!snapshot.lastError || read(uncertain) ||
            (!!ws && !request?.manual && matches.length === 1)}
          onChange={id => choose(snapshot, text, id)} />
        {ws && advice && request ? <>
          <Text size="xs" weight="semibold">{wrap(ws.label)}</Text>
          <Text size="xs" muted>{wrap(ws.path ?? '')}</Text>
          {advice.protectedWorkspace ? <Text size="xs" tone="warning">{t('此工作区正在接力，已暂停派发。')}</Text> : null}
          {advice.busy.length ? <Text size="xs" tone="warning">{t('运行中 {0} · 避免并发修改同一文件', advice.busy.length)}</Text> : null}
          {advice.waiting.length ? <Text size="xs" tone="warning">{t('等待输入或审批 {0} · 请在原窗处理', advice.waiting.length)}</Text> : null}
          {advice.high.length ? <Text size="xs" tone="warning">{t('接近或达到警戒线 · {0}', usage(advice.high[0]))}</Text> : null}
          {advice.detached.length ? <Text size="xs" tone="warning">{t('原窗已断开 · {0}，请在历史中核对', usage(advice.detached[0]))}</Text> : null}
          {advice.terminals.length ? <Text size="xs" muted>{t('CLI 待跟进 · {0}，请手动回原窗', usage(advice.terminals[0]))}</Text> : null}
          {advice.deferred ? <Text size="xs" muted>{t('有 {0} 个短会话待跟进，当前有活动窗口。', advice.deferred)}</Text> : null}
          {advice.unverified.length ? <Text size="xs" tone="warning">{t('原窗未核实或不支持续发 · {0}', advice.unverified.length)}</Text> : null}
          {advice.available ? routeControls() : null}
        </> : null}
        <Row justify="between" wrap gap="xs">
          <Button size="xs" variant="ghost" disabled={pending || (!text && !read(historyMode))}
            onPress={() => { resetHistory(false); choose(snapshot, '') }}>{t('清空草稿')}</Button>
          <Button size="xs" tone="accent" variant="solid" disabled={!canSend} onPress={send}>
            {loading ? t('正在核验历史会话…') : pending ? t('发送中…') :
              follow || original ? t('确认续接原窗') : read(historyMode) ? t('请选择原会话') :
              request && !fresh && !changed ? t('请选择投递方式') : t('确认新开并发送')}
          </Button>
        </Row>
      </Box>
    </Card>
  )

  function historyControls() {
    if (!request || loading) return null
    if (!idle) return <Text size="xs" tone="warning">{t('工作区有活动任务、待确认操作或接力，暂不能续发。')}</Text>
    const recent = list?.choices.slice(0, 30) ?? []
    return <>
      {recent.length ? <>
        <Select label={t('可续接的 Chat')} disabled={pending}
          value={recent.find(c => c === original)?.chatId ?? ''}
          placeholder={t('选择原会话或粘贴完整 ID')}
          options={recent.map(c => ({ value: c.chatId, label: c.title.slice(0, 36) + ' · ' + c.threadId.slice(-8) }))}
          onChange={value => set(historyId, 'orca_session_id:' + value)} />
        <Input label={t('Chat ID 或 threadId')} disabled={pending} maxLength={96}
          value={id} invalid={!!id.trim() && !original} placeholder="orca_session_id:…"
          onChange={value => set(historyId, value)} />
      </> : null}
      {original ? <>
        <Text size="xs" weight="semibold">{wrap(original.title)}</Text>
        <Row wrap gap="xs">
          <Badge tone="accent">{usage(original)}</Badge>
          <RelativeTime at={original.completedAt} format="short" muted />
        </Row>
        <Text size="xs">Chat · {original.chatId.slice(-8)} / threadId · {original.threadId.slice(-8)}</Text>
        <Text size="xs">{wrap(original.model)} · xhigh</Text>
        {original.closed ? <Text size="xs" tone="warning">{t('将直接投递到原线程，标签可能保持关闭。')}</Text> : null}
        <Text size="xs" muted>{t('仅用于继续开发或验证。确认后只向原 Chat 发送一次。')}</Text>
      </> : <>
        {list && !recent.length ? <Text size="xs" tone="warning">
          {list.message || t('窗口列表未核实，请刷新后重试。')}
        </Text> : id.trim() ? <Text size="xs" tone="warning">
          {t('未匹配到唯一可续接的会话，请核对完整 ID 和工作区。')}
        </Text> : null}
        <Text size="xs" muted>{t('仅列出已正常结束的本机 Chat，含可核验的已关标签。')}</Text>
        <Text size="xs" muted>{t('接近上限、曾被凭据拦截、异常中断或工具回执不全的会话不能续发。')}</Text>
        <Button size="xs" variant="ghost" disabled={pending}
          onPress={() => loadHistory(request)}>{t('重新核验')}</Button>
      </>}
    </>
  }

  function routeControls() {
    if (!request || !advice) return null
    const { choices } = advice
    return <>
      <Select label={t('投递方式')} disabled={pending}
        value={history || follow || fresh ? request.route : ''} placeholder={t('有多个待跟进窗口，请选择。')}
        options={[...choices.map(s => ({ value: s.dispatchTicket!, label: chat(s) })),
          { value: 'new', label: t('新建 Codex 会话') },
          { value: 'history', label: t('指定历史 Chat') }]}
        onChange={route => {
          const next = { ...request, route }
          set(selection, next)
          if (route === 'history' && idle) return loadHistory(next)
          resetHistory(route === 'history')
        }} />
      {history ? historyControls() : follow ? <>
        <Row wrap><Badge tone="accent">{t('建议续接原 Chat')}</Badge></Row>
        <Text size="xs">{chat(follow)}</Text>
        <Text size="xs">{wrap(follow.title)} · {wrap(follow.runtime?.model ?? '')}</Text>
        <Text size="xs" muted>{t('仅发送本次提示词，沿用原模型。')}</Text>
      </> : fresh ? <>
        <Row wrap><Badge tone="accent">{choices.length ? t('新建 Codex 会话') : t('建议新开会话')}</Badge></Row>
        <Text size="xs">{config.launchSurface === 'chat' ? t('原生 Chat') : 'CLI'} · {config.defaultModel
          ? wrap(targetLabel(taskTarget(config), config.language)) : t('默认模型 ID 无效')}</Text>
        {startupMode(snapshot, read(planFirst), pending, value => set(planFirst, value))}
      </> : <Text size="xs" tone="warning">{choices.length > 1 ? t('有多个待跟进窗口，请选择。') : t('工作区或窗口已变化，请重新选择。')}</Text>}
    </>
  }
}
