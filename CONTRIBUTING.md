# Cómo contribuir a Guardian IDE

¡Gracias por querer mejorar Guardian! El proyecto es gratuito para todos los desarrolladores y crece con los aportes de la comunidad: nuevas tecnologías, plantillas, reglas, traducciones, correcciones y pruebas.

## Antes de empezar

- **Cambios pequeños** (errores, textos, documentación, pruebas): abre directamente un Pull Request.
- **Funcionalidades grandes o cambios de arquitectura** (nuevo stack, nuevo proveedor de IA, cambios en `libs/guardian-core`, IPC o seguridad): abre primero un **issue** con la propuesta y espera el visto bueno de un mantenedor. Así nadie pierde tiempo en algo que no encaja.
- Lee el [Código de conducta](CODE_OF_CONDUCT.md).

## Flujo de trabajo

1. Haz **Fork** del [repositorio oficial](https://github.com/lexquirox/guardian-ide).
2. Crea una rama desde `main`:
   - `feat/nombre-corto` para funcionalidades
   - `fix/nombre-corto` para correcciones
   - `docs/…`, `test/…`, `refactor/…` para lo demás
3. Prepara el entorno (Node ≥ 22.12):
   ```bash
   npm install
   npm run build:libs
   ```
4. Antes de abrir el PR, todo esto debe pasar:
   ```bash
   npm test           # core, db, server y relay
   npm run typecheck  # todos los paquetes
   npm run i18n:check # ningún texto nuevo sin traducción
   ```
5. Abre un **Pull Request** hacia `main` del repositorio oficial y completa la plantilla.
6. Un mantenedor revisa. Solo los mantenedores fusionan en `main`.

## Reglas del código

- **Todo en TypeScript**, siguiendo el estilo existente (`.editorconfig` y `.prettierrc` en `apps/ui`).
- **Textos de la interfaz en español** en el código; agrega su traducción en `apps/ui/public/i18n/en.json`.
- **Pruebas** para cada comportamiento nuevo o corregido (`node --test`, en la carpeta `test/` del paquete).
- **Seguridad primero.** Guardian existe para que nada llegue al código sin control. Un PR no puede:
  - saltarse la aprobación humana, los controles ni la auditoría;
  - escribir fuera del proyecto abierto ni seguir enlaces simbólicos hacia afuera;
  - ejecutar comandos sin el diálogo de permiso;
  - exponer secretos en logs, prompts, CSV o archivos de auditoría;
  - debilitar `contextIsolation`, `sandbox`, la CSP o la validación de IPC.
- Nada de secretos en el repositorio (`.env`, llaves, tokens).
- Commits claros y en español, describiendo el **qué** y el **porqué**.

## Licencia de tus aportes

Guardian se publica bajo la licencia [PolyForm Shield 1.0.0](LICENSE). Al enviar un Pull Request confirmas que:

- el código es tuyo o tienes derecho a aportarlo;
- tu aporte se distribuye bajo la misma licencia que el proyecto;
- autorizas a Alexander Quiroz, como titular y mantenedor principal, a incluirlo, modificarlo y distribuirlo como parte de Guardian, y a publicarlo también bajo otras licencias, incluidas versiones futuras del proyecto;
- no puedes vender tu aporte por separado como parte de Guardian ni de un producto que compita con él (lo prohíbe la licencia).

Conservas el crédito de tu trabajo: queda registrado en el historial de Git del repositorio oficial.

## Seguridad

**No publiques vulnerabilidades en un issue abierto.** Repórtalas en privado como indica [SECURITY.md](SECURITY.md). Se publicarán junto con la corrección.
