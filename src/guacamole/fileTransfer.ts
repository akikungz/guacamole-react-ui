import Guacamole from 'guacamole-common-js'
import { apiUrl } from '../config'
import { currentToken } from '../api/http'
import { describeUploadError } from './statusMessages'

const CHUNK_SIZE = 4 * 1024 * 1024 // 4 MiB, matches Guacamole's tunnelService

function sanitizeFilename(name: string): string {
  return name.replace(/[/\\]+/g, '_') || 'download'
}

function streamUrl(tunnelUuid: string, streamIndex: number, filename: string): string {
  const token = currentToken() ?? ''
  const path =
    `session/tunnels/${encodeURIComponent(tunnelUuid)}` +
    `/streams/${encodeURIComponent(String(streamIndex))}` +
    `/${encodeURIComponent(sanitizeFilename(filename))}`
  const url = new URL(apiUrl(path), window.location.href)
  if (token) url.searchParams.set('token', token)
  return url.toString()
}

/**
 * Trigger a browser download for a file stream initiated by guacd.
 * Uses a hidden iframe against the tunnel REST stream endpoint, matching the
 * official client so large files stream straight to disk without buffering in RAM.
 */
export function downloadGuacamoleStream(
  tunnelUuid: string,
  stream: Guacamole.InputStream,
  filename: string,
) {
  const url = streamUrl(tunnelUuid, stream.index, filename)
  const iframe = document.createElement('iframe')
  iframe.style.position = 'fixed'
  iframe.style.border = 'none'
  iframe.style.width = '1px'
  iframe.style.height = '1px'
  iframe.style.left = '-1px'
  iframe.style.top = '-1px'
  document.body.appendChild(iframe)

  const cleanup = () => {
    if (iframe.parentElement) iframe.parentElement.removeChild(iframe)
  }
  iframe.onload = cleanup

  // Acknowledge blobs so the remote end keeps streaming until the HTTP tunnel takes over.
  stream.onblob = () => {
    stream.sendAck('OK', Guacamole.Status.Code.SUCCESS)
  }
  stream.onend = () => {
    window.setTimeout(cleanup, 5000)
  }
  iframe.src = url
}

export interface FileUploadEntry {
  id: string
  filename: string
  mimetype: string
  size: number
  uploaded: number
  state: 'uploading' | 'done' | 'error'
  error?: string
}

/**
 * Upload a browser File through a Guacamole output stream (either generic
 * client.createFileStream or a filesystem object's createOutputStream) in 4 MiB chunks.
 */
export function uploadFileToGuacamole(options: {
  client: Guacamole.Client
  tunnelUuid: string
  file: File
  object?: Guacamole.Object
  streamName?: string
  onProgress: (uploaded: number) => void
  onComplete: () => void
  onError: (message: string) => void
}) {
  const { client, tunnelUuid, file, object, streamName, onProgress, onComplete, onError } = options
  const mimetype = file.type || 'application/octet-stream'

  const stream = object
    ? object.createOutputStream(mimetype, streamName ?? `/${file.name}`)
    : client.createFileStream(mimetype, file.name)

  stream.onack = (status) => {
    // Only handle the initial ack that opens the stream.
    stream.onack = null

    if (status.isError()) {
      onError(describeUploadError(status.code))
      return
    }

    const url = streamUrl(tunnelUuid, stream.index, file.name)

    const sendChunk = (offset: number) => {
      const end = Math.min(offset + CHUNK_SIZE, file.size)
      const chunk = file.slice(offset, end)
      const xhr = new XMLHttpRequest()
      xhr.open('POST', url, true)

      if (xhr.upload) {
        xhr.upload.addEventListener('progress', (e) => {
          onProgress(Math.min(file.size, offset + e.loaded))
        })
      }

      xhr.onreadystatechange = () => {
        if (xhr.readyState !== 4) return

        if (xhr.status >= 200 && xhr.status < 300) {
          const next = offset + CHUNK_SIZE
          if (next < file.size) {
            sendChunk(next)
          } else {
            onProgress(file.size)
            stream.sendEnd()
            onComplete()
          }
          return
        }

        let message = describeUploadError(
          xhr.status >= 400 && xhr.status < 500
            ? Guacamole.Status.Code.CLIENT_FORBIDDEN
            : Guacamole.Status.Code.SERVER_ERROR,
        )
        try {
          const parsed = JSON.parse(xhr.responseText) as { statusCode?: number; message?: string }
          if (parsed.statusCode) message = describeUploadError(parsed.statusCode)
          else if (parsed.message) message = parsed.message
        } catch {
          /* non-JSON response */
        }
        stream.sendEnd()
        onError(message)
      }

      xhr.onerror = () => {
        stream.sendEnd()
        onError('Network error while uploading file.')
      }

      xhr.send(chunk)
    }

    sendChunk(0)
  }
}

export interface RemoteFileEntry {
  name: string
  streamName: string
  mimetype: string
  isDirectory: boolean
}

export interface RemoteFilesystem {
  id: string
  name: string
  object: Guacamole.Object
}

/** List entries inside a directory of a Guacamole filesystem object (SFTP / RDP drive). */
export function listRemoteDirectory(
  object: Guacamole.Object,
  dirStreamName: string,
): Promise<RemoteFileEntry[]> {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (entries: RemoteFileEntry[]) => {
      if (settled) return
      settled = true
      resolve(entries)
    }
    const fail = (err: Error) => {
      if (settled) return
      settled = true
      reject(err)
    }

    const timer = window.setTimeout(() => fail(new Error('Timed out reading remote directory.')), 15000)

    object.requestInputStream(dirStreamName, (stream, mimetype) => {
      if (mimetype !== Guacamole.Object.STREAM_INDEX_MIMETYPE) {
        window.clearTimeout(timer)
        stream.sendAck('Unexpected mimetype', Guacamole.Status.Code.UNSUPPORTED)
        fail(new Error('Unexpected response while reading directory.'))
        return
      }

      // Signal guacd that the client is ready to receive directory JSON blobs.
      stream.sendAck('Ready', Guacamole.Status.Code.SUCCESS)

      const reader = new Guacamole.JSONReader(stream)
      reader.onprogress = () => {
        stream.sendAck('Received', Guacamole.Status.Code.SUCCESS)
      }
      reader.onend = () => {
        window.clearTimeout(timer)
        const raw = (reader.getJSON() ?? {}) as Record<string, string>
        const expectedPrefix = dirStreamName.endsWith('/') ? dirStreamName : `${dirStreamName}/`
        const entries: RemoteFileEntry[] = Object.entries(raw)
          .filter(([fullPath]) => fullPath.startsWith(expectedPrefix))
          .map(([fullPath, mime]) => {
            const name = fullPath.slice(expectedPrefix.length).replace(/\/+$/, '')
            return {
              name: name || fullPath,
              streamName: fullPath,
              mimetype: mime,
              isDirectory: mime === Guacamole.Object.STREAM_INDEX_MIMETYPE,
            }
          })
        entries.sort((a, b) => {
          if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
          return a.name.localeCompare(b.name)
        })
        finish(entries)
      }
    })
  })
}

/** Request a file download from a Guacamole filesystem object. */
export function downloadRemoteFile(
  tunnelUuid: string,
  object: Guacamole.Object,
  entry: RemoteFileEntry,
) {
  object.requestInputStream(entry.streamName, (stream) => {
    downloadGuacamoleStream(tunnelUuid, stream, entry.name)
  })
}
