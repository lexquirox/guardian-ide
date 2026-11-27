# Mascota: THE GUARDIAN (chihuahua)

Referencia: `mascota-guardian.png` (recorte circular con fondo transparente).
Archivos para la app: `apps/ui/public/brand/guardian-{64,128,256,512}.webp`.

## Dónde se usa
- Botón flotante del chat (abre el chat después de ladrar).
- Cabecera y saludo del chat.
- Parte superior de **Nueva** (sustituye al orbe).

## Comportamiento
- Al pulsarla **ladra**: sacude la cabeza, salta, salen ondas a los lados y un globo "¡Guau!".
- Al enviar un mensaje o una tarea ladra sin sonido; mientras la IA trabaja se balancea suavemente.
- Sonido: ladrido corto sintetizado (Web Audio), volumen bajo, solo tras un clic. Se apaga en Ajustes → Apariencia.
- Con `prefers-reduced-motion` no hay animación: solo el halo y el globo.
- Componente compartido: `apps/ui/src/app/shared/mascot.ts` (`<app-mascot [size] [glow] [busy]>`).

## Fondo con resplandor
El chat y Nueva usan un resplandor radial (estilo "¿Por dónde empezamos?") con los tokens
`color-glow` y `color-glow-soft`, definidos por tema en `design.yaml`. En alto contraste es transparente.
No uses colores sueltos para este efecto.

## Logo e íconos de la app
- Ícono de la app: la mascota sobre degradado radial índigo → navy (`color-primary` → `navy` de medianoche). Maestro: `app-icon-1024.png`; maskable (zona segura 62 %): `app-icon-maskable-1024.png`.
- Logotipo horizontal: mascota + "Guardian" (Inter ExtraBold) + "IDE · CONTROL DE IA" (Inter SemiBold, `color-primary`; en oscuro `color-accent`). Archivos: `logo-horizontal.png` y `logo-horizontal-dark.png`.
- Dónde se usan:
  - PWA: `apps/ui/public/icons/` (192, 512, maskable 192/512, apple-touch-icon 180, favicon 16/32) y `apps/ui/public/favicon.ico`; `manifest.webmanifest` con `theme_color`/`background_color` `#1E1B4B`.
  - Escritorio: `apps/desktop/build/icon.png` (1024, forma de macOS con margen).
  - Android/iOS: `apps/mobile/assets/` (icon-only, icon-foreground, icon-background, splash, splash-dark) → `npm run assets` en apps/mobile.
  - Barra lateral y cabecera móvil: ícono de 28 px; Bienvenida: logotipo horizontal.
- Para tus proyectos: pantalla **Producción → Íconos e instalación** genera el mismo set desde tu logo.
