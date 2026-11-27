import { computed, resource, type ResourceOptions, type ResourceRef, type Signal } from '@angular/core';

/**
 * `resource()` que no tumba la vista cuando la carga falla.
 *
 * En Angular 22, leer `value()` de un recurso en error LANZA `ResourceValueError`: la plantilla
 * entera se rompe y nunca llega a la rama `@if (x.error())` que muestra el motivo. Aquí `value()`
 * devuelve `undefined` mientras haya error (lo mismo que mientras carga), y `error()`,
 * `isLoading()`, `hasValue()`, `status()` y `reload()` siguen siendo los del recurso original.
 */
export type SafeResource<T> = Omit<ResourceRef<T | undefined>, 'value'> & { readonly value: Signal<T | undefined> };

export function safeResource<T, R>(opts: ResourceOptions<T, R>): SafeResource<T> {
  const ref = resource(opts) as ResourceRef<T | undefined>;
  const value = computed(() => (ref.hasValue() ? ref.value() : undefined));
  return new Proxy(ref, {
    get(target, prop) {
      if (prop === 'value') return value;
      const v = Reflect.get(target, prop, target);
      // Señales propias (error, isLoading, status…) tal cual; métodos de la clase (reload, hasValue…) atados al recurso.
      return typeof v === 'function' && !Object.prototype.hasOwnProperty.call(target, prop) ? v.bind(target) : v;
    },
  }) as unknown as SafeResource<T>;
}

/** Mensaje legible del error de un recurso (o vacío). */
export function resourceError(r: { error(): unknown }): string {
  const e = r.error();
  if (!e) return '';
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
