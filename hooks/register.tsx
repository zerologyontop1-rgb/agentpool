import { atom, read, update } from 'claude-code'
import type { AgentInfo, EngineInterface, Register } from 'claude-code'

import type { AgentState, Board, Group, Pool, Row, Tab } from '../types'
import { advance, cardsOf, letterOf, NO_TASKS, onlyLive, taskInMessage } from './tasks'
import type { Seen } from './tasks'

type Task = { id: string; label: string }
type Launch = {
  task: Task
  description: string
  parentId?: string
  /** Set where the engine's list has no start time that fits. */
  startedAt?: number
  isWorkflow: boolean
  /** The name of the workflow that launched it. */
  run?: string
  /** Launched with no description of its own. */
  isUnlabeled?: boolean
}

// One look at the engine, which both views are drawn from.
type Snapshot = { pool: Pool; seen: Seen[]; endOf: (id: string) => AgentState }

// The size of the pool until /agent-pool limit <number> sets another. Yellow
// starts at 80% of it, red at all of it.
const DEFAULT_LIMIT = 50
const WARN_SHARE = 0.8

// How often the elapsed times move while agents run.
const TICK_MS = 1000
// After an event, keep looking this long even at 0: the engine's list can
// settle a moment after the event that announced the change.
const GRACE_MS = 4000
// How often the count of workflow agents is held up to the engine's record.
const CHECK_MS = 15_000
// The most agent lines the AgentList draws at once.
const MAX_AGENT_LINES = 200

const UNTIED: Task = { id: 'untied', label: 'Not tied to a request' }
// Turns these start were not asked for by a person.
const AUTOMATIC = new Set(['task-notification', 'observer'])

const EMPTY: Pool = { count: 0, groups: [], now: 0 }
const pool = atom({ plugin: 'agent-pool', key: 'pool' } as const, EMPTY, {
  shape: 'pool-1',
})
const isShown = atom({ plugin: 'agent-pool', key: 'isShown' } as const, true)
const limitOf = atom({ plugin: 'agent-pool', key: 'limit' } as const, DEFAULT_LIMIT)

const boardOf = atom({ plugin: 'agent-pool', key: 'board' } as const, NO_TASKS, {
  shape: 'board-1',
})
const tabOf = atom({ plugin: 'agent-pool', key: 'tab' } as const, 'pool')
const closedOf = atom({ plugin: 'agent-pool', key: 'closed' } as const, [])

const STATE_TEXT = {
  working: 'Working',
  waiting: 'Waiting',
  idle: 'Idle',
  failed: 'Failed',
  stopped: 'Failed (stopped)',
  done: 'Done',
} as const
const STATUS_COLOR = {
  Working: 'success',
  Waiting: 'warning',
  Failed: 'error',
  Done: undefined,
} as const

const isLimit = (value: number) => Number.isInteger(value) && value > 0

const labelOf = (text: string): string => {
  const words = text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ')
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  return words.length > 60 ? `${words.slice(0, 59).trimEnd()}…` : words
}

const elapsed = (ms: number): string => {
  const all = Math.max(0, Math.floor(ms / 1000))
  const two = (n: number) => String(n).padStart(2, '0')
  const [h, m, s] = [Math.floor(all / 3600), Math.floor(all / 60) % 60, all % 60]

  if (h > 0) return `${h}h ${two(m)}m`

  return m > 0 ? `${m}m ${two(s)}s` : `${s}s`
}

// What the events said. The count itself comes from the engine, below.
const launches = new Map<string, Launch>()
const workflowCalls = new Map<string, { task: Task; parentId?: string }>()
const loops = new Map<string, number>()
const automaticTexts = new Set<string>()
const ended = new Set<string>()
const asked = new Set<string>()
const settled = new Map<string, number>()
// How each run that ended did, and the new task each agent was handed.
const ends = new Map<string, AgentState>()
const moves = new Map<string, string>()
let isCleared = false
let checkAt = 0
let currentTask = UNTIED

let timer: { cancel: () => void } | undefined
let lookUntil = 0
let isLooking = false
let isStale = false

