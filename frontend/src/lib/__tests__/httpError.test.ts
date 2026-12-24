import { describe, expect, it } from 'vitest'
import { GuacamoleApiError } from '../../api/http'

describe('GuacamoleApiError', () => {
  it('classifies auth failures and rate-limit errors accurately', () => {
    const unauth = new GuacamoleApiError(401, { message: 'Session expired' })
    expect(unauth.isAuthFailure).toBe(true)

    const badCreds = new GuacamoleApiError(403, {
      type: 'INVALID_CREDENTIALS',
      message: 'Invalid login',
    })
    expect(badCreds.isAuthFailure).toBe(true)

    const rateLimited = new GuacamoleApiError(429, {
      type: 'INTERNAL_ERROR',
      message: 'Too many requests',
    })
    expect(rateLimited.isAuthFailure).toBe(false)
    expect(rateLimited.httpStatus).toBe(429)

    const missing = new GuacamoleApiError(404, {})
    expect(missing.type).toBe('NOT_FOUND')
    expect(missing.isAuthFailure).toBe(false)
  })
})
