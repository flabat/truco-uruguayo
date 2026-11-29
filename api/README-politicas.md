# Servir un actor en el entorno local

La API usa el actor V1 al crear una mesa. Un operador puede registrar un actor y activarlo para las mesas nuevas de un formato en su Compose local. Guardá el archivo del actor y su manifiesto de entrenamiento fuera de Git. Usá el formato que declara el archivo.

```sh
docker compose exec -T api node policyctl.ts register duel < /ruta/al/run/actor.json
docker compose exec -T api node policyctl.ts activate duel PIN
docker compose exec -T api node policyctl.ts rollback duel
```

El primer comando devuelve el PIN que necesita el segundo. Se calcula con SHA-256 sobre JSON UTF-8 compacto, con claves de objetos ordenadas y el orden de arrays preservado. Las mesas nuevas de parejas usan `pairs` o `pairs-private-senas`. El formato histórico `pairs-senas` conserva la versión pública para reproducir partidas guardadas. `rollback` vuelve a asignar V1 a las mesas que se creen después. Cada mesa conserva su formato y PIN hasta el final del chico. El registro valida la exportación para todos los asientos del formato. Registrar un actor y activarlo son operaciones independientes.

El servicio entrega al actor únicamente la observación del asiento y su máscara. El árbitro muestrea la distribución con azar local. La API aplica por defecto un plazo de 200 ms para resolver una decisión con modelo. Si el actor falta, es incompatible o vence el plazo, confirma una jugada legal de V1. La tabla privada `juego.inferencias` registra el pin solicitado, la política aplicada, el motivo y la latencia. La medición usa el reloj monotónico desde el pedido del servicio hasta su decisión; incluye carga y arranque del worker. Los pesos instalados, el reparto completo y los diagnósticos quedan en el servidor.

PostgreSQL conserva el trabajo pendiente y la jugada confirmada. Al recomenzar, la API reintenta una inferencia pendiente con la misma política. Antes de escribir, compara mesa, mano, versión, actor y política con la foto original bajo el mismo bloqueo que HTTP. La transacción confirma la acción, el diagnóstico y la siguiente tarea juntos. Una respuesta duplicada de una inferencia vencida pierde esa carrera y la notificación al cliente se emite después del commit. Una operación HTTP o WS repetida con el mismo identificador conserva la respuesta ya confirmada por esa operación.

Medí el formato en tu máquina con un actor y pares de chicos locales. El informe incluye los percentiles, la primera decisión, la tasa de fallback y la huella canónica del modelo.

```sh
node scripts/medir-inferencia.ts pairs-private-senas /ruta/al/run/actor.json 24 8010131
```

El campeonato puede usar `playMatchAsync` de `training/arena/index.ts` con un respondedor por asiento. Este recibe la observación y el número uniforme generado por el árbitro para ese asiento. Una llamada a `servicio.decide(pin, observacion, uniforme)` usa el mismo lector de pesos, la misma selección y el mismo plazo que la API. El entrenamiento y los contadores del árbitro quedan fuera del servicio.

## Nombre y fecha que ve el jugador

Cada modelo se muestra con el apodo de su generación y un código, por ejemplo **Ibirapitá · D3.0**. Debajo va un identificador de 8 caracteres, el principio del PIN. El PIN completo queda en `juego.publicaciones_modelo` y en la salida de `policyctl.ts register` (#487).

- **Generación:** el método de entrenamiento, común a todas las mesas. Sale del `kind` del artefacto por `juego.tipos_modelo`. Los artefactos de duelo anteriores no tienen `kind` y se reconocen por su `schema`.
- **Letra:** la clave de la mesa. D duelo, P parejas al pie, T tercetos al pie, PS parejas con señas privadas, PN parejas sin señas, PP parejas con señas públicas y TN tercetos sin pie.
- **Revisión:** cuenta, desde 0, los modelos de la misma generación publicados en la misma clave.

| Generación | Apodo | Tipos |
| --- | --- | --- |
| 0 | Clásico | Bots escritos a mano |
| 1 | Ceibo | `truco-residual-selfplay-v1` |
| 2 | Coronilla | `truco-residual-duel-card-odds-v1`, `truco-residual-duel-odds-interactions-v1` |
| 3 | Ibirapitá | `truco-regularized-v1` |

Para publicar un modelo registrado, ejecutá `policyctl.ts activate <formato> <PIN>`. Al activarlo por primera vez, PostgreSQL le asigna el nombre y guarda la fecha de ese día en Uruguay. La publicación se confirma en la misma transacción que la activación, también cuando se activan varios modelos directamente en SQL. Si el tipo del artefacto no tiene generación, la activación falla y pide registrarla:

```sh
node policyctl.ts generacion <apodo> <tipo>
```

Con un apodo nuevo se crea la generación siguiente. Con uno que ya existe, el tipo se suma a esa generación: una versión nueva del artefacto regularizado puede seguir siendo Ibirapitá. Un tipo no puede pertenecer a dos generaciones.

Cada mesa muestra la publicación de su PIN. Si cambiás el campeón, revertís la activación o volvés a activar uno anterior, la mesa conserva ese nombre y la fecha original. Las mesas que juegan un bot escrito a mano lo muestran como generación Clásico con la letra de la mesa: `incumbent-online-v1` es Clásico · D0.0 en duelo y `pie-parejas-v2` es Clásico · P0.1 (`paquetes/cliente/src/modelos.ts`).

Las primeras ediciones documentadas son **Ceibo · D1.0**, **Ceibo · PN1.0** y **Ceibo · PS1.0**, publicadas el 20 de noviembre de 2026 como Ceibo Duelo, Ceibo Parejas y Ceibo Parejas con señas. La migración `032-nombres-modelos.sql` renombró las publicaciones anteriores. Para las ediciones con fecha desconocida, el pie indica «Fecha sin registrar». Los bots integrados conservan sus fechas documentadas: Práctica v1 el 18 de noviembre de 2026, y Clásico · D0.0 y Clásico · TN0.0 el 19. [Activación de Ceibo](https://github.com/flabat/truco-uruguayo/issues/251#issuecomment-7043360261) · [Publicación de la práctica](https://github.com/flabat/truco-uruguayo/actions/runs/44367361710) · [Despliegue de los bots integrados](https://github.com/flabat/truco-uruguayo/issues/214#issuecomment-7027835056)

## Modelo de parejas con señas automáticas al pie

`pie-parejas-v2` ajusta las decisiones de envido y conserva la política de cartas e indicaciones del bot clásico. Los umbrales se eligieron con 96 repartos de entrenamiento intercambiando equipos, semilla 3512026. Se evalúan aparte, siempre entre computadoras en `pairs-private-senas` con `senas-pie-v1`.

```sh
node training/eval/entrenar-pie.ts entrenar 3512026 96 > entrenamiento.json
node training/eval/entrenar-pie.ts evaluar 811942671 1024 entrenamiento.json
```

El modelo quedó en 1.341 victorias de 2.048 chicos a 40 en la evaluación; el límite inferior del IC pareado del 95 % fue 63,95 %. Las mesas nuevas de parejas al pie con metas de 20 a 80 usan esa edición. Para volver a asignar `pie-clasico-v1` a las próximas mesas, configurá `MODELO_PIE_PAREJAS=0` y recreá la API. La política queda fijada al crear la mesa.
