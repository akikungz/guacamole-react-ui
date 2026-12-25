# Hands-On Deployment & Capacity Sizing Guide

This guide provides step-by-step instructions for deploying **Guacamole React UI (Enterprise Bastion)** across every supported mode in this repository—from single-host Docker Compose to 3-node Kubernetes High Availability—along with pre-deployment checklists, Day-1 Admin UI onboarding, and resource sizing formulas based on concurrent users and connections.

---

## 1. Architecture Overview & Deployment Mode Selector

The runtime stack consists of **4 core application components** plus PostgreSQL and shared session recording storage. No sidecar containers are required for identity providers or SIEM log collectors:

```mermaid
flowchart LR
    Client["Client Browser"] -->|HTTPS :443 / :8080| UI["ui (Nginx SPA)"]
    UI -->|Internal HTTP/WS| API["custom-api (Rust Gateway)"]
    API -->|Internal HTTP/WS| Guac["guacamole (Tomcat 1.6.0)"]
    Guac -->|TCP :4822| Guacd["guacd (Proxy Daemon)"]
    API -->|SQLx + LISTEN/NOTIFY| PG[("postgres (PG 16)")]
    Guac -->|JDBC| PG
    Guacd -->|Write .guac| Rec[("/record Storage")]
    Guac -->|Read-only| Rec
    API -->|Health & Purge| Rec
    Guacd --> Targets["SSH / RDP / VNC / Telnet / K8s Targets"]
    API --> External["OIDC / SAML / LDAP / SCIM / SIEM"]
```

> [!TIP]
> **No policy env vars or container restarts required:** Allowed protocols (`ssh`, `rdp`, `vnc`, `telnet`, `kubernetes`), **OpenID Connect (OIDC)**, **SAML 2.0**, **LDAP / Active Directory**, **SCIM 2.0**, **RBAC role groups**, **audit/recording retention**, and **SIEM log forwarding (Webhook / Syslog)** are all configured live in the **Admin UI** and synchronized across replicas via PostgreSQL `LISTEN/NOTIFY`.

### Deployment Mode Comparison Matrix

| Deployment Mode | Manifest / Overlay | Best For | HA / Failover | `/record` Storage | Complexity |
| --- | --- | --- | --- | --- | --- |
| **1. Docker Compose (Build from Source)** | [`docker-compose.yml`](../docker-compose.yml) | Development, local customizations, demo targets (`--profile demo`) | None (single host) | Local Docker volume | Low |
| **2. Docker Compose (Pre-built GHCR Images)** | [`docker-compose.ghcr.yml`](../docker-compose.ghcr.yml) | Small single-host production without a local build toolchain | None (single host) | Local Docker volume | Low |
| **3. Kubernetes Dev / Single-Node** | [`k8s/overlays/dev`](../k8s/overlays/dev/kustomization.yaml) | Lab clusters on `kind`, `k3s`, or `minikube` (NodePort `:30080`) | None (1 replica) | `ReadWriteOnce` (`RWO`) | Low–Medium |
| **4. Kubernetes Production (Standard)** | [`k8s/overlays/prod`](../k8s/overlays/prod/kustomization.yaml) | Standard production (`ui` & `custom-api` = 2 replicas + Ingress TLS) | Partial (single DB/Guacamole pod) | `ReadWriteMany` (`RWX`) | Medium |
| **5. Kubernetes High Availability (Enterprise HA)** | [`k8s/overlays/ha`](../k8s/overlays/ha/kustomization.yaml) | Enterprise production requiring minimal failover downtime (CNPG 3-instance + Active-Standby) | Full HA across all tiers | `ReadWriteMany` (`RWX`) | High |

*(For local 3-node HA failover testing with `k3d`, use [`k8s/overlays/ha-dev`](../k8s/overlays/ha-dev/kustomization.yaml).)*

---

## 2. Pre-Deployment Checklist

Complete these checks before deploying to any environment:

### 2.1 Secrets & Encryption Keys (Critical)

Generate unique secrets per environment and **back up `CREDENTIAL_VAULT_KEY` in a password manager or KMS immediately**:

```bash
# PostgreSQL password
openssl rand -base64 24

# Master key for AES-256-GCM (Shared Accounts, IdP secrets, SIEM secrets)
openssl rand -hex 32
```

