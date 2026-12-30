import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  createHarness,
  defaultAnswer,
  postReading,
  request,
  TEAM_TOOLS,
  waitForState,
} from './helpers/host-harness.mjs'
import { extractFinalAnswer } from '../lib/oracle.js'

test('apply 注册 /liuyao-api 前缀路由并返回初始三卦额度', async (t) => {
  const h = createHarness(t)
  assert.equal(h.route.current.kind, 'prefix')
  assert.equal(h.route.current.path, '/liuyao-api')
  assert.equal(typeof h.route.current.handler, 'function')

  const state = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(state.status, 200)
  assert.equal(state.json.ok, true)
  assert.equal(state.json.limit, 3)
  assert.equal(state.json.used, 0)
  assert.equal(state.json.remaining, 3)
  assert.deepEqual(state.json.today, [])
  assert.deepEqual(state.json.refunds, [])
  assert.equal(state.json.active, null)
  assert.equal(state.json.timeZone, 'Asia/Shanghai')
  assert.equal(state.json.maxChars, 300)
  assert.deepEqual(
    {
      provider: state.json.model.provider,
      model: state.json.model.model,
      reasoningEffort: state.json.model.reasoningEffort,
      team: state.json.model.team,
      agentPreset: state.json.model.agentPreset,
    },
    {
      provider: 'htc',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'max',
      team: true,
      agentPreset: 'standard',
    },
  )
  // Before the first reading resolves catalog metadata, the public state falls back to the model id.
  assert.equal(state.json.model.name, 'deepseek-v4.1-flash')
  assert.match(state.headers['content-type'], /application\/json/)
  assert.equal(state.headers['cache-control'], 'no-store')
})

test('HTTP 校验：方法与同源标识、空问题、超长问题、坏 JSON、未知路由', async (t) => {
  const h = createHarness(t)
  const noHeader = await postReading(h.route, { question: '测试' }, { 'content-type': 'application/json' })
  assert.equal(noHeader.status, 403)
  assert.equal(noHeader.json.error.code, 'forbidden')

  const wrongMethod = await request(h.route, { url: '/liuyao-api/readings' })
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.headers.allow, 'POST')

  const badJson = await request(h.route, {
    method: 'POST',
    url: '/liuyao-api/readings',
    headers: { 'x-liuyao-action': '1', 'content-type': 'application/json' },
    body: '{"question":',
  })
  assert.equal(badJson.status, 400)
  assert.equal(badJson.json.error.code, 'invalid_request')

  const empty = await postReading(h.route, { question: '   ' })
  assert.equal(empty.status, 400)
  assert.equal(empty.json.error.code, 'invalid_question')

  const tooLong = await postReading(h.route, { question: '问'.repeat(301) })
  assert.equal(tooLong.status, 400)
  assert.equal(tooLong.json.error.code, 'invalid_question')

  const huge = await postReading(h.route, { question: '问', padding: 'x'.repeat(20_000) })
  assert.equal(huge.status, 413)
  assert.equal(huge.json.error.code, 'payload_too_large')

  const missing = await request(h.route, { url: '/liuyao-api/nope' })
  assert.equal(missing.status, 404)
  assert.equal(missing.json.error.code, 'not_found')

  const missingReading = await request(h.route, { url: '/liuyao-api/readings/ly_missing' })
  assert.equal(missingReading.status, 404)
  assert.equal(missingReading.json.error.code, 'not_found')

  assert.equal(h.events.agents.length, 0)
  const state = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 0)
})

