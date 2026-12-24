<div align="center">

<img src="docs/img/guardian.webp" width="96" height="96" alt="Guardian, la mascota de Guardian IDE" />

# Guardian IDE

**La IA propone. Tú decides.**

IDE gratuito que pone reglas, revisión y aprobación humana entre la IA y tu código.

[![Descargar](https://img.shields.io/badge/Descargar-gratis-4F46E5?style=for-the-badge)](https://guardian.info-mat.com)
[![Licencia](https://img.shields.io/badge/licencia-PolyForm%20Shield-6D28D9?style=for-the-badge)](LICENSE)
[![Estrellas](https://img.shields.io/github/stars/lexquirox/guardian-ide?style=for-the-badge&color=111827)](https://github.com/lexquirox/guardian-ide/stargazers)

[![Verificar](https://github.com/lexquirox/guardian-ide/actions/workflows/ci.yml/badge.svg)](https://github.com/lexquirox/guardian-ide/actions/workflows/ci.yml)
![Plataformas](https://img.shields.io/badge/macOS%20·%20Windows%20·%20Linux%20·%20Android-gray)
![Estado](https://img.shields.io/badge/estado-beta-orange)

[Descargar](https://guardian.info-mat.com) · [Video (70 s)](https://guardian.info-mat.com/video/guardian-demo.mp4) · [Novedades](#novedades) · [Cómo funciona](#cómo-funciona) · [Qué revisa](#qué-revisa-guardian) · [Agentes](#agentes-por-rol-el-equipo-del-proyecto) · [Empezar](#empezar) · [Contribuir](#contribuir)

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/img/app-inicio-dark.webp" /><img src="docs/img/app-inicio.webp" alt="Guardian IDE: pantalla de inicio con el progreso de un proyecto" /></picture>

</div>

## Por qué existe

Skills, agentes que se validan entre sí, una suscripción a la IA más potente… y aun así siempre aparece un bache antes de entregar. **La IA dice que todo está bien, hasta que otro agente demuestra que no.**

La IA es la misma para millones de personas: no conoce tu proceso, tu arquitectura ni tu negocio, y no aplica tu criterio. Guardian reúne años de desarrollo, incidencias reales y buenas prácticas en un IDE donde **nada de lo que propone la IA llega al código sin pasar por tus reglas y por tu aprobación**.

> Porque no desarrollamos sitios web: desarrollamos negocios.

## Novedades

> 🎥 [Mira el recorrido en video (70 s)](https://guardian.info-mat.com/video/guardian-demo.mp4)

La IA por sí sola, por más especializada, todavía no entrega software de calidad: una app puede verse bien y fallar en producción por endpoints lentos, rutas sin proteger o malas prácticas. Las últimas versiones llevan la verificación de Guardian a un nivel quirúrgico en cada sección:

- **IA de la terminal como parte del equipo (0.2.50).** Cuando llamas a `claude` (u otra IA) en la terminal de Guardian, la sesión aparece en el chat como un participante más: ves los archivos que va cambiando, su pantalla en vivo y puedes escribirle desde el chat o desde el teléfono; cada mensaje queda en la conversación y en la auditoría. El estado de la sesión vive en la barra de la terminal (clic para ver los archivos), sin taparte la pantalla. Además: las terminales ya no se pierden al cambiar de sección ni al reabrir el mismo proyecto, se quitaron los atajos a VS Code/WebStorm y el minimapa del editor, y la publicación comprueba la llave SSH antes de compilar.
- **Equipo (0.2.48): varios desarrolladores, cada uno con su Guardian y su IA.** Invitas a otro desarrollador del mismo repositorio con un código de un solo uso, comparten un tablero de tareas con asignado y reserva, y **gana quien publica primero** (lo decide el orden del relay, no el reloj de cada máquina). La IA del otro revisa lo publicado como **segunda capa**, y a la rama principal solo llega lo que otro miembro validó. El código viaja solo por Git; por el relay pasan avisos firmados.
- **Base de datos como DataGrip (0.2.46–0.2.47).** MariaDB/MySQL y PostgreSQL con conexión directa o por SSH, explorador de esquemas, consolas SQL (⌘⏎ ejecuta la sentencia, ⇧⌘⏎ todas), vista previa de cambios que siempre se deshace, recorrido de relaciones y **diagrama ER** a pantalla completa o en ventana aparte, con relaciones resaltadas, cardinalidad y JOIN generado.
- **Vista previa en dispositivos.** Tu app dentro de marcos de iPhone, Android, tablet o escritorio, en vertical u horizontal, sin salir de Guardian.
- **10 idiomas, sin servicios externos.** Español (predeterminado), English, 中文, Русский, Français, Italiano, 日本語, Deutsch, العربية (de derecha a izquierda) y हिन्दी, en la app y en la página. La traducción es local: ningún texto de tu proyecto sale de tu equipo, y la IA responde en el idioma que elijas.
- **Dos modos, todo en su lugar.** *Desarrollo* (conversación y tareas, propuestas, progreso, automatización, skills y agentes, arquitectura, diseño, datos y API) y *Auditoría* (auditoría del código, pen testing, seguridad, rendimiento, pase a producción y despliegue).
- **Rendimiento por pasos.** Antes de medir revisa en orden la URL, la sesión de prueba, que cada escenario responda, el **rate-limit** (detecta el que respondería 429 a casi todo y propone un modo benchmark solo para staging), el volumen de datos y el motor.
- **Toda la API, endpoint por endpoint.** Pide cada endpoint GET unas pocas veces, sin carga, y los ordena del peor al mejor. Cada endpoint lento o con error 5xx se vuelve una tarea para Guardian con su archivo exacto. Las rutas con parámetros usan valores de staging que pones una sola vez.
- **Prueba de carga sin tocar archivos.** URL, usuarios, duración, umbrales y escenarios desde la pantalla; motor **k6** o el de Guardian (que simula WiFi, 4G y 3G); exporta e importa scripts de k6 y bloquea cargas contra hosts que parecen producción.
- **Del hallazgo a la tarea.** Auditoría, pen testing, datos, producción y rendimiento comparten **una sola cola de trabajo**: lo que ya se hizo o está en curso en una sección no se vuelve a sugerir en otra, y si la tarea ya estaba hecha la IA lo demuestra con evidencia en lugar de repetirla.
- **Menos tokens.** Guardian sabe dónde te quedaste, qué falló y qué sigue, y le hace a la IA la pregunta correcta con solo el contexto necesario. Sin llenar el proyecto de archivos markdown.
- **Revisión de impacto más precisa.** Rechaza propuestas que: crean migraciones fuera del runner (p. ej. `.sql` sueltos en un proyecto Prisma) o con un número ya usado, dejan código Nest sin conectar a ningún módulo, tratan como número IDs que son UUID, escriben instrucciones peligrosas en documentos (`borra el .env`, `DROP DATABASE`, `prisma migrate reset`) o dejan pruebas de carga apuntando a producción.
- **Integridad del proyecto.** Detecta carpetas de otro proyecto copiadas dentro de una app, código que nadie usa y migraciones que ningún despliegue ejecuta.
- **Teléfono que no se desconecta.** El control remoto se reconecta solo al cambiar de red o al despertar la computadora.
- **Modelos de IA.** Claude Code, Claude (API), OpenAI, Google Gemini, Qwen (incluido el Coding Plan), Ollama en local y cualquier servidor compatible con OpenAI.

## Cómo funciona

```text
 Tú pides una tarea  →  la IA propone cambios  →  Guardian los revisa  →  tú apruebas  →  se aplica y queda auditado
                                                   (seguridad, reglas,          ↑
                                                    pruebas, diseño)      o rechazas: nada se toca
```

1. **Conecta tu IA.** Usa la sesión que ya tienes (Claude Code) o tu proveedor: Anthropic, OpenAI, Google Gemini, Qwen, Ollama en local o cualquier servidor compatible con OpenAI. Tus claves viven en el llavero del sistema, nunca en `.env`.
2. **Trabaja como siempre.** Pide tareas, conversa en el chat, automatiza cadenas de pasos o asigna **agentes por rol** que revisan solos lo que cambia.
3. **Decide.** Cada cambio llega como **propuesta** con sus archivos, los controles que pasó y los que no. Apruebas, rechazas o pides una corrección.

## Qué revisa Guardian

| | |
|---|---|
| 🔒 **Seguridad** | Más de 25 controles en cada propuesta: XSS, CSRF, cookies, validación de entradas, contraseñas, redirecciones, cabeceras HTTP, abuso y DDoS. Incluye el skill open source [security-audit de Cloudflare](https://github.com/cloudflare/security-audit-skill) (MIT). |
| 🧪 **Pruebas** | Ningún endpoint sin su prueba. Las rutas protegidas se verifican con respuestas 401/403 reales. |
| 📐 **Tus reglas** | Reglas de negocio, arquitectura y diseño del proyecto, editables desde el IDE y aplicadas a cada cambio. |
| 🔑 **Secretos** | Keychain, `safeStorage` o referencias `vault://`. Si la IA intenta escribir un secreto en el código, la propuesta se rechaza. |
| ⚡ **Rendimiento** | Revisa toda la API endpoint por endpoint y mide la carga con k6 o el motor propio. Antes de medir detecta lo que invalidaría el resultado (rate-limit, sesión, datos). p95, p99, fugas de memoria y regresiones contra tu línea base. |
| 🛡️ **Pen testing** | Ataca tu propia app (cabeceras, CORS, endpoints sin sesión, IDOR, inyección, límite de intentos, archivos expuestos) y propone un plan de ataque con IA, solo contra servidores que confirmas tuyos. |
| 🗂️ **Progreso** | Una sola cola de trabajo para todas las secciones: qué está en curso, qué falta y qué ya se hizo, sin repetir tareas ni gastar tokens releyendo el código. |
| 📱 **Teléfono** | Chatea, encarga, aprueba y automatiza desde tu iPhone o Android; todo se ejecuta en tu computadora. |
| 🚀 **Producción** | Pase a producción con evidencia: no se publica hasta que todo está en verde. |
| 🤖 **Agentes** | 18 roles de un equipo de software (producto, diseño, arquitectura, frontend, backend, QA, seguridad, DevOps, datos y ML). Cada agente trabaja solo dentro de su alcance y Guardian rechaza lo que se salga. |
| 💸 **Costo de IA** | Estrategias de modelo (calidad, equilibrado, ahorro) y presupuestos por tarea, por día y por agente. |
| 📜 **Auditoría** | Cada propuesta, aprobación, rechazo y comando queda registrado. |

<table>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/img/app-propuestas-dark.webp" /><img src="docs/img/app-propuestas.webp" alt="Propuestas: nada toca tu código sin tu aprobación" /></picture><br /><sub><b>Propuestas:</b> nada toca tu código sin tu aprobación.</sub></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/img/app-seguridad-dark.webp" /><img src="docs/img/app-seguridad.webp" alt="Seguridad del desarrollo: controles por proyecto" /></picture><br /><sub><b>Seguridad:</b> controles por proyecto, explicados.</sub></td>
  </tr>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/img/app-produccion-dark.webp" /><img src="docs/img/app-produccion.webp" alt="Pase a producción con evidencia" /></picture><br /><sub><b>Producción:</b> solo se publica con todo en verde.</sub></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/img/app-rendimiento-dark.webp" /><img src="docs/img/app-rendimiento.webp" alt="Rendimiento: cada escenario probado antes de medir y una medición confiable con p50, p95, p99 y req/s" /></picture><br /><sub><b>Rendimiento:</b> cada escenario se prueba antes de medir.</sub></td>
  </tr>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/img/app-modos-dark.webp" /><img src="docs/img/app-modos.webp" alt="Bienvenida: tus proyectos por etapa y tres formas de empezar: Auditoría, Crear app y Desarrollar" /></picture><br /><sub><b>Modos de trabajo:</b> crear, desarrollar o auditar, cada uno con su menú.</sub></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/img/app-pentest-dark.webp" /><img src="docs/img/app-pentest.webp" alt="Pen testing: pruebas seguras contra tu propia app y plan de ataque con IA" /></picture><br /><sub><b>Pen testing:</b> ataca tu propia app antes que otros.</sub></td>
  </tr>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/img/app-agentes-dark.webp" /><img src="docs/img/app-agentes.webp" alt="Agentes por rol con su retrato de chihuahua, en automático, y la ventana de un agente con su propuesta firmada en la conversación del equipo" /></picture><br /><sub><b>Agentes:</b> un equipo por rol que trabaja en automático, cada uno con su ventana.</sub></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/img/app-conversacion-dark.webp" /><img src="docs/img/app-conversacion.webp" alt="Conversación y tareas: preguntas, encargos y propuestas en un solo lugar" /></picture><br /><sub><b>Conversación:</b> tareas y propuestas en el mismo hilo.</sub></td>
  </tr>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/img/app-automatizacion-dark.webp" /><img src="docs/img/app-automatizacion.webp" alt="Automatización: cadenas de pasos que esperan tu aprobación en cada uno" /></picture><br /><sub><b>Automatización:</b> cadenas que avanzan solas y esperan tu aprobación.</sub></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/img/app-diseno-dark.webp" /><img src="docs/img/app-diseno.webp" alt="Diseño: tokens, tema y pantallas del proyecto" /></picture><br /><sub><b>Diseño:</b> tokens y tema aplicados a cada cambio.</sub></td>
  </tr>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/img/app-git-dark.webp" /><img src="docs/img/app-git.webp" alt="Git estilo GitKraken: ramas locales y remotas, pull requests, propuestas que esperan aprobación y el gráfico de commits" /></picture><br /><sub><b>Git:</b> ramas, commits y pull requests en un solo gráfico.</sub></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/img/app-despliegue-dark.webp" /><img src="docs/img/app-despliegue.webp" alt="Despliegue: verificación completa del destino con cada comprobación y qué hacer si algo falla" /></picture><br /><sub><b>Despliegue:</b> verificar, ensayar y desplegar, paso a paso.</sub></td>
  </tr>
</table>

## Descarga

**Gratis, en [guardian.info-mat.com](https://guardian.info-mat.com).** La app corre completa en tu equipo (base de datos local, controles, auditoría y la IA que configures); tus claves no salen de tu computadora.

| Plataforma | Archivo |
|---|---|
| macOS (Apple Silicon e Intel) | `.dmg` |
| Windows (x64 y ARM) | instalador `.exe` |
| Linux (x64 y ARM) | `.AppImage` y `.deb` |
| Android | `.apk` |

Descarga Guardian solo desde ese sitio o compílalo tú desde este repositorio.

## Stack

| Capa | Tecnología |
|---|---|
| UI (web, PWA, escritorio y móvil con el mismo código) | Angular 22 zoneless + Signals |
| Escritorio | Electron (macOS, Windows, Linux) |
| Móvil | Capacitor (Android, iOS) |
| API | NestJS 12 |
| Base de datos | PostgreSQL (servidor) / PGlite (local, en el escritorio) + Drizzle |
| Motor de control | `@guardian/core` |
| Producción | Docker + Caddy (TLS) detrás de Cloudflare · PWA también por SFTP/FTPS |

> ⭐ **¿Te sirve?** Dale una estrella al repositorio: ayuda a que más desarrolladores lo encuentren.

---

> 📖 **Documentación completa:** todo lo que hace Guardian, sección por sección.

## Estructura

```text
apps/
  ui/          Angular: PWA + base del escritorio y del móvil (menú inferior tipo app, vista previa web/móvil)
  desktop/     Electron: ventana segura, Guardian en un proceso aislado, ventana emergente de vista previa
  mobile/      Capacitor: Android e iOS con el mismo código
  server/      NestJS: API con seguridad por dominios
libs/
  guardian-core/  Motor: contexto, reglas de negocio, controles de seguridad, diseño, SSL, auditoría, apply/rollback
  db/             Esquema Drizzle, migraciones, auditoría inmutable en Postgres/PGlite
  contracts/      Tipos compartidos UI ↔ IPC ↔ API
config/        app.config.yaml (dominios), targets.yaml (plataformas), performance.yaml (presupuestos)
deploy/        Dockerfiles, docker-compose, Caddyfile (TLS), firewall Cloudflare, k6, deploy.config.yaml
scripts/       build.mjs, deploy.mjs, stress.mjs, design-tokens.mjs
.guardian/     Reglas del propio IDE: política, reglas de negocio y sistema de diseño
```

## Empezar

```bash
npm install
npm run build:libs
npm test                         # core, db y server
npm start -w @guardian/ui        # UI en desarrollo
npm start -w @guardian/desktop   # escritorio (antes: npm run build:desktop -w @guardian/ui)
```

Secretos: **nunca en `.env`**. En el Mac van en el Keychain (`security add-generic-password -s guardian -a <nombre> -w`), en el escritorio con `safeStorage` y en el servidor como Docker secrets en `/etc/guardian/secrets` (root, 0400).

## Reglas de diseño (sin inventar)

Deja tus ejemplos en `.guardian/design/<carpeta>/`: imágenes (`.png/.jpg/.webp/.gif`), textos (`.md/.txt`) o código (`.html/.scss/.ts`).

| Carpeta | Para |
|---|---|
| `cards/` | tarjetas |
| `headers/` | encabezados |
| `slideshow/` | carruseles |
| `transitions/` | transiciones entre pantallas |
| `buttons/` | botones |
| `button-animations/` | animaciones de botones |
| `mobile-nav/` | menú inferior centrado tipo app |
| `flows/` | flujos de pantallas |
| `shared/` | principios que aplican a todo |

`design.yaml` define tokens (colores, tamaños, radios, espaciado, duraciones, curvas), componentes, el menú de la app y los tamaños de vista previa. `scripts/design-tokens.mjs` genera las variables CSS y el menú de la UI desde ese archivo.

Guardian:
- envía a la IA las referencias de los componentes de la tarea, **con las imágenes**;
- **bloquea** colores, tamaños de fuente, duraciones y curvas fuera de los tokens;
- exige que cada componente detectado (card, header, botón…) cite una referencia real de su carpeta; si la carpeta está vacía, **no se puede crear**.

## Adecuar un proyecto existente

Abre cualquier proyecto (Angular, NestJS, Next, PHP…) desde la bienvenida o **Archivo → Abrir proyecto…**. Si no tiene `.guardian/`, Guardian ofrece **"Preparar con Guardian"**:

1. Crea solo `.guardian/` (política de seguridad, configuración, plantillas de negocio, guías de reglas y diseño) y añade sus registros al `.gitignore`. **No modifica tu código.**
2. Guarda la **versión 1.0.0** de su configuración.
3. Abre el **diagnóstico de adecuación**: revisa todo el código con tus mismas reglas (secretos, controles de seguridad, patrones inseguros y diseño), da una puntuación de 0 a 100 y convierte cada hallazgo en una **tarea de mejora** que pasa por el flujo normal (IA → validación → tu aprobación → aplicar).

Por terminal: `guardian init`, `guardian assess`.

## Versiones de Guardian por proyecto

Cada versión copia la política, las reglas, el diseño, las plantillas y la config en `.guardian/versions/vX.Y.Z/` con su huella, fecha y nota.
- Si cambias la configuración, Guardian lo detecta ("cambios sin guardar"); guárdala desde **Adecuación → Versiones** o con `guardian version save --note "…"`.
- Antes de cada tarea, si las reglas cambiaron se guarda una versión automáticamente: **cada propuesta y cada commit (`Guardian-Version`) quedan ligados a la versión exacta de las reglas**.
- `guardian version restore 1.0.0` vuelve a una versión anterior guardando antes el estado actual (no se pierde nada).

## Asistente de IA (varios modelos)

En el escritorio: **Ajustes → Asistente de IA**. Cada proveedor tiene botón **Probar conexión** y la clave se cifra con el almacén seguro del sistema (nunca vuelve a la UI).

| Proveedor | Autenticación |
|---|---|
| Claude (API key) | Clave de Claude Console. Recomendado; el único válido si distribuyes la app. |
| Claude Code (tu sesión) | Tu CLI oficial: el botón abre la Terminal con `claude`, escribes `/login` y luego **Verificar sesión**. Guardian lo usa con `claude -p` sin herramientas, en una carpeta temporal, y nunca ve tus credenciales. Uso personal. |
| OpenAI · Google Gemini | API key |
| Qwen (qwen.ai) | API key de Qwen Cloud ([home.qwencloud.com](https://home.qwencloud.com/api-keys), antes Model Studio) y su región o plan (Internacional/Singapur, EE. UU., Hong Kong, China o Coding Plan): la clave solo sirve donde se creó. El login con la cuenta de qwen.ai ya no da acceso a la API. Modelos como `qwen-plus`, `qwen-max` o `qwen-flash`. |
| Ollama (local) | Sin clave; el código no sale de tu equipo (también Qwen local: `qwen3`, `qwen2.5-coder`) |
| Compatible con OpenAI | DeepSeek, Groq, LM Studio, OpenRouter… (URL https o localhost) |

> Anthropic no permite que apps de terceros ofrezcan el inicio de sesión de Claude.ai a otras personas ni usen tokens de suscripción por ellas. Por eso Guardian no implementa ese login: usa tu propio Claude Code o una API key.

En el servidor, el proveedor se elige en `.guardian/guardian.config.yaml` (`provider.name`, `model`, `baseUrl`) y las claves son Docker secrets (`anthropic_api_key`, `openai_api_key`, `gemini_api_key`, `compatible_api_key`).

## Plantillas de negocio

`.guardian/templates/negocios.yaml`: API REST, e-commerce, barbería, restaurante, clínica y escuela. Todas siguen el mismo flujo profesional:

**parámetros → objetivo → usuarios → reglas → datos → máquina de estados → seguridad → perímetro web/móvil → secretos y llaves → auditoría → diseño → entregables → pruebas de endpoints → aceptación**

- `defaults.secciones` se añade a todas las plantillas. Incluye:
  - idempotencia (Idempotency-Key) y concurrencia optimista (version / If-Match → 409/412);
  - refresh token en cookie `__Host-` en web y en Keychain/Keystore en móvil, con detección de reutilización;
  - JWT con `kid` y dos llaves activas para rotar;
  - auditoría con requestId, regla BR y diff saneado;
  - cliente Angular con store de Signals y `{ data, error, meta }`;
  - healthcheck de Docker.
- `{recurso}` se reemplaza por la entidad concreta que escribes en el composer (p. ej. "Pedido"). Cada plantilla trae la suya por defecto.

Agrega o edita plantillas ahí; la UI se regenera con `npm run tokens -w @guardian/ui`.

## Pruebas de endpoints obligatorias (la IA no puede saltárselas)

Guardian detecta de forma determinista cada endpoint del código propuesto: `@Get/@Post…` de NestJS, `app.get()`/`router.post()` de Express y `fastify.route()`. Lee el **contenido** de las pruebas, no lo que la IA declara.

La propuesta se rechaza (y vuelve a la IA con el motivo) si:

| Código | Motivo |
|---|---|
| `endpoint-sin-prueba` | Ninguna prueba hace la petición real (método + ruta, con supertest, `inject` o `fetch`). |
| `endpoint-sin-prueba-auth` | El endpoint está protegido (guards, middleware de auth, `preHandler`) y falta un caso que espere 401/403. |
| `prueba-inexistente` | La IA declaró una prueba que no está ni en los cambios ni en el proyecto. |
| `prueba-vacia` | El archivo de prueba no tiene `it()`/`test()` con aserciones. |
| `prueba-no-llama-endpoint` | `tests[].covers` dice `"GET /ruta"` pero el archivo no hace esa petición. |

Las pruebas que ya existen en el proyecto cuentan. El diagnóstico de adecuación también lista los endpoints sin prueba. Se configura en `endpointTesting` de `.guardian/policies/security.yaml` o en **Seguridad**.

## Seguridad: controles y opciones por proyecto

Al catálogo se suman:

- `SEC-JWT`, `SEC-REFRESH` y `SEC-PASSWORD`;
- `SEC-IDEMPOTENCY` y `SEC-MASS-ASSIGN`;
- `SEC-REDIRECT`, `SEC-PATH` y `SEC-PROTO`;
- `SEC-WEBHOOK`, `SEC-RANDOM` y `SEC-REGEX`;
- `SEC-LOGS` y `SEC-AUDIT-TRAIL`.

En la pantalla **Seguridad** puedes encender o apagar controles (`disabledControls`) y las pruebas de endpoints:

- `SEC-SECRETS` y `SEC-INPUT` no se pueden apagar.
- Cada cambio pide un motivo.
- El cambio queda en la auditoría (`policy.updated`) y crea una versión de Guardian.

## Explorador y editor de archivos

En el escritorio, **Archivos** abre el proyecto como WebStorm o VS Code: árbol de carpetas, "Ir a archivo", pestañas y un editor CodeMirror 6.

- Los diagnósticos de Guardian aparecen en vivo en el margen.
- El panel inferior muestra los problemas y los endpoints del archivo.
- Las rutas prohibidas (`.env`, llaves, `.guardian/…`) no se abren.
- Si el archivo tiene secretos, el guardado se bloquea. Los demás avisos quedan en la auditoría (`file.saved`).
- Si el archivo cambió fuera del editor, se pide reabrirlo.

El editor (referencia: `.guardian/design/editor/`) tiene:

- Árbol de **Endpoints** tipo colección, con el método en su color: GET, POST, PATCH, DEL.
- Iconos por tipo de archivo, pestañas y migas de ruta.
- Autocompletado, cierre de llaves y guías de indentación.
- Minimapa, búsqueda (⌘F) e ir a línea (⌘G).
- Barra de estado: línea y columna, lenguaje y estado de Guardian.

A la derecha está el **inspector**:

- **API**: por cada endpoint muestra Params, Headers, Auth y Body. El Body incluye el JSON de ejemplo y los campos del DTO o del schema zod, con sus validadores. También muestra la Respuesta (código, tipo, ejemplo y errores que emite: 401, 400, 409…) y las Pruebas que lo llaman.
- **IA**: qué hizo la IA en este archivo, con la tarea, el plan, la explicación del cambio, el porqué y el impacto en el negocio. Incluye las reglas, los controles respondidos, los riesgos, el estado (aprobada, aplicada, revertida), la versión de Guardian y las ediciones manuales.
- **Guardian**: problemas y controles que aplican.

**Abrir en VS Code / WebStorm / Finder** usa los CLI `code` y `webstorm` (en WebStorm: Tools → Create Command-line Launcher, o JetBrains Toolbox). Si no están, en macOS usa `open -a`.

## Chat con la IA (burbuja)

En todas las pantallas hay una burbuja en la esquina inferior derecha. También se abre con ⌘J.

**Conversación continua:**
- Con **Claude Code** reanuda la misma sesión del CLI (`claude -p --resume`), como en la terminal, sin herramientas ni acceso a archivos.
- Con los demás modelos se reenvía el historial.
- Las conversaciones se guardan en `.guardian/chat/`. Esa carpeta está ignorada por git y es una ruta prohibida para la IA.

**Contexto:** el chat sabe en qué pantalla estás y qué archivo, línea, fragmento y endpoint tienes delante. Se puede desactivar con la casilla "Contexto". Antes de enviar se quitan los secretos y las rutas prohibidas.

**Conoce el proyecto abierto.** En cada mensaje, Guardian calcula y le pasa a la IA la radiografía real del proyecto:

- stack, paquetes con sus scripts y dependencias, y estructura de carpetas;
- **todos los endpoints**, con archivo y línea, si están protegidos, si tienen prueba y si tienen caso 401/403;
- archivos de prueba;
- último diagnóstico de adecuación y propuestas pendientes.

Si mencionas un archivo por su ruta, Guardian lo adjunta: filtrado de secretos y rutas prohibidas, sin guardarse en el historial. Con Claude Code, la radiografía se reenvía en la sesión solo cuando cambia.

Cuando hay que desarrollar, la IA responde en este orden: **1. controles y reglas que aplican → 2. plan → 3. código → 4. encargo para Guardian**.

**Imágenes:** puedes adjuntarlas, pegarlas o arrastrarlas (PNG, JPG, GIF o WebP, hasta 6 de 5 MB).

**Voz:** en la PWA (Chrome, Edge o Safari) el micrófono dicta. En Electron, el chat te indica usar el dictado del sistema: en macOS, dos veces Fn.

**Atado a los controles de Guardian.** El chat no escribe archivos. Guardian revisa cada respuesta de forma determinista:

- Escanea los bloques de código con los mismos filtros de una propuesta: controles SEC, secretos, patrones bloqueados y diseño.
- Verifica que los controles y reglas citados existan.
- Si algo no cumple, devuelve la respuesta a la IA para que la corrija una vez.
- Debajo de cada respuesta muestra **Guardian: cumple / no cumple**, los controles citados (verde), los detectados sin citar (ámbar, con "?") y si la respuesta fue **corregida**.

**Botones para aplicar:**

- **Aplicar con Guardian** en el encargo o en un bloque de código: envía la tarea con el archivo del contexto. Guardian la valida y la deja lista para aprobar, con el botón **Revisar y aplicar**.
- **Editar como tarea**: la abre en Nueva tarea para ajustarla antes de enviarla.

## Ejecutar y vista previa

En **Ejecutar** (menú lateral, o el botón ▶ del editor):

- Eliges un script de tu `package.json` (dev, start, serve…) y se ejecuta con un clic.
- La consola muestra la salida en vivo.
- Guardian detecta la URL local y la muestra en **escritorio + móvil a la vez**, escaladas para que quepan, o solo en una de las dos vistas.
- **Vista previa en dispositivos:** eliges iPhone, Android, tablet o escritorio, en vertical u horizontal, y tu app se muestra dentro del marco del dispositivo.
- **Detener** termina todo el grupo de procesos.
- Cada ejecución queda en la auditoría.

### Cuando la ejecución se bloquea

Guardian lee los logs y explica la causa con soluciones. Casos que reconoce:

- dependencias sin instalar;
- un paquete que falta;
- el puerto ocupado;
- errores de compilación;
- permisos del sistema;
- la versión de Node;
- un servidor activo que no responde.

La vista previa **solo se carga cuando la URL responde**, así no aparecen errores `ERR_CONNECTION_REFUSED`. Mientras tanto se ve "Esperando a que … responda".

Las soluciones se aplican así:

| Solución | Cómo se aplica |
|---|---|
| 🔒 `npm install`, `npm install <paquete>` | Ejecuta un comando en tu equipo. Guardian muestra el **comando exacto y pide tu permiso** con un diálogo del sistema. Concedido o negado, queda en la auditoría (`run.permission`). Al terminar, vuelve a ejecutar el script. |
| Ejecutar en otro puerto | Mismo script con `-- --port N` (ng, vite, next…) o `PORT=N`. |
| Solucionar con Guardian | Cambia código: crea una tarea con el log. Pasa por propuesta → validación → tu aprobación. |
| Preguntar al chat | Abre el chat con el error listo para enviar. |

La UI solo indica **qué** solución aplicar. El comando lo calcula el proceso principal a partir del diagnóstico, nunca desde la interfaz.

## Progreso: lo hecho y lo que falta

- Pantalla **Progreso** (barra lateral; en móvil, desde el bloque **Progreso** de Inicio). Guardian guarda en `.guardian/progress/progreso.json` (va a tu repositorio, no se ignora) qué está **hecho** y qué **falta**, y genera `PROGRESO.md` para leerlo en cualquier editor.
- Se mantiene con datos que Guardian verifica, no con lo que diga la IA:
  - **Tareas**: esperando aprobación / aprobada → en curso; aplicada → hecha (con commit); rechazada por Guardian → bloqueada; deshecha → vuelve a faltar. Las reintentadas dejan atrás a las anteriores.
  - **Controles**: cada grupo del diagnóstico de Adecuación queda pendiente y se cierra cuando un diagnóstico posterior ya no lo encuentra.
  - **Pruebas de endpoints**: endpoint sin prueba o protegido sin prueba 401/403 → falta; se cierra al aparecer la prueba.
  - **Pendientes propios**: los añades tú (p. ej. "Integrar pagos con Azul").
- **Siguientes pasos** ordenados (bloqueado → en curso → controles → pruebas). **Continuar** abre Nueva tarea con el encargo y la marca `[progreso:id]`, que vincula la tarea con el pendiente: al aplicarla, un pendiente propio se cierra solo.
- Lo que verifica Guardian no se marca "hecho" a mano; puedes **aceptar el riesgo** o **descartar** con motivo (mínimo 10 caracteres). Todo queda en la bitácora y en la auditoría (`progress.updated`).
- El chat recibe el progreso y los siguientes pasos, para continuar el desarrollo desde donde quedó.
- API: `GET /guardian/progress`, `POST /guardian/progress`, `PUT /guardian/progress/:id`.

## Pase a producción

Pantalla **Producción** (barra lateral), `guardian release-check` y el gate de `npm run deploy` revisan, sin IA, lo que el proyecto necesita antes de publicar. Si algo **bloquea**, el despliegue se detiene; cada control que falla aparece también en **Progreso**.

| Control | Qué exige |
|---|---|
| PROD-ACCOUNT-DELETE | Si hay usuarios: endpoint `DELETE /users/me` (o `/account`) con prueba, para que la persona elimine su cuenta y sus datos |
| PROD-AUDIT-HISTORY | Historial de cambios (tabla `audit_log`/`history` o registro append-only) que el código escribe |
| PROD-BOT-PROTECTION | Login, registro y recuperación verifican **Cloudflare Turnstile** o **reCAPTCHA**/hCaptcha en el servidor (`siteverify`); widget en el cliente |
| PROD-EDGE | Producción detrás de **Cloudflare** (túnel `cloudflared`, `wrangler`, cabecera de borde) o Fastly, CloudFront, Akamai, Vercel, Netlify |
| PROD-PWA-MANIFEST | `manifest.webmanifest` con name, short_name, start_url, display standalone, colores e íconos 192/512 + maskable que existen; enlazado en `index.html` |
| PROD-APP-ICONS | Favicon, `apple-touch-icon` 180, íconos de Android/iOS (Capacitor) y `build/icon.png` de escritorio según la plataforma |
| PROD-ENDPOINT-TESTS | Todos los endpoints con prueba (y 401/403 si están protegidos) |
| PROD-SECRETS | Sin `.env` ni llaves en el proyecto (no se puede desactivar) |
| PROD-ASSESSMENT | Diagnóstico de Adecuación de menos de 14 días |

- **Resolver con Guardian** abre Nueva tarea con el encargo y lo vincula al Progreso. La IA recibe estos requisitos en cada tarea; en las plantillas de negocio se añaden con el interruptor **Producción** ("Listo para producción").
- Política en `.guardian/policies/production.yaml`: desactivar un control pide motivo, queda versionado y en la auditoría.
- **Íconos e instalación**: sube tu logo y Guardian genera (en el navegador, sin servicios externos) los íconos de la PWA, iPhone/iPad, Android/iOS (Capacitor: `assets/` + `npx @capacitor/assets generate`) y escritorio, el `manifest.webmanifest` y los enlaces que falten en `index.html`. Cada imagen se valida (formato real, ≤ 2 MB, SVG sin scripts, fuera de rutas protegidas) y queda en la auditoría.
- Guardian se revisa a sí mismo: `node libs/guardian-core/dist/cli/index.js release-check --project .` → **LISTO**.

## Marca de Guardian

- Logo: la mascota THE GUARDIAN sobre degradado índigo → navy; logotipo horizontal claro/oscuro en `apps/ui/public/brand/` y `.guardian/design/brand/`.
- Instalación: PWA (`apps/ui/public/icons/`, `favicon.ico`, manifest con atajos Nueva/Propuestas/Progreso), escritorio (`apps/desktop/build/icon.png`) y móvil (`apps/mobile/assets/` → `npm run assets` en apps/mobile).

## Tareas en segundo plano y velocidad

- Enviar una tarea (Nueva o Estudio) devuelve al instante: la IA trabaja en el proceso de Guardian. Puedes cambiar de sección; la barra lateral muestra "La IA trabaja" y, al terminar, aparece un aviso con **Revisar**.
- En Nueva, el composer se oculta y en su lugar se ve el proceso en vivo: contexto preparado (archivos, KB, secretos ocultados), controles y reglas que debe cumplir, cada intento de la IA (tiempo, tamaño, controles cumplidos ✓ o con riesgo, y lo que Guardian devolvió) y el resultado. "Tareas recientes" permite volver a cualquiera. Registro en `.guardian/runs/jobs` (ignorado por git).
- Por qué tardaba: (1) se adjuntaban hasta 20 archivos de hasta 300 KB y la IA debía devolver el contenido COMPLETO de cada archivo cambiado; (2) las respuestas largas se cortaban por el límite de tokens → JSON inválido → hasta 3 intentos completos; (3) hasta 12 imágenes de diseño por tarea; (4) cada intento con Claude Code arranca la CLI.
- Ahora: máximo 8 archivos / 160 KB por entrega (el resto se pide en `followUps` y lo encadena Automatización), máximo 4 referencias de diseño, aviso `respuesta-cortada` para que la IA entregue menos en vez de reintentar a ciegas, y tiempos por intento en la auditoría (`model.attempt.ms`, `context.filtered.promptKb`).
- API: `POST /guardian/tasks/jobs`, `GET /guardian/tasks/jobs`, `GET /guardian/tasks/jobs/:id`.

## Respuestas del chat: legibles y verificadas

- El chat pinta Markdown (títulos, listas, tablas, negrita, código y controles SEC-/BR- como etiquetas). En el panel estrecho las tablas se muestran como tarjetas.
- Formato obligatorio para decisiones, desarrollo o seguridad: **Resumen → Recomendación → Opciones → Controles y reglas → Riesgos → Pasos → Encargo para Guardian**, y la línea final "Controles: …".
- Guardian revisa cada respuesta: estructura (sin muros de texto, párrafos y celdas cortos), controles citados que existan, controles que el código activa y no se citaron, y código escaneado. Si no cumple, se la devuelve a la IA una vez para corregirla. El "Chequeo de Guardian" bajo cada respuesta muestra el resultado.

## Auditoría íntegra y aplicar cambios

- La auditoría se escribe con bloqueo entre procesos y leyendo siempre el último hash del archivo (antes, una tarea larga podía usar un hash viejo y romper la cadena → "La auditoría está alterada" al aplicar).
- Si tu auditoría quedó rota por ese fallo, la tarjeta de la propuesta ofrece **Reparar auditoría y aplicar** (o `guardian audit-repair`): solo re-enlaza; si algún evento tiene el contenido alterado, no repara nada. Guarda una copia del original y registra `audit.repaired`.
- Las propuestas aprobadas que no se pudieron aplicar siguen en **Propuestas → Aprobadas · falta aplicarlas** con el botón **Aplicar ahora**.
- `npm start` (apps/desktop) compila librerías, servidor, interfaz y escritorio antes de abrir la app.

## Reglas en todo el proceso

| Acción | Cómo la controla Guardian |
|---|---|
| Tareas (Nueva, chat, Estudio, cadenas) | Contexto filtrado y redactado → IA → validación (seguridad, reglas, diseño, pruebas de endpoints, producción) → propuesta pendiente; lo que no cumple se rechaza |
| Aplicar | Solo propuestas **aprobadas por ti**, re-validadas con la política actual e íntegras en la auditoría; con respaldo y rollback |
| Automatización | Revisión sin IA; la IA solo prepara el siguiente paso cuando el anterior está completo; cada paso espera tu aprobación |
| Terminal y Ejecutar | Cada comando y cada arranque de la app piden permiso nativo; secretos, scripts por tubería, `--no-verify` y cambios en `.guardian/` bloqueados |
| Editor e íconos | Guardado con diagnóstico; secretos y rutas protegidas bloqueados; imágenes validadas |
| Políticas (seguridad, producción) | Cambios con motivo, versionados y auditados |
| Despliegue | Pruebas + auditoría íntegra + `release-check` |

Pruebas que lo verifican: `libs/guardian-core/test/reglas-proceso.test.ts`.

## Automatización: cadenas de solicitudes (agente con IA solo al completar)

- **La IA planifica:** en su propuesta puede dejar `followUps` (solicitudes siguientes, máx. 8), cada una con un encargo completo y comprobaciones deterministas: `file-exists` (ruta), `endpoint-tested` ("MÉTODO /ruta") o `progress-done` (pendiente del Progreso). Guardian valida que no traigan secretos ni rutas prohibidas (`seguimiento-invalido`).
- **Se crea la cadena sola** cuando una propuesta trae followUps (o desde Progreso → **Automatizar N pasos**, o con "Encadenar" en el detalle de la propuesta). Se guarda en `.guardian/automation/`.
- **Revisión programada SIN IA** (cada `everyMinutes`, por defecto 5, y al aprobar, rechazar, aplicar o deshacer): ¿el paso actual está aplicado y sus comprobaciones pasan?
- **Solo cuando está COMPLETADO** Guardian llama a la IA para preparar el siguiente paso. La propuesta pasa por todos los controles y **espera tu aprobación**; nada se aplica solo. Si esa propuesta trae más followUps, se añaden detrás.
- **Límites:** `maxAiCallsPerHour` (6) entre todas las cadenas, `maxSteps` (12), 2 intentos por paso. Si Guardian rechaza 2 veces, rechazas o deshaces un paso, o no hay proveedor de IA, la cadena se **pausa** con el motivo.
- Pantalla **Automatización**: pasos con su estado, comprobaciones, "Revisar" la propuesta del paso, Comprobar ahora, Pausar/Reanudar, Saltar paso, intervalo (1 min a 24 h), Cancelar y bitácora. Todo queda en la auditoría (`automation.*`).
- Configuración en `.guardian/guardian.config.yaml` → `automation` (`enabled`, `autoCreate`, `everyMinutes`, `maxAiCallsPerHour`, `maxSteps`). El programador corre en el proceso de Guardian del escritorio y en el servidor.
- API: `GET/POST /guardian/automation`, `GET/PUT /guardian/automation/:id`.

## Agentes por rol: el equipo del proyecto

En **Skills → Agentes** armas el equipo: 18 plantillas por etapa (definición y diseño, construcción, calidad y seguridad, operación, datos y crecimiento), o un agente propio creado con IA. Viven en el proyecto (`.guardian/agents/`) o globales (`~/.guardian/agents`), y cada uno tiene su retrato de chihuahua (con el estilo de la mascota de Guardian) y una insignia de su rol.

- **Alcance impuesto.** Cada agente declara qué partes toca (lados de la arquitectura y rutas). Guardian rechaza la propuesta que se salga (`agente:fuera-de-alcance`) y la revisa con los mismos controles de siempre.
- **Modos.** *Propone cambios* (pasa por la IA, Guardian y tu aprobación), *Revisa* (solo lectura, deja hallazgos) o *Informa*. Un agente que revisa **entrega** sus hallazgos al que corrige (por ejemplo QA → Full-Stack).
- **Sugerencia por tarea.** Al pedir un cambio, Guardian sugiere el agente por reglas (palabras y archivos) y solo consulta a la IA si hay dudas.
- **Reutiliza lo hecho.** Una tarea ya aplicada con los archivos iguales no vuelve a la IA; una revisión solo envía los archivos que cambiaron.
- **Tope diario por agente** (US$), además del de Ajustes → Consumo de IA. Al llegar, el agente se detiene hasta el día siguiente y lo avisa.

**En automático.** Un agente asignado al proyecto trabaja solo (se puede pasar a modo manual):

1. Cada minuto mira, **sin IA**, si cambió el código. Si nada cambió, no hace nada.
2. Si cambió, revisa solo esos archivos (lo más reciente primero, en tandas) y deja sus hallazgos.
3. Los hallazgos importantes se vuelven pasos de una cadena de **Automatización** para el agente que corrige. Cada paso va por la IA, Guardian lo revisa y **espera tu aprobación**: nada se aplica solo, y el mismo hallazgo no se encarga dos veces.

**Una sola conversación del equipo.** Todos los agentes asignados hablan en «Equipo del proyecto», firmados con su nombre y su perrito: quién encontró qué, a quién se lo pasó y cada propuesta lista con su tarjeta (**Revisar propuesta**), que cambia a *Aplicada* o *Rechazada* cuando decides. La bandeja de propuestas del chat se agrupa por agente, y la franja **Equipo** muestra quién está en automático. También se ve desde el teléfono.

**Burbujas y ventana por agente.** Junto a Guardian (abajo a la derecha) aparece una burbuja por agente asignado: el anillo dice si está trabajando, al día o esperando, el número cuenta sus propuestas y el rayo indica que lleva una automatización. Al tocarla se abre su ventana con cuatro pestañas: **Conversación** (un chat aparte con ese agente, que responde desde su rol y su alcance sin mezclarse con el del equipo), **Equipo** (lo que avisó en la conversación del equipo), **Propuestas** y **Automatización**. Todo sale de los mismos datos, así que computadora y teléfono ven lo mismo.

Pruebas: `libs/guardian-core/test/agents.test.ts`.

## Equipo: colaboración entre desarrolladores

Dos o más personas trabajan el mismo repositorio, cada una con su Guardian y su IA, sin compartir pantalla ni código en vivo. Se activa en **Proyecto → Equipo**.

1. **Invitar.** Eliges tu nombre (Guardian crea tu clave de firma Ed25519 y la guarda en el llavero del sistema), creas el equipo y generas un código de invitación de un solo uso que vence en 24 h. Solo sirve para el **mismo repositorio** (remoto normalizado + commit raíz).
2. **Tareas.** Un tablero compartido con título, detalle, archivos que tocará cada tarea, asignado y una reserva que caduca si nadie la renueva.
3. **Publicar.** Con todo en commit, *Publicar* revisa que no haya secretos, sube el último commit a `guardian/<tu-nombre>/<tarea>` y avisa al equipo. Si otra persona publicó antes cambios sobre los mismos archivos, tu tarea queda **en conflicto**; *Adaptar* trae su trabajo a tu rama y, si hay choques, lista los archivos para resolverlos.
4. **Revisión cruzada (segunda capa).** *Revisar con mi IA* baja la rama del otro y le pasa a tu IA **solo el diff**, sin secretos y sin ejecutar su código. Sugiere validar, proponer mejora o rechazar, y tú confirmas antes de enviar. Si propone un parche, se aplica en una copia aparte (`git worktree`) y se sube a `guardian-review/<tarea>/<revisor>`; el autor lo trae con *Traer mejora*.
5. **Integrar.** Solo una tarea **validada por otro miembro** se integra en la rama principal, desde una copia aparte y sin forzar nada. Nadie valida su propio trabajo.

El relay (el mismo del teléfono) solo ordena y reenvía eventos firmados: nunca ve código. Sin conexión, los avisos esperan en cola y se envían al volver.

## Git estilo GitKraken

La sección **Git** tiene dos vistas:

- **Gráfico.** Cada rama en su carril, merges, etiquetas y lo que está en local o en el remoto. Arriba, en ámbar, las propuestas de la IA que esperan tu aprobación, y debajo el «// WIP» de lo aplicado sin commit. A la izquierda: ramas locales, remotas, **pull requests** (GitHub con `gh`, Gitea con su API y las credenciales de git) con su revisión, comprobaciones (CI) y si se pueden fusionar. Doble clic en una rama para cambiar a ella. El panel derecho explica el camino de un cambio a main: propuesta, commit, subida, pull request y fusión.
- **Cambios.** Como en WebStorm: eliges qué archivos van en el commit, ves cada cambio línea por línea y Guardian revisa el diff antes de subirlo. Los archivos de Guardian y los generados se muestran aparte, con **Ignorar** para agregarlos al `.gitignore`.

En monorepos, Git trabaja por proyecto (la carpeta abierta), los commits grandes usan `--pathspec-from-file` y una carpeta se puede **publicar** en su propio repositorio (`git subtree split`). Si hay varios remotos y la rama no tiene upstream, **Subir** te pregunta a cuál.

Pruebas: `libs/guardian-core/test/git-graph.test.ts`.

## Despliegue desde la app

En **Despliegue** (modo Auditoría) eliges un destino: servidor propio por SSH, agente en el servidor, servidor nuevo en la nube (DigitalOcean o AWS) o hosting por SFTP/FTPS. Con cada destino:

1. **Verificar todo**: 11 comprobaciones de punta a punta sin cambiar nada (datos y credenciales, proyecto, conexión, servidor preparado, permiso de escritura, nginx, variables de la API, salud de la API, DNS, HTTPS y sitio). Cada aviso dice **qué hacer**.
2. **Ensayar (sin subir)**: compila y arma el paquete exactamente como al desplegar, y muestra qué se subiría.
3. **Desplegar**: sube y activa; si la API no responde, vuelve sola a la versión anterior. **Revertir** está siempre a mano.

**Configuración que se usa de verdad** muestra cómo se conecta Guardian (alias de `~/.ssh/config`, llave, ProxyJump), las carpetas del servidor y los archivos que genera (sitio de nginx, `ecosystem.config.cjs`). Las llaves y tokens van al llavero del sistema, nunca a archivos `.env`. **Build y despliegue en un clic** corre los scripts que tu proyecto ya tiene (`build`, `deploy`…) con tu permiso y muestra la salida.

Pruebas: `libs/guardian-core/test/deploy.test.ts`, `libs/guardian-core/test/project-scripts.test.ts`.

## Menú móvil

- Barra inferior **flotante tipo Instagram**: píldora translúcida con desenfoque, solo iconos (etiqueta en `aria-label`), el activo resaltado con un punto, y "Nueva" destacado dentro de la barra. Se compacta al bajar con el scroll. Referencia: `.guardian/design/mobile-nav/flotante-instagram.md` (`navigation.style: floating` en design.yaml).

## Terminal del IDE (con permiso en cada comando)

- En **Archivos** ábrela con el botón **Terminal** de la barra inferior, el icono junto al inspector o **Ctrl+`**. Se puede redimensionar (arrastra el borde) y maximizar.
- Terminal moderna por bloques: cada comando muestra estado, duración, código de salida, colores y acciones (detener, copiar, repetir, **Preguntar** al chat si falla). Historial con ↑/↓, Tab completa scripts de npm, Ctrl+L limpia, Ctrl+C detiene. Los procesos en marcha aceptan respuestas ("Responder al proceso…").
- **Guardian revisa cada comando antes de ejecutarlo** (`classifyCommand` en guardian-core):
  - Bloquea secretos (.env, llaves, ~/.ssh, rutas prohibidas de la política), `curl … | sh`, `eval`, borrados masivos (`rm -rf /`, `~`, `.`), formatear discos, `--no-verify` y `core.hooksPath` (saltarse el hook), modificar `.guardian/` o `.git/`, y programas a pantalla completa (vim, top…).
  - Advierte de riesgos: `rm -rf carpeta`, `git push --force`, `git reset --hard`, instalar paquetes, descargas, `npm publish`, instalaciones globales.
- **Siempre pide permiso**: cada ejecución muestra un diálogo nativo con el comando, la carpeta y los riesgos. No hay "recordar"; queda en la auditoría (`terminal.command`).
- **Administrador**: empieza el comando con `sudo` o activa **Admin**. macOS muestra su diálogo de contraseña (Linux usa pkexec); Guardian no ve ni guarda la contraseña. En Windows se indica abrir una terminal como administrador.
- Trabaja dentro del proyecto: `cd` no puede salir de la carpeta. La salida pasa por la redacción de secretos antes de mostrarse.
- **Ejecutar la aplicación también pide permiso cada vez** (Ejecutar → npm run …, y al cambiar de puerto).
- Atajos: en **Ejecutar**, un "permiso denegado" ofrece **Resolver en la terminal** con el comando sugerido (p. ej. `sudo chown -R "$(whoami)" ~/.npm`); en el chat, los bloques `bash` tienen **Llevar a la terminal**. En ambos casos el comando queda escrito y tú decides ejecutarlo.

## Estudio de desarrollo

Al adjuntar archivos en Nueva tarea (o con el botón **Estudio**) se abre una pantalla completa, tipo WebStorm:

- **Izquierda:** los adjuntos, desde tu equipo o buscados en el proyecto.
- **Centro:** el visor y editor del adjunto y el encargo.
- **Derecha:** lo que Guardian revisará (diagnósticos por archivo, endpoints, controles y reglas).

## Propuestas

- En **Propuestas**, cada propuesta es una tarjeta con:
  - el título de la tarea, el plan y los archivos que cambia (nuevo, cambia o borra);
  - los controles y reglas;
  - los botones **Aprobar y aplicar**, **Solo aprobar** y **Rechazar**.

  Tienen filtros Reforzadas / Estándar. El commit es opcional; si el commit falla, se ofrece aplicar sin commit.
- El detalle se organiza en tarjetas:
  - el encargo plegable;
  - Plan, Razonamiento e Impacto;
  - los cambios con su código plegable;
  - a la derecha, las acciones, los controles, los riesgos y los endpoints.
- **En el chat:** el botón de bandeja muestra las propuestas pendientes con sus acciones. Al usar "Aplicar con Guardian", la propuesta aparece dentro de la conversación lista para aprobar.
- Los archivos que una tarea menciona por su ruta (por ejemplo, las tareas de Adecuación) se **adjuntan solos**. Una propuesta sin cambios se rechaza y vuelve a la IA.

## Proyectos

- Al iniciar, Guardian **no reabre en silencio** el último proyecto. La bienvenida muestra **Continuar con un proyecto**, con los proyectos recientes como tarjetas.
- Al elegir uno se cargan su política, reglas, diseño, conversaciones y las **pestañas que tenías abiertas** en Archivos.
- Al cambiar de proyecto se limpian los adjuntos del Estudio y el contexto del chat del proyecto anterior.

## Dashboard

El Inicio acumula la **actividad** del proyecto: tareas, propuestas, aprobaciones, aplicaciones, ediciones, versiones, chat y ejecuciones, con un gráfico de los últimos 14 días. También da acceso a los **proyectos recientes**.

## Apariencia

- Los temas se definen en `.guardian/design/design.yaml` (`themes`): claro, oscuro, medianoche, alto contraste y "Sistema", que sigue al sistema operativo.
- Se eligen en **Ajustes → Apariencia** o con el botón de luna/sol del menú.
- El menú lateral se contrae a solo iconos con el botón de la parte superior.
- Ambas preferencias se guardan en el equipo.

## Mascota y resplandor

- **THE GUARDIAN** (el chihuahua) es el icono del chat (botón flotante, cabecera, saludo) y de la parte superior de **Nueva**.
- Al pulsarlo ladra: sacude la cabeza, salta, ondas de sonido y un globo "¡Guau!". Al enviar ladra sin sonido y se balancea mientras la IA trabaja.
- El ladrido suena bajito y solo tras un clic; se apaga en **Ajustes → Apariencia**. Con "reducir movimiento" no hay animación.
- El chat y Nueva tienen un resplandor radial azul de fondo hecho con los tokens `color-glow` y `color-glow-soft` de cada tema.
- Guía de marca: `.guardian/design/brand/mascota.md`.

## Builds (la PWA siempre)

```bash
npm run build                                    # plataformas de config/targets.yaml
npm run build -- --targets=android,desktop-win   # las que elijas (+ PWA)
npm run build -- --dry-run                       # ver el plan
```

Antes de construir pasa el **gate**: tests, Guardian sobre todo el código y auditoría íntegra. Si algo falla, no se construye nada. macOS e iOS requieren un Mac; Windows y Linux se pueden construir desde el Mac o en CI.

## Seguridad de endpoints por dominio

`config/app.config.yaml` → `security`:
- **allowedHosts**: la API solo responde a tu dominio (bloquea el acceso por IP y el DNS rebinding).
- **allowedOrigins / appOrigins**: solo tu PWA y tus apps (Capacitor, Electron).
- **requireEdgeHeader**: cada petición debe traer el header que añade Cloudflare; con `deploy/firewall-cloudflare.sh` solo Cloudflare llega al servidor.
- Además: token Bearer, CORS exacto sin cookies, helmet, rate-limit (más estricto en operaciones sensibles) y validación estricta de entradas.

> Origin y Referer los pone el navegador; un script puede falsificarlos. Por eso la protección real es la combinación de token, header de Cloudflare y firewall.

## Producción

```bash
npm run deploy -- docker     # imágenes → VPS por SSH → compose up → health + SSL → rollback automático si falla
npm run deploy -- static     # PWA por SFTP (rsync) o FTPS verificado; FTP plano prohibido
npm run deploy -- rollback   # volver a la versión anterior
```

Cada despliegue queda en la auditoría de Guardian. La base de datos se migra con el usuario administrador; la app corre como `guardian_app`, que **no puede modificar ni borrar la auditoría**.

## SSL

- Caddy: TLS 1.2/1.3 únicamente, HSTS de 1 año con preload, certificados automáticos o certificado de origen de Cloudflare (modo Full strict).
- Control `SEC-TLS` en la política: bloquea `http://` externo, TLS antiguo y bases de datos sin TLS verificado.
- `guardian ssl-check ide.tudominio.com api.tudominio.com`: protocolo, rechazo de TLS 1.0/1.1, validez y vencimiento del certificado, HSTS. Se ejecuta en cada deploy.

## Rendimiento y estrés

En la app, **Rendimiento** se organiza en pasos:

1. **Antes de medir.** Lista en orden lo que puede falsear el resultado, con botón para resolverlo: dónde se mide, sesión de prueba, que cada escenario responda, rate-limit de la API, volumen de datos y motor. «Correr benchmark» queda bloqueado mientras el rate-limit o los escenarios fallen.
2. **Toda la API.** Pide cada endpoint GET unas pocas veces, sin carga, respetando el rate-limit (o sin pausas si la API corre con `BENCHMARK_MODE=1` en staging). Ordena del peor al mejor: con error, lento, rechazado, pide sesión, no existe o bien. Cada endpoint lento se convierte en una tarea; los más lentos pasan a ser los escenarios de la prueba de carga con un clic. Las escrituras no se tocan solas.
3. **Prueba de carga.** URL, entorno, motor (automático, k6 o Guardian), red simulada, usuarios, duración, calentamiento, corridas, umbrales y escenarios con peso, desde la pantalla (`.guardian/benchmark.yaml`). Exporta el script de k6 que usa Guardian o importa el tuyo (se rechaza si apunta a producción o trae un token escrito).
4. **Sesión de prueba.** El token o cookie de un usuario de prueba va al llavero (`GUARDIAN_BENCH_AUTH`), nunca a archivos.
5. **Resultados.** Tres corridas con calentamiento; la medición solo vale si se repite (variación ≤ 10 %) y casi no hay errores. p50, p95, p99, req/s y errores por escenario, comparados con la línea base, y cada hallazgo (endpoints lentos, 5xx, fugas de memoria) con «Resolver con Guardian».


Desde la terminal:

```bash
npm run perf:api       # carga con usuarios simultáneos (config/performance.yaml)
npm run perf:stress    # sube la carga por escalones hasta romper los umbrales
npm run perf:web       # Lighthouse sobre la PWA
k6 run -e API=… -e TOKEN=… deploy/load/k6-multiusuario.js   # multiusuario realista contra staging
```

Resultados de referencia (contenedor de desarrollo, un solo proceso):

| Usuarios | req/s | p95 | p99 | Errores |
|---|---|---|---|---|
| 10 | ~2.000 | 9 ms | 11 ms | 0 % |
| 50 | ~2.200 | 33 ms | 37 ms | 0 % |
| 100 | ~1.700 | 73 ms | 86 ms | 0 % |
| 200 | ~1.360 | 178 ms | 688 ms | 0 % ✗ (supera el p95 de 150 ms) |

Lighthouse de la PWA: Performance 100 · Accesibilidad 100 · Buenas prácticas 96–100 · SEO 91 · LCP 0,5 s · CLS 0.

## Autor

**Alexander Quiroz** — creador y mantenedor principal. Desarrollador full-stack, Santo Domingo, República Dominicana. [alexanderquiroz.com](https://alexanderquiroz.com)

Los mantenedores y los componentes de terceros están en [NOTICE](NOTICE). Quienes aportan quedan registrados como colaboradores en el historial de Git del repositorio oficial.

## Licencia

Guardian se publica bajo la licencia **[PolyForm Shield 1.0.0](LICENSE)**:

| Puedes | No puedes |
|---|---|
| Usarlo gratis, en proyectos personales o de trabajo | Vender Guardian ni cobrar por él |
| Estudiar, modificar y compilar el código | Ofrecer una copia o versión modificada como producto que lo sustituya, ni siquiera gratis |
| Proponer mejoras al repositorio oficial | Quitar la licencia ni el aviso de autoría ([NOTICE](NOTICE)) |

- El código que escribes o generas **con** Guardian en tus proyectos es tuyo.
- El nombre «Guardian IDE», el logotipo y la mascota no forman parte de la licencia.
- Las dependencias y el skill `security-audit` de Cloudflare (MIT) conservan sus propias licencias.

PolyForm Shield es una licencia de código disponible (*source-available*), no una licencia open source aprobada por la OSI, precisamente porque prohíbe la venta y la competencia.

## Contribuir

Guardian crece con la comunidad: nuevas tecnologías y stacks, plantillas de negocio, reglas, proveedores de IA, traducciones, correcciones y pruebas.

1. Haz **Fork** del [repositorio oficial](https://github.com/lexquirox/guardian-ide).
2. Crea una rama `feat/nombre` o `fix/nombre`.
3. Corre `npm test`, `npm run typecheck` y `npm run i18n:check`.
4. Abre un **Pull Request** hacia `main`.

Para funcionalidades grandes abre primero un **issue**. Las reglas completas están en [CONTRIBUTING.md](CONTRIBUTING.md) y las normas de convivencia en [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Las plantillas de issues y PR están en [`.github/`](.github/).

**Vulnerabilidades:** no las publiques en un issue; repórtalas en privado como indica [SECURITY.md](SECURITY.md).

### Gobierno del repositorio

- Nadie sube cambios directo a `main`: la rama está protegida y todo entra por Pull Request revisado por un mantenedor.
- Cada Fork queda vinculado al repositorio original («forked from lexquirox/guardian-ide»), así que todo derivado es trazable hasta aquí.
- Solo los instaladores publicados en [guardian.info-mat.com](https://guardian.info-mat.com) son oficiales.

## Hoja de ruta

- Resolución de conflictos asistida por IA en *Equipo* (hoy *Adaptar* trae el trabajo ganador y lista los archivos en conflicto).
- Traducción completa de todas las secciones a los 10 idiomas.
- Auditoría del pipeline directamente en Postgres (`PgAuditStore` ya está lista y probada).
- Integración con Claude Code mediante skill y hooks.
- Extensión para VS Code.
- Datos de prueba generados desde el esquema de Drizzle para los benchmarks.

¿Quieres ayudar con alguna? Abre un issue con la plantilla «Quiero colaborar».
