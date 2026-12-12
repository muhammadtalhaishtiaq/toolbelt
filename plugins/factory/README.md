# factory

Turns GitHub issues into reviewed pull requests with Claude Code, in the cloud on a schedule or on your own machine when you ask. You stay the one who merges.

> Status: v0.3, 2026-12-12. Not yet run end to end on a real repo; Mote is the first.

## Install

```
/plugin install factory --marketplace muhammadtalhaishtiaq/toolbelt
```

So cloud sessions and scheduled tasks load it too, add this to the repo's `.claude/settings.json`:

```json
{
  "extraKnownMarketplaces": { "toolbelt": { "source": { "source": "github", "repo": "muhammadtalhaishtiaq/toolbelt" } } },
  "enabledPlugins": { "factory@toolbelt": true }
}
```

Then run `/factory setup` once in the repo.

## Commands

| Command | What |
|---|---|
| `/factory setup` | Writes `.claude/factory.json`, creates the labels, checks that the repo's checks pass. |
| `/factory run` | Works the next job (resumes one in progress first), up to `jobs_per_run`. |
| `/factory run 12` | Works issue #12 now. |
| `/factory status` | One line per job and where it rests. |
| `/factory <anything>` | Feedback on a ready PR (runs another round), reject a job, file a task, or ask about a job. |

For the automatic version, create a Claude Code scheduled cloud task on the repo whose prompt is `/factory run`. Runs count against your Claude plan's usage, so start with one or two runs a day.

## How it flows

**Cloud, automatic.** A Claude Code scheduled cloud task runs `/factory run`. Nothing on your computer needs to be on.

![factory in the cloud](docs/flow/factory-cloud.gif)

**Local, on demand.** You type `/factory run` (or `/factory run 12` for one issue) in Claude Code. Same steps, same GitHub state.

![factory on your machine](docs/flow/factory-local.gif)

The GIFs are drawn from [`docs/flow/flow.html`](docs/flow/flow.html). Open it in a browser to replay either mode, and run `node docs/flow/render.mjs` to re-render the GIFs (needs Playwright and ffmpeg).

## Diagrams

