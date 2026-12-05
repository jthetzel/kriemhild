# qBittorrent at https://home.daphnai.com/qbittorrent

## Context
qBittorrent ran from `/home/jthetzel/src/plexinc/pms-docker/docker-compose.yaml` as `qbittorrent_test`
(`linuxserver/qbittorrent`, PUID 1003/PGID 1004, WebUI on 8088, peers on 6881 TCP/UDP,
`/config` → `/home/jthetzel/plex/config-qbittorrent`, `/data` → `/media/jthetzel/media`).
That container is stopped now. We are moving it into kriemhild (single-node k3s, Argo CD autopilot,
Envoy Gateway). The existing config has 26 torrents in `BT_backup`, a `radarr` category, and
`DefaultSavePath=/data/downloads` (temp: `/data/downloads/incomplete`).

Decisions (from the user):
- **Auth:** Google SSO only. Keep the gateway-wide `gateway-oidc` policy, so there is no route-level
  SecurityPolicy. qBittorrent skips its own login for requests from the pod network
  (`10.42.0.0/24`). A NetworkPolicy lets only the Envoy proxy reach the WebUI, so "anything in the
  cluster" means "only the gateway".
- **Exposure:** gateway only, with no LAN hostPort for the WebUI. Radarr and Readarr in docker can't
  use it until they move into the cluster. Radarr's client already points at a stale
  `192.168.1.27:8080`.
- **UID/GID:** switch to 1000:1000, with a one-time chown on the host.

Per CLAUDE.md, first copy this plan to `plans/qbittorrent.md` in the repo. Do not commit.

## Files to add (pattern: `apps/audiobookshelf/`, `apps/ddns-updater/`)
`apps/qbittorrent/base/`
- `kustomization.yaml`: lists deployment, service, httproute, networkpolicy.
- `deployment.yaml`
  - Image `lscr.io/linuxserver/qbittorrent:<pinned tag>`. Look up the current release; do not
    use `latest`. Keep linuxserver so the existing `/config/qBittorrent/` layout carries over unchanged.
  - `replicas: 1`, `strategy: Recreate` (one session over the same hostPath state).
  - Env: `PUID=1000`, `PGID=1000`, `UMASK=002`, `TZ=America/St_Johns`, `WEBUI_PORT=8088`.
  - linuxserver's s6 init starts as root and drops to PUID, so there is **no** `runAsNonRoot`.
    Set `allowPrivilegeEscalation: false` only if the image still starts with it; check this on the first run.
  - Ports: `http` 8088. Peers on 6881 TCP and UDP as `hostPort` 6881, the same as compose. The
    router doesn't forward the port today, so this is only parity.
  - **initContainer `qbt-settings`** (busybox, runs as 1000) applies the auth-bypass keys from git to
    `/config/qBittorrent/qBittorrent.conf` on every start. It deletes any existing lines for these
    keys and inserts them after `[Preferences]`:
    - `WebUI\AuthSubnetWhitelistEnabled=true`
    - `WebUI\AuthSubnetWhitelist=10.42.0.0/24`
    - `WebUI\ReverseProxySupportEnabled=false`. Keep this off: with it on, qBit checks the
      X-Forwarded-For client IP against the whitelist instead of the Envoy pod IP, and the bypass breaks.
    `WebUI\ServerDomains=*` is already set. CSRF protection stays on: Envoy keeps the original
    `Host`, so qBit's Origin/Referer check passes.
  - Probes: httpGet `/` on `http`. Readiness every 10s. Liveness with `initialDelaySeconds: 30`.
  - Resources: requests 50m/256Mi, memory limit 2Gi.
  - hostPath volumes (type `Directory`):
    - `/home/jthetzel/plex/config-qbittorrent` → `/config`
    - `/media/jthetzel/media` → `/data`. Same mount as compose, so the saved paths in `BT_backup`
      still resolve.
- `service.yaml`: ClusterIP port 80 → targetPort `http` (8088).
- `httproute.yaml`: copy `apps/ddns-updater/base/httproute.yaml`, with hostname `home.daphnai.com`
  and the same parentRef and `SkipDryRunOnMissingResource` annotation. qBittorrent has no base-path
  setting, but its WebUI uses relative URLs, so it works under a prefix that ends in a slash. Two rules:
  1. `PathPrefix /qbittorrent/`: a `URLRewrite` filter with `ReplacePrefixMatch: /`, backend
     `qbittorrent:80`.
  2. `Exact /qbittorrent`: a `RequestRedirect` filter with `ReplaceFullPath: /qbittorrent/` and
     status 301. Without the trailing slash, the relative assets would resolve to the site root.
  Add a header comment that Google sign-in comes from `gateway-oidc`
  (`apps/envoy-gateway/base/securitypolicy-externalsecret.yaml`).
- `networkpolicy.yaml`: podSelector `app: qbittorrent`, policyTypes `[Ingress]`. It allows:
  - TCP 8088 only from namespace `envoy-gateway-system`, from pods labeled
    `gateway.envoyproxy.io/owning-gateway-name: envoy-gateway`.
  - TCP and UDP 6881 from anywhere (peers).
  k3s enforces NetworkPolicy through its built-in kube-router. Kubelet probes come from the node and
  are allowed by default. Check this once it is running.

`apps/qbittorrent/overlays/infra/`
- `kustomization.yaml`: `resources: [../../base]`
- `config.json`: copy audiobookshelf's, with appName/userGivenName/destNamespace `qbittorrent`
  and srcPath `apps/qbittorrent/overlays/infra`.

## Host steps (manual, need sudo, run by the user)
1. Keep the compose container from coming back: `docker rm qbittorrent_test`, and remove or comment
   out the `qbittorrent` service in `pms-docker/docker-compose.yaml`.
2. `sudo chown -R 1000:1000 /home/jthetzel/plex/config-qbittorrent /media/jthetzel/media/downloads`
3. Optional backup first: `cp -a /home/jthetzel/plex/config-qbittorrent ~/config-qbittorrent.bak`.

## Verification
- `kustomize build apps/qbittorrent/overlays/infra` renders cleanly.
- After the user commits and pushes: Argo CD app `infra-qbittorrent` is Synced/Healthy, and
  `kubectl -n qbittorrent get pods,httproute,networkpolicy` shows the route Accepted.
- `kubectl -n qbittorrent exec deploy/qbittorrent -- grep AuthSubnet /config/qBittorrent/qBittorrent.conf`
  shows the keys from git.
- `curl -sI https://home.daphnai.com/qbittorrent/` returns 302 to Google, so SSO is in front.
- `curl -sI https://home.daphnai.com/qbittorrent` returns 301 to `/qbittorrent/`. The order of the
  Google redirect and this redirect doesn't matter.
- In a browser, after Google sign-in the WebUI loads with no qBit login prompt, and all 26 torrents
  are present, resumed and seeding or downloading to `/data/downloads`. The `radarr` category exists.
- NetworkPolicy check: `kubectl run tmp --rm -it --image=busybox -n default -- wget -qO- -T3 http://qbittorrent.qbittorrent`
  times out.
- New files on `/media/jthetzel/media/downloads` are owned by 1000:1000.
