import type { SchemaForm as SchemaFormDef } from '../api/types'
import { getSecurityPolicy } from './securityPolicy'

/**
 * Standard Guacamole 1.5+ recording tokens.
 * Guacamole's recording storage extension resolves ${HISTORY_PATH}/${HISTORY_UUID}
 * automatically and links the recording directly to the session history entry.
 */
export const DEFAULT_RECORDING_PATH = '${HISTORY_PATH}/${HISTORY_UUID}'
export const DEFAULT_RECORDING_NAME = 'recording'

/** Parameter keys strictly governed by org recording policy (never exposed in UI). */
export const HIDDEN_RECORDING_KEYS = new Set([
  'recording-path',
  'recording-name',
  'recording-exclude-output',
  'recording-exclude-mouse',
  'recording-exclude-touch',
  'recording-include-keys',
  'create-recording-path',
  'recording-write-existing',
  'typescript-path',
  'typescript-name',
  'create-typescript-path',
  'typescript-write-existing',
  '__credential_id',
])

/**
 * Schema sections hidden from connection & template editors to keep setup fast
 * and prevent disabling mandatory recording or tweaking low-level infrastructure flags.
 */
export const HIDDEN_SCHEMA_SECTIONS = new Set([
  'recording',
  'typescript',
  'wol',
  'preconnection-pdu',
  'load-balancing',
  'remoteapp',
  'gateway',
  'repeater',
  'performance',
  'behavior',
])

/** All protocols supported by Guacamole and toggleable from Admin UI (Settings → Security). */
export const ALL_SUPPORTED_PROTOCOLS = ['ssh', 'rdp', 'vnc', 'telnet', 'kubernetes'] as const
export type SupportedProtocol = (typeof ALL_SUPPORTED_PROTOCOLS)[number]

/** Metadata for Admin UI protocol toggles and connection defaults. */
export const PROTOCOL_CATALOG: ReadonlyArray<{
  id: SupportedProtocol
  label: string
  defaultPort: string
  description: string
  warning?: string
}> = [
  {
    id: 'ssh',
    label: 'SSH',
    defaultPort: '22',
    description: 'Encrypted Linux/Unix shell & SFTP file transfer.',
  },
  {
    id: 'rdp',
    label: 'RDP',
    defaultPort: '3389',
    description: 'Windows Remote Desktop with clipboard & drive redirection.',
  },
  {
    id: 'vnc',
    label: 'VNC',
    defaultPort: '5900',
    description: 'Remote framebuffer desktop (Linux GUI, macOS, KVM consoles).',
  },
  {
    id: 'telnet',
    label: 'Telnet',
    defaultPort: '23',
    description: 'Legacy serial/network device terminal.',
    warning: 'Unencrypted cleartext protocol — use only on isolated management networks.',
  },
  {
    id: 'kubernetes',
    label: 'Kubernetes',
    defaultPort: '6443',
    description: 'Interactive pod exec terminal via Kubernetes API server.',
  },
]

export const ALLOWED_PROTOCOLS = ['ssh', 'rdp'] as const

export function isAllowedProtocol(
  protocol: string,
  allowedList?: readonly string[],
): boolean {
  const target = protocol.trim().toLowerCase()
  const effective = allowedList ?? getSecurityPolicy().allowedProtocols
  return effective.some((p) => p.trim().toLowerCase() === target)
}

/** Smart enterprise defaults applied when initializing a new connection per protocol. */
export const PROTOCOL_DEFAULT_PARAMS: Record<string, Record<string, string>> = {
  ssh: {
    port: '22',
    'enable-sftp': 'true',
    'terminal-type': 'xterm-256color',
  },
  rdp: {
    port: '3389',
    'ignore-cert': 'true',
    'resize-method': 'display-update',
    'enable-drive': 'true',
    'create-drive-path': 'true',
    'drive-name': 'Guacamole Drive',
    'drive-path': '/tmp/guac-drive/${GUAC_USERNAME}',
  },
  vnc: {
    port: '5900',
  },
  telnet: {
    port: '23',
  },
  kubernetes: {
    port: '6443',
    'use-ssl': 'true',
  },
}