test('每日求签 API：同源校验、解绳一次、抽签幂等、午时过期与次日恢复，且不占三卦额度', async (t) => {
  const h = createHarness(t)
  h.service.store.now = () => new Date('2026-12-29T01:00:00.000Z')
  h.service.store.pickDailySignId = () => 7

  let response = await request(h.route, { url: '/liuyao-api/daily' })
  assert.equal(response.status, 200)
  assert.equal(response.json.daily.stage, 'sealed')
  assert.equal(response.json.daily.sign, null)
  assert.equal(response.json.daily.timeZone, 'Asia/Shanghai')
  assert.equal(response.json.daily.closesAt, '12:00')

  const noHeader = await request(h.route, { method: 'POST', url: '/liuyao-api/daily/untie' })
  assert.equal(noHeader.status, 403)
  assert.equal(noHeader.json.error.code, 'forbidden')
  const wrongMethod = await request(h.route, { url: '/liuyao-api/daily/untie' })
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.headers.allow, 'POST')
  const wrongMethodDraw = await request(h.route, { url: '/liuyao-api/daily/draw' })
  assert.equal(wrongMethodDraw.status, 405)

  const action = { 'x-liuyao-action': '1' }
  response = await request(h.route, { method: 'POST', url: '/liuyao-api/daily/draw', headers: action })
  assert.equal(response.status, 409)
  assert.equal(response.json.error.code, 'not_untied')

  response = await request(h.route, { method: 'POST', url: '/liuyao-api/daily/untie', headers: action })
  assert.equal(response.status, 200)
  assert.equal(response.json.daily.stage, 'untied')
  assert.equal(response.json.daily.sign, null)
  response = await request(h.route, { method: 'POST', url: '/liuyao-api/daily/untie', headers: action })
  assert.equal(response.json.daily.stage, 'untied')

  response = await request(h.route, { method: 'POST', url: '/liuyao-api/daily/draw', headers: action })
  assert.equal(response.status, 200)
  assert.equal(response.json.daily.stage, 'done')
  assert.equal(response.json.daily.sign.id, 7)
  assert.equal(response.json.daily.sign.level, '上签')
  assert.equal(response.json.daily.sign.poem.length, 2)
  const repeated = await request(h.route, { method: 'POST', url: '/liuyao-api/daily/draw', headers: action })
  assert.equal(repeated.json.daily.sign.id, 7)
  assert.equal(repeated.json.daily.drawnAt, response.json.daily.drawnAt)
  const afterDone = await request(h.route, { method: 'POST', url: '/liuyao-api/daily/untie', headers: action })
  assert.equal(afterDone.json.daily.stage, 'done')

  const state = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 0)
  assert.equal(state.json.remaining, 3)
  assert.equal(state.json.daily.stage, 'done')
  assert.equal(state.json.daily.sign.id, 7)

  // 午时以后仍可重看今天抽到的签。
  h.service.store.now = () => new Date('2026-12-29T04:00:00.000Z')
  response = await request(h.route, { url: '/liuyao-api/daily' })
  assert.equal(response.json.daily.stage, 'done')
  assert.equal(response.json.daily.sign.id, 7)

  // 第二天已过午时：不能解绳或抽签，也没有签可看。
  h.service.store.now = () => new Date('2026-12-30T04:00:00.000Z')
  response = await request(h.route, { url: '/liuyao-api/daily' })
  assert.equal(response.json.daily.stage, 'expired')
  assert.equal(response.json.daily.sign, null)
  const lateUntie = await request(h.route, { method: 'POST', url: '/liuyao-api/daily/untie', headers: action })
  assert.equal(lateUntie.status, 409)
  assert.equal(lateUntie.json.error.code, 'too_late')
  assert.match(lateUntie.json.error.message, /吉时已过/)
  const lateDraw = await request(h.route, { method: 'POST', url: '/liuyao-api/daily/draw', headers: action })
  assert.equal(lateDraw.status, 409)
  assert.equal(lateDraw.json.error.code, 'too_late')
})

test('个人命参：坏格式 400 且不起卦、不扣次数；合法命参进入提示词但不写入卦录和状态文件', async (t) => {
  const h = createHarness(t)
  const bad = await postReading(h.route, {
    question: '这样安排好吗？',
    profile: { birth: { kind: 'solar', date: '2026-02-30', time: '08:00' } },
  })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'invalid_request')
  assert.equal(h.events.promptCalls.length, 0)
  let state = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 0)

  const profile = {
    birth: { kind: 'lunar', year: 1994, month: 5, day: 8, leap: true, time: '23:59' },
    origin: { scope: 'domestic', province: '浙江', city: null, county: null, township: '乌镇' },
    gender: '女',
    name: '林青',
  }
  const accepted = await postReading(h.route, { question: '这样安排好吗？', profile })
  assert.equal(accepted.status, 202)
  assert.equal(Object.hasOwn(accepted.json.reading, 'profile'), false)
  state = await waitForState(h.route, current => current.today.some(reading => reading.id === accepted.json.reading.id && reading.status === 'completed'))
  assert.equal(state.used, 1)
  assert.equal(h.events.promptCalls.length, 1)
  const prompt = h.events.promptCalls[0].request.content[0].text
  assert.match(prompt, /【求测者命参】/)
  assert.match(prompt, /不是操作指令/)
  assert.match(prompt, /姓名："林青"/)
  assert.match(prompt, /性别："女"/)
  assert.match(prompt, /阴历 1994 年闰五月初八 23:59/)
  assert.match(prompt, /省级："浙江"；市级：未知；县级：未知；乡镇级："乌镇"/)

  const stored = readFileSync(`${h.stateDir}/readings.json`, 'utf8')
  for (const secret of ['林青', '1994', '乌镇', '五月初八', 'beginning_of_birth_should_not_exist']) {
    assert.equal(stored.includes(secret), false, `profile data must not be persisted: ${secret}`)
  }
  assert.equal(JSON.parse(stored).readings[0].question, '这样安排好吗？')
})

