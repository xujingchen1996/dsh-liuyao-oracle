/** Host half of the Liuyao Oracle plugin: persistence, model/team oracle runs and /liuyao-api. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LiuyaoStore } from './lib/store.js'
import { LiuyaoService } from './lib/oracle.js'
import { API_PREFIX, createHttpHandler } from './lib/http.js'

export const inject = ['webServer', 'agentDefaultModel', 'llm', 'agents', 'agentPresets', 'agentTeams', 'subagents', 'sessionController']

/** Resolve the DSH home the same way the host does, without importing host-only packages. */
function resolveDshHome() {
  const env = process.env.DSH_HOME
  if (typeof env === 'string' && env.trim() !== '') return path.resolve(env.trim())
  return path.join(os.homedir(), '.dsh')
}

/** Expand a leading `~` in a user-supplied config path. */
function expandHome(value) {
  if (value === '~') return os.homedir()
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2))
  return value
}

function positiveInteger(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

function nonEmptyString(value, fallback) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback
}

/**
 * Normalize user-editable bundle config. Account model resolution stays live:
 * when provider/model are omitted, every reading reads the account's current
 * default route and forces the configured reasoning effort (Max by default).
 */
export function normalizeConfig(input = {}, { dshHome = resolveDshHome() } = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('dsh-liuyao: config must be an object')
  }
  const timeZone = nonEmptyString(input.timeZone, 'Asia/Shanghai')
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date())
  } catch {
    throw new Error(`dsh-liuyao: invalid timeZone "${timeZone}"`)
  }
  const stateDir = path.resolve(expandHome(nonEmptyString(input.stateDir, path.join(dshHome, 'state', 'liuyao'))))
  const provider = typeof input.provider === 'string' ? input.provider.trim() : ''
  const model = typeof input.model === 'string' ? input.model.trim() : ''
  if ((provider === '') !== (model === '')) {
    throw new Error('dsh-liuyao: provider and model must be configured together, or both omitted to follow the account default')
  }
  const dailyLimit = positiveInteger(input.dailyLimit, 3)
  const maxQuestionChars = positiveInteger(input.maxQuestionChars, 300)
  const retentionDays = positiveInteger(input.retentionDays, 30)
  // Team readings can legitimately take 10+ minutes with Max reasoning; the
  // first real trial was cancelled seconds before its answer after 10 minutes.
  const runTimeoutMs = positiveInteger(input.runTimeoutMs, 30 * 60 * 1000)
  const preflightTimeoutMs = positiveInteger(input.preflightTimeoutMs, 15 * 1000)
  const reasoningEffort = nonEmptyString(input.reasoningEffort, 'max')
  const agentPreset = nonEmptyString(input.agentPreset, 'standard')
  return {
    stateDir,
    stateFile: path.join(stateDir, 'readings.json'),
    workspaceDir: path.join(stateDir, 'workspace'),
    timeZone,
    provider,
    model,
    dailyLimit,
    maxQuestionChars,
    retentionDays,
    runTimeoutMs,
    preflightTimeoutMs,
    reasoningEffort,
    agentPreset,
  }
}

/**
 * Register the plugin with its Cordis Host context.
 * @param {any} ctx Host context with injected DSH services.
 * @param {object} [config] optional bundle config.
 */
export function apply(ctx, config = {}) {
  const settings = normalizeConfig(config)
  fs.mkdirSync(settings.stateDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(settings.workspaceDir, { recursive: true, mode: 0o700 })
  const logger = ctx.logger ?? console
  const store = new LiuyaoStore({
    file: settings.stateFile,
    timeZone: settings.timeZone,
    dailyLimit: settings.dailyLimit,
    retentionDays: settings.retentionDays,
    logger,
  })
  const recovered = store.recoverStale()
  if (recovered > 0) {
    logger.warn?.(`[dsh-liuyao] ${recovered} unfinished reading(s) were refunded after restart`)
  }
  const service = new LiuyaoService({ ctx, config: settings, store })
  const stopPolicy = service.installPolicyListener()
  const handler = createHttpHandler(service, logger)
  // Version 1.0/1.1 created ordinary visible sessions. Move those plugin-owned
  // background sessions into the archive without deleting them.
  void service.archiveLegacySessions().catch((error) => {
    logger.warn?.(`[dsh-liuyao] old session cleanup failed: ${String(error)}`)
  })

  ctx.effect(() => {
    const disposeRoute = ctx.webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      handler,
    })
    return () => {
      try { disposeRoute?.() } catch (error) { logger.warn?.(`[dsh-liuyao] route cleanup failed: ${String(error)}`) }
      try { stopPolicy?.() } catch (error) { logger.warn?.(`[dsh-liuyao] policy listener cleanup failed: ${String(error)}`) }
      service.dispose()
    }
  }, 'dsh-liuyao: oracle routes and agent lifecycle')

  return { service, store, config: settings }
}
