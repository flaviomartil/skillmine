import type { MineResult } from './mine.ts'
import type { Analysis } from './analyze.ts'
import { passes } from './classify/types.ts'
import { CLIENTS } from './types.ts'
import { redactSecrets } from './util/redact.ts'

export function dryReport(r: MineResult, samples: number): string {
  const lines: string[] = []
  lines.push(`since ${new Date(r.since).toISOString().slice(0, 10)}`)
  lines.push('')
  lines.push(pad(['client', 'sessions', 'turns', 'windows', 'errors']))
  for (const c of CLIENTS) {
    const s = r.perClient[c]
    if (s.sessions === 0 && s.errors === 0) continue
    lines.push(pad([c, s.sessions, s.turns, s.windows, s.errors]))
  }
  if (r.automated) lines.push(`automated windows dropped ${r.automated}`)
  lines.push('')
  lines.push('signals')
  for (const [k, v] of Object.entries(r.signals)) lines.push(`  ${k.padEnd(16)} ${v}`)
  lines.push('')
  const top = Object.entries(r.projects)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
  if (top.length) {
    lines.push('projects (windows)')
    for (const [p, n] of top) lines.push(`  ${String(n).padStart(5)}  ${p}`)
    lines.push('')
  }
  const picked = r.windows.slice(0, samples)
  if (picked.length) {
    lines.push(`samples (${picked.length} of ${r.windows.length})`)
    for (const w of picked) {
      lines.push(`--- ${w.id}  [${w.signals.join(', ')}]  ${w.project}`)
      lines.push(indent(w.digest.slice(0, 600)))
    }
  }
  return lines.join('\n')
}

export function analysisReport(a: Analysis, samples: number): string {
  const lines: string[] = []
  const s = a.stats
  lines.push('analysis')
  lines.push(`  windows ${s.windows} -> clusters ${s.clusters}  (${s.windows ? Math.round((1 - s.clusters / s.windows) * 100) : 0}% collapsed)`)
  lines.push(`  skills in catalog ${s.skills}`)
  if (s.calls) {
    lines.push(`  classifier calls ${s.calls}, passed ${s.passed}, errors ${a.errors.length}`)
    lines.push('  kind     ' + Object.entries(s.byKind).map(([k, v]) => `${k}=${v}`).join(' '))
    lines.push('  novelty  ' + Object.entries(s.byNovelty).map(([k, v]) => `${k}=${v}`).join(' '))
  }
  const withVerdict = a.clusters.filter((c) => a.verdicts.has(c.id))
  const picked = (withVerdict.length ? withVerdict.filter((c) => passes(a.verdicts.get(c.id)!)) : a.clusters).slice(0, samples)
  if (picked.length) {
    lines.push('')
    lines.push(withVerdict.length ? `passed samples (${picked.length})` : `cluster samples (${picked.length} of ${a.clusters.length})`)
    for (const c of picked) {
      const v = a.verdicts.get(c.id)
      const verdict = v ? `  knowledge=${v.knowledge.toFixed(2)} ${v.kind} ${v.novelty}${v.target ? ' -> ' + v.target : ''}` : ''
      const matches = c.matches.length ? `  matches: ${c.matches.map((m) => `${m.name}(${m.sim.toFixed(2)})`).join(', ')}` : ''
      lines.push(`--- ${c.id}  x${c.members.length}  [${c.rep.signals.join(', ')}]${verdict}`)
      if (matches) lines.push(matches)
      lines.push(indent(c.rep.digest.slice(0, 500)))
    }
  }
  if (a.errors.length) {
    lines.push('')
    lines.push(`errors (${a.errors.length})`)
    for (const e of a.errors.slice(0, 5)) lines.push(`  ${e.cluster}: ${redactSecrets(e.error)}`)
  }
  return lines.join('\n')
}

function pad(cells: (string | number)[]): string {
  const widths = [12, 9, 8, 8, 7]
  return cells.map((c, i) => String(c).padEnd(widths[i] ?? 8)).join('')
}

