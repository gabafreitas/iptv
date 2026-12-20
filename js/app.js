import { $, el, norm, fmtDur, fmtBytes } from './util.js';
import * as store from './store.js';
import { Xtream, XtreamError, normalizeServer } from './xtream.js';
import { Catalog } from './catalog.js';
import { Player } from './player.js';
import { Recorder, capabilities, recoverInterrupted } from './recorder.js';
import { SegRecorder, recoverSegments } from './segrec.js';
import { hasMse, nativeHls } from './engine.js';

export const VERSION = '0.3.0';
const PAGE = 100;
const dev = new URLSearchParams(location.search).has('dev'); // só testes em desktop: aceita WebM
const S = { tab: 'live', q: '', cat: '', shown: 0, rows: [], acct: null, proxy: null, xt: null, refreshing: false, lastRec: null };
const cat = new Catalog();
const video = $('#video');
const status = $('#status');
const isIOS = /iPhone|iPod|iPad/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const vlcButton = el('button', { class: 'pill primary', hidden: true }, 'Abrir no VLC');
$('#bar').prepend(vlcButton);

/* ---------- Mensagens e estado do player ---------- */
const STATUS = { connecting: 'Conectando…', loading: 'Carregando…', playing: '', reconnecting: 'Reconectando…', stopped: '', 'needs-tap': 'Toque no vídeo para iniciar' };
const player = new Player(video, (st, msg) => {
  status.className = st === 'error' ? 'err' : '';
  vlcButton.hidden = st !== 'error';
  status.textContent = st === 'error' ? (msg || 'O vídeo não abriu.') + ' (Alternativa: abrir no VLC.)' : STATUS[st] ?? '';
  if (st === 'error' && recorder.active) recorder.stop();
});

/* ---------- Gravação ---------- */
// Dois gravadores: (1) SegRecorder = remux dos segmentos que o player MSE já recebeu (principal);
// (2) Recorder = captureStream+MediaRecorder (só para arquivos progressivos/nativos, se o navegador permitir).
const segRec = new SegRecorder(video, (st, info) => renderRec(st, info));
const capRec = new Recorder(video, (st, info) => renderRec(st, info), { allowWebm: dev });
let curRec = capRec;
const recorder = {
  get state() { return curRec.state; }, get active() { return segRec.active || capRec.active; }, get mr() { return curRec.mr; },
  start(t) { curRec = player.isMse ? segRec : capRec; return curRec.start(t); }, stop() { return curRec.stop(); },
};
const recBtn = $('#btnRec'), recInfo = $('#recInfo');
function renderRec(st, i = {}) {
  recBtn.classList.toggle('rec', st === 'recording');
  recBtn.disabled = ['preparing', 'stopping', 'saving'].includes(st);
  recBtn.textContent = { idle: '⏺ Gravar', error: '⏺ Gravar', saved: '⏺ Gravar', preparing: 'Preparando…', recording: `⏹ Parar gravação · ${fmtDur(i.seconds || 0)}`, stopping: 'Finalizando…', saving: 'Salvando…' }[st] || '⏺ Gravar';
  recInfo.hidden = ['idle'].includes(st);
  recInfo.replaceChildren();
  if (st === 'preparing') recInfo.append('Preparando gravação… (só marcamos "Gravando" quando chegarem dados reais)');
  else if (st === 'recording') recInfo.append(`Gravando ${fmtDur(i.seconds)} · ${fmtBytes(i.bytes)} — ${i.title}`);
  else if (st === 'stopping' || st === 'saving') recInfo.append('Salvando e verificando o arquivo…');
  else if (st === 'error') recInfo.append(el('div', { class: 'msg bad' }, '✖ ' + i.message));
  else if (st === 'saved') {
    S.lastRec = i.record;
    if (i.note) recInfo.append(el('div', { class: 'muted small' }, i.note));
    recInfo.append(el('div', { class: 'msg ok' }, `✔ Salvo no app: ${i.name} (${fmtBytes(i.size)}). Ainda não está em Arquivos/Fotos.`),
      el('div', { class: 'row' }, el('button', { class: 'pill primary', onclick: () => exportRec(i.record) }, 'Salvar/Compartilhar…'), el('button', { class: 'pill', onclick: () => openRecs(i.record.id) }, 'Abrir')));
  }
}
recBtn.addEventListener('click', async () => {
  if (recorder.state === 'recording') return recorder.stop();
  if (!player.item) return renderRec('error', { message: 'Toque em um canal ou filme antes de gravar.' });
  if (!player.started || player.failed || video.paused) return renderRec('error', { message: 'Aguarde o vídeo começar a reproduzir.' });
  recorder.start(titleFor(player.item));
});
const titleFor = it => it.title || it.n;

