/**
 * Identifies what a client page connects to. Encoded into the URL as
 * base64url("<id>\0<type>\0<dataSource>"), compatible with the legacy UI's
 * ClientIdentifier (which used standard base64).
 */
export type ClientType = 'c' | 'g' | 'a'

export const ClientTypes = {
  CONNECTION: 'c',
  CONNECTION_GROUP: 'g',
  ACTIVE_CONNECTION: 'a',
} as const satisfies Record<string, ClientType>

export interface ClientIdentifier {
  id: string
  type: ClientType
  dataSource: string
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  bytes.forEach((b) => (binary += String.fromCharCode(b)))
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(value: string): string {
  let b64 = value.replace(/-/g, '+').replace(/_/g, '/')
  while (b64.length % 4) b64 += '='
  const binary = atob(b64)
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

export function encodeClientId(identifier: ClientIdentifier): string {
  return toBase64Url([identifier.id, identifier.type, identifier.dataSource].join('\0'))
}

export function decodeClientId(value: string): ClientIdentifier | null {
  try {
    const [id, type, dataSource] = fromBase64Url(decodeURIComponent(value)).split('\0')
    if (!id || !dataSource || !['c', 'g', 'a'].includes(type)) return null
    return { id, type: type as ClientType, dataSource }
  } catch {
    return null
  }
}

export function clientPath(identifier: ClientIdentifier): string {
  return `/client/${encodeClientId(identifier)}`
}
