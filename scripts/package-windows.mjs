// Build the Windows test package with:
//   npm run package:windows
import { build } from 'electron-builder'

const result = await build({
  config: {
    appId: 'com.universalinspection.quoteflowpro',
    productName: 'QuoteFlow Pro',
    copyright: 'Copyright © 2026 Universal Inspection Co. Ltd.',
    directories: {
      output: 'dist/releases',
      buildResources: 'build',
    },
    files: [
      'dist/**/*',
      'electron/**/*',
      'package.json',
      // Runtime dependencies required by electron/main.cjs and electron-updater.
      'node_modules/electron-updater/**',
      'node_modules/fetch-blob/**',
      'node_modules/gaxios/**',
      'node_modules/ecdsa-sig-formatter/**',
      'node_modules/@jridgewell/trace-mapping/**',
      'node_modules/@emnapi/wasi-threads/**',
      'node_modules/@emnapi/core/**',
      'node_modules/@emnapi/runtime/**',
      'node_modules/@tybys/wasm-util/**',
      'node_modules/@types/node/**',
      'node_modules/lightningcss/**',
      'node_modules/@jridgewell/gen-mapping/**',
    ],
    extraMetadata: {
      version: '3.0.0',
    },
    win: {
      icon: 'build/icon.ico',
      target: [
        { target: 'nsis', arch: ['x64'] },
        { target: 'portable', arch: ['x64'] },
      ],
    },
    nsis: {
      oneClick: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: 'QuoteFlow Pro',
      uninstallDisplayName: 'QuoteFlow Pro',
      installerIcon: 'build/icon.ico',
      uninstallerIcon: 'build/icon.ico',
      installerHeaderIcon: 'build/icon.ico',
      perMachine: false,
      runAfterFinish: false,
    },
    portable: {
      artifactName: 'QuoteFlow Pro Portable.exe',
    },
    compression: 'maximum',
  },
})

console.log('Build completed:', result)
