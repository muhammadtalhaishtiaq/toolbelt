#!/usr/bin/env node
// factory CLI: the deterministic steps of the loop. Run it from the repo's checkout.
//   factory.mjs config                    print the repo's factory config
//   factory.mjs labels                    create the factory labels if missing
//   factory.mjs next                      which issue to work on: {"action":"start|resume","number":..} or null
//   factory.mjs state <n>                 the job's stage and round
//   factory.mjs move <n> <verdict> [note] advance the job, post the state comment, set the stage label
//   factory.mjs gate <n>                  run the checks on the current branch; prints PASS or FAIL and a log path
// Uses `gh api` (REST only) and git. Never merges, never pushes to the base branch.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  loadConfig, pickNext, parseState, stateComment, advance, labelChanges,
  branchName, protectedHits, repoFromRemote
} from './lib.mjs'

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const gh = (args, input) => {
  const out = execFileSync('gh', ['api', ...args], { encoding: 'utf8', input })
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
    console.log(JSON.stringify(pickNext(issues, cfg)))
    break
  }
  case 'state': {
    const n = issueNumber(args[0])
    const s = parseState(pages(`repos/${r()}/issues/${n}/comments`), me())
    console.log(JSON.stringify({ number: n, branch: branchName(n), ...s }))
    break
  }
  case 'move': {
    const [num, verdict, ...note] = args
    const n = issueNumber(num)
    const cfg = config()
    const from = parseState(pages(`repos/${r()}/issues/${n}/comments`), me())
    const to = advance(from, verdict, cfg)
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
  case 'gate': {
    const n = issueNumber(args[0])
    const cfg = config()
    const branch = git('branch', '--show-current')
    if (branch !== branchName(n)) { console.log(`FAIL: on ${branch}, expected ${branchName(n)}`); process.exit(1) }
    git('fetch', '-q', '--depth=50', 'origin', cfg.base_branch)
    const changed = git('diff', '--name-only', 'FETCH_HEAD...HEAD').split('\n').filter(Boolean)
    const hits = protectedHits(changed, cfg)
    const log = join(mkdtempSync(join(tmpdir(), `factory-${n}-`)), 'gate.log')
    if (hits.length) {
      writeFileSync(log, `Protected files changed:\n${hits.join('\n')}\n`)
      console.log(`FAIL: protected files changed (${hits.join(', ')}). Log: ${log}`)
      process.exit(1)
    }
    const run = spawnSync('bash', ['-c', cfg.checks], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    writeFileSync(log, `$ ${cfg.checks}\nexit ${run.status}\n\n${run.stdout}\n${run.stderr}`)
    console.log(`${run.status === 0 ? 'PASS' : 'FAIL'}: \`${cfg.checks}\` exited ${run.status}. Log: ${log}`)
    process.exit(run.status === 0 ? 0 : 1)
  }
  default:
    console.error('usage: factory.mjs config | labels | next | state <n> | move <n> <verdict> [note] | gate <n>')
    process.exit(2)
}
