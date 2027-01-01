import { digest, type Requirement } from './check-command'
import { handle, type BatchItem } from './check-invocation'
import { fields, literal, type Fields } from './check-literal'
import { unfinishedCommand } from './background'

function body(output: unknown) {
  if (typeof output !== 'string' || !output || output.length > 65536) return
  return output.trim().replace(/^Script completed\r?\n(?:Wall time: [^\r\n]+\r?\n)?Output:\s*/, '')
}

function conflict(obj: Fields, running = false) {
  return !!(obj.isError || obj.error || obj.failed || obj.cancelled || obj.canceled || obj.timed_out || obj.timedOut ||
    obj.truncated || obj.interrupted || obj.signal || obj.ok === false || obj.success === false ||
    obj.sessionId != null || obj.running === true && !running || obj.completed === false && !running ||
    obj.status != null && (typeof obj.status !== 'string' ||
      !(running ? /^(running|pending)$/i : /^(completed|exited|ok|success|succeeded)$/i).test(obj.status)) ||
    ['exit_code', 'exitCode', 'returncode'].some(k => k in obj && (running ? obj[k] !== null : obj[k] !== 0)))
}

function terminal(output: unknown) {
  const text = body(output)
  if (!text) return
  if (text.startsWith('{')) {
    const obj = literal(text)
    if (!fields(obj) || obj.metadata != null && !fields(obj.metadata)) return
    const meta = fields(obj.metadata) ? obj.metadata : {}
    const session = handle(obj.session_id)
    if (obj.session_id != null && !session || meta.session_id != null || conflict(obj, !!session) || conflict(meta, !!session)) return
    if (!session && obj.exit_code !== 0 && meta.exit_code !== 0 && obj.exitCode !== 0) return
    if ('result' in obj || 'content' in obj) return
    const streams = [obj.output, obj.stdout, obj.stderr, meta.output, meta.stdout, meta.stderr].filter(v => v != null)
    if (streams.some(s => typeof s !== 'string')) return
    return { session, text: streams.join('\n') }
  }
  // Only the leading runner envelope can prove exit. Never rescan stdout for a status header.
  const header = /^(?:Chunk ID: [^\r\n]+\r?\n)?(?:Wall time: [^\r\n]+\r?\n)?(?:Process exited with code 0|exit[_ ]code[ \t]*[:=][ \t]*0|Process running with session ID (\d+))[ \t]*(?:\r?\nOriginal token count: \d+)?(?:\r?\nOutput:[ \t]*)?(?:\r?\n|$)/i.exec(text)
  if (!header || header[1] && !handle(header[1])) return
  return { session: handle(header[1]), text: text.slice(header[0].length) }
}

function clean(s: string) {
  return s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r\n?/g, '\n')
}