const collect = async ($: EngineInterface, now: number): Promise<Snapshot> => {
  const list = await $.agent.list()
  const known = new Map<string, AgentInfo>(list.map(one => [one.id, one]))
  const parentOf = (id: string) =>
    known.get(id)?.parentId ?? launches.get(id)?.parentId

  // From the agent up to the one the main conversation launched.
  const line = (id: string): string[] => {
    const ids = [id]
    for (let up = parentOf(id); up && !ids.includes(up); up = parentOf(up)) {
      ids.push(up)
    }

    return ids
  }

  const rows: Row[] = []
  for (const one of list) {
    if (one.status !== 'running' && one.status !== 'waiting') continue
    rows.push({
      id: one.id,
      description: one.description || one.type,
      startedAt: launches.get(one.id)?.startedAt ?? one.startTime,
      isWaiting: one.status === 'waiting',
      depth: line(one.id).length - 1,
    })
  }
  // The engine's list leaves a workflow's agents out: for those, a loop that
  // started and has not ended is a running agent.
  for (const [id, startedAt] of loops) {
    const launch = launches.get(id)
    if (!launch?.isWorkflow || known.has(id)) continue
    rows.push({
      id,
      description: launch.description,
      startedAt,
      isWaiting: false,
      depth: line(id).length - 1,
    })
  }

  // Children right under their parent, oldest first.
  const start = new Map(rows.map(row => [row.id, row.startedAt]))
  const place = (id: string) =>
    line(id)
      .reverse()
      .map(up => `${String(start.get(up) ?? 0).padStart(15, '0')}${up}`)
      .join('/')
  const order = new Map(rows.map(row => [row.id, place(row.id)]))
  rows.sort((a, b) => (order.get(a.id)! < order.get(b.id)! ? -1 : 1))

  const groups = new Map<string, Group>()
  for (const row of rows) {
    const root = line(row.id).at(-1)!
    const { id, label } = launches.get(root)?.task ?? UNTIED
    const group = groups.get(id) ?? { id, label, rows: [] }
    group.rows.push(row)
    groups.set(id, group)
  }

  const seen = rows.map((row): Seen => {
    const launch = launches.get(row.id)
    const one = known.get(row.id)
    const isUnlabeled = one ? !one.description : launch?.isUnlabeled === true

    return {
      id: row.id,
      label: isUnlabeled ? '' : row.description,
      run: launch?.run,
      parentId: parentOf(row.id),
      startedAt: row.startedAt,
      state: row.isWaiting ? 'waiting' : 'working',
    }
  })
  for (const one of list) {
    if (one.status !== 'idle') continue
    seen.push({
      id: one.id,
      label: one.description,
      parentId: parentOf(one.id),
      startedAt: one.startTime,
      state: 'idle',
    })
  }
  const endOf = (id: string): AgentState => {
    const status = known.get(id)?.status
    if (status === 'completed') return 'done'
    if (status === 'failed') return 'failed'
    if (status === 'pending') return 'waiting'

    return status === 'killed' ? 'stopped' : (ends.get(id) ?? 'stopped')
  }

  return {
    pool: { count: rows.length, groups: [...groups.values()], now },
    seen,
    endOf,
  }
}

// The session's own folder, where the engine files each workflow's agents.
const sessionDir = async ($: EngineInterface): Promise<string> =>
  (await $.session.info()).transcriptPath.replace(/\.jsonl$/, '')

// A workflow run as a group of its own, named as its script file is.
const taskOfRun = async ($: EngineInterface, runId: string): Promise<Task> => {
  const files = await $.fs
    .list(`${await sessionDir($)}/workflows/scripts`)
    .catch(() => [])
  const file = files.find(one => one.name.endsWith(`-${runId}.js`))?.name

  return {
    id: runId,
    label: file ? `Workflow: ${file.slice(0, -runId.length - 4)}` : 'Workflow',
  }
}

// "Workflow: deep-audit" as the name of a task: "deep audit".
const runName = (task: Task | undefined): string | undefined =>
  task?.label.startsWith('Workflow: ')
    ? task.label.slice(10).replace(/[-_]+/g, ' ')
    : undefined

