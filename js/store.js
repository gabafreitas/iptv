// Armazenamento local (IndexedDB). NÃO é um cofre: o navegador/iOS pode apagar estes dados.
const DB = 'iptv-pessoal', VER = 1;
let _db;
function open() {
  return _db ??= new Promise((res, rej) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      for (const s of ['kv', 'cat', 'rec', 'chunk']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s);
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function tx(store, mode, fn) {
  const d = await open();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode); let out;
    Promise.resolve(fn(t.objectStore(store))).then(v => out = v);
    t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
const rq = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
export const kv = {
  get: k => tx('kv', 'readonly', s => rq(s.get(k))),
  set: (k, v) => tx('kv', 'readwrite', s => rq(s.put(v, k))),
  del: k => tx('kv', 'readwrite', s => rq(s.delete(k))),
};
// Catálogo em blocos para não clonar um objeto gigante de uma vez.
export const cat = {
  putBlock: (gen, type, n, arr) => tx('cat', 'readwrite', s => rq(s.put(arr, `${gen}:${type}:${n}`))),
  getBlock: (gen, type, n) => tx('cat', 'readonly', s => rq(s.get(`${gen}:${type}:${n}`))),
  put: (gen, key, v) => tx('cat', 'readwrite', s => rq(s.put(v, `${gen}:${key}`))),
  get: (gen, key) => tx('cat', 'readonly', s => rq(s.get(`${gen}:${key}`))),
  dropGen: gen => tx('cat', 'readwrite', s => rq(s.delete(IDBKeyRange.bound(`${gen}:`, `${gen}:\uffff`)))),
  clear: () => tx('cat', 'readwrite', s => rq(s.clear())),
};
export const rec = {
  put: r => tx('rec', 'readwrite', s => rq(s.put(r, r.id))),
  get: id => tx('rec', 'readonly', s => rq(s.get(id))),
  all: () => tx('rec', 'readonly', s => rq(s.getAll())),
  del: id => tx('rec', 'readwrite', s => rq(s.delete(id))),
};
export const chunk = {
  put: (id, seq, blob) => tx('chunk', 'readwrite', s => rq(s.put(blob, `${id}:${String(seq).padStart(8, '0')}`))),
  all: id => tx('chunk', 'readonly', s => rq(s.getAll(IDBKeyRange.bound(`${id}:`, `${id}:\uffff`)))),
  drop: id => tx('chunk', 'readwrite', s => rq(s.delete(IDBKeyRange.bound(`${id}:`, `${id}:\uffff`)))),
  ids: () => tx('chunk', 'readonly', s => rq(s.getAllKeys())).then(k => [...new Set(k.map(x => x.split(':')[0]))]),
};
export async function wipeAll() {
  for (const s of ['kv', 'cat', 'rec', 'chunk']) await tx(s, 'readwrite', st => rq(st.clear()));
}
