import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultRunApp, findRunApps, languageOf, resolveRunApp } from '../src/core/index.js';

test('detecta apps Flutter (pubspec.yaml con el SDK de Flutter) aunque no tengan package.json', () => {
  const root = mkdtempSync(join(tmpdir(), 'g-flutter-'));
  writeFileSync(join(root, 'pubspec.yaml'), 'name: servicios_app\ndependencies:\n  flutter:\n    sdk: flutter\n');
  const apps = findRunApps(root);
  assert.equal(apps.length, 1);
  assert.deepEqual(apps[0]!.stack, ['flutter']);
  assert.equal(apps[0]!.name, 'servicios_app');
  assert.ok(apps[0]!.scripts.includes('flutter:web'));
  assert.equal(defaultRunApp(apps, root)?.path, '.');
  assert.equal(resolveRunApp(root, '.')?.app.name, 'servicios_app');
});

test('un pubspec de Dart puro (sin Flutter) no es una app ejecutable', () => {
  const root = mkdtempSync(join(tmpdir(), 'g-dart-'));
  writeFileSync(join(root, 'pubspec.yaml'), 'name: utilidades\ndependencies:\n  http: ^1.0.0\n');
  assert.equal(findRunApps(root).length, 0);
});

test('Flutter dentro de un monorepo con una API de Node', () => {
  const root = mkdtempSync(join(tmpdir(), 'g-mono-'));
  mkdirSync(join(root, 'servicios-app'));
  mkdirSync(join(root, 'servicios-api'));
  writeFileSync(join(root, 'servicios-app', 'pubspec.yaml'), 'name: app\ndependencies:\n  flutter:\n    sdk: flutter\n');
  writeFileSync(join(root, 'servicios-api', 'package.json'), JSON.stringify({ name: 'api', scripts: { dev: 'nest start' } }));
  const apps = findRunApps(root);
  assert.deepEqual(apps.map((a) => a.path).sort(), ['servicios-api', 'servicios-app']);
});

test('lenguaje de archivos Dart, Kotlin, Swift y Dockerfile', () => {
  assert.equal(languageOf('lib/billetera.dart'), 'dart');
  assert.equal(languageOf('android/app/build.gradle.kts'), 'kotlin');
  assert.equal(languageOf('ios/Runner/AppDelegate.swift'), 'swift');
  assert.equal(languageOf('Dockerfile'), 'dockerfile');
  assert.equal(languageOf('ios/Podfile'), 'ruby');
});
