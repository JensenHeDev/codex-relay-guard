// Shared by the native form, worker and prompt builders. A request is never
// runtime evidence. Only the worker passes independently verified rollout data.
import { translator } from './messages'
import type { GuardSettings } from './protocol'
import { isStrictModel, modelName, type LaunchExpectation, type RuntimeFacts } from './runtime'

export const LAUNCH_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type EffortLevel = typeof LAUNCH_EFFORTS[number]
export type EffortChoice = EffortLevel | 'auto'

export const TASK_PRESETS = [
  { value: 'handoff', label: '已有交接', text: '核对根目录 HANDOFF.md 和未提交改动，接续下一步清单中的未完成事项，验证后汇报。' },
  { value: 'feature', label: '新需求', text: '请实现以下需求，补充相关回归测试并汇报验证结果。\n需求：' },
  { value: 'audit', label: '只读审计', text: '只读审计当前未提交改动。按风险排序，列出文件位置、证据、影响和建议，说明未覆盖的范围。' },
  { value: 'verify', label: '收尾验收', text: '对照已确认的目标和验收条件复查现有改动，运行相关检查，列出通过项、失败项与遗留风险。不要扩展范围或发布。' }
] as const
const EN_PRESETS = [
  { value: 'handoff', label: 'Resume handoff', text: 'Check root HANDOFF.md and uncommitted changes. Continue unfinished next steps, verify and report.' },
  { value: 'feature', label: 'New feature', text: 'Implement the following request, add regression tests and report results.\nRequest' },
  { value: 'audit', label: 'Read-only audit', text: 'Audit uncommitted changes without writing files. Rank findings by risk, with file locations, evidence, impact, recommendations and gaps.' },
  { value: 'verify', label: 'Final review', text: 'Review changes against the agreed goals and acceptance criteria. Run relevant checks and report passes, failures and remaining risks. Do not expand scope or publish.' }
] as const satisfies ReadonlyArray<{ value: TaskPreset; label: string; text: string }>

export function taskPresets(language: GuardSettings['language']) {
  return language === 'en' ? EN_PRESETS : TASK_PRESETS
}

export const featureTemplates = [TASK_PRESETS[1].text, EN_PRESETS[1].text]

export const DIRECT_FIELD_LIMIT = 900
const reservedText = /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]|<!--|【Codex Relay Guard/

// The worker rechecks exactly what the form previews before saving a grant.
export function directHint(scope: string, acceptance: string) {
  const fields = [scope, acceptance]
  if (fields.some(s => typeof s !== 'string' || !s.trim()))
    return '请分两栏填写任务范围与验收要求，每栏一行。'
  if (fields.some(s => s.length > DIRECT_FIELD_LIMIT || reservedText.test(s)))
    return '每栏限 900 字单行纯文本，请移除控制字符、注释和守护标记。'
  if (scope.trim() === acceptance.trim()) return '任务范围与验收要求不能相同。'
  if (planHint(fields.join('\n'), 1)) return '请用具体任务和验收要求替换预设说明。'
  return ''
}

// A preset is prose for a single task, never a stage in an approved plan.
export function planHint(plan: string, max: number) {
  const lines = plan.split(/\r?\n/).map(x => x.trim()).filter(Boolean)
  if (!lines.length) return '请填写已确认的开发和验收范围，每行一个完整阶段。'
  const template = [...TASK_PRESETS, ...EN_PRESETS].flatMap(p => p.text.split('\n'))
  if (lines.some(x => template.includes(x))) return '请移除预设说明，改为每行一个已确认阶段。'
  if (new Set(lines).size !== lines.length) return '阶段重复，请合并相同任务。'
  if (lines.length > max + 1) return '阶段数超过本链预算，请合并相关工作。'
  return ''
}

export type TaskPreset = typeof TASK_PRESETS[number]['value']
export interface TaskOptions {
  model?: string
  effort?: EffortChoice
  preset?: TaskPreset
  continuous?: boolean
  planFirst?: boolean
}

export interface LaunchTarget {
  model: string
  effort?: EffortLevel
}

export function launchEffort(value: unknown): EffortLevel | undefined {
  return LAUNCH_EFFORTS.find(level => level === value)
}

export function taskTarget(settings: GuardSettings, options: TaskOptions = {}): LaunchTarget {
  const model = modelName(options.model === undefined ? settings.defaultModel : options.model)
  if (!model) throw new Error('请输入有效的模型 ID')
  if (options.preset !== undefined && !TASK_PRESETS.some(p => p.value === options.preset))
    throw new Error('任务预设无效')
  if (options.planFirst !== undefined && (typeof options.planFirst !== 'boolean' || (options.planFirst && options.continuous)))
    throw new Error('启动方式无效')
  const choice = options.effort === undefined
    ? model === settings.defaultModel ? settings.defaultEffort : 'auto'
    : options.effort
  if (choice !== 'auto' && !launchEffort(choice)) throw new Error('推理档位无效')
  if (isStrictModel(model, settings.strictModelAliases)) return { model, effort: 'xhigh' }
  return choice === 'auto' ? { model } : { model, effort: choice }
}

export function relayTarget(settings: GuardSettings, facts?: RuntimeFacts, expected?: LaunchExpectation): LaunchTarget {
  // Keep the model and effort from a single verified turn. Never graft an
  // older effort or a configured default onto a different observed model.
  const observed = facts?.model ? facts : facts?.previousSelection
  const model = modelName(observed?.model)
  if (model) return taskTarget(settings, { model, effort: launchEffort(observed?.effort) ?? 'auto' })
  if (facts?.models.length === 1) return taskTarget(settings, { model: facts.models[0], effort: 'auto' })
  if (!facts?.models.length && expected && modelName(expected.model)) {
    return taskTarget(settings, { model: expected.model, effort: launchEffort(expected.effort) ?? 'auto' })
  }
  return taskTarget(settings)
}

export function targetLabel(target: LaunchTarget, language: GuardSettings['language'] = 'zh-CN'): string {
  return target.model + ' / ' + (target.effort ?? translator(language)('模型默认'))
}