> [!WARNING]
> **Always set an explicit `CREDENTIAL_VAULT_KEY`.** If left empty, `custom-api` falls back to deriving a key from `DATABASE_URL` (displaying an amber warning banner in the Admin UI). Rotating `POSTGRES_PASSWORD` without an explicit vault key will render all stored Shared Accounts, identity provider secrets, and SIEM sink secrets **undecryptable**.

### 2.2 Network, Firewall & Real Client IP Preservation

- **Inbound exposure**: Expose **only** `ui` (`:8080` behind a TLS reverse proxy, or Ingress `:443`). **Never** expose `custom-api:3001`, `guacamole:8080`, `guacd:4822`, or `postgres:5432` externally.
- **Outbound firewall rules**:
  - From **`guacd`** to target hosts: `22/tcp` (SSH), `3389/tcp` (RDP), `5900/tcp` (VNC), `23/tcp` (Telnet), `6443/tcp` (Kubernetes API)—open only the protocols you enable.
  - From **`custom-api`** to external services (when enabled): `443/tcp` (OIDC / SAML / Webhook SIEM), `389/636` (LDAP / LDAPS), `514` or `6514` (Syslog UDP/TCP).
- **Preserving real client IPs in Audit Log**:
  - The `ui` Nginx container generates `/tmp/trusted_proxies.conf` at startup from `TRUSTED_PROXY_CIDRS` (default: `127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7`) with `real_ip_recursive on` and forwards `X-Real-IP` to `custom-api`. Set `TRUSTED_PROXY_CIDRS=none` for direct-LAN deployments without a reverse proxy, or list only your exact proxy/Ingress CIDRs.
  - **Behind a reverse proxy (Docker Compose)**: Forward `X-Forwarded-For` and `X-Forwarded-Proto` to `ui`.
  - **Kubernetes Ingress**: Set `externalTrafficPolicy: Local` on the Ingress Controller Service and enable forwarded headers (e.g., `use-forwarded-headers: "true"` in `ingress-nginx`).
  - **Kubernetes NodePort**: Set `externalTrafficPolicy: Local` on `Service/ui` and run a `ui` pod on every node receiving traffic (see `k8s/overlays/ha-dev/patch-ha-dev.yaml`).

### 2.3 Enterprise PKI, Metrics & Database Pool Tuning (Optional)

- **Custom / Private Root CA**: `custom-api` trusts both WebPKI public roots and OS native roots (`/etc/ssl/certs`). To trust an internal corporate CA globally across OIDC, SAML metadata, LDAPS/StartTLS, Webhook SIEM, and Syslog-TLS, mount your PEM bundle into `custom-api` and set `CUSTOM_CA_CERT_PATH=/etc/ssl/custom/corp-root-ca.pem` (or paste a per-provider/per-sink **Custom CA Certificate PEM** directly inside the Admin UI).
- **Prometheus Metrics**: `GET /custom-api/metrics` exposes Prometheus text exposition format (`0.0.4`). Set `METRICS_BEARER_TOKEN` (recommended) for scraper authentication via `Authorization: Bearer <token>`, or scrape with a `Guacamole-Token` holding `audit.read` / `ADMINISTER`.
- **Database Pool Size**: Tune `DB_MAX_CONNECTIONS` (default `10`, clamped `2..=100`) for large HA deployments.
- **Enterprise Custom Roles (RBAC)**: Built-in system roles (`Auditor`, `SOC Analyst (L1)`, `SOC Operator (L2)`, `PAM / Vault Operator`, `Security & SIEM Admin`, `Identity Admin`) and custom roles with 14 granular permissions are managed under **Administration → Roles** (and directly inside each User / User Group editor).

### 2.3 DNS & TLS / HTTPS

Use **HTTPS in production** for the following reasons:
- Browser Clipboard API (copy/paste between local device and remote SSH/RDP sessions) requires a Secure Context (`https://` or `localhost`).
- WebSocket tunnels must run over `wss://` to protect credentials and keystrokes in transit.
- OIDC/SAML callback URLs and SCIM 2.0 Bearer tokens require TLS in production.
- Upstream reverse proxies and Ingress resources must configure long read/send timeouts (`3600s`), disable buffering (`proxy_buffering off`), and allow unrestricted upload sizes (`client_max_body_size 0`) for large file transfers and long-lived sessions.

