import { useSyncExternalStore } from 'react'
import {
  deleteServerTemplate,
  fetchServerTemplates,
  postImportServerTemplates,
  postServerTemplate,
  putServerTemplate,
  type TemplateInput,
} from '../api/customApi'

export interface ConnectionTemplate {
  id: string
  name: string
  description: string
  protocol: string
  parameters: Record<string, string>
  attributes: Record<string, string | null>
  builtIn?: boolean
  createdBy?: string | null
  updatedBy?: string | null
  createdAt: number
  updatedAt: number
}

const STORAGE_KEY = 'GUAC_REACT_CONNECTION_TEMPLATES'

export const BUILTIN_TEMPLATES: ConnectionTemplate[] = [
  {
    id: 'builtin-ssh-sftp',
    name: 'Linux SSH + SFTP',
    description: 'Standard OpenSSH shell with SFTP file transfer and 256-color dark terminal.',
    protocol: 'ssh',
    parameters: {
      port: '22',
      'enable-sftp': 'true',
      'color-scheme': 'gray-black',
      'font-size': '11',
      'terminal-type': 'xterm-256color',
    },
    attributes: {},
    builtIn: true,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'builtin-rdp-windows',
    name: 'Windows RDP Desktop',
    description: 'Windows Remote Desktop with NLA security, dynamic display resize, and shared drive.',
    protocol: 'rdp',
    parameters: {
      port: '3389',
      security: 'nla',
      'ignore-cert': 'true',
      'resize-method': 'display-update',
      'enable-drive': 'true',
      'create-drive-path': 'true',
      'drive-name': 'Guacamole Drive',
    },
    attributes: {},
    builtIn: true,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'builtin-vnc-desktop',
    name: 'Linux VNC Desktop',
    description: 'Standard X11 VNC desktop session on port 5900.',
    protocol: 'vnc',
    parameters: {
      port: '5900',
    },
    attributes: {},
    builtIn: true,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'builtin-kubernetes',
    name: 'Kubernetes Pod Shell',
    description: 'Attach or exec into a Kubernetes container over the cluster API.',
    protocol: 'kubernetes',
    parameters: {
      port: '443',
      namespace: 'default',
      'color-scheme': 'gray-black',
    },
    attributes: {},
    builtIn: true,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'builtin-telnet',
    name: 'Network Device (Telnet)',
    description: 'Classic Telnet console session for lab routers and switches.',
    protocol: 'telnet',
    parameters: {
      port: '23',
      'color-scheme': 'green-black',
    },
    attributes: {},
    builtIn: true,
    createdAt: 0,
    updatedAt: 0,
  },
]

const SECRET_KEY_RE = /pass|secret|key|token|pin/i

/** Strip sensitive credential parameters (e.g. password, private-key) before saving a template. */
export function stripSecretParams(params: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(params)) {
    if (!SECRET_KEY_RE.test(k) && v !== '') out[k] = v
  }
  return out
}

const listeners = new Set<() => void>()
let cachedCustom: ConnectionTemplate[] | null = null
let cachedAll: ConnectionTemplate[] | null = null
let apiConnected = false

function emit() {
  listeners.forEach((l) => l())
}

function readCustom(): ConnectionTemplate[] {
  if (cachedCustom) return cachedCustom
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : []
    cachedCustom = Array.isArray(parsed) ? (parsed as ConnectionTemplate[]) : []
  } catch {
    cachedCustom = []
  }
  return cachedCustom
}

function writeCustom(list: ConnectionTemplate[]) {
  cachedCustom = list
  cachedAll = null
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list))
  } catch {
    /* storage unavailable */
  }
  emit()
}

export function isTemplatesApiConnected(): boolean {
  return apiConnected
}

export function getAllTemplates(): ConnectionTemplate[] {
  if (!cachedAll) {
    cachedAll = [...readCustom(), ...BUILTIN_TEMPLATES]
  }
  return cachedAll
}

export function getTemplateById(id: string): ConnectionTemplate | undefined {
  return getAllTemplates().find((t) => t.id === id)
}

/** Pull shared organization templates from the Rust API (PostgreSQL). */
export async function syncTemplatesFromServer(): Promise<void> {
  try {
    const remote = await fetchServerTemplates()
    apiConnected = true
    writeCustom(remote.map((t) => ({ ...t, builtIn: false })))
  } catch {
    /* standalone mode without Rust API — keep localStorage templates */
  }
}

