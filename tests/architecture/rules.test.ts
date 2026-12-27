// Concept: design rules as tests. Reading the source as text is enough to stop the patterns AGENTS.md forbids.
// Every rule must also catch a bad example, so a mistake in a pattern cannot make it pass without checking anything.
import { readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

type Source = { path: string; text: string };
type Rule = {
  name: string;
  /** Files the rule reads. */
  applies: (path: string) => boolean;
  /** Returns the offending pieces of one file. */
  find: (source: Source) => string[];
  /** Each line must be caught on its own. */
  bad: Source;
};

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string) => readFileSync(root + path, 'utf8');
const list = (directory: string) => readdirSync(root + directory, { withFileTypes: true });

const units = ['packages', 'apps'].flatMap((parent) =>
  list(parent).filter((entry) => entry.isDirectory()).map((entry) => `${parent}/${entry.name}`));
const sources: Source[] = units.flatMap((unit) =>
  readdirSync(`${root}${unit}/src`, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => ({ path: `${unit}/src/${file}`, text: read(`${unit}/src/${file}`) })));

const MAY_IMPORT: Record<string, string[]> = {
  'packages/contracts': [],
  'packages/platform': [],
  'packages/database': ['contracts', 'platform'],
  'apps/api': ['contracts', 'platform', 'database'],
  'apps/worker': ['contracts', 'platform', 'database'],
  'apps/lab': ['contracts', 'platform'],
  'apps/simulator': ['contracts', 'platform'],
  'apps/agent': ['contracts', 'platform'],
  'apps/web': ['contracts'],
};

const unitOf = (path: string) => path.split('/').slice(0, 2).join('/');
const isTest = (path: string) => path.endsWith('.test.ts');
const under = (...prefixes: string[]) => (path: string) => !isTest(path) && prefixes.some((prefix) => path.startsWith(prefix));
const except = (applies: Rule['applies'], ...allowed: string[]): Rule['applies'] => (path) => applies(path) && !allowed.includes(path);

