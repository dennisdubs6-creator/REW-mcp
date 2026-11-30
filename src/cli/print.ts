/** One line on standard output. The server itself never writes there: it is the MCP transport. */
export function printLine(line: string): void {
  process.stdout.write(`${line}\n`);
}
