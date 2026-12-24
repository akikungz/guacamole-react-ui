# คู่มือ Hands-On การ Deploy และคำนวณทรัพยากร (Deployment & Capacity Sizing Guide)

เอกสารนี้เป็นคู่มือลงมือปฏิบัติสำหรับติดตั้ง **Guacamole React UI (Enterprise Bastion)** ครบทุกโหมดที่รองรับใน repository นี้ ตั้งแต่ Docker Compose บนเครื่องเดียว ไปจนถึง Kubernetes High Availability (3-node HA) พร้อมรายการสิ่งที่ต้องเตรียมก่อนเริ่ม, เช็กลิสต์ตั้งค่า Day-1 ผ่านหน้า Admin UI และสูตรคำนวณทรัพยากร (CPU / RAM / Disk / Network) ตามจำนวนผู้ใช้และ connections จริง

---

## 1. ภาพรวมสถาปัตยกรรมและการเลือกโหมดการ Deploy

ระบบมีเพียง **4 ก้อนบริการหลัก** (Core Stack) เท่านั้น ไม่มี container เสริมสำหรับ IdP หรือ SIEM ที่ต้องดูแลเพิ่มใน repo นี้:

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
> **ไม่ต้องฝัง policy ลง Container ENV หรือ Restart ระบบ:** การเปิด-ปิด Protocols (`ssh`, `rdp`, `vnc`, `telnet`, `kubernetes`), การเชื่อมต่อ **OpenID Connect (OIDC)**, **SAML 2.0**, **LDAP / Active Directory**, **SCIM 2.0**, การกำหนด **RBAC Role Groups**, **Audit/Recording Retention**, และ **SIEM Log Forwarding (Webhook / Syslog)** จัดการสดได้ทั้งหมดผ่าน **Admin UI** และ sync ข้าม replica อัตโนมัติผ่าน PostgreSQL `LISTEN/NOTIFY`

### ตารางเปรียบเทียบโหมดการ Deploy ทั้ง 6 แบบ

| โหมดการ Deploy | ไฟล์ / Overlay | เหมาะกับใคร | HA / Failover | Storage `/record` | ความซับซ้อน |
| --- | --- | --- | --- | --- | --- |
| **1. Docker Compose (Build from Source)** | [`docker-compose.yml`](../docker-compose.yml) | Dev / ทดสอบโค้ดแก้ไขเอง / Demo targets (`--profile demo`) | ไม่มี (Single Host) | Docker Volume (Local) | ต่ำ |
| **2. Docker Compose (Pre-built GHCR)** | [`docker-compose.ghcr.yml`](../docker-compose.ghcr.yml) | Production ขนาดเล็ก / ทีมเล็กที่ไม่ต้องการ build image เอง | ไม่มี (Single Host) | Docker Volume (Local) | ต่ำ |
| **3. CasaOS Appliance** | [`docker-compose.casaos.yml`](../docker-compose.casaos.yml) | Self-hosted / Home Lab / สำนักงานขนาดเล็กที่ใช้ CasaOS | ไม่มี (Single Host) | Bind mount `/DATA/AppData/...` | ต่ำมาก |
| **4. Kubernetes Dev / Single-Node** | [`k8s/overlays/dev`](../k8s/overlays/dev/kustomization.yaml) | Lab บน `kind`, `k3s`, `minikube` (NodePort `:30080`) | ไม่มี (1 Replica) | `ReadWriteOnce` (`RWO`) | ต่ำ-กลาง |
| **5. Kubernetes Production (Standard)** | [`k8s/overlays/prod`](../k8s/overlays/prod/kustomization.yaml) | Production ทั่วไป (`ui` & `custom-api` = 2 replicas + Ingress TLS) | บางส่วน (DB/Guac 1 pod) | `ReadWriteMany` (`RWX`) | กลาง |
| **6. Kubernetes HA (Enterprise HA)** | [`k8s/overlays/ha`](../k8s/overlays/ha/kustomization.yaml) | Production องค์กรที่ต้องการ Downtime ต่ำสุด (CNPG 3-instance + Active-Standby) | เต็มรูปแบบทุกชั้น | `ReadWriteMany` (`RWX`) | สูง |

*(สำหรับจำลองทดสอบ HA 3-node บนเครื่องตัวเองด้วย `k3d` ใช้ [`k8s/overlays/ha-dev`](../k8s/overlays/ha-dev/kustomization.yaml))*

---

## 2. สิ่งที่ต้องเตรียมก่อน Deploy (Pre-Deployment Checklist)

ตรวจสอบรายการนี้ให้ครบก่อนเริ่มลงระบบจริง:

### 2.1 Secrets และ Encryption Keys (สำคัญมาก)

สุ่มค่า secret แยกกันทุก environment และ **สำรอง `CREDENTIAL_VAULT_KEY` ไว้ใน Password Manager / KMS ทันที**:

