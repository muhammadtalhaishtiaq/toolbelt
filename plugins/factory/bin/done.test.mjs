// v0.4: the done gate. One job at a time; a job is done only after its PR merged,
// app proof on the base branch was checked, and (when required) a person checked it on a device.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  loadConfig, advance, labelChanges, pickNext, stateComment, parseState, parseIntake,
  parseHistory, requiredStages, missingStages, needsDevice, blockers, nextBlocked,
  parseRunUrl, linkKind, proofProblems, deviceVerdict, evidenceVerdict, staleFiles,
  formatLog, doneSummary, STAGES, factoryBranchTargets, guardProblem, mayWork, needsFrontCheck
} from './lib.mjs'

const cfg = loadConfig({ checks: 'npm run check' })
const REPO = 'acme/app'
const at = i => `2026-12-16T0${i}:00:00Z`
const marker = (stage, round, i, note = '', login = 'bot') => ({
  user: { login }, created_at: at(i), html_url: `https://github.com/${REPO}/issues/1#c${i}`,
  body: stateComment({ stage, round }, `**factory:** x → **${stage}** (round ${round} of 3)${note ? `\n\n${note}` : ''}`)
})
const FULL = ['intake', 'plan', 'build', 'gate', 'verify', 'pr', 'review', 'ready', 'verify-app', 'done']
const hist = stages => stages.map((s, i) => ({ stage: s, round: 1, at: at(i), url: '', note: s === 'done' ? 'Proof of done for PR #1 (merge 1234567):' : '' }))
const job = (number, stages, labels = ['factory'], state = 'closed') =>
  ({ number, title: `t${number}`, state, labels: labels.map(name => ({ name })), history: hist(stages) })

// ---- config ----

test('the done gate is on by default with safe proof minimums', () => {
  const d = cfg.done_gate
  assert.equal(d.enabled, true)
  assert.equal(d.min_screenshots, 1)
  assert.equal(d.min_videos, 1)
  assert.equal(d.device_check, 'off')
  assert.deepEqual(d.workflows, [])
  assert.deepEqual(d.exempt, [])
  assert.equal(d.check, null)
  assert.equal(d.commit_marker, null)
})

test('done_gate settings are validated', () => {
  assert.throws(() => loadConfig({ checks: 'x', done_gate: { device_check: 'sometimes' } }), /device_check/)
  assert.throws(() => loadConfig({ checks: 'x', done_gate: { min_videos: -1 } }), /min_videos/)
  assert.throws(() => loadConfig({ checks: 'x', done_gate: { exempt: ['7'] } }), /exempt/)
  assert.throws(() => loadConfig({ checks: 'x', done_gate: { workflows: '.github/workflows/e2e.yml' } }), /workflows/)
  assert.throws(() => loadConfig({ checks: 'x', done_gate: { check: '' } }), /check/)
  assert.throws(() => loadConfig({ checks: 'x', done_gate: { commit_marker: 'has space' } }), /commit_marker/)
  const c = loadConfig({ checks: 'x', done_gate: { device_check: 'label', exempt: [7, 9], check: 'node scripts/done.mjs', commit_marker: 'APP_COMMIT' } })
  assert.equal(c.done_gate.device_check, 'label')
  assert.deepEqual(c.done_gate.exempt, [7, 9])
  assert.equal(c.done_gate.min_videos, 1)
})

// ---- state machine ----

test('a ready job moves on only when merged, then must be proven in the app', () => {
  assert.deepEqual(advance({ stage: 'ready', round: 2 }, 'merged', cfg), { stage: 'verify-app', round: 2 })
  assert.deepEqual(advance({ stage: 'verify-app', round: 2 }, 'pass', cfg), { stage: 'done', round: 2 })
  assert.deepEqual(advance({ stage: 'verify-app', round: 2 }, 'fail', cfg), { stage: 'needs-human', round: 2 })
  assert.throws(() => advance({ stage: 'review', round: 1 }, 'merged', cfg), /illegal/)
  assert.throws(() => advance({ stage: 'done', round: 1 }, 'start', cfg), /illegal/)
  assert.ok(STAGES.includes('done') && STAGES.includes('verify-app') && STAGES.includes('device-check'))
})

