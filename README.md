# gps-server (Cavalleta Connect)

Servidor que recebe dados de rastreadores GT06 (J16) via TCP e os
disponibiliza para o app via uma API REST protegida por chave, um
WebSocket de tempo real e um painel web.

> **Funciona junto com o aplicativo Android CAVA Tracker J16:**
> **https://github.com/JMarceloAL/CAVA-Tracker-j16**
> (instalação do app, recursos e como conectar o app a este servidor).

```
Rastreador GT06
      │  TCP
      ▼
tcp/tcpServer.js
      │
      ▼
   parser.js
      │
      ▼
data/trackerStore.js  (memória)
      │
      ▼
 api/apiServer.js (Express) ── x-api-key ──▶ App Cavalleta Connect
```

## 1. Instalar

```bash
cd gps-server
npm install
```

## 2. Configurar

```bash
cp .env.example .env
```

Edite o `.env` e defina uma `API_KEY` forte. Você pode gerar uma com:

```bash
openssl rand -hex 32
```

## 3. Rodar

```bash
npm start
```

Você verá:

```
Servidor TCP ouvindo na porta 5000
API HTTP na porta 3000
```

Aponte o rastreador (configuração de servidor/porta no próprio
dispositivo, geralmente feita por SMS ou pelo app do fabricante) para o
IP da máquina onde este servidor está rodando, porta `5000`.

## 4. Testar a API

Sem a chave (deve dar 401, exceto na rota raiz):

```bash
curl http://localhost:3000/api/trackers
```

Com a chave:

```bash
curl -H "x-api-key: SUA_CHAVE_AQUI" http://localhost:3000/api/trackers
curl -H "x-api-key: SUA_CHAVE_AQUI" http://localhost:3000/api/tracker/123456789012345
curl -H "x-api-key: SUA_CHAVE_AQUI" http://localhost:3000/api/location/123456789012345
```

## Painel web (versão do app no navegador)

`http://SEU_IP:3000/` abre o **painel web** (`public/app.html`): a mesma
experiência do aplicativo CAVA-Tracker-j16, no navegador, para quem está
na rede interna. Entra com o login do servidor. Fase 1:

- **Início**: os rastreadores do usuário em cards (online/offline,
  ignição, bateria, sinal e a configuração lida do J16).
- **Adicionar rastreador**: digitando nome + IMEI, ou **pelo celular**:
  o painel mostra um QR code; o celular, na mesma rede, abre
  `/adicionar?t=...`, digita nome e IMEI e o rastreador aparece no
  painel na hora. O QR vale 10 minutos e para um cadastro, e não pede
  login no celular (o token do QR é a autorização). Se o painel foi
  aberto por `localhost`, o QR usa o IP da rede local da máquina.
- **Mapa**: todos os rastreadores, ficha de informações, **Tempo Real**
  (segue e desenha o trajeto), **Vigilante** (aviso na página, com som,
  e notificação do navegador quando o painel está em HTTPS ou
  localhost; só com o painel aberto), recentralizar e Google Maps.
- **Comandos**: comandos ao rastreador pela internet (sem SMS), com o
  catálogo do servidor. Consultas são livres; a seção **Parâmetros**
  (configuração e controle, inclusive o bloqueio) fica trancada e abre
  com a senha do servidor, por alguns minutos (`COMANDO_SESSAO_MINUTOS`,
  padrão 15). Tranca de novo ao sair da tela. O status de cada comando
  (na fila, enviado, respondido) chega pelo WebSocket.
- **Histórico**: escolhe o dia (setas, Hoje ou calendário com os dias que
  têm dados; o servidor guarda 365 dias). Mostra a distância percorrida, a
  velocidade máxima, a primeira e a última posição do dia, e as rotas,
  paradas e alertas em tabelas, sem limite de quantidade. O mapa do dia
  fica na própria tela: clicar numa rota desenha todos os pontos dela;
  numa parada ou alerta, leva o mapa até lá.
- Temas do app (Padrão, Escuro, Pastel, Cyberpunk, Desert).

Também estão no painel: **Alertas e cercas**, **Relatórios** e
**Configurações**. As funções SMS ficam só no app.

