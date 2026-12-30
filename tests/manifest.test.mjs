import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = relative => readFileSync(path.join(root, relative), 'utf8')
const pkg = JSON.parse(read('package.json'))

test('package.json 清单、导出与文件列表完整', () => {
  assert.equal(pkg.name, '@local/dsh-liuyao-oracle')
  assert.equal(pkg.private, undefined)
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.version, '1.4.0')
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.author, 'Jingchen Xu')
  assert.equal(pkg.engines.dsh, '^0.4.0-rc.1')
  assert.equal(pkg.repository.url, 'https://github.com/xujingchen1996/dsh-liuyao-oracle.git')
  assert.equal(pkg.homepage, 'https://github.com/xujingchen1996/dsh-liuyao-oracle#readme')
  assert.equal(pkg.bugs.url, 'https://github.com/xujingchen1996/dsh-liuyao-oracle/issues')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.dsh.client.immediately, true)
  assert.deepEqual(pkg.dsh.client.inject, [
    '@deepseek-ai/dsh-client-ui-sidebar',
    '@deepseek-ai/dsh-client-ui-layout',
  ])
  assert.equal(pkg.exports['.'], './index.js')
  assert.equal(pkg.exports['./client'], './client.js')
  assert.equal(pkg.exports['./icon'], './icon.svg')
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  assert.equal(pkg.exports['./package.json'], './package.json')
  for (const required of ['index.js', 'client.js', 'lib', 'assets/coins', 'scripts/embed-coin-assets.mjs', 'cordis.patch.yml', 'locale/*.json', 'icon.svg', 'LICENSE', 'README.md']) {
    assert.ok(pkg.files.includes(required), `files must include ${required}`)
  }
  for (const relative of ['index.js', 'client.js', 'cordis.patch.yml', 'icon.svg', 'LICENSE', 'README.md', 'locale/zh.json', 'locale/en.json', 'lib/hexagrams.js', 'lib/store.js', 'lib/oracle.js', 'lib/http.js', 'lib/errors.js', 'lib/profile.js', 'lib/daily-signs.js', 'scripts/embed-coin-assets.mjs']) {
    assert.ok(existsSync(path.join(root, relative)), `missing ${relative}`)
  }
  assert.match(read('LICENSE'), /^MIT License\n\nCopyright \(c\) 2026 Jingchen Xu/)
  assert.match(pkg.scripts.test, /node --test tests\/\*\.test\.mjs/)
  assert.match(pkg.scripts.check, /node --check client\.js/)
})

test('所有 JSON 文件为 2 空格缩进、无尾随空白且以换行结束', () => {
  for (const relative of ['package.json', 'locale/zh.json', 'locale/en.json']) {
    const raw = read(relative)
    assert.ok(raw.endsWith('\n'), `${relative} must end with a newline`)
    assert.doesNotMatch(raw, /[ \t]+\n/, `${relative} has trailing whitespace`)
    assert.doesNotMatch(raw, /\t/, `${relative} must not contain tabs`)
    const parsed = JSON.parse(raw)
    assert.equal(raw, `${JSON.stringify(parsed, null, 2)}\n`, `${relative} must be 2-space formatted JSON`)
  }
})

test('插件管理元数据在中英文下都完整且不声明缺失的详情图', () => {
  for (const locale of ['zh', 'en']) {
    const data = JSON.parse(read(`locale/${locale}.json`))
    assert.equal(typeof data.meta.title, 'string')
    assert.ok(data.meta.title.length > 0)
    assert.equal(typeof data.meta.description, 'string')
    assert.ok(data.meta.description.length > 40)
    assert.equal(data.meta.detail, undefined, 'no detail image is declared, so the README fallback is used')
    assert.equal(data.meta.icon, undefined)
    assert.equal(Object.keys(data).length, 1)
    assert.equal(Object.keys(data.meta).sort().join(','), 'description,title')
  }
  assert.equal(JSON.parse(read('locale/zh.json')).meta.title, '六爻占卜')
  assert.match(JSON.parse(read('locale/zh.json')).meta.description, /更多/)
  assert.match(JSON.parse(read('locale/zh.json')).meta.description, /每日限三卦/)
  assert.match(JSON.parse(read('locale/zh.json')).meta.description, /Flash 模型、Max 推理和智能体团队协作/)
  assert.match(JSON.parse(read('locale/zh.json')).meta.description, /金卷/)
  assert.match(JSON.parse(read('locale/zh.json')).meta.description, /改选模型/)
  assert.match(JSON.parse(read('locale/zh.json')).meta.description, /通宝/)
  assert.match(JSON.parse(read('locale/zh.json')).meta.description, /落盘/)
  assert.match(JSON.parse(read('locale/zh.json')).meta.description, /个人命参/)
  assert.match(JSON.parse(read('locale/zh.json')).meta.description, /铃铛/)
  assert.match(JSON.parse(read('locale/zh.json')).meta.description, /64 签/)
  assert.match(JSON.parse(read('locale/zh.json')).meta.description, /不调用模型/)
  assert.match(JSON.parse(read('locale/en.json')).meta.description, /personal context/i)
  assert.match(JSON.parse(read('locale/en.json')).meta.description, /64-sign deck/i)
  assert.match(JSON.parse(read('locale/en.json')).meta.description, /no model call/i)
  assert.doesNotMatch(JSON.parse(read('locale/zh.json')).meta.description, /龟甲/)
  assert.doesNotMatch(JSON.parse(read('locale/en.json')).meta.description, /tortoise/i)
  assert.match(JSON.parse(read('locale/en.json')).meta.description, /three readings per day/)
  assert.match(JSON.parse(read('locale/zh.json')).meta.description, /~\/\.dsh\/state\/liuyao/)
})