### 2.4 Storage (Separate Database Disk from `/record`)

| Data Type | Recommended Storage | Access Mode & Permissions |
| --- | --- | --- |
| **PostgreSQL (`pgdata`)** | SSD / NVMe local disk or block volume (`ReadWriteOnce`) | **Never place PostgreSQL data on NFS.** Configure separate backups/PITR. |
| **Session Recordings (`/record`)** | Docker Compose: local volume or bind mount<br>Multi-node K8s: **`ReadWriteMany` (`RWX`)** (Longhorn RWX, CephFS, NFSv4, AWS EFS, Azure Files) | UID/GID `1001:1001` (directories `2750`, files `0640`). In Kubernetes, `guacd` (`rw`), `guacamole` (`ro`), and `custom-api` (`rw`) mount `/record` concurrently across nodes. |

### 2.5 Kubernetes Cluster Prerequisites (`prod` & `ha`)

- Kubernetes `>= 1.28`
- Ingress Controller (manifests default to `ingressClassName: nginx`) and TLS secret `bastion-tls` (or `cert-manager`)
- CNI supporting `NetworkPolicy` (e.g., Calico, Cilium, Flannel+kube-router) to isolate `postgres`, `guacamole`, and `guacd`
- Check `NGINX_RESOLVER` in `k8s/base/configmap.yaml`: defaults to `kube-dns.kube-system.svc.cluster.local`. If your cluster uses a different DNS service name, override it with the CoreDNS ClusterIP (e.g., `10.96.0.10` on kubeadm or `10.43.0.10` on k3s).
- **Additional requirements for `overlays/ha`**:
  - At least **3 worker/server nodes** (for pod anti-affinity and etcd quorum)
  - **CloudNativePG Operator `v1.31.0`**
  - Scale **`coredns` replicas `>= 2`** and **`cnpg-controller-manager` replicas `>= 2`** to minimize failover latency (see [`k8s/HA-FAILOVER-TUNING.md`](../k8s/HA-FAILOVER-TUNING.md))

---

## 3. Hands-On Deployment Guides

### 3.1 Docker Compose — Build from Source (`docker-compose.yml`)

Best for development, running modified source code, or testing with bundled demo SSH/VNC targets.

```bash
# 1) Create .env and populate generated secrets
cp .env.example .env
echo "POSTGRES_PASSWORD=$(openssl rand -base64 24)"
echo "CREDENTIAL_VAULT_KEY=$(openssl rand -hex 32)"
# Update POSTGRES_PASSWORD and CREDENTIAL_VAULT_KEY in .env with the generated values
$EDITOR .env

# 2) Build and launch the core 4-service stack
docker compose up -d --build

# (Optional, dev/demo only) Include demo SSH/VNC targets and seed users
# SEED_DEMO_DATA=true docker compose --profile demo up -d --build

# 3) Verify status and health
docker compose ps
curl -sf http://localhost:8080/custom-api/health
```

**Example Nginx TLS Reverse Proxy (placed in front of `:8080` in production):**

```nginx
server {
    listen 443 ssl http2;
    server_name bastion.example.com;

    ssl_certificate     /etc/ssl/certs/bastion.crt;
    ssl_certificate_key /etc/ssl/private/bastion.key;

    client_max_body_size 0;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        "upgrade";
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

**Upgrade:**
```bash
git pull
docker compose up -d --build
```

---

### 3.2 Docker Compose — Pre-built GHCR Images (`docker-compose.ghcr.yml`)

Best for single-host production deployments without installing Rust or Node.js build toolchains.

```bash
# 1) Configure .env with strong POSTGRES_PASSWORD and CREDENTIAL_VAULT_KEY
cp .env.example .env
$EDITOR .env

# 2) (Recommended) Pin a release tag (only stable v*.*.* releases update :latest)
export IMAGE_OWNER=akikungz
export IMAGE_TAG=1.1.0   # pin to a release tag (e.g. 1.1.0); use 'dev' for staging

# 3) Pull images and start the stack
docker compose -f docker-compose.ghcr.yml pull
docker compose -f docker-compose.ghcr.yml up -d

