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
    needs_human: 'factory:needs-human',
    verify_app: 'factory:verify-app',
    device_check: 'factory:device-check',
    done: 'factory:done',
    needs_device: 'factory:needs-device'
  }
}
// The done gate: one job at a time, and "done" means merged and proven in the app.
const DONE_GATE = {
  enabled: true,
  workflows: [], // workflow files an app-proof run may come from; empty = any workflow in the repo
  commit_marker: null, // e.g. "APP_COMMIT": a line `APP_COMMIT: <sha>` in the run's job logs names the code under test
  min_screenshots: 1,
  min_videos: 1,
  check: null, // the repo's own done check, a command run with FACTORY_* env; must exit 0
  device_check: 'off', // off | label (jobs labeled needs_device) | always
  approvers: [], // logins whose DEVICE CHECK comment counts; empty = the repo owner
  exempt: [] // issue numbers that never block (record why in the repo's decisions)
}
const DEVICE_MODES = ['off', 'label', 'always']
const CONFIG_PATH = '.claude/factory.json'

// Cheapest model that does each job well. Risk comes from intake.
const MODELS = {
  intake: 'sonnet',
  planner: 'sonnet',
  app_verifier: 'sonnet',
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
  const c = { ...DEFAULTS, ...raw, labels: { ...DEFAULTS.labels, ...(raw?.labels ?? {}) }, models: merge(MODELS, raw?.models), done_gate: { ...DONE_GATE, ...(raw?.done_gate ?? {}) } }
  if (typeof c.checks !== 'string' || !c.checks.trim()) throw new Error(`${CONFIG_PATH}: "checks" must be the command that runs the repo's tests, typecheck and lint`)
  for (const k of ['max_rounds', 'jobs_per_run']) {
    if (!Number.isInteger(c[k]) || c[k] < 1) throw new Error(`${CONFIG_PATH}: "${k}" must be a whole number of 1 or more`)
  }
  if (!Array.isArray(c.protected_paths) || c.protected_paths.some(p => typeof p !== 'string' || !p.trim())) throw new Error(`${CONFIG_PATH}: "protected_paths" must be a list of paths`)
  c.protected_paths = [...new Set([...c.protected_paths, CONFIG_PATH])]
  if (!Array.isArray(c.must_change) || c.must_change.some(p => typeof p !== 'string' || !p.trim())) throw new Error(`${CONFIG_PATH}: "must_change" must be a list of paths every job must change (for example docs/STATUS.md)`)
  c.done_gate_explicit = Boolean(isObj(raw?.done_gate))
  const d = c.done_gate
  const bad = (k, want) => { throw new Error(`${CONFIG_PATH}: "done_gate.${k}" must be ${want}`) }
  if (typeof d.enabled !== 'boolean') bad('enabled', 'true or false')
  if (!Array.isArray(d.workflows) || d.workflows.some(w => typeof w !== 'string' || !w.trim())) bad('workflows', 'a list of workflow files, for example .github/workflows/e2e.yml')
  if (d.commit_marker !== null && (typeof d.commit_marker !== 'string' || !/^[A-Za-z0-9_-]+$/.test(d.commit_marker))) bad('commit_marker', 'null or one word, for example APP_COMMIT')
  for (const k of ['min_screenshots', 'min_videos']) if (!Number.isInteger(d[k]) || d[k] < 0) bad(k, 'a whole number of 0 or more')
  if (d.check !== null && (typeof d.check !== 'string' || !d.check.trim())) bad('check', 'null or the command of the repo\'s own done check')
  if (!DEVICE_MODES.includes(d.device_check)) bad('device_check', DEVICE_MODES.join(', '))
  if (!Array.isArray(d.approvers) || d.approvers.some(a => typeof a !== 'string' || !a.trim())) bad('approvers', 'a list of GitHub logins')
  if (!Array.isArray(d.exempt) || d.exempt.some(n => !Number.isInteger(n) || n < 1)) bad('exempt', 'a list of issue numbers')
  return c
}

const names = issue => (issue.labels ?? []).map(l => typeof l === 'string' ? l : l.name)

