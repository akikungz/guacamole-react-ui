import Guacamole from 'guacamole-common-js'

let cachedImageTypes: Promise<string[]> | null = null

/** Probe whether the browser can decode a given image mimetype (e.g. WebP). */
function canDecodeImage(dataUri: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve(img.width > 0 && img.height > 0)
    img.onerror = () => resolve(false)
    img.src = dataUri
  })
}

export function getSupportedImageMimetypes(): Promise<string[]> {
  if (!cachedImageTypes) {
    cachedImageTypes = (async () => {
      const types = ['image/jpeg', 'image/png']
      // 1x1 lossless WebP
      const webpOk = await canDecodeImage(
        'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
      )
      if (webpOk) types.push('image/webp')
      return types
    })()
  }
  return cachedImageTypes
}

export function getSupportedAudioMimetypes(): string[] {
  try {
    return Guacamole.AudioPlayer.getSupportedTypes()
  } catch {
    return []
  }
}

export function getSupportedVideoMimetypes(): string[] {
  try {
    return Guacamole.VideoPlayer.getSupportedTypes()
  } catch {
    return []
  }
}

export interface ConnectStringOptions {
  token: string
  dataSource: string
  id: string
  type: 'c' | 'g' | 'a'
  width: number
  height: number
  accessGrant?: string
}

import { getPreferences } from '../lib/preferences'

/** Build the handshake query string expected by Guacamole's tunnel servlets. */
export async function buildConnectString(opts: ConnectStringOptions): Promise<string> {
  const dpr = window.devicePixelRatio || 1
  const optimalDpi = Math.round(dpr * 96)
  const optimalWidth = Math.max(1, Math.floor(opts.width * dpr))
  const optimalHeight = Math.max(1, Math.floor(opts.height * dpr))
  const timezone = getPreferences().timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

  const params = new URLSearchParams()
  params.append('token', opts.token)
  params.append('GUAC_DATA_SOURCE', opts.dataSource)
  params.append('GUAC_ID', opts.id)
  params.append('GUAC_TYPE', opts.type)
  params.append('GUAC_WIDTH', String(optimalWidth))
  params.append('GUAC_HEIGHT', String(optimalHeight))
  params.append('GUAC_DPI', String(optimalDpi))
  params.append('GUAC_TIMEZONE', timezone)
  if (opts.accessGrant) params.append('GUAC_ACCESS_GRANT', opts.accessGrant)

  for (const mime of getSupportedAudioMimetypes()) params.append('GUAC_AUDIO', mime)
  for (const mime of getSupportedVideoMimetypes()) params.append('GUAC_VIDEO', mime)
  for (const mime of await getSupportedImageMimetypes()) params.append('GUAC_IMAGE', mime)

  return params.toString()
}
