# Shelfmark at https://home.daphnai.com/shelfmark (built-in OIDC)

(On approval, also save this as `plans/shelfmark.md` in the repo, per CLAUDE.md. Do not git commit.)

## Context
Deploy calibrain/shelfmark (book search/download) to the `home` Argo CD project, following the existing Kustomize/Envoy Gateway pattern. The URL in the request, `/shelfmakrk`, is assumed to be a typo for `/shelfmark`. Shelfmark supports a subpath natively (`URL_BASE`) and has built-in OIDC, so no URL rewrite is needed (pattern (a), like radarr and audiobookshelf).

## Decisions
- **Image**: `ghcr.io/calibrain/shelfmark:v1.8.0`. Verify the tag exists, and fall back to `latest` if not. Port 8084, health `/shelfmark/api/health`.
- **Subpath**: `URL_BASE=/shelfmark`. The HTTPRoute is a `PathPrefix /shelfmark` match with no rewrite.
- **Auth**: keep the gateway Google SSO and email allowlist (no route-level SecurityPolicy, so the gateway policy applies by default). On top of that, Shelfmark OIDC with the same Google client: `AUTH_METHOD=oidc`, `OIDC_DISCOVERY_URL=https://accounts.google.com/.well-known/openid-configuration`, `OIDC_CLIENT_ID` = shared client ID, `OIDC_CLIENT_SECRET` from an ExternalSecret (`kriemhild-oauth-client-secret`).
  - `OIDC_SCOPES=openid,email,profile`.
  - `OIDC_USE_ADMIN_GROUP=false`. Google has no groups claim, so roles are managed in Shelfmark. The first account is made admin.
  - `OIDC_AUTO_PROVISION=true`. This is safe because the gateway allowlist already restricts who reaches the app.
  - `HIDE_LOCAL_AUTH=true` and `OIDC_BUTTON_LABEL="Sign in with Google"`.
  - Account linking requires `email_verified`, which Google provides.
- **Proxy headers**: the callback URL is built from the request, so the Envoy `X-Forwarded-Proto` and `X-Forwarded-Host` headers are used as-is. Check this during verification.
- **Timeouts**: searches can take up to 300s (`RELEASE_SEARCH_TIMEOUT`). Set the HTTPRoute rule `timeouts.request` to `330s` and handle websockets (Envoy supports them by default).
- **Storage** (hostPath, as elsewhere): `/home/jthetzel/plex/config-shelfmark` mounted at `/config`, and `/media/jthetzel/media/books` mounted at `/books`. Both are `DirectoryOrCreate`.
- **Run as**: `PUID=1000`, `PGID=1000`, `TZ=America/St_Johns`. Standard image (Direct Download needs Chromium and about 2Gi, so set the memory limit to `2Gi`).

## Files to add (pattern: `apps/home-assistant/`, `apps/audiobookshelf/`)
- `apps/shelfmark/base/deployment.yaml`: 1 replica, `Recreate`, label `app: shelfmark`, pinned image, env above, `secretKeyRef` for the client secret, httpGet probes on `/shelfmark/api/health`, CPU request and memory limit, hostPath volumes.
- `apps/shelfmark/base/service.yaml`: port 80 to `targetPort: http` (8084).
- `apps/shelfmark/base/httproute.yaml`: the `PathPrefix /shelfmark` rule, with `SkipDryRunOnMissingResource=true` and the homepage annotations (group `Media`, name Shelfmark, href `https://home.daphnai.com/shelfmark/`, `pod-selector: app=shelfmark`).
- `apps/shelfmark/base/externalsecret.yaml`: `ClusterSecretStore gcp-secret-manager`, key `kriemhild-oauth-client-secret`. This is the same shape as the audiobookshelf ExternalSecret.
- `apps/shelfmark/base/kustomization.yaml`.
- `apps/shelfmark/overlays/home/{config.json,kustomization.yaml}`: copy the home-assistant `config.json` with appName, namespace and `srcPath` set to shelfmark.
- Optional: a NetworkPolicy allowing ingress only from the Envoy gateway pods (pattern: `apps/radarr/base/networkpolicy.yaml`, port 8084).

## Manual steps (done by the user)
1. Google Cloud console (APIs & Services, Credentials, the shared OAuth client in project `daphnai`): add the authorized redirect URI `https://home.daphnai.com/shelfmark/api/auth/oidc/callback`. This can't be done with `gcloud iam`.
2. On the host: `sudo mkdir -p /home/jthetzel/plex/config-shelfmark /media/jthetzel/media/books && sudo chown 1000:1000` both.
3. Commit and push (the user commits). Argo CD's ApplicationSet picks up `apps/shelfmark/overlays/home/config.json` automatically.

## Verification
- `kubectl -n shelfmark get pods`: the pod is Ready, and `curl -s http://<svc>/shelfmark/api/health` returns 200.
- `kustomize build apps/shelfmark/overlays/home` renders cleanly, and the Argo CD app is Synced and Healthy.
- Browse to `https://home.daphnai.com/shelfmark/`: the gateway Google login appears first, then the Shelfmark login page with only the "Sign in with Google" button. The first login creates an admin user.
- Settings, Security, "Test Connection" for OIDC passes. The callback must go to `/shelfmark/api/auth/oidc/callback` over `https`. If it shows `http` or the wrong host, fix the forwarded headers.
- The Shelfmark tile appears on the homepage under Media.
- Run a search lasting over 60s, and confirm the websocket stays connected and the request doesn't time out.

## Risks and open items
- Several env var names (`URL_BASE`, `AUTH_METHOD`, `OIDC_*`) came from a summary of upstream docs, not verbatim text. Confirm them against `docs/environment-variables.md` or the running container before finalizing. If any don't apply, configure them once in the UI. The settings persist in `/config`.
- If the `v1.8.0` image tag doesn't exist, use `latest`.
