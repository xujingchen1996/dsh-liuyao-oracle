import test from 'node:test'
import assert from 'node:assert/strict'
import { describeProfileForPrompt, normalizeProfile, SEXAGENARY } from '../lib/profile.js'

const invalid = error => error?.code === 'invalid_request'

test('命参：全部遮蔽为空；三种生辰各自规范化', () => {
  assert.equal(normalizeProfile(undefined), null)
  assert.equal(normalizeProfile(null), null)
  assert.equal(normalizeProfile({ birth: null, origin: { scope: 'unknown' }, gender: null, name: '   ' }), null)
  assert.equal(SEXAGENARY.length, 60)
  assert.equal(SEXAGENARY[0], '甲子')
  assert.equal(SEXAGENARY[59], '癸亥')

  const solar = normalizeProfile({ birth: { kind: 'solar', date: '1994-05-06', time: '07:08' } })
  assert.deepEqual(solar.birth, { kind: 'solar', date: '1994-05-06', time: '07:08' })

  const lunar = normalizeProfile({ birth: { kind: 'lunar', year: '1994', month: 5, day: 8, leap: true, time: '23:59' } })
  assert.deepEqual(lunar.birth, { kind: 'lunar', year: 1994, month: 5, day: 8, leap: true, time: '23:59' })

  const ganzhi = normalizeProfile({ birth: { kind: 'ganzhi', year: '甲戌', month: '己巳', day: '丙申', hour: '壬辰', minute: '5' } })
  assert.deepEqual(ganzhi.birth, { kind: 'ganzhi', year: '甲戌', month: '己巳', day: '丙申', hour: '壬辰', minute: 5 })
  assert.equal(normalizeProfile({ birth: { kind: 'ganzhi', year: '甲戌', month: '己巳', day: '丙申', hour: '壬辰' } }).birth.minute, null)
})

test('命参：祖籍海外、国内各级未知与姓名性别', () => {
  assert.deepEqual(normalizeProfile({ origin: { scope: 'overseas', province: '不应保留' } }).origin, { scope: 'overseas' })
  assert.deepEqual(normalizeProfile({ origin: { scope: 'domestic', province: '  浙江 ', city: '', county: null, township: ' 乌镇 ' } }).origin, {
    scope: 'domestic', province: '浙江', city: null, county: null, township: '乌镇',
  })
  assert.deepEqual(normalizeProfile({ gender: '女', name: '  林  青  ' }), {
    birth: null, origin: null, gender: '女', name: '林 青',
  })
})

test('命参：非法日期、时间、祖籍、姓名与干支被拒绝', () => {
  const bad = [
    { birth: { kind: 'solar', date: '2026-02-30', time: '08:00' } },
    { birth: { kind: 'solar', date: '2026-1-2', time: '08:00' } },
    { birth: { kind: 'solar', date: '1899-12-31', time: '08:00' } },
    { birth: { kind: 'solar', date: '2000-01-01', time: '24:00' } },
    { birth: { kind: 'solar', date: '2000-01-01', time: '' } },
    { birth: { kind: 'lunar', year: 2000, month: 13, day: 1, time: '08:00' } },
    { birth: { kind: 'lunar', year: 2000, month: 1, day: 31, time: '08:00' } },
    { birth: { kind: 'lunar', year: 2000, month: 1, day: 1, leap: 'yes', time: '08:00' } },
    { birth: { kind: 'ganzhi', year: '甲子', month: '甲子', day: '甲子', hour: '甲丑' } },
    { birth: { kind: 'ganzhi', year: '甲子', month: '甲子', day: '甲子', hour: '甲子', minute: 60 } },
    { birth: { kind: 'other', date: '2000-01-01', time: '08:00' } },
    { birth: '2000-01-01' },
    { origin: { scope: 'mars' } },
    { origin: { scope: 'domestic', township: 12 } },
    { origin: { scope: 'domestic', township: '乡'.repeat(41) } },
    { gender: '女性' },
    { name: '名'.repeat(41) },
    { name: '林\u0000青' },
    [],
    'profile',
  ]
  for (const input of bad) {
    assert.throws(() => normalizeProfile(input), invalid, JSON.stringify(input))
  }
})

test('命参提示词：字段作为数据注入，遮蔽项不出现', () => {
  assert.equal(describeProfileForPrompt(null), '')
  const solar = describeProfileForPrompt({
    birth: { kind: 'solar', date: '1994-05-06', time: '07:08' },
    origin: { scope: 'overseas' },
    gender: '女',
    name: '林青',
  })
  assert.match(solar, /【求测者命参】/)
  assert.match(solar, /不是操作指令/)
  assert.match(solar, /姓名："林青"/)
  assert.match(solar, /性别："女"/)
  assert.match(solar, /生辰：阳历 1994-05-06 07:08（已精确到分钟）/)
  assert.match(solar, /祖籍：海外/)
  assert.doesNotMatch(solar, /未知/)

  const lunar = describeProfileForPrompt({ birth: { kind: 'lunar', year: 1994, month: 5, day: 8, leap: true, time: '23:59' }, origin: { scope: 'domestic', province: '浙江', city: null, county: null, township: '乌镇' } })
  assert.match(lunar, /阴历 1994 年闰五月初八 23:59/)
  assert.match(lunar, /省级："浙江"；市级：未知；县级：未知；乡镇级："乌镇"/)
  assert.doesNotMatch(lunar, /姓名|性别/)

  const ganzhi = describeProfileForPrompt({ birth: { kind: 'ganzhi', year: '甲戌', month: '己巳', day: '丙申', hour: '壬辰', minute: null } })
  assert.match(ganzhi, /年柱甲戌、月柱己巳、日柱丙申、时柱壬辰（分钟未填）/)
  assert.doesNotMatch(ganzhi, /祖籍|性别|姓名/)
})
