# Plan: Move kriemhild secrets to GCP Secret Manager with External Secrets Operator

## Context
The k3s cluster has 18 secrets and no durable store for them. GCP Secret Manager (GSM, project `daphnai`) becomes that store, and External Secrets Operator (ESO) syncs it with the cluster. Secret names follow `kriemhild-{app}-{component}-{purpose}`.

Authentication changed from the original plan. The org policy `constraints/iam.disableServiceAccountKeyCreation` blocks service account keys, so ESO uses Workload Identity Federation and no credential is stored in the cluster.

The exploration step printed the live Porkbun API credentials into a session transcript. Rotate them and store only the new values in GSM.

## Two sync directions
- **GSM to k8s (`ExternalSecret`)** for human-supplied secrets: `porkbun-secret`, `argocd-repo-creds`.
- **k8s to GSM (`PushSecret`)** for controller-generated secrets. The controller keeps owning the k8s secret and ESO backs it up. Otherwise ESO would fight cert-manager, k3s and Argo CD.
- `argocd-notifications-secret` is skipped because it has no keys.

## Secret names
| k8s secret | GSM name | Direction |
|---|---|---|
| porkbun-secret | kriemhild-certmanager-porkbun-api-credentials | GSM to k8s |
| argocd-repo-creds | kriemhild-argocd-repo-creds-git-credentials | GSM to k8s |
| argocd-initial-admin-secret | kriemhild-argocd-admin-initial-password | push |
| argocd-secret | kriemhild-argocd-server-signing-keys | push |
| argocd-redis | kriemhild-argocd-redis-password | push |
| letsencrypt-prod-account-key | kriemhild-certmanager-letsencrypt-prod-account-key | push |
| letsencrypt-staging-account-key | kriemhild-certmanager-letsencrypt-staging-account-key | push |
| cert-manager-webhook-ca | kriemhild-certmanager-webhook-ca-tls | push |
| cert-manager-webhook-porkbun-ca | kriemhild-certmanager-porkbun-ca-tls | push |
| cert-manager-webhook-porkbun-webhook-tls | kriemhild-certmanager-porkbun-webhook-tls | push |
| envoy | kriemhild-envoy-proxy-tls | push |
| envoy-gateway | kriemhild-envoy-gateway-controller-tls | push |
| envoy-gateway-tls | kriemhild-envoy-gateway-wildcard-tls | push |
| envoy-oidc-hmac | kriemhild-envoy-oidc-hmac-key | push |
| envoy-rate-limit | kriemhild-envoy-ratelimit-tls | push |
| k3s-serving | kriemhild-k3s-server-serving-tls | push |
| kriemhild.node-password.k3s | kriemhild-k3s-node-password-secret | push |

## Status
Done:
- Service account `kriemhild-external-secrets` with Secret Manager roles limited to `kriemhild-*`.
- All 17 GSM secrets created, empty.
- `apps/external-secrets/` written, chart 2.14.0 renders, `ClusterSecretStore` uses federation (uncommitted).
- Porkbun `ExternalSecret` written (uncommitted).

Remaining, in order:
1. Enable `sts.googleapis.com`.
2. Create pool `kriemhild` and OIDC provider `kriemhild-k3s` (issuer `https://kubernetes.default.svc.cluster.local`, JWKS uploaded from `/openid/v1/jwks`, allowed audience equal to the `audience` in `clustersecretstore.yaml`, attribute condition limiting `sub` to `system:serviceaccount:external-secrets:external-secrets`).
3. Grant the federated principal `roles/iam.workloadIdentityUser` on the service account.
4. Rotate Porkbun credentials and seed GSM with the new values and `argocd-repo-creds`.
5. Write the `argocd-repo-creds` `ExternalSecret` (new app `apps/argocd-secrets`) and the `PushSecret`s (new app `apps/secret-backups`, `deletionPolicy: None`).
6. Commit and push, then let Argo CD sync.
7. Update the README with bootstrap, restore and rotation steps. Delete `porkbun-secrets.txt` and the Argo CD initial admin secret after verification.

## Risks
- Pushing TLS keys, the Argo CD signing key and the k3s node password to GSM widens who can reach them. Keep IAM tight.
- The provider holds a static copy of the JWKS. If the k3s service account signing key rotates, ESO auth fails until the JWKS is re-uploaded.
- `creationPolicy: Owner` overwrites the existing `porkbun-secret`, so verify the GSM values first.

## Verification
- `kubectl get clustersecretstore gcp-secret-manager` reports `Ready=True`.
- `kubectl get externalsecret -A` reports `SecretSynced`; `kubectl get pushsecret -A` reports `Synced`.
- `gcloud secrets list --project=daphnai --filter=name~kriemhild-` shows a version on every entry.
- Change a test value in GSM and confirm the k8s secret updates.
- Delete `porkbun-secret`, confirm ESO recreates it, and confirm a certificate order succeeds.
- All Argo CD apps report Synced and Healthy.
