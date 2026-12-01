import { describe, expect, it } from 'vitest';
import { callTool } from './index.js';

describe('callTool', () => {
  it.each(['constructor', 'toString', 'hasOwnProperty', '__proto__', 'no_such_tool'])('knows no tool called %s', async name => {
    expect(await callTool(name, {})).toBeUndefined();
  });
});
