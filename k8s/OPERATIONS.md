# Kubernetes Operations, Security & Disaster Recovery Runbook

Day-2 operational guide for running **Guacamole React UI (Enterprise Bastion)** in production with `k8s/overlays/ha/` (or `k8s/overlays/prod/`). For failover latency tuning and benchmark data, see [`HA-FAILOVER-TUNING.md`](HA-FAILOVER-TUNING.md).

---

## 1. Production Pre-Flight Checklist

- [ ] **Unique secrets created**: Both `bastion-secrets` and `postgres-app-secret` (matching `POSTGRES_PASSWORD` and `password`) exist in namespace `guacamole-bastion`.
- [ ] **`CREDENTIAL_VAULT_KEY` backed up off-cluster**: Generated with `openssl rand -hex 32`. Losing this key permanently prevents decrypting Shared Accounts vault secrets and Identity Provider secrets in PostgreSQL.
- [ ] **RWX StorageClass verified for `/record`**: `bastion-recordings` uses `ReadWriteMany` because `guacd`, `guacamole`, and `custom-api` share session recordings across nodes. Recommended backends:
  - Bare-metal / Proxmox: **Longhorn (RWX)**, **CephFS (Rook-Ceph)**, or HA **NFS**
  - AWS EKS: **Amazon EFS** (`efs-sc`)
  - GCP GKE: **Filestore**
  - Azure AKS: **Azure Files**
- [ ] **TLS configured on Ingress**: Replace `bastion.corp.local` in `ingress.yaml` and attach a valid TLS certificate (e.g. via `cert-manager`).
- [ ] **`NGINX_RESOLVER` matches your cluster DNS**:
  - Default in `k8s/base/configmap.yaml`: `kube-dns.kube-system.svc.cluster.local`
  - If Nginx fails to resolve the service hostname, set the ClusterIP of `kube-dns` / `coredns`:
    - `kubeadm` / `kind`: typically `10.96.0.10`
    - `k3s` / `k3d`: typically `10.43.0.10`
    - `EKS`: typically `10.100.0.10` or `172.20.0.10`
