# Redirect HTTP (80) to HTTPS (443) at the Envoy gateway

## Context
The `http` listener in `apps/envoy-gateway/base/gateway.yaml` accepts routes from all namespaces, and
most HTTPRoutes have no `sectionName`, so apps are currently served in cleartext on port 80 too.
Goal: every request on port 80 gets a 301 to the same host, path and query on https.

## Changes (all in `apps/envoy-gateway/base/`)

1. **`gateway.yaml`**: on the `http` listener only, set `allowedRoutes.namespaces.from: Same`.
   App routes in other namespaces then attach only to `https`/`https-apex`. No app manifests change.
   This is needed because a route with a specific hostname would otherwise beat the catch-all redirect.
2. **`oauth2-httproute.yaml`**: add `sectionName: https-apex` to its `parentRefs`. It is in the
   gateway's namespace, so it would otherwise still serve `/oauth2/` on port 80.
3. **New `https-redirect.yaml`**, added to `kustomization.yaml` resources:
   - `HTTPRoute` `https-redirect` in `envoy-gateway-system`: parent `envoy-gateway`, `sectionName: http`,
     no hostnames, one rule with a `RequestRedirect` filter (`scheme: https`, `statusCode: 301`),
     no backendRefs.
   - `SecurityPolicy` `https-redirect` targeting that route with `authorization.defaultAction: Allow`,
     the same opt-out pattern as `apps/plex/base/securitypolicy.yaml`. Without it, `gateway-oidc`
     would demand sign-in on port 80 before redirecting.
   - Both get the `argocd.argoproj.io/sync-options: SkipDryRunOnMissingResource=true` annotation.
4. **Comments**: note in `securitypolicy-externalsecret.yaml` that the `http` listener carries only the
   redirect. Its `sectionName: http` target stays, so a missing redirect policy still fails closed.

Per CLAUDE.md, also save this plan as `plans/gateway-https-redirect.md`. I will not commit.

## Effects to know about
- Any client using `http://` that doesn't follow redirects will stop working. A 301 can also turn a
  POST into a GET.
- The Audiobookshelf NodePort (`:30378`) and other direct LAN ports bypass the gateway and are unaffected.

## Verification
- Before commit: `kustomize build --enable-helm apps/envoy-gateway/overlays/home` renders the changes.
- After you commit and Argo CD syncs:
  - `curl -sI http://home.daphnai.com/ddns-updater/?a=1` → `301`, `location: https://home.daphnai.com/ddns-updater/?a=1`
  - Same check for `http://plex.home.daphnai.com/` and `http://home.daphnai.com/oauth2/callback` → `301`
  - `curl -sI https://home.daphnai.com/ddns-updater/` still goes to Google sign-in; Plex over https still works.
  - `kubectl get httproute -A -o yaml`: every route still reports `Accepted: True`.
