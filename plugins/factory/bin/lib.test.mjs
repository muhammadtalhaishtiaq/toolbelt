import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  loadConfig, pickNext, parseState, stateComment, advance, labelChanges,
  branchName, protectedHits, repoFromRemote, missingChanges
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
  const later = ['factory:verify-app', 'factory:device-check', 'factory:done']
  assert.deepEqual(labelChanges('build', cfg), { add: ['factory:building'], remove: ['factory:needs-info', 'factory:ready', 'factory:needs-human', ...later] })
  assert.deepEqual(labelChanges('ready', cfg), { add: ['factory:ready'], remove: ['factory:building', 'factory:needs-info', 'factory:needs-human', ...later] })
  assert.deepEqual(labelChanges('rejected', cfg), { add: [], remove: ['factory', 'factory:building', 'factory:needs-info', 'factory:ready', 'factory:needs-human', ...later] })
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
  assert.deepEqual(parseIntake(text), { decision: 'ACCEPT', risk: 'medium', surfaces: ['ui', 'data'], device: false })
  assert.deepEqual(parseIntake('DECISION: ASK\nRISK: low\nSURFACES: none\n'), { decision: 'ASK', risk: 'low', surfaces: [], device: false })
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

// ---- v0.3: verdicts come from evidence files, not from the orchestrator ----
import { evidenceVerdict, gateRecord, parseGateRecord, EVIDENCE_STAGES, staleFiles } from './lib.mjs'

const ctx = { round: 2, head: 'abc123', lenses: ['code', 'security'] }
const files = extra => ({ ...extra })

test('evidence stages are the ones an agent or the gate decides', () => {
  assert.deepEqual([...EVIDENCE_STAGES].sort(), ['build', 'gate', 'intake', 'plan', 'review', 'verify', 'verify-app'])
})

test('intake, plan, build and verify verdicts come from the first line of their file', () => {
  assert.equal(evidenceVerdict('intake', files({ 'intake.md': 'DECISION: ASK\nRISK: low\nSURFACES: none\n' }), ctx), 'ask')
  assert.equal(evidenceVerdict('plan', files({ 'check-plan.md': 'PLAN: READY\n## Summary' }), ctx), 'done')
  assert.equal(evidenceVerdict('plan', files({ 'check-plan.md': 'PLAN: BLOCKED\n' }), ctx), 'ask')
  assert.equal(evidenceVerdict('build', files({ 'build.md': 'STATUS: BLOCKED\n' }), ctx), 'blocked')
  assert.equal(evidenceVerdict('verify', files({ 'verify-2.md': 'VERDICT: FAIL\n' }), ctx), 'fail')
})

test('a missing file or a malformed first line is refused', () => {
  assert.throws(() => evidenceVerdict('verify', files({ 'verify-1.md': 'VERDICT: PASS' }), ctx), /verify-2\.md/)
  assert.throws(() => evidenceVerdict('build', files({ 'build.md': 'Looks good to me!' }), ctx), /build\.md/)
})

test('review passes only when every routed lens passed this round', () => {
  const pass = { 'review-code-2.md': 'VERDICT: PASS\n', 'review-security-2.md': 'VERDICT: PASS\n' }
  const synced = { 'gate.log': gateRecord({ commit: 'abc123', exit: 0, synced: true, checks: 'npm test' }) }
  assert.equal(evidenceVerdict('review', { ...pass, ...synced }, ctx), 'pass')
  assert.equal(evidenceVerdict('review', { ...pass, 'review-security-2.md': 'VERDICT: CHANGES\n', ...synced }, ctx), 'changes')
  assert.throws(() => evidenceVerdict('review', { 'review-code-2.md': 'VERDICT: PASS\n', ...synced }, ctx), /security/)
})

