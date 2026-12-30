# Coraza WAF logs in Grafana (Loki + Alloy)

## Context
The Coraza WAF (`plans/envoy-gateway-coraza-waf.md`) runs detect-only and must be tuned from its logs before
`SecRuleEngine On`. Today those logs exist only in `kubectl logs`: the kubelet rotates them at 10 MiB, and the
current file goes back 2 days. The goal is searchable logs with 30 days of history and a dashboard showing which
rules fire, on which app and path.

## Status (2026-12-30)
Files for both phases are written and tested locally with the pinned images; nothing is deployed. Found in testing:
- Coraza's `hostname` is the proxy's address, not the site, so it isn't kept. Host panels and the host filter use the
  access log and stay empty until phase 2. `request_id` (Coraza's `unique_id`, the access log's `x-request-id`)
  links a WAF line to its request.
- A rule that matches in several places adds `data_match_N` fields. Redaction covers them, and also cookies,
  authorization headers and passwords.
- Not testable locally: Alloy reading through the Kubernetes API, the NetworkPolicies, and Google sign-in.

## Recommendation: all three are different layers
| Tool | Role | Use here |
|---|---|---|
| **Loki** | Stores and queries logs | Yes |
| **Alloy** | Collects, redacts and ships logs (replaces Promtail) | Yes |
| **Grafana** | Search and dashboards | Yes |
| **Prometheus** | Stores numeric metrics, not log lines | Not now |

Prometheus could count matches, but cannot show the request behind one, which is what tuning needs. Loki can
count too. Beszel already covers host metrics.

Decisions: gateway proxy logs only; everyone on the Google allowlist can view; no alerts yet.

## What the logs contain (checked against composer 0.18.0 source and the live proxy)
- **WAF match:** Envoy prefix, then JSON:
  `[time][pid][error][dynamic_modules] [source] {"msg":"[client \"ip\"] Coraza: Warning. ... [id \"942100\"] ... [uri \"...\"]","severity":"critical"}`.
  There is one line per matched rule.
- **Access log:** one JSON object per request. It does not mention the WAF today, but 0.18.0 can add the matched
  rule IDs (`metadata.matched_rules`). Off by default.
- **Limitation:** requests from the internet are logged with client IP `10.42.0.66` (the k3s load balancer pod),
  not the real address. LAN clients appear correctly. Dashboards therefore cannot show attacker IPs. Fixing that
  is separate work on the gateway's traffic path.

## Phase 1: new app `apps/logging/`
First copy this plan to `plans/coraza-logs-grafana.md` (CLAUDE.md). No git commits.

Plain manifests, like the other apps, with hashed `configMapGenerator` configs as in
`apps/homepage/base/kustomization.yaml`. Not Helm: the Alloy chart grants cluster-wide read on Secrets by default,
and the Grafana chart generates an admin password that could change on each render. All Deployments have 1 replica,
run as non-root and set memory limits.

`apps/logging/overlays/home/`: `kustomization.yaml` and `config.json`, copied from `apps/beszel/overlays/home/` with
name and namespace `logging`.

`apps/logging/base/`:
- **`loki/`**: `grafana/loki:3.7.11`, `-target=all`, `strategy: Recreate`, Service on 3100.
  - `auth_enabled: false`, filesystem storage, TSDB index, schema v13, replication factor 1, in-memory ring.
  - `retention_period: 720h`, compactor with `retention_enabled: true` and `delete_request_store: filesystem`.
  - `allow_structured_metadata: true`, usage reporting off.
  - PVC 10Gi on `local-path`, `fsGroup: 10001`, annotated `argocd.argoproj.io/sync-options: Prune=false`.
    A PVC rather than the usual hostPath, because a root-owned hostPath is not writable by a non-root pod.
- **`alloy/`**: `grafana/alloy:v1.23.0`, one Deployment, usage reporting off.
  - Reads logs through the Kubernetes API (`discovery.kubernetes` limited to `envoy-gateway-system`, then
    `loki.source.kubernetes`), so it needs no hostPath mount or root.
  - Keeps only container `envoy` of pods labelled `gateway.envoyproxy.io/owning-gateway-name=envoy-gateway`.
  - RBAC: ServiceAccount, plus a Role and RoleBinding in `envoy-gateway-system` for `pods` (get, list, watch) and
    `pods/log` (get). Nothing cluster-wide.
  - Pipeline (`loki.process`):
    1. Label `stream`: `waf` (contains `Coraza:`), `access` (starts with `{`), otherwise `envoy`.
    2. For `waf`, extract `rule_id`, `rule_msg`, `severity`, `path` and `request_id` as structured metadata, not labels, to keep
       the number of Loki streams small.
    3. Redact values of `X-Plex-Token`, `token`, `access_token`, `id_token`, `api_key`, `apikey`, `code` and
       `state` in query strings, in both streams and before step 2. Everyone on the allowlist can
       read these logs. This is best effort: a rule's matched data can still hold other request data.
  - Positions in an `emptyDir`. After a restart it re-reads the current file, and Loki drops exact duplicates.
