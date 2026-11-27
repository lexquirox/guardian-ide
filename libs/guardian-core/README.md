# Guardian — motor de verificación para trabajar con IA bajo control

Guardian se pone **entre tú, la IA y tu código**. Nada de lo que propone el modelo llega a tu proyecto sin pasar por filtros de seguridad, reglas de negocio y tu aprobación, y todo queda registrado en un historial estratégico.

Es la base de tu IDE: el `core` no depende de ningún editor. Hoy lo usas con el gateway y el CLI; mañana tu IDE lo corre dentro de un `utilityProcess`.

```text
[1] CONTEXTO → [2] PLAN/REGLAS → [3] VALIDACIÓN → [4] TU APROBACIÓN → [5] COMMIT
 sin secretos   inyectadas en     determinista,    estándar o        pre-commit con
 ni archivos    cada tarea        con reintentos   reforzada         las mismas reglas
 prohibidos
                     Todo queda en la auditoría (cadena de hashes)
```

## Estructura

```text
src/
  core/        Librería pura (la reutiliza tu IDE)
    context-filter.ts   Punto 1: oculta .env/llaves y redacta secretos antes de enviar al modelo
    prompt.ts           Punto 2: directivas, reglas afectadas y formato JSON obligatorio
    proposal.ts         Punto 3: valida la respuesta (esquema, reglas, tests, riesgos, archivos)
    file-scan.ts        Secretos + patrones inseguros (misma lógica para IA y pre-commit)
    controls.ts         Catálogo de controles: XSS, cookies, DDoS, CSRF, headers, CORS, authz, SQLi, SSRF…
    apply.ts            Aplica propuestas aprobadas con respaldo, commit firmado por auditoría y rollback
    pipeline.ts         Flujo completo con reintentos + aprobación humana
    audit.ts            Bitácora solo-anexar con cadena de hashes
    history.ts          Historial estratégico y reporte
  adapters/    Keychain de macOS y proveedor Anthropic (URL fija en código)
  gateway/     API local (solo 127.0.0.1, token, protección DNS rebinding)
  cli/         guardian serve | run | pending | approve | reject | apply | rollback | policy | history | check-staged | audit-verify
example-project/.guardian/   Ejemplo de config, política y reglas BR
hooks/pre-commit             Hook de git
```

## Puesta en marcha

```bash
npm install
npm run build && npm link          # deja el comando "guardian" disponible

# Secretos en el Keychain (te pide el valor; no queda en el historial del shell)
security add-generic-password -s guardian -a anthropic_api_key -w
openssl rand -base64 32            # genera un token y luego guárdalo:
security add-generic-password -s guardian -a gateway_token -w

guardian serve --project ./example-project
```

En tus proyectos, copia `example-project/.guardian` a la raíz y ajusta las reglas y la política.

## Sin archivos .env

- `.guardian/secrets.map` solo tiene **referencias** (`DATABASE_URL = vault://proyecto/dev/database_url`) y se puede commitear.
- Los valores viven en el Keychain: `security add-generic-password -s guardian -a proyecto/dev/database_url -w`.
- `guardian run -- npm run dev` arranca tu app con esos secretos en memoria, sin escribir nada a disco.
- La IA no puede leer ni crear `.env`, y el pre-commit bloquea cualquier secreto en el código.

## API del gateway

Todas las llamadas llevan el header `x-guardian-token`.

| Método | Ruta | Uso |
|---|---|---|
| POST | `/v1/guardian/task` | `{ task, files: [{path, content}] }` → propuesta pendiente o rechazo con motivos |
| GET | `/v1/guardian/pending` | Propuestas esperando tu decisión |
| POST | `/v1/guardian/proposals/:id/approve` | `{ note? }` |
| POST | `/v1/guardian/proposals/:id/reject` | `{ note? }` |
| POST | `/v1/guardian/proposals/:id/apply` | `{ commit?: boolean }` → escribe los cambios (409 si Guardian lo bloquea) |
| POST | `/v1/guardian/proposals/:id/rollback` | `{ force?: boolean }` |
| GET | `/v1/guardian/policy` | Política, controles y reglas activas (para el panel de tu IDE) |
| GET | `/v1/guardian/history` | Historial estratégico (JSON, o `?format=markdown`) |
| GET | `/v1/guardian/audit/verify` | Verifica que nadie alteró la auditoría |

### Respuesta obligatoria del modelo

```json
{
  "plan": "...", "reasoning": "...", "businessImpact": "...",
  "rulesAffected": ["BR-014-LIMITES-TRANSACCION"],
  "securityRisks": [{ "risk": "...", "mitigation": "..." }],
  "changes": [{ "file": "src/...", "action": "modify", "content": "...", "explanation": "..." }],
  "tests": [{ "file": "...spec.ts", "covers": ["BR-014-LIMITES-TRANSACCION"] }],
  "securityChecklist": [{ "control": "SEC-COOKIE", "status": "cumple", "evidence": "..." }],
  "requiresApproval": true
}
```

Guardian la **rechaza y la devuelve al modelo con el motivo** si:
- no es JSON válido o no cumple el esquema;
- toca un archivo prohibido o usa una ruta con `..`;
- contiene secretos o patrones inseguros (`eval`, SQL interpolado, `innerHTML`, TLS desactivado, CORS abierto…);
- cambia código de una regla sin declararla en `rulesAffected`, o cita una regla que no existe;
- afecta una regla `high`/`critical` sin un test que la cubra;
- toca zonas sensibles sin análisis de riesgos.

- un control de seguridad que aplica no está en `securityChecklist`, o la IA marca como `no-aplica` uno que Guardian detectó en el código.

