# Gps-Server (Cavalleta Connect)

Servidor que se comunica com o rastreador **J16** (protocolo GT06, via TCP) e
fornece a API REST + WebSocket consumida pelo aplicativo **CAVA-Tracker-j16**
(Cavalleta Connect, Expo/React Native).

Projeto do app: `C:\Users\Usuario\Desktop\CAVA-Tracker-j16-main`

## Stack e execução

- Node.js (CommonJS, `require`), Express 4, `ws`, `dotenv`. Sem TypeScript, sem banco de dados.
- `npm start` → `node server.js`
- Portas: `TCP_PORT` (padrão 5000, rastreador) e `HTTP_PORT` (padrão 3000, API + WebSocket em `/ws`).
- Configuração em `.env` (nunca commitar; contém `API_KEY`, `ADMIN_USER`, sessão, CORS, proxy).
  O admin edita `API_KEY`, `MAPTILER_KEY`, `TCP_PORT` e `HTTP_PORT` pela tela Servidor > Configuração (`data/envConfig.js` reescreve só essas linhas).

## Estrutura

```
server.js              inicia TCP + HTTP + WebSocket; chama trackerStore.initialize()
parser.js              interpreta UM pacote GT06 (78 78 / 79 79); tabela DECODIFICADORES por protocolo
tcp/tcpServer.js       conexões TCP, log bruto, despacho para tcp/handlers/
tcp/frameDecoder.js    separa o fluxo TCP em pacotes inteiros e confere o CRC
tcp/handlers/          login, gps, heartbeat, alarm, others (resposta de comando, 0x94, 0x8A)
tcp/commands.js        catálogo FECHADO de comandos do manual + leitura das respostas
tcp/commandService.js  fila de comandos 0x80 por rastreador, respostas 0x15/0x21, consultas automáticas
tcp/log.js             log no console + terminal do monitor
utils/crc.js           CRC-16/X-25 do protocolo
utils/response.js      monta os pacotes enviados (ACK, hora 0x8A, comando 0x80)
data/trackerStore.js   estado em memória dos rastreadores (+ deviceConfig, commands, estatística de pacotes)
data/userTrackerStore.js lista de rastreadores (nome + IMEI) de cada usuário do painel web, em data/user-trackers.json
data/persistence.js    grava data/store.json (escrita atômica, debounce)
data/historyStore.js   resumo de todas as rotas em data/history/<imei>.jsonl (relatórios e histórico por dia)
data/positionStore.js  todas as posições em data/positions/<imei>/<dia>.jsonl (também os pontos das rotas)
data/dailyLog.js       registro por dia (JSONL) e RETENCAO_DIAS (padrão 366)
data/reportBuilder.js  relatório completo (/report): médias, destaques, períodos do dia, dias da semana, alertas por tipo, paradas/locais, período anterior
data/dayHistory.js     histórico por dia da tela Histórico: alertas (data/events) e paradas (data/stops) por dia, limpeza de 1 ano
data/rawLog.js         log bruto (hex RX/TX) em data/raw/<imei>/<dia>.log
data/envConfig.js      API_KEY, MAPTILER_KEY e portas no .env (tela Servidor > Configuração); chaves valem na hora, portas após reiniciar
data/conectarAppStore.js URL da API que vai no QR "Conectar app" (data/conectar-app.json); mesmas regras de URL do app (normalizeApiUrl)
alerts/alertEngine.js  gera eventos (SPEEDING, OFFLINE, GEOFENCE_*, ALARM, DEVICE_CONFIG, CLOCK_OFFSET...)
api/apiServer.js       app Express, segurança, páginas estáticas, montagem das rotas
api/middleware.js      valida header x-api-key
api/routes.js          rotas /api/* (trackers, routes, positions, events, settings, geofences, report)
api/escopoUsuario.js   sessão de perfil "usuario" só vê em /api os IMEIs da própria lista e só o que as permissões deixam (admin e x-api-key veem tudo)
api/usuariosRoutes.js  /admin/api/usuarios/* (tela Usuários): criar, perfil, permissões, bloquear, senha provisória, excluir, rastreadores de cada conta
api/webRoutes.js       /web/api/* do painel web (lista do usuário, config, QR) e /web/qr/:token (celular, sem login)
api/dayRoutes.js       rotas /api/tracker/:imei/history/* (dia, dias do mês, rota com todos os pontos), sem limite de quantidade
api/commandRoutes.js   rotas /api/*comandos* do app: consulta só com x-api-key; configuração/controle com x-comando-token
api/adminRoutes.js     rotas /admin/api/* (exigirAdmin): comandos, pacotes, log bruto, configuração do .env e QR "Conectar app" (pedem a senha do admin)
api/pareamentoRoutes.js POST /api/app/pareamento: o app troca o token do QR "Conectar app" pela API_KEY + rastreadores escolhidos (sem x-api-key; antes de routes.js)
auth/                  login do monitor web (sessão, cookie, rate limit, primeiro acesso), perfil do usuário (/auth/perfil: nome de exibição e foto no users.json; o login não muda), commandSessionStore (token de comandos do app), qrTokenStore (QR "adicionar pelo celular": 10 min, uso único) e pareamentoStore (QR "Conectar app": 10 min, uso único, só na memória)
realtime/wsServer.js   WebSocket em /ws (mensagens LOCATION, STATUS, EVENT, COMMAND); perfil "usuario" só recebe a própria lista
web/                   CÓDIGO-FONTE do painel web em React + TypeScript (Vite). `npm run build` gera public/app.html, public/adicionar.html, public/painel-guarda.js e public/assets/
public/                login.html (escrito à mão) + o que o build de web/ gera: app.html (painel web = app no navegador), adicionar.html (celular do QR), assets/ (/admin.html e /monitor.html redirecionam para /app.html#/servidor)
test/                  testes node:test (`npm test`)
```

