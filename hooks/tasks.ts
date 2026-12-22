// Which task each agent is on: the AgentList view's bookkeeping. Plain
// functions over plain values; register.tsx feeds them what the engine says.
import type { AgentState, Board, BoardAgent, BoardTask } from '../types'

export type Seen = {
  id: string
  /** What it was launched as; '' when it was given no description. */
  label: string
  /** The name of the workflow that launched it. */
  run?: string
  parentId?: string
  startedAt: number
  state: 'working' | 'waiting' | 'idle'
}

export type Card = {
  number: number
  name: string
  status: 'Working' | 'Waiting' | 'Failed' | 'Done'
  agents: BoardAgent[]
}

export const NO_TASKS: Board = { nextNumber: 1, tasks: [], agents: [] }

// A label that opens with one of these says the step, not the task:
// "review:login", "Fix: login page".
const STEPS = new Set(
  ('audit build check debug design do explore find fix implement investigate judge ' +
    'plan read research review scan search study test verify write').split(' '),
)
const SMALL = new Set('a an and at by for from in of on or the to with'.split(' '))

const wordsOf = (text: string): string[] => text.split(/\s+/).filter(Boolean)
const bare = (word: string): string => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const keyOf = (job: string): string =>
  job.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const isLive = (state: AgentState): boolean =>
  state === 'working' || state === 'waiting' || state === 'idle'

/** Splits a label into the task it names, if it names one, and the rest. */
const split = (label: string): { head: string; rest: string } | undefined => {
  const [, head, rest] = /^(.+):(?:\s+|(?=[^\s\d/]))(\S.*)$/.exec(label) ?? []

  return head && rest && wordsOf(head).length <= 4 ? { head, rest } : undefined
}

const jobOf = (label: string, run?: string): { job: string; doing: string } => {
  const parts = split(label)
  if (parts && !STEPS.has(parts.head.toLowerCase())) {
    return { job: parts.head, doing: parts.rest }
  }
  if (run) return { job: run, doing: label }

  return parts ? { job: parts.rest, doing: parts.head } : { job: label, doing: label }
}

