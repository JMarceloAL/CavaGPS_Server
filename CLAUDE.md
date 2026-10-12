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
data/persistence.js    grava data/store.json (escrita atômica, debounce)
data/historyStore.js   histórico permanente de rotas em data/history/<imei>.jsonl
data/positionStore.js  todas as posições em data/positions/<imei>/<dia>.jsonl
data/rawLog.js         log bruto (hex RX/TX) em data/raw/<imei>/<dia>.log
alerts/alertEngine.js  gera eventos (SPEEDING, OFFLINE, GEOFENCE_*, ALARM, DEVICE_CONFIG, CLOCK_OFFSET...)
api/apiServer.js       app Express, segurança, páginas estáticas, montagem das rotas
api/middleware.js      valida header x-api-key
api/routes.js          rotas /api/* (trackers, routes, positions, events, settings, geofences, report)
api/adminRoutes.js     rotas /admin/api/* (exigirAdmin): comandos, pacotes, log bruto
auth/                  login do monitor web (sessão, cookie, rate limit)
realtime/wsServer.js   WebSocket em /ws (mensagens LOCATION, STATUS, EVENT)
public/                login.html, monitor.html e admin.html (painel web)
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

## Regra obrigatória: usuário principal é o admin

O login do monitor usa usuários próprios (`auth/userStore.js`, salvos em `data/users.json` com hash scrypt). A `API_KEY` **não** é senha de login; serve só para o aplicativo.

- O usuário principal do sistema é o **`admin`** (perfil `admin`), criado automaticamente como `admin/admin` quando não há nenhum usuário cadastrado.
- Só o perfil `admin` acessa a parte de administração. Toda rota ou página de administração deve ser protegida com o middleware `exigirAdmin` (`auth/security.js`).
- Nunca remover, renomear ou rebaixar o perfil do `admin`, nem permitir que o sistema fique sem nenhum usuário `admin`.
- Os outros usuários têm perfil `usuario` e não acessam a administração.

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

Estilo dos componentes (seguir os `styles.ts` do app, ex.: `src/screens/Login/styles.ts`):

- Botões e inputs com altura ~50px e `border-radius: 10px`; cards/painéis com cantos arredondados (10–12px) e borda `border`.
- Botão principal: fundo `primary`, texto `buttonText`, negrito.
- Títulos em negrito na cor `text`; textos secundários em `textMuted`.
- Fonte do sistema (`-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`).
- Ícones: o app usa `@expo/vector-icons` (Ionicons/MaterialCommunityIcons); na web, usar ícones equivalentes em SVG inline.

> Atenção: `public/login.html` e `public/monitor.html` ainda usam uma paleta antiga (acento turquesa `#4fd1c5`, fundo `#0f1115`). Ao editar essas páginas, migre-as para a paleta acima.
