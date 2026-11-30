/**
 * `rew-mcp init`: how to add this copy of the server to an MCP client. Prints
 * by default; `--write` adds it to Claude Desktop's configuration, keeping a
 * backup and every other setting.
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERVER_INFO } from '../server.js';
import { printLine } from './print.js';

/** The server's entry file, next to this module's folder. */
export function entryFile(): string {
  return fileURLToPath(new URL('../index.js', import.meta.url));
}

interface ServerEntry {
  command: string;
  args: string[];
}

/**
 * The Node to name in a configuration: the one running this, by the path the
 * shell finds it at when there is one. A package manager's own versioned path
 * (Homebrew's Cellar) stops existing at the next upgrade.
 */
export function nodeCommand(execPath: string = process.execPath, searchPath: string = process.env.PATH ?? ''): string {
  const name = path.basename(execPath);
  for (const dir of searchPath.split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, name);
    try {
      if (fs.realpathSync(candidate) === fs.realpathSync(execPath)) return candidate;
    } catch {
      // Not there
    }
  }
  return execPath;
}

/** Where Claude Desktop keeps its configuration; undefined where it does not exist. */
export function claudeDesktopConfigPath(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  if (platform === 'win32' && env.APPDATA) return path.join(env.APPDATA, 'Claude', 'claude_desktop_config.json');
  return undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Add the server to the configuration at `file`. An existing entry that points
 * elsewhere is left alone unless `replace`; its other settings (env) are kept.
 * A file that is not a JSON object is never overwritten.
 */
export function writeConfig(given: string, entry: ServerEntry, replace: boolean): { changed: boolean; backup?: string; message: string } {
  // A link is written through, not replaced; one that leads nowhere is refused
  const isLink = fs.lstatSync(given, { throwIfNoEntry: false })?.isSymbolicLink() === true;
  if (isLink && !fs.existsSync(given)) throw new Error(`${given} is a link to a file that does not exist, so it was not changed.`);
  const file = isLink ? fs.realpathSync(given) : given;
  let config: Record<string, unknown> = {};
  const exists = fs.existsSync(file);
  if (exists) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      throw new Error(`${file} is not valid JSON, so it was not changed. Fix it, or add the server by hand.`);
    }
    if (!isObject(parsed) || (parsed.mcpServers !== undefined && !isObject(parsed.mcpServers))) {
      throw new Error(`${file} does not look like an MCP client configuration, so it was not changed.`);
    }
    config = parsed;
  }
  const servers = (config.mcpServers ?? {}) as Record<string, unknown>;
  const current = servers[SERVER_INFO.name];
  const same = isObject(current) && current.command === entry.command && JSON.stringify(current.args) === JSON.stringify(entry.args);
  if (same) return { changed: false, message: `${file} already has this server.` };
  if (current !== undefined && !replace) {
    return { changed: false, message: `${file} already has a different server named ${SERVER_INFO.name}; run again with --replace to point it here.` };
  }

  const updated = {
    ...config,
    mcpServers: { ...servers, [SERVER_INFO.name]: { ...(isObject(current) ? current : {}), ...entry } }
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let backup: string | undefined;
  if (exists) {
    backup = `${file}.before-rew-mcp-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
  }
  const partial = `${file}.${randomUUID()}.partial`;
  try {
    fs.writeFileSync(partial, `${JSON.stringify(updated, null, 2)}\n`, { flag: 'wx', ...(exists && { mode: fs.statSync(file).mode & 0o777 }) });
    fs.renameSync(partial, file);
  } catch (error) {
    fs.rmSync(partial, { force: true });
    throw error;
  }
  return { changed: true, ...(backup !== undefined && { backup }), message: `Added ${SERVER_INFO.name} to ${file}. Restart the client.` };
}

function shellQuoted(text: string): string {
  return /^[\w./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`;
}

/** Print how to add the server, or write it with `--write`; returns the exit code. */
export function init(args: string[], print: (line: string) => void = printLine): number {
  const flags = new Set<string>();
  let configFile: string | undefined;
  let problem: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--config') {
      const value = args[++i];
      if (configFile !== undefined) problem = '--config is given twice';
      else if (value === undefined || value.startsWith('-')) problem = '--config needs a file';
      else configFile = value;
    } else if (args[i] === '--write' || args[i] === '--replace') flags.add(args[i]);
    else problem = `Unknown option: ${args[i]}`;
    if (problem !== undefined) break;
  }
  if (problem !== undefined) {
    print(problem);
    print('Usage: rew-mcp init [--write] [--replace] [--config <file>]');
    return 1;
  }
  // The Node that runs this, so a client that does not see the shell's PATH still finds it
  const entry: ServerEntry = { command: nodeCommand(), args: [entryFile()] };

  if (!flags.has('--write')) {
    print('Claude Code:');
    print(`  claude mcp add ${SERVER_INFO.name} -- ${shellQuoted(entry.command)} ${shellQuoted(entry.args[0])}`);
    print('');
    print('Claude Desktop, Cursor and other clients, in their MCP configuration:');
    print(JSON.stringify({ mcpServers: { [SERVER_INFO.name]: entry } }, null, 2));
    print('');
    print('Or let this add it to Claude Desktop (a backup is kept): rew-mcp init --write');
    return 0;
  }
  const file = configFile ?? claudeDesktopConfigPath();
  if (file === undefined) {
    print('Claude Desktop keeps no known configuration file on this system. Give one with --config <file>.');
    return 1;
  }
  try {
    const result = writeConfig(file, entry, flags.has('--replace'));
    print(result.message);
    if (result.backup !== undefined) print(`Backup: ${result.backup}`);
    return 0;
  } catch (error) {
    print(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
