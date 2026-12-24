# Kubernetes HA Architecture & Failover Tuning Guide

This guide documents how **Guacamole React UI (Enterprise Bastion)** minimizes downtime during planned maintenance, graceful node shutdowns, and sudden hard node crashes on Kubernetes (`k8s/overlays/ha/` and `k8s/overlays/ha-dev/`).

---

## 1. HA Architecture Overview

```text
                           Ingress / NodePort (:30080)
                                       │
                        ┌──────────────┴──────────────┐
                        ▼                             ▼
                   ui (Nginx)                    ui (Nginx)
             proxy_connect_timeout 2s     proxy_connect_timeout 2s
             dynamic resolver valid=10s   dynamic resolver valid=10s
                        │                             │
                        └──────────────┬──────────────┘
                                       ▼
                        Service/custom-api (ClusterIP)
                        ┌──────────────┴──────────────┐
                        ▼                             ▼
                  custom-api                    custom-api
           /custom-api/livez (liveness)   /custom-api/health (readiness)
           PgPool acquire_timeout=3s      PgListener reconnect=1s
                        │                             │
            ┌───────────┴──────────┐      ┌───────────┴──────────┐
            ▼                      ▼      ▼                      ▼
   Service/guacamole         Service/postgres-rw          Cluster Infra
   selector: ha-role=active  (CNPG managed R/W)           CoreDNS >= 2 pods
    ┌──────────┴──────────┐  ┌─────────┼─────────┐        CNPG Operator >= 2
    ▼                     ▼  ▼         ▼         ▼
guacamole (active)  guacamole (stby)  pg-1      pg-2      pg-3
+ leader-elector    + leader-elector  primary   replica   replica
  Lease: guacamole-active (10s TTL)   WAL streaming (CNPG v1.31.0)
    └──────────┬──────────┘
               ▼
         Service/guacd (2 replicas)
               │
               ▼
      bastion-recordings (RWX PVC /record)
```

Every tier is spread across nodes via `topologySpreadConstraints` and preferred `podAntiAffinity`, protected by `PodDisruptionBudget` (`minAvailable: 1`).

---

## 2. Failover Latency Anatomy

When a database failover appears slow (40–90+ seconds), PostgreSQL promotion itself is almost never the bottleneck. In our live tests, `pg_ctl promote` completed in **0.61s – 1.15s**. Actual end-to-end downtime is the sum of every layer's detection and recovery timer:

| Layer | Naive Default | Failure Mode | Tuned Value |
| --- | --- | --- | --- |
| **Cluster DNS (`CoreDNS`)** | 1 replica (SPOF) | Losing the node running CoreDNS stalls *both* CNPG promotion (`postgres-rw` lookup) and `custom-api` reconnects for 30–55s | `>= 2` replicas with `podAntiAffinity` |
| **CNPG Operator** | 1 replica | Operator pod eviction delays failover orchestration if its node dies | `>= 2` replicas (`--leader-elect` enabled) |
| **K8s Node Controller** | `node-monitor-grace-period: 40s` | On hard power-off (`SIGKILL`, no `SIGTERM`), Pod `Ready` stays `True` until the node is marked `NotReady` | Tune to `15s–20s` + separate DB workers from etcd |
| **CNPG Primary Lease** | ~15s TTL | Safety floor preventing split-brain when an abruptly killed primary cannot release its lease | Kept enabled (release is instant on `SIGTERM`) |
| **CNPG Readiness / Liveness** | `10s × 3` (= 30s) | Delays detection of hung/unresponsive PostgreSQL process | Readiness `3s × 2`, Liveness `5s × 2` + `isolationCheck` |
| **CNPG `switchoverDelay`** | `3600s` (1 hour) | Planned switchover may stall waiting for idle sessions/drains | `5s` |
| **PostgreSQL WAL / TCP** | `wal_receiver_timeout: 60s` | Standbys keep dead TCP replication sockets open after hard crashes | `5s` + `tcp_keepalives` (`5/2/2`) |
| **Rust Gateway (`custom-api`)** | `acquire_timeout: 5s`, `PgListener: 2s` | Slower reconnect after primary switchover; old liveness hit DB | `acquire_timeout: 3s`, `PgListener: 1s`, heartbeat `3s`, `/custom-api/livez` |
| **Nginx (`ui`)** | `proxy_connect_timeout: 60s` | Hangs on dead pod IP during node failure | `proxy_connect_timeout 2s` + `resolver valid=10s` |

