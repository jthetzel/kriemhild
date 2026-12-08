import { createHash } from 'crypto';
import {
  ANNOTATION_LOCATION,
  ANNOTATION_ORIGIN_LOCATION,
  Entity,
} from '@backstage/catalog-model';

/** The parts of a gateway.networking.k8s.io/v1 HTTPRoute that the catalog shows. */
export interface HttpRoute {
  metadata: {
    name: string;
    namespace: string;
    annotations?: Record<string, string>;
  };
  spec: {
    hostnames?: string[];
    rules?: Array<{
      matches?: Array<{ path?: { type?: string; value?: string } }>;
      filters?: Array<{ type: string }>;
      backendRefs?: Array<{ name: string; port?: number }>;
    }>;
  };
}

const OWNER = 'group:default/home';

/** Fits a string into Backstage's 63-character entity name rules. */
export function entityName(value: string): string {
  const clean = value
    .replace(/[^A-Za-z0-9_.-]+/g, '-')
    .replace(/^[_.-]+|[_.-]+$/g, '');
  if (clean && clean.length <= 63) return clean;
  const hash = createHash('sha256').update(value).digest('hex').slice(0, 8);
  const head = clean.slice(0, 54).replace(/[_.-]+$/, '');
  return head ? `${head}-${hash}` : hash;
}

function locationAnnotations(location: string) {
  return {
    [ANNOTATION_LOCATION]: location,
    [ANNOTATION_ORIGIN_LOCATION]: location,
  };
}

type Rule = NonNullable<HttpRoute['spec']['rules']>[number];

const isRedirect = (rule: Rule) =>
  !!rule.filters?.some(f => f.type === 'RequestRedirect');

const paths = (rule: Rule) =>
  rule.matches?.length
    ? rule.matches.map(m => m.path?.value ?? '/')
    : ['/'];

export function routeEntity(route: HttpRoute): Entity {
  const { name, namespace, annotations = {} } = route.metadata;
  const { hostnames = [], rules = [] } = route.spec;

  // A rule with neither a backend nor a redirect has nothing to visit (/oauth2/).
  // Redirect rules are only linked when the route does nothing else.
  const serving = rules.filter(r => r.backendRefs?.length);
  const linked = serving.length ? serving : rules.filter(isRedirect);
  const urls = new Set(
    hostnames
      .filter(host => !host.startsWith('*'))
      .flatMap(host =>
        linked.flatMap(rule => paths(rule).map(p => `https://${host}${p}`)),
      ),
  );

  const targets = new Set(
    rules.flatMap(rule => {
      let target = 'no backend';
      if (rule.backendRefs?.length) {
        target = rule.backendRefs
          .map(b => (b.port ? `${b.name}:${b.port}` : b.name))
          .join(', ');
      } else if (isRedirect(rule)) {
        target = 'redirect';
      }
      return paths(rule).map(p => `${p} → ${target}`);
    }),
  );

  const summary = annotations['gethomepage.dev/description'];
  const routing = `${hostnames.join(', ') || 'any host'}: ${[...targets].join('; ')}`;

  return {
    apiVersion: 'backstage.io/v1alpha1',
    kind: 'Component',
    metadata: {
      name: entityName(name === namespace ? name : `${namespace}.${name}`),
      title: annotations['gethomepage.dev/name'],
      description: summary ? `${summary}. ${routing}` : routing,
      annotations: {
        ...locationAnnotations(`httproute:${namespace}/${name}`),
        'daphnai.com/httproute': `${namespace}/${name}`,
      },
      tags: [namespace],
      links: [...urls].map(url => ({ url, title: url })),
    },
    spec: {
      type: 'httproute',
      lifecycle: 'production',
      owner: OWNER,
    },
  };
}

/** The `home` group and one User per allowed email, for Google sign-in to match. */
export function orgEntities(allowedEmails: string): Entity[] {
  const emails = [
    ...new Set(
      allowedEmails
        .split('\n')
        .map(line => line.trim().toLowerCase())
        .filter(Boolean),
    ),
  ].sort();

  const taken = new Set<string>();
  const users = emails.map(email => {
    let name = entityName(email.split('@')[0]);
    if (taken.has(name)) name = entityName(email.replace('@', '.'));
    taken.add(name);
    return {
      apiVersion: 'backstage.io/v1alpha1',
      kind: 'User',
      metadata: {
        name,
        annotations: locationAnnotations('httproute:allowed-emails'),
      },
      spec: { profile: { email }, memberOf: ['home'] },
    };
  });

  return [
    {
      apiVersion: 'backstage.io/v1alpha1',
      kind: 'Group',
      metadata: {
        name: 'home',
        annotations: locationAnnotations('httproute:allowed-emails'),
      },
      spec: { type: 'team', children: [] },
    },
    ...users,
  ];
}
