// Hash ordinary pnpm packs before assigning any run-specific versions.
// A package that embeds a workspace dependency must follow it even if its own
// output did not change. Peer dependencies retain their compatibility ranges.
export const runtimeFields = ['dependencies', 'optionalDependencies'];

// `hypequery init` installs these into the project it scaffolds, so the CLI
// follows them though its manifest doesn't depend on them
// (resolveScaffoldPackages in packages/cli/src/utils/dependency-installer.ts).
export const CLI = '@hypequery/cli';
export const scaffoldPackages = ['clickhouse', 'datasets', 'postgres', 'serve'].map(name => `@hypequery/${name}`);

function consumes(pkg) {
  return [
    ...runtimeFields.flatMap(field => Object.keys(pkg[field] ?? {})),
    ...(pkg.name === CLI ? scaffoldPackages : []),
  ];
}

export function planSnapshots(packages, previous, version, sha) {
  const selected = new Set(packages.filter(p => previous[p.name]?.hash !== p.hash).map(p => p.name));
  let count;
  do {
    count = selected.size;
    for (const pkg of packages) {
      if (consumes(pkg).some(name => selected.has(name))) {
        selected.add(pkg.name);
      }
    }
  } while (selected.size !== count);
  const state = {};
  const expected = [];
  for (const { name, hash } of packages) {
    if (selected.has(name)) {
      state[name] = { hash, version, sha };
      expected.push({ name, version });
    } else {
      state[name] = previous[name];
    }
  }
  return { state, expected };
}

export function snapshotManifest(manifest, state) {
  const result = structuredClone(manifest);
  result.version = state[result.name].version;
  for (const field of runtimeFields) {
    for (const name of Object.keys(result[field] ?? {})) {
      if (state[name]) result[field][name] = state[name].version;
    }
  }
  // The CLI reads this to install the canaries it was built with.
  if (result.name === CLI) {
    result.canaryVersions = Object.fromEntries(Object.entries(state).map(([name, { version }]) => [name, version]));
  }
  return result;
}

export function trustedRun(run, repository) {
  return ['workflow_dispatch', 'schedule'].includes(run.event) &&
    run.head_branch === 'main' && run.head_repository?.full_name === repository &&
    run.path === '.github/workflows/ci.yml';
}

export function heartbeatStale(date, now = Date.now()) {
  return !date || !(now - Date.parse(date) <= 72 * 3600_000);
}