// Next job: a job already building comes first (resume), then the oldest queued issue.
export function pickNext (issues, cfg) {
  const L = cfg.labels
  const parked = [L.needs_info, L.ready, L.needs_human, L.verify_app, L.device_check, L.done]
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
  const last = parseHistory(comments, author).at(-1)
  return last ? { stage: last.stage, round: last.round } : { stage: 'new', round: 0 }
}

const FOOTER = /\n-{3,}\n_Generated by[\s\S]*$/
// Every move of a job, oldest first: the task's log. Same trust rule as parseState.
export function parseHistory (comments, author) {
  const out = []
  for (const c of comments) {
    if (author && c.user?.login !== author) continue
    const body = c.body ?? ''
    const m = MARKER.exec(body)
    if (!m) continue
    let s
    try { s = JSON.parse(m[1]) } catch { continue }
    if (typeof s.stage !== 'string' || !Number.isInteger(s.round)) continue
    // Body: marker line, the "**factory:** a → b" line, then an optional note after a blank line.
    const rest = body.slice(m[0].length).replace(FOOTER, '').split('\n')
    const note = rest.slice(2).join('\n').trim()
    out.push({ stage: s.stage, round: s.round, at: c.created_at ?? '', url: c.html_url ?? '', note })
  }
  return out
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
  ready: { rework: 'build', reject: 'rejected', merged: 'verify-app' },
  'verify-app': { pass: 'done', fail: 'needs-human' },
  'device-check': { pass: 'done', fail: 'needs-human' }
}
export const STAGES = Object.keys(MOVES).concat('rejected', 'done')

export function advance (state, verdict, cfg, { device = false } = {}) {
  let to = MOVES[state.stage]?.[verdict]
  if (!to) throw new Error(`illegal move: ${state.stage} --${verdict}-->`)
  if (state.stage === 'verify-app' && to === 'done' && device) to = 'device-check'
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
  const stageLabels = [L.building, L.needs_info, L.ready, L.needs_human, L.verify_app, L.device_check, L.done]
  const want = {
    'needs-info': L.needs_info, ready: L.ready, 'needs-human': L.needs_human, rejected: null,
    'verify-app': L.verify_app, 'device-check': L.device_check, done: L.done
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
  return { decision: h.DECISION, risk: h.RISK, surfaces, device: h.DEVICE === 'yes' }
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

export const EVIDENCE_STAGES = new Set(['intake', 'plan', 'build', 'gate', 'verify', 'review', 'verify-app'])

const FIRST_LINE = {
  intake: { file: () => 'intake.md', map: { 'DECISION: ACCEPT': 'accept', 'DECISION: ASK': 'ask', 'DECISION: REJECT': 'reject' } },
  plan: { file: () => 'check-plan.md', map: { 'PLAN: READY': 'done', 'PLAN: BLOCKED': 'ask' } },
  build: { file: () => 'build.md', map: { 'STATUS: READY': 'done', 'STATUS: BLOCKED': 'blocked' } },
  verify: { file: r => `verify-${r}.md`, map: { 'VERDICT: PASS': 'pass', 'VERDICT: FAIL': 'fail' } },
  'verify-app': { file: () => 'app-verify.md', map: { 'VERDICT: PASS': 'pass', 'VERDICT: FAIL': 'fail' } }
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
  if (stage === 'verify-app' && !('app-proof.json' in files)) throw new Error('app-proof.json is missing: run `factory.mjs proof <n> --run <url> --shot <url> --video <url>` first')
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
    if (stage === 'verify-app') return f === 'app-proof.json' || f === 'app-verify.md'
    if (stage === 'verify' || stage === 'review') return roundFile.test(f) && f.startsWith(stage === 'verify' ? 'verify-' : 'review-')
    return false
  })
}

// ---- The done gate ----
// A job is done only when every loop stage happened, its PR merged, app proof on the
// base branch was checked by the script and the app-verifier, and (when required) a
// person posted a device check. Until then no other job may start.

const PROOF_HEAD = /^Proof of done for PR #\d+ /
const LOOP = ['intake', 'plan', 'build', 'gate', 'verify', 'pr', 'review', 'ready', 'verify-app']
export const requiredStages = device => device ? [...LOOP, 'device-check'] : [...LOOP]

