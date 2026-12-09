import { Database } from 'bun:sqlite'
import { stat } from 'node:fs/promises'
import type { Reader, SessionRef, Turn, DiscoverOptions, ToolCall } from '../types.ts'
import { firstStringArg, parseJsonSafe } from '../util/jsonl.ts'

type MessageData = { role?: string; path?: { cwd?: string }; time?: { created?: number } }
type PartData = {
  id?: string
  callID?: string
  type?: string
  text?: string
  tool?: string
  name?: string
  metadata?: { error?: boolean }
  state?: { status?: string; input?: unknown; time?: { start?: number; end?: number } }
}
type V2MessageData = {
  time?: { created?: number; completed?: number }
  text?: string
  content?: PartData[]
}
type V2PartRow = {
  message_id: string
  type: string
  call_id: string | null
  time_created: number
  data: string
}

function toToolCall(part: PartData, fallbackTs: number, currentTs: number): { call: ToolCall; ts: number } {
  let ts = currentTs
  const at = part.state?.time?.end ?? part.state?.time?.start ?? fallbackTs
  if (typeof at === 'number' && Number.isFinite(at) && at > ts) ts = at
  return {
    ts,
    call: {
      name: part.name ?? part.tool ?? 'tool',
      arg: firstStringArg(part.state?.input),
      failed: part.state?.status === 'error' || part.metadata?.error === true ? true : undefined,
    },
  }
}

function toolSignature(call: ToolCall): string {
  return `${call.name}\0${call.arg}\0${Boolean(call.failed)}`
}

function bumpCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1)
}

function takeCount(map: Map<string, number>, key: string): boolean {
  const n = map.get(key) ?? 0
  if (n <= 0) return false
  if (n === 1) map.delete(key)
  else map.set(key, n - 1)
  return true
}

function tableNames(db: Database): Set<string> {
  const rows = db.query<{ name: string }, []>("select name from sqlite_master where type = 'table'").all()
  return new Set(rows.map((r) => r.name))
}

export class OpenCodeReader implements Reader {
  readonly client = 'opencode' as const
  constructor(private dbPath: string) {}

  private open(): Database | undefined {
    try {
      return new Database(this.dbPath, { readonly: true })
    } catch {
      return undefined
    }
  }

  async discover(opts: DiscoverOptions): Promise<SessionRef[]> {
    const out: SessionRef[] = []
    try {
      await stat(this.dbPath)
    } catch {
      return out
    }
    const db = this.open()
    if (!db) return out
    try {
      const tables = tableNames(db)
      // Current OpenCode stores sessions in `session_v2`; older releases used `session`.
      const source = tables.has('session_v2') ? 'session_v2' : tables.has('session') ? 'session' : ''
      if (!source) return out
      const rows = db
        .query<{ id: string; directory: string | null; time_updated: number | null; time_created: number }, [number]>(
          `select id, directory, time_updated, time_created from ${source} where parent_id is null and coalesce(time_updated, time_created) >= ?`,
        )
        .all(opts.since)
      for (const r of rows) {
        out.push({
          client: 'opencode',
          id: r.id,
          path: this.dbPath,
          project: r.directory ?? '',
          mtime: r.time_updated ?? r.time_created,
        })
      }
    } catch {
      return out
    } finally {
      db.close()
    }
    return out
  }

  async read(ref: SessionRef): Promise<Turn[]> {
    const db = this.open()
    if (!db) return []
    try {
      const tables = tableNames(db)
      if (tables.has('session_message')) return this.readV2(db, ref, tables.has('session_part'))
      return this.readLegacy(db, ref)
    } catch {
      return []
    } finally {
      db.close()
    }
  }

