# Coraza WAF on Envoy Gateway (detect-only, whole Gateway)

## Context
Envoy Gateway can run Coraza with the OWASP Core Rule Set (CRS) through the Built On Envoy
`coraza-waf` dynamic module. The goal is a WAF on every route, including the three with no Google
sign-in (Plex, Home Assistant, Audiobookshelf). It starts in detect-only mode: matches are logged
and nothing is blocked.

Compatibility: Envoy Gateway v1.9.3 (dynamic modules arrived in v1.8), Envoy 1.39.5, k3s 1.36
(image volumes). The live CRDs have `dynamicModules`, `dynamicModule` and `volumes[].image`.
Use `ghcr.io/tetratelabs/built-on-envoy/composer:0.18.0` (release, Envoy >= 1.39). The tag in the
Envoy Gateway docs (0.6.0-dev) is stale.

Tested locally (2026-12-25): composer 0.18.0 loads on `envoy:distroless-v1.39.5` with these
directives. DetectionOnly logs a SQL injection probe (rule 942100) and returns 200; `On` returns
403. Not yet tested in the cluster.

Found in that test: with `On`, an `application/octet-stream` upload is blocked (rule 920420), so
check content types before switching to blocking.

Status (2026-12-25): both phases are deployed. The policy is Accepted, and a SQL injection probe on
Plex is logged (942100) without being blocked. Sign-in, Plex playback, the Home Assistant app and a
large Audiobookshelf upload are still to be checked by hand.

## Changes (all in `apps/envoy-gateway/base/`)

Copy this plan to `plans/envoy-gateway-coraza-waf.md` first (CLAUDE.md). No git commits.
Two phases, deployed separately. If the policy syncs before the module is registered, it is
rejected and Envoy Gateway answers 500 on the routes it targets (every app).

### Phase 1: load the module
1. New `envoyproxy.yaml`: `EnvoyProxy` `envoy-gateway` in `envoy-gateway-system`, with
   - `provider.kubernetes.envoyDeployment.pod.volumes`: image volume with the composer image
     (pin by digest), `pullPolicy: IfNotPresent`
   - `container.volumeMounts`: mounted at `/etc/envoy/dynamic-modules`, read-only
   - `container.env`: `GODEBUG=cgocheck=0`
   - `dynamicModules`: `name: composer`, `source.type: Local`,
     `local.path: /etc/envoy/dynamic-modules/libcomposer.so`, `doNotClose: true`,
     `loadGlobally: false`
2. `gateway.yaml`: add `spec.parametersRef` on the GatewayClass pointing to that EnvoyProxy.
3. `kustomization.yaml`: add `envoyproxy.yaml`.

This replaces the single Envoy proxy pod. It is a rolling update, so the old pod should keep
serving if the new one does not become ready. Long-lived streams (Plex, WebSockets) will drop.

### Phase 2: enable the WAF
4. New `envoyextensionpolicy-waf.yaml` (add to `kustomization.yaml`):

```yaml
apiVersion: gateway.envoyproxy.io/v1alpha1
kind: EnvoyExtensionPolicy
metadata:
  name: coraza-waf
  namespace: envoy-gateway-system
  annotations:
    argocd.argoproj.io/sync-options: SkipDryRunOnMissingResource=true
spec:
  targetRefs:
    - group: gateway.networking.k8s.io
      kind: Gateway
      name: envoy-gateway
  dynamicModule:
    - name: composer
      filterName: coraza-waf
      config:
        log_to_envoy: true
        directives:
          - Include @coraza.conf
          - SecRuleEngine DetectionOnly
          - SecResponseBodyAccess Off
          # The default is Reject at 128 KiB, which would endanger uploads.
          - SecRequestBodyLimitAction ProcessPartial
          - Include @crs-setup.conf
          - Include @owasp_crs/*.conf
```

No filter reordering. The default order puts the WAF after sign-in, so unauthenticated traffic to
protected apps is rejected before the WAF, while the three public routes are inspected directly.
`SecurityPolicy` files are unchanged.

Limits to know: WebSocket traffic is inspected on headers only, only the first 128 KiB of a
request body is inspected, and responses are not inspected. Matched-rule log lines can include
request data such as tokens.

## Verification
Phase 1:
- `kubectl kustomize --enable-helm apps/envoy-gateway/overlays/home` renders.
- After sync, the new proxy pod is 2/2 Ready, and its logs show no module load or cgo errors.
- Apps still load, and the Gateway still has address 192.168.1.31.

Phase 2:
- `kubectl get envoyextensionpolicy -n envoy-gateway-system coraza-waf -o yaml` shows Accepted=True.
- Send `curl "https://plex.home.daphnai.com/?id=1'+OR+'1'%3D'1"`. The status matches a request
  without the query (not 403), and the proxy logs show a CRS SQL injection match. If nothing is
  logged, raise the Envoy log level for the module in the `EnvoyProxy` `logging` settings.
- Check Google sign-in, a Plex playback, the Home Assistant app (WebSocket) and an Audiobookshelf
  upload over 128 KiB.

Rollback: remove the policy first, then the `parametersRef` and `envoyproxy.yaml`.

## Later (not part of this change)
After a week or two of logs, add exclusions for false positives, then set `SecRuleEngine On`.
