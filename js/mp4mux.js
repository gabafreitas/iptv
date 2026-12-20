// Muxer MP4 mínimo: fMP4 (init + moof/mdat) → MP4 comum, SEM recodificar (cópia de amostras H.264/AAC).
// Corte inicial no quadro exibido via lista de edição (elst) a partir do keyframe anterior.
const td = new TextDecoder(), enc = new TextEncoder();
const u32 = (b, o) => (b[o] << 24 | b[o + 1] << 16 | b[o + 2] << 8 | b[o + 3]) >>> 0;
const i32 = (b, o) => u32(b, o) | 0;
const u64 = (b, o) => u32(b, o) * 4294967296 + u32(b, o + 4);
const typ = (b, o) => td.decode(b.subarray(o, o + 4));
function* boxes(b, s = 0, e = b.length) {
  for (let o = s; o + 8 <= e;) {
    let size = u32(b, o), hdr = 8; const type = typ(b, o + 4);
    if (size === 1) { size = u64(b, o + 8); hdr = 16; } else if (size === 0) size = e - o;
    if (size < hdr || o + size > e) return;
    yield { type, start: o, end: o + size, body: o + hdr }; o += size;
  }
}
const child = (b, p, t) => { for (const c of boxes(b, p.body, p.end)) if (c.type === t) return c; return null; };

// mpegts.js declara AAC-LC com sinalização SBR "explícita" falsa (núcleo == extensão): decodificadores leem como HE-AAC e
// reproduzem a metade da frequência. Se detectado (AOT 5 com extSfIdx == sfIdx), reescreve o esds com ASC LC simples.
function fixAacStsd(stsd) {
  const b = stsd; if (typ(b, 16 + 4) !== 'mp4a') return stsd;
  const entStart = 16, entSize = u32(b, entStart), kids = entStart + 8 + 28;
  let esds = null; for (const c of boxes(b, kids, entStart + entSize)) if (c.type === 'esds') esds = c;
  if (!esds) return stsd;
  let i = esds.body + 4; const rd = () => { let l = 0, n = 0, c; do { c = b[i++]; l = (l << 7) | (c & 0x7f); n++; } while (c & 0x80 && n < 4); return l; };
  i = esds.body + 4; if (b[i++] !== 3) return stsd; rd(); i += 3;                   // ES_Descriptor: ES_ID(2)+flags(1)
  if (b[i++] !== 4) return stsd; rd(); i += 13;                                      // DecoderConfigDescriptor: 13 bytes fixos
  if (b[i++] !== 5) return stsd; const al = rd(), a0 = i; const asc = b.subarray(a0, a0 + al);
  let bits = 0n; for (const x of asc) bits = (bits << 8n) | BigInt(x); const tot = BigInt(asc.length * 8);
  const get = (off, n) => Number((bits >> (tot - BigInt(off + n))) & ((1n << BigInt(n)) - 1n));
  if (get(0, 5) !== 5) return stsd; const sf = get(5, 4), ch = get(9, 4), ext = get(13, 4);
  if (sf !== ext || sf === 15) return stsd;                                          // HE-AAC verdadeiro: mantém
  const fixed = new Uint8Array([(2 << 3) | (sf >> 1), ((sf & 1) << 7) | (ch << 3)]);
  const ds = [5, fixed.length, ...fixed], slc = [6, 1, 2];
  // reconstrói tudo a partir do esds original: copia os 13 bytes do DecoderConfig e remonta com tamanhos novos
  const dcBytes = b.subarray(a0 - 1 - 1 - 13, a0 - 1 - 1); // 13 bytes do DecoderConfig (antes do tag 5 e seu length de 1 byte)
  const decCfg = [4, 13 + ds.length, ...dcBytes, ...ds];
  const es = [3, 3 + decCfg.length + slc.length, 0, 0, 0, ...decCfg, ...slc];
  const newEsds = box('esds', new Uint8Array([0, 0, 0, 0, ...es]));
  const head = b.slice(entStart + 8, kids), pre = b.slice(0, entStart);
  const mp4a = box('mp4a', head, newEsds), out = new Uint8Array(pre.length + mp4a.length); out.set(pre); out.set(mp4a, pre.length);
  new DataView(out.buffer).setUint32(0, out.length); return out;
}

