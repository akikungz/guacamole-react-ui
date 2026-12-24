# Kubernetes Starter Pack (Kustomize)

Deploy **Guacamole React UI (Enterprise Bastion)** onto Kubernetes (`kind`, `k3s`, `minikube`, `EKS`, `GKE`, `AKS`) using native **Kustomize** (`kubectl apply -k`).

## Architecture & Layout

```text
k8s/
├── README.md                 # Deployment quick start (this file)
├── HA-FAILOVER-TUNING.md     # Failover latency tuning, CNPG presets & measured benchmarks
├── OPERATIONS.md             # Day-2 runbook: PITR backups, secret rotation, upgrades & troubleshooting
├── base/
│   ├── kustomization.yaml    # Namespace, labels, and core manifests
│   ├── namespace.yaml        # Namespace: guacamole-bastion
│   ├── configmap.yaml        # Non-secret config (NGINX_RESOLVER, RBAC groups, retention)
│   ├── secret.env.example    # Template for POSTGRES_PASSWORD & CREDENTIAL_VAULT_KEY
│   ├── pvc.yaml              # postgres-pgdata (RWO) & bastion-recordings (RWX)
│   ├── postgres.yaml         # StatefulSet + initContainer generating 001-schema.sql
│   ├── guacd.yaml            # Non-root (1001:1001) proxy daemon writing to /record
│   ├── guacamole.yaml        # Isolated Apache Guacamole 1.6.0 webapp (internal only)
│   ├── custom-api.yaml       # Rust Bastion Gateway (non-root 1001:1001, auto SQLx migrations)
│   ├── ui.yaml               # React SPA + Nginx reverse proxy
│   └── networkpolicy.yaml    # Isolates guacamole, postgres, and guacd ingress
└── overlays/
    ├── dev/                  # Single-node ready: RWO PVCs, default dev secret, NodePort :30080
    ├── prod/                 # Replicas=2 (ui & custom-api), NGINX Ingress + TLS, OIDC patch
    ├── ha/                   # Full HA: CNPG 3-instance Postgres, Guacamole Hot Active-Standby, PDBs & anti-affinity
    └── ha-dev/               # Local multi-node k3d HA test overlay (NodePort :30080 + shared hostPath RWX)
```

## Quick Start — Dev / Lab (`kind`, `k3s`, `minikube`)

The `dev` overlay generates a dev secret automatically, switches `bastion-recordings` to `ReadWriteOnce`, and exposes the UI on **NodePort `30080`**:

```bash
kubectl apply -k k8s/overlays/dev
kubectl -n guacamole-bastion rollout status statefulset/postgres
kubectl -n guacamole-bastion get pods
```

Open `http://<node-ip>:30080` (or `kubectl -n guacamole-bastion port-forward svc/ui 8080:80`) and sign in with `guacadmin` / `guacadmin` (change password immediately).

## Production Deployment (`overlays/prod`)

1. **Create `bastion-secrets`** in namespace `guacamole-bastion`:

   ```bash
   kubectl create namespace guacamole-bastion
   kubectl -n guacamole-bastion create secret generic bastion-secrets \
     --from-literal=POSTGRES_PASSWORD="$(openssl rand -base64 24)" \
     --from-literal=CREDENTIAL_VAULT_KEY="$(openssl rand -hex 32)"
   ```

2. **Check StorageClass for `/record`**:
   - `base/pvc.yaml` requests `ReadWriteMany` (`RWX`, e.g. NFS, CephFS, Longhorn RWX, EFS) because `guacd`, `guacamole`, and `custom-api` all mount `/record`.
   - On single-node clusters without RWX, patch `bastion-recordings` to `ReadWriteOnce` (as in `overlays/dev/patch-storage-rwo.yaml`).

3. **Review Ingress & DNS**:
   - Update the host and TLS secret (`bastion-tls`) in `k8s/overlays/prod/ingress.yaml`.
   - If your cluster CoreDNS uses a custom service name instead of `kube-dns.kube-system.svc.cluster.local`, override `NGINX_RESOLVER` in `configmap.yaml` (e.g. `10.96.0.10` on kubeadm or `10.43.0.10` on k3s).
   - *(Optional)* Configure **OpenID Connect (OIDC)**, **SAML 2.0**, **LDAP / Active Directory**, and **SCIM 2.0** directly from **Settings → Identity & SSO** in the Admin UI (no container env vars required; legacy `patch-oidc.yaml` remains only for Guacamole-level OIDC).

