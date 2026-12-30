# Plan: Self-hosted NetBird and the NetBird Kubernetes Operator

## Context
Goal: run `kubectl` against kriemhild from anywhere over NetBird, with NetBird identity instead of a copied
kubeconfig. Decisions made: the management server is self-hosted in this cluster, only the Kubernetes API is
exposed (no app Services), and Tailscale on the node stays untouched as the fallback.

The operator needs a management server first, so this is two Argo CD apps, in order:

| App / namespace | Contents |
|---|---|
| `apps/netbird` | `netbird-server` 0.86.1 (management, signal, relay, STUN, embedded login) and the dashboard, at `https://netbird.home.daphnai.com` |
| `apps/netbird-operator` | Operator chart 0.10.0 and a `ClusterProxy` for the Kubernetes API |

```
laptop --WireGuard, or relay through Envoy--> clusterproxy pod --impersonates NetBird user + groups--> kube-apiserver
```

The server uses plain manifests, not NetBird's official chart: that chart only does the older split deployment,
only supports `Ingress`, and is tested up to 0.85.2.

**Limit to accept:** the tunnel depends on the cluster it leads to. If k3s, Envoy or home internet is down, so is
this access. Tailscale covers the k3s and Envoy cases.

## Findings that shape the design
1. **UDP 3478 is taken** on the node by UniFi (`apps/unifi`). NetBird's STUN uses **3479**.
2. **No hairpin NAT.** Pods resolve `netbird.home.daphnai.com` to the public IP, which the node can't reach
   (tested). The server, operator and proxy pods get `hostAliases` to `192.168.1.31`.
3. **The Coraza WAF would hang NetBird's gRPC.** It holds request headers until body data arrives, but the signal
   client waits for response headers before sending any. Detect-only mode doesn't avoid this. The gRPC routes need
   a route-level policy with the engine off.
4. **The operator's pod webhook covers every pod in the cluster with `failurePolicy: Fail`.** On one node, an
   operator outage would block all pod creation. It only serves sidecar injection, which we don't use, so it is
   limited to opted-in namespaces and set to `Ignore`.
5. **The proxy passes NetBird group names straight through as Kubernetes groups.** With upstream's example RBAC, a
   NetBird group named `system:masters` is cluster-admin. Our RBAC names the allowed groups.
6. **`/api/setup` is unauthenticated until the first user exists.** Create the owner by port-forward *before*
   publishing any route.

## 0. Copy this plan to `plans/netbird.md` (CLAUDE.md). No git commits; you commit at each point marked **Commit**.

## 1. Prerequisites (you)
- Router: forward **UDP 3479** to `192.168.1.31`. 443 is already forwarded; DNS and TLS are covered by the
  existing `*.home.daphnai.com` wildcard.
- `gcloud auth login` (the current session has expired), then create the server secrets without printing them:
  ```bash
  jq -n --arg a "$(openssl rand -base64 32 | tr -d =)" --arg s "$(openssl rand -base64 32)" --arg c "$(openssl rand -hex 16)" \
    '{NB_AUTH_SECRET:$a, NB_STORE_ENCRYPTION_KEY:$s, NB_IDP_SESSION_COOKIE_ENCRYPTION_KEY:$c}' |
    gcloud secrets create kriemhild-netbird-server --project=daphnai --data-file=-
  ```
  **Never regenerate `NB_STORE_ENCRYPTION_KEY`:** the database is unreadable without it.

## 2. `apps/netbird`
Usual layout (`base/`, `overlays/home/{config.json,kustomization.yaml}`; copy from `apps/beszel`).
Also add `netbird` and `netbird-operator` to the namespace list in
`apps/external-secrets/base/clustersecretstore.yaml`.

- **`externalsecret.yaml`**: `dataFrom.extract` of `kriemhild-netbird-server`, as in `apps/homepage`.
- **`config.yaml`** through `configMapGenerator`, with no secrets (they come from the env vars above):
  ```yaml
  server:
    listenAddress: ":8080"
    exposedAddress: "https://netbird.home.daphnai.com:443"
    stunPorts: [3479]
    metricsPort: 9090
    healthcheckAddress: ":9000"
    logLevel: info
    logFile: console
    dataDir: /var/lib/netbird
    auth:
      issuer: "https://netbird.home.daphnai.com/oauth2"
      signKeyRefreshEnabled: true
      dashboardRedirectURIs:
        - "https://netbird.home.daphnai.com/nb-auth"
        - "https://netbird.home.daphnai.com/nb-silent-auth"
      cliRedirectURIs: ["http://localhost:53000/"]
    reverseProxy:
      trustedHTTPProxies: ["10.42.0.0/16"]
    store:
      engine: sqlite
  ```
