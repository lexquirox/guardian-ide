import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { DbConnectionDto, DbQueryResultDto, DbRowsDto, DbTableInfoDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { ErDiagram, type ErTable } from './er-diagram';
import { Icon } from './icon';

type Draft = Partial<DbConnectionDto> & { password?: string; sshSecret?: string };
const EMPTY: Draft = { kind: 'local', name: '', host: 'localhost', port: 5432, database: '', user: '', ssl: false, allowWrite: false };

/**
 * Administrador de base de datos: conexiones (local o externa por SSH), tablas, filas,
 * SQL y diagrama de la base real. Lo de solo lectura corre en transacciones READ ONLY;
 * los cambios los confirma un diálogo de la computadora y quedan en la auditoría.
 */
@Component({
  selector: 'app-db-admin',
  imports: [FormsModule, Icon, ErDiagram],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './db-admin-view.html',
  styleUrl: './db-admin-view.css',
})
export class DbAdminView implements OnInit {
  private readonly client = inject(GuardianClient);
  protected readonly conns = signal<DbConnectionDto[]>([]);
  protected readonly sel = signal('');
  protected readonly conn = computed(() => this.conns().find((c) => c.id === this.sel()));
  protected readonly draft = signal<Draft | undefined>(undefined);
  protected readonly status = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly view = signal<'tablas' | 'sql' | 'diagrama'>('tablas');
  protected readonly tables = signal<DbTableInfoDto[]>([]);
  protected readonly table = signal<DbTableInfoDto | undefined>(undefined);
  protected readonly rows = signal<DbRowsDto | undefined>(undefined);
  protected readonly order = signal<{ col?: string; dir: 'asc' | 'desc' }>({ dir: 'asc' });
  protected readonly filterCol = signal('');
  protected readonly filterVal = signal('');
  protected readonly edit = signal<{ mode: 'update' | 'insert'; key?: Record<string, unknown>; values: Record<string, string> } | undefined>(undefined);
  protected readonly sql = signal('select now();');
  protected readonly result = signal<DbQueryResultDto | undefined>(undefined);
  protected readonly er = computed<ErTable[]>(() =>
    this.tables().map((t) => ({
      name: t.name,
      source: t.schema === 'public' ? undefined : t.schema,
      columns: t.columns.map((c) => ({ name: c.name, type: c.type, pk: c.pk, notNull: !c.nullable, ref: c.fk ? { table: c.fk.table, column: c.fk.column } : undefined })),
    })),
  );

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  private async run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    this.busy.set(true);
    this.error.set('');
    try {
      return await fn();
    } catch (e) {
      this.error.set((e as Error).message);
      return undefined;
    } finally {
      this.busy.set(false);
    }
  }

  private async load(): Promise<void> {
    const list = await this.run(() => this.client.db.list());
    if (!list) return;
    this.conns.set(list);
    if (!list.some((c) => c.id === this.sel()) && list[0]) await this.pick(list[0].id);
  }

  protected async pick(id: string): Promise<void> {
    this.sel.set(id);
    this.status.set('');
    this.tables.set([]);
    this.table.set(undefined);
    this.rows.set(undefined);
    this.result.set(undefined);
    const t = await this.run(() => this.client.db.tables(id));
    if (t) {
      this.tables.set(t);
      if (t[0]) await this.openTable(t[0]);
    }
  }

  protected async test(): Promise<void> {
    const r = await this.run(() => this.client.db.test(this.sel()));
    if (r) this.status.set(`Conectado a ${r.database} · ${r.version} · ${r.ms} ms`);
  }

  protected newConn(kind: 'local' | 'ssh'): void {
    this.draft.set({ ...EMPTY, kind, name: kind === 'ssh' ? 'Servidor' : 'Local', host: kind === 'ssh' ? '127.0.0.1' : 'localhost', ssh: kind === 'ssh' ? { host: '', port: 22, user: '', auth: 'llave' } : undefined });
  }

  protected editConn(): void {
    const c = this.conn();
    if (c) this.draft.set({ ...c, ssh: c.ssh ? { ...c.ssh } : undefined });
  }

  protected patch(p: Partial<Draft>): void {
    this.draft.update((d) => ({ ...d!, ...p }));
  }

  protected patchSsh(p: Partial<NonNullable<DbConnectionDto['ssh']>>): void {
    this.draft.update((d) => ({ ...d!, ssh: { ...(d!.ssh ?? { host: '', port: 22, user: '', auth: 'llave' }), ...p } }));
  }

  protected async saveConn(): Promise<void> {
    const d = this.draft();
    if (!d) return;
    const { password, sshSecret, ...conn } = d;
    const saved = await this.run(() => this.client.db.save(conn, { password, sshSecret }));
    if (!saved) return;
    this.draft.set(undefined);
    await this.load();
    await this.pick(saved.id);
  }

  protected async removeConn(): Promise<void> {
    const c = this.conn();
    if (!c || !confirm(`¿Quitar la conexión «${c.name}»? Se borran también sus contraseñas guardadas.`)) return;
    const list = await this.run(() => this.client.db.remove(c.id));
    if (list) {
      this.conns.set(list);
      this.sel.set('');
      if (list[0]) await this.pick(list[0].id);
    }
  }

  protected async openTable(t: DbTableInfoDto, offset = 0): Promise<void> {
    if (this.table()?.name !== t.name || this.table()?.schema !== t.schema) {
      this.order.set({ dir: 'asc' });
      this.filterCol.set(t.columns[0]?.name ?? '');
      this.filterVal.set('');
    }
    this.table.set(t);
    this.edit.set(undefined);
    const o = this.order();
    const r = await this.run(() =>
      this.client.db.rows(this.sel(), t.schema, t.name, { offset, limit: 50, orderBy: o.col, dir: o.dir, filter: this.filterVal() ? { column: this.filterCol(), value: this.filterVal() } : undefined }),
    );
    if (r) this.rows.set(r);
  }

  protected sort(col: string): void {
    const o = this.order();
    this.order.set({ col, dir: o.col === col && o.dir === 'asc' ? 'desc' : 'asc' });
    const t = this.table();
    if (t) void this.openTable(t);
  }

  protected page(delta: number): void {
    const r = this.rows();
    const t = this.table();
    if (r && t) void this.openTable(t, Math.max(0, r.offset + delta * r.limit));
  }

  protected cell(v: unknown): string {
    if (v === null || v === undefined) return '∅';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return s.length > 80 ? `${s.slice(0, 80)}…` : s;
  }

  protected editRow(row: Record<string, unknown>): void {
    const r = this.rows();
    if (!r?.pk.length) return this.error.set('La tabla no tiene llave primaria: edítala con SQL.');
    const key = Object.fromEntries(r.pk.map((k) => [k, row[k]]));
    this.edit.set({ mode: 'update', key, values: Object.fromEntries(r.columns.map((c) => [c, row[c] === null || row[c] === undefined ? '' : typeof row[c] === 'object' ? JSON.stringify(row[c]) : String(row[c])])) });
  }

  protected newRow(): void {
    const t = this.table();
    if (t) this.edit.set({ mode: 'insert', values: Object.fromEntries(t.columns.filter((c) => !c.default).map((c) => [c.name, ''])) });
  }

  protected setVal(col: string, v: string): void {
    this.edit.update((e) => (e ? { ...e, values: { ...e.values, [col]: v } } : e));
  }

  protected async saveRow(): Promise<void> {
    const e = this.edit();
    const t = this.table();
    const r = this.rows();
    if (!e || !t) return;
    let values = e.values;
    if (e.mode === 'update' && r) {
      // Solo las columnas que cambiaron.
      const orig = r.rows.find((row) => r.pk.every((k) => row[k] === e.key![k]));
      values = Object.fromEntries(Object.entries(e.values).filter(([k, v]) => this.cell(orig?.[k]) !== (v === '' ? '∅' : this.cell(v)) && !r.pk.includes(k)));
    } else values = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ''));
    const ok = await this.run(() => this.client.db.mutate(this.sel(), t.schema, t.name, e.mode, e.key, values));
    if (ok) {
      this.status.set(e.mode === 'insert' ? 'Fila creada.' : 'Cambios guardados.');
      await this.openTable(t, r?.offset ?? 0);
    }
  }

  protected async deleteRow(): Promise<void> {
    const e = this.edit();
    const t = this.table();
    if (!e?.key || !t) return;
    const ok = await this.run(() => this.client.db.mutate(this.sel(), t.schema, t.name, 'delete', e.key));
    if (ok) {
      this.status.set('Fila eliminada.');
      await this.openTable(t, this.rows()?.offset ?? 0);
    }
  }

  protected async query(write: boolean): Promise<void> {
    const r = await this.run(() => (write ? this.client.db.exec(this.sel(), this.sql()) : this.client.db.query(this.sel(), this.sql())));
    if (r) {
      this.result.set(r);
      if (write) this.tables.set((await this.run(() => this.client.db.tables(this.sel()))) ?? this.tables());
    }
  }

  protected colsOf(t?: DbTableInfoDto) {
    return t?.columns ?? [];
  }
}
