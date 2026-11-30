import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  exportSkill,
  getSkill,
  importSkill,
  installSkill,
  loadGlobalSkills,
  loadSkills,
  moveSkillStep,
  parseSkillDraft,
  removeGlobalSkill,
  removeSkillStep,
  saveSkill,
  saveSkillStep,
  shareSkillGlobally,
  skillSlug,
  skillsOverview,
} from '../src/core/index.js';

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
process.env.GUARDIAN_SKILLS_DIR = join(tmp('guardian-global-'), 'skills');

const RESERVAS = {
  title: 'Reservas y citas',
  summary: 'Agenda de citas por negocio.',
  steps: [
    { title: 'Horarios del negocio', endpoints: [{ method: 'PUT', path: 'horarios', auth: 'rol', facciones: ['negocio'], summary: 'Define horarios' }], tables: ['horarios'] },
    { title: 'Reservar una cita', module: 'reservas', endpoints: [{ method: 'POST', path: 'reservas', auth: 'sesion', summary: 'Crea la reserva' }], screens: [{ route: 'reservas/nueva', title: 'Nueva reserva' }], tests: 'Reserva válida\nHorario ocupado → 409' },
  ],
};

test('crear un skill propio: completa ids y módulos y rechaza duplicados', () => {
  const root = tmp('guardian-sk-');
  const s = saveSkill(root, RESERVAS, { isNew: true });
  assert.equal(s.id, 'reservas-y-citas');
  assert.deepEqual(s.steps.map((x) => x.id), ['horarios-del-negocio', 'reservar-una-cita']);
  assert.equal(s.steps[0]!.module, 'reservas-y-citas');
  assert.deepEqual(s.steps[1]!.tests, ['Reserva válida', 'Horario ocupado → 409']);
  assert.equal(s.steps[1]!.endpoints[0]!.facciones[0], '*');
  assert.throws(() => saveSkill(root, RESERVAS, { isNew: true }), /Ya existe/);
  assert.throws(() => saveSkill(root, { title: 'Sin pasos', steps: [] }), /al menos un paso/);
  const ov = skillsOverview(root).skills.find((x) => x.id === s.id)!;
  assert.equal(ov.origin, 'proyecto');
  assert.equal(ov.installed, true);
  assert.equal(skillSlug('Facturación electrónica DGII'), 'facturacion-electronica-dgii');
});

test('pasos propios dentro de un skill de Guardian: agregar, editar, mover y quitar', () => {
  const root = tmp('guardian-sk-');
  const base = getSkill(root, 'cuenta-acceso');
  const n = base.steps.length;
  let s = saveSkillStep(root, 'cuenta-acceso', { title: 'Inicio con Apple', summary: 'Sign in with Apple', module: 'cuenta', endpoints: [{ method: 'POST', path: 'cuenta/apple', auth: 'publico', summary: '' }] });
  assert.equal(s.steps.length, n + 1);
  assert.equal(s.steps.at(-1)!.id, 'inicio-con-apple');
  assert.ok(loadSkills(root).some((x) => x.id === 'cuenta-acceso'), 'se instala al agregar el paso');
  s = saveSkillStep(root, 'cuenta-acceso', { ...s.steps.at(-1)!, title: 'Inicio con Apple ID' }, { previousId: 'inicio-con-apple' });
  assert.equal(s.steps.at(-1)!.title, 'Inicio con Apple ID');
  assert.equal(s.steps.length, n + 1);
  s = moveSkillStep(root, 'cuenta-acceso', 'inicio-con-apple', -1);
  assert.equal(s.steps[n - 1]!.id, 'inicio-con-apple');
  s = removeSkillStep(root, 'cuenta-acceso', 'inicio-con-apple');
  assert.equal(s.steps.length, n);
  assert.ok(skillsOverview(root).skills.find((x) => x.id === 'cuenta-acceso')!.custom === false);
});

test('skills globales: se guardan una vez y aparecen en otros proyectos', () => {
  const a = tmp('guardian-a-');
  const b = tmp('guardian-b-');
  saveSkill(a, { ...RESERVAS, title: 'Citas médicas' }, { isNew: true, global: true });
  assert.ok(loadGlobalSkills().some((x) => x.id === 'citas-medicas'));
  const ovB = skillsOverview(b).skills.find((x) => x.id === 'citas-medicas')!;
  assert.equal(ovB.origin, 'global');
  assert.equal(ovB.installed, false);
  installSkill(b, 'citas-medicas');
  assert.ok(loadSkills(b).some((x) => x.id === 'citas-medicas'));
  removeGlobalSkill('citas-medicas');
  assert.ok(!loadGlobalSkills().some((x) => x.id === 'citas-medicas'));
  assert.ok(loadSkills(b).some((x) => x.id === 'citas-medicas'), 'el proyecto lo conserva');
  shareSkillGlobally(b, 'citas-medicas');
  assert.ok(loadGlobalSkills().some((x) => x.id === 'citas-medicas'));
});

test('exportar e importar un skill (YAML) entre proyectos', () => {
  const a = tmp('guardian-a-');
  const b = tmp('guardian-b-');
  saveSkill(a, { ...RESERVAS, title: 'Inventario' }, { isNew: true });
  const ex = exportSkill(a, 'inventario');
  assert.equal(ex.file, 'inventario.yaml');
  const s = importSkill(b, ex.yaml);
  assert.equal(s.steps.length, 2);
  // Reimportar reemplaza y conserva la copia anterior.
  importSkill(b, ex.yaml);
  assert.ok(existsSync(join(b, '.guardian', 'skills', 'inventario.yaml.antes')));
  assert.throws(() => importSkill(b, 'title: [roto'), /YAML válido/);
  assert.match(readFileSync(join(b, '.guardian', 'skills', 'inventario.yaml'), 'utf8'), /title: Inventario/);
});

test('propuesta de la IA: se extrae el JSON aunque venga con texto alrededor', () => {
  const s = parseSkillDraft(`Aquí tienes:\n${JSON.stringify({ title: 'Cupones', steps: [{ title: 'Crear cupones', module: 'cupones', endpoints: [{ method: 'POST', path: 'cupones', auth: 'rol', facciones: ['*'], summary: 'x' }, { method: 'HACK', path: 'x', auth: 'rol' }] }] })}\nListo.`);
  assert.equal(s.id, 'cupones');
  assert.equal(s.steps[0]!.endpoints.length, 1, 'descarta endpoints inválidos');
  assert.throws(() => parseSkillDraft('no sé'), /legible/);
});
