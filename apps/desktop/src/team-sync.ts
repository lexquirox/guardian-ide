import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import type { TeamAdaptDto, TeamDto, TeamEventDto, TeamEventType, TeamInviteDto, TeamStatusDto, TeamTaskInputDto } from '@guardian/contracts';
import type { TeamReviewDraft, TeamReviewInput } from '@guardian/core';
import { applyTeamEvent, emptyTeamState, generateTeamKeys, makeTeamEvent, repoFingerprintOf, replayTeamEvents, scanSecrets, teamBranch, type TeamState } from '@guardian/core';

/**
 * Equipo: este Guardian comparte tareas con los de otros desarrolladores del mismo repo.
 * Usa la conexión saliente del relay (la del teléfono). Por el relay solo viajan eventos
 * firmados (tareas, reservas, publicaciones, revisiones); el código va por Git.
 */

export interface TeamStore {
  devId?: string;
  name?: string;
  publicKey?: string;
  /** Estado por equipo (id → estado). */
  teams?: Record<string, TeamState>;
  /** Equipo de cada repo (huella → id de equipo). */
  byRepo?: Record<string, string>;
  /** Eventos firmados que aún no confirmó el relay. */
  outbox?: TeamEventDto[];
}

export interface TeamDeps {
  /** Carpeta del proyecto abierto (o vacío si no hay). */
  root(): string;
  /** Envía al relay; false si no hay conexión. */
  send(msg: Record<string, unknown>): boolean;
  connected(): boolean;
  /** Enciende la conexión con el relay si estaba apagada. */
  ensureConnected(): Promise<void>;
  /** Clave privada Ed25519 en el llavero del sistema (nunca en disco plano). */
  getKey(): string | undefined;
  setKey(v: string): void;
  readStore(): TeamStore;
  writeStore(s: TeamStore): void;
  notify(st: TeamStatusDto): void;
  /** IA del proyecto: revisa un diff ajeno (segunda capa). */
  reviewWithAi?(input: TeamReviewInput): Promise<TeamReviewDraft>;
  /** Para pruebas: git y la huella del repo. */
  git?(cwd: string, args: string[]): Promise<string>;
  fingerprint?(cwd: string): string | null;
  timeoutMs?: number;
}

type Reply = Record<string, unknown>;

function runGit(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile('git', args, { cwd, maxBuffer: 32 * 1024 * 1024, timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, out, errOut) =>
      err ? reject(new Error(String(errOut || err.message).trim().split('\n').slice(-3).join(' '))) : resolve(String(out)),
    ),
  );
}