test('a job that needs a device check waits for it before done', () => {
  assert.deepEqual(advance({ stage: 'verify-app', round: 1 }, 'pass', cfg, { device: true }), { stage: 'device-check', round: 1 })
  assert.deepEqual(advance({ stage: 'device-check', round: 1 }, 'pass', cfg), { stage: 'done', round: 1 })
  assert.deepEqual(advance({ stage: 'device-check', round: 1 }, 'fail', cfg), { stage: 'needs-human', round: 1 })
})

test('new stages have their own labels and done keeps the queue label', () => {
  assert.deepEqual(labelChanges('verify-app', cfg).add, ['factory:verify-app'])
  assert.deepEqual(labelChanges('device-check', cfg).add, ['factory:device-check'])
  const d = labelChanges('done', cfg)
  assert.deepEqual(d.add, ['factory:done'])
  assert.ok(d.remove.includes('factory:ready') && d.remove.includes('factory:verify-app') && !d.remove.includes('factory'))
})

test('pickNext never starts a job that is being proven or is done', () => {
  const i = (n, l) => ({ number: n, title: '', state: 'open', labels: ['factory', ...l].map(name => ({ name })) })
  assert.equal(pickNext([i(1, ['factory:verify-app']), i(2, ['factory:device-check']), i(3, ['factory:done'])], cfg), null)
})

test('intake can say a job needs a device check', () => {
  assert.equal(parseIntake('DECISION: ACCEPT\nRISK: low\nSURFACES: ui\nDEVICE: yes\n').device, true)
  assert.equal(parseIntake('DECISION: ACCEPT\nRISK: low\nSURFACES: ui\nDEVICE: no\n').device, false)
  assert.equal(parseIntake('DECISION: ACCEPT\nRISK: low\nSURFACES: ui\n').device, false)
})

// ---- history and the start gate ----

test('parseHistory lists every move by the factory author with time, link and note', () => {
  const comments = [
    marker('intake', 0, 1),
    { user: { login: 'eve' }, created_at: at(2), body: stateComment({ stage: 'done', round: 9 }, 'fake') },
    marker('plan', 0, 3, 'In: streaming chat.\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_')
  ]
  const h = parseHistory(comments, 'bot')
  assert.deepEqual(h.map(x => x.stage), ['intake', 'plan'])
  assert.equal(h[1].at, at(3))
  assert.equal(h[1].url, `https://github.com/${REPO}/issues/1#c3`)
  assert.equal(h[1].note, 'In: streaming chat.')
  assert.deepEqual(parseState(comments, 'bot'), { stage: 'plan', round: 0 })
})

test('requiredStages is the whole loop, plus the device check when needed', () => {
  assert.deepEqual(requiredStages(false), FULL.slice(0, -1))
  assert.deepEqual(requiredStages(true), [...FULL.slice(0, -1), 'device-check'])
})

test('missingStages names any loop stage a job skipped', () => {
  assert.deepEqual(missingStages(hist(FULL), requiredStages(false)), [])
  assert.deepEqual(missingStages(hist(['intake', 'plan', 'build', 'pr', 'review', 'ready', 'done']), requiredStages(false)), ['gate', 'verify', 'verify-app'])
})

test('needsDevice follows the mode: off, always, or the needs-device label', () => {
  const on = job(1, [], ['factory', 'factory:needs-device'])
  const off = job(2, [])
  const mode = m => loadConfig({ checks: 'x', done_gate: { device_check: m } })
  assert.equal(needsDevice(on, mode('off')), false)
  assert.equal(needsDevice(off, mode('always')), true)
  assert.equal(needsDevice(on, mode('label')), true)
  assert.equal(needsDevice(off, mode('label')), false)
})

test('blockers: any other job that is not proven done blocks a new start', () => {
  const jobs = [
    job(7, ['intake', 'plan', 'build', 'gate', 'verify', 'pr', 'review', 'ready']), // merged, never proven
    job(8, FULL),                                                                     // done
    job(9, ['intake', 'plan']), // in progress
    job(10, []),                // queued, never started
    job(11, ['intake', 'rejected']),
    job(12, ['intake', 'needs-info'], ['factory'], 'open')
  ]
  const b = blockers(jobs, 13, cfg)
  assert.deepEqual(b.map(x => [x.number, x.stage]), [[7, 'ready'], [9, 'plan'], [12, 'needs-info']])
  assert.match(b[0].need, /merge|move 7 merged/)
  assert.match(b[1].need, /factory run 9/)
  assert.deepEqual(blockers(jobs, 9, cfg).map(x => x.number), [7, 12]) // a job never blocks itself
})