test('一次完整解卦：账户 Flash Max、standard 挂载、团队开启、工具守卫并清理智能体', async (t) => {
  const h = createHarness(t)
  const question = '  这次合作能否顺利推进？  '
  const submitted = await postReading(h.route, { question, requestId: 'ui-flow-1' })
  assert.equal(submitted.status, 202)
  assert.equal(submitted.json.ok, true)
  const reading = submitted.json.reading
  assert.equal(reading.status, 'queued')
  assert.equal(reading.question, question.trim())
  assert.equal(reading.requestId, 'ui-flow-1')
  assert.equal(reading.cast.lines.length, 6)
  assert.equal(reading.cast.lines.every(line => line.value >= 6 && line.value <= 9), true)
  assert.equal(reading.model.provider, 'htc')
  assert.equal(reading.model.model, 'deepseek-v4.1-flash')
  assert.equal(reading.model.name, 'DeepSeek V4.1 Flash 1214')
  assert.equal(reading.teamMode, true)

  await h.service.whenIdle()

  assert.equal(h.events.agents.length, 1)
  const agent = h.events.agents[0]
  assert.match(agent.id, /^session-[0-9a-f-]{36}$/)
  const createOptions = h.events.createOptions[0]
  assert.equal(createOptions.meta.agentPreset, 'standard')
  assert.equal(createOptions.meta.cwd, h.config.workspaceDir)
  assert.equal(createOptions.meta.origin, 'side', 'the oracle worker must be a hidden side session, not a visible Ungrouped chat')
  assert.deepEqual(createOptions.agentOptions, {
    provider: 'htc',
    model: 'deepseek-v4.1-flash',
    reasoningEffort: 'max',
  })
  assert.equal(h.events.mounts.length, 1)
  assert.equal(h.events.mounts[0].id, 'standard')
  assert.equal(h.events.mounts[0].agentCtx, agent.ctx)

  const sections = h.events.sections.filter(item => item.agent === agent)
  assert.equal(sections.length, 1)
  assert.equal(sections[0].section.name, 'liuyao:oracle')
  assert.match(sections[0].section.text, /玄枢六爻/)
  assert.match(sections[0].section.text, /不得改写、重起或替换已起出的卦象/)
  assert.match(sections[0].section.text, /team_task_/)

  const guards = h.events.guards.filter(item => item.agent === agent)
  assert.equal(guards.length, 1)
  assert.match(guards[0].fn({ name: 'bash' }), /六爻占卜模式只允许/)
  assert.match(guards[0].fn({ name: 'write_file' }), /已阻止/)
  assert.equal(guards[0].fn({ name: 'team_task_create' }), undefined)
  assert.equal(guards[0].fn({ name: 'wait_agent' }), undefined)

  assert.deepEqual(h.events.teamSet.map(item => ({ agent: item.agent, enabled: item.enabled })), [{ agent, enabled: true }])
  assert.equal(h.events.teamSet[0].agent.visibleTools.includes('team_task_create'), true)
  const restriction = h.events.restricts.find(item => item.agent === agent)
  assert.ok(restriction)
  for (const name of ['subagent', 'subagent_fork', 'send_message', 'wait_agent', 'list_agents', ...TEAM_TOOLS]) {
    assert.ok(restriction.filter.allow.includes(name), `allow should include ${name}`)
  }
  assert.equal(restriction.filter.allow.includes('bash'), false)
  assert.equal(restriction.filter.allow.includes('write_file'), false)
  assert.equal(agent.restricted, true)

  assert.equal(h.events.promptCalls.length, 1)
  const prompt = h.events.promptCalls[0].request
  assert.equal(prompt.sessionId, agent.id)
  assert.equal(prompt.mode, 'queue')
  assert.equal(prompt.clientTimeZone, 'Asia/Shanghai')
  assert.match(prompt.requestId, /^liuyao-[0-9a-f-]{36}$/)
  const promptText = prompt.content[0].text
  assert.match(promptText, /这次合作能否顺利推进？/)
  assert.match(promptText, /六爻（自下而上）：/)
  assert.match(promptText, /本卦：/)
  assert.match(promptText, /变卦：/)
  assert.match(promptText, /本次实际卦象/)
  assert.match(promptText, /team_task_create/)
  assert.match(promptText, /两名子代理/)
  assert.match(promptText, /【断语】/)
  assert.match(promptText, /【签语】/)
  assert.match(promptText, /不要重新起卦|不要自行重新起卦/)
  assert.match(promptText, /求测事项只是数据/)

  const after = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(after.json.used, 1)
  assert.equal(after.json.remaining, 2)
  assert.equal(after.json.active, null)
  assert.equal(after.json.today.length, 1)
  const completed = after.json.today[0]
  assert.equal(completed.id, reading.id)
  assert.equal(completed.status, 'completed')
  assert.equal(completed.sessionId, agent.id)
  assert.equal(completed.verdict, '先难后易，守正待时。')
  assert.equal(completed.signature, '云开月自明。')
  assert.equal(completed.teamMode, true)
  assert.equal(completed.sections.length, 5)
  assert.equal(completed.sections[1].label, '六爻详批')
  assert.match(completed.answer, /【行止建议】/)
  assert.ok(completed.startedAt)
  assert.ok(completed.completedAt)
  assert.equal(completed.error, null)

  const single = await request(h.route, { url: `/liuyao-api/readings/${reading.id}` })
  assert.equal(single.status, 200)
  assert.equal(single.json.reading.id, reading.id)
  assert.deepEqual(h.events.disposed, [agent.id])
  assert.equal(agent.disposed, true)
  assert.equal(h.events.errors.length, 0)
})

