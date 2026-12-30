import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readdirSync, existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LiuyaoStore } from '../lib/store.js'

function fixture(t, overrides = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'liuyao-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'readings.json')
  const clock = { now: new Date('2026-12-28T09:00:00.000Z') }
  let nextId = 0
  const store = new LiuyaoStore({
    file,
    timeZone: 'Asia/Shanghai',
    dailyLimit: 3,
    now: () => new Date(clock.now),
    cast: () => ({ lines: [], original: { name: '乾为天' }, changed: null, movingLines: [] }),
    idFactory: () => `ly_test_${++nextId}`,
    logger: { warn() {}, error() {} },
    ...overrides,
  })
  return { dir, file, clock, store }
}

const model = { provider: 'htc', model: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', reasoningEffort: 'max', team: true }

test('同一时间只允许一卦进行中，进行时占用一次额度', (t) => {
  const { store } = fixture(t)
  const first = store.begin({ question: '第一问', model })
  assert.equal(first.created, true)
  assert.equal(first.reading.status, 'queued')
  assert.equal(store.usage(), 1)
  assert.throws(() => store.begin({ question: '第二问', model }), error => error.code === 'busy')
  store.markRunning(first.reading.id, 'session-1')
  assert.equal(store.snapshot().active.sessionId, 'session-1')
  assert.throws(() => store.begin({ question: '第二问', model }), error => error.code === 'busy')
})

test('每日上限三卦，第四卦被拒绝，次日恢复', (t) => {
  const { store, clock } = fixture(t)
  for (let index = 0; index < 3; index += 1) {
    clock.now = new Date(clock.now.getTime() + 60_000)
    const { reading } = store.begin({ question: `第 ${index + 1} 问`, model })
    store.markRunning(reading.id, `session-${index + 1}`)
    store.markCompleted(reading.id, { answer: '【断语】吉。', sections: [{ label: '断语', content: '吉。' }], verdict: '吉。', signature: null })
  }
  const state = store.snapshot()
  assert.equal(state.used, 3)
  assert.equal(state.remaining, 0)
  assert.equal(state.today.length, 3)
  assert.equal(state.today[0].question, '第 3 问')
  assert.throws(() => store.begin({ question: '第四问', model }), error => error.code === 'quota_exhausted' && error.message.includes('3 卦已满'))
  clock.now = new Date('2026-12-28T16:01:00.000Z')
  const next = store.begin({ question: '次日第一问', model })
  assert.equal(next.reading.date, '2026-12-29')
  assert.equal(store.usage(), 1)
})

test('北京时间零点切换日界，而非 UTC 零点', (t) => {
  const { store, clock } = fixture(t)
  clock.now = new Date('2026-12-28T15:59:00.000Z')
  const late = store.begin({ question: '子时前', model })
  assert.equal(late.reading.date, '2026-12-28')
  store.markFailed(late.reading.id, '取消')
  clock.now = new Date('2026-12-28T16:01:00.000Z')
  const early = store.begin({ question: '子时后', model })
  assert.equal(early.reading.date, '2026-12-29')
  assert.equal(store.usage(), 1)
})

test('失败退款：失败卦不占额度、不阻塞下一卦、不出现在今日卦签', (t) => {
  const { store } = fixture(t)
  const { reading } = store.begin({ question: '一卦', model })
  store.markRunning(reading.id, 'session-x')
  store.markFailed(reading.id, '模型暂不可用')
  assert.equal(store.usage(), 0)
  assert.equal(store.active(), null)
  const state = store.snapshot()
  assert.equal(state.today.length, 0)
  assert.equal(state.remaining, 3)
  assert.equal(state.refunds.length, 1)
  assert.equal(state.refunds[0].id, reading.id)
  assert.equal(state.refunds[0].error, '模型暂不可用')
  const saved = store.findReading(reading.id)
  assert.equal(saved.status, 'failed')
  assert.equal(saved.error, '模型暂不可用')
  const retry = store.begin({ question: '重新一卦', model })
  assert.equal(store.usage(), 1)
  assert.notEqual(retry.reading.id, reading.id)
})

test('跨午夜推演的卦仍可见：进行中照常阻塞，完成后归入新一天卦签但不占新一天额度', (t) => {
  const { store, clock } = fixture(t)
  clock.now = new Date('2026-12-28T15:59:30.000Z') // 23:59:30 in Shanghai
  const { reading } = store.begin({ question: '子时前的最后一卦', model })
  store.markRunning(reading.id, 'session-midnight')
  let state = store.snapshot()
  assert.equal(state.active.id, reading.id)
  assert.equal(state.used, 1)
  assert.equal(state.today.length, 1)

  clock.now = new Date('2026-12-28T16:00:30.000Z') // 00:00:30 next day in Shanghai
  state = store.snapshot()
  assert.equal(state.active.id, reading.id, 'an in-flight reading blocks the new day until it settles')
  assert.equal(state.used, 0)
  assert.equal(state.remaining, 3)
  assert.equal(state.today.length, 0)
  assert.throws(() => store.begin({ question: '新一天的第一卦', model }), error => error.code === 'busy')

  store.markCompleted(reading.id, { answer: '【断语】先难后易。', sections: [], verdict: '先难后易。', signature: null })
  state = store.snapshot()
  assert.equal(state.active, null)
  assert.equal(state.used, 0, 'completion after midnight does not consume the new day quota')
  assert.equal(state.remaining, 3)
  assert.equal(state.today.length, 1)
  assert.equal(state.today[0].id, reading.id)
  assert.equal(state.today[0].status, 'completed')
  assert.equal(state.today[0].date, '2026-12-28')
  const next = store.begin({ question: '新一天的第一卦', model })
  assert.equal(next.reading.date, '2026-12-29')
  assert.equal(store.usage(), 1)
})

test('requestId 让重试幂等，不重复扣额度或重复起卦', (t) => {
  const { store } = fixture(t)
  const first = store.begin({ question: '同一问', model, requestId: 'ui-123' })
  const second = store.begin({ question: '同一问', model, requestId: 'ui-123' })
  assert.equal(first.created, true)
  assert.equal(second.created, false)
  assert.equal(second.reading.id, first.reading.id)
  assert.equal(store.usage(), 1)
  store.markCompleted(first.reading.id, { answer: '吉', verdict: '吉' })
  const third = store.begin({ question: '同一问', model, requestId: 'ui-123' })
  assert.equal(third.created, false)
  assert.equal(third.reading.status, 'completed')
})

test('状态原子落盘并在重启后保留额度', (t) => {
  const { store, file, dir } = fixture(t)
  for (let index = 0; index < 3; index += 1) {
    const { reading } = store.begin({ question: `持久化 ${index}`, model })
    store.markCompleted(reading.id, { answer: '【断语】平稳。', sections: [], verdict: '平稳。', signature: null })
  }
  const reopened = new LiuyaoStore({
    file,
    timeZone: 'Asia/Shanghai',
    dailyLimit: 3,
    now: () => new Date('2026-12-28T11:00:00.000Z'),
    logger: { warn() {}, error() {} },
  })
  assert.equal(reopened.usage(), 3)
  assert.equal(reopened.snapshot().remaining, 0)
  assert.throws(() => reopened.begin({ question: '第四问', model }), error => error.code === 'quota_exhausted')
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(raw.version, 1)
  assert.equal(raw.readings.length, 3)
  assert.equal(readdirSync(dir).filter(name => name.endsWith('.tmp')).length, 0)
})

test('重启恢复：遗留的 queued/running 会退款并记为失败', (t) => {
  const { store, file, clock } = fixture(t)
  const { reading } = store.begin({ question: '写到一半', model })
  store.markRunning(reading.id, 'session-abandoned')
  clock.now = new Date('2026-12-28T09:05:00.000Z')
  const reopened = new LiuyaoStore({
    file,
    timeZone: 'Asia/Shanghai',
    dailyLimit: 3,
    now: () => new Date(clock.now),
    logger: { warn() {}, error() {} },
  })
  assert.equal(reopened.usage(), 1)
  assert.equal(reopened.recoverStale(), 1)
  assert.equal(reopened.usage(), 0)
  assert.equal(reopened.snapshot().active, null)
  const stale = reopened.findReading(reading.id)
  assert.equal(stale.status, 'failed')
  assert.match(stale.error, /次数已返还/)
  assert.equal(reopened.recoverStale(), 0)
})

test('损坏的状态文件会先备份再重建，不无声丢弃', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'liuyao-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'readings.json')
  writeFileSync(file, '{ not json', 'utf8')
  const warnings = []
  const store = new LiuyaoStore({
    file,
    timeZone: 'Asia/Shanghai',
    dailyLimit: 3,
    now: () => new Date('2026-12-28T09:00:00.000Z'),
    logger: { warn: message => warnings.push(message), error() {} },
  })
  assert.equal(store.usage(), 0)
  assert.ok(warnings.length > 0)
  assert.ok(existsSync(file) === false)
  const backups = readdirSync(dir).filter(name => name.startsWith('readings.json.corrupt-'))
  assert.equal(backups.length, 1)
  assert.equal(readFileSync(path.join(dir, backups[0]), 'utf8'), '{ not json')
})

