// Verificação de contêiner: não confirma "Salvo" sem prova mínima de que o arquivo é válido.
async function boxes(blob, start, end) {
  const out = []; let o = start;
  while (o + 8 <= end) {
    const h = new DataView(await blob.slice(o, o + 16).arrayBuffer());
    let size = h.getUint32(0), type = String.fromCharCode(...new Uint8Array(await blob.slice(o + 4, o + 8).arrayBuffer())), hdr = 8;
    if (size === 1) { size = Number(h.getBigUint64(8)); hdr = 16; } else if (size === 0) size = end - o;
    if (size < hdr || o + size > end) { out.push({ type, o, size, bad: true }); break; }
    out.push({ type, o, size, hdr }); o += size;
  }
  return out;
}
// Retorna {ok, container, video, audio, reason}
export async function verifyRecording(blob, container) {
  if (!blob || !blob.size) return { ok: false, reason: 'Arquivo vazio.' };
  try {
    if (container === 'webm') {
      const b = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
      if (!(b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3)) return { ok: false, reason: 'Cabeçalho WebM inválido.' };
      return { ok: true, container, video: true, audio: true, note: 'WebM: faixas não inspecionadas em detalhe.' };
    }
    const top = await boxes(blob, 0, blob.size);
    if (top[0]?.type !== 'ftyp') return { ok: false, reason: 'Não é um MP4 válido (sem ftyp).' };
    const moov = top.find(b => b.type === 'moov');
    if (!moov) return { ok: false, reason: 'MP4 sem índice (moov) — arquivo incompleto.' };
    let video = false, audio = false; const codecs = [];
    const walk = async (s, e) => {
      for (const b of await boxes(blob, s, e)) {
        if (['trak', 'mdia', 'moov', 'minf', 'stbl'].includes(b.type)) await walk(b.o + b.hdr, b.o + b.size);
        else if (b.type === 'stsd') codecs.push(String.fromCharCode(...new Uint8Array(await blob.slice(b.o + b.hdr + 12, b.o + b.hdr + 16).arrayBuffer())));
        else if (b.type === 'hdlr') {
          const t = new Uint8Array(await blob.slice(b.o + b.hdr + 8, b.o + b.hdr + 12).arrayBuffer());
          const s4 = String.fromCharCode(...t); if (s4 === 'vide') video = true; if (s4 === 'soun') audio = true;
        }
      }
    };
    await walk(moov.o + moov.hdr, moov.o + moov.size);
    const hasData = top.some(b => b.type === 'mdat' || b.type === 'moof');
    if (!hasData) return { ok: false, reason: 'MP4 sem dados de mídia.' };
    if (!video) return { ok: false, reason: 'MP4 sem faixa de vídeo.' };
    if (!audio) return { ok: false, reason: 'MP4 sem faixa de áudio.' };
    const vc = codecs.find(c => ['avc1', 'avc3', 'hvc1', 'hev1', 'vp09', 'av01'].includes(c)), ac = codecs.find(c => ['mp4a', 'Opus', 'ac-3', 'ec-3', 'fLaC'].includes(c));
    if (!['avc1', 'avc3'].includes(vc) || ac !== 'mp4a') return { ok: false, reason: `MP4 com codecs ${vc || '?'}/${ac || '?'} em vez de H.264/AAC — pode não reproduzir no iPhone.`, codecs };
    return { ok: true, container: 'mp4', video, audio, codecs };
  } catch (e) { return { ok: false, reason: 'Falha ao inspecionar o arquivo: ' + e.message }; }
}
