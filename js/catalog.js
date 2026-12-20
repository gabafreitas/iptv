// Catálogo: grava em IndexedDB por "geração"; só troca o ponteiro quando TUDO foi baixado e gravado.
import { kv, cat } from './store.js';
import { norm } from './util.js';
const BLOCK = 5000;
const T = ['live', 'vod', 'series'];

function compact(kind, s, cmap) {
  const cid = String(s.category_id ?? '');
  if (kind === 'live') return { t: 'live', i: s.stream_id, n: s.name || '', c: cid, l: s.stream_icon || '' };
  if (kind === 'vod') return { t: 'vod', i: s.stream_id, n: s.name || '', c: cid, l: s.stream_icon || '', x: s.container_extension || '' };
  return { t: 'series', i: s.series_id, n: s.name || '', c: cid, l: s.cover || '', p: (s.plot || '').slice(0, 600) };
}

export class Catalog {
  constructor() { this.gen = null; this.items = { live: [], vod: [], series: [] }; this.cats = { live: [], vod: [], series: [] }; this.meta = null; this.favs = new Set(); }
  async load() {
    this.meta = await kv.get('catalogMeta');
    this.favs = new Set(await kv.get('favs') || []);
    if (!this.meta) return false;
    this.gen = this.meta.gen;
    for (const t of T) {
      const n = this.meta.blocks[t], out = [];
      for (let b = 0; b < n; b++) out.push(...(await cat.getBlock(this.gen, t, b) || []));
      this.items[t] = this._index(out, await cat.get(this.gen, `cats:${t}`) || [], t);
    }
    return true;
  }
  _index(arr, cats, t) {
    const names = new Map(cats.map(c => [String(c.category_id), c.category_name]));
    this.cats[t] = cats.map(c => ({ id: String(c.category_id), name: c.category_name }));
    for (const it of arr) { it.cn = names.get(it.c) || ''; it._k = norm(it.n + ' ' + it.cn); }
    return arr;
  }
  // progress(kind, state)
  async refresh(xt, signal, progress = () => { }) {
    const gen = Date.now(), blocks = {}, fresh = {}, freshCats = {};
    try {
      for (const t of T) {
        progress(t, 'baixando');
        const [cats, raw] = await xt.list(t, signal);
        if (!Array.isArray(cats) || !Array.isArray(raw)) throw new Error('Resposta inesperada do servidor em ' + t + '. Verifique usuário, senha e assinatura.');
        const arr = raw.map(s => compact(t, s));
        progress(t, 'gravando');
        let n = 0;
        for (let o = 0; o < arr.length; o += BLOCK) await cat.putBlock(gen, t, n++, arr.slice(o, o + BLOCK));
        blocks[t] = n; fresh[t] = arr; freshCats[t] = cats;
        await cat.put(gen, `cats:${t}`, cats);
      }
    } catch (e) { await cat.dropGen(gen); throw e; } // catálogo anterior permanece intacto
    const old = this.gen;
    await kv.set('catalogMeta', { gen, blocks, at: Date.now(), counts: Object.fromEntries(T.map(t => [t, fresh[t].length])) });
    if (old) cat.dropGen(old).catch(() => { });
    this.gen = gen; this.meta = await kv.get('catalogMeta');
    for (const t of T) this.items[t] = this._index(fresh[t], freshCats[t], t);
    return this.meta.counts;
  }
  async toggleFav(item) {
    const k = `${item.t}:${item.i}`;
    this.favs.has(k) ? this.favs.delete(k) : this.favs.add(k);
    await kv.set('favs', [...this.favs]); return this.favs.has(k);
  }
  isFav(item) { return this.favs.has(`${item.t}:${item.i}`); }
  // Retorna array completo filtrado (150k: linear em memória, ~dezenas de ms).
  query(tab, text, catId) {
    const q = norm(text).trim().split(/\s+/).filter(Boolean);
    const pool = tab === 'fav' ? T.flatMap(t => this.items[t].filter(i => this.favs.has(`${t}:${i.i}`))) : this.items[tab];
    return pool.filter(it => (!catId || it.c === catId) && q.every(w => it._k.includes(w)));
  }
  catsFor(tab) { return tab === 'fav' ? [] : this.cats[tab]; }
  get total() { return T.reduce((a, t) => a + this.items[t].length, 0); }
}
