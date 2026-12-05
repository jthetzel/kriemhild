# Plex at https://plex.home.daphnai.com

## Context
Plex ran in `/home/jthetzel/src/plexinc/pms-docker/docker-compose.yaml` (`plexinc/pms-docker`, unpinned,
`network_mode: host`, `/config` → `/home/jthetzel/plex/config`, `/transcode` → `/home/jthetzel/plex/transcode`,
`/data` → `/media/jthetzel/media`). It used software transcoding only. The container is stopped now.

Decisions (user):
- **Subdomain `plex.home.daphnai.com`, not `/plex`.** Plex has no base-path setting. Its web app and API use
  absolute paths (`/web`, `/library`, `/:/…`). The wildcard DNS record (ddns-updater) and the
  `*.home.daphnai.com` certificate and listener already cover the subdomain.
- **Hardware transcoding** on the Intel iGPU (i915, `/dev/dri/renderD128`, Quick Sync). The NVIDIA card
  (`renderD129`) would need the NVIDIA container toolkit and is left out. Needs Plex Pass.

Other choices:
- `hostNetwork: true`, same as compose. LAN discovery (GDM), direct `192.168.1.31:32400` connections and the
  existing UPnP remote-access mapping all keep working. NetworkPolicy doesn't apply to host-network pods.
- Opt out of Google SSO with a route-level SecurityPolicy, like audiobookshelf. Plex clients can't do the Google
  redirect, and plex.tv accounts protect the server.
- `privileged: true`, so the container can open `/dev/dri`. A hostPath mount alone is blocked by the device cgroup.
- `PLEX_CLAIM` is not carried over: the server is already claimed, and claim tokens expire after 4 minutes.

## Files (`apps/plex/`, pattern: `apps/audiobookshelf/`)
- `deployment.yaml`: `plexinc/pms-docker:1.43.6.11212-fa660d0cd`, `Recreate`, hostNetwork with
  `dnsPolicy: ClusterFirstWithHostNet`, `PLEX_UID/PLEX_GID=1000`, `TZ`. hostPath for config, transcode, data
  and `/dev/dri`. Probes on `/identity`. Requests 500m/1Gi, memory limit 4Gi.
- `service.yaml`: port 80 → 32400. The endpoint is the node IP.
- `httproute.yaml`: hostname `plex.home.daphnai.com`, `PathPrefix /`, and `timeouts.request: 0s` so long
  direct-play streams aren't cut off.
- `securitypolicy.yaml`: `plex-no-sso`, `defaultAction: Allow`.
- `overlays/infra/`: the kustomization plus `config.json`.

## Host steps (user)
1. Back up first: `cp -a "/home/jthetzel/plex/config/Library/Application Support/Plex Media Server/Preferences.xml" ~/plex-Preferences.xml.bak`.
   The whole config is 2.2G; back it up too if you want a full rollback.
2. `docker rm plex`, and remove the `plex` service from `pms-docker/docker-compose.yaml`.

## After deploy (Plex web, Settings)
- Network → Custom server access URLs: `https://plex.home.daphnai.com:443`. Remote clients can then also connect
  through the gateway.
- Transcoder → "Use hardware acceleration when available" on, and pick the Intel device as the hardware
  transcoding device.

## Verification
- `kubectl kustomize apps/plex/overlays/infra` renders, and `kubectl apply --dry-run=server` passes.
- Argo CD `infra-plex` is Synced/Healthy.
- `curl -s http://192.168.1.31:32400/identity` and `curl -s https://plex.home.daphnai.com/identity` both return
  the server's identity XML, with no Google redirect.
- https://plex.home.daphnai.com/web loads, sign-in works, the libraries are present, and a film plays.
- A TV or phone app on the LAN finds the server, and remote access shows as available in Settings.
- Hardware transcoding: force a transcode (lower the quality). The Plex dashboard shows "(hw)", and
  `kubectl -n plex exec deploy/plex -- id plex` includes the `render` group (gid 992). If it doesn't, add a
  startup step that adds the plex user to that group.
