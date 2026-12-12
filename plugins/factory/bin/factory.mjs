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
// Uses `gh api` (REST only) and git. Never merges, never pushes to the base branch.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  loadConfig, pickNext, parseState, stateComment, advance, labelChanges,
  branchName, protectedHits, missingChanges, repoFromRemote, route, parseIntake, repliedSince, isBuilderAgent,
  EVIDENCE_STAGES, evidenceVerdict, gateRecord, staleFiles
} from './lib.mjs'

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const gh = (args, input) => {
  const out = execFileSync('gh', ['api', ...args], { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] })
  return out.trim() ? JSON.parse(out) : null
}
const repo = () => repoFromRemote(git('remote', 'get-url', 'origin'))

// The checks and protected paths always come from the base branch, so a job branch
// can't change the rules it is judged by. Falls back to the working tree before the
// config is first merged.
function config ({ fromBase = true } = {}) {
  const local = () => JSON.parse(readFileSync('.claude/factory.json', 'utf8'))
  if (!fromBase) return loadConfig(local())
  const base = loadConfig(local()).base_branch
  try {
    git('fetch', '-q', '--depth=1', 'origin', base)
    return loadConfig(JSON.parse(git('show', `FETCH_HEAD:.claude/factory.json`)))
  } catch {
    return loadConfig(local())
  }
}

const pages = path => {
  const all = []
  for (let page = 1; page < 50; page++) {
    const sep = path.includes('?') ? '&' : '?'
    const batch = gh([`${path}${sep}per_page=100&page=${page}`])
    all.push(...batch)
    if (batch.length < 100) break
  }
  return all
}

const me = () => gh(['user']).login
const jobDir = n => join('.factory', String(n))
const refuse = msg => { console.error(`refused: ${msg}`); process.exit(1) }

function issueNumber (v) {
  branchName(v) // validates
  return Number(v)
}

const [cmd, ...args] = process.argv.slice(2)
const r = () => repo()

switch (cmd) {
  case 'config': {
    console.log(JSON.stringify(config(), null, 2))
    break
  }
  case 'labels': {
    const cfg = config({ fromBase: false })
    const have = new Set(pages(`repos/${r()}/labels`).map(l => l.name))
    const colors = { queue: '0f766e', building: '1d76db', needs_info: 'fbca04', ready: '0e8a16', needs_human: 'b60205' }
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
    console.log(JSON.stringify(next))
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
    const cfg = config()
    const from = parseState(pages(`repos/${r()}/issues/${n}/comments`), me())
    let verdict = given
    if (EVIDENCE_STAGES.has(from.stage)) {
      const dir = jobDir(n)
      const files = {}
      for (const f of existsSync(dir) ? readdirSync(dir) : []) files[f] = readFileSync(join(dir, f), 'utf8')
      const lenses = from.stage === 'review' ? Object.keys(JSON.parse(files['route.json'] ?? '{"reviewers":{}}').reviewers) : []
      if (from.stage === 'review' && !lenses.length) refuse('route.json is missing: run `factory.mjs route <n>`')
      const derived = evidenceVerdict(from.stage, files, { round: from.round, head: git('rev-parse', 'HEAD'), lenses })
      if (given && given !== derived) refuse(`the evidence says "${derived}", not "${given}"`)
      verdict = derived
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
    const to = advance(from, verdict, cfg)
    const existing = existsSync(jobDir(n)) ? readdirSync(jobDir(n)) : []
    for (const f of staleFiles(to.stage, to.round, existing, { rework: verdict === 'rework' })) rmSync(join(jobDir(n), f), { force: true })
    const text = `**factory:** ${from.stage} → **${to.stage}** (round ${to.round} of ${cfg.max_rounds})${note.length ? `\n\n${note.join(' ')}` : ''}`
    gh([`repos/${r()}/issues/${n}/comments`, '--input', '-'], JSON.stringify({ body: stateComment(to, text) }))
    const { add, remove } = labelChanges(to.stage, cfg)
    if (add.length) gh([`repos/${r()}/issues/${n}/labels`, '--input', '-'], JSON.stringify({ labels: add }))
    for (const l of remove) {
      try { gh(['-X', 'DELETE', `repos/${r()}/issues/${n}/labels/${encodeURIComponent(l)}`]) } catch { /* not on the issue */ }
    }
    console.log(JSON.stringify({ number: n, ...to }))
    break
  }
  case 'route': {
    const n = issueNumber(args[0])
    const dir = join('.factory', String(n))
    const routed = route(parseIntake(readFileSync(join(dir, 'intake.md'), 'utf8')), config())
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
    console.error('usage: factory.mjs config | labels | next | state <n> | move <n> [verdict] [--note text] | route <n> | gate <n> [--sync] | hook')
    process.exit(2)
}
