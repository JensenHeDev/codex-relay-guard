declare module 'node:child_process' {
  export function execFile(
    path: string, args: string[],
    options: { windowsHide: boolean; shell: false; timeout: number; encoding: 'utf8' },
    callback: (error: Error | null, stdout: string) => void
  ): void
}
declare module 'node:crypto' {
  export function randomUUID(): string
  interface Hash {
    update(value: string | Uint8Array): Hash
    copy(): Hash
    digest(encoding: 'hex'): string
  }
  export function createHash(name: 'sha256'): Hash
}

// Minimal Node built-in ambient declarations for type-checking build-less worker code
// without installing node_modules.
declare module 'node:fs' {
  export interface Stats {
    mtimeMs: number
    size: number
    isFile(): boolean
    isDirectory(): boolean
  }
  export function existsSync(path: string): boolean
  export function readdirSync(path: string): string[]
  export function readFileSync(path: string | URL, encoding: 'utf8'): string
  export function statSync(path: string): Stats
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void
  export function writeFileSync(path: string, data: string | Uint8Array, encoding?: 'utf8'): void
  export function appendFileSync(path: string, data: string | Uint8Array): void
  export function mkdtempSync(prefix: string): string
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void
  export function utimesSync(path: string, atime: number | Date, mtime: number | Date): void
}

declare module 'node:fs/promises' {
  export interface FileStat { mtimeMs: number; ctimeMs: number; size: number; ino: number; birthtimeMs: number; isFile(): boolean }
  export function lstat(path: string): Promise<FileStat & { isDirectory(): boolean; isSymbolicLink(): boolean }>
  export function writeFile(path: string, data: string, options: { flag: 'wx'; mode: number }): Promise<void>
  export function rename(from: string, to: string): Promise<void>
  export function unlink(path: string): Promise<void>
  export function stat(path: string): Promise<FileStat>
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function readdir(path: string, options: { withFileTypes: true }): Promise<{
    name: string; isFile(): boolean; isDirectory(): boolean
  }[]>
  export function open(path: string, flags: 'r'): Promise<{
    read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>
    stat(): Promise<FileStat>
    close(): Promise<void>
  }>
}

declare module 'node:path' {
  export function dirname(path: string): string
  export function isAbsolute(path: string): boolean
  export function basename(path: string): string
  export function join(...paths: string[]): string
  export function resolve(...paths: string[]): string
}

declare module 'node:os' {
  export function homedir(): string
  export function tmpdir(): string
}

declare const process: {
  readonly env: Record<string, string | undefined>
  readonly platform: string
  readonly resourcesPath?: string
  readonly execPath: string
  getBuiltinModule?(name: 'node:sqlite'): {
    DatabaseSync: new (path: string, options: { readOnly: boolean }) => {
      exec(sql: string): void
      prepare(query: string): { all(id: string): unknown[] }
      close(): void
    }
  } | undefined
}
