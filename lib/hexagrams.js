/** 六爻铜钱起卦、六十四卦查名与解读分段（无外部依赖）。 */
import { randomInt } from 'node:crypto'

/**
 * Eight trigrams keyed by their bottom-to-top line bits (1 = yang, 0 = yin).
 * The Later Heaven (后天) order is used only for the decorative disc.
 */
export const TRIGRAMS = Object.freeze({
  '111': Object.freeze({ name: '乾', nature: '天', symbol: '☰' }),
  '110': Object.freeze({ name: '兑', nature: '泽', symbol: '☱' }),
  '101': Object.freeze({ name: '离', nature: '火', symbol: '☲' }),
  '100': Object.freeze({ name: '震', nature: '雷', symbol: '☳' }),
  '011': Object.freeze({ name: '巽', nature: '风', symbol: '☴' }),
  '010': Object.freeze({ name: '坎', nature: '水', symbol: '☵' }),
  '001': Object.freeze({ name: '艮', nature: '山', symbol: '☶' }),
  '000': Object.freeze({ name: '坤', nature: '地', symbol: '☷' }),
})

/** Trigrams in clockwise Later Heaven order, starting from the top (south). */
export const BAGUA_RING = Object.freeze([
  Object.freeze({ name: '离', lines: Object.freeze([1, 0, 1]) }),
  Object.freeze({ name: '坤', lines: Object.freeze([0, 0, 0]) }),
  Object.freeze({ name: '兑', lines: Object.freeze([1, 1, 0]) }),
  Object.freeze({ name: '乾', lines: Object.freeze([1, 1, 1]) }),
  Object.freeze({ name: '坎', lines: Object.freeze([0, 1, 0]) }),
  Object.freeze({ name: '艮', lines: Object.freeze([0, 0, 1]) }),
  Object.freeze({ name: '震', lines: Object.freeze([1, 0, 0]) }),
  Object.freeze({ name: '巽', lines: Object.freeze([0, 1, 1]) }),
])

/**
 * 64 hexagrams indexed by lower (inner) trigram, then by upper (outer) trigram
 * in the order 乾、兑、离、震、巽、坎、艮、坤. Every entry is the traditional
 * [upper image][lower image][hexagram name], e.g. upper 坎 + lower 离 = 水火既济.
 */
const HEXAGRAM_ROWS = Object.freeze({
  乾: ['乾为天', '泽天夬', '火天大有', '雷天大壮', '风天小畜', '水天需', '山天大畜', '地天泰'],
  兑: ['天泽履', '兑为泽', '火泽睽', '雷泽归妹', '风泽中孚', '水泽节', '山泽损', '地泽临'],
  离: ['天火同人', '泽火革', '离为火', '雷火丰', '风火家人', '水火既济', '山火贲', '地火明夷'],
  震: ['天雷无妄', '泽雷随', '火雷噬嗑', '震为雷', '风雷益', '水雷屯', '山雷颐', '地雷复'],
  巽: ['天风姤', '泽风大过', '火风鼎', '雷风恒', '巽为风', '水风井', '山风蛊', '地风升'],
  坎: ['天水讼', '泽水困', '火水未济', '雷水解', '风水涣', '坎为水', '山水蒙', '地水师'],
  艮: ['天山遁', '泽山咸', '火山旅', '雷山小过', '风山渐', '水山蹇', '艮为山', '地山谦'],
  坤: ['天地否', '泽地萃', '火地晋', '雷地豫', '风地观', '水地比', '山地剥', '坤为地'],
})

const TRIGRAM_ORDER = Object.freeze(['乾', '兑', '离', '震', '巽', '坎', '艮', '坤'])
const POSITION_NAMES = Object.freeze(['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'])
const LINE_NAMES = Object.freeze({ 6: '老阴', 7: '少阳', 8: '少阴', 9: '老阳' })

/** Convert six bottom-to-top bits to a bottom-to-top bit string. */
function bitsString(bits) {
  const value = Array.from(bits, bit => (Number(bit) === 1 ? '1' : '0')).join('')
  if (value.length !== 6) throw new RangeError('一个别卦必须有六爻')
  return value
}

/**
 * Build a named hexagram from six bottom-to-top lines.
 * @param {Iterable<number>} input line bits, 1 = yang and 0 = yin, from bottom to top.
 */
export function hexagramFromBits(input) {
  const bits = bitsString(input)
  const lowerBits = bits.slice(0, 3)
  const upperBits = bits.slice(3, 6)
  const lower = TRIGRAMS[lowerBits]
  const upper = TRIGRAMS[upperBits]
  const upperIndex = TRIGRAM_ORDER.indexOf(upper.name)
  const fullName = HEXAGRAM_ROWS[lower.name][upperIndex]
  const shortName = fullName.includes('为') ? fullName[0] : fullName.slice(2)
  return {
    bits,
    name: fullName,
    fullName,
    shortName,
    upper: { name: upper.name, nature: upper.nature, symbol: upper.symbol },
    lower: { name: lower.name, nature: lower.nature, symbol: lower.symbol },
  }
}

