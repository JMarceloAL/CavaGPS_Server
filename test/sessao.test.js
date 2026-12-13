// test/sessao.test.js
//
// Sessão amarrada ao IP (SESSION_BIND_IP): endereços da própria máquina
// (::1, 127.0.0.1, ::ffff:127.0.0.1) contam como o mesmo IP — abrindo por
// "localhost" o navegador alterna entre IPv6 e IPv4 e a sessão caía
// sozinha para o login. Outro IP de verdade continua derrubando a sessão.

const test = require("node:test");
const assert = require("node:assert");

const sessionStore = require("../auth/sessionStore");

const AGENTE = "Mozilla/5.0 (teste)";

test("localhost: ::1 e 127.0.0.1 valem como o mesmo IP", () => {
    const { token } = sessionStore.criar({ usuario: "marcelo", perfil: "admin", ip: "::1", userAgent: AGENTE });

    assert.ok(sessionStore.validarToken(token, { ip: "127.0.0.1", userAgent: AGENTE }));
    assert.ok(sessionStore.validarToken(token, { ip: "::ffff:127.0.0.1", userAgent: AGENTE }));
    assert.ok(sessionStore.validarToken(token, { ip: "::1", userAgent: AGENTE }));
});

test("IP de outra máquina continua derrubando a sessão", () => {
    const { token } = sessionStore.criar({ usuario: "marcelo", perfil: "admin", ip: "192.168.1.20", userAgent: AGENTE });

    assert.ok(sessionStore.validarToken(token, { ip: "::ffff:192.168.1.20", userAgent: AGENTE }));
    assert.strictEqual(sessionStore.validarToken(token, { ip: "192.168.1.30", userAgent: AGENTE }), null);
    // a sessão foi removida: nem o IP certo entra mais
    assert.strictEqual(sessionStore.validarToken(token, { ip: "192.168.1.20", userAgent: AGENTE }), null);
});

test("loopback não serve de coringa para um IP da rede", () => {
    const { token } = sessionStore.criar({ usuario: "marcelo", perfil: "admin", ip: "192.168.1.20", userAgent: AGENTE });

    assert.strictEqual(sessionStore.validarToken(token, { ip: "127.0.0.1", userAgent: AGENTE }), null);
});