```bash
# รหัสผ่าน PostgreSQL
openssl rand -base64 24

# Master Key สำหรับ AES-256-GCM (Shared Accounts, IdP Secrets, SIEM Secrets)
openssl rand -hex 32
```

> [!WARNING]
> **ทำไมต้องตั้ง `CREDENTIAL_VAULT_KEY` เอง?** หากปล่อยว่างไว้ `custom-api` จะ fallback ไปคำนวณกุญแจจาก `DATABASE_URL` (หน้า Admin UI จะขึ้นแบนเนอร์สีส้มเตือน) และหากคุณเปลี่ยน `POSTGRES_PASSWORD` ในอนาคต ข้อมูลใน Shared Accounts Vault, Identity Provider secrets และ Log Sink secrets ทั้งหมดจะ **ถอดรหัสไม่ได้**

### 2.2 เครือข่าย Firewall และ Real Client IP

- **Inbound ที่อนุญาตให้เปิดสู่ภายนอก**: เปิดเฉพาะ `ui` (`:8080` หลัง TLS Reverse Proxy หรือ Ingress `:443`) **ห้าม** publish port ของ `custom-api:3001`, `guacamole:8080`, `guacd:4822`, หรือ `postgres:5432` ออกภายนอก
- **Outbound ที่ต้องเปิด**:
  - จาก **`guacd`** → เครื่องเป้าหมาย: `22/tcp` (SSH), `3389/tcp` (RDP), `5900/tcp` (VNC), `23/tcp` (Telnet), `6443/tcp` (Kubernetes API) — เปิดเฉพาะ protocol ที่ใช้งาน
  - จาก **`custom-api`** → ระบบภายนอก (ถ้าเปิดใช้): `443/tcp` (OIDC / SAML / Webhook SIEM), `389/636` (LDAP / LDAPS), `514` หรือ `6514` (Syslog UDP/TCP)
- **การคงค่า Real Client IP ใน Audit Log**:
  - ไฟล์ [`frontend/nginx/default.conf.template`](../frontend/nginx/default.conf.template) ตั้ง `set_real_ip_from` สำหรับ loopback/RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`) พร้อม `real_ip_recursive on` และส่ง `X-Real-IP` ไปยัง `custom-api` เรียบร้อยแล้ว
  - **หลัง Reverse Proxy (Docker Compose)**: ต้องส่ง header `X-Forwarded-For` และ `X-Forwarded-Proto` เข้ามาที่ `ui`
  - **Kubernetes Ingress**: ตั้ง `externalTrafficPolicy: Local` บน Service ของ Ingress Controller และเปิด `use-forwarded-headers: "true"` ใน ConfigMap ของ Ingress Controller (เช่น `ingress-nginx`)
  - **Kubernetes NodePort**: ตั้ง `externalTrafficPolicy: Local` บน `Service/ui` และรัน `ui` pod ให้ครบทุก node ที่รับทราฟฟิก (ดูตัวอย่างใน `k8s/overlays/ha-dev/patch-ha-dev.yaml`)

### 2.3 DNS และ TLS / HTTPS

Production **ควรใช้ HTTPS เสมอ** เพราะ:
- Browser Clipboard API (copy/paste ระหว่างเครื่องผู้ใช้กับ RDP/SSH) ต้องทำงานภายใต้ Secure Context (`https://` หรือ `localhost`)
- WebSocket tunnel ต้องเป็น `wss://` เพื่อป้องกันการดักฟัง credentials / keystrokes
- Callback URL ของ OIDC/SAML และ Bearer token ของ SCIM 2.0 บังคับใช้ HTTPS บนระบบจริง
- Reverse proxy / Ingress ด้านหน้าต้องตั้ง timeout ยาว (`3600s`), ปิด buffering (`proxy_buffering off`) และไม่จำกัดขนาด upload (`client_max_body_size 0`) เพื่อรองรับไฟล์ขนาดใหญ่และ tunnel ที่เปิดค้างนาน

### 2.4 Storage (แยก Disk ฐานข้อมูลกับ `/record`)

| ข้อมูล | ประเภท Storage ที่แนะนำ | ข้อกำหนดสิทธิ์ / โหมด |
| --- | --- | --- |
| **PostgreSQL (`pgdata`)** | SSD / NVMe local หรือ Block Storage (`ReadWriteOnce`) | **ห้ามใช้ NFS** สำหรับ PostgreSQL data directory; ตั้ง backup/PITR แยกต่างหาก |
| **Session Recordings (`/record`)** | Docker Compose: local volume/bind mount<br>K8s multi-node: **`ReadWriteMany` (`RWX`)** (Longhorn RWX, CephFS, NFSv4, AWS EFS, Azure Files) | UID/GID `1001:1001` (dirs `2750`, files `0640`); ใน K8s `guacd` (rw), `guacamole` (ro), และ `custom-api` (rw) ต้อง mount `/record` พร้อมกันได้ข้าม node |

