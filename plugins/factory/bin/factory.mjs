#!/usr/bin/env node
// factory CLI: the deterministic steps of the loop. Run it from the repo's checkout.
//   factory.mjs config                    print the repo's factory config
//   factory.mjs labels                    create the factory labels if missing
//   factory.mjs next                      which issue to work on: {"action":"start|resume","number":..} or null
//   factory.mjs state <n>                 the job's stage and round
//   factory.mjs move <n> [verdict] [--note text]  advance the job, post the state comment, set the stage label.
//                                         For intake, plan, build, gate, verify and review the verdict is read
//                                         from the job's evidence files; a verdict you pass must match it.
//   factory.mjs route <n>                 models and review lenses from .factory/<n>/intake.md (writes route.json)
//   factory.mjs gate <n> [--sync]         run the checks on the current branch; --sync merges the base in first
//   factory.mjs hook                      SubagentStop hook: nudges the builder when the checks fail
//   factory.mjs blockers [n]              unfinished jobs that stop a new start (exit 1 if any)
//   factory.mjs proof <n> --run <url> [--shot <url>]... [--video <url>]...
//                                         check app proof for a merged job and write .factory/<n>/app-proof.json
//   factory.mjs pretool                   PreToolUse hook: refuses creating or pushing claude/factory-<n> while another job blocks
//   factory.mjs log [n]                   the task log: every move with time, link and note (all jobs without n)
// Uses `gh api` (REST only) and git. Never merges, never pushes to the base branch.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  loadConfig, pickNext, parseState, stateComment, advance, labelChanges,
  branchName, protectedHits, missingChanges, repoFromRemote, route, parseIntake, repliedSince, isBuilderAgent,
  EVIDENCE_STAGES, evidenceVerdict, gateRecord, staleFiles,
  parseHistory, blockers, nextBlocked, needsDevice, parseRunUrl, linkKind, proofProblems,
  deviceVerdict, formatLog, doneSummary, missingStages, requiredStages, factoryBranchTargets, guardProblem, mayWork, needsFrontCheck
} from './lib.mjs'

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const gh = (args, input) => {
  const out = execFileSync('gh', ['api', ...args], { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] })
  return out.trim() ? JSON.parse(out) : null
}
const ghText = args => execFileSync('gh', ['api', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 })
const repo = () => repoFromRemote(git('remote', 'get-url', 'origin'))

// The checks and protected paths always come from the base branch, so a job branch
// can't change the rules it is judged by. Falls back to the working tree before the
// config is first merged.
// strict (the done gate): a failed fetch is refused, never answered from local edits.
function config ({ fromBase = true, strict = false } = {}) {
  const local = () => JSON.parse(readFileSync('.claude/factory.json', 'utf8'))
  if (!fromBase) return loadConfig(local())
  const base = loadConfig(local()).base_branch
  try {
    git('fetch', '-q', '--depth=1', 'origin', base)
  } catch (e) {
    if (strict) throw new Error(`can't fetch ${base} to read the factory config from it (${String(e.message).split('\n')[0]})`)
    return loadConfig(local())
  }
  let text
  try { text = git('show', 'FETCH_HEAD:.claude/factory.json') } catch { return loadConfig(local()) } // not on the base yet: first setup
  return loadConfig(JSON.parse(text))
}

const pages = path => {
  const all = []
  for (let page = 1; page <= 100; page++) {
    const sep = path.includes('?') ? '&' : '?'
    const batch = gh([`${path}${sep}per_page=100&page=${page}`])
    all.push(...batch)
    if (batch.length < 100) return all
  }
  throw new Error(`${path}: more than 10,000 items; refusing to decide from a partial list`)
}

const me = () => gh(['user']).login
const jobDir = n => join('.factory', String(n))
const refuse = msg => { console.error(`refused: ${msg}`); process.exit(1) }

function issueNumber (v) {
  branchName(v) // validates
  return Number(v)
}

