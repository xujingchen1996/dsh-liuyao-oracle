/** Same-origin JSON routes under /liuyao-api. Authentication is enforced by the Host web server. */
import { LiuyaoError, statusForCode } from './errors.js'

export const API_PREFIX = '/liuyao-api'
const ACTION_HEADER = 'x-liuyao-action'
const MAX_BODY_BYTES = 16 * 1024

function sendJson(res, status, value, extraHeaders = {}) {
  if (res.writableEnded) return
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  })
  res.end(JSON.stringify(value))
}

function sendFailure(res, status, code, message, extraHeaders = {}) {
  sendJson(res, status, { ok: false, error: { code, message } }, extraHeaders)
}

/** Read one bounded UTF-8 JSON object body. */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    let settled = false
    const chunks = []
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    if (!req || typeof req.on !== 'function') {
      fail(new LiuyaoError('invalid_request', '请求体不可读取'))
      return
    }
    req.on('data', (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        fail(new LiuyaoError('payload_too_large', '请求内容过长'))
        return
      }
      chunks.push(chunk)
    })
    req.on('error', () => fail(new LiuyaoError('invalid_request', '请求体读取失败')))
    req.on('end', () => {
      if (settled) return
      settled = true
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (raw.length === 0) {
        reject(new LiuyaoError('invalid_request', '请求体不能为空'))
        return
      }
      let parsed
      try {
        parsed = JSON.parse(raw)
      } catch {
        reject(new LiuyaoError('invalid_request', '请求体不是有效的 JSON'))
        return
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        reject(new LiuyaoError('invalid_request', '请求体必须是 JSON 对象'))
        return
      }
      resolve(parsed)
    })
  })
}

/**
 * Build the Node request handler registered on the Host web server.
 * Mutating requests must be JSON with the plugin's custom same-origin header.
 */
export function createHttpHandler(service, logger = console) {
  return async function handleLiuyaoRequest(req, res) {
    try {
      const method = String(req.method ?? '').toUpperCase()
      const url = new URL(req.url ?? '/', 'http://localhost')
      const pathname = url.pathname

      if (pathname === `${API_PREFIX}/state`) {
        if (method !== 'GET') {
          sendFailure(res, 405, 'method_not_allowed', '请使用 GET 请求', { allow: 'GET' })
          return
        }
        sendJson(res, 200, { ok: true, ...service.state() })
        return
      }

      if (pathname === `${API_PREFIX}/options`) {
        if (method !== 'GET') {
          sendFailure(res, 405, 'method_not_allowed', '请使用 GET 请求', { allow: 'GET' })
          return
        }
        sendJson(res, 200, { ok: true, ...(await service.modelOptions()) })
        return
      }

      if (pathname === `${API_PREFIX}/daily`) {
        if (method !== 'GET') {
          sendFailure(res, 405, 'method_not_allowed', '请使用 GET 请求', { allow: 'GET' })
          return
        }
        sendJson(res, 200, { ok: true, daily: service.dailyStatus() })
        return
      }

      if (pathname === `${API_PREFIX}/daily/untie` || pathname === `${API_PREFIX}/daily/draw`) {
        if (method !== 'POST') {
          sendFailure(res, 405, 'method_not_allowed', '请使用 POST 请求', { allow: 'POST' })
          return
        }
        if (String(req.headers?.[ACTION_HEADER] ?? '') !== '1') {
          sendFailure(res, 403, 'forbidden', '缺少同源请求标识')
          return
        }
        const daily = pathname.endsWith('/untie') ? service.untieDaily() : service.drawDaily()
        sendJson(res, 200, { ok: true, daily })
        return
      }

      if (pathname === `${API_PREFIX}/readings`) {
        if (method !== 'POST') {
          sendFailure(res, 405, 'method_not_allowed', '请使用 POST 请求', { allow: 'POST' })
          return
        }
        if (String(req.headers?.[ACTION_HEADER] ?? '') !== '1') {
          sendFailure(res, 403, 'forbidden', '缺少同源请求标识')
          return
        }
        let body
        try {
          body = await readJsonBody(req)
        } catch (error) {
          if (error instanceof LiuyaoError) {
            sendFailure(res, statusForCode(error.code), error.code, error.message)
            return
          }
          throw error
        }
        const reading = await service.startReading({
          question: body.question,
          requestId: body.requestId,
          selection: body.selection,
          profile: body.profile,
        })
        sendJson(res, 202, { ok: true, reading })
        return
      }

      const readingMatch = /^\/liuyao-api\/readings\/([A-Za-z0-9_-]{1,150})$/.exec(pathname)
      if (readingMatch !== null) {
        if (method !== 'GET') {
          sendFailure(res, 405, 'method_not_allowed', '请使用 GET 请求', { allow: 'GET' })
          return
        }
        sendJson(res, 200, { ok: true, reading: service.getReading(readingMatch[1]) })
        return
      }

      sendFailure(res, 404, 'not_found', '接口不存在')
    } catch (error) {
      if (error instanceof LiuyaoError) {
        sendFailure(res, statusForCode(error.code), error.code, error.message)
        return
      }
      logger.error?.(`[dsh-liuyao] request failed: ${String(error?.stack ?? error)}`)
      if (!res.writableEnded) sendFailure(res, 500, 'internal', '卦盘服务暂时不可用')
    }
  }
}
