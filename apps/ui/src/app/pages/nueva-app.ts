import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { BLUEPRINT_CATALOG, COLOR_PRESETS, SCREEN_CATALOG, type ChargeKindDto, type CreateAppDto, type DataDesignDto, type DesignSetupDto } from '@guardian/contracts';
import { GuardianClient } from '../core/guardian-client';
import { DesignForm } from '../shared/design-form';
import { Icon } from '../shared/icon';
import { ConfigLink } from '../shared/config-link';
import { TechLogo } from '../shared/tech-stack';
import { techIdFor } from '../shared/tech-logos';

type Step = 'idea' | 'arquitectura' | 'datos' | 'diseno' | 'funciones' | 'resumen';

/** Funcionalidades completas (skills de Guardian) que se pueden agregar desde el principio. */
const FEATURES: { id: string; icon: string; title: string; text: string }[] = [
  { id: 'cuenta-acceso', icon: 'user', title: 'Cuenta y acceso', text: 'Registro, verificación por código, inicio de sesión, recuperar contraseña, perfil y usuarios.' },
  { id: 'pagos-cobros', icon: 'cart', title: 'Pagos y cobros', text: 'Libro de movimientos, pago con Azul, pago retenido, comisiones y reembolsos.' },
  { id: 'comunicacion', icon: 'chat', title: 'Comunicación', text: 'Correos, notificaciones, push y mensajes entre cliente y negocio.' },
  { id: 'operacion-negocio', icon: 'layers', title: 'Operación del negocio', text: 'Catálogo y búsqueda, archivos, reseñas, moderación y panel de administración.' },
  { id: 'api-integraciones', icon: 'server', title: 'API e integraciones', text: 'Swagger, llaves de API para terceros y webhooks firmados.' },
  { id: 'asistente-ia', icon: 'spark', title: 'Asistente con IA', text: 'Chat del asistente en la app con el conocimiento de tu negocio.' },
];

interface Kind {
  id: string;
  icon: string;
  title: string;
  text: string;
  blueprint?: string;
  platforms?: ('movil' | 'escritorio')[];
  data?: Partial<DataDesignDto>;
  entities?: string;
  screens?: string[];
  features?: string[];
}

/** Tipos de app: al elegir uno, el asistente deja preseleccionadas las opciones recomendadas. */
const KINDS: Kind[] = [
  { id: 'tienda', icon: 'cart', title: 'Tienda en línea', text: 'Catálogo, carrito, pedidos y pagos.', blueprint: 'web-api', platforms: ['movil'], data: { money: 'simple', charges: ['impuestos', 'descuentos'], multiTenant: false }, entities: 'productos, categorias, clientes, pedidos, pagos', screens: ['login', 'registro', 'inicio', 'listado', 'detalle', 'pagos'], features: ['cuenta-acceso', 'pagos-cobros', 'comunicacion', 'operacion-negocio'] },
  { id: 'reservas', icon: 'clock', title: 'Reservas y citas', text: 'Agenda, horarios, recordatorios y cobro.', blueprint: 'web-api', platforms: ['movil'], data: { money: 'simple', charges: [], multiTenant: false }, entities: 'servicios, horarios, clientes, reservas, pagos', screens: ['login', 'registro', 'inicio', 'listado', 'formulario'], features: ['cuenta-acceso', 'pagos-cobros', 'comunicacion'] },
  { id: 'escolar', icon: 'book', title: 'Gestión escolar', text: 'Estudiantes, cursos, notas y cuotas.', blueprint: 'web-api', data: { money: 'libro', charges: ['recurrentes', 'mora', 'descuentos'], multiTenant: true, reports: true }, entities: 'estudiantes, cursos, inscripciones, calificaciones, cuotas, pagos', screens: ['login', 'inicio', 'listado', 'detalle', 'formulario', 'pagos'], features: ['cuenta-acceso', 'pagos-cobros', 'comunicacion', 'operacion-negocio'] },
  { id: 'marketplace', icon: 'bag', title: 'Marketplace de servicios', text: 'Clientes, negocios y administración.', blueprint: 'facciones', platforms: ['movil'], data: { money: 'libro', charges: ['comisiones'], multiTenant: true }, entities: 'negocios, servicios, clientes, pedidos, pagos, resenas', screens: ['login', 'registro', 'inicio', 'listado', 'detalle', 'pagos'], features: ['cuenta-acceso', 'pagos-cobros', 'comunicacion', 'operacion-negocio'] },
  { id: 'gestion', icon: 'chart', title: 'Gestión interna (ERP/CRM)', text: 'Clientes, ventas, facturas y reportes.', blueprint: 'web-api', platforms: ['escritorio'], data: { money: 'libro', charges: ['impuestos'], multiTenant: false, reports: true }, entities: 'clientes, contactos, oportunidades, facturas, pagos', screens: ['login', 'inicio', 'listado', 'detalle', 'formulario'], features: ['cuenta-acceso', 'pagos-cobros', 'api-integraciones'] },
  { id: 'api', icon: 'server', title: 'Solo una API', text: 'Para otras apps o integraciones.', blueprint: 'api', data: { money: 'ninguno', charges: [] }, features: ['cuenta-acceso', 'api-integraciones'] },
  { id: 'otra', icon: 'spark', title: 'Otra', text: 'Eliges todo tú, paso a paso.' },
];

