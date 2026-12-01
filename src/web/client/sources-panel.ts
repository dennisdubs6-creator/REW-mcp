/**
 * Where measurements come from: REW itself, a REW text export, or the demo
 * room. Each is loaded only with the speaker the user chose or confirmed.
 */

import { callTool } from './api.js';
import { problemNote, speakerSelect, type App } from './app.js';
import { fill, h } from './dom.js';
import { conditionFrom, guessSpeaker } from './naming.js';
import type { ConnectView, DemoRoomView, LoadedView, RewListView, SpeakerId, ToolOutcome } from './wire.js';

/** A file larger than this is not sent: the server refuses 32 MB. */
const MAX_FILE_BYTES = 30 * 1024 * 1024;

interface PendingFile {
  name: string;
  text: string;
  speaker: SpeakerId | undefined;
  problem?: Extract<ToolOutcome<unknown>, { status: 'error' }>;
}

type RewItem = RewListView['measurements'][number];

export class SourcesPanel {
  readonly element = h('section', { class: 'card' });

  private readonly rew = h('div', { class: 'source' });
  private readonly files = h('div', { class: 'source' });
  private readonly demo = h('div', { class: 'source' });

  private rewVersion: string | undefined;
  private rewList: RewItem[] | undefined;
  private rewProblem: Extract<ToolOutcome<unknown>, { status: 'error' }> | undefined;
  private rewBusy = false;
  /** The speaker chosen for each REW measurement, by its UUID. */
  private readonly rewSpeakers = new Map<string, SpeakerId | undefined>();
  private pending: PendingFile[] = [];
  private fileProblem: string | undefined;
  private demoProblem: Extract<ToolOutcome<unknown>, { status: 'error' }> | undefined;
  private demoBusy = false;
  private demoTreatment: 'none' | 'treated' = 'none';

  constructor(private readonly app: App) {
    fill(this.element, h('h2', {}, 'Get measurements'), this.rew, this.files, this.demo);
    this.element.addEventListener('dragover', event => event.preventDefault());
    this.element.addEventListener('drop', event => {
      event.preventDefault();
      if (event.dataTransfer?.files.length) void this.addFiles(event.dataTransfer.files);
    });
    this.render();
  }

  /** Draw again after the server's measurements or its REW connection changed. */
  render(): void {
    this.renderRew();
    this.renderFiles();
    this.renderDemo();
  }

  // ---- REW ----

  private renderRew(): void {
    const connected = this.app.rewConnected();
    const parts: Array<Node | false | undefined> = [h('h3', {}, 'From REW')];
    if (!connected) {
      parts.push(
        h('p', { class: 'hint' }, 'Measure in REW as usual, then load the measurements here. REW’s API must be on: Preferences → API → Start server.'),
        h('button', { class: 'btn', type: 'button', disabled: this.rewBusy, onclick: () => void this.connect() }, this.rewBusy ? 'Connecting…' : 'Connect to REW'));
    } else {
      parts.push(h('div', { class: 'row' },
        h('span', { class: 'status ok' }, this.rewVersion ? `REW ${this.rewVersion}` : 'REW is connected'),
        h('button', { class: 'btn small', type: 'button', disabled: this.rewBusy, onclick: () => void this.list() }, this.rewList ? 'Refresh' : 'List measurements')));
      if (this.rewList?.length === 0) parts.push(h('p', { class: 'hint' }, 'REW holds no measurement yet. Take one in REW, then refresh.'));
      if (this.rewList && this.rewList.length > 0) parts.push(this.rewTable(this.rewList));
    }
    if (this.rewProblem) parts.push(problemNote(this.rewProblem));
    fill(this.rew, ...parts);
  }

  private rewTable(list: RewItem[]): HTMLElement {
    const loaded = new Map(this.app.measurements().filter(m => m.rew_uuid).map(m => [m.rew_uuid, m.id]));
    // Newest first: the one just measured is at the top
    const rows = [...list].reverse().map(item => {
      if (!this.rewSpeakers.has(item.uuid)) this.rewSpeakers.set(item.uuid, guessSpeaker(item.name));
      const speaker = this.rewSpeakers.get(item.uuid);
      const loadedAs = loaded.get(item.uuid);
      const button = h('button', { class: 'btn small', type: 'button', disabled: speaker === undefined || this.rewBusy, onclick: () => void this.loadFromRew(item) }, loadedAs ? 'Reload' : 'Load');
      return h('li', {},
        h('div', { class: 'item-name' }, item.name || `Measurement ${item.index}`,
          !item.has_ir && h('span', { class: 'badge', title: 'REW has no impulse response for it: decay and reflections cannot be checked' }, 'no IR'),
          loadedAs !== undefined && h('span', { class: 'badge ok', title: `Loaded as ${loadedAs}` }, 'loaded')),
        h('div', { class: 'row' },
          speakerSelect(speaker, `Speaker of ${item.name}`, chosen => {
            this.rewSpeakers.set(item.uuid, chosen);
            button.disabled = chosen === undefined;
          }),
          button));
    });
    return h('ul', { class: 'items scroll' }, ...rows);
  }

  private async connect(): Promise<void> {
    this.rewBusy = true;
    this.rewProblem = undefined;
    this.renderRew();
    const outcome = await callTool<ConnectView>('rew_api_connect', {});
    this.rewBusy = false;
    if (outcome.status === 'error') {
      this.rewProblem = outcome;
      this.renderRew();
      return;
    }
    this.rewVersion = outcome.data.rew_version;
    await this.app.refresh();
    await this.list();
  }

