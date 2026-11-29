import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const leer = (archivo: string) => readFileSync(join(import.meta.dirname, "../..", archivo), "utf8");

for (const archivo of ["compose.production.yaml", "compose.yaml"]) {
  test(`${archivo}: LiveKit no consulta servicios externos`, () => {
    const conf = leer(archivo);
    assert.match(conf, /node_ip:\s*"?\$\{VOZ_NODE_IP/);
    assert.match(conf, /use_external_ip:\s*false/);
    assert.match(conf, /stun_servers:\s*\n\s*-\s*"?\$\{VOZ_NODE_IP[^}]*\}:\$?\{?[A-Z_]*:?-?3478/);
    assert.doesNotMatch(conf, /^\s*redis:/m);
    assert.doesNotMatch(conf, /tls_port:\s*[1-9]/);
    assert.doesNotMatch(conf, /google|twilio|krisp/i);
    assert.match(conf, /webhook:[\s\S]*http:\/\/api:3001\/interno\/voz-propia/);
    // Solo la API crea salas: un token viejo no puede revivir una sala cerrada.
    assert.match(conf, /room:\s*\n\s*auto_create:\s*false/);
  });

  test(`${archivo}: la API recibe la voz propia apagada por defecto`, () => {
    const conf = leer(archivo);
    assert.match(conf, /VOZ_PROPIA_HABILITADA:\s*"\$\{VOZ_PROPIA_HABILITADA:-0\}"/);
    for (const variable of ["LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "LIVEKIT_URL_INTERNA", "LIVEKIT_URL_PUBLICA"]) {
      assert.match(conf, new RegExp(`${variable}:`));
    }
    assert.match(conf, /LIVEKIT_URL_INTERNA:\s*http:\/\/voz:7880/);
  });
}

test("producción usa los puertos fijos de la voz", () => {
  const conf = leer("compose.production.yaml");
  assert.match(conf, /udp_port:\s*7882/);
  assert.match(conf, /tcp_port:\s*7881/);
  assert.match(conf, /"7881:7881\/tcp"/);
  assert.match(conf, /"7882:7882\/udp"/);
  assert.match(conf, /"3478:3478\/udp"/);
  assert.match(conf, /LIVEKIT_URL_PUBLICA:\s*wss:\/\/\$\{SITE_HOST\}\/voz/);
});

test("la imagen de LiveKit tiene versión exacta", () => {
  for (const archivo of ["compose.production.yaml", "compose.yaml"]) {
    assert.match(leer(archivo), /image:\s*livekit\/livekit-server:v\d+\.\d+\.\d+\s*$/m);
  }
});

test("Caddy publica solo la señalización de la voz", () => {
  const caddy = leer("infra/produccion/Caddyfile");
  assert.match(caddy, /\/voz\/rtc/);
  assert.doesNotMatch(caddy, /\/voz\/twirp|\/voz\/\*/);
});