function indent(s: string): string {
  return s
    .split('\n')
    .map((l) => '    ' + l)
    .join('\n')
}

export function runReport(run: import('./run.ts').RunResult): string {
  const lines: string[] = []
  const t = run.totals
  lines.push(`run ${run.run}`)
  lines.push(`  clusters planned ${t.clusters}, planner calls ${t.plannerCalls}, edits proposed ${t.edits}, applied ${t.applied}, rejected ${t.rejected}, planner errors ${t.errors}`)
  for (const p of run.planned) {
    if (!p.plan && !p.error) continue
    lines.push(`--- ${p.cluster.id}  ${p.error ? 'ERROR ' + redactSecrets(p.error).slice(0, 160) : redactSecrets(p.plan!.summary) || '(no summary)'}`)
    for (const a of p.applied) lines.push(`    applied   ${a.action.padEnd(13)} ${a.name}  ${a.path}`)
    for (const r of p.rejected) lines.push(`    ${r.status.padEnd(9)} ${r.action.padEnd(13)} ${r.name}  ${r.error}`)
    if (p.plan && !p.plan.edits.length) lines.push('    (no edits)')
  }
  if (t.applied) lines.push(`undo everything from this run: skillmine undo --run ${run.run}`)
  return lines.join('\n')
}

export function ledgerReport(entries: import('./apply/store.ts').LedgerEntry[]): string {
  if (!entries.length) return 'ledger is empty'
  return entries
    .map((e) => `${new Date(e.ts).toISOString().slice(0, 16)}  ${e.status.padEnd(11)} ${e.action.padEnd(13)} ${e.name.padEnd(32)} ${e.id}  ${e.error ?? e.path}`)
    .join('\n')
}

export function curateReport(res: import('./curate/index.ts').CurateResult, dryRun: boolean): string {
  const dry = dryRun || res.readOnly
  const mined = res.rows.filter((r) => r.skill.createdBy === 'skillmine')
  const by = (v: import('./curate/index.ts').Verdict) => mined.filter((r) => r.verdict === v)
  const lines = [
    `curate${dry ? ' (dry)' : ''}: ${res.rows.length} skills in catalog, ${mined.length} created by skillmine`,
    `scanned ${res.scanned.sessions} sessions / ${res.scanned.turns} turns, ${res.scanned.uses} new uses recorded`,
    `active ${by('active').length} · fresh ${by('fresh').length} · probation ${by('probation').length} · unreadable ${by('unreadable').length} · locked ${by('locked').length} · stale ${by('stale').length} · archive ${by('archive').length} · pinned ${by('pinned').length}`,
  ]
  const show = mined.filter((r) => r.verdict === 'stale' || r.verdict === 'archive' || r.verdict === 'unreadable' || r.verdict === 'locked').sort((a, b) => b.idleDays - a.idleDays)
  for (const r of show) lines.push(`  ${r.verdict.padEnd(10)} ${r.skill.name.padEnd(36)} idle ${String(r.idleDays).padStart(3)}d  uses ${r.usage.use_count}  ${r.skill.realpath}${r.error ? `  (${r.error})` : ''}`)
  if (res.readOnly && !dryRun) lines.push('scoped to a project: report only, no uses recorded and nothing archived (run curate without --project to record)')
  if (res.scanErrors.length) lines.push(`scan incomplete for ${res.scanErrors.join(', ')}: their uses are not recorded this run and the watermark did not move`)
  if (res.archiveDisabled) lines.push(res.archiveDisabled)
  if (res.archived.length) lines.push(`archived ${res.archived.length} (run ${res.run}; undo with: skillmine undo --run ${res.run})`)
  else if (!dry && !res.archiveDisabled && by('archive').length) lines.push(`archive candidates were rejected: ${res.rejected.map((r) => r.error).join('; ')}`)
  return lines.join('\n')
}