type Entry = { type: string; agentId?: string; key?: string; label?: string }

// When this session's process started: what is older cannot be running in it.
const processStart = async ($: EngineInterface, dir: string): Promise<number> => {
  const [, config, id] = /^(.*)[\\/]projects[\\/].*[\\/]([^\\/]+)$/.exec(dir) ?? []
  let latest = Infinity
  for (const file of await $.fs.list(`${config}/sessions`)) {
    if (!file.name.endsWith('.json')) continue
    const text = await $.fs.read(`${config}/sessions/${file.name}`).catch(() => '{}')
    const one = JSON.parse(text) as { sessionId?: string; startedAt?: number }
    if (one.sessionId === id && one.startedAt !== undefined) {
      latest = latest === Infinity ? one.startedAt : Math.max(latest, one.startedAt)
    }
  }

  return latest
}

// Holds the workflow agents up to the engine's own record of each run: a line
// as an agent starts and one as it ends, and a file beside it once the run is
// over. Finds the ones no event told of, and drops any that ended unheard.
const reconcile = async ($: EngineInterface): Promise<void> => {
  const dir = await sessionDir($)
  const runs = await $.fs.list(`${dir}/subagents/workflows`).catch(() => [])
  if (runs.length === 0) return
  const over = new Map(
    (await $.fs.list(`${dir}/workflows`).catch(() => [])).map(
      one => [one.name, one.mtimeMs] as const,
    ),
  )
  const since = await processStart($, dir).catch(() => Infinity)

  for (const run of runs) {
    const overAt = over.get(`${run.name}.json`)
    if (overAt !== undefined && settled.get(run.name) === overAt) continue
    const folder = `${dir}/subagents/workflows/${run.name}`
    const files = new Map(
      (await $.fs.list(folder)).map(one => [one.name, one.mtimeMs] as const),
    )
    const text = await $.fs.read(`${folder}/journal.jsonl`).catch(() => '')
    const entries: Entry[] = text
      .split('\n')
      .filter(line => line.startsWith('{') && line.endsWith('}'))
      .map(line => JSON.parse(line))
    const done = new Set<string | undefined>()
    // A stalled agent is started again under another id: the last one counts.
    const lastOf = new Map<string | undefined, string | undefined>()
    for (const one of entries) {
      if (one.type === 'started') lastOf.set(one.key, one.agentId)
      else done.add(one.agentId)
    }

    let isLive = false
    for (const { type, agentId: id, key, label } of entries) {
      if (type !== 'started' || id === undefined) continue
      const startedAt = files.get(`agent-${id}.meta.json`)
      if (startedAt === undefined) continue
      const isOver =
        done.has(id) ||
        lastOf.get(key) !== id ||
        (overAt !== undefined && overAt >= startedAt)
      if (isOver) {
        if (launches.get(id)?.isWorkflow) {
          loops.delete(id)
          if (!ends.has(id)) ends.set(id, done.has(id) ? 'done' : 'stopped')
        }
        continue
      }
      isLive = true
      if (ended.has(id) || loops.has(id) || startedAt < since) continue
      if (!launches.has(id)) {
        const task = await taskOfRun($, run.name)
        launches.set(id, {
          task,
          description: label || 'Workflow agent',
          isWorkflow: true,
          run: runName(task),
          isUnlabeled: !label,
        })
      }
      if (!ended.has(id)) loops.set(id, startedAt)
    }
    if (overAt !== undefined && !isLive) settled.set(run.name, overAt)
  }
}

// Keeps the AgentList's tasks in step with the look the pool was drawn from.
const track = async ($: EngineInterface, { seen, endOf }: Snapshot): Promise<void> => {
  const last = await read($, boardOf)
  const next = advance(isCleared ? onlyLive(last) : last, seen, endOf, moves)
  isCleared = false
  for (const { id } of next.agents) moves.delete(id)
  if (JSON.stringify(next) !== JSON.stringify(last)) {
    await update($, boardOf, () => next)
  }
}

