# Prueba de las computadoras con personas

Hoja para las diez personas que prueban El Truco antes del lanzamiento ([issue #527](https://github.com/flabat/truco-uruguayo/issues/527)). Hasta ahora las computadoras solo jugaron contra otras computadoras. Queremos saber cómo juegan contra personas y si da gusto jugar con ellas.

## Qué jugar

Entrá a [eltru.co](https://eltru.co) con tu cuenta. En **Crear mesa**, elegí la modalidad, dejá el puntaje que viene y tocá **Jugar con computadoras**. Jugá **al menos cinco chicos completos en cada modalidad**:

| Modalidad | Cómo se arma | Modelo que tiene que aparecer |
| --- | --- | --- |
| 1 contra 1 | Vos contra una computadora. | Ibirapitá · D3.0 |
| 2 contra 2 | Vos con una computadora de compañera contra dos computadoras. Si podés, jugá también algún chico con otra persona de la prueba como compañera: creá la mesa con **Crear mesa**, mandale la invitación y completá los otros dos lugares con computadoras. | Ibirapitá · P3.0 |
| 3 contra 3 | Vos con dos computadoras de compañeras contra tres computadoras. Si no te aparece la modalidad, avisale al responsable para que te la habilite. | Ibirapitá · T3.0 |

- Para ver el modelo, durante la partida abrí **Más** y mirá **Modelo de la computadora**. Si dice otro nombre, anotalo y avisá.
- Terminá cada chico. Los que se abandonan, se ceden a una computadora o quedan por la mitad no entran en la cuenta.
- No cambies el puntaje del chico: el modelo de parejas solo juega entre 20 y 80 tantos.
- Jugá como jugás siempre. No hace falta ganar ni probar trampas.

## Qué anotar mientras jugás

Cuando una jugada de la computadora te llame la atención, anotá la hora, la modalidad y qué pasó, en una línea. Por ejemplo: «21:40, 2 contra 2, mi compañera cantó retruco con nada y perdimos 3». Si podés, sacá una captura de pantalla.

## Preguntas para después

Respondé cuando termines los quince chicos. Alcanza con dos o tres líneas por pregunta.

1. ¿Cuántos chicos jugaste en cada modalidad y cuántos ganaste?
2. ¿Alguna jugada de la computadora te pareció rara o equivocada? Contá las que anotaste.
3. ¿Encontraste algún patrón para ganarle? Por ejemplo, que siempre acepta el truco, que nunca canta envido, que se le puede mentir fácil.
4. ¿La computadora parecía hacer trampa o saber tus cartas? ¿En qué momento?
5. En parejas y tercetos, ¿la computadora fue buena compañera? ¿Te sirvieron sus señas e indicaciones?
6. ¿Alguna modalidad te pareció demasiado fácil o demasiado difícil?
7. ¿Fue entretenido? ¿Volverías a jugar contra la computadora?
8. ¿Algo de la mesa te trabó o te confundió, aparte de cómo juega la computadora?

Mandale las respuestas y las notas al responsable del proyecto por el medio que acuerden.

## Para el responsable

- Habilitá 3 contra 3 a las diez personas en el panel de gestión (**Funciones**, «Tercetos · 3 contra 3», «Jugadores seleccionados») y comprobá que los tres modelos activos sean D3.0, P3.0 y T3.0.
- Los resultados salen de `GET /api/gestion/modelos?desde=AAAA-MM-DD&hasta=AAAA-MM-DD` con tu sesión del panel. Devuelve, por modelo, pin y formato, los chicos terminados, los que ganaron y perdieron las personas y cuántas personas distintas jugaron. Usá la fecha de inicio de la prueba en `desde`.
- `soloPersonas` cuenta las mesas con todas las personas en un equipo y todas las computadoras en el otro. `conCompanera` cuenta las mesas en que las personas tienen al menos una computadora de compañera: ahí el modelo juega en los dos equipos. Las mesas con personas en los dos equipos no miden al modelo y solo suman en `descartadas`. Quedan afuera las mesas de solo computadoras, las exhibiciones, los abandonos, los asientos cedidos y los chicos sin terminar. La consulta está en [`api/contra-modelos.ts`](../../api/contra-modelos.ts).
- Con los resultados y las respuestas, dejá en el issue #527 la tabla por modelo y un resumen de los comentarios.
