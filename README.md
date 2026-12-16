# Placar — jogos do dia por campeonato

App no estilo Flashscore: os jogos do dia agrupados por campeonato, com o dia como aba principal, detalhe de partida, gols em vídeo (com modo cinema) e página completa de cada liga. Times e competições favoritos, alertas de gol por push, tela dedicada ao vivo, página de time com campanha e retrospecto completo dos confrontos, tema claro/escuro e links diretos para cada tela. sem framework e sem chave de API.

## Rodar

```bash
npm install   # só para as dependências (web-push)
node server.js
```

Abra <http://127.0.0.1:5173>. Requer Node 20+ (usa `fetch` nativo, `AbortSignal.timeout` e `node --test`).

O servidor escuta em `0.0.0.0` e imprime no terminal o endereço da rede local — é esse endereço que o celular usa.

| Variável | Padrão | Para quê |
| --- | --- | --- |
| `PORT` | `5173` | Porta HTTP |
| `HOST` | `0.0.0.0` | Interface de escuta (`127.0.0.1` restringe ao PC) |
| `PUBLIC_URL` | — | Endereço público fixo (Docker/Fly/Render ou túnel nomeado). Vira o endereço que o app usa em qualquer rede e o que `/api/url` responde |
| `PLACAR_DATA_DIR` | `.cache` | Onde ficam o cache em disco, as inscrições de push e as chaves VAPID. Em produção use um volume se quiser que sobrevivam a um redeploy |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | geradas | Par VAPID fixo para push. Sem isso o servidor gera e guarda em `PLACAR_DATA_DIR`; trocar o par invalida as inscrições antigas |
| `PLACAR_DEMO` | — | `1` força a grade de exemplo (útil para demo offline) |

`npm start` também funciona; `npm` não é necessário em runtime.

## O que tem

