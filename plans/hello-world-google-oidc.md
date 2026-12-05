# Plan: Protect hello-world with Google sign-in (Envoy Gateway SecurityPolicy)

## Context
`https://home.daphnai.com/hello-world/` is public. It is served by the `hello-world` HTTPRoute on the shared Envoy Gateway (v1.9.3, home k3s node `192.168.1.31`). The goal is IAP-like protection with project `daphnai` as the identity provider. Real GCP IAP needs a Google Cloud load balancer, so it does not fit a home cluster. We use Envoy Gateway's built-in OIDC instead:

- **Authentication:** Google OIDC with an OAuth client created in project `daphnai` (org `daphnai.com`).
- **Authorization:** an explicit email allowlist, enforced by Envoy from the Google ID token's `email` claim. Everything else is denied.
- **Client secret:** stored in GCP Secret Manager and synced by the existing ESO `ClusterSecretStore` `gcp-secret-manager`, which already works for `kriemhild-*` secrets.

On approval, first copy this plan to `plans/hello-world-google-oidc.md`, as CLAUDE.md requires.

## Steps

### 1. Create the Google OAuth client (console, manual)
gcloud cannot create a standard OAuth web client, so the user creates it at console.cloud.google.com → Google Auth Platform, project `daphnai`:
- **Branding:** app name "kriemhild", support email, authorized domain `daphnai.com`.
- **Audience:** External, then publish to "In production". The scopes `openid`, `email` and `profile` need no verification, and External lets non-daphnai.com Gmail addresses on the allowlist sign in. If every allowed user is @daphnai.com, pick Internal instead.
- **Clients:** create a Web application client with this authorized redirect URI:
  `https://home.daphnai.com/hello-world/oauth2/callback`
- Record the client ID, which is not secret and goes in git. The client secret goes only to GSM (step 2).

### 2. Store the client secret in GSM
```
gcloud secrets create kriemhild-hello-world-oauth-client-secret --project=daphnai --replication-policy=automatic
printf '%s' "$CLIENT_SECRET" | gcloud secrets versions add kriemhild-hello-world-oauth-client-secret --project=daphnai --data-file=-
```
The name matches the `kriemhild-*` IAM condition on `kriemhild-external-secrets@daphnai.iam.gserviceaccount.com`, so no IAM change is needed. Confirm with `gcloud secrets get-iam-policy` / the project binding condition.

### 3. New manifests in `apps/hello-world/base/`
**`externalsecret.yaml`**: follows the pattern in `apps/cert-manager-webhook-porkbun/base/externalsecret.yaml`.
- `ExternalSecret` `hello-world-oidc-client` in ns `hello-world`, store `ClusterSecretStore/gcp-secret-manager`.
- `target.name: hello-world-oidc-client`, `creationPolicy: Owner`.
- `data: [{secretKey: client-secret, remoteRef: {key: kriemhild-hello-world-oauth-client-secret}}]`. Envoy Gateway requires the key name `client-secret`.
- Annotation `argocd.argoproj.io/sync-options: SkipDryRunOnMissingResource=true`.

**`securitypolicy.yaml`**: `gateway.envoyproxy.io/v1alpha1` `SecurityPolicy` `hello-world`, with the same SkipDryRun annotation:
```yaml
spec:
  targetRefs:
    - group: gateway.networking.k8s.io
      kind: HTTPRoute
      name: hello-world
  oidc:
    provider:
      issuer: https://accounts.google.com
    clientID: <CLIENT_ID>.apps.googleusercontent.com
    clientSecret:
      name: hello-world-oidc-client
    scopes: [openid, email, profile]
    redirectURL: https://home.daphnai.com/hello-world/oauth2/callback
    logoutPath: /hello-world/logout
    cookieNames:
      idToken: hello-world-id-token   # fixed name so the JWT provider can read it
    disableTokenEncryption: true      # EG encrypts token cookies by default; JWT filter needs plain ID token
  jwt:
    providers:
      - name: google
        issuer: https://accounts.google.com
        audiences: [<CLIENT_ID>.apps.googleusercontent.com]
        remoteJWKS:
          uri: https://www.googleapis.com/oauth2/v3/certs
        extractFrom:
          cookies: [hello-world-id-token]
  authorization:
    defaultAction: Deny
    rules:
      - name: allow-listed-emails
        action: Allow
        principal:
          jwt:
            provider: google
            claims:
              - name: email
                values:
                  - <email1>
                  - <email2>
```
- Add both files to `apps/hello-world/base/kustomization.yaml` `resources`.
- The callback and logout paths sit under `/hello-world`, so the existing PathPrefix rule in `httproute.yaml` already routes them. No HTTPRoute change is needed.
- The cookies stay `HttpOnly; Secure`. Leaving the token unencrypted is acceptable because the JWT filter needs to read it.

### 4. Ship
- `kustomize build apps/hello-world/overlays/infra` renders cleanly. Check with `kubectl apply --dry-run=server -k`.
- Commit on a branch, push, and let the `infra` ApplicationSet sync `hello-world`. Use `argocd app sync hello-world` or `argocd app get` to check.

## Inputs needed from the user at execution
- The OAuth client ID and secret, after the console step.
- The list of allowed email addresses.

## Risks and fallbacks
- **Filter order or cookie read fails.** If the JWT filter cannot read the cookie (for example, because of the encryption default), use `forwardIDToken: {header: x-id-token}` with `extractFrom.headers`, or fall back to an allowlist of the `hd` claim.
- **Token expiry.** Google ID tokens last 1h. The OAuth2 filter re-redirects when its session expires, which is seamless with Google SSO. If you see 401s after an hour, add `refreshToken: true`.
- **Per-app login.** A future protected app needs its own SecurityPolicy and redirect URI, or a shared `cookieDomain: home.daphnai.com`.

## Verification
1. `kubectl get securitypolicy -n hello-world hello-world -o yaml`: status `Accepted=True` on the gateway ancestor.
2. `kubectl get externalsecret -n hello-world`: `SecretSynced`.
3. `curl -sI https://home.daphnai.com/hello-world/` returns `302` to `accounts.google.com`.
4. In a browser, an allowlisted account sees "Hello, World!".
5. A non-allowlisted Google account gets `403 RBAC: access denied`.
6. `/hello-world/logout` clears the session, and the next visit re-prompts.
7. The other routes on the gateway (cert, other apps) are unaffected, and the Argo CD apps are Synced and Healthy.