// Every job the gate must see: issues with the queue label, issues where the factory posted
// a state comment (even if someone removed the labels), and issues with a claude/factory-<n>
// branch or PR. `merged` says whether a PR from its branch was merged.
function jobs (cfg) {
  const op = me()
  const numbers = new Set()
  const byIssue = new Map()
  for (const c of pages(`repos/${r()}/issues/comments?sort=created&direction=asc`)) {
    const n = Number(/\/issues\/(\d+)$/.exec(c.issue_url ?? '')?.[1])
    if (!n) continue
    if (!byIssue.has(n)) byIssue.set(n, [])
    byIssue.get(n).push(c)
    if (c.user?.login === op && /^<!-- factory-state /.test(c.body ?? '')) numbers.add(n)
  }
  const issues = new Map(pages(`repos/${r()}/issues?state=all&labels=${encodeURIComponent(cfg.labels.queue)}`).filter(i => !i.pull_request).map(i => [i.number, i]))
  for (const n of issues.keys()) numbers.add(n)
  const branchNo = ref => Number(/^claude\/factory-(\d+)$/.exec(ref ?? '')?.[1]) || null
  const merged = new Set()
  for (const p of pages(`repos/${r()}/pulls?state=all`)) {
    const n = branchNo(p.head?.ref)
    if (!n) continue
    numbers.add(n)
    if (p.merged_at) merged.add(n)
  }
  for (const b of pages(`repos/${r()}/branches`)) { const n = branchNo(b.name); if (n) numbers.add(n) }
  const out = []
  for (const n of [...numbers].sort((a, b) => a - b)) {
    let i = issues.get(n)
    if (!i) { try { i = gh([`repos/${r()}/issues/${n}`]) } catch { continue } }
    if (i.pull_request) continue
    out.push({ number: n, title: i.title, state: i.state, labels: i.labels, merged: merged.has(n), history: parseHistory(byIssue.get(n) ?? [], op) })
  }
  return out
}

const blockText = list => 'another factory job is not proven done, so nothing new starts (one job at a time):\n' +
  list.map(b => `  #${b.number} ${b.title ?? ''} [${b.stage}]: ${b.need}`).join('\n')

function mergedPR (n, cfg) {
  const owner = r().split('/')[0]
  const prs = gh([`repos/${r()}/pulls?state=closed&head=${owner}:${branchName(n)}&per_page=100`])
    .filter(p => p.merged_at && p.base?.ref === cfg.base_branch)
    .sort((a, b) => b.merged_at.localeCompare(a.merged_at))
  const pr = prs[0]
  if (!pr) return null
  // After a rework the branch may carry commits the merged PR didn't: those aren't merged.
  if (gh([`repos/${r()}/pulls?state=open&head=${owner}:${branchName(n)}`]).length) return null
  let tip = null
  try { tip = gh([`repos/${r()}/branches/${encodeURIComponent(branchName(n))}`]).commit.sha } catch { /* branch deleted after merge */ }
  return tip && tip !== pr.head.sha ? null : pr
}

const readJob = n => {
  const dir = jobDir(n)
  const files = {}
  for (const f of existsSync(dir) ? readdirSync(dir) : []) files[f] = readFileSync(join(dir, f), 'utf8')
  return files
}

