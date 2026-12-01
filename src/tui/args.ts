import { bridgePortFromEnv } from '../bridge/port.js';

/** Read the command line; without `--port`, the port is the one the bridge takes from `REW_TUI_PORT`. */
export function parseArgs(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env
): { host: string; port: number; help: boolean } {
  let host = 'localhost';
  let port = bridgePortFromEnv(env);
  let help = false;

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--host' && i + 1 < argv.length) {
      host = argv[++i]!;
    } else if (arg?.startsWith('--host=')) {
      host = arg.slice('--host='.length);
    } else if (arg === '--port' && i + 1 < argv.length) {
      port = Number(argv[++i]);
    } else if (arg?.startsWith('--port=')) {
      port = Number(arg.slice('--port='.length));
    }
  }

  return { host, port, help };
}
