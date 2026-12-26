# Plan: Add Prowlarr at https://home.daphnai.com/prowlarr/, alongside Jackett

## Context
Prowlarr is a second indexer manager. Unlike Jackett, it can push its indexers into Radarr, and
Shelfmark has a native Prowlarr source. Jackett and its existing connections stay unchanged.

## Approach
Copy the Radarr app (`apps/radarr/`), which is the same Servarr stack. The ApplicationSet picks up
`apps/prowlarr/overlays/home/config.json` automatically.

### New files in `apps/prowlarr/`
- `base/deployment.yaml`: 1 replica, `Recreate`, label `app: prowlarr`.
  - Image `lscr.io/linuxserver/prowlarr:3.2.1.5871-ls174` (latest stable).
  - `PUID`/`PGID` 1000, `TZ=America/St_Johns`.
  - `PROWLARR__SERVER__URLBASE=/prowlarr`, `PROWLARR__AUTH__METHOD=External`,
    `PROWLARR__AUTH__REQUIRED=DisabledForLocalAddresses` (as Radarr does).
  - Port 9696, probes on `/prowlarr/ping`.
  - hostPath `/home/jthetzel/plex/config-prowlarr` at `/config`, `DirectoryOrCreate`. No media mount.
  - Requests 50m / 256Mi, limit 1Gi.
- `base/service.yaml`: port 80 to `http`.
- `base/httproute.yaml`: `PathPrefix /prowlarr`, with Homepage annotations (group `Downloads`).
  No SecurityPolicy, so the gateway Google sign-in applies.
- `base/networkpolicy.yaml`: ingress on 9696 from the Envoy proxy, Radarr, Narratarr and
  Shelfmark (pattern: `apps/jackett/base/networkpolicy.yaml`).
- `base/kustomization.yaml`, `overlays/home/{kustomization.yaml,config.json}` (copy Radarr's and
  rename to `prowlarr`).

### Changed file
- `apps/radarr/base/networkpolicy.yaml`: also allow the `prowlarr` pod on 7878, so Prowlarr can
  sync indexers into Radarr. Radarr's API still requires its API key.

### Repo plan copy
Save this plan as `plans/prowlarr.md` (CLAUDE.md). No git commit.

## After you commit and push (in the web UIs)
Indexers are not imported from Jackett; add them again in Prowlarr.

| Where | Setting | Value |
|---|---|---|
| Shelfmark, Prowlarr source | URL | `http://prowlarr.prowlarr.svc.cluster.local/prowlarr` |
| Shelfmark, Prowlarr source | API key | Prowlarr: Settings, General |
| Prowlarr, Settings, Apps, Radarr | Prowlarr server | `http://prowlarr.prowlarr.svc.cluster.local/prowlarr` |
| Prowlarr, Settings, Apps, Radarr | Radarr server | `http://radarr.radarr.svc.cluster.local/radarr`, plus Radarr's API key |

Radarr will then list both Jackett and Prowlarr indexers. Disable the duplicates in Radarr.

## Verification
1. Before pushing: `kubectl kustomize apps/prowlarr/overlays/home` and the Radarr overlay render.
2. The Argo CD app `prowlarr` is Synced and Healthy, and the pod is Ready.
3. `https://home.daphnai.com/prowlarr/` loads after Google sign-in, with no second login.
4. From the Shelfmark pod, `http://prowlarr.prowlarr.svc.cluster.local/prowlarr/ping` returns 200.
5. Prowlarr's Radarr app "Test" succeeds, and Shelfmark's Prowlarr connection test succeeds.