test('blockers: a "done" that skipped a stage still blocks', () => {
  const b = blockers([job(5, ['intake', 'plan', 'build', 'pr', 'review', 'ready', 'verify-app', 'done'])], 6, cfg)
  assert.equal(b.length, 1)
  assert.match(b[0].need, /gate, verify/)
})

test('blockers: a device-check job is done only after its device check', () => {
  const c = loadConfig({ checks: 'x', done_gate: { device_check: 'always' } })
  assert.equal(blockers([job(5, FULL)], 6, c).length, 1)
  assert.equal(blockers([job(5, [...FULL.slice(0, -1), 'device-check', 'done'])], 6, c).length, 0)
  assert.equal(blockers([job(5, [...FULL.slice(0, -1), 'device-check'])], 6, c)[0].stage, 'device-check')
})

test('blockers: exempt jobs and a disabled gate never block', () => {
  const jobs = [job(7, ['intake', 'plan'])]
  assert.equal(blockers(jobs, 1, loadConfig({ checks: 'x', done_gate: { exempt: [7] } })).length, 0)
  assert.equal(blockers(jobs, 1, loadConfig({ checks: 'x', done_gate: { enabled: false } })).length, 0)
})

test('nextBlocked lets the only unfinished job resume but nothing else start', () => {
  const b = [{ number: 9, stage: 'plan', need: '' }]
  assert.equal(nextBlocked({ action: 'resume', number: 9 }, b), false)
  assert.equal(nextBlocked({ action: 'answered', number: 9 }, b), false)
  assert.equal(nextBlocked({ action: 'start', number: 10 }, b), true)
  assert.equal(nextBlocked({ action: 'resume', number: 9 }, [...b, { number: 7 }]), true)
  assert.equal(nextBlocked({ action: 'start', number: 10 }, []), false)
  assert.equal(nextBlocked(null, b), true)
})

// ---- app proof ----

test('parseRunUrl reads an Actions run of this repo only', () => {
  assert.equal(parseRunUrl(`https://github.com/${REPO}/actions/runs/49045218941`, REPO), 49045218941)
  assert.equal(parseRunUrl(`https://github.com/${REPO}/actions/runs/49045218941/job/1`, REPO), 49045218941)
  assert.equal(parseRunUrl('49045218941', REPO), 49045218941)
  assert.throws(() => parseRunUrl('https://github.com/evil/app/actions/runs/1', REPO), /acme\/app/)
  assert.throws(() => parseRunUrl('soon', REPO), /run/)
})

test('linkKind accepts files in this repo, its run artifacts and GitHub attachments', () => {
  assert.deepEqual(linkKind(`https://github.com/${REPO}/blob/e2e-results/run-1/android-run.mp4`, REPO), { kind: 'repo', ref: 'e2e-results', path: 'run-1/android-run.mp4' })
  assert.deepEqual(linkKind(`https://raw.githubusercontent.com/${REPO}/e2e-results/run-1/a.png`, REPO), { kind: 'repo', ref: 'e2e-results', path: 'run-1/a.png' })
  assert.equal(linkKind(`https://github.com/${REPO}/actions/runs/1/artifacts/2`, REPO).kind, 'artifact')
  assert.equal(linkKind('https://github.com/user-attachments/assets/0b1c', REPO).kind, 'attachment')
  assert.equal(linkKind('https://github.com/other/app/blob/main/a.png', REPO), null)
  assert.equal(linkKind('http://github.com/acme/app/blob/main/a.png', REPO), null)
  assert.equal(linkKind('https://example.com/a.png', REPO), null)
})

const goodRun = { status: 'completed', conclusion: 'success', path: '.github/workflows/eas.yml', head_branch: 'main', head_sha: 'b'.repeat(40) }
const proofIn = over => ({
  run: goodRun, base: 'main', appCommit: 'b'.repeat(40), contains: true, onBase: true,
  shots: ['s1'], videos: ['v1'], badLinks: [], check: null, cfg, ...over
})

test('proofProblems is empty for a green run on the base branch that contains the merge', () => {
  assert.deepEqual(proofProblems(proofIn({})), [])
})