- **Aba de dias** no topo, de hoje −7 a hoje +7, expandindo ao navegar com ‹ › ou as setas do teclado. O dia selecionado carrega a grade inteira.
- **Agrupamento por campeonato**, na ordem de relevância da fonte (continentais → principais ligas nacionais → demais), com escudo da competição, país e contagem. Clicar no cabeçalho recolhe o grupo. Dentro de cada campeonato as partidas ficam **sempre em ordem de horário** (encerradas, em andamento e próximas no relógio do dia), e o mesmo vale para as rodadas na página da liga.
- **Partidas** com escudo do time, placar por time, minuto ao vivo (com pulso), `ENC`/`INT`/`PRO`/`PÊN`/`Adiado` e barra vermelha nas partidas em andamento.
- **Foto de cada jogador na escalação**: os avatares do campo e do banco trazem o retrato do atleta (busca na Wikipédia em inglês, validada pela descrição "footballer"), com as iniciais como reserva quando não há foto. O ícone é **recortado no rosto**: o servidor guarda a proporção de cada retrato e o enquadramento se ajusta (corpo inteiro fecha no rosto, busto já entra pronto). O retrato é cacheado por 30 dias.
- **Ficha do jogador** ao tocar em qualquer atleta do campo ou do banco: camada com retrato grande, nome, clube da partida, nascimento (data, local e idade), altura, posição, país, resumo de carreira, a linha do tempo de clubes com anos, a seleção e as conquistas por time — **tudo em português do Brasil**. Os dados estruturados vêm do Wikidata (rótulos em pt, altura em cm ou metro, posição, clubes e períodos, com duas passagens seguidas pelo mesmo clube fundidas em um só período) e o texto vem do artigo em português da Wikipédia (resumo, descrição e seção de títulos); quando o jogador só tem artigo em inglês, as conquistas passam por um tradutor de termos (Liga dos Campeões, vice-campeão, artilheiro, Time da Temporada, meses e colocações) e a carreira fica só na linha do tempo objetiva de clubes, sem texto em inglês. Endpoint `/api/player?name=`, cacheado por 7 dias. O carregamento mostra esqueleto, o erro oferece **Tentar de novo** e `Esc`/Voltar fecham a camada.
- **Navegação instantânea**: o detalhe da partida é buscado no servidor assim que o dedo encosta no cartão (ou o mouse passa por cima), então a tela abre com os dados já prontos; o servidor responde comprimido (gzip), guarda dia, liga, partida, vídeos e ficha em disco, e a busca no YouTube fica 30 min em cache — em rede móvel o app não repete o mesmo download.
- **Tela da partida em página cheia** ao clicar na linha, com cabeçalho fixo mostrando escudos, placar ao vivo e autores dos gols. Quatro abas: **Resumo** (vídeos, ficha, gols, cartões, substituições), **Formação** (campo com as duas escalações, formação, nomes e números), **Classificação** (tabela da competição com os dois times destacados) e **Estatísticas** (posse, finalizações, escanteios, faltas, cartões, defesas e xG em barras comparativas). O botão Voltar, `Esc` e o botão físico do Android retornam à tela anterior.
- **Gols em vídeo** em partidas encerradas: a seção de vídeos busca os gols (resumos de 30s a 15min, do clipe curto à compilação completa), valida o placar no título e toca no próprio app pelo player do YouTube. O que decide a ordem é **qualidade real da gravação**, não só o título: canal oficial (liga, clube, emissora) pesa mais que canal de torcedor ou de recorte; o servidor confirma se o vídeo é **HD de verdade** (thumbnail `maxresdefault` 1280×720) e sobe quem é; audiência e formato de compilação (*resumen*, *melhores momentos*, *todos os gols*) completam o ranking, enquanto canal sem relação com futebol, rádio/podcast, título em outro alfabeto, Shorts/vertical, resolução baixa e clipe de 14 visualizações caem para o fim. Animações, *resumos animados*, jogos (PES/FIFA/FC) e reações continuam fora. Cada vídeo ainda é conferido **no próprio YouTube** antes de entrar: a página do vídeo devolve a audiência real e a descrição, e o clipe precisa citar os dois times, ter sido publicado perto da data do jogo, durar o que promete e, se não vier de canal oficial, ter audiência de verdade — os canais que montam "resumo" com imagem de outra partida (inclusive animação) ficam de fora. A lista mostra **HD**, **Oficial** ou **Reupload**, duração, canal e visualizações de cada clipe, e o player toca o melhor primeiro. Nada disso depende de sair do app: se nenhum clipe passar na conferência (liga pequena, resumo oficial sem placar no título), a seção mostra os **vídeos desta partida** — só os que citam os dois times, foram publicados em volta do jogo e cabem na janela de duração — e toca aqui dentro. Sem resultado nenhum, a mensagem e o **Tentar de novo** ficam na própria tela. No APK o WebView se identifica como Chrome (sem o `wv`) e aceita cookies de terceiros — é isso que evita o "confirme sua conta" do Google; se o aviso ainda aparecer, **Abrir no YouTube** abre o clipe no app do YouTube instalado.
- **Modo cinema ao assistir**: tocar em **Assistir aos gols** abre o vídeo numa camada fixa que toma a tela — player **do tamanho máximo que cabe sem rolagem** (a largura é limitada pela altura disponível, então vale em celular deitado, em pé e no desktop), cabeçalho próprio com o confronto e o placar, e a lista completa de vídeos **ao lado** em telas grandes ou **abaixo** no celular. O resto da página deixa de rolar (`scroll` travado) enquanto o vídeo está no ar; **Voltar**, `Esc` ou o botão do Android fecham o cinema, e o resumo guarda um cartão **Continuar assistindo** com o último clipe. Há também o botão **Tela cheia** para o fullscreen do navegador. Trocar de aba, voltar ou sair da partida encerra o vídeo na hora.
- **Página da liga** ao clicar no nome do campeonato (ou no cabeçalho do grupo na barra lateral): classificação completa com forma recente, **resultados e próximos confrontos agrupados por rodada** (a rodada atual já aberta, as outras a um toque), partidas ao vivo e uma aba de números com os **artilheiros e assistentes de toda a temporada**, com pódio, escudo do time e barra de participação (os totais de jogos, gols e média ficam no topo da competição). Em **Resultados** as rodadas aparecem da atual para trás (17, 16, 15… até a 1ª); em **Próximos**, da atual para frente.
- **Filtros** Todos / **Favoritos** / Ao vivo / Próximos / Encerrados, **busca por time**, **filtro por campeonato** na barra lateral e **botão Ligas** para escolher quais campeonatos aparecem na tela principal, com **Mostrar todas** e **Desmarcar todas** no rodapé — a seleção fica salva e pode ser mudada a qualquer momento.
- **Favoritos** de times e competições (estrela no cabeçalho da liga, no cabeçalho da partida e na página do time). O chip **Favoritos** filtra a grade inteira — uma partida entra se o time ou a competição estiver marcado — e a escolha fica no aparelho.
- **Busca global** no topo (`/` foca): procura times, competições e partidas do dia ao mesmo tempo, com navegação por setas e Enter. Tocar em um time abre a página dele; em uma competição, a liga; em uma partida, o detalhe.
- **Tela ao vivo** (`/ao-vivo`): todos os jogos em andamento, agrupados por competição, com minuto pulsando, placar grande e atualização a cada 15s. O botão **Ao vivo** na barra mostra quantos jogos estão rolando agora.
- **Página do time** (`/time/<nome>`): campanha na competição (jogos, V/E/D, gols pró/contra, saldo e forma), posição na tabela, últimos jogos, próximos confrontos, partidas ao vivo e outras competições da temporada. Os nomes de time na tabela de classificação e nos cabeçalhos levam para essa página.
- **Confrontos diretos (H2H)** na aba **Confrontos** da partida: o retrospecto completo entre os dois times, com todos os encontros já jogados (placar, competição e rodada), vitórias/empates por time, total de gols, média por jogo e o período coberto. O histórico é montado **cruzando o arquivo do servidor com o histórico de cada time na fonte** (`team/<id>/details`), então traz temporadas que o app nunca abriu, não só os jogos que passaram por aqui; a lista mostra os 8 mais recentes e expande sob demanda. Cada linha abre aquela partida.
- **Links diretos** para cada tela, com recarga e botão Voltar do navegador funcionando: `/jogo/<id>`, `/liga/<compId>`, `/time/<nome>?comp=<compId>`, `/ao-vivo` e dias em `?d=YYYY-MM-DD` (a data do dia visível também vai para a URL).
- **Tema claro, escuro ou do sistema** e densidade **confortável/compacta**, no botão **⚙** da barra. A mesma folha de ajustes limpa os dados salvos e liga/desliga os alertas de gol.
- **Alertas de gol por push**: o app pede permissão, registra a inscrição no servidor e o servidor avisa no aparelho quando começa um jogo, sai um gol ou termina uma partida dos seus favoritos (times, competições ou jogos marcados). A checagem roda em segundo plano enquanto o servidor está de pé, com remoção automática das inscrições expiradas. Há um botão **Enviar teste** para conferir a notificação.
- **Atualização em tempo real** por SSE (`/api/stream`): o servidor avisa quando um dia é reconstruído e o cliente recarrega o dia visível — e a liga aberta, com intervalo mínimo — sem piscar. Quando o stream não entrega nada (proxies e túneis que bufferizam), o app percebe em 8s e passa a atualizar por polling: 45s no dia, 60s na liga, 15s na tela ao vivo. A aba em segundo plano não gasta rede.
- **Escudos nítidos também no tema claro**: ligas e times usam a versão de 64 px do escudo (a de 48 px fica de reserva quando a fonte não tem a maior) e, no papel branco, recebem uma pastilha cinza-média com contorno fino - inclusive os logos brancos (Premier League, Tottenham), que sumiam no fundo. O desenho original aparece e a borda continua firme na tela do celular.
- **Uso fora de casa**: o servidor escuta em `0.0.0.0` e `scripts/public.ps1` abre um túnel HTTPS público com o Cloudflare, sem conta e sem abrir porta no roteador — o APK e o PWA aceitam esse endereço. Respostas saem comprimidas (gzip): o dia inteiro cai de ~365 KB para ~41 KB no 4G.
- **Fuso horário do navegador**: o cliente envia o fuso, o servidor converte os horários e separa os jogos pelo dia local — nada de jogo de madrugada aparecendo no dia anterior.
- **PWA instalável**: manifest, ícones e service worker com casca em cache e, quando o servidor não responde, a última leitura de cada dia (marcada na tela). Dá para instalar direto pelo Chrome do Android ou do desktop. O servidor responde com gzip e `ETag`, então reabrir o app reaproveita os arquivos já baixados em vez de transferir tudo de novo. Escudos ficam em cache próprio e não piscam a cada abertura.
- **Degradação**: se uma liga falha, o app avisa e mostra o resto; sem rede, exibe uma grade de exemplo claramente marcada. Com o servidor fora do ar, abre com o último dia salvo no aparelho e um aviso "Sem conexão com o servidor" — os jogos continuam na tela.