const matches = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((match) => match[0].trim());
/** Comments may mention a forbidden pattern. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const imports = (text: string) =>
  [...code(text).matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)].map((match) => match[1] ?? '');
const forbid = (pattern: RegExp): Rule['find'] => ({ text }) => matches(code(text), pattern);

const rules: Rule[] = [
  {
    name: 'packages import only what their layer allows, and never a path inside another package',
    applies: (path) => !isTest(path),
    find: ({ path, text }) =>
      imports(text).filter((target) => {
        if (target.startsWith('.')) return !posix.join(posix.dirname(path), target).startsWith(`${unitOf(path)}/`);
        return target.startsWith('@pulse/') && !(MAY_IMPORT[unitOf(path)] ?? []).includes(target.slice('@pulse/'.length));
      }),
    bad: {
      path: 'apps/web/src/a.ts',
      text: "import { loadConfig } from '@pulse/platform';\nimport '@pulse/contracts/src/api.ts';\nimport { x } from '../../api/src/app.ts';",
    },
  },
  {
    name: 'the API keeps SQL in repositories',
    // The readiness check runs `select 1`, which reads no tables. main.ts opens the connection pools.
    applies: (path) => under('apps/api/src/')(path) && !path.startsWith('apps/api/src/repositories/')
      && !['apps/api/src/routes/internal.ts', 'apps/api/src/main.ts'].includes(path),
    find: ({ text }) => [
      ...imports(text).filter((target) => target === 'drizzle-orm' || target.startsWith('drizzle-orm/')),
      ...matches(code(text), /import\s+(?!type\b)[^;]*?from\s*'@pulse\/database'/g),
      ...matches(code(text), /\b(?:db|tx)\s*\.\s*(?:select|insert|update|delete|execute)\b/g),
    ],
    bad: {
      path: 'apps/api/src/routes/a.ts',
      text: "import { eq } from 'drizzle-orm';\nimport { machines } from '@pulse/database';\nawait db.select().from(machines);",
    },
  },
  {
    name: 'only the relay, fanout and dead letters write to streams and channels',
    applies: except(under('apps/', 'packages/'),
      'apps/worker/src/outbox/relay.ts', 'apps/worker/src/consumers/fanout.ts', 'apps/worker/src/consumers/consumer.ts'),
    find: forbid(/\.\s*(?:xadd|publish|spublish)\s*\(/g),
    bad: { path: 'apps/api/src/services/a.ts', text: "await redis.xadd('stream', '*');\nawait redis.publish('channel', '');" },
  },
  {
    name: 'the organisation id is not taken from a request',
    // Switching organisation is the exception. The auth service checks membership.
    applies: except(under('apps/api/src/', 'apps/lab/src/'), 'apps/api/src/routes/auth.ts'),
    find: forbid(/\{[^{}]*\borganisationId\b[^{}]*\}\s*=\s*(?:parseRequest|request\.)[^;]*|request\.(?:query|params|body|headers)[^;\n]*\borganisationId\b/g),
    bad: {
      path: 'apps/api/src/routes/a.ts',
      text: 'const { organisationId } = parseRequest(Schema, request.query);\nconst id = (request.body as Body).organisationId;',
    },
  },
  {
    name: 'connections are created through the shared factories',
    applies: except(under('apps/', 'packages/'), 'packages/database/src/client.ts', 'packages/platform/src/redis.ts'),
    find: forbid(/\bnew\s+(?:pg\.)?(?:Redis|Pool)\s*\(/g),
    bad: { path: 'apps/worker/src/a.ts', text: 'const a = new Redis(url);\nconst b = new pg.Pool({});' },
  },
  {
    name: 'environment variables are read in the platform package',
    applies: (path) => under('apps/', 'packages/')(path) && !path.startsWith('packages/platform/'),
    find: forbid(/\bprocess\.env\b/g),
    bad: { path: 'apps/api/src/a.ts', text: "const url = process.env['REDIS_URL'];" },
  },
  {
    name: 'no any, no silenced type errors, no console',
    applies: () => true,
    find: ({ text }) => [
      ...matches(text, /@ts-(?:ignore|nocheck|expect-error)/g),
      ...matches(code(text), /\bas any\b|:\s*any\b|<any>|\bany\[\]|\bconsole\.\w+/g),
    ],
    bad: { path: 'apps/api/src/a.ts', text: '// @ts-ignore\nconst a: any = b as any;\nconsole.log(a);' },
  },
  {
    name: 'every source file opens with its concept',
    applies: () => true,
    find: ({ text }) => (text.startsWith('// Concept: ') ? [] : [text.split('\n', 1)[0] ?? '']),
    bad: { path: 'apps/api/src/a.ts', text: 'export const a = 1;' },
  },
  {
    name: 'the browser makes requests in one place, where responses are validated',
    applies: except(under('apps/web/src/'), 'apps/web/src/api/client.ts'),
    find: forbid(/\bfetch\s*\(/g),
    bad: { path: 'apps/web/src/features/a.tsx', text: "await fetch('/api/alerts');" },
  },
];

describe('source rules', () => {
  it('reads every package and app', () => {
    expect(units.toSorted()).toEqual(Object.keys(MAY_IMPORT).toSorted());
    expect(sources.length).toBeGreaterThan(80);
  });

  it.each(rules)('$name', ({ applies, find, bad }) => {
    expect(applies(bad.path)).toBe(true);
    expect(bad.text.split('\n').filter((text) => find({ ...bad, text }).length === 0), 'bad lines the rule misses').toEqual([]);
    const checked = sources.filter((source) => applies(source.path));
    expect(checked.length).toBeGreaterThan(0);
    expect(checked.flatMap((source) => find(source).map((found) => `${source.path}: ${found}`))).toEqual([]);
  });

  it('turns off Zod code generation before anything else loads', () => {
    expect(imports(read('apps/web/src/main.tsx'))[0]).toBe('./zod-config.ts');
  });
});

/** The text of one service in a Compose file, up to the next key at the same depth. */
function service(compose: string, name: string): string {
  const body = compose.split(/^services:\n/m)[1] ?? '';
  return body.split(/^(?=\S| {2}\S)/m).find((block) => block.startsWith(`  ${name}:`)) ?? '';
}

describe('deployment rules', () => {
  const local = read('docker-compose.yml');
  const cloud = read('docker-compose.cloud.yml');

  it('publishes local ports on loopback only', () => {
    const ports = matches(local, /^ +ports:.*$/gm);
    expect(ports.length).toBeGreaterThan(0);
    expect(ports.filter((line) => !/^ports: \["127\.0\.0\.1:\d+:\d+"\]$/.test(line))).toEqual([]);
  });

  it('gives the Docker socket to the proxy and to nothing else', () => {
    expect(service(local, 'docker-proxy')).toContain('/var/run/docker.sock:');
    expect(local.match(/- \/var\/run\/docker\.sock/g)).toHaveLength(1);
    expect(cloud).not.toContain('docker.sock');
  });

  it('lets the proxy pass three calls and refuse the rest', () => {
    const locations = matches(read('infrastructure/nginx/docker-proxy.conf'), /^\s*location .*$/gm);
    expect(locations).toEqual([
      'location = /containers/json {',
      'location ~ "^/containers/[a-f0-9]{64}/(start|stop)$" {',
      'location / { return 403; }',
    ]);
  });

  it('never starts the Lab or the proxy in the cloud', () => {
    for (const name of ['lab', 'docker-proxy']) expect(service(cloud, name)).toContain('profiles: [never-in-the-cloud]');
  });

  it('puts every Node package in the image and in the type check', () => {
    const dockerfile = read('infrastructure/docker/node.Dockerfile');
    const tsconfig = read('tsconfig.json');
    for (const unit of units.filter((name) => name !== 'apps/web')) {
      expect(dockerfile).toContain(`COPY ${unit}/package.json ${unit}/`);
      expect(tsconfig).toContain(unit.startsWith('packages/') ? 'packages/*/src/' : `${unit}/src/`);
    }
  });
});
