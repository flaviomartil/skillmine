import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Client, Reader } from '../types.ts'
import { ClaudeReader } from './claude.ts'
import { CodexReader } from './codex.ts'
import { KimiReader } from './kimi.ts'
import { OpenCodeReader } from './opencode.ts'
import { AntigravityReader } from './antigravity.ts'
import { isInjectedIndex } from '../util/internal.ts'

export type ReaderPaths = {
  claude: string
  claudeExtra?: string[]
  codex: string
  codexExtra?: string[]
  kimi: string
  kimiCode?: string
  kimiConfig: string
  opencode: string
  antigravity: string
  antigravityExtra?: string[]
}

function discoverAccountSubdirs(accountsRoot: string, suffixes: readonly string[]): string[] {
  let accounts: string[]
  try {
    accounts = readdirSync(accountsRoot).sort()
  } catch {
    return []
  }
  const out: string[] = []
  for (const acct of accounts) {
    for (const rel of suffixes) {
      const dir = join(accountsRoot, acct, rel)
      if (existsSync(dir)) out.push(dir)
    }
  }
  return out
}

function discoverExtraAntigravityRoots(home: string): string[] {
  const out: string[] = []
  const acp = join(home, '.gemini', 'antigravity-acp')
  if (existsSync(acp)) out.push(acp)
  const accountsRoot = join(home, '.local', 'share', 'ai-harness', 'accounts', 'antigravity')
  out.push(...discoverAccountSubdirs(accountsRoot, [join('.gemini', 'antigravity-cli'), join('.gemini', 'antigravity-acp')]))
  return out
}

export function defaultPaths(home = homedir()): ReaderPaths {
  const kimiCode = join(home, '.kimi-code', 'sessions')
  const kimiLegacy = join(home, '.kimi', 'sessions')
  const accountsBase = join(home, '.local', 'share', 'ai-harness', 'accounts')
  return {
    claude: join(home, '.claude', 'projects'),
    claudeExtra: discoverAccountSubdirs(join(accountsBase, 'claude'), ['projects']),
    codex: join(home, '.codex', 'sessions'),
    codexExtra: discoverAccountSubdirs(join(accountsBase, 'codex'), ['sessions']),
    kimi: existsSync(kimiCode) && !existsSync(kimiLegacy) ? kimiCode : kimiLegacy,
    kimiCode,
    kimiConfig: join(home, '.kimi', 'kimi.json'),
    opencode: join(home, '.local', 'share', 'opencode', 'opencode.db'),
    antigravity: join(home, '.gemini', 'antigravity-cli'),
    antigravityExtra: discoverExtraAntigravityRoots(home),
  }
}

function skipInjected(reader: Reader): Reader {
  return {
    client: reader.client,
    discover: (opts) => reader.discover(opts),
    read: async (ref) => (await reader.read(ref)).filter((t) => !isInjectedIndex(t.role, t.text)),
  }
}

export function createReaders(paths: ReaderPaths = defaultPaths()): Record<Client, Reader> {
  return {
    claude: skipInjected(new ClaudeReader([paths.claude, ...(paths.claudeExtra ?? [])])),
    codex: skipInjected(new CodexReader([paths.codex, ...(paths.codexExtra ?? [])])),
    kimi: skipInjected(new KimiReader(paths.kimi, paths.kimiConfig, paths.kimiCode)),
    opencode: skipInjected(new OpenCodeReader(paths.opencode)),
    antigravity: skipInjected(new AntigravityReader([paths.antigravity, ...(paths.antigravityExtra ?? [])])),
  }
}