test('review cannot pass without a synced green gate on the same commit', () => {
  const pass = { 'review-code-2.md': 'VERDICT: PASS\n', 'review-security-2.md': 'VERDICT: PASS\n' }
  assert.throws(() => evidenceVerdict('review', pass, ctx), /--sync/)
  const notSynced = { 'gate.log': gateRecord({ commit: 'abc123', exit: 0, synced: false, checks: 'x' }) }
  assert.throws(() => evidenceVerdict('review', { ...pass, ...notSynced }, ctx), /--sync/)
  const red = { 'gate.log': gateRecord({ commit: 'abc123', exit: 1, synced: true, checks: 'x' }) }
  assert.equal(evidenceVerdict('review', { ...pass, ...red }, ctx), 'changes')
})

test('gate verdict needs a record for the current commit', () => {
  const rec = c => ({ 'gate.log': gateRecord({ commit: c, exit: 0, synced: false, checks: 'npm test' }) })
  assert.equal(evidenceVerdict('gate', rec('abc123'), ctx), 'pass')
  assert.throws(() => evidenceVerdict('gate', rec('old999'), ctx), /another commit/)
  assert.equal(evidenceVerdict('gate', { 'gate.log': gateRecord({ commit: 'abc123', exit: 2, synced: false, checks: 'x' }) }, ctx), 'fail')
})

test('gateRecord round-trips', () => {
  const r = parseGateRecord(gateRecord({ commit: 'abc', exit: 0, synced: true, checks: 'npm test', protectedHits: [] }) + '\nlog...')
  assert.deepEqual(r, { commit: 'abc', exit: 0, synced: true })
  assert.equal(parseGateRecord('random text'), null)
})

test('entering a step clears the evidence a crashed agent could leave stale', () => {
  const all = ['issue.md', 'intake.md', 'route.json', 'check-plan.md', 'build.md', 'gate.log', 'verify-1.md', 'verify-2.md', 'review-code-1.md', 'review-ui-2.md', 'feedback-1.md']
  assert.deepEqual(staleFiles('intake', 0, all), ['intake.md', 'route.json'])
  assert.deepEqual(staleFiles('build', 2, all), ['build.md'])
  assert.deepEqual(staleFiles('gate', 2, all), ['gate.log'])
  assert.deepEqual(staleFiles('verify', 2, all), ['verify-2.md'])
  assert.deepEqual(staleFiles('review', 2, all), ['review-ui-2.md'])
  assert.deepEqual(staleFiles('ready', 2, all), [])
})

test('a rework restarts at round 1, so every old round verdict is cleared', () => {
  const all = ['issue.md', 'intake.md', 'route.json', 'check-plan.md', 'build.md', 'gate.log', 'verify-1.md', 'review-code-1.md', 'review-security-3.md', 'feedback-1.md']
  assert.deepEqual(staleFiles('build', 1, all, { rework: true }).sort(),
    ['build.md', 'gate.log', 'review-code-1.md', 'review-security-3.md', 'verify-1.md'])
})

test('loadConfig accepts must_change as a list and defaults it to empty', () => {
  assert.deepEqual(cfg.must_change, [])
  assert.deepEqual(loadConfig({ checks: 'x', must_change: ['docs/STATUS.md'] }).must_change, ['docs/STATUS.md'])
  assert.throws(() => loadConfig({ checks: 'x', must_change: 'docs/STATUS.md' }), /must_change/)
  assert.throws(() => loadConfig({ checks: 'x', must_change: [''] }), /must_change/)
})

test('missingChanges lists required files or folders the branch did not change', () => {
  const c = loadConfig({ checks: 'x', must_change: ['docs/STATUS.md', 'docs/decisions/'] })
  assert.deepEqual(missingChanges(['src/a.ts'], c), ['docs/STATUS.md', 'docs/decisions/'])
  assert.deepEqual(missingChanges(['docs/STATUS.md', 'docs/decisions/2026-12-12.md'], c), [])
  assert.deepEqual(missingChanges(['docs/STATUS.md.bak', 'docs/decisions-old.md'], c), ['docs/STATUS.md', 'docs/decisions/'])
  assert.deepEqual(missingChanges(['src/a.ts'], cfg), [])
})
