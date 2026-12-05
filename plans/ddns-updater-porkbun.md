# Plan: Dynamic DNS for home.daphnai.com with ddns-updater

## Context
The host's public IP changes from time to time. Today the Porkbun A record for `home.daphnai.com` (`142.68.241.123`) is correct, but nothing updates it. The only Porkbun component in the cluster is `cert-manager-webhook-porkbun`, which writes ACME TXT records and never touches the A record. Porkbun's docs recommend `qdm12/ddns-updater`, so we deploy it as a new Argo CD (autopilot) Kustomize app. It reuses the Porkbun API credentials that are already in GCP Secret Manager.

This plan will also be saved as `plans/ddns-updater-porkbun.md` (per CLAUDE.md).

## Files to add
Use the layout of `apps/hello-world/` and the ExternalSecret pattern in `apps/argocd-sso/base/externalsecret.yaml`.

- `apps/ddns-updater/base/kustomization.yaml`: lists `externalsecret.yaml` and `deployment.yaml`.
- `apps/ddns-updater/base/externalsecret.yaml`
  - Uses `ClusterSecretStore` `gcp-secret-manager` and annotation `SkipDryRunOnMissingResource=true`.
  - `dataFrom.extract` reads the existing GSM key `kriemhild-certmanager-porkbun-api-credentials` (JSON containing `PORKBUN_API_KEY` and `PORKBUN_SECRET_API_KEY`).
  - `target.template.data.config` renders the one-line ddns-updater config:
    `{"settings":[{"provider":"porkbun","domain":"home.daphnai.com","api_key":"{{ .PORKBUN_API_KEY }}","secret_api_key":"{{ .PORKBUN_SECRET_API_KEY }}","ip_version":"ipv4"}]}`
  - The resulting Secret is named `ddns-updater-config`.
- `apps/ddns-updater/base/deployment.yaml`
  - 1 replica, `strategy: Recreate`.
  - Image `ghcr.io/qdm12/ddns-updater:v2.10.0`. Check the newest tag on GHCR before pinning.
  - Environment:
    - `CONFIG` from secretKeyRef `ddns-updater-config/config`.
    - `PERIOD=5m`.
    - `RESOLVER_ADDRESS=1.1.1.1:53`. On this host, local DNS resolves `home.daphnai.com` to 127.0.0.1 (split DNS), so the updater must check the record against public DNS.
    - `LOG_LEVEL=info`.
  - `emptyDir` mounted at `/updater/data`, which holds the `updates.json` history. Losing that history on restart is acceptable.
  - Security context: `runAsUser/runAsGroup/fsGroup: 1000`, `runAsNonRoot`, `readOnlyRootFilesystem`, `allowPrivilegeEscalation: false`, drop ALL capabilities.
  - Resources: requests of 10m CPU and 16Mi memory, limit of 64Mi memory.
  - `ROOT_URL=/ddns-updater` so the web UI is served under that path.
- `apps/ddns-updater/base/service.yaml`: port 80 to container port 8000.
- `apps/ddns-updater/base/httproute.yaml`: PathPrefix `/ddns-updater` on `home.daphnai.com`, attached to the `envoy-gateway` Gateway. The app redirects `/ddns-updater` to `/ddns-updater/` itself. Google sign-in comes from the Gateway-wide `gateway-oidc` SecurityPolicy.
- `apps/ddns-updater/overlays/infra/kustomization.yaml`: `resources: [../../base]`.
- `apps/ddns-updater/overlays/infra/config.json`: copy of `apps/hello-world/overlays/infra/config.json` with `appName`, `userGivenName`, `destNamespace` = `ddns-updater` and `srcPath` = `apps/ddns-updater/overlays/infra`. The infra project's ApplicationSet already sets `CreateNamespace=true` and automated sync (`projects/infra.yaml`).

## Notes
- Porkbun "API Access" is already enabled for daphnai.com, since the cert-manager DNS-01 challenge works.
- Only the A record (IPv4) is managed. The `*.home.daphnai.com` wildcard is also an A record, currently stale at 142.166.95.210, so it is managed as a second settings entry.

## Verification
1. `kubectl kustomize apps/ddns-updater/overlays/infra` renders cleanly.
2. After the user commits and pushes, check that Argo syncs the app: `kubectl -n ddns-updater get externalsecret,secret,pods`. The ExternalSecret should be `SecretSynced` and the pod should be Running.
3. `kubectl -n ddns-updater logs deploy/ddns-updater` should show home.daphnai.com as up to date with 142.68.241.123.
4. Open https://home.daphnai.com/ddns-updater: after Google sign-in, the status table appears.
5. `dig +short home.daphnai.com @1.1.1.1` still returns the current public IP.