// ---------- leitura ----------
export function parseInit(b) {
  const moov = [...boxes(b)].find(x => x.type === 'moov'); if (!moov) return null;
  const tracks = [];
  for (const trak of boxes(b, moov.body, moov.end)) {
    if (trak.type !== 'trak') continue;
    const tkhd = child(b, trak, 'tkhd'), mdia = child(b, trak, 'mdia'); if (!tkhd || !mdia) continue;
    const mdhd = child(b, mdia, 'mdhd'), hdlr = child(b, mdia, 'hdlr'), minf = child(b, mdia, 'minf');
    const stbl = minf && child(b, minf, 'stbl'), stsd = stbl && child(b, stbl, 'stsd');
    const v = b[tkhd.body], tkOff = tkhd.body + (v === 1 ? 4 + 8 + 8 : 4 + 4 + 4);
    const mdOff = mdhd.body + (b[mdhd.body] === 1 ? 4 + 8 + 8 : 4 + 4 + 4);
    const sub = (x) => x && b.slice(x.start, x.end);
    tracks.push({
      id: u32(b, tkOff), timescale: u32(b, mdOff), handler: typ(b, hdlr.body + 8),
      codec: stsd ? typ(b, stsd.body + 12) : '?',
      width: u32(b, tkhd.end - 8), height: u32(b, tkhd.end - 4), matrix: b.slice(tkhd.end - 44, tkhd.end - 8), volume: (b[tkhd.end - 48] << 8) | b[tkhd.end - 47],
      hdlr: sub(hdlr), media: sub(minf && (child(b, minf, 'vmhd') || child(b, minf, 'smhd'))), dinf: sub(minf && child(b, minf, 'dinf')), stsd: stsd && fixAacStsd(sub(stsd)),
    });
  }
  return tracks;
}
// Retorna runs: {trackId, baseDts, samples:[{dur,size,flags,cto,off}]} com off = posição da amostra DENTRO de b.
export function parseFragments(b) {
  const runs = [];
  for (const moof of boxes(b)) {
    if (moof.type !== 'moof') continue;
    let nextBase = moof.start;
    for (const traf of boxes(b, moof.body, moof.end)) {
      if (traf.type !== 'traf') continue;
      const tfhd = child(b, traf, 'tfhd'), tfdt = child(b, traf, 'tfdt'); if (!tfhd) continue;
      const fl = u32(b, tfhd.body) & 0xffffff; let p = tfhd.body + 4;
      const trackId = u32(b, p); p += 4;
      let base = null, dDur = 0, dSize = 0, dFlags = 0;
      if (fl & 1) { base = u64(b, p); p += 8; } if (fl & 2) p += 4;
      if (fl & 8) { dDur = u32(b, p); p += 4; } if (fl & 0x10) { dSize = u32(b, p); p += 4; } if (fl & 0x20) { dFlags = u32(b, p); p += 4; }
      if (base == null) base = (fl & 0x20000) ? moof.start : nextBase;
      let baseDts = 0; if (tfdt) baseDts = b[tfdt.body] === 1 ? u64(b, tfdt.body + 4) : u32(b, tfdt.body + 4);
      let cursor = base;
      for (const trun of boxes(b, traf.body, traf.end)) {
        if (trun.type !== 'trun') continue;
        const ver = b[trun.body], f = u32(b, trun.body) & 0xffffff, n = u32(b, trun.body + 4); let q = trun.body + 8;
        let off = base; if (f & 1) { off = base + i32(b, q); q += 4; } else off = cursor;
        let first = null; if (f & 4) { first = u32(b, q); q += 4; }
        const samples = [];
        for (let i = 0; i < n; i++) {
          let dur = dDur, size = dSize, flags = dFlags, cto = 0;
          if (f & 0x100) { dur = u32(b, q); q += 4; } if (f & 0x200) { size = u32(b, q); q += 4; }
          if (f & 0x400) { flags = u32(b, q); q += 4; } else if (i === 0 && first != null) flags = first;
          if (f & 0x800) { cto = ver ? i32(b, q) : u32(b, q); q += 4; }
          samples.push({ dur, size, flags, cto, off }); off += size;
        }
        cursor = off; nextBase = off;
        runs.push({ trackId, baseDts, samples: samples.slice() });
        baseDts += samples.reduce((a, s) => a + s.dur, 0);
      }
    }
  }
  return runs;
}
export const topLevel = b => [...boxes(b)].map(x => x.type);
export const listBoxes = b => [...boxes(b)];
export const isSync = s => !(s.flags & 0x10000);