function failure(text: string) {
  return unfinishedCommand(text) ||
    /\b(?:not|never|no|would|could)\s+(?:pass(?:ed)?|ok|success)\b/i.test(text) ||
    /(?:^|[\s:])(?:FAIL(?:ED)?|ERROR|FATAL|CANCELLED|ABORTED)(?:[ \t]+\([^()\n]*\))?[ \t]*[!.]?[ \t]*$|^\s*(?:command|process|test run) (?:was )?(?:cancelled|aborted|timed out)\b/im.test(text.replace(/\b0 (?:tests? )?(?:failed|errors?|cancelled)\b/gi, '')) ||
    /(?:^|\s)(?:[1-9]\d* failing|0 passing)\b|"(?:status|state)"\s*:\s*"(?:failed|error|cancelled|running|aborted)"|"(?:success|ok)"\s*:\s*false/i.test(text) ||
    /(?:output (?:was )?truncated|truncated output|\[truncated[:\]]|\d+ (?:lines?|tokens?|characters?|chars?|bytes?) truncated|bytes omitted|timed out|time limit exceeded|build fail(?:ed|ure)|test result:\s*failed|tests? (?:did not pass|not passed|failed to run)|assertion(?:error| failed)|traceback \(most recent call last\))/i.test(text) ||
    /^[ \t]*(?:not ok\b|(?:FAIL(?:ED|URE)?|ERROR|FATAL)\b(?!\s*[:=]\s*0\b)|# (?:fail|cancelled) [1-9]|\[(?:ERROR|FAIL(?:ED)?)\]|✖|× )/im.test(text) ||
    /\b[1-9]\d*\s+(?:tests?\s+)?(?:failed|failures?|errors?|cancelled|not run)\b|\b(?:failed|fail(?:ure)?s?|errors?|cancelled|not run)["']?\s*[:=]\s*[1-9]/i.test(text) ||
    /(?:^|[\s:])(?:tests?|checks?|smoke|suite|verification)\s+(?:has\s+)?failed\b/i.test(text.replace(/\b0 tests? failed\b/gi, '')) ||
    /\bexit(?:ed with)?[_ ]code["']?\s*[:=]?\s*-?[1-9]|"(?:isError|timed_out|cancelled)"\s*:\s*true|"(?:ok|success)"\s*:\s*false/i.test(text) ||
    /(?:失败|错误|未通过)\s*[:：=]?\s*[1-9]|[1-9]\d*\s*(?:项|个)?(?:用例|测试)?(?:失败|错误|未通过)|(?:测试|检查|验证)(?:失败|未通过)(?![：:\s]*0)/.test(text)
}

// Fold positive evidence only after inspecting every failure and empty-run signal.
function evidence(raw: string, kind: Requirement): number {
  let text = clean(raw)
  if (failure(text)) return -1
  if (kind === 'go' && /^[ \t]*ok[ \t]+\S+[ \t]+(?:[\d.]+s|\(cached\))[ \t]*$/m.test(text))
    text = text.replace(/^.*\[(?:no test files|no tests to run)\].*$/gm, '')
  if (kind === 'rust' && /test result: ok\.\s+[1-9]\d* passed/i.test(text))
    text = text.replace(/^\s*(?:running 0 tests|test result: ok\.\s+0 passed; 0 failed.*)$/gmi, '')
  if (/\b(?:ran 0 tests?|no tests? (?:were |are )?(?:ran|run|collected|executed|found|available|to run|files|discovered|selected|matched|exist|detected)|collected 0 items|tests run:\s*0|0 (?:(?:tests?|checks?|assertions?) )?(?:passed|ran|selected|executed)|(?:running|found) 0 tests?|tests? (?:are |were )?skipped|all (?:tests? )?skipped|empty test suite|nothing to test)\b/i.test(text) ||
      /^\s*# (?:tests|pass) 0\b|\b(?:passed|total tests|tests run|total)["']?\s*[:=]\s*0\b|(?:没有|未发现|未运行|未执行|未找到|跳过全部)(?:任何)?(?:测试|用例)/im.test(text)) return -1
  // Match complete Chinese counters in either order. “未通过：0” is a zero failure count.
  if (/(?:^|[^\d])0[ \t]*(?:项|个)[ \t]*(?:测试|用例|检查)?[ \t]*通过|(?:^|[^未])(?:通过|执行|运行)[ \t]*(?:[:：=][ \t]*0(?!\d)|0[ \t]*(?:项|个))|(?:全部|所有)(?:测试|用例)?(?:均)?(?:已)?跳过/.test(text)) return -1
  const unittest = /\bRan (\d+) tests?\b[^\n]*\n\s*OK \(skipped=(\d+)\)/i.exec(text)
  if (unittest && +unittest[1] <= +unittest[2]) return -1
  if (/\b(?:no matching tests|no test cases|no test is available|test suite is empty|dry run only|no tests? (?:to execute|to be run)|all tests? (?:were )?skipped)\b/i.test(text)) return -1
  for (const [, ran, skipped] of text.matchAll(/Tests run:\s*(\d+)[^\n]*?Skipped:\s*(\d+)/gi))
    if (+ran <= +skipped) return -1
  for (const [, passed, total] of text.matchAll(/\b(\d+)(?:[ \t]*\/[ \t]*|[ \t]+of[ \t]+)(\d+)\s+(?:(?:tests?|checks?|assertions?)\s+)?passed\b/gi))
    if (+passed === 0 || +passed !== +total || !Number.isSafeInteger(+total)) return -1
  const count = /\b[1-9]\d* (?:checks? |tests? |assertions? )?passed\b|\bpassed["']?\s*[:=]\s*[1-9]|^# pass [1-9]|\bRan [1-9]\d* tests?\b[\s\S]*^OK\b|100% tests passed, 0 tests failed out of [1-9]|[1-9]\d*[ \t]*(?:项|个)[ \t]*(?:测试|用例|检查)?[ \t]*通过|(?:^|[\s，,；;])通过[ \t]*[:：=][ \t]*[1-9]\d*/im.test(text)
  if (!count && /\b[1-9]\d* (?:skipped|deselected|pending|ignored)\b/i.test(text)) return -1
  if (/\b(?:tests?|checks?|assertions?)["']?\s*[:=]\s*0\b|\b(?:0 (?:tests?|checks?) (?:run|found)|no test cases|did not run any tests|tests? disabled|all tests were skipped)\b/i.test(text)) return -1
  if (count) return 2
  if (/^\s*(?:[\w.-]+[ :]+){0,5}(?:OK|PASS(?:ED)?|SUCCESS)\s*[:(-]\s*[1-9]\d*\s+(?:tests?|cases?|checks?|assertions?)\s*\)?[.!]?\s*$/im.test(text)) return 2
  if (/^\s*(?:(?:[\w.-]+[ :]+){0,5}(?:OK|PASS(?:ED)?|SUCCESS)(?:[!.]|[ :]+\d+ (?:checks?|tests?) passed)?|(?:[\u4e00-\u9fff]*)(?:测试|检查|验证)通过(?:[，。！].*)?)\s*$/im.test(text)) return 1
  return 0
}

function enough(kind: Requirement, score: number) {
  return score >= (kind === 'counted' ? 2 : kind === 'named' ? 1 : 0)
}

export function checkResult(output: unknown, kind: Requirement, previous = 0) {
  const receipt = terminal(output)
  if (!receipt) return { passed: false }
  const score = evidence(receipt.text, kind)
  // Never join or persist raw chunks. A cut line could hide a failure across reads.
  const tail = receipt.text.split(/\r?\n/).pop() ?? ''
  const partial = receipt.session && !!tail.trim() && evidence(tail, kind) <= 0
  const combined = score < 0 || previous < 0 || partial ? -1 : Math.max(previous, score)
  return { session: receipt.session, score: combined, passed: !receipt.session && enough(kind, combined) }
}

function mcpText(output: unknown) {
  const raw = body(output)
  if (!raw || !/^[{[]/.test(raw)) return raw
  const data = literal(raw)
  if (fields(data) && (conflict(data) || data.session_id != null)) return
  const blocks = fields(data) ? data.content : data
  if (!Array.isArray(blocks) || !blocks.length || !blocks.every(b => fields(b) && b.type === 'text' && typeof b.text === 'string')) return
  return blocks.map(b => b.text).join('\n')
}

export function batchPassed(output: unknown, items: BatchItem[]) {
  const text = clean(mcpText(output) ?? '').trim()
  const [first, ...lines] = text.split('\n')
  const header = /^Checks:\s*(\d+)\/(\d+) passed(?: \(wall: [\d.]+(?:ms|s)\))?$/.exec(first)
  if (!header || +header[1] !== items.length || +header[2] !== items.length || !items.length) return false
  const detail = lines.join('\n').trim()
  if (!detail) return items.every(item => enough(item.kind, 0))
  if (/^Checks:|^.*\[(?:FAIL|SKIP|TIMEOUT|NOT RUN)\b/im.test(detail)) return false
  const rows = detail.split(/^(?=## \[|- \[)/m)
  if (rows.length !== items.length) return false
  return rows.every((raw, i) => {
    const row = raw.trim()
    const full = /^## \[PASS\] [^\n]+ \([\d.]+(?:ms|s)\)\n\$ ([^\n]+)(?:\n|$)/.exec(row)
    const compact = /^- \[PASS [\d.]+(?:ms|s)\] [^\n]+ \(\x60([^\x60\n]+)\x60\):[ \t]*/.exec(row)
    const match = full ?? compact
    const item = items[i]
    if (!match || digest(match[1]) !== item.hash || !full && !enough(item.kind, 0)) return false
    const rest = row.slice(match[0].length)
    return !/^\$ /m.test(rest) && enough(item.kind, evidence(rest, item.kind))
  })
}

export function editSucceeded(output: unknown) {
  const text = mcpText(output)
  if (text && !failure(text) && /^(?:Success\. Updated the following files|Applied edits to [1-9])/im.test(text)) return true
  const raw = body(output)
  const data = raw && literal(raw)
  return fields(data) && !conflict(data) && data.session_id == null && data.success === true
}