export const missingStages = (history, required) => required.filter(s => !history.some(h => h.stage === s))

export function needsDevice (job, cfg) {
  const mode = cfg.done_gate.device_check
  if (mode === 'always') return true
  if (mode === 'label') return names(job).includes(cfg.labels.needs_device)
  return false
}

const F = '`factory.mjs'
const NEXT_STEP = {
  'needs-info': n => `waiting for an answer on issue #${n}: answer it, or reject the job (\`/factory reject #${n} <reason>\`)`,
  'needs-human': n => `needs you: send feedback for another round, or reject it (\`/factory <feedback on #${n}>\`)`,
  ready: n => `merge its PR (a person does), then ${F} move ${n} merged\``,
  'verify-app': n => `prove it in the app: ${F} proof ${n} --run <Actions run URL> --shot <url> --video <url>\`, the app-verifier, then ${F} move ${n}\``,
  'device-check': n => `needs a device check: an approver comments \`DEVICE CHECK: PASS\` (or FAIL) on #${n}, then ${F} move ${n}\``
}
const nextStep = (stage, n) => (NEXT_STEP[stage] ?? (x => `in progress (${stage}): finish it with \`/factory run ${x}\``))(n)

// jobs: [{ number, title, labels, history }] for every issue that carries the queue label, open or closed.
export function blockers (jobs, number, cfg) {
  const d = cfg.done_gate
  if (!d.enabled) return []
  const out = []
  for (const j of jobs) {
    if (j.number === number || d.exempt.includes(j.number)) continue
    const stage = j.history.at(-1)?.stage ?? 'new'
    if (stage === 'new') continue
    if (stage === 'rejected') {
      // Rejecting can't undo a merge: merged code still has to be proven (or reverted by a person).
      if (j.merged) out.push({ number: j.number, title: j.title, stage, need: 'rejected after its PR merged: the merged code is unproven. A person decides: prove it in the app, or revert the merge' })
      continue
    }
    if (stage === 'done') {
      const miss = missingStages(j.history, requiredStages(needsDevice(j, cfg)))
      if (miss.length) out.push({ number: j.number, title: j.title, stage, need: `marked done without ${miss.join(', ')}: reopen it with a person's OK` })
      else if (!j.history.slice(-2).some(h => PROOF_HEAD.test(h.note ?? ''))) out.push({ number: j.number, title: j.title, stage, need: 'its done comment has no proof block: it was not moved by `factory.mjs move`' })
      continue
    }
    out.push({ number: j.number, title: j.title, stage, need: nextStep(stage, j.number) })
  }
  return out.sort((a, b) => a.number - b.number)
}

// May `next` hand out this pick? Only the single unfinished job may continue.
export function nextBlocked (pick, list) {
  if (!list.length) return false
  if (!pick || pick.action === 'start') return true
  return !list.every(b => b.number === pick.number)
}