---

## 3. Database Failover Tuning (CloudNativePG & PostgreSQL)

All settings below are applied by default in [`overlays/ha/postgres-cnpg.yaml`](overlays/ha/postgres-cnpg.yaml):

| Parameter | Value | Purpose |
| --- | --- | --- |
| `spec.failoverDelay` | `0` | Begin failover immediately once the primary is confirmed unhealthy |
| `spec.switchoverDelay` | `5` | Cap graceful drain time during planned primary switchover at 5s |
| `spec.probes.readiness` | `periodSeconds: 3`, `failureThreshold: 2`, `timeoutSeconds: 2` | Detect failed readiness in ~4–6s instead of ~30s |
| `spec.probes.liveness` | `periodSeconds: 5`, `failureThreshold: 2`, `timeoutSeconds: 2` | Detect hung PostgreSQL faster while keeping `isolationCheck` (`1000ms`) active |
| `wal_receiver_timeout` | `"5s"` | Drop stale standby WAL receiver socket quickly on hard primary loss |
| `wal_sender_timeout` | `"5s"` | Reclaim dead replication sender slots quickly on primary |
| `tcp_keepalives_idle` | `"5"` | Start TCP keepalive probes after 5s idle |
| `tcp_keepalives_interval` | `"2"` | Retry TCP keepalive every 2s |
| `tcp_keepalives_count` | `"2"` | Declare TCP peer dead after 2 missed probes (~9s total) |

### Preset Comparison

#### A. Balanced HA (Default in `k8s/overlays/ha/`)
Asynchronous streaming replication across 3 instances (`RPO` typically sub-second on LAN, fastest write latency, survives 1 node failure seamlessly even with only 2 pods online).

#### B. Strict RPO = 0 (Synchronous Replication)
Uncomment under `spec.postgresql` in [`overlays/ha/postgres-cnpg.yaml`](overlays/ha/postgres-cnpg.yaml) if zero transaction loss is mandatory:

```yaml
postgresql:
  parameters:
    wal_receiver_timeout: "5s"
    wal_sender_timeout: "5s"
    tcp_keepalives_idle: "5"
    tcp_keepalives_interval: "2"
    tcp_keepalives_count: "2"
  synchronous:
    method: any
    number: 1
```

**Trade-offs**:
- Every write waits for at least 1 standby to flush WAL (adds ~0.3–2ms write latency on same-region LAN).
- With 3 instances and `number: 1`, losing 1 node preserves writes; losing 2 nodes simultaneously blocks writes until a standby returns.

#### C. Optional PgBouncer (`Pooler` CRD) Caveat
CloudNativePG supports managed PgBouncer pools via `kind: Pooler`. Note that `custom-api`'s [`cluster.rs`](../backend/src/cluster.rs) holds a persistent PostgreSQL `LISTEN/NOTIFY` connection (`PgListener` on `guac_tunnel_control`). If you introduce PgBouncer:
- Use `poolMode: session` (not `transaction`), **or**
- Keep `custom-api`'s `PgListener` pointing directly at `postgres-rw:5432`.

---

## 4. Cluster-Level HA Prerequisites

### CoreDNS & CNPG Operator Redundancy
Single-replica CoreDNS is the #1 hidden cause of slow Kubernetes failover. Always run at least 2 replicas with `podAntiAffinity`:

```bash
kubectl -n kube-system patch deploy coredns --type=strategic -p '{
  "spec": {
    "replicas": 2,
    "template": {
      "spec": {
        "affinity": {
          "podAntiAffinity": {
            "preferredDuringSchedulingIgnoredDuringExecution": [{
              "weight": 100,
              "podAffinityTerm": {
                "topologyKey": "kubernetes.io/hostname",
                "labelSelector": {"matchLabels": {"k8s-app": "kube-dns"}}
              }
            }]
          }
        }
      }
    }
  }
}'

kubectl -n cnpg-system patch deploy cnpg-controller-manager --type=strategic -p '{
  "spec": {
    "replicas": 2,
    "template": {
      "spec": {
        "affinity": {
          "podAntiAffinity": {
            "preferredDuringSchedulingIgnoredDuringExecution": [{
              "weight": 100,
              "podAffinityTerm": {
                "topologyKey": "kubernetes.io/hostname",
                "labelSelector": {"matchLabels": {"app.kubernetes.io/name": "cloudnative-pg"}}
              }
            }]
          }
        }
      }
    }
  }
}'
```