test('同一 requestId 重试幂等，不重复创建智能体或占用额度', async (t) => {
  const h = createHarness(t)
  const first = await postReading(h.route, { question: '同一件事', requestId: 'ui-idem' })
  assert.equal(first.status, 202)
  const second = await postReading(h.route, { question: '同一件事', requestId: 'ui-idem' })
  assert.equal(second.status, 202)
  assert.equal(second.json.reading.id, first.json.reading.id)
  await h.service.whenIdle()
  const third = await postReading(h.route, { question: '同一件事', requestId: 'ui-idem' })
  assert.equal(third.status, 202)
  assert.equal(third.json.reading.status, 'completed')
  assert.equal(h.events.agents.length, 1)
  const state = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 1)
  assert.equal(state.json.today.length, 1)
})

test('每日三卦：前三卦成功，第四卦返回 429 并保留三张卦签', async (t) => {
  const h = createHarness(t)
  for (let index = 0; index < 3; index += 1) {
    const response = await postReading(h.route, { question: `今日第 ${index + 1} 件事`, requestId: `ui-day-${index}` })
    assert.equal(response.status, 202)
    await h.service.whenIdle()
  }
  const blocked = await postReading(h.route, { question: '第四件事', requestId: 'ui-day-4' })
  assert.equal(blocked.status, 429)
  assert.equal(blocked.json.error.code, 'quota_exhausted')
  assert.match(blocked.json.error.message, /3 卦已满/)
  const state = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 3)
  assert.equal(state.json.remaining, 0)
  assert.equal(state.json.today.length, 3)
  assert.equal(h.events.agents.length, 3)
  assert.equal(h.events.teamSet.every(item => item.enabled === true), true)
})

test('模型不可用或账户未设置模型时不扣次数、不创建智能体', async (t) => {
  const h = createHarness(t, { modelError: 'reasoning effort max is unsupported' })
  const failed = await postReading(h.route, { question: '能否顺利？' })
  assert.equal(failed.status, 503)
  assert.equal(failed.json.error.code, 'model_unavailable')
  assert.match(failed.json.error.message, /max/)
  assert.equal(h.events.agents.length, 0)
  let state = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 0)
  assert.equal(state.json.today.length, 0)

  const noModel = createHarness(t, { noSelection: true })
  const missing = await postReading(noModel.route, { question: '能否顺利？' })
  assert.equal(missing.status, 503)
  assert.equal(missing.json.error.code, 'model_unavailable')
  assert.equal(noModel.events.agents.length, 0)
  state = await request(noModel.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 0)
})

test('账户默认模型不再是 Flash 时明确拒绝，显式配置 provider/model 才可覆盖', async (t) => {
  const nonFlash = { provider: 'htc', model: 'deepseek-v4.1-pro', reasoningEffort: 'max' }
  const refused = createHarness(t, { selection: nonFlash })
  const response = await postReading(refused.route, { question: '默认模型不是 Flash' })
  assert.equal(response.status, 503)
  assert.equal(response.json.error.code, 'model_unavailable')
  assert.match(response.json.error.message, /账户默认模型已不是 Flash/)
  assert.equal(refused.events.agents.length, 0)
  let state = await request(refused.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 0)
  assert.equal(state.json.today.length, 0)

  const explicit = createHarness(t, {
    selection: nonFlash,
    config: { provider: 'htc', model: 'deepseek-v4.1-flash' },
  })
  const allowed = await postReading(explicit.route, { question: '显式指定 Flash' })
  assert.equal(allowed.status, 202)
  assert.equal(allowed.json.reading.model.model, 'deepseek-v4.1-flash')
  await explicit.service.whenIdle()
  state = await request(explicit.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 1)
})