const RUN_URL = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)(?:[/?#].*)?$/
export function parseRunUrl (v, repo) {
  const s = String(v ?? '').trim()
  if (/^\d+$/.test(s)) return Number(s)
  const m = RUN_URL.exec(s)
  if (!m) throw new Error(`not an Actions run link: ${s}`)
  if (m[1].toLowerCase() !== repo.toLowerCase()) throw new Error(`the run must be in ${repo}, not ${m[1]}`)
  return Number(m[2])
}

// What a proof link points at. Only this repo's files, its run artifacts, or GitHub attachments count.
export function linkKind (url, repo) {
  const esc = repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const s = String(url ?? '').trim().replace(/[?#].*$/, '')
  const dec = v => { try { return decodeURIComponent(v) } catch { return null } }
  let m = new RegExp(`^https://github\\.com/${esc}/(?:blob|raw)/([^/]+)/(.+)$`, 'i').exec(s)
  if (m) { const path = dec(m[2]); return path === null ? null : { kind: 'repo', ref: m[1], path } }
  m = new RegExp(`^https://raw\\.githubusercontent\\.com/${esc}/([^/]+)/(.+)$`, 'i').exec(s)
  if (m) { const path = dec(m[2]); return path === null ? null : { kind: 'repo', ref: m[1], path } }
  if (new RegExp(`^https://github\\.com/${esc}/actions/runs/\\d+/artifacts/\\d+$`, 'i').test(s)) return { kind: 'artifact' }
  if (/^https:\/\/github\.com\/user-attachments\/(assets|files)\/[\w-]+/.test(s)) return { kind: 'attachment' }
  return null
}

// Everything wrong with an app proof; empty means it holds.
// run: the Actions run from the API. appCommit: the code the app ran (from the marker, else the run's commit).
// contains: whether appCommit includes the PR's merge commit. check: the repo's done check, { exit, tail } or null.
export function proofProblems ({ run, base, appCommit, contains, onBase, shots, videos, badLinks, check, cfg }) {
  const d = cfg.done_gate
  const p = []
  if (run.status !== 'completed') p.push(`the run hasn't finished (status ${run.status})`)
  else if (run.conclusion !== 'success') p.push(`the run's result is ${run.conclusion}, not success`)
  const path = String(run.path ?? '').split('@')[0]
  if (d.workflows.length && !d.workflows.includes(path)) p.push(`the run is from ${path}, not one of done_gate.workflows (${d.workflows.join(', ')})`)
  if (run.head_branch !== base) p.push(`the run is not on ${base} (it ran on ${run.head_branch}): prove the merged code`)
  if (!appCommit) p.push(`no "${d.commit_marker}: <sha>" line in the run's job logs, so the code under test is unknown`)
  else if (!contains) p.push(`the app under test (${appCommit.slice(0, 7)}) doesn't contain the merge commit: build or update from ${base} after the merge`)
  else if (!onBase) p.push(`the app under test (${appCommit.slice(0, 7)}) is not on ${base}: build from ${base}, not from another branch`)
  if (shots.length < d.min_screenshots) p.push(`${shots.length} screenshot link(s), need at least ${d.min_screenshots} (--shot <url>)`)
  if (videos.length < d.min_videos) p.push(`${videos.length} video link(s), need at least ${d.min_videos} (--video <url>)`)
  p.push(...badLinks)
  if (check && check.exit !== 0) p.push(`the repo's done check (done_gate.check) failed with exit ${check.exit}: ${check.tail}`)
  return p
}

const DEVICE_LINE = /^DEVICE CHECK: (PASS|FAIL)\b/
// The last DEVICE CHECK comment by an approver after the factory's latest state comment.
export function deviceVerdict (comments, operator, approvers) {
  let found = null
  for (const c of comments) {
    const who = c.user?.login
    const body = c.body ?? ''
    if (who === operator && MARKER.test(body)) { found = null; continue }
    if (!approvers.includes(who)) continue
    const m = DEVICE_LINE.exec(body.trim())
    if (m) found = { verdict: m[1] === 'PASS' ? 'pass' : 'fail', url: c.html_url ?? '', by: who }
  }
  return found
}

const when = iso => iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : ''
const oneLine = t => { const l = (t ?? '').split('\n').find(x => x.trim())?.trim() ?? ''; return (l.length > 160 ? l.slice(0, 157) + '...' : l).replace(/\|/g, '\\|') }

export function formatLog (issue, history) {
  const rows = history.map(h => `| ${when(h.at)} | ${h.stage} | ${h.round} | ${h.url ? `[comment](${h.url})` : ''} | ${oneLine(h.note)} |`)
  return [`## #${issue.number} ${issue.title}`, '', '| When | Stage | Round | Link | Note |', '|---|---|---|---|---|', ...rows, ''].join('\n')
}

// The body of the "done" comment: the proof and every stage the job went through.
export function doneSummary (history, proof) {
  const stages = ['Stages:', ...history.map(h => `- ${when(h.at)} ${h.stage} (round ${h.round})${h.url ? ` ${h.url}` : ''}`)]
  if (!proof) return stages.join('\n')
  const lines = [
    `Proof of done for PR #${proof.pr} (merge ${String(proof.merge_sha).slice(0, 7)}):`,
    `- App run: ${proof.run_url} (code under test ${String(proof.app_commit).slice(0, 7)})`,
    ...proof.shots.map(u => `- Screenshot: ${u}`),
    ...proof.videos.map(u => `- Video: ${u}`)
  ]
  if (proof.device) lines.push(`- Device check: ${proof.device.verdict.toUpperCase()} by ${proof.device.by} (${proof.device.url})`)
  if (proof.check_tail) lines.push('', 'Repo done check:', '```', proof.check_tail, '```')
  return [...lines, '', ...stages].join('\n')
}

// Factory branch numbers a shell command would create, switch to, rename or push.
// The plugin's PreToolUse hook runs the start gate for each, a second lock behind `move start`.
// `current` is the checked-out branch, for a bare `git push`. Read-only git commands pass.
const WRITE_GIT = /\bgit(?:\s+-[cC]\s+\S+|\s+-[pP]\b|\s+--[\w-]+(?:=\S+)?)*\s+(checkout|switch|branch|worktree|push|update-ref|symbolic-ref|reset)\b([^;&|\n]*)/g
const FACTORY_REF = /claude\/factory-(\d+)\b/g
export function factoryBranchTargets (command, current = '') {
  const s = String(command ?? '')
  const found = new Set()
  for (const m of s.matchAll(WRITE_GIT)) {
    const refs = [...m[2].matchAll(FACTORY_REF)].map(x => Number(x[1]))
    refs.forEach(n => found.add(n))
    const cur = /^claude\/factory-(\d+)$/.exec(current)
    if (m[1] === 'push' && !refs.length && cur) found.add(Number(cur[1]))
  }
  if (/\bgh\s+api\b[^;&|\n]*git\/refs/.test(s)) for (const x of s.matchAll(FACTORY_REF)) found.add(Number(x[1]))
  return [...found]
}

// Shell commands that would write the job record by hand. Only `factory.mjs` writes it.
// Reading (grep, git log, gh api GET) is fine; only commands that write to GitHub are checked.
const ONLY_FACTORY = /^\s*node\s+\S*factory\.mjs(?:\s+[^;&|`$<>\n]*)?$/
const WRITES = [
  /\bgh\s+(?:issue|pr)\s+(?:comment|edit|create|close|reopen|review)\b/,
  /\bgh\s+api\b(?=[^;&|\n]*(?:\s-[fF](?:\s|=|[\w-]+=)|\s--(?:raw-)?field(?:\s|=)|\s--input\b|-X\s*(?:POST|PATCH|PUT|DELETE)\b|--method(?:\s+|\s*=\s*)(?:POST|PATCH|PUT|DELETE)\b))/,
  /\bcurl\b(?=[^;&|\n]*(?:\s-d\b|\s--data|-X\s*(?:POST|PATCH|PUT|DELETE)\b))/
]
export function guardProblem (command) {
  const s = String(command ?? '')
  if (ONLY_FACTORY.test(s)) return null
  if (!WRITES.some(w => w.test(s))) return null
  if (/factory-state/.test(s)) return 'a shell command may not write a factory state comment: only `factory.mjs move` does'
  if (/DEVICE CHECK/.test(s)) return 'a DEVICE CHECK comment is a person\'s own word: the factory never writes one'
  if (/\/labels\b/.test(s) || /--(?:add|remove)-label\b/.test(s)) return 'factory labels change only through `factory.mjs move`; a person can change labels on GitHub'
  return null
}

// May job n do work now (build, branch work, move toward ready)? Only when no other job
// blocks it, or when its own PR already merged (rework after a failed app proof must go on,
// or the merged code could never be proven). A job started before others doesn't jump the queue.
export function mayWork (jobs, n, cfg) {
  if (jobs.find(j => j.number === n)?.merged) return { ok: true, blockers: [] }
  const list = blockers(jobs, n, cfg)
  return { ok: !list.length, blockers: list }
}

// Moves that do work on a job need mayWork. Parking (needs-info, needs-human), rejecting and
// the post-merge stages (proving a merged job) never do.
const WORK_STAGES = new Set(['intake', 'plan', 'build', 'gate', 'verify', 'pr', 'review', 'ready'])
export const needsFrontCheck = (from, to) => WORK_STAGES.has(to) && !(from === 'ready' && to !== 'build')
