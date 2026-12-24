import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SECURITY_POLICY,
  formatWatermarkTemplate,
  getSecurityPolicy,
  updateSecurityPolicyDraft,
} from '../securityPolicy'

describe('securityPolicy', () => {
  it('substitutes dynamic watermark tokens cleanly', () => {
    const fixedDate = new Date(2026, 11, 24, 9, 5)
    const rendered = formatWatermarkTemplate(
      '{username} · {connection} · {protocol} · {appName} · {date} · {timestamp}',
      {
        username: 'alice',
        connection: 'prod-ssh-01',
        protocol: 'ssh',
        appName: 'Acme Bastion',
        now: fixedDate,
      },
    )
    expect(rendered).toBe(
      'alice · prod-ssh-01 · SSH · Acme Bastion · 2026-12-24 · 2026-12-24 09:05',
    )
  })

  it('clamps out-of-range policy values and enforces 90-day audit retention floor', () => {
    updateSecurityPolicyDraft({
      watermarkOpacity: 200,
      watermarkAngle: -999,
      idleTimeoutMinutes: 9999,
      auditRetentionDays: 7,
      allowedProtocols: [],
    })
    const policy = getSecurityPolicy()
    expect(policy.watermarkOpacity).toBe(45)
    expect(policy.watermarkAngle).toBe(-60)
    expect(policy.idleTimeoutMinutes).toBe(480)
    expect(policy.auditRetentionDays).toBe(90)
    expect(policy.allowedProtocols).toEqual(DEFAULT_SECURITY_POLICY.allowedProtocols)

    // Restore default state for other tests
    updateSecurityPolicyDraft(DEFAULT_SECURITY_POLICY)
  })
})