# 4) Verify health
docker compose -f docker-compose.ghcr.yml ps
curl -sf http://localhost:8080/custom-api/health
```

**Upgrade:** Update `IMAGE_TAG` (if pinned), then run `docker compose -f docker-compose.ghcr.yml pull && docker compose -f docker-compose.ghcr.yml up -d`. Embedded SQLx migrations run automatically when `custom-api` starts. Always back up PostgreSQL before Minor or Major upgrades because migrations are forward-only (downgrading across schema-changing releases requires restoring from backup).

---

### 3.3 Kubernetes Dev / Single-Node (`k8s/overlays/dev`)

Ready out of the box for `kind`, `k3s`, or `minikube`. Automatically generates dev secrets, switches `/record` to `ReadWriteOnce`, and exposes the UI on **NodePort `30080`**.

```bash
# 1) Apply the dev overlay
kubectl apply -k k8s/overlays/dev

# 2) Wait for PostgreSQL and all workloads to become ready
kubectl -n guacamole-bastion rollout status statefulset/postgres --timeout=180s
kubectl -n guacamole-bastion rollout status deploy/custom-api deploy/guacd deploy/guacamole deploy/ui --timeout=180s
kubectl -n guacamole-bastion get pods

# 3) Access the UI
# NodePort: http://<node-ip>:30080
# Or port-forward:
kubectl -n guacamole-bastion port-forward svc/ui 8080:80
curl -sf http://localhost:8080/custom-api/health
```

> [!CAUTION]
> **Never use `k8s/overlays/dev` in production.** It generates hardcoded example secrets (`guacamole_dev_pass`) directly inside `kustomization.yaml`.

---

### 3.4 Kubernetes Production Standard (`k8s/overlays/prod`)

Runs `ui` and `custom-api` at 2 replicas with Ingress TLS and `NetworkPolicy` isolation (while using a single-instance PostgreSQL StatefulSet).

```bash
# 1) Create the namespace and bastion-secrets
kubectl create namespace guacamole-bastion

PG_PASS="$(openssl rand -base64 24)"
VAULT_KEY="$(openssl rand -hex 32)"
# Store both values in your secret manager/KMS before continuing.

kubectl -n guacamole-bastion create secret generic bastion-secrets \
  --from-literal=POSTGRES_PASSWORD="$PG_PASS" \
  --from-literal=CREDENTIAL_VAULT_KEY="$VAULT_KEY"

# 2) Verify you have a ReadWriteMany (RWX) StorageClass for /record
kubectl get storageclass
# On single-node clusters without RWX, patch bastion-recordings to ReadWriteOnce
# (see k8s/overlays/dev/patch-storage-rwo.yaml for an example).

# 3) Create the TLS secret (or configure cert-manager annotations in ingress.yaml)
kubectl -n guacamole-bastion create secret tls bastion-tls \
  --cert=/path/to/fullchain.pem \
  --key=/path/to/privkey.pem
```

4. Update `host` in [`k8s/overlays/prod/ingress.yaml`](../k8s/overlays/prod/ingress.yaml) from `bastion.corp.local` to your production domain.
   *(Note: OIDC, SAML 2.0, and LDAP are configured live in the Admin UI—you do not need the legacy `patch-oidc.yaml` overlay.)*
5. Review `NGINX_RESOLVER`, PVC sizes (`bastion-recordings` defaults to `20Gi`, `postgres-pgdata` defaults to `10Gi`—see Section 5 for production sizing), and the `images:` tag pin in [`k8s/overlays/prod/kustomization.yaml`](../k8s/overlays/prod/kustomization.yaml) (single place controlling `ui` and `custom-api` tags).
6. Preview and apply:

```bash
kubectl kustomize k8s/overlays/prod
kubectl apply -k k8s/overlays/prod