  private readV2(db: Database, ref: SessionRef, hasParts: boolean): Turn[] {
    const turns: Turn[] = []
    const rows = db
      .query<{ id: string; type: string; data: string }, [string]>(
        'select id, type, data from session_message where session_id = ? order by seq, time_created',
      )
      .all(ref.id)
    const partsByMsg = new Map<string, V2PartRow[]>()
    if (hasParts) {
      const partRows = db
        .query<V2PartRow, [string]>(
          'select message_id, type, call_id, time_created, data from session_part where session_id = ? order by ordinal, time_created',
        )
        .all(ref.id)
      for (const sp of partRows) {
        let list = partsByMsg.get(sp.message_id)
        if (!list) partsByMsg.set(sp.message_id, (list = []))
        list.push(sp)
      }
    }
    for (const row of rows) {
      const role = row.type === 'user' ? 'user' : row.type === 'assistant' ? 'assistant' : undefined
      if (!role) continue
      const data = (parseJsonSafe(row.data) ?? {}) as V2MessageData
      const texts: string[] = []
      const tools: ToolCall[] = []
      const inlineTexts = new Map<string, number>()
      const inlineCallIds = new Set<string>()
      const inlineToolCounts = new Map<string, number>()
      let ts = data.time?.created ?? 0
      if (typeof data.text === 'string' && data.text.trim()) {
        texts.push(data.text)
        bumpCount(inlineTexts, data.text)
      }
      for (const part of data.content ?? []) {
        if (part.type === 'text' && part.text) {
          texts.push(part.text)
          bumpCount(inlineTexts, part.text)
        } else if (part.type === 'tool') {
          const parsed = toToolCall(part, 0, ts)
          ts = parsed.ts
          tools.push(parsed.call)
          const callId = part.callID ?? part.id
          if (callId) inlineCallIds.add(callId)
          bumpCount(inlineToolCounts, toolSignature(parsed.call))
        }
      }
      for (const sp of partsByMsg.get(row.id) ?? []) {
        const part = (parseJsonSafe(sp.data) ?? {}) as PartData
        const kind = part.type ?? sp.type
        if (kind === 'text' && part.text) {
          if (!takeCount(inlineTexts, part.text)) {
            texts.push(part.text)
            if (typeof sp.time_created === 'number' && Number.isFinite(sp.time_created) && sp.time_created > ts) ts = sp.time_created
          }
        } else if (kind === 'tool') {
          const parsed = toToolCall(part, sp.time_created, ts)
          const callId = sp.call_id ?? part.callID ?? part.id
          const sig = toolSignature(parsed.call)
          if (callId && inlineCallIds.has(callId)) continue
          if (takeCount(inlineToolCounts, sig)) continue
          ts = parsed.ts
          tools.push(parsed.call)
        }
      }
      const text = texts.join('\n').trim()
      if (!text && tools.length === 0) continue
      turns.push({
        ref: `opencode:${ref.id}:${row.id}`,
        client: 'opencode',
        session: ref.id,
        project: ref.project,
        ts,
        approxTs: true,
        turnId: row.id,
        role,
        text,
        tools,
        sidechain: false,
      })
    }
    return turns
  }

  private readLegacy(db: Database, ref: SessionRef): Turn[] {
    const turns: Turn[] = []
    const messages = db
      .query<{ id: string; time_created: number; data: string }, [string]>(
        'select id, time_created, data from message where session_id = ? order by time_created',
      )
      .all(ref.id)
    const partsStmt = db.query<{ data: string }, [string]>('select data from part where message_id = ? order by id')
    let project = ref.project
    for (const m of messages) {
      const data = (parseJsonSafe(m.data) ?? {}) as MessageData
      const role = data.role === 'user' ? 'user' : data.role === 'assistant' ? 'assistant' : undefined
      if (!role) continue
      if (!project && data.path?.cwd) project = data.path.cwd
      const tools: ToolCall[] = []
      const texts: string[] = []
      let ts = data.time?.created ?? m.time_created
      for (const p of partsStmt.all(m.id)) {
        const part = (parseJsonSafe(p.data) ?? {}) as PartData
        if (part.type === 'text' && part.text) texts.push(part.text)
        else if (part.type === 'tool') {
          const parsed = toToolCall(part, 0, ts)
          ts = parsed.ts
          tools.push(parsed.call)
        }
      }
      const text = texts.join('\n').trim()
      if (!text && tools.length === 0) continue
      turns.push({
        ref: `opencode:${ref.id}:${m.id}`,
        client: 'opencode',
        session: ref.id,
        project,
        ts,
        approxTs: true,
        turnId: m.id,
        role,
        text,
        tools,
        sidechain: false,
      })
    }
    for (const t of turns) t.project = project
    return turns
  }
}