/** Primary fields rendered directly in the streamlined Quick Setup section per protocol. */
export const ESSENTIAL_FIELD_KEYS: Record<string, Set<string>> = {
  ssh: new Set([
    'hostname',
    'port',
    'username',
    'password',
    'private-key',
    'passphrase',
    'enable-sftp',
    'read-only',
    'disable-copy',
    'disable-paste',
  ]),
  rdp: new Set([
    'hostname',
    'port',
    'username',
    'password',
    'domain',
    'security',
    'ignore-cert',
    'resize-method',
    'enable-drive',
    'create-drive-path',
    'drive-name',
    'drive-path',
    'read-only',
    'disable-copy',
    'disable-paste',
  ]),
  vnc: new Set([
    'hostname',
    'port',
    'username',
    'password',
    'read-only',
    'disable-copy',
    'disable-paste',
  ]),
  telnet: new Set([
    'hostname',
    'port',
    'username',
    'password',
    'read-only',
    'disable-copy',
    'disable-paste',
  ]),
  kubernetes: new Set([
    'hostname',
    'port',
    'namespace',
    'pod',
    'container',
    'use-ssl',
    'ignore-cert',
    'read-only',
  ]),
}

const RDP_SFTP_CONFIG_KEYS = [
  'sftp-hostname',
  'sftp-username',
  'sftp-password',
  'sftp-private-key',
  'sftp-directory',
  'sftp-root-directory',
] as const

/**
 * In RDP, Clipboard and Drag & Drop file transfer work natively via RDP Clipboard
 * and RDP Drive Redirection (`enable-drive`) without SFTP. If no SFTP settings are
 * configured on an RDP connection, explicitly disable SFTP so guacd does not attempt
 * an unnecessary SFTP handshake.
 */
export function sanitizeProtocolParams(
  protocol: string | undefined,
  params: Record<string, string | null | undefined>,
): Record<string, string> {
  const clean: Record<string, string> = {}
  for (const [k, v] of Object.entries(params)) {
    if (v === '' || v == null) continue
    clean[k] = v
  }
  if (protocol?.trim().toLowerCase() === 'rdp') {
    const hasSftpConfig = RDP_SFTP_CONFIG_KEYS.some((k) => Boolean(clean[k]?.trim()))
    if (!hasSftpConfig) {
      delete clean['enable-sftp']
      for (const k of Object.keys(clean)) {
        if (k.startsWith('sftp-')) delete clean[k]
      }
    }
  }
  return clean
}

/**
 * Automatically enforces mandatory session recording parameters (and RDP SFTP hygiene)
 * on every created, updated, cloned, or imported connection.
 */
export function enforceDefaultRecording(
  params: Record<string, string | null | undefined>,
  protocol?: string,
): Record<string, string> {
  const base = sanitizeProtocolParams(protocol, params)
  const clean: Record<string, string> = {}
  for (const [k, v] of Object.entries(base)) {
    // Prevent disabling video/mouse capture via imported or stale configs.
    if (k === 'recording-exclude-output' || k === 'recording-exclude-mouse') continue
    clean[k] = v
  }
  clean['recording-path'] = DEFAULT_RECORDING_PATH
  clean['recording-name'] = DEFAULT_RECORDING_NAME
  clean['create-recording-path'] = 'true'
  return clean
}

/** Strip recording/typescript fields when saving reusable templates (recording is enforced at connection creation). */
export function stripRecordingParams(
  params: Record<string, string | null | undefined>,
): Record<string, string> {
  const clean: Record<string, string> = {}
  for (const [k, v] of Object.entries(params)) {
    if (v === '' || v == null) continue
    if (HIDDEN_RECORDING_KEYS.has(k)) continue
    clean[k] = v
  }
  return clean
}

/** Filter schema forms to hide recording, typescript, WoL, and optional already-rendered essential fields. */
export function filterSchemaForms(
  forms: SchemaFormDef[],
  options: { excludeKeys?: Set<string> } = {},
): SchemaFormDef[] {
  const { excludeKeys } = options
  // Expose SSH terminal-type inside Display settings even though the upstream `behavior` section is hidden.
  const terminalTypeField = forms
    .find((f) => (f.name ?? '').toLowerCase() === 'behavior')
    ?.fields?.find((f) => f.name === 'terminal-type')

  const out: SchemaFormDef[] = []
  for (const form of forms) {
    const sectionKey = (form.name ?? '').toLowerCase()
    if (HIDDEN_SCHEMA_SECTIONS.has(sectionKey)) continue
    const rawFields =
      sectionKey === 'display' &&
      terminalTypeField &&
      !(form.fields ?? []).some((f) => f.name === 'terminal-type')
        ? [...(form.fields ?? []), terminalTypeField]
        : (form.fields ?? [])
    const fields = rawFields.filter((f) => {
      if (HIDDEN_RECORDING_KEYS.has(f.name)) return false
      if (excludeKeys?.has(f.name)) return false
      return true
    })
    if (fields.length > 0) {
      out.push({ ...form, fields })
    }
  }
  return out
}
