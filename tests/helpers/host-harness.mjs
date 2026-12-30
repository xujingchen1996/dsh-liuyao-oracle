import { Readable } from 'node:stream'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../../index.js'

export const STANDARD_TOOLS = [
  'bash',
  'read_file',
  'write_file',
  'subagent',
  'subagent_fork',
  'send_message',
  'wait_agent',
  'list_agents',
  'interrupt_agent',
]
export const TEAM_TOOLS = ['team_task_create', 'team_task_list', 'team_task_get', 'team_task_update']
export const defaultAnswer = [
  '【断语】先难后易，守正待时。',
  '【六爻详批】',
  '### 用神与世应',
  '- 用神得位，宜循序推进。',
  '【应期】三月内可见分晓。',
  '【行止建议】',
  '1. 先听后动，留有回旋。',
  '【签语】云开月自明。',
].join('\n')

/** A lightweight in-memory recreation of the Host services the plugin injects. */
export function createHarness(t, options = {}) {
  const stateDir = mkdtempSync(path.join(os.tmpdir(), 'liuyao-host-'))
  const route = { current: null, disposed: false }
  const agentCreatedListeners = []
  const sessionEventListeners = []
  const teamState = new WeakMap()
  const events = {
    agents: [],
    createOptions: [],
    mounts: [],
    sections: [],
    guards: [],
    restricts: [],
    teamSet: [],
    promptCalls: [],
    disposed: [],
    cancels: [],
    drained: [],
    treeWaits: [],
    warnings: [],
    errors: [],
    archived: [],
    sessionEvents: [],
    cleanups: [],
    route,
  }
  let agentCounter = 0
  let childCounter = 0
  const catalog = options.catalog ?? {
    htc: [
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
      { id: 'muse-ember-1.1', name: 'Muse Ember 1.1' },
    ],
    ocg: [
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214' },
    ],
  }

  const logger = {
    info() {},
    log() {},
    warn: message => events.warnings.push(String(message)),
    error: message => events.errors.push(String(message)),
  }

  const defaultSelection = () => options.selection ?? {
    provider: 'htc',
    model: 'deepseek-v4.1-flash',
    reasoningEffort: 'max',
  }

  async function emitSessionEvent(agent, event) {
    events.sessionEvents.push({ agent: agent.id, type: event.type })
    for (const listener of [...sessionEventListeners]) await listener(agent.session, event)
  }
  events.emitSessionEvent = emitSessionEvent

  function addTeamTools(agent) {
    for (const name of [...TEAM_TOOLS, ...(STANDARD_TOOLS.includes('interrupt_agent') ? [] : [])]) {
      if (!agent.visibleTools.includes(name)) agent.visibleTools.push(name)
    }
  }

  function makeAgent(agentId, createOptions, { root = null } = {}) {
    const sessionEvents = []
    let idlePromise = Promise.resolve()
    let pendingIdleResolve = null
    const isChild = root !== null
    const agent = {
      id: agentId,
      root: root ?? undefined,
      disposed: false,
      restricted: false,
      cancelled: false,
      spawnChild: options.spawnTeammate === true,
      visibleTools: [...STANDARD_TOOLS],
      session: {
        id: agentId,
        header: { cwd: createOptions?.meta?.cwd, parentSession: isChild ? root.id : undefined },
        get seq() { return sessionEvents.length },
        snapshotEvents(fromSeq = 0) { return sessionEvents.slice(fromSeq) },
      },
      async whenIdle() { await idlePromise },
      cancel(cause) {
        agent.cancelled = true
        events.cancels.push({ agent, cause })
        if (pendingIdleResolve !== null) {
          const resolve = pendingIdleResolve
          pendingIdleResolve = null
          idlePromise = Promise.resolve()
          sessionEvents.push({ seq: sessionEvents.length, type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: cause } } })
          resolve()
        }
      },
    }
    if (isChild || teamState.get(root) === true) addTeamTools(agent)
    agent.ctx = {
      systemPrompt: {
        section(section) {
          events.sections.push({ agent, section })
          return () => {}
        },
      },
      tools: {
        guard(fn) {
          events.guards.push({ agent, fn })
          return () => {}
        },
        restrict(filter) {
          agent.restricted = true
          events.restricts.push({ agent, filter })
          return () => {}
        },
        getAll() {
          return agent.visibleTools.map(name => ({ name }))
        },
      },
    }
    agent.runPrompt = async (request) => {
      if (options.beforePrompt !== undefined) await options.beforePrompt(agent, request, events)
      if (options.emitTeamActivity === true) {
        await emitSessionEvent(agent, { type: 'tool/call', data: { name: 'team_task_create', arguments: '{}' } })
        await emitSessionEvent(agent, { type: 'tool/call', data: { name: 'team_task_create', arguments: '{}' } })
        await emitSessionEvent(agent, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '我先把任务分给两位同伴。' }] } } })
        await emitSessionEvent(agent, { type: 'team/task', data: { task: { id: 'task-1', status: 'completed' } } })
        await emitSessionEvent(agent, { type: 'team/task', data: { task: { id: 'task-2', status: 'completed' } } })
        await emitSessionEvent(agent, { type: 'tool/call', data: { name: 'wait_agent', arguments: '{}' } })
      }
      if (options.spawnTeammate === true) {
        const childId = `session-child-${++childCounter}`
        const child = makeAgent(childId, { meta: { cwd: createOptions?.meta?.cwd } }, { root: agent.root ?? agent })
        events.agents.push(child)
        events.createOptions.push({ sessionId: childId, derivedChild: true, meta: createOptions?.meta })
        for (const listener of [...agentCreatedListeners]) await listener({ agent: child })
      }
      if (options.promptError) throw new Error(options.promptError)
      if (options.hang === true) {
        idlePromise = new Promise(resolve => { pendingIdleResolve = resolve })
        return
      }
      const text = options.answer ?? defaultAnswer
      if (options.turnEnd !== undefined) {
        const kind = options.turnEnd.kind
        if (kind === 'completed') {
          if (options.emptyAnswer === true) {
            sessionEvents.push({
              seq: sessionEvents.length,
              type: 'assistant/message',
              data: { turn: 1, step: 1, message: { content: [{ type: 'reasoning', text: 'only thinking' }] } },
            })
          } else {
            sessionEvents.push({
              seq: sessionEvents.length,
              type: 'assistant/message',
              data: { turn: 1, step: 1, message: { content: [{ type: 'text', text }] } },
            })
          }
          if (options.closingAfterAnswer) {
            sessionEvents.push({
              seq: sessionEvents.length,
              type: 'assistant/message',
              data: { turn: 1, step: 2, message: { content: [{ type: 'text', text: String(options.closingAfterAnswer) }] } },
            })
          }
          sessionEvents.push({ seq: sessionEvents.length, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
          if (options.emitTeamActivity === true) {
            await emitSessionEvent(agent, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: text }] } } })
          }
          return
        }
        sessionEvents.push({ seq: sessionEvents.length, type: 'turn/end', data: { turn: 1, reason: options.turnEnd } })
        return
      }
      sessionEvents.push({
        seq: sessionEvents.length,
        type: 'assistant/message',
        data: { turn: 1, step: 1, message: { content: [{ type: 'text', text }, { type: 'reasoning', text: 'internal' }] } },
      })
      if (options.closingAfterAnswer) {
        sessionEvents.push({
          seq: sessionEvents.length,
          type: 'assistant/message',
          data: { turn: 1, step: 2, message: { content: [{ type: 'text', text: String(options.closingAfterAnswer) }] } },
        })
      }
      sessionEvents.push({ seq: sessionEvents.length, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
      if (options.emitTeamActivity === true) {
        await emitSessionEvent(agent, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: text }] } } })
      }
    }
    return agent
  }

  const ctx = {
    logger,
    get(name, strict = true) {
      if (name === 'workspaceRegistry') return ctx.workspaceRegistry
      if (strict) throw new Error(`fake service missing: ${name}`)
      return undefined
    },
    workspaceRegistry: {
      archivedSessionIds: [],
      async archiveSession(sessionId, options) {
        events.archived.push({ sessionId, ...options })
        if (!ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) ctx.workspaceRegistry.archivedSessionIds.push(sessionId)
      },
    },
    agentDefaultModel: {
      currentSelection() {
        if (options.noSelection === true) return undefined
        return defaultSelection()
      },
    },
    llm: {
      async resolveCallConfig(selection) {
        if (options.modelError) throw new Error(options.modelError)
        if (options.modelHang === true) return new Promise(() => {})
        return selection
      },
      async resolveModelInfo(provider, model) {
        const fallbackEfforts = [
          { id: 'low', name: 'Low' },
          { id: 'high', name: 'High' },
          { id: 'max', name: 'Max' },
        ]
        const efforts = options.reasoningEfforts ?? (String(model).includes('flash') ? fallbackEfforts : [{ id: 'high', name: 'High' }, { id: 'low', name: 'Low' }])
        return {
          provider,
          id: model,
          name: options.modelInfoName ?? (String(model).includes('flash') ? 'DeepSeek V4.1 Flash 1214' : String(model)),
          reasoning: { efforts, defaultEffort: efforts[0]?.id ?? null },
        }
      },
      listProviders() {
        return Object.keys(catalog).map(id => ({ id, name: id === 'htc' ? 'Code HidingTron' : id === 'ocg' ? 'OpenCode Go' : id }))
      },
      async listModels(provider) {
        if (options.catalogError === provider) throw new Error(`catalog unavailable for ${provider}`)
        return (catalog[provider] ?? []).map(model => ({ ...model, provider }))
      },
      async isModelInCatalog(provider, model) {
        return (catalog[provider] ?? []).some(entry => entry.id === model)
      },
    },
    agentPresets: {
      async resolve(id) {
        if (options.presetError) throw new Error(options.presetError)
        return { id }
      },
      async mount(agentCtx, id) {
        events.mounts.push({ agentCtx, id })
      },
    },
    agents: {
      async create(createOptions) {
        const agentId = createOptions.sessionId
        const agent = makeAgent(agentId, createOptions)
        events.agents.push(agent)
        events.createOptions.push(createOptions)
        if (typeof createOptions.setup === 'function') await createOptions.setup(agent.ctx, agent)
        for (const listener of [...agentCreatedListeners]) await listener({ agent })
        return {
          agent,
          dispose: async () => {
            events.disposed.push(agentId)
            agent.disposed = true
          },
        }
      },
      get(id) {
        return events.agents.find(agent => agent.id === id)
      },
    },
    agentTeams: {
      async setEnabled(agent, enabled) {
        events.teamSet.push({ agent, enabled })
        if (enabled && options.noTeamTools !== true) addTeamTools(agent)
        teamState.set(agent, enabled === true)
      },
      isEnabled(agent) {
        return teamState.get(agent) === true
      },
    },
    subagents: {
      rootOf(agent) {
        return agent.root ?? agent
      },
      async waitForTreeWork() {
        events.treeWaits.push(true)
        return false
      },
      async drainDescendants(parents) {
        events.drained.push(parents.map(parent => parent.id))
      },
    },
    sessionController: {
      async prompt(request, signal) {
        if (signal?.aborted) throw new Error('aborted')
        events.promptCalls.push({ request, signal })
        const agent = events.agents.find(candidate => candidate.id === request.sessionId)
        if (!agent) throw new Error('fake session missing')
        await agent.runPrompt(request)
      },
    },
    webServer: {
      register(registered) {
        route.current = registered
        return () => { route.disposed = true }
      },
    },
    effect(fn) {
      const dispose = fn()
      events.cleanups.push(dispose)
      return dispose
    },
    on(event, listener) {
      if (event === 'agent/created') {
        agentCreatedListeners.push(listener)
        return () => {
          const index = agentCreatedListeners.indexOf(listener)
          if (index >= 0) agentCreatedListeners.splice(index, 1)
        }
      }
      if (event === 'session/event') {
        sessionEventListeners.push(listener)
        return () => {
          const index = sessionEventListeners.indexOf(listener)
          if (index >= 0) sessionEventListeners.splice(index, 1)
        }
      }
      return () => {}
    },
  }

  const config = {
    stateDir,
    timeZone: 'Asia/Shanghai',
    dailyLimit: 3,
    maxQuestionChars: 300,
    reasoningEffort: 'max',
    agentPreset: 'standard',
    runTimeoutMs: options.runTimeoutMs ?? 2000,
    preflightTimeoutMs: options.preflightTimeoutMs ?? 200,
    ...(options.config ?? {}),
  }
  const applied = apply(ctx, config)

  t.after(async () => {
    try {
      await Promise.race([
        applied.service.whenIdle(),
        new Promise(resolve => setTimeout(resolve, 500)),
      ])
    } catch { /* best effort in tests */ }
    for (const cleanup of events.cleanups) {
      try { if (typeof cleanup === 'function') await cleanup() } catch { /* already cleaned */ }
    }
    rmSync(stateDir, { recursive: true, force: true })
  })

  return { ...applied, ctx, events, route, stateDir, options, logger }
}

