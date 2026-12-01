/**
 * What the panels of the page share: the measurements the server holds and
 * what the chart shows. `main.ts` implements it.
 */

import { h } from './dom.js';
import type { RoomChoice } from './room-panel.js';
import type { DemoRoomView, SpeakerId, ToolOutcome, WebMeasurement } from './wire.js';

export interface App {
  /** The measurements the server held when it was last asked. */
  measurements(): WebMeasurement[];
  rewConnected(): boolean;
  /** Ask the server again now; then put these measurements on the chart. */
  refresh(show?: string[]): Promise<void>;
  /** Which curve colour a measurement has, in the list and on the chart. */
  colourOf(measurementId: string): number;
  isShown(measurementId: string): boolean;
  setShown(measurementId: string, shown: boolean): void;
  /** Draw these measurements and no others: a comparison of exactly these. */
  showOnly(measurementIds: string[]): void;
  /** Point a frequency out on the chart; undefined stops pointing. `reveal` scrolls the chart into view. */
  focus(frequencyHz: number | undefined, reveal?: boolean): void;
  /** The room a checkup is given now. */
  room(): RoomChoice;
  /** The demo room was loaded: use its size and positions. */
  useDemoRoom(room: DemoRoomView['room_dimensions']): void;
}

/** The speakers a measurement can be labelled as, most usual first. */
export const SPEAKERS: Array<[SpeakerId, string]> = [
  ['L', 'Left'],
  ['R', 'Right'],
  ['Sub', 'Subwoofer'],
  ['C', 'Centre'],
  ['Combined', 'Several at once'],
  ['LFE', 'LFE'],
  ['SL', 'Side left'],
  ['SR', 'Side right'],
  ['RL', 'Rear left'],
  ['RR', 'Rear right']
];

/** How a measurement is named in a list: REW's title or the export's name, else its id. */
export function measurementName(m: WebMeasurement): string {
  return m.name ?? m.id;
}

/** A measurement in a choice: its name with its id, or the id alone when it has no name. */
export function measurementChoice(m: WebMeasurement): string {
  return m.name !== undefined ? `${m.name} [${m.id}]` : m.id;
}

/** A choice of speaker; empty until the user or the name says which. */
export function speakerSelect(chosen: SpeakerId | undefined, label: string, onChoose: (speaker: SpeakerId | undefined) => void): HTMLSelectElement {
  return h('select', {
    'aria-label': label,
    onchange: (event: Event) => {
      const value = (event.target as HTMLSelectElement).value;
      onChoose(value === '' ? undefined : (value as SpeakerId));
    }
  },
    h('option', { value: '', selected: chosen === undefined }, 'Which speaker?'),
    ...SPEAKERS.map(([id, name]) => h('option', { value: id, selected: id === chosen }, name)));
}

/** A tool's error, as the tool worded it. */
export function problemNote(outcome: Extract<ToolOutcome<unknown>, { status: 'error' }>): HTMLElement {
  return h('div', { class: 'note error', role: 'alert' },
    h('p', {}, outcome.message),
    outcome.suggestion !== undefined && h('p', { class: 'suggestion' }, outcome.suggestion));
}
