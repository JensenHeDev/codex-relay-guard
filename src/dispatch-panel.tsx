import { atom, Badge, Box, Button, Card, plugin, read, Row, Select, set, Text, Textarea } from 'orca'
import { dispatchAdvice, matchesDestination, matchWorkspaces, MAX_PROMPT, validPrompt, type DispatchRequest } from './dispatch'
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
  set(selection, ws?.dispatchStamp ? {
    prompt, workspaceId: ws.id, manual: !!manualId, stamp: ws.dispatchStamp,
    route: dispatchAdvice(snapshot, ws.id).suggested
  } : null)
}

// Annotate equal labels and allow long path segments to wrap in narrow panels.
const wrap = (text: string) => text.replace(/([\\/._-]|[^\s]{16})/gu, '$1\u200b')

export function dispatchPanel(snapshot: GuardSnapshot,
  apply: (snap: GuardSnapshot) => void, notify: (message: string, warning: boolean) => void) {
  const t = translator(snapshot.settings.language)
  const text = read(draft)
  const request = read(selection)
  const pending = read(dispatchPending)
  const matches = matchWorkspaces(text, snapshot.workspaces)
  const target = snapshot.workspaces.find(w => w.id === request?.workspaceId)
  const changed = request && (target?.dispatchStamp !== request.stamp ||
    !matchesDestination(request, snapshot.workspaces))
  const ws = changed ? undefined : target
  const advice = ws && dispatchAdvice(snapshot, ws.id)
  const follow = advice?.choices.find(s => s.dispatchTicket === request?.route)
  const fresh = request?.route === 'new'
  const valid = validPrompt(text)
  const config = snapshot.settings
  const canSend = !!(valid && request && ws && advice?.available && !pending && !read(uncertain) &&
    (follow || fresh && config.defaultModel))
  const usage = (s: MonitoredSession) => t('{0} 轮 / {1}K', s.rounds, Math.floor(s.contextTokens / 1000))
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
    if (!canSend || !request || request !== read(selection) || read(dispatchPending)) return
    set(dispatchPending, true)
    try {
      const response = await plugin.request('guard.dispatch', fresh && read(planFirst) ? { ...request, planFirst: true } : request)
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
          <Button size="xs" variant="ghost" disabled={pending || !text}
            onPress={() => choose(snapshot, '')}>{t('清空草稿')}</Button>
          <Button size="xs" tone="accent" variant="solid" disabled={!canSend} onPress={send}>
            {pending ? t('发送中…') : follow ? t('确认续接原窗') : request && !fresh && !changed ? t('请选择投递方式') : t('确认新开并发送')}
          </Button>
        </Row>
      </Box>
    </Card>
  )

  function routeControls() {
    if (!request || !advice) return null
    const { choices } = advice
    return <>
      {choices.length ? <Select label={t('投递方式')} disabled={pending}
        value={follow || fresh ? request.route : ''} placeholder={t('有多个待跟进窗口，请选择。')}
        options={[...choices.map(s => ({ value: s.dispatchTicket!, label: chat(s) })),
          { value: 'new', label: t('新建 Codex 会话') }]}
        onChange={route => set(selection, { ...request, route })} /> : null}
      {follow ? <>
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
