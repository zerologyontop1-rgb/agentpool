# agent-pool

A Claude Code mod that keeps a live count of running agents above the message box, with a second tab that lists what each running agent is working on.

```
AGENT POOL: 3/50 in use | 47 free
Fix the login page (2)
   1m 05s · Search the auth code
   42s · Run the tests
Workflow: deep-audit (1)
   12s · check routes
```

It updates by itself as agents start, finish, fail or are stopped. It turns yellow at 80% of the limit and red when the limit is reached. It only displays the count and never blocks or stops an agent.

## The AgentList tab

Two buttons above the counter switch between **Agent Pool** and **AgentList**. The last one you used is remembered.

```
2 active tasks | 3 agents working
▾ #1  Task: Landscaping
Agents assigned: 2
Status: Working
   - Agent A: placing trees · Working
   - Agent B: shaping terrain · Working
▾ #2  Task: Lighting
Agents assigned: 1
Status: Working
   - Agent A: street lamps · Working
```

- Click a card to fold or unfold its agents.
- Tasks come from the agents' labels. The part before a colon is the task, so `Landscaping: placing trees` and `Landscaping: shaping terrain` share a card. A label that starts with a step, such as `review:login`, goes under its workflow's name.
- Agents doing the same job under unrelated labels get separate cards.
- An agent moves to another task when Claude sends it a message whose first line names one: `Lighting: porch lights` for a task already listed, or `Task: lighting` for any.
- Only agents running right now are listed. One that finishes, fails or is stopped disappears, and a task's card goes with its last agent.
- An agent paused for your approval, or held on work of its own, stays listed as Waiting.
- A task keeps its number while it is active. Numbers are not reused, so a job that starts again later gets a new one.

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
| `/agent-pool off` | Hides both tabs, in new sessions too |
| `/agent-pool on` | Brings them back |
| `/agent-pool limit 60` | Changes the limit (50 to start with) |

## What it counts

- Agents Claude launches, in the foreground or background, agents launched by other agents, and workflow agents.
- An agent waiting on an agent of its own still counts, and is marked "(waiting)".
- Not counted: agents running in the cloud, and agents in your other Claude sessions.

The limit is only a number for the display. Claude Code has its own separate limits.
