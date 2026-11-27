# Tu IDE sobre Guardian: diseño centrado en verificaciones

La idea no es otro editor con un chat de IA a un lado. Es un IDE donde **la unidad de trabajo es una propuesta verificada**, no un archivo. El editor de código existe, pero el centro de la interfaz es el flujo: tarea → plan → reglas → validación → aprobación → historial.

## Arquitectura

```text
Renderer (Angular zoneless + Signals, sandbox)
  ├─ Mesa de tareas: lo que pediste, en qué punto de control está cada cosa
  ├─ Revisor de propuestas: diff + reglas afectadas + riesgos + businessImpact
  ├─ Mapa de reglas: BR-XXX ↔ archivos ↔ tests ↔ cobertura
  ├─ Historial estratégico: decisiones, fallos frecuentes, zonas sin reglas
  └─ Editor (Monaco/CM6): con decoraciones por regla y por violación
        │ contextBridge (IPC tipado)
Main process: ventanas, menús, ciclo de vida
        │ utilityProcess.fork() + MessagePort
Utility processes
  ├─ guardian-core (este repositorio): pipeline, validadores, auditoría
  ├─ Proveedor IA (adapter, API key solo aquí, leída del Keychain)
  ├─ LSP/terminal (node-pty): la terminal del agente con sandbox y sin secretos
  └─ Watcher: ejecuta scanFile en cada guardado, también para tus cambios manuales
```

## Qué lo hace distinto en diseño

- **Panel de verificación permanente** en lugar del explorador como protagonista. Cada archivo muestra a qué regla pertenece, su criticidad y si está "fuera de reglas".
- **Las propuestas se revisan como pull requests:** a la izquierda el razonamiento y el impacto en el negocio, a la derecha el diff. Aprobar o rechazar exige una nota.
- **Semáforo por punto de control** (contexto · plan · validación · aprobación · commit) visible en todo momento.
- **Tablero de controles de seguridad:** XSS, cookies, DDoS, CSRF, headers… en verde/rojo por archivo, con los riesgos aceptados pendientes siempre visibles (datos de `GET /v1/guardian/policy` e historial).
- **El historial como tablero:** reglas con más cambios, verificaciones que más fallan y zonas sin reglas, con un botón para "crear regla BR desde aquí".
- **Decoraciones en el editor:** subrayado en líneas con violaciones y en el margen el ID de la regla que implementa ese código.

## Fases

1. Shell Electron + Angular con el core de Guardian en un utilityProcess y el revisor de propuestas (sin editor propio todavía; abre los archivos en tu editor actual).
2. Mapa de reglas e historial como vistas principales.
3. Editor Monaco con decoraciones por regla y validación al guardar.
4. Terminal del agente aislada y LSP.
