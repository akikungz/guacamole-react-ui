import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RECORDING_NAME,
  DEFAULT_RECORDING_PATH,
  enforceDefaultRecording,
  filterSchemaForms,
  isAllowedProtocol,
  sanitizeProtocolParams,
  stripRecordingParams,
} from '../connectionPolicy'

describe('connectionPolicy', () => {
  it('enforces mandatory recording parameters and strips exclusion flags', () => {
    const params = enforceDefaultRecording(
      {
        hostname: '10.0.0.10',
        'recording-path': '/tmp/bypass',
        'recording-exclude-output': 'true',
        'recording-exclude-mouse': 'true',
      },
      'ssh',
    )
    expect(params['recording-path']).toBe(DEFAULT_RECORDING_PATH)
    expect(params['recording-name']).toBe(DEFAULT_RECORDING_NAME)
    expect(params['create-recording-path']).toBe('true')
    expect(params['recording-exclude-output']).toBeUndefined()
    expect(params['recording-exclude-mouse']).toBeUndefined()
  })

  it('strips stray SFTP flags on RDP when no SFTP settings are configured', () => {
    const rdpNoSftp = sanitizeProtocolParams('rdp', {
      hostname: '10.0.0.50',
      'enable-sftp': 'true',
      'enable-drive': 'true',
    })
    expect(rdpNoSftp['enable-sftp']).toBeUndefined()
    expect(rdpNoSftp['enable-drive']).toBe('true')

    const rdpWithSftp = sanitizeProtocolParams('rdp', {
      hostname: '10.0.0.50',
      'enable-sftp': 'true',
      'sftp-hostname': '10.0.0.50',
    })
    expect(rdpWithSftp['enable-sftp']).toBe('true')
  })

  it('validates allowed protocols case-insensitively and strips template recording keys', () => {
    expect(isAllowedProtocol('SSH', ['ssh', 'rdp'])).toBe(true)
    expect(isAllowedProtocol('vnc', ['ssh', 'rdp'])).toBe(false)

    const tpl = stripRecordingParams({
      hostname: '10.0.0.1',
      'recording-path': '/custom',
      __credential_id: 'cred-1',
    })
    expect(tpl).toEqual({ hostname: '10.0.0.1' })
  })

  it('hides restricted schema sections while retaining SSH terminal-type in display', () => {
    const filtered = filterSchemaForms([
      {
        name: 'recording',
        fields: [{ name: 'recording-path', type: 'TEXT' }],
      },
      {
        name: 'behavior',
        fields: [{ name: 'terminal-type', type: 'TEXT' }],
      },
      {
        name: 'display',
        fields: [{ name: 'color-scheme', type: 'TEXT' }],
      },
    ])
    expect(filtered.map((f) => f.name)).toEqual(['display'])
    expect(filtered[0].fields?.map((f) => f.name)).toEqual(['color-scheme', 'terminal-type'])
  })
})
