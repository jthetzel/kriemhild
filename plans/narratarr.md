# Narratarr at https://home.daphnai.com/narratarr

## Context
Deploy narratarr/narratarr (audiobook search, download and playback) to the `home` Argo CD project.

Narratarr 0.9.10 has no base-path setting: its UI requests `/static/...` and `/api/...` at the root.
It is served under `/narratarr` by an nginx sidecar that strips the prefix and rewrites URLs in
responses (`apps/narratarr/base/nginx.conf`).

## Decisions
- **Image**: `ghcr.io/narratarr/narratarr:0.9.10`, pinned. Re-check the rewrite rules on every upgrade.
- **Auth**: the gateway Google SSO (default policy), then Narratarr's own accounts. Narratarr listens
  on 127.0.0.1 only, and the NetworkPolicy admits only Envoy.
- **Storage**: `/home/jthetzel/plex/config-narratarr` at `/config`; `/media/jthetzel/media` at `/data`
  (same mount as qBittorrent). Default library `/data/audiobooks`, shared with Audiobookshelf.
- **Integrations**: qBittorrent and Jackett NetworkPolicies now admit Narratarr.

## After the push
1. Get the setup code: `kubectl -n narratarr logs deploy/narratarr -c narratarr`.
2. Open https://home.daphnai.com/narratarr/ and create the admin account.
3. In Settings:
   - qBittorrent: `http://qbittorrent.qbittorrent.svc.cluster.local`
   - Jackett (Torznab): `http://jackett.jackett.svc.cluster.local/jackett/api/v2.0/indexers/all/results/torznab/`
     with Jackett's API key.
   - Audiobookshelf: `http://audiobookshelf.audiobookshelf.svc.cluster.local/audiobookshelf`.
     It sees the library as `/audiobooks`, Narratarr as `/data/audiobooks`.

## Verification
Done locally in Docker with the same images and nginx config:
- Health, `/narratarr` redirect, static assets and fonts load under the prefix.
- Headless Chrome reaches the sign-in screen with every request under `/narratarr/`.
- Account setup works, and the session cookie is scoped to `/narratarr/`.

Still to check after deploy: the signed-in UI, covers, playback, the ebook reader and the integrations.

## Limits
- API clients and phone apps using Narratarr tokens can't pass the gateway's Google sign-in.