// One look at a time, so an older answer never lands over a newer one.
const look = async ($: EngineInterface): Promise<void> => {
  if (isLooking) {
    isStale = true

    return
  }
  isLooking = true
  try {
    do {
      isStale = false
      const now = await $.clock.now()
      const hasWorkflow = [...loops.keys()].some(id => launches.get(id)?.isWorkflow)
      if (checkAt === 0 || (hasWorkflow && now >= checkAt)) {
        checkAt = now + CHECK_MS
        await reconcile($).catch(() => {})
      }
      const snapshot = await collect($, now)
      const next = snapshot.pool
      const last = await read($, pool)
      if (next.count > 0 || last.count > 0) {
        await update($, pool, () => next)
      }
      await track($, snapshot)
      if (next.count === 0 && now >= lookUntil) {
        timer?.cancel()
        timer = undefined
      }
    } while (isStale)
  } finally {
    isLooking = false
  }
}

// An agent started or ended: look now, and each second while any runs.
const wake = async ($: EngineInterface): Promise<void> => {
  lookUntil = (await $.clock.now()) + GRACE_MS
  timer ??= $.clock.every(TICK_MS, () => void look($).catch(() => {}))
  await look($)
}
const wakeSoon = ($: EngineInterface) => void wake($).catch(() => {})

// An agent is at work whose launch was not heard: one a workflow started
// before the counter loaded, or started again after a stall. The engine's
// files say whether it is a workflow's; anything else is left out (the engine
// runs side loops of its own that are no agents).
const adopt = async ($: EngineInterface, id: string): Promise<void> => {
  if (asked.has(id) || launches.has(id)) return
  asked.add(id)
  if ((await $.agent.list()).some(one => one.id === id)) return

  const runs = `${await sessionDir($)}/subagents/workflows`
  for (const run of await $.fs.list(runs).catch(() => [])) {
    const file = `${runs}/${run.name}/agent-${id}.meta.json`
    const found = await $.fs.stat(file).catch(() => undefined)
    if (found === undefined) continue
    const meta = JSON.parse(await $.fs.read(file)) as { description?: string }
    const task = await taskOfRun($, run.name)
    if (ended.has(id) || launches.has(id)) return
    launches.set(id, {
      task,
      description: meta.description || 'Workflow agent',
      isWorkflow: true,
      run: runName(task),
      isUnlabeled: !meta.description,
    })
    if (!loops.has(id)) loops.set(id, found.mtimeMs)
    await wake($)

    return
  }
}
// Shows a view and has the next session open on it.
const openTab = async ($: EngineInterface, tab: Tab): Promise<void> => {
  await update($, tabOf, () => tab)
  await $.store.set('tab', tab)
}

