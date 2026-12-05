# Beszel at https://home.daphnai.com/beszel

## Context
Add Beszel (https://github.com/henrygd/beszel), a lightweight server monitor, to kriemhild. It is a new install,
since Beszel is not running in docker-compose today. It has two parts:
- **Hub:** a PocketBase web UI on port 8090 that stores its data in `/beszel_data`.
- **Agent:** collects metrics and sends them to the hub.

Decisions:
- **Sign-in:** the gateway's Google SSO stays in front of `/beszel`. Beszel trusts an email header that the
  gateway adds, so there is no second login.
- **Monitoring:** one in-cluster agent reports on the kriemhild host: CPU, memory, network, the `/` and `/media`
  disks, and the containers still running on host Docker. It connects to the hub over in-cluster WebSocket.

Per CLAUDE.md, the first step of implementation is to copy this plan to `plans/beszel.md` in the repo. Do not commit.

## Files (pattern: `apps/jackett/`, `apps/ddns-updater/`)
`apps/beszel/base/`
- `kustomization.yaml`: lists hub-deployment, service, httproute, networkpolicy, agent-daemonset, externalsecret.
- `hub-deployment.yaml`
  - Image `henrygd/beszel:0.21.2` (latest release).
  - `replicas: 1`, `strategy: Recreate` (SQLite).
  - Port `http` 8090.
  - Env:
    - `APP_URL=https://home.daphnai.com/beszel`
    - `TRUSTED_AUTH_HEADER=X-Kriemhild-Email`
    - `TRUSTED_PROXY_IPS=10.42.0.0/16`, the k3s pod CIDR. `networkpolicy.yaml` narrows this to the Envoy pods.
    - `DISABLE_SSH=true`, so agents connect only over WebSocket.
    - `CHECK_UPDATES=false`, because the image is pinned.
  - Probes: httpGet `/api/health` (PocketBase) on `http`.
  - hostPath `/home/jthetzel/plex/config-beszel` → `/beszel_data`, with `type: DirectoryOrCreate`. This sits
    next to the other app config directories.
  - Resources: requests 25m/64Mi, memory limit 256Mi.
- `service.yaml`: ClusterIP, port 80 → `http`, selector `app: beszel`.
- `httproute.yaml`
  - The hub has no base-path setting, so the route strips the prefix. The rule is `PathPrefix /beszel/` with
    a `URLRewrite` filter `ReplacePrefixMatch: /`.
  - A second rule, `Exact /beszel`, uses `RequestRedirect` to send the bare path to `/beszel/`, so relative assets
    resolve.
  - The header comment says Google sign-in comes from `gateway-oidc`. Keep the
    `SkipDryRunOnMissingResource` annotation.
- `networkpolicy.yaml`: TCP 8090 from two sources:
  - The Envoy proxy pods. Use the selector from `apps/jackett/base/networkpolicy.yaml`.
  - The agent, which runs on the host network: ipBlock `10.42.0.1/32` (cni0) and `192.168.1.31/32` (node IP).

  Only Envoy can set the trusted header, so nothing else reaches the hub unauthenticated.
- `agent-daemonset.yaml`
  - Image `henrygd/beszel-agent:0.21.2`.
  - `hostNetwork: true`, so it sees the host's network stats. `dnsPolicy: ClusterFirstWithHostNet`, so it
    can resolve the Service.
  - Env:
    - `HUB_URL=http://beszel.beszel.svc.cluster.local`. It is in-cluster, so it skips the gateway SSO.
    - `KEY` and `TOKEN` from Secret `beszel-agent`.
    - `DISABLE_SSH=true`, so nothing listens on 45876 on the LAN.
    - `DATA_DIR=/var/lib/beszel-agent`.
  - Mounts:
    - `/var/run/docker.sock` (read-only), for the host Docker containers.
    - `/media/jthetzel/media` → `/extra-filesystems/media` (read-only). This is Beszel's convention for extra
      disks.
    - hostPath `/var/lib/beszel-agent` (`DirectoryOrCreate`). It holds the agent fingerprint, so the system
      keeps its identity across restarts.
  - Resources: requests 10m/32Mi, memory limit 128Mi.
- `externalsecret.yaml`: Secret `beszel-agent` from GSM `kriemhild-beszel-agent`, using `dataFrom.extract`
  like `apps/ddns-updater/base/externalsecret.yaml`. The secret is JSON: `{"KEY": "ssh-ed25519 ...", "TOKEN": "..."}`.

`apps/beszel/overlays/infra/`: `kustomization.yaml` (`resources: [../../base]`) and `config.json`, copied from
jackett with the name changed to `beszel`.

**Edit `apps/envoy-gateway/base/securitypolicy-externalsecret.yaml`:** in the `google` JWT provider, add
```yaml
claimToHeaders:
  - header: X-Kriemhild-Email
    claim: email
```
and a comment noting that Beszel uses it. Envoy sets this header from the validated token and overwrites any
value the client sent. Other routes ignore it.

## Bootstrap (user)
1. Push. Argo CD creates `infra-beszel`. The hub starts. The agent waits in CreateContainerConfigError
   until the GSM secret exists.
2. Create the first admin, bypassing the gateway:
   1. Run `kubectl -n beszel port-forward deploy/beszel 8090`.
   2. Open http://localhost:8090 and create the account with your Google email.
3. In the hub, copy the public key (Add System dialog), then create a universal token (Settings → Tokens).
4. Run `gcloud secrets create kriemhild-beszel-agent --project=daphnai --data-file=-`, entering
   `{"KEY":"...","TOKEN":"..."}`. ESO creates the Secret and the agent starts. The system appears as
   `kriemhild`.

## Verification
- `kubectl kustomize apps/beszel/overlays/infra` and `apps/envoy-gateway/overlays/infra` both render.
  `kubectl apply --dry-run=server` passes.
- Argo CD shows `infra-beszel` and `infra-envoy-gateway` as Synced/Healthy.
- `curl -sI https://home.daphnai.com/beszel/` returns 302 to Google.
- After sign-in, the dashboard loads with no Beszel login, and assets and the realtime WebSocket work under
  `/beszel/`.
- The `kriemhild` system shows CPU, memory and network, the root and `media` disks, and the Docker containers
  (unifi, rustdesk, pinchflat, ...).
- A spoofed header from outside is ignored: `curl -H 'X-Kriemhild-Email: x' https://home.daphnai.com/beszel/`
  still returns 302.
- `kubectl run tmp --rm -it --image=busybox -n default -- wget -qO- -T3 http://beszel.beszel` times out.
- Another SSO route, such as `/jackett`, still works with the extra header in place.