async function exportRec(r) {
  const type = r.container === 'mp4' ? 'video/mp4' : 'video/webm';
  const file = new File([r.blob], r.name, { type });
  try {
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: r.name }); }
    else { const a = el('a', { href: URL.createObjectURL(file), download: r.name }); document.body.append(a); a.click(); a.remove(); }
    await store.rec.put({ ...r, exported: true, exportedAt: Date.now() });
    recInfo.append(el('div', { class: 'msg ok' }, 'Enviado ao menu do iOS. O destino (Arquivos, Fotos, AirDrop…) foi escolhido por você; o app não consegue confirmar qual.'));
  } catch (e) { if (e.name !== 'AbortError') recInfo.append(el('div', { class: 'msg bad' }, 'Não foi possível exportar: ' + e.message)); }
}

/* ---------- Reprodução ---------- */
function ensureAcct() {
  if (S.xt) return true;
  openAccount('Digite os dados da assinatura para reproduzir.'); return false;
}
// A URL autenticada só é construída no gesto de abrir o VLC, nunca na lista.
const playerChoice = el('select', { 'aria-label': 'Reproduzir em' },
  el('option', { value: 'ask' }, 'Perguntar ao abrir'),
  el('option', { value: 'ts' }, 'VLC · MPEG-TS'),
  el('option', { value: 'm3u8' }, 'VLC · HLS'),
  el('option', { value: 'web' }, 'Neste navegador'));
const vlcHelp = () => el('p', { class: 'small muted' },
  'O VLC recebe o endereço do vídeo com os dados da assinatura. A gravação do IPTV Pessoal só funciona no player interno. ',
  el('a', { href: 'https://apps.apple.com/br/app/vlc-media-player/id650377962', target: '_blank', rel: 'noopener noreferrer', style: 'color:var(--acc)' }, 'Instalar VLC grátis'));
$('#mAccount').after(el('div', {}, el('label', {}, 'Reproduzir em', playerChoice), vlcHelp()));
function rememberPlayer(mode) {
  playerChoice.value = mode;
  store.kv.set('playerMode', mode).catch(() => banner('A escolha vale só até fechar o app.'));
}
playerChoice.onchange = () => rememberPlayer(playerChoice.value);
const pickTitle = el('h2', { id: 'pickTitle' });
const rememberChoice = el('input', { type: 'checkbox' });
const pick = el('dialog', { 'aria-labelledby': 'pickTitle' });
const pickButtons = el('div', { class: 'menu' });
pick.append(pickTitle, pickButtons, el('label', { class: 'chk' }, rememberChoice, 'Lembrar minha escolha'),
  vlcHelp(), el('button', { class: 'pill', onclick: () => pick.close() }, 'Cancelar'));