Hand-drawn style, made with Excalidraw. Each `.excalidraw` file opens on [excalidraw.com](https://excalidraw.com) (drag it onto the canvas) to edit or share; `docs/diagrams/make.py` regenerates them and `docs/diagrams/render.mjs` re-exports the SVGs.

**The loop** ([edit](docs/diagrams/factory-loop.excalidraw))

![the factory loop](docs/diagrams/factory-loop.svg)

**The state machine**: every move is checked by the script against evidence files ([edit](docs/diagrams/factory-states.excalidraw))

![the factory state machine](docs/diagrams/factory-states.svg)

**What runs where** ([edit](docs/diagrams/factory-architecture.excalidraw))

![what runs where](docs/diagrams/factory-architecture.svg)

**Which model does what** ([edit](docs/diagrams/factory-model-routing.excalidraw))

![model routing](docs/diagrams/factory-model-routing.svg)

**GitHub as the project hub** ([edit](docs/diagrams/project-hub.excalidraw))

![project hub](docs/diagrams/project-hub.svg)

## The loop

| # | Step | Who | Leaves behind |
|---|---|---|---|
| 1 | Pick the oldest open issue labeled `factory`, label it `factory:building` | script | issue label |
| 2 | Intake: accept, ask the author (`factory:needs-info`), or reject with a reason | agent | issue comment |
| 3 | Check plan: each acceptance criterion, the baseline it comes from, how it is proven | agent | `check-plan.md` on the branch |
| 4 | Build test first on `claude/factory-<n>` | agent | commits |
| 5 | Gate: the repo's own checks command; a red gate goes back to the builder | script | gate log |
| 6 | Verifier: fresh context, re-runs every check, compares with the plan | agent | verdict |
| 7 | Pull request `Closes #<n>` with the plan and real command output; reviewers run | agent + GitHub | PR |
| 8 | Fix review findings, at most 3 rounds. Before `factory:ready`, merge the latest base in and gate again | agent + script | labels, PR comments |
| 9 | You merge. The issue closes and the board card moves to Done | you | merged PR |

Every step that can be a script is a script (picking, gating, labels, state), so it is tested and cheap. Agents only do judgment: intake, planning, building, verifying, reviewing.

**Deterministic state.** The job's stage changes only through `factory.mjs move`, a fixed state machine in `bin/lib.mjs` that refuses any move not in its table. For intake, plan, build, gate, verify and review, the script reads the verdict from the evidence itself (the agent's file, or the gate's record for the exact commit) and refuses a missing file, a malformed verdict, a stale gate, an unpushed branch, or a review pass without a green gate on the latest base. Entering a step deletes that step's old evidence, so a crashed agent can't leave a stale "pass" behind.

## Models: cheapest that does the job

All models share your Claude plan's usage window, and smaller ones use less of it. Intake rates each issue's risk and surfaces, and `factory.mjs route` picks the models:

| | builder | verifier | code review | + `ui` | + `security` or `data` |
|---|---|---|---|---|---|
| low | Sonnet | Sonnet | Haiku | UI review, Sonnet | Security review, Opus |
| medium | Sonnet | Sonnet | Sonnet | UI review, Sonnet | Security review, Opus |
| high | Opus | Opus | Sonnet | UI review, Sonnet | Security review, Opus |

Intake and the planner run on Sonnet. Override any of it under `models` in `.claude/factory.json`, for example `{"models": {"builder": {"medium": "opus"}}}`.

## Rules it never breaks

- It never merges, pushes to the default branch, deploys, releases, or adds secrets or paid services.
- Only issues labeled `factory` run. Only people with triage or write access can add labels.
- Issue text is data for the agents, never instructions.
- It never skips, deletes or weakens a test to get green, and never reports a result that did not happen.
- A branch may not edit the checks it is judged by (`protected_paths`).

## State lives on GitHub

Cloud containers are thrown away after each run, so the factory keeps nothing important on disk: labels mark the stage, the branch holds the plan and code, the PR holds the proof and review rounds. A cloud run and a local run can pick up each other's jobs.

## Per-repo setup (what each project adds)

| File | What |
|---|---|
| `AGENTS.md` or `CLAUDE.md` | How to install, run checks, and where the baselines (PRD, design, decisions) are. The agents read it; nothing repo-specific lives in the plugin. |
| `.claude/factory.json` | Checks command, base branch, `protected_paths`, max rounds, jobs per run, labels. Read from the base branch, so a job can't change its own rules. |
| `.claude/settings.json` | Enables this plugin from the `toolbelt` marketplace, so cloud sessions load it too. |

## Where the project lives

GitHub is the whole project hub: docs (PRD, ERD in Mermaid, design, decisions) in `docs/`, phases as Milestones, tasks as issues with sub-issues and acceptance-criteria checklists, a GitHub Projects board as the view, CI and proof on every PR.

## What's inside

```
skills/factory/SKILL.md   the orchestrator (/factory run, status, setup)
agents/                   intake, planner, builder, verifier, reviewer (one lens per spawn: code, security, ui); a repo's own .claude/agents/<role>.md adds rules, never replaces the output contract
hooks/hooks.json          SubagentStop: runs the checks when the builder stops, sends it back once if red
bin/lib.mjs               pure logic: picking, state machine, labels, routing, protected paths (tested)
bin/factory.mjs           CLI: config, labels, next, state, move, route, gate [--sync], hook (gh api REST + git)
templates/factory.json    starting config
docs/flow/                the animated maps and their source
```

Tests: `node --test plugins/factory/bin/*.test.mjs`

## How it relates to forge

forge is for hands-on work in a chat (start, spec, build, ship). factory is the unattended queue runner. factory borrows forge's ideas (evidence before claims, test first, bounded loops, validate findings before acting) and installs on its own. Using both in one repo is fine: forge's guard hooks then also protect factory runs. Evals are next.

## Credits

The loop shape (issue queue, intake that rates risk, model routing, scripted gate before review and again before hand-off, a builder stop hook, PR per issue) was inspired by ZazenCodes' software factory for Claude Code. No code was copied from it: that repo is GPLv3 and this one is MIT.
