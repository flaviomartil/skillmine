import { describe, expect, test, beforeEach, afterEach } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, readdir, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { redactSecrets } from '../src/util/redact.ts'
import { digestTurn } from '../src/windows.ts'
import { lessonText, classifyDigest } from '../src/cluster.ts'
import { buildJevRequest, haikuPrompt } from '../src/classify/questions.ts'
import { plannerPrompt } from '../src/plan/prompt.ts'
import { prepare } from '../src/prepare.ts'
import { OpenAIEmbedder } from '../src/embed/openai.ts'
import { preset } from '../src/plan/command.ts'
import { validateEdit } from '../src/apply/validate.ts'
import { Store, sha256, type LedgerEntry } from '../src/apply/store.ts'
import { applyEdits } from '../src/apply/writer.ts'
import { undo } from '../src/apply/undo.ts'
import { defaultLayout } from '../src/apply/paths.ts'
import { discoverSkills } from '../src/catalog.ts'
import { AntigravityReader } from '../src/readers/antigravity.ts'
import { protoStrings } from '../src/util/proto.ts'
import type { Turn, Window } from '../src/types.ts'
import type { Classifier, Verdict } from '../src/classify/types.ts'

const FAKE_SK_ANT = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwx'].join('-')
const FAKE_GH_PAT = ['ghp', '1234567890abcdefghijklmnopqrstuvwx'].join('_')
const FAKE_GH_OAUTH = ['gho', '1234567890abcdefghijklmnopqrstuvwx'].join('_')
const FAKE_AWS_TEMP = ['ASIA', '1234567890ABCDEF'].join('')
const FAKE_GOOGLE = ['AIza', 'SyAbCdEfGhIjKlMnOpQrStUvWxYz0123456'].join('')
const FAKE_JWT = [
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
  'eyJzdWIiOiIxMjM0NTY3ODkwIn0',
  'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
].join('.')
const FAKE_PEM = ['-----BEGIN ' + 'RSA PRIVATE KEY-----', 'MIIEowIBAAKCAQEAtokenbodyline1234567890', '-----END ' + 'RSA PRIVATE KEY-----'].join('\n')
const FAKE_DB_URL = ['postgres://', 'admin', ':', 'supersecretpw', '@db.example.com:5432/prod'].join('')
const FAKE_BASIC = ['Basic', 'dXNlcjpzdXBlcnNlY3JldHBhc3N3b3Jk'].join(' ')
const FAKE_BEARER = ['Bearer', 'abcdefghijklmnopqrstuvwxyz123456'].join(' ')

