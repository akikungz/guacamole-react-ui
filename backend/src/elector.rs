use std::{
    env,
    fs,
    sync::Arc,
    time::Duration,
};

use axum::{Json, Router, extract::State, routing::get};
use chrono::{DateTime, Duration as ChronoDuration, SecondsFormat, Utc};
use reqwest::{Certificate, Client, StatusCode, redirect::Policy};
use serde_json::{Value, json};
use tokio::{net::TcpListener, sync::RwLock};

const SA_CA_PATH: &str = "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt";
const SA_TOKEN_PATH: &str = "/var/run/secrets/kubernetes.io/serviceaccount/token";

#[derive(Debug, Clone)]
struct ElectorConfig {
    pod_name: String,
    pod_namespace: String,
    lease_name: String,
    lease_duration_secs: i64,
    renew_interval_secs: u64,
    target_health_url: String,
    role_label_key: String,
    component_selector: String,
    status_port: u16,
    k8s_api_base: String,
}

#[derive(Debug, Clone, Default)]
struct ElectorStatus {
    role: String,
    holder: Option<String>,
    local_healthy: bool,
}

#[derive(Clone)]
struct ElectorState {
    pod_name: String,
    lease_name: String,
    status: Arc<RwLock<ElectorStatus>>,
}

/// Format a timestamp as Kubernetes `metav1.MicroTime` (strictly 6 fractional digits, UTC `Z`).
pub fn format_k8s_micro_time(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Micros, true)
}

/// Return true if a Kubernetes Lease has no holder, invalid/missing renewTime, or has expired.
pub fn is_lease_expired(
    holder: Option<&str>,
    renew_time: Option<&str>,
    lease_duration_secs: i64,
    now: DateTime<Utc>,
) -> bool {
    if holder.map(str::trim).unwrap_or("").is_empty() {
        return true;
    }
    let Some(renew_str) = renew_time.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    let Ok(renew_dt) = DateTime::parse_from_rfc3339(renew_str) else {
        return true;
    };
    let renew_utc = renew_dt.with_timezone(&Utc);
    let duration = ChronoDuration::seconds(lease_duration_secs.max(1));
    now >= renew_utc + duration
}

