import { assert, test } from 'orca/testing'
import { dispatchAdvice, historyChoice, matchWorkspaces, nearLimit, validPrompt } from './dispatch'
import { manyWindows } from './panel.check'
import { DEFAULT_SETTINGS, type GuardSnapshot, type MonitoredSession } from './protocol'

const spaces = [
  { id: 'api', project: 'demo-api', name: 'Service UI', path: 'C:\\work\\backend', branch: 'main', label: 'API' },
  { id: 'web', project: 'demo-web', name: '页面工具', path: '/work/ui', branch: 'main', label: 'Web' },
  { id: 'lib', project: 'demo', name: 'library', path: '/work/demo', branch: 'main', label: 'Library' }
]
const ids = (s: string) => matchWorkspaces(s, spaces).map(w => w.id)

test('dispatch identifies whole project, workspace and folder names without fuzzy or branch matches', () => {
  for (const prompt of ['检查DEMO-API的回归', 'demo-api. Run tests', 'C:\\work\\backend\\file.ts',
    'clone /sample/demo-api.git', 'demo-api demo-api', 'ｄｅｍｏ－ａｐｉ']) assert.deepEqual(ids(prompt), ['api'], prompt)
  assert.deepEqual(ids('Service UI'), ['api', 'web']) // UI is also the other folder's complete name.
  assert.deepEqual(ids('请更新页面工具的文档'), ['web'])
  for (const text of ['', 'main', 'demonstrate', 'demo-api-v2', 'other_demo-api', 'other.demo-api', 'demo-api.jsx'])
    assert.deepEqual(ids(text), [], text)
  assert.equal(validPrompt(' \n\t'), false)
  assert.equal(validPrompt('a\0b'), false)
  assert.equal(validPrompt('x'.repeat(2001)), false)
})

test('mentions in the body count even when the first line contains a full path or a repeated name', () => {
  assert.deepEqual(ids('C:\\work\\backend\\src\nFor demo-api only. Compare with demo-web.'), ['api', 'web'])
  assert.deepEqual(ids('demo-web\n不要修改 demo。'), ['web', 'lib'])
  const duplicate = { ...spaces[0], id: 'fork', branch: 'feature' }
  assert.equal(matchWorkspaces('demo-api', [...spaces, duplicate]).length, 2)
})

function sample(overrides: Partial<MonitoredSession> = {}): MonitoredSession {
  return { ...manyWindows(1).active[0], workspaceId: 'api', agentState: 'done', health: 'normal', rounds: 6,
    followUp: true, dispatchTicket: 'turn', contextTokens: 12_000, roundStatus: 'below_minimum', ...overrides }
}
function advice(finished: MonitoredSession[], active: MonitoredSession[] = [], options: Partial<GuardSnapshot> = {}) {
  return dispatchAdvice({ ...manyWindows(0), workspaces: spaces, settings: DEFAULT_SETTINGS, finished, active, ...options }, 'api')
}

test('a single live shortfall wins, ambiguous original windows require a choice, other workspaces are isolated', () => {
  for (const rounds of [4, 5, 6, 7, 14]) {
    const card = sample({ rounds })
    assert.equal(advice([card], [sample({ workspaceId: 'web', agentState: 'working' })]).suggested, 'turn')
  }
  assert.equal(advice([sample(), sample({ dispatchTicket: 'second' })]).suggested, '')
  assert.equal(advice([sample()], [], { lastError: 'partial' }).available, false)
  assert.equal(advice([sample({ managedByProjectRelay: true })]).available, false)
})

test('history matches complete, unambiguous addresses only', () => {
  const chatId = '11111111-1111-4111-8111-aaaaaaaaaaaa'
  const threadId = '22222222-1111-4111-8111-bbbbbbbbbbbb'
  const choice = { chatId, threadId, title: 'Example', ticket: 'proof', rounds: 2, model: 'strict',
    contextTokens: 12000, completedAt: 1234 }
  for (const id of [chatId, threadId, 'orca_session_id:' + chatId, ' ' + chatId.toUpperCase() + ' '])
    assert.equal(historyChoice([choice], id), choice)
  for (const id of [chatId.slice(-8), 'orca_session_id:' + threadId, 'Example', '--now', '', chatId + ' extra'])
    assert.equal(historyChoice([choice], id), undefined)
  assert.equal(historyChoice([choice, { ...choice, chatId: threadId, threadId: chatId }], threadId), undefined)
  assert.equal(nearLimit(sample({ toolCalls: 75 }), DEFAULT_SETTINGS), true)
})

test('dispatch honors both safety caps even with higher custom thresholds', () => {
  const raised = { ...DEFAULT_SETTINGS, warningRounds: 95, warningTokensK: 240 }
  assert.equal(nearLimit(sample({ rounds: 74, contextTokens: 179_999 }), raised), false)
  assert.equal(nearLimit(sample({ rounds: 75 }), raised), true)
  assert.equal(nearLimit(sample({ contextTokens: 180_000 }), raised), true)
  assert.equal(nearLimit(sample({ pendingLimit: true }), raised), true)
})

test('finished cards retain raw pressure and a running or approval window is never a follow-up destination', () => {
  const low = sample()
  for (const agentState of ['working', 'waiting', 'blocked'] as const)
    assert.equal(advice([low], [sample({ agentState })]).suggested, 'new')
  for (const changed of [
    { rounds: 60 }, { rounds: 15 }, { contextTokens: 144_000 }, { contextTokens: 250_000 }, { contextTokens: 0 },
    { detached: true }, { binding: 'previous' }, { binding: 'observed' }, { binding: 'unknown' }, { incomplete: true },
    { warned: true }, { missingTools: 1 }, { ignored: true }, { compacted: true }, { health: 'interrupted' },
    { priorAbnormal: true }, { terminalId: 'cli' }, { dispatchTicket: undefined }
  ] as const) assert.equal(advice([sample(changed)]).suggested, 'new', JSON.stringify(changed))
  assert.equal(advice([sample({ contextTokens: 143_999 })]).suggested, 'turn')
  assert.equal(advice([sample({ contextTokens: 40_000 })], [], {
    settings: { ...DEFAULT_SETTINGS, warningTokensK: 50 }
  }).suggested, 'new')
})
