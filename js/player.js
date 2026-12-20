// Player principal: um <video>. Motores: 'native' (Safari), 'hls' (hls.js), 'ts' (mpegts.js).
import { startHls, startMpegts, hasMse, nativeHls } from './engine.js';
export class Player {
  constructor(video, on) { this.v = video; this.on = on; this.item = null; this.token = 0; this.eng = null; this._wire(); }
  get isMse() { return !!this.eng?.mse; }
  get engineKind() { return this.eng?.kind || 'native'; }
  _wire() {
    const v = this.v, s = (st, x) => { if (this.item && !this.failed) { if (st === 'error') this.failed = true; this.on(st, x); } };
    v.addEventListener('loadstart', () => s('connecting'));
    v.addEventListener('waiting', () => s(this.started ? 'reconnecting' : 'loading'));
    v.addEventListener('stalled', () => this.started && s('reconnecting'));
    v.addEventListener('loadeddata', () => s('loading'));
    v.addEventListener('playing', () => { this.started = true; s('playing'); });
    v.addEventListener('error', () => { if (!this.eng?.mse) s('error', this._explain()); });
  }
  _explain() {
    const e = this.v.error; if (!e) return 'Erro desconhecido.';
    const live = this.item?.t === 'live';
    switch (e.code) {
      case 2: return 'Erro de rede ao carregar o vídeo (internet, DNS ou servidor fora do ar).';
      case 3: return 'O vídeo foi recebido mas não pôde ser decodificado (codec/arquivo corrompido).';
      case 4: return (this.v.crossOrigin ? 'Com "Pedir mídia com CORS" ligado, o servidor precisa enviar cabeçalhos CORS; senão desligue essa opção nos Ajustes. ' : '') + (live
        ? 'O Safari não reproduz este endereço: o servidor pode redirecionar para http:// (conteúdo misto), não oferecer HLS compatível ou usar codec não suportado. Tente o motor interno (hls.js) com proxy HTTPS, ou o VLC.'
        : 'Formato não suportado pelo Safari (ex.: .mkv/.avi, HEVC/AC-3) ou acesso bloqueado (http/CORS).');
      default: return 'Reprodução interrompida.';
    }
  }
  // opts.engine: 'auto' | 'native'; opts.live: 'm3u8' | 'ts'
  async load(item, url, opts = {}) {
    this.stop(false);
    const my = ++this.token; this.item = item; this.started = false; this.failed = false;
    this.on('connecting');
    const cb = { current: () => my === this.token, state: st => my === this.token && !this.failed && this.on(st), error: m => { if (my === this.token && !this.failed) { this.failed = true; this.on('error', m); } } };
    try {
      const want = opts.engine || 'auto';
      if (item.t === 'live' && want !== 'native' && hasMse()) {
        const engine = (opts.live === 'ts') ? await startMpegts(this.v, url, cb) : await startHls(this.v, url, cb);
        if (my !== this.token) { engine?.destroy(); return; }
        this.eng = engine;
      } else if (item.t === 'live' && want !== 'native' && !hasMse() && !nativeHls(this.v)) {
        throw new Error('Este navegador não tem MSE nem HLS nativo.');
      }
      if (my !== this.token) return;
      if (!this.eng) { this.v.src = url; this.v.load(); }
    } catch (e) { if (my === this.token) cb.error(e.message); return; }
    clearTimeout(this.wd); this.wd = setTimeout(() => { if (my === this.token && !this.started && !this.failed) cb.error('O vídeo não começou em 30 s (servidor lento, bloqueado ou fora do ar).'); }, 30000);
    try { await this.v.play(); } catch (e) {
      if (my !== this.token) return;
      if (e.name === 'NotAllowedError') this.on('needs-tap');
      else if (e.name !== 'AbortError') cb.error(this._explain());
    }
  }
  reconnect(url, opts) { if (this.item) return this.load(this.item, url, opts); }
  stop(notify = true) {
    this.token++; clearTimeout(this.wd);
    try { this.eng?.destroy(); } catch { } this.eng = null;
    const v = this.v; v.pause(); v.removeAttribute('src'); v.load();   // fecha a conexão de rede
    this.item = null; this.started = false;
    if (notify) this.on('stopped');
  }
  get playing() { return !!this.item && !this.v.paused; }
}
