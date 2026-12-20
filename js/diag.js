import { capabilities } from './recorder.js';
import { verifyRecording } from './mp4check.js';
import { b64url } from './util.js';
import { startHls, hasMse } from './engine.js';
import { SegRecorder } from './segrec.js';
const $ = s => document.querySelector(s);
const v = $('#v'), log = t => { $('#log').textContent += t + '\n'; };
const rows = [];
const add = (n, ok, d = '') => rows.push(`<tr><td>${n}</td><td class="${ok === null ? 'pend' : ok ? 'ok' : 'no'}">${ok === null ? '?' : ok ? '✔' : '✖'}</td><td>${d}</td></tr>`);
const tv = document.createElement('video'), c = capabilities(false), cw = capabilities(true);
const ua = navigator.userAgent, ios = /iP(hone|ad|od)/.test(ua) ? (ua.match(/OS (\d+[_\d]*)/)?.[1] || '').replace(/_/g, '.') : null;
add('Sistema', null, `${ua.slice(0, 110)}…<br>iOS (pela UA): ${ios ?? 'não é iOS'}`);
const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
add('Modo instalado', standalone, standalone ? 'Tela de Início' : 'Aba do navegador');
add('Contexto seguro (HTTPS)', isSecureContext);
add('HLS nativo', !!tv.canPlayType('application/vnd.apple.mpegurl'), tv.canPlayType('application/vnd.apple.mpegurl') || 'não');
add('H.264 / AAC em MP4', !!tv.canPlayType('video/mp4; codecs="avc1.640028, mp4a.40.2"'));
add('HEVC em MP4', !!tv.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"'));
add('MKV / WebM', null, `mkv: ${tv.canPlayType('video/x-matroska') || 'não'} · webm: ${tv.canPlayType('video/webm') || 'não'}`);
add('PiP (API padrão)', !!document.pictureInPictureEnabled);
add('PiP (WebKit presentationMode)', !!tv.webkitSupportsPresentationMode?.('picture-in-picture'));
add('Tela cheia do elemento vídeo (iPhone)', !!tv.webkitEnterFullscreen);
add('Fullscreen API do documento', !!document.fullscreenEnabled);
add('captureStream no elemento vídeo', c.captureStream);
add('MediaRecorder', c.mediaRecorder);
add('MediaRecorder em MP4 H.264/AAC', !!c.mp4, c.mp4 || 'nenhum tipo MP4 aceito');
add('MediaRecorder em WebM (só informativo)', !!cw.webm, cw.webm || '—');
add('MediaSource clássico (MSE)', !!globalThis.MediaSource, 'No iPhone costuma ser ✖ antes do iOS 17.1');
add('ManagedMediaSource (MMS)', !!globalThis.ManagedMediaSource, 'Necessário para hls.js/mpegts.js no iPhone (iOS 17.1+)');
add('WebCodecs VideoEncoder', typeof VideoEncoder !== 'undefined');
add('Compartilhar arquivos (Web Share)', !!navigator.canShare?.({ files: [new File(['x'], 'a.mp4', { type: 'video/mp4' })] }));
add('Wake Lock', !!navigator.wakeLock);
add('IndexedDB', !!window.indexedDB);
add('OPFS', !!navigator.storage?.getDirectory);
navigator.storage?.estimate?.().then(e => { rows.push(`<tr><td>Quota estimada</td><td class="pend">?</td><td>${(e.usage / 1e6).toFixed(1)} MB de ${(e.quota / 1e6).toFixed(0)} MB</td></tr>`); render(); });
const render = () => $('#t1').innerHTML = '<tr><th>Recurso</th><th></th><th>Detalhe</th></tr>' + rows.join('');
render();

$('#go').onclick = async () => {
  $('#log').textContent = ''; $('#out').hidden = true;
  const caps = capabilities(false);
  if (!caps.captureStream) return log('✖ captureStream indisponível: o app NÃO consegue gravar o player neste modo. Isto é um resultado válido do teste.');
  if (!caps.mp4) return log('✖ MediaRecorder não grava MP4 H.264/AAC aqui.');
  v.src = $('#src').value; v.muted = false; v.loop = true;
  try { await v.play(); } catch (e) { return log('✖ play(): ' + e.message); }
  log('▶ player tocando; aguardando 1 s…'); await new Promise(r => setTimeout(r, 1000));
  v.muted = $('#mute').checked; log(`Escuta ${v.muted ? 'silenciada' : 'ligada'}.`);
  let stream; try { stream = (v.captureStream || v.webkitCaptureStream).call(v); } catch (e) { return log('✖ captureStream: ' + e.message); }
  await new Promise(r => setTimeout(r, 500));
  const vt = stream.getVideoTracks(), at = stream.getAudioTracks();
  log(`Faixas capturadas — vídeo: ${vt.length}, áudio: ${at.length}`);
  if (!vt.length || !at.length) log('✖ faltam faixas: gravação com áudio+vídeo NÃO é possível por este caminho.');
  // medidor de nível do áudio capturado (prova objetiva de que não é mudo)
  let rms = null;
  try {
    if (at.length) {
      const ac = new AudioContext(), src = ac.createMediaStreamSource(new MediaStream(at)), an = ac.createAnalyser(); src.connect(an);
      const buf = new Float32Array(an.fftSize); let max = 0;
      for (let i = 0; i < 10; i++) { await new Promise(r => setTimeout(r, 200)); an.getFloatTimeDomainData(buf); max = Math.max(max, Math.sqrt(buf.reduce((a, b) => a + b * b, 0) / buf.length)); }
      rms = max; ac.close();
    }
  } catch (e) { log('(medidor de áudio indisponível: ' + e.message + ')'); }
  if (rms != null) log(`Nível do áudio capturado (RMS): ${rms.toFixed(4)} → ${rms > 0.01 ? '✔ há áudio' : '✖ silêncio'}`);
  const chunks = []; let mr;
  try { mr = new MediaRecorder(stream, { mimeType: caps.mp4 }); } catch (e) { return log('✖ MediaRecorder: ' + e.message); }
  mr.ondataavailable = e => e.data.size && chunks.push(e.data);
  const t0 = performance.now(); mr.start(1000); log('⏺ gravando 6 s…');
  await new Promise(r => setTimeout(r, 6000));
  await new Promise(r => { mr.onstop = r; mr.stop(); });
  const blob = new Blob(chunks, { type: 'video/mp4' });
  const res = await verifyRecording(blob, 'mp4');
  log(`Arquivo: ${(blob.size / 1024).toFixed(0)} KB, ${chunks.length} blocos, mime ${mr.mimeType}`);
  log(res.ok ? '✔ MP4 válido com faixa de vídeo e de áudio (estrutura). Agora confira abaixo: contador contínuo, tom audível, sincronia.' : '✖ ' + res.reason);
  v.pause(); $('#out').src = URL.createObjectURL(blob); $('#out').hidden = false;
};

$('#go2').onclick = async () => {
  const L = $('#log2'); L.textContent = '';
  const w = t => L.textContent += t + '\n';
  let s = $('#s').value.trim().replace(/\/+$/, ''); if (!/^https?:\/\//.test(s)) s = 'https://' + s;
  const u = encodeURIComponent($('#u').value.trim()), p = encodeURIComponent($('#p').value);
  if (location.protocol === 'https:' && s.startsWith('http:')) w('⚠ Servidor http:// numa página https://: o Safari bloqueia (conteúdo misto). Precisa de proxy HTTPS ou servidor https.');
  try {
    const r = await fetch(`${s}/player_api.php?username=${u}&password=${p}`, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
    w(`✔ CORS/rede OK para a API (HTTP ${r.status}).`);
    const j = await r.json().catch(() => null);
    w(j?.user_info ? `✔ Resposta Xtream válida. Status: ${j.user_info.status}; conexões máx.: ${j.user_info.max_connections}; formatos: ${(j.user_info.allowed_output_formats || []).join(',') || '—'}` : '✖ Resposta não parece Xtream.');
  } catch (e) { w('✖ Falha na API: rede/DNS/certificado/CORS (o navegador não diz qual). Sem proxy, este servidor provavelmente não funciona em PWA.'); return; }
  const id = $('#sid').value.trim();
  if (id) {
    const url = `${s}/live/${u}/${p}/${id}.m3u8`;
    try { const r = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' }); w(`✔ Playlist legível por JavaScript (CORS de mídia OK) — HTTP ${r.status}. Gravação direta é possível em tese.`); }
    catch { w('✖ Playlist não legível por JavaScript (CORS de mídia ausente). Reprodução pode funcionar sem CORS, mas a gravação direta não.'); }
    const t = document.createElement('video'); t.muted = true; t.playsInline = true; t.src = url;
    t.onloadeddata = () => { w('✔ O Safari consegue reproduzir este canal em HLS (sem CORS exigido).'); t.removeAttribute('src'); t.load(); };
    t.onerror = () => w('✖ O Safari não reproduz este endereço (codec, formato, http ou bloqueio).');
    t.load(); t.play().catch(() => { });
  }
};

let previousSample;
$('#go3').onclick = async () => {
  const L = $('#log3'); L.textContent = ''; const w = t => L.textContent += t + '\n'; $('#out3').hidden = true;
  if (!hasMse()) return w('✖ Sem MSE/ManagedMediaSource: o motor interno não funciona neste iOS (precisa 17.1+). Use o VLC como alternativa.');
  const v3 = $('#v3'); const rec = new SegRecorder(v3, (st, i) => { if (st === 'error') w('✖ ' + i.message); if (st === 'saved') w(`✔ Salvo: ${i.name} ${(i.size / 1024).toFixed(0)} KB${i.note ? ' — ' + i.note : ''}`); });
  $('#go3').disabled = true;
  if (previousSample) URL.revokeObjectURL(previousSample);
  let eng;
  try {
  eng = await startHls(v3, 'media/hls/teste.m3u8', { state: s => w('estado: ' + s), error: m => w('✖ ' + m) });
  w(`motor: hls.js (${globalThis.ManagedMediaSource ? 'ManagedMediaSource' : 'MediaSource'})`);
  let timeout;
  try {
    await Promise.race([v3.play(), new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('O vídeo de teste não iniciou em 25 segundos.')), 25000);
    })]);
  } finally { clearTimeout(timeout); }
  await new Promise(r => setTimeout(r, 5000)); w(`reproduzindo: ${v3.videoWidth}x${v3.videoHeight}, t=${v3.currentTime.toFixed(1)}s`);
  if (!(v3.currentTime > 1)) return w('✖ o vídeo não avançou.');
  await rec.start('Diagnóstico motor interno'); if (rec.state !== 'recording') return;
  w('⏺ gravando 8 s…'); await new Promise(r => setTimeout(r, 8000));
  const out = await rec.stop();
  if (!out) return;
  w(`duração gravada: ${out.duration.toFixed(2)} s; verificação interna: ${out.check.ok ? 'MP4 válido (vídeo+áudio, H.264/AAC)' : '✖'}. Agora confira o arquivo abaixo.`);
  previousSample = URL.createObjectURL(out.blob);
  $('#out3').src = previousSample; $('#out3').hidden = false;
  } catch (e) { w('✖ ' + e.message); }
  finally {
    eng?.destroy(); rec.dispose(); v3.pause(); v3.removeAttribute('src'); v3.load();
    $('#go3').disabled = false;
  }
};
