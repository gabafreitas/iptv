# IPTV Pessoal — versão PWA para iPhone (v0.1.0)

> **Estado honesto:** o código está completo e foi testado em **Chromium de desktop** com um servidor Xtream falso (150.000 itens). **Nada foi testado em iPhone** — não tenho aparelho nem acesso à sua assinatura. Tudo marcado "🔶 testar no iPhone" abaixo **não está verificado**. Não considere o app "pronto" até cumprir o roteiro da seção 6.

Custos: **app = R$ 0** (sem dependências pagas); **hospedagem = R$ 0** no GitHub Pages (repositório público); **assinatura IPTV = a que você já paga**; **proxy = só se necessário e opcional** (seção 4).

---
## 1. Diagnóstico de viabilidade

Fontes: documentação WebKit/MDN que você indicou (não consegui abrir MDN e bugs.webkit.org daqui — rede restrita), buscas, e testes no Chromium. **Comportamento do iOS varia por versão**; por isso o app inclui uma página **Diagnóstico** que mede tudo no *seu* aparelho. Pergunta: qual a sua versão do iOS (Ajustes → Geral → Sobre)? Não deduzi pelo modelo.

| Recurso | Suporte confirmado? | Limitações | Solução no app | Teste necessário |
|---|---|---|---|---|
| Consultar API Xtream | ✅ no desktop (mock). iPhone 🔶 | Página HTTPS **não** pode consultar `http://` (conteúdo misto). Servidor precisa enviar **CORS**; muitos painéis Xtream não enviam. Erros de DNS/CORS/TLS aparecem todos como "falha de rede" no `fetch` (o navegador não distingue). | Mensagens específicas para http/auth/formato; Diagnóstico seção 3 mede CORS e http; **proxy opcional** (seção 4). Não usa `no-cors` nem proxy público. | Diagnóstico → "Testar servidor" |
| Catálogo de ~150 mil itens | ✅ desktop: 150.000 carregados e gravados em IndexedDB em <1 s (mock local); lista com 100 elementos por vez | Em iPhone a memória/IndexedDB é mais lenta; rede real do provedor dominará o tempo | Blocos de 5.000 no IndexedDB, índice em memória, 100 itens por página + rolagem | 🔶 carregar catálogo real |
| Busca/categorias/favoritos | ✅ desktop (acentos, maiúsculas, persistência após recarregar) | — | — | 🔶 |
| Reprodução HLS ao vivo | 🔶 Safari tem HLS nativo (Apple documenta); depende de a conta oferecer `.m3u8` com H.264/AAC | MPEG-TS bruto e MKV **não** tocam no Safari; HEVC/AC-3 variam | Usa `.m3u8` da conta; se falhar, mostra explicação e não inventa URL | 🔶 canal real |
| Filmes/episódios | 🔶 | Só `.mp4`/H.264+AAC (e algumas `.mov`); `.mkv`/`.avi` falham | Extensão vem da conta; erro de formato é explicado | 🔶 |
| Áudio | ✅ desktop. iPhone 🔶 | iOS exige gesto do usuário para iniciar som (o toque no título conta) | Botão Áudio só muda a escuta | 🔶 |
| Tela cheia | iPhone: o Safari só faz fullscreen **nativo do `<video>`** (`webkitEnterFullscreen`), com controles do sistema que **não são personalizáveis** (nem somem em 5 s). | `requestFullscreen` em elementos não existe no iPhone | **Tela cheia do app** (CSS, mesmo `<video>`, sem reconectar): esconde tudo, controles somem em 5 s, 1 toque mostra, 2 toques alternam. Opção em Ajustes para usar a nativa. No modo instalado, a barra de status do iOS pode continuar visível. | ✅ lógica dos 5 s em desktop; 🔶 iPhone/rotação |
| PiP | 🔶 Safari tem `webkitSetPresentationMode('picture-in-picture')` e a API padrão; o bug WebKit 303885 que você citou diz respeito a isso (não consegui abrir). | **Entrada automática ao sair do app normalmente exige gesto/vídeo em condições específicas**; no modo instalado (Tela de Início) o comportamento pode diferir do Safari. Janelinha flutuante dentro da página **não** foi usada. | Botão PiP + tentativa automática ao ir para segundo plano (pode ser recusada). Fechar o PiP pelo X com o app oculto encerra vídeo/áudio. Se o auto-PiP falhar, a alternativa real é tocar no botão PiP antes de sair (ou usar o controle PiP do player nativo). | 🔶 Safari **e** instalado, separadamente |
| Segundo plano / bloqueio de tela | 🔶 Provável suspensão da PWA | iOS pode suspender a página; não há evento confiável | Wake Lock quando disponível; ao voltar, o app finaliza gravação interrompida | 🔶 |
| **Gravação do próprio sinal (áudio+vídeo)** | **Não confirmada em Safari.** `HTMLMediaElement.captureStream()` — não consegui confirmar suporte no Safari/iOS (a tabela do caniuse veio truncada). `MediaRecorder` grava MP4 H.264/AAC no Safari ≥14.1 (WebKit). | (a) sem `captureStream` **não há como** pegar o áudio+vídeo do player; (b) mídia de outro domínio **sem CORS** faz `captureStream` lançar `SecurityError` (confirmado no Chromium) → gravar exige CORS no servidor de vídeo ou proxy (que carrega **todo o vídeo**); (c) relatos de MP4 corrompido do MediaRecorder em iOS 18.4/26 (WebKit bugs 290002, 299164); (d) o iOS pode suspender a gravação em segundo plano. | Implementado **com portões**: só grava se `captureStream` entregar vídeo **e** áudio; só diz "Gravando" após dados reais; só diz "Salvo" após verificar MP4 (ftyp/moov, faixa de vídeo+áudio, codecs **avc1+mp4a**). Se não der, **recusa com explicação** — **não** troca por gravação de tela, microfone, segundo stream ou serviço pago. | **Diagnóstico seção 2** no iPhone (resultado decide se esta função existe no seu aparelho) |
| Início/fim exatos | Precisão = ao quadro exibido ± bloco/latência do MediaRecorder (não medida em iPhone) | O stream capturado é o que o player renderiza, então não depende do buffer de rede; mas início/fim têm tolerância de poucos quadros e do `timeslice` de 1 s só para persistência | — | 🔶 filmar contador na tela |
| Exportar MP4 | iPhone 🔶 | PWA **não escreve** em Fotos/Arquivos silenciosamente. Folha de compartilhamento (Web Share com arquivo) ou download exigem **toque seu** | Salvo no app → botão **Salvar/Compartilhar…** → iOS pergunta destino (Arquivos, Fotos, AirDrop). O app **não sabe** qual destino você escolheu e diz isso. | 🔶 |
| Armazenamento | ✅ IndexedDB; blocos gravados incrementalmente (não fica tudo na RAM) | Quota do Safari; iOS pode apagar dados de sites; PWAs instaladas têm mais proteção, mas não garantia. Pede `storage.persist()`. | Mostra uso/quota; recupera gravação interrompida **se o arquivo parcial for MP4 válido** (pode não ser) | 🔶 |
| Atualização do app | ✅ lógica | — | Nova versão só é aplicada quando você toca "Atualizar agora" e não há reprodução/gravação | 🔶 |

