import { open, readdir, stat, type FileStat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { assessRuntime, isStrictModel, modelName, runtimeEffort, type LaunchExpectation } from './runtime'
import { HISTORY_LIMIT, PIRTEN_LIMITS, RECENT_LIMIT, type ComplianceReason, type LocalMetrics } from './protocol'
import { createEmptyMeter, normalizePath, observeLine, type RolloutCursor, type RolloutMeter } from './rollout'

export interface RolloutFileEntry {
  file: string
  name: string
  mtimeMs: number
  ctimeMs: number
  size: number
  identity: string
}

export interface RolloutCacheEntry extends RolloutFileEntry {
  offset: number
  cursor: RolloutCursor
  meter: RolloutMeter
  head: number
  tail: number
}

type Cache = Map<string, RolloutCacheEntry>
type SavedEntry = Omit<RolloutCacheEntry, 'meter' | 'cursor'> & {
  schema: 10
  data: RolloutMeter
  state: Omit<RolloutCursor['counting'], 'userSources' | 'pending'>
  pending: [string, number][]
}

function entryOf(file: string, name: string, st: FileStat): RolloutFileEntry {
  return { file, name, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, identity: st.ino + ':' + st.birthtimeMs }
}

export type LaunchExpectations = Record<string, LaunchExpectation>

// The launch marker is not a model identifier. Consult only a receipt pinned
// to this exact thread and file by the worker's independent binding checks.
export function expectedFor(row: RolloutCacheEntry, launches: LaunchExpectations) {
  const id = row.cursor.counting.launchId
  const expected = id && launches[id]
  return expected && expected.thread && expected.thread === row.meter.meta?.id && expected.identity === row.identity
    ? expected : undefined
}

export function assessRow(row: RolloutCacheEntry, aliases: string, launches: LaunchExpectations) {
  const expected = expectedFor(row, launches)
  return assessRuntime(row.meter.runtime, aliases, expected?.model, expected?.effort)
}

function strictEvidence(row: RolloutCacheEntry, aliases: string, launches: LaunchExpectations) {
  const facts = row.meter.runtime
  if (!facts?.models.length) return
  // An overflowing trail invokes conservative live safeguards, but by
  // itself is not positive evidence that a strict model ran.
  if (facts.overflow && !facts.models.some(m => isStrictModel(m, aliases)) &&
      !isStrictModel(facts.model ?? '', aliases) &&
      !isStrictModel(expectedFor(row, launches)?.model ?? '', aliases)) return
  const assessment = assessRow(row, aliases, launches)
  if (assessment.rule === 'strict') return assessment
}

// Only closed, eligible rows enter history. Assign one primary reason so
// the breakdown and headline always have the same denominator.
function primaryFailure(m: RolloutMeter, assessment: ReturnType<typeof assessRuntime>): ComplianceReason | null {
  if (assessment.switched) return 'modelSwitch'
  if (assessment.modelMismatch) return 'modelMismatch'
  if (assessment.effortMismatch) return 'effortMismatch'
  if (m.compacted) return 'compacted'
  if (m.unmatchedTools > 0) return 'missingTool'
  if (m.rounds > PIRTEN_LIMITS.maxRounds) return 'overLimit'
  if (m.turnFailure || m.failed) return 'error'
  if (m.interrupted) return 'interrupted'
  if (m.abnormal) return 'priorAbnormal'
  if (!m.toolCalls) return 'noTools'
  if (m.userRoles < PIRTEN_LIMITS.minUsers) return 'fewUsers'
  if (m.rounds < PIRTEN_LIMITS.minRounds) return 'fewRounds'
  if (!m.programTools) return 'unknownTool'
  if (m.rounds === PIRTEN_LIMITS.minRounds) return 'boundary'
  return null
}

function snapshot(entry: RolloutFileEntry, cursor: RolloutCursor, offset: number, head: number, tail: number): RolloutCacheEntry {
  const { counting: _, ...meter } = cursor
  if (!meter.lastEventAt) meter.lastEventAt = entry.mtimeMs
  return { ...entry, cursor, meter, offset, head, tail }
}

function sameFile(a: RolloutFileEntry, b: RolloutFileEntry): boolean {
  return a.identity === b.identity && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.size === b.size
}

// Check the header as well as the last consumed bytes. Truncate-and-regrow
// can preserve the inode and reproduce an identical tail of usage snapshots.
async function sample(handle: Awaited<ReturnType<typeof open>>, offset: number, head: boolean): Promise<number> {
  const length = Math.min(head ? 4096 : 512, offset)
  if (!length) return 0
  const bytes = new Uint8Array(length)
  if ((await handle.read(bytes, 0, length, head ? 0 : offset - length)).bytesRead !== length) throw Error()
  let value = 0
  for (const b of bytes) value = Math.imul(value, 31) + b | 0
  return value
}

// Only keep a live prefix digest in memory. A later grant must prove that the
// entire displayed log is still present, even after a same-inode rewrite.
type PrefixHash = ReturnType<typeof createHash>
const prefixes = new WeakMap<RolloutCacheEntry, PrefixHash>()
const closedDigests = new WeakMap<RolloutCacheEntry, string>()
type Reader = Awaited<ReturnType<typeof open>>

async function readRecords(handle: Reader, cursor: RolloutCursor, offset: number, end: number, hash?: PrefixHash) {
  const bytes = new Uint8Array(Math.min(128 * 1024, end - offset))
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let fragment = ''
  let pos = offset
  while (pos < end) {
    const { bytesRead } = await handle.read(bytes, 0, Math.min(bytes.length, end - pos), pos)
    if (!bytesRead) throw Error()
    hash?.update(bytes.subarray(0, bytesRead))
    let start = 0
    for (let i = 0; i < bytesRead; i++) {
      if (bytes[i] !== 10) continue
      if (!observeLine(cursor, fragment + decoder.decode(bytes.subarray(start, i)))) {
        cursor.counting.invalidLine = true
      }
      fragment = ''
      start = i + 1
      offset = pos + start
    }
    fragment += decoder.decode(bytes.subarray(start, bytesRead), { stream: true })
    pos += bytesRead
  }
  // Allow a complete final record without LF. Retry an incomplete UTF-8
  // sequence from the preceding line boundary when the writer appends.
  try {
    if (observeLine(cursor, fragment + decoder.decode())) offset = pos
  } catch {
    // A multibyte character split at EOF is not a corrupt completed line.
    // The next pass resumes from the previous complete byte boundary.
  }
  return offset
}

export async function readMeter(entry: RolloutFileEntry, cache: Cache): Promise<RolloutCacheEntry | null> {
  const old = cache.get(entry.file)
  if (old && sameFile(old, entry)) return old
  try {
    const handle = await open(entry.file, 'r')
    try {
      const before = entryOf(entry.file, entry.name, await handle.stat())
      if (before.identity !== entry.identity || before.size < entry.size) return null
      const prior = old && prefixes.get(old)
      const append = old && prior && old.identity === before.identity && old.size < before.size &&
        old.mtimeMs <= before.mtimeMs && old.head === await sample(handle, old.offset, true) &&
        old.tail === await sample(handle, old.offset, false)
      const cursor = append ? { ...old.cursor, counting: { ...old.cursor.counting, pending: new Map(old.cursor.counting.pending),
        userSources: new Set(old.cursor.counting.userSources) } } : createEmptyMeter()
      const hash = append ? prior.copy() : createHash('sha256')
      const offset = await readRecords(handle, cursor, append ? old.offset : 0, before.size, hash)
      const head = await sample(handle, offset, true)
      const tail = await sample(handle, offset, false)
      const after = entryOf(entry.file, entry.name, await handle.stat())
      if (!sameFile(after, before)) return null
      const result = snapshot(before, cursor, offset, head, tail)
      if (offset === before.size && !cursor.counting.closed) prefixes.set(result, hash)
      if (offset === before.size && cursor.counting.closed) closedDigests.set(result, hash.digest('hex'))
      cache.set(entry.file, result)
      return result
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

// Reuse the digest already computed by the parser without persisting it or
// changing how a closed log is reparsed after a subsequent append.
export function rolloutDigest(row: RolloutCacheEntry) {
  return closedDigests.get(row)
}

export function completeRollout(entry: RolloutCacheEntry): boolean {
  return entry.offset === entry.size && !entry.cursor.counting.invalidLine
}

// Only successor-only authorization may follow a growing log. Reparse the
// exact displayed prefix first, then catch up on the same handle. Never publish
// an intermediate cursor into the polling cache or approve a partial last line.
export async function readForDirectGrant(
  target: RolloutCacheEntry, waitForAppend = () => new Promise<void>(resolve => setTimeout(resolve, 10))
): Promise<RolloutCacheEntry | null> {
  const prefix = prefixes.get(target)
  if (!prefix || !completeRollout(target)) return null
  const { file, name } = target
  try {
    const handle = await open(file, 'r')
    try {
      const start = entryOf(file, name, await handle.stat())
      if (start.identity !== target.identity || start.size < target.size) return null
      const cursor = createEmptyMeter()
      const hash = createHash('sha256')
      let offset = await readRecords(handle, cursor, 0, target.size, hash)
      if (offset !== target.size || cursor.counting.invalidLine ||
          hash.digest('hex') !== prefix.copy().digest('hex')) return null

      let previous = start
      const attempts = 6
      for (let pass = 0; pass < attempts; pass++) {
        const end = entryOf(file, name, await handle.stat())
        if (end.identity !== target.identity || end.size < previous.size ||
            (end.size === previous.size && !sameFile(end, previous))) return null
        previous = end
        if (end.size > offset) {
          // A complete JSON record without a trailing LF must still be
          // separated from the next record when the writer resumes.
          const boundary = new Uint8Array(2)
          if (!offset || (await handle.read(boundary, 0, 2, offset - 1)).bytesRead !== 2 ||
              (boundary[0] !== 10 && boundary[1] !== 10 && boundary[1] !== 13)) return null
          offset = await readRecords(handle, cursor, offset, end.size)
        }
        if (cursor.counting.invalidLine) return null
        if (offset < end.size) {
          if (pass + 1 < attempts) await waitForAppend()
          continue
        }
        const tail = await sample(handle, offset, false)
        const head = await sample(handle, offset, true)
        const latest = await describe(file, name)
        if (!latest || latest.identity !== end.identity || latest.size < end.size) return null
        if (sameFile(latest, end)) return snapshot(end, cursor, offset, head, tail)
        if (latest.size === end.size) return null
        previous = latest
      }
      return null
    } finally {
      await handle.close()
    }
  } catch { return null }
}

export async function unchanged(entry: RolloutFileEntry): Promise<boolean> {
  const current = await describe(entry.file, entry.name)
  return !!current && sameFile(entry, current)
}

async function directory(path: string) {
  try { return await readdir(path, { withFileTypes: true }) } catch { return [] }
}

async function describe(file: string, name: string) {
  try {
    const st = await stat(file)
    return st.isFile() ? entryOf(file, name, st) : null
  } catch { return null }
}

async function dayFiles(path: string): Promise<RolloutFileEntry[]> {
  const names = (await directory(path)).filter((d) => d.isFile() && /^rollout-.*\.jsonl$/.test(d.name))
  const files: RolloutFileEntry[] = []
  for (let i = 0; i < names.length; i += 16) {
    const batch = await Promise.all(names.slice(i, i + 16).map(({ name }) => describe(join(path, name), name)))
    for (const entry of batch) if (entry) files.push(entry)
  }
  return files
}

function recentDirs(home: string, daysBack: number, now: number): Set<string> {
  const paths = new Set<string>()
  for (let day = -1; day <= daysBack; day++) {
    const utc = new Date(now)
    utc.setUTCDate(utc.getUTCDate() - day)
    paths.add(join(home, 'sessions', ...utc.toISOString().slice(0, 10).split('-')))
    const date = new Date(now)
    date.setDate(date.getDate() - day)
    paths.add(join(home, 'sessions', String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0')))
  }
  return paths
}

export async function listRecentRollouts(home: string, daysBack: number, now: number) {
  return (await Promise.all([...recentDirs(home, daysBack, now)].map(dayFiles))).flat()
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
}

export async function matchRolloutForWorkspaceAgent(
  params: { workspacePath: string; sessionId?: string | null; stateStartedAt: number; claimedFiles?: ReadonlySet<string> },
  rollouts: readonly RolloutFileEntry[], cache: Cache
): Promise<RolloutCacheEntry | null> {
  const cwd = normalizePath(params.workspacePath)
  const id = params.sessionId?.replace(/^orca_session_id:/, '').trim()
  if (!cwd) return null
  const named = id ? rollouts.filter((e) => e.name.endsWith('-' + id + '.jsonl')) : []
  if (named.length > 1) return null
  let match: RolloutCacheEntry | null = null
  for (const entry of named.length ? named : rollouts) {
    if (params.claimedFiles?.has(entry.file)) continue
    if (id && !named.length && THREAD_SUFFIX.test(entry.name)) continue
    if (!id && entry.mtimeMs < params.stateStartedAt - 60_000) continue
    const sample = await readMeter(entry, cache)
    if (!sample?.meter.meta?.cwd || normalizePath(sample.meter.meta.cwd) !== cwd) continue
    if (id && sample.meter.meta.id !== id) continue
    if (match) return null
    match = sample
  }
  return match
}

export function aggregate(active: RolloutMeter[], rows: RolloutCacheEntry[],
  aliases = '', launches: LaunchExpectations = {}): LocalMetrics {
  const recent = rows.slice(0, HISTORY_LIMIT).map((e) => e.meter)
  const history = rows.flatMap(row => {
    const assessment = strictEvidence(row, aliases, launches)
    return assessment ? [{ meter: row.meter, failure: primaryFailure(row.meter, assessment) }] : []
  }).slice(0, HISTORY_LIMIT)
  function ratio(n: 'cached' | 'output', d: 'input' | 'responseMs', scale: number) {
    const samples = active.some((m) => m[d] > 0) ? active : recent
    const sum = (key: keyof Pick<RolloutMeter, typeof n | typeof d>) => samples.reduce((v, m) => v + m[key], 0)
    return sum(d) ? Math.round(sum(n) * scale / sum(d)) : null
  }
  const failures: LocalMetrics['failures'] = {}
  let passed = 0
  for (const { failure } of history) {
    if (failure === null) passed++
    else failures[failure] = (failures[failure] ?? 0) + 1
  }
  // Use event time within the existing history so touching an old file does
  // not automatically make it the newest session. Never expose a path or ID.
  const samples = [...history].sort((a, b) => b.meter.lastEventAt - a.meter.lastEventAt)
    .slice(0, RECENT_LIMIT).map(({ meter, failure }) => {
      const start = Date.parse(meter.meta?.timestamp ?? '')
      const reason: ComplianceReason | null = failure === 'fewUsers' && meter.rounds < PIRTEN_LIMITS.minRounds
        ? 'fewBoth' : failure
      return { startedAt: start > 0 && start <= meter.lastEventAt ? start : null, reason }
    })
  const speed = ratio('output', 'responseMs', 10_000)
  return { cachePct: ratio('cached', 'input', 100), tokensPerSecond: speed === null ? null : speed / 10,
    passed, total: history.length, failures, samples }
}

const THREAD_SUFFIX = /-([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl$/i
const MAX_INCOMPLETE = 128

// Revisit recent files, active threads, history and a bounded set of unfinished
// rollouts. Rotate through older folders so deleted archives can leave the index.
export class RolloutIndex {
  readonly cache: Cache = new Map()
  private files = new Map<string, RolloutFileEntry>()
  private folders = new Map<string, number>()
  private byName = new Map<string, Set<string>>()
  private threads = new Map<string, Set<string>>()
  private readonly origins = new Map<string, { identity: string; cwd: string; cli: boolean }>()
  private historyDirty = true
  private previousLive = ''
  private previousAliases = ''
  // When strict samples are sparse, do not reparse every archived general
  // log on each live-set change. File replacement drops its WeakMap key.
  private nonStrict = new WeakMap<RolloutFileEntry, { thread: string; id: string }>()
  private changed = new Set<string>()
  private tracked = new Set<string>()
  private readonly retryDirs = new Set<string>()
  private archiveCursor = 0
  private initialized = false
  private history: RolloutCacheEntry[] = []
  private saved = ''
  private home = ''

  restore(records: unknown): void {
    if (!Array.isArray(records)) return
    for (const row of records.slice(0, 2 * HISTORY_LIMIT) as SavedEntry[]) {
      // v10 binds stage evidence to the invocation, overlapping checks and final receipts.
      // Older caches must be reparsed before use.
      if (row?.schema !== 10 || !Number.isInteger(row.head) || !Number.isInteger(row.tail) ||
          !Number.isFinite(row.ctimeMs) || !(row.data?.meta?.id || row.data?.meta?.sessionId) ||
          !row.state?.closed || !Number.isSafeInteger(row.offset) || row.offset <= 0 || row.offset !== row.size) continue
      const facts = row.data.runtime
      if (facts !== undefined && (!facts || !Array.isArray(facts.models) || facts.models.length > 32 ||
          facts.models.some(m => !modelName(m)) || (facts.model !== undefined && !modelName(facts.model)) ||
          (facts.effort !== undefined && !runtimeEffort(facts.effort)))) continue
      const prior = facts?.previousSelection
      if (prior !== undefined && (!modelName(prior?.model) ||
          (prior.effort !== undefined && !runtimeEffort(prior.effort)))) continue
      if (!Array.isArray(row.pending)) continue
      const { data, state, pending, ...entry } = row
      const cursor = { ...data, counting: { ...state, pending: new Map(pending), userSources: new Set<never>() } }
      this.cache.set(entry.file, snapshot(entry, cursor, row.offset, row.head, row.tail))
    }
  }

  private forgetFile(file: string): void {
    const id = this.files.get(file)?.name.match(THREAD_SUFFIX)?.[1]
    if (id) {
      const paths = this.threads.get(id)
      paths?.delete(file)
      if (!paths?.size) this.threads.delete(id)
    }
    this.origins.delete(file)
    this.files.delete(file)
    this.byName.get(dirname(file))?.delete(file)
    // A replacement can arrive in the same directory timestamp tick as
    // deletion. Force one more membership read even for an archived day.
    this.retryDirs.add(dirname(file))
    this.cache.delete(file)
    this.changed.delete(file)
    this.tracked.delete(file)
    this.historyDirty = true
  }

  private async indexDay(dir: string, force = false): Promise<boolean> {
    const modified = await stat(dir).then((s) => s.mtimeMs, () => -1)
    if (!force && modified === this.folders.get(dir)) return false
    const entries = modified < 0 ? [] : await dayFiles(dir)
    const old = this.byName.get(dir) ?? new Set<string>()
    const paths = new Set(entries.map((e) => e.file))
    for (const file of old) if (!paths.has(file)) this.forgetFile(file)
    if (modified < 0) {
      this.folders.delete(dir)
      this.byName.delete(dir)
      return true
    }
    this.folders.set(dir, modified)
    this.byName.set(dir, paths)
    for (const entry of entries) {
      const id = entry.name.match(THREAD_SUFFIX)?.[1]
      if (id) {
        const paths = this.threads.get(id) ?? new Set<string>()
        paths.add(entry.file)
        this.threads.set(id, paths)
      }
      this.updateFile(entry)
    }
    return true
  }

  private updateFile(next: RolloutFileEntry): void {
    const old = this.files.get(next.file)
    if (old && sameFile(old, next)) return
    this.files.set(next.file, next)
    this.changed.add(next.file)
  }

  private async discover(root: string, depth = 0): Promise<void> {
    for (const dir of await directory(root)) {
      if (!dir.isDirectory() || !(depth === 0 ? /^\d{4}$/ : /^\d\d$/).test(dir.name)) continue
      const path = join(root, dir.name)
      if (depth === 2) await this.indexDay(path)
      else await this.discover(path, depth + 1)
    }
  }

  async scan(home: string, days: number, now: number, sessions: Set<string>) {
    if (this.home && this.home !== home) {
      this.cache.clear()
      this.origins.clear()
      this.files.clear()
      this.folders.clear()
      this.byName.clear()
      this.threads.clear()
      this.tracked.clear()
      this.changed.clear()
      this.retryDirs.clear()
      this.history = []
      this.historyDirty = true
      this.initialized = false
    }
    this.home = home
    const recent = recentDirs(home, days, now)
    if (!this.initialized) await this.discover(join(home, 'sessions'))
    const retry = new Set(this.retryDirs)
    const dirs = new Set([...recent, ...retry])
    this.retryDirs.clear()
    const archive = this.initialized ? [...this.folders.keys()].filter((dir) => !recent.has(dir)) : []
    const revisit = archive.length ? archive[this.archiveCursor++ % archive.length] : undefined
    if (revisit) dirs.add(revisit)
    const refreshed = new Set<string>()
    const missing = this.initialized && [...sessions].some((id) => !this.threads.has(id))
    await Promise.all([...dirs].map(async (dir) => {
      if (await this.indexDay(dir, dir === revisit || retry.has(dir) || (missing && recent.has(dir)))) {
        refreshed.add(dir)
      }
    }))
    const candidates = new Set([...recent].flatMap((dir) => [...(this.byName.get(dir) ?? [])]))
    // Directory timestamps do not change on append, even for a formerly
    // completed UUID outside the retained 50.
    const watch = new Set([...this.tracked, ...candidates])
    for (const row of this.history) watch.add(row.file)
    for (const id of sessions) for (const path of this.threads.get(id) ?? []) {
      candidates.add(path)
      watch.add(path)
    }
    if (this.initialized) {
      const watched = [...watch].filter((file) => !refreshed.has(dirname(file)))
      for (let i = 0; i < watched.length; i += 16) {
        await Promise.all(watched.slice(i, i + 16).map(async (file) => {
          const prev = this.files.get(file)
          if (!prev) return
          const next = await describe(file, prev.name)
          if (next) this.updateFile(next)
          else this.forgetFile(file)
        }))
      }
    }
    this.initialized = true
    return [...candidates].map((path) => this.files.get(path))
      .filter((e): e is RolloutFileEntry => !!e).sort((a, b) => b.mtimeMs - a.mtimeMs)
  }

  // Windows may keep mtime frozen while the writer holds the file open.
  // Read just enough of each header to exclude unrelated workspaces and Chat
  // before parsing CLI candidates. The full parser still checks the real header.
  async cliRows(files: RolloutFileEntry[], paths: Set<string>) {
    const rows: RolloutCacheEntry[] = []
    if (!paths.size) return rows
    for (const f of files) {
      let origin = this.origins.get(f.file)
      if (origin?.identity !== f.identity) {
        const meta = this.cache.get(f.file)?.identity === f.identity ? this.cache.get(f.file)?.meter.meta : null
        let cwd = meta?.cwd, cli = !meta?.subagent && meta?.source !== 'other'
        if (!meta) {
          const handle = await open(f.file, 'r').catch(() => null)
          if (!handle) continue
          try {
            const bytes = new Uint8Array(Math.min(256 * 1024, f.size))
            const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
            const end = bytes.subarray(0, bytesRead).indexOf(10)
            if (end < 0 && bytesRead !== f.size) continue
            const header = JSON.parse(new TextDecoder().decode(bytes.subarray(0, end < 0 ? bytesRead : end)))
            if (header.type !== 'session_meta') continue
            cwd = header.payload.cwd
            cli = header.payload.source == null || header.payload.source === 'cli'
          } catch { continue } finally { await handle.close() }
        }
        if (!cwd || typeof cwd !== 'string') continue
        origin = { identity: f.identity, cwd: normalizePath(cwd), cli }
        this.origins.set(f.file, origin)
      }
      if (!origin.cli || !paths.has(origin.cwd)) continue
      const row = await readMeter(f, this.cache)
      const meta = row?.meter.meta
      if (row && meta?.id && meta.cwd && !meta.subagent && meta.source !== 'other' &&
          paths.has(normalizePath(meta.cwd))) rows.push(row)
    }
    return rows
  }

  // Head/tail sampling is a polling optimization. Before an external action,
  // parse from byte zero once so an in-place middle rewrite cannot authorize
  // a send, even if the size, timestamps or sampled windows are misleading.
  async confirmForAction(target: RolloutCacheEntry): Promise<boolean> {
    const fresh = await readMeter(target, new Map())
    if (!fresh || !sameFile(fresh, target) || !await unchanged(fresh)) return false
    const evidence = ({ meter: m, cursor: { counting: c } }: RolloutCacheEntry) => [
      m.meta?.id, m.meta?.cwd, m.meta?.source, m.meta?.subagent, m.meta?.sessionId, m.meta?.timestamp,
      c.launchId, c.readOnlyAudit, c.taskAt, c.completedAt, m.userTurns, m.userRoles, m.instructionRoles, m.programTools, m.runtime?.pirten, c.completedTask, c.grantTask, c.grantMarker, c.previousGrant, c.grantConflict, c.unauthorizedInput, c.grantTurn, c.launchTurn, c.launchTask, c.guardTask, c.guardMarker, c.closedTask, c.work,
      m.brakeTurns, m.rounds, m.context, m.toolCalls, m.unmatchedTools,
      m.ended, m.compacted, m.failed, m.turnFailure, m.interrupted, m.abnormal,
      m.runtime?.model, m.runtime?.effort, m.runtime?.previousSelection, m.runtime?.models, m.runtime?.overflow,
      m.runtime?.nonXhigh, m.runtime?.effortChanged, m.runtime?.lastEffort, m.runtime?.turnId,
      c.closedGuard, c.followupTo, c.followupAt, c.lastTaskId, c.completedBeforeStart, c.completedLaunch, c.userTask, c.awaitingSnapshot, c.pendingTokens, c.closed, c.invalidLine
    ]
    if (completeRollout(fresh) && JSON.stringify(evidence(fresh)) === JSON.stringify(evidence(target))) return true
    if (this.cache.get(target.file) === target) {
      this.cache.set(target.file, fresh)
      const indexed = this.files.get(target.file)
      if (indexed) this.nonStrict.delete(indexed)
      this.historyDirty = true
    }
    return false
  }

  async metrics(liveIds: Set<string>, active: RolloutMeter[], aliases = '',
    launches: LaunchExpectations = {}): Promise<LocalMetrics> {
    const seen = new Set(liveIds)
    for (const { meta } of active) {
      if (meta?.sessionId && !meta.subagent) seen.add(meta.sessionId)
    }
    if (aliases !== this.previousAliases) {
      this.nonStrict = new WeakMap()
      this.previousAliases = aliases
    }
    const live = JSON.stringify([[...seen].sort(), aliases, launches])
    if (this.previousLive !== live) this.historyDirty = true
    this.previousLive = live
    // A growing live thread cannot change the last 50 completed sessions.
    // Only invalidate the historical order on a new file, a completion or a rewrite.
    for (const path of this.changed) {
      const id = this.cache.get(path)?.meter.meta?.id
      if (!id || !liveIds.has(id)) this.historyDirty = true
    }
    this.changed.clear()
    if (!this.historyDirty) return this.summarize(liveIds, active, aliases, launches)
    this.historyDirty = false
    this.tracked.clear()
    const history: RolloutCacheEntry[] = []
    let strictCount = 0
    const ordered = [...this.files.values()].sort((a, b) => b.mtimeMs - a.mtimeMs)
    for (const file of ordered) {
      if (strictCount === HISTORY_LIMIT) break
      const skip = history.length >= HISTORY_LIMIT && this.nonStrict.get(file)
      if (skip) {
        seen.add(skip.thread)
        seen.add(skip.id)
        continue
      }
      const row = await readMeter(file, this.cache)
      if (!row) {
        if (this.tracked.size < MAX_INCOMPLETE) this.tracked.add(file.file)
        this.historyDirty = true
        continue
      }
      const m = row.meter
      const meta = m.meta
      // A child may share session_id with its parent. Never let it claim the
      // parent slot, even if its file was modified more recently.
      if (meta?.subagent) {
        this.tracked.delete(file.file)
        continue
      }
      // Keep watching an incomplete header, a rejected first request or an
      // open thread. A subsequent append can turn any of these into a sample.
      const finished = row.cursor.counting.closed && completeRollout(row) && m.rounds > 0 && m.userTurns > 0
      if (!finished && this.tracked.size < MAX_INCOMPLETE) this.tracked.add(file.file)
      const id = meta?.sessionId || meta?.id
      if (!id) continue
      const thread = meta?.id || id
      const duplicate = seen.has(thread) || seen.has(id)
      // The newest copy wins even if still open or only partially written.
      seen.add(thread)
      seen.add(id)
      if (finished && !duplicate) {
        // Retain the newest performance window plus any additional strict
        // history needed to fill its independent quota. Persist the union.
        const strict = strictEvidence(row, aliases, launches)
        if (!strict && !row.cursor.counting.launchId && sameFile(file, row)) {
          this.nonStrict.set(file, { thread, id })
        }
        if (strict) strictCount++
        if (strict || history.length < HISTORY_LIMIT) history.push(row)
      }
    }
    this.history = history
    return this.summarize(liveIds, active, aliases, launches)
  }

  private summarize(liveIds: Set<string>, active: RolloutMeter[], aliases: string,
    launches: LaunchExpectations): LocalMetrics {
    const retain = new Set(this.history.map((e) => e.file))
    for (const [file, row] of this.cache) {
      if (!retain.has(file) && !this.tracked.has(file) && !liveIds.has(row.meter.meta?.id ?? '')) {
        this.cache.delete(file)
      }
    }
    return aggregate(active, this.history, aliases, launches)
  }

  async persist(write: (rows: SavedEntry[]) => Promise<void>): Promise<void> {
    const signature = JSON.stringify(this.history.map((r) => [r.file, r.identity, r.size, r.mtimeMs, r.ctimeMs, r.head, r.tail]))
    if (signature === this.saved) return
    const rows = this.history.map((r) => {
      const { userSources: _, shell: _shell, pending, ...state } = r.cursor.counting
      return { schema: 10 as const, file: r.file, name: r.name, size: r.size, identity: r.identity, mtimeMs: r.mtimeMs,
        ctimeMs: r.ctimeMs, offset: r.offset, head: r.head, tail: r.tail, data: r.meter, state, pending: [...pending.entries()] }
    })
    await write(rows)
    this.saved = signature
  }
}