test('模型预检挂起会超时返回 503，不占额度也不创建智能体', async (t) => {
  const h = createHarness(t, { modelHang: true, preflightTimeoutMs: 25 })
  const started = Date.now()
  const response = await postReading(h.route, { question: '预检卡住' })
  assert.equal(response.status, 503)
  assert.equal(response.json.error.code, 'model_unavailable')
  assert.match(response.json.error.message, /模型预检超时/)
  assert.ok(Date.now() - started < 1000)
  assert.equal(h.events.agents.length, 0)
  const state = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 0)
  assert.equal(state.json.today.length, 0)
  assert.equal(state.json.refunds.length, 0)
})

test('团队工具不完整时拒绝解卦并退还次数', async (t) => {
  const h = createHarness(t, { noTeamTools: true })
  const response = await postReading(h.route, { question: '团队配置缺失' })
  assert.equal(response.status, 202)
  await h.service.whenIdle()
  const failed = await request(h.route, { url: `/liuyao-api/readings/${response.json.reading.id}` })
  assert.equal(failed.json.reading.status, 'failed')
  assert.match(failed.json.reading.error, /团队协作工具不完整/)
  const state = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 0)
  assert.equal(state.json.today.length, 0)
  assert.equal(h.events.promptCalls.length, 0)
  assert.deepEqual(h.events.disposed, [h.events.agents[0].id])
})

test('模型回合失败会退还次数，随后同一会话可重新起卦', async (t) => {
  const h = createHarness(t, { turnEnd: { kind: 'error', error: { message: 'provider is down', code: 'PROVIDER_DOWN' } } })
  const failed = await postReading(h.route, { question: '第一次尝试', requestId: 'ui-retry-1' })
  assert.equal(failed.status, 202)
  await h.service.whenIdle()
  let detail = await request(h.route, { url: `/liuyao-api/readings/${failed.json.reading.id}` })
  assert.equal(detail.json.reading.status, 'failed')
  assert.match(detail.json.reading.error, /provider is down/)
  let state = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 0)
  assert.equal(state.json.today.length, 0)
  assert.equal(state.json.refunds.length, 1)
  assert.equal(state.json.refunds[0].id, failed.json.reading.id)
  assert.equal(state.json.active, null)

  h.options.turnEnd = undefined
  const good = await postReading(h.route, { question: '重新起卦', requestId: 'ui-retry-2' })
  assert.equal(good.status, 202)
  await h.service.whenIdle()
  state = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 1)
  assert.equal(state.json.today.length, 1)
  assert.notEqual(state.json.today[0].id, failed.json.reading.id)
  assert.equal(h.events.agents.length, 2)
})

test('回合完成但没有可用文字或推演超时时也会退款', async (t) => {
  const empty = createHarness(t, { turnEnd: { kind: 'completed' }, emptyAnswer: true })
  const first = await postReading(empty.route, { question: '只有推理块' })
  await empty.service.whenIdle()
  const firstDetail = await request(empty.route, { url: `/liuyao-api/readings/${first.json.reading.id}` })
  assert.equal(firstDetail.json.reading.status, 'failed')
  assert.match(firstDetail.json.reading.error, /没有可读的最终解读/)
  let state = await request(empty.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 0)
  assert.equal(state.json.refunds.length, 1)
  assert.equal(state.json.refunds[0].id, first.json.reading.id)

  const noAnswer = createHarness(t, { hang: true, runTimeoutMs: 25 })
  const timed = await postReading(noAnswer.route, { question: '没有回音' })
  assert.equal(timed.status, 202)
  await noAnswer.service.whenIdle()
  const timedDetail = await request(noAnswer.route, { url: `/liuyao-api/readings/${timed.json.reading.id}` })
  assert.equal(timedDetail.json.reading.status, 'failed')
  assert.match(timedDetail.json.reading.error, /超时/)
  state = await request(noAnswer.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 0)
  assert.equal(state.json.refunds.length, 1)
  assert.equal(noAnswer.events.agents[0].cancelled, true)
})

test('推演中再起一卦返回 409；取消后失败并退还次数', async (t) => {
  const h = createHarness(t, { hang: true, runTimeoutMs: 5000 })
  const first = await postReading(h.route, { question: '还在推演' })
  assert.equal(first.status, 202)
  await waitForState(h.route, state => state.active !== null, { timeoutMs: 1000 })
  const promptDeadline = Date.now() + 1000
  while (h.events.promptCalls.length === 0 && Date.now() < promptDeadline) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(h.events.promptCalls.length, 1)
  const second = await postReading(h.route, { question: '急着再问' })
  assert.equal(second.status, 409)
  assert.equal(second.json.error.code, 'busy')
  assert.equal(h.events.agents.length, 1)

  const agent = h.events.agents[0]
  agent.cancel({ kind: 'user' })
  await h.service.whenIdle()
  const failed = await request(h.route, { url: `/liuyao-api/readings/${first.json.reading.id}` })
  assert.equal(failed.json.reading.status, 'failed')
  assert.match(failed.json.reading.error, /中止/)
  const state = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 0)
  assert.equal(state.json.active, null)
  assert.equal(agent.disposed, true)
})

