# Backstage for kriemhild

Served at https://home.daphnai.com/backstage (manifests in `apps/backstage/`).

The catalog is generated: `plugins/catalog-backend-module-httproutes` lists every HTTPRoute in
the cluster once a minute.

Yarn needs Node 24, so run it in a container:

    docker run --rm -it -u 1000:1000 -e HOME=/tmp -v "$PWD":/app -w /app node:24-trixie-slim bash
    yarn install && yarn tsc && yarn test --watchAll=false

Build and push with Cloud Build: see `cloudbuild.yaml`.
