import { describe, expect, it } from 'vitest'
import { decodeClientId, encodeClientId, clientPath } from '../clientIdentifier'
import { escapeCsvCell } from '../csv'

describe('csv & clientIdentifier helpers', () => {
  it('neutralizes spreadsheet formula injection and applies RFC 4180 quoting', () => {
    expect(escapeCsvCell('=CMD|calc!A0')).toBe(`"'=CMD|calc!A0"`)
    expect(escapeCsvCell('+1+1')).toBe(`"'+1+1"`)
    expect(escapeCsvCell('-2+3')).toBe(`"'-2+3"`)
    expect(escapeCsvCell('@SUM(A1:A2)')).toBe(`"'@SUM(A1:A2)"`)
    expect(escapeCsvCell('plain, "quoted"')).toBe(`"plain, ""quoted"""`)
    expect(escapeCsvCell('safe')).toBe('safe')
    expect(escapeCsvCell(null)).toBe('')
  })

  it('roundtrips valid client identifiers and rejects malformed tokens', () => {
    const id = { id: '42', type: 'c' as const, dataSource: 'postgresql' }
    const encoded = encodeClientId(id)
    expect(decodeClientId(encoded)).toEqual(id)
    expect(clientPath(id)).toBe(`/client/${encoded}`)
    expect(decodeClientId('not-valid-base64!!!')).toBeNull()
    expect(decodeClientId(btoa('only-one-part'))).toBeNull()
  })
})
