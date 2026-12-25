# Security

These plugins run agents with your GitHub access, so security reports matter here.

## Reporting

Please do not open a public issue for a vulnerability. Use GitHub's private vulnerability reporting on this repo (Security tab, "Report a vulnerability") if it is available to you. Include what you found, how to reproduce it, and what an attacker could do with it. A proof of concept against your own repo is ideal.

You should get a response within a week. Fixes ship as a normal PR once the report is understood, and the reporter gets credited in the PR unless they ask not to be.

## Scope

In scope: guard or gate bypasses in any plugin (factory's done gate and hooks, forge's guard hooks), ways an issue or PR body can inject instructions into an agent, and anything that lets a job merge, deploy, or write outside its branch.

Known limits, already documented and not vulnerabilities by themselves: hooks only see Claude Code's own tool calls, so anyone holding the same GitHub token can act outside them; work done entirely outside factory is not gated. See the factory README for the full list. If you find a way past those stated limits, that is in scope.
