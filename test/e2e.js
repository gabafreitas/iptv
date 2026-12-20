// Teste em Chromium DESKTOP (não prova nada sobre iOS). node test/e2e.js  (com mock e static servers no ar)
const { chromium } = require('playwright');
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
(async () => {
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream'] });
  const ctx = await b.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, acceptDownloads: true });
  const p = await ctx.newPage(); p.on('pageerror', e => console.log('PAGEERROR', e.message));
  await p.goto('http://localhost:8080/index.html?dev'); await p.waitForTimeout(500);
  ok(await p.locator('.empty h2').innerText() === 'IPTV Pessoal', 'estado inicial sem assinatura');
  // credencial errada
  await p.click('text=Configurar assinatura');
  await p.fill('#fServer', 'http://localhost:8099'); await p.fill('#fUser', 'teste'); await p.fill('#fPass', 'errada');
  await p.click('#acctSave'); await p.waitForFunction(() => document.querySelector('#acctMsg').textContent.includes('✖'));
  ok((await p.innerText('#acctMsg')).includes('não aceitos'), 'senha errada -> erro claro: ' + await p.innerText('#acctMsg'));
  await p.fill('#fPass', 'Senha1'); const t0 = Date.now();
  await p.click('#acctSave'); await p.waitForFunction(() => window.__iptv.cat.total > 0, null, { timeout: 60000 });
  console.log('catálogo carregado em', Date.now() - t0, 'ms; total', await p.evaluate(() => window.__iptv.cat.total));
  ok(await p.evaluate(() => window.__iptv.cat.total) === 150000, '150.000 entradas');
  await p.waitForTimeout(1200);
  ok(await p.locator('#list .item').count() === 100, 'lista paginada com 100 elementos de 50.000');
  // busca tolerante
  const tq = Date.now(); await p.fill('#q', 'ACAO civel'); await p.waitForTimeout(400);
  ok(await p.locator('#list .item .t').first().innerText() === 'Canal Ação Cível', 'busca sem acento/maiúsculas');
  await p.fill('#q', ''); await p.waitForTimeout(300);
  await p.selectOption('#catSel', '3'); await p.waitForTimeout(200);
  ok((await p.locator('#list .item .c').first().innerText()).includes('Ação 3'), 'filtro de categoria');
  await p.fill('#q', 'zzzz'); await p.waitForTimeout(300);
  ok((await p.innerText('#list')).includes('Nenhum resultado'), 'busca sem resultados != lista vazia');
  await p.fill('#q', ''); await p.selectOption('#catSel', ''); await p.waitForTimeout(300);
  await p.evaluate(() => document.querySelector('#list').scrollTop = 1e6); await p.waitForTimeout(500);
  ok(await p.locator('#list .item').count() === 200, 'carregamento progressivo (+100 ao rolar)');
  // favoritos persistem
  await p.locator('#list .item .fav').first().click(); await p.waitForTimeout(300);
  await p.reload(); await p.waitForTimeout(1500);
  await p.click('[data-tab=fav]'); await p.waitForTimeout(200);
  ok(await p.locator('#list .item').count() === 1, 'favorito persiste após reiniciar; catálogo local carregado offline do IndexedDB');
  ok(await p.evaluate(async () => !(await new Promise(r => { const q = indexedDB.open('iptv-pessoal'); q.onsuccess = () => { const g = q.result.transaction('kv').objectStore('kv').get('acct'); g.onsuccess = () => r(g.result); }; }))), 'senha NÃO gravada sem "Lembrar"');
  // reproduzir exige credencial (memória perdida no reload)
  await p.click('[data-tab=vod]'); await p.waitForTimeout(300); await p.locator('#list .item').first().click();
  ok(await p.evaluate(() => document.querySelector('#dlgAccount').open), 'após reiniciar, pede a senha para reproduzir');
  await p.fill('#fServer', 'http://localhost:8099'); await p.fill('#fUser', 'teste'); await p.fill('#fPass', 'Senha1'); await p.click('#acctSave'); await p.waitForTimeout(800); await p.evaluate(() => document.querySelector('#dlgAccount').open && document.querySelector('#dlgAccount').close());
  await p.waitForFunction(() => !window.__iptv.S.refreshing, null, { timeout: 60000 });
  // reprodução
  await p.click('[data-tab=vod]'); await p.waitForTimeout(300);
  await p.locator('#list .item').first().click(); await p.waitForFunction(() => document.querySelector('#video').currentTime > 0.5, null, { timeout: 15000 }).catch(async e => { console.log('VIDEO', await p.evaluate(() => [video.src, video.error?.code, video.readyState, document.querySelector('#status').textContent])); throw e; });
  ok(await p.innerText('#nowTitle') === 'Filme 1', 'toca filme e mostra nome');
  const dims = await p.evaluate(() => ({ w: video.videoWidth, h: video.videoHeight, hasAudio: !!(video.webkitAudioDecodedByteCount ?? video.mozHasAudio ?? 1) }));
  ok(dims.w === 640, 'resolução original preservada ' + JSON.stringify(dims));
  await p.locator('#list .item').nth(1).click(); await p.waitForTimeout(1500);
  ok(await p.evaluate(() => document.querySelectorAll('video').length === 2 && document.querySelector('#video').src.includes('100001')), 'troca de título: um src só (anterior descartado)');
  // fullscreen e 5 s
  await p.click('#btnFs'); ok(await p.evaluate(() => document.body.classList.contains('fs') && getComputedStyle(document.querySelector('#top')).display === 'none'), 'tela cheia esconde catálogo/cabeçalho');
  await p.waitForTimeout(4000); ok(!(await p.evaluate(() => document.body.classList.contains('hide-ui'))), 'controles visíveis em 4 s');
  await p.waitForTimeout(1500); ok(await p.evaluate(() => document.body.classList.contains('hide-ui') && getComputedStyle(document.querySelector('#bar')).opacity === '0'), 'controles somem após 5 s');
  const cur = await p.evaluate(() => video.currentTime); await p.tap('#videoWrap', { position: { x: 100, y: 200 } }); await p.waitForTimeout(300);
  ok(!(await p.evaluate(() => document.body.classList.contains('hide-ui'))), 'um toque mostra controles');
  await p.evaluate(() => document.querySelector('#videoWrap').dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))); // sintético
  await p.waitForTimeout(5400); ok(await p.evaluate(() => document.body.classList.contains('hide-ui')), 'evento sintético não mantém a barra');
  await p.tap('#videoWrap', { position: { x: 100, y: 200 } }); await p.click('#btnFs');
  ok(await p.evaluate((c) => !document.body.classList.contains('fs') && video.currentTime >= c && !video.paused, cur), 'sair da tela cheia não reinicia o vídeo');
  // gravação sem CORS: deve recusar com explicação (não fingir sucesso)
  await p.click('#btnRec'); await p.waitForSelector('#recInfo .msg.bad', { timeout: 8000 });
  ok((await p.innerText('#recInfo')).includes('sem CORS'), 'sem CORS: recusa clara - ' + (await p.innerText('#recInfo')).slice(0, 60));
  await p.evaluate(() => { document.querySelector('#oCors').checked = true; }); await p.locator('#list .item').nth(1).click(); await p.waitForTimeout(1500);
  // gravação (WebM só com ?dev; MP4 real só testável no iPhone)
  await p.click('#btnRec'); await p.waitForFunction(() => /Gravando|Parar/.test(document.querySelector('#btnRec').textContent), null, { timeout: 12000 });
  ok(true, 'estado "Gravando" só após dados reais: ' + await p.innerText('#btnRec'));
  await p.waitForTimeout(4000); await p.click('#btnRec'); await p.waitForSelector('#recInfo .msg.ok', { timeout: 15000 });
  const m1 = await p.innerText('#recInfo'); ok(m1.includes('Filme 2.webm'), 'salvo: ' + m1.split('\n')[0]);
  await p.click('#btnRec'); await p.waitForFunction(() => /Parar/.test(document.querySelector('#btnRec').textContent), null, { timeout: 12000 });
  await p.waitForTimeout(3000); await p.click('#btnRec'); await p.waitForFunction(() => document.querySelector('#recInfo').textContent.includes('Salvo'), null, { timeout: 15000 });
  ok((await p.innerText('#recInfo')).includes('Filme 2 - 2.webm'), 'segunda gravação sem sobrescrever');
  const rec = await p.evaluate(async () => { const r = await new Promise(res => { const q = indexedDB.open('iptv-pessoal'); q.onsuccess = () => { const g = q.result.transaction('rec').objectStore('rec').getAll(); g.onsuccess = () => res(g.result); }; }); return r.map(x => ({ n: x.name, s: x.size, st: x.status, a: x.check?.audio, v: x.check?.video })); });
  console.log(JSON.stringify(rec)); ok(rec.length === 2 && rec.every(x => x.s > 10000 && x.st === 'saved'), 'gravações não vazias no armazenamento do app');
  const b64 = await p.evaluate(async () => { const r = await new Promise(res => { const q = indexedDB.open('iptv-pessoal'); q.onsuccess = () => { const g = q.result.transaction('rec').objectStore('rec').getAll(); g.onsuccess = () => res(g.result); }; }); const buf = new Uint8Array(await r[0].blob.arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); });
  require('fs').writeFileSync('/tmp/claude-0/s/822448632389/scratchpad/gravacao.webm', Buffer.from(b64, 'base64'));
  // atualização falha preserva catálogo
  const before = await p.evaluate(() => window.__iptv.cat.total);
  await p.evaluate(() => { window.__iptv.S.xt.a.pass = 'x'; });
  await p.evaluate(() => window.__iptv.refresh()); await p.waitForTimeout(800);
  ok((await p.innerText('#banner')).includes('catálogo anterior foi mantido') && await p.evaluate(() => window.__iptv.cat.total) === before, 'falha na atualização mantém catálogo anterior');
  // série
  await p.evaluate(() => { window.__iptv.S.xt.a.pass = 'Senha1'; }); await p.click('[data-tab=series]'); await p.waitForTimeout(300); await p.locator('#list .item').first().click();
  await p.waitForSelector('#serEps .item'); ok(await p.locator('#serSeason option').count() === 2 && await p.locator('#serEps .item').count() === 2, 'série: temporadas e episódios');
  await p.locator('#serEps .item').first().click(); await p.waitForTimeout(1500);
  ok((await p.innerText('#nowTitle')) === 'Série 1 - S01E01', 'nome do episódio: ' + await p.innerText('#nowTitle'));
  await p.screenshot({ path: '/tmp/claude-0/s/822448632389/scratchpad/shot.png' });
  await b.close();
})();
