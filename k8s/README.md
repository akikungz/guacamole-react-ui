# Kubernetes Starter Pack (Kustomize)

Deploy **Guacamole React UI (Enterprise Bastion)** onto Kubernetes (`kind`, `k3s`, `minikube`, `EKS`, `GKE`, `AKS`) using native **Kustomize** (`kubectl apply -k`).

## Architecture & Layout

```text
k8s/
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
    └── prod/                 # Replicas=2 (ui & custom-api), NGINX Ingress + TLS, OIDC patch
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
   - *(Optional)* Uncomment `- path: patch-oidc.yaml` in `k8s/overlays/prod/kustomization.yaml` to enable Authentik / OIDC SSO.

4. **Preview & Apply**:

   ```bash
   kubectl kustomize k8s/overlays/prod
   kubectl apply -k k8s/overlays/prod
   ```
