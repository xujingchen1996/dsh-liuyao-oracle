/** Durable daily quota, cast records and in-flight reading state. */
import fs from 'node:fs'
import path from 'node:path'
import { randomInt, randomUUID } from 'node:crypto'
import { LiuyaoError } from './errors.js'
import { castHexagram, dateKeyInTimeZone } from './hexagrams.js'

const STATE_VERSION = 1

/** Deep-copy plain reading data before it crosses an API or storage boundary. */
function clone(value) {
  return value === undefined ? undefined : structuredClone(value)
}

/** Persist all readings in one atomically replaced JSON file. */
export class LiuyaoStore {
  /**
   * @param {object} options
   * @param {string} options.file absolute JSON state file path.
   * @param {string} options.timeZone IANA time zone that owns the calendar day.
   * @param {number} options.dailyLimit maximum counted readings per day.
   * @param {number} [options.retentionDays] history kept on disk.
   * @param {() => Date} [options.now] instant source, injectable for tests.
   * @param {() => object} [options.cast] cast source, injectable for tests.
   * @param {() => string} [options.idFactory] reading identity source.
   * @param {() => number} [options.pickDailySignId] random daily sign source, injectable for tests.
   * @param {{warn?: Function, error?: Function}} [options.logger]
   */
  constructor({ file, timeZone, dailyLimit, retentionDays = 30, now = () => new Date(), cast = castHexagram, idFactory = () => `ly_${randomUUID()}`, pickDailySignId = () => randomInt(1, 65), logger = console }) {
    this.file = file
    this.timeZone = timeZone
    this.dailyLimit = dailyLimit
    this.retentionDays = retentionDays
    this.now = now
    this.cast = cast
    this.idFactory = idFactory
    this.pickDailySignId = pickDailySignId
    this.logger = logger
    this.readings = []
    this.daily = null
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    this.load()
  }

