// GENERADO por scripts/business-templates.mjs desde .guardian/templates/negocios.yaml. No editar a mano.
export interface FlowStep { id: string; title: string }
export interface BusinessTemplate { id: string; icon: string; title: string; summary: string; recurso?: string; sections: Record<string, string | string[]> }

export const FLOW: readonly FlowStep[] = [
  {
    "id": "objetivo",
    "title": "Objetivo"
  },
  {
    "id": "usuarios",
    "title": "Usuarios y roles"
  },
  {
    "id": "reglas",
    "title": "Reglas de negocio"
  },
  {
    "id": "datos",
    "title": "Datos principales"
  },
  {
    "id": "estados",
    "title": "Máquina de estados"
  },
  {
    "id": "seguridad",
    "title": "Seguridad"
  },
  {
    "id": "perimetro",
    "title": "Perímetro y clientes (web / móvil)"
  },
  {
    "id": "secretos",
    "title": "Secretos y llaves"
  },
  {
    "id": "auditoria",
    "title": "Auditoría"
  },
  {
    "id": "diseno",
    "title": "Diseño y experiencia"
  },
  {
    "id": "entregables",
    "title": "Entregables"
  },
  {
    "id": "pruebas",
    "title": "Pruebas de endpoints (Guardian las verifica)"
  },
  {
    "id": "produccion",
    "title": "Pase a producción"
  },
  {
    "id": "aceptacion",
    "title": "Criterios de aceptación"
  }
];

export const DEFAULTS = {
  "stack": "Angular (zoneless + Signals) · NestJS · PostgreSQL con Drizzle · Docker",
  "parameters": {
    "plataforma": [
      "Web y móvil (mismo código)",
      "Solo web",
      "Solo móvil",
      "Solo API"
    ],
    "alcance": [
      "MVP funcional",
      "Listo para producción"
    ],
    "recurso": "Pedido (Order)"
  },
  "secciones": {
    "estados": [
      "Define los estados de {recurso} y sus transiciones permitidas en una tabla; una transición inválida responde 409.",
      "Cada transición registra quién la hizo y por qué (regla BR-… aplicada)."
    ],
    "seguridad": [
      "Validación estricta de toda entrada (DTO con whitelist o zod) y errores genéricos al cliente.",
      "Autorización por recurso en cada endpoint (evitar IDOR/BOLA); guards por defecto y @Public() explícito.",
      "Rate-limit en endpoints públicos y sensibles; sin secretos en el código (vault://).",
      "POST que crean {recurso} aceptan Idempotency-Key (clave + hash del cuerpo, TTL 24 h; cuerpo distinto → 409).",
      "Actualizaciones con concurrencia optimista (campo version o If-Match → 409/412 si no coincide)."
    ],
    "perimetro": [
      "Endpoints accesibles solo desde los dominios establecidos (Host/Origin allowlist) detrás de Cloudflare con header de borde.",
      "Web: CORS con orígenes exactos; refresh token en cookie __Host- httpOnly, secure, sameSite strict.",
      "Móvil (Capacitor): sin CORS de navegador; refresh token en almacenamiento seguro del sistema (Keychain/Keystore) y header Authorization.",
      "Anti-abuso: rate-limit por IP y por usuario, límite de tamaño de cuerpo y timeouts."
    ],
    "secretos": [
      "Ningún secreto en .env ni en el código: se resuelven desde vault:// (Keychain / Docker secrets) con guardian run.",
      "JWT firmado con algoritmo fijo (ES256/EdDSA) y kid; dos llaves activas para rotar sin cortar sesiones.",
      "Refresh tokens rotados en cada uso, guardados como hash; reutilización detectada → revocar la familia y la sesión."
    ],
    "auditoria": [
      "Cada escritura registra actor, requestId, regla de negocio aplicada, diff saneado antes/después y resultado.",
      "La auditoría es append-only y enmascara secretos y PII."
    ],
    "entregables": [
      "Cliente Angular: servicio tipado + store con Signals, respuestas { data, error, meta } y refresh silencioso.",
      "Dockerfile con healthcheck y servicio en docker-compose."
    ],
    "pruebas": [
      "Una prueba e2e por CADA endpoint que haga la petición real (supertest o inject) y verifique estado y cuerpo.",
      "Por cada endpoint protegido, un caso sin credenciales que espere 401 y uno con otro usuario que espere 403.",
      "Pruebas de idempotencia (misma clave → misma respuesta) y de conflicto de versión (409).",
      "En tests[].covers declara cada endpoint como \"MÉTODO /ruta\"; Guardian comprueba que la prueba lo llama."
    ],
    "produccion": [
      "Eliminación de cuenta: DELETE /users/me (o /account) que elimina o anonimiza los datos personales, pide confirmación, revoca sesiones y queda en el historial; pantalla \"Eliminar mi cuenta\".",
      "Historial de cambios append-only (actor, acción, entidad, diff saneado, requestId, fecha) escrito en cada creación, cambio y borrado.",
      "Login, registro y recuperación con Cloudflare Turnstile (o reCAPTCHA): widget en el cliente y verificación en el servidor con siteverify; la clave secreta la inyecta guardian run (nunca .env).",
      "Producción detrás de Cloudflare: proxy activo, SSL Full (strict), WAF y rate-limit, túnel cloudflared o allowlist de IPs de Cloudflare, cabecera de borde verificada.",
      "PWA instalable: manifest.webmanifest (name, short_name, start_url, display standalone, colores, íconos 192/512 y maskable) enlazado en index.html, favicon y apple-touch-icon 180.",
      "Íconos y splash para Android/iOS con @capacitor/assets (assets/icon-only.png 1024) y build/icon.png 1024 para escritorio.",
      "Pasa guardian release-check antes de desplegar."
    ],
    "aceptacion": [
      "Pasa todas las verificaciones de Guardian (seguridad, endpoints probados, reglas de negocio y diseño).",
      "Incluye pruebas que cubren las reglas de negocio críticas."
    ]
  }
} as const;

