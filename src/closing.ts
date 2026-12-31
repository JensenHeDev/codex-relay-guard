import { translator, type MessageKey } from './messages'
import type { AgentRunState, ClosingPhase, Language } from './protocol'
import type { RolloutCursor } from './rollout'

// These signals describe what is visible. They never authorize delivery.
export function closingPhase(state: AgentRunState, cursor: RolloutCursor | undefined,
  handoff: boolean, verifying: boolean): ClosingPhase {
  if (state === 'done') return verifying || handoff ? 'verifying' : 'document'
  if (cursor?.unmatchedTools) return 'tools'
  if (cursor?.counting.closed && !cursor.interrupted && !cursor.failed && !cursor.turnFailure) {
    if (handoff && cursor.counting.shell?.sessions.length) return 'background'
    return handoff ? 'host' : 'reply'
  }
  return handoff ? 'handoff' : 'responding'
}

const labels: Record<ClosingPhase, MessageKey> = {
  responding: '刹车已发，等待模型收尾',
  tools: '等待已发工具的返回',
  handoff: '已检测到本次交接，等待回复结束',
  reply: '回复已结束，等待宿主确认，尚未核实交接',
  background: '回复和交接已就绪，后台命令退出状态待核实，等待宿主结束',
  host: '回复和交接已就绪，等待宿主结束',
  document: '原窗口已结束，等待新版 HANDOFF.md',
  verifying: '宿主已结束，正在核验日志、交接与完成回执'
}

export function closingLabel(phase: ClosingPhase, since: number, now: number, language: Language = 'zh-CN') {
  const t = translator(language)
  const seconds = Math.max(0, Math.floor((now - since) / 15000) * 15)
  return t(labels[phase]) + (seconds ? ' · ' + (seconds >= 60 ? Math.floor(seconds / 60) + t(' 分钟') : seconds + t(' 秒')) : '')
}