## Fonte de dados

API pública de calendário da LiveScore (`prod-public-api.livescore.com/v1/api/app/date/soccer/YYYYMMDD/0?locale=pt`), sem token. Uma requisição por dia UTC cobre todas as competições do calendário; o servidor busca os dias vizinhos, junta os jogos, deduplica por id e filtra pelo dia no fuso do cliente.

- Escudos de times e competições vêm de `storage.lsmedia1.com`.
- Fotos de jogadores vêm da API da Wikipédia em inglês (`action=query&prop=pageimages|description`), em lote de até 40 nomes por partida, só quando a descrição confirma que é futebolista.
- Gols, cartões, substituições, escalações e estatísticas vêm da API de detalhe (`prod-cdn-public-api.lsmedia1.com/v1/api/app/incidents|lineups|statistics/soccer/<id>?locale=pt`), chamada só quando uma partida é aberta, cacheada por 45s.
- Classificação e forma vêm de `competition/<compId>/leagueTable?locale=pt`; resultados e próximos jogos de `competition/<compId>/details/-3?locale=pt`, filtrados pela temporada corrente. Cache de 5 min.
- Histórico de um time (para H2H e página do time) vem de `team/<id>/details?locale=pt` em `prod-cdn-team-api.lsmedia1.com`, que devolve várias temporadas e competições numa chamada; amistosos e jogos não encerrados ficam de fora. Cache de 6h em memória e em disco.
- Vídeos: cinco buscas no YouTube por partida (nome original dos clubes + placar com *highlights* e *gols*, mais gols, melhores momentos e resumen) filtradas no servidor — duração 30s a 15min, placar do jogo presente no título, publicação perto da data do jogo, bloqueio de *live*, animações/jogos/reações, Shorts e reposts de WhatsApp. Ranking por canal oficial + selo verificado + **HD comprovado** (thumbnail `maxresdefault` ≥ 15 KB) + audiência (escala log) + formato de compilação + duração (resumo completo e bem gravado vale mais; brevidade não é mérito), com bloqueio de título em outro alfabeto, resolução baixa no título e canais sem relação com futebol. A checagem de HD roda só nos 12 finalistas e fica em cache por 6h. Cache de 20 min. O clipe toca pelo embed de `www.youtube.com/embed`, já com autoplay. A página do vídeo também informa se o canal liberou a reprodução incorporada (`playableInEmbed`/`playabilityStatus`): quem não libera é marcado como **YouTube**, cai para o fim da lista e nunca abre um iframe travado — o app mostra um cartão com a capa e o motivo, e os demais clipes continuam tocando dentro do app. Quando o bloqueio só aparece na hora de tocar, o próprio player avisa o app (`enablejsapi`/`onError` 101/150) e a tela troca para esse cartão sozinha; vídeo fora do ar (100/2/5) sai da lista e o próximo entra. Nomes traduzidos pela fonte (`Inter de Milão`, `FC Turino`) são casados com o nome original do canal (`Inter`, `Torino`) por uma tabela de apelidos, e a cidade não identifica o clube (`milão` não vale para Milan).
- Caches em memória: feed por 45s (dias próximos) ou 6h (datas distantes), payload por 25s, detalhe por 45s, liga por 5min, histórico de time por 6h, confrontos por 10min, artilharia da temporada por 30min, vídeos por 20min.
- **Cache em disco** em `PLACAR_DATA_DIR` (.cache): cada dia, liga, partida, histórico de time, vídeos (com os detalhes de cada clipe), fotos de jogadores, o arquivo de confrontos e as inscrições de push viram JSON. Na reinicialização o servidor responde com o que já tinha e reconstrua em segundo plano; se a fonte falhar, serve a última cópia (vídeos com menos de 3h são servidos direto do disco). O arquivo local de resultados continua alimentando H2H e página de time, agora somado ao histórico de cada time na fonte.
- Se a fonte mudar o formato, tudo que depende dela está isolado em `parseEsd`, `statusOf` e `normalizeEvent` (calendário), `parseGoals`, `parseCards`, `parseStats`, `buildLineups` e `parseSubs` (detalhe), e `leagueDetail` (liga) em `server.js`.