test('完成记录不可被迟到的失败覆盖', (t) => {
  const { store } = fixture(t)
  const { reading } = store.begin({ question: '已完成', model })
  store.markCompleted(reading.id, { answer: '吉', verdict: '吉', signature: '好', sections: [] })
  store.markFailed(reading.id, '迟到错误')
  assert.equal(store.findReading(reading.id).status, 'completed')
  assert.equal(store.usage(), 1)
})

test('新版状态迁移：旧失败没有卦录时保持为空，新进度可持久化并随退款返回', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'liuyao-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'readings.json')
  const now = '2026-12-28T11:00:00.000Z'
  writeFileSync(file, JSON.stringify({
    version: 1,
    readings: [{
      id: 'ly_legacy_failed',
      requestId: null,
      date: '2026-12-28',
      createdAt: now,
      status: 'failed',
      question: '旧版留下的失败',
      cast: { lines: [], original: { name: '乾为天' }, changed: null, movingLines: [] },
      model: { provider: 'htc', model: 'deepseek-v4.1-flash', reasoningEffort: 'max', team: true },
      sessionId: 'session-legacy-visible',
      completedAt: now,
      error: '旧版超时',
    }],
  }), 'utf8')
  const store = new LiuyaoStore({
    file,
    timeZone: 'Asia/Shanghai',
    dailyLimit: 3,
    now: () => new Date('2026-12-28T11:05:00.000Z'),
    logger: { warn() {}, error() {} },
  })
  const snapshot = store.snapshot()
  assert.equal(snapshot.refunds.length, 1)
  assert.deepEqual(snapshot.refunds[0].progress, [])
  assert.equal(snapshot.refunds[0].createdAt, now)
  assert.equal(snapshot.used, 0)
  assert.deepEqual(store.listSessionIds(), ['session-legacy-visible'])
  assert.deepEqual(store.listLegacySessions(), [{ id: 'ly_legacy_failed', sessionId: 'session-legacy-visible' }])

  const model = { provider: 'htc', model: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', reasoningEffort: 'max', team: true }
  const { reading } = store.begin({ question: '新卦', model })
  assert.deepEqual(reading.progress.map(entry => entry.code), ['prepare', 'cast'])
  store.markRunning(reading.id, 'session-hidden-test')
  assert.deepEqual(store.listSessionIds(), ['session-legacy-visible', 'session-hidden-test'])
  assert.equal(store.findReading(reading.id).sessionHidden, true)
  assert.deepEqual(store.listLegacySessions(), [{ id: 'ly_legacy_failed', sessionId: 'session-legacy-visible' }], 'hidden side sessions must never enter the legacy visible cleanup')
  store.markLegacyArchived(['ly_legacy_failed'])
  assert.deepEqual(store.listLegacySessions(), [], 'the archive migration is one-time; restoring an old session must stay respected')
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).readings.find(entry => entry.id === 'ly_legacy_failed').legacyArchived, true)
  store.addProgress(reading.id, 'prompt')
  store.addProgress(reading.id, 'team.member', { n: 1 })
  store.addProgress(reading.id, 'fail.timeout')
  store.markFailed(reading.id, '超时')
  const persisted = JSON.parse(readFileSync(file, 'utf8'))
  const failed = persisted.readings.find(entry => entry.id === reading.id)
  assert.deepEqual(failed.progress.map(entry => entry.code), ['prepare', 'cast', 'prompt', 'team.member', 'fail.timeout'])
  assert.deepEqual(failed.progress.find(entry => entry.code === 'team.member').data, { n: 1 })
  const after = store.snapshot()
  const refund = after.refunds.find(entry => entry.id === reading.id)
  assert.deepEqual(refund.progress.map(entry => entry.code), ['prepare', 'cast', 'prompt', 'team.member', 'fail.timeout'])
  assert.ok(refund.progress.every(entry => typeof entry.at === 'string'))
})

