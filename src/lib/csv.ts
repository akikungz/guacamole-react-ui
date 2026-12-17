/**
 * Neutralize spreadsheet formula injection (=, +, -, @, TAB, CR) and apply RFC 4180 CSV quoting.
 */
export function escapeCsvCell(value: unknown): string {
  const raw = value == null ? '' : String(value)
  const neutralized = /^[=+\-@\t\r]/.test(raw.trimStart()) ? `'${raw}` : raw
  if (/[",\r\n']/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`
  }
  return neutralized
}
