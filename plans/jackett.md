# Jackett at https://home.daphnai.com/jackett

## Context
Jackett ran in `/home/jthetzel/src/plexinc/pms-docker/docker-compose.yaml` (`ghcr.io/linuxserver/jackett`,
PUID/PGID 1000, port 9117, `/config` → `/home/jthetzel/plex/config-jackett`, `/data` → `/media/jthetzel/media`,
`AUTO_UPDATE=true`). It serves Radarr's two Torznab indexers (1337x, thepiratebay). Its `ServerConfig.json` has
an admin password set and no base path. This moves it into kriemhild with the same model as `apps/qbittorrent`
and `apps/radarr`: Google SSO at the gateway only, a NetworkPolicy, a pinned image, and hostPath data.

## Files (pattern: `apps/radarr/`)
`apps/jackett/base/`: kustomization, deployment, service, httproute, networkpolicy. `overlays/infra/`: the
kustomization plus `config.json`.
- Deployment: `lscr.io/linuxserver/jackett:v0.25.97-ls57`, `Recreate`, PUID/PGID 1000, `TZ=America/St_Johns`,
  `AUTO_UPDATE=false`. tcpSocket probes on 9117. hostPath config and data as in compose.
- An init container (busybox, runs as 1000) sets these in `/config/Jackett/ServerConfig.json` on every start,
  using sed on Jackett's one-key-per-line JSON. It was tested on a copy: the JSON stays valid, and running it
  twice gives the same result.
  - `BasePathOverride: "/jackett"`, so Jackett serves under the prefix itself and the route needs no rewrite.
  - `AdminPassword: null`, so Google SSO is the only UI login. The API still needs the API key.
  - `UpdateDisabled: true`, because the image is pinned.
- HTTPRoute: `PathPrefix /jackett`, with no filters.
- NetworkPolicy: TCP 9117 from the Envoy proxy pods and from `radarr` pods.

## Host steps (user)
1. `cp -a /home/jthetzel/plex/config-jackett ~/config-jackett.bak`
2. `docker stop jackett && docker rm jackett`, and remove the `jackett` service from `pms-docker/docker-compose.yaml`.

## After deploy (Radarr UI)
In Settings → Indexers, change each Torznab URL from `http://home.daphnai.com:9117/api/v2.0/indexers/<id>/results/torznab/`
to `http://jackett.jackett.svc.cluster.local/jackett/api/v2.0/indexers/<id>/results/torznab/`. Keep the API key, then click Test.

## Verification
- `kubectl kustomize apps/jackett/overlays/infra` renders, and `kubectl apply --dry-run=server` passes.
- Argo CD `infra-jackett` is Synced/Healthy. `curl -sI https://home.daphnai.com/jackett/` returns 302 to Google,
  and after sign-in the UI shows both indexers with no Jackett login.
- In Radarr, the indexer Test passes and a manual search returns results.
- `kubectl run tmp --rm -it --image=busybox -n default -- wget -qO- -T3 http://jackett.jackett` times out.