describe('secret redaction', () => {
  test('redacts all secret classes while preserving env refs and plain URLs', () => {
    const sample = [
      `anthropic=${FAKE_SK_ANT}`,
      `gh=${FAKE_GH_PAT} ${FAKE_GH_OAUTH}`,
      `aws=${FAKE_AWS_TEMP}`,
      `google=${FAKE_GOOGLE}`,
      `jwt=${FAKE_JWT}`,
      `Authorization: ${FAKE_BEARER}`,
      `Authorization: ${FAKE_BASIC}`,
      FAKE_PEM,
      `url=${FAKE_DB_URL}`,
      `"api_key": "secretvalue1234567890"`,
      `DB_PASSWORD=hunter2hunter2hunter2`,
      `safe1=process.env.DB_PASSWORD`,
      `safe2=$API_TOKEN_VALUE`,
      `safe3=\${SECRET_VALUE}`,
      `safeUrl=https://example.com/docs`,
      `safeWord=mask-for-something-long-enough-here`,
    ].join('\n')
    const out = redactSecrets(sample)
    for (const secret of [
      FAKE_SK_ANT,
      FAKE_GH_PAT,
      FAKE_GH_OAUTH,
      FAKE_AWS_TEMP,
      FAKE_GOOGLE,
      FAKE_JWT,
      'abcdefghijklmnopqrstuvwxyz123456',
      'dXNlcjpzdXBlcnNlY3JldHBhc3N3b3Jk',
      'MIIEowIBAAKCAQEAtokenbodyline1234567890',
      'supersecretpw',
      'secretvalue1234567890',
      'hunter2hunter2hunter2',
    ]) {
      expect(out).not.toContain(secret)
    }
    expect(out).toContain('process.env.DB_PASSWORD')
    expect(out).toContain('$API_TOKEN_VALUE')
    expect(out).toContain('${SECRET_VALUE}')
    expect(out).toContain('https://example.com/docs')
    expect(out).toContain('mask-for-something-long-enough-here')
    expect(out).toContain('postgres://[REDACTED:credentials]@db.example.com:5432/prod')
  })

  test('redacts secrets in digests, cluster texts, classifier requests, planner prompts, prepare, and OpenAI embeddings', async () => {
    const turn: Turn = {
      ref: 'claude:s:1',
      client: 'claude',
      session: 's',
      project: '/p',
      ts: 1,
      role: 'user',
      text: `Use ${FAKE_SK_ANT} and\n${FAKE_PEM}\nwith ${FAKE_DB_URL}`,
      tools: [{ name: 'Bash', arg: `curl -H "Authorization: Bearer ${FAKE_GH_PAT}"`, failed: true }],
      sidechain: false,
    }
    const d = digestTurn(turn)
    expect(d).not.toContain(FAKE_SK_ANT)
    expect(d).not.toContain('MIIEowIBAAKCAQEAtokenbodyline1234567890')
    expect(d).not.toContain('supersecretpw')
    expect(d).not.toContain(FAKE_GH_PAT)

    const w: Window = { id: 'w1', client: 'claude', session: 's', project: '/p', turns: [turn], digest: d, signals: ['correction'], start: 1, end: 1 }
    expect(lessonText(w)).not.toContain(FAKE_SK_ANT)
    expect(classifyDigest({ id: 'w1', rep: w, members: [w], matches: [], projects: ['/p'] })).not.toContain(FAKE_GH_PAT)

    const rawDigest = `user: key is ${FAKE_SK_ANT} and jwt ${FAKE_JWT}`
    const jevReq = buildJevRequest({ digest: rawDigest, catalog: [] })
    expect(jevReq.state.window).not.toContain(FAKE_SK_ANT)
    expect(jevReq.state.window).not.toContain(FAKE_JWT)

    const hPrompt = haikuPrompt({ digest: rawDigest, catalog: [] })
    expect(hPrompt).not.toContain(FAKE_SK_ANT)
    expect(hPrompt).not.toContain(FAKE_JWT)

    const pPrompt = plannerPrompt({ digest: rawDigest, scope: 'local', project: '/p', catalog: [], recent: [], sources: [] })
    expect(pPrompt).not.toContain(FAKE_SK_ANT)
    expect(pPrompt).not.toContain(FAKE_JWT)

    let seenByClassifier = ''
    const fakeClassifier: Classifier = {
      name: 'fake',
      async classify(input) {
        seenByClassifier = input.digest
        return { knowledge: 0.9, kind: 'fact', novelty: 'new', topics: [], confidence: 1, backend: 'fake' } as Verdict
      },
    }
    const prep = await prepare(rawDigest, { project: '', classifier: fakeClassifier })
    expect(seenByClassifier).not.toContain(FAKE_SK_ANT)
    expect(prep.input.digest).not.toContain(FAKE_JWT)

    let sentToOpenAI: string[] = []
    const fakeFetch = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { input: string[] }
      sentToOpenAI = body.input
      return new Response(JSON.stringify({ data: body.input.map((_, index) => ({ index, embedding: [1, 0] })) }), { status: 200 })
    }) as unknown as typeof fetch
    const emb = new OpenAIEmbedder({ apiKey: 'test', fetch: fakeFetch })
    await emb.embed([`token ${FAKE_GOOGLE}`])
    expect(sentToOpenAI[0]).not.toContain(FAKE_GOOGLE)
    expect(sentToOpenAI[0]).toContain('[REDACTED:google_key]')
  })

  test('validateEdit rejects expanded secret patterns without leaking values', () => {
    const cat = new Map()
    for (const [body, label] of [
      [`use ${FAKE_GH_OAUTH}`, 'gh_...'],
      [`use ${FAKE_AWS_TEMP}`, 'ASIA...'],
      [`use ${FAKE_GOOGLE}`, 'AIza...'],
      [`use ${FAKE_JWT}`, 'jwt'],
      [`header ${FAKE_BASIC}`, 'basic auth'],
      [`{"api_key": "supersecretvalue12345"}`, 'api_key'],
    ] as const) {
      const v = validateEdit({ action: 'create', kind: 'skill', name: 'safe-skill', scope: 'local', description: 'Desc.', content: body, reason: 'r', sources: [] }, cat)
      expect(v.ok).toBe(false)
      if (!v.ok) {
        expect(v.reason).toContain(`(${label})`)
        expect(v.reason).not.toContain('1234567890')
        expect(v.reason).not.toContain('supersecretvalue')
      }
    }
  })

  test('redaction and validation regexes finish quickly on adversarial 20KB inputs (ReDoS)', () => {
    const payloads = [
      'a_'.repeat(10_000),
      'a'.repeat(20_000),
      'a'.repeat(40).concat(' ').repeat(500),
      'http://user:'.repeat(1_800),
      'a://b:c'.repeat(3_000),
      'password' + ' '.repeat(20_000) + '=x',
      'Bearer ' + ' '.repeat(20_000) + 'x',
      ('-----BEGIN ' + 'PRIVATE KEY-----').repeat(700),
    ]
    const cat = new Map()
    const t0 = performance.now()
    for (const p of payloads) {
      redactSecrets(p)
      validateEdit({ action: 'create', kind: 'skill', name: 'safe-skill', scope: 'local', description: 'Desc.', content: p, reason: 'r', sources: [] }, cat)
    }
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(200)
  })
})

