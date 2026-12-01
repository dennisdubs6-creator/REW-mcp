#!/usr/bin/env node
/**
 * Regenerate src/api/rew-api-paths.ts from a running REW's API description.
 *
 *     node scripts/generate-rew-api-paths.mjs [http://127.0.0.1:4735]
 *
 * Only reads `GET /doc.json`. Writes the method and path pairs, nothing else
 * from the document.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const base = process.argv[2] ?? 'http://127.0.0.1:4735';
const METHODS = ['get', 'post', 'put', 'delete', 'patch'];

const [docResponse, versionResponse] = await Promise.all([
  fetch(`${base}/doc.json`),
  fetch(`${base}/version`)
]);
if (!docResponse.ok) throw new Error(`GET /doc.json answered ${docResponse.status}`);
const doc = await docResponse.json();
const version = versionResponse.ok ? (await versionResponse.json()).message : undefined;

const lines = Object.keys(doc.paths).sort().map(path => {
  const methods = METHODS.filter(m => doc.paths[path][m]).map(m => `'${m.toUpperCase()}'`);
  return `  '${path}': [${methods.join(', ')}],`;
});

const out = `/**
 * Every method and path REW's API description lists.
 *
 * Generated from \`GET /doc.json\` of REW ${version ?? 'unknown'} (\`info.version\` ${doc.info?.version}, ${doc.swagger ? `swagger ${doc.swagger}` : `openapi ${doc.openapi}`}).
 * Regenerate with a running REW: \`node scripts/generate-rew-api-paths.mjs\`.
 * Do not edit by hand. src/behaviour-tests/rew-connection/client-matches-rew-api.test.ts fails
 * when the client can send a method and path that is not listed here.
 */

export const REW_API_DESCRIPTION_VERSION = '${doc.info?.version}';

export const REW_API_PATHS: Readonly<Record<string, readonly string[]>> = {
${lines.join('\n')}
};
`;

const target = fileURLToPath(new URL('../src/api/rew-api-paths.ts', import.meta.url));
writeFileSync(target, out);
console.log(`Wrote ${lines.length} paths to ${target}`);
