// Run after replacing files in assets/coins to refresh the data URIs inside client.js.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const clientFile = path.join(root, 'client.js')
const startMarker = '    /* COIN_ASSETS_START */'
const endMarker = '    /* COIN_ASSETS_END */'
const styleIds = ['qianlong', 'kangxi', 'shunzhi', 'yongzheng', 'jiaqing', 'chuang']
const assets = {}
for (const id of styleIds) {
  assets[id] = {}
  for (const face of ['front', 'back']) {
    const file = path.join(root, 'assets', 'coins', `${id}-${face}.webp`)
    assets[id][face] = `data:image/webp;base64,${fs.readFileSync(file).toString('base64')}`
  }
}
const block = [
  startMarker,
  '    /** Public-domain historical coin faces and the personal Chuang/T coin, embedded so the ritual works offline. */',
  `    const COIN_ASSETS = ${JSON.stringify(assets)}`,
  endMarker,
].join('\n')
const source = fs.readFileSync(clientFile, 'utf8')
let next
if (source.includes(startMarker) && source.includes(endMarker)) {
  const a = source.indexOf(startMarker)
  const b = source.indexOf(endMarker) + endMarker.length
  next = source.slice(0, a) + block + source.slice(b)
} else {
  const anchor = "    const API = '/liuyao-api'\n"
  const at = source.indexOf(anchor)
  if (at < 0) throw new Error('API anchor missing in client.js')
  next = source.slice(0, at + anchor.length) + '\n' + block + '\n' + source.slice(at + anchor.length)
}
fs.writeFileSync(clientFile, next)
console.log(`embedded ${styleIds.length * 2} coin faces, client.js is ${fs.statSync(clientFile).size} bytes`)
