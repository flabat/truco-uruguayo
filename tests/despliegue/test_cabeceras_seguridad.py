"""Cabeceras de seguridad del Caddyfile de producción y de Nginx local (#521)."""

import re
import unittest
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]
CADDY = (RAIZ / "infra/produccion/Caddyfile").read_text()
NGINX = (RAIZ / "infra/web.conf").read_text()


def csp_caddy() -> str:
    return re.search(r'header Content-Security-Policy-Report-Only "([^"]+)"', CADDY).group(1)


def csp_nginx() -> str:
    bloque = re.search(r"map \$uri \$csp_informe_mesa \{(.*?)\}", NGINX, re.S).group(1)
    return re.search(r'default "([^"]+)";', bloque).group(1)


class CabecerasSeguridad(unittest.TestCase):
    def test_caddy_agrega_las_cabeceras_sin_pisar_las_de_keycloak(self):
        for cabecera in ("Strict-Transport-Security", "X-Content-Type-Options", "Referrer-Policy",
                         "X-Frame-Options", "Content-Security-Policy"):
            self.assertRegex(CADDY, rf"\n\t\t\?{cabecera} ", cabecera)
        self.assertIn("?Content-Security-Policy \"frame-ancestors 'none'\"", CADDY)

    def test_la_csp_en_modo_informe_cubre_el_sitio_y_jugar(self):
        for bloque in (r"handle /jugar/\* \{", r"handle \{"):
            cuerpo = re.search(bloque + r"(.*?)\n\t\}", CADDY, re.S).group(1)
            self.assertIn("import csp-informe", cuerpo, bloque)
        directivas = csp_caddy().split("; ")
        for directiva in ("default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "connect-src 'self'",
                          "worker-src 'self' blob:", "frame-ancestors 'none'"):
            self.assertIn(directiva, directivas)

    def test_nginx_manda_la_misma_csp_que_produccion(self):
        self.assertEqual(csp_nginx(), csp_caddy())
        for variable in ("sin_rastreo_mesa", "referencia_mesa", "marcos_mesa", "politica_marcos_mesa",
                         "csp_informe_mesa", "cache_mesa"):
            self.assertRegex(NGINX, rf"\n    add_header [\w-]+ \${variable}\b", variable)
        # Un add_header en una location anularía los del server.
        locations = re.findall(r"\n    location [^{]+\{(.*?)\n    \}", NGINX, re.S)
        self.assertFalse([l for l in locations if "add_header" in l])

    def test_las_verificaciones_leen_las_cabeceras(self):
        produccion = (RAIZ / "scripts/verificar-produccion.sh").read_text()
        self.assertRegex(produccion, r'"https://\$SITE_HOST" --hsts --api --identidad < scripts/verificar-cabeceras\.mjs')
        self.assertIn("scripts/verificar-cabeceras.mjs", (RAIZ / "scripts/verificar-stack.sh").read_text())


if __name__ == "__main__":
    unittest.main()
