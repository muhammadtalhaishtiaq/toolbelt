import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  loadConfig, pickNext, parseState, stateComment, advance, labelChanges,
  branchName, protectedHits, repoFromRemote
} from './lib.mjs'

const cfg = loadConfig({ checks: 'npm run check' })
const issue = (number, labels, extra = {}) => ({ number, title: `t${number}`, state: 'open', labels: labels.map(name => ({ name })), ...extra })

test('loadConfig fills defaults and needs a checks command', () => {
  assert.equal(cfg.max_rounds, 3)
  assert.equal(cfg.jobs_per_run, 1)
  assert.equal(cfg.base_branch, 'main')
  assert.equal(cfg.labels.queue, 'factory')
  assert.throws(() => loadConfig({}), /checks/)
  assert.throws(() => loadConfig({ checks: 'x', max_rounds: 0 }), /max_rounds/)
  assert.throws(() => loadConfig({ checks: 'x', jobs_per_run: 'two' }), /jobs_per_run/)
})

test('loadConfig always protects its own config file', () => {
  assert.ok(cfg.protected_paths.includes('.claude/factory.json'))
  const c = loadConfig({ checks: 'x', protected_paths: ['scripts/check.sh'] })
  assert.deepEqual(c.protected_paths.sort(), ['.claude/factory.json', 'scripts/check.sh'])
})

test('pickNext resumes a building job before starting a new one', () => {
  const issues = [issue(3, ['factory']), issue(7, ['factory', 'factory:building']), issue(2, ['factory'])]
  assert.deepEqual(pickNext(issues, cfg), { action: 'resume', number: 7, title: 't7' })
})

test('pickNext starts the oldest queued issue', () => {
  const issues = [issue(9, ['factory']), issue(4, ['factory', 'bug'])]
  assert.deepEqual(pickNext(issues, cfg), { action: 'start', number: 4, title: 't4' })
})

test('pickNext skips parked, finished, closed, unlabeled issues and pull requests', () => {
  const issues = [
    issue(1, ['factory', 'factory:needs-info']),
    issue(2, ['factory', 'factory:ready']),
    issue(3, ['factory', 'factory:needs-human']),
    issue(4, ['factory'], { state: 'closed' }),
    issue(5, ['bug']),
    issue(6, ['factory'], { pull_request: {} })
  ]
  assert.equal(pickNext(issues, cfg), null)
})

test('parseState reads the latest state marker and ignores other comments', () => {
  const comments = [
    { body: stateComment({ stage: 'plan', round: 0 }, 'Planning.') },
    { body: 'a person says <!-- factory-state {"stage":"ready","round":9} --> in a quote' },
    { body: stateComment({ stage: 'gate', round: 1 }, 'Gate.') }
  ]
  assert.deepEqual(parseState(comments), { stage: 'gate', round: 1 })
  assert.deepEqual(parseState([]), { stage: 'new', round: 0 })
})

test('parseState only trusts markers from the factory author when one is given', () => {
  const comments = [
    { body: stateComment({ stage: 'plan', round: 0 }, 'x'), user: { login: 'bot' } },
    { body: stateComment({ stage: 'ready', round: 1 }, 'x'), user: { login: 'stranger' } }
  ]
  assert.deepEqual(parseState(comments, 'bot'), { stage: 'plan', round: 0 })
})

test('advance walks the happy path', () => {
  let s = { stage: 'new', round: 0 }
  for (const [verdict, want] of [
    ['start', 'intake'], ['accept', 'plan'], ['done', 'build'], ['done', 'gate'],
    ['pass', 'verify'], ['pass', 'pr'], ['done', 'review'], ['pass', 'ready']
  ]) {
    s = advance(s, verdict, cfg)
    assert.equal(s.stage, want, `after ${verdict}`)
  }
  assert.equal(s.round, 1)
})

test('advance sends failures back to build until max_rounds, then to a human', () => {
  let s = { stage: 'gate', round: 1 }
  s = advance(s, 'fail', cfg)
  assert.deepEqual(s, { stage: 'build', round: 2 })
  s = advance({ stage: 'verify', round: 2 }, 'fail', cfg)
  assert.deepEqual(s, { stage: 'build', round: 3 })
  s = advance({ stage: 'review', round: 3 }, 'changes', cfg)
  assert.deepEqual(s, { stage: 'needs-human', round: 3 })
})

test('advance handles intake outcomes and refuses illegal moves', () => {
  assert.equal(advance({ stage: 'intake', round: 0 }, 'ask', cfg).stage, 'needs-info')
  assert.equal(advance({ stage: 'intake', round: 0 }, 'reject', cfg).stage, 'rejected')
  assert.equal(advance({ stage: 'needs-info', round: 0 }, 'start', cfg).stage, 'intake')
  assert.equal(advance({ stage: 'plan', round: 0 }, 'ask', cfg).stage, 'needs-info')
  assert.equal(advance({ stage: 'build', round: 2 }, 'blocked', cfg).stage, 'needs-human')
  assert.equal(advance({ stage: 'needs-human', round: 3 }, 'rework', cfg).stage, 'build')
  assert.throws(() => advance({ stage: 'plan', round: 0 }, 'pass', cfg), /illegal/)
  assert.throws(() => advance({ stage: 'ready', round: 1 }, 'done', cfg), /illegal/)
})