test('原创 SVG 图标可解码、体积极小，且不含脚本、样式或外链', () => {
  const icon = read('icon.svg')
  const bytes = statSync(path.join(root, 'icon.svg')).size
  assert.ok(bytes > 300 && bytes < 256 * 1024, `unexpected icon size ${bytes}`)
  assert.match(icon, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="36" height="36" viewBox="0 0 36 36"/)
  assert.match(icon, /<\/svg>\s*$/)
  assert.doesNotMatch(icon, /<script|<style|\son\w+\s*=|foreignObject|<image|xlink:href|href=/i)
  assert.doesNotMatch(icon, /<text\b/i)
  // Every linear gradient reference resolves to a definition in the same file.
  const ids = [...icon.matchAll(/\bid="([^"]+)"/g)].map(match => match[1])
  assert.equal(new Set(ids).size, ids.length)
  for (const match of icon.matchAll(/url\(#([^)]+)\)/g)) assert.ok(ids.includes(match[1]), `unresolved paint ${match[1]}`)
})

test('十二张通宝币面为有效 WebP，并与客户端内嵌的数据 URI 完全一致', () => {
  const source = read('client.js')
  assert.match(source, /\/\* COIN_ASSETS_START \*\//)
  assert.match(source, /\/\* COIN_ASSETS_END \*\//)
  const match = source.match(/const COIN_ASSETS = (\{[^\n]+\})\n    \/\* COIN_ASSETS_END \*\//)
  assert.ok(match, 'COIN_ASSETS must be a single-line JSON object emitted by the embed script')
  const embedded = JSON.parse(match[1])
  const ids = ['qianlong', 'kangxi', 'shunzhi', 'yongzheng', 'jiaqing', 'chuang']
  assert.deepEqual(Object.keys(embedded).sort(), [...ids].sort())
  let total = 0
  for (const id of ids) {
    for (const face of ['front', 'back']) {
      const raw = readFileSync(path.join(root, 'assets', 'coins', `${id}-${face}.webp`))
      assert.equal(raw.toString('ascii', 0, 4), 'RIFF', `${id}-${face} must be RIFF`)
      assert.equal(raw.toString('ascii', 8, 12), 'WEBP', `${id}-${face} must be WebP`)
      assert.ok(raw.length > 8 * 1024 && raw.length < 80 * 1024, `${id}-${face} has unexpected size ${raw.length}`)
      assert.equal(embedded[id][face], `data:image/webp;base64,${raw.toString('base64')}`, `${id}-${face} embedded data is stale; rerun scripts/embed-coin-assets.mjs`)
      total += raw.length
    }
  }
  assert.ok(total > 150 * 1024, 'the coin assets should be real images rather than placeholders')
})

test('cordis.patch.yml 结构有效：挂载宿主入口与账户默认模型策略，不预设固定面板', (t) => {
  let yaml = null
  try {
    const installDir = process.env.DSH_INSTALL_DIR || '/opt/homebrew/lib/node_modules/@deepseek-ai/dsh'
    const requireFromDsh = createRequire(path.join(installDir, 'package.json'))
    yaml = requireFromDsh('js-yaml')
  } catch {
    yaml = null
  }
  if (yaml === null) {
    t.skip('js-yaml is only resolvable from a local DSH installation')
    return
  }
  const raw = read('cordis.patch.yml')
  assert.ok(raw.endsWith('\n'))
  assert.doesNotMatch(raw, /[ \t]+\n/)
  assert.doesNotMatch(raw, /\t/)
  const parsed = yaml.load(raw)
  assert.ok(Array.isArray(parsed))
  const inserted = parsed.flatMap(entry => Array.isArray(entry.insert) ? entry.insert : [])
  assert.equal(inserted.length, 1)
  const row = inserted[0]
  assert.equal(row.id, 'liuyao-oracle')
  assert.equal(row.name, pkg.name)
  assert.equal(row.config.timeZone, 'Asia/Shanghai')
  assert.equal(row.config.dailyLimit, 3)
  assert.equal(row.config.reasoningEffort, 'max')
  assert.equal(row.config.agentPreset, 'standard')
  assert.equal(row.config.provider, undefined, 'account default provider must remain live')
  assert.equal(row.config.model, undefined, 'account default model must remain live')
  // A bare package row is inert; the profile bundle registry selects the bundle patch.
  assert.equal(parsed.length, 1)
})

test('README 只链接存在的本地资源，并记录安装、数据与限制', () => {
  const readme = read('README.md')
  for (const match of readme.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    const target = match[1]
    if (/^[a-z]+:/i.test(target) || target.startsWith('#')) continue
    assert.ok(existsSync(path.resolve(root, target)), `README link target does not exist: ${target}`)
  }
  for (const phrase of ['更多', '起卦问事', '智能体团队', '每日三卦', '不会渲染聊天输入框', '~/\.dsh/state/liuyao', '从 GitHub 安装', 'dsh plugin --profile web add github:xujingchen1996/dsh-liuyao-oracle', 'MIT', '个人命参', '每日快速求签', '本地原创 64 签', '不调用模型', '12:00:00', '1\.4\.0']) {
    assert.match(readme, new RegExp(phrase))
  }
  for (const match of readme.matchAll(/https?:\/\/[^\s)>"]+/g)) {
    assert.match(match[0], /^https:\/\/github\.com\/xujingchen1996\/dsh-liuyao-oracle(?:#|\/|$)/, `README contains an unexpected external URL: ${match[0]}`)
  }
})
