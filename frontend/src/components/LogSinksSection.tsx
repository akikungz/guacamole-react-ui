import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import {
  CustomApiError,
  deleteLogSink,
  fetchLogSinks,
  postLogSink,
  putLogSink,
  testLogSink,
  type LogSink,
  type LogSinkConfig,
  type LogSinkType,
  type UpsertLogSinkInput,
} from '../api/customApi'
import {
  AlertTriangleIcon,
  CheckIcon,
  EditIcon,
  PlusIcon,
  RefreshIcon,
  SendIcon,
  TrashIcon,
  XIcon,
} from './Icons'

const EVENT_PRESETS = [
  { label: 'All events', value: '' },
  { label: 'Auth only (AUTH_*)', value: 'AUTH_*' },
  { label: 'Sessions & Auth', value: 'AUTH_*, SESSION_*' },
  { label: 'Policy & Admin', value: 'POLICY_*, PERMISSIONS_*, USER_*, LOG_SINK_*, IDENTITY_*' },
]

function emptyConfig(type: LogSinkType): LogSinkConfig {
  if (type === 'syslog') {
    return {
      host: 'syslog.example.com',
      port: 514,
      transport: 'udp',
      format: 'rfc5424',
      hostname: 'guacamole-bastion',
      appName: 'custom-api',
    }
  }
  return {
    url: 'https://siem.example.com/ingest',
    authHeaderName: '',
    hmacHeader: 'X-Bastion-Signature',
    customHeaders: {},
    timeoutSecs: 5,
  }
}