### O que a gravação provavelmente exigirá (decisão sua, não minha)
Se o diagnóstico mostrar que `captureStream` não existe no seu iOS, **não há gravação do sinal em PWA sem backend**. Alternativas reais, cada uma com custo e perda — **nada foi feito sem sua escolha**: (1) gravar no servidor/computador (viola "independente do PC" e custo de banda), (2) gravação de tela do iOS (inclui interface, e áudio do sistema), (3) baixar segmentos HLS por JS e remuxar (segunda conexão/limite da assinatura, início impreciso), (4) app nativo (exige Mac/Apple Developer).

---
## 2. Estrutura de arquivos
```
index.html, manifest.webmanifest, sw.js, diagnostico.html
css/app.css
js/  app.js (interface) · xtream.js (API) · catalog.js · store.js (IndexedDB)
     player.js · recorder.js · mp4check.js · util.js · diag.js
icons/ (logo.png transparente; icon-192/512; icon-maskable-512; apple-touch-icon.png 180 opaco; favicon-32/48)
media/ (mídia sintética: contador + tom 880 Hz — MP4, HLS, WebM — só para testes)
worker/proxy.js + wrangler.toml (proxy opcional)
test/ mock-server.js, static-server.js, e2e.js, unit-mp4.mjs
```
Ícones: derivados do seu PNG original (recortado às bordas e redimensionado). O ícone da Tela de Início (`apple-touch-icon.png`) tem **fundo escuro opaco** `#0b1020` com margem — o iOS não preserva transparência ali. Dentro do app usa-se o PNG transparente.