## Endpoints

| Rota | O que devolve |
| --- | --- |
| `GET /api/day?date=YYYY-MM-DD&tz=` | grade do dia normalizada |
| `GET /api/match/:id` | detalhe da partida (lances, escalações, estatísticas) |
| `GET /api/league/:compId` | classificação, resultados, próximos e artilharia |
| `GET /api/team?name=&comp=&tz=` | campanha, posição, jogos e outras competições |
| `GET /api/h2h?home=&away=&homeId=&awayId=&comp=&tz=` | retrospecto completo entre os dois times e forma recente |
| `GET /api/videos?id=<matchId>` | gols ranqueados por qualidade |
| `GET /api/player?name=` | ficha do jogador (Wikipédia + Wikidata, 7 dias de cache) |
| `GET /api/nearest?date=&tz=&dir=` | próximo dia com jogos |
| `GET /api/health` | versão, uptime, métricas por rota e taxa de falha por upstream |
| `GET /api/ping` | `pong` leve, sem tocar na fonte (usado pelo keep-alive) |
| `GET /api/stream` | SSE de atualização |
| `GET /api/url` | endereço público atual |
| `GET /api/push/key`, `GET /api/push/status` | chave VAPID e estado do push |
| `POST /api/push/subscribe`, `/unsubscribe`, `/test` | inscrição, remoção e notificação de teste |