- **`server-deployment.yaml`**: `netbirdio/netbird-server:0.86.1`, args `--config /etc/netbird/config.yaml`,
  1 replica, `Recreate` (SQLite), UID 1000, all capabilities dropped, `enableServiceLinks: false`, no service
  account token. Data on hostPath `/home/jthetzel/netbird/data`, which you create first, owned by UID 1000.
  Publish STUN with **`hostPort: 3479` UDP**, not a LoadBalancer Service: k3s's service load balancer can rewrite
  the source address, and reporting that address is STUN's whole job.
- **`dashboard-deployment.yaml`**: `netbirdio/dashboard:v2.104.0-rootless` (port 8080, UID 10001, GID 0). Env:
  `NETBIRD_MGMT_API_ENDPOINT` and `NETBIRD_MGMT_GRPC_API_ENDPOINT` = `https://netbird.home.daphnai.com`,
  `AUTH_AUTHORITY` = the issuer, `AUTH_AUDIENCE` and `AUTH_CLIENT_ID` = `netbird-dashboard`,
  `AUTH_CLIENT_SECRET` empty, `USE_AUTH0=false`, `AUTH_SUPPORTED_SCOPES="openid profile email groups"`,
  `AUTH_REDIRECT_URI=/nb-auth`, `AUTH_SILENT_REDIRECT_URI=/nb-silent-auth`, `LETSENCRYPT_DOMAIN=none`.
- **`service.yaml`**: `netbird-dashboard` (80), and `netbird-server` with two ports to the same container port:
  `http` (80) and `grpc` (81, `appProtocol: kubernetes.io/h2c`).
- **`networkpolicy.yaml`**: TCP 8080 on both pods from the Envoy proxy only (selector as in `apps/prowlarr`), and
  UDP 3479 on the server from anywhere.
- **`httproute.yaml`**: host `netbird.home.daphnai.com`, `sectionName: https` so nothing is served over plain HTTP:

  | Route | Paths | Backend |
  |---|---|---|
  | `netbird-dashboard` | `/` (with the Homepage annotations) | dashboard |
  | `netbird-api` | `/api`, `/oauth2` | server `http` |
  | `netbird-ws` | `/relay`, `/ws-proxy/signal`, `/ws-proxy/management` | server `http` |
  | `netbird-grpc` | `/signalexchange.SignalExchange/`, `/management.ManagementService/` | server `grpc` |

  All are `HTTPRoute`s: Gateway API doesn't let a `GRPCRoute` share a hostname with an `HTTPRoute`.
- **`securitypolicy.yaml`**: all four routes opt out of Google sign-in, as in `apps/home-assistant`. NetBird
  clients can't follow that redirect, and NetBird has its own login.
- **`backendtrafficpolicy.yaml`** on `netbird-ws` and `netbird-grpc`: `requestTimeout`, `maxStreamDuration` and
  `streamIdleTimeout` all `0s`. Envoy's default would cut idle streams after 5 minutes.
- **`envoyextensionpolicy.yaml`** on `netbird-grpc`: the same `composer` / `coraza-waf` module as
  `apps/envoy-gateway/base/envoyextensionpolicy-waf.yaml`, with only `SecRuleEngine Off`, and no `mergeType` so it
  replaces the gateway policy.

### Bring-up order
1. **Commit** without `httproute.yaml` and the three Envoy policies listed in `kustomization.yaml`. Wait for
   Healthy.
2. Create the owner privately:
   `kubectl -n netbird port-forward svc/netbird-server 8080:80`, then POST `email`, `name` and `password` to
   `http://localhost:8080/api/setup`. A repeat call must return 412.
3. **Commit** with the routes and policies enabled. Sign in to the dashboard and turn on MFA.

## 3. NetBird account setup (you, in the dashboard)
- Create service user `kriemhild-operator`, role **admin**, with a 365-day token (the maximum). Store it:
  `jq -Rn '{NB_API_KEY: input}' | gcloud secrets create kriemhild-netbird-operator --project=daphnai --data-file=-`
  (paste the token, Enter, Ctrl-D).
- Set a reminder to rotate it. Rotation: add a secret version, wait for the sync, restart the operator, then
  restart the `clusterproxy-kriemhild` Deployment. Both read the token only at startup.

