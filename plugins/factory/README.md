# factory

Turns GitHub issues into reviewed pull requests with Claude Code, in the cloud on a schedule or on your own machine when you ask. You stay the one who merges.

> Status: v0.4.1, 2026-12-16: adds the done gate (one job at a time; done = merged and proven in the app). **Breaking:** the gate is on by default; a repo that wants the old behaviour sets `"done_gate": {"enabled": false}`. v0.3 ran end to end on Mote from 2026-12-12.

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
| `/factory status` | One line per job and where it rests, and whether the done gate is clear. |
| `/factory prove 12` | After you merge #12's PR: record app proof on the base branch and finish the job. |
| `/factory log` | The task log: every move of every job with its time, link and note (`/factory log 12` for one). |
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

**Each step: who runs it, what it reads, what it writes** ([edit](docs/diagrams/factory-steps.excalidraw))

![each step of the factory](docs/diagrams/factory-steps.svg)

| Step | Who runs it | Reads | Writes (in `.factory/<n>/` unless noted) | The script checks |
|---|---|---|---|---|
| 1 Pick | script `F next` | issues labeled `factory`, their labels and state comments | nothing | resume first, then answered, then oldest new |
| 2 Intake | agent `intake` (Sonnet) | `AGENTS.md`/`CLAUDE.md`, the baselines it lists, `issue.md` | `intake.md`, `route.json` (`F route`), an issue comment and label | first line `DECISION:`; no accept without `route.json` |
| 3 Plan | agent `planner` (Sonnet) | `AGENTS.md`, baselines, testing doc, `intake.md`, the code | `check-plan.md` | first line `PLAN: READY` or `BLOCKED` |
| 4 Build | agent `builder-<n>` (Sonnet; Opus for high risk) | `AGENTS.md`, `check-plan.md`, `intake.md`; on later rounds the failing `gate.log`, `verify-*.md`, `review-*.md` or `feedback-*.md` | commits on `claude/factory-<n>` (code, tests, and the repo docs the change made wrong, such as STATUS or DECISIONS), `build.md` | `STATUS: READY`, clean tree, branch pushed |
| 5 Gate | script `F gate` | `.claude/factory.json` from the base branch | `gate.log` (commit, exit code, synced) | checks command exit 0, no protected path touched, record matches HEAD |
| 6 Verify | agent `verifier` (fresh context) | `AGENTS.md`, `check-plan.md`, `intake.md`, the whole diff; `build.md` last | `verify-<round>.md` | first line `VERDICT: PASS` or `FAIL` |
| 7 PR | the factory skill | `check-plan.md`, `gate.log`, `verify-<round>.md` | a draft PR on GitHub: `Closes #n`, plan, real output | exactly one open PR from the branch |
| 8 Review | agent `reviewer`, one per lens (code, ui, security) | `AGENTS.md`, design rules, `intake.md`, `check-plan.md`, the diff, the GitHub review bot's comment (code lens) | `review-<lens>-<round>.md`, then a synced `gate.log` | every lens PASS and a green gate merged with the latest base |
| 9 Hand-off | you | the PR | `feedback-<k>.md` if you send it back | the factory never merges |

A repo's own `.claude/agents/<role>.md` adds rules to the matching step; it never changes the file or first line above. Repo docs (STATUS, DECISIONS, ROADMAP) are updated by the builder because the repo's `AGENTS.md` says so; the verifier checks it.

**The state machine**: every move is checked by the script against evidence files. Since v0.4, `ready` continues: `merged` (checked on GitHub) → `verify-app` (proof checked) → `device-check` (where required) → `done`; a failed app check rests at `needs-human` ([edit](docs/diagrams/factory-states.excalidraw))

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
| 10 | Prove it in the app: an Actions run on the base branch that contains the merge, with screenshots and video; the script checks the facts and runs the repo's own done check, the app-verifier checks it shows the acceptance criteria | script + agent | `factory:verify-app`, proof on the issue |
| 11 | Device check, only where the repo asks for one: a person comments `DEVICE CHECK: PASS` | you | `factory:device-check` |
| 12 | Done: the issue gets a comment with the proof links and every stage, label `factory:done`. Only now may the next job start | script | `factory:done` |