As rotas de tela (`/jogo/<id>`, `/liga/<compId>`, `/time/<nome>`, `/ao-vivo`) devolvem o `index.html` e o cliente resolve o estado pela URL. O servidor aplica limite de requisições por IP nas rotas de API, cabeçalhos de segurança e CSP restrita (scripts só do próprio domínio; `frame-src` libera o YouTube; imagens só HTTPS) — nada de script inline.

## Alertas de gol (push)

No **⚙ → Alertas de gol**, o app pede permissão, registra a inscrição (`/api/push/subscribe`) e passa a receber notificações de:

- início, gol e fim de jogo dos **times e competições favoritos**;
- partidas marcadas individualmente com a estrela (favoritar o jogo).

O servidor (`initPush` + `pushWatch`) guarda as inscrições em `push-subs.json` dentro de `PLACAR_DATA_DIR`, compara o placar a cada ciclo do feed e envia a notificação com `web-push`, removendo inscrições que respondem 404/410. A chave VAPID fica em `vapid.json` e pode ser fixada por `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` — no Render, o `render.yaml` já traz um par fixo, então as inscrições sobrevivem a um redeploy. O botão **Enviar teste** chama `/api/push/test` e confirma que o caminho inteiro funciona.

Notificações exigem HTTPS no celular (ou `localhost` no PC) e o service worker (`public/sw.js`) ativo; no APK isso significa abrir pelo endereço publicado, não pelo IP da rede local. O servidor precisa estar acordado para disparar o alerta — o keep-alive abaixo reduz as janelas em que o plano free dorme.

## Testes e CI

```bash
npm test           # node --test tests/
```

`tests/core.test.js` cobre o que é puro e não depende de rede: parse de audiência e duração, validação de placar no título, comparação de nomes de time, aritmética de datas, gols (pênalti/contra/assistência), estatísticas, ranking de vídeos (bloqueios, HD comprovado, ordem) e o relatório de saúde. O ranking de vídeos recebe a checagem de HD por injeção, então roda offline.

O workflow `.github/workflows/ci.yml` roda `node --check` em `server.js`, `public/app.js` e `public/sw.js` mais `npm test` no Node 22. O `.github/workflows/keepalive.yml` chama `/api/ping` a cada 10 minutos para o plano free do Render não dormir; mesmo assim, o primeiro acesso depois de um período parado pode esperar ~40s pelo boot.