const CHARGES: { id: ChargeKindDto; label: string; text: string }[] = [
  { id: 'recurrentes', label: 'Cargos recurrentes', text: 'Mensualidades, cuotas o suscripciones que se generan solas.' },
  { id: 'mora', label: 'Recargos por mora', text: 'Recargo calculado por días vencidos y tasa vigente.' },
  { id: 'impuestos', label: 'Impuestos', text: 'Tasas versionadas por fecha (ITBIS, IVA…).' },
  { id: 'descuentos', label: 'Descuentos', text: 'Reglas con vigencia, aplicadas antes de impuestos.' },
  { id: 'comisiones', label: 'Comisiones', text: 'Calculadas por regla y registradas como movimientos.' },
];

/**
 * Asistente para crear una app nueva. Empieza por la arquitectura (stack, partes y
 * seguridad) y por el diseño de datos (negocio, montos, cargos automáticos, escala);
 * Guardian lo guarda en .guardian/architecture.yaml y lo hace cumplir en cada propuesta.
 * Diseño: tarjetas de selección como la bienvenida (.guardian/design/selection/).
 */
@Component({
  selector: 'app-nueva-app',
  imports: [DesignForm, FormsModule, Icon, RouterLink, TechLogo, ConfigLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="wizard">
      <header class="head">
        <a class="back" routerLink="/bienvenida"><app-icon name="back" [size]="18" /> Volver</a>
        <h1>Crear una app nueva</h1>
        <p class="muted">Primero la arquitectura; después Guardian guía cada paso con las mejores prácticas de Angular, NestJS y PostgreSQL.</p>
        <ol class="steps" aria-label="Pasos">
          @for (s of stepList(); track s.id; let i = $index) {
            <li [class.is-on]="step() === s.id" [class.is-done]="stepIndex() > i">
              <span class="steps__n">{{ stepIndex() > i ? '✓' : i + 1 }}</span>{{ s.label }}
            </li>
          }
        </ol>
      </header>

      @if (!client.isDesktop) {
        <p class="badge badge-danger" role="alert">Crear una app local solo está disponible en la app de escritorio.</p>
      }

      @switch (step()) {
        @case ('idea') {
          <section class="card">
            <label class="field">Nombre de la app
              <input [ngModel]="name()" (ngModelChange)="name.set($event)" name="name" placeholder="mi-app" autocomplete="off" spellcheck="false" aria-describedby="name-help" />
            </label>
            <p id="name-help" class="hint" [class.hint--bad]="name() && !nameOk()">Minúsculas, números y guiones (2 a 40). Será la carpeta del proyecto.</p>
          </section>
          <section class="card">
            <h2>¿Qué vas a crear?</h2>
            <p class="hint">Guardian deja listas las opciones recomendadas para ese tipo de app. Puedes cambiarlas en los pasos siguientes.</p>
            <div class="cards three" role="radiogroup" aria-label="Tipo de app">
              @for (k of kinds; track k.id) {
                <button type="button" class="opt kind" role="radio" [attr.aria-checked]="kind() === k.id" [class.is-selected]="kind() === k.id" (click)="pickKind(k)">
                  <span class="kind__icon"><app-icon [name]="k.icon" [size]="18" /></span>
                  <strong>{{ k.title }}</strong><span class="muted">{{ k.text }}</span>
                </button>
              }
            </div>
            <label class="field">Descríbela en tus palabras (opcional)
              <textarea rows="3" [ngModel]="data().domain" (ngModelChange)="patch({ domain: $event })" name="idea" placeholder="Ej.: una app para que los colegios cobren las cuotas, envíen las notas y avisen a los padres."></textarea>
            </label>
          </section>
        }

        @case ('arquitectura') {
          <section class="card">
            <h2>Arquitectura</h2>
            <div class="cards" role="radiogroup" aria-label="Arquitectura">
              @for (b of blueprints; track b.id) {
                <button type="button" class="opt" role="radio" [attr.aria-checked]="blueprint() === b.id" [class.is-selected]="blueprint() === b.id" (click)="blueprint.set(b.id)">
                  <strong>{{ b.title }} @if (b.recommended) { <span class="tag">Recomendada</span> }</strong>
                  <span class="muted">{{ b.summary }}</span>
                  <span class="chips">@for (t of b.stack; track t) { <span class="chip"><app-tech-logo [id]="techIdFor(t)" [size]="12" />{{ t }}</span> }</span>
                </button>
              }
            </div>
          </section>

          @if (hasWeb()) {
            <section class="card">
              <h2>Plataformas</h2>
              <p class="hint">La web siempre se incluye. Guardian agrega los builds de producción de lo que elijas: Capacitor (el sucesor de Cordova) para Android/iOS y Electron para escritorio.</p>
              <label class="check"><input type="checkbox" [checked]="hasPlatform('movil')" [disabled]="blueprint() === 'movil'" (change)="togglePlatform('movil')" /> <span><strong>App móvil (Android e iOS)</strong><span class="muted">npm run build:android · npm run build:ios</span></span></label>
              <label class="check"><input type="checkbox" [checked]="hasPlatform('escritorio')" [disabled]="blueprint() === 'escritorio'" (change)="togglePlatform('escritorio')" /> <span><strong>App de escritorio (macOS, Windows, Linux)</strong><span class="muted">npm run build:desktop con electron-builder</span></span></label>
            </section>
          }

          @if (hasApi()) {
            <section class="card two">
              <div>
                <h2>Base de datos</h2>
                <div class="seg" role="radiogroup" aria-label="Base de datos">
                  <button type="button" role="radio" [attr.aria-checked]="database() === 'postgres'" [class.is-on]="database() === 'postgres'" (click)="database.set('postgres')">PostgreSQL relacional</button>
                  <button type="button" role="radio" [attr.aria-checked]="database() === 'ninguna'" [class.is-on]="database() === 'ninguna'" (click)="database.set('ninguna')">Sin base de datos</button>
                </div>
              </div>
              <div>
                <h2>Autenticación</h2>
                <div class="seg" role="radiogroup" aria-label="Autenticación">
                  <button type="button" role="radio" [attr.aria-checked]="auth() === 'sesion-cookie'" [class.is-on]="auth() === 'sesion-cookie'" (click)="auth.set('sesion-cookie')">Sesión en cookie</button>
                  <button type="button" role="radio" [attr.aria-checked]="auth() === 'jwt-rotativo'" [class.is-on]="auth() === 'jwt-rotativo'" (click)="auth.set('jwt-rotativo')">JWT rotativo</button>
                  <button type="button" role="radio" [attr.aria-checked]="auth() === 'ninguna'" [class.is-on]="auth() === 'ninguna'" (click)="auth.set('ninguna')">Ninguna</button>
                </div>
                <p class="hint">Cookie httpOnly + SameSite + CSRF es la opción más segura para web; nunca tokens en localStorage.</p>
              </div>
            </section>
          }
        }

        @case ('datos') {
          <section class="card">
            <h2>El negocio</h2>
            <label class="field">¿Qué hace la app?
              <textarea rows="3" [ngModel]="data().domain" (ngModelChange)="patch({ domain: $event })" name="domain" placeholder="Ej.: cobro de cuotas de condominios con pagos parciales y estados de cuenta"></textarea>
            </label>
            <label class="field">Entidades principales (separadas por comas)
              <input [ngModel]="entitiesText()" (ngModelChange)="entitiesText.set($event)" name="entities" placeholder="clientes, contratos, facturas, pagos" />
            </label>
            <label class="check"><input type="checkbox" [ngModel]="data().multiTenant" (ngModelChange)="patch({ multiTenant: $event })" name="tenant" /> <span>Varias empresas en la misma base (multiempresa con Row Level Security)</span></label>
          </section>

          <section class="card">
            <h2>Montos y dinero</h2>
            <div class="cards three" role="radiogroup" aria-label="Montos">
              @for (m of moneyOptions; track m.id) {
                <button type="button" class="opt" role="radio" [attr.aria-checked]="data().money === m.id" [class.is-selected]="data().money === m.id" (click)="patch({ money: m.id })">
                  <strong>{{ m.title }}</strong><span class="muted">{{ m.text }}</span>
                </button>
              }
            </div>
            @if (data().money !== 'ninguno') {
              <label class="field narrow">Moneda principal
                <select [ngModel]="data().currency" (ngModelChange)="patch({ currency: $event })" name="currency">
                  <option value="DOP">DOP · Peso dominicano</option>
                  <option value="USD">USD · Dólar</option>
                  <option value="EUR">EUR · Euro</option>
                  <option value="MXN">MXN · Peso mexicano</option>
                  <option value="COP">COP · Peso colombiano</option>
                </select>
              </label>
              <h3>Procesos automáticos de cargos</h3>
              <ul class="list">
                @for (c of charges; track c.id) {
                  <li><label class="check"><input type="checkbox" [checked]="data().charges.includes(c.id)" (change)="toggleCharge(c.id)" /> <span><strong>{{ c.label }}</strong><span class="muted">{{ c.text }}</span></span></label></li>
                }
              </ul>
              @if (data().charges.length) {
                <p class="hint">Se ejecutan en un job programado de Nest, idempotente (una vez por regla y periodo) y con bloqueo SKIP LOCKED para no cobrar dos veces.</p>
              }
            }
          </section>

          <section class="card">
            <h2>Volumen de datos</h2>
            <div class="cards three" role="radiogroup" aria-label="Escala">
              @for (sc of scaleOptions; track sc.id) {
                <button type="button" class="opt" role="radio" [attr.aria-checked]="data().scale === sc.id" [class.is-selected]="data().scale === sc.id" (click)="patch({ scale: sc.id })">
                  <strong>{{ sc.title }}</strong><span class="muted">{{ sc.text }}</span>
                </button>
              }
            </div>
            <label class="check"><input type="checkbox" [ngModel]="data().reports" (ngModelChange)="patch({ reports: $event })" name="reports" /> <span>Reportes con vistas y vistas materializadas</span></label>
            <label class="check"><input type="checkbox" [ngModel]="data().audit" (ngModelChange)="patch({ audit: $event })" name="audit" /> <span>Tabla de auditoría (quién cambió qué y cuándo)</span></label>
          </section>
        }

        @case ('diseno') {
          <app-design-form [(value)]="design" />
        }

        @case ('funciones') {
          <section class="card">
            <h2>Funcionalidades completas</h2>
            <p class="hint">Cada una llega dividida en pasos pequeños (Skills): la IA construye uno a la vez y Guardian verifica en el código lo que se hizo. Puedes agregar o quitar después en Skills.</p>
            <div class="cards" role="group" aria-label="Funcionalidades">
              @for (f of features; track f.id) {
                <button type="button" class="opt kind" [attr.aria-pressed]="chosen().includes(f.id)" [class.is-selected]="chosen().includes(f.id)" (click)="toggleFeature(f.id)">
                  <span class="kind__icon"><app-icon [name]="chosen().includes(f.id) ? 'check' : f.icon" [size]="18" /></span>
                  <strong>{{ f.title }}</strong><span class="muted">{{ f.text }}</span>
                </button>
              }
            </div>
          </section>
        }

        @case ('resumen') {
          <section class="card">
            <h2>{{ name() }} · {{ blueprintTitle() }}</h2>
            <ol class="phases">
              <li><span class="bubble tone-info"><app-icon name="terminal" [size]="18" /></span><div><strong>1. Estructura oficial</strong><span class="muted">Guardian prepara el monorepo y te propone los comandos de Angular CLI y Nest CLI (strict, zoneless) y las dependencias de seguridad. Cada comando te pide permiso.</span></div></li>
              <li><span class="bubble tone-accent"><app-icon name="layers" [size]="18" /></span><div><strong>2. Diseño de arquitectura{{ database() === 'postgres' ? ' y base de datos' : '' }}</strong><span class="muted">La IA entrega docs/arquitectura.md{{ database() === 'postgres' ? ', el modelo relacional (diagrama ER), índices, vistas, migraciones' + (data().charges.length ? ' y el flujo de cargos automáticos' : '') : '' }}. Lo revisas y apruebas.</span></div></li>
              <li><span class="bubble tone-accent"><app-icon name="spark" [size]="18" /></span><div><strong>3. Diseño visual</strong><span class="muted">Tokens de color ({{ design().primary }}), tipografía y forma en el código; luego {{ screenTitles() || 'las pantallas' }}, cada una con sus referencias.</span></div></li>
              <li><span class="bubble tone-success"><app-icon name="shield" [size]="18" /></span><div><strong>4. Base segura</strong><span class="muted">Helmet, validación estricta, CORS con lista blanca, límite de peticiones, configuración validada, errores sin trazas, CSP{{ blueprint() === 'escritorio' ? ', Electron aislado' : '' }}.</span></div></li>
              <li><span class="bubble tone-info"><app-icon name="rocket" [size]="18" /></span><div><strong>5. Ejecutar y empaquetar</strong><span class="muted"><code>npm run dev</code> abre la web{{ hasApi() ? ' y la API' : '' }} en «Ejecutar» (vista móvil y escritorio). Builds listos: web{{ hasApi() ? ', API' : '' }}{{ hasPlatform('movil') ? ', Android/iOS' : '' }}{{ hasPlatform('escritorio') ? ', escritorio' : '' }}.</span></div></li>
            </ol>
            @if (database() === 'postgres') {
              <h3>Reglas de datos que Guardian hará cumplir</h3>
              <ul class="rules">
                @for (r of dataRules(); track r) { <li><app-icon name="check" [size]="16" /> {{ r }}</li> }
              </ul>
            }
            @if (chosen().length) {
              <h3>Funcionalidades que se agregan</h3>
              <p class="hint">{{ chosenTitles() }}</p>
            }
            <p class="hint">Se guarda en <app-config-link path=".guardian/architecture.yaml" />. Las propuestas de la IA que no la respeten se rechazan y vuelven a la IA con el motivo.</p>
          </section>
        }
      }

      @if (error()) { <p class="badge badge-danger" role="alert">{{ error() }}</p> }

      <footer class="actions">
        @if (stepIndex() > 0) {
          <button type="button" class="btn btn-ghost" (click)="prev()">Atrás</button>
        }
        @if (step() !== 'resumen') {
          <button type="button" class="btn btn-primary" [disabled]="!canNext()" (click)="next()">Continuar <app-icon name="arrow" [size]="18" /></button>
        } @else {
          <button type="button" class="btn btn-primary" [disabled]="busy() || !client.isDesktop" (click)="create()">
            <app-icon name="folder" [size]="18" /> {{ busy() ? 'Creando…' : 'Elegir carpeta y crear' }}
          </button>
        }
      </footer>
    </section>
  `,
  styles: `
    :host { display: block; min-height: 100dvh; background: var(--color-surface-alt); }
    .wizard { max-width: 1180px; margin: 0 auto; padding: var(--space-6) var(--space-4); display: grid; gap: var(--space-4); }
    .head h1 { margin: var(--space-2) 0 var(--space-1); font-size: var(--font-2xl); }
    .head p { margin: 0; }
    .back { display: inline-flex; align-items: center; gap: var(--space-1); color: var(--color-text-muted); text-decoration: none; font-size: var(--font-sm); }
    .steps { list-style: none; display: flex; flex-wrap: wrap; gap: var(--space-2); margin: var(--space-4) 0 0; padding: 0; }
    .steps li { display: inline-flex; align-items: center; gap: var(--space-2); padding: var(--space-1) var(--space-3); border-radius: var(--radius-full); background: var(--color-surface); color: var(--color-text-muted); font-size: var(--font-sm); }
    .steps li.is-on { background: var(--color-primary); color: var(--color-primary-contrast); }
    .steps li.is-done { color: var(--color-success); }
    .steps__n { display: grid; place-items: center; width: 22px; height: 22px; border-radius: var(--radius-full); background: var(--color-surface-alt); color: var(--color-text); font-size: var(--font-xs); }
    .card { display: grid; gap: var(--space-3); padding: var(--space-6); border-radius: var(--radius-xl); background: var(--color-surface); }
    .card.two { grid-template-columns: 1fr; }
    h2 { margin: 0; font-size: var(--font-lg); font-weight: 500; }
    h3 { margin: var(--space-2) 0 0; font-size: var(--font-base); font-weight: 500; }
    .field { display: grid; gap: var(--space-1); font-size: var(--font-sm); }
    .field.narrow { max-width: 320px; }
    .hint { margin: 0; font-size: var(--font-xs); color: var(--color-text-muted); }
    .hint--bad { color: var(--color-danger); }
    .cards { display: grid; gap: var(--space-3); grid-template-columns: 1fr; }
    .kind { position: relative; }
    .kind__icon { display: grid; place-items: center; width: 34px; height: 34px; margin-bottom: var(--space-1); border-radius: var(--radius-full); background: var(--color-primary-soft); color: var(--color-primary); }
    .opt {
      display: grid; gap: var(--space-2); align-content: start; text-align: left;
      padding: var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-lg);
      background: var(--color-surface); color: var(--color-text); font: inherit; cursor: pointer;
      transition: transform var(--dur-base) var(--ease-standard), border-color var(--dur-base) var(--ease-standard);
    }
    .opt:hover { transform: translateY(-2px); }
    .opt:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
    .opt.is-selected { border-color: var(--color-primary); background: var(--color-primary-soft); }
    .tag { margin-left: var(--space-2); padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--color-success-soft); color: var(--color-success); font-size: var(--font-xs); font-weight: 500; }
    .chips { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    .chip { display: inline-flex; align-items: center; gap: var(--space-1); padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--color-surface-alt); font-size: var(--font-xs); }
    .seg { display: flex; flex-wrap: wrap; gap: var(--space-1); padding: var(--space-1); border-radius: var(--radius-full); background: var(--color-surface-alt); width: fit-content; }
    .seg button { min-height: 36px; padding: 0 var(--space-4); border: 0; border-radius: var(--radius-full); background: transparent; color: var(--color-text-muted); font: inherit; font-size: var(--font-sm); cursor: pointer; }
    .seg button.is-on { background: var(--color-surface); color: var(--color-text); box-shadow: 0 2px 8px var(--color-shadow-soft); }
    .check { display: flex; gap: var(--space-3); align-items: flex-start; font-size: var(--font-sm); cursor: pointer; }
    .check input { flex: none; width: 18px; height: 18px; min-height: 0; margin: 2px 0 0; padding: 0; accent-color: var(--color-primary); }
    .check > span { display: grid; gap: var(--space-1); }
    .list, .rules { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
    .rules li { display: flex; gap: var(--space-2); align-items: flex-start; font-size: var(--font-sm); }
    .rules app-icon { color: var(--color-success); flex: none; }
    .phases { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-3); }
    .phases li { display: flex; gap: var(--space-3); align-items: flex-start; }
    .phases div { display: grid; gap: var(--space-1); font-size: var(--font-sm); }
    .bubble { display: grid; place-items: center; flex: none; width: 40px; height: 40px; border-radius: var(--radius-full); }
    .tone-info { background: var(--color-info-soft); color: var(--color-info); }
    .tone-accent { background: var(--color-accent-soft); color: var(--color-accent); }
    .tone-success { background: var(--color-success-soft); color: var(--color-success); }
    .actions { display: flex; justify-content: flex-end; gap: var(--space-3); }
    .btn-primary { display: inline-flex; align-items: center; gap: var(--space-2); }
    code { font-size: var(--font-xs); }
    @media (min-width: 720px) {
      .wizard { padding: var(--space-8); }
      .cards { grid-template-columns: repeat(2, 1fr); }
      .cards.three { grid-template-columns: repeat(3, 1fr); }
      .card.two { grid-template-columns: 1fr 1fr; }
    }
    @media (prefers-reduced-motion: reduce) { .opt:hover { transform: none; } }
  `,
})
export class NuevaApp {
  protected readonly techIdFor = techIdFor;
  protected readonly client = inject(GuardianClient);
  private readonly router = inject(Router);
  protected readonly blueprints = BLUEPRINT_CATALOG;
  protected readonly charges = CHARGES;
  protected readonly moneyOptions = [
    { id: 'ninguno' as const, title: 'Sin montos', text: 'La app no maneja dinero.' },
    { id: 'simple' as const, title: 'Montos simples', text: 'Precios, totales y pagos en numeric(14,2).' },
    { id: 'libro' as const, title: 'Libro de movimientos', text: 'Doble partida inmutable, saldos por vista. Para cobros, cuentas y finanzas.' },
  ];
  protected readonly scaleOptions = [
    { id: 'pequena' as const, title: 'Pequeña', text: 'Miles de registros.' },
    { id: 'mediana' as const, title: 'Mediana', text: 'Cientos de miles: índices por consulta y paginación por cursor.' },
    { id: 'grande' as const, title: 'Grande', text: 'Millones: particiones por fecha, BRIN, vistas materializadas y réplica de lectura.' },
  ];

  protected readonly kinds = KINDS;
  protected readonly features = FEATURES;
  protected readonly kind = signal<string>('');
  /** Funcionalidades (skills) a agregar al crear la app. */
  protected readonly chosen = signal<string[]>(['cuenta-acceso']);
  protected readonly chosenTitles = computed(() => FEATURES.filter((f) => this.chosen().includes(f.id)).map((f) => f.title).join(' · '));
  protected readonly step = signal<Step>('idea');
  protected readonly name = signal('');
  protected readonly blueprint = signal('web-api');
  protected readonly database = signal<'postgres' | 'ninguna'>('postgres');
  protected readonly auth = signal<'sesion-cookie' | 'jwt-rotativo' | 'ninguna'>('sesion-cookie');
  protected readonly data = signal<DataDesignDto>({ domain: '', entities: [], multiTenant: false, money: 'ninguno', currency: 'DOP', charges: [], scale: 'mediana', reports: true, audit: true });
  protected readonly entitiesText = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  protected readonly hasApi = computed(() => BLUEPRINT_CATALOG.find((b) => b.id === this.blueprint())?.api ?? false);
  /** Diseño visual: marca, colores, forma, tipografía y pantallas (login, registro…). */
  protected readonly design = signal<DesignSetupDto>({ primary: COLOR_PRESETS[0]!.hex, neutral: 'neutro', themes: 'ambos', shape: 'redondeado', font: 'sistema', screens: [{ id: 'login' }, { id: 'inicio' }] });
  protected readonly hasWeb = computed(() => this.blueprint() !== 'api');
  private readonly extraPlatforms = signal<('movil' | 'escritorio')[]>([]);
  protected hasPlatform(p: 'movil' | 'escritorio'): boolean {
    return this.blueprint() === p || this.extraPlatforms().includes(p);
  }
  protected togglePlatform(p: 'movil' | 'escritorio'): void {
    this.extraPlatforms.update((l) => (l.includes(p) ? l.filter((x) => x !== p) : [...l, p]));
  }
  protected readonly screenTitles = computed(() =>
    (this.design().screens ?? []).map((s) => SCREEN_CATALOG.find((c) => c.id === s.id)?.title ?? s.title ?? s.id).join(', '),
  );
  protected readonly usesDb = computed(() => this.hasApi() && this.database() === 'postgres');
  protected readonly blueprintTitle = computed(() => BLUEPRINT_CATALOG.find((b) => b.id === this.blueprint())?.title ?? '');
  protected readonly nameOk = computed(() => /^[a-z0-9][a-z0-9-]{1,39}$/.test(this.name()));
  protected readonly stepList = computed(() => [
    { id: 'idea' as const, label: 'Tu app' },
    { id: 'arquitectura' as const, label: 'Arquitectura' },
    ...(this.usesDb() ? [{ id: 'datos' as const, label: 'Datos y negocio' }] : []),
    ...(this.hasWeb() ? [{ id: 'diseno' as const, label: 'Diseño' }] : []),
    { id: 'funciones' as const, label: 'Funcionalidades' },
    { id: 'resumen' as const, label: 'Resumen' },
  ]);
  protected readonly stepIndex = computed(() => this.stepList().findIndex((s) => s.id === this.step()));
  protected readonly canNext = computed(() => (this.step() === 'idea' ? this.nameOk() && !!this.kind() : true));

  /** Deja preseleccionado lo recomendado para el tipo de app. */
  protected pickKind(k: Kind): void {
    this.kind.set(k.id);
    if (k.blueprint) this.blueprint.set(k.blueprint);
    if (k.platforms) this.extraPlatforms.set(k.platforms.filter((p) => p !== this.blueprint()));
    if (k.data) this.patch(k.data);
    if (k.entities) this.entitiesText.set(k.entities);
    if (k.screens) this.design.update((d) => ({ ...d, screens: k.screens!.map((id) => ({ id })) }));
    if (k.features) this.chosen.set(k.features);
  }

  protected toggleFeature(id: string): void {
    this.chosen.update((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));
  }
  protected readonly dataRules = computed(() => {
    const d = this.data();
    const r = [
      'Claves bigint identity internas y public_id uuid para la API; claves foráneas siempre indexadas.',
      'Fechas timestamptz; created_at / updated_at con trigger; CHECK para reglas del negocio.',
      'Sin SELECT *, sin SQL con valores interpolados, sin serial.',
    ];
    if (d.money !== 'ninguno') r.push(`Montos en numeric(14,2) (${d.currency}), nunca float.`);
    if (d.money === 'libro') r.push('Movimientos inmutables con doble partida: se corrige con reversos, nunca con UPDATE/DELETE.');
    if (d.multiTenant) r.push('tenant_id en cada tabla, primero en los índices, y Row Level Security.');
    if (d.reports) r.push('Reportes desde vistas v_* y vistas materializadas mv_* con REFRESH CONCURRENTLY.');
    if (d.scale === 'grande') r.push('Particiones mensuales, índices BRIN y paginación por cursor (sin OFFSET).');
    return r;
  });

  protected patch(p: Partial<DataDesignDto>): void {
    this.data.update((d) => ({ ...d, ...p }));
  }

  protected toggleCharge(id: ChargeKindDto): void {
    this.data.update((d) => ({ ...d, charges: d.charges.includes(id) ? d.charges.filter((c) => c !== id) : [...d.charges, id] }));
  }

  protected next(): void {
    const list = this.stepList();
    const i = this.stepIndex();
    if (i < list.length - 1) this.step.set(list[i + 1].id);
  }

  protected prev(): void {
    const i = this.stepIndex();
    if (i > 0) this.step.set(this.stepList()[i - 1].id);
  }

  protected async create(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    const input: CreateAppDto = {
      name: this.name(),
      blueprint: this.blueprint(),
      database: this.usesDb() ? 'postgres' : 'ninguna',
      auth: this.hasApi() ? this.auth() : 'ninguna',
      data: this.usesDb()
        ? { ...this.data(), entities: this.entitiesText().split(',').map((e) => e.trim()).filter(Boolean) }
        : undefined,
      design: this.hasWeb() ? { ...this.design(), name: this.design().name || this.name() } : undefined,
      platforms: this.hasWeb() ? this.extraPlatforms() : undefined,
    };
    try {
      const r = await this.client.createProject(input);
      if (!r.canceled) {
        // Las funcionalidades elegidas quedan en el plan de construcción (Skills).
        for (const id of this.chosen()) {
          try {
            await this.client.skillInstall(id);
          } catch {
            /* se puede agregar después desde Skills */
          }
        }
        await this.router.navigate(['/arquitectura']);
      }
    } catch (e) {
      this.error.set((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      this.busy.set(false);
    }
  }
}