fn load_config() -> Result<ElectorConfig, Box<dyn std::error::Error>> {
    let pod_name = env::var("POD_NAME")
        .or_else(|_| env::var("HOSTNAME"))
        .unwrap_or_default()
        .trim()
        .to_string();
    if pod_name.is_empty() {
        return Err("POD_NAME (or HOSTNAME) must be set for leader-elector".into());
    }

    let pod_namespace = env::var("POD_NAMESPACE")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "guacamole-bastion".to_string());
    let lease_name = env::var("LEASE_NAME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "guacamole-active".to_string());
    let lease_duration_secs = env::var("LEASE_DURATION_SECS")
        .ok()
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(10)
        .max(3);
    let renew_interval_secs = env::var("RENEW_INTERVAL_SECS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(2)
        .max(1);
    let target_health_url = env::var("TARGET_HEALTH_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "http://127.0.0.1:8080/guacamole/".to_string());
    let role_label_key = env::var("ROLE_LABEL_KEY")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "bastion.guacamole/ha-role".to_string());
    let component_selector = env::var("COMPONENT_SELECTOR")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "app.kubernetes.io/component=guacamole".to_string());
    let status_port = env::var("STATUS_PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(8081);

    let k8s_host = env::var("KUBERNETES_SERVICE_HOST")
        .unwrap_or_else(|_| "kubernetes.default.svc".to_string());
    let k8s_port = env::var("KUBERNETES_SERVICE_PORT").unwrap_or_else(|_| "443".to_string());
    let host_formatted = if k8s_host.contains(':') && !k8s_host.starts_with('[') {
        format!("[{k8s_host}]")
    } else {
        k8s_host
    };
    let k8s_api_base = format!("https://{host_formatted}:{k8s_port}");

    Ok(ElectorConfig {
        pod_name,
        pod_namespace,
        lease_name,
        lease_duration_secs,
        renew_interval_secs,
        target_health_url,
        role_label_key,
        component_selector,
        status_port,
        k8s_api_base,
    })
}

fn read_sa_token() -> Result<String, String> {
    fs::read_to_string(SA_TOKEN_PATH)
        .map(|s| s.trim().to_string())
        .map_err(|e| format!("failed to read service account token: {e}"))
}

async fn healthz() -> Json<Value> {
    Json(json!({ "status": "ok" }))
}

async fn status_handler(State(state): State<ElectorState>) -> Json<Value> {
    let st = state.status.read().await;
    Json(json!({
        "podName": state.pod_name,
        "leaseName": state.lease_name,
        "role": st.role,
        "holder": st.holder,
        "localHealthy": st.local_healthy,
    }))
}

async fn probe_local_health(probe_client: &Client, url: &str) -> bool {
    match probe_client.get(url).send().await {
        Ok(resp) => {
            let s = resp.status();
            s.is_success() || s.is_redirection()
        }
        Err(_) => false,
    }
}

async fn patch_pod_role(
    k8s: &Client,
    cfg: &ElectorConfig,
    token: &str,
    pod_name: &str,
    role: &str,
) -> Result<(), String> {
    let url = format!(
        "{}/api/v1/namespaces/{}/pods/{}",
        cfg.k8s_api_base, cfg.pod_namespace, pod_name
    );
    let body = json!({
        "metadata": {
            "labels": {
                cfg.role_label_key.clone(): role
            }
        }
    });
    let resp = k8s
        .patch(&url)
        .bearer_auth(token)
        .header("Content-Type", "application/merge-patch+json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("patch pod {pod_name} request failed: {e}"))?;
    if resp.status().is_success() || resp.status() == StatusCode::NOT_FOUND {
        Ok(())
    } else {
        let code = resp.status();
        let text = resp.text().await.unwrap_or_default();
        Err(format!("patch pod {pod_name} returned HTTP {code}: {text}"))
    }
}

async fn demote_other_active_pods(k8s: &Client, cfg: &ElectorConfig, token: &str) {
    let selector = format!("{},{}={}", cfg.component_selector, cfg.role_label_key, "active");
    let url = format!(
        "{}/api/v1/namespaces/{}/pods",
        cfg.k8s_api_base, cfg.pod_namespace
    );
    let resp = match k8s
        .get(&url)
        .bearer_auth(token)
        .query(&[("labelSelector", selector.as_str())])
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            tracing::warn!(status = %r.status(), "Failed to list active guacamole pods for demotion");
            return;
        }
        Err(err) => {
            tracing::warn!(error = %err, "Failed to list active guacamole pods for demotion");
            return;
        }
    };

    let Ok(list) = resp.json::<Value>().await else {
        return;
    };
    let Some(items) = list.get("items").and_then(Value::as_array) else {
        return;
    };
    for item in items {
        let Some(name) = item
            .get("metadata")
            .and_then(|m| m.get("name"))
            .and_then(Value::as_str)
        else {
            continue;
        };
        if name != cfg.pod_name {
            tracing::info!(demoted_pod = %name, leader = %cfg.pod_name, "Demoting stale active guacamole pod to standby");
            if let Err(err) = patch_pod_role(k8s, cfg, token, name, "standby").await {
                tracing::warn!(error = %err, pod = %name, "Unable to demote stale active pod");
            }
        }
    }
}

fn build_lease_body(
    cfg: &ElectorConfig,
    resource_version: Option<&str>,
    holder: &str,
    lease_duration_secs: i64,
    acquire_time: &str,
    renew_time: &str,
    transitions: i64,
) -> Value {
    let mut metadata = json!({
        "name": cfg.lease_name,
        "namespace": cfg.pod_namespace,
    });
    if let Some(rv) = resource_version {
        metadata["resourceVersion"] = Value::String(rv.to_string());
    }
    json!({
        "apiVersion": "coordination.k8s.io/v1",
        "kind": "Lease",
        "metadata": metadata,
        "spec": {
            "holderIdentity": holder,
            "leaseDurationSeconds": lease_duration_secs,
            "acquireTime": acquire_time,
            "renewTime": renew_time,
            "leaseTransitions": transitions,
        }
    })
}

