# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `1.x`   | Yes       |
| `< 1.0` | No        |

Security fixes are released on the latest `1.x` minor version as SemVer tags (`v1.x.y`).

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, discussions, or pull requests.**

Instead, please report suspected vulnerabilities privately via **GitHub Private Vulnerability Reporting (Security Advisories)** on this repository:

- `https://github.com/akikungz/guacamole-react-ui/security/advisories/new`

When submitting a report, please include:

- A clear description of the vulnerability and its potential impact
- Affected component (`frontend` / `ui`, `backend` / `custom-api`, `k8s`, or `docker-compose`) and version/tag
- Steps to reproduce or a minimal proof of concept
- Any suggested remediation or configuration workaround (if known)

### Response Targets

- **Initial acknowledgment**: within 72 hours
- **Triage & severity assessment**: within 5 business days
- **Fix / advisory target**: prioritized by severity (Critical/High expedited ahead of regular releases)

We ask reporters to keep vulnerability details confidential until a fix or mitigation has been published.

## Built-In Security Controls

Key security controls included in `1.x`:

- **Credential Vault**: AES-256-GCM encryption for Shared Accounts, identity provider secrets, and SIEM sink secrets, with `CREDENTIAL_VAULT_KEY_PREVIOUS` fallback and `reencrypt-vault` key rotation CLI.
- **Tamper-Evident Audit Log**: PostgreSQL append-only triggers with SHA-256 hash chaining (`prev_hash` / `event_hash`) and batched chain verification.
- **Auth & SCIM Protection**: Per-IP rate limiting, `(IP, username)` lockout, IP spray protection, Nginx `limit_req_zone`, instant cross-replica session revocation (`KillUser` + token revocation cache + Tomcat token purge).
- **SSO & Outbound Hardening**: OIDC PKCE (`S256`), SAML 2.0 XML-DSig verification with assertion replay protection and RSA-SHA1 disabled by default, canonical `PUBLIC_BASE_URL`, SSRF outbound URL guard (`netsec.rs`), and Syslog over TLS (`6514`).
- **Container & Network Isolation**: Non-root `ui` container (`nginxinc/nginx-unprivileged:1.27-alpine`, `uid=101`, port `8080`), dropped Linux capabilities (`capabilities.drop: ["ALL"]`), `allowPrivilegeEscalation: false`, internal-only Apache Guacamole networks, and Kubernetes egress `NetworkPolicy`.
- **CI Security Gates**: ESLint, Vitest, `npm audit --omit=dev --audit-level=high`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, `rustsec/audit-check`, and Trivy container image scanning.
