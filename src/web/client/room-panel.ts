/**
 * The room: typed once and kept in this browser, taken from the demo room, or
 * a layout saved in the room notebook. A plan shows where things are, and a
 * typed position can be dragged on it.
 */

import { fill, h, svg } from './dom.js';
import {
  ROOM_POINTS,
  ROOM_POINT_LABELS,
  clampToRoom,
  defaultPoint,
  describeRoom,
  emptyRoom,
  planOf,
  planOfTyped,
  readRoom,
  typedNumber,
  type PlanRoom,
  type RoomPointKey,
  type TypedRoom
} from './room-model.js';
import type { RoomInput, WebLayout, WebLayouts } from './wire.js';

/** What a tool call is given as `room_dimensions`. */
export type RoomArgument = RoomInput | { saved: string; unmoved?: true };

export type RoomChoice =
  | { status: 'none' }
  | { status: 'ready'; argument: RoomArgument; description: string; demo: boolean }
  /** A room was chosen but cannot be sent yet: the form is not complete, or a saved layout may be out of date. */
  | { status: 'incomplete'; problems: string[] };

interface Kept {
  source: string;
  typed: TypedRoom;
  demo?: RoomInput;
}

const STORAGE_KEY = 'rew-mcp.room.v1';
const PLAN = { width: 300, height: 330, pad: 26 } as const;
const PIN_LABELS: Record<RoomPointKey, string> = { listener: 'Mic', L: 'L', R: 'R', Sub: 'Sub' };

/** What was kept in this browser, when it still has the shape this page writes. */
function load(): Kept {
  const fresh: Kept = { source: 'none', typed: emptyRoom() };
  try {
    const kept = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<Kept> | null;
    if (!kept || typeof kept.source !== 'string' || typeof kept.typed !== 'object' || kept.typed === null) return fresh;
    const typed = emptyRoom();
    const from = kept.typed as Partial<TypedRoom>;
    typed.unit = from.unit === 'ft' ? 'ft' : 'm';
    for (const key of ['length', 'width', 'height'] as const) if (typeof from[key] === 'string') typed[key] = from[key];
    for (const key of ROOM_POINTS) {
      const point = from.points?.[key];
      for (const axis of ['from_left', 'from_front', 'from_floor'] as const) {
        if (typeof point?.[axis] === 'string') typed.points[key][axis] = point[axis];
      }
    }
    return { source: kept.source, typed, ...(kept.demo && { demo: kept.demo }) };
  } catch {
    return fresh;
  }
}

export class RoomPanel {
  readonly element = h('section', { class: 'card' });
  /** Called whenever the room a checkup would use changes. */
  onChange: () => void = () => undefined;

  private kept = load();
  private layouts: WebLayouts = { notebook: 'off', layouts: [] };
  /** Rooms whose logged changes the user said moved nothing. */
  private readonly unmoved = new Set<string>();
  private readonly plan = h('div', { class: 'plan' });
  private readonly problems = h('div', {});

  constructor() {
    this.render();
  }

  /** The room a checkup is given now. */
  choice(): RoomChoice {
    const { source, typed, demo } = this.kept;
    if (source === 'demo' && demo) {
      return { status: 'ready', argument: demo, description: `the demo room, ${describeRoom(demo)}`, demo: true };
    }
    const saved = this.savedLayout();
    if (saved && saved.changes_since.length > 0 && !this.unmoved.has(saved.room)) {
      // The server refuses it too; said here in words for the person at the page
      return {
        status: 'incomplete',
        problems: [`Changes were logged after the layout "${saved.room}" was saved. Under Room, tick that none of them moved a speaker, the microphone or a surface, or choose another room.`]
      };
    }
    if (saved) {
      return {
        status: 'ready',
        argument: { saved: saved.room, ...(this.unmoved.has(saved.room) && { unmoved: true as const }) },
        description: `the saved layout "${saved.room}", ${describeRoom(saved.layout)}`,
        demo: false
      };
    }
    if (source !== 'typed') return { status: 'none' };
    const reading = readRoom(typed);
    if (reading.status === 'empty') return { status: 'none' };
    if (reading.status === 'incomplete') return reading;
    return { status: 'ready', argument: reading.room, description: describeRoom(reading.room), demo: false };
  }

