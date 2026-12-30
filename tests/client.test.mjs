import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function loadClient() {
  let definition = null
  const window = {
    localStorage: {
      _values: new Map(),
      getItem(key) { return this._values.has(key) ? this._values.get(key) : null },
      setItem(key, value) { this._values.set(key, String(value)) },
      removeItem(key) { this._values.delete(key) },
    },
    __ModuleLoader__: {
      load(value) { definition = value },
    },
  }
  vm.runInNewContext(source, { window, console }, { filename: 'client.js' })
  assert.ok(definition, 'client module must register through window.__ModuleLoader__.load')
  const React = {
    Fragment: Symbol('react.fragment'),
    createElement(type, props, ...children) { return { type, props, children } },
    useCallback: fn => fn,
    useEffect() {},
    useId: () => 'test',
    useRef: value => ({ current: value }),
    useState: value => [value, () => {}],
  }
  const loaded = definition.factory(name => {
    if (name === 'react') return React
    throw new Error(`unexpected browser module: ${name}`)
  })
  return { definition, loaded }
}

function createClientContext() {
  let activeLocale = 'zh'
  const dictionaries = {}
  const registrations = []
  const effects = []
  const selected = []
  const ctx = {
    effect(fn, label) {
      effects.push({ label, dispose: fn() })
    },
    locale: {
      register(ns, dicts) {
        dictionaries[ns] = dicts
        return () => { delete dictionaries[ns] }
      },
      bind(ns) {
        return (key, params = {}) => {
          const template = dictionaries[ns]?.[activeLocale]?.[key] ?? key
          return template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
        }
      },
    },
    slots: {
      inject(slot, callback) {
        const dispose = callback()
        return () => { if (typeof dispose === 'function') dispose() }
      },
      register(options, component) {
        registrations.push({ options, component })
        return () => {}
      },
    },
    layout: {
      selectPanel(id) { selected.push(id) },
    },
  }
  return { ctx, registrations, effects, dictionaries, selected, setLocale(value) { activeLocale = value } }
}

test('客户端模块 id 与包名一致，只注入 slots/locale/layout', () => {
  const { definition, loaded } = loadClient()
  assert.equal(definition.id, '@local/dsh-liuyao-oracle')
  assert.deepEqual([...loaded.inject].sort(), ['layout', 'locale', 'slots'])
  assert.equal(typeof loaded.apply, 'function')
  assert.equal(typeof loaded.__test?.zh, 'object')
})

test('入口只注册为“更多”菜单行，不新增固定侧栏行；主面板注册在 main 槽位', () => {
  const { loaded } = loadClient()
  const harness = createClientContext()
  loaded.apply(harness.ctx)
  const sidebar = harness.registrations.filter(item => item.options.name === 'sidebar.panellist')
  const main = harness.registrations.filter(item => item.options.name === 'main')
  const actions = harness.registrations.filter(item => item.options.name === 'sidebar.panellist.actions')
  assert.equal(sidebar.length, 0, 'registering sidebar.panellist would pin the panel into the fixed sidebar')
  assert.equal(main.length, 1)
  assert.equal(actions.length, 1)
  assert.equal(actions[0].options.id, 'liuyao-more')
  assert.equal(actions[0].options.order, -10)
  assert.equal(main[0].options.key, 'liuyao')
  assert.equal(actions[0].options.label(), '六爻占卜')
  assert.equal(typeof actions[0].component, 'function')
  assert.equal(typeof main[0].component, 'function')
  assert.equal(typeof harness.effects[0].dispose, 'function')
})

test('“更多”菜单标签随 Client locale 服务切换', () => {
  const { loaded } = loadClient()
  const harness = createClientContext()
  loaded.apply(harness.ctx)
  const label = harness.registrations.find(item => item.options.name === 'sidebar.panellist.actions').options.label
  assert.equal(label(), '六爻占卜')
  harness.setLocale('en')
  assert.equal(label(), 'Liuyao divination')
})

test('“更多”菜单行是原生 menuitem，点击后关闭菜单并通过 layout 打开主面板', () => {
  const { loaded } = loadClient()
  const harness = createClientContext()
  loaded.apply(harness.ctx)
  const registration = harness.registrations.find(item => item.options.name === 'sidebar.panellist.actions')
  let dismissed = 0
  const wrapper = registration.component({ onDismiss: () => { dismissed += 1 }, entries: [], onOpen() {}, onPinnedChange() {} })
  const row = wrapper.type(wrapper.props)
  const button = findNode(row, node => node.props && node.props.role === 'menuitem')
  assert.ok(button, 'the action must render one menu item button')
  assert.equal(button.type, 'button')
  assert.equal(button.props.type, 'button')
  const label = findNode(row, node => node.props && node.props.className === 'ly-more-label')
  assert.deepEqual(label.children, ['六爻占卜'])
  button.props.onClick()
  assert.equal(dismissed, 1)
  assert.deepEqual(harness.selected, ['liuyao'])
  const style = findNode(row, node => node.type === 'style')
  assert.ok(style, 'menu-row styles are rendered with the row so the action matches the host menu')
  assert.match(style.props.dangerouslySetInnerHTML.__html, /--dsw-alias-interactive-bg-hover/)
})

test('中英文字典键完全一致且所有界面文案都有译文', () => {
  const { loaded } = loadClient()
  const { zh, en } = loaded.__test
  const zhKeys = Object.keys(zh).sort()
  const enKeys = Object.keys(en).sort()
  assert.deepEqual(enKeys, zhKeys)
  for (const key of zhKeys) {
    assert.equal(typeof zh[key], 'string', `zh.${key}`)
    assert.equal(typeof en[key], 'string', `en.${key}`)
    assert.ok(zh[key].trim().length > 0, `zh.${key} must not be empty`)
    assert.ok(en[key].trim().length > 0, `en.${key} must not be empty`)
  }
  assert.equal(zh.title, '六爻占卜')
  assert.equal(zh['ask.title'], '心有所问')
  assert.match(zh['ask.subtitle'], /一占/)
  assert.match(zh['ask.quotaNotice'], /\{team\}/)
  assert.match(zh['mode.teamOn'], /团队/)
  assert.match(zh['notice.refunded'], /次数已奉还/)
  assert.match(zh['mode.team'], /团队/)
  assert.match(zh['cast.rule'], /三枚铜钱只定一爻/)
  assert.match(zh['cast.fourNote'], /每掷只有四象/)
  assert.match(zh['cast.fourNote'], /最终只有本卦与之卦两卦/)
  assert.match(zh['cast.fourNote'], /三正＝老阴6/)
  assert.match(zh['cast.fourNote'], /二正一反＝少阳7/)
  assert.match(zh['cast.fourNote'], /一正二反＝少阴8/)
  assert.match(zh['cast.fourNote'], /三反＝老阳9/)
  assert.match(en['cast.fourNote'], /three fronts = old yin 6/)
  assert.match(en['cast.fourNote'], /two fronts and one back = young yang 7/)
  assert.match(en['cast.fourNote'], /one front and two backs = young yin 8/)
  assert.match(en['cast.fourNote'], /three backs = old yang 9/)
  assert.doesNotMatch(zh['cast.fourNote'], /二正一反＝少阴/)
  assert.doesNotMatch(en['cast.fourNote'], /two fronts and one back = young yin/)
  assert.match(zh['ritual.spinning'], /陀螺/)
  assert.match(zh['coin.note.chuang'], /创/)
  assert.match(zh['coin.note.chuang'], /T/)
  for (const required of [
    'ask.error.quota_exhausted',
    'ask.error.busy',
    'ask.error.model_unavailable',
    'ask.error.agent_unavailable',
    'ask.error.network',
    'result.disclaimer',
    'result.original',
    'result.changed',
    'today.view',
    'settings.coin',
    'settings.coinHint',
    'coin.qianlong',
    'coin.chuang',
    'ritual.ladderTitle',
    'ritual.legend',
  ]) {
    assert.ok(zh[required], `missing zh.${required}`)
    assert.ok(en[required], `missing en.${required}`)
  }
})