### 2.5 ข้อกำหนดคลัสเตอร์สำหรับ Kubernetes (`prod` และ `ha`)

- Kubernetes เวอร์ชัน `>= 1.28`
- Ingress Controller (ค่าเริ่มต้นใน manifest ใช้ `ingressClassName: nginx`) และ TLS secret ชื่อ `bastion-tls` (หรือ `cert-manager`)
- CNI ที่รองรับ `NetworkPolicy` (เช่น Calico, Cilium, Flannel+kube-router) เพื่อแยก `postgres`, `guacamole`, `guacd`
- ตรวจสอบ `NGINX_RESOLVER` ใน `k8s/base/configmap.yaml`: ค่าเริ่มต้นคือ `kube-dns.kube-system.svc.cluster.local` (ถ้าคลัสเตอร์ใช้ชื่ออื่นให้แก้เป็น ClusterIP ของ CoreDNS เช่น `10.96.0.10` บน kubeadm หรือ `10.43.0.10` บน k3s)
- **เพิ่มเติมสำหรับ `overlays/ha`**:
  - อย่างน้อย **3 worker/server nodes** (เพื่อกระจาย pod anti-affinity และ etcd quorum)
  - ติดตั้ง **CloudNativePG Operator `v1.31.0`**
  - ปรับ **`coredns` replicas `>= 2`** และ **`cnpg-controller-manager` replicas `>= 2`** เพื่อลด latency เวลา node ล่ม (ดูรายละเอียดใน [`k8s/HA-FAILOVER-TUNING.md`](../k8s/HA-FAILOVER-TUNING.md))

---

## 3. คู่มือ Hands-On การ Deploy แต่ละแบบ

### 3.1 Docker Compose — Build from Source (`docker-compose.yml`)

เหมาะสำหรับ Dev, การทดสอบโค้ดที่แก้ไขเอง, หรือลองใช้งานพร้อม demo SSH/VNC targets

```bash
# 1) เตรียมไฟล์ environment และใส่ค่า secrets จริง
cp .env.example .env
PG_PASS="$(openssl rand -base64 24)"
VAULT_KEY="$(openssl rand -hex 32)"
# แก้ไข POSTGRES_PASSWORD และ CREDENTIAL_VAULT_KEY ใน .env ด้วยค่าที่สุ่มไว้
cat <<EOF >> .env

# Override generated secrets:
# (ตรวจสอบให้ไม่มี key ซ้ำในไฟล์ .env)
EOF
$EDITOR .env

# 2) Build และรัน core stack (4 บริการหลัก)
docker compose up -d --build

# (ตัวเลือกสำหรับ Dev/Demo เท่านั้น) รันพร้อม demo SSH/VNC targets และ seed users
# SEED_DEMO_DATA=true docker compose --profile demo up -d --build

# 3) ตรวจสอบสถานะ
docker compose ps
curl -sf http://localhost:8080/custom-api/health
```

**ตัวอย่าง Nginx TLS Reverse Proxy ด้านหน้า (สำหรับวางหน้า `:8080` บน Production):**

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

**การอัปเกรด:**
```bash
git pull
docker compose up -d --build
```

---

### 3.2 Docker Compose — Pre-built GHCR Images (`docker-compose.ghcr.yml`)

เหมาะสำหรับ Production เครื่องเดียวที่ไม่ต้องการติดตั้ง Rust/Node.js toolchain เพื่อ build image เอง

```bash
# 1) เตรียม .env (ต้องมี POSTGRES_PASSWORD และ CREDENTIAL_VAULT_KEY)
cp .env.example .env
# แก้ไขค่า POSTGRES_PASSWORD และ CREDENTIAL_VAULT_KEY ใน .env

# 2) (แนะนำ) ระบุ release tag ที่ชัดเจน แทน latest เพื่อควบคุมเวอร์ชัน
export IMAGE_OWNER=akikungz
export IMAGE_TAG=latest   # หรือระบุ tag เช่น v1.2.0

# 3) ดึง image และเริ่มทำงาน
docker compose -f docker-compose.ghcr.yml pull
docker compose -f docker-compose.ghcr.yml up -d

# 4) ตรวจสอบสุขภาพ
docker compose -f docker-compose.ghcr.yml ps
curl -sf http://localhost:8080/custom-api/health
```

**การอัปเกรด:** เปลี่ยน `IMAGE_TAG` (ถ้า pin ไว้) แล้วรัน `docker compose -f docker-compose.ghcr.yml pull && docker compose -f docker-compose.ghcr.yml up -d` (SQLx migrations รันอัตโนมัติตอน `custom-api` สตาร์ต)

---

### 3.3 CasaOS Appliance (`docker-compose.casaos.yml`)

