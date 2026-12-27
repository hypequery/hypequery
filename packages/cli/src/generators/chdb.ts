import { generateTypes, type GenerateTypesOptions } from '../typegen/index.js';
import { getChdbTypeGenerationClient } from '../utils/chdb-client.js';

export interface ChdbGeneratorOptions {
  outputPath: string;
  includeTables?: string[];
  excludeTables?: string[];
  chdbPath?: string;
  onColumn?: GenerateTypesOptions['onColumn'];
  onUnsupportedType?: GenerateTypesOptions['onUnsupportedType'];
  write?: GenerateTypesOptions['write'];
}

/**
 * Same generator as ClickHouse — the introspection SQL (SHOW TABLES,
 * DESCRIBE TABLE) is identical on the embedded engine — but the client seam
 * is backed by a chDB session instead of an HTTP connection.
 */
export async function generateChdbTypes(options: ChdbGeneratorOptions) {
  const generatorOptions: GenerateTypesOptions = {
    client: getChdbTypeGenerationClient(options.chdbPath),
    generatedBy: 'hypequery',
    includeUsageExample: false,
    ...(options.onColumn ? { onColumn: options.onColumn } : {}),
    ...(options.onUnsupportedType ? { onUnsupportedType: options.onUnsupportedType } : {}),
    ...(options.write ? { write: options.write } : {}),
    ...(options.includeTables ? { includeTables: options.includeTables } : {}),
    ...(options.excludeTables ? { excludeTables: options.excludeTables } : {}),
  };

  return generateTypes(options.outputPath, generatorOptions);
}
