// Static recognition only. No process launch, environment lookup or workspace probing.
import { createHash } from 'node:crypto'

export type Requirement = 'known' | 'go' | 'rust' | 'named' | 'counted'
export type Command = { kind: Requirement | 'compile' | 'read' | 'edit' | 'reject'; build?: string }
const reject: Command = { kind: 'reject' }
const known: Command = { kind: 'known' }
const read: Command = { kind: 'read' }
const named: Command = { kind: 'named' }
const counted: Command = { kind: 'counted' }
export const digest = (text: string) => createHash('sha256').update(text).digest('hex')

const leaf = (s: string) => s.split(/[\\/]/).pop() ?? ''
const binName = (s: string) => leaf(s).toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '')
const normalize = (s: string) => s.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
const environment = /^(?:CI|PYTHONPATH|PYTHONUTF8|PYTHONDONTWRITEBYTECODE|PYTHONIOENCODING|NODE_ENV|GOOS|GOARCH|CGO_ENABLED|RUST_BACKTRACE|LANG|LC_ALL|TZ|NO_COLOR|FORCE_COLOR|JAVA_HOME|DOTNET_ENVIRONMENT)$/i

function words(command: string): string[] | undefined {
  // A semicolon is legal only after a literal PowerShell environment assignment.
  let rest = command.trim()
  const assignment = /^(?:(\$env:)([a-z_]\w*)\s*=\s*|([a-z_]\w*)=)(?:'[^'$%;&]*'|"[^"$%;&]*"|[\w./:\\-]+)(?:\s*;\s*|\s+)/i
  if (/^env\s+/.test(rest)) rest = rest.slice(3).trimStart()
  for (let i = 0; ; i++) {
    const m = assignment.exec(rest)
    if (!m) break
    if (i >= 16 || !environment.test(m[2] ?? m[3]) || !!m[1] !== m[0].includes(';')) return
    rest = rest.slice(m[0].length)
  }
  if (/^["'][^"'\\/]*["'](?:\s|$)/.test(rest)) return
  rest = rest.replace(/^&\s+/, '')
  if (!rest || /[;&$%#^]/.test(rest)) return
  const args: string[] = []
  const part = /(?:"([^"]+)"|'([^']+)'|([^\s"'(){}]+))(?:\s+|$)/y
  while (part.lastIndex < rest.length) {
    const m = part.exec(rest)
    if (!m || args.length >= 512 || m[1]?.endsWith('\\') || m[2]?.endsWith('\\')) return
    args.push(m[1] ?? m[2] ?? m[3])
  }
  return args
}

// Compare whole flags after separator normalization, including --flag=value.
// Short options that change meaning across runtimes are checked in their own branch.
const nonExecuting = new Set([
  'help', 'version', 'helpextra', 'collectonly', 'co', 'dryrun', 'dry', 'noexecute', 'noexec',
  'list', 'listonly', 'listtests', 'listtest', 'listtestfiles', 'listtestnamesonly', 'listtags',
  'listfiles', 'listfilesonly', 'listreporters', 'listtargets', 'showconfig', 'printconfig',
  'showonly', 'showsettings', 'fixtures', 'fixturespertest', 'setupplan', 'setuponly',
  'testonly', 'testlisttests', 'testlist', 'testdryrun', 'gtestlisttests', 'printonly', 'justprint',
  'notests', 'notest', 'passwithnotests', 'allowemptytestsuite', 'allownotests', 'allowempty',
  'ignorefailures', 'ignoreerrors', 'ignoretestfailures', 'ignoretestfailure', 'ignorescripts',
  'failnever', 'exitzero', 'ifpresent', 'norun', 'skiptests', 'skiptest', 'skipall', 'excludetask',
  'whatif', 'noverify', 'preview', 'plan', 'nobail', 'printcommands', 'buildplan',
  'skipbuild', 'testlistonly', 'noerroronunmatchedpattern', 'noerroronunmatchedtest'
])

function skipped(args: string[]) {
  return args.some(a => {
    const flag = a.split(/[=:]/, 1)[0].toLowerCase().replace(/[-_]/g, '')
    return a === '-V' || /^(?:-h|\/\?|--?\?|\/help|-fn)$/i.test(a) ||
      a.startsWith('-') && nonExecuting.has(flag) ||
      /^-D(?:maven\.test\.(?:skip|failure\.ignore)|skipTests|skipITs|testFailureIgnore|skip\.tests)(?:=|$)/i.test(a) ||
      /^(?:@|--%|--eval\b|--print(?:=|$)|--command\b|--encodedcommand\b)/i.test(a)
  })
}

function entry(file: string | undefined, ext?: RegExp): Command {
  if (!file || file.startsWith('-') || (ext && !ext.test(file))) return reject
  const stem = ext ? leaf(file).replace(/\.[^.]+$/, '') : leaf(file)
  const tokens = stem.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').split(/[\s._-]+/)
  if (tokens.some(t => /^(?:echo|print|noop|dryrun|fake|help|list|skip)$/i.test(t))) return reject
  if (tokens.some(t => /^(?:test[s]?|specs?|smoke|verify|checks?|suite|selftest|unittest|validate|regression|integration|e2e)$/i.test(t))) return named
  return /(?:^|[\\/])(?:tests?|specs?|smoke)[\\/]/i.test(file) ? counted : reject
}

// Consume only options with known arity, never look for a runner in arbitrary arguments.
function options(args: string[], switches: RegExp, values: RegExp) {
  while (args[0]?.startsWith('-')) {
    const opt = args.shift()!
    if (opt === '--') break
    if (switches.test(opt)) continue
    if (!values.test(opt.split('=')[0])) return false
    const value = opt.includes('=') ? opt.slice(opt.indexOf('=') + 1) : args.shift()
    if (!value || value.startsWith('-')) return false
  }
  return true
}

function python(bin: string, args: string[]): Command {
  if (bin === 'py' && /^-3(?:\.\d+)?$/.test(args[0])) args.shift()
  while (args.length) {
    const arg = args.shift()!
    if (arg === '-m') {
      const module = args.shift() ?? ''
      if (/^(?:pytest|unittest|mypy|ruff)$/.test(module)) return classify([module, ...args])
      return /^[\w.]+$/.test(module) ? entry(module.replace(/\./g, '/')) : reject
    }
    if (/^-[bBdEIOPqRsSuvx]+$/.test(arg) || /^-[WX].+/.test(arg)) continue
    if ((arg === '-W' || arg === '-X') && args.length) { args.shift(); continue }
    return entry(arg, /\.py$/i)
  }
  return reject
}

function java(args: string[]): Command {
  while (args[0]?.startsWith('-')) {
    const flag = args.shift()!
    if (flag === '-jar') return entry(args[0], /\.jar$/i)
    if (/^-(?:ea|enableassertions|esa|D[\w.-]+=.+|Xm[sx]\w+)$/.test(flag)) continue
    if (/^--(?:class-path|module-path|source)=.+$/.test(flag)) continue
    if (!/^(?:-cp|-classpath|--class-path|--source|--module-path)$/.test(flag) ||
        !args[0] || args.shift()!.startsWith('-')) return reject
  }
  const main = args[0] ?? ''
  if (/\.java$/i.test(main)) return entry(main, /\.java$/i)
  return /^[\w.]+$/.test(main) ? entry(main.replace(/\./g, '/')) : reject
}

function compiler(bin: string, args: string[], next?: string[]): Command {
  if (args.some(a => /^(?:-c|-S|-E|-fsyntax-only|\/c|\/E|\/EP|\/P|--emit(?:=|$)|-###)$/i.test(a))) return reject
  if (bin === 'javac') {
    const source = args.filter(a => /\.java$/.test(a))
    if (!source.length) return reject
    if (!next) return { kind: 'compile', build: digest('javac:' + args.join('\0')) }
    if (binName(next[0]) !== 'java') return reject
    const run = next.slice(1)
    const dest = args.indexOf('-d')
    const cp = run.findIndex(a => /^(?:-cp|-classpath|--class-path)$/.test(a))
    if (dest >= 0 && (cp < 0 || !args[dest + 1] || normalize(args[dest + 1]) !== normalize(run[cp + 1] ?? ''))) return reject
    const outcome = java(run)
    return source.some(s => leaf(s).slice(0, -5) === run[0]?.split('.').pop()) ? outcome : reject
  }
  const rust = bin === 'rustc'
  if (!args.some(a => (rust ? /\.rs$/ : /\.(?:c|cpp|cxx|cc|c\+\+)$/i).test(a))) return reject
  if (!next) return { kind: 'compile', build: digest(bin + ':' + args.join('\0')) }
  const outputs = args.flatMap((a, i) => {
    if (a === '-o' || /^\/Fe:?$/i.test(a)) return [args[i+1]]
    return /^(?:-o.|\/Fe.+)/.test(a) ? [a.replace(/^(?:-o|\/Fe:?)/, '')] : []
  })
  if (outputs.length !== 1 || !outputs[0] || !/[\\/]/.test(next[0]) ||
      normalize(outputs[0]) !== normalize(next[0]) || skipped(next.slice(1))) return reject
  if (rust && args.includes('--test')) return counted
  return entry(next[0], /\.exe$/i.test(next[0]) ? /\.exe$/i : undefined)
}

function classify(argv: string[], next?: string[], depth = 0): Command {
  if (!argv.length || depth > 2) return reject
  const [exe, ...args] = argv
  const bin = binName(exe)
  if (skipped(args) || next && skipped(next.slice(1))) return reject
  if (/^(?:javac|rustc|cc|gcc|clang|c\+\+|g\+\+|clang\+\+|cl)$/.test(bin)) return compiler(bin, args, next)
  if (next) {
    // Both steps must be checks and the second must actually exercise a test target.
    const build = /^(?:go|cargo|dotnet)$/.test(bin) && args[0] === 'build' ||
      /^(?:npm|pnpm|yarn|bun)$/.test(bin) && (args[0] === 'run' ? args[1] : args[0]) === 'build'
    if (!build || classify(argv).kind !== 'known' || binName(next[0]) !== bin ||
        (next[1] === 'run' ? next[2] : next[1]) !== 'test') return reject
    return classify(next)
  }
  if (/^(?:echo|printf|write-output|write-host|cat|type|get-content|ls|dir|rg|pwd|grep|head|tail|findstr|test)$/.test(bin)) return read
  if (bin === 'git') {
    if (args[0] === 'diff' && args[1] === '--check' && !args.some(a => /^--(?:no-check|no-index|output|quiet)/.test(a))) return known
    return /^(status|diff|log|show|ls-files|rev-parse)$/.test(args[0]) ? read : reject
  }
  if (bin === 'orca') return args[0] === 'plugin' && /^(test|check|validate)$/.test(args[1]) ? known : reject
  if (/^(?:poetry|pipenv|pdm|uv|conda)$/.test(bin)) {
    if (args.shift() !== 'run') return reject
    if (bin === 'conda') {
      if (args[0] === '--no-capture-output') args.shift()
      if (!/^(?:-n|--name|-p|--prefix)$/.test(args.shift() ?? '') || !args[0] || args.shift()!.startsWith('-')) return reject
      if (args[0] === '--no-capture-output') args.shift()
    }
    if (bin === 'uv' && !options(args, /^--(?:frozen|locked|offline|isolated|no-sync|no-project|no-dev|no-config|quiet|verbose)$/,
      /^--(?:project|directory|python|group|extra|with)$/)) return reject
    return classify(args, undefined, depth + 1)
  }
  if (/^(?:python(?:3(?:\.\d+)?)?|py)$/.test(bin)) return python(bin, args)
  if (bin === 'java') return java(args)
  if (bin === 'node' || bin === 'tsx' || bin === 'ts-node') {
    while (args[0]?.startsWith('-')) {
      const flag = args.shift()!
      if (flag === '--test' && bin === 'node')
        return args.some(a => /^-(?:[epcv]|-(?:check|eval|print|test-only|test-list-tests)\b)/.test(a)) ? reject : known
      if (/^--(?:enable-source-maps|no-warnings|experimental-strip-types|experimental-transform-types|transpile-only)$/.test(flag)) continue
      if (/^--(?:import|loader)=(?:tsx|ts-node\/esm)$/.test(flag)) continue
      if (!/^(--import|--loader|-r|--require)$/.test(flag) || !/^(tsx|ts-node\/(?:register|esm))$/.test(args.shift() ?? '')) return reject
    }
    if (/(?:^|[\\/])tsc\.js$/.test(args[0]) && args.includes('--noEmit')) return known
    return entry(args[0], /\.[cm]?[jt]sx?$/i)
  }
  if (/^(?:sh|bash|dash|zsh)$/.test(bin)) {
    while (/^-[eux]+$/.test(args[0])) args.shift()
    return entry(args[0], /\.(?:sh|bash|zsh)$/i)
  }
  if (/^(?:pwsh|powershell)$/.test(bin)) {
    while (/^-(?:NoLogo|NoProfile|NonInteractive)$/i.test(args[0])) args.shift()
    if (/^-(?:f|file)$/i.test(args[0])) args.shift()
    return entry(args[0], /\.ps1$/i)
  }
  if (/^(mvnw?|gradlew?)$/.test(bin)) {
    const maven = bin.startsWith('mvn')
    if (args.some(a => /^(?:-x|-x.+|-m$|-v$|--exclude-task\b|--fail-never|-fn|-Dskip)/.test(a))) return reject
    while (/^(?:-q|-B|--quiet|--batch-mode|--no-daemon|clean)$/.test(args[0])) args.shift()
    return (maven ? /^(test|verify)$/ : /^(?:[\w-]*:)*(?:test|check|build)$/).test(args[0]) ? known : reject
  }
  if (bin === 'go') {
    if (args.some(a => /^--?(?:n|c|list|exec|test\.list|test\.c)(?:=|$)/.test(a))) return reject
    if (args[0] === 'test') return { kind: 'go' }
    if (/^(build|vet)$/.test(args[0])) return known
    return args[0] === 'run' ? entry(args[1], /\.go$/) : reject
  }
  if (bin === 'cargo') {
    if (/^\+[\w.-]+$/.test(args[0])) args.shift()
    if (args.some(a => /^--(?:no-run|list|help|version|build-plan|unit-graph)\b/.test(a))) return reject
    if (args[0] === 'test') return { kind: 'rust' }
    if (args[0] === 'run' && args[1] === '--bin') return entry(args[2])
    return /^(check|build|clippy)$/.test(args[0]) ? known : reject
  }
  if (bin === 'dotnet') {
    if (args.some(a => /^(?:[-/]p:|--property:)(?:IsTestProject=false|VSTestListTests=true|SkipTests=true)$/i.test(a))) return reject
    if (/^(test|build)$/.test(args[0])) return known
    if (args[0] !== 'run') return entry(args[0], /\.dll$/i)
    args.shift()
    while (/^(?:-c|--configuration|--framework|-f)$/.test(args[0])) args.splice(0, 2)
    const project = args.shift()
    const file = project === '--project' ? args[0] : project?.match(/^--project=(.+)$/)?.[1]
    return entry(file, /\.(?:cs|vb|fs)proj$/i)
  }
  if (bin === 'ctest') return args.some(a => /^-(?:N|V?N|T|D|S)|^--(?:show-only|print-labels|help|version|no-tests=ignore)/.test(a)) ? reject : known
  if (bin === 'ruff') return args[0] === 'check' ? known : reject
  if (/^(?:pytest|unittest|mypy|jest|vitest|tsc|eslint)$/.test(bin)) {
    if (args.some(a => /^(?:--init|--trace-config|--watch|--ui|--inspect-config|--debug|list|help|init)$/.test(a))) return reject
    if (args.includes('-v') && /^(?:jest|vitest|tsc|eslint)$/.test(bin)) return reject
    return known
  }
  if (bin === 'make') {
    if (args.some(a => /^-[^-]*[niqt]|^(?:--touch|--question|--recon|--eval|--assume-old|--old-file|--ignore-errors|--just-print|--dry-run)\b/.test(a))) return reject
    if (!options(args, /^-(?:s|j\d+)$/, /^(?:-C|--directory|-f)$/)) return reject
    return /^(?:tests?|check|lint|verify|build|smoke)$/.test(args[0]) ? known : reject
  }
  if (/^(?:npm|pnpm|yarn|bun|deno|npx)$/.test(bin)) {
    if (!options(args, /^(?:--silent|--offline|--no-install|-s|-y)$/, /^(?:--prefix|--cwd|--dir|-C|--workspace|-w)$/)) return reject
    if (args.some(a => /^(?:-v|--workspaces=false|--watch|--no-fail-on-empty-suite|--no-fail-on-no-tests|--reporter=help)$/.test(a))) return reject
    if (bin === 'npx' || args[0] === 'exec') {
      if (args[0] === 'exec') args.shift()
      return /^(?:vitest|jest|tsc|eslint|tsx|ts-node)$/.test(binName(args[0] ?? '')) ? classify(args, undefined, depth + 1) : reject
    }
    if (args[0] === 'run' || args[0] === 'run-script') args.shift()
    const target = args[0] ?? ''
    if (/^(?:bun|deno)$/.test(bin) && /\.[cm]?[jt]sx?$/.test(target)) return entry(target, /\.[cm]?[jt]sx?$/)
    if (/(?:^|[:.-])(?:dry|skip|list|help|print|echo|version|collect|noop|fake|watch)(?:[:.-]|$)/i.test(target)) return reject
    return /^(?:tests?|check|typecheck|lint|build|validate|verify|smoke|pytest|unittest|noEmit|vitest|jest|tsc)(?:[:.-][\w:.-]+)?$/.test(target) ? known : reject
  }
  if (!/[\\/]/.test(exe) && !/\.(?:exe|cmd|bat)$/i.test(exe)) return reject
  if (/\.(?:ps1|sh|bash|cmd|bat|exe)$/i.test(exe)) return entry(exe, /\.[^.]+$/)
  return /\./.test(leaf(exe)) ? reject : entry(exe)
}

export function commandPlan(cmd: string | unknown[]): Command {
  if (Array.isArray(cmd)) {
    if (!cmd.length || cmd.length > 512 || cmd.some(a => typeof a !== 'string' || !a || /[\x00-\x1f\x60|<>&;$%]/.test(a))) return reject
    return classify(cmd as string[])
  }
  if (!cmd || cmd.length > 32768 || /[\x00-\x1f\x60|<>]/.test(cmd)) return reject
  const parts = cmd.split('&&')
  if (parts.length > 2) return reject
  const args = words(parts[0])
  const run = parts.length === 2 ? words(parts[1]) : undefined
  if (!args || parts.length === 2 && !run || args.length + (run?.length ?? 0) > 512) return reject
  return classify(args, run)
}

export function checkCommand(command: string): boolean {
  return isCheck(commandPlan(command))
}

export function isCheck(plan: Command): plan is Command & { kind: Requirement } {
  return !['read', 'edit', 'compile', 'reject'].includes(plan.kind)
}
