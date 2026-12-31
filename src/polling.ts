// One cancellable timeout per worker. Host events refresh independently of
// this fallback clock, so an idle sidebar never delays a reported new task.
export type Schedule = (ms: number, run: () => Promise<void>) => () => void

const later: Schedule = (ms, run) => {
  const timer = setTimeout(() => { void run() }, ms)
  const handle = timer as unknown as { unref?: () => void }
  handle.unref?.()
  return () => clearTimeout(timer)
}

export class GuardPoller {
  private cancel?: () => void
  private stopped = false
  private idle = 0
  private generation = 0
  private scanning = false
  private interval = 0

  constructor(
    private readonly scan: () => Promise<boolean>,
    private readonly baseSeconds: () => number,
    private readonly failed: () => void,
    private readonly schedule: Schedule = later
  ) {}

  private arm() {
    if (this.stopped || this.scanning) return
    this.cancel?.()
    const base = Math.max(3, this.baseSeconds())
    this.interval = Math.min(60, base * (this.idle < 3 ? 1 : 2 ** (this.idle - 2)))
    this.cancel = this.schedule(this.interval * 1000, () => this.tick())
  }

  // Repeated panel activity must not keep pushing a normal scan into the future.
  wake() {
    if (this.stopped) return
    this.generation++
    this.idle = 0
    if (this.interval !== this.baseSeconds()) this.arm()
  }

  async tick() {
    if (this.stopped || this.scanning) return
    this.cancel?.()
    this.cancel = undefined
    this.scanning = true
    const start = this.generation
    try {
      const idle = await this.scan()
      this.idle = idle && start === this.generation ? Math.min(7, this.idle + 1) : 0
    } catch {
      this.idle = 0
      if (!this.stopped) this.failed()
    } finally {
      this.scanning = false
      this.arm()
    }
  }

  stop() {
    this.stopped = true
    this.cancel?.()
    this.cancel = undefined
  }
}