## Estrutura

```
placar/
├─ server.js              # HTTP, cache, store em disco, SSE, liga, time, H2H, push e vídeos
├─ tests/                 # testes de nó (node --test), sem rede
├─ src/demo.js            # grade de exemplo para modo offline
├─ Dockerfile             # imagem de produção (Node + web-push, cache em .cache)
├─ fly.toml / render.yaml # deploy com endereço fixo (PC pode ficar desligado)
├─ Procfile               # start para PaaS (Railway/Heroku)
├─ .github/workflows/     # CI (sintaxe + testes) e keep-alive do Render
├─ scripts/
│  ├─ make-icons.mjs      # gera os PNGs do PWA (sem dependências)
│  ├─ public.ps1          # túnel público (nomeado com endereço fixo, ou rápido)
│  └─ firewall.ps1        # libera a porta 5173 para o celular no Wi-Fi
├─ public/
│  ├─ index.html          # casca, busca, folhas de ligas e ajustes, telas
│  ├─ styles.css          # tema escuro e claro, layout responsivo, componentes
│  ├─ app.js              # estado, rotas, telas, favoritos, busca, push, SSE
│  ├─ manifest.webmanifest
│  ├─ sw.js               # service worker (casca, última leitura, push, escudos)
│  └─ icons/              # 192, 512 e maskable
└─ android/               # app Android (WebView)
   ├─ AndroidManifest.xml
   ├─ build.ps1           # monta e assina o APK sem Gradle
   ├─ java/br/com/placar/app/MainActivity.java
   └─ res/                # layout, tema, strings e ícones
```

## Instalar no Android

Duas opções, ambas refletindo o servidor em tempo real.

### 1. PWA (mais rápido)

Com o servidor rodando, abra no Chrome do celular o endereço de rede impresso no terminal (ex.: `http://192.168.0.11:5173`) — ou o endereço público do túnel, quando estiver fora de casa — e use **Instalar aplicativo** no menu. O botão **Instalar app** também aparece na barra superior quando o navegador oferece a instalação.

### 2. APK

O APK é um WebView que aponta para o seu servidor. Ele **abre direto no Placar e direto no endereço público**: na primeira abertura vai para o endereço gravado no build e, em toda abertura, esse endereço é a primeira tentativa — funciona com o PC desligado, em qualquer rede e mesmo se o túnel mudar (o endereço novo é descoberto e salvo ao abrir a página). O último endereço que funcionou e a rede local entram depois, como reserva. O `build.ps1` grava o público automaticamente: `-PublicUrl`, depois `$env:PUBLIC_URL`, depois o `public-url.txt` do projeto.

Na abertura, uma tela de marca limpa (logo, nome e uma linha de progresso) cobre o WebView enquanto ele conecta em segundo plano - sem endereço, sem mensagem técnica e sem etapa extra. A primeira carga usa a cópia guardada no aparelho e a rede atualiza por trás; a tela some na primeira pintura da página. Cada endereço tem 15s de prazo - e ganha mais um ciclo se a página já começou a pintar (servidor do plano free acordando) -, erro HTTP, SSL, página vazia e processo do WebView morto contam como falha, e o app passa sozinho para o próximo endereço. Se todos falharem, tenta a **última cópia guardada no aparelho** e, em último caso, mostra a tela de erro com **Tentar de novo** e **Trocar servidor**.

Trocar de servidor fica no botão **⚙** da barra do app, na tela de erro e nos **endereços salvos** (até cinco, um toque para alternar entre casa e túnel). O botão **Colar** traz o endereço da área de transferência. O endereço público atual também é guardado pelo app quando você abre a página, então a próxima abertura no 4G já começa pelo endereço certo.

Gerar o APK (requer Android SDK com `platforms;android-34` e um JDK 17+; o script usa o `build-tools` mais novo instalado):

```powershell
# com servidor publicado (endereço fixo, o PC pode ficar desligado)
powershell -ExecutionPolicy Bypass -File android\build.ps1 -PublicUrl https://placar.exemplo.com

# sem argumento: usa $env:PUBLIC_URL, depois public-url.txt, depois o Render fixo
powershell -ExecutionPolicy Bypass -File android\build.ps1
```

