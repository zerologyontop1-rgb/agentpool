# agent-pool

A Claude Code mod that keeps a live count of running agents above the message box.

```
AGENT POOL: 3/50 in use | 47 free
Fix the login page (2)
   1m 05s · Search the auth code
   42s · Run the tests
Workflow: deep-audit (1)
   12s · check routes
```

It updates by itself as agents start, finish, fail or are stopped. It turns yellow at 80% of the limit and red when the limit is reached. It only displays the count and never blocks or stops an agent.

## Install

This repository is private, so you need to be invited to it on GitHub and signed in to GitHub on your computer (an SSH key, or `gh auth login` followed by `gh auth setup-git`).

**In the Claude desktop app:** open Plugins, choose Add, then Add marketplace, and enter `zerologyontop1-rgb/agentpool`. Then choose Add plugin and pick `agent-pool`.

**At the prompt of a Claude Code terminal session:**

```
/plugin install agent-pool --marketplace zerologyontop1-rgb/agentpool
```

**From a shell:**

```
claude plugin install agent-pool --marketplace zerologyontop1-rgb/agentpool
```

## Use

| Command | What it does |
| --- | --- |
| `/agent-pool off` | Hides the counter, in new sessions too |
| `/agent-pool on` | Brings it back |
| `/agent-pool limit 60` | Changes the limit (50 to start with) |

## What it counts

- Agents Claude launches, in the foreground or background, agents launched by other agents, and workflow agents.
- An agent waiting on an agent of its own still counts, and is marked "(waiting)".
- Not counted: agents running in the cloud, and agents in your other Claude sessions.

The limit is only a number for the display. Claude Code has its own separate limits.