test('每日求签：上午解绳一次、抽签幂等、落盘跨重启且不占三卦额度', (t) => {
  const { store, clock, file } = fixture(t, { pickDailySignId: () => 17 })
  clock.now = new Date('2026-12-28T01:00:00.000Z')
  assert.equal(store.dailyState().stage, 'sealed')
  assert.equal(store.dailyState().date, '2026-12-28')
  assert.throws(() => store.drawDaily(), error => error.code === 'not_untied')

  const first = store.untieDaily()
  assert.equal(first.changed, true)
  assert.equal(first.state.stage, 'untied')
  assert.equal(first.state.signId, null)
  const second = store.untieDaily()
  assert.equal(second.changed, false)
  assert.equal(second.state.untiedAt, first.state.untiedAt)

  const drawn = store.drawDaily()
  assert.equal(drawn.changed, true)
  assert.equal(drawn.state.stage, 'done')
  assert.equal(drawn.state.signId, 17)
  assert.match(drawn.state.drawnAt, /^2026-12-28T01:00:00\.000Z$/)
  const again = store.drawDaily()
  assert.equal(again.changed, false)
  assert.equal(again.state.signId, 17)
  assert.equal(again.state.drawnAt, drawn.state.drawnAt)
  assert.equal(again.state.untiedAt, first.state.untiedAt)
  assert.equal(store.usage(), 0, '快速求签不占三卦额度')
  assert.equal(store.snapshot().remaining, 3)
  assert.equal(store.snapshot().daily.stage, 'done')

  // 午时以后仍可重看，但不可重新抽。
  clock.now = new Date('2026-12-28T04:00:00.000Z')
  assert.equal(store.dailyState().stage, 'done')
  assert.equal(store.untieDaily().changed, false)
  assert.equal(store.drawDaily().state.signId, 17)

  const persisted = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(persisted.version, 1)
  assert.deepEqual(persisted.daily, {
    date: '2026-12-28',
    stage: 'done',
    untiedAt: '2026-12-28T01:00:00.000Z',
    drawnAt: '2026-12-28T01:00:00.000Z',
    signId: 17,
  })
  const reopened = new LiuyaoStore({
    file,
    timeZone: 'Asia/Shanghai',
    dailyLimit: 3,
    now: () => new Date('2026-12-28T05:00:00.000Z'),
    logger: { warn() {}, error() {} },
  })
  assert.equal(reopened.dailyState().stage, 'done')
  assert.equal(reopened.dailyState().signId, 17)

  // 次日零点重新系绳，必须重新解开才能抽。
  clock.now = new Date('2026-12-28T16:00:00.000Z')
  assert.equal(store.dailyState().stage, 'sealed')
  assert.equal(store.dailyState().date, '2026-12-29')
  assert.throws(() => store.drawDaily(), error => error.code === 'not_untied')
  assert.equal(store.untieDaily().state.stage, 'untied')
})

