# Building the SolPortal Firefox add-on from source

These steps reproduce the submitted Firefox package exactly.

Requirements: Node.js 22 and npm 10. Linux or macOS.

```
npm ci
npm run build:ext
node extension/scripts/firefox.mjs solportal-firefox.zip
```

- `npm ci` installs the exact dependency versions from `package-lock.json`.
- `npm run build:ext` bundles the extension with Vite into `extension/dist`.
- `extension/scripts/firefox.mjs` copies that build to `extension/dist-firefox`,
  adds the Firefox manifest settings (gecko id `wallet@solportal.app`,
  `background.scripts`, data collection permissions) and writes the zip.

The extension source is in `extension/src`. Shared wallet code is in `src/`.
