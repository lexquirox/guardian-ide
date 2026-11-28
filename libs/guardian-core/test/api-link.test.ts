import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addApiLink, apiLinksOverview, callMatches, cleanApiUrl, detectApiBases, detectClientCalls, openApiFromUrl, readApiLinks, removeApiLink, type FetchLike } from '../src/core/index.js';

function write(file: string, body: string) {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, body);
}

/** Un app Angular sin API propia y su API NestJS en una carpeta hermana (mi-escuela-app ↔ mi-escuela-api). */
function twoRepos() {
  const base = mkdtempSync(join(tmpdir(), 'apilink-'));
  const app = join(base, 'mi-escuela-app');
  write(join(app, 'package.json'), JSON.stringify({ name: 'mi-escuela-app', scripts: { start: 'ng serve' }, dependencies: { '@angular/core': '^21' } }));
  write(join(app, 'src/environments/environment.ts'), `export const environment = {\n  production: false,\n  apiUrl: 'http://localhost:3000/api',\n};\n`);
  write(join(app, '.env'), 'SECRET_KEY=no-debe-salir\nAPI_BASE_URL=http://usuario:clave@localhost:3000/api?token=x\n');
  write(join(app, 'proxy.conf.json'), JSON.stringify({ '/api/*': { target: 'http://localhost:3000', secure: false } }));
  write(
    join(app, 'src/app/features/student/student.service.ts'),
    [
      `import { environment } from '../../../environments/environment';`,
      `export class StudentService {`,
      `  private readonly http = inject(HttpClient);`,
      '  private readonly url = `${environment.apiUrl}/students`;',
      '  list() { return this.http.get<Student[]>(this.url); }',
      '  one(id: string) { return this.http.get<Student>(`${this.url}/${id}`); }',
      '  exams(id: string) { return this.http.get<Exam[]>(`${this.url}/${id}/exams`); }',
      '  save(s: Student) { return this.http.post<Student>(`${environment.apiUrl}/students`, s); }',
      "  grades() { return fetch(environment.apiUrl + '/grades', { method: 'POST' }); }",
      "  icon() { return this.http.get('/assets/icon.svg'); }",
      "  cache() { return this.cacheMap.get('/students'); }",
      `}`,
    ].join('\n'),
  );
  const api = join(base, 'mi-escuela-api');
  write(join(api, 'package.json'), JSON.stringify({ name: 'mi-escuela-api', scripts: { 'start:dev': 'nest start --watch', build: 'nest build' }, dependencies: { '@nestjs/core': '^11' } }));
  write(join(api, 'src/main.ts'), "const app = await NestFactory.create(AppModule);\napp.setGlobalPrefix('api');\nawait app.listen(process.env.PORT ?? 3000);\n");
  write(
    join(api, 'src/modules/students/students.controller.ts'),
    [`@Controller('students')`, `export class StudentsController {`, `  @Get() list() {}`, `  @Get(':id') one() {}`, `  @Post() create() {}`, `  @Delete(':id') remove() {}`, `}`].join('\n'),
  );
  return { base, app, api };
}

test('detecta las URL base del app sin exponer credenciales ni otras variables del .env', () => {
  const { app } = twoRepos();
  const bases = detectApiBases(app);
  const env = bases.find((b) => b.kind === 'environment');
  assert.equal(env?.value, 'http://localhost:3000/api');
  assert.equal(env?.port, 3000);
  const dotenv = bases.find((b) => b.kind === 'env');
  assert.equal(dotenv?.key, 'API_BASE_URL');
  assert.equal(dotenv?.value, 'http://localhost:3000/api');
  assert.ok(!JSON.stringify(bases).includes('clave'));
  assert.ok(!JSON.stringify(bases).includes('no-debe-salir'));
  assert.ok(bases.some((b) => b.kind === 'proxy' && b.key === '/api' && b.port === 3000));
});

