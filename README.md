# toolbelt

Claude Code plugins I build and use myself. Start with **factory**: label a GitHub issue, walk away, and a reviewed pull request shows up. It refuses to start the next job until you merge the first one and it proves it works on your main branch. You always merge.

5 plugins · 43 skills · 19 agents · 101/101 tests · audited in public ([PR #8](https://github.com/muhammadtalhaishtiaq/toolbelt/pull/8)) · MIT

![factory done gate: job 1 merged and proven on main, job 2 refused until then. One job, done properly, then the next.](docs/assets/factory-hero.gif)

## Install factory (2 minutes)

Needs: [Claude Code](https://claude.com/claude-code), a GitHub repo you can label issues in, the [`gh` CLI](https://cli.github.com) authenticated (`gh auth login`), and Node for the factory script. Factory is Claude Code plus GitHub only; it does not run in other harnesses.

```
/plugin install factory --marketplace muhammadtalhaishtiaq/toolbelt
```

Then, in your repo:

1. Run `/factory setup` once. It writes `.claude/factory.json` with your repo's checks command, creates the labels, runs your checks once on the base branch (they must pass), and opens a PR with the setup files.
2. Label any issue `factory`.
3. Run `/factory run`, or schedule it as a Claude Code cloud task whose prompt is `/factory run`.

Check it worked: `/factory status` tells you first whether the done gate is clear, then one line per job and where it rests. With nothing labeled yet, it says the queue is empty. That is a working install.

## Why

Coding agents write code fast. Babysitting them is the slow part: checking, re-checking, wondering if it is actually done, and being the merge button, the test runner, and the memory of what was decided. Run a few in parallel and you get a pile of pull requests nobody has really reviewed, each one calling itself done.

Factory moves the job to where the work already lives, a GitHub issue, and refuses to call it done until it is merged and proven on your main branch. One job at a time, on purpose: trust over throughput. I would rather merge one change I believe in than skim five I do not.

## How a job flows

1. **Intake.** An agent reads the issue against your repo docs and accepts it, asks a question, or rejects it with a reason.
2. **Plan.** A check plan maps every acceptance criterion to how it will be proven.
3. **Build.** Test first, on its own branch. A branch cannot edit the checks it is judged by.
4. **Gate.** A script runs your repo's own checks command. Red goes back to the builder.
5. **Verify.** A fresh-context verifier re-runs the checks and compares the diff with the plan.
6. **Pull request.** Draft PR with the plan and real command output, reviewed three ways: code, interface, security.
7. **You merge.** The factory never merges, deploys, or pushes to your default branch.
8. **Prove it.** After the merge, the app is proven working on the base branch. Only then is the job done, and only then may the next job start.

That last step is the **done gate**: one job at a time, enforced in code, not in a prompt. Every state change goes through a deterministic state machine that derives verdicts from evidence files, so the agent cannot talk its way past a gate. State lives on GitHub (labels, branches, PRs), so cloud and local runs pick up each other's jobs.

Full docs, diagrams, and the done gate config: [`plugins/factory`](./plugins/factory).

## See a real run

Factory has run end to end on a real project (Mote) since 2026-12-12. A job there looks like this: a labeled issue, an intake decision against the repo docs, a check plan, a test-first branch, gate output from the repo's own checks, three review lenses, then a draft PR waiting for a human merge. After the merge, app proof on the base branch closes the job, and only then does the next issue start.

The public audit trail is here too. On 2026-12-25 this whole marketplace got an aggressive audit, 321 checks. The guard bypasses it found were fixed and merged in [PR #8](https://github.com/muhammadtalhaishtiaq/toolbelt/pull/8), with 101/101 tests passing after. The audit found real holes in my own guards; the fixes and the regression tests are in that PR for anyone to read.

## How it differs

Most agent tooling improves the session you are sitting in. Factory removes you from the session.

| | Chat-driven tools | factory |
|---|---|---|
| Where work starts | A prompt in your terminal | A labeled GitHub issue |
| Who watches it run | You, in the session | Nobody; cloud schedule or one command |
| What "done" means | The agent says so, you check | Merged by you, then proven on the base branch |
| Parallel work | Many sessions, many PRs to skim | One job at a time, enforced in code |
| State | Your chat history | GitHub labels, branches, and PRs |

Tools like Superpowers, BMAD, and Spec-Kit make the agent in front of you more disciplined, and they are good at it. Factory is for the queue behind you: the issues you already wrote down and do not want to babysit. They compose fine. Forge, below, is my own chat-driven half.

Honest limits, and what is next:

- No evals for factory yet. Pressure cases are the next build.
- No job lock yet: a local run and a cloud run can pick the same issue. A claim comment is the planned fix.
- Hooks only see Claude Code's own tool calls. Anyone holding the same GitHub token can still act outside them.

## The rest of the belt

| Plugin | What it does | Install |
|---|---|---|
| [`factory`](./plugins/factory) | GitHub issues labeled `factory` become reviewed PRs. One job at a time, done gate, you merge. | `/plugin install factory --marketplace muhammadtalhaishtiaq/toolbelt` |
| [`forge`](./plugins/forge) | Hands-on project lifecycle in chat: router for vague requests, evidence gates, review agents, security baseline, anti-slop UI lane. | `/plugin install forge --marketplace muhammadtalhaishtiaq/toolbelt` |
| [`seed`](./plugins/seed) | Generate ideas and test them on a simulated crowd. Go, pivot, or kill verdict with a brief and a visual board. | `/plugin install seed --marketplace muhammadtalhaishtiaq/toolbelt` |
| [`reel`](./plugins/reel) | Demo films from one command: story, playable board, real captures, voice, sound, QA, publish kit. The factory film was made with it. | `/plugin install reel --marketplace muhammadtalhaishtiaq/toolbelt` |
| [`eli5`](./plugins/eli5) | Explain any topic like I'm five, as a self-contained HTML picture explainer. | `/plugin install eli5 --marketplace muhammadtalhaishtiaq/toolbelt` |

The plugins do not depend on each other. Install one, or all five. This repo is the marketplace:

```
/plugin marketplace add muhammadtalhaishtiaq/toolbelt
/plugin install factory@toolbelt
```

| You want to... | Type |
|---|---|
| run the next labeled issue | `/factory run` |
| see where every job rests | `/factory status` |
| start any project | `/forge:start` |
| test an idea | `/seed:run "<idea or theme>"` |
| make the demo film | `/reel:make <url>` |

Also in here: [`tools/md-reader`](./tools/md-reader), a single-file HTML markdown reader and editor that works offline. Just open the file in a browser.

## FAQ

**What does it cost to run?**
Runs count against your Claude plan's usage, the same as any Claude Code session. Factory routes cheaper models to cheaper steps (intake, planning, and low-risk builds do not need the biggest model), but there is no separate bill and no paid service added. Start with one or two scheduled runs a day and watch your usage.

**Can it merge or deploy on its own?**
No. It never merges, pushes to the default branch, deploys, releases, or adds secrets or paid services. The draft PR waits for you. That is a rule in code and in the skill, not a preference.

**Who can start a job?**
Only issues labeled `factory` run, and only people with triage or write access can add labels. Issue text is treated as data for the agents, never as instructions.

**What happens when the gate fails?**
The job goes back to the builder with the failing output, for a bounded number of rounds. Review findings get fix rounds too. If it still cannot pass, the job rests at `needs-human` with the reason on the issue instead of looping forever or quietly lowering the bar. It never skips, deletes, or weakens a test to get green.

**Cloud or local?**
Both, same state. A scheduled Claude Code cloud task runs `/factory run` with nothing on your computer on. Locally you type `/factory run` when you ask. Because state lives on GitHub, either one can pick up the other's job.

**Why only one job at a time?**
Throughput is not the bottleneck; trusting the result is. One job, merged and proven, then the next. If you want parallel exploration, run agents in chat with forge. If you want a queue you do not have to watch, that is factory.

## When something goes wrong

- **`/factory status` says the done gate is blocked.** That is the gate working. It names each blocker and its next step, for example a ready PR waiting for your merge, then `/factory prove <n>` after you merge.
- **Setup stops because checks fail on the base branch.** Fix the checks first. Factory will not build on a red base, because then no gate result means anything.
- **`gh` errors or label problems.** Run `gh auth status` and confirm the account can label issues in the repo. Factory talks to GitHub through `gh`, so its access is exactly yours.
- **A job rests at `needs-info`.** Intake asked the issue author a question on the issue. Answer there; the next run picks it up.
- **A job rests at `needs-human`.** Read the note on the issue; it says what broke. Fix the cause, not the check, then run `/factory run` again.

Still stuck? Open an issue with the `/factory status` output and the job's issue link. See [Contributing](#contributing) for what makes a useful report.

## Structure

```
toolbelt/
├── .claude-plugin/marketplace.json   # makes this repo a Claude Code plugin marketplace
├── plugins/     # factory, forge, seed, reel, eli5
├── docs/        # assets for this README
├── tools/       # standalone apps and utilities
└── scripts/      # small one-off scripts
```

## Contributing

Issues and pull requests are welcome. The bar here is evidence: a bug report with the command you ran, what happened, and what you expected beats a long description. For code changes, run the tests for the plugin you touched and say so in the PR. Details in [CONTRIBUTING.md](./CONTRIBUTING.md). Security reports go through [SECURITY.md](./SECURITY.md), not public issues.

## License

MIT unless a subfolder says otherwise.
