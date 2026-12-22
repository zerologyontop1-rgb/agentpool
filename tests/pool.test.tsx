import { describe, expect, mock, test } from 'claude-code/testing'

const BAND = {
  plugin: 'agent-pool',
  component: 'AbovePrompt',
  requestId: 'band',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 30,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 29 },
    view: {},
  },
} as any

const agent = (id: string, more: object = {}) => ({
  id,
  description: `job ${id}`,
  type: 'general-purpose',
  status: 'running',
  taskStatus: 'running',
  kind: 'local_agent',
  label: '',
  startTime: 0,
  cwd: '/',
  tokenCount: 0,
  tokenSamples: [],
  hasRow: true,
  ...more,
})

// The engine beneath the mod: an agent list the test changes, and a clock.
const engine = async ($: any, on: any, stored: Record<string, unknown> = {}) => {
  const world = { agents: [] as any[], nextId: '' }
  const clock = mock.clock(on)
  mock.store(on, stored)
  on('command.register', () => ({ value: { command: 'agent-pool' } }))
  on('agent.list', () => ({ value: world.agents }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.end', (_: any, e: any) => ({ sessionId: e.sessionId }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('tool.call', () => ({ result: {} }))
  on('agent.spawn', () => ({ model: 'm', agentId: world.nextId }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const lines = async () =>
    (await ui.findAll({ type: 'Text' })).map((t: any) => t.text.replace(/\u00a0/g, ' '))
  const main = async () => (await ui.find({ type: 'Text', text: /AGENT POOL/ }))
  const ask = (turnId: string, text: string) => $.turn.start({ turnId, text })
  const spawn = async (id: string, more: any = {}) => {
    world.nextId = id
    if (!more.workflow) {
      world.agents = [
        ...world.agents,
        agent(id, { startTime: clock.now(), parentId: more.parentAgentId }),
      ]
    }
    await $.agent.spawn({
      tool_use_id: `t-${id}`,
      prompt: 'p',
      description: `job ${id}`,
      subagentType: 'general-purpose',
      provider: { plugin: 'engine', tier: 'core' },
      parentModel: 'm',
      background: true,
      fork: false,
      ...more,
    })
    await $.turn.start({ turnId: `r-${id}`, text: 'p', agentId: id })
    await clock.settle()
  }
  const end = async (id: string, status = 'completed', isHeard = true) => {
    world.agents = world.agents.map(a => (a.id === id ? { ...a, status } : a))
    if (isHeard) {
      await $.turn.complete({
        turnId: `r-${id}`, agentId: id, answer: '', durationMs: 1,
        isAborted: status === 'killed',
        reason: status === 'killed' ? 'aborted' : 'answered',
      })
    }
    await clock.settle()
  }

  return { world, clock, ui, lines, main, ask, spawn, end }
}

describe('agent pool', () => {
  test('shows 0/50 with nothing running, on every surface', async ($, on) => {
    await engine($, on)
    for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
      const ui = await $.ui.mount({ ...BAND, requestId: surface, surface })
      const all = await ui.findAll({ type: 'Text' })
      expect(all.map(t => t.text)).toEqual(['AGENT POOL: 0/50 in use | 50 free'])
      await ui.unmount()
    }
  })

  test('goes up to 3 and back to 0 as agents complete, fail and are killed', async ($, on) => {
    const w = await engine($, on)
    await w.ask('one', 'Fix the login page')
    await w.spawn('a')
    await w.spawn('b')
    await w.spawn('c')
    await w.clock.advance(65_000)
    expect(await w.lines()).toEqual([
      'AGENT POOL: 3/50 in use | 47 free',
      'Fix the login page (3)',
      '   1m 05s · job a',
      '   1m 05s · job b',
      '   1m 05s · job c',
    ])
    await w.end('a')
    expect((await w.main())?.text).toContain('2/50')
    await w.end('b', 'failed')
    expect((await w.main())?.text).toContain('1/50')
    // Stopped, with no end event heard: the next tick still sees it.
    await w.end('c', 'killed', false)
    await w.clock.advance(1000)
    expect(await w.lines()).toEqual(['AGENT POOL: 0/50 in use | 50 free'])
  })

  test('groups by request, children under their parent', async ($, on) => {
    const w = await engine($, on)
    await w.ask('one', 'First request')
    await w.spawn('a')
    await w.clock.advance(1000)
    await w.ask('two', 'Second request')
    await w.spawn('b')
    await w.clock.advance(1000)
    await w.spawn('c', { parentAgentId: 'a' })
    // A turn a finished agent started was asked for by nobody.
    await w.ask('three', '<task-notification>done</task-notification>')
    await w.spawn('d')
    expect(await w.lines()).toEqual([
      'AGENT POOL: 4/50 in use | 46 free',
      'First request (2)',
      '   2s · job a',
      '      0s · job c',
      'Second request (1)',
      '   1s · job b',
      'Not tied to a request (1)',
      '   0s · job d',
    ])
  })

  test('counts a workflow agent from its start to its end', async ($, on) => {
    const w = await engine($, on)
    await w.ask('one', 'Audit it')
    await $.tool.call({ tool: 'Workflow', tool_use_id: 'wf' } as any)
    await $.turn.complete({
      turnId: 'one', answer: '', durationMs: 1, isAborted: false, reason: 'answered',
    } as any)
    await w.spawn('w1', { workflow: { runId: 'wf_1', agentIndex: 1 }, tool_use_id: 'wf' })
    expect((await w.lines()).slice(0, 2)).toEqual([
      'AGENT POOL: 1/50 in use | 49 free',
      'Audit it (1)',
    ])
    await w.end('w1')
    expect((await w.main())?.text).toContain('0/50')
  })

  // A session folder that files agent w1 under a workflow run, and no other.
  const files = (on: any) => {
    on('session.info', () => ({ value: { transcriptPath: '/p/s1.jsonl' } }))
    on('fs.list', (_: any, e: any) => ({
      value: /scripts$/.test(e.path)
        ? [{ name: 'deep-audit-wf_1.js', kind: 'file' }]
        : [{ name: 'wf_1', kind: 'dir' }],
    }))
    on('fs.stat', (_: any, e: any) => {
      const path = e.path.replace(/\\/g, '/')
      if (!path.endsWith('/p/s1/subagents/workflows/wf_1/agent-w1.meta.json')) return { deny: 'missing' }

      return { value: { kind: 'file', size: 1, mtimeMs: 0, isLink: false, version: 1 } }
    })
    on('fs.read', () => ({ value: '{"description":"check routes"}' }))
  }

  test('picks up a workflow agent that started before the counter loaded', async ($, on) => {
    files(on)
    const w = await engine($, on)
    await w.clock.advance(90_000)
    await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'w1' } as any)
    await w.clock.settle()
    expect(await w.lines()).toEqual([
      'AGENT POOL: 1/50 in use | 49 free',
      'Workflow: deep-audit (1)',
      '   1m 30s · check routes',
    ])
    await w.end('w1')
    // Late work of an agent that ended does not bring it back.
    await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'w1' } as any)
    await w.clock.settle()
    expect(await w.lines()).toEqual(['AGENT POOL: 0/50 in use | 50 free'])
  })

  // The engine's record of one workflow run, which the test changes.
  const record = (on: any) => {
    const run = {
      processStart: 1000,
      overAt: undefined as number | undefined,
      agents: {} as Record<string, number>,
      lines: [] as object[],
    }
    const base = '/c/projects/p/s1'
    const at = (path: string) => path.replace(/\\/g, '/').replace(/^[A-Z]:/i, '')
    const file = (name: string, mtimeMs = 0) => ({ name, kind: 'file', size: 1, mtimeMs, isLink: false })
    on('session.info', () => ({ value: { transcriptPath: `${base}.jsonl` } }))
    on('fs.list', (_: any, e: any) => {
      const path = at(e.path)
      if (path === '/c/sessions') return { value: [file('1.json')] }
      if (path === `${base}/subagents/workflows`) return { value: [{ ...file('wf_1'), kind: 'dir' }] }
      if (path === `${base}/subagents/workflows/wf_1`) {
        return { value: Object.entries(run.agents).map(([id, t]) => file(`agent-${id}.meta.json`, t)) }
      }
      if (path === `${base}/workflows`) {
        return { value: run.overAt === undefined ? [] : [file('wf_1.json', run.overAt)] }
      }
      if (path === `${base}/workflows/scripts`) return { value: [file('nightly-check-wf_1.js')] }

      return { deny: 'missing' }
    })
    on('fs.stat', () => ({ deny: 'missing' }))
    on('fs.read', (_: any, e: any) => {
      const path = at(e.path)
      if (path === '/c/sessions/1.json') {
        return { value: JSON.stringify({ sessionId: 's1', startedAt: run.processStart }) }
      }
      if (path.endsWith('/wf_1/journal.jsonl')) {
        return { value: run.lines.map(l => JSON.stringify(l)).join('\n') + '\n' }
      }

      return { deny: 'missing' }
    })
    const started = (id: string, t: number, key = id) => {
      run.agents[id] = t
      run.lines.push({ type: 'started', key, agentId: id, label: `job ${id}` })
    }
    const result = (id: string) => run.lines.push({ type: 'result', key: id, agentId: id })

    return { run, started, result }
  }

  test('counts an agent in the middle of a long step from the moment it loads', async ($, on) => {
    const r = record(on)
    r.started('done', 2000)
    r.started('long', 3000)
    r.started('stalled', 3000, 'k')
    r.started('again', 4000, 'k')
    r.result('done')
    const w = await engine($, on)
    const all = await w.lines()
    expect(all.slice(0, 2)).toEqual([
      'AGENT POOL: 2/50 in use | 48 free',
      'Workflow: nightly-check (2)',
    ])
    expect(all.join('\n')).toContain('job long')
    expect(all.join('\n')).toContain('job again')
    expect(all.join('\n')).not.toContain('job stalled')
  })

  test('drops a workflow agent whose end was never heard', async ($, on) => {
    const r = record(on)
    r.started('a', 2000)
    r.started('b', 2000)
    const w = await engine($, on)
    expect((await w.main())?.text).toContain('2/50')
    r.result('a')
    await w.clock.advance(16_000)
    expect((await w.main())?.text).toContain('1/50')
    r.run.overAt = 9000
    await w.clock.advance(16_000)
    expect((await w.main())?.text).toContain('0/50')
  })

  test('leaves out what an earlier process left open', async ($, on) => {
    const r = record(on)
    r.started('old', 500)
    const w = await engine($, on)
    expect((await w.main())?.text).toContain('0/50')
  })

  test('leaves out the agents of a run that is over', async ($, on) => {
    const r = record(on)
    r.started('a', 2000)
    r.run.overAt = 3000
    const w = await engine($, on)
    expect((await w.main())?.text).toContain('0/50')
  })

  test('a side loop of the engine is not an agent', async ($, on) => {
    files(on)
    const w = await engine($, on)
    await $.turn.start({ turnId: 's', text: '', agentId: 'side' })
    await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'side' } as any)
    await w.clock.settle()
    expect((await w.main())?.text).toContain('0/50')
  })

  test('idle and finished agents are not counted, waiting ones are', async ($, on) => {
    const w = await engine($, on)
    w.world.agents = [
      agent('x', { status: 'idle' }),
      agent('y', { status: 'completed' }),
      agent('z', { status: 'waiting' }),
    ]
    await w.spawn('a')
    const all = await w.lines()
    expect(all[0]).toContain('2/50')
    expect(all.join('\n')).toContain('job z (waiting)')
  })

  test('yellow at 40, red at 50, and past 50 it still counts', async ($, on) => {
    const w = await engine($, on)
    const fill = async (n: number) => {
      w.world.agents = Array.from({ length: n }, (_, i) => agent(`n${i}`))
      await $.turn.start({ turnId: `f${n}`, text: '', agentId: 'n0' })
      await w.clock.settle()

      return (await w.main()) as any
    }
    expect((await fill(39)).props.color).toBeUndefined()
    expect((await fill(40)).props.color).toBe('warning')
    expect((await fill(49)).props.color).toBe('warning')
    expect((await fill(50)).props.color).toBe('error')
    const over = await fill(60)
    expect(over.text).toBe('AGENT POOL: 60/50 in use | 0 free')
    expect(await w.lines()).toHaveLength(62)
  })

  test('/agent-pool limit changes the limit at once', async ($, on) => {
    const w = await engine($, on)
    const run = (args: string) =>
      $.command.run({ command: 'agent-pool', args, origin: { kind: 'composer' } } as any)
    expect((await run('limit 20') as any).text).toBe('Agent limit set to 20.')
    expect((await w.main())?.text).toBe('AGENT POOL: 0/20 in use | 20 free')
    await run('limit abc')
    expect((await w.main())?.text).toContain('0/20')
  })

  test('a saved limit is used by the next session', async ($, on) => {
    const w = await engine($, on, { limit: 10 })
    expect((await w.main())?.text).toBe('AGENT POOL: 0/10 in use | 10 free')
  })

  test('/agent-pool off hides it and on brings it back', async ($, on) => {
    const w = await engine($, on)
    const run = (args: string) =>
      $.command.run({ command: 'agent-pool', args, origin: { kind: 'composer' } } as any)
    await run('off')
    await w.clock.settle()
    expect(await w.main()).toBeUndefined()
    await run('on')
    await w.clock.settle()
    expect(await w.main()).toBeDefined()
  })

  test('off is remembered by the next session', async ($, on) => {
    const w = await engine($, on, { isOff: true })
    expect(await w.main()).toBeUndefined()
  })
})
