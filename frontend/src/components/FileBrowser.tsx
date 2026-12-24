import { useCallback, useEffect, useRef, useState } from 'react'
import {
  downloadRemoteFile,
  listRemoteDirectory,
  type RemoteFileEntry,
  type RemoteFilesystem,
} from '../guacamole/fileTransfer'
import {
  AlertTriangleIcon,
  ChevronRightIcon,
  DownloadIcon,
  FileIcon,
  FolderIcon,
  RefreshIcon,
  UploadIcon,
} from './Icons'

interface FileBrowserProps {
  filesystem: RemoteFilesystem
  tunnelUuid: string | null
  onUploadToDirectory: (files: FileList, filesystem: RemoteFilesystem, directory: string) => void
}

export function FileBrowser({ filesystem, tunnelUuid, onUploadToDirectory }: FileBrowserProps) {
  const [path, setPath] = useState('/')
  const [reloadTick, setReloadTick] = useState(0)
  const [entries, setEntries] = useState<RemoteFileEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const navigateTo = useCallback((targetPath: string) => {
    setLoading(true)
    setError(null)
    setPath(targetPath)
    setReloadTick((n) => n + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    listRemoteDirectory(filesystem.object, path)
      .then((list) => {
        if (cancelled) return
        setEntries(list)
        setError(null)
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'Unable to read directory.')
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [filesystem, path, reloadTick])

  const segments = path.split('/').filter(Boolean)

  return (
    <div className="rounded-xl bg-ink-950/70 ring-1 ring-white/8 overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b hairline bg-ink-900/70 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto text-xs font-mono">
          <button
            type="button"
            onClick={() => navigateTo('/')}
            className="shrink-0 rounded px-1.5 py-0.5 text-ink-200 hover:bg-ink-800 hover:text-avocado-300"
          >
            {filesystem.name}
          </button>
          {segments.map((seg, i) => {
            const segPath = `/${segments.slice(0, i + 1).join('/')}`
            return (
              <span key={segPath} className="flex items-center gap-1 shrink-0">
                <ChevronRightIcon className="w-3 h-3 text-ink-500" />
                <button
                  type="button"
                  onClick={() => navigateTo(segPath)}
                  className="rounded px-1.5 py-0.5 text-ink-300 hover:bg-ink-800 hover:text-avocado-300"
                >
                  {seg}
                </button>
              </span>
            )
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                onUploadToDirectory(e.target.files, filesystem, path)
                e.target.value = ''
                window.setTimeout(() => navigateTo(path), 1500)
              }
            }}
          />
          <button
            type="button"
            title="Upload into this folder"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-md bg-ink-800 px-2 py-1 text-[0.6875rem] font-medium text-ink-200 hover:bg-ink-700 hover:text-ink-50"
          >
            <UploadIcon className="w-3 h-3" />
            Upload
          </button>
          <button
            type="button"
            title="Refresh directory"
            onClick={() => navigateTo(path)}
            className="rounded-md p-1 text-ink-400 hover:bg-ink-800 hover:text-ink-100"
          >
            <RefreshIcon className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      <div className="max-h-60 overflow-y-auto divide-y hairline">
        {loading ? (
          <div className="px-3 py-6 text-center text-xs text-ink-400">Loading directory…</div>
        ) : error ? (
          <div className="flex items-center gap-2 px-3 py-4 text-xs text-danger-400">
            <AlertTriangleIcon className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        ) : entries.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-ink-500">Folder is empty.</div>
        ) : (
          entries.map((entry) => (
            <div
              key={entry.streamName}
              className="flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-ink-800/50 transition-colors"
            >
              {entry.isDirectory ? (
                <button
                  type="button"
                  onClick={() => navigateTo(entry.streamName)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left text-ink-100 hover:text-avocado-300"
                >
                  <FolderIcon className="w-3.5 h-3.5 shrink-0 text-avocado-400" />
                  <span className="truncate font-mono">{entry.name}</span>
                </button>
              ) : (
                <>
                  <div className="flex min-w-0 flex-1 items-center gap-2 text-ink-200">
                    <FileIcon className="w-3.5 h-3.5 shrink-0 text-ink-400" />
                    <span className="truncate font-mono">{entry.name}</span>
                  </div>
                  <button
                    type="button"
                    disabled={!tunnelUuid}
                    onClick={() => {
                      if (tunnelUuid) downloadRemoteFile(tunnelUuid, filesystem.object, entry)
                    }}
                    title={`Download ${entry.name}`}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md bg-ink-800 px-2 py-1 text-[0.6875rem] font-medium text-ink-200 hover:bg-avocado-500 hover:text-ink-950 transition-colors disabled:opacity-40"
                  >
                    <DownloadIcon className="w-3 h-3" />
                    Download
                  </button>
                </>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  )
}
