import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import {
  CustomApiError,
  fetchCustomApiCapabilities,
  fetchRecordingStorage,
  purgeExpiredRecordings,
} from '../../api/customApi'
import { useSession } from '../../auth/useAuth'
import {
  AlertTriangleIcon,
  CheckIcon,
  ClockIcon,
  DatabaseIcon,
  FilmIcon,
  LockIcon,
  RefreshIcon,
  ShieldIcon,
  TrashIcon,
  UsersIcon,
} from '../../components/Icons'
import { SessionWatermark } from '../../components/SessionWatermark'
import {
  DEFAULT_RECORDING_PATH,
  PROTOCOL_CATALOG,
} from '../../lib/connectionPolicy'
import {
  resetSecurityPolicy,
  saveSecurityPolicyToServer,
  updateSecurityPolicyDraft,
  useSecurityPolicy,
  useSecurityPolicyMeta,
  WATERMARK_TOKENS,
  type WatermarkDensity,
  type WatermarkFontSize,
} from '../../lib/securityPolicy'

const ANGLE_PRESETS = [
  { value: -45, label: '-45°' },
  { value: -28, label: '-28°' },
  { value: -15, label: '-15°' },
  { value: 0, label: '0°' },
]

const IDLE_TIMEOUT_PRESETS = [
  { value: 0, label: 'Disabled' },
  { value: 15, label: '15 min' },
  { value: 30, label: '30 min' },
  { value: 60, label: '1 hour' },
  { value: 120, label: '2 hours' },
]

const RETENTION_PRESETS = [
  { value: 0, label: 'Forever' },
  { value: 30, label: '30d' },
  { value: 60, label: '60d' },
  { value: 90, label: '90d' },
  { value: 180, label: '180d' },
  { value: 365, label: '365d' },
]

const AUDIT_RETENTION_PRESETS = [
  { value: 90, label: '90d' },
  { value: 180, label: '180d' },
  { value: 365, label: '1y' },
  { value: 730, label: '2y' },
  { value: 1825, label: '5y' },
  { value: 3650, label: '10y' },
]

