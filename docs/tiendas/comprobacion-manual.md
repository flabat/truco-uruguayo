# Comprobación manual en iPhone y Android

Ninguna prueba automática toca una carta en iOS o Android. Esta lista cubre a mano lo que las pruebas no ven: el ingreso en el navegador del sistema, los gestos, el audio, los enlaces de invitación, la red, el segundo plano y los lectores de pantalla (#528, con la pasada de #410).

Se corre en un iPhone y en un Android físicos **antes de cada build para las tiendas**. Lleva unos quince minutos por plataforma.

## Cómo se corre

1. Instalá el build que va a la tienda, no el cliente de desarrollo: `npm run app:instalar -- ios` y `npm run app:instalar -- android` (ver [Release en un dispositivo](../../app/README.md#release-en-un-dispositivo)), o el build de TestFlight o de la prueba cerrada.
2. Abrí la versión cruda de este archivo en GitHub y copiá desde **Corrida** hasta el final en un comentario del issue del build. Hacé una copia por plataforma.
3. Marcá cada paso que da el resultado esperado. Si un paso falla, dejalo sin marcar y anotá debajo qué pasó, con captura si ayuda. Una falla en «Ingreso», «Mesa», «Red» o «Eliminación de cuenta» frena el build.

**Qué hace falta:**

- El teléfono con el sonido encendido, el volumen a la mitad y sin modo No molestar.
- Una cuenta de cada proveedor (Google, Discord, Apple en el iPhone, correo y contraseña) que se pueda usar para probar.
- Una cuenta descartable para la eliminación: se borra de verdad a los 30 días.
- Una segunda persona o un segundo dispositivo para la invitación: el otro teléfono de la corrida o eltru.co en una computadora, con otra cuenta.

Los pasos marcados **iOS** o **Android** solo se hacen en esa plataforma o esperan otra cosa en cada una.

---

## Corrida

**Plataforma:** iOS / Android · **Dispositivo y sistema:** … · **Versión y build** (TestFlight, Play Console o el nombre del APK en `~/.cache/truco/release/`): … · **API** (`https://eltru.co/api/version`): … · **Fecha:** … · **Quién:** …

### Ingreso (3 min)

- [ ] Al abrir la app sin sesión aparece **Entrá a jugar** con el botón **Ingresar**. No hay **Entrar como…** (solo existe con la pila local).
- [ ] **Ingresar** abre la pantalla de ingreso de eltru.co dentro de la app. **iOS:** hoja de Safari con el aviso «"El Truco" quiere usar "eltru.co" para iniciar sesión». **Android:** pestaña personalizada de Chrome.
- [ ] **Continuar con Google:** al terminar vuelve sola a la app, al salón **Mesas en juego** con «Hola, <nombre>».
- [ ] **Continuar con Discord:** lo mismo. Antes, **Tu perfil › Cerrar sesión** vuelve a **Entrá a jugar**.
- [ ] **iOS:** **Continuar con Apple** con Face ID, Touch ID o la contraseña de Apple vuelve al salón. **Android:** si la pantalla muestra Apple, el ingreso pasa por la web de Apple y también vuelve al salón.
- [ ] **Ya tengo una cuenta con contraseña:** con correo y contraseña vuelve al salón.
- [ ] Cerrar el ingreso a mitad de camino (**Cancelar** en iOS, flecha atrás en Android) deja **Entrá a jugar** sin error ni pantalla en blanco.
- [ ] Cerrar la app del todo y volver a abrirla entra directo al salón: la sesión quedó guardada.

### Salón y crear mesa (2 min)

- [ ] El salón muestra **Crear mesa** arriba, **Mis mesas** y **Mirar en vivo**. Ningún texto queda bajo la isla dinámica, la muesca ni la barra de gestos.
- [ ] **Crear mesa** abre **Crear una mesa**. Tocar **1 contra 1** cambia «Tantos para ganar el chico» al valor de esa modalidad. Borrar el número marca el campo en rojo y apaga los botones.
- [ ] Con **2 contra 2**, **Crear mesa** lleva a **Esperando jugadores** con el enlace en «Invitación», los asientos y «Señas automáticas al pie».
- [ ] **Compartir invitación** abre la hoja de compartir del sistema. Se puede mandar el enlace por WhatsApp o copiarlo.

### Invitación por enlace (2 min)

- [ ] En el otro dispositivo, con la app instalada, tocar el enlace desde WhatsApp, Notas o el correo (no desde Safari ni Chrome: el sitio no entrega su propio enlace a la app) abre la app en **Te invitaron a una mesa**. **iOS:** sin pasar por Safari. **Android:** sin el diálogo «Abrir con»; si aparece, el dominio no quedó verificado (`adb shell pm get-app-links co.eltru.app`).
- [ ] **Ocupar mi asiento** lleva a la sala. En el primer teléfono el asiento muestra el nombre de quien entró, sin recargar.
- [ ] Sin sesión en el segundo dispositivo, el enlace muestra **Te invitaron a una mesa** con **Ingresar**, y al volver del ingreso sigue a la invitación, no al salón.
- [ ] El creador completa los lugares con **Computadora** y la mesa se reparte sola en los dos teléfonos.

### Una mano de cada formato (5 min)

En la mesa de parejas que acaba de empezar:

- [ ] Las tres cartas propias se ven abajo, enteras, por encima de la tira **Mano · Tantos · Voz · Más** y de la barra de gestos.
- [ ] Arrastrar una carta al paño la juega, con sonido de naipe y vibración liviana. Soltarla antes del paño la devuelve a la mano.
- [ ] Un toque corto sobre una carta también la juega. Fuera de turno, la carta vuelve a la mano y no se juega.
- [ ] El pie ve los gestos de su compañero y puede tocar las indicaciones («Dejar jugar» y las demás). Los rivales no ven gestos.
- [ ] **Cantos** abre la hoja con los cantos legales. Cantar **Truco** se oye con la voz del asiento y aparece en un globo. Cuando la computadora canta, la hoja sube sola con **Quiero** y **No quiero**.
- [ ] Al terminar la mano, el cartel muestra «Tantos de esta mano» y **Repartir otra mano**. La pestaña **Mano** muestra «Lo que pasó».

Desde el salón, **Crear mesa › Jugar con computadoras**:

- [ ] **1 contra 1:** una mano completa con envido o truco. El fin de mano y el tanteador de la barra coinciden.
- [ ] **3 contra 3** (si **Crear una mesa** lo ofrece): una mano completa. La pestaña de la izquierda se llama **Reparto** y muestra los lances.

### Sonido y silencio (1 min)

- [ ] Con el sonido encendido se oyen los naipes, el reparto, las voces de los cantos y la ficha al cobrar tantos.
- [ ] **iOS:** con el interruptor de silencio activado (o el modo Silencio del botón de acción) no suena nada, y los hápticos siguen. **Android:** el modo silencio o vibración del timbre no apaga el juego: el volumen que manda es el multimedia. Con el multimedia en cero no suena nada.
- [ ] Con música de otra app sonando, la música sigue y las voces se mezclan encima. Al salir de la mesa la música no queda cortada.
- [ ] **Más › Sonido** apagado corta lo que sonaba y calla todo. **Más › Hápticos** apagado deja de vibrar. Las dos elecciones siguen igual al cerrar y abrir la app.

### Red (1 min)

- [ ] En plena mano, activá el modo avión: la barra muestra **Reconectando…**, las cartas vuelven a la mano y **Cantos** no responde.
- [ ] Al desactivarlo, **Reconectando…** desaparece en pocos segundos y la mano sigue donde estaba, sin cartas repetidas ni perdidas.
- [ ] En la sala de espera, el modo avión muestra **Reconectando con tu mesa…** y vuelve sola al reconectar.
- [ ] Con el modo avión, cerrar la app del todo y abrirla muestra **Sin conexión**. Al volver la red, **Reintentar** entra al salón.

### Segundo plano (1 min)

- [ ] En plena mano, ir a la pantalla de inicio unos 20 segundos y volver: la mesa está en la misma mano, al día con lo que jugaron los demás, sin sonidos acumulados.
- [ ] En la mesa con otra persona, dejar la app en segundo plano más de un minuto: el otro dispositivo muestra «Esperando a <nombre>…» con la cuenta regresiva. Al volver antes de que termine, el aviso desaparece allá.
- [ ] Bloquear la pantalla durante el turno de una computadora y desbloquear: la mesa sigue y se puede jugar.
- [ ] **Android:** el botón o gesto Atrás dentro de la mesa no abandona la partida. Al volver a la app, **Volver a mi mesa** o **Continuar** en **Mis mesas** lleva a la misma mano.

### Abandono (1 min)

- [ ] En la mesa de 1 contra 1: **Más › Abandonar la partida** muestra «Vas a perder esta partida y quedará como Abandonada en tu historial…». **Cancelar** vuelve a la mesa sin cambios.
- [ ] **Abandonar** cierra la partida y vuelve al salón. La mesa ya no está en **Mis mesas**.
- [ ] Desde el salón, **Mis mesas › Abandonar mesa** sobre la mesa de parejas muestra el aviso de que una computadora juega en tu lugar. **Abandonar** la saca de la lista, y en el otro dispositivo aparece una computadora en ese asiento.

### Eliminación de cuenta (1 min, con la cuenta descartable)

- [ ] **Tu perfil** muestra el nombre y el ID de jugador. **Eliminar mi cuenta** pide confirmar con el texto de los 30 días. **Cancelar** no hace nada.
- [ ] Confirmar vuelve a **Entrá a jugar** con «Pediste eliminar tu cuenta. Se borra el <fecha>…», con la fecha de dentro de 30 días.
- [ ] Opcional, si la cuenta no tiene que borrarse: ingresar de nuevo con ella muestra «Cancelamos la eliminación de tu cuenta.» en el salón.

### Lector de pantalla (3 min)

Encendé **VoiceOver** en el iPhone (Ajustes › Accesibilidad, o triple clic en el botón lateral) o **TalkBack** en Android (Ajustes › Accesibilidad, o los dos botones de volumen). Se mueve con deslizar a la derecha o a la izquierda y se activa con doble toque. Abrí una mesa de 1 contra 1 con computadoras.

- [ ] En el salón se leen **Crear mesa**, **Tu perfil**, **Mis mesas** y **Mirar en vivo**, en ese orden más o menos, y el doble toque los abre.
- [ ] En **Crear una mesa**, las modalidades se anuncian como opciones con su estado elegido y el campo del chico dice «Tantos para ganar el chico».
- [ ] En la mesa, cada carta propia se anuncia como «Jugar <carta>», botón. **El doble toque juega la carta** (#410: si no la juega, anotalo; no frena esta corrida pero sí el cierre de #410).
- [ ] El tanteador se lee como «Tanteador», el botón **Más** y las pestañas **Mano**, **Tantos**, **Voz** y **Más** se anuncian con su nombre y su estado.
- [ ] **Cantos** se alcanza y su hoja lee cada canto. Cuando la computadora canta, el lector anuncia la hoja de respuesta y el doble toque en **Quiero** responde.
- [ ] Con el modo avión, el lector anuncia **Reconectando…** sin que haya que buscarlo.
- [ ] Una mano completa se juega solo con el lector.

### Cierre

- [ ] Ningún paso dejó la app cerrada, congelada o en una pantalla en blanco.
- [ ] Notas y fallas: …