  /** Load and validate the state file; preserve an unreadable file as a backup. */
  load() {
    if (!fs.existsSync(this.file)) return
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (!isValidState(parsed)) throw new Error('state shape is not valid')
      // Readers from older plugin versions lack progress; normalize them without
      // inventing a history that was never recorded.
      this.readings = parsed.readings.map(reading => ({
        ...reading,
        progress: Array.isArray(reading.progress) ? reading.progress : [],
        teamMode: reading.teamMode === true,
      }))
      // Daily fortune is optional state added in 1.4. Older files simply lack it.
      this.daily = normalizeDailyRecord(parsed.daily)
    } catch (error) {
      const backup = `${this.file}.corrupt-${Date.now()}`
      try {
        fs.renameSync(this.file, backup)
        this.logger?.warn?.(`[dsh-liuyao] state file was unreadable (${String(error)}); moved to ${backup}`)
      } catch (renameError) {
        this.logger?.error?.(`[dsh-liuyao] state file was unreadable and could not be backed up: ${String(renameError)}`)
      }
      this.readings = []
      this.daily = null
    }
  }

  /** The current calendar day in the configured time zone. */
  todayKey(now = this.now()) {
    return dateKeyInTimeZone(now, this.timeZone)
  }

  /** Mark readings abandoned by a previous process as failed so their quota is returned. */
  recoverStale() {
    let changed = 0
    const completedAt = new Date(this.now()).toISOString()
    for (const reading of this.readings) {
      if (reading.status !== 'queued' && reading.status !== 'running') continue
      reading.status = 'failed'
      reading.completedAt = completedAt
      reading.error = '服务重新加载，本次推演未完成，次数已返还。'
      reading.progress = [
        ...(Array.isArray(reading.progress) ? reading.progress : []),
        { at: completedAt, code: 'fail.unloaded' },
      ]
      changed += 1
    }
    if (changed > 0) this.persist()
    return changed
  }

  /**
   * Readings to show for today, newest first: today's counted readings plus a
   * reading from just before midnight that completed today. Failures are kept
   * separately as refund notices and never appear as cards.
   */
  getToday() {
    const today = this.todayKey()
    return this.readings
      .filter((reading) => {
        if (reading.status === 'failed') return false
        if (reading.date === today) return true
        return reading.status === 'completed' && this.completedDay(reading) === today
      })
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .map(clone)
  }

  /** Counted readings for today: completed plus queued/running. Failures are refunded. */
  usage() {
    const today = this.todayKey()
    return this.readings.filter(reading => reading.date === today && reading.status !== 'failed').length
  }

  /** The one queued/running reading, if any. */
  active() {
    return this.readings.find(reading => reading.status === 'queued' || reading.status === 'running') ?? null
  }

  /** Public state payload for the panel. */
  snapshot() {
    const today = this.getToday()
    const day = this.todayKey()
    const refunds = this.readings
      .filter(reading => reading.status === 'failed' && (reading.date === day || this.completedDay(reading) === day))
      .sort((left, right) => String(right.completedAt).localeCompare(String(left.completedAt)))
      .map(reading => ({
        id: reading.id,
        question: reading.question,
        createdAt: reading.createdAt,
        completedAt: reading.completedAt,
        error: reading.error,
        progress: clone(Array.isArray(reading.progress) ? reading.progress : []),
      }))
    const used = this.usage()
    return {
      date: day,
      limit: this.dailyLimit,
      used,
      remaining: Math.max(0, this.dailyLimit - used),
      active: clone(this.active()),
      today,
      refunds,
      daily: this.dailyState(),
    }
  }

  /**
   * Effective daily-fortune state for the current calendar day. Before noon
   * the bell is either sealed (never untied), untied and waiting, or done.
   * At 12:00 or later an unfinished day is expired; a finished day stays done.
   */
  dailyState(now = this.now()) {
    const at = asDate(now)
    const clock = localClock(at, this.timeZone)
    const beforeNoon = clock.hour < 12
    if (this.daily === null || this.daily.date !== clock.date) {
      return {
        date: clock.date,
        stage: beforeNoon ? 'sealed' : 'expired',
        untiedAt: null,
        drawnAt: null,
        signId: null,
      }
    }
    if (this.daily.stage === 'done') {
      return {
        date: this.daily.date,
        stage: 'done',
        untiedAt: this.daily.untiedAt,
        drawnAt: this.daily.drawnAt,
        signId: this.daily.signId,
      }
    }
    if (!beforeNoon) {
      return {
        date: clock.date,
        stage: 'expired',
        untiedAt: this.daily.untiedAt,
        drawnAt: null,
        signId: null,
      }
    }
    return {
      date: clock.date,
      stage: 'untied',
      untiedAt: this.daily.untiedAt,
      drawnAt: null,
      signId: null,
    }
  }

  /**
   * Untie today's red cord once. Repeated calls in the open morning window
   * are idempotent and never grant a second chance after noon.
   */
  untieDaily(now = this.now()) {
    const at = asDate(now)
    const state = this.dailyState(at)
    if (state.stage === 'expired') throw new LiuyaoError('too_late', '吉时已过，今日不可求运势。')
    if (state.stage === 'untied' || state.stage === 'done') return { state, changed: false }
    this.daily = {
      date: state.date,
      stage: 'untied',
      untiedAt: at.toISOString(),
      drawnAt: null,
      signId: null,
    }
    this.persist()
    return { state: this.dailyState(at), changed: true }
  }

  /**
   * Draw today's sign after the cord has been untied. The random choice is
   * made once and persisted; retries return the same sign.
   */
  drawDaily(now = this.now()) {
    const at = asDate(now)
    const state = this.dailyState(at)
    if (state.stage === 'expired') throw new LiuyaoError('too_late', '吉时已过，今日不可求运势。')
    if (state.stage === 'done') return { state, changed: false }
    if (state.stage !== 'untied') throw new LiuyaoError('not_untied', '请先解开红绳，再拉动铃铛。')
    const signId = this.pickDailySignId()
    if (!Number.isInteger(signId) || signId < 1 || signId > 64) {
      throw new Error('daily sign picker must return an integer from 1 to 64')
    }
    this.daily = {
      date: state.date,
      stage: 'done',
      untiedAt: state.untiedAt,
      drawnAt: at.toISOString(),
      signId,
    }
    this.persist()
    return { state: this.dailyState(at), changed: true }
  }

  /** Calendar day on which a completed or failed reading settled, if known. */
  completedDay(reading) {
    if (typeof reading.completedAt !== 'string') return null
    const instant = new Date(reading.completedAt)
    if (Number.isNaN(instant.getTime())) return null
    try {
      return dateKeyInTimeZone(instant, this.timeZone)
    } catch {
      return null
    }
  }

  /** Find one reading, including a refunded failure, by id. */
  findReading(id) {
    return this.readings.find(reading => reading.id === id) ?? null
  }

  /** All session ids owned by oracle readings, oldest first. */
  listSessionIds() {
    return this.readings
      .map(reading => reading.sessionId)
      .filter(sessionId => typeof sessionId === 'string' && sessionId !== '')
  }

  /**
   * Sessions created by versions before 1.2.0 were ordinary visible chats.
   * They need a one-time archive move so "Ungrouped" is clean. New readings run
   * as hidden side sessions and must never be selected again.
   */
  listLegacySessions() {
    return this.readings
      .filter(reading => typeof reading.sessionId === 'string' && reading.sessionId !== ''
        && reading.sessionHidden !== true && reading.legacyArchived !== true)
      .map(reading => ({ id: reading.id, sessionId: reading.sessionId }))
  }

  /** Remember that a legacy visible session was handled so restoring it stays a user choice. */
  markLegacyArchived(ids) {
    const wanted = new Set(Array.isArray(ids) ? ids : [])
    let changed = false
    for (const reading of this.readings) {
      if (wanted.has(reading.id) && reading.legacyArchived !== true) {
        reading.legacyArchived = true
        changed = true
      }
    }
    if (changed) this.persist()
  }

  /** Find a prior reading by the UI's request id so a retried POST stays idempotent. */
  findByRequestId(requestId) {
    if (typeof requestId !== 'string' || requestId.length === 0) return null
    for (let index = this.readings.length - 1; index >= 0; index -= 1) {
      if (this.readings[index].requestId === requestId) return this.readings[index]
    }
    return null
  }

  /**
   * Reserve one daily slot and persist a queued cast with its real coin result.
   * @param {{question: string, model: object, requestId?: string, teamMode?: boolean}} input
   * @returns {{reading: object, created: boolean}}
   */
  begin({ question, model, requestId, teamMode = true }) {
    if (requestId !== undefined) {
      const existing = this.findByRequestId(requestId)
      if (existing !== null) return { reading: clone(existing), created: false }
    }
    if (this.active() !== null) {
      throw new LiuyaoError('busy', '上一卦尚在推演中，请稍候再问。')
    }
    if (this.usage() >= this.dailyLimit) {
      throw new LiuyaoError('quota_exhausted', `今日的 ${this.dailyLimit} 卦已满，请明日再来。`)
    }
    const now = new Date(this.now())
    const cast = this.cast()
    const at = now.toISOString()
    const reading = {
      id: this.idFactory(),
      requestId: requestId ?? null,
      date: this.todayKey(now),
      createdAt: at,
      status: 'queued',
      question,
      cast: clone(cast),
      model: clone(model),
      teamMode: teamMode === true,
      progress: [
        { at, code: 'prepare' },
        { at, code: 'cast', data: { moving: Array.isArray(cast.movingLines) && cast.movingLines.length > 0 } },
      ],
      sessionId: null,
      startedAt: null,
      completedAt: null,
      answer: null,
      sections: [],
      verdict: null,
      signature: null,
      error: null,
    }
    this.readings.push(reading)
    this.persist()
    return { reading: clone(reading), created: true }
  }

  /** Append one real milestone to the reading's ritual log. */
  addProgress(id, code, data = {}, at = new Date(this.now()).toISOString()) {
    const reading = this.requireReading(id)
    if (!Array.isArray(reading.progress)) reading.progress = []
    reading.progress.push({ at, code, ...(data && Object.keys(data).length > 0 ? { data: clone(data) } : {}) })
    if (reading.progress.length > 80) reading.progress.splice(0, reading.progress.length - 80)
    this.persist()
  }

  /** Record that the oracle agent accepted the reading as a hidden background worker. */
  markRunning(id, sessionId, { hidden = true } = {}) {
    const reading = this.requireReading(id)
    reading.status = 'running'
    reading.sessionId = sessionId
    reading.sessionHidden = hidden === true
    reading.startedAt = new Date(this.now()).toISOString()
    this.persist()
  }

  /** Store the final interpretation and mark the reading complete. */
  markCompleted(id, { answer, sections, verdict, signature, teamMode = true }) {
    const reading = this.requireReading(id)
    reading.status = 'completed'
    reading.completedAt = new Date(this.now()).toISOString()
    reading.answer = answer
    reading.sections = clone(sections ?? [])
    reading.verdict = verdict ?? null
    reading.signature = signature ?? null
    reading.teamMode = teamMode === true
    if (!Array.isArray(reading.progress)) reading.progress = []
    reading.error = null
    this.persist()
  }

  /** Refund a reading that could not produce an interpretation. */
  markFailed(id, message) {
    const reading = this.findReading(id)
    if (reading === null || reading.status === 'failed' || reading.status === 'completed') return
    reading.status = 'failed'
    reading.completedAt = new Date(this.now()).toISOString()
    reading.error = String(message ?? '未成卦').slice(0, 600)
    this.persist()
  }

  /** Fetch an existing reading or fail with the API's stable not-found code. */
  requireReading(id) {
    const reading = this.findReading(id)
    if (reading === null) throw new LiuyaoError('not_found', '未找到这一卦。')
    return reading
  }

  /** Drop old history, then atomically replace the state file. */
  persist() {
    this.prune()
    const temporary = `${this.file}.${process.pid}.${randomUUID()}.tmp`
    const payload = `${JSON.stringify({ version: STATE_VERSION, readings: this.readings, daily: this.daily }, null, 2)}\n`
    try {
      fs.writeFileSync(temporary, payload, { encoding: 'utf8', mode: 0o600 })
      fs.renameSync(temporary, this.file)
    } catch (error) {
      try { fs.unlinkSync(temporary) } catch { /* best effort cleanup */ }
      throw error
    }
  }

  /** Retain a bounded recent history while never dropping the current day. */
  prune() {
    const cutoff = new Date(this.now()).getTime() - this.retentionDays * 24 * 60 * 60 * 1000
    const today = this.todayKey()
    this.readings = this.readings.filter((reading) => {
      if (reading.date === today) return true
      const created = Date.parse(reading.createdAt)
      return Number.isFinite(created) && created >= cutoff
    })
  }
}

