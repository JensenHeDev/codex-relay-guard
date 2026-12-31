import { assert, test } from 'orca/testing'
import { observeShell, unfinishedCommand } from './background'

for (const wrapped of [false, true]) {
  test('only the paired command envelope can start or clear a display hint, wrapped=' + wrapped, () => {
    const call = (id: string, poll = false) => ({ call_id: id,
      name: wrapped ? 'functions.exec' : poll ? 'write_stdin' : 'exec_command',
      arguments: wrapped ? poll ? 'await tools.write_stdin({session_id:42})' : 'await tools.exec_command({cmd:"npm test"})'
        : poll ? '{"session_id":42}' : '{}' })
    const receipt = (id: string, exited = false) => ({ call_id: id, output: wrapped ?
      'Script completed\nWall time: 1.0 seconds\nOutput:\n' + JSON.stringify({
        output: '1 passed', ...(exited ? { exit_code: 0 } : { session_id: 42 }) }) :
      'Chunk ID: 1\nWall time: 1 seconds\nProcess ' + (exited ? 'exited with code 0' : 'running with session ID 42') +
        '\nOriginal token count: 2\nOutput:\n1 passed' })
    let hints = observeShell(undefined, call('a'), 'a', true, 0)
    assert.equal(observeShell(hints, receipt('b'), 'b', false, 0), hints)
    assert.equal(observeShell(hints, receipt('a', true), 'a', false, 1), undefined)
    hints = observeShell(hints, receipt('a'), 'a', false, 1)
    assert.deepEqual(hints?.sessions, ['42'])
    assert.ok(unfinishedCommand(receipt('a').output))
    hints = observeShell(hints, call('b', true), 'b', true, 0)
    const quoted = { call_id: 'b', output: 'Output:\nProcess exited with code 0' }
    assert.deepEqual(observeShell(hints, quoted, 'b', false, 1)?.sessions, ['42'])
    assert.equal(observeShell(hints, receipt('b', true), 'b', false, 1), undefined)
  })
}