Cada usuário tem a **própria lista** (`data/user-trackers.json`, fora do
Git). Um usuário de perfil `usuario` só enxerga, em `/api` e no
WebSocket, os IMEIs da lista dele; o admin e o aplicativo (`x-api-key`)
continuam vendo todos.

**Mapa:** com `MAPTILER_KEY=<chave>` no `.env` (a mesma chave do app,
`EXPO_PUBLIC_MAPTILER_KEY`) o painel usa o estilo do MapTiler, igual ao
app. Sem a chave, usa OpenStreetMap. A chave aparece no navegador
(normal para o MapTiler): restrinja-a por domínio no painel do MapTiler.

**Código do painel:** React + TypeScript, em `web/` (com `package.json`
próprio; o servidor não ganha dependências). Os arquivos de `public/`
(`app.html`, `adicionar.html`, `painel-guarda.js`, `assets/`) são gerados
por ele e não devem ser editados à mão:

```bash
cd web
npm install
npm run dev     # http://localhost:5173/app.html, API de um servidor local na porta 3999
npm run build   # confere os tipos e grava o painel em ../public
```

Depois do build basta copiar `public/` para o servidor: não precisa
reiniciar.

## Conectar o aplicativo (QR code)

Na tela **Servidor › Conectar app** (só admin), o painel gera um QR code
que configura o aplicativo sozinho:

1. Digite a **URL da API**: o endereço que o **celular** usa para chegar
   ao servidor (IP da rede, como `http://192.168.1.17:3000`, ou DNS, como
   `https://meu.dominio.com`). Ela fica salva em `data/conectar-app.json`.
2. Marque os rastreadores da sua lista que devem ir para o app.
3. Clique em **Gerar QR code** (pede a senha do admin).
4. No app (1.0.11 ou mais nova): **Configurações › API do servidor ›
   Ler QR do servidor**.

O QR leva `{"app":"cavalleta","v":1,"url","token"}`. A chave da API
**não** vai no QR: o app troca o token (10 minutos, uso único) em
`POST /api/app/pareamento` e recebe `{ url, apiKey, rastreadores }`. Essa
rota fica em `/api` (acessível pela internet) e não pede `x-api-key`.
Se a URL ou a chave mudarem, gere um QR novo e leia de novo no app.

## Primeiro acesso

Rode o servidor (`npm start`) e abra `http://SEU_IP:3000/` (na mesma
máquina, `http://localhost:3000/`). Não existe usuário de fábrica: sem
nenhum usuário cadastrado, a tela de login pede para criar o
administrador (nome e senha à sua escolha, mínimo de 8 caracteres).
Instalações antigas que ainda têm `admin/admin` precisam trocar a senha
no próximo login. A troca de senha fica no link "Trocar senha" da tela
de login.

## Tempo real (WebSocket)

Em vez de o app ficar consultando `/api/location/:imei` repetidamente
(polling), ele pode abrir um WebSocket e receber as posições assim que
chegam do rastreador.

O WebSocket roda **na mesma porta HTTP** (não precisa abrir outra porta),
no caminho `/ws`:

```
ws://SEU_IP:3000/ws?apiKey=SUA_CHAVE&imei=123456789012345
```

- `apiKey` (obrigatório): a mesma `API_KEY` do `.env`.
- `imei` (opcional): se informado, você só recebe eventos desse
  rastreador. Se omitido, recebe eventos de **todos**.

### Mensagens que o servidor envia

Ao conectar:
```json
{ "tipo": "CONECTADO", "imei": "123456789012345" }
```

A cada posição nova:
```json
{
  "tipo": "LOCATION",
  "imei": "123456789012345",
  "latitude": -15.79390,
  "longitude": -47.88280,
  "velocidade": 0,
  "satelites": 8,
  "curso": 24,
  "gpsValido": true,
  "data": "2026-07-30 18:10:02",
  "dataUTC": "2026-07-30 21:10:02"
}
```

A cada heartbeat:
```json
{ "tipo": "STATUS", "imei": "123456789012345", "online": true, "status": 4, "serial": "4406" }
```