// Re-checks app proof from scratch against GitHub. Used by `proof` and again by `move`,
// so an edited app-proof.json can't pass.
function proveApp (n, input, cfg) {
  const d = cfg.done_gate
  if (!cfg.done_gate_explicit) return { problems: [`the base branch's .claude/factory.json has no "done_gate" block: set the repo's proof rules there (merged) before proving anything`] }
  const pr = mergedPR(n, cfg)
  if (!pr) return { problems: [`no merged PR from ${branchName(n)} into ${cfg.base_branch}`] }
  const runId = parseRunUrl(input.run, r())
  const run = gh([`repos/${r()}/actions/runs/${runId}`])
  let appCommit = run.head_sha
  if (d.commit_marker) {
    appCommit = null
    const re = new RegExp(`${d.commit_marker}[:=]\\s*([0-9a-f]{7,40})\\b`, 'g')
    for (const job of gh([`repos/${r()}/actions/runs/${runId}/jobs?per_page=100`]).jobs) {
      let text = ''
      try { text = ghText([`repos/${r()}/actions/jobs/${job.id}/logs`]) } catch { continue }
      for (const m of text.matchAll(re)) appCommit = m[1]
    }
    if (appCommit && appCommit.length < 40) {
      try { appCommit = gh([`repos/${r()}/commits/${appCommit}`]).sha } catch { /* compare below reports it */ }
    }
  }
  let contains = false
  let onBase = false
  if (appCommit) {
    const has = (from, to) => { try { return ['ahead', 'identical'].includes(gh([`repos/${r()}/compare/${from}...${to}`]).status) } catch { return false } }
    contains = has(pr.merge_commit_sha, appCommit)
    onBase = has(appCommit, cfg.base_branch)
  }
  const badLinks = []
  for (const u of [...input.shots, ...input.videos]) {
    const k = linkKind(u, r())
    if (!k) { badLinks.push(`${u}: not a link to this repo's files, its run artifacts or a GitHub attachment`); continue }
    if (k.kind === 'repo') {
      try { gh([`repos/${r()}/contents/${k.path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(k.ref)}`]) } catch { badLinks.push(`${u}: not found in ${r()} at ${k.ref}`) }
    }
  }
  let check = null
  if (d.check) {
    git('fetch', '-q', 'origin', cfg.base_branch)
    if (git('rev-parse', 'HEAD') !== git('rev-parse', 'FETCH_HEAD') || git('status', '--porcelain', '--untracked-files=no')) return { problems: [`check out ${cfg.base_branch} at its latest commit with no local changes first, so done_gate.check runs exactly the base branch's version`] }
    const env = {
      ...process.env, FACTORY_REPO: r(), FACTORY_ISSUE: String(n), FACTORY_PR: String(pr.number), FACTORY_MERGE_SHA: pr.merge_commit_sha,
      FACTORY_APP_COMMIT: appCommit ?? '', FACTORY_RUN_ID: String(runId), FACTORY_RUN_URL: run.html_url,
      FACTORY_SHOTS: input.shots.join('\n'), FACTORY_VIDEOS: input.videos.join('\n')
    }
    const res = spawnSync('bash', ['-c', d.check], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 })
    check = { exit: res.status ?? 1, tail: `${res.stdout}\n${res.stderr}`.trim().split('\n').slice(-20).join('\n') }
  }
  const problems = proofProblems({ run, base: cfg.base_branch, appCommit, contains, onBase, shots: input.shots, videos: input.videos, badLinks, check, cfg })
  const proof = {
    issue: n, pr: pr.number, merge_sha: pr.merge_commit_sha, run: String(runId), run_url: run.html_url, app_commit: appCommit,
    shots: input.shots, videos: input.videos, check_tail: check?.tail ?? '', checked_at: new Date().toISOString()
  }
  return { problems, proof }
}

const anyMerged = n => {
  const owner = r().split('/')[0]
  return gh([`repos/${r()}/pulls?state=closed&head=${owner}:${branchName(n)}&per_page=100`]).some(p => p.merged_at)
}
const missingStagesFor = (history, device) => missingStages(history, requiredStages(device))
const flagValues = (args, flag) => args.flatMap((a, i) => a === flag && args[i + 1] ? [args[i + 1]] : [])

const [cmd, ...args] = process.argv.slice(2)
const r = () => repo()