document.body.append(pick);
function choosePlayer(item) {
  pickTitle.textContent = titleFor(item);
  rememberChoice.checked = false;
  pickButtons.replaceChildren();
  const option = (label, mode, primary = false) => {
    pickButtons.append(el('button', { class: primary ? 'primary' : '', onclick: () => {
      if (rememberChoice.checked) rememberPlayer(mode);
      pick.close();
      play(item, mode);
    } }, label));
  };
  option('Abrir no VLC', 'ts', true);
  if (item.t === 'live') option('Abrir no VLC em HLS', 'm3u8');
  option('Reproduzir aqui', 'web');
  pick.showModal();
}
function launchVlc(item, mode) {
  const ext = item.t === 'live' ? mode : item.x || 'mp4';
  if (!/^[a-z0-9]{1,12}$/i.test(ext) || !/^[\w-]+$/.test(String(item.i ?? ''))) {
    banner('Endereço de vídeo inválido. Atualize o catálogo.'); return;
  }
  // Envia diretamente ao provedor sem expor o token de um eventual proxy ao VLC.
  const stream = new Xtream(S.acct).mediaUrl(item, ext);
  const deepLink = 'vlc-x-callback://x-callback-url/stream?url=' + encodeURIComponent(stream);
  stopAll();
  const hint = el('div', { class: 'row', style: 'margin:0 14px 8px;font-size:14px' },
    el('span', { style: 'flex:1;min-width:0;overflow-wrap:anywhere' }, titleFor(item)),
    el('button', { class: 'pill', onclick: () => choosePlayer(item) }, 'Opções de vídeo'),
    el('button', { class: 'icon', 'aria-label': 'Dispensar', onclick: () => hint.remove() }, '×'));
  hint.id = 'vlcHint';
  $('#tools').before(hint);
  try { location.assign(deepLink); }
  catch { choosePlayer(item); }
}
vlcButton.onclick = () => { if (player.item) choosePlayer(player.item); };
async function play(item, mode = playerChoice.value) {
  if (!ensureAcct()) return;
  if (mode === 'ask') return choosePlayer(item);
  if (recorder.active) {
    await recorder.stop();
    if (recorder.active) return;
    // O iOS pode exigir um novo toque após a finalização assíncrona.
    if (mode !== 'web') return choosePlayer(item);
  }
  $('#vlcHint')?.remove();
  if (mode === 'ts' || mode === 'm3u8') return launchVlc(item, mode);
  $('#stage').hidden = false;
  $('#nowTitle').textContent = titleFor(item);
  S.current = item;
  const ext = item.x;
  const mse = item.t === 'live' && $('#oEngine').value !== 'native' && hasMse();
  video.crossOrigin = (!mse && ($('#oCors').checked || S.proxy)) ? 'anonymous' : null; // MSE não precisa; captureStream/nativo sim
  segRec.reset();
  await player.load(item, S.xt.mediaUrl(item, item.t === 'live' ? $('#oLiveFmt').value : ext), { engine: $('#oEngine').value, live: $('#oLiveFmt').value });
  keepAwake();
}
let wl; async function keepAwake() { try { wl = await navigator.wakeLock?.request('screen'); } catch { } }
async function stopAll() {
  $('#vlcHint')?.remove();
  if (recorder.active) await recorder.stop();
  player.stop(); segRec.reset(); setFs(false); $('#stage').hidden = true; try { await wl?.release(); } catch { }
}

/* Áudio liga/desliga: só o que você ouve. (Se a gravação continua com áudio nesse estado é um teste pendente no iPhone.) */
$('#btnAudio').addEventListener('click', e => {
  video.muted = !video.muted;
  e.currentTarget.textContent = video.muted ? '🔇 Áudio desligado' : '🔊 Áudio ligado';
  e.currentTarget.setAttribute('aria-pressed', video.muted);
});

/* ---------- Tela cheia ---------- */
let hideT;
function setFs(on) {
  document.body.classList.toggle('fs', on);
  $('#btnFs').textContent = on ? '⤡ Voltar' : '⤢ Tela cheia';
  if (on) { showUi(); } else { clearTimeout(hideT); document.body.classList.remove('hide-ui'); }
  if (on && $('#oNative').checked && video.webkitEnterFullscreen) { try { video.webkitEnterFullscreen(); } catch { } }
}
function showUi() { // só gestos reais do usuário chamam isto
  document.body.classList.remove('hide-ui'); clearTimeout(hideT);
  hideT = setTimeout(() => document.body.classList.add('hide-ui'), 5000);
}
$('#btnFs').addEventListener('click', e => { e.stopPropagation(); setFs(!document.body.classList.contains('fs')); });
let lastTap = 0;
$('#videoWrap').addEventListener('pointerup', e => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (!e.isTrusted) return; // eventos sintéticos não mantêm a barra
    if (video.paused && player.item && !player.started) video.play().catch(() => { });
  const now = Date.now();
  if (now - lastTap < 300) { setFs(!document.body.classList.contains('fs')); lastTap = 0; return; }
  lastTap = now;
  if (document.body.classList.contains('fs')) showUi();
});
$('#bar').addEventListener('pointerdown', e => { if (e.isTrusted && document.body.classList.contains('fs')) showUi(); });
video.addEventListener('webkitendfullscreen', () => { if (!video.paused) video.play().catch(() => { }); });