4. **Preview & Apply**:

   ```bash
   kubectl kustomize k8s/overlays/prod
   kubectl apply -k k8s/overlays/prod
   ```

## High Availability Deployment (`overlays/ha` & `overlays/ha-dev`)

The `ha` overlay removes single points of failure across every tier:

- **PostgreSQL HA (CloudNativePG `v1.31.0`)**: 3-instance `Cluster/postgres` (1 primary + 2 streaming replicas) with automatic failover (`postgres-rw` Service). Optional synchronous replication (`RPO=0`) is documented in `k8s/overlays/ha/postgres-cnpg.yaml`.
- **Apache Guacamole Hot Active-Standby**: 2 warm replicas running a built-in `leader-elector` sidecar (`guacamole-custom-api leader-elector`) backed by Kubernetes `Lease/guacamole-active` (`leaseDurationSeconds: 10`, `renewIntervalSeconds: 2`). Only the healthy lease holder carries `bastion.guacamole/ha-role=active` and receives traffic from `Service/guacamole`.
- **Multi-Replica Rust Gateway (`custom-api`)**: 2 replicas synced via PostgreSQL `guac_ui_active_tunnels` + `LISTEN/NOTIFY` (`guac_tunnel_control`) + advisory-locked retention sweeps, with separate `/custom-api/livez` (liveness) and `/custom-api/health` (readiness) probes so pods survive transient DB failovers.
- **Disruption & Spread Protection**: `PodDisruptionBudget` (`minAvailable: 1`), `topologySpreadConstraints`, preferred `podAntiAffinity`, and `preStop` drain hooks across `ui`, `custom-api`, `guacd`, and `guacamole`.

### Prerequisites (Production `overlays/ha`)

1. Install **CloudNativePG operator**:

   ```bash
   kubectl apply --server-side -f https://raw.githubusercontent.com/cloudnative-pg/cloudnative-pg/release-1.31/releases/cnpg-1.31.0.yaml
   kubectl -n cnpg-system rollout status deploy/cnpg-controller-manager --timeout=120s
   ```

2. Create both secrets (`bastion-secrets` and `postgres-app-secret`) as documented in `k8s/overlays/ha/secret.env.example`.

3. Apply the overlay:

   ```bash
   kubectl apply -k k8s/overlays/ha
   kubectl -n guacamole-bastion wait --for=condition=Ready cluster/postgres --timeout=240s
   kubectl -n guacamole-bastion rollout status deploy/custom-api deploy/guacd deploy/guacamole deploy/ui
   ```

### Local Multi-Node Failover Testing (`k3d` + `overlays/ha-dev`)

```bash
k3d cluster create bastion-ha --servers 3 --agents 0 \
  -p "30080:30080@loadbalancer" \
  -v "/var/lib/k3d-bastion-record:/mnt/bastion-record@all" \
  --k3s-arg "--disable=traefik@server:*" --wait
kubectl apply --server-side -f https://raw.githubusercontent.com/cloudnative-pg/cloudnative-pg/release-1.31/releases/cnpg-1.31.0.yaml
# Important for fast failover: scale CoreDNS and CNPG operator to >= 2 replicas
kubectl -n kube-system scale deploy/coredns --replicas=2
kubectl -n cnpg-system scale deploy/cnpg-controller-manager --replicas=2
kubectl apply -k k8s/overlays/ha-dev
```

Simulate a node crash with `docker stop <node-name>` (keep at least 2 of 3 servers running to preserve etcd quorum), observe automatic promotion of the PostgreSQL primary or Guacamole standby lease holder, and bring the node back with `docker start <node-name>`.

## Documentation

- [`../docs/DEPLOYMENT-GUIDE.md`](../docs/DEPLOYMENT-GUIDE.md) — Complete hands-on deployment & capacity sizing guide (Docker Compose Build/GHCR, Kubernetes Dev/Prod/HA) with pre-deployment checklists, Day-1 Admin UI onboarding, and CPU/RAM/Disk/Network sizing by users & concurrent connections.
- [`HA-FAILOVER-TUNING.md`](HA-FAILOVER-TUNING.md) — HA architecture diagram, failover latency anatomy, CNPG/PostgreSQL/Nginx/Rust tuning presets, measured 3-node `k3d` benchmarks (`~2.6s` switchover, `4s` graceful node stop), and failover testing playbook.
- [`OPERATIONS.md`](OPERATIONS.md) — Day-2 production runbook covering pre-flight checklist, Barman/S3 backups & PITR, secrets rotation, zero-downtime upgrades, health endpoints, and troubleshooting.
