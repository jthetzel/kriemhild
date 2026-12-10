# Shelfmark "openlibrary is not enabled" and arr service setup review

## Context
Searching at https://home.daphnai.com/shelfmark/ returns `openlibrary is not enabled. Enable it in Settings first.`
A review of `apps/` shows this is a runtime setting, not a manifest bug. Nothing in the repo sets a metadata provider, download client or indexer for Shelfmark (`apps/shelfmark/base/deployment.yaml`). All of that lives in the UI and persists in `/config` (hostPath `/home/jthetzel/plex/config-shelfmark`).

Caveat: the Open Library behaviour and the Shelfmark env var names come from memory and are unverified. Upstream docs were not checked (`plans/shelfmark.md` lines 45-46 flag the same gap).

## Scope note
Only shelfmark, radarr, qbittorrent, jackett, narratarr and audiobookshelf exist in this repo.
Sonarr, prowlarr, lidarr, bazarr and readarr do not. Readarr is deliberately deferred and Jackett replaces Prowlarr.

## Step 1: Fix the error (UI, no repo change)
1. Open Shelfmark, then Settings, then Metadata Providers. Enable **Open Library** (no API key needed) and select it as the active provider.
   Do the same for the audiobook provider if you use one.
2. Optionally enable Hardcover (needs an API token) or Google Books (needs an API key).
3. Search again. Open Library results alone are not enough to download anything: the release sources and download client (Steps 2-3) are still needed.
4. If the setting does not stick, check the pod can reach `openlibrary.org`. The repo has no egress policies, so this is unlikely.
5. To make this declarative, look up the env var names in upstream `docs/environment-variables.md` (for example `METADATA_PROVIDER`) before adding any to the manifest.

## Step 2: Network access for Shelfmark (repo changes)
- Add `apps/shelfmark/base/networkpolicy.yaml`, modelled on `apps/radarr/base/networkpolicy.yaml` (Envoy ingress only).
  Register it in `apps/shelfmark/base/kustomization.yaml`.
- Add the `shelfmark` namespace as an allowed ingress source in:
  - `apps/qbittorrent/base/networkpolicy.yaml` (port 8088, lines 15-34)
  - `apps/jackett/base/networkpolicy.yaml` (port 9117, lines 21-33)

## Step 3: Storage so completed torrents can be imported (repo change)
- Shelfmark mounts only `/books` (`/media/jthetzel/media/books`). qBittorrent writes under `/data` (`/media/jthetzel/media`).
- Add a `/data` mount of `/media/jthetzel/media` to `apps/shelfmark/base/deployment.yaml`, as radarr and narratarr have.
- Choose destinations: ebooks to `/data/books`, audiobooks to `/data/audiobooks`.
  Direct Download alone does not need this.

## Step 4: Wire Shelfmark in its UI (manual, then document)
- qBittorrent: `http://qbittorrent.qbittorrent.svc.cluster.local:80`. The pod CIDR bypass is already in the qBittorrent init container.
- Jackett or Torznab: `http://jackett.jackett.svc.cluster.local/jackett/api/v2.0/indexers/all/results/torznab/`, plus the Jackett API key, the same as narratarr uses.
- Record these steps in `plans/shelfmark.md`, which currently only covers OIDC verification.

## Other gaps worth tracking (not required for the error)
- No API keys or download-client wiring for radarr, narratarr or shelfmark are declared in git, so none of it can be rebuilt from the repo.
- The pod CIDR `10.42.0.0/24` is hard-coded in `apps/qbittorrent/base/deployment.yaml` (line 47) and `apps/narratarr/base/deployment.yaml` (line 39).
- `plans/radarr.md` still refers to `overlays/infra`, but the overlay is now `home`.
- Confirm the Google OIDC redirect URI `https://home.daphnai.com/shelfmark/api/auth/oidc/callback` was added in the Google console.
- There is no ebook library consumer (no Calibre or Calibre-Web). Decide whether one is wanted.

## Verification
- After Step 1: a search in Shelfmark returns Open Library results with no error.
- After Steps 2-3: `kubectl -n shelfmark exec deploy/shelfmark -- wget -qO- http://qbittorrent.qbittorrent.svc.cluster.local/` and the same against Jackett succeed.
  Also run `kubectl kustomize apps/shelfmark/overlays/home` to confirm it renders.
- After Step 4: a test download from Shelfmark reaches qBittorrent and is imported into `/data/books`.

## Housekeeping
Per CLAUDE.md, copy this plan to `plans/shelfmark-setup.md` once approved. Do not git commit; the user will.