1. เปิด **CasaOS Dashboard → App Store → Install a customized app → Import**
2. วางหรืออัปโหลดไฟล์ [`docker-compose.casaos.yml`](../docker-compose.casaos.yml) แล้วกด **Submit**
3. **ก่อนกด Install** ให้แก้ไขค่าใน UI ดังนี้:
   - `POSTGRES_PASSWORD` (บน `postgres` และ `custom-api`) และ `POSTGRESQL_PASSWORD` (บน `guacamole`) ให้เป็นรหัสผ่านเดียวกันทั้งหมด
   - `CREDENTIAL_VAULT_KEY` (บน `custom-api`) ให้เป็นค่า `openssl rand -hex 32` และสำรองเก็บไว้
4. กด **Install** — ข้อมูลถาวรจะถูกเก็บที่:
   - `/DATA/AppData/guacamole-react-ui/pgdata` (ฐานข้อมูล)
   - `/DATA/AppData/guacamole-react-ui/recordings` (วิดีโอ session recording)
   - `/DATA/AppData/guacamole-react-ui/initdb` (schema เริ่มต้น)
5. เปิด tile **Guacamole Enterprise Bastion** บน port `8080` และตรวจสอบ `http://<casaos-ip>:8080/custom-api/health`

*(หมายเหตุ: ถ้าต้องการให้เปิดใช้จากภายนอก แนะนำวาง Caddy/Nginx/Cloudflare Tunnel ที่มี TLS หน้า port `8080`)*

---

### 3.4 Kubernetes Dev / Single-Node (`k8s/overlays/dev`)

เหมาะสำหรับ `kind`, `k3s`, หรือ `minikube` (สร้าง dev secret อัตโนมัติ, เปลี่ยน `/record` เป็น `ReadWriteOnce`, และเปิด **NodePort `30080`**)

```bash
# 1) Deploy ทั้งหมด
kubectl apply -k k8s/overlays/dev

# 2) รอให้ database และบริการทั้งหมดพร้อม
kubectl -n guacamole-bastion rollout status statefulset/postgres --timeout=180s
kubectl -n guacamole-bastion rollout status deploy/custom-api deploy/guacd deploy/guacamole deploy/ui --timeout=180s
kubectl -n guacamole-bastion get pods

# 3) ทดสอบเข้าถึง
# ผ่าน NodePort: http://<node-ip>:30080
# หรือผ่าน port-forward:
kubectl -n guacamole-bastion port-forward svc/ui 8080:80
curl -sf http://localhost:8080/custom-api/health
```

> [!CAUTION]
> **ห้ามใช้ `k8s/overlays/dev` ใน Production** เพราะมีการ generate ค่า secret ตัวอย่าง (`guacamole_dev_pass`) แบบ hardcoded ไว้ใน `kustomization.yaml`

---

### 3.5 Kubernetes Production Standard (`k8s/overlays/prod`)

เหมาะสำหรับคลัสเตอร์ Production ที่ต้องการ `ui` & `custom-api` อย่างละ 2 replicas พร้อม Ingress TLS และ NetworkPolicy (โดยยังใช้ PostgreSQL StatefulSet 1 pod)

```bash
# 1) สร้าง namespace และ bastion-secrets
kubectl create namespace guacamole-bastion

PG_PASS="$(openssl rand -base64 24)"
VAULT_KEY="$(openssl rand -hex 32)"
# เก็บค่า VAULT_KEY และ PG_PASS ใน Secret Manager/KMS ก่อนดำเนินการต่อ!

kubectl -n guacamole-bastion create secret generic bastion-secrets \
  --from-literal=POSTGRES_PASSWORD="$PG_PASS" \
  --from-literal=CREDENTIAL_VAULT_KEY="$VAULT_KEY"

# 2) ตรวจสอบ StorageClass สำหรับ ReadWriteMany (RWX) บน /record
kubectl get storageclass
# ถ้าคลัสเตอร์เป็น single-node และไม่มี RWX ให้เพิ่ม patch เปลี่ยน bastion-recordings เป็น ReadWriteOnce
# (ดูตัวอย่างใน k8s/overlays/dev/patch-storage-rwo.yaml)

# 3) สร้าง TLS Secret (หรือตั้ง cert-manager annotation ใน ingress.yaml)
kubectl -n guacamole-bastion create secret tls bastion-tls \
  --cert=/path/to/fullchain.pem \
  --key=/path/to/privkey.pem
```

4. แก้ไข `host` ใน [`k8s/overlays/prod/ingress.yaml`](../k8s/overlays/prod/ingress.yaml) จาก `bastion.corp.local` เป็นโดเมนจริงของคุณ
   *(หมายเหตุ: OIDC / SAML 2.0 / LDAP ตั้งค่าผ่าน Admin UI ได้เลย ไม่จำเป็นต้องเปิดใช้ `patch-oidc.yaml` ซึ่งเป็นตัวเลือกเก่าระดับ Guacamole)*
