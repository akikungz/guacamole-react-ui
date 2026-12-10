import { useSyncExternalStore } from 'react'

export interface ConnectionTemplate {
  id: string
  name: string
  description: string
  protocol: string
  parameters: Record<string, string>
  attributes: Record<string, string | null>
  builtIn?: boolean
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
  listeners.forEach((l) => l())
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

export function createTemplate(input: {
  name: string
  description: string
  protocol: string
  parameters: Record<string, string>
  attributes?: Record<string, string | null>
}): ConnectionTemplate {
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

export function updateTemplate(
  id: string,
  patch: Partial<Pick<ConnectionTemplate, 'name' | 'description' | 'protocol' | 'parameters' | 'attributes'>>,
) {
  const next = readCustom().map((t) =>
    t.id === id
      ? {
          ...t,
          ...patch,
          name: patch.name !== undefined ? patch.name.trim() : t.name,
          description: patch.description !== undefined ? patch.description.trim() : t.description,
          updatedAt: Date.now(),
        }
      : t,
  )
  writeCustom(next)
}

export function duplicateTemplate(source: ConnectionTemplate): ConnectionTemplate {
  return createTemplate({
    name: `${source.name} (Copy)`,
    description: source.description,
    protocol: source.protocol,
    parameters: source.parameters,
    attributes: source.attributes,
  })
}

export function deleteTemplate(id: string) {
  writeCustom(readCustom().filter((t) => t.id !== id))
}

export function exportCustomTemplatesJson(): string {
  return JSON.stringify(readCustom(), null, 2)
}

export function importTemplatesJson(jsonText: string): number {
  const parsed = JSON.parse(jsonText) as unknown
  if (!Array.isArray(parsed)) throw new Error('Template file must contain a JSON array.')
  const now = Date.now()
  const incoming: ConnectionTemplate[] = []
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const name = String(obj.name ?? '').trim()
    const protocol = String(obj.protocol ?? '').trim().toLowerCase()
    if (!name || !protocol) continue
    incoming.push({
      id: `tpl-${now}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      description: String(obj.description ?? '').trim(),
      protocol,
      parameters: Object.fromEntries(
        Object.entries((obj.parameters as Record<string, unknown>) ?? {}).map(([k, v]) => [k, String(v ?? '')]),
      ),
      attributes: Object.fromEntries(
        Object.entries((obj.attributes as Record<string, unknown>) ?? {}).map(([k, v]) => [
          k,
          v == null ? null : String(v),
        ]),
      ),
      builtIn: false,
      createdAt: now,
      updatedAt: now,
    })
  }
  if (!incoming.length) throw new Error('No valid templates found in file.')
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
