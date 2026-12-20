// Player principal: um <video>, HLS nativo do Safari. Sem hls.js, sem canvas, sem buffer próprio.
export class Player {
  constructor(video, on) { this.v = video; this.on = on; this.item = null; this.token = 0; this._wire(); }
  _wire() {
    const v = this.v, s = (st, x) => this.on(st, x);
    v.addEventListener('loadstart', () => this.item && s('connecting'));
    v.addEventListener('waiting', () => this.item && s(this.started ? 'reconnecting' : 'loading'));
    v.addEventListener('stalled', () => this.item && this.started && s('reconnecting'));
    v.addEventListener('loadeddata', () => this.item && s('loading'));
    v.addEventListener('playing', () => { this.started = true; this.item && s('playing'); });
    v.addEventListener('error', () => this.item && s('error', this._explain()));
  }
  _explain() {
    const e = this.v.error; if (!e) return 'Erro desconhecido.';
    const live = this.item?.t === 'live';
    switch (e.code) {
      case 2: return 'Erro de rede ao carregar o vídeo (internet, DNS ou servidor fora do ar).';
      case 3: return 'O vídeo foi recebido mas não pôde ser decodificado (codec/arquivo corrompido).';
      case 4: return (this.v.crossOrigin ? 'Com "Pedir mídia com CORS" ligado, o servidor precisa enviar cabeçalhos CORS; senão desligue essa opção nos Ajustes (a gravação ficará indisponível). ' : '') + (live
        ? 'O Safari não reproduz este endereço: o servidor pode não oferecer HLS (.m3u8) compatível, bloquear acesso (autenticação/http) ou usar codec não suportado.'
        : 'Formato não suportado pelo Safari (ex.: .mkv/.avi, HEVC/AC3 fora do padrão) ou acesso bloqueado.');
      default: return 'Reprodução interrompida.';
    }
  }
  // Troca de título: encerra completamente o anterior (sem áudio duplicado).
  async load(item, url) {
    this.stop(false);
    const my = ++this.token; this.item = item; this.started = false;
    this.on('connecting');
    this.v.src = url; this.v.load();
    try { await this.v.play(); } catch (e) {
      if (my !== this.token) return;
      if (e.name === 'NotAllowedError') this.on('needs-tap');
      else if (e.name !== 'AbortError') this.on('error', this._explain());
    }
  }
  reconnect(url) { if (this.item) return this.load(this.item, url); }
  stop(notify = true) {
    this.token++;
    const v = this.v; v.pause(); v.removeAttribute('src'); v.load(); // fecha a conexão de rede
    this.item = null; this.started = false;
    if (notify) this.on('stopped');
  }
  get playing() { return !!this.item && !this.v.paused; }
}
