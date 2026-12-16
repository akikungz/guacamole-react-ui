import type { SchemaForm as SchemaFormDef } from '../api/types'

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

/** Smart enterprise defaults applied when initializing a new connection per protocol. */
export const PROTOCOL_DEFAULT_PARAMS: Record<string, Record<string, string>> = {
  ssh: {
    port: '22',
    'enable-sftp': 'true',
  },
  rdp: {
    port: '3389',
    'ignore-cert': 'true',
    'resize-method': 'display-update',
  },
  vnc: {
    port: '5900',
  },
  telnet: {
    port: '23',
  },
  kubernetes: {
    port: '443',
    'use-ssl': 'true',
    'ignore-cert': 'true',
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
  telnet: new Set([
    'hostname',
    'port',
    'username',
    'password',
    'read-only',
    'disable-copy',
    'disable-paste',
  ]),
}

/**
 * Automatically enforces mandatory session recording parameters on every
 * created, updated, cloned, or imported connection.
 */
export function enforceDefaultRecording(
  params: Record<string, string | null | undefined>,
): Record<string, string> {
  const clean: Record<string, string> = {}
  for (const [k, v] of Object.entries(params)) {
    if (v === '' || v == null) continue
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
  const out: SchemaFormDef[] = []
  for (const form of forms) {
    const sectionKey = (form.name ?? '').toLowerCase()
    if (HIDDEN_SCHEMA_SECTIONS.has(sectionKey)) continue
    const fields = (form.fields ?? []).filter((f) => {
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
