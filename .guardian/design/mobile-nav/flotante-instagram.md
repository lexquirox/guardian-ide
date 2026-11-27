# Menú inferior flotante (tipo Instagram)

Sustituye a `bottom-centrado.md` (se conserva como historial).

- Barra en forma de píldora que **flota** sobre el contenido: separada de los bordes `--space-4` a los lados y `--space-3` + área segura abajo (`env(safe-area-inset-bottom)`).
- Ancho máximo 420px, centrada. Alto 60px. `--radius-full`.
- Fondo `--color-surface` translúcido con desenfoque (`backdrop-filter: blur`), borde 1px `--color-border` y sombra `--color-shadow-soft`.
- 5 elementos solo con icono de 24px (sin etiquetas visibles; la etiqueta va en `aria-label` y `title`). Áreas táctiles de 44x44px.
- Activo: icono en `--color-primary` sobre una pastilla `--color-primary-soft`, con un punto de 4px debajo. Inactivo: `--color-text-muted`.
- El central ("Nueva") va dentro de la barra (no sobresale): botón redondeado de 44px con fondo `--color-primary` y icono `--color-primary-contrast`.
- Al bajar con el scroll la barra se compacta (escala 0.94 y más transparente); al subir vuelve. Sin movimiento con `prefers-reduced-motion`.
- El contenido deja espacio inferior para que la barra no tape nada.
