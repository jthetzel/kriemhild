# Define the Backstage Cloud Build trigger with Config Connector (keyless, via Argo CD)

## Context
The Backstage image is built by Cloud Build, but the push trigger is only a one-time `gcloud builds triggers create`
command. You want it declared in git and applied by Argo CD with Config Connector (KCC), and you want no service
account key (org policy `iam.disableServiceAccountKeyCreation` blocks keys).

What I found:
- KCC's documented non-GKE auth is a service account key in a Secret. There is no supported keyless mode.
  PR #7142 (Workload Identity Federation as a third auth mode) is closed, and issue #629 was closed as stale.
- Your WIF idea does work in principle, as the reporter of #629 did it: the KCC controller reads
  `GOOGLE_APPLICATION_CREDENTIALS=/var/secrets/google/key.json`. That file can be an `external_account`
  credential config instead of a key. It holds no secret and points at a projected Kubernetes token file.
- The KCC operator gives no way to add that token volume, and it would revert a hand edit. The documented
  **manual install** (a plain kustomize bundle, no operator) lets us add the volume with a patch.

**Not confirmed:** that the controller really accepts an `external_account` config. The #629 reporter says it has
worked since 2022, but no maintainer confirms it. Implementation step 5 tests this first. If it fails, we stop and
you use the `gcloud` command instead; nothing else in the plan depends on KCC.

Per CLAUDE.md, the first implementation step is to copy this plan to `plans/config-connector-trigger.md`. No git
commits.

## 1. GCP setup (project `daphnai`; I run these with your login)
1. Service account `kriemhild-config-connector`, with:
   - `roles/cloudbuild.builds.editor` on the project (create and update triggers)
   - `roles/iam.serviceAccountUser` on `kriemhild-cloudbuild`, because a trigger that runs as a service account
     needs it
2. Widen the `kriemhild-k3s` provider's attribute condition to also accept
   `system:serviceaccount:cnrm-system:cnrm-controller-manager`, keeping the two existing subjects. The exact
   service account name comes from the rendered bundle.
3. Grant that principal `roles/iam.workloadIdentityUser` on `kriemhild-config-connector`.
4. Generate the credential config with
   `gcloud iam workload-identity-pools create-cred-config` for the provider, with
   `--service-account=kriemhild-config-connector@daphnai.iam.gserviceaccount.com` and
   `--credential-source-file=/var/run/secrets/tokens/gcp/token`. It holds only token-exchange metadata.

## 2. New app `apps/config-connector/` (pattern: `apps/cert-manager/`)
`base/kustomization.yaml`
- Remote base: the cluster-scope secret-volume bundle from the KCC repo, pinned to the latest release
  (`v1.162.0` at time of writing), under `config/installbundle/releases/scopes/cluster/withsecretvolume`.
  I confirm the exact path and the controller's StatefulSet and service account names when rendering.
- Namespace `cnrm-system` comes from the bundle.
- A Secret `gcp-key` with one key, `key.json`, holding the credential config from step 4. It is not sensitive:
  the same pool, provider and project numbers are already in `apps/external-secrets`.
- A patch on the controller StatefulSet adds a projected `serviceAccountToken` volume (audience
  `//iam.googleapis.com/projects/3779889699/locations/global/workloadIdentityPools/kriemhild/providers/kriemhild-k3s`,
  the same as the ESO store, one-hour expiry) mounted at `/var/run/secrets/tokens/gcp`.
- A `ConfigConnector` object: `mode: cluster`, `credentialSecretName: gcp-key` (or whichever name the bundle
  expects; check when rendering).
- Memory request/limit is 512Mi from the bundle; fine on this node.

`overlays/home/{config.json,kustomization.yaml}`: copied from `apps/cert-manager/overlays/home`, with the name
changed to `config-connector` and the namespace to `cnrm-system`. The ApplicationSet already uses
`ServerSideApply=true`, which the large CRDs need.

## 3. The trigger: `apps/backstage/base/cloudbuildtrigger.yaml`
`CloudBuildTrigger` (`cloudbuild.cnrm.cloud.google.com/v1beta1`), added to the Backstage kustomization:
- `metadata.name: kriemhild-backstage`, annotation `cnrm.cloud.google.com/project-id: daphnai`, and
  `argocd.argoproj.io/sync-options: SkipDryRunOnMissingResource=true`
- `spec.location: global`
- `spec.github`: owner `jthetzel`, name `kriemhild`, `push.branch: ^main$`
- `spec.includedFiles: ["backstage/**"]`, `spec.filename: backstage/cloudbuild.yaml`
- `spec.serviceAccountRef.external: projects/daphnai/serviceAccounts/kriemhild-cloudbuild@daphnai.iam.gserviceaccount.com`
- With a trigger, `_TAG` is the commit's short SHA (the default in `backstage/cloudbuild.yaml`).

## 4. Your one manual step
The first-generation `github` trigger needs the repo connected to Cloud Build (console: Cloud Build, Triggers,
Connect repository, region `global`, install the Cloud Build GitHub app). KCC can't do that. I looked at the
second-generation repository route (`CloudBuildV2Repository`); I could not confirm KCC supports it, so I'm not
using it.

## 5. Order of work
1. GCP setup (section 1).
2. Render `apps/config-connector` and review the CRD count and controller manifest. Dry-run it.
3. You connect the repo (section 4), and commit and push `apps/config-connector`.
4. **Auth test:** with a throwaway `CloudBuildTrigger` that points at the same GitHub repo, check the controller
   logs and the resource's `Ready` status. If the controller can't authenticate with the `external_account`
   config, stop here, remove `apps/config-connector`, and use the `gcloud` command.
5. Add `cloudbuildtrigger.yaml` to the Backstage app and push.

## Risks
- **Keyless support is unverified** (see Context). Step 4 above tests it before anything depends on it.
- **Footprint:** the bundle installs several hundred CRDs for every Google Cloud resource type, plus one
  512Mi controller. I could not confirm a way to install only the Cloud Build CRDs. Argo CD sync of the app is
  slow and large.
- **Pinned manifests:** KCC is upgraded by changing the pinned release tag; downgrades aren't supported.
- **Trigger deletion:** deleting the manifest deletes the trigger in Cloud Build. That is intended.

## Verification
- `kubectl kustomize apps/config-connector/overlays/home` renders, and a server-side dry run passes.
- `kubectl -n cnrm-system get pods` shows the controller Ready, and its logs show no auth errors.
- `kubectl -n backstage get cloudbuildtrigger kriemhild-backstage` shows `UpToDate`, and
  `gcloud builds triggers list --project=daphnai` lists `kriemhild-backstage` with the right file filter.
- Push a change under `backstage/` and confirm a build starts, tagged with the commit's short SHA.

## Status and changes from the plan
- **Changed (your choice):** KCC has no plain kustomize bundle, so `apps/config-connector/` installs the pinned
  operator (vendored, v1.162.0) in cluster mode with `credentialSecretName: gsa-key`. The projected token volume
  is added to the operator's StatefulSet by a CronJob (`token-mount.yaml`): Argo CD's server-side diff can't
  handle a partial StatefulSet, and the kubectl image has no shell.
- Done: GCP setup; `apps/config-connector/` deployed and Synced; **keyless auth verified**: Config Connector
  reached the Cloud Build API with the federated identity (a throwaway trigger got "Repository mapping does not
  exist", Google's own response, and was deleted).
- `apps/backstage/base/cloudbuildtrigger.yaml` written.
- Next: you connect the repo in the console (section 4), then commit and push.
