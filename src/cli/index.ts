/**
 * The command line beside the server. `rew-mcp` alone starts the MCP server on
 * stdio, which is what an MCP client runs.
 */

import { doctor } from './doctor.js';
import { init } from './init.js';
import { printLine } from './print.js';
import { web } from './web.js';

const USAGE = `rew-mcp            start the MCP server on stdio (what an MCP client runs)
rew-mcp doctor     check Node, REW and the microphone calibration; changes nothing
rew-mcp init       show how to add the server to an MCP client
                   --write adds it to Claude Desktop (--replace, --config <file>)
rew-mcp web        open the web app in your browser: measurements, response and checkup
                   (--port <n>, --no-open)`;

/** Run a command; undefined when the arguments ask for the server. */
export async function runCommand(args: string[]): Promise<number | undefined> {
  const [command, ...rest] = args;
  switch (command) {
    case undefined:
      return undefined;
    case 'doctor':
      return doctor();
    case 'init':
      return init(rest);
    case 'web':
      return web(rest);
    case 'help':
    case '--help':
    case '-h':
      printLine(USAGE);
      return 0;
    default:
      console.error(`Unknown command: ${command}\n${USAGE}`);
      return 1;
  }
}