// Any refusal from the logic (illegal move, bad evidence, bad config) is one clean
// line for the operator, never a stack trace. Commands that exit themselves
// (gate, blockers, pretool) keep their own exit codes.
try {
switch (cmd) {
  case 'config': {
    console.log(JSON.stringify(config(), null, 2))
    break
  }
  case 'labels': {
    const cfg = config({ fromBase: false })
    const have = new Set(pages(`repos/${r()}/labels`).map(l => l.name))
    const colors = { queue: '0f766e', building: '1d76db', needs_info: 'fbca04', ready: '0e8a16', needs_human: 'b60205', verify_app: '5319e7', device_check: 'd93f0b', done: '0b3d2e', needs_device: 'c5def5' }
    for (const [k, name] of Object.entries(cfg.labels)) {
      if (have.has(name)) continue
      gh([`repos/${r()}/labels`, '-f', `name=${name}`, '-f', `color=${colors[k] ?? 'ededed'}`, '-f', 'description=factory'])
      console.log(`created ${name}`)
    }
    break
  }
  case 'next': {
    const cfg = config()
    const issues = pages(`repos/${r()}/issues?state=open&labels=${encodeURIComponent(cfg.labels.queue)}`)
    let next = pickNext(issues, cfg)
    if (next?.action !== 'resume') {
      // An author who answered a question comes before new work.
      const op = me()
      const waiting = issues.filter(i => !i.pull_request && i.labels.some(l => l.name === cfg.labels.needs_info)).sort((a, b) => a.number - b.number)
      for (const i of waiting) {
        if (repliedSince(pages(`repos/${r()}/issues/${i.number}/comments`), i.user?.login, op)) {
          next = { action: 'answered', number: i.number, title: i.title }
          break
        }
      }
    }
    // The done gate: only the one unfinished job may continue.
    const list = blockers(jobs(config({ strict: true })), null, cfg)
    if (nextBlocked(next, list)) next = { action: 'blocked', blockers: list }
    console.log(JSON.stringify(next))
    break
  }
  case 'pretool': {
    // PreToolUse on Bash. Refuses (exit 2) a command that writes the job record by hand, or that
    // creates, switches to or pushes a claude/factory-<n> branch while another job blocks.
    // Fails closed: if the gate can't be checked, the command is refused.
    let command = ''
    try { command = JSON.parse(readFileSync(0, 'utf8') || '{}').tool_input?.command ?? '' } catch { process.exit(0) }
    const forged = guardProblem(command)
    if (forged) { console.error(`factory done gate: ${forged}`); process.exit(2) }
    let current = ''
    try { current = git('branch', '--show-current') } catch { /* not a repo */ }
    const targets = factoryBranchTargets(command, current)
    if (!targets.length) process.exit(0)
    try {
      const cfg = config({ strict: true })
      const all = jobs(cfg)
      for (const n of targets) {
        const { ok, blockers: list } = mayWork(all, n, cfg)
        if (!ok) { console.error(`factory done gate (claude/factory-${n}): ${blockText(list)}`); process.exit(2) }
      }
    } catch (e) {
      console.error(`factory done gate: couldn't check other jobs (${String(e.message).split('\n')[0]}), so this command is refused. Fix access and retry.`)
      process.exit(2)
    }
    process.exit(0)
  }
  case 'blockers': {
    const cfg = config({ strict: true })
    const list = blockers(jobs(cfg), args[0] ? issueNumber(args[0]) : null, cfg)
    console.log(list.length ? blockText(list) : 'clear: every other factory job is proven done')
    process.exit(list.length ? 1 : 0)
  }
  case 'log': {
    const cfg = config()
    const op = me()
    const all = args[0]
      ? [gh([`repos/${r()}/issues/${issueNumber(args[0])}`])]
      : pages(`repos/${r()}/issues?state=all&labels=${encodeURIComponent(cfg.labels.queue)}`).filter(i => !i.pull_request).sort((a, b) => a.number - b.number)
    console.log(`# Factory log for ${r()}\n`)
    for (const i of all) console.log(formatLog(i, parseHistory(pages(`repos/${r()}/issues/${i.number}/comments`), op)))
    break
  }
  case 'proof': {
    const n = issueNumber(args[0])
    const cfg = config({ strict: true })
    const from = parseState(pages(`repos/${r()}/issues/${n}/comments`), me())
    if (from.stage !== 'verify-app') refuse(`#${n} is at ${from.stage}; proof is recorded at verify-app (after \`move ${n} merged\`)`)
    const input = { run: flagValues(args, '--run')[0], shots: flagValues(args, '--shot'), videos: flagValues(args, '--video') }
    if (!input.run) refuse('give the Actions run that tested the merged app: --run <url>')
    const { problems, proof } = proveApp(n, input, cfg)
    if (problems.length) refuse(`the app proof doesn't hold:\n- ${problems.join('\n- ')}`)
    mkdirSync(jobDir(n), { recursive: true })
    writeFileSync(join(jobDir(n), 'app-proof.json'), JSON.stringify(proof, null, 2) + '\n')
    console.log(`PROOF OK: run ${proof.run} on ${proof.app_commit.slice(0, 7)} contains PR #${proof.pr}. Written to ${join(jobDir(n), 'app-proof.json')}. Next: the app-verifier, then move ${n}.`)
    break
  }
  case 'state': {
    const n = issueNumber(args[0])
    const s = parseState(pages(`repos/${r()}/issues/${n}/comments`), me())
    console.log(JSON.stringify({ number: n, branch: branchName(n), ...s }))
    break
  }
  case 'move': {
    const ni = args.indexOf('--note')
    const note = ni >= 0 ? args.slice(ni + 1) : []
    const [num, given] = (ni >= 0 ? args.slice(0, ni) : args)
    const n = issueNumber(num)
    const cfg = config({ strict: true })
    const from = parseState(pages(`repos/${r()}/issues/${n}/comments`), me())
    let verdict = given
    let body = ''
    let device = false
    if (given === 'reject' && anyMerged(n)) refuse(`a PR from ${branchName(n)} was merged: rejecting can't undo that. Prove it in the app (\`/factory prove ${n}\`), or a person reverts the merge`)
    if (from.stage === 'ready' && given === 'merged') {
      const pr = mergedPR(n, cfg)
      if (!pr) refuse(`${branchName(n)} has no merged PR into ${cfg.base_branch} that includes its latest commit (or a PR from it is still open): the human merges first`)
      body = `PR #${pr.number} merged ${pr.merged_at} (${pr.merge_commit_sha.slice(0, 7)}). Next: prove it in the app on ${cfg.base_branch}.`
    }
    if (from.stage === 'verify-app' || from.stage === 'device-check') {
      device = needsDevice(gh([`repos/${r()}/issues/${n}`]), cfg)
    }
    if (from.stage === 'device-check') {
      const approvers = cfg.done_gate.approvers.length ? cfg.done_gate.approvers : [r().split('/')[0]]
      const dv = deviceVerdict(pages(`repos/${r()}/issues/${n}/comments`), me(), approvers)
      if (!dv) refuse(`no \`DEVICE CHECK: PASS\` or \`DEVICE CHECK: FAIL\` comment from ${approvers.join(', ')} since #${n} entered device-check`)
      if (given && given !== dv.verdict) refuse(`the device check says "${dv.verdict}", not "${given}"`)
      verdict = dv.verdict
      body = `Device check ${dv.verdict.toUpperCase()} by ${dv.by}: ${dv.url}`
    }
    if (EVIDENCE_STAGES.has(from.stage)) {
      const files = readJob(n)
      const lenses = from.stage === 'review' ? Object.keys(JSON.parse(files['route.json'] ?? '{"reviewers":{}}').reviewers) : []
      if (from.stage === 'review' && !lenses.length) refuse('route.json is missing: run `factory.mjs route <n>`')
      const derived = evidenceVerdict(from.stage, files, { round: from.round, head: git('rev-parse', 'HEAD'), lenses })
      if (given && given !== derived) refuse(`the evidence says "${derived}", not "${given}"`)
      verdict = derived
      if (from.stage === 'verify-app' && verdict === 'pass') {
        // The proof is checked again against GitHub, not trusted from the file.
        let saved
        try { saved = JSON.parse(files['app-proof.json']) } catch { refuse('app-proof.json is not valid JSON: run `proof` again') }
        const { problems, proof } = proveApp(n, { run: saved.run, shots: saved.shots ?? [], videos: saved.videos ?? [] }, cfg)
        if (problems.length) refuse(`the app proof doesn't hold any more:\n- ${problems.join('\n- ')}`)
        body = doneSummary(parseHistory(pages(`repos/${r()}/issues/${n}/comments`), me()), proof)
      }
      if (from.stage === 'build' && verdict === 'done') {
        if (git('status', '--porcelain')) refuse('the branch has uncommitted changes')
        git('fetch', '-q', 'origin', branchName(n))
        if (git('rev-parse', 'FETCH_HEAD') !== git('rev-parse', 'HEAD')) refuse(`${branchName(n)} isn't pushed: push it, then move`)
      }
    }
    if (from.stage === 'pr' && verdict === 'done') {
      const owner = r().split('/')[0]
      const prs = gh([`repos/${r()}/pulls?state=open&head=${owner}:${branchName(n)}`])
      if (prs.length !== 1) refuse(`expected one open PR from ${branchName(n)}, found ${prs.length}`)
    }
    if (!verdict) refuse(`stage ${from.stage} needs a verdict`)
    if (from.stage === 'intake' && verdict === 'accept' && !existsSync(join(jobDir(n), 'route.json'))) refuse('run `factory.mjs route <n>` before accepting, so the job has its models and review lenses')
    const to = advance(from, verdict, cfg, { device })
    // The done gate: any move that does work (start, plan, build, ... ready, rework) needs a clear queue.
    if (needsFrontCheck(from.stage, to.stage)) {
      const { ok, blockers: list } = mayWork(jobs(cfg), n, cfg)
      if (!ok) refuse(blockText(list))
    }
    if (to.stage === 'done') {
      // Last line of defence: every loop stage must be on the record.
      const history = parseHistory(pages(`repos/${r()}/issues/${n}/comments`), me())
      const miss = missingStagesFor(history, device)
      if (miss.length) refuse(`#${n} skipped ${miss.join(', ')}: it can't be marked done`)
      if (from.stage === 'device-check') body = `${body}\n\n${doneSummary(history, null)}`
    }
    const existing = existsSync(jobDir(n)) ? readdirSync(jobDir(n)) : []
    for (const f of staleFiles(to.stage, to.round, existing, { rework: verdict === 'rework' })) rmSync(join(jobDir(n), f), { force: true })
    const extra = [body, note.join(' ')].filter(Boolean).join('\n\n')
    const text = `**factory:** ${from.stage} → **${to.stage}** (round ${to.round} of ${cfg.max_rounds})${extra ? `\n\n${extra}` : ''}`
    gh([`repos/${r()}/issues/${n}/comments`, '--input', '-'], JSON.stringify({ body: stateComment(to, text) }))
    const { add, remove } = labelChanges(to.stage, cfg)
    if (add.length) gh([`repos/${r()}/issues/${n}/labels`, '--input', '-'], JSON.stringify({ labels: add }))
    for (const l of remove) {
      try { gh(['-X', 'DELETE', `repos/${r()}/issues/${n}/labels/${encodeURIComponent(l)}`]) } catch { /* not on the issue */ }
    }
    if (from.stage === 'intake' && verdict === 'accept' && cfg.done_gate.device_check === 'label') {
      const routed = JSON.parse(readFileSync(join(jobDir(n), 'route.json'), 'utf8'))
      if (routed.device) gh([`repos/${r()}/issues/${n}/labels`, '--input', '-'], JSON.stringify({ labels: [cfg.labels.needs_device] }))
    }
    console.log(JSON.stringify({ number: n, ...to }))
    break
  }
  case 'route': {
    const n = issueNumber(args[0])
    const dir = join('.factory', String(n))
    const intake = parseIntake(readFileSync(join(dir, 'intake.md'), 'utf8'))
    const routed = { ...route(intake, config()), device: intake.device }
    writeFileSync(join(dir, 'route.json'), JSON.stringify(routed, null, 2) + '\n')
    console.log(JSON.stringify(routed))
    break
  }
  case 'hook': {
    // SubagentStop: only for the builder, only on a factory branch, once per stop.
    // A nudge: the gate still decides. Fails open on its own errors.
    try {
      const ev = JSON.parse(readFileSync(0, 'utf8') || '{}')
      if (ev.stop_hook_active || !isBuilderAgent(ev.agent_type)) process.exit(0)
      if (!/^claude\/factory-\d+$/.test(git('branch', '--show-current'))) process.exit(0)
      const cfg = config()
      const run = spawnSync('bash', ['-c', cfg.checks], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      if (run.status !== 0) {
        const tail = `${run.stdout}\n${run.stderr}`.trim().split('\n').slice(-40).join('\n')
        console.error(`The checks fail (exit ${run.status}); the gate will reject this build. Fix the cause, or write STATUS: BLOCKED in build.md if you can't.\n\n${tail}`)
        process.exit(2)
      }
    } catch { /* fail open */ }
    process.exit(0)
  }
  case 'gate': {
    const n = issueNumber(args[0])
    const sync = args.includes('--sync')
    const cfg = config()
    const branch = git('branch', '--show-current')
    if (branch !== branchName(n)) { console.log(`FAIL: on ${branch}, expected ${branchName(n)}`); process.exit(1) }
    git('fetch', '-q', '--depth=50', 'origin', cfg.base_branch)
    if (sync) {
      // Another PR may have merged since this branch was tested: merge the base in, then gate again.
      try {
        git('merge', '--no-edit', 'FETCH_HEAD')
      } catch (e) {
        try { git('merge', '--abort') } catch { /* nothing to abort */ }
        mkdirSync(jobDir(n), { recursive: true })
        writeFileSync(join(jobDir(n), 'gate.log'), gateRecord({ commit: git('rev-parse', 'HEAD'), exit: 98, synced: true, checks: cfg.checks }) + `\nMerge conflict with ${cfg.base_branch}:\n${String(e.stdout || '')}${String(e.stderr || e.message)}\n`)
        console.log(`FAIL: ${branch} conflicts with ${cfg.base_branch}. ${String(e.stderr || e.message).trim().split('\n')[0]}`)
        process.exit(1)
      }
    }
    let changed
    try {
      changed = git('diff', '--name-only', 'FETCH_HEAD...HEAD')
    } catch {
      // Shallow clones (common in cloud containers) may lack the merge base: fetch more history once.
      git('fetch', '-q', '--unshallow', 'origin', cfg.base_branch)
      changed = git('diff', '--name-only', 'FETCH_HEAD...HEAD')
    }
    changed = changed.split('\n').filter(Boolean)
    const hits = protectedHits(changed, cfg)
    mkdirSync(jobDir(n), { recursive: true })
    const log = join(jobDir(n), 'gate.log')
    if (hits.length) {
      writeFileSync(log, gateRecord({ commit: git('rev-parse', 'HEAD'), exit: 99, synced: sync, checks: cfg.checks }) + `\nProtected files changed:\n${hits.join('\n')}\n`)
      console.log(`FAIL: protected files changed (${hits.join(', ')}). Log: ${log}`)
      process.exit(1)
    }
    const missing = missingChanges(changed, cfg)
    if (missing.length) {
      writeFileSync(log, gateRecord({ commit: git('rev-parse', 'HEAD'), exit: 97, synced: sync, checks: cfg.checks }) + `\nRequired files not changed (must_change):\n${missing.join('\n')}\n`)
      console.log(`FAIL: the branch must also change ${missing.join(', ')} (must_change in ${'.claude/factory.json'}). Log: ${log}`)
      process.exit(1)
    }
    const commit = git('rev-parse', 'HEAD')
    const run = spawnSync('bash', ['-c', cfg.checks], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    writeFileSync(log, gateRecord({ commit, exit: run.status ?? 1, synced: sync, checks: cfg.checks }) + `\n$ ${cfg.checks}\n${run.stdout}\n${run.stderr}`)
    console.log(`${run.status === 0 ? 'PASS' : 'FAIL'}: \`${cfg.checks}\` exited ${run.status} on ${commit.slice(0, 7)}${sync ? ` (synced with ${cfg.base_branch})` : ''}. Log: ${log}`)
    process.exit(run.status === 0 ? 0 : 1)
  }
  default:
    console.error('usage: factory.mjs config | labels | next | state <n> | move <n> [verdict] [--note text] | route <n> | gate <n> [--sync] | hook | blockers [n] | proof <n> --run <url> [--shot <url>] [--video <url>] | log [n]')
    process.exit(2)
}
} catch (e) {
  console.error(`refused: ${e.message}`)
  process.exit(1)
}
