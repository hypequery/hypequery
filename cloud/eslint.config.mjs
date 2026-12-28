import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import sharedUi from "./scripts/eslint-shared-ui.mjs";

const webRoot = fileURLToPath(new URL("./apps/web", import.meta.url));
const { version: reactVersion } = createRequire(`${webRoot}/package.json`)("react/package.json");
const typescriptResolver = createRequire(import.meta.resolve("eslint-config-next")).resolve(
  "eslint-import-resolver-typescript",
);

// Layer boundaries for apps/web/src (docs/app-architecture.md). Zone paths are
// relative to src. Test files are exempt, as in scripts/check-lib-graph.mjs.
const webSource = ["apps/web/src/**/*.{ts,tsx,js,mjs}"];
const testFiles = [
  "**/*.test.{ts,tsx}",
  "**/*.fixture.ts",
  "**/*.fixtures.ts",
  "apps/web/src/isolation/**",
];
const zones = {
  libToComponents: {
    target: "lib",
    from: "components",
    message: "lib/ sits below components/: move the shared type or helper into lib.",
  },
  libToApp: {
    target: "lib",
    from: "app",
    message: "lib/ sits below app/: call a service, not a route module.",
  },
  componentsToDb: {
    target: "components",
    from: "db",
    message: "Components are client-safe: read data through a route or a lib service.",
  },
  uiPrimitives: {
    target: "components/ui",
    from: ".",
    except: [
      "./components/ui",
      "./lib/utils.ts",
      "./lib/client/browser-state.ts",
      "./lib/client/sidebar-state.ts",
    ],
    message: "components/ui holds primitives: import only other primitives and lib/utils.",
  },
  appToDb: {
    target: "app",
    from: "db",
    message: "Routes and pages read data through lib services, not the database.",
  },
  operations: {
    target: ["components", "db", "*.ts", "lib/*.{ts,tsx}", "lib/!(connector|operations)/**"],
    from: "lib/operations",
    message: "lib/operations is the API facade: only app/ routes and lib/connector call it.",
  },
};
/** The boundary rule with every zone except `skip` (for files with a known violation). */
function boundaries(...skip) {
  const active = Object.entries(zones).filter(([name]) => !skip.includes(name));
  return [
    "error",
    {
      basePath: fileURLToPath(new URL("./apps/web/src", import.meta.url)),
      zones: active.map(([, zone]) => zone),
    },
  ];
}
// Two tables only (docs/tables.md): lists render through DataTable, query
// results through the embed's AnswerTable. A page may still use TableRow and
// TableCell for an editor row inside DataTableView, and TableSkeleton.
const tablePrimitives = {
  name: "@/components/ui/table",
  importNames: ["Table", "TableBody", "TableCaption", "TableFooter", "TableHead", "TableHeader"],
  message: "Render lists through DataTable (components/ui/data-table); see docs/tables.md.",
};
const serverPackages = {
  paths: ["next/headers", "server-only", "drizzle-orm"].map((name) => ({
    name,
    message: "Components are client-safe: keep server modules in lib.",
  })),
  patterns: [{ group: ["drizzle-orm/*"], message: "Components are client-safe." }],
};
const drizzle = {
  paths: [{ name: "drizzle-orm", message: "Routes and pages read data through lib services." }],
  patterns: [
    { group: ["drizzle-orm/*"], message: "Routes and pages read data through lib services." },
  ],
};
const withTables = (restrictions) => ({
  ...restrictions,
  paths: [...restrictions.paths, tablePrimitives],
});
// Overrides for existing violations. Delete each with its fix.
const knownViolations = [];

const eslintConfig = [
  {
    ignores: [
      "**/.next/**",
      "**/coverage/**",
      "**/dist/**",
      "**/next-env.d.ts",
      "**/node_modules/**",
      "**/.claude/**",
      "**/.codex/**",
    ],
  },
  ...nextVitals,
  ...nextTs,
  {
    files: ["apps/web/src/**/*.tsx"],
    ignores: ["apps/web/src/components/ui/**", "**/*.test.tsx"],
    plugins: { "cloud-ui": sharedUi },
    rules: { "cloud-ui/shared-controls": "error", "cloud-ui/icon-buttons": "error" },
  },
  {
    files: ["apps/web/src/**/*.tsx"],
    ignores: ["**/*.test.tsx"],
    plugins: { "cloud-ui": sharedUi },
    rules: { "cloud-ui/flat-surfaces": "error" },
  },
  {
    // Sign-in and onboarding pages use the larger default size throughout.
    files: ["apps/web/src/**/*.tsx"],
    ignores: [
      "apps/web/src/components/ui/**",
      "**/*.test.tsx",
      "apps/web/src/app/(auth)/**",
      "apps/web/src/app/(onboarding)/**",
      "apps/web/src/components/auth/**",
      "apps/web/src/components/onboarding/**",
    ],
    plugins: { "cloud-ui": sharedUi },
    rules: { "cloud-ui/button-size": "error" },
  },
  {
    settings: {
      next: {
        rootDir: webRoot,
      },
      // React is a dependency of the packages, not of the root ESLint runs from.
      react: { version: reactVersion },
    },
    rules: {
      // Introduced by eslint-config-next 16; existing code predates them.
      "react-hooks/incompatible-library": "off",
      // Only matters with a basePath, which the web app doesn't use.
      "@next/next/no-location-assign-relative-destination": "off",
    },
  },
  {
    files: webSource,
    ignores: testFiles,
    settings: {
      // eslint-config-next keys resolvers by absolute path; give its TypeScript
      // resolver the web tsconfig so "@/" imports resolve.
      "import/resolver": {
        [typescriptResolver]: {
          alwaysTryTypes: true,
          project: fileURLToPath(new URL("./apps/web/tsconfig.json", import.meta.url)),
        },
      },
    },
    rules: { "import/no-restricted-paths": boundaries() },
  },
  {
    files: ["apps/web/src/components/**"],
    ignores: testFiles,
    rules: { "no-restricted-imports": ["error", withTables(serverPackages)] },
  },
  {
    // The primitives themselves: DataTable is built from the table parts.
    files: ["apps/web/src/components/ui/**"],
    ignores: testFiles,
    rules: { "no-restricted-imports": ["error", serverPackages] },
  },
  {
    files: ["apps/web/src/app/**"],
    ignores: [...testFiles, "apps/web/src/app/api/readyz/**"],
    rules: { "no-restricted-imports": ["error", withTables(drizzle)] },
  },
  {
    // Route handlers have no body limit of their own.
    files: ["apps/web/src/app/api/**", "apps/web/src/lib/**"],
    ignores: testFiles,
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.object.name='request'][callee.property.name='json']",
          message: "Read a request's body with readJson or readJsonBody, which limit its size.",
        },
      ],
    },
  },
  {
    // The readiness probe checks the database connection itself.
    files: ["apps/web/src/app/api/readyz/route.ts"],
    rules: { "import/no-restricted-paths": boundaries("appToDb") },
  },
  {
    files: ["packages/embed/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/*", "**/apps/**"],
              message: "packages/embed is shared with the embed SDK and must not import the app.",
            },
          ],
        },
      ],
    },
  },
  ...knownViolations,
];

export default eslintConfig;