test('proofProblems names every missing or wrong piece', () => {
  const p = proofProblems(proofIn({
    run: { ...goodRun, status: 'in_progress', conclusion: null, head_branch: 'claude/factory-8' },
    contains: false, shots: [], videos: [], badLinks: ['https://example.com/x.png: not a link to this repo'],
    check: { exit: 1, tail: 'no e2e-android job' }
  }))
  const text = p.join('\n')
  assert.match(proofProblems(proofIn({ run: { ...goodRun, conclusion: 'failure' } })).join(), /failure, not success/)
  for (const want of [/hasn't finished/, /not on main/, /doesn't contain the merge/, /screenshot/, /video/, /example\.com/, /repo's done check.*exit 1/]) assert.match(text, want)
})

test('proofProblems enforces the workflow list and the commit marker when configured', () => {
  const c = loadConfig({ checks: 'x', done_gate: { workflows: ['.github/workflows/e2e.yml'], commit_marker: 'APP_COMMIT' } })
  const p = proofProblems(proofIn({ cfg: c, appCommit: null }))
  assert.match(p.join('\n'), /e2e\.yml/)
  assert.match(p.join('\n'), /APP_COMMIT/)
  assert.deepEqual(proofProblems(proofIn({ cfg: c, run: { ...goodRun, path: '.github/workflows/e2e.yml@refs/heads/main' } })), [])
})

test('proof minimums can be zero for repos without an app', () => {
  const c = loadConfig({ checks: 'x', done_gate: { min_screenshots: 0, min_videos: 0 } })
  assert.deepEqual(proofProblems(proofIn({ cfg: c, shots: [], videos: [] })), [])
})

// ---- device check ----

test('deviceVerdict reads the last approver comment after the job entered device-check', () => {
  const comments = [
    { user: { login: 'talha' }, body: 'DEVICE CHECK: PASS (old, before the stage)' },
    marker('device-check', 1, 2, '', 'bot'),
    { user: { login: 'eve' }, body: 'DEVICE CHECK: PASS' },
    { user: { login: 'talha' }, body: 'looks fine so far' }
  ]
  assert.equal(deviceVerdict(comments, 'bot', ['talha']), null)
  comments.push({ user: { login: 'talha' }, body: 'DEVICE CHECK: FAIL\nStop button hidden at font scale 2.0', html_url: 'u1' })
  assert.deepEqual(deviceVerdict(comments, 'bot', ['talha']), { verdict: 'fail', url: 'u1', by: 'talha' })
  comments.push({ user: { login: 'talha' }, body: 'DEVICE CHECK: PASS on Pixel 7', html_url: 'u2' })
  assert.equal(deviceVerdict(comments, 'bot', ['talha']).verdict, 'pass')
})

// ---- evidence for verify-app ----

test('verify-app needs the app-verifier verdict and the recorded proof', () => {
  const ok = { 'app-proof.json': '{"run":"1"}', 'app-verify.md': 'VERDICT: PASS\n' }
  assert.equal(evidenceVerdict('verify-app', ok, {}), 'pass')
  assert.equal(evidenceVerdict('verify-app', { ...ok, 'app-verify.md': 'VERDICT: FAIL' }, {}), 'fail')
  assert.throws(() => evidenceVerdict('verify-app', { 'app-verify.md': 'VERDICT: PASS' }, {}), /app-proof\.json/)
  assert.throws(() => evidenceVerdict('verify-app', { 'app-proof.json': '{}' }, {}), /app-verify\.md/)
})

test('entering verify-app clears old proof', () => {
  assert.deepEqual(staleFiles('verify-app', 1, ['app-proof.json', 'app-verify.md', 'intake.md']).sort(), ['app-proof.json', 'app-verify.md'])
})

// ---- the log ----

test('formatLog prints one row per move with time, round, link and note', () => {
  const h = [{ stage: 'intake', round: 0, at: at(1), url: 'u1', note: '' }, { stage: 'done', round: 2, at: at(2), url: 'u2', note: 'Proof: run 1\nmore' }]
  const out = formatLog({ number: 8, title: 'Chat' }, h)
  assert.match(out, /^## #8 Chat/)
  assert.match(out, /\| 2026-12-16 01:00 UTC \| intake \| 0 \| \[comment\]\(u1\) \|/)
  assert.match(out, /\| done \| 2 \| \[comment\]\(u2\) \| Proof: run 1 \|/)
})

test('doneSummary lists every stage with its time and the proof links', () => {
  const s = doneSummary(hist(FULL.slice(0, -1)), {
    run_url: 'https://github.com/acme/app/actions/runs/1', app_commit: 'abcdef1234', merge_sha: '1234567abc', pr: 30,
    shots: ['https://s'], videos: ['https://v'], check_tail: 'e2e-android ok'
  })
  for (const want of [/PR #30/, /runs\/1/, /abcdef1/, /https:\/\/s/, /https:\/\/v/, /verify-app/, /e2e-android ok/]) assert.match(s, want)
})

// ---- the PreToolUse lock ----

test('factoryBranchTargets spots every git form that creates, switches to or pushes a factory branch', () => {
  const t = (c, cur) => factoryBranchTargets(c, cur)
  assert.deepEqual(t('git checkout -b claude/factory-14 FETCH_HEAD'), [14])
  assert.deepEqual(t('git switch -c claude/factory-14'), [14])
  assert.deepEqual(t('git switch --create claude/factory-14'), [14])
  assert.deepEqual(t('git -C /repo checkout -b claude/factory-14'), [14])
  assert.deepEqual(t('git worktree add -b claude/factory-14 ../w origin/main'), [14])
  assert.deepEqual(t('git checkout claude/factory-14'), [14])
  assert.deepEqual(t('git checkout --track origin/claude/factory-14'), [14])
  assert.deepEqual(t('git branch -m claude/factory-14'), [14])
  assert.deepEqual(t('git push -u origin claude/factory-14'), [14])
  assert.deepEqual(t('git push origin HEAD:refs/heads/claude/factory-15 && git checkout claude/factory-16'), [15, 16])
  assert.deepEqual(t('gh api repos/a/b/git/refs -f ref=refs/heads/claude/factory-14 -f sha=abc'), [14])
  assert.deepEqual(t('git push -u origin HEAD', 'claude/factory-9'), [9]) // push of the current factory branch
  assert.deepEqual(t('git push', 'claude/factory-9'), [9])
  assert.deepEqual(t('git push', 'main'), [])
  assert.deepEqual(t('git --git-dir=.git checkout -b claude/factory-14'), [14])
  assert.deepEqual(t('git log claude/factory-8'), [])
  assert.deepEqual(t('git diff origin/main...claude/factory-8'), [])
  assert.deepEqual(t('npm test'), [])
  assert.deepEqual(t(undefined), [])
})

test('guardProblem refuses shell commands that would write the record by hand', () => {
  assert.match(guardProblem('gh api repos/a/b/issues/8/comments -f body="<!-- factory-state {\"stage\":\"done\"} -->"'), /state comment/)
  assert.match(guardProblem('gh issue comment 8 --body "<!-- factory-state {} -->" # factory.mjs'), /state comment/)
  assert.match(guardProblem('gh api repos/a/b/issues/8/comments -f body="DEVICE CHECK: PASS"'), /DEVICE CHECK/)
  assert.match(guardProblem('curl -X POST https://api.github.com/repos/a/b/issues/8/comments -d "{\"body\":\"DEVICE CHECK: PASS\"}"'), /DEVICE CHECK/)
  assert.match(guardProblem('gh api -X DELETE repos/a/b/issues/14/labels/factory'), /label/)
  assert.match(guardProblem('gh api repos/a/b/issues/14/labels -f "labels[]=factory:done"'), /label/)
  assert.match(guardProblem('gh issue edit 8 --remove-label factory'), /label/)
  assert.equal(guardProblem('node /x/factory.mjs move 8 merged'), null)
  assert.match(guardProblem('node /x/factory.mjs log; gh issue comment 8 --body "DEVICE CHECK: PASS"'), /DEVICE CHECK/)
  assert.equal(guardProblem('gh api repos/a/b/issues/8/comments'), null) // reading is fine
  assert.equal(guardProblem('grep -rn factory-state plugins/'), null)
  assert.equal(guardProblem('git log --grep="DEVICE CHECK"'), null)
  assert.equal(guardProblem('npm test'), null)
})

test('mayWork: only the front job works; a merged job may rework; a started job does not jump the queue', () => {
  const seven = job(7, ['intake', 'plan', 'build', 'gate', 'verify', 'pr', 'review', 'ready'])
  const fourteen = job(14, ['intake']) // started before the gate existed, then paused
  const eight = { ...job(8, ['intake', 'plan', 'build', 'gate', 'verify', 'pr', 'review', 'ready', 'verify-app', 'needs-human']), merged: true }
  assert.equal(mayWork([seven, fourteen], 14, cfg).ok, false) // #14 can't continue while #7 is unproven
  assert.deepEqual(mayWork([seven, fourteen], 14, cfg).blockers.map(b => b.number), [7])
  assert.equal(mayWork([seven, eight], 8, cfg).ok, true) // merged #8 failed its app proof: its rework may go on
  assert.equal(mayWork([job(7, FULL), fourteen], 14, cfg).ok, true) // the queue is clear
  assert.equal(mayWork([seven], 31, cfg).ok, false)
})

test('needsFrontCheck: moves that do work need the gate, parking and rejecting do not', () => {
  assert.equal(needsFrontCheck('intake', 'plan'), true)
  assert.equal(needsFrontCheck('ready', 'build'), true) // rework
  assert.equal(needsFrontCheck('review', 'ready'), true)
  assert.equal(needsFrontCheck('intake', 'needs-info'), false)
  assert.equal(needsFrontCheck('build', 'needs-human'), false)
  assert.equal(needsFrontCheck('intake', 'rejected'), false)
  assert.equal(needsFrontCheck('ready', 'verify-app'), false) // proving a merged job is always allowed
  assert.equal(needsFrontCheck('verify-app', 'done'), false)
})

test('a job done after a device check counts as done (its proof is on the earlier move)', () => {
  const c = loadConfig({ checks: 'x', done_gate: { device_check: 'always' } })
  const h = hist([...FULL.slice(0, -1), 'device-check', 'done'])
  h.at(-2).note = 'Proof of done for PR #3 (merge 1234567):'
  h.at(-1).note = 'Device check PASS by talha: u'
  assert.equal(blockers([{ ...job(5, []), history: h }], 6, c).length, 0)
})

test('a merged job that was rejected still blocks', () => {
  const j = { ...job(7, ['intake', 'plan', 'build', 'gate', 'verify', 'pr', 'review', 'ready', 'rejected']), merged: true }
  const b = blockers([j], 8, cfg)
  assert.equal(b.length, 1)
  assert.match(b[0].need, /merged/)
  assert.equal(blockers([{ ...j, merged: false }], 8, cfg).length, 0)
})

test('a done record without its proof block still blocks', () => {
  const h = hist(FULL)
  h.at(-1).note = 'looks done'
  assert.match(blockers([{ ...job(5, []), history: h }], 6, cfg)[0].need, /proof/)
  h.at(-1).note = 'Proof of done for PR #3 (merge 1234567):\n- App run: x'
  assert.equal(blockers([{ ...job(5, []), history: h }], 6, cfg).length, 0)
})

test('proofProblems needs the app commit to be on the base branch', () => {
  assert.match(proofProblems(proofIn({ onBase: false })).join(), /not on main/)
})

test('loadConfig remembers whether done_gate was set explicitly', () => {
  assert.equal(cfg.done_gate_explicit, false)
  assert.equal(loadConfig({ checks: 'x', done_gate: {} }).done_gate_explicit, true)
})

test('linkKind ignores a query string such as ?raw=true', () => {
  assert.deepEqual(linkKind(`https://github.com/${REPO}/blob/e2e-results/a/b.png?raw=true`, REPO), { kind: 'repo', ref: 'e2e-results', path: 'a/b.png' })
})

test('guard sees glued and equals forms of gh writes', () => {
  assert.ok(guardProblem('gh api --method=DELETE repos/o/r/issues/5/labels/factory:done'))
  assert.ok(guardProblem('gh api repos/o/r/issues/5/comments -fbody="<!-- factory-state {} -->"'))
  assert.ok(guardProblem('gh api repos/o/r/issues/5/comments --field=body="factory-state"'))
  assert.equal(guardProblem('gh api repos/o/r/issues/5/comments'), null)
})

test('branch lock sees pager flags before the subcommand', () => {
  assert.deepEqual(factoryBranchTargets('git -p checkout claude/factory-5'), [5])
  assert.deepEqual(factoryBranchTargets('git -P push origin claude/factory-5'), [5])
  assert.deepEqual(factoryBranchTargets('git --paginate checkout claude/factory-5'), [5])
})

test('loadConfig refuses non-string protected_paths at load', () => {
  assert.throws(() => loadConfig({ checks: 'x', protected_paths: [123] }), /protected_paths/)
})

test('linkKind returns null on a malformed percent escape instead of throwing', () => {
  assert.equal(linkKind(`https://github.com/${REPO}/blob/main/100%.png`, REPO), null)
})
