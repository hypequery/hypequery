/**
 * Generate .env file content for ClickHouse
 */
export function generateEnvTemplate(config: {
  host?: string;
  url?: string;
  database: string;
  username: string;
  password: string;
}): string {
  const connectionUrl = config.url ?? config.host ?? '';
  const isPlaceholder = connectionUrl.includes('YOUR_');

  if (isPlaceholder) {
    return `# Hypequery Configuration
# Replace these placeholder values with your actual ClickHouse credentials

CLICKHOUSE_URL=${connectionUrl}
CLICKHOUSE_DATABASE=${config.database}
CLICKHOUSE_USERNAME=${config.username}
CLICKHOUSE_PASSWORD=${config.password}
`;
  }

  return `# Hypequery Configuration
CLICKHOUSE_URL=${connectionUrl}
CLICKHOUSE_DATABASE=${config.database}
CLICKHOUSE_USERNAME=${config.username}
CLICKHOUSE_PASSWORD=${config.password}
`;
}

/** Generate .env file content for Postgres. */
export function generatePostgresEnvTemplate(url: string, variable = 'DATABASE_URL'): string {
  return url.includes('YOUR_')
    ? `# Hypequery Configuration
# Replace this placeholder with your Postgres connection URL

${variable}=${url}
`
    : `# Hypequery Configuration
${variable}=${url}
`;
}

/** The note a placeholder section carries, which a rerun with real settings replaces too. */
const PLACEHOLDER_NOTE = /^# Replace (?:these placeholder values|this placeholder) with /;

/**
 * Append to existing .env file
 */
export function appendToEnv(existingContent: string, newContent: string): string {
  // Check if hypequery section already exists
  if (existingContent.includes('# Hypequery Configuration')) {
    // Replace existing section
    const lines = existingContent.split('\n');
    const startIndex = lines.findIndex(l => l.includes('# Hypequery Configuration'));

    if (startIndex !== -1) {
      // Find the end of the hypequery section
      let endIndex = startIndex + 1;
      // Only lines the new section sets again belong to it: an application's
      // own DATABASE_URL after the section stays when the section writes
      // HYPEQUERY_POSTGRES_URL.
      const rewritten = new Set([...newContent.matchAll(/^([A-Z_][A-Z0-9_]*)=/gm)].map(match => match[1]!));
      while (
        endIndex < lines.length &&
        (lines[endIndex].startsWith('CLICKHOUSE_')
          || rewritten.has(lines[endIndex].split('=')[0]!)
          || PLACEHOLDER_NOTE.test(lines[endIndex])
          || lines[endIndex].trim() === '')
      ) {
        endIndex++;
      }

      // Replace the section
      lines.splice(startIndex, endIndex - startIndex, newContent.trim());
      return lines.join('\n');
    }
  }

  // Append to end
  if (!existingContent.endsWith('\n')) {
    existingContent += '\n';
  }
  return existingContent + '\n' + newContent;
}
