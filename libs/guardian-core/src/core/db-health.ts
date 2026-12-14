import type { DataModel, DataTable } from './data-model.js';

/**
 * Revisión de rendimiento y arquitectura de la base de datos, leyendo el esquema de Drizzle y las
 * migraciones SQL (sin conectarse a la base). Cada hallazgo trae el encargo para corregirlo.
 */
export type DbLevel = 'alta' | 'media' | 'baja';

export interface DbFinding {
  id: string;
  level: DbLevel;
  /** Rendimiento, integridad, seguridad o mantenimiento. */
  area: 'rendimiento' | 'integridad' | 'seguridad' | 'mantenimiento';
  title: string;
  detail: string;
  /** Tablas u objetos afectados. */
  objects: string[];
  /** Encargo para la IA (Guardian lo revisa como cualquier otro). */
  task: string;
}

export interface DbHealth {
  score: number;
  findings: DbFinding[];
  /** Lo que el esquema ya hace bien (para no proponer lo que existe). */
  strengths: string[];
}

const MONEY = /(^|_)(monto|montos|precio|precios|total|subtotal|importe|saldo|tarifa|costo|coste|comision|pago|cobro|amount|price|balance|fee|cost|salary|salario)(_|$)/i;
/** Pares de nombres que suelen ser la misma tabla en dos idiomas o en singular/plural. */
const TWINS: [string, string][] = [
  ['users', 'usuarios'],
  ['user', 'usuario'],
  ['sessions', 'sesiones'],
  ['accounts', 'cuentas'],
  ['payments', 'pagos'],
  ['orders', 'pedidos'],
  ['orders', 'ordenes'],
  ['products', 'productos'],
  ['customers', 'clientes'],
  ['companies', 'empresas'],
  ['tenants', 'empresas'],
  ['audit_log', 'auditoria'],
  ['audit_logs', 'auditoria'],
  ['bookings', 'reservas'],
  ['reviews', 'resenas'],
  ['services', 'servicios'],
  ['invoices', 'facturas'],
  ['roles', 'perfiles'],
  ['permissions', 'permisos'],
  ['notifications', 'notificaciones'],
  ['messages', 'mensajes'],
];

const WEIGHT: Record<DbLevel, number> = { alta: 12, media: 5, baja: 2 };

function covered(t: DataTable, columns: string[]): boolean {
  const set = new Set(columns);
  const pk = t.columns.filter((c) => c.pk).map((c) => c.name);
  const candidates = [pk, ...t.indexes.filter((i) => !i.where).map((i) => i.columns), ...t.columns.filter((c) => c.unique).map((c) => [c.name])];
  // Un índice cubre la FK si sus primeras columnas son exactamente las de la FK (en cualquier orden).
  return candidates.some((cols) => cols.length >= columns.length && cols.slice(0, columns.length).every((c) => set.has(c)));
}

export interface DbHealthOptions {
  /** Lee una migración (para detectar copias idénticas). */
  readFile?: (file: string) => string | undefined;
}

/** SQL sin comentarios ni espacios: dos migraciones con el mismo cuerpo son la misma. */
function sqlBody(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => l.replace(/--.*$/, '').trim())
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
}