  private async list(): Promise<void> {
    this.rewBusy = true;
    this.rewProblem = undefined;
    this.renderRew();
    const outcome = await callTool<RewListView>('rew_api_list_measurements', {});
    this.rewBusy = false;
    if (outcome.status === 'error') this.rewProblem = outcome;
    else this.rewList = outcome.data.measurements;
    this.renderRew();
  }

  private async loadFromRew(item: RewItem): Promise<void> {
    const speaker = this.rewSpeakers.get(item.uuid);
    if (speaker === undefined) return;
    this.rewBusy = true;
    this.rewProblem = undefined;
    this.renderRew();
    const outcome = await callTool<LoadedView>('rew_api_get_measurement', {
      measurement_uuid: item.uuid,
      metadata: { speaker_id: speaker, condition: conditionFrom(item.name, 'rew') }
    });
    this.rewBusy = false;
    if (outcome.status === 'error') {
      this.rewProblem = outcome;
      this.renderRew();
      return;
    }
    await this.app.refresh(outcome.data.measurement_id !== undefined ? [outcome.data.measurement_id] : []);
  }

  // ---- REW text exports ----

  private renderFiles(): void {
    const input = h('input', {
      type: 'file',
      id: 'export-files',
      class: 'visually-hidden',
      multiple: true,
      accept: '.txt,text/plain',
      onchange: (event: Event) => {
        const chosen = (event.target as HTMLInputElement).files;
        if (chosen?.length) void this.addFiles(chosen);
      }
    });
    const rows = this.pending.map(file => {
      const button = h('button', { class: 'btn small', type: 'button', disabled: file.speaker === undefined, onclick: () => void this.importFile(file) }, 'Import');
      return h('li', {},
        h('div', { class: 'item-name' }, file.name),
        h('div', { class: 'row' },
          speakerSelect(file.speaker, `Speaker of ${file.name}`, chosen => {
            file.speaker = chosen;
            button.disabled = chosen === undefined;
          }),
          button,
          h('button', { class: 'btn small quiet', type: 'button', 'aria-label': `Leave out ${file.name}`, onclick: () => {
            this.pending = this.pending.filter(p => p !== file);
            this.renderFiles();
          } }, 'Remove')),
        file.problem && problemNote(file.problem));
    });
    fill(this.files,
      h('h3', {}, 'From a REW text export'),
      h('p', { class: 'hint' }, 'In REW: File → Export → Export measurement as text (and the impulse response as text, for decay and reflections). Drop the files here, or choose them.'),
      input,
      h('label', { class: 'btn', for: 'export-files' }, 'Choose files…'),
      this.fileProblem !== undefined && h('p', { class: 'note error', role: 'alert' }, this.fileProblem),
      rows.length > 0 && h('ul', { class: 'items' }, ...rows));
  }

  private async addFiles(files: FileList): Promise<void> {
    this.fileProblem = undefined;
    for (const file of Array.from(files)) {
      if (file.size > MAX_FILE_BYTES) {
        this.fileProblem = `${file.name} is larger than 30 MB. Export a shorter impulse response window from REW, or load the measurement from REW instead.`;
        continue;
      }
      this.pending.push({ name: file.name, text: await file.text(), speaker: guessSpeaker(file.name) });
    }
    this.renderFiles();
  }

  private async importFile(file: PendingFile): Promise<void> {
    if (file.speaker === undefined) return;
    const outcome = await callTool<LoadedView>('rew_ingest_measurement', {
      file_contents: file.text,
      metadata: { speaker_id: file.speaker, condition: conditionFrom(file.name, 'imported') }
    });
    if (outcome.status === 'error') {
      file.problem = outcome;
      this.renderFiles();
      return;
    }
    this.pending = this.pending.filter(p => p !== file);
    this.renderFiles();
    await this.app.refresh(outcome.data.measurement_id !== undefined ? [outcome.data.measurement_id] : []);
  }

  // ---- Demo room ----

  private renderDemo(): void {
    fill(this.demo,
      h('h3', {}, 'The demo room'),
      h('p', { class: 'hint' }, 'No REW or microphone yet? A computed room, left and right, to try everything on. It is not a measurement of any room.'),
      h('div', { class: 'row' },
        h('select', {
          'aria-label': 'Demo room variant',
          onchange: (event: Event) => {
            this.demoTreatment = (event.target as HTMLSelectElement).value === 'treated' ? 'treated' : 'none';
          }
        },
          h('option', { value: 'none', selected: this.demoTreatment === 'none' }, 'As it is'),
          h('option', { value: 'treated', selected: this.demoTreatment === 'treated' }, 'Treated: more absorption')),
        h('button', { class: 'btn', type: 'button', disabled: this.demoBusy, onclick: () => void this.loadDemo() }, 'Load demo room')),
      this.demoProblem && problemNote(this.demoProblem));
  }

  private async loadDemo(): Promise<void> {
    this.demoBusy = true;
    this.demoProblem = undefined;
    this.renderDemo();
    const outcome = await callTool<DemoRoomView>('rew_demo_room', { treatment: this.demoTreatment });
    this.demoBusy = false;
    if (outcome.status === 'error') {
      this.demoProblem = outcome;
      this.renderDemo();
      return;
    }
    this.app.useDemoRoom(outcome.data.room_dimensions);
    this.renderDemo();
    await this.app.refresh(outcome.data.measurements.map(m => m.measurement_id));
  }
}
