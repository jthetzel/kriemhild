import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { catalogProcessingExtensionPoint } from '@backstage/plugin-catalog-node';
import { HttpRouteEntityProvider } from './provider';

export const catalogModuleHttpRoutes = createBackendModule({
  pluginId: 'catalog',
  moduleId: 'httproutes',
  register({ registerInit }) {
    registerInit({
      deps: {
        config: coreServices.rootConfig,
        logger: coreServices.logger,
        scheduler: coreServices.scheduler,
        catalog: catalogProcessingExtensionPoint,
      },
      async init({ config, logger, scheduler, catalog }) {
        const allowedEmails =
          config.getOptionalString('catalog.providers.httproutes.allowedEmails') ??
          '';
        catalog.addEntityProvider(
          new HttpRouteEntityProvider(
            allowedEmails,
            logger,
            scheduler.createScheduledTaskRunner({
              frequency: { minutes: 1 },
              timeout: { seconds: 30 },
            }),
          ),
        );
      },
    });
  },
});