kubectl -n guacamole-bastion rollout status statefulset/postgres --timeout=240s
kubectl -n guacamole-bastion rollout status deploy/custom-api deploy/guacd deploy/guacamole deploy/ui --timeout=240s
kubectl -n guacamole-bastion get pods,svc,ingress,pvc
```

---

### 3.5 Kubernetes High Availability (`k8s/overlays/ha`) & Local HA Lab (`ha-dev`)

Eliminates single points of failure across every tier for minimal downtime during node failures:
- **PostgreSQL HA**: CloudNativePG 3-instance cluster (`postgres-rw` Service with automatic failover)
- **Apache Guacamole Hot Active-Standby**: 2 warm pods competing for `Lease/guacamole-active` via the `leader-elector` sidecar (only the healthy lease holder carries `bastion.guacamole/ha-role=active` and receives traffic)
- **`custom-api`, `guacd`, `ui`**: 2+ replicas with `PodDisruptionBudget`, `topologySpreadConstraints`, `podAntiAffinity`, and `preStop` drain hooks

#### Production `k8s/overlays/ha`

```bash
# 1) Install CloudNativePG Operator v1.31.0
kubectl apply --server-side -f \
  https://raw.githubusercontent.com/cloudnative-pg/cloudnative-pg/release-1.31/releases/cnpg-1.31.0.yaml
kubectl -n cnpg-system rollout status deploy/cnpg-controller-manager --timeout=120s

# 2) Scale CoreDNS and CNPG operator to >= 2 replicas for fast failover
kubectl -n kube-system scale deploy/coredns --replicas=2
kubectl -n cnpg-system scale deploy/cnpg-controller-manager --replicas=2

# 3) Create the namespace and both required secrets (see k8s/overlays/ha/secret.env.example)
kubectl create namespace guacamole-bastion

PG_PASS="$(openssl rand -base64 24)"
VAULT_KEY="$(openssl rand -hex 32)"

kubectl -n guacamole-bastion create secret generic bastion-secrets \
  --from-literal=POSTGRES_PASSWORD="$PG_PASS" \
  --from-literal=CREDENTIAL_VAULT_KEY="$VAULT_KEY"

kubectl -n guacamole-bastion create secret generic postgres-app-secret \
  --type=kubernetes.io/basic-auth \
  --from-literal=username=guacamole_user \
  --from-literal=password="$PG_PASS"

# 4) Create the TLS secret, update host in k8s/overlays/ha/ingress.yaml (+ RWX StorageClass),
#    and verify the `images:` tag pin in k8s/overlays/ha/kustomization.yaml
#    (controls ui, custom-api, and guacamole's leader-elector sidecar in one place).
#    (Optionally enable synchronous RPO=0 replication in k8s/overlays/ha/postgres-cnpg.yaml.)

# 5) Apply the HA overlay and wait for readiness
kubectl apply -k k8s/overlays/ha
kubectl -n guacamole-bastion wait --for=condition=Ready cluster/postgres --timeout=300s
kubectl -n guacamole-bastion rollout status deploy/custom-api deploy/guacd deploy/guacamole deploy/ui --timeout=240s

# 6) Verify HA state and active endpoint
kubectl -n guacamole-bastion get cluster/postgres lease/guacamole-active
kubectl -n guacamole-bastion get endpoints guacamole   # Must show exactly 1 active IP
kubectl -n guacamole-bastion get pods -o wide
```

#### Local 3-Node HA Failover Lab (`k3d` + `k8s/overlays/ha-dev`)

```bash
k3d cluster create bastion-ha --servers 3 --agents 0 \
  -p "30080:30080@loadbalancer" \
  -v "/var/lib/k3d-bastion-record:/mnt/bastion-record@all" \
  --k3s-arg "--disable=traefik@server:*" --wait

kubectl apply --server-side -f \
  https://raw.githubusercontent.com/cloudnative-pg/cloudnative-pg/release-1.31/releases/cnpg-1.31.0.yaml
kubectl -n kube-system scale deploy/coredns --replicas=2
kubectl -n cnpg-system scale deploy/cnpg-controller-manager --replicas=2

