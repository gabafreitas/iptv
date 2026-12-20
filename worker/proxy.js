/**
 * Proxy OPCIONAL para Cloudflare Workers (plano gratuito). Só use se o teste de Diagnóstico mostrar
 * falta de CORS ou servidor http://. Ele NÃO é um proxy aberto:
 *   - exige o cabeçalho X-App-Token (ou ?k=) igual ao segredo APP_TOKEN que VOCÊ define;
 *   - só fala com os hosts listados em ALLOWED_HOSTS (ex.: "servidor.example").
 * Ele VÊ suas credenciais IPTV em trânsito (estão na URL). Não registra nada.
 * Rotas: /api?u=<base64url da URL player_api>  e  /s?u=<base64url da URL da mídia>&k=<token>
 * Playlists HLS são reescritas para que os segmentos também passem por aqui.
 */
const b64d = s => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))));
const b64e = s => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const cors = { 'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*', 'Access-Control-Allow-Headers': 'X-App-Token, Range', 'Access-Control-Expose-Headers': 'Content-Length, Content-Range', 'Vary': 'Origin' };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const token = req.headers.get('X-App-Token') || url.searchParams.get('k');
    if (!env.APP_TOKEN || token !== env.APP_TOKEN) return new Response('forbidden', { status: 403, headers: cors });
    const u = url.searchParams.get('u'); if (!u) return new Response('bad request', { status: 400, headers: cors });
    let target; try { target = new URL(b64d(u)); } catch { return new Response('bad url', { status: 400, headers: cors }); }
    const allowed = (env.ALLOWED_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (!allowed.includes(target.host.toLowerCase())) return new Response('host not allowed', { status: 403, headers: cors });
    const h = new Headers(); const range = req.headers.get('Range'); if (range) h.set('Range', range);
    const up = await fetch(target.toString(), { headers: h, redirect: 'manual' });
    const out = new Headers(cors);
    for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (up.headers.get(k)) out.set(k, up.headers.get(k));
    out.set('Cache-Control', 'no-store'); out.set('Referrer-Policy', 'no-referrer');
    if (up.status >= 300 && up.status < 400 && up.headers.get('location')) { // segue redirecionamento só dentro da lista
      const loc = new URL(up.headers.get('location'), target);
      if (!allowed.includes(loc.host.toLowerCase())) return new Response('redirect host not allowed', { status: 502, headers: cors });
      return Response.redirect(`${url.origin}${url.pathname}?u=${b64e(loc.toString())}&k=${encodeURIComponent(token)}`, 302);
    }
    const ct = (up.headers.get('content-type') || '').toLowerCase();
    if (url.pathname === '/s' && (ct.includes('mpegurl') || target.pathname.endsWith('.m3u8'))) {
      const text = await up.text();
      const rew = text.split('\n').map(l => {
        const t = l.trim(); if (!t) return l;
        const wrap = x => `${url.origin}/s?u=${b64e(new URL(x, target).toString())}&k=${encodeURIComponent(token)}`;
        if (t.startsWith('#')) return t.replace(/URI="([^"]+)"/g, (_, x) => `URI="${wrap(x)}"`);
        return wrap(t);
      }).join('\n');
      out.delete('content-length'); out.set('content-type', 'application/vnd.apple.mpegurl');
      return new Response(rew, { status: up.status, headers: out });
    }
    return new Response(up.body, { status: up.status, headers: out });
  }
};
