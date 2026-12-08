import {
  LoggerService,
  SchedulerServiceTaskRunner,
} from '@backstage/backend-plugin-api';
import {
  EntityProvider,
  EntityProviderConnection,
} from '@backstage/plugin-catalog-node';
import { CustomObjectsApi, KubeConfig } from '@kubernetes/client-node';
import { HttpRoute, orgEntities, routeEntity } from './entities';

/** Mirrors every HTTPRoute in the cluster into the catalog. */
export class HttpRouteEntityProvider implements EntityProvider {
  constructor(
    private readonly allowedEmails: string,
    private readonly logger: LoggerService,
    private readonly taskRunner: SchedulerServiceTaskRunner,
  ) {}

  getProviderName() {
    return 'httproutes';
  }

  async connect(connection: EntityProviderConnection) {
    // In the pod this is the service account; outside it, KUBECONFIG.
    const kubeConfig = new KubeConfig();
    kubeConfig.loadFromDefault();
    const api = kubeConfig.makeApiClient(CustomObjectsApi);

    await this.taskRunner.run({
      id: 'httproutes-refresh',
      fn: async () => {
        try {
          await this.refresh(connection, api);
        } catch (error) {
          // The catalog keeps the last good set.
          this.logger.error(`Listing HTTPRoutes failed: ${error}`);
        }
      },
    });
  }

  private async refresh(
    connection: EntityProviderConnection,
    api: CustomObjectsApi,
  ) {
    const list: { items: HttpRoute[] } = await api.listClusterCustomObject({
      group: 'gateway.networking.k8s.io',
      version: 'v1',
      plural: 'httproutes',
    });
    const entities = [
      ...orgEntities(this.allowedEmails),
      ...list.items.map(routeEntity),
    ];
    await connection.applyMutation({
      type: 'full',
      entities: entities.map(entity => ({
        entity,
        locationKey: this.getProviderName(),
      })),
    });
    this.logger.debug(`Catalogued ${list.items.length} HTTPRoutes`);
  }
}