test('每日求签：未求而到午时即过期，解绳与抽签都被拒绝，次日恢复', (t) => {
  const { store, clock, file } = fixture(t, { pickDailySignId: () => 23 })
  clock.now = new Date('2026-12-28T03:59:59.000Z')
  assert.equal(store.dailyState().stage, 'sealed')
  assert.equal(store.untieDaily().state.stage, 'untied')
  clock.now = new Date('2026-12-28T04:00:00.000Z')
  assert.equal(store.dailyState().stage, 'expired')
  assert.throws(() => store.drawDaily(), error => error.code === 'too_late' && error.message.includes('吉时已过'))
  assert.throws(() => store.untieDaily(), error => error.code === 'too_late')
  assert.equal(store.snapshot().daily.stage, 'expired')
  assert.equal(store.snapshot().daily.signId, null)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).daily.stage, 'untied', '跨过午时但未抽签，磁盘仍只保留未完成状态，不能借此重开')

  clock.now = new Date('2026-12-28T16:00:00.000Z')
  assert.equal(store.dailyState().stage, 'sealed')
  assert.equal(store.dailyState().date, '2026-12-29')
  assert.equal(store.untieDaily().state.stage, 'untied')
  assert.equal(store.drawDaily().state.signId, 23)
})

test('每日求签：初始即过了午时直接为 expired，不能解绳', (t) => {
  const { store, clock, file } = fixture(t)
  clock.now = new Date('2026-12-28T04:00:00.000Z')
  assert.equal(store.dailyState().stage, 'expired')
  assert.throws(() => store.untieDaily(), error => error.code === 'too_late')
  assert.throws(() => store.drawDaily(), error => error.code === 'too_late')
  assert.equal(existsSync(file), false)
})

