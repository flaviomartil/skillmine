import { readFile, unlink, lstat, rename, mkdir, readdir, symlink, readlink, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve, basename } from 'node:path'
import { Store, sha256, type LedgerEntry } from './store.ts'
import { atomicWrite, removeDir } from './writer.ts'
import { NAME_RE, REFERENCE_FILE_RE } from './validate.ts'

export type UndoTarget = { last: true } | { id: string } | { run: string }

export type UndoResult = { undone: LedgerEntry[]; skipped: { entry: LedgerEntry; reason: string }[] }

export async function undo(store: Store, target: UndoTarget): Promise<UndoResult> {
  const all = await store.entries()
  const rolledBack = new Set(all.filter((e) => e.rollbackOf).map((e) => e.rollbackOf!))
  let picked: LedgerEntry[]
  if ('last' in target) {
    const candidate = [...all].reverse().find((e) => e.status === 'applied' && !rolledBack.has(e.id))
    picked = candidate ? [candidate] : []
  } else if ('id' in target) picked = all.filter((e) => e.id === target.id && e.status === 'applied' && !rolledBack.has(e.id))
  else picked = all.filter((e) => e.run === target.run && e.status === 'applied' && !rolledBack.has(e.id)).reverse()

  const undone: LedgerEntry[] = []
  const skipped: { entry: LedgerEntry; reason: string }[] = []
  for (const entry of picked) {
    try {
      await revert(store, entry)
      const record: LedgerEntry = { ...entry, id: store.newId(), ts: Date.now(), status: 'rolled_back', rollbackOf: entry.id, before: entry.after, after: entry.before }
      await store.append(record)
      undone.push(entry)
    } catch (e) {
      skipped.push({ entry, reason: e instanceof Error ? e.message : String(e) })
    }
  }
  return { undone, skipped }
}

async function realish(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    try {
      return join(await realpath(dirname(path)), basename(path))
    } catch {
      return path
    }
  }
}

async function currentSha(path: string): Promise<string | null> {
  try {
    return sha256(await readFile(path, 'utf8'))
  } catch {
    return null
  }
}

function hasUnsafePath(p: string): boolean {
  if (!p || !isAbsolute(p) || p.includes('\0')) return true
  return p.split(/[\\/]/).includes('..')
}

async function revert(store: Store, entry: LedgerEntry): Promise<void> {
  if (hasUnsafePath(entry.path)) throw new Error('ledger entry path is unsafe; refusing to undo')
  if (entry.action === 'archive') {
    if (!entry.archivedTo || hasUnsafePath(entry.archivedTo)) throw new Error('archive entry has no valid archivedTo')
    if (basename(entry.path) !== 'SKILL.md') throw new Error('archive entry path is not a SKILL.md; refusing to undo')
    const dest = dirname(entry.path)
    if (!NAME_RE.test(basename(dest))) throw new Error('archive entry has invalid skill folder name; refusing to undo')
    const expectedArchiveDir = join(dirname(dest), '.archive')
    if (dirname(entry.archivedTo) !== expectedArchiveDir) {
      throw new Error('archivedTo is outside the skill archive directory; refusing to undo')
    }
    const archivedStat = await lstat(entry.archivedTo)
    if (archivedStat.isSymbolicLink() || !archivedStat.isDirectory()) {
      throw new Error('archivedTo is a symlink or not a directory; refusing to undo')
    }
    try {
      await lstat(dest)
      throw new Error(`"${dest}" exists again; refusing to restore over it`)
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('"')) throw e
    }
    await mkdir(dirname(dest), { recursive: true })
    await rename(entry.archivedTo, dest)
    for (const link of entry.symlinks ?? []) {
      if (hasUnsafePath(link)) continue
      try {
        await lstat(link)
      } catch {
        await mkdir(dirname(link), { recursive: true }).catch(() => undefined)
        await symlink(dest, link).catch(() => undefined)
      }
    }
    return
  }
  try {
    const entrySt = await lstat(entry.path)
    if (entrySt.isSymbolicLink() || !entrySt.isFile()) {
      throw new Error(`"${entry.path}" is a symlink or not a regular file; refusing to undo`)
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  const now = await currentSha(entry.path)
  if (now !== entry.after) throw new Error(`"${entry.path}" changed after Skillmine wrote it; refusing to undo`)
  if (entry.action === 'create') {
    if (basename(entry.path) !== 'SKILL.md') throw new Error('create entry path is not a SKILL.md; refusing to undo')
    const dir = dirname(entry.path)
    if (!NAME_RE.test(basename(dir))) throw new Error('create entry has invalid skill folder name; refusing to undo')
    const dirSt = await lstat(dir)
    if (dirSt.isSymbolicLink() || !dirSt.isDirectory()) {
      throw new Error(`"${dir}" is a symlink or not a directory; refusing to delete`)
    }
    const all = await store.entries()
    const reverted = new Set(all.filter((e) => e.rollbackOf).map((e) => e.rollbackOf!))
    const written = new Map<string, string | null>()
    for (const e of all) if (e.status === 'applied' && e.action === 'add_reference' && e.name === entry.name && !reverted.has(e.id)) written.set(e.path, e.after)
    const extras = (await readdir(dir)).filter((f) => f !== 'SKILL.md' && f !== 'references' && !f.startsWith('.usage.'))
    const refsDir = join(dir, 'references')
    try {
      const refsSt = await lstat(refsDir)
      if (refsSt.isSymbolicLink() || !refsSt.isDirectory()) {
        extras.push('references')
      } else {
        for (const f of await readdir(refsDir)) {
          const refPath = join(refsDir, f)
          const refSt = await lstat(refPath)
          if (refSt.isSymbolicLink() || !refSt.isFile()) {
            extras.push(`references/${f}`)
            continue
          }
          const expected = written.get(refPath)
          const current = expected ? await currentSha(refPath) : null
          if (!expected || current !== expected) extras.push(`references/${f}`)
        }
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    if (extras.length) throw new Error(`"${dir}" has files Skillmine did not write (${extras.join(', ')}); refusing to delete`)
    const realDir = await realish(dir)
    for (const link of entry.symlinks ?? []) {
      if (hasUnsafePath(link)) continue
      try {
        if (!(await lstat(link)).isSymbolicLink()) continue
        const to = resolve(dirname(link), await readlink(link))
        if (to === dir || (await realish(to)) === realDir) await unlink(link)
      } catch {
        continue
      }
    }
    await removeDir(dir)
    return
  }
  if (entry.action === 'add_reference') {
    if (basename(dirname(entry.path)) !== 'references' || !REFERENCE_FILE_RE.test(basename(entry.path))) {
      throw new Error('reference entry path is unsafe; refusing to undo')
    }
    const refsSt = await lstat(dirname(entry.path))
    if (refsSt.isSymbolicLink() || !refsSt.isDirectory()) {
      throw new Error('references directory is a symlink; refusing to undo')
    }
  }
  if (entry.before === null) {
    await unlink(entry.path)
    return
  }
  const text = await store.getBlob(entry.before)
  if (text === undefined) throw new Error(`blob ${entry.before.slice(0, 12)} missing from store`)
  await atomicWrite(entry.path, text)
}
