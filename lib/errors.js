/** Error codes shared by the Liuyao service and its same-origin HTTP API. */
export const ERROR_STATUS = Object.freeze({
  invalid_question: 400,
  invalid_request: 400,
  forbidden: 403,
  not_found: 404,
  method_not_allowed: 405,
  payload_too_large: 413,
  busy: 409,
  too_late: 409,
  not_untied: 409,
  quota_exhausted: 429,
  model_unavailable: 503,
  agent_unavailable: 503,
  internal: 500,
})

/** A user-presentable domain failure with a stable machine code. */
export class LiuyaoError extends Error {
  /**
   * @param {keyof typeof ERROR_STATUS | string} code stable API error code.
   * @param {string} message human-readable fallback detail.
   */
  constructor(code, message) {
    super(message)
    this.name = 'LiuyaoError'
    this.code = code
  }
}

/** HTTP status for one known error code. */
export function statusForCode(code) {
  return ERROR_STATUS[code] ?? 500
}