export async function createTemplate(input: TemplateInput): Promise<ConnectionTemplate> {
  if (apiConnected) {
    const created = await postServerTemplate(input)
    const entry: ConnectionTemplate = { ...created, builtIn: false }
    writeCustom([entry, ...readCustom().filter((t) => t.id !== entry.id)])
    return entry
  }
  // Try API first in case it came online; fall back to localStorage on network/502 error.
  try {
    const created = await postServerTemplate(input)
    apiConnected = true
    const entry: ConnectionTemplate = { ...created, builtIn: false }
    writeCustom([entry, ...readCustom().filter((t) => t.id !== entry.id)])
    return entry
  } catch {
    const now = Date.now()
    const tpl: ConnectionTemplate = {
      id: `tpl-${now}-${Math.random().toString(36).slice(2, 7)}`,
      name: input.name.trim(),
      description: input.description.trim(),
      protocol: input.protocol,
      parameters: { ...input.parameters },
      attributes: { ...(input.attributes ?? {}) },
      builtIn: false,
      createdAt: now,
      updatedAt: now,
    }
    writeCustom([tpl, ...readCustom()])
    return tpl
  }
}

export async function updateTemplate(
  id: string,
  patch: TemplateInput,
): Promise<ConnectionTemplate | undefined> {
  if (apiConnected) {
    const updated = await putServerTemplate(id, patch)
    const entry: ConnectionTemplate = { ...updated, builtIn: false }
    writeCustom(readCustom().map((t) => (t.id === id ? entry : t)))
    return entry
  }

  let updatedEntry: ConnectionTemplate | undefined
  const next = readCustom().map((t) => {
    if (t.id !== id) return t
    updatedEntry = {
      ...t,
      name: patch.name.trim(),
      description: patch.description.trim(),
      protocol: patch.protocol,
      parameters: { ...patch.parameters },
      attributes: { ...(patch.attributes ?? t.attributes) },
      updatedAt: Date.now(),
    }
    return updatedEntry
  })
  writeCustom(next)
  return updatedEntry
}

export async function duplicateTemplate(source: ConnectionTemplate): Promise<ConnectionTemplate> {
  return createTemplate({
    name: `${source.name} (Copy)`,
    description: source.description,
    protocol: source.protocol,
    parameters: source.parameters,
    attributes: source.attributes,
  })
}

export async function deleteTemplate(id: string): Promise<void> {
  if (apiConnected) {
    await deleteServerTemplate(id)
  }
  writeCustom(readCustom().filter((t) => t.id !== id))
}

export function exportCustomTemplatesJson(): string {
  return JSON.stringify(readCustom(), null, 2)
}

export async function importTemplatesJson(jsonText: string): Promise<number> {
  const parsed = JSON.parse(jsonText) as unknown
  if (!Array.isArray(parsed)) throw new Error('Template file must contain a JSON array.')
  const inputs: TemplateInput[] = []
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const name = String(obj.name ?? '').trim()
    const protocol = String(obj.protocol ?? '').trim().toLowerCase()
    if (!name || !protocol) continue
    inputs.push({
      name,
      description: String(obj.description ?? '').trim(),
      protocol,
      parameters: Object.fromEntries(
        Object.entries((obj.parameters as Record<string, unknown>) ?? {}).map(([k, v]) => [
          k,
          String(v ?? ''),
        ]),
      ),
      attributes: Object.fromEntries(
        Object.entries((obj.attributes as Record<string, unknown>) ?? {}).map(([k, v]) => [
          k,
          v == null ? null : String(v),
        ]),
      ),
    })
  }
  if (!inputs.length) throw new Error('No valid templates found in file.')

  if (apiConnected) {
    const created = await postImportServerTemplates(inputs)
    writeCustom([...created.map((t) => ({ ...t, builtIn: false })), ...readCustom()])
    return created.length
  }

  const now = Date.now()
  const incoming: ConnectionTemplate[] = inputs.map((inp) => ({
    id: `tpl-${now}-${Math.random().toString(36).slice(2, 7)}`,
    name: inp.name,
    description: inp.description,
    protocol: inp.protocol,
    parameters: inp.parameters,
    attributes: inp.attributes ?? {},
    builtIn: false,
    createdAt: now,
    updatedAt: now,
  }))
  writeCustom([...incoming, ...readCustom()])
  return incoming.length
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) {
      cachedCustom = null
      cachedAll = null
      listener()
    }
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useConnectionTemplates(): ConnectionTemplate[] {
  return useSyncExternalStore(subscribe, getAllTemplates)
}

export function useTemplatesApiStatus(): boolean {
  return useSyncExternalStore(subscribe, isTemplatesApiConnected)
}
