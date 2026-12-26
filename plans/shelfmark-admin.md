# Plan: Give Shelfmark an admin user

## Problem
`GET /shelfmark/api/onboarding` returns `403 Admin access required`: every Shelfmark user has
role `user`. `plans/shelfmark.md` assumed the first account becomes admin; with OIDC
auto-provisioning it did not.

## Change
Google sends no groups claim, so match the `email` claim against one admin address. The address
is kept out of git, in GSM secret `kriemhild-shelfmark-admin-email`.

- `apps/shelfmark/base/externalsecret.yaml`: add key `admin-email` to Secret `shelfmark-oidc`.
- `apps/shelfmark/base/deployment.yaml`: `OIDC_USE_ADMIN_GROUP=true`, `OIDC_GROUP_CLAIM=email`,
  `OIDC_ADMIN_GROUP` from that key.

The role is set on every sign-in: the matching account is admin, all others are `user`
(including any promoted in the UI).

## Steps
1. Before pushing, create the secret, with no trailing newline:
   ```sh
   printf '%s' 'ADMIN_EMAIL' | gcloud secrets create kriemhild-shelfmark-admin-email \
     --project=daphnai --data-file=-
   ```
2. Commit and push.
3. Sign out of Shelfmark and sign in with that account.

To change the admin later, add a secret version, wait for ESO (up to 1h), then run
`kubectl -n shelfmark rollout restart deploy/shelfmark`.

## Verification
The log shows `OIDC login successful: ... (admin=True)` and `/shelfmark/api/onboarding`
returns 200.
