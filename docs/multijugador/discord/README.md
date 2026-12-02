# Voz de la mesa en Discord

> **Retirada en diciembre de 2026 (#558).** La [voz propia de la mesa](../../superpowers/specs/2026-11-29-voz-propia-design.md) la reemplazó en la web y en las apps. El bot, sus rutas y la tabla `juego.voz_discord` se borraron, y el ingreso y la comunidad de Discord también se retiraron. Este documento y sus decisiones quedan como historia.

En duelo, parejas y tercetos, una persona sentada puede abrir Discord desde la sala de espera o durante el juego. Todas las personas de esa mesa llegan al mismo canal. La conversación es pública para quienes pueden entrar en la categoría Mesas del servidor de eltru.co. El control debe decirlo antes de abrir el enlace. Discord gestiona el micrófono, el silencio y la salida de voz. Volver al navegador conserva el asiento.

Discord convive con la [voz propia de la mesa](../../superpowers/specs/2026-11-29-voz-propia-design.md): en la web, «Hablar con la mesa» conecta a las personas sentadas mediante el servidor de voz de El Truco, sin salir del juego. La hoja Voz muestra la voz propia arriba y el enlace a Discord debajo, para quien lo prefiera o juegue desde la app del teléfono mientras la voz propia no llega ahí.

El botón **Abrir voz de la mesa** solicita un enlace cuando alguien lo usa. La API comprueba la sesión, el origen y el asiento, identifica la mesa por su ID persistente y obtiene su canal. El backend usa la credencial del bot para crear salas e invitaciones. El navegador presenta **Entrar a Discord** con una invitación de diez minutos y conserva la página del juego. La sala permanece disponible si cambia el dispositivo, se recarga la página o caduca el enlace. La expiración de una invitación requiere renovar el enlace al canal existente.

Una mesa vecina tiene un canal propio. El nombre visible distingue las mesas y su formato sin revelar nombres, cartas, señas ni el código de invitación al juego. Las señas conservan su audiencia actual y los botones del juego registran los cantos. El audio viaja entre el cliente de Discord y Discord. Un fallo de Discord deja todos los controles de cartas disponibles.

La categoría Mesas contiene también canales creados a mano. El bot solo limpia los canales que creó para esta función. La configuración de despliegue provee el servidor, la categoría y el token secreto. Al desactivar la integración, las mesas siguen disponibles. El piloto no agrega anuncios ni requiere vincular identidades.

- [Decisión sobre el proveedor y el acceso](adr/0001-discord-abierto.md)
- [Decisión sobre identidad y vida de la sala](adr/0002-ciclo-de-vida.md)
- [Configuración, recuperación y pruebas](implementacion.md)
- [Seguimiento de producto](https://github.com/flabat/truco-uruguayo/issues/102)
