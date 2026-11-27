import { ApplicationConfig, isDevMode, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withComponentInputBinding, withViewTransitions } from '@angular/router';
import { provideServiceWorker } from '@angular/service-worker';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // Transiciones entre pantallas: .guardian/design/transitions/pantallas.md
    provideRouter(routes, withComponentInputBinding(), withViewTransitions({ skipInitialTransition: true })),
    // PWA siempre: funciona offline e instalable. En Electron no se registra (file/app://).
    provideServiceWorker('ngsw-worker.js', {
      enabled: !isDevMode() && typeof window !== 'undefined' && location.protocol === 'https:',
      registrationStrategy: 'registerWhenStable:30000',
    }),
  ],
};
