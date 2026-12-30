import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BAGUA_RING,
  castHexagram,
  dateKeyInTimeZone,
  describeCast,
  formatDateTimeInTimeZone,
  hexagramFromBits,
  parseReading,
  TRIGRAMS,
  validateQuestion,
} from '../lib/hexagrams.js'

const bits = (...values) => values.flat()

test('八卦以自下而上的二进制爻正确映射', () => {
  assert.equal(TRIGRAMS['111'].name, '乾')
  assert.equal(TRIGRAMS['110'].name, '兑')
  assert.equal(TRIGRAMS['101'].name, '离')
  assert.equal(TRIGRAMS['100'].name, '震')
  assert.equal(TRIGRAMS['011'].name, '巽')
  assert.equal(TRIGRAMS['010'].name, '坎')
  assert.equal(TRIGRAMS['001'].name, '艮')
  assert.equal(TRIGRAMS['000'].name, '坤')
  assert.equal(BAGUA_RING.length, 8)
  assert.deepEqual(new Set(BAGUA_RING.map(item => item.name)), new Set(['乾', '兑', '离', '震', '巽', '坎', '艮', '坤']))
})

test('六十四别卦全部可命名且互不重复', () => {
  const trigramBits = ['111', '110', '101', '100', '011', '010', '001', '000']
  const names = new Set()
  for (const lower of trigramBits) {
    for (const upper of trigramBits) {
      const hex = hexagramFromBits([...lower, ...upper].map(Number))
      assert.ok(hex.name.length >= 1)
      assert.equal(hex.lower.name, TRIGRAMS[lower].name)
      assert.equal(hex.upper.name, TRIGRAMS[upper].name)
      names.add(hex.name)
    }
  }
  assert.equal(names.size, 64)
})

test('常见别卦名称与上下卦方位正确', () => {
  assert.deepEqual(hexagramFromBits([1, 1, 1, 1, 1, 1]).name, '乾为天')
  assert.deepEqual(hexagramFromBits([0, 0, 0, 0, 0, 0]).name, '坤为地')
  const jiJi = hexagramFromBits([1, 0, 1, 0, 1, 0])
  assert.equal(jiJi.name, '水火既济')
  assert.equal(jiJi.upper.name, '坎')
  assert.equal(jiJi.lower.name, '离')
  const weiJi = hexagramFromBits([0, 1, 0, 1, 0, 1])
  assert.equal(weiJi.name, '火水未济')
  assert.equal(weiJi.upper.name, '离')
  assert.equal(weiJi.lower.name, '坎')
  assert.equal(hexagramFromBits([1, 1, 1, 0, 0, 0]).name, '地天泰')
  assert.equal(hexagramFromBits([0, 0, 0, 1, 1, 1]).name, '天地否')
  assert.equal(hexagramFromBits([1, 0, 0, 0, 1, 0]).name, '水雷屯')
  assert.equal(hexagramFromBits([1, 0, 0, 0, 1, 0]).shortName, '屯')
  assert.equal(hexagramFromBits([1, 1, 1, 1, 1, 1]).shortName, '乾')
})

test('三枚铜钱法产生老阴、少阳、少阴、老阳与动爻变卦', () => {
  const coinValues = [
    2, 2, 2,
    2, 2, 3,
    3, 3, 2,
    3, 3, 3,
    2, 2, 2,
    3, 3, 3,
  ]
  let cursor = 0
  const cast = castHexagram(() => coinValues[cursor++])
  assert.equal(cursor, 18)
  assert.deepEqual(cast.lines.map(line => line.value), [6, 7, 8, 9, 6, 9])
  assert.deepEqual(cast.lines.map(line => line.type), ['老阴', '少阳', '少阴', '老阳', '老阴', '老阳'])
  assert.deepEqual(cast.lines.map(line => line.yin), [true, false, true, false, true, false])
  assert.deepEqual(cast.lines.map(line => line.moving), [true, false, false, true, true, true])
  assert.deepEqual(cast.movingLines, [1, 4, 5, 6])
  assert.equal(cast.original.name, '火水未济')
  assert.equal(cast.original.bits, '010101')
  assert.equal(cast.changed.name, '水泽节')
  assert.equal(cast.changed.bits, '110010')
  const text = describeCast(cast)
  assert.match(text, /本卦：火水未济/)
  assert.match(text, /变卦：水泽节/)
  assert.match(text, /初爻：6（老阴，动）/)
})

test('六爻安静时没有变卦', () => {
  let cursor = 0
  const values = Array.from({ length: 6 }, () => [2, 2, 3]).flat()
  const cast = castHexagram(() => values[cursor++])
  assert.deepEqual(cast.movingLines, [])
  assert.equal(cast.changed, null)
  assert.equal(cast.original.name, '乾为天')
  assert.match(describeCast(cast), /变卦：无动爻，本卦不变/)
})

test('非法铜钱值会被拒绝', () => {
  assert.throws(() => castHexagram(() => 4), /铜钱只能是/)
  assert.throws(() => hexagramFromBits([1, 0, 1]), /六爻/)
})

test('日界按配置时区划分', () => {
  const instant = new Date('2026-12-28T17:30:00.000Z')
  assert.equal(dateKeyInTimeZone(instant, 'Asia/Shanghai'), '2026-12-29')
  assert.equal(dateKeyInTimeZone(instant, 'UTC'), '2026-12-28')
  assert.equal(dateKeyInTimeZone(instant, 'America/Los_Angeles'), '2026-12-28')
  assert.match(formatDateTimeInTimeZone(instant, 'Asia/Shanghai'), /2026年12月29日/)
  assert.throws(() => dateKeyInTimeZone(instant, 'Not/AZone'), RangeError)
})

test('求问文本校验会修剪、归一化并限制长度与控制字符', () => {
  assert.equal(validateQuestion('  这次合作能否顺利推进？ \n', 300), '这次合作能否顺利推进？')
  assert.equal(validateQuestion('e\u0301', 300), 'é')
  assert.throws(() => validateQuestion('   ', 300), error => error.code === 'invalid_question')
  assert.throws(() => validateQuestion(42, 300), error => error.code === 'invalid_question')
  assert.throws(() => validateQuestion('长'.repeat(301), 300), error => error.code === 'invalid_question')
  assert.throws(() => validateQuestion('有\u0000字符', 300), error => error.code === 'invalid_question')
  assert.equal(validateQuestion('财', 300), '财')
})

test('解读分段兼容指定标记，也保留格式不符合时的原文', () => {
  const raw = [
    '【断语】先难后易，宜缓图之。',
    '【六爻详批】',
    '### 用神',
    '- 世爻持静，宜守。',
    '【应期】三日或三月内见分晓。',
    '【行止建议】',
    '1. 先听后动。',
    '【签语】云开月自明。',
  ].join('\n')
  const parsed = parseReading(raw)
  assert.equal(parsed.verdict, '先难后易，宜缓图之。')
  assert.equal(parsed.signature, '云开月自明。')
  assert.equal(parsed.sections.length, 5)
  assert.equal(parsed.sections[1].label, '六爻详批')
  assert.match(parsed.sections[1].content, /用神/)
  assert.equal(parsed.answer, raw)
  const plain = parseReading('\n\n  平铺直叙的一段话。 \n第二行。')
  assert.equal(plain.sections.length, 0)
  assert.equal(plain.verdict, '平铺直叙的一段话。')
  assert.equal(plain.signature, null)
  assert.equal(parseReading('').verdict, null)
})
