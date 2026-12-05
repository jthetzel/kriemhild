# Radarr at https://home.daphnai.com/radarr

## Context
qBittorrent now runs in kriemhild (`apps/qbittorrent/`). Radarr still runs in
`/home/jthetzel/src/plexinc/pms-docker/docker-compose.yaml`, and this moves it into the cluster.
Readarr and its forks are out of scope for now (the user's call), so the compose readarr is left as it is.

What runs today: `ghcr.io/hotio/radarr` (v5.23.3), PUID/PGID 1000,
`/config` → `/home/jthetzel/plex/config-radarr`, `/data` → `/media/jthetzel/media`. It has 54 movies and root
folder `/data/film/`. Auth is Forms, with no UrlBase. Its indexers are Jackett (still in docker) at
`http://home.daphnai.com:9117`. Its qBittorrent client points at a stale `192.168.1.27:8080` with category `radarr`.

Decisions: same model as qBittorrent. Google SSO at the gateway only, with Radarr's own auth turned off. A
NetworkPolicy lets only the Envoy proxy reach the UI. There is no LAN port. The image is pinned, and data stays
on hostPath.

Per CLAUDE.md, first copy this plan to `plans/radarr.md` in the repo. Do not commit.

## Files to add (pattern: `apps/qbittorrent/`)
`apps/radarr/base/`
- `kustomization.yaml`: lists deployment, service, httproute, networkpolicy.
- `deployment.yaml`
  - `ghcr.io/hotio/radarr:release-<current version>`. Look up the latest hotio release tag in the registry.
    Moving to v6 is fine: Radarr migrates its DB on start, and the config backup is the fallback.
  - `replicas: 1`, `strategy: Recreate` (SQLite). No `runAsNonRoot`, because hotio's s6 drops to PUID.
  - Env: `PUID=1000`, `PGID=1000`, `UMASK=002`, `TZ=America/St_Johns`. Servarr config overrides:
    `RADARR__SERVER__URLBASE=/radarr`, `RADARR__AUTH__METHOD=External`,
    `RADARR__AUTH__REQUIRED=DisabledForLocalAddresses`. Radarr serves under the prefix itself, so there is no rewrite.
  - Port `http` 7878. Probes httpGet `/radarr/ping` (readiness every 10s, liveness after 30s).
  - hostPath (Directory): `/home/jthetzel/plex/config-radarr` → `/config`, `/media/jthetzel/media` → `/data`.
    This is the same `/data` qBittorrent uses, so hardlinks and atomic moves still work.
  - Resources: requests 50m/256Mi, memory limit 1Gi.
- `service.yaml`: ClusterIP port 80 → `http`.
- `httproute.yaml`: one `PathPrefix /radarr` rule with no filters, like `apps/ddns-updater/base/httproute.yaml`,
  with a header comment that Google sign-in comes from `gateway-oidc`.
- `networkpolicy.yaml`: TCP 7878 from the Envoy proxy pods only, with the same selector as
  `apps/qbittorrent/base/networkpolicy.yaml`.

`apps/radarr/overlays/infra/`: `kustomization.yaml` (`resources: [../../base]`), plus `config.json` copied from
qbittorrent with the name changed to `radarr`.

**Edit `apps/qbittorrent/base/networkpolicy.yaml`:** add namespace `radarr` as a second ingress source for TCP 8088
(namespaceSelector on `kubernetes.io/metadata.name`), and update the header comment. Radarr reaches
`qbittorrent.qbittorrent.svc.cluster.local:80`. Its pod IP is inside qBittorrent's auth-bypass subnet, so it needs
no credentials.

## Host steps (manual, run by the user)
1. `docker stop radarr && docker rm radarr`, then remove or comment out the `radarr` service in
   `pms-docker/docker-compose.yaml`.
2. Back up first: `cp -a /home/jthetzel/plex/config-radarr ~/config-radarr.bak`

## Steps in the Radarr UI after it deploys (manual)
- Settings → Download Clients → qBittorrent: host `qbittorrent.qbittorrent.svc.cluster.local`, port `80`.
  Keep category `radarr`. Test it.
- Settings → Indexers: check that the Jackett indexers still pass "Test". If `home.daphnai.com:9117` doesn't
  hairpin from inside the pod, change them to `192.168.1.31:9117`.

## Verification
- `kubectl kustomize apps/radarr/overlays/infra` renders, and `kubectl apply --dry-run=server` passes. Check
  qbittorrent's overlay the same way.
- After the push: Argo CD app `infra-radarr` is Synced/Healthy.
- `curl -sI https://home.daphnai.com/radarr/` returns 302 to Google. After sign-in the UI loads with no Radarr
  login, shows 54 movies, and System → Status shows UrlBase `/radarr`.
- The download client "Test" passes, so the qBittorrent NetworkPolicy lets Radarr through.
- `kubectl run tmp --rm -it --image=busybox -n default -- wget -qO- -T3 http://radarr.radarr` times out.
- Grab one movie end to end: it goes to qBittorrent, and the import lands in `/data/film` as 1000:1000.