/* ---------- Picture-in-Picture (somente o do sistema) ---------- */
const pipBtn = $('#btnPip');
const pipOk = () => (video.webkitSupportsPresentationMode?.('picture-in-picture')) || (document.pictureInPictureEnabled && !video.disablePictureInPicture);
if (pipOk()) pipBtn.hidden = false;
pipBtn.addEventListener('click', async () => {
  try {
    if (video.webkitPresentationMode === 'picture-in-picture') video.webkitSetPresentationMode('inline');
    else if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else if (video.webkitSetPresentationMode && video.webkitSupportsPresentationMode('picture-in-picture')) video.webkitSetPresentationMode('picture-in-picture');
    else await video.requestPictureInPicture();
  } catch (e) { status.className = 'err'; status.textContent = 'PiP indisponível: ' + e.message; }
});
// Tentativa de PiP automático ao sair do app (o iOS pode exigir gesto; resultado é verificado no aparelho).
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'hidden' && player.playing && !document.pictureInPictureElement && video.webkitPresentationMode !== 'picture-in-picture') {
    try { if (video.requestPictureInPicture) await video.requestPictureInPicture(); } catch { /* sem gesto: esperado em muitos casos */ }
  }
  if (document.visibilityState === 'visible') {
    if (curRec === capRec && capRec.state === 'recording' && capRec.mr?.state !== 'recording') capRec.stop();
    if (player.playing) keepAwake();
  }
});
// Fechar o PiP pelo X (com o app em segundo plano) encerra vídeo e áudio.
const onPipLeave = () => { if (document.visibilityState === 'hidden') stopAll(); };
video.addEventListener('leavepictureinpicture', onPipLeave);
video.addEventListener('webkitpresentationmodechanged', () => {
  if (video.webkitPresentationMode === 'inline' && document.visibilityState === 'hidden') stopAll();
});

/* ---------- Lista / busca / abas ---------- */
const list = $('#list');
function banner(msg) { const b = $('#banner'); b.hidden = !msg; b.textContent = msg || ''; }
function renderCats() {
  const sel = $('#catSel'); sel.replaceChildren(el('option', { value: '' }, 'Todas as categorias'));
  for (const c of cat.catsFor(S.tab)) sel.append(el('option', { value: c.id }, c.name));
  sel.value = S.cat; sel.hidden = S.tab === 'fav';
}
function runQuery() { S.rows = cat.query(S.tab, S.q, S.cat); S.shown = 0; list.replaceChildren(); list.scrollTop = 0; more(); }
function emptyState() {
  const box = el('div', { class: 'empty' }, el('img', { src: 'icons/logo.png', alt: '' }));
  const add = (h, p, btn) => { box.append(el('h2', {}, h), el('p', {}, p)); if (btn) box.append(btn); };
  if (!S.acct && !S.xt) add('IPTV Pessoal', 'Seu sinal, do seu jeito.', el('button', { class: 'pill primary', onclick: () => openAccount() }, 'Configurar assinatura'));
  else if (!cat.meta) add('Catálogo ainda não carregado', 'Baixe o catálogo da sua assinatura.', el('button', { class: 'pill primary', onclick: refresh }, 'Atualizar catálogo'));
  else if (S.tab === 'fav' && !cat.favs.size) add('Sem favoritos', 'Toque na ★ de um item para favoritar.');
  else if (!cat.items[S.tab === 'fav' ? 'live' : S.tab].length && S.tab !== 'fav') add('Lista vazia', 'A assinatura não retornou itens nesta aba. (Isso é diferente de "busca sem resultados".)');
  else add('Nenhum resultado', S.q ? `Nada encontrado para "${S.q}".` : 'Nada nesta categoria.');
  list.append(box);
}
function more() {
  list.querySelector('.sentinel')?.remove();
  if (!S.rows.length) { list.replaceChildren(); emptyState(); return; }
  const frag = document.createDocumentFragment();
  for (const it of S.rows.slice(S.shown, S.shown + PAGE)) frag.append(row(it));
  S.shown += PAGE; list.append(frag);
  if (S.shown < S.rows.length) { const s = el('div', { class: 'sentinel', style: 'height:1px' }); list.append(s); io.observe(s); }
}
const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) more(); }, { root: list, rootMargin: '600px' });
function row(it) {
  const fav = el('button', { class: 'fav' + (cat.isFav(it) ? ' on' : ''), 'aria-label': 'Favoritar', 'aria-pressed': cat.isFav(it), onclick: async e => { e.stopPropagation(); const on = await cat.toggleFav(it); fav.classList.toggle('on', on); fav.setAttribute('aria-pressed', on); fav.textContent = on ? '★' : '☆'; if (S.tab === 'fav' && !on) runQuery(); } }, cat.isFav(it) ? '★' : '☆');
  const logo = el('img', { class: 'logo', loading: 'lazy', alt: '', referrerpolicy: 'no-referrer', src: it.l || '', onerror: e => { e.target.style.visibility = 'hidden'; } });
  const r = el('div', { class: 'item', role: 'button', tabindex: 0 }, logo, el('div', { class: 'txt' }, el('div', { class: 't' }, it.n), el('div', { class: 'c' }, (it.t === 'series' ? 'Série · ' : it.t === 'vod' ? 'Filme · ' : '') + it.cn)), fav);
  let lp; r.addEventListener('pointerdown', () => { lp = setTimeout(() => { lp = 'done'; fav.click(); navigator.vibrate?.(20); }, 600); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) r.addEventListener(ev, () => { if (lp !== 'done') clearTimeout(lp); });
  r.addEventListener('click', () => { if (lp === 'done') { lp = null; return; } it.t === 'series' ? openSeries(it) : play(it); });
  return r;
}
let qT; $('#q').addEventListener('input', e => { clearTimeout(qT); qT = setTimeout(() => { S.q = e.target.value; runQuery(); }, 150); });
$('#catSel').addEventListener('change', e => { S.cat = e.target.value; runQuery(); });
document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => {
  S.tab = b.dataset.tab; S.cat = ''; document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('on', x === b)); renderCats(); runQuery();
}));

