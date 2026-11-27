# Composer de tareas para la IA (pantalla Nueva tarea)

Referencia: `composer-ia.jpg`.

- Contenido centrado (máx. ~720px), mucho aire arriba.
- Esfera/orbe de color con brillo suave sobre el saludo (gradiente de `--color-primary` a `--color-accent`, sombra `--color-shadow-primary`).
- Saludo en dos líneas: "Buenas tardes" + pregunta con la parte final resaltada en `--color-accent`.
- **Caja de composición**: tarjeta blanca, radio `--radius-lg`, borde `--color-border`, sombra suave; textarea SIN borde propio, icono ✦ a la izquierda del placeholder.
- Barra inferior dentro de la caja: botones secundarios con borde (Adjuntar, selector de tipo de negocio), a la derecha un interruptor con etiqueta y el botón de enviar cuadrado redondeado oscuro/primario con flecha ↑.
- Debajo: rótulo en mayúsculas pequeñas y espaciado ("EMPIEZA CON UN EJEMPLO") y una fila de tarjetas de ejemplo grises claras (`--color-surface-alt`), texto arriba e icono abajo a la izquierda.
- Hover de tarjetas de ejemplo: sube 2–4px con `--dur-base`.
