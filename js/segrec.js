// Gravação a partir dos MESMOS segmentos que o player já baixou (sem 2ª conexão, sem recodificar, sem captureStream).
// Pipeline: SourceBuffer.appendBuffer (fMP4 já remultiplexado pelo hls.js/mpegts.js) → anel de ~45 s → ao tocar "Gravar",
// o anel é persistido no IndexedDB e os novos segmentos também → ao "Parar", remux fMP4→MP4 com corte pelo quadro exibido.
import * as store from './store.js';
import { onAppend } from './mse-tap.js';
import { parseInit, parseFragments, buildMp4, listBoxes } from './mp4mux.js';
import { verifyRecording } from './mp4check.js';
import { sanitizeName, uniqueName } from './util.js';

const RING_SEC = 45, RING_MAX_BYTES = 64 * 1024 * 1024;   // pré-roll em RAM: até ~45 s e 64 MB (o que vier primeiro, mas sempre ≥ 2 segmentos)
const eq = (a, b) => a && b && a.length === b.length && a.every((x, i) => x === b[i]);

export class SegRecorder {
  constructor(video, on) {
    this.v = video; this.on = on; this.state = 'idle'; this.sbs = new Map(); this.items = []; this.seq = 0; this.rec = null;
    this.unsubscribe = onAppend(ev => this._onEvent(ev));
  }
  reset() {
    if (this.active) return;
    this.sbs.clear(); this.items = []; this.earlyNote = null;
  }
  dispose() { this.unsubscribe(); clearInterval(this.tick); this.reset(); }
  get active() { return ['preparing', 'recording', 'stopping', 'saving'].includes(this.state); }
  checkAlive() { /* segmentos continuam chegando enquanto o app roda; nada a verificar além do estado */ }

  _set(s, extra) { this.state = s; this.on(s, { ...this._info(), ...extra }); }
  _info() { return { seconds: this.rec ? Math.max(0, this.v.currentTime - this.rec.t0) : 0, bytes: this.rec?.bytes || 0, title: this.rec?.title }; }

  _onEvent(ev) {
    if (ev.type === 'sb-new') {
      if (this.rec) return this._finishEarly('O player recriou o decodificador (troca de fonte/qualidade).');
      this.sbs.set(ev.sb, { kind: ev.kind, tracks: new Map(), initBytes: null }); this.items = []; return;
    }
    const sb = this.sbs.get(ev.sb); if (!sb) return;
    const u8 = ev.data, bx = listBoxes(u8), types = bx.map(b => b.type);
    if (types.includes('moov')) {
      const tr = parseInit(u8);
      if (tr) {
        const stsds = tr.map(t => Array.from(t.stsd || []));
        if (this.rec && sb.tracks.size && !eq(stsds.flat(), [...sb.tracks.values()].map(t => Array.from(t.init.stsd || [])).flat()))
          return this._finishEarly('A qualidade/codec do canal mudou durante a gravação.');
        for (const t of tr) sb.tracks.set(t.id, { key: `${ev.sb}:${t.id}`, init: t });
        const first = bx.find(b => b.type === 'ftyp' || b.type === 'moov'), moov = bx.find(b => b.type === 'moov');
        sb.initBytes = u8.slice(first.start, moov.end);
        if (this.rec) this._saveInits();
      }
    }
    if (!types.includes('moof')) return;
    const copy = u8.slice();
    const runs = parseFragments(copy).map(r => ({ ...r, trackKey: sb.tracks.get(r.trackId)?.key, off: ev.offset })).filter(r => r.trackKey);
    if (!runs.length) return;
    let endAbs = 0;
    for (const r of runs) { const ts = sb.tracks.get(r.trackId).init.timescale; endAbs = Math.max(endAbs, (r.baseDts + r.samples.reduce((a, s) => a + s.dur, 0)) / ts + r.off); }
    const item = { seq: this.seq++, sb: ev.sb, blob: new Blob([copy]), runs, endAbs, size: copy.length };
    this.items.push(item);
    if (this.rec && (this.state === 'preparing' || this.state === 'recording')) this._persist(item);
    else this._prune();
  }
  // Mantém só ~45 s recentes em RAM (pré-roll). Durante a gravação, itens antigos já persistidos saem da RAM.
  _prune() {
    const lim = this.v.currentTime - RING_SEC;
    const bytes = () => this.items.reduce((a, i) => a + i.size, 0);
    while (this.items.length > 1 && (this.items[0].endAbs < lim || (this.items.length > 2 && bytes() > RING_MAX_BYTES)) && (!this.rec || this.items[0].persisted)) this.items.shift();
  }