/* ---------- Séries ---------- */
const dlgSer = $('#dlgSeries');
async function openSeries(s) {
  if (!ensureAcct()) return;
  $('#serTitle').textContent = s.n; $('#serPlot').textContent = s.p || ''; $('#serEps').replaceChildren(); $('#serSeason').replaceChildren(); $('#serMsg').textContent = 'Carregando episódios…'; $('#serMsg').className = 'msg';
  dlgSer.showModal();
  try {
    const info = await S.xt.seriesInfo(s.i);
    const eps = info.episodes || {}; const seasons = Array.isArray(eps) ? Object.fromEntries(eps.map((x, i) => [i + 1, x])) : eps;
    const keys = Object.keys(seasons).sort((a, b) => a - b);
    if (!keys.length) { $('#serMsg').textContent = 'Esta série não tem episódios disponíveis.'; return; }
    $('#serMsg').textContent = '';
    for (const k of keys) $('#serSeason').append(el('option', { value: k }, `Temporada ${k}`));
    const show = k => {
      const box = $('#serEps'); box.replaceChildren();
      for (const e of seasons[k]) {
        const n = e.episode_num ?? '';
        const title = `${s.n} - S${String(k).padStart(2, '0')}E${String(n).padStart(2, '0')}`;
        const it = { t: 'series', i: e.id, x: e.container_extension || 'mp4', n: e.title || title, title };
        box.append(el('div', { class: 'item', role: 'button', tabindex: 0, onclick: () => { dlgSer.close(); play(it); } },
          el('div', { class: 'txt' }, el('div', { class: 't' }, `${n}. ${e.title || ''}`), el('div', { class: 'c' }, (e.info?.plot || '').slice(0, 120)))));
      }
    };
    $('#serSeason').onchange = ev => show(ev.target.value); show(keys[0]);
  } catch (e) { $('#serMsg').className = 'msg bad'; $('#serMsg').textContent = errText(e); }
}
$('#closeSeries').onclick = () => dlgSer.close();