Comandos ao rastreador: só os do catálogo em `tcp/commands.js`. Nunca
acrescentar `SERVER,...`, `APN,...`, `FORMAT` ou `GMT,...` (tiram o
rastreador do servidor ou fazem o servidor descartar os pacotes).

## Convenções

- Código, comentários, logs e mensagens de erro em **português** (ex.: `{ error: "Tracker não encontrado" }`), seguindo o estilo já existente.
- Cada arquivo começa com um comentário de cabeçalho explicando sua responsabilidade.
- Não adicionar dependências sem necessidade (o projeto evita deliberadamente pacotes como cookie-parser e bancos nativos).
- Horário de Brasília (UTC-3, sem horário de verão). O parser força hemisfério Sul/Oeste.
- `npm test` roda os testes (`node:test`, sem dependências).
- Rotas `/api/*` exigem `x-api-key`. Mudanças no formato das respostas ou das mensagens do WebSocket **quebram o app**: verifique o consumo em `src/services/TrackerApiService.ts`, `src/services/RealtimeSocket.ts` e `src/types/Tracker.ts` do CAVA-Tracker-j16 antes de alterar.

## Painel web (código em web/, publicado em public/app.html)

Versão do app CAVA-Tracker-j16 no navegador, **sem as funções SMS**. Entregue
por fases: fase 1 = Início, adicionar (manual e QR), Mapa com Tempo Real e
Vigilante; depois Comandos pela internet (Parâmetros trancado com a senha do
servidor, como no app) e a tela Servidor (admin) dentro do painel; fase 2 =
Histórico (dia escolhido no calendário, rotas/paradas/alertas em tabela e o
mapa do dia na própria tela); fase 3 = Relatórios (período de até 366
dias, indicadores com comparação ao período anterior, por dia / viagens /
paradas em tabela, médias, custo de combustível salvo no navegador,
horários de uso, alertas por tipo, mapa da viagem num modal, CSV e
impressão/PDF pelo navegador); fase 4 = Alertas e cercas (configuração
dos alertas do servidor, cercas circulares criadas/editadas no próprio
mapa, alertas recentes chegando pelo WebSocket); fase 5 = Configurações
(temas, conta com troca de senha, Vigilante e notificações, configuração
do J16 lida do aparelho com "Ler agora" e atalho para Comandos, consumo de
combustível por rastreador). Todas as telas do app estão no painel;
`web/src/telas/EmBreve.tsx` fica para telas futuras (rotas em
`web/src/rotas.ts`).

React + TypeScript com Vite, em `web/` (package.json próprio: o servidor
continua sem dependências de frontend). Nunca edite `public/app.html`,
`public/adicionar.html` nem `public/assets/` à mão: são gerados.

