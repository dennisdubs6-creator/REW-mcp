// Prototype for comparison-findings ticket 20. Throwaway; not production code.
//
// Drives REW's room simulator (/roomsim/*) on a running REW, compares its
// response with the ticket-05 room-model fixture, times each simulated
// position, then restores every /roomsim setting it read and verifies them.
//
// Only GETs anywhere, and POSTs only under /roomsim/. No measurement is
// created, deleted or played.
//
// Usage:
//   FIXTURE_DIR=<dir with compiled test-support/room-model.js> node roomsim-probe.mjs
// The fixture is compiled outside the repo with:
//   npx tsc src/test-support/room-model.ts --outDir $FIXTURE_DIR --module nodenext \
//     --moduleResolution nodenext --target es2022 --skipLibCheck
//   echo '{"type":"module"}' > $FIXTURE_DIR/package.json

import { writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = 'http://127.0.0.1:4735';
const FIXTURE_DIR = process.env.FIXTURE_DIR;
if (!FIXTURE_DIR) throw new Error('Set FIXTURE_DIR');
const fixture = await import(join(FIXTURE_DIR, 'test-support/room-model.js'));

const log = [];
const note = (...a) => { const s = a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' '); log.push(s); console.log(s); };

async function get(path) {
  const r = await fetch(BASE + path);
  const text = await r.text();
  if (!r.ok) throw new Error(`GET ${path} -> ${r.status} ${text}`);
  return JSON.parse(text);
}
async function post(path, body) {
  if (!path.startsWith('/roomsim/')) throw new Error(`Refusing to write outside /roomsim: ${path}`);
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json };
}
async function mustPost(path, body) {
  const r = await post(path, body);
  if (r.status >= 300) throw new Error(`POST ${path} ${JSON.stringify(body)} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r;
}

const measurementCount = async () => { const m = await get('/measurements'); return Array.isArray(m) ? m.length : Object.keys(m).length; };

// ---- settings snapshot ----
const SCALARS = ['room-size', 'absorptions', 'options', 'head-position', 'mic-posn-offsets', 'room-is-sealed', 'sources'];
async function snapshot() {
  const s = {};
  for (const k of SCALARS) s[k] = await get(`/roomsim/${k}`);
  s.perSource = {};
  for (const name of await get('/roomsim/source-names')) {
    s.perSource[name] = { position: await get(`/roomsim/${name}/position`), configuration: await get(`/roomsim/${name}/configuration`) };
  }
  return s;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function restore(saved) {
  // Sources first, so per-source writes land on the restored set.
  const order = ['sources', 'room-size', 'absorptions', 'options', 'head-position', 'mic-posn-offsets', 'room-is-sealed'];
  for (const k of order) {
    const now = await get(`/roomsim/${k}`);
    if (!same(now, saved[k])) { await mustPost(`/roomsim/${k}`, saved[k]); if (k === 'room-size') await sleep(1500); }
  }
  for (const [name, v] of Object.entries(saved.perSource)) {
    const pos = await get(`/roomsim/${name}/position`);
    if (!same(pos, v.position)) await mustPost(`/roomsim/${name}/position`, v.position);
    const cfg = await get(`/roomsim/${name}/configuration`);
    if (!same(cfg, v.configuration)) await mustPost(`/roomsim/${name}/configuration`, v.configuration);
  }
  await sleep(2000);
  const after = await snapshot();
  const diffs = [];
  for (const k of SCALARS) if (!same(after[k], saved[k])) diffs.push(k);
  for (const name of Object.keys(saved.perSource)) {
    if (!same(after.perSource[name], saved.perSource[name])) diffs.push(`${name}`);
  }
  return { after, diffs };
}

// ---- response decoding and features ----
function decode(fr) {
  const buf = Buffer.from(fr.magnitude, 'base64');
  const n = buf.length / 4;
  const f = [], db = [];
  for (let i = 0; i < n; i++) { f.push(fr.startFreq * 2 ** (i / fr.ppo)); db.push(buf.readFloatBE(4 * i)); }
  return { f, db, ppo: fr.ppo, message: fr.message };
}
async function simulated(src = 'Left') {
  return decode(await get(`/roomsim/${src}/frequency-response?micposition=Main`));
}

/** Local extrema in [lo,hi] Hz with prominence >= minDb within +-1/3 octave. */
function extrema(curve, kind, lo = 20, hi = 200, minDb = 3) {
  const { f, db, ppo } = curve;
  const w = Math.round(ppo / 3);
  const out = [];
  for (let i = 1; i < f.length - 1; i++) {
    if (f[i] < lo || f[i] > hi) continue;
    const v = db[i];
    const isExt = kind === 'null' ? v < db[i - 1] && v <= db[i + 1] : v > db[i - 1] && v >= db[i + 1];
    if (!isExt) continue;
    const left = db.slice(Math.max(0, i - w), i), right = db.slice(i + 1, i + 1 + w);
    const prom = kind === 'null'
      ? Math.min(Math.max(...left), Math.max(...right)) - v
      : v - Math.max(Math.min(...left), Math.min(...right));
    if (prom >= minDb) out.push({ hz: +f[i].toFixed(1), db: +v.toFixed(1), prominenceDb: +prom.toFixed(1) });
  }
  return out;
}
/** Match each reference feature to the nearest candidate within +-1/6 octave. */
function match(ref, cand) {
  return ref.map(r => {
    let best = null;
    for (const c of cand) {
      const oct = Math.abs(Math.log2(c.hz / r.hz));
      if (oct <= 1 / 6 && (!best || oct < Math.abs(Math.log2(best.hz / r.hz)))) best = c;
    }
    return best
      ? { refHz: r.hz, refDepth: r.prominenceDb, simHz: best.hz, simDepth: best.prominenceDb, dHz: +(best.hz - r.hz).toFixed(1), dPct: +(100 * (best.hz - r.hz) / r.hz).toFixed(1) }
      : { refHz: r.hz, refDepth: r.prominenceDb, simHz: null };
  });
}
function curveStats(a, b, lo = 20, hi = 200) {
  const xs = [], ys = [];
  for (let i = 0; i < a.f.length; i++) if (a.f[i] >= lo && a.f[i] <= hi) { xs.push(a.db[i]); ys.push(b.db[i]); }
  const mx = xs.reduce((s, x) => s + x, 0) / xs.length, my = ys.reduce((s, y) => s + y, 0) / ys.length;
  let sxy = 0, sxx = 0, syy = 0, sdd = 0;
  for (let i = 0; i < xs.length; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; sdd += (dx - dy) ** 2; }
  return { r: +(sxy / Math.sqrt(sxx * syy)).toFixed(3), rmsDiffDbAfterLevelMatch: +Math.sqrt(sdd / xs.length).toFixed(2), points: xs.length };
}
const sd = (curve, lo = 20, hi = 200) => {
  const v = curve.db.filter((_, i) => curve.f[i] >= lo && curve.f[i] <= hi);
  const m = v.reduce((s, x) => s + x, 0) / v.length;
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length);
};


// ---- REW applies /roomsim writes asynchronously ----
// A first run showed (a) a GET of the response straight after a POST can
// return the previous response, and (b) positions written straight after a
// room-size write were then rescaled by new/old size. So every write is
// followed by polling until REW's state has settled.
const sleep = ms => new Promise(r => setTimeout(r, ms));
const close = (a, b) => Object.keys(b).every(k => typeof b[k] !== 'number' || Math.abs(a[k] - b[k]) < 1e-6);
async function settledResponse(prevDb, { src = 'Left', stableMs = 300, timeoutMs = 10000 } = {}) {
  const t0 = performance.now();
  let last = await simulated(src), lastChange = performance.now(), firstChangeMs = null;
  if (prevDb && !same(last.db, prevDb)) firstChangeMs = performance.now() - t0;
  while (performance.now() - t0 < timeoutMs) {
    await sleep(10);
    const cur = await simulated(src);
    if (!same(cur.db, last.db)) { last = cur; lastChange = performance.now(); if (firstChangeMs === null) firstChangeMs = lastChange - t0; }
    else if (performance.now() - lastChange >= stableMs && (firstChangeMs !== null || !prevDb || performance.now() - t0 >= 2000)) break;
  }
  return { curve: last, firstChangeMs, finalChangeMs: lastChange - t0, changed: firstChangeMs !== null };
}
async function setChecked(path, body, tries = 20) {
  for (let i = 0; i < tries; i++) {
    await mustPost(path, body);
    await sleep(i === 0 ? 50 : 200);
    const back = await get(path);
    if (close(back, body)) { await sleep(200); if (close(await get(path), body)) return back; }
  }
  throw new Error(`${path} did not hold ${JSON.stringify(body)}; reads ${JSON.stringify(await get(path))}`);
}
async function setRoom(room) {
  await setChecked('/roomsim/room-size', { unit: 'metres', ...room });
  await sleep(1000); // let any rescale of positions land before positions are written
}

// Fixture {from_left, from_front, from_floor} -> REW {fromRear, fromLeft, fromFloor}.
// REW measures length from the rear wall; its own default puts the speakers at
// fromRear 4.0 in a 5 m room, i.e. near the front wall. So fromRear = length - from_front.
const toRew = (p, room) => ({ unit: 'metres', fromRear: +(room.length - p.from_front).toFixed(4), fromLeft: p.from_left, fromFloor: p.from_floor });

// ---- main ----
const results = { startedAt: new Date().toISOString() };
const countBefore = await measurementCount();
results.measurementCountBefore = countBefore;
note('measurement count before', countBefore);

const saved = await snapshot();
const savedPath = join(HERE, 'roomsim-settings-saved.json');
writeFileSync(savedPath, JSON.stringify(saved, null, 2));
note('saved settings to', savedPath);

let restoreResult = null;
try {
  // 1. Isolate one source with no crossover, lowest LF extension REW accepts.
  results.setSources = await mustPost('/roomsim/sources', { sources: ['Left'] });
  results.setOptions = await mustPost('/roomsim/options', { ...saved.options, useCrossoverFilter: false, timeAlignSpeakersAndSubs: false });
  const lfTried = [];
  let lf = null;
  for (const hz of [1, 5, 10, 15, 20]) {
    const r = await post('/roomsim/Left/configuration', { ...saved.perSource.Left.configuration, lfMinus3dBHz: hz });
    const back = await get('/roomsim/Left/configuration');
    lfTried.push({ hz, status: r.status, body: r.body, readBack: back.lfMinus3dBHz });
    if (r.status < 300 && back.lfMinus3dBHz === hz) { lf = hz; break; }
  }
  results.lfTried = lfTried;
  // Try an enclosure type invalid on purpose to learn the valid list (REW returns validValues).
  const badEnc = await post('/roomsim/Left/configuration', { ...(await get('/roomsim/Left/configuration')), enclosureType: '__probe__' });
  results.enclosureProbe = { status: badEnc.status, body: badEnc.body, readBack: await get('/roomsim/Left/configuration') };
  // Make sure the config is valid again after the probe.
  await mustPost('/roomsim/Left/configuration', { ...saved.perSource.Left.configuration, lfMinus3dBHz: lf ?? saved.perSource.Left.configuration.lfMinus3dBHz, enclosureType: 'Sealed' });
  results.leftConfigUsed = await get('/roomsim/Left/configuration');
  results.sealedSet = await mustPost('/roomsim/room-is-sealed', true);

  // 2. Fixture layouts against the simulator.
  // Fixture T60 0.4 s. Sabine alpha = 0.161 V / (S T60).
  results.layouts = [];
  for (const layout of fixture.ROOM_LAYOUTS) {
    const { room } = layout;
    const V = room.length * room.width * room.height;
    const S = 2 * (room.length * room.width + room.length * room.height + room.width * room.height);
    const alphaSabine = +(0.161 * V / (S * 0.4)).toFixed(3);
    await setRoom(room);
    await setChecked('/roomsim/head-position', toRew(layout.listener, room));
    await setChecked('/roomsim/Left/position', toRew(layout.speaker, room));
    const truthFx = fixture.buildRoomResponse({ ...layout, include: 'modes' });
    const entry = {
      room, speaker: layout.speaker, listener: layout.listener,
      rew: { roomSize: await get('/roomsim/room-size'), head: await get('/roomsim/head-position'), left: await get('/roomsim/Left/position') },
      alphaSabine, runs: []
    };
    for (const alpha of [alphaSabine, 0.1]) {
      const abs = { front: alpha, back: alpha, left: alpha, right: alpha, ceiling: alpha, floor: alpha };
      const before = (await simulated()).db;
      await setChecked('/roomsim/absorptions', abs);
      const settled = await settledResponse(before, { stableMs: 1000 });
      const sim = settled.curve;
      const fx = { f: sim.f, db: sim.f.map(h => truthFx.levelAt(h)), ppo: sim.ppo };
      const fxNulls = extrema(fx, 'null'), fxPeaks = extrema(fx, 'peak');
      const simNulls = extrema(sim, 'null'), simPeaks = extrema(sim, 'peak');
      const nm = match(fxNulls, simNulls), pm = match(fxPeaks, simPeaks);
      const summarise = ms => {
        const hit = ms.filter(m => m.simHz !== null);
        return {
          matched: `${hit.length}/${ms.length}`,
          meanAbsHz: hit.length ? +(hit.reduce((s, m) => s + Math.abs(m.dHz), 0) / hit.length).toFixed(1) : null,
          meanAbsPct: hit.length ? +(hit.reduce((s, m) => s + Math.abs(m.dPct), 0) / hit.length).toFixed(1) : null,
          maxAbsPct: hit.length ? Math.max(...hit.map(m => Math.abs(m.dPct))) : null
        };
      };
      entry.runs.push({
        alpha, settle: { changed: settled.changed, firstChangeMs: settled.firstChangeMs && +settled.firstChangeMs.toFixed(0), finalChangeMs: +settled.finalChangeMs.toFixed(0) }, positionsReadBack: { head: await get('/roomsim/head-position'), left: await get('/roomsim/Left/position') }, simMessage: sim.message, simPoints: sim.f.length, simRangeHz: [+sim.f[0].toFixed(1), +sim.f.at(-1).toFixed(1)],
        curve: curveStats(fx, sim),
        fixtureNulls: fxNulls, simNulls, nullMatches: nm, nullSummary: summarise(nm),
        fixturePeaks: fxPeaks, simPeaks, peakMatches: pm, peakSummary: summarise(pm),
        rewPeaksVsTruthModes: simPeaks.map(p => {
          const coupled = truthFx.truth.modes.filter(m => m.frequencyHz <= 210 && Math.abs(m.shapeAtSpeaker * m.shapeAtListener) > 0.1);
          const near = coupled.reduce((b, m) => !b || Math.abs(m.frequencyHz - p.hz) < Math.abs(b.frequencyHz - p.hz) ? m : b, null);
          return { simHz: p.hz, nearestCoupledModeHz: near && +near.frequencyHz.toFixed(1), indices: near && near.indices, dPct: near && +(100 * (p.hz - near.frequencyHz) / near.frequencyHz).toFixed(1) };
        })
      });
      if (layout === fixture.ROOM_LAYOUT_5x4x2_5 && alpha === alphaSabine) {
        entry.curvesForPlot = { f: sim.f.filter(h => h <= 300).map(h => +h.toFixed(2)), rewDb: sim.db.slice(0, sim.f.filter(h => h <= 300).length).map(v => +v.toFixed(2)), fixtureDb: fx.db.slice(0, sim.f.filter(h => h <= 300).length).map(v => +v.toFixed(2)) };
      }
    }
    results.layouts.push(entry);
  }

  // 3 and 4. Time 50 candidate speaker positions and rank them.
  // Per candidate: POST the position, then poll the response every 10 ms until
  // it changes and then holds for 300 ms. "Ready" is the time from the POST to
  // the first read of the final response; the 300 ms hold is not counted.
  const L = fixture.ROOM_LAYOUT_5x4x2_5;
  await setRoom(L.room);
  await setChecked('/roomsim/head-position', toRew(L.listener, L.room));
  const a0 = results.layouts[0].alphaSabine;
  await setChecked('/roomsim/absorptions', { front: a0, back: a0, left: a0, right: a0, ceiling: a0, floor: a0 });
  const candidates = [];
  for (const fl of [0.3, 0.7, 1.1, 1.5, 1.9, 2.3, 2.7, 3.1, 3.5, 3.7]) for (const ff of [0.3, 0.6, 0.9, 1.2, 1.5]) candidates.push({ from_left: fl, from_front: ff, from_floor: 1.2 });
  const timings = [];
  const ranked = [];
  let prev = (await settledResponse(null, { stableMs: 1000 })).curve.db;
  const tAll = performance.now();
  for (const c of candidates) {
    const t0 = performance.now();
    await mustPost('/roomsim/Left/position', toRew(c, L.room));
    const t1 = performance.now();
    const st = await settledResponse(prev, { stableMs: 300 });
    const back = await get('/roomsim/Left/position');
    const sim = st.curve; prev = sim.db;
    timings.push({ postMs: t1 - t0, readyMs: (t1 - t0) + st.finalChangeMs, firstChangeMs: st.firstChangeMs, changed: st.changed, positionHeld: close(back, toRew(c, L.room)) });
    const fx = fixture.buildRoomResponse({ ...L, speaker: c, include: 'modes' });
    const fxCurve = { f: sim.f, db: sim.f.map(h => fx.levelAt(h)), ppo: sim.ppo };
    ranked.push({ ...c, rewSdDb: +sd(sim).toFixed(2), fixtureSdDb: +sd(fxCurve).toFixed(2), nullMatch: (() => { const m = match(extrema(fxCurve, 'null'), extrema(sim, 'null')).filter(x => x.simHz !== null); return { matched: m.length, of: extrema(fxCurve, 'null').length, meanAbsPct: m.length ? +(m.reduce((q, x) => q + Math.abs(x.dPct), 0) / m.length).toFixed(1) : null }; })() });
  }
  const wallMs = performance.now() - tAll;
  const q = (arr, p) => { const v = [...arr].sort((x, y) => x - y); return +v[Math.min(v.length - 1, Math.floor(p * v.length))].toFixed(1); };
  const ready = timings.map(t => t.readyMs);
  results.timing = {
    method: 'performance.now() in Node on the same machine: from sending POST /roomsim/Left/position to the first GET /roomsim/Left/frequency-response?micposition=Main that returns the final response (polled every 10 ms, final = unchanged for 300 ms afterwards, hold time excluded). Sequential.',
    n: timings.length, wallMsIncludingHolds: +wallMs.toFixed(0),
    readyMedianMs: q(ready, 0.5), readyP90Ms: q(ready, 0.9), readyMaxMs: q(ready, 1), readyMinMs: q(ready, 0),
    unchangedResponses: timings.filter(t => !t.changed).length,
    positionsNotHeld: timings.filter(t => !t.positionHeld).length,
    perCandidate: timings.map(t => ({ ...t, postMs: +t.postMs.toFixed(1), readyMs: +t.readyMs.toFixed(1), firstChangeMs: t.firstChangeMs && +t.firstChangeMs.toFixed(1) }))
  };
  // Rank agreement (Spearman) between REW and fixture on response flatness.
  const rank = arr => { const idx = arr.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]); const r = []; idx.forEach(([, i], k) => { r[i] = k; }); return r; };
  const rr = rank(ranked.map(x => x.rewSdDb)), rf = rank(ranked.map(x => x.fixtureSdDb));
  const n = ranked.length;
  const spearman = 1 - 6 * rr.reduce((s, v, i) => s + (v - rf[i]) ** 2, 0) / (n * (n * n - 1));
  const bestRew = [...ranked].sort((a, b) => a.rewSdDb - b.rewSdDb).slice(0, 5);
  const bestFx = [...ranked].sort((a, b) => a.fixtureSdDb - b.fixtureSdDb).slice(0, 5);
  results.ranking = { metric: 'standard deviation of the 20-200 Hz dB curve (lower = flatter)', spearman: +spearman.toFixed(3), bestRew, bestFixture: bestFx, all: ranked };
} catch (e) {
  results.error = String(e?.stack ?? e);
  note('ERROR', results.error);
} finally {
  try {
    restoreResult = await restore(saved);
    results.restore = { diffs: restoreResult.diffs, ok: restoreResult.diffs.length === 0 };
    writeFileSync(join(HERE, 'roomsim-settings-after-restore.json'), JSON.stringify(restoreResult.after, null, 2));
  } catch (e) {
    results.restore = { ok: false, error: String(e?.stack ?? e), savedPath };
  }
  results.measurementCountAfter = await measurementCount();
  note('restore', results.restore);
  note('measurement count after', results.measurementCountAfter);
  results.finishedAt = new Date().toISOString();
  writeFileSync(join(HERE, 'roomsim-results.json'), JSON.stringify(results, null, 2));
}
