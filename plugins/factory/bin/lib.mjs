// factory spine: pure logic, no I/O. The CLI (factory.mjs) does the GitHub and git calls.
// Job state lives on GitHub: one stage label on the issue, plus a hidden marker in the
// factory's latest state comment. Nothing important is kept on disk, so cloud and local
// runs can pick up each other's jobs.

const DEFAULTS = {
  base_branch: 'main',
  max_rounds: 3,
  jobs_per_run: 1,
  protected_paths: [],
  must_change: [],
  labels: {
    queue: 'factory',
    building: 'factory:building',
    needs_info: 'factory:needs-info',
    ready: 'factory:ready',
    needs_human: 'factory:needs-human'
  }
}
const CONFIG_PATH = '.claude/factory.json'

// Cheapest model that does each job well. Risk comes from intake.
const MODELS = {
  intake: 'sonnet',
  planner: 'sonnet',
  builder: { low: 'sonnet', medium: 'sonnet', high: 'opus' },
  verifier: { low: 'sonnet', medium: 'sonnet', high: 'opus' },
  reviewers: {
    code: { low: 'haiku', medium: 'sonnet', high: 'sonnet' },
    security: 'opus',
    ui: 'sonnet'
  }
}
// Which extra review lens each intake surface adds.
const SURFACE_LENS = { ui: 'ui', security: 'security', data: 'security' }
const RISKS = ['low', 'medium', 'high']

const isObj = v => v && typeof v === 'object' && !Array.isArray(v)
function merge (base, over) {
  if (!isObj(over)) return over === undefined ? base : over
  const out = { ...base }
  for (const k of Object.keys(over)) out[k] = isObj(base?.[k]) ? merge(base[k], over[k]) : over[k]
  return out
}

export function loadConfig (raw) {
  const c = { ...DEFAULTS, ...raw, labels: { ...DEFAULTS.labels, ...(raw?.labels ?? {}) }, models: merge(MODELS, raw?.models) }
  if (typeof c.checks !== 'string' || !c.checks.trim()) throw new Error(`${CONFIG_PATH}: "checks" must be the command that runs the repo's tests, typecheck and lint`)
  for (const k of ['max_rounds', 'jobs_per_run']) {
    if (!Number.isInteger(c[k]) || c[k] < 1) throw new Error(`${CONFIG_PATH}: "${k}" must be a whole number of 1 or more`)
  }
  if (!Array.isArray(c.protected_paths)) throw new Error(`${CONFIG_PATH}: "protected_paths" must be a list`)
  c.protected_paths = [...new Set([...c.protected_paths, CONFIG_PATH])]
  if (!Array.isArray(c.must_change) || c.must_change.some(p => typeof p !== 'string' || !p.trim())) throw new Error(`${CONFIG_PATH}: "must_change" must be a list of paths every job must change (for example docs/STATUS.md)`)
  return c
}

const names = issue => (issue.labels ?? []).map(l => typeof l === 'string' ? l : l.name)

// Next job: a job already building comes first (resume), then the oldest queued issue.
export function pickNext (issues, cfg) {
  const L = cfg.labels
  const parked = [L.needs_info, L.ready, L.needs_human]
  const open = issues
    .filter(i => i.state === 'open' && !i.pull_request && names(i).includes(L.queue))
    .filter(i => !names(i).some(n => parked.includes(n)))
    .sort((a, b) => a.number - b.number)
  const resume = open.find(i => names(i).includes(L.building))
  if (resume) return { action: 'resume', number: resume.number, title: resume.title }
  const start = open[0]
  return start ? { action: 'start', number: start.number, title: start.title } : null
}

const MARKER = /^<!-- factory-state (\{[^\n]*\}) -->/

export function stateComment (state, text) {
  return `<!-- factory-state ${JSON.stringify({ stage: state.stage, round: state.round })} -->\n${text}`
}

// Latest marker wins. A marker only counts at the very start of a comment, and, when
// `author` is given, only in comments that author wrote, so quoted text can't move a job.
export function parseState (comments, author) {
  let state = { stage: 'new', round: 0 }
  for (const c of comments) {
    if (author && c.user?.login !== author) continue
    const m = MARKER.exec(c.body ?? '')
    if (!m) continue
    try {
      const s = JSON.parse(m[1])
      if (typeof s.stage === 'string' && Number.isInteger(s.round)) state = { stage: s.stage, round: s.round }
    } catch { /* not ours */ }
  }
  return state
}

