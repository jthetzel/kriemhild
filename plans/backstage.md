# Backstage at https://home.daphnai.com/backstage with a catalog of all HTTPRoutes

## Context
You want a Backstage instance on kriemhild whose catalog lists every HTTPRoute in the cluster (15 today). The list
should follow the cluster, not a hand-written file.

Decisions:
- **Own Backstage app**, built by Google Cloud Build (`cloudbuild.yaml`, project `daphnai`) into Artifact Registry.
- **Backstage Google login**, on top of the gateway's Google SSO.
- **Catalog:** a small backend module reads HTTPRoutes from the Kubernetes API.

Per CLAUDE.md, the first implementation step is to copy this plan to `plans/backstage.md`. No git commits.

## 1. App source: `backstage/` (repo root, outside `apps/`)
- Scaffold with `@backstage/create-app` in a `node:24` container (the host has Node 22).
- Trim to what's needed: app, catalog, auth with the Google provider, user settings. Remove scaffolder, techdocs,
  search, kubernetes, proxy and the example entities.
- Frontend: a Google `SignInPage` (`auto`) registered with `SignInPageBlueprint`.
- `plugins/catalog-backend-module-httproutes/`, an `EntityProvider` that does a full replace every minute:
  - Lists `gateway.networking.k8s.io/v1` HTTPRoutes cluster-wide with `@kubernetes/client-node` (in-cluster auth).
  - **Component** per route, `spec.type: httproute`, owner `group:default/home`:
    - name: `<name>`, or `<namespace>.<name>` when they differ (within Backstage's 63-character limit)
    - title and description: from the `gethomepage.dev/*` annotations when present, plus paths → backends
    - links: `https://<hostname><path>` (no link for `/oauth2/`)
    - tags: the Kubernetes namespace
  - **User** per allowed email (env `ALLOWED_EMAILS`) and the **Group** `home`, so Google sign-in can match a user
    without any email in git.
  - The route-to-entity mapping is a pure function with unit tests.
- `app-config.production.yaml`:
  - `app.baseUrl` and `backend.baseUrl`: `https://home.daphnai.com/backstage`
  - database: `better-sqlite3`, `:memory:` (everything is rebuilt from the cluster, so no volume)
  - `auth.environment: production`, Google provider, resolver `emailMatchingUserEntityProfileEmail`
  - `catalog.rules`: Component, User, Group
- `Dockerfile` (the multi-stage build from the Backstage docs) and `.dockerignore`.
- `cloudbuild.yaml`:
  - builds and pushes `northamerica-northeast1-docker.pkg.dev/daphnai/kriemhild/backstage:${_TAG}`
  - `_TAG` defaults to `$SHORT_SHA`
  - runs as its own service account, with `logging: CLOUD_LOGGING_ONLY`

## 2. Manifests: `apps/backstage/` (pattern: `apps/homepage/`)
`base/`
- `deployment.yaml`: port 7007, probes on `/.backstage/health/v1/{readiness,liveness}`, non-root, drop ALL,
  `enableServiceLinks: false`, `imagePullSecrets`, requests 50m/384Mi, memory limit 1Gi.
- `service.yaml`: port 80 → `http`.
- `rbac.yaml`: ServiceAccount `backstage`, ClusterRole with `get`/`list` on `httproutes` only, and its binding.
  Also a ServiceAccount `ar-puller` for image pulls.
- `httproute.yaml`: 301 from `/backstage` to `/backstage/`, then `PathPrefix /backstage/` with the prefix stripped
  (as in `apps/beszel/base/httproute.yaml`). Homepage annotations, group Infrastructure.
- `networkpolicy.yaml`: TCP 7007 from the Envoy proxy pods only.
- `externalsecret.yaml`: Google client secret (`kriemhild-oauth-client-secret`) and `ALLOWED_EMAILS`
  (`kriemhild-oauth-allowed-emails`). The client ID is the shared one already in git.
- `registry-pull.yaml`: ESO `GCRAccessToken` generator (workload identity federation, so no key) and an
  ExternalSecret that renders a `dockerconfigjson` Secret, refreshed every 30m.

`overlays/home/`: `config.json`, and `kustomization.yaml` with the image tag under `images:`.

No route-level SecurityPolicy, so the gateway SSO still applies. Envoy Gateway 1.9.3 passes Backstage's own
`Authorization` header through.

## 3. GCP setup (project `daphnai`)
Your gcloud session has expired, so first run `! gcloud auth login`. Then I run these, after checking what already
exists:
1. Enable `cloudbuild`, `artifactregistry`, `iamcredentials`.
2. Create the Docker repo `kriemhild` in `northamerica-northeast1`.
3. Service account `kriemhild-cloudbuild`: `artifactregistry.writer` on the repo, `logging.logWriter`, and read
   access to the build source bucket.
4. Service account `kriemhild-ar-reader`: `artifactregistry.reader` on the repo only.
5. Widen the `kriemhild-k3s` provider's attribute condition to also accept
   `system:serviceaccount:backstage:ar-puller`, keeping the existing subject. Then grant that principal
   `workloadIdentityUser` on `kriemhild-ar-reader`.
6. First build: `gcloud builds submit backstage --config backstage/cloudbuild.yaml --substitutions=_TAG=<timestamp>`.
   This uploads `backstage/` to Cloud Build.

## 4. Your steps
1. In the Google console, add the redirect URI `https://home.daphnai.com/backstage/api/auth/google/handler/frame`
   to the shared OAuth client.
2. Commit and push, after the first image exists. Argo CD creates the app.
3. For builds on push: connect the GitHub repo to Cloud Build in the console. I'll then give you the
   `gcloud builds triggers create github` command (branch `main`, files `backstage/**`).

Deploying a new image means bumping the tag in `apps/backstage/overlays/home/kustomization.yaml`. Nothing
auto-deploys.

## Verification
- In `backstage/`: `yarn tsc`, `yarn test` and `yarn build:backend` pass.
- **Subpath check before pushing:** run the built image locally behind a prefix-stripping proxy and confirm that
  `/backstage/` loads its assets and `/api` calls. This is the least certain part, because the Backstage docs don't
  cover subpaths.
- `kubectl kustomize --enable-helm apps/backstage/overlays/home` renders, and a server-side dry run passes.
- After the push:
  - Argo CD shows `backstage` Synced/Healthy, and the image pulls.
  - `curl -sI https://home.daphnai.com/backstage/` returns 302 to Google.
  - After sign-in, the catalog (filter Component, type `httproute`) matches `kubectl get httproute -A`.
  - Logs show no RBAC or provider errors.
  - A pod in `default` can't reach `backstage.backstage` directly.

## Status
Done: code and manifests written and tested locally; GCP setup (section 3); first build `20261208-1636`, set in the
overlay; keyless image pull checked in a temporary namespace.

Remaining: section 4 (redirect URI, commit and push, optional push trigger), then the post-push checks.
