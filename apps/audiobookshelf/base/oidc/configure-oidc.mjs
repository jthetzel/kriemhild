// Applies oidc-settings.json (plus the client secret) to Audiobookshelf through
// PATCH /api/auth-settings, then reads the settings back to confirm they took:
// the server skips values it rejects with only a log line.
import { readFileSync } from 'node:fs'

const baseUrl = process.env.ABS_URL
const apiKey = process.env.ABS_API_KEY
const clientSecret = process.env.OIDC_CLIENT_SECRET

if (!apiKey) {
  // First deploy: an API key can only be made once ABS is running. Don't fail the sync.
  console.log('ABS_API_KEY is not set (GSM secret kriemhild-audiobookshelf-api-key missing?); skipping OIDC setup.')
  process.exit(0)
}
if (!clientSecret) {
  console.error('OIDC_CLIENT_SECRET is not set')
  process.exit(1)
}

const desired = JSON.parse(readFileSync(new URL('./oidc-settings.json', import.meta.url), 'utf8'))
const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }
const url = `${baseUrl}/api/auth-settings`

const patch = await fetch(url, {
  method: 'PATCH',
  headers,
  body: JSON.stringify({ ...desired, authOpenIDClientSecret: clientSecret })
})
if (!patch.ok) {
  console.error(`PATCH ${url}: ${patch.status} ${await patch.text()}`)
  process.exit(1)
}
const { updated } = await patch.json()

const get = await fetch(url, { headers })
if (!get.ok) {
  console.error(`GET ${url}: ${get.status} ${await get.text()}`)
  process.exit(1)
}
const actual = await get.json()

const norm = (v) => (Array.isArray(v) ? JSON.stringify([...v].sort()) : JSON.stringify(v ?? null))
const mismatches = Object.keys(desired).filter((k) => norm(desired[k]) !== norm(actual[k]))
if (mismatches.length) {
  for (const k of mismatches) console.error(`${k}: wanted ${norm(desired[k])}, server has ${norm(actual[k])}`)
  process.exit(1)
}
console.log(updated ? 'OIDC settings updated.' : 'OIDC settings already up to date.')