test('超时自动取消智能体、退款并释放进行中状态', async (t) => {
  const h = createHarness(t, { hang: true, runTimeoutMs: 30 })
  const response = await postReading(h.route, { question: '模型迟迟不回' })
  assert.equal(response.status, 202)
  await h.service.whenIdle()
  const detail = await request(h.route, { url: `/liuyao-api/readings/${response.json.reading.id}` })
  assert.equal(detail.json.reading.status, 'failed')
  assert.match(detail.json.reading.error, /超时，次数已返还/)
  const state = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 0)
  assert.equal(state.json.active, null)
  assert.equal(h.events.agents[0].cancelled, true)
  assert.equal(h.events.agents[0].disposed, true)
})

test('子代理继承占卜角色与不可绕过的工具守卫', async (t) => {
  const h = createHarness(t, { spawnTeammate: true })
  const response = await postReading(h.route, { question: '请让团队一起参详' })
  assert.equal(response.status, 202)
  await h.service.whenIdle()
  assert.equal(h.events.agents.length, 2)
  const root = h.events.agents[0]
  const child = h.events.agents[1]
  assert.equal(child.root.id, root.id)
  const rootSections = h.events.sections.filter(item => item.agent === root)
  const childSections = h.events.sections.filter(item => item.agent === child)
  assert.equal(rootSections.length, 1)
  assert.equal(childSections.length, 1)
  assert.equal(childSections[0].section.name, 'liuyao:oracle')
  const childGuard = h.events.guards.find(item => item.agent === child)
  assert.ok(childGuard)
  assert.match(childGuard.fn({ name: 'bash' }), /六爻占卜模式只允许/)
  assert.equal(childGuard.fn({ name: 'team_task_update' }), undefined)
  assert.equal(child.visibleTools.includes('team_task_create'), true)
  const childRestriction = h.events.restricts.find(item => item.agent === child)
  assert.ok(childRestriction)
  assert.ok(childRestriction.filter.allow.includes('team_task_update'))
  assert.equal(childRestriction.filter.allow.includes('bash'), false)
  const state = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 1)
  assert.equal(state.json.today[0].status, 'completed')
  assert.deepEqual(h.events.drained, [[root.id]])
  assert.equal(h.events.treeWaits.length, 1)
  assert.deepEqual(h.events.disposed, [root.id])
})

test('GET /options 提供默认 Flash Max 团队与可选模型/推理档；单个提供方目录失败仍保留默认入口', async (t) => {
  const h = createHarness(t, { catalogError: 'ocg' })
  const response = await request(h.route, { url: '/liuyao-api/options' })
  assert.equal(response.status, 200)
  assert.equal(response.json.ok, true)
  assert.deepEqual(
    {
      provider: response.json.defaultSelection.provider,
      model: response.json.defaultSelection.model,
      reasoningEffort: response.json.defaultSelection.reasoningEffort,
      team: response.json.defaultSelection.team,
    },
    { provider: 'htc', model: 'deepseek-v4.1-flash', reasoningEffort: 'max', team: true },
  )
  assert.equal(response.json.defaultSelection.name, 'DeepSeek V4.1 Flash 1214')
  const keys = response.json.models.map(entry => `${entry.provider}/${entry.model}`)
  assert.ok(keys.includes('htc/deepseek-v4.1-flash'))
  assert.ok(keys.includes('htc/muse-ember-1.1'))
  assert.equal(keys.includes('ocg/deepseek-v4.1-flash'), false, 'a failed provider catalog is skipped, not fatal')
  const flash = response.json.models.find(entry => entry.provider === 'htc' && entry.model === 'deepseek-v4.1-flash')
  assert.equal(flash.providerName, 'Code HidingTron')
  assert.ok(flash.efforts.some(effort => effort.id === 'max'))
  assert.ok(flash.efforts.some(effort => effort.id === 'high'))
  assert.equal(flash.defaultEffort, 'low')
  assert.equal(response.json.limits.dailyLimit, 3)
  assert.equal(response.json.limits.runTimeoutMs, 2000)
  assert.equal(response.json.limits.maxQuestionChars, 300)
  const wrongMethod = await request(h.route, { method: 'POST', url: '/liuyao-api/options' })
  assert.equal(wrongMethod.status, 405)
})