La aprobación pasa a **reforzada** si toca `approvalRequiredPaths`, reglas `high`/`critical` o hay un `riesgo-aceptado`.

## Controles de seguridad (se revisan siempre)

Definidos en `.guardian/policies/security.yaml` → `securityControls`. Ver con `guardian policy`.

| Control | Qué exige o bloquea automáticamente |
|---|---|
| SEC-INPUT | Siempre: validación estricta de toda entrada |
| SEC-XSS | Bloquea `innerHTML =`, `insertAdjacentHTML`, `dangerouslySetInnerHTML`, `bypassSecurityTrust*`, `document.write`, `v-html`, HTML con interpolación |
| SEC-COOKIE | Si se crea una cookie: **exige** `httpOnly: true`, `secure`, `sameSite strict/lax`. Bloquea `document.cookie =`, `sameSite: 'none'` y tokens en localStorage |
| SEC-CSRF | Rutas que cambian estado: token CSRF o SameSite strict + Origin |
| SEC-DDOS | Rutas: rate-limit, límites de body, paginación con máximo, timeouts, Cloudflare. Bloquea body ≥100mb, ReDoS y `take: query.limit` sin tope |
| SEC-HEADERS | Si se arranca la app (Nest/Express/Fastify): **exige** `helmet` |
| SEC-CORS | **Exige** lista de orígenes; bloquea `origin: '*'` y `origin: true` |
| SEC-AUTHZ | Controller de Nest sin `@UseGuards`/`@Public()` (o `// guardian: global-guard`) se rechaza |
| SEC-SQLI | Bloquea SQL interpolado/concatenado y `$queryRawUnsafe` |
| SEC-SSRF | Bloquea URLs salientes tomadas del request |
| SEC-UPLOAD | Subidas: **exige** límites de tamaño |
| SEC-ERRORS | Siempre: bloquea stack traces en respuestas y secretos en logs |
| SEC-SECRETS | Siempre: sin secretos en código ni `.env` |

Funciona en dos capas:
1. **Determinista:** `forbid` (prohibidos en todo archivo de código) y `requireWhenTriggered` (obligatorios cuando el control se detecta). Aplica a la IA *y* a tus commits.
2. **Checklist de la IA:** por cada control que aplica responde `cumple` / `no-aplica` / `riesgo-aceptado` con evidencia. Los riesgos aceptados quedan listados como **pendientes** en el historial.

Puedes agregar controles propios (p. ej. `SEC-PAGOS-WEBHOOK`) con el mismo formato.

## Aplicar y revertir

```bash
guardian pending                          # revisa plan, impacto, riesgos, controles
guardian approve <id> --note "revisado"
guardian apply <id> --commit              # escribe y crea commit con trailers de Guardian
guardian rollback <id>                    # restaura desde el respaldo
```

Antes de escribir, `apply`:
1. Verifica que la auditoría está íntegra, que la propuesta **no fue modificada** desde que se validó (hash) y que tu aprobación está registrada.
2. La vuelve a validar con las reglas y controles **actuales**.
3. Bloquea rutas fuera del proyecto, incluso a través de symlinks.
4. Respalda los originales en `.guardian/backups/<id>/`.
5. Con `--commit`, exige stage limpio, hace commit con `Guardian-Task`, `Guardian-Rules` y `Guardian-Audit-Head` (respaldo del hash fuera de la bitácora) y, si el pre-commit lo bloquea, **deshace todo**.

`rollback` se detiene si editaste a mano alguno de esos archivos después de aplicar (usa `--force` para sobrescribir). No reescribe el historial de git: deja los archivos listos para que hagas un commit de reversión.

## Historial estratégico

`guardian history` (o `GET /v1/guardian/history`) reconstruye a partir de la auditoría:
- **Qué se validó:** intentos, verificaciones que fallaron y cómo se corrigieron.
- **Qué sugirió la IA:** plan, razonamiento, riesgos y mitigaciones.
- **Impacto en el negocio:** reglas afectadas con su criticidad, más el `businessImpact`.
- **Tu decisión:** aprobado o rechazado, con tu nota.
- **Zonas fuera de las reglas:** carpetas cambiadas que ninguna regla cubre, con la sugerencia de crear una BR.
- Totales por regla y ranking de las verificaciones que más fallan.

## Pre-commit

```bash
cp hooks/pre-commit <tu-proyecto>/.git/hooks/pre-commit && chmod +x <tu-proyecto>/.git/hooks/pre-commit
```

Aplica las mismas verificaciones a tus propios cambios, y usa gitleaks como segunda barrera si lo tienes instalado.

## Límites honestos

- La detección de secretos por patrones es una primera barrera, no es infalible. Por eso existe la segunda capa con gitleaks.
- La cadena de hashes detecta ediciones, pero alguien con acceso total a tu máquina podría reescribirla entera. Si te importa, respalda el último hash (`guardian audit-verify`) fuera de la máquina.
- Los controles deterministas se basan en patrones: detectan los casos comunes en TS/JS/Nest/Express/Angular, no reemplazan una revisión ni un DAST. Para eso queda la segunda capa (checklist) y tu aprobación.
- Solo lee secretos del Keychain de macOS. Linux/Windows irán con libsecret/DPAPI.

## Próximos pasos

1. Modo proxy compatible con Claude Code (`ANTHROPIC_BASE_URL`): filtrar el contexto y escanear cada edición vía hooks.
2. Análisis de impacto por grafo de llamadas (TS Compiler API) y anotaciones `// @rule BR-XXX`.
3. Verificaciones a nivel proyecto (p. ej. que exista rate-limit global en `main.ts`) e integración con semgrep/osv-scanner.
4. Tu IDE (ver `docs/ide-sobre-guardian.md`).
