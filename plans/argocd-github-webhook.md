# Plan: GitHub webhook to Argo CD through a Cloud Run forwarder

## Context
Argo CD polls git, so a push to `main` can take about three minutes to sync. A GitHub webhook would make it
immediate, but Envoy Gateway only admits Google sign-in (`gateway-oidc`). A small public Cloud Run v2 service will
verify GitHub's signature and forward the request to Argo CD with a short-lived Google ID token.

```
GitHub --HMAC--> Cloud Run --HMAC + Bearer ID token--> Envoy (JWT: that service account only) --> argocd-server
```

Config Connector (KCC) can declare this, with limits: `CloudFunctionsFunction` is gen1 only, and `RunService`
has no source build. So this is a Cloud Run v2 **service** running a container built by Cloud Build.

## Risk to check first: public access
GitHub can't send Google credentials, so the service needs `allUsers` as invoker. The org policy
`iam.allowedPolicyMemberDomains` may forbid that. I could not read it (the Org Policy API is disabled in `daphnai`).
**Check it in the console (IAM, Organization Policies) before anything else.** If it blocks `allUsers`, stop and
choose between a policy exception for this project and `gcloud run services update --no-invoker-iam-check`
(`RunService` has no field for that).

## 0. Copy this plan to `plans/argocd-github-webhook.md` (CLAUDE.md). No git commits.

## 1. One-time GCP setup (project `daphnai`)
- Enable `run.googleapis.com`.
- Runtime service account `kriemhild-argocd-webhook`, with no project roles.
- Secret `kriemhild-argocd-webhook-github-secret` holding a random value (`openssl rand -hex 32`, not printed),
  with `roles/secretmanager.secretAccessor` for the runtime account on this secret only.
- For `kriemhild-config-connector` (today only `cloudbuild.builds.editor`): `roles/run.admin` on the project
  (needed to set the invoker binding), and `roles/iam.serviceAccountUser` on the runtime account.
  `run.admin` covers every Cloud Run service in the project. For narrower access, use `run.developer` and add the
  `allUsers` binding once by hand instead.

## 2. Forwarder code: new top-level `argocd-webhook/` (like `backstage/`)
`main.py` (Python standard library only), `Dockerfile`, `cloudbuild.yaml`, `test_main.py`.
- Accept only `POST /` with `X-GitHub-Event` of `push` or `ping`; cap the body at 5 MB.
- Check `X-Hub-Signature-256` against `GITHUB_WEBHOOK_SECRET` with `hmac.compare_digest` before doing anything
  else; reply 401 on mismatch, and refuse to start if the secret is empty.
- Get an ID token from the metadata server (`audience=https://home.daphnai.com/argocd/api/webhook`,
  `format=full` so it includes `email`).
- Forward the unchanged body to that URL with `Authorization: Bearer`, `Content-Type` and the `X-GitHub-*` and
  `X-Hub-Signature*` headers. Don't follow redirects; return Argo CD's status, or 502 if unreachable.
  Stay within GitHub's 10-second timeout. Never log the token or the secret.
- `cloudbuild.yaml`: copy `backstage/cloudbuild.yaml` (same registry and `kriemhild-cloudbuild` account), image
  `northamerica-northeast1-docker.pkg.dev/${PROJECT_ID}/kriemhild/argocd-webhook`, default machine type.

## 3. New app `apps/argocd-webhook/` (namespace `argocd`)
`overlays/home/{config.json,kustomization.yaml}` copied from `apps/argocd-sso/overlays/home`. All manifests get
the `SkipDryRunOnMissingResource=true` annotation; GCP ones also `cnrm.cloud.google.com/project-id: daphnai`.

| File in `base/` | Content |
|---|---|
| `externalsecret.yaml` | Store `gcp-secret-manager`. `creationPolicy: Merge` into `argocd-secret`, adding only `webhook.github.secret`. |
| `httproute.yaml` | `argocd-webhook`: parent `envoy-gateway`, `sectionName: https-apex`, host `home.daphnai.com`, **Exact** `/argocd/api/webhook`, method POST, backend `argocd-server:80`. Exact wins over the `/argocd/` prefix. |
| `securitypolicy.yaml` | Targets that route, replacing `gateway-oidc` there. `jwt` provider: issuer `https://accounts.google.com`, the audience above, Google JWKS (as in `apps/envoy-gateway/base/securitypolicy-externalsecret.yaml`). `defaultAction: Deny`, allowing only claim `email` = the runtime account. |
| `cloudbuildtrigger.yaml` | Copy of `apps/backstage/base/cloudbuildtrigger.yaml`, with `includedFiles: argocd-webhook/**`. |
| `runservice.yaml` (push 2) | `RunService`, `northamerica-northeast1`, `INGRESS_TRAFFIC_ALL`, runtime account, max 2 instances, CPU idle, secret env var from Secret Manager, image with an explicit commit tag. |
| `iampolicymember.yaml` (push 2) | `allUsers`, `roles/run.invoker`, on that `RunService`. |