A cada mudança de status de um comando (`PENDENTE`, `ENVIADO`,
`RESPONDIDO`, `SEM_RESPOSTA`, `EXPIRADO`, `CANCELADO`):
```json
{
  "tipo": "COMMAND",
  "imei": "123456789012345",
  "comando": {
    "id": "cmd-1761420000000-123", "comando": "TIMER", "texto": "TIMER#",
    "status": "RESPONDIDO", "resposta": "Timer:5,5;",
    "origem": "app", "solicitante": "app",
    "criadoEm": "...", "enviadoEm": "...", "respondidoEm": "..."
  }
}
```

Quando o rastreador cai a conexão TCP:
```json
{ "tipo": "STATUS", "imei": "123456789012345", "online": false }
```

### Exemplo de cliente (JS / React Native)

```javascript
const ws = new WebSocket(
  "ws://SEU_IP:3000/ws?apiKey=SUA_CHAVE&imei=123456789012345"
);

ws.onopen = () => console.log("Conectado ao tempo real");

ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);

  if (msg.tipo === "LOCATION") {
    // atualizar o marcador no mapa
    console.log("Nova posição:", msg.latitude, msg.longitude);
  }

  if (msg.tipo === "STATUS") {
    console.log("Status do rastreador:", msg.online ? "online" : "offline");
  }
};

ws.onclose = () => console.log("Desconectado do tempo real");
ws.onerror = (err) => console.error("Erro no WebSocket:", err);
```

> Dica: mantenha também um `setInterval` que chama `/api/location/:imei`
> a cada X segundos como fallback, caso a conexão WebSocket caia — isso
> evita o app ficar "travado" na última posição se o socket cair
> silenciosamente.

## Rotas

| Método | Rota                    | Descrição                                  | Exige API key |
|--------|-------------------------|---------------------------------------------|----------------|
| GET    | `/`                     | Healthcheck                                  | Não            |
| POST   | `/api/app/pareamento`   | `{ token }` do QR "Conectar app" → `{ url, apiKey, rastreadores }` (uso único) | Não (o token autoriza) |
| GET    | `/api/trackers`         | Lista todos os rastreadores já vistos        | Sim            |
| GET    | `/api/tracker/:imei`    | Dados completos (gps + heartbeat) de um IMEI | Sim            |
| GET    | `/api/location/:imei`   | Só a localização atual (formato enxuto)      | Sim            |
| GET    | `/api/tracker/:imei/positions?date=AAAA-MM-DD` | Todas as posições de um dia (inclusive as atrasadas) | Sim |
| GET    | `/api/tracker/:imei/history/day/AAAA-MM-DD` | Rotas, paradas e alertas do dia, **sem limite** (tela Histórico) | Sim |
| GET    | `/api/tracker/:imei/history/days?month=AAAA-MM` | Dias do mês com dados (rotas, alertas, posições), para o calendário | Sim |
| GET    | `/api/tracker/:imei/history/routes/:routeId` | Uma rota com **todos** os pontos (das posições gravadas) | Sim |
| GET    | `/api/tracker/:imei/report?from=AAAA-MM-DD&to=AAAA-MM-DD` | Relatório do período (até 366 dias): totais e km por dia, mais `averages`, `highlights`, `dayParts`, `weekdays`, `events`, `stops` e `previous` (`data/reportBuilder.js`) | Sim |

O histórico por dia guarda `RETENCAO_DIAS` (padrão 366 dias) e é limpo
uma vez por dia: alertas em `data/events/<imei>/<dia>.jsonl`, paradas em
`data/stops/<imei>/<dia>.jsonl`, posições em `data/positions/` e o resumo
das rotas em `data/history/`. A validade conta para trás a partir de hoje
(não zera na virada do ano). As rotas antigas (`/routes`,
`/stopped-locations`, `/events`) continuam iguais, com as listas curtas de
mais recentes.

No app, envie sempre o header:

```
x-api-key: SUA_CHAVE_AQUI
```

### Comandos pelo aplicativo (`api/commandRoutes.js`)

Mesmo catálogo fechado e mesma fila do painel admin, pela internet:

| Método | Rota | Descrição |
|--------|------|-----------|
| GET    | `/api/comandos` | Catálogo: `grupo` (`consulta`, `configuracao`, `controle`), parâmetros e faixas |
| POST   | `/api/comandos/sessao` | `{ usuario, senha }` do servidor → `{ token, usuario, expiraEm }` (15 min) |
| DELETE | `/api/comandos/sessao` | Encerra o token (header `x-comando-token`) |
| GET    | `/api/tracker/:imei/comandos?limite=20&automaticos=0` | Histórico e fila, mais recente primeiro |
| GET    | `/api/tracker/:imei/comandos/:id` | Um comando |
| POST   | `/api/tracker/:imei/comandos` | `{ comando, parametros }` → comando na fila (201) |
| DELETE | `/api/tracker/:imei/comandos/:id` | Cancela um comando que ainda não foi enviado |

- **Consulta**: basta a `x-api-key`.
- **Configuração e controle** (TIMER, HBT, alarmes, RESET, bloqueio e
  desbloqueio): exigem também o header `x-comando-token`, tirado com o
  usuário e a senha do servidor (qualquer usuário cadastrado). Sem ele, a
  resposta é `401` com `exigeLogin: true`. O token **não** vai no
  `Authorization: Bearer` (esse header é a sessão do monitor).
- O login de comandos tem o mesmo limite de tentativas do monitor, e uma
  conta ainda com a senha padrão recebe `403` com `trocarSenha: true`.
- O token vale `COMANDO_SESSAO_MINUTOS` (padrão 15), não é amarrado ao IP
  e cai quando a senha é trocada ou o servidor reinicia.

## Tela Servidor (monitor + administração, dentro do painel)

Tela do painel só para o perfil **admin**, no menu em
**Administração › Servidor** (`/app.html#/servidor`). Junta o antigo
monitor e a administração do rastreador, em abas. Os endereços antigos
(`/admin.html`, `/monitor.html`) abrem esta tela. Os dados vêm de
`/admin/api`, que só responde ao perfil admin.

- **Rastreadores**: todos os IMEIs que já se conectaram, ao vivo
  (situação, última comunicação, posição com link pro Google Maps,
  velocidade, ignição, comandos na fila). Clicar abre o aparelho.
