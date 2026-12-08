import { entityName, orgEntities, routeEntity } from './entities';

const links = (entity: ReturnType<typeof routeEntity>) =>
  entity.metadata.links?.map(l => l.url);

describe('routeEntity', () => {
  it('links the served path, not the slash redirect', () => {
    const entity = routeEntity({
      metadata: { name: 'beszel', namespace: 'beszel' },
      spec: {
        hostnames: ['home.daphnai.com'],
        rules: [
          {
            matches: [{ path: { type: 'Exact', value: '/beszel' } }],
            filters: [{ type: 'RequestRedirect' }],
          },
          {
            matches: [{ path: { type: 'PathPrefix', value: '/beszel/' } }],
            backendRefs: [{ name: 'beszel', port: 80 }],
          },
        ],
      },
    });
    expect(entity.metadata.name).toBe('beszel');
    expect(entity.metadata.description).toBe(
      'home.daphnai.com: /beszel → redirect; /beszel/ → beszel:80',
    );
    expect(links(entity)).toEqual(['https://home.daphnai.com/beszel/']);
  });

  it('prefixes the namespace and uses Homepage annotations', () => {
    const entity = routeEntity({
      metadata: {
        name: 'home-assistant-redirect',
        namespace: 'home-assistant',
        annotations: {
          'gethomepage.dev/name': 'Home Assistant',
          'gethomepage.dev/description': 'Automation',
        },
      },
      spec: {
        hostnames: ['home.daphnai.com'],
        rules: [
          {
            matches: [{ path: { value: '/home-assistant' } }],
            filters: [{ type: 'RequestRedirect' }],
          },
        ],
      },
    });
    expect(entity.metadata.name).toBe('home-assistant.home-assistant-redirect');
    expect(entity.metadata.title).toBe('Home Assistant');
    expect(entity.metadata.description).toMatch(/^Automation\. /);
    expect(links(entity)).toEqual(['https://home.daphnai.com/home-assistant']);
  });

  it('has no link for a rule with nothing behind it', () => {
    const entity = routeEntity({
      metadata: { name: 'oauth2', namespace: 'envoy-gateway-system' },
      spec: {
        hostnames: ['home.daphnai.com'],
        rules: [
          {
            matches: [{ path: { value: '/oauth2/' } }],
            filters: [{ type: 'ExtensionRef' }],
          },
        ],
      },
    });
    expect(links(entity)).toEqual([]);
  });
});

describe('entityName', () => {
  it('keeps long names unique within 63 characters', () => {
    const a = entityName(`${'a'.repeat(70)}-one`);
    const b = entityName(`${'a'.repeat(70)}-two`);
    expect(a.length).toBeLessThanOrEqual(63);
    expect(a).not.toBe(b);
  });
});

describe('orgEntities', () => {
  it('makes one user per email with distinct names', () => {
    const entities = orgEntities(
      'Ann@example.com\n\nann@example.org\nann@example.com\n',
    );
    expect(entities.map(e => `${e.kind}:${e.metadata.name}`)).toEqual([
      'Group:home',
      'User:ann',
      'User:ann.example.org',
    ]);
  });

  it('is only the group when there are no emails', () => {
    expect(orgEntities('')).toHaveLength(1);
  });
});
