/**
 * `rew-mcp web`: the web app on its own, without an MCP client. It holds its
 * own measurements, apart from any assistant; to share them with one, set
 * `REW_WEB_PORT` in the MCP server's environment instead.
 */

import { spawn } from 'node:child_process';
import { DEFAULT_WEB_PORT, WEB_PORT_ENV, startWebServer, webPortFromEnv } from '../web/server.js';
import { printLine } from './print.js';

const USAGE = `rew-mcp web        open the web app in your browser (127.0.0.1 only)
                   --port <n>   port to listen on (default ${DEFAULT_WEB_PORT}, or ${WEB_PORT_ENV})
                   --no-open    print the address and do not open a browser`;

export interface WebCommandOptions {
  /** Opens the address; default the system's browser. */
  open?: (url: string) => void;
  /** Resolves when the web app should stop; default Ctrl+C or a termination signal. */
  until?: Promise<void>;
  print?: (line: string) => void;
}

/** Open an address with the system's default browser. A failure is not an error: the address was printed. */
function openInBrowser(url: string): void {
  const [command, args]: [string, string[]] =
    process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : ['xdg-open', [url]];
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // Nothing to open it with
  }
}

function interrupted(): Promise<void> {
  return new Promise(resolve => {
    process.once('SIGINT', () => resolve());
    process.once('SIGTERM', () => resolve());
  });
}

/** Run the web app until it is stopped; the exit code. */
export async function web(args: string[], options: WebCommandOptions = {}): Promise<number> {
  const print = options.print ?? printLine;
  let port: number | undefined;
  let open = true;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--no-open') open = false;
    else if (arg === '--help' || arg === '-h') {
      print(USAGE);
      return 0;
    } else if (arg === '--port' || arg.startsWith('--port=')) {
      const value = arg === '--port' ? args[++i] : arg.slice('--port='.length);
      port = Number(value);
      if (value === undefined || value === '' || !Number.isInteger(port) || port < 0 || port > 65535) {
        console.error(`--port needs a port number, not "${value ?? ''}"\n${USAGE}`);
        return 1;
      }
    } else {
      console.error(`Unknown option: ${arg}\n${USAGE}`);
      return 1;
    }
  }
  if (port === undefined) {
    const fromEnv = webPortFromEnv();
    if (typeof fromEnv === 'object') {
      console.error(fromEnv.problem);
      return 1;
    }
    port = fromEnv ?? DEFAULT_WEB_PORT;
  }

  let server;
  try {
    server = await startWebServer({ port });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  print(`REW MCP web app: ${server.url}`);
  print('On this computer only. It holds its own measurements, apart from any assistant. Ctrl+C stops it.');
  if (open) (options.open ?? openInBrowser)(server.url);
  await (options.until ?? interrupted());
  await server.close();
  return 0;
}
