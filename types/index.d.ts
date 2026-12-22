/** One running agent, as the counter draws it. */
export type Row = {
  id: string
  description: string
  startedAt: number
  /** Alive, but held on background work or an agent of its own. */
  isWaiting: boolean
  /** 0 for an agent the main conversation launched, 1 for its child, ... */
  depth: number
}

/** The agents launched for one request. */
export type Group = { id: string; label: string; rows: Row[] }

export type Pool = { count: number; groups: Group[]; now: number }

/** `stopped` was cut short; `idle` is between tasks, waiting for a message. */
export type AgentState = 'working' | 'waiting' | 'idle' | 'failed' | 'stopped' | 'done'

/** One agent on the AgentList, kept after it ends. */
export type BoardAgent = {
  id: string
  /** The number of the one task it is on. */
  task: number
  /** 0 for Agent A, 1 for Agent B, ... within the task. */
  letter: number
  doing: string
  state: AgentState
}

export type BoardTask = {
  /** Never changed and never given to another task. */
  number: number
  /** What makes two jobs the same one. */
  key: string
  job: string
  nextLetter: number
}

export type Board = { nextNumber: number; tasks: BoardTask[]; agents: BoardAgent[] }

export type Tab = 'pool' | 'list'

declare module 'claude-code' {
  interface PluginState {
    'agent-pool': {
      pool: Shaped<Pool>
      isShown: boolean
      limit: number
      board: Shaped<Board>
      tab: Tab
      /** The tasks whose agents are folded away. */
      closed: number[]
    }
  }
}