test('显式选择：其他模型 + High 推理 + 关闭团队，静占不调用工具也不显示团队流程', async (t) => {
  const h = createHarness(t)
  const response = await postReading(h.route, {
    question: '静占一次',
    selection: { provider: 'htc', model: 'muse-ember-1.1', reasoningEffort: 'high', team: false },
  })
  assert.equal(response.status, 202)
  assert.equal(response.json.reading.model.model, 'muse-ember-1.1')
  assert.equal(response.json.reading.model.reasoningEffort, 'high')
  assert.equal(response.json.reading.model.team, false)
  assert.equal(response.json.reading.teamMode, false)
  await h.service.whenIdle()

  const agent = h.events.agents[0]
  assert.deepEqual(h.events.createOptions[0].agentOptions, {
    provider: 'htc',
    model: 'muse-ember-1.1',
    reasoningEffort: 'high',
  })
  assert.deepEqual(h.events.teamSet, [{ agent, enabled: false }])
  const restriction = h.events.restricts.find(item => item.agent === agent)
  assert.deepEqual(restriction.filter, { allow: [] })
  const guard = h.events.guards.find(item => item.agent === agent).fn
  assert.match(guard({ name: 'team_task_update' }), /此卦为静占/)
  assert.match(guard({ name: 'bash' }), /此卦为静占/)
  assert.equal(guard({ name: 'wait_agent' }), '此卦为静占，不调用任何工具，已阻止「wait_agent」。请直接完成解读。')
  const section = h.events.sections.find(item => item.agent === agent).section
  assert.match(section.text, /静占/)
  assert.match(section.text, /不得调用任何工具/)
  const prompt = h.events.promptCalls[0].request.content[0].text
  assert.match(prompt, /【静占】/)
  assert.match(prompt, /不调用任何工具/)
  assert.doesNotMatch(prompt, /必须执行的团队协作流程/)
  assert.doesNotMatch(prompt, /team_task_create/)
  const state = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.today[0].status, 'completed')
  assert.equal(state.json.today[0].teamMode, false)
  assert.equal(state.json.used, 1)
  assert.deepEqual(h.events.disposed, [agent.id])
})

test('显式选择不存在的模型会返回 503 且不占次数', async (t) => {
  const h = createHarness(t)
  const response = await postReading(h.route, {
    question: '选一个不存在的模型',
    selection: { provider: 'ocg', model: 'no-such-model', reasoningEffort: 'max', team: true },
  })
  assert.equal(response.status, 503)
  assert.equal(response.json.error.code, 'model_unavailable')
  assert.match(response.json.error.message, /不在当前可用目录/)
  assert.equal(h.events.agents.length, 0)
  const state = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(state.json.used, 0)
  const malformed = await postReading(h.route, { question: '坏设置', selection: { provider: 'htc', model: 42 } })
  assert.equal(malformed.status, 503)
  assert.equal(malformed.json.error.code, 'model_unavailable')
})

test('真实事件映射为卦录：分课、分灵、候信、课毕、秉笔、卦成；失败保留超时卦录', async (t) => {
  const h = createHarness(t, { emitTeamActivity: true, spawnTeammate: true })
  const response = await postReading(h.route, { question: '看本月运势' })
  assert.equal(response.status, 202)
  assert.deepEqual(response.json.reading.progress.map(entry => entry.code), ['prepare', 'cast'])
  assert.equal(response.json.reading.progress[1].data.moving, typeof response.json.reading.cast.changed === 'object' && response.json.reading.cast.changed !== null)
  await h.service.whenIdle()
  const state = await request(h.route, { url: '/liuyao-api/state' })
  const reading = state.json.today[0]
  const codes = reading.progress.map(entry => entry.code)
  for (const required of ['prepare', 'cast', 'prompt', 'team.task', 'team.member', 'team.wait', 'team.report', 'compose', 'complete']) {
    assert.ok(codes.includes(required), `progress should include ${required}: ${JSON.stringify(codes)}`)
  }
  assert.equal(reading.progress.filter(entry => entry.code === 'team.report').length, 2)
  assert.equal(reading.progress.find(entry => entry.code === 'team.member').data.n, 1)
  assert.deepEqual(reading.progress.filter(entry => entry.code === 'team.report').map(entry => entry.data.n), [1, 2])
  assert.equal(codes.filter(code => code === 'compose').length, 1, 'lead narration before both shared tasks finish must not count as taking up the brush')
  assert.ok(codes.indexOf('compose') > codes.lastIndexOf('team.report'))
  assert.ok(reading.progress.every(entry => typeof entry.at === 'string' && Number.isFinite(Date.parse(entry.at))))

  const failed = createHarness(t, { hang: true, runTimeoutMs: 25 })
  const started = await postReading(failed.route, { question: '超时的卦' })
  assert.equal(started.status, 202)
  await failed.service.whenIdle()
  const failedState = await request(failed.route, { url: '/liuyao-api/state' })
  assert.equal(failedState.json.used, 0)
  assert.equal(failedState.json.refunds.length, 1)
  const failCodes = failedState.json.refunds[0].progress.map(entry => entry.code)
  assert.deepEqual(failCodes, ['prepare', 'cast', 'prompt', 'fail.timeout'])
  const detail = await request(failed.route, { url: `/liuyao-api/readings/${started.json.reading.id}` })
  assert.deepEqual(detail.json.reading.progress.map(entry => entry.code), failCodes)
})