For large production clusters, also consider **NodeLocal DNSCache** so pods keep cached DNS entries even during transient upstream blips.

### Faster Dead-Node Detection (`SIGKILL` / Power-Off)
When a node loses power abruptly without sending `SIGTERM`, Kubernetes waits for `kube-controller-manager`'s `--node-monitor-grace-period` (default `40s`) before marking the node `NotReady` and allowing CNPG to initiate failover.

On dedicated production clusters with low-latency LAN, you can lower these flags safely:
- **k3s** (via `/etc/rancher/k3s/config.yaml` or `--kube-controller-manager-arg` / `--kubelet-arg`):
  - `kube-controller-manager-arg: ["node-monitor-grace-period=15s", "node-monitor-period=2s"]`
  - `kubelet-arg: ["node-status-update-frequency=4s"]`
- **kubeadm**: set the same flags on `/etc/kubernetes/manifests/kube-controller-manager.yaml` and `/var/lib/kubelet/config.yaml`.

**Best practice**: Run PostgreSQL workloads on **dedicated worker nodes** separate from etcd control-plane nodes. When a combined control-plane+worker node crashes abruptly, etcd quorum recovery and API server timeouts add extra latency before `NodeNotReady` fires.

---

## 5. Application & Gateway Failover Tuning

- **Apache Guacamole Hot Active-Standby ([`backend/src/elector.rs`](../backend/src/elector.rs))**:
  - `LEASE_NAME=guacamole-active`, `LEASE_DURATION_SECS=10`, `RENEW_INTERVAL_SECS=2`.
  - Both pods report `2/2 Ready` (`/healthz` on `:8081`) so `PodDisruptionBudget` and rolling updates stay healthy.
  - Only the lease holder carries `bastion.guacamole/ha-role=active` and receives traffic from `Service/guacamole`.
  - On graceful drain / `SIGTERM`, the elector releases the lease immediately (~1–5s handover) and demotes stale pods. On hard power-off, the standby acquires the lease once the 10s TTL expires.
- **Rust Bastion Gateway (`custom-api`)**:
  - `livenessProbe` targets `/custom-api/livez` (does **not** touch PostgreSQL) so pods never enter `CrashLoopBackOff` during a DB switchover.
  - `readinessProbe` targets `/custom-api/health` (checks `SELECT 1`) so traffic is immediately routed away from pods that cannot reach the DB.
  - Pool settings in [`backend/src/main.rs`](../backend/src/main.rs): `acquire_timeout: 3s`, `idle_timeout: 30s`, `max_lifetime: 300s`, `test_before_acquire: true`.
  - Cluster sync in [`backend/src/cluster.rs`](../backend/src/cluster.rs): `PgListener` reconnects every `1s`; heartbeat + `kill_requested` poll fallback runs every `3s`.
- **Nginx UI Proxy ([`frontend/nginx/default.conf.template`](../frontend/nginx/default.conf.template))**:
  - `proxy_connect_timeout 2s;` on `/custom-api/`, `/api/`, `/websocket-tunnel`, and `/tunnel`.
  - Dynamic DNS `resolver ${NGINX_RESOLVER} valid=10s ipv6=off;` so recreating `custom-api` pods never pins Nginx to a stale IP.

---

## 6. Measured Failover Benchmarks (3-Node `k3d` Lab)

All measurements were executed on a 3-node `k3d` (`v1.35.5+k3s1`, combined control-plane+etcd+worker nodes, CloudNativePG `v1.31.0`, `postgres:16`) cluster using NodePort `http://127.0.0.1:30080`:

| Scenario | Before Tuning | After Tuning | Failed Probes | Notes |
| --- | --- | --- | --- | --- |
| **Planned CNPG Switchover** (`postgres-2 -> postgres-1`) | — | **`~2.6s` downtime** (`3.125s` total; first fail `+565ms`, recovered `+3125ms`) | **1** | Clean handover, zero pod crashes |
| **Graceful Primary Node Stop** (`docker stop server-0`) | `55s` first recovery (`59s` stable) | **`4s` first recovery (`6s` stable)** | `20` → **1** | **13.7× faster** after fixing CoreDNS SPOF + probes/timeouts; `LOGIN=OK` |
| **Guacamole Active Node Stop** (`docker stop server-2`) | — | **`5s` first login recovery (`9s` stable `200`x3)** | **1** | Graceful `SIGTERM` Lease handover; zero split-brain |
| **Hard Primary Node Power-Off** (`docker kill` / `SIGKILL` on `server-1`, default `node-monitor-grace-period: 40s`) | — | **`94s` end-to-end recovery** | 51 | `LOGIN=OK`, zero split-brain; see breakdown below |