Saída: `android/build/placar.apk` (1.7.1, versionCode 14), assinado com a chave de debug (`android/debug.keystore`, gerada no primeiro build). Instale copiando o arquivo para o celular e abrindo-o, ou via `adb install -r android\build\placar.apk`.

O app libera tráfego HTTP em claro (a rede local não usa TLS) e HTTPS, e abre links externos — como o YouTube — no navegador do sistema.

## Nunca ficar sem conexão

O problema tinha três causas independentes, e cada uma derrubava o app de um jeito diferente:

1. **Endereço fixo no código.** O APK nascia com `default_server` = IP da rede local. Fora de casa esse IP não existe, e o WebView ficava esperando — sem barra, sem aviso, sem saída: a **tela preta**.
2. **Endereço do túnel rápido muda a cada início.** O `public.ps1` usava `trycloudflare.com`, que sorteia um host novo a cada vez. O endereço salvo no app morria junto com o processo antigo.
3. **O servidor só existia no PC.** PC desligado = nenhum endereço no mundo respondendo.

O que foi feito, na ordem em que resolve:

**a) Endereço fixo de verdade (resolve o PC desligado).** O projeto agora está pronto para rodar num host: `Dockerfile`, `fly.toml`, `render.yaml` e `Procfile`. O servidor aceita `PUBLIC_URL`, e essa URL é o que `/api/url` responde.

```bash
# Fly.io — endereço https://<app>.fly.dev, que nunca muda
fly launch --no-deploy --copy-config --name placar
fly deploy

# ou Render: New > Blueprint, apontando para o repositório (lê render.yaml)
```

Depois gere o APK com `-PublicUrl https://seu-endereco` e ele abre em qualquer rede, com o PC desligado.

**b) Túnel com endereço permanente (mantendo o PC).** Se preferir continuar servindo de casa, use túnel nomeado do Cloudflare (Zero Trust > Networks > Tunnels), aponte um hostname para `http://127.0.0.1:5173` e rode:

```powershell
$env:CLOUDFLARE_TUNNEL_TOKEN = "eyJ..."
$env:PUBLIC_URL = "https://placar.seudominio.com"
powershell -ExecutionPolicy Bypass -File scripts\public.ps1
```

O endereço não muda mais; o script reutiliza o túnel que já está ativo.

**c) O app abre mesmo sem servidor.** O cliente guarda o último dia carregado (localStorage) e o service worker guarda a casca e a última resposta de cada `/api/*`. Servidor fora: os jogos continuam na tela com o aviso "Sem conexão com o servidor — mostrando a última leitura salva (hh:mm)". No APK, se nenhum endereço responder, ele ainda tenta a cópia em cache do WebView antes de mostrar o erro.

**d) Firewall do Windows.** O celular no mesmo Wi‑Fi só alcança o PC se a porta estiver liberada. Rode uma vez, em PowerShell como Administrador:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\firewall.ps1
```

Sem isso, o app no celular tenta o IP local e não recebe resposta — outra origem de "tela preta".

**e) VPN no PC.** Este PC estava com o Windscribe conectado e o *firewall* dele ligado, que bloqueia todo tráfego fora do túnel — inclusive a rede local. Sintoma medido: `192.168.0.11:5173` não abria nem do próprio PC (portas 445 e 135 também não), enquanto `127.0.0.1:5173` respondia normalmente. Com isso nenhum celular no Wi‑Fi alcançava o servidor, independentemente de firewall ou endereço. No Windscribe, ligue **Allow LAN traffic** (ou desligue o firewall da VPN) para usar o IP local; fora isso, o endereço público é o caminho.

## Fora de casa (4G ou outro Wi‑Fi)

O celular precisa alcançar o servidor. Em casa o caminho é o IP da rede local; fora dela, um túnel público HTTPS resolve, sem abrir porta no roteador e sem conta.

Em uma janela, o servidor:

```powershell
node server.js
```

Em outra, o túnel:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\public.ps1
```

