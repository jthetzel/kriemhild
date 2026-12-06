# Home Assistant at https://home-assistant.home.daphnai.com (redirect from /home-assistant)

## Context
Home Assistant isn't running anywhere yet: there's no container or compose entry, and no config on the host.
This plan deploys it into kriemhild as a new Argo CD app. Home Assistant can't be served under a sub-path: its
frontend, websocket API and companion apps all assume `/`. So, as with Plex, it gets its own subdomain, and
`home.daphnai.com/home-assistant` redirects there.

Decisions (user):
- **Subdomain `home-assistant.home.daphnai.com`**, with a 301 from `https://home.daphnai.com/home-assistant`. The
  existing wildcard DNS record (ddns-updater), the `*.home.daphnai.com` certificate and the gateway listener
  already cover it.
- **HA's own login only.** A route-level SecurityPolicy opts the route out of gateway Google SSO, like
  `apps/plex/base/securitypolicy.yaml`. The companion apps keep working.
- **`hostNetwork: true`**, like Plex, so mDNS/SSDP discovery, HomeKit, Cast and similar integrations work. HA is
  also reachable on the LAN at `192.168.1.31:8123`. Port 8123 is free on the host. NetworkPolicy doesn't apply.

Per CLAUDE.md, first copy this plan to `plans/home-assistant.md` in the repo. Do not commit.

## Files to add: `apps/home-assistant/` (pattern: `apps/plex/`)
`base/`
- `kustomization.yaml`: deployment, service, httproute, securitypolicy, configmap (via `configMapGenerator`
  from `config/configuration.yaml`).
- `config/configuration.yaml`: the seed config.
  ```yaml
  default_config:
  frontend:
    themes: !include_dir_merge_named themes
  automation: !include automations.yaml
  script: !include scripts.yaml
  scene: !include scenes.yaml
  http:
    use_x_forwarded_for: true
    trusted_proxies:
      - 10.42.0.0/16   # k3s pod network; Envoy proxy pods (e.g. 10.42.0.51)
  homeassistant:
    external_url: https://home-assistant.home.daphnai.com
    internal_url: http://192.168.1.31:8123
  ```
  Without `trusted_proxies`, HA returns 400 to every proxied request that carries X-Forwarded-For.
- `deployment.yaml`
  - `ghcr.io/home-assistant/home-assistant:2026.12.0` (the latest release, pinned), `replicas: 1`,
    `strategy: Recreate` (SQLite recorder DB and host port 8123).
  - `hostNetwork: true`, `dnsPolicy: ClusterFirstWithHostNet`. Env `TZ=America/St_Johns`. The container runs as
    root, which is the upstream default. It isn't privileged: there are no USB radios on the host
    (`/dev/serial/by-id` is empty).
  - An initContainer (busybox) copies the ConfigMap's `configuration.yaml` to `/config` **only if it is absent**,
    and touches empty `automations.yaml`, `scripts.yaml` and `scenes.yaml` and the `themes/` dir. After that,
    HA's UI owns the file, and git holds only the seed. A comment says so.
  - Port `http` 8123. A TCP readiness probe on 8123 (every 10s), and a liveness probe with
    `initialDelaySeconds: 120` (first start installs deps). TCP is used because `/` and `/api/` need
    auth or onboarding.
  - Volumes: hostPath `/home/jthetzel/homeassistant/config` (`DirectoryOrCreate`) → `/config`, the seed
    ConfigMap, and `/etc/localtime` read-only. Optional, not done now: `/run/dbus` for Bluetooth.
  - Resources: requests 100m/512Mi, memory limit 2Gi.
- `service.yaml`: port 80 → `http`. The endpoint is the node IP, as with Plex.
- `httproute.yaml`: two routes in one file.
  1. `home-assistant`: hostname `home-assistant.home.daphnai.com`, `PathPrefix /` → service:80, with
     `timeouts.request: "0s"` so the long-lived `/api/websocket` connection isn't cut off (Envoy Gateway
     upgrades websockets by default). It carries the Homepage annotations: name "Home Assistant", group
     "Home", icon `home-assistant.png`, href set to the subdomain, `pod-selector: app=home-assistant`.
  2. `home-assistant-redirect`: hostname `home.daphnai.com`, `PathPrefix /home-assistant`, with a
     `RequestRedirect` filter (`hostname: home-assistant.home.daphnai.com`, `scheme: https`,
     `path: ReplaceFullPath /`, `statusCode: 301`).
- `securitypolicy.yaml`: `home-assistant-no-sso`, `authorization.defaultAction: Allow`, targeting both
  HTTPRoutes. The redirect is then not gated by Google sign-in either. The header comment matches Plex's.

`overlays/infra/`: `kustomization.yaml` (`resources: [../../base]`), plus `config.json` copied from
`apps/plex/overlays/infra/config.json` with the name, namespace and path set to `home-assistant`.

All Gateway/Envoy resources carry `argocd.argoproj.io/sync-options: SkipDryRunOnMissingResource=true`, as in
the existing apps.

## After deploy (manual, the user)
1. Open https://home-assistant.home.daphnai.com promptly and complete onboarding, which creates the owner account.
   Until then, anyone who reaches the URL can claim the instance. To avoid the window, onboard first on the LAN
   at `http://192.168.1.31:8123`.
2. Optional: install the companion app with server URL `https://home-assistant.home.daphnai.com`.

## Verification
- `kubectl kustomize apps/home-assistant/overlays/infra` renders, and
  `kubectl apply --dry-run=server -k apps/home-assistant/overlays/infra` passes.
- After the push: the Argo CD app `infra-home-assistant` is Synced/Healthy, and the pod is Running.
  `/home/jthetzel/homeassistant/config/configuration.yaml` exists, owned by root.
- `curl -sI https://home.daphnai.com/home-assistant` → 301 to `https://home-assistant.home.daphnai.com/`.
- `curl -sI https://home-assistant.home.daphnai.com/` → 200 from HA (onboarding/login), not a Google 302 and
  not a 400. A 400 means the trusted_proxies setting is wrong.
- In the browser, the UI loads and stays connected, with no "Connection lost" banner (websocket through Envoy).
- `curl -sI http://192.168.1.31:8123/` works from the LAN.
- The Home Assistant tile appears on the Homepage dashboard.