No NetworkPolicy change: `argocd-server` already admits Envoy (`manifests/kustomization.yaml`).
No ApplicationSet webhook: its git generators already poll every 20 seconds.

## 4. Rollout
1. Check the org policy, then do section 1.
2. **Push 1:** code and every manifest except the two marked push 2. Cloud Build creates the trigger only after
   this sync, so run the first build by hand (`gcloud builds submit argocd-webhook ...`).
3. **Push 2:** `runservice.yaml` with that tag, and `iampolicymember.yaml`. Dry-run first to confirm the format of
   the secret `versionRef`.
4. **You, in GitHub** (Settings, Webhooks): URL is the service's `status.uri`, content type `application/json`,
   the secret from GSM, push events only.

Later code changes need a new image tag in `runservice.yaml`, as with Backstage.

## Verification
- `python3 -m unittest` in `argocd-webhook/`: good signature forwarded; bad or missing signature, wrong method,
  wrong event and oversized body rejected.
- `kubectl kustomize apps/argocd-webhook/overlays/home` renders; server-side dry run passes.
- `kubectl -n argocd get securitypolicy,httproute` shows Accepted; `argocd-secret` still has `server.secretkey`
  and now `webhook.github.secret`.
- `curl -X POST https://home.daphnai.com/argocd/api/webhook` without a token returns 401. `/argocd/` still
  redirects to Google.
- An unsigned `curl -X POST` to the Cloud Run URL returns 401.
- GitHub's ping delivery and a real push return 200; `argocd-server` logs show the webhook refresh, and the
  affected app syncs within seconds.

## Rollback
Delete the GitHub webhook, then remove `apps/argocd-webhook/`. The ApplicationSet uses
`preserveResourcesOnDeletion`, so delete the app's resources by removing them from the kustomization first and
letting it prune. Polling keeps working throughout.

## Status and changes from the plan (2026-12-26)
- **Org policy blocks `allUsers`** (only the Workspace customer is allowed). Your choice: disable the invoker check
  on this one service. So there is no `iampolicymember.yaml`, and Config Connector got `roles/run.developer`, not
  `run.admin`. `run.managed.requireInvokerIam` is not enforced.
- **One push instead of two:** the first image (`20261226-1346`) is already built, so `runservice.yaml` ships now.
- Done: GCP setup (section 1); forwarder code, 8 tests passing (also run by Cloud Build); app manifests pass a
  server-side dry run.

Remaining:
1. Commit and push; wait for `argocd-webhook` to sync and `RunService` to be Ready.
2. `gcloud run services update kriemhild-argocd-webhook --region=northamerica-northeast1 --project=daphnai --no-invoker-iam-check`
3. Test that a Config Connector update keeps the check disabled (not yet verified): change something on the
   `RunService`, such as `maxInstanceCount`, and repeat the unsigned `curl`. 401 is good, 403 means it was reset.
4. Add the webhook in GitHub, then run the Verification list.

- **Missed in section 1:** Config Connector also needs `roles/artifactregistry.reader` on the `kriemhild`
  repository to deploy the image. Added after the first sync failed with 403.
- **Deployed and verified (2026-12-26):** unsigned requests get 401 from Cloud Run and from the gateway, `/argocd/`
  still redirects, a signed ping returns 200 through to Argo CD, and `argocd-secret` kept its keys.
- **Limitation found:** with the invoker check disabled, any real Config Connector update to the `RunService` fails
  (`invoker_iam_disabled ... require run.services.setIamPolicy`). v1.163.0 and upstream master have no field for it.
  Remaining: choose how to deploy future changes, then add the GitHub webhook and check a real push.
- **Final access method (your choice):** project-level override of `iam.allowedPolicyMemberDomains` on `daphnai`
  (`allValues: ALLOW`), an `allUsers` `roles/run.invoker` binding on this service (added by hand, so Config
  Connector keeps only `run.developer`), and the invoker check back **on**. A Config Connector update then created
  a new revision and access stayed. This replaces the disabled-check approach and its limitation above.
  Remaining: add the GitHub webhook and check a real push.
