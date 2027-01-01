// Wire identifiers and user-supplied names, goals and stage text are never translated.
import type { GuardSettings } from './protocol'
import type { LaunchTarget, TaskPreset } from './launch'
import { isStrictModel, type ModelRule } from './runtime'
import type { Chain } from './chain'

export const AUDIT_EN = '【Codex Relay Guard Read-only audit】'
export const SECTIONS_EN = ['Current Progress', 'Changed Files', 'Validation Results', 'Next Steps'] as const
export const CLOSE_EN = 'Obtain a receipt for each tool call already issued. Never interrupt a process. A background handle confirms receipt only. When closing, do not poll repeatedly or rerun the command. For a short command, allow at most one brief write_stdin with empty input on the same handle. If the result is unknown, do not claim success or write DONE. Record the pending check, how to verify it and any risk of concurrent writes. Use BLOCKED if background writes make continuation unsafe.'
const headings = 'Use these four headings in order, each with substantive content on the following lines. ' +
  SECTIONS_EN.map(x => '## ' + x).join(', ') + '.'
const auditEnd = 'Report findings, evidence and gaps in chat only. Do not write files or open another window.'

export function englishBrake(rounds: number, contextK: number, project: string, reason: 'auto' | 'manual' | 'final',
  marker: string | undefined, rule: ModelRule, audit: boolean) {
  const label = { auto: 'Automatic stop', manual: 'Manual stop', final: 'Final stop' }[reason]
  const token = marker ? '<!-- codex-relay-guard: ' + marker + ' -->' : ''
  const stop = [
    '【Codex Relay Guard ' + label + '｜' + project + '】' + rounds + ' rounds / ' + contextK + 'K context.',
    CLOSE_EN + ' This is a stop request only.',
    'Stop development, new tests and rebuilds now.' + (rule === 'general' ? '' : ' Do not use /compact or change models.')
  ]
  if (audit) return [...stop, auditEnd, token].filter(Boolean).join('\n')
  return [...stop,
    'For read-only work report in chat only. Otherwise write root HANDOFF.md within one or two calls.',
    'First line # ' + project + ' 1/1 CONTINUE. Replace CONTINUE with DONE only if finished, or BLOCKED if blocked.',
    ...(token ? ['Replace the old marker with this exact line directly below the first line.', token] : []),
    headings,
    reason === 'final' ? 'Report briefly and end naturally for manual review. Do not send more input, compact, interrupt a process or open another window.' :
      'Report briefly and finish this turn immediately. Leave the next window to Guard. Make no more tool calls.'
  ].join('\n')
}

export function englishLaunch(project: string, settings: GuardSettings, target: LaunchTarget,
  task?: { goal: string; preset: TaskPreset; planFirst: boolean }, reviewRelay = false) {
  const audit = task?.preset === 'audit'
  const strict = isStrictModel(target.model, settings.strictModelAliases)
  return [
    '【' + project + (task ? ' Guarded task' : ' Relay window') + '｜Codex Relay Guard】',
    ...(audit ? [AUDIT_EN, 'Never write files, run commands with side effects or implement work from a handoff.'] : []),
    ...(!task ? ['Read root HANDOFF.md and inspect uncommitted changes. Verify any background work before continuing Next Steps. Avoid duplicate commands and concurrent writes.'] : []),
    'Requested model and effort ' + target.model + ' / ' + (target.effort ?? 'model default') + '.',
    ...(strict ? ['Keep xhigh fixed. Do not use /compact or change models.'] : []),
    ...((task?.planFirst ?? reviewRelay) ? [
      'On the first turn, inspect only what is necessary in read-only mode. Report a plan, real trade-offs, reasons and acceptance criteria, then end the turn.',
      'Wait for confirmation or revisions before ' + (audit ? 'performing the audit.' : 'implementation and validation. Do not edit, build or test before confirmation.'),
    ] : [
      'Respect the user’s explicit steps and approval requirements. Proceed directly by default. ' +
        (audit ? 'Complete the read-only audit and report.' : 'Complete the authorized task, verify and report.') +
        ' Do not pause just to present a plan. Ask only for a blocking decision or required permission.'
    ]),
    'Keep prior decisions. Do not seek duplicate approval, invent questions or answer for the user. Stop requests take priority and need no confirmation.',
    ...(task ? [task.preset === 'handoff' ? 'Check root HANDOFF.md and the workspace first. Report a missing or invalid handoff without guessing the task.' :
      'Use only relevant information from HANDOFF.md, if present.', '', 'Task goal', task.goal.trim(), ''] : []),
    'On a stop request or near ' + settings.warningRounds + ' rounds / ' + settings.warningTokensK + 'K context, stop new work. ' + CLOSE_EN,
    audit ? auditEnd : 'Update root HANDOFF.md, report briefly and finish. First line # ' + project +
      ' 1/1 CONTINUE, DONE or BLOCKED. ' + headings + ' Record confirmed and pending decisions.'
  ].join('\n')
}

export function englishRules(c: Chain) {
  return [
    'First line # ' + c.project + ' ' + (c.index + 1) + '/' + c.stages.length + ' DONE. Use DONE only if this window has a passing round of checks that began after the last edit finished. Failures, empty test runs, truncation or unknown results rule out success. Use CONTINUE for safe remaining work in this stage or BLOCKED for approval, ambiguity, failure or blockers.',
    '<!-- codex-relay-guard: ' + c.marker + ' -->',
    'Write root HANDOFF.md in a separate edit. Keep that unique marker verbatim. For DONE only, include <!-- guard-check: passed --> exactly once on its own line. ' +
      headings + ' Include actual progress, relative paths, check results and specific next actions.'
  ]
}
