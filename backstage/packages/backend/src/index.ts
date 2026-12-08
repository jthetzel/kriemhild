import { createBackend } from '@backstage/backend-defaults';

const backend = createBackend();

backend.add(import('@backstage/plugin-app-backend'));

backend.add(import('@backstage/plugin-auth-backend'));
backend.add(import('@backstage/plugin-auth-backend-module-google-provider'));

backend.add(import('@backstage/plugin-catalog-backend'));
backend.add(import('@backstage/plugin-catalog-backend-module-logs'));
// Lists the cluster's HTTPRoutes in the catalog (plugins/catalog-backend-module-httproutes).
backend.add(import('@internal/plugin-catalog-backend-module-httproutes'));

backend.add(import('@backstage/plugin-user-settings-backend'));

backend.start();