5. ตรวจสอบ `NGINX_RESOLVER` และขนาด PVC (`bastion-recordings` เริ่มต้น `20Gi`, `postgres-pgdata` เริ่มต้น `10Gi` — ดูการคำนวณขนาดจริงในหัวข้อที่ 5)
6. Preview และ Apply:

```bash
kubectl kustomize k8s/overlays/prod
kubectl apply -k k8s/overlays/prod

kubectl -n guacamole-bastion rollout status statefulset/postgres --timeout=240s
kubectl -n guacamole-bastion rollout status deploy/custom-api deploy/guacd deploy/guacamole deploy/ui --timeout=240s
kubectl -n guacamole-bastion get pods,svc,ingress,pvc
```

---

### 3.6 Kubernetes High Availability (`k8s/overlays/ha`) และ Local HA Lab (`ha-dev`)

เหมาะสำหรับ Production องค์กรที่ต้องการลด Downtime เหลือหลักวินาทีเมื่อ node ล่ม:
- **PostgreSQL HA**: CloudNativePG 3 instances (`postgres-rw` failover อัตโนมัติ)
- **Apache Guacamole Hot Active-Standby**: 2 warm pods แข่งถือ `Lease/guacamole-active` ผ่าน `leader-elector` sidecar (มีเพียง 1 pod ที่ถือ label `bastion.guacamole/ha-role=active` และรับทราฟฟิก)
- **`custom-api`, `guacd`, `ui`**: 2+ replicas พร้อม `PodDisruptionBudget`, `topologySpreadConstraints`, `podAntiAffinity`, และ `preStop` hooks

#### Production `k8s/overlays/ha`