/** Invoke the registered route handler with a fake Node request and collect its JSON response. */
export async function request(route, { method = 'GET', url, headers = {}, body } = {}) {
  if (!route.current) throw new Error('route was not registered')
  const req = Readable.from(body === undefined ? [] : [Buffer.from(body, 'utf8')])
  req.method = method
  req.url = url
  req.headers = { ...headers }
  const res = {
    statusCode: null,
    headers: {},
    body: null,
    writableEnded: false,
    writeHead(status, responseHeaders) {
      this.statusCode = status
      this.headers = responseHeaders
      return this
    },
    end(chunk) {
      if (chunk !== undefined) this.body = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      this.writableEnded = true
      return this
    },
  }
  await route.current.handler(req, res)
  return {
    status: res.statusCode,
    headers: res.headers,
    body: res.body,
    json: res.body ? JSON.parse(res.body) : null,
  }
}

/** POST a reading with the same-origin action marker the browser sends. */
export function postReading(route, payload, headers = { 'x-liuyao-action': '1', 'content-type': 'application/json' }) {
  return request(route, {
    method: 'POST',
    url: '/liuyao-api/readings',
    headers,
    body: JSON.stringify(payload),
  })
}

/** Poll the public state until no reading is running or the bound expires. */
export async function waitForState(route, predicate, { timeoutMs = 2000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    const response = await request(route, { url: '/liuyao-api/state' })
    last = response.json
    if (predicate(last)) return last
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  throw new Error(`state predicate not met: ${JSON.stringify(last)}`)
}