export function LogSinksSection() {
  const qc = useQueryClient()
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<LogSink | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<Record<string, { ok: boolean; text: string }>>({})

  const sinksQuery = useQuery({
    queryKey: ['log-sinks'],
    queryFn: fetchLogSinks,
  })

  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteLogSink(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['log-sinks'] }),
  })

  const handleTest = async (sink: LogSink) => {
    setBusyId(sink.id)
    try {
      const res = await testLogSink(sink.id)
      setFeedback((prev) => ({ ...prev, [sink.id]: { ok: res.ok, text: res.message } }))
      void qc.invalidateQueries({ queryKey: ['log-sinks'] })
    } catch (err) {
      setFeedback((prev) => ({
        ...prev,
        [sink.id]: {
          ok: false,
          text: err instanceof CustomApiError ? err.message : 'Test delivery failed.',
        },
      }))
    } finally {
      setBusyId(null)
    }
  }

  const handleDelete = (sink: LogSink) => {
    if (!window.confirm(`Delete log forwarding sink "${sink.name}"?`)) return
    deleteMut.mutate(sink.id)
  }

  const sinks = sinksQuery.data ?? []

  return (
    <div className="space-y-4">
      <div className="surface p-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold text-ink-50">Log Forwarding &amp; SIEM Sinks</h2>
          <p className="mt-0.5 text-xs text-ink-400">
            Forward tamper-evident audit events in real time to any SIEM, syslog collector, or HTTPS webhook endpoint — configured directly from the Admin UI without restarting containers.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void sinksQuery.refetch()}
            disabled={sinksQuery.isFetching}
            className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-3 py-2 text-xs font-medium text-ink-200 border hairline hover:bg-ink-800 disabled:opacity-40"
          >
            <RefreshIcon className={clsx('w-3.5 h-3.5', sinksQuery.isFetching && 'animate-spin')} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => {
              setEditing(null)
              setModalOpen(true)
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-avocado-500 px-3.5 py-2 text-xs font-semibold hover:bg-avocado-400 transition-colors"
          >
            <PlusIcon className="w-3.5 h-3.5" />
            Add Sink
          </button>
        </div>
      </div>

      {sinksQuery.isLoading ? (
        <div className="surface p-6 space-y-3">
          {[0, 1].map((i) => (
            <div key={i} className="h-20 rounded-lg bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
          ))}
        </div>
      ) : sinksQuery.isError ? (
        <div className="surface p-5 flex items-center gap-2 text-xs text-danger-300">
          <AlertTriangleIcon className="w-4 h-4 shrink-0" />
          Unable to load configured log forwarding sinks.
        </div>
      ) : sinks.length === 0 ? (
        <div className="surface px-6 py-12 text-center space-y-2">
          <SendIcon className="mx-auto w-7 h-7 text-ink-500" />
          <p className="text-sm font-medium text-ink-100">No external log sinks configured</p>
          <p className="text-xs text-ink-400">
            All audit events remain safely stored in PostgreSQL with SHA-256 hash chaining. Add a Webhook or Syslog sink (RFC 5424, JSON, or CEF) to stream events externally.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {sinks.map((sink) => {
            const fb = feedback[sink.id]
            const isBusy = busyId === sink.id
            const targetSummary =
              sink.sinkType === 'webhook'
                ? sink.config.url || ''
                : `${(sink.config.transport || 'udp').toUpperCase()}://${sink.config.host}:${sink.config.port ?? 514} · ${(sink.config.format || 'rfc5424').toUpperCase()}`
            return (
              <div key={sink.id} className="surface p-5 space-y-3">
                <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-ink-50">{sink.name}</span>
                      <span className="inline-flex items-center rounded bg-sky-500/15 px-2 py-0.5 text-[0.6875rem] font-medium uppercase text-sky-300 ring-1 ring-inset ring-sky-500/30">
                        {sink.sinkType}
                      </span>
                      <span
                        className={clsx(
                          'inline-flex items-center rounded px-2 py-0.5 text-[0.6875rem] font-medium',
                          sink.enabled
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-ink-700/70 text-ink-400',
                        )}
                      >
                        {sink.enabled ? 'Enabled' : 'Disabled'}
                      </span>
                      {sink.hasSecret && (
                        <span className="inline-flex items-center rounded bg-ink-800 px-2 py-0.5 text-[0.6875rem] text-ink-300 border hairline">
                          Secret stored (AES-256-GCM)
                        </span>
                      )}
                    </div>
                    {sink.description && <p className="text-xs text-ink-400">{sink.description}</p>}
                    <p className="font-mono text-[0.75rem] text-ink-300 break-all">{targetSummary}</p>
                    <p className="text-[0.6875rem] text-ink-400">
                      Filter:{' '}
                      <span className="font-mono text-ink-300">
                        {sink.eventFilter.length > 0 ? sink.eventFilter.join(', ') : 'All events (*)'}
                      </span>
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleTest(sink)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-ink-800 px-3 py-1.5 text-xs font-medium text-ink-100 border hairline hover:bg-ink-700 disabled:opacity-50"
                    >
                      <SendIcon className="w-3.5 h-3.5" />
                      {isBusy ? 'Sending…' : 'Test Send'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(sink)
                        setModalOpen(true)
                      }}
                      className="inline-flex items-center justify-center rounded-lg bg-ink-800 p-1.5 text-ink-300 border hairline hover:bg-ink-700 hover:text-ink-50"
                      title="Edit sink"
                    >
                      <EditIcon className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(sink)}
                      className="inline-flex items-center justify-center rounded-lg bg-ink-800 p-1.5 text-danger-400 border hairline hover:bg-danger-900/60"
                      title="Delete sink"
                    >
                      <TrashIcon className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t hairline pt-2.5 text-[0.75rem] text-ink-400">
                  <span>
                    Delivered: <strong className="font-mono text-emerald-300">{sink.deliveredCount}</strong>
                  </span>
                  <span>
                    Failed: <strong className="font-mono text-danger-300">{sink.failedCount}</strong>
                  </span>
                  <span>
                    Last delivery:{' '}
                    {sink.lastDeliveryAt ? new Date(sink.lastDeliveryAt).toLocaleString() : 'Never'}
                  </span>
                  {sink.lastDeliveryStatus && (
                    <span
                      className={clsx(
                        'font-medium uppercase',
                        sink.lastDeliveryStatus === 'ok' ? 'text-emerald-300' : 'text-danger-300',
                      )}
                    >
                      {sink.lastDeliveryStatus}
                    </span>
                  )}
                  {sink.lastDeliveryError && (
                    <span className="text-danger-300 truncate max-w-md" title={sink.lastDeliveryError}>
                      {sink.lastDeliveryError}
                    </span>
                  )}
                </div>

                {fb && (
                  <div
                    className={clsx(
                      'rounded-lg px-3 py-2 text-xs flex items-start gap-2',
                      fb.ok
                        ? 'bg-emerald-950/60 text-emerald-200 ring-1 ring-inset ring-emerald-500/30'
                        : 'bg-danger-950/60 text-danger-200 ring-1 ring-inset ring-danger-500/30',
                    )}
                  >
                    {fb.ok ? (
                      <CheckIcon className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                    ) : (
                      <AlertTriangleIcon className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                    )}
                    <span>{fb.text}</span>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {modalOpen && (
        <LogSinkModal
          initial={editing}
          onClose={() => {
            setModalOpen(false)
            setEditing(null)
          }}
          onSaved={() => {
            setModalOpen(false)
            setEditing(null)
            void qc.invalidateQueries({ queryKey: ['log-sinks'] })
          }}
        />
      )}
    </div>
  )
}

function LogSinkModal({
  initial,
  onClose,
  onSaved,
}: {
  initial: LogSink | null
  onClose: () => void
  onSaved: () => void
}) {
  const [sinkType, setSinkType] = useState<LogSinkType>(initial?.sinkType ?? 'webhook')
  const [name, setName] = useState(initial?.name ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [enabled, setEnabled] = useState(initial?.enabled ?? true)
  const [config, setConfig] = useState<LogSinkConfig>(initial?.config ?? emptyConfig('webhook'))
  const [secret, setSecret] = useState('')
  const [clearSecret, setClearSecret] = useState(false)
  const [filterText, setFilterText] = useState(initial?.eventFilter.join(', ') ?? '')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const applyPreset = (preset: 'syslog' | 'webhook' | 'cef') => {
    if (preset === 'syslog') {
      setSinkType('syslog')
      setName((n) => n || 'Syslog Collector (RFC 5424)')
      setConfig({
        host: 'syslog.example.com',
        port: 514,
        transport: 'udp',
        format: 'rfc5424',
        hostname: 'guacamole-bastion',
        appName: 'custom-api',
      })
    } else if (preset === 'cef') {
      setSinkType('syslog')
      setName((n) => n || 'SIEM Syslog (CEF TCP)')
      setConfig({
        host: 'siem.corp.local',
        port: 514,
        transport: 'tcp',
        format: 'cef',
        hostname: 'guacamole-bastion',
        appName: 'custom-api',
      })
    } else {
      setSinkType('webhook')
      setName((n) => n || 'SIEM HTTP Webhook (JSON)')
      setConfig({
        url: 'https://siem.corp.local/api/events',
        authHeaderName: 'Authorization',
        hmacHeader: 'X-Bastion-Signature',
        timeoutSecs: 5,
      })
    }
  }

  const updateCfg = <K extends keyof LogSinkConfig>(key: K, value: LogSinkConfig[K]) => {
    setConfig((prev) => ({ ...prev, [key]: value }))
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setError(null)
    const eventFilter = filterText
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean)

    const payload: UpsertLogSinkInput = {
      name: name.trim(),
      sinkType,
      enabled,
      description: description.trim(),
      config,
      eventFilter,
      ...(secret.trim() ? { secret: secret.trim() } : {}),
      ...(clearSecret ? { clearSecret: true } : {}),
    }

    try {
      if (initial) {
        await putLogSink(initial.id, payload)
      } else {
        await postLogSink(payload)
      }
      onSaved()
    } catch (err) {
      setError(err instanceof CustomApiError ? err.message : 'Unable to save log sink.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="surface-float w-full max-w-xl max-h-[90vh] overflow-y-auto p-6 space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-ink-50">
              {initial ? 'Edit Log Forwarding Sink' : 'Add Log Forwarding Sink'}
            </h2>
            <p className="mt-0.5 text-xs text-ink-400">
              Stream SHA-256 chained audit events to your SIEM, syslog collector, or webhook receiver.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-700 hover:text-ink-100"
          >
            <XIcon className="w-4 h-4" />
          </button>
        </div>

        {!initial && (
          <div className="flex flex-wrap items-center gap-1.5 text-[0.6875rem]">
            <span className="text-ink-400 mr-1">Quick preset:</span>
            <button
              type="button"
              onClick={() => applyPreset('syslog')}
              className="rounded bg-ink-850 px-2.5 py-1 text-ink-200 border hairline hover:border-avocado-500/40 hover:text-avocado-300"
            >
              Syslog RFC 5424
            </button>
            <button
              type="button"
              onClick={() => applyPreset('webhook')}
              className="rounded bg-ink-850 px-2.5 py-1 text-ink-200 border hairline hover:border-avocado-500/40 hover:text-avocado-300"
            >
              Webhook JSON
            </button>
            <button
              type="button"
              onClick={() => applyPreset('cef')}
              className="rounded bg-ink-850 px-2.5 py-1 text-ink-200 border hairline hover:border-avocado-500/40 hover:text-avocado-300"
            >
              Syslog CEF (TCP)
            </button>
          </div>
        )}

        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-ink-300 mb-1">Sink Type</label>
              <select
                value={sinkType}
                disabled={Boolean(initial)}
                onChange={(e) => {
                  const next = e.target.value as LogSinkType
                  setSinkType(next)
                  if (!initial) setConfig(emptyConfig(next))
                }}
                className="field text-xs"
              >
                <option value="webhook">HTTP Webhook (JSON)</option>
                <option value="syslog">Syslog (UDP / TCP)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-ink-300 mb-1">Display Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Primary SIEM Sink"
                className="field text-xs"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-ink-300 mb-1">Description</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional description"
              className="field text-xs"
            />
          </div>

          {sinkType === 'webhook' ? (
            <>
              <div>
                <label className="block text-xs font-medium text-ink-300 mb-1">Webhook URL</label>
                <input
                  type="url"
                  required
                  value={config.url ?? ''}
                  onChange={(e) => updateCfg('url', e.target.value)}
                  placeholder="https://siem.corp.local/ingest"
                  className="field font-mono text-xs"
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">Auth Header (opt.)</label>
                  <input
                    type="text"
                    value={config.authHeaderName ?? ''}
                    onChange={(e) => updateCfg('authHeaderName', e.target.value)}
                    placeholder="Authorization"
                    className="field font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">HMAC Header (opt.)</label>
                  <input
                    type="text"
                    value={config.hmacHeader ?? ''}
                    onChange={(e) => updateCfg('hmacHeader', e.target.value)}
                    placeholder="X-Bastion-Signature"
                    className="field font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">Timeout (sec)</label>
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={config.timeoutSecs ?? 5}
                    onChange={(e) =>
                      updateCfg('timeoutSecs', Math.max(1, Math.min(30, Number(e.target.value) || 5)))
                    }
                    className="field font-mono text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-ink-300 mb-1">
                  Secret / Token / HMAC Key {initial?.hasSecret ? '(leave blank to keep stored)' : ''}
                </label>
                <input
                  type="password"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder="Encrypted at rest with AES-256-GCM"
                  className="field font-mono text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-ink-300 mb-1">
                  Custom CA Certificate (PEM, optional)
                </label>
                <textarea
                  rows={3}
                  value={config.caCertPem ?? ''}
                  onChange={(e) => updateCfg('caCertPem', e.target.value)}
                  placeholder={'-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----'}
                  className="field font-mono text-[0.6875rem]"
                />
                <p className="mt-1 text-[0.65rem] text-ink-500">
                  Trust an internal/private Root CA for this HTTPS webhook endpoint.
                </p>
              </div>
            </>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-ink-300 mb-1">Syslog Host</label>
                  <input
                    type="text"
                    required
                    value={config.host ?? ''}
                    onChange={(e) => updateCfg('host', e.target.value)}
                    placeholder="syslog.example.com or 10.0.0.50"
                    className="field font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">Port</label>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={config.port ?? 514}
                    onChange={(e) => updateCfg('port', Number(e.target.value) || 514)}
                    className="field font-mono text-xs"
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">Transport</label>
                  <select
                    value={config.transport ?? 'udp'}
                    onChange={(e) => {
                      const next = e.target.value
                      const curPort = config.port ?? 514
                      updateCfg('transport', next)
                      if (next === 'tls' && curPort === 514) updateCfg('port', 6514)
                      else if (next !== 'tls' && curPort === 6514) updateCfg('port', 514)
                    }}
                    className="field text-xs"
                  >
                    <option value="udp">UDP</option>
                    <option value="tcp">TCP (newline-delimited)</option>
                    <option value="tls">TLS (RFC 5425 / port 6514)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">Message Format</label>
                  <select
                    value={config.format ?? 'rfc5424'}
                    onChange={(e) => updateCfg('format', e.target.value)}
                    className="field text-xs"
                  >
                    <option value="rfc5424">RFC 5424 (Standard Syslog)</option>
                    <option value="json">Structured JSON</option>
                    <option value="cef">ArcSight CEF</option>
                  </select>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">Hostname Field</label>
                  <input
                    type="text"
                    value={config.hostname ?? 'guacamole-bastion'}
                    onChange={(e) => updateCfg('hostname', e.target.value)}
                    className="field font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">App Name Field</label>
                  <input
                    type="text"
                    value={config.appName ?? 'custom-api'}
                    onChange={(e) => updateCfg('appName', e.target.value)}
                    className="field font-mono text-xs"
                  />
                </div>
              </div>
              {config.transport === 'tls' && (
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">
                    Custom CA Certificate (PEM, optional)
                  </label>
                  <textarea
                    rows={3}
                    value={config.caCertPem ?? ''}
                    onChange={(e) => updateCfg('caCertPem', e.target.value)}
                    placeholder={'-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----'}
                    className="field font-mono text-[0.6875rem]"
                  />
                  <p className="mt-1 text-[0.65rem] text-ink-500">
                    Trust an internal/private Root CA for Syslog-TLS (RFC 5425) certificate verification.
                  </p>
                </div>
              )}
            </>
          )}

          <div>
            <label className="block text-xs font-medium text-ink-300 mb-1">
              Event Filter (comma-separated, blank = all events)
            </label>
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="AUTH_*, SESSION_*, POLICY_UPDATED"
              className="field font-mono text-xs"
            />
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {EVENT_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => setFilterText(p.value)}
                  className="rounded bg-ink-900 px-2 py-0.5 text-[0.65rem] text-ink-300 border hairline hover:text-avocado-300"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {initial?.hasSecret && sinkType === 'webhook' && (
            <label className="flex items-center gap-2 text-xs text-ink-300">
              <input
                type="checkbox"
                checked={clearSecret}
                onChange={(e) => setClearSecret(e.target.checked)}
              />
              Clear stored secret on save
            </label>
          )}

          <label className="flex items-center gap-2 text-xs text-ink-200">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            Sink enabled
          </label>

          {error && (
            <div className="rounded-lg bg-danger-950/70 px-3 py-2 text-xs text-danger-200 ring-1 ring-inset ring-danger-500/35">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 border-t hairline pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-ink-800 px-3.5 py-2 text-xs font-medium text-ink-200 border hairline hover:bg-ink-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-avocado-500 px-4 py-2 text-xs font-semibold hover:bg-avocado-400 disabled:opacity-50"
            >
              {saving ? 'Saving…' : initial ? 'Save Changes' : 'Add Sink'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