function asDate(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) throw new RangeError('无效的时间')
  return date
}

/** Local wall-clock date and hour for the configured IANA time zone. */
function localClock(now, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const pick = type => parts.find(part => part.type === type)?.value
  return {
    date: dateKeyInTimeZone(now, timeZone),
    hour: Number(pick('hour')),
    minute: Number(pick('minute')),
  }
}

/** Keep only a well-formed record of the day's daily-fortune progress. */
function normalizeDailyRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  if (typeof value.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)) return null
  if (typeof value.untiedAt !== 'string' && value.untiedAt !== null && value.untiedAt !== undefined) return null
  const untiedAt = typeof value.untiedAt === 'string' ? value.untiedAt : null
  if (value.stage === 'untied') {
    return { date: value.date, stage: 'untied', untiedAt, drawnAt: null, signId: null }
  }
  if (value.stage === 'done') {
    if (!Number.isInteger(value.signId) || value.signId < 1 || value.signId > 64) return null
    if (typeof value.drawnAt !== 'string') return null
    return {
      date: value.date,
      stage: 'done',
      untiedAt,
      drawnAt: value.drawnAt,
      signId: value.signId,
    }
  }
  return null
}

/** Structural validation; semantic fields are normalized by their writers. */
function isValidState(value) {
  if (value === null || typeof value !== 'object' || value.version !== STATE_VERSION || !Array.isArray(value.readings)) return false
  return value.readings.every(reading => (
    reading !== null
    && typeof reading === 'object'
    && typeof reading.id === 'string'
    && typeof reading.date === 'string'
    && typeof reading.createdAt === 'string'
    && typeof reading.question === 'string'
    && typeof reading.status === 'string'
    && reading.cast !== null
    && typeof reading.cast === 'object'
  ))
}