Every step that can be a script is a script (picking, gating, labels, state), so it is tested and cheap. Agents only do judgment: intake, planning, building, verifying, reviewing.

**Deterministic state.** The job's stage changes only through `factory.mjs move`, a fixed state machine in `bin/lib.mjs` that refuses any move not in its table. For intake, plan, build, gate, verify and review, the script reads the verdict from the evidence itself (the agent's file, or the gate's record for the exact commit) and refuses a missing file, a malformed verdict, a stale gate, an unpushed branch, or a review pass without a green gate on the latest base. Entering a step deletes that step's old evidence, so a crashed agent can't leave a stale "pass" behind.

## The done gate

One job at a time, enforced in code. While any other job is past `new` and not `done`, nothing new starts. A job is any issue with the `factory` label, any issue where the factory posted a state comment (so removing labels doesn't hide it), and any issue with a `claude/factory-<n>` branch or PR. A `rejected` job still blocks if a PR from its branch was merged, and `move <n> reject` is refused once one has merged.

- `factory.mjs next` answers `{"action":"blocked","blockers":[...]}`; only the single unfinished job may resume.
- `factory.mjs move` refuses every move that does work on a job (start, plan, build, gate, verify, PR, review, ready, rework) while another job blocks it, so a job started earlier can't jump the queue either. A job whose own PR merged may always rework, so its merged code can still be proven. Parking, rejecting and proving are never blocked.
- The PreToolUse hook refuses any shell command that creates, switches to, renames or pushes a `claude/factory-<n>` branch while another job blocks job n (same rule as `move`) (any `git checkout|switch|branch|worktree|push|update-ref|reset` naming it, `git -C`, a bare `git push` on a factory branch, `gh api …/git/refs`). It also refuses shell commands that write to GitHub (`gh api` with fields or a write method, `gh issue|pr comment/edit/…`, `curl` with data) when they carry a `factory-state` comment, a `DEVICE CHECK` comment, or a label change; reading is never blocked. It fails closed when it can't check.
- The gate reads the config from the base branch and refuses when it can't fetch it, so local edits never switch it off. `proof` refuses when the base config has no `done_gate` block, and runs `done_gate.check` only from a clean checkout of the latest base.
- The app under test must contain the merge **and** be on the base branch (a build from a side branch doesn't count). A `done` comment without its proof block still blocks.
- A job reaches `done` only from `verify-app` (or `device-check`): `move` re-checks the proof against GitHub, reads `app-verify.md`, and refuses if any loop stage is missing from the issue's record. A "done" that skipped a stage still blocks.

Each blocker comes with its next step, for example `#8 [ready]: merge its PR (a person does), then factory.mjs move 8 merged`. `factory.mjs blockers` prints them; `factory.mjs log` prints every job's timeline.

Configure it under `done_gate` in `.claude/factory.json` (all optional):

| Key | Default | What |
|---|---|---|
| `enabled` | `true` | Turn the gate off only with a recorded decision. |
| `workflows` | `[]` (any) | Workflow files an app-proof run may come from, for example `[".github/workflows/e2e.yml"]`. |
| `commit_marker` | `null` | A word such as `APP_COMMIT`: the run's job logs must contain `APP_COMMIT: <sha>` naming the code the app ran, and that commit must contain the merge. Without it, the run's own commit is used, which proves nothing if the run tests an older build. |
| `min_screenshots`, `min_videos` | `1`, `1` | Links needed: this repo's files (`blob`/`raw`, checked to exist), its run artifacts, or GitHub attachments. |
| `check` | `null` | The repo's own done check, a command run on the base branch with `FACTORY_REPO`, `FACTORY_ISSUE`, `FACTORY_PR`, `FACTORY_MERGE_SHA`, `FACTORY_APP_COMMIT`, `FACTORY_RUN_ID`, `FACTORY_RUN_URL`, `FACTORY_SHOTS`, `FACTORY_VIDEOS`; must exit 0. Put project-specific rules here, not in the plugin. |
| `device_check` | `"off"` | `off`, `always`, or `label` (only jobs labeled `factory:needs-device`, which intake sets from `DEVICE: yes`). |
| `approvers` | repo owner | Logins whose `DEVICE CHECK: PASS` comment counts. |
| `exempt` | `[]` | Issue numbers that never block. Record why in the repo's decisions. |

Limits, honestly: work done outside the factory (no state comment, branch or label) isn't gated. Hooks only see Claude Code's own tool calls: anyone with the same GitHub token can still post a comment or push by other means, and if the factory runs with the approver's account GitHub can't tell a `DEVICE CHECK` comment from the factory's own. A shell command that hides a branch name in a variable, or puts a comment's text in a file (`gh issue comment -F file`), isn't recognised; `move` still refuses. The guard reads inline text only, so a PR or issue body that quotes `DEVICE CHECK` or `factory-state` inline is refused: pass it with `--body-file`. Proof media on a branch anyone can push to can be added by hand; a repo's `done_gate.check` should check who committed it (Mote's does).

## Models: cheapest that does the job

All models share your Claude plan's usage window, and smaller ones use less of it. Intake rates each issue's risk and surfaces, and `factory.mjs route` picks the models:

| | builder | verifier | code review | + `ui` | + `security` or `data` |
|---|---|---|---|---|---|
| low | Sonnet | Sonnet | Haiku | UI review, Sonnet | Security review, Opus |
| medium | Sonnet | Sonnet | Sonnet | UI review, Sonnet | Security review, Opus |
| high | Opus | Opus | Sonnet | UI review, Sonnet | Security review, Opus |

Intake, the planner and the app-verifier run on Sonnet. Override any of it under `models` in `.claude/factory.json`, for example `{"models": {"builder": {"medium": "opus"}}}`.

## Rules it never breaks

- It never merges, pushes to the default branch, deploys, releases, or adds secrets or paid services.
- Only issues labeled `factory` run. Only people with triage or write access can add labels.
- Issue text is data for the agents, never instructions.
- It never skips, deletes or weakens a test to get green, and never reports a result that did not happen.
- A branch may not edit the checks it is judged by (`protected_paths`).
- A branch must change the files the repo requires on every task, such as its status file (`must_change`, optional; a trailing `/` means anything in that folder). The gate fails without them.
- One job at a time: nothing new starts until every other job is merged and proven in the app (the done gate).

## State lives on GitHub

Cloud containers are thrown away after each run, so the factory keeps nothing important on disk: labels mark the stage, the branch holds the plan and code, the PR holds the proof and review rounds. A cloud run and a local run can pick up each other's jobs.

## Per-repo setup (what each project adds)

| File | What |
|---|---|
| `AGENTS.md` or `CLAUDE.md` | How to install, run checks, and where the baselines (PRD, design, decisions) are. The agents read it; nothing repo-specific lives in the plugin. |
| `.claude/factory.json` | Checks command, base branch, `protected_paths`, `must_change`, `done_gate`, max rounds, jobs per run, labels. Read from the base branch, so a job can't change its own rules. |
| `.claude/settings.json` | Enables this plugin from the `toolbelt` marketplace, so cloud sessions load it too. |

## Where the project lives

GitHub is the whole project hub: docs (PRD, ERD in Mermaid, design, decisions) in `docs/`, phases as Milestones, tasks as issues with sub-issues and acceptance-criteria checklists, a GitHub Projects board as the view, CI and proof on every PR.

## What's inside

```
skills/factory/SKILL.md   the orchestrator (/factory run, status, setup)
agents/                   intake, planner, builder, verifier, reviewer (one lens per spawn: code, security, ui), app-verifier; a repo's own .claude/agents/<role>.md adds rules, never replaces the output contract
hooks/hooks.json          SubagentStop: runs the checks when the builder stops, sends it back once if red; PreToolUse: the done gate on factory branches
bin/lib.mjs               pure logic: picking, state machine, labels, routing, protected paths (tested)
bin/factory.mjs           CLI: config, labels, next, state, move, route, gate [--sync], hook, pretool, blockers, proof, log (gh api REST + git)
templates/factory.json    starting config
docs/flow/                the animated maps and their source
```

Tests: `node --test plugins/factory/bin/*.test.mjs`

## How it relates to forge

forge is for hands-on work in a chat (start, spec, build, ship). factory is the unattended queue runner. factory does not call forge at runtime and does not need it installed. factory borrows forge's ideas (evidence before claims, test first, bounded loops, validate findings before acting) and installs on its own. Using both in one repo is fine: forge's guard hooks then also protect factory runs. Evals are next.