export function databaseHealth(model: DataModel, opts: DbHealthOptions = {}): DbHealth {
  const findings: DbFinding[] = [];
  const strengths: string[] = [];
  const add = (f: DbFinding) => findings.push(f);
  const hasMigrations = !!model.migrations?.length;
  const sqlTables = new Set(model.tables.filter((t) => t.defined?.includes('sql')).map((t) => t.name));
  const names = new Set(model.tables.map((t) => t.name));
  const multiTenant = model.tables.some((t) => t.columns.some((c) => /^tenant_?id$/i.test(c.name)));
  const usesUpdatedTrigger = (model.triggers ?? []).some((tr) => tr.events.includes('UPDATE') && tr.timing === 'BEFORE');

  // Definiciones repetidas, agrupadas por el archivo que sobra (un archivo viejo suele duplicar varias).
  const dupFiles = new Map<string, { tables: string[]; keep: string[] }>();
  for (const t of model.tables)
    for (const d of t.duplicates ?? []) {
      const file = d.replace(/:\d+$/, '');
      const g = dupFiles.get(file) ?? { tables: [], keep: [] };
      g.tables.push(t.name);
      g.keep.push(`${t.file}:${t.line}`);
      dupFiles.set(file, g);
    }
  for (const [file, g] of dupFiles) {
    const keepFiles = [...new Set(g.keep.map((k) => k.replace(/:\d+$/, '')))];
    add({
      id: `duplicada-drizzle:${file}`,
      level: 'alta',
      area: 'mantenimiento',
      title: g.tables.length > 1 ? `${file.split('/').pop()} vuelve a definir ${g.tables.length} tablas` : `«${g.tables[0]}» está definida dos veces en Drizzle`,
      detail: `${g.tables.join(', ')} ya están en ${keepFiles.join(', ')}. Dos fuentes de verdad divergen y el código tipa contra columnas o índices que la base no tiene.`,
      objects: g.tables,
      task: `Deja una sola definición en Drizzle de ${g.tables.join(', ')}: la de ${keepFiles.join(', ')}. Quita esas tablas de ${file} (o conviértelo en un barril que reexporte desde ${keepFiles.join(', ')}) y actualiza los imports.`,
    });
  }
  // Tablas del código que ninguna migración crea, agrupadas por archivo.
  if (hasMigrations) {
    const missing = new Map<string, DataTable[]>();
    for (const t of model.tables) if (t.defined?.includes('drizzle') && !sqlTables.has(t.name)) missing.set(t.file, [...(missing.get(t.file) ?? []), t]);
    for (const [file, list] of missing) {
      const ns = list.map((t) => t.name);
      add({
        id: `sin-migracion:${file}`,
        level: 'alta',
        area: 'integridad',
        title: ns.length > 1 ? `${ns.length} tablas del código no existen en la base: ${ns.join(', ')}` : `«${ns[0]}» no existe en ninguna migración`,
        detail: `Definidas en ${file}, pero ninguna migración las crea: las consultas contra ellas fallan en la base real.`,
        objects: ns,
        task: `Las tablas ${ns.join(', ')} (${file}) no las crea ninguna migración. Si duplican tablas existentes, cambia el código que las usa a las tablas reales y borra estas definiciones; si son nuevas, crea su migración SQL versionada con claves, índices y CHECK${multiTenant ? ', tenant_id y RLS' : ''}.`,
      });
    }
  }

  for (const t of model.tables) {
    const where = `${t.file}:${t.line}`;
    if (!t.columns.some((c) => c.pk))
      add({ id: `sin-pk:${t.name}`, level: 'alta', area: 'integridad', title: `«${t.name}» no tiene clave primaria`, detail: 'Sin clave primaria no hay forma fiable de identificar filas, replicar ni actualizar una sola.', objects: [t.name], task: `Añade a la tabla ${t.name} una clave primaria bigint generated always as identity (y public_id uuid si se expone fuera).` });

    const fks = t.foreignKeys?.length ? t.foreignKeys.map((f) => ({ columns: f.columns, table: f.table })) : t.columns.filter((c) => c.references).map((c) => ({ columns: [c.name], table: c.references!.table }));
    for (const fk of fks) {
      if (!names.has(fk.table))
        add({ id: `fk-huerfana:${t.name}:${fk.columns.join(',')}`, level: 'alta', area: 'integridad', title: `«${t.name}» apunta a una tabla que no existe (${fk.table})`, detail: `La clave foránea (${fk.columns.join(', ')}) → ${fk.table} no tiene destino en el esquema.`, objects: [t.name, fk.table], task: `Corrige la clave foránea (${fk.columns.join(', ')}) de ${t.name}: la tabla ${fk.table} no existe en el esquema ni en las migraciones.` });
      if (!covered(t, fk.columns))
        add({
          id: `fk-sin-indice:${t.name}:${fk.columns.join(',')}`,
          level: 'media',
          area: 'rendimiento',
          title: `Clave foránea sin índice: ${t.name}(${fk.columns.join(', ')})`,
          detail: 'PostgreSQL no indexa el lado que referencia: los JOIN y los borrados en la tabla padre recorren toda la tabla.',
          objects: [t.name],
          task: `Crea en una migración nueva el índice ix_${t.name}_${fk.columns.join('_')} ON ${t.name} (${fk.columns.join(', ')}) y refléjalo en el esquema de Drizzle. Usa CREATE INDEX CONCURRENTLY si la tabla ya tiene datos.`,
        });
    }

    for (const c of t.columns) {
      if (c.type === 'timestamp') add({ id: `fecha-sin-zona:${t.name}.${c.name}`, level: 'media', area: 'integridad', title: `Fecha sin zona horaria: ${t.name}.${c.name}`, detail: 'timestamp sin zona guarda la hora local del servidor: al cambiar de servidor o de horario las fechas se corren.', objects: [t.name], task: `Cambia ${t.name}.${c.name} a timestamptz (ALTER COLUMN … TYPE timestamptz USING ${c.name} AT TIME ZONE 'UTC') en una migración y en Drizzle (withTimezone: true).` });
      if (/^(real|double precision|float|float4|float8)$/.test(c.type) && MONEY.test(c.name))
        add({ id: `dinero-flotante:${t.name}.${c.name}`, level: 'alta', area: 'integridad', title: `Monto en coma flotante: ${t.name}.${c.name}`, detail: `${c.type} pierde centavos en sumas y redondeos.`, objects: [t.name], task: `Cambia ${t.name}.${c.name} a numeric(14,2) (o bigint en centavos) en una migración y en Drizzle; ajusta los cálculos para no usar Number en montos.` });
      if (c.type === 'json') add({ id: `json:${t.name}.${c.name}`, level: 'baja', area: 'rendimiento', title: `json en vez de jsonb: ${t.name}.${c.name}`, detail: 'json no admite índices GIN y se vuelve a analizar en cada lectura.', objects: [t.name], task: `Cambia ${t.name}.${c.name} a jsonb en una migración y en Drizzle.` });
      if (/^(big|small)?serial$/.test(c.type)) add({ id: `serial:${t.name}.${c.name}`, level: 'baja', area: 'mantenimiento', title: `serial heredado: ${t.name}.${c.name}`, detail: 'Las columnas identity son el estándar actual (permisos y secuencias más simples).', objects: [t.name], task: `Convierte ${t.name}.${c.name} en bigint generated always as identity.` });
    }

    const hasTenant = t.columns.some((c) => /^tenant_?id$/i.test(c.name));
    if (hasMigrations && t.defined?.includes('sql')) {
      if (hasTenant && !t.rls?.enabled)
        add({ id: `sin-rls:${t.name}`, level: 'alta', area: 'seguridad', title: `«${t.name}» tiene tenant_id pero no RLS`, detail: 'Sin Row Level Security, un error en un WHERE muestra datos de otra empresa.', objects: [t.name], task: `En una migración: ALTER TABLE ${t.name} ENABLE ROW LEVEL SECURITY; ALTER TABLE ${t.name} FORCE ROW LEVEL SECURITY; y la política de aislamiento por tenant_id = current_setting('app.tenant_id', true)::bigint (USING y WITH CHECK).` });
      else if (t.rls?.enabled && !t.rls.forced)
        add({ id: `rls-sin-force:${t.name}`, level: 'media', area: 'seguridad', title: `RLS sin FORCE en «${t.name}»`, detail: 'El dueño de la tabla (a menudo el usuario de la API) se salta las políticas si no se usa FORCE.', objects: [t.name], task: `Añade ALTER TABLE ${t.name} FORCE ROW LEVEL SECURITY en una migración.` });
      if (t.rls?.enabled && !(t.policies ?? []).length)
        add({ id: `rls-sin-politicas:${t.name}`, level: 'media', area: 'seguridad', title: `RLS activo sin políticas en «${t.name}»`, detail: 'Nadie (salvo el superusuario) puede leer ni escribir la tabla.', objects: [t.name], task: `Define las políticas de ${t.name} (lectura y escritura por tenant y rol) en una migración.` });
      const hasUpdated = t.columns.some((c) => c.name === 'updated_at');
      if (hasUpdated && usesUpdatedTrigger && !(t.triggers ?? []).some((tr) => tr.events.includes('UPDATE')))
        add({ id: `updated-sin-trigger:${t.name}`, level: 'baja', area: 'integridad', title: `updated_at sin trigger en «${t.name}»`, detail: 'El resto de tablas lo actualiza con un trigger; aquí depende de que la aplicación lo recuerde.', objects: [t.name], task: `Crea el trigger BEFORE UPDATE de ${t.name} que ejecute la función set_updated_at() existente.` });
    }
    for (const p of t.policies ?? []) {
      const open = /^\s*\(?\s*true\s*\)?\s*$/i.test(p.using ?? '') || /^\s*\(?\s*true\s*\)?\s*$/i.test(p.withCheck ?? '');
      if (open && p.permissive && (!p.roles || /\bpublic\b/i.test(p.roles)))
        add({ id: `politica-abierta:${t.name}.${p.name}`, level: 'alta', area: 'seguridad', title: `Política abierta en «${t.name}»: ${p.name}`, detail: 'USING (true) permisiva para todos los roles: anula el aislamiento de las demás políticas (se combinan con OR).', objects: [t.name], task: `Restringe la política ${p.name} de ${t.name} a un rol dedicado (TO …) o reemplaza USING (true) por la condición de tenant.` });
    }
    // Índices repetidos: mismas columnas y misma condición.
    const seen = new Map<string, string>();
    for (const ix of t.indexes) {
      const key = `${ix.columns.join(',')}|${ix.where ?? ''}|${ix.method ?? ''}`;
      const prev = seen.get(key);
      if (prev && prev !== ix.name)
        add({ id: `indice-repetido:${t.name}.${ix.name}`, level: 'baja', area: 'rendimiento', title: `Índices repetidos en «${t.name}»: ${prev} y ${ix.name}`, detail: 'Cada índice extra encarece las escrituras sin acelerar ninguna consulta.', objects: [t.name], task: `Elimina el índice repetido ${ix.name} de ${t.name} (igual a ${prev}) en una migración y en Drizzle.` });
      else seen.set(key, ix.name);
    }
  }

  // Tablas gemelas (otro idioma o singular/plural): suelen ser restos de una versión anterior.
  const twins = TWINS.filter(([a, b]) => names.has(a) && names.has(b));
  if (twins.length)
    add({
      id: 'gemelas',
      level: 'media',
      area: 'mantenimiento',
      title: twins.length > 1 ? `${twins.length} pares de tablas parecen la misma: ${twins.map(([a, b]) => `${a}/${b}`).join(', ')}` : `«${twins[0]![0]}» y «${twins[0]![1]}» parecen la misma tabla`,
      detail: 'Dos tablas para el mismo concepto reparten los datos y el código termina usando la equivocada.',
      objects: twins.flat(),
      task: `Revisa si ${twins.map(([a, b]) => `${a} y ${b}`).join('; ')} son la misma entidad. Si lo son, deja la que crean las migraciones, migra el código que usa la otra y elimínala del esquema.`,
    });

  for (const r of model.roles ?? []) {
    if (r.bypassRls || r.superuser)
      add({ id: `rol-privilegiado:${r.name}`, level: 'alta', area: 'seguridad', title: `El rol «${r.name}» ${r.superuser ? 'es superusuario' : 'se salta RLS'}`, detail: `Creado en ${r.file}: cualquier conexión con este rol ve los datos de todas las empresas.`, objects: [r.name], task: `Quita ${r.superuser ? 'SUPERUSER' : 'BYPASSRLS'} al rol ${r.name} (ALTER ROLE … NO${r.superuser ? 'SUPERUSER' : 'BYPASSRLS'}) y usa funciones SECURITY DEFINER acotadas para lo que necesite.` });
  }
  for (const fn of model.routines ?? []) {
    if (fn.security === 'definer' && !fn.searchPath)
      add({ id: `definer-sin-search-path:${fn.name}`, level: 'alta', area: 'seguridad', title: `Función SECURITY DEFINER sin search_path: ${fn.name}`, detail: 'Un usuario puede crear objetos con el mismo nombre en otro esquema y ejecutarlos con los privilegios del dueño.', objects: [fn.name], task: `Añade SET search_path = pg_catalog, public a la función ${fn.name} (${fn.file}:${fn.line}) en una migración nueva (CREATE OR REPLACE).` });
  }
  // Migraciones de una MISMA carpeta (cada carpeta la aplica su propio comando):
  //  - copias: el mismo SQL en dos archivos (p. ej. un «renombre» que creó el nuevo y no borró el viejo);
  //  - números repetidos: el orden de aplicación depende del nombre.
  const byDir = new Map<string, string[]>();
  for (const f of model.migrations ?? []) {
    if (!/(?:^|\/)\d{3,}[_-][^/]*\.sql$/.test(f)) continue;
    const dir = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '.';
    byDir.set(dir, [...(byDir.get(dir) ?? []), f]);
  }
  const name = (f: string) => f.split('/').pop()!;
  const num = (f: string) => /^(\d{3,})[_-]/.exec(name(f))![1]!;
  for (const [dir, files] of byDir) {
    files.sort((a, b) => name(a).localeCompare(name(b)));
    const copies = new Set<string>();
    if (opts.readFile) {
      const bodies = new Map<string, string[]>();
      for (const f of files) {
        const body = sqlBody(opts.readFile(f) ?? '');
        if (body.length > 20) bodies.set(body, [...(bodies.get(body) ?? []), f]);
      }
      for (const list of bodies.values()) {
        if (list.length < 2) continue;
        // Se conserva la de número menor (la que ya pudo aplicarse); las demás sobran.
        const [keep, ...extra] = list;
        for (const e of extra) copies.add(e);
        add({
          id: `migracion-copiada:${dir}:${name(keep!)}`,
          level: 'media',
          area: 'mantenimiento',
          title: `${extra.length === 1 ? 'Una migración es copia' : `${extra.length} migraciones son copias`} de ${name(keep!)}`,
          detail: `${extra.map(name).join(', ')} ${extra.length === 1 ? 'tiene' : 'tienen'} el mismo SQL que ${name(keep!)} (en ${dir}/). Suele ser un «renombre» que creó el archivo nuevo sin borrar el original: se aplicaría dos veces.`,
          objects: [keep!, ...extra],
          task: `En ${dir}/ borra ${extra.map(name).join(', ')} (action "delete"): ${extra.length === 1 ? 'es una copia exacta' : 'son copias exactas'} de ${name(keep!)}, que se conserva. No crees archivos nuevos ni cambies ${name(keep!)}.`,
        });
      }
    }
    const byNumber = new Map<string, string[]>();
    for (const f of files) if (!copies.has(f)) byNumber.set(num(f), [...(byNumber.get(num(f)) ?? []), f]);
    const used = new Set(files.filter((f) => !copies.has(f)).map(num));
    const width = Math.max(...files.map((f) => num(f).length));
    let next = Math.max(...[...used].map(Number)) + 1;
    for (const [n, list] of byNumber) {
      if (list.length < 2) continue;
      // La primera (orden alfabético) conserva el número; las demás van a los siguientes libres.
      const [, ...moved] = list;
      const plan = moved.map((f) => {
        while (used.has(String(next).padStart(width, '0'))) next++;
        const to = `${String(next).padStart(width, '0')}${name(f).slice(n.length)}`;
        used.add(String(next).padStart(width, '0'));
        return { from: name(f), to };
      });
      add({
        id: `migracion-repetida:${dir}:${n}`,
        level: 'media',
        area: 'mantenimiento',
        title: `${list.length} migraciones con el número ${n}`,
        detail: `${list.map(name).join(', ')} (en ${dir}/): el orden de aplicación queda al azar del nombre y otra máquina puede aplicarlas distinto.`,
        objects: list,
        task: [
          `En ${dir}/ renombra ${plan.map((p) => `${p.from} → ${p.to}`).join(', ')}; ${name(list[0]!)} conserva el ${n}.`,
          'Renombrar = en la MISMA propuesta crear el archivo nuevo con el mismo contenido (action "create") y borrar el original (action "delete"). No dejes copias ni uses otros números: esos están libres.',
          'Si la migración ya se aplicó en alguna base, actualiza también su nombre en la tabla de control de migraciones del runner que la aplica.',
        ].join(' '),
      });
    }
  }

  // Fortalezas: lo que el esquema ya cumple.
  const sqlT = model.tables.filter((t) => t.defined?.includes('sql'));
  if (sqlT.length && sqlT.every((t) => !t.columns.some((c) => /^tenant_?id$/i.test(c.name)) || (t.rls?.enabled && t.rls.forced))) if (multiTenant) strengths.push('RLS con FORCE en todas las tablas con tenant_id');
  if (model.tables.length && model.tables.every((t) => t.columns.every((c) => c.type !== 'timestamp'))) strengths.push('Todas las fechas con zona horaria (timestamptz)');
  if (model.tables.some((t) => t.indexes.some((i) => i.where))) strengths.push('Índices parciales para las consultas frecuentes');
  if (model.tables.some((t) => t.partitionBy)) strengths.push(`Particiones por rango (${model.tables.filter((t) => t.partitionBy).map((t) => t.name).join(', ')})`);
  if ((model.triggers ?? []).some((t) => /inmutable|immutable|append/i.test(t.fn))) strengths.push('Tablas de auditoría inmutables (trigger que impide UPDATE/DELETE)');
  if (model.tables.reduce((n, t) => n + (t.checks?.length ?? 0), 0) >= model.tables.length) strengths.push('Restricciones CHECK en los datos');
  if (model.tables.some((t) => t.columns.some((c) => c.identity))) strengths.push('Claves identity');
  if ((model.views ?? []).some((v) => v.materialized)) strengths.push('Vistas materializadas para reportes');

  const order: Record<DbLevel, number> = { alta: 0, media: 1, baja: 2 };
  // ¿Quién aplica las migraciones? Con Prisma solo cuentan prisma/migrations/<fecha>_<nombre>/migration.sql
  // (lo que corre `prisma migrate deploy`); los .sql sueltos no los ejecuta nadie.
  const prismaMigs = (model.migrations ?? []).filter((f) => /(^|\/)prisma\/migrations\/[^/]+\/migration\.sql$/.test(f));
  if (prismaMigs.length) {
    const loose = [...byDir.entries()].filter(([d]) => !/(^|\/)prisma\/migrations/.test(d));
    if (loose.length)
      add({
        id: `migraciones-sueltas:${loose.map(([d]) => d).join(',')}`,
        level: 'media',
        area: 'mantenimiento',
        title: `${loose.reduce((n, [, f]) => n + f.length, 0)} migración(es) SQL que nadie ejecuta`,
        detail: `El proyecto aplica sus migraciones con Prisma (prisma/migrations). Los .sql de ${loose.map(([d]) => `${d}/`).join(', ')} no los corre el despliegue: esos índices o cambios no existen en la base.`,
        objects: loose.flatMap(([, f]) => f),
        task: `Pasa a Prisma lo que siga haciendo falta de ${loose.map(([d]) => `${d}/`).join(', ')}: una migración por cambio en prisma/migrations/<AAAAMMDDHHMMSS>_<nombre>/migration.sql (fecha posterior a la última) y el cambio en schema.prisma. Luego borra esos .sql sueltos (action "delete"). Si ya no hacen falta, solo bórralos.`,
      });
    // Los números repetidos o copias entre .sql sueltos quedan dentro de «nadie las ejecuta».
    for (let i = findings.length - 1; i >= 0; i--) if (/^migracion-(repetida|copiada):/.test(findings[i]!.id) && !findings[i]!.id.includes('prisma/migrations')) findings.splice(i, 1);
    const last = prismaMigs.map((f) => f.split('/').slice(-2, -1)[0]!).sort().pop() ?? '';
    for (const f of findings) {
      f.task = f.task.replace(/en el esquema de Drizzle|en Drizzle(?: \([^)]*\))?/g, 'en schema.prisma').replace(/esquema de Drizzle/g, 'schema.prisma').replace(/Drizzle/g, 'schema.prisma');
      if (/migraci[oó]n/i.test(f.task) && !f.id.startsWith('migraciones-sueltas') && !f.id.startsWith('migracion-')) {
        f.task += ` Con Prisma: crea prisma/migrations/<AAAAMMDDHHMMSS>_<nombre>/migration.sql con fecha posterior a ${last || 'la última'} y refleja el cambio en schema.prisma. No crees .sql sueltos fuera de prisma/migrations: el despliegue no los ejecuta. Para CREATE INDEX CONCURRENTLY, la migración debe ir sola (Prisma no la envuelve en transacción si es la única sentencia).`;
      }
    }
  } else {
    // Las tareas que crean una migración llevan el número libre exacto: si la IA elige uno usado,
    // Guardian la rechaza (número repetido) y se paga otro intento.
    const main = [...byDir.entries()].sort((x, y) => y[1].length - x[1].length)[0];
    if (main) {
      const [dir, files] = main;
      const nums = files.map((f) => Number(num(f)));
      const width = Math.max(...files.map((f) => num(f).length));
      const free = String(Math.max(...nums) + 1).padStart(width, '0');
      for (const f of findings) {
        if (/migraci[oó]n (nueva|sql versionada|versionada)/i.test(f.task) && !f.task.includes(`${dir}/`)) {
          f.task += ` Créala como ${dir}/${free}_<nombre>.sql (${free} es el siguiente número libre de esa carpeta; no uses uno existente). Si encargas varios hallazgos, uno a la vez.`;
        }
      }
    }
  }
  findings.sort((a, b) => order[a.level] - order[b.level] || a.area.localeCompare(b.area) || a.title.localeCompare(b.title));
  const score = Math.max(0, 100 - findings.reduce((n, f) => n + WEIGHT[f.level], 0));
  return { score, findings, strengths };
}

