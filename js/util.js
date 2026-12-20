// Utilidades pequenas, sem dependências.
export const norm = s => (s ?? '').toString().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export const $ = (s, r = document) => r.querySelector(s);
export const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
};
export function fmtDur(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  const p = n => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}
export function fmtBytes(n) {
  if (n == null) return '—';
  const u = ['B', 'KB', 'MB', 'GB']; let i = 0;
  while (n >= 1024 && i < 3) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}
// Remove caracteres inválidos em nomes de arquivo (iOS/Windows/Android).
export function sanitizeName(s) {
  let r = (s ?? '').toString().replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  if (r.length > 120) r = r.slice(0, 120).trim();
  return r || 'Gravação';
}
// Nome único: "Base.ext", "Base - 2.ext", ...
export function uniqueName(base, ext, taken) {
  const set = new Set([...taken].map(x => x.toLowerCase()));
  let n = 1, name = `${base}.${ext}`;
  while (set.has(name.toLowerCase())) { n++; name = `${base} - ${n}.${ext}`; }
  return name;
}
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const b64url = s => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