// ---------- escrita ----------
function box(type, ...parts) {
  const len = parts.reduce((a, p) => a + p.length, 0), out = new Uint8Array(8 + len);
  new DataView(out.buffer).setUint32(0, 8 + len); out.set(enc.encode(type), 4);
  let o = 8; for (const p of parts) { out.set(p, o); o += p.length; } return out;
}
const U32 = (...v) => { const o = new Uint8Array(v.length * 4), d = new DataView(o.buffer); v.forEach((x, i) => d.setInt32(i * 4, x | 0)); return o; };
const U64 = x => { const o = new Uint8Array(8), d = new DataView(o.buffer); d.setUint32(0, Math.floor(x / 4294967296)); d.setUint32(4, x >>> 0); return o; };
const ID_MATRIX = new Uint8Array([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x40, 0, 0, 0]);
const rle = (arr, same) => { const out = []; for (const x of arr) { const l = out[out.length - 1]; if (l && same(l.v, x)) l.n++; else out.push({ n: 1, v: x }); } return out; };

/**
 * tracks: Map key → {init: infoDeParseInit, runs:[{chunk:Blob, baseDts, samples, off(sec) }]} (runs na ordem de chegada)
 * t0,t1: tempos (s) na linha do tempo da mídia: primeiro quadro visível e instante de parada.
 * Retorna {blob, duration, startApprox, info}
 */