**Dependências:** nenhuma (JS/CSS/HTML puros; sem CDN, sem bibliotecas). **Licenças:** código deste pacote — uso pessoal seu; o ícone é seu; mídia de teste gerada com FFmpeg (fontes sintéticas `testsrc2`/`sine`, sem direitos de terceiros). Ferramentas de teste (Node, Playwright) não vão no app.

## 3. Publicar de graça e instalar (sem Mac, sem Apple Developer)
1. Crie conta grátis em **github.com** (pode ser pelo próprio iPhone/navegador do PC).
2. **New repository** → nome `iptv` → **Public** → Create.
   - É público, então qualquer pessoa pode ver *o código*. **Ele não contém nenhuma senha/servidor seus** — você os digita só no app.
3. **Add file → Upload files** → envie **todo o conteúdo** da pasta (index.html, sw.js, css, js, icons, media, …; pode arrastar pastas no PC). Commit.
4. **Settings → Pages → Source: Deploy from a branch → `main` / `(root)` → Save.** Em ~1 min o endereço `https://SEU-USUARIO.github.io/iptv/` aparece.
5. No **iPhone**, abra esse endereço **no Safari** → botão **Compartilhar** → **Adicionar à Tela de Início** → Adicionar.
6. **Atualizar o app:** envie os arquivos novos ao GitHub; no `sw.js` troque `iptv-pessoal-shell-0.1.0` por um nome novo (senão o cache antigo é servido). Ao abrir o app aparece "Nova versão disponível → Atualizar agora" (só funciona sem vídeo tocando). Favoritos/catálogo/gravações **são preservados** (ficam em IndexedDB, não no cache do app).
7. Dados de assinatura: **Ajustes → Dados da assinatura** (servidor `https://servidor.example` é só exemplo). "Lembrar neste aparelho" é opcional. O armazenamento do Safari **não é** Keychain/Keystore/DPAPI: sem criptografia de cofre, e o iOS pode apagar. **Remover dados salvos** apaga.

Segurança das credenciais: não estão no código, manifest, service worker (só cacheia arquivos do próprio app; nunca API/stream/imagens externas), nem logs. Consultas usam `credentials:'omit'`, `no-referrer`, `cache:no-store`. A URL do vídeo contém usuário/senha **porque o formato Xtream exige** — o `<video>` as envia ao seu provedor; não vão para histórico de navegação nem para terceiros (a menos que você use um proxy).

## 4. Proxy opcional (só se o Diagnóstico mostrar falha de CORS ou http)
- **Por quê:** navegadores só deixam uma página ler APIs de outro domínio se o servidor permitir (CORS) e proíbem http dentro de https.
- **Onde:** `worker/proxy.js` no **Cloudflare Workers** (plano gratuito). Você cria o Worker no painel, cola o arquivo, e define os segredos `APP_TOKEN` (senha longa sua), `ALLOWED_HOSTS` (o host do seu provedor) e opcionalmente `ALLOWED_ORIGIN`.
- **Não é proxy aberto:** exige seu token e só fala com o host listado.
- **Exposição:** o Worker **vê suas credenciais IPTV** (elas viajam na URL). Cloudflare é terceiro. Se não aceita isso, não use.
- **Banda e limites:** a API passa pelo proxy (leve). **Vídeo também** (para ter CORS/https). Os limites gratuitos (requisições/dia, tempo de CPU, portas permitidas de saída, e os termos sobre servir vídeo) **mudam e não os conferi** — leia a página atual de limites e os termos da Cloudflare antes de depender disso; pode haver bloqueio por uso intenso de vídeo. Portas não padrão do provedor (ex.: `:8080`) podem não funcionar. **Não foi testado em Cloudflare real.** Sem solução gratuita comprovada para servidor sem CORS, **diga-me** antes de qualquer alternativa paga.
- No app: Dados da assinatura → *Proxy opcional* (endereço + senha do proxy).

