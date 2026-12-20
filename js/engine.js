// Motores de reprodução DENTRO do app. hls.js (HLS) e mpegts.js (MPEG-TS contínuo) usam MSE/ManagedMediaSource.
// Bibliotecas locais (js/vendor), carregadas só quando necessárias. O Safari nativo continua sendo o motor "nativo".
import { installTap } from './mse-tap.js';
const loaded = new Map();
function loadScript(src) {
  if (!loaded.has(src)) loaded.set(src, new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Falha ao carregar ' + src)); document.head.append(s); }));
  return loaded.get(src);
}
export const hasMse = () => !!(globalThis.ManagedMediaSource || globalThis.MediaSource);
export const nativeHls = v => !!v.canPlayType('application/vnd.apple.mpegurl');

// Cada motor retorna {kind, destroy(), reconnect()} e chama cb.state(st) / cb.error(msg).
// Política de tentativas: falha rápida e explicada em vez de ficar "Conectando…" para sempre.
const pol = (ttfb, n) => ({ default: { maxTimeToFirstByteMs: ttfb, maxLoadTimeMs: ttfb * 2, timeoutRetry: { maxNumRetry: n, retryDelayMs: 500, maxRetryDelayMs: 4000 }, errorRetry: { maxNumRetry: n, retryDelayMs: 500, maxRetryDelayMs: 4000 } } });
export async function startHls(video, url, cb) {
  installTap(); await loadScript('js/vendor/hls.min.js');
  if (cb.current && !cb.current()) return;
  const Hls = window.Hls; if (!Hls.isSupported()) throw new Error('Este navegador não oferece MSE/ManagedMediaSource para hls.js.');
  video.disableRemotePlayback = true;                       // exigido pelo ManagedMediaSource no iOS
  const hls = new Hls({ enableWorker: true, lowLatencyMode: false, backBufferLength: 30, maxBufferLength: 20, maxMaxBufferLength: 40, liveSyncDurationCount: 3, liveMaxLatencyDurationCount: 12, startFragPrefetch: true, capLevelToPlayerSize: false,
    manifestLoadPolicy: pol(8000, 2), playlistLoadPolicy: pol(8000, 3), fragLoadPolicy: pol(15000, 4) });
  let netRetry = 0, mediaRetry = 0;
  hls.on(Hls.Events.MANIFEST_LOADING, () => cb.state('connecting'));
  hls.on(Hls.Events.MANIFEST_PARSED, (_, d) => { const top = d.levels.length - 1; hls.startLevel = top; hls.currentLevel = top; cb.state('loading'); }); // sem ABR: preserva a resolução original
  hls.on(Hls.Events.FRAG_LOADING, () => { if (!video.currentTime) cb.state('loading'); });
  hls.on(Hls.Events.FRAG_BUFFERED, () => { netRetry = 0; });
  hls.on(Hls.Events.ERROR, (_, d) => {
    console.debug('[hls]', d.details, d.fatal ? 'fatal' : '', d.response?.code ?? '');
    if (!d.fatal) return;
    if (d.type === Hls.ErrorTypes.NETWORK_ERROR && /frag/.test(d.details) && netRetry++ < 3) { cb.state('reconnecting'); hls.startLoad(); return; }
    if (d.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetry++ < 2) { hls.recoverMediaError(); return; }
    cb.error(explainHls(d));
  });
  hls.loadSource(url); hls.attachMedia(video);
  return { kind: 'hls', mse: true, hls, destroy: () => { try { hls.destroy(); } catch { } } };
}
function explainHls(d) {
  const code = d.response?.code, det = d.details || '';
  if (/manifestLoadError|levelLoadError|manifestLoadTimeOut/.test(det)) {
    if (code === 401 || code === 403) return 'O servidor/proxy recusou o acesso (401/403): confira usuário, senha, assinatura e a senha do proxy.';
    if (code === 404) return 'Canal não encontrado no servidor (404).';
    if (code) return `O servidor respondeu erro ${code} ao pedir a lista HLS.`;
    return 'Não consegui baixar a lista HLS: bloqueio do navegador (conteúdo misto http/CORS), DNS ou servidor fora do ar. Se o servidor redireciona para http://IP, o app precisa do proxy HTTPS.';
  }
  if (/fragLoadError|fragLoadTimeOut/.test(det)) return `Falha ao baixar um trecho do vídeo${code ? ' (' + code + ')' : ''}: bloqueio (CORS/http) ou perda de rede.`;
  if (/manifestParsingError|manifestIncompatibleCodecsError/.test(det)) return 'A resposta não é uma lista HLS válida, ou os codecs não são suportados.';
  if (/bufferAddCodecError|bufferIncompatibleCodecsError|fragParsingError/.test(det)) return 'Codec/stream não suportado por este iPhone (ex.: HEVC/AC-3 ou stream danificado).';
  return `Erro de reprodução (${det || d.type}).`;
}

export async function startMpegts(video, url, cb) {
  installTap(); await loadScript('js/vendor/mpegts.js');
  if (cb.current && !cb.current()) return;
  const m = window.mpegts; if (!m?.isSupported?.()) throw new Error('Este navegador não oferece MSE/ManagedMediaSource para mpegts.js.');
  video.disableRemotePlayback = true;
  const p = m.createPlayer({ type: 'mse', isLive: true, url }, { enableWorker: true, liveBufferLatencyChasing: true, liveBufferLatencyMaxLatency: 8, liveBufferLatencyMinRemain: 1.5, autoCleanupSourceBuffer: true, lazyLoad: false });
  p.on(m.Events.ERROR, (type, detail, info) => cb.error(`Falha no MPEG-TS (${type}/${detail}${info?.code ? ' ' + info.code : ''}). Possíveis causas: bloqueio http/CORS, servidor sem MPEG-TS ou codec não suportado.`));
  cb.state('connecting'); p.attachMediaElement(video); p.load();
  return { kind: 'ts', mse: true, destroy: () => { try { p.pause(); p.unload(); p.detachMediaElement(); p.destroy(); } catch { } } };
}
