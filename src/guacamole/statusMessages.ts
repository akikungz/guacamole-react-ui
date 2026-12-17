/**
 * Guacamole protocol status codes, human-readable messages, and the subsets
 * of codes that warrant automatic reconnection (matching guacamole-client 1.6).
 */

const CLIENT_MESSAGES: Record<number, string> = {
  0x0201: 'This connection was closed because the server is busy. Wait a moment and try again.',
  0x0202: 'The remote server took too long to respond and the connection was closed.',
  0x0203: 'The remote server encountered an error and closed the connection.',
  0x0207: 'The remote server is currently unreachable.',
  0x0208: 'The remote server is currently unavailable.',
  0x0209: 'The connection was closed because it conflicts with another session.',
  0x020a: 'The connection was closed due to inactivity.',
  0x020b: 'The remote server forcibly closed the connection.',
  0x0301: 'Log in to the remote host failed. Reconnect and try again.',
  0x0303: 'The remote server denied access to this connection.',
  0x0308: 'No response was received from your browser. Check your network connection.',
  0x031d: 'You have reached the maximum number of simultaneous sessions for this connection.',
}

const TUNNEL_MESSAGES: Record<number, string> = {
  0x0201: 'The Guacamole server rejected this connection because there are too many active sessions.',
  0x0202: 'The Guacamole server took too long to respond. Check your network connection.',
  0x0203: 'The Guacamole server encountered an error and closed the connection.',
  0x0204: 'The requested connection does not exist.',
  0x0205: 'This connection is currently in use and concurrent access is not allowed.',
  0x0207: 'The Guacamole server is unreachable. Check your network connection.',
  0x0208: 'The Guacamole server is not currently accepting connections.',
  0x020a: 'The connection was closed due to inactivity.',
  0x0301: 'Your session is no longer authenticated. Please sign in again.',
  0x0303: 'You do not have permission to access this connection.',
  0x0308: 'The connection timed out waiting for a response from your browser.',
  0x031d: 'You have reached the limit for simultaneous sessions.',
}

const UPLOAD_MESSAGES: Record<number, string> = {
  0x0100: 'File transfer is not supported or not enabled for this connection.',
  0x0201: 'Too many files are currently being transferred.',
  0x0202: 'The remote server took too long to respond during upload.',
  0x0203: 'The remote server encountered an error during file transfer.',
  0x0204: 'The destination folder does not exist.',
  0x0205: 'The destination file is currently locked.',
  0x0301: 'You are not logged in.',
  0x0303: 'Permission denied when uploading file.',
  0x0308: 'The file transfer stalled.',
  0x031d: 'Too many concurrent file transfers.',
}

export const CLIENT_AUTO_RECONNECT_CODES = new Set<number>([
  0x0200, 0x0202, 0x0203, 0x0207, 0x0208, 0x0301, 0x0308,
])

export const TUNNEL_AUTO_RECONNECT_CODES = new Set<number>([
  0x0200, 0x0202, 0x0203, 0x0207, 0x0208, 0x0308,
])

export function describeClientError(code?: number | null): string {
  if (code != null && CLIENT_MESSAGES[code]) return CLIENT_MESSAGES[code]
  return 'An internal error occurred in the Guacamole server and the connection was closed.'
}

export function describeTunnelError(code?: number | null): string {
  if (code != null && TUNNEL_MESSAGES[code]) return TUNNEL_MESSAGES[code]
  return 'An internal error occurred in the Guacamole tunnel and the connection was closed.'
}

export function describeUploadError(code?: number | null): string {
  if (code != null && UPLOAD_MESSAGES[code]) return UPLOAD_MESSAGES[code]
  return 'File upload failed due to an unexpected error.'
}

export function formatStatusCode(code?: number | null): string | null {
  if (code == null) return null
  return `0x${code.toString(16).toUpperCase().padStart(4, '0')}`
}