```bash
# 1) ติดตั้ง CloudNativePG Operator v1.31.0
kubectl apply --server-side -f \
  https://raw.githubusercontent.com/cloudnative-pg/cloudnative-pg/release-1.31/releases/cnpg-1.31.0.yaml
kubectl -n cnpg-system rollout status deploy/cnpg-controller-manager --timeout=120s

# 2) ปรับ CoreDNS และ CNPG operator >= 2 replicas เพื่อลดเวลา failover
kubectl -n kube-system scale deploy/coredns --replicas=2
kubectl -n cnpg-system scale deploy/cnpg-controller-manager --replicas=2

# 3) สร้าง Namespace และ Secrets ทั้ง 2 ก้อน (ดู k8s/overlays/ha/secret.env.example)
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

# 4) สร้าง TLS Secret และแก้ไข host ใน k8s/overlays/ha/ingress.yaml (+ RWX StorageClass)
#    (สามารถเปิด synchronous replication RPO=0 ใน k8s/overlays/ha/postgres-cnpg.yaml ได้ตามต้องการ)

# 5) Deploy และรอจน Cluster พร้อม
kubectl apply -k k8s/overlays/ha
kubectl -n guacamole-bastion wait --for=condition=Ready cluster/postgres --timeout=300s
kubectl -n guacamole-bastion rollout status deploy/custom-api deploy/guacd deploy/guacamole deploy/ui --timeout=240s

# 6) ตรวจสอบ HA Role และ Active Endpoint
kubectl -n guacamole-bastion get cluster/postgres lease/guacamole-active
kubectl -n guacamole-bastion get endpoints guacamole   # ต้องเห็น Active IP เพียง 1 IP เท่านั้น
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

ดูรายละเอียดการจูน failover และ runbook รายวันเพิ่มเติมได้ที่ [`k8s/HA-FAILOVER-TUNING.md`](../k8s/HA-FAILOVER-TUNING.md) และ [`k8s/OPERATIONS.md`](../k8s/OPERATIONS.md)

---

## 4. Day-1 Post-Deployment Verification & Admin UI Checklist

หลัง deploy เสร็จทุกโหมด ให้ดำเนินการตามเช็กลิสต์นี้ทันที:

1. **ตรวจ Health & Security Boundary**:
   ```bash
   curl -sf https://<your-domain>/custom-api/health
   # คาดหวัง: {"database":"connected","service":"guacamole-custom-api","status":"ok"}

   # ตรวจว่า legacy AngularJS path ถูกปิด (ต้องได้ HTTP 404)
   curl -s -o /dev/null -w "%{http_code}\n" https://<your-domain>/guacamole/
   ```
2. **เข้าสู่ระบบและเปลี่ยนรหัสผ่านเริ่มต้นทันที**:
   - ล็อกอินด้วย `guacadmin` / `guacadmin` → ไปที่ **Preferences → Change Password** แล้วตั้งรหัสผ่านที่แข็งแรง
   - ตรวจสอบว่า **ไม่มีแบนเนอร์สีส้มเตือน `CREDENTIAL_VAULT_KEY`** แสดงอยู่ด้านบนของหน้า Admin
3. **ตั้งค่า Security & Governance (`Settings → Security & Watermark`)**:
   - **Allowed Protocols**: เปิดเฉพาะ protocol ที่ต้องการใช้งานจริง (ค่าเริ่มต้น: `ssh`, `rdp`; สามารถเปิด `vnc`, `telnet`, `kubernetes` เพิ่มได้ทันที)
   - **Watermark & Idle Timeout**: ปรับความโปร่งใส/ข้อความ watermark และ idle timeout ตามนโยบายองค์กร
   - **Access Justification / Ticket ID Gate**: เปิดบังคับกรอกเหตุผล/เลข ticket ก่อนเข้าเครื่อง
   - **Audit Log Retention**: ตั้งค่าระหว่าง `90–3650` วัน
   - **RBAC Role Groups**: เลือกกลุ่ม `Auditor` และ `SOC Operator` ผ่าน searchable combobox
   - **Recording Retention**: ตั้ง `recording_retention_days` ให้สอดคล้องกับขนาดพื้นที่ `/record` ที่เตรียมไว้
4. **ตั้งค่า Identity & SSO (`Settings → Identity & SSO`)** *(ถ้าใช้)*:
   - เพิ่ม Provider มาตรฐานกลางที่องค์กรใช้งาน: **OpenID Connect (OIDC)**, **SAML 2.0 Service Provider**, **LDAP / Active Directory**, หรือสร้าง **SCIM 2.0 Bearer Token** (`/custom-api/scim/v2`)
   - ทดสอบล็อกอินด้วยบัญชี SSO จริงให้ผ่านก่อน **แล้วค่อย** เปิดตัวเลือก **Enforce SSO for non-admin users** (ระบบยังคงอนุญาตให้ System Admin ล็อกอินด้วย local password สำหรับ break-glass recovery)
5. **ตั้งค่า SIEM / Log Forwarding (`Settings → Audit Log → Log Forwarding & SIEM`)** *(ถ้าใช้)*:
   - เพิ่ม **Webhook** (JSON + HMAC-SHA256) หรือ **Syslog** (UDP/TCP, RFC 5424 / JSON / CEF) และกด **Test Send** เพื่อยืนยันปลายทางได้รับ log จริง
6. **ตรวจสอบ Audit Chain & Real Client IP**:
   - เปิดหน้า **Audit Log** แล้วกด **Verify Chain** (ต้องแสดงสถานะ `valid: true`)
   - ตรวจคอลัมน์ **ACTOR & IP** ของเหตุการณ์ล็อกอินล่าสุด ต้องแสดง IP จริงของเบราว์เซอร์คุณ **ไม่ใช่** IP ภายในคลัสเตอร์ (`10.42.x.x`, `172.x.x.x`)

---

## 5. คู่มือคำนวณทรัพยากร (Capacity Planning & Resource Sizing)

> [!IMPORTANT]
> **ให้คำนวณจาก "Peak Concurrent Active Connections" ไม่ใช่จำนวน Users ทั้งหมด:** โดยทั่วไปในองค์กรมีผู้ใช้งานพร้อมกันอยู่ที่ **10%–25%** ของบัญชีทั้งหมด (และอาจพุ่งถึง **40%–50%** ช่วงเปลี่ยนกะหรือเกิด Incident) และ **RDP/VNC ใช้ CPU มากกว่า SSH ราว 10–15 เท่า**

### 5.1 พฤติกรรมการกินทรัพยากรของแต่ละ Component (พร้อมค่าเริ่มต้นใน repo)

| Component | Default K8s `requests` / `limits` | Default Replicas (HA) | คอขวดหลักและแนวทางการ Scale |
| --- | --- | --- | --- |
| **`guacd`** (C proxy daemon) | `100m / 256Mi` → `1000m / 1Gi` | 2 | **คอขวดอันดับ 1** (เข้ารหัสภาพ RDP/VNC + บันทึก `.guac`) — **Scale แนวนอน** (เพิ่ม replicas) ได้ตรงไปตรงมา |
| **`guacamole`** (Tomcat/Java) | `200m / 512Mi` → `1000m / 1536Mi` | 2 (Active-Standby) + `leader-elector` `10m/24Mi` | ในโหมด Active-Standby มี **1 active pod** รับทุก tunnel → ถ้าเกิน ~150 concurrent ให้ **Scale แนวตั้ง** (เพิ่ม RAM + `JAVA_OPTS`) |
| **`custom-api`** (Rust Axum) | `100m / 128Mi` → `1000m / 512Mi` | 2 | กินทรัพยากรต่ำมาก (~1–2 MiB/tunnel) แต่เปิด SQLx pool สูงสุด **`10` + `1` `PgListener` = `11` PG connections/replica** |
| **`ui`** (Nginx SPA) | `50m / 64Mi` → `500m / 256Mi` | 2 | Stateless & เบามาก เพิ่ม replica เพื่อกระจาย node (หรือให้ครบทุก node เมื่อใช้ NodePort `Local`) |
| **`postgres`** (PG 16 / CNPG) | Base: `100m / 256Mi` → `1000m / 1Gi` (`10Gi`)<br>CNPG: `200m / 512Mi` → `1000m / 1Gi` (`10Gi` × 3) | 3 (CNPG) | PG default `max_connections=100` รองรับ `custom-api` ได้ ~4 replicas + `guacamole` JDBC pool (~20 conns); ถ้าเพิ่ม `custom-api` > 4 replicas ให้ขยาย `max_connections` เป็น `200–300` |

### 5.2 ทรัพยากรต่อ 1 Active Session

| ประเภท Connection | CPU ต่อ Session (`guacd`) | RAM ต่อ Session (`guacd` / `guac`+`api`) | Bandwidth (ต่อทิศทาง) | ขนาด Recording โดยประมาณ |
| --- | --- | --- | --- | --- |
| **SSH / Telnet / Kubernetes** | `10–25m` | `15–25 MiB` / `~5 MiB` | `50–150 Kbps` | `0.5–3 MB / ชั่วโมง` |
| **RDP / VNC ทั่วไป (1080p)** | `150–300m` (burst `500m`) | `35–60 MiB` / `~8–10 MiB` | `0.5–2 Mbps` | `15–60 MB / ชั่วโมง` |
| **RDP กราฟิกหนัก / Video / Multi-monitor** | `400–700m` | `80–120 MiB` / `~12–15 MiB` | `2–6 Mbps` | `60–120 MB / ชั่วโมง` |

> **กฎคำนวณเร็ว (Rule of Thumb สำหรับ `guacd`):** เผื่อ **`1 vCPU + 2 GiB RAM` ต่อ ~20–25 concurrent RDP/Mixed sessions** หรือต่อ **~80–100 concurrent SSH-only sessions**

### 5.3 ตารางขนาดระบบแนะนำ (Sizing Tiers)

| Tier | Users ทั้งหมด | Peak Concurrent (ตัวอย่าง) | รูปแบบ Deploy ที่แนะนำ | รวม Node / Host Specs | การปรับ Scale ต่อ Component |
| --- | --- | --- | --- | --- | --- |
| **Tier S** (Lab / Team) | 10–50 | `≤ 15` SSH หรือ `≤ 10` Mixed RDP | Docker Compose / K8s Dev | 1 Host: **2–4 vCPU, 4–6 GiB RAM**, SSD `50–100 GB`, NIC `100 Mbps` | ใช้ค่าเริ่มต้นได้ทันที |
| **Tier M** (Medium Org) | 50–250 | `25–75` (เช่น 50 SSH + 25 RDP) | K8s Prod หรือ 3-Node HA เล็ก | **3 Nodes × (4 vCPU, 8 GiB RAM)** = `12 vCPU / 24 GiB` (หรือ 1 VM `6–8 vCPU / 12–16 GiB`) | `guacd`: 2–3 replicas (`1–2 vCPU / 2 GiB`)<br>`guacamole`: `1 vCPU / 1.5–2 GiB`<br>`custom-api`: 2 replicas (`500m / 512Mi`)<br>`postgres`: `1 vCPU / 1–2 GiB` |
| **Tier L** (Enterprise HA) | 250–1,000 | `75–200` (เช่น 120 SSH + 80 RDP) | K8s HA (`overlays/ha`) | **3 Worker Nodes × (8 vCPU, 16–24 GiB RAM)** = `24 vCPU / 48–72 GiB` | `guacd`: 4 replicas (`2 vCPU / 4 GiB`)<br>`guacamole`: 2 replicas (`2 vCPU / 3–4 GiB`, `JAVA_OPTS=-Xms1g -Xmx2560m`)<br>`custom-api`: 3 replicas (`1 vCPU / 1 GiB`)<br>`ui`: 3 replicas<br>CNPG: 3 instances (`1–2 vCPU / 2 GiB`, `max_connections: 200`) |
| **Tier XL** (Large HA) | 1,000–3,000+ | `200–500` (เช่น 300 SSH + 200 RDP) | K8s HA (`overlays/ha`) + HPA | **4–5 Worker Nodes × (16 vCPU, 32 GiB RAM)** = `64–80 vCPU / 128–160 GiB` | `guacd`: 8–10 replicas (หรือ HPA CPU 65%)<br>`guacamole`: 2 replicas (`4 vCPU / 6–8 GiB`, `JAVA_OPTS=-Xms2g -Xmx5g`)<br>`custom-api`: 4 replicas<br>`ui`: 3–4 replicas<br>CNPG: 3 instances (`2–4 vCPU / 4 GiB`, `max_connections: 300`)<br>RWX write `≥ 100 MB/s`, NIC `1–10 Gbps` |

> [!NOTE]
> **กฎ N+1 Headroom สำหรับ 3-Node HA:** ควรรักษาการใช้งาน CPU/RAM ปกติของคลัสเตอร์ให้อยู่ **ต่ำกว่า 65%** เมื่อมี 3 nodes เพื่อที่เวลา node ใด node หนึ่งล่ม pod ทั้งหมดจะย้ายไปอยู่บน 2 nodes ที่เหลือได้โดยไม่เกิด `OOMKill` หรือ CPU throttling

### 5.4 สูตรคำนวณพื้นที่ Recording (`/record`), Database และ Network Bandwidth

#### 1) พื้นที่จัดเก็บ Session Recordings (`/record`) — มักเป็นส่วนที่โตเร็วที่สุด!

```text
Required Storage (MB) =
  ( (ชั่วโมง SSH/วัน × 3 MB) + (ชั่วโมง RDP/VNC/วัน × 50 MB) )
  × Retention Days
  × 1.3 (เผื่อ safety margin 30%)