/* ---------- Conta ---------- */
const dlgAcct = $('#dlgAccount'), aMsg = $('#acctMsg');
const errText = e => e instanceof XtreamError ? e.message : (e.message || 'Erro inesperado.');
function openAccount(note) {
  $('#fServer').value = S.acct?.server || ''; $('#fUser').value = S.acct?.user || ''; $('#fPass').value = S.acct?.pass || '';
  $('#fRemember').checked = !!S.remember; $('#fProxy').value = S.proxy?.url || ''; $('#fProxyTok').value = S.proxy?.token || ''; $('#fProxyApi').checked = !!S.proxy?.api;
  aMsg.className = 'msg'; aMsg.textContent = note || ''; dlgAcct.showModal();
}
function buildXt() { S.xt = S.acct ? new Xtream(S.acct, S.proxy) : null; }
$('#acctSave').onclick = async () => {
  aMsg.className = 'msg'; aMsg.textContent = 'Verificando…'; $('#acctSave').disabled = true;
  try {
    const acct = { server: normalizeServer($('#fServer').value), user: $('#fUser').value.trim(), pass: $('#fPass').value };
    if (!acct.user || !acct.pass) throw new XtreamError('config', 'Informe usuário e senha.');
    const proxy = $('#fProxy').value.trim() ? { url: $('#fProxy').value.trim(), token: $('#fProxyTok').value, api: $('#fProxyApi').checked } : null;
    if (proxy) { try { new URL(proxy.url); } catch { throw new XtreamError('config', 'Endereço do proxy inválido.'); } }
    const xt = new Xtream(acct, proxy); const info = await xt.authenticate();
    S.acct = acct; S.proxy = proxy; S.xt = xt; S.remember = $('#fRemember').checked;
    S.formats = info.formats;
    if (S.remember) { await store.kv.set('acct', acct); } else { await store.kv.del('acct'); }
    await store.kv.set('proxy', S.remember ? proxy : null); await store.kv.set('remember', S.remember);
    aMsg.className = 'msg ok'; aMsg.textContent = '✔ Conectado.' + (info.maxConn ? ` Conexões simultâneas permitidas: ${info.maxConn}.` : '') + ' Atualizando catálogo…';
    setTimeout(() => { dlgAcct.close(); }, 700); refresh();
  } catch (e) { aMsg.className = 'msg bad'; aMsg.textContent = '✖ ' + errText(e); }
  finally { $('#acctSave').disabled = false; }
};
$('#acctForget').onclick = async () => {
  if (!confirm('Remover servidor, usuário e senha deste aparelho? (Catálogo e favoritos permanecem.)')) return;
  await store.kv.del('acct'); await store.kv.del('proxy'); await store.kv.set('remember', false);
  await stopAll(); S.acct = null; S.xt = null; S.proxy = null; S.remember = false;
  aMsg.className = 'msg ok'; aMsg.textContent = 'Dados removidos deste aparelho.';
};

async function refresh() {
  if (!ensureAcct() || S.refreshing) return;
  S.refreshing = true; banner('Atualizando catálogo…');
  try {
    const c = await cat.refresh(S.xt, undefined, (k, st) => banner(`Atualizando catálogo… ${{ live: 'TV', vod: 'Filmes', series: 'Séries' }[k]} (${st})`));
    banner(''); renderCats(); runQuery();
    $('#settingsMsg').className = 'msg ok'; $('#settingsMsg').textContent = `Catálogo atualizado: ${c.live} canais, ${c.vod} filmes, ${c.series} séries.`;
  } catch (e) { banner('Falha ao atualizar: ' + errText(e).replace(/\.?$/, '.') + (cat.meta ? ' O catálogo anterior foi mantido.' : '')); }
  finally { S.refreshing = false; }
}

