import { describe, expect, it } from 'vitest';
import { parseArgs } from './args.js';

const argv = (...args: string[]): string[] => ['node', 'rew-mcp-tui', ...args];

describe('TUI arguments', () => {
  it('connects to the port the bridge listens on by default', () => {
    expect(parseArgs(argv(), {})).toEqual({ host: 'localhost', port: 52380, help: false });
  });

  it('follows REW_TUI_PORT, as the bridge does', () => {
    expect(parseArgs(argv(), { REW_TUI_PORT: '53000' }).port).toBe(53000);
  });

  it.each(['', ' ', 'abc', '0', '70000', '53000x'])('falls back to the default port when REW_TUI_PORT is %j', value => {
    expect(parseArgs(argv(), { REW_TUI_PORT: value }).port).toBe(52380);
  });

  it.each([[['--port', '53001']], [['--port=53001']]])('lets %j override REW_TUI_PORT', args => {
    expect(parseArgs(argv(...args), { REW_TUI_PORT: '53000' }).port).toBe(53001);
  });
});