const RETRY = 'retry'
const MOVES = {
  new: { start: 'intake' },
  'needs-info': { start: 'intake', reject: 'rejected' },
  intake: { accept: 'plan', ask: 'needs-info', reject: 'rejected' },
  plan: { done: 'build', ask: 'needs-info' },
  build: { done: 'gate', blocked: 'needs-human' },
  gate: { pass: 'verify', fail: RETRY },
  verify: { pass: 'pr', fail: RETRY },
  pr: { done: 'review' },
  review: { pass: 'ready', changes: RETRY },
  'needs-human': { rework: 'build', reject: 'rejected' },
  ready: { rework: 'build', reject: 'rejected' }
}
export const STAGES = Object.keys(MOVES).concat('rejected')

export function advance (state, verdict, cfg) {
  const to = MOVES[state.stage]?.[verdict]
  if (!to) throw new Error(`illegal move: ${state.stage} --${verdict}-->`)
  if (to === RETRY) {
    return state.round < cfg.max_rounds
      ? { stage: 'build', round: state.round + 1 }
      : { stage: 'needs-human', round: state.round }
  }
  if (to === 'build' && (state.stage === 'plan' || verdict === 'rework')) return { stage: 'build', round: 1 }
  return { stage: to, round: state.round }
}

export function labelChanges (stage, cfg) {
  const L = cfg.labels
  const stageLabels = [L.building, L.needs_info, L.ready, L.needs_human]
  const want = {
    'needs-info': L.needs_info, ready: L.ready, 'needs-human': L.needs_human, rejected: null
  }
  const add = stage in want ? want[stage] : L.building
  if (add === null) return { add: [], remove: [L.queue, ...stageLabels] }
  return { add: [add], remove: stageLabels.filter(l => l !== add) }
}

export function branchName (number) {
  const n = Number(number)
  if (!Number.isInteger(n) || n < 1 || String(number) !== String(n)) throw new Error(`not an issue number: ${number}`)
  return `claude/factory-${n}`
}

// A path ending in "/" protects the whole folder; anything else is an exact file.
export function protectedHits (changed, cfg) {
  return changed.filter(f => cfg.protected_paths.some(p => p.endsWith('/') ? f.startsWith(p) : f === p))
}

// Paths every job branch must change (a trailing "/" means anything under that folder).
export function missingChanges (changed, cfg) {
  const hit = p => changed.some(f => p.endsWith('/') ? f.startsWith(p) : f === p)
  return cfg.must_change.filter(p => !hit(p))
}

export function repoFromRemote (url) {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url) ??
    /\/git\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url)
  if (!m) throw new Error(`can't read owner/repo from git remote: ${url}`)
  return `${m[1]}/${m[2]}`
}

// intake.md starts with header lines: DECISION, RISK, SURFACES.
export function parseIntake (text) {
  const h = {}
  for (const line of text.split('\n')) {
    if (!line.trim()) break
    const m = /^([A-Z]+):\s*(.*)$/.exec(line.trim())
    if (m) h[m[1]] = m[2].trim()
  }
  if (!['ACCEPT', 'ASK', 'REJECT'].includes(h.DECISION)) throw new Error('intake.md must start with DECISION: ACCEPT, ASK or REJECT')
  const surfaces = (h.SURFACES ?? '').split(',').map(x => x.trim()).filter(x => x && x !== 'none')
  return { decision: h.DECISION, risk: h.RISK, surfaces }
}

const pick = (v, risk) => typeof v === 'string' ? v : v[risk]

// Risk and surfaces -> the job's models and review lenses.
export function route ({ risk, surfaces }, cfg) {
  if (!RISKS.includes(risk)) throw new Error(`unknown risk "${risk}" (want ${RISKS.join(', ')})`)
  const M = cfg.models
  const reviewers = { code: pick(M.reviewers.code, risk) }
  for (const s of surfaces) {
    const lens = SURFACE_LENS[s]
    if (!lens) throw new Error(`unknown surface "${s}" (want ${Object.keys(SURFACE_LENS).join(', ')}, none)`)
    reviewers[lens] = pick(M.reviewers[lens], risk)
  }
  return { builder: pick(M.builder, risk), verifier: pick(M.verifier, risk), reviewers }
}

// After the factory's last state comment, did the issue author or the operator answer?
export function repliedSince (comments, author, operator) {
  let asked = false
  let replied = false
  for (const c of comments) {
    const who = c.user?.login
    if (who === operator && MARKER.test(c.body ?? '')) { asked = true; replied = false } else if (asked && (who === author || who === operator)) replied = true
  }
  return replied
}

export const isBuilderAgent = type => typeof type === 'string' && /(^|:)builder$/.test(type)

// ---- Evidence: the script reads each step's verdict itself ----
// The orchestrator never says "it passed": `move` reads the agent's file or the
// gate's record and derives the verdict. A missing or malformed file is refused.