O script baixa o `cloudflared` na primeira vez, abre o túnel e imprime algo como `https://nome-aleatorio.trycloudflare.com` (também salvo em `public-url.txt`). No celular, toque no **⚙**, cole o endereço com **Colar** e conecte. Pronto: funciona em 4G e em qualquer Wi‑Fi.

- O endereço muda cada vez que o túnel inicia; o app guarda o último usado e o botão **⚙** reabre a tela de conexão. Para um endereço que não muda, use o túnel nomeado (variáveis `CLOUDFLARE_TUNNEL_TOKEN` e `PUBLIC_URL` no topo de `scripts\public.ps1`) ou publique o servidor com `Dockerfile`/`fly.toml`/`render.yaml`.
- Links no endereço antigo não morrem: enquanto o processo do túnel anterior continuar rodando, o servidor responde com um redirecionamento para o endereço atual (`/api/url` informa qual é), e o app faz o mesmo ao abrir. O `public.ps1` reaproveita um túnel que ainda responde, então reiniciar o script não troca o endereço à toa.
- O endereço do túnel é público (aleatório). Encerre com Ctrl+C quando não estiver usando.
- Quer um endereço que nunca muda? Instale o Tailscale no PC e no celular e use o IP `100.x.y.z:5173` — o app aceita qualquer endereço HTTP/HTTPS, com ou sem porta.
- Nesse caminho a atualização é por polling (45s no dia, 60s na liga): túnels que bufferizam a resposta não entregam SSE, e o app detecta isso e para de tentar o stream sozinho.

## Personalizar

- **Ordem dos campeonatos**: vem da própria fonte; para fixar uma ordem própria, ajuste `stageMeta`/`order` em `server.js`.
- **Visual**: variáveis no topo de `public/styles.css` (`--accent`, `--live`, superfícies).
- **Janela de dias / intervalos**: `renderDays` em `public/app.js`, `POLL_MS` e `LEAGUE_TTL`/`VIDEO_TTL` em `server.js`.
- **Ícones**: edite `scripts/make-icons.mjs` e rode `node scripts/make-icons.mjs`; o build do APK reaproveita o `icon-512.png`.

## Limites conhecidos

- A fonte cobre o calendário de futebol mundial (~150 competições por dia); competições amadoras muito pequenas podem faltar.
- Placar/minuto vêm do feed público, que atualiza com atraso de dezenas de segundos.
- Escalações e gols dependem de a fonte publicar o detalhe: jogos muito pequenos, adiados ou ainda sem escalação confirmada abrem sem essas seções. A fonte não expõe detalhe para toda partida do calendário.
- A API de mídia da fonte não entrega id de vídeo; os clipes vêm de busca no YouTube. Por isso podem faltar para jogos pequenos, e o título/thumbnail vêm de quem publicou o vídeo. Se o Google insistir na confirmação de conta dentro do WebView, o botão **Abrir vídeo** toca o clipe no app do YouTube — o app não baixa nem hospeda o vídeo.
- O túnel rápido do Cloudflare muda de endereço a cada início e não repassa SSE; nesse caminho a atualização é por polling. O servidor precisa ficar ligado com o túnel aberto para o app responder fora de casa — a exceção é o servidor publicado (`Dockerfile`/`fly.toml`/`render.yaml`) com `PUBLIC_URL`, que responde com o PC desligado. Um túnel já encerrado não redireciona ninguém: o redirecionamento só vale enquanto o processo antigo estiver vivo.
- Sem servidor, o app abre com a **última leitura salva** (dia em localStorage, casca e respostas no service worker). Isso mantém a tela útil, mas não atualiza placar ao vivo: sem fonte, os dados ficam no horário em que foram salvos — o aviso na tela mostra esse horário.
- Classificação e histórico dependem do id de competição da fonte; competições sem tabela publicada mostram a mensagem de vazio. A aba **Números** é calculada a partir dos eventos da temporada, não é estatística oficial.
- Sem narração minuto a minuto; a aba **Resumo** lista só os lances que a fonte publica (gols, cartões e substituições).
- A fonte não serve fotos de jogador em URL pública (o campo `imageUrl` do detalhe retorna 404 em todos os caminhos testados); o campo do jogador aparece como avatar com iniciais e número da camisa.
- A grade usa somente futebol; outros esportes não estão incluídos.
