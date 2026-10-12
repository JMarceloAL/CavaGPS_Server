# gps-server (Cavalleta Connect)

Servidor que recebe dados de rastreadores GT06 via TCP e os disponibiliza
para o app via uma API REST protegida por chave.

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
curl -H "x-api-key: SUA_CHAVE_AQUI" http://localhost:3000/api/tracker/867689065681597
curl -H "x-api-key: SUA_CHAVE_AQUI" http://localhost:3000/api/location/867689065681597
```

## Ver no navegador (sem precisar do app)

O servidor já vem com uma página pronta pra acompanhar os dados chegando
em tempo real, sem precisar instalar nada.

1. Rode o servidor (`npm start`).
2. Abra no navegador: `http://SEU_IP:3000/monitor.html`
   (se for na mesma máquina, `http://localhost:3000/monitor.html`)
3. Preencha:
   - **Endereço do servidor**: já vem preenchido automaticamente.
   - **API Key**: a mesma do seu `.env`.
   - **IMEI**: deixe em branco pra ver todos os rastreadores.
4. Clique em **Conectar**.

Você verá um painel com o status de cada rastreador (online/offline,
última posição, link direto pro Google Maps) e um log ao vivo de todos
os eventos chegando pelo WebSocket.

## Tempo real (WebSocket)

Em vez de o app ficar consultando `/api/location/:imei` repetidamente
(polling), ele pode abrir um WebSocket e receber as posições assim que
chegam do rastreador.

O WebSocket roda **na mesma porta HTTP** (não precisa abrir outra porta),
no caminho `/ws`:

```
ws://SEU_IP:3000/ws?apiKey=SUA_CHAVE&imei=867689065681597
```

- `apiKey` (obrigatório): a mesma `API_KEY` do `.env`.
- `imei` (opcional): se informado, você só recebe eventos desse
  rastreador. Se omitido, recebe eventos de **todos**.

### Mensagens que o servidor envia

Ao conectar:
```json
{ "tipo": "CONECTADO", "imei": "867689065681597" }
```

A cada posição nova:
```json
{
  "tipo": "LOCATION",
  "imei": "867689065681597",
  "latitude": -15.87398,
  "longitude": -48.06804,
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
{ "tipo": "STATUS", "imei": "867689065681597", "online": true, "status": 4, "serial": "4406" }
```

Quando o rastreador cai a conexão TCP:
```json
{ "tipo": "STATUS", "imei": "867689065681597", "online": false }
```

### Exemplo de cliente (JS / React Native)

```javascript
const ws = new WebSocket(
  "ws://SEU_IP:3000/ws?apiKey=SUA_CHAVE&imei=867689065681597"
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
| GET    | `/api/trackers`         | Lista todos os rastreadores já vistos        | Sim            |
| GET    | `/api/tracker/:imei`    | Dados completos (gps + heartbeat) de um IMEI | Sim            |
| GET    | `/api/location/:imei`   | Só a localização atual (formato enxuto)      | Sim            |
| GET    | `/api/tracker/:imei/positions?date=AAAA-MM-DD` | Todas as posições de um dia (inclusive as atrasadas) | Sim |

No app, envie sempre o header:

```
x-api-key: SUA_CHAVE_AQUI
```

## Administração do rastreador (`/admin.html`)

Página só para o perfil **admin** (rede interna, mesma sessão do monitor):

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
| `POSICOES_DIAS` | `0` | apaga posições (`data/positions/`) mais velhas que N dias; `0` = guarda tudo |
| `COMANDOS_AUTOMATICOS` | `1` | `0` desliga as consultas automáticas |
| `CONSULTA_STATUS_MINUTOS` | `30` | intervalo do `STATUS#` automático (`0` = nunca) |
| `CONSULTA_CONFIG_HORAS` | `6` | idade máxima da configuração lida do aparelho |
| `GT06_COMANDO_IDIOMA` | `0` | `1` acrescenta os 2 bytes de idioma no comando 0x80 (alguns modelos exigem) |
| `GT06_IGNORAR_CRC` | `0` | `1` aceita pacotes com CRC errado (só para diagnóstico) |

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
│   └── adminRoutes.js      <- API da página de administração
│
├── realtime/
│   └── wsServer.js          <- WebSocket (tempo real) em /ws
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