- **`grafana/`**: `grafana/grafana:13.4.1`, `strategy: Recreate`, PVC 1Gi (same annotation), Service port 80 → 3000.
  - `root_url: https://home.daphnai.com/grafana/`, `serve_from_sub_path: true`.
  - No second login, the Beszel approach: `auth.proxy` with `header_name: X-Kriemhild-Email`,
    `header_property: email`, `auto_sign_up: true`, and `whitelist` set to the CIDR list from
    `TRUSTED_PROXY_IPS` in `apps/beszel/base/hub-deployment.yaml` (excludes the node address).
  - `disable_login_form: true`, `disable_initial_admin_creation: true`, analytics and update checks off.
  - `auto_assign_org_role: Editor`, because Explore (free search) needs more than Viewer.
  - Provisioned Loki datasource and the dashboard JSON below.
- **`httproute.yaml`**: `home.daphnai.com`, `PathPrefix /grafana`, no rewrite, Homepage annotations in group
  `Infrastructure`. Pattern: `apps/prowlarr/base/httproute.yaml`. Sign-in comes from `gateway-oidc`.
- **`networkpolicy.yaml`**: Grafana accepts only the Envoy proxy pods (selector from
  `apps/homepage/base/networkpolicy.yaml`), since it trusts the email header. Loki accepts only Grafana and Alloy.

**Dashboard "Coraza WAF"**: matches over time by severity; top rule IDs with messages; top hosts and paths;
requests with a match by status code (needs phase 2); raw WAF lines. Filters: host, rule ID, severity.

## Phase 2: gateway changes in `apps/envoy-gateway/base/`
Deploy after phase 1 works, because a bad policy here can affect every app.
1. `envoyextensionpolicy-waf.yaml`:
   - Add `metadata: {matched_rules: true}` to the filter `config`.
   - Before the CRS include, turn the WAF off for Grafana only. Otherwise searching for attack strings in Grafana
     creates new WAF matches. The host check stops other apps being bypassed with a `/grafana/` path:
     ```
     SecRule REQUEST_HEADERS:Host "@streq home.daphnai.com" "id:10001,phase:1,pass,nolog,chain"
       SecRule REQUEST_URI "@beginsWith /grafana/" "ctl:ruleEngine=Off"
     ```
2. `envoyproxy.yaml`: add `telemetry.accessLog` with a JSON format to `/dev/stdout`. Setting a format replaces the
   default, so repeat every default field (visible in the current log, definitions in Envoy Gateway v1.9.3) and add:
   - `waf_matched_rules: "%DYNAMIC_METADATA(io.builtonenvoy.waf:matched_rules)%"`
   - `waf_block_rule: "%DYNAMIC_METADATA(io.builtonenvoy.waf:block_rule)%"` (useful once blocking is on)

Both should arrive as live Envoy config without a pod restart, but a listener update can drop long-lived
connections (Plex, WebSockets). Leave the log level at `warn`: info-level matches have no detail line, but their
rule IDs still appear in the access log.

## Verification
Before pushing:
- `kubectl kustomize` renders both overlays; `kubectl apply --dry-run=server` passes (the `logging` namespace must
  exist for namespaced resources).
- Check configs with the pinned images: `loki -verify-config`, `alloy validate`.
- Run a sample WAF line and a line with a fake `X-Plex-Token` through the Alloy pipeline locally.
- Test the phase 2 directives in a local Envoy, as was done for the original WAF plan.

After phase 1 syncs:
- `logging` is Synced/Healthy and stays so (no recurring diff), and the PVCs are bound.
- `curl -sI https://home.daphnai.com/grafana/` redirects to Google. After sign-in, Grafana opens with no second
  login and live updates work.
- `curl "https://plex.home.daphnai.com/?id=1'+OR+'1'%3D'1"` shows rule 942100 on the dashboard within a minute.
- A request with `?X-Plex-Token=test123` is stored redacted.
- From a temporary pod in `default`, Loki and Grafana are unreachable, even with a forged `X-Kriemhild-Email`.
- Restart Alloy: no gap and no doubled lines.

After phase 2 syncs:
- The policy is Accepted, `waf_config_load_failed` is 0 and all apps still load.
- The same probe's access log record lists 942100 in `waf_matched_rules`, and all previous fields are present.
- A Grafana search for `' OR '1'='1` creates no WAF match; the same string on Plex under `/grafana/` still does.

Rollback: revert phase 2 first. Phase 1 is independent of the gateway; the kept PVCs are deleted by hand.

## Later
- Real client IPs for internet traffic (see Limitation). Worth doing before blocking or alerting by address.
- Alerts, once false positives are excluded and `SecRuleEngine On` is set.
- More namespaces: one Role and RoleBinding each, plus the Alloy discovery list.
- Prometheus, if WAF latency or long-term trends matter; the proxy already exposes `waf_tx_*` metrics.
