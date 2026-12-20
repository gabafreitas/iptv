// Gravação do PRÓPRIO sinal exibido: HTMLVideoElement.captureStream() + MediaRecorder.
// Sem microfone, sem gravação de tela, sem segunda conexão. Se o navegador não entrega
// faixas de vídeo E áudio do elemento, a gravação é recusada (nunca "finge" sucesso).
import * as store from './store.js';
import { verifyRecording } from './mp4check.js';
import { sanitizeName, uniqueName } from './util.js';

const MP4 = ['video/mp4;codecs="avc1.640028,mp4a.40.2"', 'video/mp4;codecs="avc1.42E01E,mp4a.40.2"', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4'];
const WEBM = ['video/webm;codecs="vp9,opus"', 'video/webm;codecs="vp8,opus"', 'video/webm'];

export function capabilities(allowWebm = false) {
  const v = document.createElement('video');
  const cs = v.captureStream || v.webkitCaptureStream || v.mozCaptureStream;
  const mr = typeof MediaRecorder !== 'undefined';
  const pick = list => mr ? list.find(m => MediaRecorder.isTypeSupported(m)) : null;
  const mp4 = pick(MP4), webm = allowWebm ? pick(WEBM) : null;
  return { captureStream: !!cs, mediaRecorder: mr, mp4, webm, ok: !!cs && mr && !!(mp4 || webm) };
}

export class Recorder {
  // on(state, info): preparing | recording | stopping | saving | saved | error
  constructor(video, on, opts = {}) { this.v = video; this.on = on; this.opts = opts; this.state = 'idle'; }
  get active() { return ['preparing', 'recording', 'stopping', 'saving'].includes(this.state); }

  async start(title) {
    if (this.active) return;
    this._set('preparing');
    const caps = capabilities(this.opts.allowWebm);
    if (!caps.ok) return this._fail(!caps.captureStream
      ? 'Este navegador não permite capturar o vídeo e o áudio do player (captureStream indisponível). Gravação não é possível aqui sem recorrer a alternativas que você precisa aprovar.'
      : 'Este navegador não grava em MP4 (H.264/AAC).');
    const useWeb = this.opts.allowWebm && caps.webm; // WebM só no modo de teste de desktop (?dev)
    const mime = useWeb ? caps.webm : (caps.mp4 || caps.webm); this.container = mime === caps.mp4 && !useWeb ? 'mp4' : 'webm';
    let stream;
    try { stream = (this.v.captureStream || this.v.webkitCaptureStream).call(this.v); } catch (e) { return this._fail(e.name === 'SecurityError' ? 'O navegador bloqueou a captura porque o vídeo vem de outro domínio sem CORS. Ative "Pedir mídia com CORS" nos Ajustes e reabra o título (o servidor/proxy precisa enviar cabeçalhos CORS; sem isso, gravar não é possível).' : 'Falha ao capturar o player: ' + e.message); }
    // Faixas podem demorar a surgir; espera curta.
    for (let i = 0; i < 20 && (!stream.getVideoTracks().length || !stream.getAudioTracks().length); i++) await new Promise(r => setTimeout(r, 100));
    if (!stream.getVideoTracks().length) return this._fail('O player não entregou faixa de vídeo para gravação.');
    if (!stream.getAudioTracks().length) return this._fail('O player não entregou o áudio do programa. Para não gerar arquivo mudo, a gravação foi cancelada.');
    this.id = 'r' + Date.now(); this.title = title; this.seq = 0; this.bytes = 0; this.t0 = null; this.stream = stream;
    await store.rec.put({ id: this.id, status: 'recording', title, container: this.container, startedAt: Date.now() });
    try { this.mr = new MediaRecorder(stream, { mimeType: mime }); } catch (e) { return this._fail('MediaRecorder recusou o formato: ' + e.message); }
    this.chain = Promise.resolve(); this.firstChunk = false; this.err = null;
    this.mr.ondataavailable = e => {
      if (!e.data?.size) return;
      const s = this.seq++; this.bytes += e.data.size;
      this.chain = this.chain.then(() => store.chunk.put(this.id, s, e.data)).catch(er => { this.err = er; });
      if (!this.firstChunk) { this.firstChunk = true; this.t0 = performance.now(); this._set('recording'); }
    };
    this.mr.onerror = e => { this.err = e.error || e; this.stop(); };
    this.mr.start(1000);
    // "Gravando" só após o primeiro bloco com dados; se nada chegar em 8s, é falha.
    this.watch = setTimeout(() => { if (!this.firstChunk) { this._abort('Nenhum dado de vídeo chegou ao gravador (vídeo parado?).'); } }, 8000);
    this.tick = setInterval(() => this.on(this.state, this._info()), 500);
  }
  _info() { return { seconds: this.t0 ? (performance.now() - this.t0) / 1000 : 0, bytes: this.bytes, title: this.title }; }
  _set(s, extra) { this.state = s; this.on(s, { ...this._info(), ...extra }); }
  _fail(msg) { this._cleanup(); this._set('error', { message: msg }); }
  async _abort(msg) { try { this.mr?.state !== 'inactive' && this.mr.stop(); } catch { } await this.chain?.catch(() => { }); await store.chunk.drop(this.id); await store.rec.del(this.id); this._fail(msg); }
  _cleanup() { clearTimeout(this.watch); clearInterval(this.tick); this.stream?.getTracks?.().forEach(t => { try { t.stop?.(); } catch { } }); }

  // Para e finaliza. Retorna o registro salvo ou null.
  async stop() {
    if (this.state !== 'recording' && this.state !== 'preparing') return null;
    if (!this.firstChunk) { await this._abort('Gravação cancelada antes de capturar dados.'); return null; }
    this._set('stopping');
    const dur = this._info().seconds;
    await new Promise(res => { this.mr.onstop = res; try { this.mr.stop(); } catch { res(); } });
    this._cleanup();
    this._set('saving');
    await this.chain.catch(() => { });
    if (this.err) { return this._failKeep('Erro ao gravar blocos: ' + (this.err.message || this.err)); }
    const parts = await store.chunk.all(this.id);
    const blob = new Blob(parts, { type: this.container === 'mp4' ? 'video/mp4' : 'video/webm' });
    const v = await verifyRecording(blob, this.container);
    if (!v.ok) return this._failKeep('Arquivo gerado não passou na verificação: ' + v.reason);
    const all = await store.rec.all();
    const name = uniqueName(sanitizeName(this.title), this.container, all.filter(r => r.status === 'saved').map(r => r.name));
    const record = { id: this.id, status: 'saved', name, title: this.title, container: this.container, size: blob.size, duration: dur, at: Date.now(), exported: false, blob, check: v };
    await store.rec.put(record);
    await store.chunk.drop(this.id);
    this._set('saved', { name, size: blob.size, record });
    return record;
  }
  async _failKeep(msg) { // mantém blocos para possível recuperação
    await store.rec.put({ id: this.id, status: 'failed', title: this.title, container: this.container, startedAt: Date.now(), reason: msg });
    this._fail(msg); return null;
  }
}

// Recuperação após fechamento forçado: monta o que foi gravado, se for um arquivo válido.
export async function recoverInterrupted() {
  const recs = (await store.rec.all()).filter(r => !r.seg && (r.status === 'recording' || r.status === 'failed'));
  const done = [];
  for (const r of recs) {
    const parts = await store.chunk.all(r.id);
    if (!parts.length) { await store.rec.del(r.id); continue; }
    const blob = new Blob(parts, { type: r.container === 'mp4' ? 'video/mp4' : 'video/webm' });
    const v = await verifyRecording(blob, r.container);
    if (v.ok) {
      const all = (await store.rec.all()).filter(x => x.status === 'saved').map(x => x.name);
      const name = uniqueName(sanitizeName(r.title + ' (recuperada)'), r.container, all);
      await store.rec.put({ id: r.id, status: 'saved', name, title: r.title, container: r.container, size: blob.size, duration: null, at: Date.now(), exported: false, blob, check: v, recovered: true });
      await store.chunk.drop(r.id); done.push(name);
    } else { await store.rec.put({ ...r, status: 'unrecoverable', reason: v.reason }); }
  }
  return done;
}
