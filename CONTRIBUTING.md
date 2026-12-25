# Contributing

Thanks for looking. This is a small repo with one maintainer, so the most useful contributions are specific ones.

## Bug reports

Open an issue with:

- Which plugin, and the exact command you ran
- What happened, and what you expected instead
- For factory: the `/factory status` output and a link to the job's issue if it is public
- Your Claude Code version, if you know it

A short report with real output beats a long one without. Please do not paste tokens, secrets, or private repo contents.

## Pull requests

- Keep the change scoped to one plugin where you can.
- Run the tests for what you touched and say so in the PR description. Factory: `node --test plugins/factory/bin/*.test.mjs`. Forge: `node --test plugins/forge/gates/check.test.mjs plugins/forge/hooks/guard.test.mjs`.
- If you change behaviour, update the plugin's README or skill text in the same PR.
- Guard and gate changes need a regression test. The audit in PR #8 is the model: show the bypass, then close it.

## Ideas

Feature ideas are welcome as issues. Say what problem it solves for you, not just the feature. Factory's direction is trust over throughput, so proposals that weaken a gate to go faster will probably not land.

## Security

Do not open a public issue for a security problem. See [SECURITY.md](./SECURITY.md).