function parseGroupListInput(text: string): string[] {
  const out: string[] = []
  for (const raw of text.split(',')) {
    const val = raw.trim().toLowerCase()
    if (val && !out.includes(val)) out.push(val)
  }
  return out
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let val = bytes
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx += 1
  }
  return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`
}

export function SecurityTab({ isAdmin = true }: { isAdmin?: boolean }) {
  const qc = useQueryClient()
  const session = useSession()
  const policy = useSecurityPolicy()
  const meta = useSecurityPolicyMeta()

  const [previewBg, setPreviewBg] = useState<'terminal' | 'desktop'>('terminal')
  const [saving, setSaving] = useState(false)
  const [purging, setPurging] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [auditorGroupsText, setAuditorGroupsText] = useState(() => policy.auditorGroups.join(', '))
  const [socGroupsText, setSocGroupsText] = useState(() => policy.socOperatorGroups.join(', '))
  const [groupsDirty, setGroupsDirty] = useState(false)

  const capsQuery = useQuery({
    queryKey: ['custom-api-capabilities'],
    queryFn: fetchCustomApiCapabilities,
    enabled: isAdmin,
    staleTime: 30_000,
    retry: false,
  })

  const effectiveAuditorGroupsText = groupsDirty ? auditorGroupsText : policy.auditorGroups.join(', ')
  const effectiveSocGroupsText = groupsDirty ? socGroupsText : policy.socOperatorGroups.join(', ')

  const storageQuery = useQuery({
    queryKey: ['recording-storage'],
    queryFn: fetchRecordingStorage,
    enabled: isAdmin,
    staleTime: 15_000,
  })
  const storage = storageQuery.data

  const isReadOnlyApi = meta.source === 'api' && !isAdmin

  const applyDraft = (patch: Partial<typeof policy>) => {
    if (isReadOnlyApi) return
    updateSecurityPolicyDraft(patch)
    setDirty(true)
  }

  const insertToken = (token: string) => {
    if (isReadOnlyApi) return
    const current = policy.watermarkText.trim()
    const next = current ? `${current} · ${token}` : token
    applyDraft({ watermarkText: next.slice(0, 200) })
  }

  const toggleProtocol = (protoId: string) => {
    if (isReadOnlyApi) return
    const exists = policy.allowedProtocols.includes(protoId)
    if (exists && policy.allowedProtocols.length <= 1) {
      setNotice({
        type: 'err',
        text: 'At least one protocol must remain enabled.',
      })
      return
    }
    const next = exists
      ? policy.allowedProtocols.filter((p) => p !== protoId)
      : [...policy.allowedProtocols, protoId]
    applyDraft({ allowedProtocols: next })
  }

  const handleSave = async () => {
    setSaving(true)
    setNotice(null)
    try {
      const nextAuditorGroups = parseGroupListInput(effectiveAuditorGroupsText)
      const nextSocGroups = parseGroupListInput(effectiveSocGroupsText)
      const saved = await saveSecurityPolicyToServer({
        ...policy,
        auditorGroups: nextAuditorGroups,
        socOperatorGroups: nextSocGroups,
      })
      setAuditorGroupsText(saved.auditorGroups.join(', '))
      setSocGroupsText(saved.socOperatorGroups.join(', '))
      setGroupsDirty(false)
      setDirty(false)
      void qc.invalidateQueries({ queryKey: ['recording-storage'] })
      void qc.invalidateQueries({ queryKey: ['identity-status'] })
      void qc.invalidateQueries({ queryKey: ['custom-api-capabilities'] })
      setNotice({
        type: 'ok',
        text:
          meta.source === 'api'
            ? 'Saved organization security, protocol, RBAC, and retention policy to PostgreSQL.'
            : 'Security policy saved locally.',
      })
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save security policy.',
      })
    } finally {
      setSaving(false)
    }
  }

  const handlePurgeNow = async () => {
    if (policy.recordingRetentionDays <= 0) {
      setNotice({
        type: 'err',
        text: 'Select a recording retention window of at least 1 day before running a purge.',
      })
      return
    }
    if (
      !window.confirm(
        `Permanently delete session recordings older than ${policy.recordingRetentionDays} day(s)?`,
      )
    ) {
      return
    }
    setPurging(true)
    setNotice(null)
    try {
      const res = await purgeExpiredRecordings(policy.recordingRetentionDays)
      void qc.invalidateQueries({ queryKey: ['recording-storage'] })
      setNotice({
        type: 'ok',
        text:
          res.deletedDirs > 0
            ? `${res.message} Freed ${formatBytes(res.freedBytes)}.`
            : res.message,
      })
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof CustomApiError ? err.message : 'Unable to purge expired recordings.',
      })
    } finally {
      setPurging(false)
    }
  }

  const handleReset = async () => {
    setSaving(true)
    setNotice(null)
    try {
      const reset = await resetSecurityPolicy()
      setAuditorGroupsText(reset.auditorGroups.join(', '))
      setSocGroupsText(reset.socOperatorGroups.join(', '))
      setGroupsDirty(false)
      setDirty(false)
      void qc.invalidateQueries({ queryKey: ['recording-storage'] })
      void qc.invalidateQueries({ queryKey: ['identity-status'] })
      setNotice({ type: 'ok', text: 'Restored default security & watermark policy.' })
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to reset security policy.',
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-ink-50">
              Session Watermark &amp; Recording Policy
            </h2>
            {meta.source === 'api' ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-avocado-500/15 px-2.5 py-0.5 text-[0.6875rem] font-medium text-avocado-300 ring-1 ring-inset ring-avocado-500/30">
                <span className="h-1.5 w-1.5 rounded-full bg-avocado-400" />
                Organization-wide (PostgreSQL)
                {meta.updatedBy ? ` · updated by ${meta.updatedBy}` : ''}
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full bg-ink-800 px-2.5 py-0.5 text-[0.6875rem] text-ink-400 border hairline">
                Local browser storage
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-ink-400">
            Deter unauthorized screenshots with dynamic session watermarks and govern session auditing across all users.
          </p>
        </div>

        {!isReadOnlyApi && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleReset()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-3 py-1.5 text-xs font-medium text-ink-300 border hairline hover:bg-ink-800 hover:text-ink-50 disabled:opacity-50"
            >
              <RefreshIcon className="w-3.5 h-3.5" />
              Reset defaults
            </button>
            <button
              id="save-security-policy-btn"
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-avocado-500 px-4 py-1.5 text-xs font-semibold hover:bg-avocado-400 disabled:opacity-50"
            >
              <CheckIcon className="w-3.5 h-3.5" />
              {saving ? 'Saving…' : dirty ? 'Save policy' : 'Save'}
            </button>
          </div>
        )}
      </div>

      {isReadOnlyApi && (
        <div className="rounded-lg bg-ink-850 px-4 py-3 text-xs text-ink-300 border hairline">
          Security and watermark policies are managed by System Administrators.
        </div>
      )}

      {isAdmin && capsQuery.data?.vaultKeyExplicit === false && (
        <div className="flex items-start gap-2.5 rounded-lg bg-amber-950/60 px-4 py-3 text-xs text-amber-200 ring-1 ring-inset ring-amber-500/35">
          <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <div>
            <strong className="font-semibold">CREDENTIAL_VAULT_KEY is not explicitly set.</strong>{' '}
            Encrypted secrets (Shared Accounts, Identity Provider secrets, and Log Sink secrets) currently derive their key from <code className="font-mono">DATABASE_URL</code>. Set an explicit <code className="font-mono">CREDENTIAL_VAULT_KEY</code> before rotating <code className="font-mono">POSTGRES_PASSWORD</code>.
          </div>
        </div>
      )}

      {notice && (
        <div
          className={clsx(
            'flex items-center justify-between gap-2 rounded-lg px-4 py-2.5 text-xs ring-1',
            notice.type === 'ok'
              ? 'bg-avocado-900/70 text-avocado-300 ring-avocado-600/40'
              : 'bg-danger-900/70 text-danger-400 ring-danger-500/30',
          )}
        >
          <span className="inline-flex items-center gap-2">
            {notice.type === 'ok' ? (
              <CheckIcon className="w-4 h-4" />
            ) : (
              <AlertTriangleIcon className="w-4 h-4" />
            )}
            {notice.text}
          </span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-ink-400 hover:text-ink-100"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Controls */}
        <fieldset
          disabled={isReadOnlyApi}
          className="space-y-6 lg:col-span-7 disabled:opacity-65"
        >
          {/* Watermark Configuration */}
          <section className="surface p-5 space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="eyebrow">Dynamic Session Watermark</h3>
                <p className="mt-1 text-xs text-ink-400">
                  Overlays a non-interactive, tamper-resistant diagonal pattern with user identity and live timestamp on every remote display.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
                <input
                  id="watermark-enabled-toggle"
                  type="checkbox"
                  checked={policy.watermarkEnabled}
                  onChange={(e) => applyDraft({ watermarkEnabled: e.target.checked })}
                  className="h-4 w-4 rounded accent-avocado-500"
                />
                <span className="text-xs font-semibold text-ink-100">
                  {policy.watermarkEnabled ? 'Enabled' : 'Disabled'}
                </span>
              </label>
            </div>

            <div className={clsx('space-y-4 transition-opacity', !policy.watermarkEnabled && 'opacity-45 pointer-events-none')}>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="wm-subtext" className="block text-xs font-medium text-ink-300 mb-1.5">
                    Classification label (top line, optional)
                  </label>
                  <input
                    id="wm-subtext"
                    type="text"
                    maxLength={120}
                    value={policy.watermarkSubtext}
                    onChange={(e) => applyDraft({ watermarkSubtext: e.target.value })}
                    placeholder="CONFIDENTIAL"
                    className="field py-2 text-xs font-medium"
                  />
                </div>

                <div>
                  <label htmlFor="wm-opacity" className="flex items-center justify-between text-xs font-medium text-ink-300 mb-1.5">
                    <span>Visibility / Opacity</span>
                    <span className="font-mono text-avocado-300 tabular-nums">
                      {policy.watermarkOpacity}%
                    </span>
                  </label>
                  <input
                    id="wm-opacity"
                    type="range"
                    min={4}
                    max={40}
                    step={1}
                    value={policy.watermarkOpacity}
                    onChange={(e) => applyDraft({ watermarkOpacity: Number(e.target.value) })}
                    className="w-full accent-avocado-500 mt-2"
                  />
                  <div className="mt-1 flex justify-between text-[0.65rem] text-ink-500">
                    <span>Subtle (4%)</span>
                    <span>Balanced (14%)</span>
                    <span>Strong (40%)</span>
                  </div>
                </div>
              </div>

              <div>
                <label htmlFor="wm-template" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Watermark text template
                </label>
                <input
                  id="wm-template"
                  type="text"
                  maxLength={200}
                  value={policy.watermarkText}
                  onChange={(e) => applyDraft({ watermarkText: e.target.value })}
                  placeholder="{username} · {connection} · {timestamp}"
                  className="field py-2 text-xs font-mono"
                />
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-[0.6875rem] text-ink-500 mr-1">Insert variable:</span>
                  {WATERMARK_TOKENS.map((item) => (
                    <button
                      key={item.token}
                      type="button"
                      onClick={() => insertToken(item.token)}
                      title={`Sample: ${item.sample}`}
                      className="rounded bg-ink-900 px-2 py-0.5 font-mono text-[0.6875rem] text-ink-300 border hairline hover:border-avocado-500/40 hover:text-avocado-300 transition-colors"
                    >
                      {item.token}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 pt-1">
                <div>
                  <div className="text-xs font-medium text-ink-300 mb-1.5">Density</div>
                  <div className="grid grid-cols-3 gap-1 rounded-lg bg-ink-950/70 p-1 border hairline">
                    {(
                      [
                        { id: 'sparse', label: 'Sparse' },
                        { id: 'medium', label: 'Medium' },
                        { id: 'dense', label: 'Dense' },
                      ] as Array<{ id: WatermarkDensity; label: string }>
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => applyDraft({ watermarkDensity: opt.id })}
                        className={clsx(
                          'rounded-md py-1.5 text-[0.6875rem] font-medium transition-colors',
                          policy.watermarkDensity === opt.id
                            ? 'bg-ink-800 text-avocado-300 ring-1 ring-white/10'
                            : 'text-ink-400 hover:text-ink-200',
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="text-xs font-medium text-ink-300 mb-1.5">Font size</div>
                  <div className="grid grid-cols-3 gap-1 rounded-lg bg-ink-950/70 p-1 border hairline">
                    {(
                      [
                        { id: 'sm', label: 'Small' },
                        { id: 'md', label: 'Medium' },
                        { id: 'lg', label: 'Large' },
                      ] as Array<{ id: WatermarkFontSize; label: string }>
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => applyDraft({ watermarkFontSize: opt.id })}
                        className={clsx(
                          'rounded-md py-1.5 text-[0.6875rem] font-medium transition-colors',
                          policy.watermarkFontSize === opt.id
                            ? 'bg-ink-800 text-avocado-300 ring-1 ring-white/10'
                            : 'text-ink-400 hover:text-ink-200',
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="text-xs font-medium text-ink-300 mb-1.5">Rotation angle</div>
                  <div className="grid grid-cols-4 gap-1 rounded-lg bg-ink-950/70 p-1 border hairline">
                    {ANGLE_PRESETS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => applyDraft({ watermarkAngle: opt.value })}
                        className={clsx(
                          'rounded-md py-1.5 font-mono text-[0.6875rem] font-medium transition-colors',
                          policy.watermarkAngle === opt.value
                            ? 'bg-ink-800 text-avocado-300 ring-1 ring-white/10'
                            : 'text-ink-400 hover:text-ink-200',
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Mandatory Session Recording & Compliance */}
          <section className="surface p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <FilmIcon className="w-4 h-4 text-avocado-400" />
                <h3 className="eyebrow">Mandatory Session Recording</h3>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-avocado-500/15 px-2.5 py-0.5 text-[0.6875rem] font-semibold text-avocado-300 ring-1 ring-inset ring-avocado-500/30">
                <LockIcon className="w-3 h-3" />
                Always Enforced
              </span>
            </div>

            <p className="text-xs text-ink-400 leading-relaxed">
              Every connection created, cloned, or imported automatically records full video and mouse activity to{' '}
              <code className="rounded bg-ink-900 px-1.5 py-0.5 font-mono text-[0.6875rem] text-ink-200 border hairline">
                {DEFAULT_RECORDING_PATH}
              </code>
              . Recording fields are hidden from connection forms so they cannot be accidentally disabled.
            </p>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex items-start gap-3 rounded-lg bg-ink-950/60 p-3 border hairline cursor-pointer">
                <input
                  type="checkbox"
                  checked={policy.showRecordingIndicator}
                  onChange={(e) => applyDraft({ showRecordingIndicator: e.target.checked })}
                  className="mt-0.5 h-4 w-4 rounded accent-avocado-500"
                />
                <div>
                  <div className="text-xs font-medium text-ink-100">
                    Show REC indicator to users
                  </div>
                  <div className="mt-0.5 text-[0.6875rem] text-ink-400">
                    Displays a subtle compliance badge in the remote session toolbar.
                  </div>
                </div>
              </label>

              <div className="flex items-start gap-3 rounded-lg bg-ink-950/60 p-3 border hairline">
                <ShieldIcon className="mt-0.5 w-4 h-4 shrink-0 text-avocado-400" />
                <div>
                  <div className="text-xs font-medium text-ink-100">DOM Tamper Guard</div>
                  <div className="mt-0.5 text-[0.6875rem] text-ink-400">
                    Automatically restores the watermark if removed or hidden via browser DevTools.
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Recording Storage Health & Auto-Purge Retention */}
          <section className="surface p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <DatabaseIcon className="w-4 h-4 text-avocado-400" />
                <h3 className="eyebrow">Recording Storage &amp; Auto-Purge Retention</h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void storageQuery.refetch()}
                  disabled={storageQuery.isFetching}
                  className="inline-flex items-center gap-1 rounded-lg bg-ink-850 px-2.5 py-1 text-[0.6875rem] font-medium text-ink-300 border hairline hover:bg-ink-800 hover:text-ink-50 disabled:opacity-50"
                >
                  <RefreshIcon className={clsx('w-3 h-3', storageQuery.isFetching && 'animate-spin')} />
                  Refresh
                </button>
                {policy.recordingRetentionDays > 0 && (
                  <button
                    type="button"
                    disabled={purging || saving}
                    onClick={() => void handlePurgeNow()}
                    className="inline-flex items-center gap-1 rounded-lg bg-danger-900/50 px-2.5 py-1 text-[0.6875rem] font-medium text-danger-300 ring-1 ring-inset ring-danger-500/35 hover:bg-danger-900/80 disabled:opacity-50"
                  >
                    <TrashIcon className="w-3 h-3" />
                    {purging ? 'Purging…' : 'Purge expired now'}
                  </button>
                )}
              </div>
            </div>

            {storage ? (
              <div className="space-y-3">
                {/* Volume capacity progress bar */}
                <div className="rounded-lg bg-ink-950/60 p-3.5 border hairline space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-mono text-[0.75rem] text-ink-200">
                      {storage.recordingPath}{' '}
                      <span className="text-ink-500">
                        ({storage.pathWritable ? 'writable' : storage.pathExists ? 'read-only' : 'missing'})
                      </span>
                    </span>
                    <span
                      className={clsx(
                        'font-mono text-[0.75rem] font-semibold',
                        storage.diskUsagePercent >= 90
                          ? 'text-danger-400'
                          : storage.diskUsagePercent >= 75
                            ? 'text-amber-300'
                            : 'text-avocado-300',
                      )}
                    >
                      {formatBytes(storage.diskUsedBytes)} / {formatBytes(storage.diskTotalBytes)} (
                      {storage.diskUsagePercent.toFixed(1)}%)
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-ink-800">
                    <div
                      className={clsx(
                        'h-full rounded-full transition-all',
                        storage.diskUsagePercent >= 90
                          ? 'bg-danger-500'
                          : storage.diskUsagePercent >= 75
                            ? 'bg-amber-400'
                            : 'bg-avocado-500',
                      )}
                      style={{ width: `${Math.min(100, Math.max(1, storage.diskUsagePercent))}%` }}
                    />
                  </div>
                  {(storage.diskUsagePercent >= 85 || !storage.pathWritable) && (
                    <div className="flex items-center gap-2 pt-1 text-[0.6875rem] text-amber-300">
                      <AlertTriangleIcon className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {!storage.pathWritable
                          ? 'Recording path is not writable by custom-api; automatic retention cleanup cannot delete old files.'
                          : 'Disk usage exceeds 85%. Lower the retention window or purge expired recordings to prevent recording failures.'}
                      </span>
                    </div>
                  )}
                </div>

                {/* KPI tiles */}
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 text-xs">
                  <div className="rounded-lg bg-ink-950/60 p-3 border hairline">
                    <div className="text-[0.6875rem] text-ink-400">Recordings Footprint</div>
                    <div className="mt-1 font-mono text-sm font-semibold text-ink-50">
                      {formatBytes(storage.recordingsBytes)}
                    </div>
                    <div className="mt-0.5 text-[0.6875rem] text-ink-500">
                      {storage.recordingDirsCount} session(s) · {storage.recordingFilesCount} file(s)
                    </div>
                  </div>
                  <div className="rounded-lg bg-ink-950/60 p-3 border hairline">
                    <div className="text-[0.6875rem] text-ink-400">Available Disk Space</div>
                    <div className="mt-1 font-mono text-sm font-semibold text-ink-50">
                      {formatBytes(storage.diskAvailableBytes)}
                    </div>
                    <div className="mt-0.5 text-[0.6875rem] text-ink-500">
                      {storage.oldestRecordingAt
                        ? `Oldest: ${new Date(storage.oldestRecordingAt).toLocaleDateString()}`
                        : 'No recordings yet'}
                    </div>
                  </div>
                  <div className="rounded-lg bg-ink-950/60 p-3 border hairline">
                    <div className="text-[0.6875rem] text-ink-400">Expired / Reclaimable</div>
                    <div className="mt-1 font-mono text-sm font-semibold text-ink-50">
                      {storage.retentionDays === 0 ? 'Disabled' : formatBytes(storage.expiredBytes)}
                    </div>
                    <div className="mt-0.5 text-[0.6875rem] text-ink-500">
                      {storage.retentionDays === 0
                        ? 'Keep recordings forever'
                        : `${storage.expiredDirsCount} session(s) > ${storage.retentionDays}d`}
                    </div>
                  </div>
                </div>
              </div>
            ) : storageQuery.isLoading ? (
              <div className="h-24 rounded-lg bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
            ) : null}

            {/* Retention period selector */}
            <div className="space-y-2 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-300">
                  Auto-purge session recordings older than
                </span>
                <div className="inline-flex items-center gap-1.5">
                  <input
                    type="number"
                    min={0}
                    max={3650}
                    value={policy.recordingRetentionDays}
                    onChange={(e) =>
                      applyDraft({ recordingRetentionDays: Math.max(0, Math.min(3650, Number(e.target.value) || 0)) })
                    }
                    aria-label="Recording retention days"
                    className="field w-20 py-1 px-2 text-right font-mono text-xs"
                  />
                  <span className="text-xs text-ink-400">days (0 = forever)</span>
                </div>
              </div>
              <div className="grid grid-cols-6 gap-1 rounded-lg bg-ink-950/70 p-1 border hairline">
                {RETENTION_PRESETS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => applyDraft({ recordingRetentionDays: opt.value })}
                    className={clsx(
                      'rounded-md py-1.5 font-mono text-[0.6875rem] font-medium transition-colors',
                      policy.recordingRetentionDays === opt.value
                        ? 'bg-ink-800 text-avocado-300 ring-1 ring-white/10'
                        : 'text-ink-400 hover:text-ink-200',
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <p className="text-[0.6875rem] text-ink-500">
                Background cleanup runs automatically every 6 hours and logs every deletion to the SHA-256 Audit Log &amp; configured SIEM sinks. Click Save policy above to persist changes.
              </p>
            </div>
          </section>

          {/* Session Timeout & Access Justification */}
          <section className="surface p-5 space-y-4">
            <div className="flex items-center gap-2">
              <ClockIcon className="w-4 h-4 text-avocado-400" />
              <h3 className="eyebrow">Session Controls &amp; Access Justification</h3>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-ink-300">
                Idle session timeout (disconnect unattended remote sessions)
              </div>
              <div className="grid grid-cols-5 gap-1 rounded-lg bg-ink-950/70 p-1 border hairline">
                {IDLE_TIMEOUT_PRESETS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => applyDraft({ idleTimeoutMinutes: opt.value })}
                    className={clsx(
                      'rounded-md py-1.5 text-[0.6875rem] font-medium transition-colors',
                      policy.idleTimeoutMinutes === opt.value
                        ? 'bg-ink-800 text-avocado-300 ring-1 ring-white/10'
                        : 'text-ink-400 hover:text-ink-200',
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <p className="text-[0.6875rem] text-ink-500">
                Users receive a 60-second warning banner with an option to stay connected before auto-disconnect.
              </p>
            </div>

            <label className="flex items-start gap-3 rounded-lg bg-ink-950/60 p-3 border hairline cursor-pointer">
              <input
                type="checkbox"
                checked={policy.requireAccessReason}
                onChange={(e) => applyDraft({ requireAccessReason: e.target.checked })}
                className="mt-0.5 h-4 w-4 rounded accent-avocado-500"
              />
              <div>
                <div className="text-xs font-medium text-ink-100">
                  Require access reason / ticket ID before connecting
                </div>
                <div className="mt-0.5 text-[0.6875rem] text-ink-400">
                  Prompts users to record a ticket number and justification into the Audit Log before launching any remote target.
                </div>
              </div>
            </label>
          </section>

          {/* Allowed Remote Protocols */}
          <section className="surface p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldIcon className="w-4 h-4 text-avocado-400" />
                <h3 className="eyebrow">Allowed Remote Protocols</h3>
              </div>
              <span className="font-mono text-[0.6875rem] text-ink-400">
                {policy.allowedProtocols.length} enabled
              </span>
            </div>
            <p className="text-xs text-ink-400">
              Control which protocols may be created, edited, or imported across connections and templates. At least one protocol must stay enabled. Changes apply immediately on save across all replicas.
            </p>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {PROTOCOL_CATALOG.map((item) => {
                const enabled = policy.allowedProtocols.includes(item.id)
                const isLast = enabled && policy.allowedProtocols.length <= 1
                return (
                  <label
                    key={item.id}
                    className={clsx(
                      'flex items-start gap-3 rounded-lg p-3 border transition-colors cursor-pointer',
                      enabled
                        ? 'bg-avocado-500/10 border-avocado-500/35'
                        : 'bg-ink-950/60 hairline hover:bg-ink-900/60',
                      isLast && 'opacity-80',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={enabled}
                      disabled={isLast}
                      onChange={() => toggleProtocol(item.id)}
                      className="mt-0.5 h-4 w-4 rounded accent-avocado-500"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-ink-100">{item.label}</span>
                        <span className="font-mono text-[0.65rem] text-ink-500">:{item.defaultPort}</span>
                      </div>
                      <p className="mt-0.5 text-[0.6875rem] text-ink-400 leading-snug">
                        {item.description}
                      </p>
                      {item.warning && (
                        <div className="mt-1.5 inline-flex items-center gap-1 rounded bg-amber-950/70 px-1.5 py-0.5 text-[0.625rem] text-amber-300 ring-1 ring-inset ring-amber-500/30">
                          <AlertTriangleIcon className="w-3 h-3 shrink-0" />
                          <span>{item.warning}</span>
                        </div>
                      )}
                    </div>
                  </label>
                )
              })}
            </div>
          </section>

          {/* Audit Retention, RBAC Groups & SSO Enforcement */}
          <section className="surface p-5 space-y-4">
            <div className="flex items-center gap-2">
              <UsersIcon className="w-4 h-4 text-avocado-400" />
              <h3 className="eyebrow">Audit Retention, RBAC Role Groups &amp; SSO Enforcement</h3>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-300">
                  Audit log retention window (compliance floor: 90 days)
                </span>
                <div className="inline-flex items-center gap-1.5">
                  <input
                    type="number"
                    min={90}
                    max={3650}
                    value={policy.auditRetentionDays}
                    onChange={(e) =>
                      applyDraft({
                        auditRetentionDays: Math.max(90, Math.min(3650, Number(e.target.value) || 90)),
                      })
                    }
                    aria-label="Audit log retention days"
                    className="field w-20 py-1 px-2 text-right font-mono text-xs"
                  />
                  <span className="text-xs text-ink-400">days</span>
                </div>
              </div>
              <div className="grid grid-cols-6 gap-1 rounded-lg bg-ink-950/70 p-1 border hairline">
                {AUDIT_RETENTION_PRESETS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => applyDraft({ auditRetentionDays: opt.value })}
                    className={clsx(
                      'rounded-md py-1.5 font-mono text-[0.6875rem] font-medium transition-colors',
                      policy.auditRetentionDays === opt.value
                        ? 'bg-ink-800 text-avocado-300 ring-1 ring-white/10'
                        : 'text-ink-400 hover:text-ink-200',
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 pt-1">
              <div>
                <label htmlFor="rbac-auditor-groups" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Auditor Role Groups (comma-separated)
                </label>
                <input
                  id="rbac-auditor-groups"
                  type="text"
                  value={effectiveAuditorGroupsText}
                  onChange={(e) => {
                    setAuditorGroupsText(e.target.value)
                    setGroupsDirty(true)
                    setDirty(true)
                  }}
                  placeholder="bastion-auditors, auditors"
                  className="field py-2 text-xs font-mono"
                />
                <p className="mt-1 text-[0.65rem] text-ink-500">
                  Read-only access to Audit Log, Session History &amp; Recordings.
                </p>
              </div>
              <div>
                <label htmlFor="rbac-soc-groups" className="block text-xs font-medium text-ink-300 mb-1.5">
                  SOC Operator Groups (comma-separated)
                </label>
                <input
                  id="rbac-soc-groups"
                  type="text"
                  value={effectiveSocGroupsText}
                  onChange={(e) => {
                    setSocGroupsText(e.target.value)
                    setGroupsDirty(true)
                    setDirty(true)
                  }}
                  placeholder="bastion-soc, soc-operators"
                  className="field py-2 text-xs font-mono"
                />
                <p className="mt-1 text-[0.65rem] text-ink-500">
                  Includes live session monitoring &amp; force disconnect rights.
                </p>
              </div>
            </div>

            <label className="flex items-start gap-3 rounded-lg bg-ink-950/60 p-3 border hairline cursor-pointer">
              <input
                type="checkbox"
                checked={policy.enforceSsoForNonAdmins}
                onChange={(e) => applyDraft({ enforceSsoForNonAdmins: e.target.checked })}
                className="mt-0.5 h-4 w-4 rounded accent-avocado-500"
              />
              <div>
                <div className="text-xs font-medium text-ink-100">
                  Enforce SSO (LDAP / OIDC) for non-admin users
                </div>
                <div className="mt-0.5 text-[0.6875rem] text-ink-400">
                  Blocks local Guacamole password sign-in for standard users while keeping system administrators (<code className="font-mono">ADMINISTER</code>) available for break-glass recovery.
                </div>
              </div>
            </label>
          </section>
        </fieldset>

        {/* Right: Live Session Preview */}
        <div className="lg:col-span-5">
          <div className="surface p-5 space-y-4 sticky top-20">
            <div className="flex items-center justify-between gap-2">
              <h3 className="eyebrow">Live Session Preview</h3>
              <div className="inline-flex rounded-lg bg-ink-950/70 p-0.5 border hairline text-[0.6875rem]">
                <button
                  type="button"
                  onClick={() => setPreviewBg('terminal')}
                  className={clsx(
                    'rounded-md px-2.5 py-1 font-medium transition-colors',
                    previewBg === 'terminal'
                      ? 'bg-ink-800 text-ink-50'
                      : 'text-ink-400 hover:text-ink-200',
                  )}
                >
                  Dark SSH
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewBg('desktop')}
                  className={clsx(
                    'rounded-md px-2.5 py-1 font-medium transition-colors',
                    previewBg === 'desktop'
                      ? 'bg-ink-800 text-ink-50'
                      : 'text-ink-400 hover:text-ink-200',
                  )}
                >
                  Light RDP
                </button>
              </div>
            </div>

            {/* Simulated Remote Screen */}
            <div
              className={clsx(
                'relative h-72 w-full overflow-hidden rounded-lg border hairline',
                previewBg === 'terminal' ? 'bg-[#0c0e12] text-zinc-200' : 'bg-[#f4f6f9] text-slate-800',
              )}
            >
              {/* Simulated top pill */}
              <div className="absolute inset-x-0 top-2.5 z-20 flex justify-center">
                <div className="inline-flex items-center gap-1.5 rounded-full bg-zinc-900/90 px-2.5 py-1 text-[0.65rem] text-zinc-200 ring-1 ring-white/10">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  <span className="font-medium">prod-db-bastion-01</span>
                  {policy.showRecordingIndicator && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-red-500/20 px-1.5 py-0.5 font-mono text-[0.6rem] font-semibold text-red-300">
                      <span className="h-1.5 w-1.5 rounded-full bg-red-400" />
                      REC
                    </span>
                  )}
                </div>
              </div>

              {/* Simulated screen contents */}
              {previewBg === 'terminal' ? (
                <div className="p-4 pt-12 font-mono text-[0.6875rem] leading-relaxed text-zinc-400 space-y-1">
                  <div>
                    <span className="text-emerald-400">{session.username}@prod-db-bastion-01</span>
                    <span className="text-zinc-500">:~$</span> systemctl status postgresql
                  </div>
                  <div className="text-emerald-300">● postgresql.service - PostgreSQL RDBMS</div>
                  <div>   Active: active (running) since Wed 2026-12-16</div>
                  <div>   Main PID: 1428 (postgres)</div>
                  <div className="pt-2">
                    <span className="text-emerald-400">{session.username}@prod-db-bastion-01</span>
                    <span className="text-zinc-500">:~$</span> psql -U audit_reader -d finance_prod
                  </div>
                  <div className="text-zinc-500">psql (16.4) · SSL connection (TLSv1.3)</div>
                </div>
              ) : (
                <div className="p-4 pt-12 space-y-3">
                  <div className="rounded-md bg-white p-3 shadow-xs border border-slate-200">
                    <div className="text-xs font-semibold text-slate-800">
                      Windows Server 2025 — Active Directory Console
                    </div>
                    <div className="mt-2 space-y-1.5">
                      <div className="h-2.5 w-3/4 rounded bg-slate-200" />
                      <div className="h-2.5 w-1/2 rounded bg-slate-200" />
                      <div className="h-2.5 w-5/6 rounded bg-slate-100" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="h-16 rounded-md bg-white border border-slate-200 p-2">
                      <div className="h-2 w-14 rounded bg-blue-200" />
                      <div className="mt-2 h-2 w-20 rounded bg-slate-100" />
                    </div>
                    <div className="h-16 rounded-md bg-white border border-slate-200 p-2">
                      <div className="h-2 w-16 rounded bg-emerald-200" />
                      <div className="mt-2 h-2 w-24 rounded bg-slate-100" />
                    </div>
                  </div>
                </div>
              )}

              {/* Live Watermark Layer */}
              <SessionWatermark
                username={session.username}
                connectionName="prod-db-bastion-01"
                protocol={previewBg === 'terminal' ? 'ssh' : 'rdp'}
                policyOverride={policy}
              />
            </div>

            <p className="text-[0.6875rem] text-ink-400 leading-relaxed">
              Dual-tone text rendering ensures the watermark remains legible on both dark terminal screens and bright white RDP applications without blocking mouse or keyboard interaction.
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
