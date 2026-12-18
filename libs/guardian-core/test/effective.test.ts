import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkEffective, stripJsonComments } from '../src/core/impact.js';
import { relatedApiRepos } from '../src/core/production.js';

function app() {
  const r = mkdtempSync(join(tmpdir(), 'app-'));
  mkdirSync(join(r, 'src/app/core'), { recursive: true });
  writeFileSync(join(r, 'src/index.html'), '<html><head><script src="https://maps.googleapis.com/maps/api/js"></script></head></html>');
  writeFileSync(join(r, 'src/app/core/a.ts'), "import { X } from '@core/x';\nexport const a = 1;\n");
  writeFileSync(join(r, 'src/app/core/auth.ts'), "localStorage.setItem('authToken', t);\n");
  return r;
}
const codes = (v: { code: string }[]) => v.map((x) => x.code).sort();

test('JSONC: tsconfig con comentarios y comas finales', () => {
  const t = '/* c */\n{ "a": "http://x//y", // nota\n "b": [1,2,], }';
  assert.deepEqual(JSON.parse(stripJsonComments(t)), { a: 'http://x//y', b: [1, 2] });
});

test('lo que no protege o rompe se rechaza', () => {
  const r = app();
  const code = [{ file: 'src/app/core/b.ts', content: "const t = localStorage.getItem('authToken');" }];
  const v = checkEffective(r, [
    { file: 'src/app/core/a.ts', action: 'modify', content: "import { X } from '../x';\nexport const a = 1;\n" },
    { file: 'src/index.html', action: 'modify', content: '<meta http-equiv="Content-Security-Policy" content="script-src \'self\' \'nonce-__CSP_NONCE__\'"><script src="https://maps.googleapis.com/maps/api/js"></script>' },
    { file: 'src/_headers', action: 'create', content: '/*\n  X-Frame-Options: DENY' },
    { file: 'src/assets/js/guard.js', action: 'create', content: 'void 0' },
    { file: 'src/app/core/auth.ts', action: 'modify', content: "localStorage.removeItem('authToken');\n" },
  ], code, 'Adecuación: XSS');
  assert.deepEqual(codes(v), ['impacto:archivo-sin-efecto', 'impacto:cambio-de-alias', 'impacto:csp-rompe', 'impacto:csp-sin-servidor', 'impacto:migracion-incompleta', 'impacto:sesion-sin-prueba', 'impacto:sin-conectar']);
  const docs = checkEffective(r, [{ file: 'docs/csp.md', action: 'create', content: '# CSP' }], [], 'Corrige la CSP');
  assert.deepEqual(codes(docs), ['impacto:solo-documento']);
});

test('API en otro repositorio (WebStorm .idea/vcs.xml)', () => {
  const r = app();
  mkdirSync(join(r, '.idea'));
  writeFileSync(join(r, '.idea/vcs.xml'), '<project><component><mapping directory="$PROJECT_DIR$/../api-lapiezado" vcs="Git" /><mapping directory="$PROJECT_DIR$" vcs="Git" /></component></project>');
  assert.deepEqual(relatedApiRepos(r), ['api-lapiezado']);
});