async fn release_lease(k8s: &Client, cfg: &ElectorConfig, token: &str) {
    let url = format!(
        "{}/apis/coordination.k8s.io/v1/namespaces/{}/leases/{}",
        cfg.k8s_api_base, cfg.pod_namespace, cfg.lease_name
    );
    let Ok(resp) = k8s.get(&url).bearer_auth(token).send().await else {
        return;
    };
    if !resp.status().is_success() {
        return;
    }
    let Ok(lease) = resp.json::<Value>().await else {
        return;
    };
    let holder = lease
        .get("spec")
        .and_then(|s| s.get("holderIdentity"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if holder != cfg.pod_name {
        return;
    }
    let rv = lease
        .get("metadata")
        .and_then(|m| m.get("resourceVersion"))
        .and_then(Value::as_str);
    let acquire = lease
        .get("spec")
        .and_then(|s| s.get("acquireTime"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| format_k8s_micro_time(Utc::now()));
    let transitions = lease
        .get("spec")
        .and_then(|s| s.get("leaseTransitions"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let expired_renew = format_k8s_micro_time(Utc::now() - ChronoDuration::seconds(10));
    let body = build_lease_body(cfg, rv, "", 1, &acquire, &expired_renew, transitions);
    let _ = k8s.put(&url).bearer_auth(token).json(&body).send().await;
    tracing::info!(pod = %cfg.pod_name, lease = %cfg.lease_name, "Released leadership lease");
}

async fn step_election(
    k8s: &Client,
    probe: &Client,
    cfg: &ElectorConfig,
    elector_state: &ElectorState,
    is_leader: &mut bool,
    last_role: &mut String,
) {
    let local_healthy = probe_local_health(probe, &cfg.target_health_url).await;
    let token = match read_sa_token() {
        Ok(t) => t,
        Err(err) => {
            tracing::warn!(error = %err, "Service account token unavailable");
            return;
        }
    };

    if !local_healthy {
        if *is_leader {
            tracing::warn!(pod = %cfg.pod_name, "Local Guacamole unhealthy; releasing lease and stepping down");
            release_lease(k8s, cfg, &token).await;
            *is_leader = false;
        }
        if last_role != "standby" {
            if let Err(err) = patch_pod_role(k8s, cfg, &token, &cfg.pod_name, "standby").await {
                tracing::warn!(error = %err, "Failed to label pod as standby");
            } else {
                *last_role = "standby".to_string();
            }
        }
        let mut st = elector_state.status.write().await;
        st.role = "standby".to_string();
        st.local_healthy = false;
        return;
    }

    let lease_url = format!(
        "{}/apis/coordination.k8s.io/v1/namespaces/{}/leases/{}",
        cfg.k8s_api_base, cfg.pod_namespace, cfg.lease_name
    );
    let lease_resp = match k8s.get(&lease_url).bearer_auth(&token).send().await {
        Ok(r) => r,
        Err(err) => {
            tracing::warn!(error = %err, "Failed to fetch lease from Kubernetes API");
            let mut st = elector_state.status.write().await;
            st.local_healthy = true;
            return;
        }
    };

    let now = Utc::now();
    let now_str = format_k8s_micro_time(now);
    let mut observed_holder: Option<String> = None;
    let mut won_or_renewed = false;

    if lease_resp.status() == StatusCode::NOT_FOUND {
        let create_url = format!(
            "{}/apis/coordination.k8s.io/v1/namespaces/{}/leases",
            cfg.k8s_api_base, cfg.pod_namespace
        );
        let body = build_lease_body(
            cfg,
            None,
            &cfg.pod_name,
            cfg.lease_duration_secs,
            &now_str,
            &now_str,
            0,
        );
        match k8s.post(&create_url).bearer_auth(&token).json(&body).send().await {
            Ok(r) if r.status() == StatusCode::CREATED || r.status() == StatusCode::OK => {
                won_or_renewed = true;
                observed_holder = Some(cfg.pod_name.clone());
                tracing::info!(pod = %cfg.pod_name, lease = %cfg.lease_name, "Created and acquired leadership lease");
            }
            Ok(r) if r.status() == StatusCode::CONFLICT => {
                tracing::debug!(pod = %cfg.pod_name, "Another replica created the lease first");
            }
            Ok(r) => {
                tracing::warn!(status = %r.status(), "Failed to create leadership lease");
            }
            Err(err) => {
                tracing::warn!(error = %err, "Failed to create leadership lease");
            }
        }
    } else if lease_resp.status().is_success() {
        if let Ok(lease) = lease_resp.json::<Value>().await {
            let rv = lease
                .get("metadata")
                .and_then(|m| m.get("resourceVersion"))
                .and_then(Value::as_str);
            let spec = lease.get("spec");
            let holder = spec
                .and_then(|s| s.get("holderIdentity"))
                .and_then(Value::as_str);
            let renew_time = spec.and_then(|s| s.get("renewTime")).and_then(Value::as_str);
            let duration = spec
                .and_then(|s| s.get("leaseDurationSeconds"))
                .and_then(Value::as_i64)
                .unwrap_or(cfg.lease_duration_secs);
            let acquire_time = spec
                .and_then(|s| s.get("acquireTime"))
                .and_then(Value::as_str)
                .unwrap_or(&now_str);
            let transitions = spec
                .and_then(|s| s.get("leaseTransitions"))
                .and_then(Value::as_i64)
                .unwrap_or(0);

            observed_holder = holder
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);

            if holder == Some(cfg.pod_name.as_str()) {
                let body = build_lease_body(
                    cfg,
                    rv,
                    &cfg.pod_name,
                    cfg.lease_duration_secs,
                    acquire_time,
                    &now_str,
                    transitions,
                );
                match k8s.put(&lease_url).bearer_auth(&token).json(&body).send().await {
                    Ok(r) if r.status().is_success() => {
                        won_or_renewed = true;
                        observed_holder = Some(cfg.pod_name.clone());
                    }
                    Ok(r) => {
                        tracing::warn!(status = %r.status(), "Failed to renew leadership lease");
                    }
                    Err(err) => {
                        tracing::warn!(error = %err, "Failed to renew leadership lease");
                    }
                }
            } else if is_lease_expired(holder, renew_time, duration, now) {
                let body = build_lease_body(
                    cfg,
                    rv,
                    &cfg.pod_name,
                    cfg.lease_duration_secs,
                    &now_str,
                    &now_str,
                    transitions + 1,
                );
                match k8s.put(&lease_url).bearer_auth(&token).json(&body).send().await {
                    Ok(r) if r.status().is_success() => {
                        won_or_renewed = true;
                        observed_holder = Some(cfg.pod_name.clone());
                        tracing::info!(
                            pod = %cfg.pod_name,
                            previous_holder = ?holder,
                            transitions = transitions + 1,
                            "Acquired expired leadership lease"
                        );
                    }
                    Ok(r) if r.status() == StatusCode::CONFLICT => {
                        tracing::debug!(pod = %cfg.pod_name, "Lease takeover lost race (409 Conflict)");
                    }
                    Ok(r) => {
                        tracing::warn!(status = %r.status(), "Failed to acquire expired lease");
                    }
                    Err(err) => {
                        tracing::warn!(error = %err, "Failed to acquire expired lease");
                    }
                }
            }
        }
    } else {
        tracing::warn!(status = %lease_resp.status(), "Unexpected HTTP status fetching lease");
    }

    let new_role = if won_or_renewed { "active" } else { "standby" };
    if won_or_renewed {
        let was_leader = *is_leader;
        *is_leader = true;
        if last_role != "active" || !was_leader {
            if let Err(err) = patch_pod_role(k8s, cfg, &token, &cfg.pod_name, "active").await {
                tracing::warn!(error = %err, "Failed to label pod as active");
            } else {
                *last_role = "active".to_string();
            }
        }
        // Always reconcile stale active pods when taking over or holding leadership.
        demote_other_active_pods(k8s, cfg, &token).await;
    } else {
        *is_leader = false;
        if last_role != "standby" {
            if let Err(err) = patch_pod_role(k8s, cfg, &token, &cfg.pod_name, "standby").await {
                tracing::warn!(error = %err, "Failed to label pod as standby");
            } else {
                *last_role = "standby".to_string();
            }
        }
    }

    let mut st = elector_state.status.write().await;
    st.role = new_role.to_string();
    st.holder = observed_holder;
    st.local_healthy = true;
}

pub async fn run_leader_elector() -> Result<(), Box<dyn std::error::Error>> {
    let cfg = load_config()?;
    tracing::info!(
        pod = %cfg.pod_name,
        namespace = %cfg.pod_namespace,
        lease = %cfg.lease_name,
        lease_duration_secs = cfg.lease_duration_secs,
        renew_interval_secs = cfg.renew_interval_secs,
        target = %cfg.target_health_url,
        "Starting Guacamole Hot Active-Standby leader-elector"
    );

    let ca_bytes = fs::read(SA_CA_PATH)?;
    let ca_cert = Certificate::from_pem(&ca_bytes)?;
    let k8s = Client::builder()
        .add_root_certificate(ca_cert)
        .timeout(Duration::from_secs(5))
        .build()?;
    let probe = Client::builder()
        .timeout(Duration::from_secs(2))
        .redirect(Policy::none())
        .build()?;

    let elector_state = ElectorState {
        pod_name: cfg.pod_name.clone(),
        lease_name: cfg.lease_name.clone(),
        status: Arc::new(RwLock::new(ElectorStatus {
            role: "standby".to_string(),
            holder: None,
            local_healthy: false,
        })),
    };

    let status_router = Router::new()
        .route("/healthz", get(healthz))
        .route("/status", get(status_handler))
        .with_state(elector_state.clone());
    let addr = format!("0.0.0.0:{}", cfg.status_port);
    let listener = TcpListener::bind(&addr).await?;
    tokio::spawn(async move {
        let _ = axum::serve(listener, status_router).await;
    });

    // Ensure initial label is standby before competing for leadership.
    let mut is_leader = false;
    let mut last_role = String::new();
    if let Ok(token) = read_sa_token() {
        if patch_pod_role(&k8s, &cfg, &token, &cfg.pod_name, "standby")
            .await
            .is_ok()
        {
            last_role = "standby".to_string();
        }
    }

    let mut ticker = tokio::time::interval(Duration::from_secs(cfg.renew_interval_secs));
    loop {
        tokio::select! {
            _ = ticker.tick() => {
                step_election(&k8s, &probe, &cfg, &elector_state, &mut is_leader, &mut last_role).await;
            }
            _ = shutdown_signal() => {
                tracing::info!(pod = %cfg.pod_name, "Leader-elector shutting down gracefully");
                if let Ok(token) = read_sa_token() {
                    let _ = patch_pod_role(&k8s, &cfg, &token, &cfg.pod_name, "standby").await;
                    if is_leader {
                        release_lease(&k8s, &cfg, &token).await;
                    }
                }
                break;
            }
        }
    }

    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::{format_k8s_micro_time, is_lease_expired};

    #[test]
    fn formats_k8s_micro_time_with_six_fractional_digits() {
        let dt = chrono::Utc
            .with_ymd_and_hms(2026, 12, 24, 3, 50, 1)
            .single()
            .unwrap()
            + chrono::Duration::microseconds(123_456);
        assert_eq!(format_k8s_micro_time(dt), "2026-12-24T03:50:01.123456Z");

        let zero_frac = chrono::Utc
            .with_ymd_and_hms(2026, 12, 24, 3, 50, 1)
            .single()
            .unwrap();
        assert_eq!(format_k8s_micro_time(zero_frac), "2026-12-24T03:50:01.000000Z");
    }

    #[test]
    fn evaluates_lease_expiration_correctly() {
        let now = chrono::Utc
            .with_ymd_and_hms(2026, 12, 24, 3, 50, 20)
            .single()
            .unwrap();
        assert!(is_lease_expired(None, None, 10, now));
        assert!(is_lease_expired(Some(""), Some("2026-12-24T03:50:19.000000Z"), 10, now));
        assert!(is_lease_expired(Some("pod-a"), None, 10, now));
        assert!(is_lease_expired(Some("pod-a"), Some("not-a-timestamp"), 10, now));
        assert!(is_lease_expired(Some("pod-a"), Some("2026-12-24T03:50:10.000000Z"), 10, now));
        assert!(!is_lease_expired(Some("pod-a"), Some("2026-12-24T03:50:11.000000Z"), 10, now));
    }
}