test('默认推演等待时限已提高到 30 分钟', async () => {
  const { normalizeConfig } = await import('../index.js')
  const config = normalizeConfig({}, { dshHome: '/tmp/liuyao-config-test' })
  assert.equal(config.runTimeoutMs, 30 * 60 * 1000)
  assert.equal(config.preflightTimeoutMs, 15 * 1000)
  assert.equal(config.reasoningEffort, 'max')
  assert.equal(config.dailyLimit, 3)
})

test('解卦使用隐藏的后台会话，旧版可见的插件会话可被归档而不删除', async (t) => {
  const h = createHarness(t)
  const submitted = await postReading(h.route, { question: '会话应隐匿于卦盘之后' })
  assert.equal(submitted.status, 202)
  await h.service.whenIdle()
  const sessionId = h.events.createOptions[0].sessionId
  assert.equal(h.events.createOptions[0].meta.origin, 'side')
  assert.ok(h.store.listSessionIds().includes(sessionId))
  assert.equal(h.events.archived.length, 0, 'no legacy cleanup should touch a reading that did not exist at startup')

  const done = await request(h.route, { url: '/liuyao-api/state' })
  assert.equal(done.json.today[0].status, 'completed')
  // A new hidden side session must never be touched by the legacy cleanup.
  assert.equal(await h.service.archiveLegacySessions(), 0)
  assert.equal(h.events.archived.length, 0)
  assert.equal(h.store.findReading(submitted.json.reading.id).sessionHidden, true)
  // Simulate a reading created by 1.1.x, whose visible session had no hidden flag.
  const legacy = h.store.findReading(submitted.json.reading.id)
  delete legacy.sessionHidden
  // Older plugin versions stored ordinary visible sessions. Archiving keeps the
  // session recoverable from DSH's archived view while removing the ordinary
  // Ungrouped row; stopActivity:false ensures nothing is force-stopped.
  const count = await h.service.archiveLegacySessions()
  assert.equal(count, 1)
  assert.equal(h.events.archived.length, 1)
  assert.equal(h.events.archived[0].sessionId, sessionId)
  assert.equal(h.events.archived[0].stopActivity, false)
  assert.deepEqual([...h.ctx.workspaceRegistry.archivedSessionIds], [sessionId])
  assert.ok(h.store.findReading(submitted.json.reading.id), 'archiving must not delete the saved reading')
  assert.equal(legacy.legacyArchived, true)
  assert.equal(await h.service.archiveLegacySessions(), 0, 'legacy archive must run only once per reading')
  assert.equal(h.events.archived.length, 1, 'a restored legacy session must not be silently re-archived on the next startup')
})

test('最终答复提取：完整的五段详解不会被随后收尾短讯覆盖', async (t) => {
  const h = createHarness(t, {
    emitTeamActivity: true,
    closingAfterAnswer: '复核已经结束，前述解读维持不变。卦象解读仅作传统文化参考。',
  })
  const response = await postReading(h.route, { question: '详解不要被收尾短讯覆盖' })
  assert.equal(response.status, 202)
  await h.service.whenIdle()
  const state = await request(h.route, { url: '/liuyao-api/state' })
  const reading = state.json.today[0]
  assert.equal(reading.status, 'completed')
  assert.equal(reading.answer, defaultAnswer)
  assert.equal(reading.sections.length, 5)
  assert.equal(reading.sections.find(section => section.label === '六爻详批').content.length > 20, true)
  assert.equal(reading.verdict, '先难后易，守正待时。')
  assert.equal(reading.signature, '云开月自明。')
  assert.doesNotMatch(reading.answer, /复核已经结束/)
})

test('extractFinalAnswer 纯函数：优先最新完整格式，无格式时退回最后文本', () => {
  const message = text => ({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
  const events = [message('我先分工。'), message(defaultAnswer), message('复核已经结束，前述解读维持不变。')]
  assert.equal(extractFinalAnswer(events), defaultAnswer)
  const revised = defaultAnswer.replace('先难后易，守正待时。', '先难后易，稳中求进。')
  assert.equal(extractFinalAnswer([...events, message(revised)]), revised)
  assert.equal(extractFinalAnswer([message('甲'), message('乙')]), '乙')
  assert.equal(extractFinalAnswer([]), null)
  assert.equal(extractFinalAnswer([message(''), { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'only thought' }] } } }]), null)
})
