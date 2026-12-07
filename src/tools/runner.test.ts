/**
 * Unit tests for the tool runner: input parsing, connection check, error envelope
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { z } from 'zod';
import { REWApiError } from '../api/rew-api-error.js';
import { setActiveConnection } from '../api/connection.js';
import { tuiEventBus } from '../events/index.js';
import { defineRewTool, defineTool, runTool } from './runner.js';
import { fakeClient } from './fake-client.js';

const meta = {
  name: 'rew_test',
  title: 'Test',
  description: 'Test tool',
  inputSchema: z.object({
    level: z.number().min(0).default(3),
    options: z.object({ mode: z.enum(['a', 'b']) }).optional()
  })
};

describe('runTool', () => {
  afterEach(() => {
    setActiveConnection(null);
    vi.restoreAllMocks();
  });

  it('passes parsed input, with defaults applied, to the handler', async () => {
    const tool = defineTool({ ...meta, handler: async input => ({ status: 'success', data: input.level }) });

    expect(await runTool(tool, {})).toEqual({ status: 'success', data: 3 });
  });

  it('returns validation_error naming the field for invalid input', async () => {
    const handler = vi.fn();
    const tool = defineTool({ ...meta, handler });

    const result = await runTool(tool, { level: -1, options: { mode: 'c' } });

    expect(result.status).toBe('error');
    expect(result.error_type).toBe('validation_error');
    expect(result.message).toContain('level: ');
    expect(result.message).toContain('options.mode: ');
    expect(result.suggestion).toBe('Check input parameters');
    expect(handler).not.toHaveBeenCalled();
  });

  it('returns validation_error when arguments are missing entirely', async () => {
    const tool = defineTool({ ...meta, handler: vi.fn() });

    const result = await runTool(tool, undefined);

    expect(result.error_type).toBe('validation_error');
    expect(result.message).toBe('Invalid input: Required');
  });

  describe('REW tools', () => {
    const handler = vi.fn(async () => ({ status: 'success' as const, data: 'ok' }));
    const tool = defineRewTool({ ...meta, handler });

    afterEach(() => handler.mockClear());

    it('returns connection_error when there is no client', async () => {
      const result = await runTool(tool, {}, null);

      expect(result).toEqual({
        status: 'error',
        error_type: 'connection_error',
        message: 'Not connected to REW API. Use rew_api_connect first.',
        suggestion: 'Call rew_api_connect to establish connection'
      });
      expect(handler).not.toHaveBeenCalled();
    });

    it('returns connection_error when the client is not connected', async () => {
      const result = await runTool(tool, {}, fakeClient({ isConnected: () => false }));

      expect(result.error_type).toBe('connection_error');
      expect(handler).not.toHaveBeenCalled();
    });

    it('reports invalid input before a missing connection', async () => {
      const result = await runTool(tool, { level: 'loud' }, null);

      expect(result.error_type).toBe('validation_error');
    });

    it('hands the handler the given client', async () => {
      const client = fakeClient({});

      await runTool(tool, {}, client);

      expect(handler).toHaveBeenCalledWith({ level: 3 }, client);
    });

    it('uses the active connection when no client is given', async () => {
      const client = fakeClient({});
      setActiveConnection(client);

      await runTool(tool, {});

      expect(handler).toHaveBeenCalledWith({ level: 3 }, client);
    });
  });

  describe('thrown errors', () => {
    const failingTool = (error: unknown) =>
      defineTool({ ...meta, handler: async () => { throw error; } });

    it.each([
      ['NOT_FOUND', 404, 'Check REW application for errors'],
      ['CONNECTION_REFUSED', 0, 'Ensure REW is running with API enabled. Check Preferences → API → Start'],
      ['TIMEOUT', 0, 'REW took too long to respond. Check if REW is busy or frozen'],
      ['INTERNAL_ERROR', 500, 'Check REW application for errors'],
      ['INVALID_RESPONSE', 200, 'Check REW application for errors']
    ] as const)('maps REWApiError %s to a typed error', async (code, httpStatus, suggestion) => {
      const result = await runTool(failingTool(new REWApiError('boom', code, httpStatus)), {});

      expect(result).toEqual({ status: 'error', error_type: code.toLowerCase(), message: 'boom', suggestion });
    });

    it('emits health:api_error for a REWApiError', async () => {
      const emit = vi.spyOn(tuiEventBus, 'emit');

      await runTool(failingTool(new REWApiError('boom', 'TIMEOUT', 0)), {});

      expect(emit).toHaveBeenCalledWith('health:api_error', { code: 'TIMEOUT', httpStatus: 0, message: 'boom' });
    });

    it('maps any other Error to internal_error', async () => {
      const result = await runTool(failingTool(new Error('Unexpected')), {});

      expect(result).toEqual({
        status: 'error',
        error_type: 'internal_error',
        message: 'Unexpected',
        suggestion: 'Check server logs for details'
      });
    });

    it('maps a non-Error thrown value to internal_error', async () => {
      const result = await runTool(failingTool('string error'), {});

      expect(result.error_type).toBe('internal_error');
      expect(result.message).toBe('Unknown error occurred');
    });
  });
});