test('detecta las llamadas del app y resuelve la base definida en el servicio', () => {
  const { app } = twoRepos();
  const file = 'src/app/features/student/student.service.ts';
  const calls = detectClientCalls([{ file, content: readFileSync(join(app, file), 'utf8') }]);
  const got = calls.map((c) => `${c.method} ${c.path}`).sort();
  assert.deepEqual(got, ['GET /students', 'GET /students/:p', 'GET /students/:p/exams', 'POST /grades', 'POST /students']);
  assert.ok(calls.every((c) => c.base === 'environment.apiUrl'));
});

test('cruza llamadas con endpoints por segmentos, parámetros y prefijos', () => {
  assert.ok(callMatches({ method: 'GET', path: '/students/:p' }, { method: 'GET', path: '/students/:id' }));
  assert.ok(callMatches({ method: 'GET', path: '/api/students' }, { method: 'GET', path: '/students' }));
  assert.ok(callMatches({ method: 'GET', path: '/students' }, { method: 'GET', path: '/students' }, 'api'));
  assert.ok(!callMatches({ method: 'POST', path: '/students/:p' }, { method: 'GET', path: '/students/:id' }));
  assert.ok(!callMatches({ method: 'GET', path: '/students/:p/exams' }, { method: 'GET', path: '/students/:id' }));
  assert.ok(callMatches({ method: 'GET', path: '/students/active' }, { method: 'GET', path: '/students/:id' }));
});

test('vincula la carpeta de la API, cruza cada llamada y sugiere la carpeta hermana', async () => {
  const { app, api } = twoRepos();
  const before = await apiLinksOverview(app, undefined, { offline: true });
  assert.equal(before.ownApi, false);
  assert.ok(before.calls.every((c) => c.status === 'sin-api'));
  assert.equal(before.suggestions[0]?.path, '../mi-escuela-api');
  assert.match(before.suggestions[0]!.reason, /puerto 3000/);

  const link = addApiLink(app, { kind: 'folder', path: api });
  assert.equal(link.path, '../mi-escuela-api');
  assert.equal(link.script, 'start:dev');
  assert.throws(() => addApiLink(app, { kind: 'folder', path: api }), /ya está conectada/);

  const o = await apiLinksOverview(app, undefined, { offline: true });
  const src = o.sources.find((s) => s.id === link.id)!;
  assert.equal(src.globalPrefix, 'api');
  assert.equal(src.port, 3000);
  assert.equal(src.endpoints.length, 4);
  const st = Object.fromEntries(o.calls.map((c) => [`${c.method} ${c.path}`, c.status]));
  assert.equal(st['GET /students'], 'ok');
  assert.equal(st['GET /students/:p'], 'ok');
  assert.equal(st['POST /students'], 'ok');
  assert.equal(st['GET /students/:p/exams'], 'falta');
  assert.equal(st['POST /grades'], 'falta');
  assert.deepEqual(o.unused.map((e) => `${e.method} ${e.path}`), ['DELETE /students/:id']);
  assert.equal(o.suggestions.length, 0);

  removeApiLink(app, link.id);
  assert.equal(readApiLinks(app).length, 0);
});

test('URL: rechaza credenciales y lee el documento OpenAPI que publica', async () => {
  assert.throws(() => cleanApiUrl('https://user:pass@api.ejemplo.com'), /usuario ni contraseña/);
  assert.throws(() => cleanApiUrl('https://api.ejemplo.com/?key=1'), /parámetros/);
  assert.equal(cleanApiUrl('https://api.ejemplo.com/v1/'), 'https://api.ejemplo.com/v1');
  const doc = { openapi: '3.0.0', paths: { '/v1/students/{id}': { get: { security: [{ bearer: [] }] } }, '/v1/grades': { post: {} } } };
  const fetchImpl: FetchLike = async (url) => ({ ok: url.endsWith('/api-json'), status: url.endsWith('/api-json') ? 200 : 404, headers: { get: () => null }, text: async () => JSON.stringify(doc) });
  const r = await openApiFromUrl('https://api.ejemplo.com/v1', fetchImpl);
  assert.equal(r.docsUrl, 'https://api.ejemplo.com/v1/api-json');
  assert.deepEqual(r.endpoints.map((e) => `${e.method} ${e.path} ${e.protected}`), ['GET /v1/students/:p true', 'POST /v1/grades false']);
});