test('advance counts round 1 when the first build starts', () => {
  assert.deepEqual(advance({ stage: 'plan', round: 0 }, 'done', cfg), { stage: 'build', round: 1 })
})

test('labelChanges sets exactly one stage label', () => {
  assert.deepEqual(labelChanges('build', cfg), { add: ['factory:building'], remove: ['factory:needs-info', 'factory:ready', 'factory:needs-human'] })
  assert.deepEqual(labelChanges('ready', cfg), { add: ['factory:ready'], remove: ['factory:building', 'factory:needs-info', 'factory:needs-human'] })
  assert.deepEqual(labelChanges('rejected', cfg), { add: [], remove: ['factory', 'factory:building', 'factory:needs-info', 'factory:ready', 'factory:needs-human'] })
})

test('branchName is a claude/ branch per issue', () => {
  assert.equal(branchName(12), 'claude/factory-12')
  assert.throws(() => branchName('12; rm -rf /'), /issue number/)
})

test('protectedHits matches exact files and folders', () => {
  const c = loadConfig({ checks: 'x', protected_paths: ['.github/workflows/', 'scripts/check.sh'] })
  assert.deepEqual(protectedHits(['src/a.ts', '.github/workflows/ci.yml', 'scripts/check.sh', 'scripts/check.sh.bak', '.claude/factory.json'], c),
    ['.github/workflows/ci.yml', 'scripts/check.sh', '.claude/factory.json'])
})

test('repoFromRemote parses https and ssh remotes', () => {
  assert.equal(repoFromRemote('https://github.com/acme/app.git'), 'acme/app')
  assert.equal(repoFromRemote('git@github.com:acme/app'), 'acme/app')
  assert.equal(repoFromRemote('http://local_proxy@127.0.0.1:1234/git/acme/app'), 'acme/app')
  assert.throws(() => repoFromRemote('nonsense'), /remote/)
})

// ---- v0.2: routing, intake parsing, replies, gate records ----
import { route, parseIntake, repliedSince, isBuilderAgent } from './lib.mjs'

test('route picks cheap models for low risk and adds lenses by surface', () => {
  assert.deepEqual(route({ risk: 'low', surfaces: [] }, cfg), {
    builder: 'sonnet', verifier: 'sonnet', reviewers: { code: 'haiku' }
  })
  assert.deepEqual(route({ risk: 'high', surfaces: ['ui', 'data'] }, cfg), {
    builder: 'opus', verifier: 'opus', reviewers: { code: 'sonnet', ui: 'sonnet', security: 'opus' }
  })
  assert.deepEqual(route({ risk: 'medium', surfaces: ['security'] }, cfg).reviewers, { code: 'sonnet', security: 'opus' })
})

test('route refuses unknown risk or surface', () => {
  assert.throws(() => route({ risk: 'huge', surfaces: [] }, cfg), /risk/)
  assert.throws(() => route({ risk: 'low', surfaces: ['blockchain'] }, cfg), /surface/)
})

test('route follows the repo config', () => {
  const c = loadConfig({ checks: 'x', models: { builder: { low: 'haiku' } } })
  assert.equal(route({ risk: 'low', surfaces: [] }, c).builder, 'haiku')
  assert.equal(route({ risk: 'high', surfaces: [] }, c).builder, 'opus')
})

test('parseIntake reads the header lines', () => {
  const text = 'DECISION: ACCEPT\nRISK: medium\nSURFACES: ui, data\n\n## Summary\n- x'
  assert.deepEqual(parseIntake(text), { decision: 'ACCEPT', risk: 'medium', surfaces: ['ui', 'data'] })
  assert.deepEqual(parseIntake('DECISION: ASK\nRISK: low\nSURFACES: none\n'), { decision: 'ASK', risk: 'low', surfaces: [] })
  assert.throws(() => parseIntake('ACCEPT\n'), /DECISION/)
  assert.throws(() => parseIntake('DECISION: MAYBE\nRISK: low\nSURFACES: none'), /DECISION/)
})

test('repliedSince is true only after the author or operator answers the last factory comment', () => {
  const q = { body: stateComment({ stage: 'needs-info', round: 0 }, 'Question?'), user: { login: 'op' } }
  assert.equal(repliedSince([q], 'alice', 'op'), false)
  assert.equal(repliedSince([q, { body: 'me too', user: { login: 'bob' } }], 'alice', 'op'), false)
  assert.equal(repliedSince([q, { body: 'Answer.', user: { login: 'alice' } }], 'alice', 'op'), true)
  assert.equal(repliedSince([{ body: 'early', user: { login: 'alice' } }, q], 'alice', 'op'), false)
})

test('advance lets the owner reject a parked job', () => {
  for (const stage of ['needs-info', 'needs-human', 'ready']) {
    assert.equal(advance({ stage, round: 1 }, 'reject', cfg).stage, 'rejected')
  }
})

test('isBuilderAgent matches the builder from the plugin or the repo', () => {
  assert.ok(isBuilderAgent('builder'))
  assert.ok(isBuilderAgent('factory:builder'))
  assert.ok(!isBuilderAgent('verifier'))
  assert.ok(!isBuilderAgent(undefined))
})
