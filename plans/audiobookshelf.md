# Audiobookshelf at https://home.daphnai.com/audiobookshelf

## Context
Audiobookshelf (ABS) used to run from `/home/jthetzel/src/plexinc/pms-docker/docker-compose.yaml`
(port 13378→80, `/config` → `/home/jthetzel/plex/config`, which is shared with Plex/Radarr,
`/metadata` → `/media/jthetzel/media/metadata`, plus audiobooks/podcasts dirs, `TZ=America/St_Johns`).
We are moving it into the kriemhild GitOps repo (single-node k3s, Argo CD autopilot, Envoy Gateway).

Decisions:
- **Packaging:** plain Kustomize manifests. There is no official ABS Helm chart, and this matches
  hello-world and ddns-updater.
- **Auth:** exempt the route from the gateway-wide Google OIDC policy. ABS's own login protects
  it, so the mobile apps work.
- **Data:** move `absdatabase.sqlite` into its own host dir and reuse the existing metadata dir.

Per CLAUDE.md, first copy this plan to `plans/audiobookshelf.md` in the repo. Do not commit.

## Files to add (pattern: `apps/hello-world/`, `apps/ddns-updater/`)
`apps/audiobookshelf/base/`
- `kustomization.yaml`: lists deployment, service, httproute, securitypolicy.
- `deployment.yaml`
  - Image `ghcr.io/advplyr/audiobookshelf:<pinned 2.x tag>`. Look up the current release; do not use `latest`.
  - `replicas: 1`, `strategy: Recreate` (SQLite on hostPath).
  - Env: `TZ=America/St_Johns`, `PORT=13378` (non-root can't bind 80),
    `ROUTER_BASE_PATH=/audiobookshelf`, `CONFIG_PATH=/config`, `METADATA_PATH=/metadata`.
  - Pod securityContext `runAsUser/runAsGroup/fsGroup: 1000`, `runAsNonRoot`. Container drops ALL
    capabilities and sets `allowPrivilegeEscalation: false`. The root FS stays writable because ABS writes temp files.
  - hostPath volumes (type `Directory`):
    - `/home/jthetzel/plex/config-audiobookshelf` → `/config`
    - `/media/jthetzel/media/metadata` → `/metadata`
    - `/media/jthetzel/media/audiobooks` → `/audiobooks`
    - `/media/jthetzel/media/podcasts` → `/podcasts`
  - Probes: httpGet `/audiobookshelf/healthcheck` on 13378. Check the path once it is running.
  - Resources: requests 50m/256Mi, memory limit 1Gi.
- `service.yaml`: ClusterIP port 80 → targetPort 13378.
- `httproute.yaml`: copy `apps/hello-world/base/httproute.yaml`. Keep the `SkipDryRunOnMissingResource`
  annotation, parentRef `envoy-gateway`/`envoy-gateway-system`, hostname `home.daphnai.com`,
  PathPrefix `/audiobookshelf`, and no URL rewrite (ABS serves the prefix itself).
- `securitypolicy.yaml`: a route-level `gateway.envoyproxy.io/v1alpha1` SecurityPolicy that targets the
  `audiobookshelf` HTTPRoute with `authorization: {defaultAction: Allow}` and no oidc/jwt. A
  route-level policy replaces the gateway's `gateway-oidc` (see the comment in
  `apps/envoy-gateway/base/securitypolicy-externalsecret.yaml`). Add `SkipDryRunOnMissingResource`.

`apps/audiobookshelf/overlays/infra/`
- `kustomization.yaml`: `resources: [../../base]`
- `config.json`: copy hello-world's, with appName/userGivenName/destNamespace `audiobookshelf`
  and srcPath `apps/audiobookshelf/overlays/infra`.

## Host data migration (manual, needs sudo, run by the user)
1. Make sure the old compose ABS container is stopped (`docker ps -a | grep audiobookshelf`).
2. `sudo mkdir -p /home/jthetzel/plex/config-audiobookshelf`
3. `sudo cp -a /home/jthetzel/plex/config/absdatabase.sqlite /home/jthetzel/plex/config/migrations /home/jthetzel/plex/config-audiobookshelf/`
4. `sudo chown -R 1000:1000 /home/jthetzel/plex/config-audiobookshelf /media/jthetzel/media/metadata`
   (`metadata/tmp` and the DB are currently owned by root.)
5. Leave the originals in place as a backup. Library folder paths (`/audiobooks`, `/podcasts`)
   stay the same, so existing libraries still resolve.

## Verification
- `kustomize build apps/audiobookshelf/overlays/infra` renders cleanly.
- After the user commits and pushes: Argo CD app `infra-audiobookshelf` is Synced/Healthy, and
  `kubectl -n audiobookshelf get pods,httproute,securitypolicy` shows the route Accepted and the policy attached.
- `curl -sI https://home.daphnai.com/audiobookshelf/` returns 200 from ABS, not a 302 to Google.
- `curl -sI https://home.daphnai.com/hello-world` still redirects to Google, so the opt-out applies only to ABS.
- In a browser, log in with the existing ABS account. Libraries, progress and covers are present,
  and an audiobook plays. Then connect the mobile app to `https://home.daphnai.com/audiobookshelf`.