- **Eventos**: as mensagens do WebSocket chegando (com filtro "só o
  rastreador selecionado").
- **Terminal**: o console do servidor, somente visualização.

Na aba **Aparelho e comandos**:

- **Aparelho**: bateria em volts/% (resposta do `STATUS#`), sinal GSM,
  tensão externa, torre de celular, chip.
- **Configuração do aparelho**: TIMER, HBT, alarmes (vibração, corte de
  energia, deslocamento...), relé, modo de economia — lidos das respostas
  dos comandos, com avisos quando algo atrapalha o servidor.
- **Enviar comando**: os comandos de texto do manual do J16, enviados pela
  conexão TCP (pacote 0x80), sem gastar SMS. Só os comandos da lista em
  `tcp/commands.js`, com faixas de valores fixas. Ficam de fora, de
  propósito: `SERVER,...`, `APN,...`, `FORMAT`, `GMT,...`, números SOS/CENTER
  e escuta. O bloqueio (`RELAY,1#`) é recusado com o veículo andando.
- **Pacotes recebidos** e **códigos de alarme**: quantos de cada protocolo
  chegaram (inclusive os ainda não mapeados) e o último hex de cada um.
- **Log bruto**: todos os pacotes de um dia, em hex (RX/TX).

Ao conectar, o servidor lê sozinho a configuração do aparelho (`PARAM#`,
`TIMER#`, `HBT#`, `SENALM#`) se a última leitura tiver mais de 6 h, e pede
`STATUS#` a cada 30 min. Se o aparelho não responder 3 vezes seguidas, as
consultas automáticas param por 24 h.

### Variáveis de ambiente novas (todas opcionais)

| Variável | Padrão | Para quê |
|---|---|---|
| `RAW_LOG` | `1` | `0` desliga o log bruto (`data/raw/`) |
| `RAW_LOG_DIAS` | `30` | dias de log bruto guardados |
| `RETENCAO_DIAS` | `366` | dias guardados do histórico (alertas, paradas, posições e resumo das rotas) |
| `POSICOES_DIAS` | = `RETENCAO_DIAS` | se definido, vale só para as posições (`data/positions/`); `0` = guarda tudo |
| `COMANDOS_AUTOMATICOS` | `1` | `0` desliga as consultas automáticas |
| `CONSULTA_STATUS_MINUTOS` | `30` | intervalo do `STATUS#` automático (`0` = nunca) |
| `CONSULTA_CONFIG_HORAS` | `6` | idade máxima da configuração lida do aparelho |
| `GT06_COMANDO_IDIOMA` | `0` | `1` acrescenta os 2 bytes de idioma no comando 0x80 (alguns modelos exigem) |
| `GT06_IGNORAR_CRC` | `0` | `1` aceita pacotes com CRC errado (só para diagnóstico) |
| `COMANDO_SESSAO_MINUTOS` | `15` | validade do token de comandos do app (1 a 120) |

## Testes

```bash
npm test
```

Testes do protocolo (CRC, separação de pacotes, parser) e dos comandos
(validação e leitura das respostas do manual), com `node:test`, sem
dependências. Para acrescentar pacotes reais do J16, copie o hex de
`data/raw/<imei>/<dia>.log`.

## Estrutura

```
gps-server/
├── server.js              <- inicia tudo
├── parser.js               <- interpreta os pacotes do protocolo GT06
├── package.json
│
├── data/
│   ├── trackerStore.js     <- memória dos rastreadores
│   ├── userTrackerStore.js <- lista de rastreadores de cada usuário (painel web)
│   ├── persistence.js      <- grava data/store.json
│   ├── historyStore.js     <- resumo de todas as rotas (relatórios)
│   ├── positionStore.js    <- todas as posições, um arquivo por dia
│   ├── rawLog.js           <- log bruto dos pacotes (hex)
│   └── appendBuffer.js     <- gravação em lote dos dois acima
│
├── tcp/
│   ├── tcpServer.js        <- conexões TCP com os rastreadores
│   ├── frameDecoder.js     <- separa o fluxo TCP em pacotes + CRC
│   ├── handlers/           <- tratamento por tipo de pacote
│   ├── commands.js         <- catálogo de comandos + leitura das respostas
│   ├── commandService.js   <- fila de comandos (0x80) por rastreador
│   └── log.js              <- log no console + terminal do monitor
│
├── alerts/
│   └── alertEngine.js      <- eventos (velocidade, cercas, offline...)
│
├── api/
│   ├── apiServer.js        <- cria o app Express
│   ├── middleware.js       <- valida x-api-key
│   ├── routes.js           <- rotas REST do app
│   ├── escopoUsuario.js    <- perfil "usuario" só vê os IMEIs da própria lista
│   ├── webRoutes.js        <- /web/api (painel web) e /web/qr (celular do QR)
│   ├── pareamentoRoutes.js <- /api/app/pareamento (app lê o QR "Conectar app")
│   └── adminRoutes.js      <- API da página de administração
│
├── realtime/
│   └── wsServer.js          <- WebSocket (tempo real) em /ws
│
├── web/                     <- código-fonte do painel web (React + TypeScript, Vite)
│
├── public/
│   ├── app.html             <- painel web (gerado por `npm run build` em web/)
│   ├── adicionar.html       <- página do celular que leu o QR (gerada)
│   ├── assets/              <- JS/CSS do painel, com MapLibre (gerados)
│   └── login.html
│
└── utils/
    ├── crc.js               <- CRC-16/X-25 usado no protocolo GT06
    └── response.js           <- monta o ACK enviado de volta ao rastreador
```

## Observações importantes

- **Hemisfério fixo**: o parser assume que o rastreador está sempre no
  hemisfério Sul/Oeste (Brasil) e força o sinal negativo em latitude e
  longitude. Se algum dia usar o rastreador fora do Brasil, essa lógica
  precisa ser revista usando os bits reais de hemisfério do pacote.
- **Histórico**: o estado de cada rastreador fica em `data/store.json`
  (10 últimas rotas com pontos), o resumo de todas as rotas em
  `data/history/` e todas as posições em `data/positions/<imei>/<dia>.jsonl`.
- **Pacotes atrasados** (buffer do rastreador ao voltar o sinal): não vão
  para o tempo real nem mudam a posição atual, mas são gravados no
  histórico de posições e, se caírem na rota em andamento, entram nela.
- **ACK**: login, heartbeat e alarme recebem confirmação (ACK) do
  servidor, e o pedido de hora (0x8A) recebe a hora UTC. Pacotes de GPS
  não precisam de ACK.