export const EVIDENCE_STAGES = new Set(['intake', 'plan', 'build', 'gate', 'verify', 'review'])

const FIRST_LINE = {
  intake: { file: () => 'intake.md', map: { 'DECISION: ACCEPT': 'accept', 'DECISION: ASK': 'ask', 'DECISION: REJECT': 'reject' } },
  plan: { file: () => 'check-plan.md', map: { 'PLAN: READY': 'done', 'PLAN: BLOCKED': 'ask' } },
  build: { file: () => 'build.md', map: { 'STATUS: READY': 'done', 'STATUS: BLOCKED': 'blocked' } },
  verify: { file: r => `verify-${r}.md`, map: { 'VERDICT: PASS': 'pass', 'VERDICT: FAIL': 'fail' } }
}

const firstLine = text => (text ?? '').split('\n', 1)[0].trim()

export function gateRecord ({ commit, exit, synced, checks }) {
  return `GATE-RECORD\nCOMMIT: ${commit}\nEXIT: ${exit}\nSYNCED: ${synced ? 'yes' : 'no'}\nCHECKS: ${checks}\n`
}

export function parseGateRecord (text) {
  const lines = (text ?? '').split('\n')
  if (lines[0] !== 'GATE-RECORD') return null
  const h = {}
  for (const l of lines.slice(1, 5)) { const i = l.indexOf(': '); if (i > 0) h[l.slice(0, i)] = l.slice(i + 2) }
  if (!h.COMMIT || !/^-?\d+$/.test(h.EXIT ?? '')) return null
  return { commit: h.COMMIT, exit: Number(h.EXIT), synced: h.SYNCED === 'yes' }
}

function gateFor (files, head) {
  const rec = parseGateRecord(files['gate.log'])
  if (!rec) throw new Error('no gate record: run `factory.mjs gate <n>` first')
  if (rec.commit !== head) throw new Error(`gate.log is for another commit (${rec.commit.slice(0, 7)}), not HEAD ${head.slice(0, 7)}: run the gate again`)
  return rec
}

export function evidenceVerdict (stage, files, { round, head, lenses }) {
  const rule = FIRST_LINE[stage]
  if (rule) {
    const name = rule.file(round)
    if (!(name in files)) throw new Error(`${name} is missing: the ${stage} step didn't write its file`)
    const v = rule.map[firstLine(files[name])]
    if (!v) throw new Error(`${name} starts with "${firstLine(files[name])}", want one of: ${Object.keys(rule.map).join(' | ')}`)
    return v
  }
  if (stage === 'gate') return gateFor(files, head).exit === 0 ? 'pass' : 'fail'
  if (stage === 'review') {
    const verdicts = lenses.map(l => {
      const name = `review-${l}-${round}.md`
      if (!(name in files)) throw new Error(`${name} is missing: the ${l} review hasn't finished`)
      const line = firstLine(files[name])
      if (line !== 'VERDICT: PASS' && line !== 'VERDICT: CHANGES') throw new Error(`${name} starts with "${line}", want VERDICT: PASS | VERDICT: CHANGES`)
      return line
    })
    if (verdicts.includes('VERDICT: CHANGES')) return 'changes'
    let rec
    try { rec = gateFor(files, head) } catch (e) { throw new Error(`all reviews passed; now run \`factory.mjs gate <n> --sync\` (${e.message})`) }
    if (!rec.synced) throw new Error('all reviews passed; now run `factory.mjs gate <n> --sync` so the branch is checked on the latest base')
    return rec.exit === 0 ? 'pass' : 'changes'
  }
  throw new Error(`${stage} has no evidence file`)
}

// Files to delete when a job enters a stage, so a verdict can only come from this run of the step.
// A rework restarts at round 1, so every earlier round's verdicts go too.
export function staleFiles (stage, round, existing, { rework = false } = {}) {
  const roundFile = new RegExp(`^(verify|review-[a-z]+)-${round}\\.md$`)
  const anyRound = /^(verify|review-[a-z]+)-\d+\.md$/
  return existing.filter(f => {
    if (rework && (f === 'build.md' || f === 'gate.log' || anyRound.test(f))) return true
    if (stage === 'intake') return f === 'intake.md' || f === 'route.json'
    if (stage === 'plan') return f === 'check-plan.md'
    if (stage === 'build') return f === 'build.md'
    if (stage === 'gate') return f === 'gate.log'
    if (stage === 'verify' || stage === 'review') return roundFile.test(f) && f.startsWith(stage === 'verify' ? 'verify-' : 'review-')
    return false
  })
}
