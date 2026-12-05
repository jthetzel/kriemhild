# Plan: One shared Envoy OIDC callback for all routes (Gateway-level SecurityPolicy)

## Context
Each protected app has its own route-level SecurityPolicy, so each has its own Envoy OAuth2 callback:
- `https://home.daphnai.com/hello-world/oauth2/callback` (`hello-world/hello-world-oidc`)
- `https://home.daphnai.com/argocd/oauth2/callback` (`argocd/argocd-oidc`)

ESO renders both from templates (`apps/hello-world/base/securitypolicy-externalsecret.yaml`, `apps/argocd-sso/base/securitypolicy-externalsecret.yaml`). Both use the same Google client and the allowlist `kriemhild-oauth-allowed-emails`.

The two routes can't share a callback while their policies are separate. Envoy Gateway suffixes each policy's session cookies with a policy-specific hash, and a callback only works for the policy whose route it matches. Route policies also can't span namespaces.

**Approach:** replace both with one SecurityPolicy that targets the Gateway `envoy-gateway-system/envoy-gateway`, with a single callback at `https://home.daphnai.com/oauth2/callback`.
- One Google client redirect URI covers every app.
- One login covers every path on `home.daphnai.com`.
- One logout at `/oauth2/logout`.
- New routes are protected by default (fail closed).

On approval, copy this plan to `plans/shared-oauth2-callback.md` (CLAUDE.md). The user commits; I don't.

## Design
All new files go in `apps/envoy-gateway/base/`, namespace `envoy-gateway-system`. A Gateway-targeted policy must live in the Gateway's namespace. Add them to that `kustomization.yaml`.

1. **`oidc-client-externalsecret.yaml`**: ExternalSecret writing Secret `gateway-oidc-client` (key `client-secret`) from `kriemhild-oauth-client-secret`. Same pattern as `apps/hello-world/base/externalsecret.yaml`.
2. **`securitypolicy-externalsecret.yaml`**: the existing ESO template pattern (copy `apps/hello-world/base/securitypolicy-externalsecret.yaml`), rendering SecurityPolicy `gateway-oidc` with:
   - `targetRefs: [{group: gateway.networking.k8s.io, kind: Gateway, name: envoy-gateway}]`. No `sectionName`, so all listeners, including plain-HTTP :80, are covered.
   - `redirectURL: https://home.daphnai.com/oauth2/callback`, `logoutPath: /oauth2/logout`.
   - `cookieNames.idToken: kriemhild-id-token`, `disableTokenEncryption: true`, and the JWT `extractFrom.cookies: [kriemhild-id-token]`.
   - `clientSecret: {name: gateway-oidc-client}`. Client ID, JWT provider and allowlist authorization are unchanged.
3. **`oauth2-httproute.yaml`**: HTTPRoute `oauth2` (hostname `home.daphnai.com`, PathPrefix `/oauth2/`), plus an `HTTPRouteFilter` `oauth2-not-found` (`directResponse` 404) as its only action.
   - Envoy's OAuth2 filter only runs on requests that match a route, so the callback path needs a route.
   - The filter answers callback and logout requests before the 404 is ever reached.
4. **Remove the per-route policies.** Delete `apps/hello-world/base/securitypolicy-externalsecret.yaml`, `apps/hello-world/base/externalsecret.yaml` (Secret `hello-world-oidc-client`, now unused), and `apps/argocd-sso/base/securitypolicy-externalsecret.yaml`, and update both kustomizations.
   - Keep `argocd-oidc-google`, which Argo CD's own SSO still uses.
   - Remove the sync-wave comment on `apps/argocd-sso/base/httproute.yaml`; the route no longer depends on an ExternalSecret in its own app.

## Rollout (two pushes, no exposure gap)
Route-level policies override a Gateway-level one. So the shared policy can go live first without touching the apps, and the old policies are removed only after it is verified.

1. **Console (user):** add redirect URI `https://home.daphnai.com/oauth2/callback` to the OAuth client.
2. **Push 1:** items 1 to 3. Verify `gateway-oidc` is `Accepted`, and that `/oauth2/callback` returns the OAuth2 filter's 401 rather than 404, which proves the filter runs there. hello-world and argocd still use their own policies.
3. **Push 2:** item 4. Argo CD prunes the route policies, ESO deletes the SecurityPolicies it owns, and both routes fall back to `gateway-oidc`. They stay protected throughout, because the Gateway policy is already active.
4. **Console (user):** remove the two old redirect URIs. Keep `https://home.daphnai.com/argocd/auth/callback`, which is Argo CD's own SSO.

## Tradeoffs and risks
- **Everything on the Gateway is gated by default.** Every current and future route on this Gateway needs Google sign-in and the same allowlist. To make a route public or give it a different list, give that route its own SecurityPolicy:
  - It fully replaces the Gateway policy.
  - Or set `mergeType` to merge extra rules into it.
  - A route that opts out with its own OIDC needs its own callback again.
- **Subdomains.** Cookies stay host-only on `home.daphnai.com`. Apps on `*.home.daphnai.com` would need `cookieDomain: home.daphnai.com`, which is deferred until one exists.
- **Logout scope.** `/oauth2/logout` ends the Envoy session for all apps. Argo CD keeps its own session until its own logout.
- **Re-login.** The cookie name changes, so users sign in once more after push 2.

## Verification
- `kubectl get securitypolicy -A`: only `envoy-gateway-system/gateway-oidc`, `Accepted=True` (after push 2).
- `curl -sI https://home.daphnai.com/hello-world/` and `.../argocd/` both return `302` to Google with `redirect_uri=https%3A%2F%2Fhome.daphnai.com%2Foauth2%2Fcallback`.
- `curl -s -o /dev/null -w '%{http_code}' https://home.daphnai.com/oauth2/callback` returns `401`, not 404.
- Plain HTTP: `curl -sI http://home.daphnai.com/argocd/` is also redirected to Google, not served.
- Browser: sign in once at `/hello-world/`, then open `/argocd/` with no Google redirect; Argo CD's "Log in via Google" still works. A non-allowlisted account gets 403 on both. `/oauth2/logout` re-prompts on both.
- All Argo CD apps are Synced and Healthy.
