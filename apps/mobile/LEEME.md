# App móvil (Capacitor)

Usa **el mismo código Angular** que la PWA y el escritorio (`apps/ui`, configuración `mobile`).

Primera vez (en tu Mac, requiere Android Studio y/o Xcode):

```bash
cd apps/mobile
npm install
npm run sync          # compila la UI (mobile) y copia a los proyectos nativos
npm run add:android   # crea apps/mobile/android
npm run add:ios       # crea apps/mobile/ios
```

Íconos y splash (Android/iOS) desde `assets/` (logo de Guardian ya incluido):

```bash
npm run assets        # genera los íconos adaptativos y el splash en android/ e ios/
```

Builds de release: `npm run build:android` (AAB para Play Store) y `npm run build:ios` (archivo para App Store).

Orígenes que la API acepta para la app (ver `config/app.config.yaml` → `appOrigins`):
- iOS: `capacitor://localhost`
- Android: `https://localhost`

Seguridad:
- `cleartext: false` y `allowMixedContent: false`: solo HTTPS.
- `webContentsDebuggingEnabled: false` en release.
- El token de la API vive solo en memoria (regla SEC-COOKIE).
