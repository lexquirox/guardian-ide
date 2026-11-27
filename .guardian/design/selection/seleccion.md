# Pantalla de selección (bienvenida / onboarding)

Referencias: `seleccion-tarjetas-centrales.jpg` y `seleccion-uso-ilustrada.jpg`.

- Fondo `--color-surface-alt`; contenido centrado vertical y horizontalmente, ancho máximo ~960px.
- Título grande (`--font-2xl`/`--font-3xl`), centrado o alineado a la izquierda del bloque, con un **subrayado corto** de acento (`--color-primary`, 40x6px, radio completo).
- 2 o 3 **tarjetas grandes** en fila (en móvil: columna), radio `--radius-xl`, sin borde fuerte, sombra muy suave.
- Cada tarjeta: icono o ilustración arriba dentro de un círculo de color suave (`--color-primary-soft`, `--color-info-soft`), título en negrita y una descripción corta en color de acento oscuro o `--color-text-muted`.
- Tarjeta **seleccionada**: fondo `--color-primary`, texto e icono blancos, sombra de color `--color-shadow-primary`. Las demás quedan blancas.
- Debajo, una tarjeta ancha informativa con icono a la izquierda en círculo blanco y texto en dos líneas (título en negrita + detalle).
- Acciones abajo y centradas: botón fantasma "Atrás" (píldora gris clara) y botón **circular** primario con flecha →.
- Animación al pasar el cursor: la tarjeta sube 4px (`translateY(-4px)`) con `--dur-base` y `--ease-standard`; al presionar, escala 0.98 con `--dur-fast`.
