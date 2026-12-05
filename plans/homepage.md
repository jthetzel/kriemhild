# Homepage at https://home.daphnai.com/

## Context
Today `https://home.daphnai.com/` returns 404, because no route matches `/`. Add Homepage
(https://github.com/gethomepage/homepage) there as the landing page for the cluster's apps.

Decisions:
- **App list:** Homepage finds the apps itself from `gethomepage.dev/*` annotations on each app's existing HTTPRoute
  (`kubernetes.yaml` `gateway: true`). There is no hand-written services list.
- **Live widgets:** only Beszel in this pass. Adding the others later is just an annotation plus a credential.
- **Docker:** Homepage gets no access to the host's Docker socket.
- **Sign-in:** the gateway's Google SSO covers `/` like every other route. Homepage's own auth stays off, and a
  NetworkPolicy lets only Envoy reach it.

Per CLAUDE.md, the first step of implementation is to copy this plan to `plans/homepage.md`. Do not commit.

## New app `apps/homepage/` (pattern: `apps/beszel/`)
`base/`
- `kustomization.yaml`: lists the resources below and has a `configMapGenerator` named `homepage` built from
  `config/*`. The generator hashes the name, so a config change rolls the pod.
- `rbac.yaml`
  - ServiceAccount `homepage`.
  - ClusterRole `homepage`, all rules `get`/`list`:
    - core: `namespaces`, `pods`, `nodes`
    - `networking.k8s.io`: `ingresses`
    - `gateway.networking.k8s.io`: `httproutes`, `gateways`
    - `metrics.k8s.io`: `nodes`, `pods`
  - ClusterRoleBinding to `homepage/homepage`.
- `config/`
  - `kubernetes.yaml`: `mode: cluster`, `gateway: true`, `ingress: false`, `traefik: false`.
  - `settings.yaml`: title `kriemhild`, dark theme, and a `layout` for the groups Media, Downloads and
    Infrastructure.
  - `widgets.yaml`: the `kubernetes` info widget (cluster and nodes, cpu and memory; k3s metrics-server works),
    plus `datetime`.
  - `services.yaml`, `bookmarks.yaml`, `docker.yaml`, `custom.css`, `custom.js`: empty, so Homepage doesn't
    write its own sample files.
- `deployment.yaml`
  - Image `ghcr.io/gethomepage/homepage:v2.9.1`, `replicas: 1`, `serviceAccountName: homepage`.
  - Security context as in the docs example: runAsUser/runAsGroup 1000, `runAsNonRoot`, drop ALL,
    `seccompProfile: RuntimeDefault`.
  - Env:
    - `HOMEPAGE_ALLOWED_HOSTS=home.daphnai.com,$(MY_POD_IP):3000`, with `MY_POD_IP` from the downward API so
      the probes pass the host check.
    - `envFrom` Secret `homepage`, which supplies `HOMEPAGE_VAR_BESZEL_USERNAME` and
      `HOMEPAGE_VAR_BESZEL_PASSWORD`.
  - Port `http` 3000. Probes httpGet `/api/healthcheck`.
  - Mounts: a writable emptyDir at `/app/config` (pod `fsGroup: 1000`), with each ConfigMap key on top via
    `subPath` at `/app/config/<file>`. Homepage copies a default for each config file it knows (e.g.
    `proxmox.yaml`) on start and exits if `/app/config` is read-only.
  - Resources: requests 25m/128Mi, memory limit 512Mi.
- `service.yaml`: ClusterIP port 80 → `http`.
- `httproute.yaml`: `hostnames: [home.daphnai.com]`, one rule `PathPrefix /` → `homepage:80`. Gateway API
  picks the longest path match, so `/radarr`, `/oauth2/` and the other routes still win. The route has no
  homepage annotations, so the dashboard doesn't list itself.
- `networkpolicy.yaml`: TCP 3000 from the Envoy proxy pods only. Use the selector from
  `apps/beszel/base/networkpolicy.yaml`.
- `externalsecret.yaml`: Secret `homepage` from GSM `kriemhild-homepage`, using `dataFrom.extract` like
  `apps/beszel/base/externalsecret.yaml`. The value is JSON with the two `HOMEPAGE_VAR_*` keys.

`overlays/infra/`: `kustomization.yaml` and `config.json`, copied from beszel with the name changed to `homepage`.

## Annotate the existing HTTPRoutes
On each route, add these annotations:
- `gethomepage.dev/enabled: "true"`
- `name`, `group`, `icon`, `description`
- `href`: the public URL. The docs don't say how Homepage derives it from a route, so set it explicitly.
- `pod-selector`: our pods use `app=<name>`, not Homepage's default `app.kubernetes.io/name`.

| Route file | group | href | pod-selector |
|---|---|---|---|
| `apps/plex/base/httproute.yaml` | Media | `https://plex.home.daphnai.com/` | `app=plex` |
| `apps/audiobookshelf/base/httproute.yaml` | Media | `/audiobookshelf/` | `app=audiobookshelf` |
| `apps/radarr/base/httproute.yaml` | Downloads | `/radarr/` | `app=radarr` |
| `apps/qbittorrent/base/httproute.yaml` | Downloads | `/qbittorrent/` | `app=qbittorrent` |
| `apps/jackett/base/httproute.yaml` | Downloads | `/jackett/` | `app=jackett` |
| `apps/beszel/base/httproute.yaml` | Infrastructure | `/beszel/` | `app=beszel` |
| `apps/argocd-sso/base/httproute.yaml` | Infrastructure | `/argocd/` | `app.kubernetes.io/name=argocd-server` |
| `apps/ddns-updater/base/httproute.yaml` | Infrastructure | `/ddns-updater/` | `app=ddns-updater` |

The hrefs are on `https://home.daphnai.com` unless the table gives a full URL. Icons come from the bundled
dashboard-icons names (`plex.png`, `radarr.png`, ...). hello-world and oauth2 are not annotated.

The Beszel route also gets the widget annotations:
- `widget.type: beszel`
- `widget.url: http://beszel.beszel.svc.cluster.local`
- `widget.version: "2"`
- `widget.systemId: mgr1jab8i6w0qqa`: the PocketBase record id of `kriemhild`. The widget filters on id,
  not name.
- `widget.username: "{{HOMEPAGE_VAR_BESZEL_USERNAME}}"`
- `widget.password: "{{HOMEPAGE_VAR_BESZEL_PASSWORD}}"`

If these annotations turn out not to accept username and password, move the Beszel entry to
`config/services.yaml` and drop its annotations.

**Edit `apps/beszel/base/networkpolicy.yaml`:** add a source for pods with `app: homepage` in the `homepage`
namespace, for the widget.

## Bootstrap
1. **Claude:** create a Beszel superuser for the widget, which needs one. Run
   `kubectl -n beszel exec deploy/beszel -- /beszel --dir /beszel_data superuser upsert homepage@home.daphnai.com <random>`,
   and write `{"HOMEPAGE_VAR_BESZEL_USERNAME":...,"HOMEPAGE_VAR_BESZEL_PASSWORD":...}` to a 0600 file in the
   scratchpad.
2. **User:** create the GSM secret from that file:
   `gcloud secrets create kriemhild-homepage --project=daphnai --data-file=<file>`.
3. **User:** commit and push. Argo CD creates `homepage`.
   - Until the secret exists, the pod waits in CreateContainerConfigError.
   - If the secret is created after the push, force-sync the `homepage` ExternalSecret.

## Verification
- `kubectl kustomize` renders `apps/homepage/overlays/infra` and every edited app. A server-side dry run passes.
- Argo CD shows `homepage` and all the edited apps as Synced/Healthy.
- `curl -sI https://home.daphnai.com/` returns 302 to Google. `/radarr/` and `/beszel/` still reach their apps.
- After sign-in, `/` shows the three groups with all eight apps. Each has a link and a running/not-running
  status from its pod-selector. The Kubernetes widget shows node CPU and memory, and the Beszel card shows
  live stats for `kriemhild`.
- `kubectl -n homepage logs deploy/homepage` has no host-validation, RBAC or discovery errors.
- `kubectl run tmp --rm -it --image=busybox -n default -- wget -qO- -T3 http://homepage.homepage` is refused.
