import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { logger } from './logger.js';
import { assertPostgresScaffoldCompatibility, installScaffoldDependencies, resolveScaffoldPackages } from './dependency-installer.js';

const { spawnMock } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({
  readFile: vi.fn(),
}));

vi.mock('node:child_process', () => ({
  spawn: spawnMock,
}));

vi.mock('./logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    success: vi.fn(),
  },
}));

describe('dependency installer', () => {
  const originalEnv = process.env;
  let cwdSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv, npm_config_user_agent: 'pnpm/10.0.0 node/v22.0.0' };
    cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue('/tmp/project');
    spawnMock.mockImplementation(() => {
      const child = new EventEmitter() as EventEmitter & {
        stdout?: NodeJS.ReadableStream;
        stderr?: NodeJS.ReadableStream;
      };
      queueMicrotask(() => child.emit('close', 0));
      return child;
    });
  });

  afterEach(() => {
    process.env = originalEnv;
    cwdSpy.mockRestore();
  });

  it.each([
    ['dependencies', '@hypequery/datasets', '^0.37.0'],
    ['devDependencies', '@hypequery/datasets', '~0.36.0'],
    ['dependencies', '@hypequery/postgres', '0.0.0'],
  ])('rejects incompatible %s entry %s %s', async (section, name, range) => {
    vi.mocked(readFile).mockResolvedValueOnce(JSON.stringify({ [section]: { [name]: range } }))
      .mockResolvedValueOnce('{"version":"1.0.0"}');
    await expect(assertPostgresScaffoldCompatibility()).rejects.toThrow(`Upgrade ${name}`);
  });

  it('checks the installed version when a broad range admits old releases', async () => {
    vi.mocked(readFile).mockResolvedValueOnce('{"dependencies":{"@hypequery/datasets":"*"}}')
      .mockResolvedValueOnce('{"version":"1.0.0"}')
      .mockResolvedValueOnce('{"version":"0.37.0"}');
    await expect(assertPostgresScaffoldCompatibility()).rejects.toThrow('Upgrade @hypequery/datasets from 0.37.0');
  });

  it.each([['1.0.0', '^0.38.0'], ['0.0.0-canary-123', '^0.37.0']])(
    'accepts CLI %s with datasets %s', async (version, range) => {
      vi.mocked(readFile).mockResolvedValueOnce(JSON.stringify({ dependencies: { '@hypequery/datasets': range } }))
        .mockResolvedValueOnce(JSON.stringify({ version }));
      await expect(assertPostgresScaffoldCompatibility()).resolves.toBeUndefined();
    },
  );

  it('keeps stable scaffold packages for non-canary CLI versions', () => {
    expect(resolveScaffoldPackages('1.1.1')).toEqual([
      '@hypequery/clickhouse',
      '@hypequery/serve',
      'zod@^4.6.6',
    ]);
  });

  it('includes datasets package for datasets scaffold style', () => {
    expect(resolveScaffoldPackages('1.1.1', 'datasets')).toEqual([
      '@hypequery/clickhouse',
      '@hypequery/serve',
      'zod@^4.6.6',
      '@hypequery/datasets',
    ]);
  });

  it('includes the supported chdb version for embedded scaffolds', () => {
    expect(resolveScaffoldPackages('1.1.1', 'queries', 'chdb')).toEqual([
      '@hypequery/clickhouse',
      '@hypequery/serve',
      'zod@^4.6.6',
      'chdb@^3.2.0',
    ]);
  });

  it('includes chdb in manual install guidance when package.json is missing', async () => {
    vi.mocked(readFile).mockRejectedValue(new Error('File not found'));

    await installScaffoldDependencies('queries', 'chdb');

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('@hypequery/clickhouse, @hypequery/serve, zod, chdb'),
    );
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('pins sibling packages to the same canary version', () => {
    expect(resolveScaffoldPackages('0.0.0-canary-20260506195711')).toEqual([
      '@hypequery/clickhouse@0.0.0-canary-20260506195711',
      '@hypequery/serve@0.0.0-canary-20260506195711',
      'zod@^4.6.6',
    ]);
  });

  it('pins datasets to the same canary version when needed', () => {
    expect(resolveScaffoldPackages('0.0.0-canary-20260506195711', 'datasets')).toEqual([
      '@hypequery/clickhouse@0.0.0-canary-20260506195711',
      '@hypequery/serve@0.0.0-canary-20260506195711',
      '@hypequery/datasets@0.0.0-canary-20260506195711',
      'zod@^4.6.6',
    ]);
  });

  it('keeps chdb on its supported version for canary dataset scaffolds', () => {
    expect(resolveScaffoldPackages(
      '0.0.0-canary-20260506195711',
      'datasets',
      'chdb',
    )).toEqual([
      '@hypequery/clickhouse@0.0.0-canary-20260506195711',
      '@hypequery/serve@0.0.0-canary-20260506195711',
      '@hypequery/datasets@0.0.0-canary-20260506195711',
      'zod@^4.6.6',
      'chdb@^3.2.0',
    ]);
  });

  it('adds @types/pg as a dev dependency for the Postgres scaffold', async () => {
    const pkg = JSON.stringify({
      name: 'fixture-app',
      packageManager: 'pnpm@10.0.0',
      dependencies: {
        '@hypequery/postgres': '^0.1.0',
        '@hypequery/datasets': '^0.38.0',
        '@hypequery/serve': '^1.3.0',
        pg: '^8.13.0',
        zod: '^3.23.8',
      },
    });
    vi.mocked(readFile)
      .mockResolvedValueOnce(pkg)
      .mockResolvedValueOnce(JSON.stringify({ name: '@hypequery/cli', version: '1.3.1' }))
      .mockResolvedValueOnce(pkg);

    await installScaffoldDependencies('datasets', 'postgres');

    expect(spawnMock).toHaveBeenCalledWith(
      'pnpm',
      ['add', '-D', '@types/pg'],
      expect.objectContaining({ cwd: '/tmp/project' }),
    );
  });

  it('installs chdb when the other scaffold dependencies already exist', async () => {
    vi.mocked(readFile)
      .mockResolvedValueOnce(JSON.stringify({
        name: 'fixture-app',
        packageManager: 'pnpm@10.0.0',
        dependencies: {
          '@hypequery/clickhouse': '^2.4.0',
          '@hypequery/serve': '^1.3.0',
          zod: '^3.23.8',
        },
      }))
      .mockResolvedValueOnce(JSON.stringify({
        name: '@hypequery/cli',
        version: '1.3.1',
      }));

    await installScaffoldDependencies('queries', 'chdb');

    expect(spawnMock).toHaveBeenCalledWith(
      'pnpm',
      ['add', 'chdb@^3.2.0'],
      expect.objectContaining({ cwd: '/tmp/project', stdio: 'inherit' }),
    );
  });

  it.each([
    ['clickhouse', ['@hypequery/clickhouse@0.0.0-canary-1-1', '@hypequery/serve@0.0.0-canary-2-1', '@hypequery/datasets@0.0.0-canary-1-1']],
    ['postgres', ['@hypequery/postgres@0.0.0-canary-1-1', '@hypequery/datasets@0.0.0-canary-1-1', '@hypequery/serve@0.0.0-canary-2-1']],
  ] as const)('installs the sibling canaries a %s CLI build recorded, not its own version', async (database, siblings) => {
    vi.mocked(readFile)
      .mockResolvedValueOnce(JSON.stringify({
        name: 'fixture-app',
        packageManager: 'pnpm@10.0.0',
        dependencies: { zod: '^4.6.6', pg: '^8.0.0', '@types/pg': '^8.0.0' },
      }))
      .mockResolvedValueOnce(JSON.stringify({
        name: '@hypequery/cli',
        version: '0.0.0-canary-3-1',
        canaryVersions: {
          '@hypequery/clickhouse': '0.0.0-canary-1-1',
          '@hypequery/datasets': '0.0.0-canary-1-1',
          '@hypequery/postgres': '0.0.0-canary-1-1',
          '@hypequery/serve': '0.0.0-canary-2-1',
        },
      }));

    await installScaffoldDependencies('datasets', database);

    expect(spawnMock).toHaveBeenCalledWith('pnpm', ['add', ...siblings], expect.any(Object));
  });

  it('installs matching canary siblings plus zod when missing', async () => {
    vi.mocked(readFile)
      .mockResolvedValueOnce(JSON.stringify({
        name: 'fixture-app',
        packageManager: 'pnpm@10.0.0',
        dependencies: {},
      }))
      .mockResolvedValueOnce(JSON.stringify({
        name: '@hypequery/cli',
        version: '0.0.0-canary-20260506195711',
      }));

    await installScaffoldDependencies();

    expect(spawnMock).toHaveBeenCalledWith(
      'pnpm',
      [
        'add',
        '@hypequery/clickhouse@0.0.0-canary-20260506195711',
        '@hypequery/serve@0.0.0-canary-20260506195711',
        'zod@^4.6.6',
      ],
      expect.objectContaining({
        cwd: '/tmp/project',
        stdio: 'inherit',
      })
    );
    expect(logger.success).toHaveBeenCalledWith(
      'Installed @hypequery/clickhouse@0.0.0-canary-20260506195711, @hypequery/serve@0.0.0-canary-20260506195711, zod@^4.6.6'
    );
  });

  it('does not reinstall dependencies that are already present', async () => {
    vi.mocked(readFile)
      .mockResolvedValueOnce(JSON.stringify({
        name: 'fixture-app',
        packageManager: 'pnpm@10.0.0',
        dependencies: {
          '@hypequery/clickhouse': '0.0.0-canary-20260506195711',
          '@hypequery/serve': '0.0.0-canary-20260506195711',
          zod: '^3.23.8',
        },
      }))
      .mockResolvedValueOnce(JSON.stringify({
        name: '@hypequery/cli',
        version: '0.0.0-canary-20260506195711',
      }));

    await installScaffoldDependencies();

    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('upgrades existing stable sibling deps to the matching canary version', async () => {
    vi.mocked(readFile)
      .mockResolvedValueOnce(JSON.stringify({
        name: 'fixture-app',
        packageManager: 'pnpm@10.0.0',
        dependencies: {
          '@hypequery/clickhouse': '^1.6.2',
          '@hypequery/serve': '^0.2.0',
        },
      }))
      .mockResolvedValueOnce(JSON.stringify({
        name: '@hypequery/cli',
        version: '0.0.0-canary-20260506195711',
      }));

    await installScaffoldDependencies();

    expect(spawnMock).toHaveBeenCalledWith(
      'pnpm',
      [
        'add',
        '@hypequery/clickhouse@0.0.0-canary-20260506195711',
        '@hypequery/serve@0.0.0-canary-20260506195711',
        'zod@^4.6.6',
      ],
      expect.any(Object)
    );
  });

  it('relaxes npm peer resolution for canary installs', async () => {
    // chdb declares `peerOptional @hypequery/clickhouse@">=2.1.2"`, which a
    // 0.0.0-canary-* pin can never satisfy; without the flag npm aborts with
    // ERESOLVE and the scaffold is left without chdb.
    process.env.npm_config_user_agent = 'npm/10.9.4 node/v22.0.0';
    vi.mocked(readFile)
      .mockResolvedValueOnce(JSON.stringify({
        name: 'fixture-app',
        dependencies: {},
      }))
      .mockResolvedValueOnce(JSON.stringify({
        name: '@hypequery/cli',
        version: '0.0.0-canary-20260506195711',
      }));

    await installScaffoldDependencies('queries', 'chdb');

    expect(spawnMock).toHaveBeenCalledWith(
      'npm',
      [
        'install',
        '--legacy-peer-deps',
        '@hypequery/clickhouse@0.0.0-canary-20260506195711',
        '@hypequery/serve@0.0.0-canary-20260506195711',
        'zod@^4.6.6',
        'chdb@^3.2.0',
      ],
      expect.objectContaining({ cwd: '/tmp/project', stdio: 'inherit' }),
    );
  });

  it('keeps strict npm peer resolution for stable installs', async () => {
    process.env.npm_config_user_agent = 'npm/10.9.4 node/v22.0.0';
    vi.mocked(readFile)
      .mockResolvedValueOnce(JSON.stringify({
        name: 'fixture-app',
        dependencies: {},
      }))
      .mockResolvedValueOnce(JSON.stringify({
        name: '@hypequery/cli',
        version: '1.12.1',
      }));

    await installScaffoldDependencies('queries', 'chdb');

    expect(spawnMock).toHaveBeenCalledWith(
      'npm',
      [
        'install',
        '@hypequery/clickhouse',
        '@hypequery/serve',
        'zod@^4.6.6',
        'chdb@^3.2.0',
      ],
      expect.any(Object),
    );
  });

  it('leaves non-npm managers untouched on canary, since they do not fail on peer conflicts', async () => {
    vi.mocked(readFile)
      .mockResolvedValueOnce(JSON.stringify({
        name: 'fixture-app',
        packageManager: 'pnpm@10.0.0',
        dependencies: {},
      }))
      .mockResolvedValueOnce(JSON.stringify({
        name: '@hypequery/cli',
        version: '0.0.0-canary-20260506195711',
      }));

    await installScaffoldDependencies('queries', 'chdb');

    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).not.toContain('--legacy-peer-deps');
    expect(args[0]).toBe('add');
  });

  it('repeats the peer flag in the manual fallback command so it can be copy-pasted', async () => {
    process.env.npm_config_user_agent = 'npm/10.9.4 node/v22.0.0';
    spawnMock.mockImplementation(() => {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit('close', 1));
      return child;
    });
    vi.mocked(readFile)
      .mockResolvedValueOnce(JSON.stringify({
        name: 'fixture-app',
        dependencies: {},
      }))
      .mockResolvedValueOnce(JSON.stringify({
        name: '@hypequery/cli',
        version: '0.0.0-canary-20260506195711',
      }));

    await installScaffoldDependencies('queries', 'chdb');

    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('npm install --legacy-peer-deps @hypequery/clickhouse@'),
    );
  });

  it.each(['^2.0.0', '3.1.0', '~3.1.0', '3', '^3.22.4'])('upgrades zod %s, which serve cannot use, to the scaffold range', async (zod) => {
    vi.mocked(readFile)
      .mockResolvedValueOnce(JSON.stringify({
        name: 'fixture-app',
        packageManager: 'pnpm@10.0.0',
        dependencies: {
          '@hypequery/clickhouse': '0.0.0-canary-20260506195711',
          '@hypequery/serve': '0.0.0-canary-20260506195711',
          zod,
        },
      }))
      .mockResolvedValueOnce(JSON.stringify({
        name: '@hypequery/cli',
        version: '0.0.0-canary-20260506195711',
      }));

    await installScaffoldDependencies();

    expect(spawnMock).toHaveBeenCalledWith(
      'pnpm',
      ['add', 'zod@^4.6.6'],
      expect.any(Object)
    );
  });

  it.each(['^3.23.8', '3.24.1', '~3.25.0', '^4.4.3', '4'])('keeps an existing zod %s, which serve accepts', async (zod) => {
    vi.mocked(readFile)
      .mockResolvedValueOnce(JSON.stringify({
        name: 'fixture-app',
        packageManager: 'pnpm@10.0.0',
        dependencies: {
          '@hypequery/clickhouse': '0.0.0-canary-20260506195711',
          '@hypequery/serve': '0.0.0-canary-20260506195711',
          zod,
        },
      }))
      .mockResolvedValueOnce(JSON.stringify({
        name: '@hypequery/cli',
        version: '0.0.0-canary-20260506195711',
      }));

    await installScaffoldDependencies();

    expect(spawnMock).not.toHaveBeenCalled();
  });
});

describe('resolveScaffoldPackages (postgres)', () => {
  it('installs the Postgres engine and pg, never the ClickHouse builder', () => {
    expect(resolveScaffoldPackages('1.2.3', 'datasets', 'postgres')).toEqual([
      '@hypequery/postgres', '@hypequery/datasets', '@hypequery/serve', 'pg', 'zod@^4.6.6',
    ]);
    expect(resolveScaffoldPackages('0.0.0-canary-20261026', 'datasets', 'postgres')[0])
      .toBe('@hypequery/postgres@0.0.0-canary-20261026');
  });
});
