/**
 * What the page reads out of a file name or a REW title. No DOM, so it is
 * tested directly.
 */

import type { SpeakerId } from './wire.js';

/** Which speaker a file or REW title names, when it clearly names one. Nothing is loaded on a guess the user did not see. */
export function guessSpeaker(name: string): SpeakerId | undefined {
  const words = name.toLowerCase().replace(/\.[a-z0-9]+$/, '').split(/[^a-z0-9]+/).filter(Boolean);
  const has = (...candidates: string[]): boolean => candidates.some(c => words.includes(c));
  const sub = has('sub', 'subwoofer', 'lfe', 'sw');
  const left = has('left', 'l');
  const right = has('right', 'r');
  if ([sub, left, right].filter(Boolean).length !== 1) return undefined;
  return sub ? 'Sub' : left ? 'L' : 'R';
}

/** A measurement condition the server accepts (letters, digits, underscores), from any name. */
export function conditionFrom(name: string, fallback: string): string {
  const condition = name.replace(/\.[A-Za-z0-9]+$/, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40).toLowerCase();
  return condition || fallback;
}
