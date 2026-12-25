#!/bin/sh
set -eu

# Generates /tmp/trusted_proxies.conf (writable by unprivileged nginx uid=101)
# from TRUSTED_PROXY_CIDRS (comma- or whitespace-separated IPs/CIDRs, or "none").

DEFAULT_CIDRS="127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7"
RAW="${TRUSTED_PROXY_CIDRS-$DEFAULT_CIDRS}"
OUT="/tmp/trusted_proxies.conf"

NORMALIZED="$(printf '%s' "$RAW" | tr ',\t\r\n' '    ' | xargs)"
LOWER="$(printf '%s' "$NORMALIZED" | tr '[:upper:]' '[:lower:]')"

: > "$OUT"

if [ -z "$NORMALIZED" ] || [ "$LOWER" = "none" ]; then
    printf '# Direct-LAN mode: TRUSTED_PROXY_CIDRS=%s (real_ip disabled)\n' "$LOWER" >> "$OUT"
    exit 0
fi

printf '# Generated from TRUSTED_PROXY_CIDRS\n' >> "$OUT"
for entry in $NORMALIZED; do
    case "$entry" in
        *[!0-9a-fA-F:./]*)
            printf 'ERROR: Invalid TRUSTED_PROXY_CIDRS entry: %s\n' "$entry" >&2
            exit 1
            ;;
    esac
    printf 'set_real_ip_from %s;\n' "$entry" >> "$OUT"
done
printf 'real_ip_header X-Forwarded-For;\n' >> "$OUT"
printf 'real_ip_recursive on;\n' >> "$OUT"