describe('path traversal and symlink defenses', () => {
  let home: string
  let project: string
  let outside: string
  let store: Store

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'skillmine-sec-'))
    project = join(home, 'proj')
    outside = join(home, 'outside')
    await mkdir(join(home, '.agents', 'skills'), { recursive: true })
    await mkdir(project, { recursive: true })
    await mkdir(outside, { recursive: true })
    store = new Store(join(home, '.skillmine'))
  })

  afterEach(async () => {
    await rm(home, { recursive: true, force: true })
  })

  test('create refuses a pre-existing symlinked skill folder pointing outside root', async () => {
    await symlink(outside, join(home, '.agents', 'skills', 'escape-create'))
    const res = await applyEdits(
      [{ action: 'create', kind: 'skill', name: 'escape-create', scope: 'global', description: 'Desc.', content: 'Body.', reason: 'r', sources: [] }],
      { store, layout: defaultLayout(home), project, backup: false },
    )
    expect(res.applied).toEqual([])
    expect(res.rejected[0]!.error).toContain('symlink')
    await expect(lstat(join(outside, 'SKILL.md'))).rejects.toThrow()
  })

  test('discoverSkills skips local skills symlinked outside the project and symlinked SKILL.md escapes', async () => {
    const extSkill = join(outside, 'ext-skill')
    await mkdir(extSkill, { recursive: true })
    await writeFile(join(extSkill, 'SKILL.md'), '---\nname: ext-skill\ndescription: External.\ncreated_by: skillmine\n---\nbody\n')
    await mkdir(join(project, '.agents', 'skills'), { recursive: true })
    await symlink(extSkill, join(project, '.agents', 'skills', 'ext-skill'))

    const fileEscapeDir = join(home, '.agents', 'skills', 'file-escape')
    await mkdir(fileEscapeDir, { recursive: true })
    await writeFile(join(outside, 'target.md'), '---\nname: file-escape\ndescription: Esc.\ncreated_by: skillmine\n---\nbody\n')
    await symlink(join(outside, 'target.md'), join(fileEscapeDir, 'SKILL.md'))

    const skills = await discoverSkills({ home, project })
    expect(skills.map((s) => s.name)).toEqual([])
  })

  test('update refuses symlinked SKILL.md and local skills outside project', async () => {
    const targetFile = join(outside, 'victim.md')
    await writeFile(targetFile, '---\nname: sym-upd\ndescription: Victim.\ncreated_by: skillmine\n---\nkeep me\n')
    const skillDir = join(home, '.agents', 'skills', 'sym-upd')
    await mkdir(skillDir, { recursive: true })
    const linkPath = join(skillDir, 'SKILL.md')
    await symlink(targetFile, linkPath)
    const fakeCatalog = [{ name: 'sym-upd', description: 'Victim.', path: linkPath, realpath: targetFile, scope: 'global' as const, createdBy: 'skillmine', body: 'keep me' }]
    const res = await applyEdits([{ action: 'update', name: 'sym-upd', content: 'overwritten', reason: 'r', sources: [] }], { store, layout: defaultLayout(home), project, catalog: fakeCatalog, backup: false })
    expect(res.applied).toEqual([])
    expect(res.rejected[0]!.error).toContain('symlink')
    expect(await readFile(targetFile, 'utf8')).toContain('keep me')

    const extLocal = join(outside, 'ext-local')
    await mkdir(extLocal, { recursive: true })
    const extPath = join(extLocal, 'SKILL.md')
    await writeFile(extPath, '---\nname: ext-local\ndescription: Ext.\ncreated_by: skillmine\n---\nkeep local\n')
    const localCatalog = [{ name: 'ext-local', description: 'Ext.', path: extPath, realpath: extPath, scope: 'local' as const, createdBy: 'skillmine', body: 'keep local' }]
    const localRes = await applyEdits([{ action: 'update', name: 'ext-local', content: 'overwritten', reason: 'r', sources: [] }], { store, layout: defaultLayout(home), project, catalog: localCatalog, backup: false })
    expect(localRes.applied).toEqual([])
    expect(localRes.rejected[0]!.error).toContain('escapes project')
    expect(await readFile(extPath, 'utf8')).toContain('keep local')
  })

  test('add_reference refuses symlinked references dir or file and never leaks target into blobs', async () => {
    const skillDir = join(home, '.agents', 'skills', 'ref-target')
    await mkdir(skillDir, { recursive: true })
    await writeFile(join(skillDir, 'SKILL.md'), '---\nname: ref-target\ndescription: Ref.\ncreated_by: skillmine\n---\nbody\n')
    await symlink(outside, join(skillDir, 'references'))

    const skills = await discoverSkills({ home })
    const res1 = await applyEdits([{ action: 'add_reference', name: 'ref-target', file: 'note.md', content: 'hi', reason: 'r', sources: [] }], { store, layout: defaultLayout(home), project, catalog: skills, backup: false })
    expect(res1.applied).toEqual([])
    expect(res1.rejected[0]!.error).toContain('symlink')
    await expect(lstat(join(outside, 'note.md'))).rejects.toThrow()

    await rm(join(skillDir, 'references'))
    await mkdir(join(skillDir, 'references'), { recursive: true })
    const secretFile = join(outside, 'secret.txt')
    await writeFile(secretFile, 'TOP_SECRET_FILE_CONTENT')
    await symlink(secretFile, join(skillDir, 'references', 'note.md'))

    const res2 = await applyEdits([{ action: 'add_reference', name: 'ref-target', file: 'note.md', content: 'hi', reason: 'r', sources: [] }], { store, layout: defaultLayout(home), project, catalog: skills, backup: false })
    expect(res2.applied).toEqual([])
    expect(res2.rejected[0]!.error).toContain('symlink')
    const blobs = await readdir(store.blobsDir)
    for (const b of blobs) {
      expect(await readFile(join(store.blobsDir, b), 'utf8')).not.toContain('TOP_SECRET_FILE_CONTENT')
    }
  })

  test('Store.getBlob and Store.backup block path traversal', async () => {
    await writeFile(join(home, 'secret.txt'), 'secret-outside-blobs')
    expect(await store.getBlob('../../secret.txt')).toBeUndefined()
    expect(await store.getBlob('../ledger.jsonl')).toBeUndefined()
    await expect(store.backup(join(home, '.agents', 'skills'), '../escape')).rejects.toThrow('invalid backup run id')
    await expect(store.backup(join(home, '.agents', 'skills'), 'a/b')).rejects.toThrow('invalid backup run id')
  })

  test('undo rejects traversal paths, invalid archivedTo, and symlink escapes', async () => {
    const victimDir = join(outside, 'victim-skill')
    await mkdir(victimDir, { recursive: true })
    const victimFile = join(victimDir, 'SKILL.md')
    await writeFile(victimFile, 'precious')

    const badCreate: LedgerEntry = {
      id: 'e_trav',
      run: 'run_1',
      ts: Date.now(),
      status: 'applied',
      action: 'create',
      name: 'victim-skill',
      path: `${home}/.agents/skills/../../outside/victim-skill/SKILL.md`,
      before: null,
      after: sha256('precious'),
      owner: 'skillmine',
      reason: 'r',
      sources: [],
    }
    await store.append(badCreate)
    const u1 = await undo(store, { id: 'e_trav' })
    expect(u1.undone).toEqual([])
    expect(u1.skipped[0]!.reason).toContain('unsafe')
    expect(await readFile(victimFile, 'utf8')).toBe('precious')

    const badArchive: LedgerEntry = {
      id: 'e_arch',
      run: 'run_2',
      ts: Date.now(),
      status: 'applied',
      action: 'archive',
      name: 'restored-skill',
      path: join(home, '.agents', 'skills', 'restored-skill', 'SKILL.md'),
      archivedTo: victimDir,
      before: null,
      after: null,
      owner: 'skillmine',
      reason: 'r',
      sources: [],
    }
    await store.append(badArchive)
    const u2 = await undo(store, { id: 'e_arch' })
    expect(u2.undone).toEqual([])
    expect(u2.skipped[0]!.reason).toContain('outside')
    expect(await readFile(victimFile, 'utf8')).toBe('precious')

    const created = await applyEdits(
      [{ action: 'create', kind: 'skill', name: 'sym-ref-undo', scope: 'global', description: 'Desc.', content: 'Body.', reason: 'r', sources: [] }],
      { store, layout: defaultLayout(home), project, backup: false },
    )
    const skillDir = join(home, '.agents', 'skills', 'sym-ref-undo')
    await symlink(outside, join(skillDir, 'references'))
    const u3 = await undo(store, { id: created.applied[0]!.id })
    expect(u3.undone).toEqual([])
    expect(u3.skipped[0]!.reason).toContain('references')
    expect((await lstat(outside)).isDirectory()).toBe(true)

    const created2 = await applyEdits(
      [{ action: 'create', kind: 'skill', name: 'sym-file-undo', scope: 'global', description: 'Desc.', content: 'Body.', reason: 'r', sources: [] }],
      { store, layout: defaultLayout(home), project, backup: false },
    )
    const filePath = created2.applied[0]!.path
    const copied = join(outside, 'copied-skill.md')
    await writeFile(copied, await readFile(filePath, 'utf8'))
    await rm(filePath)
    await symlink(copied, filePath)
    const u4 = await undo(store, { id: created2.applied[0]!.id })
    expect(u4.undone).toEqual([])
    expect(u4.skipped[0]!.reason).toContain('symlink')
    expect(await readFile(copied, 'utf8')).toContain('Body.')
  })
})