export const TEMPLATES: readonly BusinessTemplate[] = [
  {
    "id": "api",
    "icon": "code",
    "recurso": "Pedido (Order)",
    "title": "API REST segura",
    "summary": "Endpoints con estados, idempotencia y pruebas",
    "sections": {
      "objetivo": "Construir la API REST /v1 de {recurso} con autenticación JWT de corta duración, máquina de estados, idempotencia y documentación OpenAPI.",
      "usuarios": [
        "Administrador: gestiona todos los {recurso}",
        "Cliente web y móvil: crea y consulta solo sus propios {recurso}"
      ],
      "reglas": [
        "Cada cliente solo accede a sus propios {recurso} (propietario en cada consulta).",
        "Las operaciones de escritura quedan auditadas (quién, qué, cuándo, regla aplicada).",
        "Versionado de la API en la ruta (/v1)."
      ],
      "datos": [
        "Usuario (id, email, rol)",
        "{recurso} (id, propietario, estado, version, createdAt, updatedAt)",
        "Clave de idempotencia (clave, hash del cuerpo, respuesta, expira)",
        "Registro de auditoría"
      ],
      "estados": [
        "borrador → confirmado → completado; borrador/confirmado → cancelado. Cualquier otra transición: 409."
      ],
      "seguridad": [
        "Access token de 15 min; refresh rotativo con detección de reutilización."
      ],
      "diseno": [
        "Respuestas JSON consistentes: { data, error, meta }.",
        "Paginación por cursor con límite máximo de 100."
      ],
      "entregables": [
        "Módulo NestJS: controlador, servicio, DTOs y guard de propietario",
        "Migración Drizzle",
        "Especificación OpenAPI",
        "Pruebas e2e de cada endpoint"
      ],
      "aceptacion": [
        "GET/POST/PATCH/DELETE de {recurso} con paginación y filtros.",
        "401 sin token, 403 con otro usuario, 409 con versión vieja o transición inválida."
      ]
    }
  },
  {
    "id": "ecommerce",
    "icon": "cart",
    "recurso": "Pedido",
    "title": "E-commerce",
    "summary": "Catálogo, carrito, checkout y pedidos",
    "sections": {
      "objetivo": "Tienda en línea con catálogo, carrito, checkout con pasarela de pago y seguimiento de pedidos.",
      "usuarios": [
        "Cliente: compra y ve sus pedidos",
        "Administrador: gestiona productos, inventario y pedidos"
      ],
      "reglas": [
        "No se puede vender sin inventario disponible; el stock se reserva al iniciar el checkout y se libera a los 15 minutos.",
        "El precio y los impuestos se calculan SIEMPRE en el servidor.",
        "Un pedido pagado no se puede editar; solo cancelar con reembolso.",
        "El webhook de pago es la única fuente de verdad del estado del pago."
      ],
      "datos": [
        "Producto (sku, precio, stock, imágenes)",
        "Carrito e ítems",
        "Pedido (estado, totales, dirección)",
        "Pago (proveedor, referencia, estado)"
      ],
      "seguridad": [
        "Verificar la firma del webhook de pago e idempotencia por referencia.",
        "Nunca almacenar datos de tarjeta (usar la pasarela)."
      ],
      "diseno": [
        "Cards de producto según .guardian/design/cards/.",
        "Checkout en pasos claros; carrito accesible desde el menú inferior en móvil."
      ],
      "entregables": [
        "Catálogo con búsqueda y filtros",
        "Carrito y checkout",
        "Panel de pedidos",
        "Pruebas de las reglas de inventario y pago"
      ],
      "aceptacion": [
        "Dos compras simultáneas del último artículo: solo una se completa.",
        "Un webhook repetido no duplica el pedido."
      ]
    }
  },
  {
    "id": "barberia",
    "icon": "scissors",
    "recurso": "Cita",
    "title": "Barbería",
    "summary": "Reservas de citas, barberos y servicios",
    "sections": {
      "objetivo": "App de reservas para una barbería: el cliente elige servicio, barbero y horario disponible; la barbería gestiona la agenda.",
      "usuarios": [
        "Cliente: reserva, reprograma y cancela",
        "Barbero: ve su agenda",
        "Dueño: gestiona servicios, horarios y precios"
      ],
      "reglas": [
        "No puede haber dos citas para el mismo barbero en el mismo intervalo.",
        "La duración del servicio define el bloque de tiempo reservado.",
        "Cancelación sin costo hasta 2 horas antes; después queda registrada como ausencia.",
        "Recordatorio por WhatsApp o correo 24 h y 1 h antes de la cita.",
        "Horario en la zona America/Santo_Domingo."
      ],
      "datos": [
        "Servicio (nombre, duración, precio)",
        "Barbero (horario, días libres)",
        "Cita (cliente, barbero, servicio, inicio, estado)",
        "Cliente (nombre, teléfono)"
      ],
      "seguridad": [
        "Verificación del teléfono con código antes de confirmar la primera cita.",
        "Rate-limit en la creación de citas para evitar reservas falsas."
      ],
      "diseno": [
        "Flujo tipo app: servicio → barbero → fecha/hora → confirmar.",
        "Selección de servicios con tarjetas según .guardian/design/selection/."
      ],
      "entregables": [
        "Pantallas de reserva (web y móvil)",
        "Agenda del barbero",
        "Panel del dueño",
        "Recordatorios programados"
      ],
      "aceptacion": [
        "Dos clientes no pueden tomar el mismo horario.",
        "Las horas fuera del horario del barbero no se ofrecen."
      ]
    }
  },
  {
    "id": "restaurante",
    "icon": "bag",
    "recurso": "Pedido de comida",
    "title": "Restaurante y delivery",
    "summary": "Menú, pedidos en línea y seguimiento",
    "sections": {
      "objetivo": "Pedidos en línea para un restaurante: menú con modificadores, pedido para recoger o delivery y estado en tiempo real.",
      "usuarios": [
        "Cliente",
        "Cocina: ve y cambia el estado de pedidos",
        "Repartidor",
        "Administrador"
      ],
      "reglas": [
        "Solo se aceptan pedidos dentro del horario y de la zona de cobertura.",
        "Monto mínimo para delivery y costo de envío por zona.",
        "El pedido pasa por estados fijos: recibido → en cocina → listo → en camino → entregado."
      ],
      "datos": [
        "Plato (precio, modificadores, disponibilidad)",
        "Pedido e ítems",
        "Zona de entrega",
        "Repartidor"
      ],
      "seguridad": [
        "Totales calculados en el servidor.",
        "Datos de dirección visibles solo para el repartidor asignado."
      ],
      "diseno": [
        "Menú con cards y categorías en carrusel según .guardian/design/slideshow/.",
        "Seguimiento del pedido con línea de tiempo."
      ],
      "entregables": [
        "Menú y carrito",
        "Pantalla de cocina",
        "Seguimiento para el cliente",
        "Panel de administración"
      ],
      "aceptacion": [
        "Fuera de horario no se puede pagar.",
        "Cambiar un estado notifica al cliente."
      ]
    }
  },
  {
    "id": "clinica",
    "icon": "heart",
    "recurso": "Cita médica",
    "title": "Clínica y pacientes",
    "summary": "Citas médicas, historial y privacidad",
    "sections": {
      "objetivo": "Gestión de pacientes y citas para una clínica, con historial clínico protegido.",
      "usuarios": [
        "Paciente",
        "Médico",
        "Recepción",
        "Administrador"
      ],
      "reglas": [
        "Solo el médico tratante y el paciente ven el historial clínico.",
        "Cada acceso al historial queda auditado.",
        "Las citas respetan la disponibilidad de cada médico."
      ],
      "datos": [
        "Paciente",
        "Médico y especialidad",
        "Cita",
        "Nota clínica (cifrada)",
        "Registro de acceso"
      ],
      "seguridad": [
        "Cifrado de notas clínicas en la base de datos.",
        "MFA obligatorio para personal médico."
      ],
      "diseno": [
        "Interfaz sobria y legible; tamaño de texto base 16px."
      ],
      "entregables": [
        "Agenda",
        "Ficha del paciente",
        "Historial con auditoría",
        "Pruebas de permisos"
      ],
      "aceptacion": [
        "Un médico no tratante recibe 403 al abrir un historial.",
        "Cada lectura del historial queda registrada."
      ]
    }
  },
  {
    "id": "escuela",
    "icon": "book",
    "recurso": "Calificación",
    "title": "Escuela",
    "summary": "Estudiantes, calificaciones y padres",
    "sections": {
      "objetivo": "Gestión escolar: estudiantes, cursos, calificaciones y comunicación con padres.",
      "usuarios": [
        "Administrador",
        "Docente",
        "Estudiante",
        "Padre o tutor"
      ],
      "reglas": [
        "Un docente solo califica en sus cursos asignados.",
        "Las calificaciones publicadas solo se corrigen con justificación registrada.",
        "Los padres solo ven a sus hijos."
      ],
      "datos": [
        "Estudiante",
        "Curso y sección",
        "Período",
        "Calificación",
        "Tutor"
      ],
      "seguridad": [
        "Datos de menores con acceso mínimo y auditoría."
      ],
      "diseno": [
        "Boletín legible e imprimible; vista móvil para padres con menú inferior."
      ],
      "entregables": [
        "Gestión de cursos",
        "Registro de calificaciones",
        "Portal de padres",
        "Pruebas de permisos"
      ],
      "aceptacion": [
        "Un padre no puede ver a otro estudiante.",
        "Toda corrección de nota deja rastro."
      ]
    }
  }
];
