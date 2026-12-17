import { apiUrl } from '../config'
import type { ApiErrorBody, ApiErrorType, ExpectedField } from './types'

/** Error raised for any non-2xx REST response. */
export class GuacamoleApiError extends Error {
  readonly httpStatus: number
  readonly type: ApiErrorType
  readonly expected: ExpectedField[]
  readonly statusCode: number | null

  constructor(httpStatus: number, body: Partial<ApiErrorBody>) {
    super(body.message || `Request failed (HTTP ${httpStatus})`)
    this.name = 'GuacamoleApiError'
    this.httpStatus = httpStatus
    this.type = body.type ?? (httpStatus === 404 ? 'NOT_FOUND' : 'INTERNAL_ERROR')
    this.expected = body.expected ?? []
    this.statusCode = body.statusCode ?? null
  }

  /** True when the failure means the session token is no longer usable. */
  get isAuthFailure(): boolean {
    return this.type === 'INVALID_CREDENTIALS' || this.httpStatus === 401
  }
}

type TokenGetter = () => string | null
type AuthLostHandler = () => void

let getToken: TokenGetter = () => null
let onAuthLost: AuthLostHandler = () => {}

/** Wire the HTTP layer to the auth store (called once by AuthProvider). */
export function configureHttp(options: { getToken: TokenGetter; onAuthLost: AuthLostHandler }) {
  getToken = options.getToken
  onAuthLost = options.onAuthLost
}

export function currentToken(): string | null {
  return getToken()
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  query?: Record<string, string | string[] | undefined>
  /** JSON body. */
  json?: unknown
  /** application/x-www-form-urlencoded body. */
  form?: Record<string, string>
  /** Optional custom HTTP headers. */
  headers?: Record<string, string>
  signal?: AbortSignal
  /** Explicit token to use instead of the current session token. */
  token?: string | null
  /** Skip auth-lost handling (used by the login flow itself). */
  silentAuth?: boolean
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', query, json, form, headers: extraHeaders, signal, silentAuth } = options
  const token = options.token === undefined ? getToken() : options.token

  const url = new URL(apiUrl(path), window.location.href)
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue
      for (const v of Array.isArray(value) ? value : [value]) url.searchParams.append(key, v)
    }
  }

  const headers: Record<string, string> = { ...(extraHeaders ?? {}), Accept: 'application/json' }
  if (token) headers['Guacamole-Token'] = token

  let body: BodyInit | undefined
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(json)
  } else if (form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded'
    body = new URLSearchParams(form).toString()
  }

  let response: Response
  try {
    response = await fetch(url, { method, headers, body, signal, credentials: 'same-origin' })
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err
    throw new GuacamoleApiError(0, {
      type: 'INTERNAL_ERROR',
      message: 'Unable to reach the Guacamole server. Check your network connection.',
    })
  }

  if (response.status === 204) return undefined as T

  const text = await response.text()
  const data = text ? safeJson(text) : undefined

  if (!response.ok) {
    const error = new GuacamoleApiError(response.status, (data as Partial<ApiErrorBody>) ?? {})
    // A previously valid token was rejected: the session expired or was revoked.
    if (!silentAuth && token && (error.isAuthFailure || error.type === 'PERMISSION_DENIED')) {
      onAuthLostCheck(token)
    }
    throw error
  }

  return data as T
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/**
 * PERMISSION_DENIED is returned both for expired tokens and for genuinely
 * forbidden operations. Confirm by re-validating the token before logging out.
 */
let checking: Promise<void> | null = null
function onAuthLostCheck(token: string) {
  if (checking) return
  checking = request('tokens', { method: 'POST', form: { token }, token: null, silentAuth: true })
    .then(() => undefined)
    .catch((err: unknown) => {
      if (err instanceof GuacamoleApiError && err.httpStatus !== 0 && getToken() === token) onAuthLost()
    })
    .finally(() => {
      checking = null
    })
}
