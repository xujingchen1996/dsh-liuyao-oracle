import test from 'node:test'
import assert from 'node:assert/strict'
import { DAILY_SIGNS, DAILY_SIGN_COUNT } from '../lib/daily-signs.js'

const HAN = /^[\u4e00-\u9fff]+$/
const LEVELS = ['上上签', '上签', '中上签', '中签', '中平签']

test('每日签库：64 支原创签、结构完整、冻结且签题唯一', () => {
  assert.equal(DAILY_SIGNS.length, 64)
  assert.equal(DAILY_SIGN_COUNT, 64)
  assert.ok(Object.isFrozen(DAILY_SIGNS))
  assert.deepEqual(DAILY_SIGNS.map(sign => sign.id), Array.from({ length: 64 }, (_, index) => index + 1))
  const titles = new Set(DAILY_SIGNS.map(sign => sign.title))
  assert.equal(titles.size, 64, 'each sign must have a unique hexagram title')
  const readings = new Set()
  const keywords = new Set()
  const poemLines = []
  const distribution = Object.fromEntries(LEVELS.map(level => [level, 0]))
  for (const sign of DAILY_SIGNS) {
    assert.ok(Object.isFrozen(sign), `sign ${sign.id} should be frozen`)
    assert.match(sign.title, HAN)
    assert.ok(sign.title.length >= 2 && sign.title.length <= 4, `title ${sign.id} length`)
    assert.ok(LEVELS.includes(sign.level), `level ${sign.id}`)
    distribution[sign.level] += 1
    assert.ok(Object.isFrozen(sign.poem) && sign.poem.length === 2, `poem ${sign.id}`)
    for (const line of sign.poem) {
      assert.match(line, /^[\u4e00-\u9fff]{7}$/, `sign ${sign.id} poem line: ${line}`)
      poemLines.push(line)
    }
    assert.equal(typeof sign.reading, 'string')
    assert.ok(sign.reading.length >= 35 && sign.reading.length <= 80, `reading length ${sign.id}: ${sign.reading.length}`)
    assert.doesNotMatch(sign.reading, /[\r\n]/)
    assert.ok(HAN.test(sign.reading.replace(/[，。；：、！？「」“”‘’《》—…·]/g, '')), `reading ${sign.id} must be Chinese prose`)
    readings.add(sign.reading)
    assert.ok(Object.isFrozen(sign.yi) && sign.yi.length >= 2 && sign.yi.length <= 4, `yi ${sign.id}`)
    assert.ok(Object.isFrozen(sign.ji) && sign.ji.length >= 2 && sign.ji.length <= 4, `ji ${sign.id}`)
    for (const item of [...sign.yi, ...sign.ji]) {
      assert.match(item, /^[\u4e00-\u9fff]{2,4}$/, `sign ${sign.id} item: ${item}`)
    }
    assert.match(sign.keyword, /^[\u4e00-\u9fff]{2,4}$/, `keyword ${sign.id}`)
    keywords.add(sign.keyword)
  }
  assert.equal(readings.size, 64, 'every reading should be distinct')
  assert.equal(keywords.size, 64, 'every keyword should be distinct')
  assert.equal(new Set(poemLines).size, 128, 'no repeated poem line')
  assert.deepEqual(distribution, { 上上签: 12, 上签: 18, 中上签: 16, 中签: 12, 中平签: 6 })
})
