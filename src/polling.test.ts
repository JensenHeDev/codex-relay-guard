import { assert, test } from 'orca/testing'
import { GuardPoller, type Schedule } from './polling'

export function fakeClock() {
  const pending = new Map<() => Promise<void>, number>()
  const schedule: Schedule = (delay, run) => {
    pending.set(run, delay)
    return () => pending.delete(run)
  }
  const next = async () => {
    assert.equal(pending.size, 1)
    const run = [...pending.keys()][0]
    pending.delete(run)
    await run()
  }
  return { schedule, next, delays: () => [...pending.values()] }
}

test('idle polling backs off only after repeat scans, wakes immediately and recovers after errors', async () => {
  const clock = fakeClock()
  let base = 5, state = 'idle', failed = 0
  const poller = new GuardPoller(async () => {
    if (state === 'failed') throw Error()
    return state === 'idle'
  }, () => base, () => { failed++ }, clock.schedule)
  await poller.tick()
  for (const ms of [5000, 5000, 10000, 20000, 40000, 60000, 60000]) {
    assert.deepEqual(clock.delays(), [ms])
    await clock.next()
  }
  poller.wake()
  assert.deepEqual(clock.delays(), [5000])
  base = 3
  poller.wake()
  assert.deepEqual(clock.delays(), [3000])
  for (const mode of ['active', 'failed']) {
    state = mode
    for (let i = 0; i < 5; i++) {
      await clock.next()
      assert.deepEqual(clock.delays(), [3000])
    }
  }
  assert.equal(failed, 5)
  poller.stop()
  assert.deepEqual(clock.delays(), [])
})

test('a slow poll never overlaps and a late completion cannot revive a stopped worker', async () => {
  const clock = fakeClock()
  let finish!: (idle: boolean) => void
  let calls = 0
  const poller = new GuardPoller(() => {
    calls++
    return new Promise(resolve => { finish = resolve })
  }, () => 5, () => {}, clock.schedule)
  const tick = poller.tick()
  poller.wake()
  await poller.tick()
  assert.equal(calls, 1)
  assert.deepEqual(clock.delays(), [])
  poller.stop()
  finish(true)
  await tick
  poller.wake()
  await poller.tick()
  assert.equal(calls, 1)
  assert.deepEqual(clock.delays(), [])
})