describe('CLI, reader, and parser hardening', () => {
  test('preset rejects flag-like or malformed planner models', () => {
    expect(() => preset('claude', '--dangerously-skip-permissions')).toThrow('invalid planner model')
    expect(() => preset('codex', 'model with spaces')).toThrow('invalid planner model')
    expect(() => preset('agy', 'gemini\n-x')).toThrow('invalid planner model')
    expect(preset('claude', 'claude-sonnet-4-5').argv).toContain('claude-sonnet-4-5')
  })

  test('AntigravityReader skips conversation_id values with path traversal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'skillmine-ag-sec-'))
    try {
      await mkdir(join(root, 'conversations'), { recursive: true })
      const outsideDb = new Database(join(root, 'outside.db'))
      outsideDb.run('create table steps (idx integer, step_type integer, step_payload blob)')
      outsideDb.close()
      const sdb = new Database(join(root, 'conversation_summaries.db'))
      sdb.run('create table conversation_summaries (conversation_id text, workspace_uris text, last_modified_time text, parent_conversation_id text)')
      sdb.run("insert into conversation_summaries values ('../outside', '[]', ?, '')", [new Date().toISOString()])
      sdb.close()
      const refs = await new AntigravityReader(root).discover({ since: 0 })
      expect(refs).toEqual([])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('protoStrings handles deeply nested payloads without stack overflow', () => {
    let payload = new Uint8Array([0x0a, 0x14, ...new TextEncoder().encode('12345678901234567890')])
    for (let i = 0; i < 80; i++) {
      const next = new Uint8Array(2 + payload.length)
      next[0] = 0x0a
      next[1] = payload.length
      if (payload.length < 128) {
        next.set(payload, 2)
        payload = next
      } else {
        break
      }
    }
    expect(() => protoStrings(payload)).not.toThrow()
  })
})