## 5. Como cada requisito foi tratado (resumo)
Abas, busca sem acento, categorias, séries (temporada/episódio), favoritos (★ e toque longo), paginação, atualização que preserva catálogo anterior em falha, diferença entre lista vazia / sem resultados / falha: **✅ testado em desktop**. Um `<video>` só; troca de título zera o `src` anterior (**✅**). Sem buffer próprio, sem canvas, `object-fit:contain`, sem forçar fps/resolução (**✅** 640×360 preservado). Estados Conectando/Carregando/Reproduzindo/Reconectando/Erro. Ajustes: todos os itens pedidos, incluindo Encerrar reprodução e Sobre (mostra o que **este** aparelho suporta). Sem rádio, EPG, multiview, timeshift, OBS.

## 6. Roteiro para testar no iPhone (≈15 min) — marque o que passou
Faça primeiro no **Safari**, depois repita no app **instalado**.
1. Abra `…/diagnostico.html`. Anote (print) a tabela. Veja: captureStream? PiP? MP4 H.264?
2. Seção 2: rode **MP4** e **HLS**, sem mudo e **com mudo**. Esperado: faixas vídeo 1/áudio 1, RMS > 0.01, "MP4 válido"; no player final: contador contínuo, tom audível, sem dessincronia. Se aparecer ✖ captureStream → **gravação não é possível**; me diga.
3. Seção 3: sua assinatura, ID de um canal. ✔ API? ✔ playlist legível (CORS)? ✔ Safari reproduz? Se falhar a API → proxy (seção 4).
4. No app: configurar assinatura → catálogo carrega; buscar; favoritar; fechar e reabrir (favoritos ficam).
5. Tocar canal ao vivo (áudio, abertura rápida), trocar de canal (sem áudio duplo), filme, série→episódio→voltar (busca preservada).
6. Tela cheia: controles somem em 5 s; toque mostra; duplo toque sai; girar o aparelho; vídeo continua sem reiniciar.
7. PiP: botão PiP; ir à Tela de Início; voltar (mesmo ponto?); fechar pelo X (para áudio?). Ver se entra sozinho ao sair do app (Safari × instalado).
8. Gravar 10 s (filme sintético ou canal com contador): Gravar → "Gravando 00:0x" → Parar → "Salvo" com nome; **Salvar/Compartilhar → Arquivos**; abrir o arquivo no app Arquivos/Fotos: tem áudio? começa/termina no quadro certo? Repita para ver `Nome - 2.mp4`. Teste com Áudio desligado: o arquivo tem som?
9. Gravar e **trocar de canal**: o trecho anterior foi salvo? Gravar e ir à Tela de Início: continua? (pode suspender).
10. Matar o app durante gravação, reabrir: aparece "recuperada" ou sumiu? (resultado esperado: depende do arquivo parcial ser válido).
11. Modo avião: interface e catálogo abrem; vídeo não.
12. Atualização: publique v0.1.1 e verifique o aviso.

**Falhas esperadas, não bugs do app:** canais `.ts`/MKV sem HLS; servidor sem CORS; iOS suspendendo em segundo plano; auto-PiP recusado.

## 7. Testes executados aqui (desktop, `test/`)
`node test/mock-server.js` + `node test/static-server.js` + `NODE_PATH=… node test/e2e.js` → todos PASS: credencial errada; 150.000 itens; paginação; busca/categoria; favoritos após recarregar; senha não persistida sem "Lembrar"; reprodução; troca sem sobreposição; tela cheia 5 s (incl. evento sintético); recusa de gravação sem CORS (`SecurityError`); gravação com áudio+vídeo; nomes `X.ext`/`X - 2.ext`; falha de atualização preserva catálogo; série/episódio. `node test/unit-mp4.mjs` → verificador rejeita vazio, truncado, sem áudio, sem vídeo, lixo e **VP9/Opus dentro de MP4** (o Chromium produziu isso — descoberta que levou à checagem de codec H.264/AAC). Este Chromium grava **WebM** no modo `?dev`; o caminho MP4 real **só pode ser provado no iPhone**.

**Não verificado:** Safari/iOS em tudo; HLS ao vivo real; PiP; gravação em MP4 no iOS; exportação; rotação; segundo plano; Cloudflare; sua assinatura real.