/**
 * Cast one hexagram by the three-coin method, six throws from the bottom up.
 * A coin is 3 (heads/yang) or 2 (tails/yin); 6 and 9 are moving lines.
 * @param {() => 2 | 3} [coin] optional coin source, primarily for deterministic tests.
 */
export function castHexagram(coin = () => (randomInt(2) === 1 ? 3 : 2)) {
  const lines = []
  for (let position = 1; position <= 6; position += 1) {
    let value = 0
    for (let toss = 0; toss < 3; toss += 1) {
      const side = coin()
      if (side !== 2 && side !== 3) throw new RangeError('铜钱只能是 2（阴）或 3（阳）')
      value += side
    }
    const yin = value === 6 || value === 8
    lines.push({
      position,
      label: POSITION_NAMES[position - 1],
      value,
      type: LINE_NAMES[value],
      yin,
      moving: value === 6 || value === 9,
    })
  }
  const originalBits = lines.map(line => (line.yin ? 0 : 1))
  const movingLines = lines.filter(line => line.moving).map(line => line.position)
  const changedBits = originalBits.map((bit, index) => (lines[index].moving ? 1 - bit : bit))
  return {
    method: '三枚铜钱法',
    methodNote: '每掷三枚铜钱，三枚之象定一爻；六掷自下而上成六爻一卦。6、9 为动爻，老阴、老阳变出之卦。',
    lines,
    original: hexagramFromBits(originalBits),
    changed: movingLines.length > 0 ? hexagramFromBits(changedBits) : null,
    movingLines,
  }
}

/** Format the cast for the model prompt, bottom-to-top with moving lines called out. */
export function describeCast(cast) {
  const lines = cast.lines.map(line => (
    `${line.label}：${line.value}（${line.type}${line.moving ? '，动' : '，静'}）`
  ))
  const changed = cast.changed
    ? `变卦：${cast.changed.fullName}（上${cast.changed.upper.nature}${cast.changed.upper.name} / 下${cast.changed.lower.nature}${cast.changed.lower.name}）`
    : '变卦：无动爻，本卦不变'
  return [
    '六爻（自下而上）：',
    ...lines,
    `本卦：${cast.original.fullName}（上${cast.original.upper.nature}${cast.original.upper.name} / 下${cast.original.lower.nature}${cast.original.lower.name}）`,
    changed,
  ].join('\n')
}

/** Calendar day key (YYYY-MM-DD) for an instant in one IANA time zone. */
export function dateKeyInTimeZone(now, timeZone) {
  const date = now instanceof Date ? now : new Date(now)
  if (Number.isNaN(date.getTime())) throw new RangeError('无效的时间')
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const pick = type => parts.find(part => part.type === type)?.value
  return `${pick('year')}-${pick('month')}-${pick('day')}`
}

/** Human-readable local date and time for a model prompt. */
export function formatDateTimeInTimeZone(value, timeZone) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) throw new RangeError('无效的时间')
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone,
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date)
}

/** Trim, normalize and validate the one question being asked. */
export function validateQuestion(value, maxChars) {
  if (typeof value !== 'string') {
    throw Object.assign(new Error('请输入要求问的事情'), { code: 'invalid_question' })
  }
  const question = value.normalize('NFC').replace(/\r\n?/g, '\n').trim()
  if (question.length === 0) {
    throw Object.assign(new Error('请输入要求问的事情'), { code: 'invalid_question' })
  }
  if (question.length > maxChars) {
    throw Object.assign(new Error(`问题请控制在 ${maxChars} 字以内`), { code: 'invalid_question' })
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(question)) {
    throw Object.assign(new Error('问题中含有无法识别的控制字符'), { code: 'invalid_question' })
  }
  return question
}

/**
 * Parse the marked sections requested from the model. The raw answer is kept
 * even when the model ignores the requested format.
 */
export function parseReading(rawAnswer) {
  const answer = typeof rawAnswer === 'string' ? rawAnswer.trim() : ''
  const marker = /【([^】\n]{1,24})】/g
  const matches = [...answer.matchAll(marker)]
  const sections = []
  if (matches.length >= 2) {
    for (let index = 0; index < matches.length; index += 1) {
      const current = matches[index]
      const label = current[1].trim()
      const start = current.index + current[0].length
      const end = index + 1 < matches.length ? matches[index + 1].index : answer.length
      const content = answer.slice(start, end).trim()
      if (content.length > 0) sections.push({ label, content })
    }
  }
  const find = label => sections.find(section => section.label === label)?.content ?? null
  const firstLine = answer.split('\n').map(line => line.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) ?? ''
  return {
    answer,
    sections,
    verdict: find('断语') ?? (firstLine.length > 0 ? firstLine.slice(0, 240) : null),
    signature: find('签语'),
  }
}

export const QUESTION_LIMIT = 300