/** One to four words; where some were cut, not ending on a small one. */
const shorten = (words: string[]): string => {
  const kept = words.slice(0, 4)
  const isCut = words.length > kept.length
  while (isCut && kept.length > 1 && SMALL.has(bare(kept.at(-1)!))) kept.pop()
  const text = kept.join(' ').replace(/[,;:.]+$/, '')

  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** A short name for each task, no two alike. */
export const namesOf = (tasks: readonly BoardTask[]): Map<number, string> => {
  const alike = new Map<string, BoardTask[]>()
  for (const task of tasks) {
    const short = shorten(wordsOf(task.job)).toLowerCase()
    alike.set(short, [...(alike.get(short) ?? []), task])
  }

  const names = new Map<number, string>()
  const taken = new Set<string>()
  for (const task of tasks) {
    const words = wordsOf(task.job)
    const short = shorten(words)
    const others = alike.get(short.toLowerCase())!.filter(one => one !== task)
    let name = short
    if (others.length > 0) {
      const shared = (word: string) =>
        others.every(one => wordsOf(one.job).some(other => bare(other) === bare(word)))
      const main = words.filter(word => !SMALL.has(bare(word)))
      const own = main.filter(word => !shared(word)).slice(0, 2)
      const base = shorten(main.filter(shared).slice(0, 2))
      if (own.length > 0 && base !== '') name = `${base}: ${own.join(' ')}`
    }
    if (taken.has(name.toLowerCase())) name = `${name} (${task.number})`
    taken.add(name.toLowerCase())
    names.set(task.number, name)
  }

  return names
}

/** "Agent A", "Agent B", ... "Agent AA". */
export const letterOf = (index: number): string =>
  (index >= 26 ? letterOf(Math.floor(index / 26) - 1) : '') +
  String.fromCharCode(65 + (index % 26))

/** What a message to an agent says of a new task, when it says it. */
export const taskInMessage = (message: string, board: Board): string | undefined => {
  const first = message.trim().split('\n')[0]!.trim()
  const said = /^task:\s*(\S.*)$/i.exec(first)?.[1]
  if (said) return said
  const head = split(first)?.head

  return head && board.tasks.some(one => one.key === keyOf(head)) ? first : undefined
}

/**
 * The board after one look at the engine: `seen` are the agents alive now,
 * `endOf` says how one that no longer is ended, `moves` gives a new label to an
 * agent that was handed another task.
 */
export const advance = (
  board: Board,
  seen: readonly Seen[],
  endOf: (id: string) => AgentState,
  moves: ReadonlyMap<string, string>,
): Board => {
  let { nextNumber } = board
  const tasks = board.tasks.map(one => ({ ...one }))
  const agents = new Map(board.agents.map(one => [one.id, { ...one }]))

  const taskFor = (job: string): BoardTask => {
    const key = keyOf(job)
    const known = key === '' ? undefined : tasks.find(one => one.key === key)
    if (known) return known
    const number = nextNumber++
    const task =
      key === ''
        ? { number, key: `#${number}`, job: `Unlabeled task ${number}`, nextLetter: 0 }
        : { number, key, job: job.replace(/\s+/g, ' ').trim(), nextLetter: 0 }
    tasks.push(task)

    return task
  }
  const placeOf = (one: Seen): { task: BoardTask; doing: string } => {
    const label = moves.get(one.id) ?? one.label.replace(/\s+/g, ' ').trim()
    const parent = one.parentId ? agents.get(one.parentId) : undefined
    // An agent another agent launched helps with that one's task, unless its
    // own label names a task.
    if (parent && !moves.has(one.id) && !split(label)) {
      const task = tasks.find(other => other.number === parent.task)
      if (task) return { task, doing: label || 'no description' }
    }
    const { job, doing } = jobOf(label, moves.has(one.id) ? undefined : one.run)

    return { task: taskFor(job), doing: doing || 'no description' }
  }

  const alive = new Set(seen.map(one => one.id))
  for (const one of [...seen].sort((a, b) => a.startedAt - b.startedAt)) {
    const known = agents.get(one.id)
    // Once on a task an agent stays on it until it is given another.
    if (known && !moves.has(one.id)) {
      known.state = one.state
      continue
    }
    const { task, doing } = placeOf(one)
    const isSame = known?.task === task.number
    agents.set(one.id, {
      id: one.id,
      task: task.number,
      letter: isSame ? known.letter : task.nextLetter++,
      doing,
      state: one.state,
    })
  }
  for (const one of agents.values()) {
    if (!alive.has(one.id) && isLive(one.state)) one.state = endOf(one.id)
  }

  return { nextNumber, tasks, agents: [...agents.values()] }
}

/** What a new conversation keeps: the agents still alive and their tasks. */
export const onlyLive = (board: Board): Board => {
  const agents = board.agents.filter(one => isLive(one.state))

  return {
    nextNumber: board.nextNumber,
    tasks: board.tasks.filter(task => agents.some(one => one.task === task.number)),
    agents,
  }
}

const ORDER = ['Working', 'Waiting', 'Failed', 'Done']

/** The cards in the order they are shown, and the agents between tasks. */
export const cardsOf = (board: Board): { cards: Card[]; idle: BoardAgent[] } => {
  const names = namesOf(board.tasks)
  const cards = board.tasks.flatMap((task): Card[] => {
    const agents = board.agents
      .filter(one => one.task === task.number && one.state !== 'idle')
      .sort((a, b) => a.letter - b.letter)
    if (agents.length === 0) return []
    const has = (...states: AgentState[]) => agents.some(one => states.includes(one.state))
    const status = has('working')
      ? 'Working'
      : has('waiting')
        ? 'Waiting'
        : has('failed', 'stopped')
          ? 'Failed'
          : 'Done'

    return [{ number: task.number, name: names.get(task.number)!, status, agents }]
  })
  cards.sort(
    (a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.number - b.number,
  )

  return { cards, idle: board.agents.filter(one => one.state === 'idle') }
}
