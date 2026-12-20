// Cliente da API Xtream Codes. Credenciais ficam só em memória/IndexedDB do aparelho.
import { b64url } from './util.js';

export class XtreamError extends Error {
  constructor(kind, msg) { super(msg); this.kind = kind; }
}
export function normalizeServer(raw) {
  let s = (raw || '').trim();
  if (!s) throw new XtreamError('config', 'Informe o servidor.');
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { throw new XtreamError('config', 'Endereço do servidor inválido. Exemplo: https://servidor.example'); }
  if (u.username || u.password) throw new XtreamError('config', 'Não coloque usuário/senha no endereço do servidor. Use os campos abaixo.');
  return u.origin + u.pathname.replace(/\/+$/, '').replace(/\/(player_api|get)\.php$/, '');
}

export class Xtream {
  // acct: {server, user, pass}; proxy: {url, token} | null
  constructor(acct, proxy) { this.a = { ...acct, server: normalizeServer(acct.server) }; this.proxy = proxy?.url ? { url: proxy.url.replace(/\/+$/, ''), token: proxy.token, api: !!proxy.api } : null; }
  get _viaProxyApi() { return !!(this.proxy && this.proxy.api); }

  // Monta a URL de rede. Com proxy, a URL real vai codificada e a credencial do APP (não da IPTV) vai em cabeçalho.
  _net(url) { return this._viaProxyApi ? `${this.proxy.url}/api?u=${b64url(url)}` : url; }
  apiUrl(action, extra = {}) {
    const q = new URLSearchParams({ username: this.a.user, password: this.a.pass });
    if (action) q.set('action', action);
    for (const [k, v] of Object.entries(extra)) q.set(k, v);
    return `${this.a.server}/player_api.php?${q}`;
  }
  async call(action, extra, signal) {
    const url = this.apiUrl(action, extra);
    if (!this._viaProxyApi && location.protocol === 'https:' && url.startsWith('http:'))
      throw new XtreamError('mixed', 'O servidor usa http://, e o app roda em https://. O Safari bloqueia essa consulta (conteúdo misto). Use o proxy opcional ou um servidor com https.');
    let r;
    try {
      r = await fetch(this._net(url), { signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', headers: this._viaProxyApi ? { 'X-App-Token': this.proxy.token || '' } : undefined });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      // fetch não distingue DNS/CORS/TLS/rede por segurança; orientamos pelos sinais disponíveis.
      throw new XtreamError('network', this._viaProxyApi
        ? 'Não consegui falar com o proxy ou com o servidor. Verifique internet, endereço do proxy e do servidor.'
        : 'Falha de rede, DNS, certificado ou CORS (o navegador não informa qual). Se o servidor está correto, provavelmente ele não permite acesso por navegador (CORS). Rode o Diagnóstico.');
    }
    if (r.status === 401 || r.status === 403) throw new XtreamError('auth', 'Acesso negado (usuário/senha incorretos, assinatura expirada ou token do proxy inválido).');
    if (!r.ok) throw new XtreamError('http', `O servidor respondeu erro ${r.status}.`);
    let j;
    try { j = await r.json(); } catch { throw new XtreamError('format', 'Resposta inesperada (não é JSON). O endereço pode não ser de um servidor Xtream.'); }
    return j;
  }
  async authenticate(signal) {
    const j = await this.call('', {}, signal);
    const ui = j?.user_info;
    if (!ui) throw new XtreamError('format', 'Resposta sem "user_info". Confira o servidor.');
    if (ui.auth === 0 || ui.auth === '0') throw new XtreamError('auth', 'Usuário ou senha não aceitos pelo servidor.');
    if (ui.status && String(ui.status).toLowerCase() !== 'active') throw new XtreamError('auth', `Assinatura com status "${ui.status}".`);
    return { exp: ui.exp_date ? Number(ui.exp_date) : null, maxConn: ui.max_connections ? Number(ui.max_connections) : null, formats: ui.allowed_output_formats || [] };
  }
  list(kind, signal) { // kind: live|vod|series
    const a = { live: ['get_live_categories', 'get_live_streams'], vod: ['get_vod_categories', 'get_vod_streams'], series: ['get_series_categories', 'get_series'] }[kind];
    return Promise.all(a.map(x => this.call(x, {}, signal)));
  }
  seriesInfo(id, signal) { return this.call('get_series_info', { series_id: id }, signal); }

  // URLs de mídia. Nada é presumido: id e extensão vêm da conta.
  _base() { return `${this.a.server}`; }
  _path(kind, id, ext) { return `${this._base()}/${kind}/${encodeURIComponent(this.a.user)}/${encodeURIComponent(this.a.pass)}/${encodeURIComponent(id)}.${ext}`; }
  mediaUrl(item, ext) {
    const url = item.t === 'live' ? this._path('live', item.i, ext || 'm3u8')
      : item.t === 'vod' ? this._path('movie', item.i, ext || item.x || 'mp4')
        : this._path('series', item.i, ext || item.x || 'mp4');
    if (this.proxy) return `${this.proxy.url}/s?u=${b64url(url)}&k=${encodeURIComponent(this.proxy.token || '')}`;
    return url;
  }
}