  /** The demo room was loaded: its size and positions become the room in use. */
  useDemo(room: RoomInput): void {
    this.kept.demo = room;
    this.kept.source = 'demo';
    this.changed();
    this.render();
  }

  setLayouts(layouts: WebLayouts): void {
    this.layouts = layouts;
    this.render();
    this.onChange();
  }

  private savedLayout(): WebLayout | undefined {
    const { source } = this.kept;
    return source.startsWith('saved:') ? this.layouts.layouts.find(l => l.room === source.slice('saved:'.length)) : undefined;
  }

  private changed(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.kept));
    } catch {
      // Without storage the room lasts as long as the page
    }
    this.onChange();
  }

  private render(): void {
    const { source, demo } = this.kept;
    const sources: Array<[string, string]> = [['none', 'No room given'], ['typed', 'Typed here']];
    if (demo) sources.push(['demo', 'The demo room']);
    for (const layout of this.layouts.layouts) sources.push([`saved:${layout.room}`, `Saved layout: ${layout.room}`]);
    // A source that is gone (a layout no longer saved) falls back to no room
    const current = sources.some(([value]) => value === source) ? source : 'none';

    const select = h('select', {
      id: 'room-source',
      onchange: (event: Event) => {
        this.kept.source = (event.target as HTMLSelectElement).value;
        this.changed();
        this.render();
      }
    }, ...sources.map(([value, label]) => h('option', { value, selected: value === current }, label)));

    const body: Array<Node | string | false> = [
      h('h2', {}, 'Room'),
      h('div', { class: 'field' }, h('label', { for: 'room-source' }, 'Room used for the checkup'), select)
    ];
    if (current === 'none') {
      body.push(h('p', { class: 'hint' },
        'Without the room, causes are graded from the measurement alone. With its size and the speaker and microphone positions, nulls are checked against the walls that predict them.'));
    }
    if (current === 'typed') body.push(this.form());
    const saved = current.startsWith('saved:') ? this.savedLayout() : undefined;
    if (saved) body.push(...this.savedNotes(saved));
    if (current === 'demo' && demo) {
      body.push(h('p', { class: 'hint' }, `Computed, not a real room: ${describeRoom(demo)}. Use it only with the demo measurements.`));
    }
    if (this.layouts.notebook === 'unusable' || this.layouts.problem) {
      body.push(h('p', { class: 'note warn' }, `Room notebook: ${this.layouts.problem ?? 'it could not be read'}`));
    }
    body.push(this.problems, this.plan);
    fill(this.element, ...body);
    this.drawPlan();
  }

  private savedNotes(saved: WebLayout): HTMLElement[] {
    const notes = [h('p', { class: 'hint' },
      `Saved ${saved.saved_at.slice(0, 10)} in the room notebook${saved.source === 'room_scan' ? ', from a room scan' : ''}: ${describeRoom(saved.layout)}.`)];
    if (saved.changes_since.length > 0) {
      notes.push(h('div', { class: 'note warn' },
        h('p', {}, 'Logged after it was saved:'),
        h('ul', {}, ...saved.changes_since.map(change => h('li', {}, change))),
        h('label', { class: 'check' },
          h('input', {
            type: 'checkbox',
            checked: this.unmoved.has(saved.room),
            onchange: (event: Event) => {
              if ((event.target as HTMLInputElement).checked) this.unmoved.add(saved.room);
              else this.unmoved.delete(saved.room);
              this.onChange();
            }
          }),
          'None of these moved a speaker, the microphone or a surface')));
    }
    return notes;
  }

  private form(): HTMLElement {
    const { typed } = this.kept;
    const number = (value: string, label: string, set: (text: string) => void): HTMLInputElement =>
      h('input', {
        type: 'text',
        inputmode: 'decimal',
        value,
        'aria-label': label,
        oninput: (event: Event) => {
          set((event.target as HTMLInputElement).value);
          this.changed();
          this.drawPlan();
        }
      });
    const unit = h('select', {
      'aria-label': 'Unit',
      onchange: (event: Event) => {
        typed.unit = (event.target as HTMLSelectElement).value === 'ft' ? 'ft' : 'm';
        this.changed();
        this.render();
      }
    }, h('option', { value: 'm', selected: typed.unit === 'm' }, 'metres'), h('option', { value: 'ft', selected: typed.unit === 'ft' }, 'feet'));

    const size = h('div', { class: 'grid3' },
      h('label', {}, 'Length', number(typed.length, 'Room length, front to rear', text => { typed.length = text; })),
      h('label', {}, 'Width', number(typed.width, 'Room width, left to right', text => { typed.width = text; })),
      h('label', {}, 'Height', number(typed.height, 'Room height', text => { typed.height = text; })));

    const rows = ROOM_POINTS.map(key => {
      const point = typed.points[key];
      const label = ROOM_POINT_LABELS[key];
      const empty = point.from_left === '' && point.from_front === '' && point.from_floor === '';
      return h('tr', {},
        h('th', { scope: 'row' }, label),
        h('td', {}, number(point.from_left, `${label}: distance from the left wall`, text => { point.from_left = text; })),
        h('td', {}, number(point.from_front, `${label}: distance from the front wall`, text => { point.from_front = text; })),
        h('td', {}, number(point.from_floor, `${label}: height above the floor`, text => { point.from_floor = text; })),
        h('td', {}, empty && h('button', { class: 'btn small', type: 'button', title: `Put the ${label.toLowerCase()} on the plan, then drag it`, onclick: () => this.place(key) }, 'Place')));
    });

    return h('div', { class: 'room-form' },
      h('div', { class: 'field' }, h('label', {}, 'Unit'), unit),
      size,
      h('table', { class: 'points' },
        h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'From left'), h('th', {}, 'From front'), h('th', {}, 'Height'), h('th', {}, ''))),
        h('tbody', {}, ...rows)),
      h('p', { class: 'hint' },
        'Length runs from the wall behind the speakers to the rear; left is your left as you face the speakers. Positions are optional: the woofer of each speaker and the microphone tip. Kept in this browser only.'));
  }

  /** Put a point at a usual place, to be dragged to where it is. */
  private place(key: RoomPointKey): void {
    const { typed } = this.kept;
    const row = typed.points[key];
    if (row.from_left !== '' || row.from_front !== '' || row.from_floor !== '') {
      // Typed since the button was drawn: what was typed stays
      this.render();
      return;
    }
    const length = typedNumber(typed.length);
    const width = typedNumber(typed.width);
    if (length === undefined || width === undefined || length <= 0 || width <= 0) {
      fill(this.problems, h('p', { class: 'note warn' }, 'Give the length and the width first: the plan is drawn from them.'));
      return;
    }
    const point = defaultPoint(key, { length, width, unit: typed.unit });
    typed.points[key] = { from_left: String(point.from_left), from_front: String(point.from_front), from_floor: String(point.from_floor) };
    this.changed();
    this.render();
  }

  /** The room from above: front wall at the top, as the listener faces it. */
  private drawPlan(): void {
    const { source, typed, demo } = this.kept;
    fill(this.problems);
    let room: PlanRoom | undefined;
    const draggable = source === 'typed';
    if (source === 'demo') room = demo && planOf(demo);
    else if (source === 'typed') {
      room = planOfTyped(typed);
      const reading = readRoom(typed);
      if (reading.status === 'incomplete') {
        fill(this.problems, h('ul', { class: 'note warn' }, ...reading.problems.map(problem => h('li', {}, problem))));
      }
    } else {
      const saved = this.savedLayout();
      room = saved && planOf(saved.layout);
    }

    if (!room) {
      fill(this.plan);
      return;
    }
    const scale = Math.min((PLAN.width - 2 * PLAN.pad) / room.width, (PLAN.height - 2 * PLAN.pad) / room.length);
    const left = (PLAN.width - room.width * scale) / 2;
    const top = PLAN.pad;
    const x = (fromLeft: number): number => left + fromLeft * scale;
    const y = (fromFront: number): number => top + fromFront * scale;
    const height = room.length * scale + 2 * PLAN.pad;

    const root = svg('svg', {
      viewBox: `0 0 ${PLAN.width} ${height.toFixed(0)}`,
      role: 'img',
      'aria-label': `Plan of the room, ${room.length} by ${room.width} ${room.unit}`
    },
      svg('text', { class: 'plan-label', x: PLAN.width / 2, y: top - 9, 'text-anchor': 'middle' }, `front · ${room.width} ${room.unit} wide`),
      svg('text', { class: 'plan-label', x: PLAN.width / 2, y: top + room.length * scale + 17, 'text-anchor': 'middle' }, `rear · ${room.length} ${room.unit} long`),
      svg('rect', { class: 'plan-room', x: left, y: top, width: room.width * scale, height: room.length * scale }));

    // Scanned surfaces that stand up: seen from above, a wall or panel is a line
    for (const surface of room.surfaces ?? []) {
      const heights = surface.corners.map(c => c.from_floor);
      if (Math.max(...heights) - Math.min(...heights) < 0.05 * (room.height || 1)) continue;
      root.append(svg('polygon', {
        class: `plan-surface${surface.partial ? ' partial' : ''}`,
        points: surface.corners.map(c => `${x(c.from_left).toFixed(1)},${y(c.from_front).toFixed(1)}`).join(' ')
      }, svg('title', {}, surface.id)));
    }

    // The microphone last, so it is on top where points overlap
    for (const key of ['Sub', 'L', 'R', 'listener'] as const) {
      const point = room.points[key];
      if (!point) continue;
      const pin = svg('g', {
        class: `pin pin-${key}${draggable ? ' draggable' : ''}`,
        transform: `translate(${x(point.from_left).toFixed(1)} ${y(point.from_front).toFixed(1)})`
      },
        svg('title', {}, `${ROOM_POINT_LABELS[key]}: ${point.from_left} from the left, ${point.from_front} from the front, ${point.from_floor} high (${room.unit})`),
        key === 'listener' ? svg('circle', { r: 11 }) : svg('rect', { x: -11, y: -9, width: 22, height: 18, rx: 4 }),
        svg('text', { y: 4, 'text-anchor': 'middle' }, PIN_LABELS[key]));
      if (draggable) this.drag(pin, key, root, { left, top, scale, width: room.width, length: room.length });
      root.append(pin);
    }
    fill(this.plan, root);
  }

  private drag(pin: SVGGElement, key: RoomPointKey, root: SVGSVGElement, frame: { left: number; top: number; scale: number; width: number; length: number }): void {
    const { typed } = this.kept;
    let dragging = false;
    pin.addEventListener('pointerdown', event => {
      dragging = true;
      pin.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    pin.addEventListener('pointermove', event => {
      if (!dragging) return;
      const bounds = root.getBoundingClientRect();
      // The drawing is scaled to its box: screen pixels back to plan units
      const unitPerPixel = PLAN.width / bounds.width;
      const fromLeft = clampToRoom(((event.clientX - bounds.left) * unitPerPixel - frame.left) / frame.scale, frame.width, typed.unit);
      const fromFront = clampToRoom(((event.clientY - bounds.top) * unitPerPixel - frame.top) / frame.scale, frame.length, typed.unit);
      typed.points[key].from_left = String(fromLeft);
      typed.points[key].from_front = String(fromFront);
      pin.setAttribute('transform', `translate(${(frame.left + fromLeft * frame.scale).toFixed(1)} ${(frame.top + fromFront * frame.scale).toFixed(1)})`);
    });
    const finish = (): void => {
      if (!dragging) return;
      dragging = false;
      this.changed();
      // The form shows the numbers the drag ended on
      this.render();
    };
    pin.addEventListener('pointerup', finish);
    pin.addEventListener('pointercancel', finish);
  }
}
