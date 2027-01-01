// Only literal data is accepted. JSON.parse alone silently drops earlier duplicate keys.
// JS wrappers additionally permit bare keys and simple quoted strings, never expressions.
export type Fields = Record<string, unknown>
export function fields(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function literal(input: string, js = false): unknown {
  if (input.length > 65536) return
  let pos = 0
  function peek() {
    while (/[ \t\r\n]/.test(input.charAt(pos))) pos++
    return input.charAt(pos)
  }
  function string() {
    const quote = input[pos++]
    if (quote !== '"' && (!js || quote !== "'" && quote !== '\x60')) throw Error()
    const start = pos
    while (pos < input.length && input[pos] !== quote) {
      if (input[pos] === '\\') pos++
      pos++
    }
    if (input[pos++] !== quote) throw Error()
    const raw = input.slice(start, pos - 1)
    if (quote === '"') return JSON.parse('"' + raw + '"') as string
    if (quote === '\x60') {
      if (/\\|\$\{/.test(raw)) throw Error()
      return raw
    }
    // Decode the JSON-compatible subset of single-quoted JS strings.
    if (/[\r\n]/.test(raw)) throw Error()
    return JSON.parse('"' + raw.replace(/\\.|"/g, s => s === '"' ? '\\"' : s === "\\'" ? "'" : s) + '"') as string
  }
  function value(depth: number): unknown {
    if (depth > 12) throw Error()
    const c = peek()
    if (c === '{' || c === '[') {
      const end = c === '{' ? '}' : ']'
      const obj: Fields = Object.create(null)
      const arr: unknown[] = []
      pos++
      while (peek() !== end) {
        if (c === '{') {
          const bare = js && /^[a-zA-Z_]\w*/.exec(input.slice(pos))
          const key = bare ? bare[0] : string()
          if (bare) pos += key.length
          if (key in obj || key === '__proto__' || peek() !== ':') throw Error()
          pos++
          obj[key] = value(depth + 1)
        } else arr.push(value(depth + 1))
        if (peek() === end) break
        if (input[pos++] !== ',' || !js && peek() === end) throw Error()
      }
      pos++
      return c === '{' ? obj : arr
    }
    if (c === '"' || c === "'" || c === '\x60') return string()
    const primitive = /(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?)/iy
    primitive.lastIndex = pos
    const token = primitive.exec(input)
    if (!token) throw Error()
    pos = primitive.lastIndex
    return JSON.parse(token[0])
  }
  try {
    const data = value(0)
    if (!peek()) return data
  } catch { /* Unknown, truncated or ambiguous input cannot attest a check. */ }
}