const adoptSoon = ($: EngineInterface, id: string) =>
  void adopt($, id).catch(() => {})

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'agent-pool',
      description: 'Agent counter: on, off, or limit <number>',
      argumentHint: '[on|off|limit 50]',
      immediate: true,
    })
    const isOff = (await $.store.get('isOff')) === true
    await update($, isShown, () => !isOff)
    const limit = Number(await $.store.get('limit'))
    await update($, limitOf, () => (isLimit(limit) ? limit : DEFAULT_LIMIT))
    const tab = await $.store.get('tab')
    await update($, tabOf, () => (tab === 'list' ? 'list' : 'pool'))
    await update($, pool, () => EMPTY)
    wakeSoon($)

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    const ended = await next(e)
    if (e.reason === 'clear') {
      currentTask = UNTIED
      isCleared = true
      wakeSoon($)
    }

    return ended
  })

  on('command.run', { command: 'agent-pool' }, async ($, e) => {
    const [word = '', value = ''] = e.args.trim().toLowerCase().split(/\s+/)

    if (word === 'limit') {
      const wanted = Number(value)
      if (!isLimit(wanted)) {
        const limit = await read($, limitOf)

        return { text: `Agent limit is ${limit}. To change it, give a whole number: /agent-pool limit 50` }
      }
      await $.store.set('limit', wanted)
      await update($, limitOf, () => wanted)

      return { text: `Agent limit set to ${wanted}.` }
    }
    if (word !== '' && word !== 'on' && word !== 'off') {
      return { text: 'Use /agent-pool on, /agent-pool off, or /agent-pool limit 50.' }
    }

    const show = word === '' ? !(await read($, isShown)) : word === 'on'
    await $.store.set('isOff', !show)
    await update($, isShown, () => show)

    return { text: show ? 'Agent counter on.' : 'Agent counter off. /agent-pool on brings it back.' }
  })

  // Which request the main conversation is working on.
  on('prompt.submit', ($, e, next) => {
    if (AUTOMATIC.has(e.origin.kind)) automaticTexts.add(e.text)

    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) {
      ended.delete(e.agentId)
      ends.delete(e.agentId)
      loops.set(e.agentId, await $.clock.now())
      adoptSoon($, e.agentId)
      wakeSoon($)

      return next(e)
    }
    const label = labelOf(e.text)
    const isAutomatic =
      automaticTexts.delete(e.text) || /^\s*<task-notification/.test(e.text)
    currentTask = isAutomatic || label === '' ? UNTIED : { id: e.turnId, label }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      currentTask = UNTIED

      return next(e)
    }
    loops.delete(e.agentId)
    ended.add(e.agentId)
    ends.set(
      e.agentId,
      e.reason === 'answer' ? 'done' : e.reason === 'aborted' ? 'stopped' : 'failed',
    )
    const done = await next(e)
    wakeSoon($)

    return done
  })

  // A workflow's agents start over time, in later turns too: they belong to
  // the request that made the Workflow call.
  on('tool.call', { tool: 'Workflow' }, ($, e, next) => {
    workflowCalls.set(e.tool_use_id, { task: currentTask, parentId: e.agentId })

    return next(e)
  })

  // An agent already launched is handed another task by a message that names it.
  on('tool.call', { tool: 'SendMessage' }, async ($, e, next) => {
    const sent = await next(e)
    if (sent.deny !== undefined || sent.isError) return sent
    const label = taskInMessage(String(e.message ?? ''), await read($, boardOf))
    const agent = (await $.agent.list()).find(
      one => one.id === e.to || one.name === e.to,
    )
    if (label !== undefined && agent !== undefined) {
      moves.set(agent.id, label)
      wakeSoon($)
    }

    return sent
  })

  on('tool.call', ($, e, next) => {
    if (e.agentId !== undefined) adoptSoon($, e.agentId)

    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const call = e.workflow ? workflowCalls.get(e.tool_use_id) : undefined
    const asker = e.workflow ? (call?.task ?? UNTIED) : currentTask
    const run = e.workflow
      ? await taskOfRun($, e.workflow.runId).catch(() => undefined)
      : undefined
    const task = asker === UNTIED ? (run ?? UNTIED) : asker
    const startedAt = e.resume ? await $.clock.now() : undefined
    const started = await next(e)

    if (started.agentId !== undefined) {
      launches.set(started.agentId, {
        task,
        description: e.description || e.subagentType,
        parentId: e.parentAgentId ?? call?.parentId,
        startedAt,
        isWorkflow: e.workflow !== undefined,
        run: runName(run),
        isUnlabeled: !e.description,
      })
      wakeSoon($)
    }

    return started
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!(await read($, isShown))) {
      return next(e)
    }
    const { count, groups, now } = await read($, pool)
    const { Box, Button, Text } = $.ui.resolve(e)
    const limit = await read($, limitOf)
    const warnAt = Math.ceil(limit * WARN_SHARE)
    const color = count >= limit ? 'error' : count >= warnAt ? 'warning' : undefined
    const tab = await read($, tabOf)

    const poolView = (
      <Box flexDirection="column">
        <Text color={color} weight="semibold" tabular wrap="truncate">
          {`AGENT POOL: ${count}/${limit} in use | ${Math.max(0, limit - count)} free`}
        </Text>
        {/* A survey shares the band: leave it the room. */}
        {!e.props.hasSurvey &&
          groups.map(group => (
            <Box flexDirection="column">
              <Text wrap="truncate">{`${group.label} (${group.rows.length})`}</Text>
              {group.rows.map(row => (
                <Text dimColor tabular wrap="truncate">
                  {`${'\u00a0'.repeat(3 * (row.depth + 1))}${elapsed(now - row.startedAt)} · ${row.description}${row.isWaiting ? ' (waiting)' : ''}`}
                </Text>
              ))}
            </Box>
          ))}
      </Box>
    )
    if (e.props.hasSurvey) return poolView

    const tabs = (
      <Box gap="sm">
        <Button
          key="tab-pool"
          label="Agent Pool"
          variant={tab === 'pool' ? 'primary' : 'secondary'}
          onPress={() => openTab($, 'pool')}
        />
        <Button
          key="tab-list"
          label="AgentList"
          variant={tab === 'list' ? 'primary' : 'secondary'}
          onPress={() => openTab($, 'list')}
        />
      </Box>
    )
    if (tab === 'pool') {
      return (
        <Box flexDirection="column" gap="xs">
          {tabs}
          {poolView}
        </Box>
      )
    }

    const { cards, idle } = cardsOf(await read($, boardOf))
    const closed = await read($, closedOf)
    const active = cards.filter(
      card => card.status === 'Working' || card.status === 'Waiting',
    ).length
    const waiting = groups.flatMap(group => group.rows).filter(row => row.isWaiting).length
    const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

    // A drawing past the surface's limits is not shown at all, so a very long
    // list stops short and says so.
    let room = MAX_AGENT_LINES
    const agentLine = (key: string, name: string, state: AgentState) => (
      <Box key={key} paddingLeft={3}>
        <Box flexShrink={1} minWidth={0}>
          <Text dimColor wrap="truncate">{name}</Text>
        </Box>
        <Box flexShrink={0}>
          <Text dimColor>{`\u00a0· ${STATE_TEXT[state]}`}</Text>
        </Box>
      </Box>
    )

    return (
      <Box flexDirection="column" gap="xs">
        {tabs}
        <Text color={color} weight="semibold" tabular wrap="truncate">
          {`${plural(active, 'active task')} | ${plural(count, 'agent')} working${waiting > 0 ? ` (${waiting} waiting)` : ''}`}
        </Text>
        {count === 0 && idle.length === 0 && <Text dimColor>No agents running</Text>}
        {cards.map(card => {
          const isOpen = !closed.includes(card.number)
          const shown = isOpen ? card.agents.slice(0, room) : []
          room -= shown.length
          const title = `#${card.number}\u00a0 Task: ${card.name}`
          const assigned = `Agents assigned: ${new Set(card.agents.map(one => one.id)).size}`

          return (
            <Box flexDirection="column">
              <Button
                key={`task-${card.number}`}
                plain
                label={`${title}, ${assigned}, Status: ${card.status}, ${isOpen ? 'expanded' : 'collapsed'}`}
                onPress={() =>
                  update($, closedOf, list =>
                    list.includes(card.number)
                      ? list.filter(one => one !== card.number)
                      : [...list, card.number],
                  )
                }
              >
                <Box flexDirection="column">
                  <Text wrap="truncate">{`${isOpen ? '▾' : '▸'} ${title}`}</Text>
                  <Text dimColor tabular wrap="truncate">{assigned}</Text>
                  <Text color={STATUS_COLOR[card.status]} dimColor={card.status === 'Done'}>
                    {`Status: ${card.status}`}
                  </Text>
                </Box>
              </Button>
              {shown.map(one =>
                agentLine(one.id, `- Agent ${letterOf(one.letter)}: ${one.doing}`, one.state),
              )}
              {isOpen && shown.length < card.agents.length && (
                <Text dimColor>{`   ${card.agents.length - shown.length} more not shown`}</Text>
              )}
            </Box>
          )
        })}
        {idle.length > 0 && (
          <Box flexDirection="column">
            <Text>{`Idle (${idle.length})`}</Text>
            {idle.map(one => agentLine(one.id, `- ${one.doing}`, one.state))}
          </Box>
        )}
      </Box>
    )
  })
}