```

| ตัวอย่างการใช้งานจริง | คำนวณต่อวัน | Retention | พื้นที่จริง (รวม ×1.3) | แนะนำให้จัดเตรียม |
| --- | --- | --- | --- | --- |
| **Small SSH-only**: 20 users × 4 ชม./วัน | `240 MB/วัน` | 90 วัน | `28,080 MB (~27 GB)` | **`50–100 GB`** |
| **Medium Mixed**: 50 SSH × 4 ชม. + 40 RDP × 3 ชม. | `6,600 MB/วัน` | 90 วัน | `772,200 MB (~754 GB)` | **`1 TB`** RWX |
| **Enterprise Mixed**: 120 SSH × 3 ชม. + 80 RDP × 3 ชม. | `13,080 MB/วัน` | 365 วัน | `6,206,460 MB (~5.92 TiB / 6.21 TB)` | **`8 TB`** RWX *(หรือลด retention เป็น 90–180 วัน ≈ `1.5–3 TB` + archive ขึ้น S3/cold storage)* |

*(หากเน้นบันทึก RDP ระดับสูง เช่น วิดีโอ/กราฟิกหนัก ให้เปลี่ยนตัวคูณจาก `50 MB/ชม.` เป็น `100 MB/ชม.`)*

#### 2) พื้นที่ PostgreSQL (`pgdata`)

- Audit log ใช้ประมาณ `~2 KB` ต่อ event (รวม index) + WAL/metadata
- **Small / Medium**: `10–20 GiB` SSD (ต่อ instance ใน CNPG)
- **Enterprise (365+ วัน, event สูง)**: `30–50 GiB` SSD พร้อมตั้ง Barman/S3 backup & PITR

#### 3) Network Bandwidth (คิด `× 2` เพราะทราฟฟิกวิ่งทั้งสองฝั่ง)

```text
Total Throughput (Mbps) ≈ 2 × [ (Concurrent SSH × 0.15) + (Concurrent RDP × 1.5) ]
```

- *ตัวอย่าง Tier L (120 SSH + 80 RDP)*: `2 × (18 + 120) ≈ 276 Mbps` peak (แนะนำ NIC `1 Gbps` เป็นอย่างน้อย และให้ `guacd` กับ targets อยู่คนละ VLAN/zone ที่ throughput เพียงพอ)

### 5.5 ตัวอย่าง Kustomize Patch สำหรับขยายสเกลเป็น Tier L (`patch-scale-tier-l.yaml`)

เพิ่มไฟล์นี้ใน overlay ของคุณ แล้วอ้างอิงใน `patches:` ของ `kustomization.yaml` เพื่อปรับขนาด pod, JVM heap, PostgreSQL และ PVC:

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

*(หมายเหตุ: การลดขนาด PVC ทำไม่ได้หลังสร้างแล้ว ให้เริ่มจากขนาดที่รองรับการใช้งานอย่างน้อย 3–6 เดือนแรก และเปิดใช้ `storageClass` ที่รองรับ `allowVolumeExpansion: true`)*

---

## เอกสารที่เกี่ยวข้อง

- [`k8s/README.md`](../k8s/README.md) — ภาพรวม Kustomize manifests และโครงสร้างโฟลเดอร์ `k8s/`
- [`k8s/HA-FAILOVER-TUNING.md`](../k8s/HA-FAILOVER-TUNING.md) — รายละเอียดการจูน latency ของ HA failover และผล benchmark 3-node
- [`k8s/OPERATIONS.md`](../k8s/OPERATIONS.md) — Runbook Day-2: Backup/PITR, Secret Rotation, Upgrades และ Troubleshooting