## 4. `apps/netbird-operator`
- **`externalsecret.yaml`**: Secret `netbird-mgmt-api-key` from `kriemhild-netbird-operator`.
- **`kustomization.yaml`**:
  ```yaml
  helmCharts:
    - name: netbird-operator
      repo: oci://ghcr.io/netbirdio/helm-charts
      version: 0.10.0
      releaseName: netbird-operator
      namespace: netbird-operator
      includeCRDs: true
      valuesInline:
        # Not in values.yaml, but the chart's deployment template reads it.
        managementURL: https://netbird.home.daphnai.com
        cluster: {name: kriemhild}
        webhook:
          failurePolicy: Ignore
          namespaceSelectors:
            - {key: netbird.io/inject, operator: In, values: ["true"]}
  ```
  plus a patch adding `hostAliases` (`192.168.1.31` → `netbird.home.daphnai.com`) to the operator Deployment; the
  chart has no value for it. cert-manager is already installed for the webhook certificate. Client and proxy
  images are pinned by digest inside the operator.
- **`groups.yaml`**: two `Group`s, `kubernetes-admin` (people) and `kubernetes-api` (the proxy). Create them only
  here, not in the dashboard, or there will be duplicates.
- **`clusterproxy.yaml`** (sync-wave 1, `SkipDryRunOnMissingResource`, like the groups):
  ```yaml
  apiVersion: netbird.io/v1alpha1
  kind: ClusterProxy
  metadata: {name: kriemhild}
  spec:
    clusterName: kriemhild
    serviceAccountName: clusterproxy-kriemhild
    groups: [{localRef: {name: kubernetes-api}}]
    workloadOverride:
      replicas: 1          # the default is 3, pointless on one node
      podTemplate:
        spec:
          hostAliases: [{ip: 192.168.1.31, hostnames: [netbird.home.daphnai.com]}]
  ```
- **`rbac.yaml`**:
  - ServiceAccount `clusterproxy-kriemhild`, with a ClusterRole allowing `impersonate` on `users`, and on `groups`
    only with `resourceNames: [All, kubernetes-admin]`.
  - ClusterRoleBinding from group `kubernetes-admin` to `cluster-admin`. Use `view` instead for read-only access.
  - The proxy sends *every* group a device belongs to, so a device in any unlisted group gets 403. Add new groups
    to `resourceNames` as needed.

**Commit**, then in the dashboard:
- Add your user to `kubernetes-admin` as an auto-assigned group, so your devices join it.
- Add a policy `kubernetes-admin` → `kubernetes-api`, TCP 443, and **delete the default All → All policy**.

## 5. Verification
1. Before each commit: `kubectl kustomize --enable-helm apps/<app>/overlays/home` renders (needs `helm` on PATH), and
   the webhook shows the namespace selector and `Ignore`.
2. Both apps are Synced and Healthy, and the ExternalSecrets are `SecretSynced`. The server runs as UID 1000
   (tested in Docker with this config); if it fails, check ownership of the data directory first.
3. From outside the LAN: the dashboard loads and login works. `https://home.daphnai.com/argocd/` still asks for
   Google sign-in.
4. Off-LAN laptop with a current client (0.85 or later):
   `netbird up --management-url https://netbird.home.daphnai.com`, then `netbird status -d` shows Management,
   Signal, Relay and STUN connected. Still connected after 10 idle minutes (stream timeouts).
5. `netbird kubernetes list` shows kriemhild; `netbird kubernetes write-kubeconfig kriemhild`, then
   `kubectl get nodes`, `kubectl auth whoami`, `kubectl logs -f` and `kubectl exec` work.
6. Negative test: with the device out of `kubernetes-admin`, kubectl can't connect.
7. Scale the operator to 0 and create a pod in another namespace: it must still start. Argo CD scales it back.
8. On devices running both VPNs: Tailscale and NetBird both use 100.64.0.0/10. Check that both work together; if
   not, change NetBird's network range in the dashboard, or run one at a time.

## Risks and upkeep
- **New public login.** NetBird's dashboard and API sit outside Google sign-in, and a NetBird admin can reach
  cluster-admin by adding themselves to `kubernetes-admin`. Hence MFA, and prompt updates.
- **The proxy pod is highly privileged:** it holds the NetBird admin token and can impersonate cluster-admin.
  Upstream also calls the proxy experimental, so expect breaking changes.
- **The operator can read and write Secrets in every namespace.** The chart's RBAC needs this.
- **Relay is likely.** The proxy pod's STUN request stays inside the LAN, so it may not learn its public address.
  Connections may go through the relay, which is slower but fine for kubectl.
- **Backups:** with the server stopped, copy `/home/jthetzel/netbird/data`. The keys are in GCP Secret Manager.
- **Uninstall order:** delete the `ClusterProxy` and `Group`s while the operator is running, then the operator, then
  the server. Otherwise finalizers block deletion.
