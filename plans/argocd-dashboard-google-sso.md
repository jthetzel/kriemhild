# Plan: Expose Argo CD at https://home.daphnai.com/argocd/ behind Google sign-in

## Context
The Argo CD dashboard is only reachable in-cluster. We expose it on the shared Envoy Gateway and protect it the same way as hello-world (see `plans/hello-world-google-oidc.md`):
- **Envoy gate:** an Envoy Gateway SecurityPolicy does Google OIDC with the shared OAuth client and checks the `kriemhild-oauth-allowed-emails` allowlist. ESO renders the policy so the list stays out of git.
- **Argo CD SSO:** Argo CD's own login uses the same Google client, so there is no second password. Anyone who gets past the Envoy allowlist is an Argo CD admin (`policy.default: role:admin`). The local `admin` account is disabled.

## Changes
1. **`manifests/kustomization.yaml`** (Argo CD install, synced by the `argo-cd` app from `main`):
   - `argocd-cmd-params-cm`: `server.insecure: "true"` (Envoy terminates TLS) and `server.rootpath: /argocd`. The rootpath also sets basehref, and `/healthz` stays at the root.
   - `argocd-cm`: `url`, `admin.enabled: "false"`, and `oidc.config` (Google, client secret `$argocd-oidc-google:client-secret`).
   - `argocd-rbac-cm`: `policy.default: role:admin`, `scopes: '[email]'`.
   - `argocd-server-network-policy`: replace the upstream allow-all ingress with ingress only from namespace `envoy-gateway-system`. k3s enforces NetworkPolicy.
2. **New app `apps/argocd-sso/`** (namespace `argocd`):
   - `externalsecret.yaml`: Secret `argocd-oidc-google` (key `client-secret`, label `app.kubernetes.io/part-of: argocd`) from `kriemhild-oauth-client-secret`. Envoy and Argo CD both use it.
   - `httproute.yaml`: `/argocd` redirects to `/argocd/`, and `/argocd/` goes to `argocd-server:80`.
   - `securitypolicy-externalsecret.yaml`: ESO renders SecurityPolicy `argocd-oidc`, with the same pattern as hello-world.

## Manual steps (user)
- Add these redirect URIs to the OAuth client in the console:
  - `https://home.daphnai.com/argocd/oauth2/callback` (Envoy)
  - `https://home.daphnai.com/argocd/auth/callback` (Argo CD)
- Commit and push, then restart `argocd-server` after the `argo-cd` app syncs. It reads `argocd-cmd-params-cm` only at startup.

## Risks
- **Admin for any Google account in-cluster.** Argo CD lets any Google account log in, and the allowlist is enforced only by Envoy. Mitigation: the NetworkPolicy admits only `envoy-gateway-system`, so other pods can't reach `argocd-server`. Anything running in `envoy-gateway-system` can still reach it.
- **CLI through the URL breaks.** The `argocd` CLI can't pass the Envoy browser login. Use `argocd --core` (kubeconfig) or `kubectl port-forward`.
- **Lockout recovery.** With `admin.enabled: "false"`, recover through kubectl: re-enable admin in `argocd-cm`.

## Verification
- `kubectl get securitypolicy -n argocd argocd-oidc` reports `Accepted=True`. `kubectl get externalsecret -n argocd` reports synced.
- `curl -sI https://home.daphnai.com/argocd/` returns `302` to `accounts.google.com` with redirect_uri `.../argocd/oauth2/callback`.
- Browser: an allowlisted account reaches the dashboard. "Log in via Google" signs you in as admin, and Applications are listed.
- A pod in another namespace can't reach `argocd-server` (`kubectl run -n default --rm -it np-test --image=curlimages/curl -- curl -m 5 http://argocd-server.argocd/argocd/` times out).
- `/healthz` still works, the `argocd-server` pod is Ready, and all Argo CD apps are Synced.