- Desenvolver: `cd web && npm install && npm run dev` abre
  http://localhost:5173/app.html e repassa a API para um Gps-Server local
  (`GPS_SERVER`, padrão http://localhost:3999).
- Publicar: `cd web && npm run build` (confere os tipos e grava em
  `public/`; `public/assets/` é apagada e refeita). O servidor só serve os
  arquivos: não precisa reiniciar para o painel novo aparecer.
- Estrutura: `src/main.tsx` (entrada) e `src/App.tsx` (moldura + rotas por
  hash, `#/inicio`...); `src/telas/` (Inicio, Mapa, Historico, Relatorios, Alertas, Comandos, Configuracoes, Perfil, Usuarios, Servidor...);
  `src/mapa/base.ts` (MapLibre, estilo e tema, círculo das cercas; usado pelas telas com mapa);
  `src/dias.ts` (datas de Brasília e resumo do dia, porte de `dayTrack.ts`);
  `src/relatorio.ts` (tipos do /report, períodos, formatação e CSV, porte de
  `src/screens/Reports/format.ts` e `reportExport.ts` do app);
  `src/componentes/` (Moldura, RastreadorModal, ui = modal/confirmar/avisar);
  `src/tema.ts` (temas, escolhidos só em Configurações; evento "cc-tema");
  `src/perfil.ts` (perfil do usuário: nome, foto reduzida no navegador; menu
  do usuário no canto de cima -> tela Perfil, fora do menu lateral);
  `src/estado.ts`, `src/api.ts`, `src/sessao.ts`, `src/vigilante.ts`,
  `src/status.ts`; `src/adicionar/` = página do celular; `src/estilos/` = CSS.
- Servidor > **Conectar app** (`src/telas/ServidorConectarApp.tsx`, só admin):
  o admin digita a URL da API (IP ou DNS que o CELULAR alcança; fica salva),
  escolhe rastreadores da própria lista e gera um QR (pede a senha) com
  `{"app":"cavalleta","v":1,"url","token"}`. A chave da API NÃO vai no QR: o
  app (Configurações › Servidor › Ler QR do servidor) chama
  `POST <url>/api/app/pareamento { token }` e recebe `{ url, apiKey,
  rastreadores: [{ nome, imei (15 dígitos) }] }`. Mudar esse formato quebra o
  leitor do app. URL mudou: gerar outro QR e ler de novo.
- Uma tela, depois de aberta, continua montada (só escondida): o mapa não
  é recriado e a tela Servidor (admin) guarda eventos e terminal desde que
  o painel abriu.

- Uma conexão WebSocket só (`estado.ts`). O estado (lista, dados do
  servidor, seleção, conexão) é lido com `useEstado()`; os acontecimentos
  ("posicao", "comando", "mensagem", "terminal"...) com `useOuvir()`.
  Não abra outra conexão.
- `pedir(..., { sairSe401: false })` quando 401 não for sessão vencida
  (ex.: senha errada em `/api/comandos/sessao`), senão o usuário é deslogado.

- Sem `'unsafe-inline'` em script: o build só gera arquivos (CSP_APP em
  `auth/security.js`, usada por todas as páginas com login; o guarda do
  `<head>` é `web/estatico/painel-guarda.js`). Fora da origem só o mapa
  (MapTiler/OSM). Não ponha `<script>` embutido nos HTML de `web/`.
- A página do celular (CSP_ADICIONAR) não aceita estilo embutido: nada de
  `style={...}` em `web/src/adicionar/`.
- MapLibre e qrcode-generator vêm do npm e entram no build (o worker do
  MapLibre vira um arquivo em `public/assets/`); sem CDN.
- Os textos e tons de status vêm do app (`src/utils/trackerEvents.ts`);
  `web/src/status.ts` é o porte deles. Mudou lá, mude aqui.
- Cores: `web/src/estilos/tema.css` tem os temas de `APP_THEMES` como variáveis CSS.
- `MAPTILER_KEY` no `.env` liga o estilo do MapTiler; sem ela, OpenStreetMap.

## Regra obrigatória: usuário principal é o admin

O login do monitor usa usuários próprios (`auth/userStore.js`, salvos em `data/users.json` com hash scrypt). A `API_KEY` **não** é senha de login; serve só para o aplicativo.

- Não existe usuário de fábrica. Na primeira execução (nenhum usuário cadastrado), a tela de login pede para criar o usuário principal, com nome e senha escolhidos por quem instalou e perfil `admin` (`POST /auth/configurar`, só enquanto não houver usuário).
- Instalações antigas com o `admin/admin` das versões anteriores: o login só entra depois de trocar a senha (`trocarSenha` no `users.json`, `POST /auth/trocar-senha`).
- Só o perfil `admin` acessa a parte de administração. Toda rota ou página de administração deve ser protegida com o middleware `exigirAdmin` (`auth/security.js`).
- Nunca remover, renomear ou rebaixar o perfil do usuário principal, nem permitir que o sistema fique sem nenhum usuário `admin`.
- Os outros usuários têm perfil `usuario` e não acessam a administração.
- Gestão pela tela Usuários (só admin, `api/usuariosRoutes.js`). O usuário principal (`principal: true` no `users.json`; em contas antigas, o admin mais antigo) nunca é excluído, bloqueado nem rebaixado; ninguém se rebaixa, se bloqueia ou se exclui; o sistema nunca fica sem administrador ativo. Mudar o perfil, bloquear, redefinir a senha ou excluir derruba as sessões da conta (e o WebSocket fecha).
- Permissões do perfil `usuario` (`permissoes` no `users.json`; conta sem o campo pode tudo, como antes): `rastreadores` (montar a própria lista), `comandos` (`nenhum`/`consultas`/`completo`), `alertas` (mudar alertas e cercas), `historico`, `relatorios`. O servidor confere a cada pedido (`api/escopoUsuario.js`, `api/commandRoutes.js`, `api/webRoutes.js`); o painel só esconde (`usePermissoes()` em `web/src/perfil.ts`, `permite` em `web/src/rotas.ts`). Rota nova por rastreador que precise de permissão: inclua em `REGRAS` do escopo.

## Regra obrigatória: estilos e cores do CAVA-Tracker-j16

Toda interface visual deste servidor (`public/*.html` e qualquer página nova) **deve obedecer à identidade visual do app CAVA-Tracker-j16**. Não invente paletas novas.

- Fonte da verdade: `C:\Users\Usuario\Desktop\CAVA-Tracker-j16-main\src\theme\colors.ts` (`APP_COLORS` e `APP_THEMES`). Leia esse arquivo antes de mexer em estilos; se ele mudar, ele prevalece sobre a tabela abaixo.
- Defina as cores como variáveis CSS em `:root` e use só as variáveis no resto do CSS.

Paleta atual do app (tema `light` / `dark`):

| Token          | Light     | Dark      |
|----------------|-----------|-----------|
| primary        | `#56AC00` | `#56AC00` |
| primaryDark    | `#3F8200` | `#3F8200` |
| primaryLight   | `#EAF7D8` | —         |
| background     | `#F4F8F0` | `#121821` |
| backgroundAlt  | `#EEF5E6` | `#1A2430` |
| surface        | `#FFFFFF` | `#1D2733` |
| surfaceAlt     | `#F6FAF3` | `#243041` |
| text           | `#1D2A1A` | `#F3F4F6` |
| textMuted      | `#5F6F5C` | `#AFB9C7` |
| border         | `#DDE9D2` | `#2D3A49` |
| input          | `#F8FBF6` | `#1A2430` |
| buttonText     | `#FFFFFF` | `#FFFFFF` |
| header         | `#FFFFFF` | `#1A2330` |

Estilo dos componentes. As CORES vêm sempre do app; o LAYOUT do painel web é
de aplicação web, não de celular (decisão do dono, 2026-10-31):

- Painel web (`public/app.html`): densidade de desktop. Botões e campos de 36–40px,
  cantos de 8px, cards de 10px com borda `border` e sombra leve; fonte base 14px.
  Telas em largura total: menu lateral numa lista só (sem títulos de seção), recolhível pelo ☰ do topo (só ícones; salvo no navegador), barra do topo com caminho e
  usuário, tabelas para listas, colunas (lista | conteúdo | detalhe). Não voltar a
  cards grandes em grade nem botões de 50px em mosaico.
- Página do celular (`public/adicionar.html`): tamanhos do app (botões e campos de 50px).
- No celular, o painel continua se adaptando (gaveta + abas de baixo).
- Botão principal: fundo `primary`, texto `buttonText`, negrito.
- Títulos em negrito na cor `text`; textos secundários em `textMuted`.
- Fonte do sistema (`-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`).
- Ícones: o app usa `@expo/vector-icons` (Ionicons/MaterialCommunityIcons); na web, usar ícones equivalentes em SVG inline.

> O painel web (`web/`, CSS em `web/src/estilos/`), inclusive a tela Servidor, já segue esta paleta e os temas do app.
>
> Atenção: `public/login.html` ainda usa uma paleta antiga (acento turquesa `#4fd1c5`, fundo `#0f1115`). Ao editar essa página, migre-a para a paleta acima.
