// "Tap" de MSE: observa EXATAMENTE os bytes (fMP4) que o player entrega ao navegador.
// Funciona com hls.js, mpegts.js ou qualquer outro motor MSE; não abre nenhuma conexão extra.
// Deve ser instalado ANTES de o motor criar o MediaSource.
let installed = false, seq = 0;
const listeners = new Set();
export const onAppend = fn => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = ev => { for (const f of listeners) { try { f(ev); } catch (e) { console.warn('tap', e); } } };

function kindOf(mime) {
  const m = mime.toLowerCase();
  const v = /avc|hvc|hev|vp0?9|av01|video\//.test(m) && !/^audio\//.test(m);
  const a = /mp4a|ac-3|ec-3|opus|flac|^audio\//.test(m);
  return v && a && !/^audio\//.test(m) && /mp4a|ac-3|ec-3|opus/.test(m) ? 'audiovideo' : v ? 'video' : 'audio';
}
function wrap(sb, mime) {
  const id = ++seq, kind = kindOf(mime), orig = sb.appendBuffer.bind(sb);
  emit({ type: 'sb-new', sb: id, kind, mime });
  sb.appendBuffer = function (data) {
    const u8 = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    emit({ type: 'append', sb: id, kind, mime, offset: sb.timestampOffset || 0, data: u8 });
    return orig(data);
  };
}
export function installTap() {
  if (installed) return; installed = true;
  for (const MS of new Set([globalThis.MediaSource, globalThis.ManagedMediaSource, globalThis.WebKitMediaSource])) {
    if (!MS?.prototype?.addSourceBuffer) continue;
    if (!Object.hasOwn(MS.prototype, 'addSourceBuffer') && MS.prototype.addSourceBuffer.__iptvTap) continue;
    const orig = MS.prototype.addSourceBuffer;
    MS.prototype.addSourceBuffer = function (mime) { const sb = orig.call(this, mime); try { wrap(sb, mime); } catch (e) { console.warn(e); } return sb; };
    MS.prototype.addSourceBuffer.__iptvTap = true;
  }
}
