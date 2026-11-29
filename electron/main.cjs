const { app, BrowserWindow, ipcMain, dialog, shell, Menu, nativeImage, screen } = require('electron')
const { join, resolve, normalize, sep } = require('path')
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('fs')
const { autoUpdater } = require('electron-updater')

// Security: Define allowed base directories for file operations
const ALLOWED_BASE_DIRS = [
  app.getPath('userData'),
  app.getPath('documents'),
  app.getPath('downloads'),
  app.getPath('desktop'),
  app.getAppPath(),
].filter(Boolean)

// Paths explicitly chosen by the user in a dialog or drag/drop are trusted for this session.
const approvedPaths = new Set()

function pathKey(targetPath) {
  const resolved = resolve(normalize(String(targetPath)))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function approvePaths(paths) {
  for (const path of paths) {
    if (typeof path === 'string' && path) approvedPaths.add(pathKey(path))
  }
}

// Security: Helper to validate path is within allowed directories or was user-selected.
function isPathAllowed(targetPath) {
  try {
    const key = pathKey(targetPath)
    if (approvedPaths.has(key)) return true
    // Check if path is within any allowed base directory
    return ALLOWED_BASE_DIRS.some(base => {
      const baseResolved = resolve(normalize(base))
      const baseKey = process.platform === 'win32' ? baseResolved.toLowerCase() : baseResolved
      return key.startsWith(baseKey + sep) || key === baseKey
    })
  } catch {
    return false
  }
}

// Security: Validate dialog options
function validateDialogOptions(options) {
  if (!options || typeof options !== 'object') return {}

  const safeOptions = {}

  // Only allow specific properties
  const allowedProps = ['title', 'defaultPath', 'buttonLabel', 'filters', 'properties', 'message', 'detail', 'type', 'buttons', 'defaultId', 'cancelId', 'checkboxLabel', 'checkboxChecked']
  for (const prop of allowedProps) {
    if (options[prop] !== undefined) {
      safeOptions[prop] = options[prop]
    }
  }

  // Validate properties array
  if (safeOptions.properties) {
    const allowedProperties = ['openFile', 'openDirectory', 'multiSelections', 'createDirectory', 'promptToCreate', 'showHiddenFiles', 'treatPackageAsDirectory']
    safeOptions.properties = safeOptions.properties.filter(p => allowedProperties.includes(p))
  }

  // Validate filters if present
  if (safeOptions.filters && Array.isArray(safeOptions.filters)) {
    const allowedExtensions = ['json', 'csv', 'xlsx', 'xls', 'pdf', 'txt', 'png', 'jpg', 'jpeg', 'svg']
    safeOptions.filters = safeOptions.filters.map(f => ({
      name: f.name,
      extensions: (f.extensions || []).filter(ext => allowedExtensions.includes(ext.toLowerCase()))
    })).filter(f => f.extensions.length > 0)
  }

  // Restrict defaultPath to safe directories
  if (safeOptions.defaultPath && typeof safeOptions.defaultPath === 'string') {
    const resolved = resolve(safeOptions.defaultPath)
    if (!ALLOWED_BASE_DIRS.some(base => resolved.startsWith(resolve(base) + sep))) {
      delete safeOptions.defaultPath
    }
  }

  return safeOptions
}

// Security: Validate URL for shell:openExternal
function isValidExternalUrl(url) {
  if (!url || typeof url !== 'string') return false
  try {
    const parsed = new URL(url)
    // Only allow http/https protocols
    if (!['http:', 'https:'].includes(parsed.protocol)) return false
    // Optional: Add domain allowlist here if needed
    // const allowedDomains = ['github.com', 'universalinspection.sa']
    // return allowedDomains.some(d => parsed.hostname.endsWith(d))
    return true
  } catch {
    return false
  }
}

const isDev = !app.isPackaged
const preload = join(__dirname, 'preload.cjs')
const indexHtml = join(__dirname, '../dist/index.html')

let mainWindow = null
let splashWindow = null

function createSplashWindow() {
  splashWindow = new BrowserWindow({
    width: 400,
    height: 300,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    webPreferences: {
      preload,
      nodeIntegration: false,
      contextIsolation: true,
    },
  })

  const splashHtml = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          height: 100vh;
          background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%);
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          color: #f8fafc;
        }
        .logo {
          width: 80px;
          height: 80px;
          border-radius: 20px;
          background: linear-gradient(135deg, #6366f1, #06b6d4);
          display: flex;
          align-items: center;
          justify-content: center;
          margin-bottom: 24px;
          box-shadow: 0 8px 32px rgba(99, 102, 241, 0.4);
        }
        .logo svg { width: 40px; height: 40px; }
        h1 { font-size: 24px; font-weight: 700; margin-bottom: 8px; background: linear-gradient(135deg, #6366f1, #06b6d4); -webkit-background-clip: text; -webkit-text-fill-color: transparent; }
        .subtitle { font-size: 14px; color: #94a3b8; margin-bottom: 32px; }
        .loader {
          width: 40px;
          height: 40px;
          border: 3px solid rgba(148, 163, 184, 0.2);
          border-top-color: #6366f1;
          border-radius: 50%;
          animation: spin 1s linear infinite;
        }
        @keyframes spin { to { transform: rotate(360deg); } }
        .version { position: absolute; bottom: 16px; font-size: 11px; color: #64748b; }
      </style>
    </head>
    <body>
      <div class="logo">
        <svg viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
          <polyline points="14 2 14 8 20 8"/>
          <line x1="16" y1="13" x2="8" y2="13"/>
          <line x1="16" y1="17" x2="8" y2="17"/>
          <polyline points="10 9 9 9 8 9"/>
        </svg>
      </div>
      <h1>QuoteFlow Pro</h1>
      <p class="subtitle">Universal Inspection Co. Ltd.</p>
      <div class="loader"></div>
      <p class="version">v3.0.0</p>
    </body>
    </html>
  `

  splashWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(splashHtml)}`)
  splashWindow.center()
  splashWindow.show()
}

function createMainWindow() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize

  mainWindow = new BrowserWindow({
    width: Math.min(1400, width - 100),
    height: Math.min(900, height - 100),
    minWidth: 1000,
    minHeight: 700,
    show: false,
    frame: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#0f172a',
      symbolColor: '#f8fafc',
      height: 40,
    },
    webPreferences: {
      preload,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
    icon: join(__dirname, '..', 'build', 'icon.ico'),
    backgroundColor: '#0f172a',
  })

  mainWindow.setMenuBarVisibility(false)

  if (isDev) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL || 'http://localhost:3000')
    mainWindow.webContents.openDevTools({ mode: 'detach' })
  } else {
    mainWindow.loadFile(indexHtml)
  }

  mainWindow.once('ready-to-show', () => {
    if (splashWindow) {
      splashWindow.close()
      splashWindow = null
    }
    mainWindow.show()
    mainWindow.focus()

    if (!isDev) {
      autoUpdater.checkForUpdatesAndNotify()
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  return mainWindow
}

app.whenReady().then(() => {
  createSplashWindow()

  setTimeout(() => {
    createMainWindow()
  }, 1500)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  if (mainWindow) {
    mainWindow.destroy()
  }
})

ipcMain.handle('app:getVersion', () => app.getVersion())
ipcMain.handle('app:getName', () => app.getName())
ipcMain.handle('app:quit', () => app.quit())
ipcMain.handle('app:minimize', () => mainWindow?.minimize())
ipcMain.handle('app:maximize', () => {
  if (mainWindow?.isMaximized()) {
    mainWindow.unmaximize()
  } else {
    mainWindow?.maximize()
  }
})
ipcMain.handle('app:isMaximized', () => mainWindow?.isMaximized())
ipcMain.handle('app:close', () => mainWindow?.close())
ipcMain.handle('dialog:showOpen', async (_, options) => {
  const safeOptions = validateDialogOptions(options)
  const result = await dialog.showOpenDialog(mainWindow, safeOptions)
  if (!result.canceled) approvePaths(result.filePaths || [])
  return result
})
ipcMain.handle('fs:approvePath', async (_, path) => {
  approvePaths([path])
  return true
})
ipcMain.handle('dialog:showOpenFolder', async (_, options = {}) => {
  const safeOptions = validateDialogOptions(options)
  safeOptions.properties = ['openDirectory', 'createDirectory']
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose a folder',
    ...safeOptions,
  })
  if (!result.canceled) approvePaths(result.filePaths || [])
  return result
})
ipcMain.handle('dialog:showSave', async (_, options) => {
  const safeOptions = validateDialogOptions(options)
  const result = await dialog.showSaveDialog(mainWindow, safeOptions)
  if (!result.canceled && result.filePath) approvePaths([result.filePath])
  return result
})
ipcMain.handle('dialog:showMessage', async (_, options) => {
  const safeOptions = validateDialogOptions(options)
  const result = await dialog.showMessageBox(mainWindow, safeOptions)
  return result
})
ipcMain.handle('shell:openExternal', async (_, url) => {
  if (!isValidExternalUrl(url)) {
    throw new Error('Invalid or disallowed URL')
  }
  await shell.openExternal(url)
})
ipcMain.handle('shell:openPath', async (_, path) => {
  if (!isPathAllowed(path)) {
    throw new Error('Path not allowed')
  }
  await shell.openPath(path)
})
ipcMain.handle('fs:readFile', async (_, path) => {
  if (!isPathAllowed(path)) {
    throw new Error('Path not allowed')
  }
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
})
ipcMain.handle('fs:readFileBase64', async (_, path) => {
  if (!isPathAllowed(path)) {
    throw new Error('Path not allowed')
  }
  try {
    return readFileSync(path).toString('base64')
  } catch {
    return null
  }
})
ipcMain.handle('fs:writeFile', async (_, path, content) => {
  if (!isPathAllowed(path)) {
    throw new Error('Path not allowed')
  }
  try {
    const dir = join(path, '..')
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true })
    }
    writeFileSync(path, content, 'utf8')
    return true
  } catch {
    return false
  }
})
ipcMain.handle('fs:exists', async (_, path) => {
  if (!isPathAllowed(path)) {
    return false
  }
  return existsSync(path)
})
ipcMain.handle('fs:mkdir', async (_, path) => {
  if (!isPathAllowed(path)) {
    throw new Error('Path not allowed')
  }
  try {
    mkdirSync(path, { recursive: true })
    return true
  } catch {
    return false
  }
})
ipcMain.handle('fs:listDir', async (_, path) => {
  if (!isPathAllowed(path)) {
    return []
  }
  try {
    const files = require('fs').readdirSync(path, { withFileTypes: true })
    return files.map(d => ({
      name: d.name,
      isDirectory: d.isDirectory(),
      isFile: d.isFile(),
    }))
  } catch {
    return []
  }
})

autoUpdater.on('update-available', () => {
  mainWindow?.webContents.send('update:available')
})
autoUpdater.on('update-downloaded', () => {
  mainWindow?.webContents.send('update:downloaded')
})
autoUpdater.on('error', (err) => {
  console.error('Auto-updater error:', err)
})

if (isDev) {
  require('electron-reload')(__dirname, {
    electron: join(__dirname, '..', 'node_modules', '.bin', 'electron'),
    hardResetMethod: 'exit',
  })
}