- [ ] **NetworkPolicy-capable CNI**: `isolate-bastion-backend`, `isolate-guacd`, and `isolate-postgres` require a CNI that enforces `NetworkPolicy` (e.g. Cilium, Calico, Canal, kube-router).
- [ ] **Cluster infrastructure HA**: `coredns >= 2` replicas and `cnpg-controller-manager >= 2` replicas (see [`HA-FAILOVER-TUNING.md`](HA-FAILOVER-TUNING.md#4-cluster-level-ha-prerequisites)).
- [ ] **Change default admin password**: Sign in as `guacadmin` / `guacadmin` once deployed and rotate the password immediately (or disable local admin after verifying SSO/OIDC).

---

## 2. Database Backups & Point-in-Time Recovery (PITR)

With CloudNativePG (`k8s/overlays/ha/`), enable continuous WAL archiving + scheduled base backups to S3-compatible object storage (AWS S3, MinIO, R2, Wasabi):

```yaml
# Example patch on Cluster/postgres (k8s/overlays/ha/postgres-cnpg.yaml)
spec:
  backup:
    barmanObjectStore:
      destinationPath: s3://bastion-pg-backups/guacamole-bastion/
      endpointURL: https://s3.corp.local  # omit for AWS S3
      s3Credentials:
        accessKeyId:
          name: pg-backup-s3
          key: ACCESS_KEY_ID
        secretAccessKey:
          name: pg-backup-s3
          key: SECRET_ACCESS_KEY
      wal:
        compression: gzip
        maxParallel: 2
      data:
        compression: gzip
    retentionPolicy: "30d"
```

Create a daily `ScheduledBackup`:

```yaml
apiVersion: postgresql.cnpg.io/v1
kind: ScheduledBackup
metadata:
  name: postgres-daily
  namespace: guacamole-bastion
spec:
  schedule: "0 0 2 * * *"  # 02:00 UTC daily (6-field cron)
  backupOwnerReference: self
  cluster:
    name: postgres
```

**Verify backups & test restore**:
```bash
kubectl -n guacamole-bastion get backups,scheduledbackups
kubectl -n guacamole-bastion describe cluster postgres | grep -A 10 "Backup"
```
To perform PITR into a new verification cluster, set `spec.bootstrap.recovery` pointing at the same `barmanObjectStore` (plus optional `recoveryTarget.targetTime`). Also back up `/record` separately if compliance requires long-term archival of session recordings.

---

## 3. Secrets Management & Rotation

### GitOps (ExternalSecrets / SealedSecrets)
Avoid committing plaintext secrets. Create `bastion-secrets` and `postgres-app-secret` out-of-band via External Secrets Operator, Sealed Secrets, or Vault Agent Injector.

### Rotating `POSTGRES_PASSWORD` Safely
Keep `bastion-secrets.POSTGRES_PASSWORD` and `postgres-app-secret.password` synchronized:
1. Update `postgres-app-secret` (`username: guacamole_user`, `password: <NEW_PW>`). CloudNativePG automatically runs `ALTER USER` on the PostgreSQL primary.
2. Update `bastion-secrets` (`POSTGRES_PASSWORD: <NEW_PW>`, keep `CREDENTIAL_VAULT_KEY` unchanged!).
3. Restart `custom-api` and `guacamole` cleanly:
   ```bash
   kubectl -n guacamole-bastion rollout restart deploy/custom-api deploy/guacamole
   kubectl -n guacamole-bastion rollout status deploy/custom-api deploy/guacamole
   ```
4. Confirm `curl -fsS https://<bastion-host>/custom-api/health` returns `{"database":"connected",...}`.

> **Critical**: Never overwrite `CREDENTIAL_VAULT_KEY` in-place without completing the rotation workflow below.

### Rotating `CREDENTIAL_VAULT_KEY` (Zero-Downtime)
1. Back up the current key and generate a new one with `openssl rand -hex 32`.
2. Update `bastion-secrets` so `CREDENTIAL_VAULT_KEY=<NEW_KEY>` and `CREDENTIAL_VAULT_KEY_PREVIOUS=<OLD_KEY>`, then roll out `deploy/custom-api`. (`custom-api` decrypts existing rows seamlessly using `CREDENTIAL_VAULT_KEY_PREVIOUS` while encrypting all new writes with `<NEW_KEY>`.)
3. Re-encrypt every stored secret across `guac_ui_credentials`, `guac_ui_identity_providers`, `guac_ui_log_sinks`, and `guac_ui_oidc_tickets` inside a single database transaction:
   ```bash
   kubectl -n guacamole-bastion exec deploy/custom-api -- guacamole-custom-api reencrypt-vault
   ```
4. Once `Vault re-encryption complete` succeeds, remove `CREDENTIAL_VAULT_KEY_PREVIOUS` from `bastion-secrets` and roll out `deploy/custom-api` again.

---

## 4. Zero-Downtime Maintenance & Upgrades

### Database Migrations & Rollback Policy
- `custom-api` automatically applies embedded, forward-only SQLx migrations (`backend/migrations/`) on startup under a PostgreSQL advisory lock (safe for multi-replica HA).
- **Pre-upgrade backup**: Always take a PostgreSQL backup (`pg_dump` or CNPG `Backup`/snapshot) before any Minor or Major upgrade (for example, `v1.0.x` → `v1.1.0`).
- **Forward-only rollback policy**: SQLx enforces strict migration history matching (`ignore_missing = false`). Rolling back `custom-api` to an older image whose binary lacks migrations already recorded in `_sqlx_migrations` fails on startup with `MigrateError::VersionMissing`. Downgrading across schema-changing releases requires restoring PostgreSQL from the pre-upgrade backup or PITR snapshot.
- **`v1.1.0` upgrade note**: Migrations `0015` and `0016` are strictly additive and automatically backfill legacy `auditor_groups`, `soc_operator_groups`, and existing Guacamole `ADMINISTER` holders into `guac_ui_role_assignments`. The legacy `auditor_groups` and `soc_operator_groups` columns are deprecated and no longer evaluated at runtime; manage role assignments via **Settings → Roles** (`/custom-api/roles`).

### Rolling Image Upgrades
All deployments in `overlays/ha/` define `PodDisruptionBudget` (`minAvailable: 1`) and `preStop` drain hooks (`sleep 5`):
```bash
kubectl -n guacamole-bastion set image deploy/ui ui=ghcr.io/akikungz/guacamole-react-ui:<tag>
kubectl -n guacamole-bastion set image deploy/custom-api custom-api=ghcr.io/akikungz/guacamole-react-ui-custom-api:<tag>
kubectl -n guacamole-bastion set image deploy/guacamole leader-elector=ghcr.io/akikungz/guacamole-react-ui-custom-api:<tag>
kubectl -n guacamole-bastion rollout status deploy/ui deploy/custom-api deploy/guacamole
```

### Draining a Kubernetes Node Safely
1. If the node hosts the CNPG **primary**, perform a planned switchover first (~2.6s impact):
   ```bash
   TARGET=$(kubectl -n guacamole-bastion get pods \
     -l cnpg.io/cluster=postgres,cnpg.io/instanceRole=replica \
     -o jsonpath='{.items[0].metadata.name}')
   kubectl -n guacamole-bastion patch cluster postgres \
     --subresource=status --type=merge \
     -p "{\"status\":{\"targetPrimary\":\"$TARGET\"}}"
   ```
2. Drain the node (`guacamole`'s `leader-elector` releases `Lease/guacamole-active` on `SIGTERM` for a fast ~1–5s handover):
   ```bash
   kubectl drain <node-name> --ignore-daemonsets --delete-emptydir-data
   ```
3. After maintenance:
   ```bash
   kubectl uncordon <node-name>
   kubectl -n guacamole-bastion wait --for=condition=Ready cluster/postgres --timeout=180s
   ```

---

## 5. Observability, Health Endpoints & Governance

| Component | Endpoint / Command | Purpose |
| --- | --- | --- |
| `custom-api` liveness | `GET /custom-api/livez` | Process liveness only (never restarts pod during DB failover) |
| `custom-api` readiness | `GET /custom-api/health` | Verifies PostgreSQL `SELECT 1` |
| `leader-elector` | `GET :8081/status` (in-cluster) | Reports `podName`, `role`, `holder`, `localHealthy`, `leaseName` |
| Guacamole Lease | `kubectl -n guacamole-bastion get lease guacamole-active -o wide` | Shows active leader pod |
| Audit hash chain | `GET /custom-api/audit/verify` (Auditor/Admin token) | Verifies SHA-256 append-only integrity of `guac_ui_audit_events` |
| Prometheus metrics | `GET /custom-api/metrics` (`METRICS_BEARER_TOKEN` or `audit.read`) | Active tunnels, DB pool size/idle/max, auth attempts/failures/lockouts, SIEM deliveries, SCIM requests, uptime |
| Recording storage | `GET /custom-api/storage/recordings` (Auditor/Admin token) | Disk usage, oldest/newest recording, retention purge candidates |
| CNPG metrics | Pod port `:9187/metrics` (Prometheus) | Replication lag, WAL rate, connection count, failover state |
| CNPG status | `kubectl -n guacamole-bastion get cluster postgres -o wide` | High-level DB health, current primary, ready instances |

Example Prometheus scrape job for `custom-api`:

```yaml
scrape_configs:
  - job_name: guacamole-custom-api
    metrics_path: /custom-api/metrics
    authorization:
      type: Bearer
      credentials: <METRICS_BEARER_TOKEN>
    static_configs:
      - targets: ["custom-api.guacamole-bastion.svc.cluster.local:3001"]
```

---

## 6. Troubleshooting Playbook

| Symptom | Likely Cause | Check & Fix |
| --- | --- | --- |
| **HTTP `502` from `ui`** | `custom-api` readiness failed during DB outage, or `NGINX_RESOLVER` is wrong | Run `kubectl -n guacamole-bastion get endpoints custom-api` and `kubectl -n guacamole-bastion logs deploy/ui --tail 30`. Update `NGINX_RESOLVER` in `k8s/base/configmap.yaml` to your cluster's `kube-dns` IP if DNS fails. |
| **`bastion-recordings` PVC stuck `Pending`** | Cluster has no default `ReadWriteMany` StorageClass | Specify a valid RWX `storageClassName` on `bastion-recordings`, or use `k8s/overlays/dev` (`ReadWriteOnce`) on single-node clusters. |
| **CNPG `Cluster/postgres` fails to become Ready** | `isolate-postgres` `NetworkPolicy` blocking CNPG operator port `8000` (or `cnpg-system` label missing) | Verify `kubectl get ns cnpg-system --show-labels` includes `kubernetes.io/metadata.name=cnpg-system` and port `8000` rule exists in `k8s/overlays/ha/patch-networkpolicy.yaml`. |
| **`Endpoints/guacamole` is empty** | `guacamole` pod failing `httpGet /guacamole/` readiness, or `leader-elector` missing RBAC | Check `kubectl -n guacamole-bastion logs -l app.kubernetes.io/component=guacamole -c leader-elector --tail 40` and `kubectl -n guacamole-bastion get lease guacamole-active -o yaml`. |
| **`custom-api` stuck in `Init:apply-guac-schema`** | `postgres-rw` unreachable or `bastion-secrets` password differs from `postgres-app-secret` | Check `kubectl -n guacamole-bastion logs -l app.kubernetes.io/component=custom-api -c apply-guac-schema`. Ensure both secrets share the exact same DB password. |
| **`k3d` / `k3s` fails in unprivileged Proxmox LXC (`open /dev/kmsg`)** | Missing `/dev/kmsg` and UserNS restrictions inside LXC | Pass `--k3s-arg "--kubelet-arg=feature-gates=KubeletInUserNamespace=true@all"` and `--k3s-arg "--kube-proxy-arg=conntrack-max-per-core=0@all"` (or symlink `/dev/kmsg -> /dev/console` where permitted). |

---

## 7. Preserving Real Client IPs in Audit Logs

By default, Kubernetes Services (`externalTrafficPolicy: Cluster`) SNAT incoming traffic to a node's internal Pod-CIDR IP (`10.42.x.x`), which hides the real client IP in the Audit Log and session history.

- **NodePort overlays (`dev`, `ha-dev`)**: `Service/ui` sets `externalTrafficPolicy: Local` (with `ui` `replicas: 3` in `ha-dev` so every node has a local pod). Note that local Docker-based clusters (`k3d` / `kind`) still perform one host-bridge NAT hop outside K8s.
- **Production Ingress (`prod`, `ha`)**:
  1. Set `externalTrafficPolicy: Local` on your Ingress Controller's `LoadBalancer` / `NodePort` Service.
  2. Enable forwarded headers on the Ingress Controller (e.g., `use-forwarded-headers: "true"` for `ingress-nginx`).
  3. The `ui` Nginx container generates `/tmp/trusted_proxies.conf` from `TRUSTED_PROXY_CIDRS` at startup (defaulting to loopback + RFC1918 CIDRs) with `real_ip_recursive on` and forwards the unwrapped `X-Real-IP` to `custom-api`.
- **External Reverse Proxy / Cloudflare**: Set `TRUSTED_PROXY_CIDRS` in `k8s/base/configmap.yaml` to your proxy's CIDR(s) (or `none` for direct-LAN deployments without a reverse proxy), or ensure your Ingress terminates Cloudflare's `CF-Connecting-IP` into `X-Forwarded-For`.
