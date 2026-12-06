# Rename the Argo CD project `infra` to `home`

## Changes

- `projects/infra.yaml` → `projects/home.yaml`. The AppProject and ApplicationSet are both named `home`, the
  description is `home project`, the git generator path is `apps/**/home/config.json`, and the template's
  `project` is `home`.
- Every `apps/<app>/overlays/infra/` → `apps/<app>/overlays/home/`, and `srcPath` in each `config.json` points
  at the new folder.
- Older files in `plans/` are left as they are: they record what was done at the time.

## Rollout on the live cluster

The `root` app syncs `projects/` with `prune: true`. After the push:

1. Root creates the `home` AppProject (wave -2) and the `home` ApplicationSet (wave -1).
2. Root prunes (PruneLast) the `infra` ApplicationSet and AppProject.
3. The Applications carry an ownerReference to the `infra` ApplicationSet, so Kubernetes garbage-collects them.
   They have no `resources-finalizer`, and the ApplicationSet sets `preserveResourcesOnDeletion: true`, so the
   workloads, PVCs and namespaces stay.
4. The `home` ApplicationSet recreates the Applications with the same names (`userGivenName`), in project `home`.
   They adopt the existing resources, which already carry the same `app.kubernetes.io/instance` tracking label.

While the `home` ApplicationSet briefly generates apps that the `infra` one still owns, it may log ownership
conflicts. Those clear once step 3 finishes.

## Verification

- `kubectl kustomize apps/<app>/overlays/home` renders for every app.
- After the push: `kubectl get appprojects,applicationsets -n argocd` shows `home` and no `infra`. Every app is
  Synced/Healthy with `spec.project: home`, and pods were not restarted.