/* ---------- Gravações ---------- */
const dlgRecs = $('#dlgRecs');
async function openRecs(focusId) {
  dlgRecs.open || dlgRecs.showModal();
  const rp = $('#recPlayer'); rp.hidden = true; rp.pause(); rp.removeAttribute('src');
  const est = await navigator.storage?.estimate?.().catch(() => null);
  $('#recsSpace').textContent = est ? `Espaço do app no Safari: usado ${fmtBytes(est.usage)} de ~${fmtBytes(est.quota)} (estimativa; o iOS pode apagar dados).` : 'Espaço disponível: não informado pelo navegador.';
  const all = (await store.rec.all()).filter(r => r.status === 'saved').sort((a, b) => b.at - a.at);
  const box = $('#recsList'); box.replaceChildren();
  if (!all.length) box.append(el('p', { class: 'muted' }, 'Nenhuma gravação guardada no app.'));
  for (const r of all) box.append(el('div', { class: 'rec' },
    el('div', { class: 'n' }, r.name, el('span', { class: 'badge' }, r.exported ? 'Exportada (compartilhada/baixada)' : 'Só no app')),
    el('div', { class: 'muted small' }, `${fmtBytes(r.size)}${r.duration ? ' · ' + fmtDur(r.duration) : ''} · ${new Date(r.at).toLocaleString('pt-BR')}${r.recovered ? ' · recuperada' : ''}`),
    el('div', { class: 'row' },
      el('button', { class: 'pill', onclick: async () => { if (player.item) { if (recorder.active) { await recorder.stop(); } player.stop(); } rp.src = URL.createObjectURL(r.blob); rp.hidden = false; rp.play().catch(() => { }); } }, 'Abrir'),
      el('button', { class: 'pill', onclick: () => exportRec(r).then(openRecs) }, 'Salvar/Compartilhar…'),
      el('button', { class: 'pill danger', onclick: async () => { if (confirm('Excluir ' + r.name + ' do app?')) { await store.rec.del(r.id); openRecs(); } } }, 'Excluir'))));
  if (focusId) { const r = all.find(x => x.id === focusId); if (r) { rp.src = URL.createObjectURL(r.blob); rp.hidden = false; } }
}
$('#closeRecs').onclick = () => { $('#recPlayer').pause(); dlgRecs.close(); };

/* ---------- Ajustes / Sobre ---------- */
const dlgSet = $('#dlgSettings');
$('#btnSettings').onclick = () => { $('#settingsMsg').textContent = ''; dlgSet.showModal(); };
$('#closeSettings').onclick = () => dlgSet.close();
$('#mAccount').onclick = () => { dlgSet.close(); openAccount(); };
$('#mRefresh').onclick = () => { dlgSet.close(); refresh(); };
$('#mReconnect').onclick = () => { if (player.item) { dlgSet.close(); play(player.item); } else { $('#settingsMsg').textContent = 'Selecione um título no catálogo para reproduzir.'; } };
$('#mStop').onclick = async () => { await stopAll(); dlgSet.close(); };
$('#mRecs').onclick = () => { dlgSet.close(); openRecs(); };
$('#mLast').onclick = async () => {
  const all = (await store.rec.all()).filter(r => r.status === 'saved').sort((a, b) => b.at - a.at);
  if (!all.length) { $('#settingsMsg').className = 'msg bad'; $('#settingsMsg').textContent = 'Ainda não há gravações guardadas.'; return; }
  dlgSet.close(); openRecs(all[0].id);
};
$('#mTest').onclick = () => {
  if (recorder.active) { $('#settingsMsg').textContent = 'Finalize a gravação antes de testar.'; return; }
  location.assign('diagnostico.html#teste-2b');
};
$('#oEngine').onchange = e => store.kv.set('engine', e.target.value);
$('#oLiveFmt').onchange = e => store.kv.set('liveFmt', e.target.value);
$('#oCors').onchange = e => store.kv.set('cors', e.target.checked);
$('#oNative').onchange = e => store.kv.set('nativeFs', e.target.checked);
$('#mAbout').onclick = () => { dlgSet.close(); renderAbout(); $('#dlgAbout').showModal(); };
$('#closeAbout').onclick = () => $('#dlgAbout').close();
function renderAbout() {
  const c = capabilities(dev);
  const v = (b, y = 'Disponível', n = 'Indisponível') => b ? '✔ ' + y : '✖ ' + n;
  const rows = [
    ['Motor interno (MSE/ManagedMediaSource)', v(hasMse(), globalThis.ManagedMediaSource ? 'ManagedMediaSource' : 'MediaSource')],
    ['Gravação a partir dos segmentos (principal)', v(hasMse(), 'disponível quando o motor interno está ativo')],
    ['HLS nativo (.m3u8)', v(video.canPlayType('application/vnd.apple.mpegurl'), 'Sim, neste navegador')],
    ['PiP do sistema', v(pipOk())],
    ['Tela cheia nativa do vídeo', v(!!video.webkitEnterFullscreen || document.fullscreenEnabled)],
    ['Capturar vídeo+áudio do player (captureStream)', v(c.captureStream)],
    ['MediaRecorder gravando MP4 (H.264/AAC)', v(!!c.mp4, c.mp4 || '')],
    ['Gravação por captureStream (arquivos progressivos)', c.ok ? '✔ Candidata — confirme no Diagnóstico' : '✖ Indisponível'],
    ['Modo instalado (Tela de Início)', navigator.standalone || matchMedia('(display-mode: standalone)').matches ? 'Sim' : 'Não (aberto no Safari)'],
    ['Armazenamento persistente', 'Pedido: ' + (S.persisted ? 'concedido' : 'não concedido — o iOS pode limpar dados')],
  ];
  $('#aboutBody').replaceChildren(el('h2', {}, `IPTV Pessoal ${VERSION}`), el('p', { class: 'muted' }, 'Seu sinal, do seu jeito. Versão PWA para iPhone (uso pessoal).'),
    el('table', {}, ...rows.map(r => el('tr', {}, el('th', {}, r[0]), el('td', {}, r[1])))),
    el('h3', {}, 'Limitações conhecidas'), el('ul', { class: 'small muted' },
      el('li', {}, 'Credenciais ficam no armazenamento do Safari (sem Keychain). O iOS pode apagá-lo.'),
      el('li', {}, 'TV ao vivo, filmes e séries exigem internet; só o catálogo e a interface funcionam offline.'),
      el('li', {}, 'Controles em tela cheia: no modo do app, eles somem após 5 s. Na tela cheia nativa do iOS, os controles são do sistema.'),
      el('li', {}, 'PiP e gravação em segundo plano dependem do iOS e precisam ser confirmados no aparelho (veja o roteiro de testes).'),
      el('li', {}, 'Gravar não troca nenhum recurso por gravação de tela, microfone ou segundo stream.'),
      el('li', {}, 'Arquivos gravados ficam no app até você exportar; o iOS não permite escrita silenciosa em Fotos/Arquivos.')),
    el('p', {}, el('a', { href: 'diagnostico.html', style: 'color:var(--acc)' }, 'Abrir Diagnóstico de compatibilidade')));
}

