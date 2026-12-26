# Plan: Stop the gateway session expiring after one hour

## Problem
An open Shelfmark tab starts failing about an hour after Google sign-in. Its background
requests get `302` to `accounts.google.com`, which the browser can't follow from a script.

Gateway access log, 2026-12-26 (UTC):
- 11:09:30 `oauth.logged_in` at `/oauth2/callback`
- 11:53:47 last successful request seen
- 12:12:04 onwards `oauth.missing_credentials` on `/shelfmark/api/*`

This matches the one-hour lifetime of Google's ID token. Envoy Gateway refreshes tokens by
default (`refreshToken: true`), but Google only issues a refresh token if asked
(`access_type=offline`). This affects every app behind `gateway-oidc`, not just Shelfmark.

Immediate workaround: reload the page.

## Change
In `apps/envoy-gateway/base/securitypolicy-externalsecret.yaml`, under `oidc:`:

```yaml
provider:
  issuer: https://accounts.google.com
  # Ask Google for a refresh token, so sessions outlive the one-hour ID token.
  authorizationEndpoint: https://accounts.google.com/o/oauth2/v2/auth?access_type=offline&prompt=consent
  tokenEndpoint: https://oauth2.googleapis.com/token
# Requests made by scripts get 401 instead of a redirect they can't follow.
denyRedirect:
  headers:
    - name: Sec-Fetch-Mode
      type: RegularExpression
      value: cors|same-origin|no-cors|websocket
```

`defaultRefreshTokenTTL` defaults to one week; raise it for longer sessions.

## Tradeoffs
- `prompt=consent` shows Google's consent screen at every gateway sign-in. Without it, Google
  returns a refresh token only on the first authorization, which has already happened.
- The policy sets `disableTokenEncryption: true` (the JWT filter needs the plain ID token), so
  the refresh token is also unencrypted in the cookie, and backends receive it. It can only be
  redeemed with the client secret, which Shelfmark and Argo CD also hold.
- `denyRedirect` alone removes the CORS errors but does not extend the session.

## Not yet verified
- Envoy keeps the extra query parameters on the authorization URL.
- Google's refresh response includes a new ID token.
- The JWT filter accepts the refreshed token on the same request.

## Verification
1. `kubectl -n envoy-gateway-system get securitypolicy gateway-oidc` shows `Accepted=True`.
2. Sign out at `/oauth2/logout`, sign in again. The Google URL contains `access_type=offline`,
   and the browser has a `RefreshToken-*` cookie.
3. After more than one hour, `/shelfmark/api/auth/check` still returns 200.
4. `curl -s -o /dev/null -w '%{http_code}' -H 'Sec-Fetch-Mode: cors' https://home.daphnai.com/shelfmark/api/auth/check`
   returns 401; without the header it returns 302.

Rollback: revert the commit, then sign out and in.