kubectl apply -k k8s/overlays/ha-dev
kubectl -n guacamole-bastion wait --for=condition=Ready cluster/postgres --timeout=300s
kubectl -n guacamole-bastion rollout status deploy/custom-api deploy/guacd deploy/guacamole deploy/ui --timeout=240s
```

For failover latency tuning and Day-2 runbooks, see [`k8s/HA-FAILOVER-TUNING.md`](../k8s/HA-FAILOVER-TUNING.md) and [`k8s/OPERATIONS.md`](../k8s/OPERATIONS.md).

---

## 4. Day-1 Post-Deployment Verification & Admin UI Checklist

Run through these checks immediately after any deployment:

1. **Verify health and security boundaries**:
   ```bash
   curl -sf https://<your-domain>/custom-api/health
   # Expected: {"database":"connected","service":"guacamole-custom-api","status":"ok"}

   # Confirm legacy AngularJS Guacamole path is blocked (must return HTTP 404)
   curl -s -o /dev/null -w "%{http_code}\n" https://<your-domain>/guacamole/
   ```
2. **Sign in and rotate the default password**:
   - Log in with `guacadmin` / `guacadmin`, then immediately navigate to **Preferences → Change Password**.
   - Confirm that **no amber `CREDENTIAL_VAULT_KEY` warning banner** appears at the top of the Admin UI.
3. **Configure Security & Governance (`Settings → Security & Watermark`)**:
   - **Allowed Protocols**: Enable only the protocols you need (defaults: `ssh`, `rdp`; toggle `vnc`, `telnet`, and `kubernetes` live as needed).
   - **Watermark & Idle Timeout**: Customize watermark text/opacity and server-side idle session timeout.
   - **Access Justification / Ticket ID Gate**: Require justification/ticket reference before launching sessions.
   - **Audit Log Retention**: Set between `90` and `3650` days.
   - **RBAC Role Groups**: Assign `Auditor` and `SOC Operator` groups using the searchable combobox.
   - **Recording Retention**: Set `recording_retention_days` to match your provisioned `/record` volume capacity.
4. **Configure Identity & SSO (`Settings → Identity & SSO`)** *(optional)*:
   - Add open-standard providers: **OpenID Connect (OIDC)**, **SAML 2.0 Service Provider**, **LDAP / Active Directory**, or create a **SCIM 2.0 Bearer Token** (`/custom-api/scim/v2`).
   - Test SSO login end-to-end **before** toggling **Enforce SSO for non-admin users** (system admins retain local password access for break-glass recovery).
5. **Configure SIEM / Log Forwarding (`Settings → Audit Log → Log Forwarding & SIEM`)** *(optional)*:
   - Add a **Webhook** (JSON + HMAC-SHA256) or **Syslog** (UDP/TCP, RFC 5424 / JSON / CEF) sink and click **Test Send** to confirm delivery.
6. **Verify Audit Chain & Real Client IP**:
   - Open **Audit Log** and click **Verify Chain** (must report `valid: true`).
   - Confirm the **ACTOR & IP** column shows your real browser IP—not an internal cluster IP (`10.42.x.x`, `172.x.x.x`).

---

## 5. Capacity Planning & Resource Sizing Guide

> [!IMPORTANT]
> **Size for Peak Concurrent Active Connections—not total registered users.** Typical enterprise concurrency is **10%–25%** of registered users (spiking to **40%–50%** during shift handovers or incidents). **RDP/VNC consumes roughly 10–15× more CPU than SSH.**

### 5.1 Component Bottlenecks & Default Kubernetes Resources

| Component | Default K8s `requests` / `limits` | Default Replicas (HA) | Primary Bottleneck & Scaling Strategy |
| --- | --- | --- | --- |
| **`guacd`** (C proxy daemon) | `100m / 256Mi` → `1000m / 1Gi` | 2 | **#1 CPU/RAM bottleneck** (RDP/VNC encoding + `.guac` recording). **Scale horizontally** by adding replicas. |
| **`guacamole`** (Tomcat/Java) | `200m / 512Mi` → `1000m / 1536Mi` | 2 (Active-Standby) + `leader-elector` `10m/24Mi` | **1 active pod** handles all tunnels in Active-Standby. Above ~150 concurrent sessions, **scale vertically** (RAM + `JAVA_OPTS`). |
| **`custom-api`** (Rust Axum) | `100m / 128Mi` → `1000m / 512Mi` | 2 | Very lean (~1–2 MiB/tunnel). Opens SQLx pool **`10` + `1` `PgListener` = `11` PG connections per replica**. |
| **`ui`** (Nginx SPA) | `50m / 64Mi` → `500m / 256Mi` | 2 | Stateless and lightweight. Add replicas to spread across nodes (or cover every node for NodePort `Local`). |
| **`postgres`** (PG 16 / CNPG) | Base: `100m / 256Mi` → `1000m / 1Gi` (`10Gi`)<br>CNPG: `200m / 512Mi` → `1000m / 1Gi` (`10Gi` × 3) | 3 (CNPG) | Default `max_connections=100` covers up to ~4 `custom-api` replicas + `guacamole` JDBC pool (~20 conns). Increase to `200–300` beyond 4 `custom-api` replicas. |

### 5.2 Resource Consumption per Active Session

| Connection Type | CPU / Session (`guacd`) | RAM / Session (`guacd` / `guac`+`api`) | Bandwidth (per direction) | Estimated Recording Size |
| --- | --- | --- | --- | --- |
| **SSH / Telnet / Kubernetes** | `10–25m` | `15–25 MiB` / `~5 MiB` | `50–150 Kbps` | `0.5–3 MB / hour` |
| **RDP / VNC Standard (1080p)** | `150–300m` (burst `500m`) | `35–60 MiB` / `~8–10 MiB` | `0.5–2 Mbps` | `15–60 MB / hour` |
| **RDP Heavy Graphics / Video / Multi-monitor** | `400–700m` | `80–120 MiB` / `~12–15 MiB` | `2–6 Mbps` | `60–120 MB / hour` |

> **Quick rule of thumb (`guacd`):** Provision **`1 vCPU + 2 GiB RAM` per ~20–25 concurrent RDP/Mixed sessions**, or per **~80–100 concurrent SSH-only sessions**.

### 5.3 Recommended Sizing Tiers

| Tier | Registered Users | Peak Concurrent (Example Mix) | Recommended Mode | Host / Node Specs | Per-Component Scaling |
| --- | --- | --- | --- | --- | --- |
| **Tier S** (Lab / Small Team) | 10–50 | `≤ 15` SSH or `≤ 10` Mixed RDP | Docker Compose / K8s Dev | 1 host: **2–4 vCPU, 4–6 GiB RAM**, `50–100 GB` SSD, `100 Mbps` NIC | Default settings |
| **Tier M** (Medium Org) | 50–250 | `25–75` (e.g., 50 SSH + 25 RDP) | K8s Prod or small 3-node HA | **3 nodes × (4 vCPU, 8 GiB RAM)** = `12 vCPU / 24 GiB` (or 1 VM `6–8 vCPU / 12–16 GiB`) | `guacd`: 2–3 replicas (`1–2 vCPU / 2 GiB`)<br>`guacamole`: `1 vCPU / 1.5–2 GiB`<br>`custom-api`: 2 replicas (`500m / 512Mi`)<br>`postgres`: `1 vCPU / 1–2 GiB` |
| **Tier L** (Enterprise HA) | 250–1,000 | `75–200` (e.g., 120 SSH + 80 RDP) | K8s HA (`overlays/ha`) | **3 worker nodes × (8 vCPU, 16–24 GiB RAM)** = `24 vCPU / 48–72 GiB` | `guacd`: 4 replicas (`2 vCPU / 4 GiB`)<br>`guacamole`: 2 replicas (`2 vCPU / 3–4 GiB`, `JAVA_OPTS=-Xms1g -Xmx2560m`)<br>`custom-api`: 3 replicas (`1 vCPU / 1 GiB`)<br>`ui`: 3 replicas<br>CNPG: 3 instances (`1–2 vCPU / 2 GiB`, `max_connections: 200`) |
| **Tier XL** (Large HA) | 1,000–3,000+ | `200–500` (e.g., 300 SSH + 200 RDP) | K8s HA (`overlays/ha`) + HPA | **4–5 worker nodes × (16 vCPU, 32 GiB RAM)** = `64–80 vCPU / 128–160 GiB` | `guacd`: 8–10 replicas (or HPA at 65% CPU)<br>`guacamole`: 2 replicas (`4 vCPU / 6–8 GiB`, `JAVA_OPTS=-Xms2g -Xmx5g`)<br>`custom-api`: 4 replicas<br>`ui`: 3–4 replicas<br>CNPG: 3 instances (`2–4 vCPU / 4 GiB`, `max_connections: 300`)<br>RWX write `≥ 100 MB/s`, `1–10 Gbps` NIC |

> [!NOTE]
> **N+1 HA Headroom Rule:** On a 3-node HA cluster, keep steady-state CPU and RAM utilization **below 65%**. If a full node goes offline, the remaining two nodes can absorb all pods without `OOMKill` or severe CPU throttling.

### 5.4 Recording Storage (`/record`), Database Disk & Bandwidth Formulas

#### 1) Session Recording Storage (`/record`) — Fastest-Growing Resource

```text
Required Storage (MB) =
  ( (SSH hours/day × 3 MB) + (RDP/VNC hours/day × 50 MB) )
  × Retention Days
  × 1.3 (30% safety margin)
