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

declare module 'claude-code' {
  interface PluginState {
    'agent-pool': { pool: Shaped<Pool>; isShown: boolean; limit: number }
  }
}
