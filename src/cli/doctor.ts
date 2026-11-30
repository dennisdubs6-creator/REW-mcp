/**
 * `rew-mcp doctor`: what works on this computer and what to do about what does
 * not. Reads only: it sends REW nothing but GETs, plays nothing and changes
 * nothing.
 */

import * as fs from 'node:fs';
import { REWApiClient, type REWApiConfig } from '../api/rew-client.js';
import { NOTEBOOK_DIR_ENV, NotebookError, notebookRoot } from '../notebook/notebook.js';
import { SERVER_INFO } from '../server.js';
import { printLine } from './print.js';

/** Oldest Node the server runs on (package.json `engines`). */
const MIN_NODE_MAJOR = 20;

export interface Check {
  /** `fail` stops measuring; `warn` limits what can be claimed or done; `info` is neither. */
  status: 'ok' | 'info' | 'warn' | 'fail';
  what: string;
  /** What to do, when something is to be done. */
  fix?: string;
}

async function tryRead<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch {
    return undefined;
  }
}

function checkNotebook(): Check {
  let dir: string;
  try {
    dir = notebookRoot();
  } catch (error) {
    if (error instanceof NotebookError && error.problem === 'notebook_disabled') {
      return { status: 'info', what: `Room notebook: off (set ${NOTEBOOK_DIR_ENV} to keep rooms across restarts)` };
    }
    return { status: 'warn', what: `Room notebook: ${error instanceof Error ? error.message : String(error)}`, fix: 'Set it to an absolute path' };
  }
  if (!fs.existsSync(dir)) return { status: 'info', what: `Room notebook: ${dir} (created when something is saved)` };
  try {
    if (!fs.statSync(dir).isDirectory()) return { status: 'warn', what: `Room notebook: ${dir} is not a directory`, fix: 'Choose a directory you own' };
    fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK);
    return { status: 'ok', what: `Room notebook: ${dir}` };
  } catch {
    return { status: 'warn', what: `Room notebook: ${dir} cannot be read and written`, fix: 'Choose a directory you own' };
  }
}

/** Every check, in the order to fix them. */
export async function runChecks(api: Partial<REWApiConfig> = {}): Promise<Check[]> {
  const checks: Check[] = [];
  const node = Number(process.versions.node.split('.')[0]);
  checks.push(node >= MIN_NODE_MAJOR
    ? { status: 'ok', what: `Node.js ${process.versions.node}` }
    : { status: 'fail', what: `Node.js ${process.versions.node} is too old`, fix: `Install Node.js ${MIN_NODE_MAJOR} or newer` });
  checks.push({ status: 'ok', what: `rew-mcp server ${SERVER_INFO.version}` });
  checks.push(checkNotebook());

  const client = new REWApiClient({ timeout: 5000, ...api });
  const connection = await client.connect();
  if (!connection.connected) {
    checks.push({
      status: 'fail',
      what: `REW does not answer (${connection.error_message ?? 'no connection'})`,
      fix: 'Start REW, then Preferences → API → Start server (or launch REW with -api). Without REW you can still try rew_demo_room, or load text exports'
    });
    return checks;
  }
  checks.push({ status: 'ok', what: `REW ${connection.rew_version ?? '(version not reported)'} answers, ${connection.measurements_available} measurement(s) loaded` });
  checks.push({ status: 'info', what: 'REW Pro: the API does not say. Not needed: rew_api_capture works with sweeps you start in REW' });

  const driver = await tryRead(() => client.getAudioDriver());
  const input = driver?.toLowerCase() === 'java' ? await tryRead(() => client.getJavaInputDevice()) : undefined;
  if (input) checks.push({ status: 'info', what: `Input device in REW: ${input} (check that it is the measurement microphone)` });
  else if (driver) checks.push({ status: 'info', what: `Audio driver in REW: ${driver} (its devices are set in REW)` });

  const calibration = (await tryRead(() => client.getInputCalibration()))?.calDataAllInputs?.calFilePath;
  checks.push(calibration !== undefined && calibration.trim() !== '' && !/^no cal file$/i.test(calibration.trim())
    ? { status: 'ok', what: 'A microphone calibration file is set in REW' }
    : {
        status: 'warn',
        what: 'No microphone calibration file found in REW for all inputs',
        fix: 'Load the file for your microphone in REW (Preferences → Cal files), unless it is set per input. Without one, tonal balance is uncertain'
      });
  return checks;
}

const MARKS: Record<Check['status'], string> = { ok: 'ok   ', info: '-    ', warn: 'warn ', fail: 'FAIL ' };

/** Print the checks; the exit code is 1 when one failed. */
export async function doctor(print: (line: string) => void = printLine, api?: Partial<REWApiConfig>): Promise<number> {
  const checks = await runChecks(api);
  for (const { status, what, fix } of checks) {
    print(`${MARKS[status]}${what}`);
    if (fix) print(`     → ${fix}`);
  }
  return checks.some(c => c.status === 'fail') ? 1 : 0;
}