test('面板采用血红底色、金色金属八卦盘与旋转光泽动画', () => {
  assert.match(source, /--ly-crimson-700: #5a0817/)
  assert.match(source, /radial-gradient\(ellipse 76% 55% at 50% 24%, rgba\(190, 27, 47, 0\.9\)/)
  assert.match(source, /conic-gradient\(from 14deg, #6a3810/)
  assert.match(source, /@keyframes ly-spin/)
  assert.match(source, /@keyframes ly-spin-rev/)
  assert.match(source, /animation: ly-spin 56s linear infinite/)
  assert.match(source, /\.ly-shine/)
  assert.match(source, /mix-blend-mode: screen/)
  assert.match(source, /prefers-reduced-motion: reduce/)
  assert.match(source, /role: 'img'/)
  assert.match(source, /'disc\.aria'/)
  assert.match(source, /\.ly-more-item/)
  assert.match(source, /--dsw-alias-label-primary/)
})

test('求问只通过界面内弹窗的 textarea 完成，面板没有聊天输入框或隐藏开关', () => {
  assert.equal((source.match(/h\('textarea'/g) || []).length, 1, 'only the question dialog may render a textarea')
  // Personal-context fields are the only <input>s; they live inside the settings fieldset, never in the oracle stage.
  const profileStart = source.indexOf('function ProfileSettingsFields')
  const profileEnd = source.indexOf('function SettingsForm')
  const profileSource = source.slice(profileStart, profileEnd)
  assert.ok(profileStart > 0 && profileEnd > profileStart)
  assert.ok((profileSource.match(/h\('input'/g) || []).length >= 10)
  assert.equal((source.match(/h\('input'/g) || []).length, (profileSource.match(/h\('input'/g) || []).length)
  assert.doesNotMatch(source, /contentEditable|contenteditable/)
  assert.doesNotMatch(source, /conversation\.composer|conversation\.input|data-composer-seat/)
  assert.doesNotMatch(source, /type: 'search'|role: 'textbox'.*chat/i)
  assert.doesNotMatch(source, /data-composer-seat/)
  assert.match(source, /'data-liuyao-panel'/)
  assert.match(source, /data-autofocus/)
  assert.match(source, /role: 'dialog'/)
  assert.match(source, /'aria-modal': 'true'/)
  assert.match(source, /event\.key === 'Escape'/)
  assert.match(source, /maxLength: maxChars/)
  assert.match(source, /disabled: submitting \|\| text\.trim\(\)\.length === 0/)
})

test('客户端以 POST 同源标识提交问题，并实现每日额度、轮询与失败退还提示', () => {
  assert.match(source, /'x-liuyao-action': '1'/)
  assert.match(source, /credentials: 'same-origin'/)
  assert.match(source, /method: 'POST'/)
  assert.match(source, /JSON\.stringify\(\{\s*question,\s*requestId,/)
  assert.match(source, /pendingRequestRef\.current = \{ question, id: makeRequestId\(\) \}/)
  assert.match(source, /payload\.refunds/)
  assert.match(source, /fetchWithTimeout\(`\$\{API\}\/state`/)
  assert.match(source, /fetchWithTimeout\(`\$\{API\}\/readings`/)
  assert.match(source, /new AbortController\(\)/)
  assert.match(source, /AbortError' \? 'timeout' : 'network'/)
  assert.match(source, /window\.setInterval/)
  assert.match(source, /document\.visibilityState !== 'hidden'/)
  assert.match(source, /code: 'quota_exhausted'/)
  assert.match(source, /noticeRefunded|notice\.refunded/)
  assert.match(source, /latest\.error/)
  assert.match(source, /notice\.detail/)
  assert.match(source, /awaitingRef\.current\.add\(payload\.reading\.id\)/)
  assert.match(source, /awaitingRef\.current\.add\(payload\.active\.id\)/)
  assert.match(source, /setResultReading\(row\)/)
  assert.match(source, /loadError === 'unauthorized'/)
  assert.match(source, /window\.location\.reload\(\)/)
  assert.match(source, /child\.inert = true/)
  assert.match(source, /child\.inert = wasInert/)
  assert.match(source, /const placeholders = Math\.max\(0, Number\.isFinite\(data\.remaining\)/)
  assert.match(source, /const alreadyPresent/)
})

test('结果与卦象展示不注入原始 HTML，只渲染受控 React 节点', () => {
  assert.doesNotMatch(source, /dangerouslySetInnerHTML[^}]*text|dangerouslySetInnerHTML[^}]*answer|dangerouslySetInnerHTML[^}]*reading/)
  assert.equal((source.match(/dangerouslySetInnerHTML/g) || []).length, 2, 'only the static plugin and menu stylesheets use raw HTML text')
  assert.match(source, /className: 'ly-md'/)
  assert.match(source, /line\.yin \? 'is-yin' : 'is-yang'/)
  assert.match(source, /'aria-label': aria/)
  assert.match(source, /role: 'listitem'/)
})

test('投币玄机：三枚通宝定一爻，六爻成两卦，并明确四象不是四卦', () => {
  const { loaded } = loadClient()
  const { coinSidesForLine, COIN_STYLES, coinStyleOf, coinFaceUri } = loaded.__test
  // Classical method: inscribed front (正) = yin = 2, Manchu/T back (反) = yang = 3.
  for (const value of [6, 7, 8, 9]) {
    const sides = coinSidesForLine(value)
    assert.equal(sides.length, 3)
    assert.equal(sides.reduce((total, side) => total + side, 0), value)
    assert.ok(sides.every(side => side === 2 || side === 3))
  }
  assert.deepEqual([...coinSidesForLine(6)], [2, 2, 2])
  assert.deepEqual([...coinSidesForLine(7)], [3, 2, 2])
  assert.deepEqual([...coinSidesForLine(8)], [3, 3, 2])
  assert.deepEqual([...coinSidesForLine(9)], [3, 3, 3])
  assert.equal(coinSidesForLine(6).filter(side => side === 2).length, 3, 'three fronts are old yin 6')
  assert.equal(coinSidesForLine(9).filter(side => side === 3).length, 3, 'three backs are old yang 9')
  assert.deepEqual([...COIN_STYLES].map(style => style.id), ['qianlong', 'kangxi', 'shunzhi', 'yongzheng', 'jiaqing', 'chuang'])
  assert.equal(coinStyleOf('missing').id, 'qianlong')
  assert.equal(coinStyleOf(null).id, 'qianlong')
  assert.equal(coinStyleOf('chuang').id, 'chuang')
  for (const style of COIN_STYLES) {
    for (const face of ['front', 'back']) {
      const uri = coinFaceUri(style.id, face)
      assert.match(uri, /^data:image\/webp;base64,/)
      assert.ok(uri.length > 5000, `${style.id}-${face} should contain a real rendered face`)
    }
    assert.notEqual(coinFaceUri(style.id, 'front'), coinFaceUri(style.id, 'back'))
  }
  assert.notEqual(coinFaceUri('chuang', 'front'), coinFaceUri('qianlong', 'front'))
  assert.notEqual(coinFaceUri('chuang', 'back'), coinFaceUri('qianlong', 'back'))
  assert.match(source, /function CoinRitual\(/)
  assert.match(source, /function Coin3D\(/)
  assert.match(source, /function CastLadder\(/)
  assert.match(source, /const COIN_EDGE_SEGMENTS = 28/)
  assert.doesNotMatch(source, /TortoiseShell|ly-ritual-shell|ly-shell-shake|ly-coin-toss|playRattle|playThrow|playChime/)
  assert.match(source, /coinSidesForLine\(line\.value\)/)
  assert.match(source, /coinFaceUri\(style\.id, 'front'\)/)
  assert.match(source, /coinFaceUri\(style\.id, 'back'\)/)
  assert.match(source, /face: side === 3 \? 'back' : 'front'/)
  assert.match(source, /t\(isBack \? 'coin\.backShort' : 'coin\.frontShort'\)/)
  assert.match(source, /const readout = done \? t\('ritual\.done'\) : settled \? lineResult : t\('ritual\.spinning'\)/)
  assert.match(source, /setRound\(value => value \+ 1\)/)
  assert.match(source, /@keyframes ly-coin-drop-spin/)
  assert.match(source, /@keyframes ly-coin-shadow/)
  assert.match(source, /rotateX\(66deg\)/)
  assert.match(source, /rotateY\(calc\(var\(--coin-turn\) - 1080deg\)\)/)
  assert.match(source, /\.ly-ritual-coins\.is-settled \.ly-coin-tag/)
  assert.match(source, /\.ly-coin-edge-seg \{/)
  assert.match(source, /\.ly-coin-face--front \{/)
  assert.match(source, /\.ly-coin-face--back \{/)
  assert.match(source, /backface-visibility: hidden/)
  // Opacity/will-change on the 3D spinner flattens preserve-3d in Chromium and hides the true back face.
  const spinKeyframes = source.slice(source.indexOf('@keyframes ly-coin-drop-spin'), source.indexOf('.ly-modal-card--settings'))
  assert.doesNotMatch(spinKeyframes, /opacity/)
  assert.doesNotMatch(source, /\.ly-coin-spinner \{[^}]*will-change/)
  assert.match(source, /\.ly-coin-spinner \{ position: absolute; inset: 0; transform-style: preserve-3d; animation: ly-coin-drop-spin 1500ms both;/)
  assert.match(source, /t\('ritual\.ladderHint', \{ n: revealed \}\)/)
  assert.match(source, /t\('ritual\.legend'\)/)
  assert.match(source, /function HexagramPair\(/)
  assert.match(source, /h\(HexagramPair, \{ cast: active\.cast, t \}\)/)
  assert.match(source, /t\('result\.original'\)/)
  assert.match(source, /t\('result\.changed'\)/)
  assert.match(source, /t\('cast\.sameNote'\)/)
  assert.match(source, /className: 'ly-cast-rule' \}, t\('cast\.rule'\)/)
  assert.match(source, /className: 'ly-cast-four' \}, t\('cast\.fourNote'\)/)
  assert.match(source, /每掷只有四象/)
})

test('通宝可选：五种常见通宝与创/T 个人通宝，默认乾隆通宝并保存选择', () => {
  const { loaded } = loadClient()
  const { readCoinPreference, writeCoinPreference, COIN_STYLES, zh, en } = loaded.__test
  assert.equal(zh['coin.note.chuang'], '正面铸“创”，反面铸“T”')
  assert.equal(en['coin.note.chuang'], '“创” on the front, “T” on the back')
  assert.equal(zh['coin.frontShort'], '正')
  assert.equal(zh['coin.backShort'], '反')
  assert.equal(COIN_STYLES.length, 6)
  assert.equal(readCoinPreference(), 'qianlong')
  writeCoinPreference('chuang')
  assert.equal(readCoinPreference(), 'chuang')
  writeCoinPreference('not-a-coin')
  assert.equal(readCoinPreference(), 'qianlong')
  assert.match(source, /'dsh-liuyao:coin:v1'/)
  assert.match(source, /function readCoinPreference\(\)/)
  assert.match(source, /function writeCoinPreference\(id\)/)
  assert.match(source, /COIN_STYLES\.map\(style => h\('button', \{/)
  assert.match(source, /'aria-pressed': coin === style\.id/)
  assert.match(source, /onClick: \(\) => setCoin\(style\.id\)/)
  assert.match(source, /const \[coin, setCoin\] = useState\(\(\) => coinStyleOf\(coinId\)\.id\)/)
  assert.match(source, /coinId: coin,/)
  assert.match(source, /coinId,/)
  assert.match(source, /const \[coinId, setCoinId\] = useState\(\(\) => readCoinPreference\(\)\)/)
  assert.match(source, /const \{ selection: nextSelection, soundEnabled: nextSound, coinId: nextCoin, profile: nextProfile \} = value/)
  assert.match(source, /writeCoinPreference\(chosenCoin\)/)
  assert.match(source, /h\(CoinPreview, \{ styleId: style\.id, face: 'front'/)
  assert.match(source, /h\(CoinPreview, \{ styleId: style\.id, face: 'back'/)
  assert.match(source, /t\('coin\.frontLabel'\)/)
  assert.match(source, /t\('coin\.backLabel'\)/)
  assert.match(source, /t\('settings\.coinHint'\)/)
})

test('金属通宝落盘声：合成撞击、渐急陀螺旋转与倒平声；从点击手势预热并可即时静音', () => {
  const { loaded } = loadClient()
  const { coinSpinTapOffsets, RITUAL_TIMING, zh } = loaded.__test
  assert.equal(RITUAL_TIMING.durationMs, 1500)
  assert.equal(RITUAL_TIMING.fallMs, 420)
  assert.equal(RITUAL_TIMING.settleMs, 1335)
  assert.equal(RITUAL_TIMING.holdMs, 820)
  const offsets = [...coinSpinTapOffsets(26, RITUAL_TIMING.spinMs, 0.72)]
  assert.equal(offsets.length, 26)
  assert.ok(offsets.every(value => value > 0 && value <= RITUAL_TIMING.spinMs))
  assert.ok(Math.abs(offsets[offsets.length - 1] - RITUAL_TIMING.spinMs) < 1e-9)
  const intervals = offsets.map((value, index) => value - (index === 0 ? 0 : offsets[index - 1]))
  for (let index = 1; index < intervals.length; index += 1) {
    assert.ok(intervals[index] <= intervals[index - 1] + 1e-9, 'rim taps must accelerate like a settling top')
  }
  assert.match(source, /window\.AudioContext \|\| window\.webkitAudioContext/)
  assert.match(source, /function warmRitualAudio\(enabled\)/)
  assert.match(source, /function setRitualSoundEnabled\(enabled\)/)
  assert.match(source, /function makeMetalBuffer\(ctx, \{ duration, partials/)
  assert.match(source, /function makeRitualImpulse\(ctx\)/)
  assert.match(source, /function ensureRitualAudioGraph\(ctx\)/)
  assert.match(source, /function scheduleOneCoin\(ctx, graph, startedAt, pan, tone, random\)/)
  assert.match(source, /function playCoinRound\(enabled, styleId, round = 0, compact = false\)/)
  assert.match(source, /createDynamicsCompressor\(\)/)
  assert.match(source, /createConvolver\(\)/)
  assert.match(source, /createStereoPanner\(\)/)
  assert.match(source, /createBufferSource\(\)/)
  assert.match(source, /coinSpinTapOffsets\(26, RITUAL_TIMING\.spinMs, 0\.72\)/)
  assert.match(source, /warmRitualAudio\(soundEnabled\)/)
  assert.match(source, /const compact = reducedRef\.current === true/)
  assert.match(source, /playCoinRound\(soundRef\.current, style\.id, round, compact\)/)
  assert.match(source, /setRitualSoundEnabled\(soundEnabled === true\)/)
  assert.match(source, /if \(next\) warmRitualAudio\(true\)/)
  assert.match(source, /else setRitualSoundEnabled\(false\)/)
  assert.doesNotMatch(source, /audioTone|audioNoise|playRattle\(|playThrow\(|playChime\(/)
  assert.match(source, /aria-pressed': soundEnabled === true/)
  assert.match(source, /'dsh-liuyao:sound:v1'/)
  assert.match(source, /function prefersReducedMotion\(\)/)
  assert.match(source, /function stopRitualActiveSources\(\)/)
  assert.match(source, /ritualActiveSources\.add\(source\)/)
  assert.match(source, /source\.onended = \(\) => \{ ritualActiveSources\.delete\(source\) \}/)
  assert.match(source, /useEffect\(\(\) => \(\) => \{ stopRitualActiveSources\(\) \}, \[\]\)/)
  assert.match(source, /useState\(prefersReducedMotion\)/)
  assert.match(source, /query\.addEventListener\('change', onChange\)/)
  assert.match(source, /query\.removeEventListener\('change', onChange\)/)
  assert.match(source, /prefers-reduced-motion: reduce/)
  assert.match(source, /\.ly-ritual-coins\.is-reduced \.ly-coin-spinner \{ transform: rotateY\(var\(--coin-turn\)\) rotateZ\(var\(--rest-roll\)\); \}/)
  assert.doesNotMatch(source, /\.ly-ritual-coins \{ display: none; \}/)
  assert.match(zh['settings.soundHint'], /翻转|旋转/)
  assert.doesNotMatch(zh['settings.soundHint'], /龟甲/)
  assert.match(zh['oracle.castMove'], /六掷成爻/)
  assert.doesNotMatch(zh['oracle.castMove'], /龟甲/)
})

test('卦录按真实里程碑渲染成金色文言，并带时刻', () => {
  const { loaded } = loadClient()
  const { formatOffset, progressText, verticalParagraphs } = loaded.__test
  const t = (key, params) => `${key}|${JSON.stringify(params || {})}`
  assert.match(progressText({ code: 'cast', data: { moving: true } }, t), /oracle\.castMove/)
  assert.match(progressText({ code: 'cast', data: { moving: false } }, t), /oracle\.castStill/)
  assert.match(progressText({ code: 'team.member', data: { n: 2 } }, t), /"n":2/)
  assert.match(progressText({ code: 'complete' }, t), /oracle\.complete/)
  assert.equal(progressText({ code: 'not-a-real-code' }, t), '')
  assert.equal(formatOffset('2026-01-01T00:01:05Z', '2026-01-01T00:00:00Z'), '+01:05')
  assert.equal(formatOffset('bad', 'bad'), '')
  assert.deepEqual([...verticalParagraphs('## 小标题\n第一行\n续行\n- 条目一\n\n结尾')].map(part => part.kind), ['h', 'p', 'item', 'p'])
  assert.equal(verticalParagraphs('第一行\n续行')[0].text, '第一行续行')
  assert.match(source, /function OracleLog\(/)
  assert.match(source, /h\(OracleLog, \{/)
  assert.match(source, /'oracle\.title': '坛前卦录'/)
  assert.match(source, /linear-gradient\(180deg, #fff5ca 0%, #f2d183 48%, #d9a54a 100%\)/)
  for (const code of ['teamTask', 'teamMember', 'teamWait', 'teamConsult', 'teamReport', 'prompt', 'compose', 'complete', 'failTimeout', 'failInterrupted']) {
    assert.equal(typeof loaded.__test.zh[`oracle.${code}`], 'string', `missing oracle.${code}`)
  }
})

test('金卷：左轴随纸自右向左展开，新增竖阅自上而下横排，并带三签切换', () => {
  const { loaded } = loadClient()
  const { zh, en, readScrollModePreference, writeScrollModePreference } = loaded.__test
  assert.match(source, /h\(ResultScroll, \{/)
  assert.doesNotMatch(source.slice(source.indexOf('function LiuyaoPage'), source.indexOf('const CSS =')), /ResultModal/)
  assert.match(source, /const \[viewMode, setViewMode\] = useState\(readScrollModePreference\)/)
  assert.match(source, /const isDown = viewMode === 'down'/)
  assert.match(source, /writing-mode: vertical-rl/)
  assert.match(source, /text-orientation: mixed/)
  assert.match(source, /writing-mode: horizontal-tb/)
  assert.match(source, /@keyframes ly-scroll-unroll/)
  assert.match(source, /clip-path: inset\(0 0 0 100%\)/)
  assert.match(source, /@keyframes ly-scroll-unroll \{\s*from \{ clip-path: inset\(0 0 0 100%\)/)
  assert.match(source, /@keyframes ly-scroll-unroll-down \{\s*from \{ clip-path: inset\(0 0 100% 0\)/)
  assert.match(source, /@keyframes ly-scroll-rod-left \{\s*from \{ left: calc\(100% - 17px\); \}\s*to \{ left: -17px; \}/)
  assert.match(source, /\.ly-scroll-rod--left \{ left: -17px; animation: ly-scroll-rod-left 1\.55s/)
  assert.match(source, /@keyframes ly-scroll-rod-down \{\s*from \{ top: -17px; \}\s*to \{ top: calc\(100% - 5px\); \}/)
  assert.match(source, /\.ly-scroll-rod--bottom \{ top: calc\(100% - 5px\); animation: ly-scroll-rod-down 1\.55s/)
  assert.match(source, /className: 'ly-scroll-rod ly-scroll-rod--left'/)
  assert.match(source, /className: 'ly-scroll-rod ly-scroll-rod--right'/)
  assert.match(source, /className: 'ly-scroll-rod ly-scroll-rod--top'/)
  assert.match(source, /className: 'ly-scroll-rod ly-scroll-rod--bottom'/)
  assert.match(source, /\.ly-scroll-stage \{ position: relative; width: 100%; \}/)
  assert.match(source, /className: 'ly-scroll-stage', key: viewMode/)
  assert.match(source, /'data-mode': viewMode/)
  // Both reading modes and their navigation labels.
  assert.equal(zh['result.modeClassic'], '正阅')
  assert.equal(zh['result.modeVertical'], '竖阅')
  assert.equal(zh['result.scrollHint'], '自右向左 · 竖排阅卷')
  assert.equal(zh['result.scrollHintDown'], '自上而下 · 横排阅卷')
  assert.equal(zh['result.scrollUp'], '向上阅')
  assert.equal(zh['result.scrollDown'], '向下阅')
  assert.match(en['result.modeClassic'], /Classic/i)
  assert.match(en['result.modeVertical'], /Vertical/i)
  assert.match(en['result.scrollHintDown'], /top to bottom/i)
  assert.match(source, /role: 'group', 'aria-label': t\('result\.modeAria'\)/)
  assert.match(source, /'aria-pressed': viewMode === id/)
  assert.match(source, /onClick: \(\) => chooseMode\(id\)/)
  assert.match(source, /const backArrow = isDown \? '↑' : '←'/)
  assert.match(source, /const forwardArrow = isDown \? '↓' : '→'/)
  assert.match(source, /const backLabel = isDown \? t\('result\.scrollUp'\) : t\('result\.scrollPrev'\)/)
  assert.match(source, /const forwardLabel = isDown \? t\('result\.scrollDown'\) : t\('result\.scrollNext'\)/)
  assert.match(source, /t\(isDown \? 'result\.ruleDown' : 'result\.rule'\)/)
  assert.match(source, /if \(isDown\) \{\s*node\.scrollTop = 0\s*node\.scrollLeft = 0/)
  assert.match(source, /node\.scrollBy\(\{ top: direction \* Math\.max\(260, node\.clientHeight \* 0\.62\), behavior: 'smooth' \}\)/)
  assert.match(source, /\.ly-scroll-frame--down \.ly-scroll-viewport \{ overflow-x: hidden; overflow-y: auto; \}/)
  assert.match(source, /\.ly-scroll-frame--down \.ly-scroll-flow \{[^}]*writing-mode: horizontal-tb/)
  assert.match(source, /\.ly-scroll-frame--down \.ly-v-verdict \{[^}]*border-left:/)
  assert.match(source, /useEffect\(\(\) => \{\s*if \(!refocusModeRef\.current\) return/)
  // The reading-mode choice is remembered between openings and tabs.
  assert.equal(readScrollModePreference(), 'classic')
  writeScrollModePreference('down')
  assert.equal(readScrollModePreference(), 'down')
  writeScrollModePreference('nonsense')
  assert.equal(readScrollModePreference(), 'classic')
  assert.match(source, /'dsh-liuyao:scroll-mode:v1'/)
  // Aged ink must stay legible: readable Kaiti body and Songti headings, colour/texture only, no glyph-warping filter.
  assert.match(source, /font-family: "Songti SC"/)
  assert.match(source, /font-family: "Kaiti SC"/)
  assert.doesNotMatch(source, /Weibei SC|Baoli SC/)
  assert.match(source, /@supports \(\(-webkit-background-clip: text\) or \(background-clip: text\)\)/)
  assert.match(source, /background-clip: text/)
  assert.match(source, /-webkit-text-fill-color: transparent/)
  assert.match(source, /mix-blend-mode: multiply/)
  assert.match(source, /--ly-ink-tex:/)
  assert.match(source, /radial-gradient\(circle 1\.9px at 32% 38%, rgba\(220, 178, 112, 0\.52\)/)
  assert.doesNotMatch(source, /feTurbulence|feDisplacementMap|ly-scroll-ink-defs|--ly-ink-filter/)
  assert.doesNotMatch(source, /color: #6b0b12/)
  assert.doesNotMatch(source, /text-shadow: 0\.4px 0\.3px 0 rgba\(33, 11, 6, 0\.42\)/)
  assert.match(source, /repeating-linear-gradient\(87deg, transparent 0 118px, rgba\(86, 48, 12, 0\.08\)/)
  assert.match(source, /\.ly-v-title \{[^}]*color: #3c0c0a/)
  assert.match(source, /\.ly-v-p, \.ly-v-item \{[^}]*color: #2b110b/)
  // Existing tabs, close controls and stage mount are preserved.
  assert.match(source, /ly-scroll-tabs/)
  assert.match(source, /siblings\.length > 1/)
  assert.match(source, /onSelectReading/)
  assert.match(source, /aria-current': item\.id === reading\.id/)
  assert.match(source, /\.ly-v-title \{/)
  assert.match(source, /\.ly-v-verdict \{/)
  assert.match(source, /\.ly-scroll-rod--left|\.ly-scroll-rod \{/)
})

test('坛仪设置可选：模型、推理档、团队、通宝与声音；请求会携带已保存的自定义三仪', () => {
  const { loaded } = loadClient()
  const { pickEffort, selectionKey } = loaded.__test
  const entry = { efforts: [{ id: 'low' }, { id: 'high' }, { id: 'max' }], defaultEffort: 'high' }
  assert.equal(pickEffort(entry, 'low'), 'low')
  assert.equal(pickEffort(entry, 'not-supported'), 'max')
  assert.equal(pickEffort({ efforts: [], defaultEffort: null }, 'max'), null)
  assert.equal(selectionKey({ provider: 'a', model: 'b', reasoningEffort: 'max', team: true, name: 'ignored' }), 'a|b|max|1')
  assert.equal(selectionKey({ provider: 'a', model: 'b', reasoningEffort: null, team: false }), 'a|b||0')
  assert.match(source, /fetchWithTimeout\(`\$\{API\}\/options`/)
  assert.match(source, /function SettingsModal\(/)
  assert.match(source, /function SettingsForm\(/)
  assert.match(source, /h\(SettingsModal, \{/)
  assert.match(source, /selectionPayload/)
  assert.match(source, /\.\.\.\(selectionPayload === undefined \? \{\} : \{ selection: selectionPayload \}\)/)
  assert.match(source, /'aria-label': description,[\s\S]{0,60}'aria-haspopup': 'dialog'/)
  assert.match(source, /role: 'group', 'aria-label': t\('settings\.team'\)/)
  assert.match(source, /role: 'group', 'aria-label': t\('settings\.sound'\)/)
  assert.match(source, /role: 'group', 'aria-label': t\('settings\.coin'\)/)
  assert.match(source, /function CoinPreview\(\{ styleId, face, className \}\)/)
  assert.match(source, /coinStyleOf\(coinId\)\.id/)
  assert.match(source, /t\(style\.nameKey\)/)
  assert.match(source, /t\(selectedCoin\.noteKey\)/)
  assert.match(source, /onClick: restoreDefaults \}, t\('settings\.restore'\)/)
  assert.match(source, /t\('settings\.timeoutNote', \{ minutes: timeoutMinutes \}\)/)
  assert.match(source, /h\('optgroup', \{ key: group\.id, label: group\.label \}/)
  assert.match(source, /'settings\.teamOn': '启团队'/)
  assert.match(source, /'settings\.teamOff': '独参'/)
  assert.match(source, /'settings\.title': '推演之仪'/)
})

test('退款提示只出现一次：本地已读记录 + 只对含真实卦录的新退款首屏提示', () => {
  assert.match(source, /const SEEN_REFUNDS_KEY = 'dsh-liuyao:seen-refunds:v1'/)
  assert.match(source, /function readSeenRefunds\(\)/)
  assert.match(source, /function rememberRefund\(id\)/)
  assert.match(source, /const fresh = delivered\.filter\(refund => !seen\.has\(refund\.id\)\)/)
  assert.match(source, /for \(const refund of delivered\) rememberRefund\(refund\.id\)/)
  assert.match(source, /if \(fresh\.length > 0\) \{/)
  assert.match(source, /Array\.isArray\(refund\.progress\) && refund\.progress\.length > 0/)
  assert.match(source, /rememberRefund\(payload\.reading\.id\)/)
  assert.match(source, /rememberRefund\(id\)/)
  assert.match(source, /pendingFailureRef\.current = refund/)
  assert.match(source, /detail: failed\.error \|\| ''/)
})

test('第二轮审查回归：失败卦录可随时回看、首屏退款不被进行中卦遮挡、卷轴不被定时拉回', () => {
  const { loaded } = loadClient()
  const { zh, en } = loaded.__test
  assert.equal(zh['log.showFailed'], '前卦未成 · 观卦录')
  assert.equal(zh['log.hideFailed'], '收前卦之录')
  assert.match(en['log.showFailed'], /failed log/i)
  assert.match(source, /const \[failedLogOpen, setFailedLogOpen\] = useState\(false\)/)
  assert.match(source, /const failedProgress = noticeRefundProgress \|\| latestRefundProgress/)
  assert.match(source, /const hasNewerCompleted = hasNewerCompletedReading\(data\)/)
  assert.match(source, /const canShowFailedLog = data !== null && !busy && casting === null && failedProgress !== null && !hasNewerCompleted/)
  assert.match(source, /failedLogOpen && canShowFailedLog \? failedProgress : null/)
  assert.match(source, /if \(firstLoad && Array\.isArray\(payload\.refunds\) && payload\.refunds\.length > 0 && !hasNewerCompletedReading\(payload\)\)/)
  assert.doesNotMatch(source, /firstLoad && !payload\.active/)
  assert.match(source, /const dismissNotice = useCallback\(\(\) => \{ setNotice\(null\) \}, \[\]\)/)
  assert.match(source, /const \[failedLogOpen, setFailedLogOpen\]|setFailedLogOpen\(value => !value\)/)
  assert.match(source, /onClick: \(\) => setFailedLogOpen\(value => !value\)/)
  assert.match(source, /failedLogOpen \? t\('log\.hideFailed'\) : t\('log\.showFailed'\)/)
  assert.match(source, /setFailedLogOpen\(false\)/)
  assert.match(source, /setFailedLogOpen\(false\)\s+if \(askOpenRef\.current \|\| settingsOpenRef\.current\) setNotice\(\{ code: 'ready' \}\)/)
  assert.match(source, /durationMs: 1500/)
  assert.match(source, /fallMs: 420/)
  assert.match(source, /spinMs: 760/)
  assert.match(source, /settleMs: 1335/)
  assert.match(source, /holdMs: 820/)
  assert.match(source, /staggerMs: 80/)
  assert.match(source, /tossMs: 1740/)
  assert.doesNotMatch(source, /throw: 880/)
  assert.doesNotMatch(source, /setTimeout\(jump, 900\)/)
  assert.match(source, /const frame = window\.requestAnimationFrame\(jump\)/)
  assert.doesNotMatch(source, /modelSelectRef/)
  assert.match(source, /code === 'model_unavailable' \|\| code === 'agent_unavailable' \|\| code === 'internal'/)
  assert.match(source, /String\(params\.detail\)\.replace/)
  assert.match(source, /\.slice\(0, 260\)/)
  assert.match(source, /所选模型或推演档暂不可用/)
  assert.doesNotMatch(zh['ask.error.model_unavailable'], /Flash/)
})

test('前卦未成只在新成卦之前显示：较新的成功卦会隐藏旧失败卦录', () => {
  const { loaded } = loadClient()
  const { hasNewerCompletedReading } = loaded.__test
  const refund = { id: 'failed', completedAt: '2026-12-29T02:51:50.246Z', createdAt: '2026-12-29T02:49:31.048Z' }
  const completed = (completedAt) => ({ id: 'done', status: 'completed', createdAt: completedAt, completedAt })
  assert.equal(hasNewerCompletedReading(null), false)
  assert.equal(hasNewerCompletedReading({ today: [], refunds: [] }), false)
  assert.equal(hasNewerCompletedReading({ today: [], refunds: [refund] }), false)
  assert.equal(hasNewerCompletedReading({ today: [{ ...completed('2026-12-29T03:00:00.000Z'), status: 'running' }], refunds: [refund] }), false)
  assert.equal(hasNewerCompletedReading({ today: [completed('2026-12-29T03:00:00.000Z')], refunds: [refund] }), true)
  assert.equal(hasNewerCompletedReading({ today: [completed('2026-12-29T02:51:50.246Z')], refunds: [refund] }), false)
  assert.equal(hasNewerCompletedReading({ today: [completed('2026-12-29T02:00:00.000Z')], refunds: [refund] }), false, 'an older success must not hide a newer failure')
  assert.equal(hasNewerCompletedReading({ today: [completed('2026-12-29T03:00:00.000Z')], refunds: [{ ...refund, completedAt: '2026-12-29T04:00:00.000Z' }] }), false)
  assert.match(source, /function hasNewerCompletedReading\(data\)/)
  assert.match(source, /latestCompleted > latestRefund/)
})

function findNode(node, predicate) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findNode(child, predicate)
      if (found !== null) return found
    }
    return null
  }
  if (predicate(node)) return node
  if (node.children !== undefined) return findNode(node.children, predicate)
  return null
}

test('个人命参表单：三选一生辰、祖籍各级未知与海外、遮蔽净化与请求载荷', () => {
  const { loaded } = loadClient()
  const {
    defaultProfileForm, profileFormErrors, sanitizeProfileForm, buildProfilePayload,
    normalizeProfileForm, readStoredProfileForm, writeStoredProfileForm, PROFILE_STORAGE_KEY,
  } = loaded.__test
  assert.equal(PROFILE_STORAGE_KEY, 'dsh-liuyao:profile:v1')
  const json = value => JSON.parse(JSON.stringify(value))
  const empty = defaultProfileForm()
  assert.deepEqual(json(profileFormErrors(empty)), [])
  assert.equal(buildProfilePayload(empty), null)
  assert.equal(readStoredProfileForm().mode, 'none')
  assert.match(source, /const \[profileForm, setProfileForm\] = useState\(\(\) => readStoredProfileForm\(\)\)/)
  assert.match(source, /const profilePayload = buildProfilePayload\(profileForm\)/)
  assert.match(source, /\.\.\.\(profilePayload === null \? \{\} : \{ profile: profilePayload \}\)/)
  assert.match(source, /writeStoredProfileForm\(storedProfile\)/)

  const solar = sanitizeProfileForm({
    ...empty,
    mode: 'solar',
    solar: { date: '1994-05-06', time: '07:08' },
    originScope: 'domestic',
    origin: { province: ' 浙江 ', city: '嘉兴', county: '', township: ' 乌镇 ' },
    maskGender: false,
    gender: '女',
    maskName: false,
    name: ' 林青 ',
  })
  assert.deepEqual(json(buildProfilePayload(solar)), {
    birth: { kind: 'solar', date: '1994-05-06', time: '07:08' },
    origin: { scope: 'domestic', province: '浙江', city: '嘉兴', county: null, township: '乌镇' },
    gender: '女',
    name: '林青',
  })

  const lunar = sanitizeProfileForm({
    ...empty,
    mode: 'lunar',
    lunar: { year: '1994', month: '5', day: '8', leap: true, time: '23:59' },
    originScope: 'overseas',
    origin: { province: '不应保留', city: '', county: '', township: '' },
  })
  assert.deepEqual(json(buildProfilePayload(lunar)), {
    birth: { kind: 'lunar', year: 1994, month: 5, day: 8, leap: true, time: '23:59' },
    origin: { scope: 'overseas' },
    gender: null,
    name: null,
  })

  const ganzhi = sanitizeProfileForm({
    ...empty,
    mode: 'ganzhi',
    ganzhi: { year: '甲戌', month: '己巳', day: '丙申', hour: '壬辰', minute: '5' },
  })
  assert.deepEqual(json(buildProfilePayload(ganzhi).birth), { kind: 'ganzhi', year: '甲戌', month: '己巳', day: '丙申', hour: '壬辰', minute: 5 })
  assert.equal(buildProfilePayload({ ...ganzhi, ganzhi: { ...ganzhi.ganzhi, minute: '' } }).birth.minute, null)

  // Masking clears old drafts: only what is used gets serialized locally.
  const masked = sanitizeProfileForm({ ...solar, maskGender: true, maskName: true })
  assert.equal(masked.gender, '')
  assert.equal(masked.name, '')
  assert.deepEqual(json(masked.origin), { province: '浙江', city: '嘉兴', county: '', township: '乌镇' })
  assert.equal(masked.mode, 'solar')
  assert.deepEqual(json(masked.solar), { date: '1994-05-06', time: '07:08' })
  const raw = JSON.stringify(buildProfilePayload({ ...solar, maskGender: true, maskName: true }))
  assert.doesNotMatch(raw, /林青|女/)

  // Switching birth mode drops unselected drafts from storage.
  const switched = sanitizeProfileForm({ ...empty, mode: 'none', solar: { date: '1994-05-06', time: '07:08' } })
  assert.deepEqual(json(switched.solar), { date: '', time: '' })
  assert.equal(buildProfilePayload(switched), null)

  // Validation codes drive translated inline errors.
  assert.deepEqual(json(profileFormErrors({ ...empty, mode: 'solar' }).sort()), ['solarDate', 'solarTime'])
  assert.deepEqual(json(profileFormErrors({ ...empty, mode: 'lunar', lunar: { year: '1800', month: '13', day: '31', leap: false, time: '08:00' } })), ['lunarDate'])
  assert.deepEqual(json(profileFormErrors({ ...empty, mode: 'ganzhi', ganzhi: { year: '甲子', month: '甲子', day: '甲子', hour: '', minute: '60' } }).sort()), ['ganzhiMinute', 'ganzhiPillars'])
  assert.deepEqual(json(profileFormErrors({ ...empty, maskGender: false, maskName: false })), ['gender', 'name'])
  assert.deepEqual(json(profileFormErrors({ ...empty, originScope: 'domestic', origin: { province: '乡'.repeat(41), city: '', county: '', township: '' } })), ['origin'])
  assert.equal(buildProfilePayload({ ...empty, mode: 'solar' }), null)

  // Form persistence round-trips; corrupt/incomplete stored drafts fall back to empty.
  writeStoredProfileForm(solar)
  const reread = readStoredProfileForm()
  assert.deepEqual(json(reread), json(sanitizeProfileForm(solar)))
  assert.equal(normalizeProfileForm(null).mode, 'none')
  assert.match(source, /\.\.\.\(profilePayload === null \? \{\} : \{ profile: profilePayload \}\)/)
  assert.match(source, /function ProfileSettingsFields/)
  assert.match(source, /h\('select', \{\s*className: 'ly-select ly-select--compact ly-profile-gender'/)
  assert.match(source, /'aria-label': t\('profile\.birth'\)/)
})

test('每日铃铛几何与物理：左拉自由、右拉受边缘限制，释放后阻尼摆动最终停稳', () => {
  const { loaded } = loadClient()
  const { DAILY_BELL, dailyRightLimit, clampBellAngle, stepBell, normalizeDailyState } = loaded.__test
  assert.equal(DAILY_BELL.pivotX, 122)
  assert.ok(DAILY_BELL.maxLeft > 1.3)
  const generous = dailyRightLimit(1000, 2000)
  const tight = dailyRightLimit(1320, 1440)
  assert.ok(tight < generous)
  assert.ok(tight < 0.8, `right edge should limit the pull, got ${tight}`)
  assert.ok(generous > tight)
  assert.ok(Math.abs(generous - Math.asin(0.9)) < 1e-9)
  assert.equal(dailyRightLimit(1500, 1440), 0.12)
  assert.equal(clampBellAngle(-3, 0.5), -DAILY_BELL.maxLeft)
  assert.equal(clampBellAngle(3, 0.5), 0.5)

  // Right wall: an energetic swing touches the screen-edge limit and rebounds.
  let angle = 0.32; let omega = 2.6; let hit = null
  for (let i = 0; i < 240 && hit === null; i += 1) {
    const result = stepBell(angle, omega, 1 / 120, 0.42)
    angle = result.angle; omega = result.omega; hit = result.hit
  }
  assert.equal(hit, 'right')
  assert.ok(omega <= 0, 'the bell reverses direction at the right limit')
  assert.ok(angle <= 0.42 + 1e-9)

  // Natural damped swing from the far left crosses the middle several times and dies down.
  angle = -1.25; omega = 0.35
  let crossings = 0; let previous = angle
  for (let i = 0; i < 1200; i += 1) {
    const result = stepBell(angle, omega, 1 / 120, 0.6)
    angle = result.angle; omega = result.omega
    if (previous !== 0 && Math.sign(previous) !== Math.sign(angle)) crossings += 1
    previous = angle
  }
  assert.ok(crossings >= 4, `expected several swings, got ${crossings}`)
  assert.ok(Math.hypot(angle, omega / DAILY_BELL.omega0) < 0.06, 'the damped pendulum must come to rest')
  assert.equal(normalizeDailyState({ stage: 'nonsense' }), null)
  assert.equal(normalizeDailyState({ stage: 'sealed' }).stage, 'sealed')
})

test('每日铃铛结构：红绳折叠、拖动/惯性、铃响、收绳开盒、解字印记与竖向窄卷轴', () => {
  const { loaded } = loadClient()
  const { zh, en } = loaded.__test
  for (const key of ['daily.title', 'daily.unsealedHint', 'daily.tooLate', 'daily.alreadyDone', 'daily.pullHint', 'daily.stampAria', 'daily.scrollTitle', 'daily.scrollKicker', 'daily.drawFailed', 'daily.untieFailed']) {
    assert.ok(zh[key], `missing zh.${key}`)
    assert.ok(en[key], `missing en.${key}`)
  }
  for (const key of ['profile.title', 'profile.origin', 'profile.birthGanzhi', 'profile.birthLunar', 'profile.birthSolar', 'profile.mask', 'profile.privacy', 'profile.error.ganzhiPillars']) {
    assert.ok(zh[key], `missing zh.${key}`)
    assert.ok(en[key], `missing en.${key}`)
  }
  assert.match(zh['daily.unsealedHint'], /红绳已解.*上午.*午时.*重新系住/)
  assert.match(zh['daily.tooLate'], /吉时已过，今日不可求运势/)
  assert.match(zh['daily.alreadyDone'], /明日请早.*解.*重阅/)
  assert.match(zh['profile.lead'], /三选一.*分钟.*未知.*海外/)
  assert.equal(zh['daily.stampChar'], '解')

  assert.match(source, /function DailyBell\(/)
  assert.match(source, /function DailyScroll\(/)
  assert.match(source, /h\(DailyBell, \{ t, soundEnabled, initialDaily: data\.daily \}\)/)
  assert.match(source, /requestDaily\('\/daily\/untie', 'POST'\)/)
  assert.match(source, /requestDaily\('\/daily\/draw', 'POST'\)/)
  assert.match(source, /requestDaily\('\/daily', 'GET'\)/)
  assert.match(source, /window\.setInterval\(\(\) => \{[\s\S]*?refreshDaily\(\{ notify: true \}\)[\s\S]*?\}, 20000\)/)
  assert.match(source, /className: 'ly-daily-folded'/)
  assert.match(source, /className: `ly-daily-bell\$\{phase === 'dragging' \? ' is-grabbing' : ''\}`/)
  assert.match(source, /onPointerDown: onBellPointerDown/)
  assert.match(source, /setPointerCapture\?\.\(event\.pointerId\)/)
  assert.match(source, /const nextAngle = clampBellAngle\(raw, drag\.rightLimit\)/)
  assert.match(source, /stepBell\(angleRef\.current, omegaRef\.current, dt \/ 2, rightLimit\)/)
  assert.match(source, /playBell\(soundRef\.current, 0\.24, 0\.3\)/)
  assert.match(source, /playBell\(soundRef\.current, 0\.2, 0\.2\)/)
  assert.match(source, /dailyBellHits/)
  assert.match(source, /const bell = \[/)
  assert.match(source, /className: 'ly-daily-lid-inner'/)
  assert.match(source, /className: 'ly-daily-stamp', 'aria-hidden': 'true' \}, t\('daily\.stampChar'\)/)
  assert.match(source, /writing-mode: vertical-rl/)
  assert.match(source, /\.ly-daily-scroll-rod--top/)
  assert.match(source, /\.ly-daily-scroll-rod--bottom/)
  assert.match(source, /'data-daily-scroll': ''/)
  assert.match(source, /event\.key === 'Escape'/)
  assert.match(source, /pointerdown', onPointerDownOutside, true/)
  assert.match(source, /onClick: onStampClick/)
  assert.match(source, /className: 'ly-daily-box-mouth'/)
  assert.match(source, /is-open .ly-daily-lid-inner\{ opacity: 1; visibility: visible; pointer-events: auto; \}|\.ly-daily-box\.is-open \.ly-daily-lid-inner \{ opacity: 1; visibility: visible; pointer-events: auto; \}/)
  assert.match(source, /const bellAria = t\('daily\.bellAria', \{ state: stageLabel \}\)/)
  assert.match(source, /finally \{\s*untieBusyRef\.current = false/)
  assert.match(source, /phaseRef\.current !== 'idle'/)
  assert.match(source, /className: 'ly-top-right'/)
  assert.match(source, /\.ly-topbar \{|\.ly-top-right \{/)
  assert.match(source, /@media \(max-width: 860px\) \{[\s\S]*?\.ly-daily \{ position: relative; top: auto; right: auto;/)
})
