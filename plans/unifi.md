# UniFi Network Application on kriemhild (fresh install)

## Context
The UniFi controller and MongoDB run from `/home/jthetzel/src/plexinc/pms-docker/docker-compose.yaml`. They move to
the k3s cluster (`kriemhild`, `192.168.1.31`) as a **new, empty install**: no data is copied or backed up (user
decision, replacing the earlier plan to copy it).

## Design (`apps/unifi/`, namespace `unifi`)
- Controller 10.6.111 (`10.6.111-ls161`) with `hostNetwork`, so devices reach it on the node address and L2 discovery works.
- MongoDB 8.0 as `unifi-db`, reachable only from the node. `init-mongo.sh` creates the app user on first start.
- Data in `/home/jthetzel/plex/config-unifi` and `config-unifi-db` (created by the pods).
- Passwords from GCP Secret Manager (`kriemhild-unifi`).
- UI at `https://unifi.home.daphnai.com`, behind Google SSO. LAN and mobile app: `https://192.168.1.31:8443`.
- `apps/external-secrets`: `unifi` added to the store's namespaces.

## Before you start
The access points (`.17`, `.80`) are adopted by the old controller, so the new one can't adopt them until they are
factory reset. A reset AP broadcasts no Wi-Fi until the new controller has configured it.
- Write down the SSIDs and Wi-Fi passwords (and any VLAN settings) you want to keep.
- Keep a wired way into the network.
- Reset either with the AP's reset button, or over SSH (`set-default`) with the credentials from the old
  controller (Settings -> System -> Device SSH Authentication), so read them before stopping it.

## Cutover
1. Create the secret (hex keeps the password safe in the connection URI):
   ```sh
   printf '{"MONGO_ROOT_PASSWORD":"%s","MONGO_PASS":"%s"}' "$(openssl rand -hex 24)" "$(openssl rand -hex 24)" \
     | gcloud secrets create kriemhild-unifi --project=daphnai --data-file=-
   ```
2. Stop and remove the old containers (they hold the ports). Name the services, so pinchflat keeps running:
   ```sh
   cd /home/jthetzel/src/plexinc/pms-docker
   docker compose rm --stop --force unifi-network-application unifi-db
   ```
3. Commit and push; Argo CD syncs `unifi`.
4. Open `https://192.168.1.31:8443` and run the setup wizard. Then set Settings -> System -> Advanced ->
   Inform Host override = `192.168.1.31`, and recreate the Wi-Fi networks.
5. Replace the certificate (the committed one is from the old controller, so the gateway URL returns an error
   until then), then commit and push:
   ```sh
   echo | openssl s_client -connect 192.168.1.31:8443 2>/dev/null | openssl x509 > apps/unifi/base/unifi-ca.crt
   ```
6. Factory reset each AP and adopt it. If it doesn't appear, SSH to it (`ubnt` / `ubnt`) and run
   `set-inform http://192.168.1.31:8080/inform`.
7. Cleanup: remove the two services from the compose file. `/path/to/unifi-network-application` and
   `/path/to/data` can be deleted (`/path/to/data` is Mongo's).

## Verification
- Argo CD app Synced/Healthy, ExternalSecret `SecretSynced`, both pods Ready.
- `curl -s http://192.168.1.31:8080/status` returns `rc: ok`.
- After step 5, `https://unifi.home.daphnai.com` asks for Google sign-in, then UniFi login, and live updates work.
- Both APs show Connected and a Wi-Fi client can connect.
- Restart both pods; settings persist.

## Risks
- If the gateway URL still returns 503 after step 5, Envoy isn't accepting the self-signed certificate: use an Envoy
  Gateway `Backend` with `insecureSkipVerify` (needs `extensionApis.enableBackend` in the gateway chart).
- Host-network pods don't bypass ufw as Docker did. If APs can't connect, check `sudo ufw status`.