```

| Workload Example | Daily Volume | Retention | Calculated (incl. ×1.3) | Recommended Allocation |
| --- | --- | --- | --- | --- |
| **Small SSH-only**: 20 users × 4 hr/day | `240 MB/day` | 90 days | `28,080 MB (~27 GB)` | **`50–100 GB`** |
| **Medium Mixed**: 50 SSH × 4 hr + 40 RDP × 3 hr | `6,600 MB/day` | 90 days | `772,200 MB (~754 GB)` | **`1 TB`** RWX |
| **Enterprise Mixed**: 120 SSH × 3 hr + 80 RDP × 3 hr | `13,080 MB/day` | 365 days | `6,206,460 MB (~5.92 TiB / 6.21 TB)` | **`8 TB`** RWX *(or set 90–180 day retention ≈ `1.5–3 TB` + off-box archival)* |

*(For graphics-heavy or video-intensive RDP workloads, replace `50 MB/hr` with `100 MB/hr`.)*

#### 2) PostgreSQL Storage (`pgdata`)

- Audit events consume roughly `~2 KB` per event (including indexes) plus WAL and metadata.
- **Small / Medium**: `10–20 GiB` SSD (per CNPG instance).
- **Enterprise (365+ day retention, high audit volume)**: `30–50 GiB` SSD with Barman/S3 backups and PITR.

#### 3) Network Bandwidth (Factor of `× 2` for Client + Target Legs)

```text
Total Throughput (Mbps) ≈ 2 × [ (Concurrent SSH × 0.15) + (Concurrent RDP × 1.5) ]
```

- *Tier L example (120 SSH + 80 RDP)*: `2 × (18 + 120) ≈ 276 Mbps` peak (provision at least a `1 Gbps` NIC and ensure adequate throughput between `guacd` and target VLANs/zones).

### 5.5 Sample Kustomize Patch for Tier L (`patch-scale-tier-l.yaml`)

Save this patch in your overlay directory and include it under `patches:` in `kustomization.yaml` to scale workloads, JVM heap, PostgreSQL connections, and PVC capacity:

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: guacd
spec:
  replicas: 4
  template:
    spec:
      containers:
        - name: guacd
          resources:
            requests:
              cpu: 1000m
              memory: 2Gi
            limits:
              cpu: 2000m
              memory: 4Gi
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: guacamole
spec:
  template:
    spec:
      containers:
        - name: guacamole
          env:
            - name: JAVA_OPTS
              value: "-Xms1g -Xmx2560m"
          resources:
            requests:
              cpu: 1000m
              memory: 2Gi
            limits:
              cpu: 2000m
              memory: 4Gi
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: custom-api
spec:
  replicas: 3
  template:
    spec:
      containers:
        - name: custom-api
          resources:
            requests:
              cpu: 250m
              memory: 256Mi
            limits:
              cpu: 1000m
              memory: 1Gi
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ui
spec:
  replicas: 3
---
apiVersion: postgresql.cnpg.io/v1
kind: Cluster
metadata:
  name: postgres
spec:
  storage:
    size: 30Gi
  postgresql:
    parameters:
      max_connections: "200"
      shared_buffers: "512MB"
  resources:
    requests:
      cpu: 1000m
      memory: 1Gi
    limits:
      cpu: 2000m
      memory: 2Gi
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: bastion-recordings
spec:
  resources:
    requests:
      storage: 2Ti
```

*(Note: PVCs cannot be shrunk after creation. Start with at least 3–6 months of projected capacity on a StorageClass with `allowVolumeExpansion: true`.)*

---

## Related Documentation

- [`k8s/README.md`](../k8s/README.md) — Kustomize manifest layout and quick start
- [`k8s/HA-FAILOVER-TUNING.md`](../k8s/HA-FAILOVER-TUNING.md) — HA failover latency tuning and 3-node benchmarks
- [`k8s/OPERATIONS.md`](../k8s/OPERATIONS.md) — Day-2 runbook: PITR backups, secret rotation, upgrades, and troubleshooting