  _persist(item) {
    const rec = this.rec; rec.bytes += item.size;
    const meta = { seq: item.seq, sb: item.sb, runs: item.runs.map(r => ({ trackKey: r.trackKey, baseDts: r.baseDts, samples: r.samples, off: r.off })) };
    rec.queue = rec.queue.then(() => store.chunk.put(rec.id, item.seq, { blob: item.blob, meta })).then(() => { item.persisted = true; this._prune(); }).catch(e => { rec.err = e; });
    if (!rec.firstData) { rec.firstData = true; }
  }
  _saveInits() {
    const rec = this.rec;
    const inits = [...this.sbs].filter(([, s]) => s.initBytes).map(([id, s]) => ({ sb: id, kind: s.kind, bytes: s.initBytes, tracks: [...s.tracks.values()].map(t => ({ key: t.key, init: t.init })) }));
    return store.rec.put({ id: rec.id, status: 'recording', seg: true, title: rec.title, container: 'mp4', startedAt: rec.startedAt, t0: rec.t0, inits });
  }

  async start(title) {
    if (this.active) return;
    this._set('preparing');
    const tracks = [...this.sbs.values()].flatMap(s => [...s.tracks.values()]);
    const hasV = tracks.some(t => t.init.handler === 'vide'), hasA = tracks.some(t => t.init.handler === 'soun');
    if (!this.items.length || !hasV) return this._fail('Ainda não há segmentos de vídeo suficientes. Aguarde o vídeo começar.');
    if (!hasA) return this._fail('O canal não entregou faixa de áudio; para não gerar arquivo mudo, a gravação foi cancelada.');
    const t0 = this.v.currentTime;
    this.rec = { id: 'g' + Date.now(), title, t0, startedAt: Date.now(), bytes: 0, queue: Promise.resolve(), err: null };
    const initial = this.items.slice();
    try { await this._saveInits(); }
    catch { return this._fail('Não foi possível iniciar a gravação. Verifique o espaço livre no aparelho.'); }
    for (const it of initial) { it.persisted = false; this._persist(it); }
    await this.rec.queue;
    if (this.rec.err) return this._fail('Não foi possível gravar no armazenamento do app: ' + this.rec.err.message);
    this.tick = setInterval(() => this.on(this.state, this._info()), 500);
    this._set('recording');
  }
  _fail(msg) { clearInterval(this.tick); this.rec = null; this._set('error', { message: msg }); }
  async _finishEarly(why) { if (this.rec && this.state === 'recording') { this.earlyNote = why; await this.stop(this.v.currentTime); } }

  async stop(tStop) {
    if (this.state !== 'recording') return null;
    const t1 = tStop ?? this.v.currentTime, rec = this.rec;
    this._set('stopping'); clearInterval(this.tick);
    await rec.queue.catch(() => { }); this._set('saving');
    if (rec.err) return this._fail('Erro ao gravar no armazenamento do app: ' + rec.err.message);
    try {
      const out = await finalize(rec.id, rec.t0, t1, rec.title, await store.rec.get(rec.id));
      this.rec = null; this._prune(); // volta ao modo anel (itens recentes continuam disponíveis para um novo Gravar)
      this._set('saved', { name: out.name, size: out.size, record: out, note: [this.earlyNote, out.startApprox && 'Início aproximado: o quadro-chave anterior não estava no buffer.'].filter(Boolean).join(' ') });
      this.earlyNote = null; return out;
    } catch (e) { this.rec = null; return this._fail('Falha ao finalizar: ' + e.message + ' (os dados ficam no app para recuperação).'); }
  }
}

// Remux dos blocos persistidos → MP4 verificado → registro "saved".
export async function finalize(id, t0, t1, title, meta) {
  const chunks = await store.chunk.all(id);
  const tracks = new Map();
  for (const ini of meta.inits) for (const t of ini.tracks) tracks.set(t.key, { init: t.init, runs: [] });
  for (const c of chunks) for (const r of c.meta.runs) tracks.get(r.trackKey)?.runs.push({ ...r, chunk: c.blob, seq: c.meta.seq });
  const m = buildMp4(tracks, t0, t1);
  const v = await verifyRecording(m.blob, 'mp4');
  if (!v.ok) throw new Error('arquivo não passou na verificação: ' + v.reason);
  const all = (await store.rec.all()).filter(r => r.status === 'saved').map(r => r.name);
  const name = uniqueName(sanitizeName(title), 'mp4', all);
  const record = { id, status: 'saved', name, title, container: 'mp4', size: m.blob.size, duration: m.duration, at: Date.now(), exported: false, blob: m.blob, check: v, startApprox: m.startApprox };
  await store.rec.put(record); await store.chunk.drop(id);
  return record;
}

// Após fechamento forçado: remonta o que foi persistido (até o último segmento completo).
export async function recoverSegments() {
  const out = [];
  for (const r of (await store.rec.all()).filter(x => x.seg && x.status === 'recording')) {
    try { const rec = await finalize(r.id, r.t0, Infinity, r.title + ' (recuperada)', r); await store.rec.put({ ...rec, recovered: true }); out.push(rec.name); }
    catch (e) { await store.rec.put({ ...r, status: 'unrecoverable', reason: e.message }); }
  }
  return out;
}
