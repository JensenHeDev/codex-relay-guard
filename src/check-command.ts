// Static recognition only. Never evaluate a command, read its environment or
// turn an untrusted log line into a command to execute.
const runner = /^(?:python(?:3(?:\.\d+)?)?|py|pytest|uv|poetry|pipenv|pdm)$/i
const direct = /^(?:vitest|jest|tsc|eslint|ruff|mypy)$/i
const actions = /^(?:tests?|check|typecheck|lint|build|validate|pytest|unittest|noEmit|vitest|jest|tsc)(?:[:.-][\w:.-]+)?$/i

function basename(word: string) {
  return (word.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '')
}

// No shell expansion, substitution, pipelines, compound commands or redirects.
// Allow a literal PowerShell call operator and quoted paths with spaces.
function words(command: string) {
  if (!command || command.length > 32768 || /[\x00-\x1f\x60|<>]/.test(command)) return
  let input = command.trim()
  // Literal env assignments are common in isolated Windows/POSIX test runs.
  const prefix = /^(?:\$env:[a-z_]\w*\s*=\s*(?:'[^'$\x60;&|]*'|"[^"$\x60;&|]*"|[\w./:\\-]+)\s*;\s*|[a-z_]\w*=(?:'[^'$\x60;&|]*'|"[^"$\x60;&|]*"|[\w./:\\-]+)\s+)/i
  for (let i = 0; i < 16 && prefix.test(input); i++) input = input.replace(prefix, '')
  input = input.replace(/^&\s+/, '')
  if (/[;&$%]/.test(input) || /[(){}]/.test(input.replace(/"[^"]*"|'[^']*'/g, ''))) return
  const list: string[] = []
  const item = /(?:"([^"]+)"|'([^']+)'|([^\s"']+))(?:\s+|$)/y
  while (item.lastIndex < input.length) {
    const m = item.exec(input)
    if (!m || list.length >= 512) return
    list.push(m[1] ?? m[2] ?? m[3])
  }
  return list
}

function isolatedPython(args: string[], bin: string): boolean {
  if (['poetry', 'pipenv', 'pdm', 'uv'].includes(bin)) {
    if (args.shift() !== 'run') return false
    if (bin === 'uv') {
      while (args[0]?.startsWith('-')) {
        const opt = args.shift()!
        if (opt === '--') break
        if (/^--(?:frozen|locked|offline|isolated|no-sync|no-project|no-dev|no-config|quiet|verbose)$/.test(opt)) continue
        if (/^--(?:project|directory|python|group|extra|with)(?:=.+)?$/.test(opt)) {
          if (!opt.includes('=') && (!args[0] || args.shift()!.startsWith('-'))) return false
        } else return false
      }
    }
    bin = basename(args.shift() ?? '')
  }
  if (bin === 'pytest' || bin === 'ruff' || bin === 'mypy') return true
  if (!/^(?:python(?:3(?:\.\d+)?)?|py)$/.test(bin)) return false
  if (bin === 'py' && /^-3(?:\.\d+)?$/.test(args[0])) args.shift()
  while (args.length) {
    const flag = args.shift()!
    if (flag === '-m') return /^(?:pytest|unittest|mypy|ruff)$/.test(args[0])
    if (/^-[bBdEIOPqRsSuvx]+$/.test(flag) || /^-[WX].+/.test(flag)) continue
    if ((flag === '-W' || flag === '-X') && args.length) { args.shift(); continue }
    return false
  }
  return false
}

export function checkCommand(command: string): boolean {
  const args = words(command)
  if (!args?.length || args.includes('-V') || args.some(arg => /^(?:-h|--help|--version|--collect-only|--co|--dry-run|--listTests|--list-tests|--showConfig|--no-tests|--passWithNoTests|--ignore-failures|--if-present|--no-run|--skip-tests|--list|--show-config|-D(?:maven\.test\.skip|skipTests)(?:=true)?)$/i.test(arg))) return false
  let bin = basename(args.shift()!)
  if (args.some((arg, i) => /^(?:--exclude-task|-x)$/.test(arg) && /^(?:check|test)$/.test(args[i+1]))) return false
  if (bin === 'env') {
    while (/^[a-z_]\w*=.+$/i.test(args[0])) args.shift()
    bin = basename(args.shift() ?? '')
  }
  if (bin === 'conda' && args.shift() === 'run') {
    if (args[0] === '--no-capture-output') args.shift()
    if (!['-n', '--name', '-p', '--prefix'].includes(args.shift() ?? '') ||
        !args[0] || args.shift()!.startsWith('-')) return false
    if (args[0] === '--no-capture-output') args.shift()
    bin = basename(args.shift() ?? '')
    return runner.test(bin) && isolatedPython(args, bin)
  }
  if (runner.test(bin)) return isolatedPython(args, bin)
  if (direct.test(bin)) return true
  if (bin === 'git') return args[0] === 'diff' && args[1] === '--check'
  if (bin === 'orca') return args[0] === 'plugin' && /^(test|check|validate)$/.test(args[1])
  if (bin === 'node') return args[0] === '--test' ||
    /(?:^|[\\/])tsc\.js$/.test(args[0]) && args[1] === '--noEmit'
  if (bin === 'mvn' || bin === 'mvnw' || bin === 'gradle' || bin === 'gradlew') {
    const maven = bin.startsWith('mvn')
    while (/^(?:-q|-B|--quiet|--batch-mode|--no-daemon|clean)$/.test(args[0])) args.shift()
    return (maven ? /^(test|verify)$/ : /^(?:[\w-]*:)*(?:test|check|build)$/).test(args[0])
  }
  if (bin === 'go') return /^(test|build|vet)$/.test(args[0])
  if (bin === 'cargo') return /^(test|check|build|clippy)$/.test(args[0])
  if (bin === 'dotnet') return /^(test|build)$/.test(args[0])
  if (!/^(npm|pnpm|yarn|bun|deno|npx|make)$/.test(bin)) return false
  if (/^(?:run|exec)$/.test(args[0])) args.shift()
  return actions.test(args[0])
}

// Decode direct tool arguments first. For a JS wrapper accept just one
// literal cmd field. A variable, computed string or extra call cannot attest it.
export function checkInvocation(raw: string, wrapped: boolean): boolean {
  const text = raw.trim()
  if (!wrapped && !text.startsWith('{')) return checkCommand(text)
  if (!wrapped) {
    try {
      const data = JSON.parse(text)
      if (data.cmd !== undefined && data.command !== undefined) return false
      const cmd = data.cmd ?? data.command
      return typeof cmd === 'string' && checkCommand(cmd)
    } catch { return false }
  }
  if ((text.match(/\btools\.\w+\s*\(/g) ?? []).length !== 1 ||
      !/^(?:(?:const|let|var)\s+\w+\s*=\s*)?(?:text\s*\(\s*)?\(?\s*await\s+tools\.exec_command\s*\(/.test(text) ||
      /(?:^|[{,])\s*\.\.\./.test(text) || (text.match(/["']?\b(?:cmd|command)["']?\s*:/g) ?? []).length !== 1) return false
  const value = /\btools\.exec_command\s*\(\s*\{\s*["']?(?:cmd|command)["']?\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[\x60][^\x60\\]*[\x60])\s*[,}]/.exec(text)?.[1]
  if (!value) return false
  // Do not credit extra expressions or a second statement that prints a result.
  const tail = text.slice(text.indexOf(value) + value.length)
  if (!/^\s*(?:,\s*(?:["']?(?:workdir|yield_time_ms|max_output_tokens|timeout_ms|login|tty)["']?)\s*:\s*(?:"(?:\\.|[^"\\])*"|'[^'\\]*'|\d+|true|false)\s*)*,?\s*\}\s*\)\s*\)?(?:\.output)?\s*\)?\s*;?$/.test(tail)) return false
  try {
    if (value[0] === '"') return checkCommand(JSON.parse(value))
    if (value.includes('\\')) return false
    return checkCommand(value.slice(1, -1))
  } catch { return false }
}