test('每日求签：旧状态无 daily 可读；损坏的 daily 被忽略而不丢卦录，签到 id 越界报错', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'liuyao-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'readings.json')
  writeFileSync(file, JSON.stringify({
    version: 1,
    daily: { date: '2026-12-28', stage: 'done', signId: 99, drawnAt: 'x' },
    readings: [{
      id: 'ly_keep', requestId: null, date: '2026-12-28', createdAt: '2026-12-28T01:00:00.000Z',
      status: 'completed', question: '保留', cast: { lines: [], original: { name: '乾为天' }, changed: null, movingLines: [] },
      model, completedAt: '2026-12-28T01:05:00.000Z', answer: '【断语】吉。', sections: [], progress: [],
    }],
  }), 'utf8')
  const store = new LiuyaoStore({
    file, timeZone: 'Asia/Shanghai', dailyLimit: 3,
    now: () => new Date('2026-12-28T01:10:00.000Z'),
    pickDailySignId: () => 64,
    logger: { warn() {}, error() {} },
  })
  assert.equal(store.findReading('ly_keep').question, '保留')
  assert.equal(store.dailyState().stage, 'sealed')
  store.untieDaily()
  assert.equal(store.drawDaily().state.signId, 64)

  const badPicker = new LiuyaoStore({
    file: path.join(dir, 'other.json'), timeZone: 'Asia/Shanghai', dailyLimit: 3,
    now: () => new Date('2026-12-28T02:00:00.000Z'),
    pickDailySignId: () => 65,
    logger: { warn() {}, error() {} },
  })
  badPicker.untieDaily()
  assert.throws(() => badPicker.drawDaily(), /between 1 and 64|1 to 64|1 and 64/i)
  assert.equal(badPicker.dailyState().stage, 'untied')
})