export class TeamSync {
  private store: TeamStore;
  private waiting = new Map<string, { resolve: (m: Reply) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private readonly git: (cwd: string, args: string[]) => Promise<string>;

  constructor(private readonly deps: TeamDeps) {
    this.store = deps.readStore();
    this.git = deps.git ?? runGit;
  }

  // ── Identidad ──

  private me(): { devId: string; name: string; key: string } {
    if (!this.store.devId || !this.store.name) throw new Error('Primero elige tu nombre para el equipo.');
    const key = this.deps.getKey();
    if (!key) throw new Error('Falta tu clave de equipo en el llavero; vuelve a elegir tu nombre.');
    return { devId: this.store.devId, name: this.store.name, key };
  }

  /** Nombre visible; la primera vez crea la identidad y guarda la clave privada en el llavero. */
  setName(name: string): TeamStatusDto {
    const clean = name.replace(/[^\p{L}\p{N} ._'’-]/gu, '').trim().slice(0, 60);
    if (clean.length < 2) throw new Error('Escribe un nombre de al menos 2 letras.');
    if (!this.store.devId || !this.deps.getKey()) {
      const keys = generateTeamKeys();
      this.deps.setKey(keys.privateKey);
      this.store.devId = `dev-${randomBytes(8).toString('hex')}`;
      this.store.publicKey = keys.publicKey;
    }
    this.store.name = clean;
    this.save();
    return this.status();
  }

  // ── Estado ──

  private repo(): string | null {
    const root = this.deps.root();
    if (!root) return null;
    return (this.deps.fingerprint ?? repoFingerprintOf)(root);
  }

  private teamState(): TeamState | null {
    const repo = this.repo();
    const id = repo ? this.store.byRepo?.[repo] : undefined;
    return (id && this.store.teams?.[id]) || null;
  }

  status(): TeamStatusDto {
    const st = this.teamState();
    return {
      me: this.store.devId && this.store.name ? { devId: this.store.devId, name: this.store.name } : null,
      repo: this.repo(),
      connected: this.deps.connected(),
      team: st?.team ?? null,
      tasks: st ? [...st.tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : [],
      pending: (this.store.outbox ?? []).filter((e) => !st || e.teamId === st.team.id).length,
    };
  }

  private save(): void {
    this.deps.writeStore(this.store);
    this.deps.notify(this.status());
  }

  // ── Relay: peticiones con respuesta ──

  private ask(msg: Record<string, unknown>, expect: string): Promise<Reply> {
    const ref = randomUUID();
    return new Promise((resolve, reject) => {
      if (!this.deps.send({ ...msg, ref })) return reject(new Error('Sin conexión con el relay. Revisa Ajustes → Control desde el teléfono.'));
      const timer = setTimeout(() => {
        this.waiting.delete(ref);
        reject(new Error('El relay no respondió a tiempo.'));
      }, this.deps.timeoutMs ?? 15_000);
      this.waiting.set(ref, {
        resolve: (m) => (m.type === expect ? resolve(m) : reject(new Error(String(m.error ?? 'Respuesta inesperada del relay.')))),
        reject,
        timer,
      });
    });
  }

  /** Mensajes `team-*` que llegan por la conexión del relay. */
  onMessage(msg: Reply): void {
    const ref = typeof msg.ref === 'string' ? msg.ref : '';
    const w = ref ? this.waiting.get(ref) : undefined;
    if (msg.type === 'team-event') this.receive(String(msg.teamId), msg.event as TeamEventDto);
    if (msg.type === 'team-events' && msg.team) this.catchUp(msg);
    if (w) {
      clearTimeout(w.timer);
      this.waiting.delete(ref);
      w.resolve(msg);
    }
  }

  /** La conexión quedó lista: envía lo pendiente y pide lo que se perdió. */
  onReady(): void {
    for (const ev of this.store.outbox ?? []) this.deps.send({ type: 'team-event', teamId: ev.teamId, event: ev });
    for (const st of Object.values(this.store.teams ?? {})) this.deps.send({ type: 'team-pull', teamId: st.team.id, since: st.team.lastSeq });
    this.deps.notify(this.status());
  }

  private receive(teamId: string, ev: TeamEventDto): void {
    const st = this.store.teams?.[teamId];
    if (!st || !ev) return;
    this.store.teams![teamId] = applyTeamEvent(st, ev).state;
    this.store.outbox = (this.store.outbox ?? []).filter((e) => e.id !== ev.id);
    this.save();
  }

  private catchUp(msg: Reply): void {
    const info = msg.team as { id: string };
    let st = this.store.teams?.[info.id];
    if (!st) return;
    if (msg.truncated === true) st = { team: { ...st.team, lastSeq: 0, members: [] }, tasks: [] };
    const events = (msg.events as TeamEventDto[]) ?? [];
    this.store.teams![info.id] = replayTeamEvents(st, events);
    const seen = new Set(events.map((e) => e.id));
    this.store.outbox = (this.store.outbox ?? []).filter((e) => !seen.has(e.id));
    this.save();
  }

  // ── Equipo ──

  private joinEvent(teamId: string): TeamEventDto {
    const me = this.me();
    return makeTeamEvent('team.join', teamId, me.devId, { name: me.name, publicKey: this.store.publicKey }, me.key);
  }

  async create(name: string): Promise<TeamStatusDto> {
    this.me();
    const repo = this.repo();
    if (!repo) throw new Error('El proyecto necesita un remoto de Git (origin) para formar un equipo.');
    if (this.teamState()) throw new Error('Este proyecto ya tiene un equipo.');
    await this.deps.ensureConnected();
    const teamId = `team-${randomBytes(8).toString('hex')}`;
    const team: TeamDto = { id: teamId, name: name.trim().slice(0, 60) || 'Equipo', repo, members: [], lastSeq: 0 };
    this.store.teams = { ...this.store.teams, [teamId]: emptyTeamState(team) };
    this.store.byRepo = { ...this.store.byRepo, [repo]: teamId };
    try {
      await this.ask({ type: 'team-create', teamId, repo, name: team.name, event: this.joinEvent(teamId) }, 'team-ready');
    } catch (e) {
      delete this.store.teams[teamId];
      delete this.store.byRepo[repo];
      throw e;
    }
    this.save();
    return this.status();
  }

  async invite(): Promise<TeamInviteDto> {
    const st = this.teamState();
    if (!st) throw new Error('Este proyecto no tiene equipo.');
    await this.deps.ensureConnected();
    const r = await this.ask({ type: 'team-invite', teamId: st.team.id }, 'team-invite');
    return { code: String(r.code), teamId: st.team.id, expiresAt: String(r.expiresAt) };
  }

  async join(code: string): Promise<TeamStatusDto> {
    this.me();
    const repo = this.repo();
    if (!repo) throw new Error('Abre el mismo repositorio del equipo (con su remoto de Git) antes de unirte.');
    if (this.teamState()) throw new Error('Este proyecto ya tiene un equipo.');
    await this.deps.ensureConnected();
    // El id del equipo lo da el relay: el alta se firma con un id provisional y se rehace con el real.
    const probe = await this.ask({ type: 'team-join-info', code }, 'team-join-info').catch(() => null);
    const teamId = probe && typeof probe.teamId === 'string' ? probe.teamId : '';
    if (!teamId) throw new Error('La invitación no existe o venció.');
    const r = await this.ask({ type: 'team-join', code, repo, event: this.joinEvent(teamId) }, 'team-ready');
    const info = r.team as { id: string; name: string };
    const st = replayTeamEvents(emptyTeamState({ id: info.id, name: info.name, repo, members: [] }), (r.events as TeamEventDto[]) ?? []);
    this.store.teams = { ...this.store.teams, [info.id]: st };
    this.store.byRepo = { ...this.store.byRepo, [repo]: info.id };
    this.save();
    return this.status();
  }

  async leave(): Promise<TeamStatusDto> {
    const st = this.teamState();
    if (!st) return this.status();
    await this.deps.ensureConnected();
    await this.ask({ type: 'team-leave', teamId: st.team.id }, 'team-left');
    delete this.store.teams![st.team.id];
    for (const [repo, id] of Object.entries(this.store.byRepo ?? {})) if (id === st.team.id) delete this.store.byRepo![repo];
    this.store.outbox = (this.store.outbox ?? []).filter((e) => e.teamId !== st.team.id);
    this.save();
    return this.status();
  }

  // ── Tareas ──

  /** Firma y envía (o deja en cola si no hay conexión). El estado cambia al volver con su secuencia. */
  private emit(type: TeamEventType, data: Record<string, unknown>): TeamStatusDto {
    const st = this.teamState();
    if (!st) throw new Error('Este proyecto no tiene equipo.');
    const me = this.me();
    const ev = makeTeamEvent(type, st.team.id, me.devId, data, me.key);
    this.store.outbox = [...(this.store.outbox ?? []), ev].slice(-500);
    this.deps.send({ type: 'team-event', teamId: st.team.id, event: ev });
    this.save();
    return this.status();
  }

  upsertTask(input: TeamTaskInputDto): TeamStatusDto {
    const title = String(input.title ?? '').trim();
    if (!input.id && !title) throw new Error('La tarea necesita un título.');
    const id = input.id || `TSK-${randomBytes(3).toString('hex').toUpperCase()}`;
    return this.emit('task.upsert', { id, title, ...(input.detail !== undefined ? { detail: input.detail } : {}), ...(input.scope ? { scope: input.scope } : {}) });
  }

  claim(taskId: string, started = false): TeamStatusDto {
    return this.emit('task.claim', { taskId, started });
  }

  release(taskId: string): TeamStatusDto {
    return this.emit('task.release', { taskId });
  }

  review(taskId: string, result: 'validated' | 'improvement' | 'rejected', notes: string[] = [], patchRef?: string): TeamStatusDto {
    if (patchRef && !/^guardian-review\/[a-z0-9._/-]{1,160}$/.test(patchRef)) throw new Error('Rama de mejora inválida.');
    const t = this.teamState()?.tasks.find((x) => x.id === taskId);
    if (!t?.publication) throw new Error('Esa tarea no tiene publicación que revisar.');
    return this.emit('review.result', { taskId, headSha: t.publication.headSha, result, notes, ...(patchRef ? { patchRef } : {}) });
  }


  // ── Fase 3: revisión con IA y mejoras ──

  /**
   * La IA de este Guardian revisa la publicación de otro miembro. Solo lee su diff (nunca
   * ejecuta su código). Si propone una mejora con parche, se aplica en una copia aparte
   * (`git worktree`) y se sube a `guardian-review/<tarea>/<revisor>`; tu proyecto no se toca.
   * Devuelve un borrador: la persona lo confirma con `review()`.
   */
  async aiReview(taskId: string): Promise<TeamReviewDraft & { patchRef: string | null }> {
    const st = this.teamState();
    if (!st) throw new Error('Este proyecto no tiene equipo.');
    const me = this.me();
    const task = st.tasks.find((t) => t.id === taskId);
    const pub = task?.publication;
    if (!task || !pub) throw new Error('Esa tarea no tiene publicación que revisar.');
    if (pub.devId === me.devId) throw new Error('Nadie revisa su propio trabajo: pide la revisión a otro miembro.');
    if (!this.deps.reviewWithAi) throw new Error('La revisión con IA necesita el proyecto abierto en Guardian.');
    const root = this.deps.root();
    const git = (...a: string[]) => this.git(root, a);

    await git('fetch', '--quiet', 'origin', `+refs/heads/${pub.branch}:refs/remotes/origin/${pub.branch}`).catch(() => {
      throw new Error(`No se pudo bajar la rama ${pub.branch} del remoto.`);
    });
    await git('cat-file', '-e', `${pub.headSha}^{commit}`).catch(() => {
      throw new Error('La rama del remoto ya no tiene el commit publicado (¿se reescribió?).');
    });
    const diff = (await git('diff', '--no-color', '--find-renames', `${pub.baseSha}..${pub.headSha}`)).slice(0, 2_000_000);
    const author = st.team.members.find((m) => m.devId === pub.devId)?.name ?? pub.devId;
    const draft = await this.deps.reviewWithAi({ taskId, title: task.title, detail: task.detail, summary: pub.summary, author, branch: pub.branch, headSha: pub.headSha, files: pub.files, diff });

    let patchRef: string | null = null;
    if (draft.result === 'improvement' && draft.patch) {
      const dir = mkdtempSync(join(tmpdir(), 'guardian-review-'));
      const wt = join(dir, 'wt');
      try {
        await git('worktree', 'add', '--detach', wt, pub.headSha);
        const patchFile = join(dir, 'mejora.patch');
        writeFileSync(patchFile, draft.patch);
        const w = (...a: string[]) => this.git(wt, a);
        await w('apply', '--whitespace=nowarn', patchFile);
        await w('add', '-A');
        await w('commit', '--quiet', '--no-verify', '-m', `Mejora propuesta por ${me.name} para ${taskId}`, '-m', draft.notes.join('\n'));
        const branch = `guardian-review/${teamBranch(me.name, taskId).slice('guardian/'.length).split('/').reverse().join('/')}`;
        await w('push', '--force', 'origin', `HEAD:refs/heads/${branch}`);
        patchRef = branch;
      } catch {
        draft.notes.push('El parche que propuso la IA no se pudo aplicar; las notas siguen valiendo.');
        draft.patch = null;
      } finally {
        await git('worktree', 'remove', '--force', wt).catch(() => undefined);
        rmSync(dir, { recursive: true, force: true });
      }
    }
    return { ...draft, patchRef };
  }

  /**
   * Quien publicó trae la mejora que propuso otro miembro: avanza su rama sobre la mejora
   * (solo si su HEAD sigue siendo lo publicado) y luego vuelve a publicar.
   */
  async applyImprovement(taskId: string, reviewer: string): Promise<TeamStatusDto> {
    const st = this.teamState();
    if (!st) throw new Error('Este proyecto no tiene equipo.');
    const me = this.me();
    const task = st.tasks.find((t) => t.id === taskId);
    const pub = task?.publication;
    const rev = task?.reviews.find((r) => r.reviewer === reviewer && r.result === 'improvement' && r.patchRef);
    if (!task || !pub || !rev?.patchRef) throw new Error('No hay una mejora con rama para esa tarea.');
    if (pub.devId !== me.devId) throw new Error('Solo quien publicó la tarea puede traer la mejora.');
    const root = this.deps.root();
    const git = (...a: string[]) => this.git(root, a).then((s) => s.trim());
    if (await git('status', '--porcelain', '--untracked-files=no')) throw new Error('Hay cambios sin commit: guárdalos antes de traer la mejora.');
    if ((await git('rev-parse', 'HEAD')) !== pub.headSha) throw new Error('Tu rama ya no está en lo publicado; trae la mejora a mano: git merge origin/' + rev.patchRef);
    await git('fetch', '--quiet', 'origin', `+refs/heads/${rev.patchRef}:refs/remotes/origin/${rev.patchRef}`);
    await git('merge', '--ff-only', '--quiet', `origin/${rev.patchRef}`).catch(() => {
      throw new Error('La mejora no avanza directo sobre tu rama; intégrala a mano.');
    });
    this.deps.notify(this.status());
    return this.status();
  }


  // ── Fase 4: integrar y adaptar ──

  /** Rama principal del remoto (la de origin/HEAD, o main). */
  private async mainBranch(git: (...a: string[]) => Promise<string>): Promise<string> {
    const ref = (await git('symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD').catch(() => '')).trim();
    return ref.startsWith('origin/') ? ref.slice('origin/'.length) : 'main';
  }

  /**
   * Integra en la rama principal una tarea validada por otro miembro. Se hace en una copia
   * aparte (`git worktree`): tu proyecto no cambia. Si choca con lo que ya está en la rama
   * principal, no se fuerza nada: hay que adaptar la tarea y volver a publicarla.
   */
  async merge(taskId: string): Promise<TeamStatusDto> {
    const st = this.teamState();
    if (!st) throw new Error('Este proyecto no tiene equipo.');
    const me = this.me();
    const task = st.tasks.find((t) => t.id === taskId);
    const pub = task?.publication;
    if (!task || !pub) throw new Error('Esa tarea no tiene publicación.');
    if (task.status !== 'validated') throw new Error('Solo se integra una tarea validada por otro miembro.');
    const root = this.deps.root();
    const git = (...a: string[]) => this.git(root, a);
    const target = await this.mainBranch(git);
    await git('fetch', '--quiet', 'origin', `+refs/heads/${target}:refs/remotes/origin/${target}`, `+refs/heads/${pub.branch}:refs/remotes/origin/${pub.branch}`).catch(() => {
      throw new Error('No se pudo leer el remoto origin.');
    });
    await git('cat-file', '-e', `${pub.headSha}^{commit}`).catch(() => {
      throw new Error('El remoto ya no tiene el commit validado.');
    });
    const reviewer = task.reviews.find((r) => r.result === 'validated');
    const names = new Map(st.team.members.map((m) => [m.devId, m.name]));
    const dir = mkdtempSync(join(tmpdir(), 'guardian-merge-'));
    const wt = join(dir, 'wt');
    let mergeSha = '';
    try {
      await git('worktree', 'add', '--detach', wt, `origin/${target}`);
      const w = (...a: string[]) => this.git(wt, a).then((x) => x.trim());
      const msg = `Integra ${taskId}: ${task.title}`;
      const body = `Publicada por ${names.get(pub.devId) ?? pub.devId}; validada por ${reviewer ? (names.get(reviewer.reviewer) ?? reviewer.reviewer) : '—'}; integrada por ${me.name}.`;
      await w('merge', '--no-ff', '--no-edit', '-m', msg, '-m', body, pub.headSha).catch(async () => {
        await w('merge', '--abort').catch(() => undefined);
        throw new Error(`La tarea choca con lo que ya está en ${target}. Quien la publicó debe adaptarla y volver a publicarla.`);
      });
      mergeSha = await w('rev-parse', 'HEAD');
      await w('push', 'origin', `HEAD:refs/heads/${target}`).catch((e: Error) => {
        throw new Error(`No se pudo subir a ${target} (¿alguien subió antes o la rama está protegida?): ${e.message}`);
      });
    } finally {
      await git('worktree', 'remove', '--force', wt).catch(() => undefined);
      rmSync(dir, { recursive: true, force: true });
    }
    return this.emit('task.merge', { taskId, headSha: pub.headSha, mergeSha, target });
  }

  /**
   * Adapta una tarea en conflicto: trae a tu rama la publicación que ganó. Si no hay
   * conflictos queda lista para volver a publicar; si los hay, la fusión queda en curso en
   * tu proyecto con la lista de archivos para resolverlos (a mano o pidiéndoselo a Guardian).
   */
  async adapt(taskId: string): Promise<TeamAdaptDto> {
    const st = this.teamState();
    if (!st) throw new Error('Este proyecto no tiene equipo.');
    const me = this.me();
    const task = st.tasks.find((t) => t.id === taskId);
    if (!task || task.assignee !== me.devId) throw new Error('Solo quien tiene la tarea puede adaptarla.');
    if (task.status !== 'conflicted' || !task.conflictWith) throw new Error('La tarea no está en conflicto.');
    const winner = st.tasks.find((t) => t.id === task.conflictWith)?.publication;
    if (!winner) throw new Error('No se encontró la publicación que ganó.');
    const root = this.deps.root();
    const git = (...a: string[]) => this.git(root, a).then((x) => x.trim());
    if (await git('status', '--porcelain', '--untracked-files=no')) throw new Error('Hay cambios sin commit: guárdalos antes de adaptar.');
    await git('fetch', '--quiet', 'origin', `+refs/heads/${winner.branch}:refs/remotes/origin/${winner.branch}`).catch(() => {
      throw new Error(`No se pudo bajar la rama ${winner.branch}.`);
    });
    const ok = await git('merge', '--no-edit', '-m', `Adapta ${taskId} sobre ${task.conflictWith}`, winner.headSha).then(
      () => true,
      () => false,
    );
    if (ok) return { status: this.status(), ready: true, conflicts: [] };
    const conflicts = (await git('diff', '--name-only', '--diff-filter=U')).split('\n').filter(Boolean);
    if (!conflicts.length) {
      await git('merge', '--abort').catch(() => undefined);
      throw new Error('No se pudo traer la publicación ganadora.');
    }
    return { status: this.status(), ready: false, conflicts };
  }

  /**
   * Publica la tarea: sube el HEAD actual a `guardian/<dev>/<tarea>` y avisa al equipo.
   * Exige el árbol limpio y revisa que lo que se sube no lleve secretos.
   */
  async publish(taskId: string, summary = ''): Promise<TeamStatusDto> {
    const st = this.teamState();
    if (!st) throw new Error('Este proyecto no tiene equipo.');
    const me = this.me();
    const task = st.tasks.find((t) => t.id === taskId);
    if (!task) throw new Error('La tarea no existe.');
    if (task.assignee !== me.devId) throw new Error('Reserva la tarea antes de publicarla.');
    const root = this.deps.root();
    const git = (...a: string[]) => this.git(root, a).then((s) => s.trim());

    if (await git('status', '--porcelain', '--untracked-files=no')) throw new Error('Hay cambios sin commit. Apruébalos o haz commit antes de publicar.');
    await git('fetch', '--quiet', 'origin').catch(() => {
      throw new Error('No se pudo leer el remoto origin (¿sin red o sin acceso?).');
    });
    const head = await git('rev-parse', 'HEAD');
    const main = (await git('symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD').catch(() => '')) || 'origin/main';
    const base = await git('merge-base', 'HEAD', main).catch(() => {
      throw new Error(`No se encontró la base común con ${main}.`);
    });
    const files = (await git('diff', '--name-only', `${base}..${head}`)).split('\n').filter(Boolean);
    if (!files.length) throw new Error(`No hay commits nuevos respecto de ${main}.`);

    const patch = await git('diff', '--unified=0', '--no-color', `${base}..${head}`);
    const added = patch
      .split('\n')
      .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
      .join('\n');
    const leaks = scanSecrets(added);
    if (leaks.length) throw new Error(`No se publica: hay ${leaks.length} posible(s) secreto(s) en los cambios (${[...new Set(leaks.map((l) => l.id))].join(', ')}).`);

    // Publicaciones de otros que esta rama ya incluye: así no cuentan como conflicto.
    const includes: string[] = [];
    for (const o of st.tasks)
      if (o.publication && o.id !== taskId && (await git('merge-base', '--is-ancestor', o.publication.headSha, head).then(() => true, () => false))) includes.push(o.publication.headSha);

    const branch = teamBranch(me.name, taskId);
    await git('push', '--force-with-lease', 'origin', `${head}:refs/heads/${branch}`);
    return this.emit('task.publish', { taskId, branch, baseSha: base, headSha: head, files, summary: summary.slice(0, 2000), includes });
  }
}
