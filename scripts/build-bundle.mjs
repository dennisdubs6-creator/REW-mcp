#!/usr/bin/env node
/**
 * Build the Claude Desktop bundle (.mcpb): the compiled server and its
 * production dependencies, with a manifest made from package.json and the
 * server's own tool list. Run `npm run build` first; `npm run bundle` does both.
 *
 * The result is for this machine or to hand to someone: nothing is published.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MCPB = '@anthropic-ai/mcpb@2.1.2';
const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const staging = path.join(root, 'bundle', 'staging');
const output = path.join(root, 'bundle', `${pkg.name}-${pkg.version}.mcpb`);

fs.rmSync(path.join(root, 'bundle'), { recursive: true, force: true });
fs.mkdirSync(staging, { recursive: true });
for (const item of ['dist', 'LICENSE', 'README.md', 'package.json', 'package-lock.json']) {
  fs.cpSync(path.join(root, item), path.join(staging, item), { recursive: true });
}
// Windows runs npm and npx through its shell
const shell = process.platform === 'win32';
// No install scripts: nothing but the published files of the locked versions goes in
execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: staging, stdio: 'inherit', shell });

// The tools the built server lists, so the manifest cannot drift from it
const { createServer } = await import(pathToFileURL(path.join(staging, 'dist', 'server.js')).href);
const { Client } = await import(pathToFileURL(path.join(staging, 'node_modules', '@modelcontextprotocol', 'sdk', 'dist', 'esm', 'client', 'index.js')).href);
const { InMemoryTransport } = await import(pathToFileURL(path.join(staging, 'node_modules', '@modelcontextprotocol', 'sdk', 'dist', 'esm', 'inMemory.js')).href);
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const server = createServer();
await server.connect(serverTransport);
const client = new Client({ name: 'bundle', version: '0' });
await client.connect(clientTransport);
const { tools } = await client.listTools();
await client.close();

const manifest = {
  manifest_version: '0.3',
  name: pkg.name,
  display_name: 'REW MCP',
  version: pkg.version,
  description: 'Measure and improve a room with Room EQ Wizard: guided capture, checkup, experiments and before/after proof.',
  author: { name: pkg.author },
  license: pkg.license,
  keywords: pkg.keywords,
  server: {
    type: 'node',
    entry_point: 'dist/index.js',
    mcp_config: {
      command: 'node',
      args: ['${__dirname}/dist/index.js'],
      env: { REW_NOTEBOOK_DIR: '${user_config.notebook_dir}' }
    }
  },
  tools: tools.map(t => ({ name: t.name, description: t.description })),
  compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: pkg.engines.node } },
  user_config: {
    notebook_dir: {
      type: 'directory',
      title: 'Room notebook folder',
      description: 'Optional. Where to keep room measurements and history. Empty: nothing is written to disk.',
      required: false,
      default: ''
    }
  }
};
fs.writeFileSync(path.join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

// Relative paths, so a space in the clone's path needs no quoting
const bundleDir = path.join(root, 'bundle');
execFileSync('npx', ['-y', MCPB, 'validate', 'staging/manifest.json'], { cwd: bundleDir, stdio: 'inherit', shell });
execFileSync('npx', ['-y', MCPB, 'pack', 'staging', path.basename(output)], { cwd: bundleDir, stdio: 'inherit', shell });
fs.rmSync(staging, { recursive: true, force: true });
console.log(`\n${output}`);