### Breakdown of the `94s` Hard `SIGKILL` Crash (Combined Control-Plane + Worker Node)
1. **`~67s` (`05:42:05 → 05:43:15`)**: Default K8s `node-monitor-grace-period` (`40s`) + etcd/control-plane settling after abrupt loss of a control-plane member before `NodeNotReady` triggers CNPG `FailingOver`.
2. **`~16s` (`05:43:15 → 05:43:31.4`)**: CNPG `primary-lease` expiry (~15s split-brain safety floor when the killed primary cannot release its lease).
3. **`0.61s` (`05:43:31.44 → 05:43:32.05`)**: Actual PostgreSQL promotion (`pg_ctl promote`).
4. **`~7s` (`05:43:32 → 05:43:39`)**: `custom-api` readiness probe (`5s` period) + `PgPool`/`PgListener` reconnect (`LOGIN=OK` at `05:43:44`).

> Separating PostgreSQL onto dedicated worker nodes (not etcd nodes) and setting `--node-monitor-grace-period=15s` + `--node-status-update-frequency=4s` typically reduces hard `SIGKILL` recovery from ~94s to **~25–35s** while keeping CNPG's split-brain lease protection intact.

---

## 7. Reproducible Failover Testing Playbook

> Always keep at least 2 of 3 control-plane nodes running so etcd retains quorum. Wait for `3/3` nodes `Ready` and `cluster/postgres` `Ready` between tests.

### Planned CNPG Primary Switchover
```bash
TARGET=$(kubectl -n guacamole-bastion get pods \
  -l cnpg.io/cluster=postgres,cnpg.io/instanceRole=replica \
  -o jsonpath='{.items[0].metadata.name}')

kubectl -n guacamole-bastion patch cluster postgres \
  --subresource=status --type=merge \
  -p "{\"status\":{\"targetPrimary\":\"$TARGET\"}}"

kubectl -n guacamole-bastion get pods -l cnpg.io/cluster=postgres -o wide -L cnpg.io/instanceRole
```

### Graceful Node Shutdown (`docker stop`)
```bash
PG_NODE=$(kubectl -n guacamole-bastion get pod \
  -l cnpg.io/cluster=postgres,cnpg.io/instanceRole=primary \
  -o jsonpath='{.items[0].spec.nodeName}')

docker stop "$PG_NODE"
# Probe http://127.0.0.1:30080/custom-api/health in another terminal, then restore:
docker start "$PG_NODE"
kubectl -n guacamole-bastion wait --for=condition=Ready cluster/postgres --timeout=180s
```

### Hard Power-Off Simulation (`docker kill` / `SIGKILL`)
```bash
PG_NODE=$(kubectl -n guacamole-bastion get pod \
  -l cnpg.io/cluster=postgres,cnpg.io/instanceRole=primary \
  -o jsonpath='{.items[0].spec.nodeName}')

docker kill "$PG_NODE"
# Observe NodeNotReady -> FailingOver -> lease takeover -> pg_ctl promote, then restore:
docker start "$PG_NODE"
kubectl -n guacamole-bastion wait --for=condition=Ready cluster/postgres --timeout=180s
```

### Split-Brain Check (After Recovery)
```bash
kubectl -n guacamole-bastion get pods -o wide -L cnpg.io/instanceRole,bastion.guacamole/ha-role
kubectl -n guacamole-bastion get endpoints postgres-rw guacamole
kubectl -n guacamole-bastion get lease guacamole-active -o wide
```
Confirm:
- Exactly **1** `postgres` pod has `INSTANCEROLE=primary`, and `Endpoints/postgres-rw` lists only that IP.
- Exactly **1** `guacamole` pod has `HA-ROLE=active`, matching `Lease/guacamole-active` `HOLDER` and the sole IP in `Endpoints/guacamole`.
