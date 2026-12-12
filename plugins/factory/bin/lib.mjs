// factory spine: pure logic, no I/O. The CLI (factory.mjs) does the GitHub and git calls.
// Job state lives on GitHub: one stage label on the issue, plus a hidden marker in the
// factory's latest state comment. Nothing important is kept on disk, so cloud and local
// runs can pick up each other's jobs.

const DEFAULTS = {
  base_branch: 'main',
  max_rounds: 3,
  jobs_per_run: 1,
  protected_paths: [],
  labels: {
    queue: 'factory',
    building: 'factory:building',
    needs_info: 'factory:needs-info',
    ready: 'factory:ready',
    needs_human: 'factory:needs-human'
  }
}
const CONFIG_PATH = '.claude/factory.json'

export function loadConfig (raw) {
  const c = { ...DEFAULTS, ...raw, labels: { ...DEFAULTS.labels, ...(raw?.labels ?? {}) } }
  if (typeof c.checks !== 'string' || !c.checks.trim()) throw new Error(`${CONFIG_PATH}: "checks" must be the command that runs the repo's tests, typecheck and lint`)
  for (const k of ['max_rounds', 'jobs_per_run']) {
    if (!Number.isInteger(c[k]) || c[k] < 1) throw new Error(`${CONFIG_PATH}: "${k}" must be a whole number of 1 or more`)
  }
  if (!Array.isArray(c.protected_paths)) throw new Error(`${CONFIG_PATH}: "protected_paths" must be a list`)
  c.protected_paths = [...new Set([...c.protected_paths, CONFIG_PATH])]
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
  'needs-info': { start: 'intake' },
  intake: { accept: 'plan', ask: 'needs-info', reject: 'rejected' },
  plan: { done: 'build', ask: 'needs-info' },
  build: { done: 'gate', blocked: 'needs-human' },
  gate: { pass: 'verify', fail: RETRY },
  verify: { pass: 'pr', fail: RETRY },
  pr: { done: 'review' },
  review: { pass: 'ready', changes: RETRY },
  'needs-human': { rework: 'build' },
  ready: { rework: 'build' }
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

export function repoFromRemote (url) {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url) ??
    /\/git\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url)
  if (!m) throw new Error(`can't read owner/repo from git remote: ${url}`)
  return `${m[1]}/${m[2]}`
}
