# toolbelt

Claude Code plugins I build and use myself. Start with **factory**: label a GitHub issue, walk away, and a reviewed pull request shows up. It refuses to start the next job until you merge the first one and it proves it works on your main branch. You always merge.

![factory refusing to start job 2 until job 1 is merged and proven](docs/assets/factory-poster.jpg)

## factory

A software factory for Claude Code. Issues labeled `factory` become reviewed PRs, in the cloud on a schedule or on your machine when you ask.

```
/plugin install factory --marketplace muhammadtalhaishtiaq/toolbelt
```

Then run `/factory setup` once in your repo, label an issue `factory`, and run `/factory run` (or schedule it as a cloud task).

How a job flows:

1. **Intake.** An agent reads the issue against your repo docs and accepts it, asks a question, or rejects it with a reason.
2. **Plan.** A check plan maps every acceptance criterion to how it will be proven.
3. **Build.** Test first, on its own branch. A branch cannot edit the checks it is judged by.
4. **Gate.** A script runs your repo's own checks command. Red goes back to the builder.
5. **Verify.** A fresh-context verifier re-runs the checks and compares the diff with the plan.
6. **Pull request.** Draft PR with the plan and real command output, reviewed three ways: code, interface, security.
7. **You merge.** The factory never merges, deploys, or pushes to your default branch.
8. **Prove it.** After the merge, the app is proven working on the base branch. Only then is the job done, and only then may the next job start.

That last step is the **done gate**: one job at a time, enforced in code, not in a prompt. Every state change goes through a deterministic state machine that derives verdicts from evidence files, so the agent cannot talk its way past a gate. State lives on GitHub (labels, branches, PRs), so cloud and local runs pick up each other's jobs.

It has run end to end on a real project (Mote) since 2026-12-12. On 2026-12-25 the whole marketplace got an aggressive audit, 321 checks; the guard bypasses it found were fixed and merged in [PR #8](https://github.com/muhammadtalhaishtiaq/toolbelt/pull/8), with 101/101 tests passing after.

Full docs, diagrams, and the done gate config: [`plugins/factory`](./plugins/factory).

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
| [`reel`](./plugins/reel) | Demo films from one command: story, playable board, real captures, voice, sound, QA, publish kit. The factory film above was made with it. | `/plugin install reel --marketplace muhammadtalhaishtiaq/toolbelt` |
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

## Structure

```
toolbelt/
├── .claude-plugin/marketplace.json   # makes this repo a Claude Code plugin marketplace
├── plugins/     # factory, forge, seed, reel, eli5
├── docs/        # assets for this README
├── tools/       # standalone apps and utilities
└── scripts/     # small one-off scripts
```

## License

MIT unless a subfolder says otherwise.