/* ---------- Atualização do app (sem recarregar durante reprodução) ---------- */
function setupSW() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('sw.js').then(reg => {
    const offer = w => { if (!navigator.serviceWorker.controller) return; const b = $('#banner'); b.hidden = false; b.replaceChildren('Nova versão do app disponível. ', el('button', { class: 'pill', onclick: () => { if (player.item || recorder.active) { b.textContent = 'Encerre a reprodução/gravação antes de atualizar.'; return; } w.postMessage('skipWaiting'); } }, 'Atualizar agora')); };
    if (reg.waiting) offer(reg.waiting);
    reg.addEventListener('updatefound', () => { const w = reg.installing; w.addEventListener('statechange', () => { if (w.state === 'installed') offer(w); }); });
  }).catch(() => { });
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (reloading || player.item || recorder.active) return; reloading = true; location.reload(); });
}

/* ---------- Início ---------- */
(async function init() {
  setupSW();
  const savedMode = await store.kv.get('playerMode');
  playerChoice.value = ['ask', 'ts', 'm3u8', 'web'].includes(savedMode) ? savedMode : isIOS ? 'ask' : 'web';
  S.remember = !!await store.kv.get('remember'); S.acct = S.remember ? await store.kv.get('acct') : null; S.proxy = await store.kv.get('proxy');
  $('#oNative').checked = !!await store.kv.get('nativeFs');
  $('#oCors').checked = !!await store.kv.get('cors');
  $('#oEngine').value = (await store.kv.get('engine')) || 'auto'; $('#oLiveFmt').value = (await store.kv.get('liveFmt')) || 'm3u8';
  buildXt();
  S.persisted = await navigator.storage?.persist?.().catch(() => false);
  await cat.load().catch(() => { });
  renderCats(); runQuery();
  const rec = [...await recoverInterrupted().catch(() => []), ...await recoverSegments().catch(() => [])];
  if (rec.length) banner('Gravação interrompida recuperada: ' + rec.join(', ') + ' (veja Minhas gravações).');
  if (dev && ['localhost', '127.0.0.1'].includes(location.hostname)) window.__iptv = { S, cat, player, recorder, play, refresh };
})();