export function buildMp4(tracksIn, t0, t1) {
  const tracks = [...tracksIn.values()].filter(t => t.runs.length && t.init);
  const vt = tracks.find(t => t.init.handler === 'vide');
  const sec = (t, s) => s / t.init.timescale;
  // 1) achatar amostras de cada trilha em ordem de decodificação com tempos absolutos
  for (const t of tracks) {
    t.flat = []; let prevEnd = null;
    for (const r of t.runs) {
      let dts = r.baseDts;
      if (prevEnd != null && dts > prevEnd && sec(t, dts - prevEnd) < 2) { const l = t.flat[t.flat.length - 1]; if (l) l.dur += dts - prevEnd; } // pequena lacuna
      for (const s of r.samples) { t.flat.push({ ...s, run: r, dts, abs: sec(t, dts) + r.off }); dts += s.dur; }
      prevEnd = dts;
    }
  }
  // 2) janela de cada trilha
  let startApprox = false, T0 = t0, T1 = t1;
  const win = new Map();
  if (vt) {
    const f = vt.flat; let F = -1;
    for (let i = 0; i < f.length; i++) { const pts = f[i].abs + sec(vt, f[i].cto); if (pts <= t0 + 1e-4 && (F < 0 || pts >= f[F].abs + sec(vt, f[F].cto))) F = i; }
    let K = -1; const ptsOf = i => f[i].abs + sec(vt, f[i].cto);
    if (F >= 0) for (let i = F; i >= 0; i--) if (isSync(f[i])) { K = i; break; }
    if (K < 0) { K = f.findIndex(isSync); startApprox = true; F = K; if (K < 0) throw new Error('Sem quadro-chave (keyframe) na gravação.'); }
    else if (ptsOf(F) < ptsOf(K) - 1e-4) { F = K; startApprox = true; }
    T0 = ptsOf(F);
    let L = -1; for (let i = f.length - 1; i >= 0; i--) if (ptsOf(i) < t1 - 1e-4 && ptsOf(i) >= T0) { if (L < 0 || ptsOf(i) > ptsOf(L)) L = i; }
    if (L < 0) L = F;
    let end = L; for (let i = 0; i < f.length; i++) if (ptsOf(i) <= ptsOf(L) + 1e-6 && i > end) end = i;
    T1 = ptsOf(L) + sec(vt, f[L].dur);
    win.set(vt, { a: K, b: end, mediaTime: Math.round((T0 - f[K].abs) * vt.init.timescale) });
  }
  for (const t of tracks) {
    if (t === vt) continue;
    const f = t.flat; let a = 0;
    for (let i = 0; i < f.length; i++) { if (f[i].abs <= T0 + 1e-6) a = i; else break; }
    let b = a; for (let i = a; i < f.length; i++) if (f[i].abs < T1 - 1e-6) b = i;
    const lead = T0 - f[a].abs;                       // ≥0: amostra anterior ao início
    win.set(t, { a, b, mediaTime: lead >= 0 ? Math.round(lead * t.init.timescale) : -1, delay: lead < 0 ? -lead : 0 });
  }
  const durSec = Math.max(0.001, T1 - T0), movDur = Math.round(durSec * 1000);

  // 3) dados (mdat) e tabelas
  const ftyp = box('ftyp', enc.encode('isom'), U32(512), enc.encode('isomiso2avc1mp41'));
  const parts = []; let pos = 0; const mdatHdr = 16; const base = ftyp.length + mdatHdr;
  const tables = new Map(tracks.map(t => [t, { chunks: [], sizes: [], durs: [], ctos: [], sync: [] }]));
  // percorre runs na ordem de chegada global para intercalar
  const order = [];
  for (const t of tracks) { const w = win.get(t); for (let i = w.a; i <= w.b; i++) order.push({ t, s: t.flat[i], i }); }
  // agrupa amostras consecutivas da mesma run/trilha em um pedaço contíguo
  const arrival = tracks.flatMap(t => t.runs.map((r, ri) => ({ t, r, ri }))).sort((x, y) => (x.r.seq ?? 0) - (y.r.seq ?? 0));
  for (const { t, r } of arrival) {
    const w = win.get(t), tb = tables.get(t);
    const sel = t.flat.slice(w.a, w.b + 1).filter(s => s.run === r); if (!sel.length) continue;
    const first = sel[0].off, last = sel[sel.length - 1]; const bytes = last.off + last.size - first;
    parts.push(r.chunk.slice(first, first + bytes));
    tb.chunks.push({ off: base + pos, n: sel.length }); pos += bytes;
    for (const s of sel) { tb.sizes.push(s.size); tb.durs.push(s.dur); tb.ctos.push(s.cto); tb.sync.push(isSync(s)); }
  }
  const mdatSize = mdatHdr + pos;
  const mdat = new Uint8Array(16); new DataView(mdat.buffer).setUint32(0, 1); mdat.set(enc.encode('mdat'), 4); mdat.set(U64(mdatSize), 8);

  const traks = tracks.map((t, idx) => {
    const tb = tables.get(t), w = win.get(t), id = idx + 1, ts = t.init.timescale;
    const total = tb.durs.reduce((a, b) => a + b, 0);
    const stts = box('stts', U32(0), U32(rle(tb.durs, (a, b) => a === b).length), ...rle(tb.durs, (a, b) => a === b).map(e => U32(e.n, e.v)));
    const neg = tb.ctos.some(c => c < 0), hasCto = tb.ctos.some(c => c !== 0);
    const ctr = rle(tb.ctos, (a, b) => a === b);
    const ctts = hasCto ? box('ctts', U32(neg ? 0x01000000 : 0, ctr.length), ...ctr.map(e => U32(e.n, e.v))) : new Uint8Array(0);
    const syncIdx = []; tb.sync.forEach((s, i) => { if (s) syncIdx.push(i + 1); });
    const stss = t.init.handler === 'vide' ? box('stss', U32(0, syncIdx.length), ...syncIdx.map(i => U32(i))) : new Uint8Array(0);
    const stsc = box('stsc', U32(0, tb.chunks.length), ...tb.chunks.map((c, i) => U32(i + 1, c.n, 1)));
    const stsz = box('stsz', U32(0, 0, tb.sizes.length), ...tb.sizes.map(s => U32(s)));
    const big = tb.chunks.some(c => c.off > 0xffffffff);
    const stco = big ? box('co64', U32(0, tb.chunks.length), ...tb.chunks.map(c => U64(c.off))) : box('stco', U32(0, tb.chunks.length), ...tb.chunks.map(c => U32(c.off)));
    const stbl = box('stbl', t.init.stsd, stts, ctts, stss, stsc, stsz, stco);
    const minf = box('minf', t.init.media || new Uint8Array(0), t.init.dinf, stbl);
    const mdhd = box('mdhd', U32(0, 0, 0, ts, total, 0x55c40000));
    const mdia = box('mdia', mdhd, t.init.hdlr, minf);
    const tkhd = box('tkhd', U32(7, 0, 0, id, 0, movDur, 0, 0, 0, t.init.volume << 16), t.init.matrix || ID_MATRIX, U32(t.init.width, t.init.height));
    const entries = []; if (w.delay) entries.push(U32(Math.round(w.delay * 1000), -1, 0x00010000));
    entries.push(U32(movDur, w.mediaTime < 0 ? 0 : w.mediaTime, 0x00010000));
    const elst = box('elst', U32(0, entries.length), ...entries);
    return box('trak', tkhd, box('edts', elst), mdia);
  });
  const mvhd = box('mvhd', U32(0, 0, 0, 1000, movDur, 0x00010000, 0x01000000, 0, 0), ID_MATRIX, new Uint8Array(24), U32(tracks.length + 1));
  const moov = box('moov', mvhd, ...traks);
  const blob = new Blob([ftyp, mdat, ...parts, moov], { type: 'video/mp4' });
  return { blob, duration: durSec, startApprox, start: T0, end: T1, samples: [...tables.values()].map(x => x.sizes.length) };
}
