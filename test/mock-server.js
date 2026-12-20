// Servidor Xtream FALSO para testes (dados sintéticos, nenhuma credencial real).
// node test/mock-server.js  → http://localhost:8099 (CORS aberto) ; usuário "teste" senha "Senha1"
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const N = { live: 50000, vod: 60000, series: 40000 };
const cats = k => Array.from({ length: 20 }, (_, i) => ({ category_id: String(i + 1), category_name: ({ live: 'Canais', vod: 'Filmes', series: 'Séries' })[k] + ' ' + ['Notícias', 'Esportes', 'Ação', 'Infantil', 'Variedades'][i % 5] + ' ' + (i + 1) }));
const live = Array.from({ length: N.live }, (_, i) => ({ stream_id: i + 1, name: i === 7 ? 'Canal Ação Cível' : `Canal ${i + 1}`, category_id: String(i % 20 + 1), stream_icon: '' }));
const vod = Array.from({ length: N.vod }, (_, i) => ({ stream_id: 100000 + i, name: `Filme ${i + 1}`, category_id: String(i % 20 + 1), container_extension: 'webm', stream_icon: '' }));
const series = Array.from({ length: N.series }, (_, i) => ({ series_id: 500000 + i, name: `Série ${i + 1}`, category_id: String(i % 20 + 1), cover: '', plot: 'Sinopse de teste.' }));
const mime = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t' };
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); const H = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
  if (req.method === 'OPTIONS') { res.writeHead(204, H); return res.end(); }
  const j = (o, c = 200) => { res.writeHead(c, { ...H, 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/player_api.php') {
    if (u.searchParams.get('username') !== 'teste' || u.searchParams.get('password') !== 'Senha1') return j({ user_info: { auth: 0 } });
    const a = u.searchParams.get('action');
    if (!a) return j({ user_info: { auth: 1, status: 'Active', max_connections: '1', allowed_output_formats: ['m3u8', 'ts'] }, server_info: {} });
    if (a === 'get_live_categories') return j(cats('live')); if (a === 'get_vod_categories') return j(cats('vod')); if (a === 'get_series_categories') return j(cats('series'));
    if (a === 'get_live_streams') return j(live); if (a === 'get_vod_streams') return j(vod); if (a === 'get_series') return j(series);
    if (a === 'get_series_info') return j({ episodes: { 1: [1, 2].map(n => ({ id: String(900 + n), episode_num: n, title: `Ep ${n}`, container_extension: 'webm', info: { plot: 'x' } })), 2: [{ id: '910', episode_num: 1, title: 'Ep 1', container_extension: 'webm', info: {} }] } });
    return j([]);
  }
  const m = u.pathname.match(/^\/(live|movie|series)\/([^/]+)\/([^/]+)\/(.+)$/);
  if (m) { // qualquer id → arquivo sintético (HLS para live m3u8; webm para vod/série, pois o Chromium de teste não decodifica H.264)
    let f = m[1] === 'live' ? 'media/hls/teste.m3u8' : 'media/sintetico.webm';
    return serve(f, req, res, H);
  }
  if (u.pathname.startsWith('/media/')) return serve(u.pathname.slice(1), req, res, H);
  res.writeHead(404, H); res.end();
}).listen(8099, () => console.log('mock xtream em :8099'));
function serve(f, req, res, H) {
  const p = path.join(ROOT, f); if (!fs.existsSync(p)) { res.writeHead(404, H); return res.end(); }
  const st = fs.statSync(p), ext = path.extname(p), r = req.headers.range;
  if (r) { const [a, b] = r.replace('bytes=', '').split('-'); const s = +a, e = b ? +b : st.size - 1; res.writeHead(206, { ...H, 'content-type': mime[ext], 'content-range': `bytes ${s}-${e}/${st.size}`, 'accept-ranges': 'bytes', 'content-length': e - s + 1 }); return fs.createReadStream(p, { start: s, end: e }).pipe(res); }
  res.writeHead(200, { ...H, 'content-type': mime[ext], 'accept-ranges': 'bytes', 'content-length': st.size }); fs.createReadStream(p).pipe(res);
}