/**
 * Bloque para la IA cuando la tarea toca la base de datos: el estándar de Guardian y los
 * hallazgos actuales del esquema (para que los corrija y no los repita).
 */
export function databasePromptBlock(model: DataModel, health: DbHealth = databaseHealth(model)): string {
  const lines = [
    '## Base de datos (estándar de Guardian, OBLIGATORIO)',
    '- Una sola fuente de verdad por tabla: la migración SQL versionada crea; Drizzle refleja columnas, índices y CHECK en UN archivo por dominio (sin copias).',
    '- Claves bigint generated always as identity + public_id uuid para exponer fuera; nunca serial.',
    '- Montos en numeric(14,2) o bigint en centavos; fechas en timestamptz; jsonb (no json).',
    '- Cada clave foránea con un índice cuyas primeras columnas sean las de la FK (en multi-tenant: (tenant_id, x)). Índices parciales (WHERE) para las consultas frecuentes; comenta qué consulta sirve cada índice.',
    '- Multi-tenant: tenant_id en cada tabla del negocio, RLS ENABLE + FORCE y políticas USING/WITH CHECK por current_setting(\'app.tenant_id\'). Nunca políticas USING (true) sin un rol dedicado.',
    '- updated_at lo pone un trigger BEFORE UPDATE (set_updated_at), no la aplicación. Auditoría y movimientos: append-only con trigger que impide UPDATE/DELETE.',
    '- Reportes: vistas v_* y vistas materializadas mv_* con índice único y REFRESH CONCURRENTLY; tablas de eventos/auditoría particionadas por rango de fecha.',
    '- Funciones SECURITY DEFINER siempre con SET search_path = pg_catalog, public y permisos EXECUTE explícitos.',
    '- Migraciones con numeración única y consecutiva; índices sobre tablas con datos con CREATE INDEX CONCURRENTLY.',
  ];
  if (health.findings.length) {
    lines.push('', `### Hallazgos actuales del esquema (puntuación ${health.score}/100). Si tu tarea toca estas tablas, corrígelos:`);
    for (const f of health.findings.slice(0, 14)) lines.push(`- [${f.level}] ${f.title}: ${f.detail}`);
  }
  if (health.strengths.length) lines.push('', `### Ya cumple (mantenlo): ${health.strengths.join('; ')}.`);
  return lines.join('\n');
}
