import { useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import { useBranding } from '../lib/branding'
import {
  formatWatermarkTemplate,
  useSecurityPolicy,
  type SecurityPolicy,
  type WatermarkDensity,
  type WatermarkFontSize,
} from '../lib/securityPolicy'

interface SessionWatermarkProps {
  username: string
  connectionName: string
  protocol?: string
  /** Override org policy (used for live preview in Admin settings). */
  policyOverride?: SecurityPolicy
  /** Optional prefix for audit playback mode. */
  subtextOverride?: string
  /** Enable MutationObserver anti-tamper self-healing on live sessions. */
  guard?: boolean
  /** Callback fired if watermark remains hidden/removed across consecutive tamper checks. */
  onTamperDetected?: () => void
  className?: string
}

const DENSITY_TILES: Record<WatermarkDensity, { w: number; h: number }> = {
  sparse: { w: 460, h: 240 },
  medium: { w: 340, h: 175 },
  dense: { w: 245, h: 125 },
}

const FONT_SIZES: Record<WatermarkFontSize, { main: number; sub: number }> = {
  sm: { main: 11, sub: 9 },
  md: { main: 13, sub: 10 },
  lg: { main: 15.5, sub: 11.5 },
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function buildWatermarkSvgDataUrl(opts: {
  mainLine: string
  subLine: string
  opacity: number
  density: WatermarkDensity
  angle: number
  fontSize: WatermarkFontSize
}): string {
  const { w, h } = DENSITY_TILES[opts.density]
  const sizes = FONT_SIZES[opts.fontSize]
  const cx = w / 2
  const cy = h / 2
  const mainEsc = escapeXml(opts.mainLine)
  const subEsc = escapeXml(opts.subLine)
  const alpha = (opts.opacity / 100).toFixed(3)

  // Dual-tone text (subtle dark stroke + crisp light fill) ensures visibility on
  // both dark SSH terminals and bright white Windows RDP screens.
  const subNode = subEsc
    ? `<text x="${cx}" y="${cy - sizes.main * 0.65}" text-anchor="middle" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="${sizes.sub}" font-weight="700" letter-spacing="2.2" fill="#ffffff" stroke="#000000" stroke-width="1.6" paint-order="stroke" stroke-linejoin="round">${subEsc}</text>`
    : ''

  const mainY = subEsc ? cy + sizes.main * 0.72 : cy + sizes.main * 0.35

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <g transform="rotate(${opts.angle} ${cx} ${cy})" opacity="${alpha}">
      ${subNode}
      <text x="${cx}" y="${mainY}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="${sizes.main}" font-weight="600" fill="#ffffff" stroke="#000000" stroke-width="1.8" paint-order="stroke" stroke-linejoin="round">${mainEsc}</text>
    </g>
  </svg>`

  return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`
}

export function SessionWatermark({
  username,
  connectionName,
  protocol,
  policyOverride,
  subtextOverride,
  guard = false,
  onTamperDetected,
  className,
}: SessionWatermarkProps) {
  const orgPolicy = useSecurityPolicy()
  const branding = useBranding()
  const policy = policyOverride ?? orgPolicy

  const [now, setNow] = useState(() => new Date())
  const [integrityKey, setIntegrityKey] = useState(0)
  const hostRef = useRef<HTMLDivElement>(null)
  const layerRef = useRef<HTMLDivElement>(null)
  const strikesRef = useRef(0)
  const onTamperDetectedRef = useRef(onTamperDetected)

  useEffect(() => {
    onTamperDetectedRef.current = onTamperDetected
  }, [onTamperDetected])

  const needsLiveClock =
    policy.watermarkEnabled &&
    (policy.watermarkText.includes('{timestamp}') || policy.watermarkSubtext.includes('{timestamp}'))

  useEffect(() => {
    if (!needsLiveClock) return
    const id = window.setInterval(() => setNow(new Date()), 15_000)
    return () => window.clearInterval(id)
  }, [needsLiveClock])

  const backgroundImage = useMemo(() => {
    if (!policy.watermarkEnabled) return ''
    const ctx = {
      username,
      connection: connectionName,
      protocol,
      appName: branding.appName,
      now,
    }
    const mainLine = formatWatermarkTemplate(policy.watermarkText, ctx)
    const subLine = subtextOverride ?? formatWatermarkTemplate(policy.watermarkSubtext, ctx)
    return buildWatermarkSvgDataUrl({
      mainLine,
      subLine,
      opacity: policy.watermarkOpacity,
      density: policy.watermarkDensity,
      angle: policy.watermarkAngle,
      fontSize: policy.watermarkFontSize,
    })
  }, [
    policy.watermarkEnabled,
    policy.watermarkText,
    policy.watermarkSubtext,
    policy.watermarkOpacity,
    policy.watermarkDensity,
    policy.watermarkAngle,
    policy.watermarkFontSize,
    username,
    connectionName,
    protocol,
    branding.appName,
    subtextOverride,
    now,
  ])

  // Tamper-resistant guard: restore watermark immediately if removed or hidden via DevTools.
  useEffect(() => {
    if (!guard || !policy.watermarkEnabled) return
    const host = hostRef.current
    const layer = layerRef.current
    if (!host || !layer) return

    const expectedBg = backgroundImage
    const restore = () => setIntegrityKey((k) => k + 1)

    const parentObserver = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'childList' && !host.contains(layer)) {
          restore()
          return
        }
      }
    })

    const attrObserver = new MutationObserver(() => {
      const style = window.getComputedStyle(layer)
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        Number(style.opacity) < 0.9 ||
        layer.style.backgroundImage !== expectedBg
      ) {
        restore()
      }
    })

    parentObserver.observe(host, { childList: true })
    attrObserver.observe(layer, { attributes: true, attributeFilter: ['style', 'class', 'hidden'] })

    const verifyInterval = window.setInterval(() => {
      const rect = layer.getBoundingClientRect()
      const style = window.getComputedStyle(layer)
      const hostStyle = window.getComputedStyle(host)
      const hidden =
        !host.isConnected ||
        !layer.isConnected ||
        hostStyle.display === 'none' ||
        hostStyle.visibility === 'hidden' ||
        Number(hostStyle.opacity) < 0.5 ||
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        Number(style.opacity) < 0.5 ||
        rect.width < 10 ||
        rect.height < 10 ||
        layer.style.backgroundImage !== expectedBg

      if (hidden) {
        strikesRef.current += 1
        restore()
        if (strikesRef.current >= 2) {
          onTamperDetectedRef.current?.()
        }
      } else {
        strikesRef.current = 0
      }
    }, 2000)

    return () => {
      window.clearInterval(verifyInterval)
      parentObserver.disconnect()
      attrObserver.disconnect()
    }
  }, [guard, policy.watermarkEnabled, backgroundImage, integrityKey])

  if (!policy.watermarkEnabled) return null

  return (
    <div
      ref={hostRef}
      aria-hidden="true"
      className={clsx('pointer-events-none select-none absolute inset-0 z-10 overflow-hidden', className)}
    >
      <div
        key={integrityKey}
        ref={layerRef}
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          userSelect: 'none',
          opacity: 1,
          visibility: 'visible',
          display: 'block',
          backgroundImage,
          backgroundRepeat: 'repeat',
          backgroundPosition: 'center',
        }}
      />
    </div>
  )
}
