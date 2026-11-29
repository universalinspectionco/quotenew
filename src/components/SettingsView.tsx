"use client"

import { motion, AnimatePresence } from 'motion/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import {
  Building, FileText, PenTool, Palette, Hash, Shield, Database, Download, Upload, RotateCcw, Trash2, Save, Eye, Globe, Folder, Check, Image as ImageIcon, Layers, Keyboard,
} from 'lucide-react'
import { useStore, defaultSettings } from '@/services/store'
import { SignaturePad } from '@/components/SignaturePad'
import { CollapsibleSection } from '@/components/CollapsibleSection'
import { PREVIEW_SHORTCUT_OPTIONS, SAVE_SHORTCUT_OPTIONS } from '@/utils/shortcuts'
import type { PreviewShortcutOption, SaveShortcutOption, WatermarkPosition } from '@/types'
import {
  createBackup,
  listBackupFiles,
  openBackupFolder,
  parseBackup,
  pickBackupFile,
  pickBackupFolder,
  readBackupFromFolder,
  saveBackup,
  saveBackupToFolder,
} from '@/services/backup'
import { useTheme } from '@/hooks/useTheme'

const settingsSections = [
  { id: 'company', label: 'Company', icon: Building, description: 'Company information and details' },
  { id: 'letterhead', label: 'Letterhead', icon: FileText, description: 'Logo, header, footer, and background' },
  { id: 'signature', label: 'Signature', icon: PenTool, description: 'Authorized signatory details' },
  { id: 'branding', label: 'Branding', icon: Palette, description: 'Colors, fonts, theme, and appearance' },
  { id: 'numbering', label: 'Numbering', icon: Hash, description: 'Quotation numbering format' },
  { id: 'defaults', label: 'Defaults', icon: Shield, description: 'Default tax, currency, language, terms' },
  { id: 'storage', label: 'Local Storage', icon: Folder, description: 'Choose local folder for app data and exports' },
] as { id: string; label: string; description: string; icon: any }[]

export function SettingsView() {
  const {
    settings,
    updateSettings,
    preferences,
    updatePreferences,
    addToast,
    quotations,
    priceBook,
    companies,
    activeCompanyId,
    restoreBackup,
    resetSettings,
    setQuotations,
    setPriceBook,
  } = useStore()
  const { theme: currentTheme, setTheme, themes } = useTheme()
  const [activeSection, setActiveSection] = useState<'company' | 'letterhead' | 'signature' | 'branding' | 'numbering' | 'defaults' | 'storage'>('company')
  const [showResetConfirm, setShowResetConfirm] = useState(false)
  const [backups, setBackups] = useState<string[]>([])
  const folder = preferences.backupFolder || ''

  const refreshBackups = useCallback(async () => {
    setBackups(await listBackupFiles(folder))
  }, [folder])

  useEffect(() => {
    void refreshBackups()
  }, [refreshBackups])

  const currentBackup = useCallback(
    () => createBackup({ settings, preferences, quotations, priceBook, companies, activeCompanyId }),
    [settings, preferences, quotations, priceBook, companies, activeCompanyId],
  )

  const handleSave = () => {
    addToast({ type: 'success', title: 'Settings Saved', message: 'All changes have been applied' })
  }

  const handleReset = () => {
    setShowResetConfirm(true)
  }

  const confirmReset = () => {
    resetSettings()
    addToast({ type: 'success', title: 'Reset Complete', message: 'Settings restored to 15% VAT / SAR defaults' })
    setShowResetConfirm(false)
  }

  const handleExportData = async () => {
    const saved = await saveBackup(currentBackup())
    addToast(saved
      ? { type: 'success', title: 'Backup Saved', message: 'JSON backup written successfully' }
      : { type: 'error', title: 'Backup Cancelled', message: 'No file was written' })
  }

  const handleImportData = async () => {
    try {
      const content = await pickBackupFile()
      if (!content) return
      restoreBackup(parseBackup(content))
      addToast({ type: 'success', title: 'Restore Complete', message: 'Backup data restored' })
    } catch (err) {
      console.error('Backup restore failed:', err)
      addToast({
        type: 'error',
        title: 'Restore Failed',
        message: err instanceof Error ? err.message : 'Could not read the backup file',
      })
    }
  }

  const handleClearData = () => {
    if (!window.confirm('Delete all quotations and price book items? This cannot be undone.')) return
    setQuotations([])
    setPriceBook([])
    addToast({ type: 'success', title: 'Data Cleared', message: 'Quotations and price book are empty' })
  }

  const handleChooseFolder = async () => {
    const picked = await pickBackupFolder()
    if (!picked) {
      addToast({ type: 'info', title: 'No Folder Selected', message: 'Folder selection was cancelled' })
      return
    }
    updatePreferences({ backupFolder: picked })
    addToast({ type: 'success', title: 'Backup Folder Set', message: picked })
  }

  const handleOpenFolder = async () => {
    if (!(await openBackupFolder(folder))) {
      addToast({ type: 'info', title: 'Folder Unavailable', message: 'Choose a local backup folder first' })
    }
  }

  const handleSaveToFolder = async () => {
    if (!folder) {
      addToast({ type: 'warning', title: 'No Folder Selected', message: 'Choose a local backup folder first' })
      return
    }
    const path = await saveBackupToFolder(currentBackup(), folder)
    if (!path) {
      addToast({ type: 'error', title: 'Backup Failed', message: 'Could not write to the selected folder' })
      return
    }
    await refreshBackups()
    addToast({ type: 'success', title: 'Backup Saved', message: path })
  }

  const handleRestoreFromFolder = async (name: string) => {
    try {
      const content = await readBackupFromFolder(folder, name)
      if (!content) throw new Error('Could not read the selected backup')
      restoreBackup(parseBackup(content))
      addToast({ type: 'success', title: 'Restore Complete', message: `${name} restored` })
    } catch (err) {
      console.error('Folder restore failed:', err)
      addToast({
        type: 'error',
        title: 'Restore Failed',
        message: err instanceof Error ? err.message : 'Could not restore this backup',
      })
    }
  }

  return (
    <div className="h-full flex flex-col animate-in">
      <motion.div
        initial={{ opacity: 0, y: -20 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6"
      >
        <div>
          <h1 className="text-2xl md:text-3xl font-bold bg-gradient-to-r from-text-primary to-text-secondary bg-clip-text text-transparent">
            Settings
          </h1>
          <p className="text-text-muted mt-1">Configure your quotation manager preferences</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <motion.button
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            onClick={handleSave}
            className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2 bg-primary text-white hover:bg-primary-hover"
          >
            <Save className="w-4 h-4" />
            Save Changes
          </motion.button>
          <motion.button
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            onClick={handleReset}
            className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2 text-error hover:bg-error/10 hover:border-error/30"
          >
            <RotateCcw className="w-4 h-4" />
            Reset Defaults
          </motion.button>
        </div>
      </motion.div>

      <div className="flex-1 flex overflow-hidden">
        <motion.aside
          initial={{ opacity: 0, x: -20 }}
          animate={{ opacity: 1, x: 0 }}
          className="w-64 glass-elevated border-r border-border-subtle flex flex-col overflow-y-auto"
        >
          <nav className="p-4 space-y-1" role="navigation" aria-label="Settings sections">
            {settingsSections.map(section => (
              <motion.button
                key={section.id}
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
                onClick={() => setActiveSection(section.id as any)}
                className={`w-full flex items-center gap-3 px-3 py-3 rounded-xl text-left transition-all ${
                  activeSection === section.id
                    ? 'bg-primary/15 border border-primary/30 text-primary'
                    : 'text-text-secondary hover:text-text-primary hover:bg-bg-tertiary glass-hover'
                }`}
                role="tab"
                aria-selected={activeSection === section.id}
              >
                <div className="w-9 h-9 flex items-center justify-center rounded-lg bg-bg-tertiary">
                  {section.icon && <section.icon className="w-5 h-5" />}
                </div>
                <div className="flex-1 text-left">
                  <p className="font-medium">{section.label}</p>
                  <p className="text-xs text-text-muted truncate">{section.description}</p>
                </div>
              </motion.button>
            ))}
          </nav>
          <div className="mt-auto p-4 border-t border-border-subtle">
            <div className="glass-hover p-3 rounded-xl border border-border-subtle">
              <p className="text-xs text-text-muted text-center">QuoteFlow Pro v3.0.0</p>
            </div>
          </div>
        </motion.aside>

        <motion.main
          initial={{ opacity: 0, x: 20 }}
          animate={{ opacity: 1, x: 0 }}
          className="flex-1 overflow-y-auto p-6"
        >
          <AnimatePresence mode="wait">
            <motion.div
              key={activeSection}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.2 }}
              className="max-w-4xl"
            >
              {activeSection === 'company' && <CompanySettingsForm settings={settings.company} onChange={updateSettings} />}
              {activeSection === 'letterhead' && <LetterheadSettingsForm settings={settings.letterhead} company={settings.company} onChange={updateSettings} addToast={addToast} />}
              {activeSection === 'signature' && <SignatureSettingsForm settings={settings.signature} onChange={updateSettings} />}
              {activeSection === 'branding' && (
                <BrandingSettingsForm
                  settings={settings.branding}
                  defaults={settings.defaults}
                  preferences={preferences}
                  onChange={updateSettings}
                  onUpdatePreferences={updatePreferences}
                  themes={themes}
                  currentTheme={currentTheme}
                  setTheme={(t) => { setTheme(t); updatePreferences({ theme: t }) }}
                />
              )}
              {activeSection === 'numbering' && <NumberingSettingsForm settings={settings.numbering} onChange={updateSettings} />}
              {activeSection === 'defaults' && (
                <DefaultsSettingsForm
                  settings={settings.defaults}
                  preferences={preferences}
                  onChange={updateSettings}
                  onUpdatePreferences={updatePreferences}
                  onExport={handleExportData}
                  onImport={handleImportData}
                  onClear={handleClearData}
                />
              )}
              {activeSection === 'storage' && (
                <StorageSettingsForm
                  folder={folder}
                  backups={backups}
                  onChooseFolder={handleChooseFolder}
                  onOpenFolder={handleOpenFolder}
                  onSaveNow={handleSaveToFolder}
                  onRefresh={() => void refreshBackups()}
                  onRestore={handleRestoreFromFolder}
                  isElectron={Boolean(window.electronAPI?.showOpenDialog)}
                />
              )}
            </motion.div>
          </AnimatePresence>
        </motion.main>
      </div>

      <AnimatePresence>
        {showResetConfirm && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={() => setShowResetConfirm(false)}
            role="dialog"
            aria-modal="true"
            aria-label="Confirm Reset"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              transition={{ type: 'spring', stiffness: 400, damping: 30 }}
              className="glass-elevated w-full max-w-md rounded-2xl shadow-elevated border border-border-default overflow-hidden"
              onClick={e => e.stopPropagation()}
            >
              <div className="p-6 text-center">
                <div className="w-16 h-16 rounded-2xl bg-error/20 text-error flex items-center justify-center mx-auto mb-4">
                  <RotateCcw className="w-8 h-8" />
                </div>
                <h3 className="text-lg font-semibold mb-2">Reset All Settings?</h3>
                <p className="text-text-muted mb-6">This will restore all settings to their default values. This action cannot be undone.</p>
                <div className="flex gap-3 justify-center">
                  <motion.button
                    whileHover={{ scale: 1.02 }}
                    whileTap={{ scale: 0.98 }}
                    onClick={() => setShowResetConfirm(false)}
                    className="glass-hover px-6 py-2 rounded-xl font-medium"
                  >
                    Cancel
                  </motion.button>
                  <motion.button
                    whileHover={{ scale: 1.02 }}
                    whileTap={{ scale: 0.98 }}
                    onClick={confirmReset}
                    className="px-6 py-2 rounded-xl font-medium bg-error text-white hover:bg-error-hover"
                  >
                    Reset Everything
                  </motion.button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function CompanySettingsForm({ settings, onChange }: { settings: any; onChange: (partial: any) => void }) {
  const update = (field: string, value: string) => onChange({ company: { ...settings, [field]: value } })

  return (
    <div className="space-y-6">
      <div className="glass-elevated p-6 rounded-2xl border border-border-subtle">
        <h3 className="text-lg font-semibold mb-6 flex items-center gap-2">
          <Building className="w-5 h-5" />
          Company Information
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Company Name *</label>
            <input type="text" value={settings.name} onChange={e => update('name', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle" />
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Phone *</label>
            <input type="tel" value={settings.phone} onChange={e => update('phone', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle" />
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Email *</label>
            <input type="email" value={settings.email} onChange={e => update('email', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle" />
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Website</label>
            <input type="url" value={settings.website || ''} onChange={e => update('website', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle" />
          </div>
          <div className="md:col-span-2">
            <label className="block text-sm font-medium text-text-secondary mb-2">Address *</label>
            <textarea value={settings.address} onChange={e => update('address', e.target.value)} rows={3} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle resize-none" />
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">CR / VAT Number *</label>
            <input type="text" value={settings.vatNumber || ''} onChange={e => update('vatNumber', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle" />
          </div>
        </div>
      </div>
    </div>
  )
}

const WATERMARK_POSITIONS: Array<{ value: WatermarkPosition; label: string }> = [
  { value: 'center', label: 'Center' },
  { value: 'top-left', label: 'Top Left' },
  { value: 'top-right', label: 'Top Right' },
  { value: 'bottom-left', label: 'Bottom Left' },
  { value: 'bottom-right', label: 'Bottom Right' },
]

function readImageAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('Could not read image file'))
    reader.readAsDataURL(file)
  })
}

function ImageUploadCard({
  label,
  hint,
  value,
  enabled,
  onToggleEnabled,
  onUpload,
  onClear,
  aspectLabel,
}: {
  label: string
  hint: string
  value?: string
  enabled: boolean
  onToggleEnabled: (checked: boolean) => void
  onUpload: (dataUrl: string) => void
  onClear: () => void
  aspectLabel: string
}) {
  const inputRef = useRef<HTMLInputElement>(null)

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const dataUrl = await readImageAsDataUrl(file)
    if (dataUrl) onUpload(dataUrl)
  }

  return (
    <div className="p-4 rounded-xl border border-border-subtle bg-bg-secondary/40 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-text-primary">{label}</p>
          <p className="text-xs text-text-muted">{hint}</p>
        </div>
        <label className="flex items-center gap-2 text-xs font-medium text-text-secondary cursor-pointer shrink-0">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => onToggleEnabled(e.target.checked)}
            className="w-4 h-4 rounded border-border-default text-primary focus:ring-primary"
          />
          Show
        </label>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/svg+xml"
        onChange={(e) => void handleFileChange(e)}
        className="hidden"
      />

      <div className="h-24 rounded-lg border border-dashed border-border-default bg-white/90 flex items-center justify-center overflow-hidden p-2">
        {value ? (
          <img src={value} alt={label} className="max-h-full max-w-full object-contain" />
        ) : (
          <div className="text-center text-xs text-slate-500">
            <ImageIcon className="w-5 h-5 mx-auto mb-1 opacity-60" />
            <span>{aspectLabel}</span>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="flex-1 glass-hover px-3 py-1.5 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 border border-border-subtle"
        >
          <Upload className="w-3.5 h-3.5" />
          {value ? 'Replace Image' : 'Upload Image'}
        </button>
        {value && (
          <button
            type="button"
            onClick={onClear}
            className="glass-hover px-3 py-1.5 rounded-lg text-xs font-medium text-error hover:bg-error/10 border border-border-subtle"
          >
            Reset
          </button>
        )}
      </div>
    </div>
  )
}

type SavedAsset = { id: string; name: string; dataUrl: string }

function AssetLibrary({
  title,
  assets,
  activeId,
  onAdd,
  onSelect,
  onDelete,
}: {
  title: string
  assets: SavedAsset[]
  activeId?: string
  onAdd: (name: string, dataUrl: string) => void
  onSelect: (asset: SavedAsset) => void
  onDelete: (asset: SavedAsset) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const dataUrl = await readImageAsDataUrl(file)
    if (dataUrl) onAdd(file.name.replace(/\.[^.]+$/, ''), dataUrl)
  }

  return (
    <div className="p-4 rounded-xl border border-border-subtle bg-bg-secondary/40 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-text-primary">{title}</p>
          <p className="text-xs text-text-muted">Saved locally · click one to use it in exports</p>
        </div>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="glass-hover px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 border border-border-subtle shrink-0"
        >
          <Upload className="w-3.5 h-3.5" />
          Add New
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/svg+xml"
          onChange={(e) => void handleFile(e)}
          className="hidden"
        />
      </div>
      {assets.length === 0 ? (
        <p className="text-xs text-text-muted">No saved {title.toLowerCase()} yet.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {assets.map((asset) => (
            <div
              key={asset.id}
              className={`relative w-32 rounded-lg border overflow-hidden ${
                activeId === asset.id ? 'border-primary ring-1 ring-primary' : 'border-border-subtle'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelect(asset)}
                className="w-full block text-left"
                title={`Use ${asset.name}`}
                aria-label={`Use ${asset.name}`}
              >
                <img src={asset.dataUrl} alt={asset.name} className="w-full h-14 object-contain bg-white/90" />
                <span className="block px-2 py-1 text-[11px] truncate text-text-secondary">{asset.name}</span>
              </button>
              {activeId === asset.id && (
                <span className="absolute top-1 right-1 w-4 h-4 rounded-full bg-primary text-white flex items-center justify-center">
                  <Check className="w-2.5 h-2.5" />
                </span>
              )}
              <button
                type="button"
                onClick={() => onDelete(asset)}
                className="absolute bottom-1 right-1 p-1 rounded-md bg-bg-secondary/90 text-text-muted hover:text-error"
                title={`Delete ${asset.name}`}
                aria-label={`Delete ${asset.name}`}
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function LetterheadSettingsForm({
  settings,
  company,
  onChange,
  addToast,
}: {
  settings: any
  company: any
  onChange: (partial: any) => void
  addToast: (toast: any) => void
}) {
  const update = (field: string, value: any) => onChange({ letterhead: { ...settings, [field]: value } })
  const patch = (partial: Record<string, any>) => onChange({ letterhead: { ...settings, ...partial } })
  const headers: SavedAsset[] = Array.isArray(settings.savedHeaders) ? settings.savedHeaders : []
  const footers: SavedAsset[] = Array.isArray(settings.savedFooters) ? settings.savedFooters : []

  const showHeader = settings.showHeaderImage !== false && settings.showLogo !== false
  const showFooter = settings.showFooterImage !== false && settings.showLogo !== false
  const showWatermark = settings.showWatermark !== false
  const wmOpacity = typeof settings.watermarkOpacity === 'number' ? settings.watermarkOpacity : 0.1
  const wmScale = typeof settings.watermarkScale === 'number' ? settings.watermarkScale : 1
  const wmPosition: WatermarkPosition = settings.watermarkPosition || 'center'

  const wmPosClass =
    wmPosition === 'top-left'
      ? 'items-start justify-start p-3'
      : wmPosition === 'top-right'
        ? 'items-start justify-end p-3'
        : wmPosition === 'bottom-left'
          ? 'items-end justify-start p-3'
          : wmPosition === 'bottom-right'
            ? 'items-end justify-end p-3'
            : 'items-center justify-center'

  const handleImageUploaded = (field: string, label: string, dataUrl: string) => {
    update(field, dataUrl)
    addToast({ type: 'success', title: `${label} Saved`, message: 'Stored locally for PDF, Excel, and print previews' })
  }

  const saveAsset = (kind: 'header' | 'footer', name: string, dataUrl: string) => {
    const id = `lh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const asset = { id, name, dataUrl }
    if (kind === 'header') {
      patch({ savedHeaders: [...headers, asset], headerImage: dataUrl, activeHeaderId: id })
    } else {
      patch({ savedFooters: [...footers, asset], footerImage: dataUrl, activeFooterId: id })
    }
    addToast({ type: 'success', title: `${kind === 'header' ? 'Header' : 'Footer'} Saved`, message: `${name} added to your library` })
  }

  const selectAsset = (kind: 'header' | 'footer', asset: SavedAsset) => {
    if (kind === 'header') {
      patch({ headerImage: asset.dataUrl, activeHeaderId: asset.id })
    } else {
      patch({ footerImage: asset.dataUrl, activeFooterId: asset.id })
    }
  }

  const deleteAsset = (kind: 'header' | 'footer', asset: SavedAsset) => {
    if (kind === 'header') {
      patch({
        savedHeaders: headers.filter((item) => item.id !== asset.id),
        ...(settings.activeHeaderId === asset.id ? { headerImage: undefined, activeHeaderId: undefined } : {}),
      })
    } else {
      patch({
        savedFooters: footers.filter((item) => item.id !== asset.id),
        ...(settings.activeFooterId === asset.id ? { footerImage: undefined, activeFooterId: undefined } : {}),
      })
    }
  }

  const keepDefaults = () => {
    onChange({
      letterhead: {
        ...settings,
        headerImage: undefined,
        footerImage: undefined,
        watermarkImage: undefined,
        showHeaderImage: true,
        showFooterImage: true,
        showWatermark: true,
        watermarkOpacity: 0.1,
        watermarkScale: 1,
        watermarkPosition: 'center',
        activeHeaderId: undefined,
        activeFooterId: undefined,
      },
    })
    addToast({ type: 'success', title: 'Defaults Restored', message: 'UIC header, footer and watermark are active again' })
  }

  return (
    <div className="space-y-6">
      <div className="glass-elevated p-6 rounded-2xl border border-border-subtle">
        <div className="flex items-start justify-between gap-4 flex-wrap mb-5">
          <div>
            <h3 className="text-lg font-semibold mb-2 flex items-center gap-2">
              <FileText className="w-5 h-5" />
              Header, Footer &amp; Watermarks
            </h3>
            <p className="text-sm text-text-muted">
              Select export format. "White" = clean header/footer with white table background. "Blue" = coordinated navy header/footer with blue table styling.
            </p>
          </div>
          <button
            type="button"
            onClick={keepDefaults}
            className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2 text-sm border border-border-subtle"
          >
            <RotateCcw className="w-4 h-4" />
            Keep Defaults
          </button>
        </div>

        <div className="mb-6">
          <label className="block text-sm font-medium text-text-primary mb-2">Export Format</label>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => patch({ exportFormat: 'white' })}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                settings.exportFormat === 'white'
                  ? 'bg-primary text-white border border-primary'
                  : 'bg-bg-secondary/50 text-text-secondary border border-border-subtle hover:bg-bg-secondary'
              }`}
            >
              White Format
            </button>
            <button
              type="button"
              onClick={() => patch({ exportFormat: 'blue' })}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                settings.exportFormat === 'blue'
                  ? 'bg-primary text-white border border-primary'
                  : 'bg-bg-secondary/50 text-text-secondary border border-border-subtle hover:bg-bg-secondary'
              }`}
            >
              Blue Format
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
          <ImageUploadCard
            label="Header"
            hint="Top letterhead image"
            value={settings.headerImage}
            enabled={showHeader}
            onToggleEnabled={(checked) => update('showHeaderImage', checked)}
            onUpload={(dataUrl) => handleImageUploaded('headerImage', 'Header', dataUrl)}
            onClear={() => { update('headerImage', undefined); update('activeHeaderId', undefined) }}
            aspectLabel="Using default UIC letterhead"
          />
          <ImageUploadCard
            label="Footer"
            hint="Bottom contact / address image"
            value={settings.footerImage}
            enabled={showFooter}
            onToggleEnabled={(checked) => update('showFooterImage', checked)}
            onUpload={(dataUrl) => handleImageUploaded('footerImage', 'Footer', dataUrl)}
            onClear={() => { update('footerImage', undefined); update('activeFooterId', undefined) }}
            aspectLabel="Using default UIC contact bar"
          />
          <ImageUploadCard
            label="Watermark"
            hint="Faint background stamp on pages"
            value={settings.watermarkImage}
            enabled={showWatermark}
            onToggleEnabled={(checked) => update('showWatermark', checked)}
            onUpload={(dataUrl) => handleImageUploaded('watermarkImage', 'Watermark', dataUrl)}
            onClear={() => update('watermarkImage', undefined)}
            aspectLabel="Using UIC emblem watermark"
          />
        </div>

        <div className="space-y-4">
          <AssetLibrary
            title="Saved Headers"
            assets={headers}
            activeId={settings.activeHeaderId}
            onAdd={(name, dataUrl) => saveAsset('header', name, dataUrl)}
            onSelect={(asset) => selectAsset('header', asset)}
            onDelete={(asset) => deleteAsset('header', asset)}
          />
          <AssetLibrary
            title="Saved Footers"
            assets={footers}
            activeId={settings.activeFooterId}
            onAdd={(name, dataUrl) => saveAsset('footer', name, dataUrl)}
            onSelect={(asset) => selectAsset('footer', asset)}
            onDelete={(asset) => deleteAsset('footer', asset)}
          />
        </div>

        <div className="p-4 rounded-xl border border-border-subtle bg-bg-secondary/40 grid grid-cols-1 md:grid-cols-3 gap-4 mt-6">
          <div>
            <div className="flex items-center justify-between text-sm font-medium text-text-secondary mb-2">
              <span>Watermark Opacity</span>
              <span className="font-mono text-xs text-primary">{Math.round(wmOpacity * 100)}%</span>
            </div>
            <input
              type="range"
              min="0.04"
              max="0.5"
              step="0.02"
              value={wmOpacity}
              onChange={(e) => update('watermarkOpacity', parseFloat(e.target.value))}
              className="w-full accent-primary"
            />
          </div>
          <div>
            <div className="flex items-center justify-between text-sm font-medium text-text-secondary mb-2">
              <span>Watermark Scale</span>
              <span className="font-mono text-xs text-primary">{Math.round(wmScale * 100)}%</span>
            </div>
            <input
              type="range"
              min="0.4"
              max="1.5"
              step="0.05"
              value={wmScale}
              onChange={(e) => update('watermarkScale', parseFloat(e.target.value))}
              className="w-full accent-primary"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Watermark Placement</label>
            <select
              value={wmPosition}
              onChange={(e) => update('watermarkPosition', e.target.value)}
              className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle"
            >
              {WATERMARK_POSITIONS.map((pos) => (
                <option key={pos.value} value={pos.value}>{pos.label}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="rounded-xl border border-border-default bg-white text-slate-900 p-4 space-y-3 shadow-sm mt-6">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5" />
              Live Export Preview (Header · Watermark · Footer)
            </span>
            <span className="text-xs font-medium text-slate-600">
              {settings.headerImage || settings.footerImage ? 'Custom Images Active' : 'Default UIC Letterhead'}
            </span>
          </div>
          <div className="relative rounded-lg border border-slate-200 overflow-hidden bg-white p-3 space-y-3">
            {showWatermark && (
              <div className={`pointer-events-none absolute inset-0 flex ${wmPosClass} overflow-hidden`}>
                <img
                  src={settings.watermarkImage || './assets/uic-watermark.png'}
                  alt=""
                  className="max-w-[55%] max-h-[55%] object-contain select-none"
                  style={{ opacity: wmOpacity, transform: `scale(${wmScale})` }}
                />
              </div>
            )}
            <div className="relative z-10 space-y-2.5">
              {showHeader && (
                <img
                  src={settings.headerImage || './assets/uic-footer.png'}
                  alt="Letterhead header"
                  className="w-full max-h-20 object-contain"
                />
              )}
              <div className="bg-[#D9D9D9] border-y border-slate-700 text-slate-900 text-center font-bold text-xs py-1">
                QUOTATION FOR INSPECTION SERVICES
              </div>
              <div className="border border-slate-300 rounded text-[11px] overflow-hidden bg-white/80">
                <div className="grid grid-cols-5 bg-slate-100 font-semibold border-b border-slate-300 px-2 py-1 text-slate-700">
                  <span>S No</span>
                  <span className="col-span-2">Description</span>
                  <span className="text-center">Qty</span>
                  <span className="text-right">Amount (SAR)</span>
                </div>
                <div className="grid grid-cols-5 px-2 py-1.5 text-slate-800">
                  <span>1</span>
                  <span className="col-span-2">Pressure Gauge</span>
                  <span className="text-center">02</span>
                  <span className="text-right font-mono">1,500.00</span>
                </div>
              </div>
              {showFooter && (
                <img
                  src={settings.footerImage || './assets/uic-header.png'}
                  alt="Letterhead footer"
                  className="w-full max-h-14 object-contain"
                />
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="glass-elevated p-6 rounded-2xl border border-border-subtle">
        <h3 className="text-lg font-semibold mb-4 flex items-center gap-2">
          <FileText className="w-5 h-5" />
          Letterhead Labels &amp; Print Options
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Logo Position</label>
            <select value={settings.logoPosition} onChange={e => update('logoPosition', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle">
              <option value="left">Left</option>
              <option value="center">Center</option>
              <option value="right">Right</option>
            </select>
          </div>
          <div className="flex items-end">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={settings.showLogo} onChange={e => update('showLogo', e.target.checked)} className="w-4 h-4 rounded border-border-default text-primary focus:ring-primary" />
              <span className="text-sm font-medium text-text-secondary">Show Official / Custom Banners</span>
            </label>
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Header Text</label>
            <input type="text" value={settings.headerText || ''} onChange={e => update('headerText', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle" />
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Footer Text</label>
            <input type="text" value={settings.footerText || ''} onChange={e => update('footerText', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle" />
          </div>
        </div>
      </div>
    </div>
  )
}

function SignatureSettingsForm({ settings, onChange }: { settings: any; onChange: (partial: any) => void }) {
  const update = (field: string, value: any) => onChange({ signature: { ...settings, [field]: value } })

  return (
    <div className="space-y-6">
      <div className="glass-elevated p-6 rounded-2xl border border-border-subtle">
        <h3 className="text-lg font-semibold mb-6 flex items-center gap-2">
          <PenTool className="w-5 h-5" />
          Authorized Signatory
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Name *</label>
            <input type="text" value={settings.name} onChange={e => update('name', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle" />
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Designation *</label>
            <input type="text" value={settings.designation} onChange={e => update('designation', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle" />
          </div>
          <div className="md:col-span-2">
            <label className="block text-sm font-medium text-text-secondary mb-2">Signature Image URL (optional)</label>
            <input type="url" value={settings.signatureImage || ''} onChange={e => update('signatureImage', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle" />
          </div>
          <div className="flex items-end">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={settings.showSignature} onChange={e => update('showSignature', e.target.checked)} className="w-4 h-4 rounded border-border-default text-primary focus:ring-primary" />
              <span className="text-sm font-medium text-text-secondary">Show Signature on Documents</span>
            </label>
          </div>
        </div>
        <div className="md:col-span-2 mt-4">
          <CollapsibleSection
            title="Upload or draw a signature"
            summary={settings.signatureImage ? 'Signature image saved' : 'PNG/JPG/SVG upload or draw on canvas'}
          >
            <SignaturePad
              value={settings.signatureImage || ''}
              onChange={(dataUrl) => update('signatureImage', dataUrl)}
              label="Digital Signature"
            />
          </CollapsibleSection>
        </div>
      </div>
    </div>
  )
}

const BRAND_PRESETS = [
  { name: 'Indigo Glass', primary: '#4f46e5', secondary: '#0284c7', accent: '#e11d48' },
  { name: 'UIC Navy', primary: '#1d3b8b', secondary: '#0ea5e9', accent: '#dc2626' },
  { name: 'Emerald Slate', primary: '#059669', secondary: '#0d9488', accent: '#d97706' },
  { name: 'Charcoal Gold', primary: '#334155', secondary: '#475569', accent: '#b45309' },
]

function BrandingSettingsForm({
  settings,
  defaults,
  preferences,
  onChange,
  onUpdatePreferences,
  themes,
  currentTheme,
  setTheme,
}: {
  settings: any
  defaults: any
  preferences: any
  onChange: (partial: any) => void
  onUpdatePreferences: (prefs: any) => void
  themes: any[]
  currentTheme: string
  setTheme: (t: 'neumorphism' | 'maximalism' | 'minimalism') => void
}) {
  const update = (field: string, value: any) => onChange({ branding: { ...settings, [field]: value } })

  const applyPreset = (preset: (typeof BRAND_PRESETS)[number]) => {
    onChange({
      branding: {
        ...settings,
        primaryColor: preset.primary,
        secondaryColor: preset.secondary,
        accentColor: preset.accent,
      },
    })
  }

  return (
    <div className="space-y-6">
      <div className="glass-elevated p-6 rounded-2xl border border-border-subtle space-y-6">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h3 className="text-lg font-semibold flex items-center gap-2">
            <Palette className="w-5 h-5" />
            Theme &amp; Appearance
          </h3>
          <button
            type="button"
            onClick={() => onChange({ branding: defaultSettings.branding })}
            className="glass-hover px-3 py-1.5 rounded-lg text-xs font-medium text-text-secondary border border-border-subtle"
          >
            Reset Brand Colors
          </button>
        </div>

        <div>
          <label className="block text-sm font-medium text-text-secondary mb-3">Theme Preset</label>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {themes.map(t => (
              <motion.button
                key={t.id}
                type="button"
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
                onClick={() => { setTheme(t.id); update('theme', t.id) }}
                className={`relative p-4 rounded-xl transition-all ${
                  currentTheme === t.id
                    ? 'ring-2 ring-primary shadow-glow'
                    : 'hover:bg-bg-tertiary hover:border-border-default glass-hover'
                } border-2`}
                style={{ borderColor: currentTheme === t.id ? 'var(--color-primary)' : 'var(--color-border-subtle)' }}
              >
                <div className="w-full h-10 rounded-lg mb-2" style={{ background: t.gradient }} />
                <span className="text-sm font-medium text-text-primary">{t.label}</span>
                {currentTheme === t.id && (
                  <div className="absolute top-2 right-2 w-5 h-5 rounded-full bg-primary flex items-center justify-center">
                    <Check className="w-3 h-3 text-white" />
                  </div>
                )}
              </motion.button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-text-secondary mb-2">Quick Color Swatches</label>
          <div className="flex flex-wrap gap-2">
            {BRAND_PRESETS.map((preset) => (
              <button
                key={preset.name}
                type="button"
                onClick={() => applyPreset(preset)}
                className="glass-hover px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-2 border border-border-subtle"
              >
                <span className="flex items-center gap-1">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: preset.primary }} />
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: preset.secondary }} />
                </span>
                {preset.name}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Primary Color</label>
            <div className="flex items-center gap-2">
              <input type="color" value={settings.primaryColor} onChange={e => update('primaryColor', e.target.value)} className="w-12 h-10 rounded-lg border border-border-subtle cursor-pointer bg-transparent" />
              <span className="font-mono text-xs text-text-muted uppercase">{settings.primaryColor}</span>
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Secondary Color</label>
            <div className="flex items-center gap-2">
              <input type="color" value={settings.secondaryColor} onChange={e => update('secondaryColor', e.target.value)} className="w-12 h-10 rounded-lg border border-border-subtle cursor-pointer bg-transparent" />
              <span className="font-mono text-xs text-text-muted uppercase">{settings.secondaryColor}</span>
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Accent Color</label>
            <div className="flex items-center gap-2">
              <input type="color" value={settings.accentColor} onChange={e => update('accentColor', e.target.value)} className="w-12 h-10 rounded-lg border border-border-subtle cursor-pointer bg-transparent" />
              <span className="font-mono text-xs text-text-muted uppercase">{settings.accentColor}</span>
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Font Family</label>
            <select value={settings.fontFamily || 'Plus Jakarta Sans'} onChange={e => update('fontFamily', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle">
              <option value="Plus Jakarta Sans">Plus Jakarta Sans</option>
              <option value="Outfit">Outfit</option>
              <option value="Manrope">Manrope</option>
              <option value="DM Sans">DM Sans</option>
              <option value="Georgia">Georgia Serif</option>
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Border Radius</label>
            <select value={settings.borderRadius} onChange={e => update('borderRadius', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle">
              <option value="sm">Small (6px)</option>
              <option value="md">Medium (10px)</option>
              <option value="lg">Large (16px)</option>
              <option value="xl">Extra Large (24px)</option>
              <option value="full">Full (Rounded)</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap gap-6 pt-2">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.animationsEnabled}
              onChange={e => {
                update('animationsEnabled', e.target.checked)
                onUpdatePreferences({ animationsEnabled: e.target.checked })
              }}
              className="w-4 h-4 rounded border-border-default text-primary focus:ring-primary"
            />
            <span className="text-sm font-medium text-text-secondary">Enable Animations</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.reducedMotion}
              onChange={e => {
                update('reducedMotion', e.target.checked)
                onUpdatePreferences({ reducedMotion: e.target.checked })
              }}
              className="w-4 h-4 rounded border-border-default text-primary focus:ring-primary"
            />
            <span className="text-sm font-medium text-text-secondary">Reduced Motion</span>
          </label>
        </div>
      </div>

      <div className="glass-elevated p-6 rounded-2xl border border-border-subtle">
        <h3 className="text-lg font-semibold mb-6 flex items-center gap-2">
          <Globe className="w-5 h-5" />
          Language &amp; Regional
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Language</label>
            <select
              value={defaults?.language || preferences?.language || 'en'}
              onChange={e => {
                const lang = e.target.value === 'ar' ? 'ar' : 'en'
                onChange({ defaults: { ...defaults, language: lang, rtlEnabled: lang === 'ar' ? true : defaults?.rtlEnabled } })
                onUpdatePreferences({ language: lang, rtlEnabled: lang === 'ar' ? true : preferences?.rtlEnabled })
              }}
              className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle"
            >
              <option value="en">English</option>
              <option value="ar">Arabic (العربية)</option>
            </select>
          </div>
          <div className="flex items-end">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(defaults?.rtlEnabled || preferences?.rtlEnabled)}
                onChange={e => {
                  onChange({ defaults: { ...defaults, rtlEnabled: e.target.checked } })
                  onUpdatePreferences({ rtlEnabled: e.target.checked })
                }}
                className="w-4 h-4 rounded border-border-default text-primary focus:ring-primary"
              />
              <span className="text-sm font-medium text-text-secondary">Enable RTL Layout</span>
            </label>
          </div>
        </div>
      </div>
    </div>
  )
}

function NumberingSettingsForm({ settings, onChange }: { settings: any; onChange: (partial: any) => void }) {
  const update = (field: string, value: any) => onChange({ numbering: { ...settings, [field]: value } })

  const preview = `${settings.prefix}${String(settings.currentNumber).padStart(4, '0')}${settings.suffix}`

  return (
    <div className="space-y-6">
      <div className="glass-elevated p-6 rounded-2xl border border-border-subtle">
        <h3 className="text-lg font-semibold mb-6 flex items-center gap-2">
          <Hash className="w-5 h-5" />
          Quotation Numbering Format
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Prefix</label>
            <input type="text" value={settings.prefix} onChange={e => update('prefix', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-transparent border-none" />
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Start Number</label>
            <input type="number" value={settings.startNumber} onChange={e => update('startNumber', parseInt(e.target.value))} min="1" className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-transparent border-none" />
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Suffix</label>
            <input type="text" value={settings.suffix} onChange={e => update('suffix', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-transparent border-none" />
          </div>
        </div>
        <div className="mt-4 p-4 glass-hover rounded-xl border border-border-subtle">
          <label className="block text-sm font-medium text-text-secondary mb-2">Preview</label>
          <div className="font-mono text-xl text-text-primary bg-bg-secondary px-4 py-3 rounded-lg inline-block">{preview}</div>
        </div>
      </div>

      <div className="glass-elevated p-6 rounded-2xl border border-border-subtle">
        <h3 className="text-lg font-semibold mb-6 flex items-center gap-2">
          <FileText className="w-5 h-5" />
          Format Template
        </h3>
        <div>
          <label className="block text-sm font-medium text-text-secondary mb-2">Format String</label>
          <input type="text" value={settings.format} onChange={e => update('format', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-transparent border-none font-mono" />
          <p className="text-xs text-text-muted mt-1">Available placeholders: {"{"}PREFIX{"}"}, {"{"}NUMBER:0000{"}"}, {"{"}SUFFIX{"}"}</p>
        </div>
        <div className="mt-4">
          <label className="block text-sm font-medium text-text-secondary mb-2">Current Number</label>
          <input type="number" value={settings.currentNumber} onChange={e => update('currentNumber', parseInt(e.target.value))} min="1" className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-transparent border-none" />
        </div>
      </div>
    </div>
  )
}

function DefaultsSettingsForm({
  settings,
  preferences,
  onChange,
  onUpdatePreferences,
  onExport,
  onImport,
  onClear,
}: {
  settings: any
  preferences: any
  onChange: (partial: any) => void
  onUpdatePreferences: (prefs: any) => void
  onExport: () => void
  onImport: () => void
  onClear: () => void
}) {
  const update = (field: string, value: any) => onChange({ defaults: { ...settings, [field]: value } })
  const autoSaveDrafts = preferences?.autoSaveDrafts !== false
  const autoPreviewOnSave = preferences?.autoPreviewOnSave !== false
  const saveShortcut: SaveShortcutOption = preferences?.saveShortcut || 'ctrl+s'
  const previewShortcut: PreviewShortcutOption = preferences?.previewShortcut || 'ctrl+p'

  return (
    <div className="space-y-6">
      <div className="glass-elevated p-6 rounded-2xl border border-border-subtle">
        <h3 className="text-lg font-semibold mb-6 flex items-center gap-2">
          <Shield className="w-5 h-5" />
          Default Values
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Default Tax Rate (%)</label>
            <input type="number" value={settings.taxRate} onChange={e => update('taxRate', parseFloat(e.target.value))} min="0" max="100" step="0.5" className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-transparent border-none" />
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Default Currency</label>
            <select value={settings.currency} onChange={e => update('currency', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-transparent border-none">
              <option value="AED">AED (UAE Dirham)</option>
              <option value="USD">USD (US Dollar)</option>
              <option value="EUR">EUR (Euro)</option>
              <option value="GBP">GBP (British Pound)</option>
              <option value="SAR">SAR (Saudi Riyal)</option>
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Date Format</label>
            <select value={settings.dateFormat} onChange={e => update('dateFormat', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-transparent border-none">
              <option value="DD/MM/YYYY">DD/MM/YYYY</option>
              <option value="MM/DD/YYYY">MM/DD/YYYY</option>
              <option value="YYYY-MM-DD">YYYY-MM-DD</option>
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Payment Terms</label>
            <input type="text" value={settings.paymentTerms} onChange={e => update('paymentTerms', e.target.value)} className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-transparent border-none" />
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Validity (Days)</label>
            <input type="number" value={settings.validityDays} onChange={e => update('validityDays', parseInt(e.target.value))} min="1" max="365" className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-transparent border-none" />
          </div>
        </div>
      </div>

      <div className="glass-elevated p-6 rounded-2xl border border-border-subtle">
        <h3 className="text-lg font-semibold mb-2 flex items-center gap-2">
          <Keyboard className="w-5 h-5" />
          Drafts &amp; Keyboard Shortcuts
        </h3>
        <p className="text-sm text-text-muted mb-5">
          Automatically preserve unsaved quotations as drafts and configure save/preview keyboard shortcuts.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-5">
          <label className="flex items-start gap-3 p-3.5 rounded-xl border border-border-subtle bg-bg-secondary/40 cursor-pointer">
            <input
              type="checkbox"
              checked={autoSaveDrafts}
              onChange={(e) => onUpdatePreferences({ autoSaveDrafts: e.target.checked })}
              className="w-4 h-4 mt-0.5 rounded border-border-default text-primary focus:ring-primary"
            />
            <div>
              <p className="text-sm font-medium text-text-primary">Auto-save unsaved quotes as Draft</p>
              <p className="text-xs text-text-muted mt-0.5">
                Saves in-progress edits automatically so nothing is lost when navigating away.
              </p>
            </div>
          </label>

          <label className="flex items-start gap-3 p-3.5 rounded-xl border border-border-subtle bg-bg-secondary/40 cursor-pointer">
            <input
              type="checkbox"
              checked={autoPreviewOnSave}
              onChange={(e) => onUpdatePreferences({ autoPreviewOnSave: e.target.checked })}
              className="w-4 h-4 mt-0.5 rounded border-border-default text-primary focus:ring-primary"
            />
            <div>
              <p className="text-sm font-medium text-text-primary">Auto-open Preview on Save shortcut</p>
              <p className="text-xs text-text-muted mt-0.5">
                Pressing your Save shortcut saves the quotation and opens Document Preview immediately.
              </p>
            </div>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Save Quote Shortcut</label>
            <select
              value={saveShortcut}
              onChange={(e) => onUpdatePreferences({ saveShortcut: e.target.value as SaveShortcutOption })}
              className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle"
            >
              {SAVE_SHORTCUT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label} — {opt.hint}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">Preview Document Shortcut</label>
            <select
              value={previewShortcut}
              onChange={(e) => onUpdatePreferences({ previewShortcut: e.target.value as PreviewShortcutOption })}
              className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle"
            >
              {PREVIEW_SHORTCUT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label} — {opt.hint}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      <div className="glass-elevated p-6 rounded-2xl border border-border-subtle">
        <h3 className="text-lg font-semibold mb-6 flex items-center gap-2">
          <Database className="w-5 h-5" />
          Data Management
        </h3>
        <div className="flex flex-wrap gap-3">
          <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }} className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2" onClick={onExport}>
            <Download className="w-4 h-4" />
            Export All Data
          </motion.button>
          <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }} className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2" onClick={onImport}>
            <Upload className="w-4 h-4" />
            Import Data
          </motion.button>
          <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }} className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2 text-error hover:bg-error/10 hover:border-error/30" onClick={onClear}>
            <Trash2 className="w-4 h-4" />
            Clear All Data
          </motion.button>
        </div>
      </div>
    </div>
  )
}

function StorageSettingsForm({
  folder,
  backups,
  onChooseFolder,
  onOpenFolder,
  onSaveNow,
  onRefresh,
  onRestore,
  isElectron,
}: {
  folder: string
  backups: string[]
  onChooseFolder: () => void
  onOpenFolder: () => void
  onSaveNow: () => void
  onRefresh: () => void
  onRestore: (name: string) => void
  isElectron: boolean
}) {
  return (
    <div className="space-y-6">
      <div className="glass-elevated p-6 rounded-2xl border border-border-subtle">
        <h3 className="text-lg font-semibold mb-2 flex items-center gap-2">
          <Folder className="w-5 h-5" />
          Local Backup Folder
        </h3>
        <p className="text-sm text-text-muted mb-6">
          Choose a folder for JSON backups of your quotations, price book and settings.
        </p>
        {!isElectron && (
          <p className="mb-4 text-sm text-warning">
            Folder selection is available in the Electron desktop app. In a browser, use Export / Import instead.
          </p>
        )}
        <div className="p-4 glass-hover rounded-xl border border-border-subtle mb-4">
          <p className="text-xs text-text-muted mb-1">Selected folder</p>
          <p className="font-mono text-sm text-text-primary break-all">{folder || 'No folder selected'}</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }} onClick={onChooseFolder} className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2">
            <Folder className="w-4 h-4" />
            Choose Folder
          </motion.button>
          <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }} onClick={onOpenFolder} className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2">
            <Eye className="w-4 h-4" />
            Open Folder
          </motion.button>
          <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }} onClick={onSaveNow} className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2 bg-primary text-white hover:bg-primary-hover">
            <Save className="w-4 h-4" />
            Save Backup Here
          </motion.button>
          <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }} onClick={onRefresh} className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2">
            <RotateCcw className="w-4 h-4" />
            Refresh List
          </motion.button>
        </div>
      </div>

      <div className="glass-elevated p-6 rounded-2xl border border-border-subtle">
        <h3 className="text-lg font-semibold mb-6 flex items-center gap-2">
          <Database className="w-5 h-5" />
          Backups in This Folder
        </h3>
        {backups.length === 0 ? (
          <p className="text-sm text-text-muted">No JSON backups found. Save a backup to see it here.</p>
        ) : (
          <div className="divide-y divide-border-subtle rounded-xl border border-border-subtle">
            {backups.map((name) => (
              <div key={name} className="flex items-center justify-between gap-3 p-3">
                <span className="text-sm text-text-primary font-mono truncate">{name}</span>
                <motion.button
                  whileHover={{ scale: 1.03 }}
                  whileTap={{ scale: 0.97 }}
                  onClick={() => onRestore(name)}
                  className="glass-hover px-3 py-1.5 rounded-lg text-sm font-medium flex items-center gap-1 shrink-0"
                  title={`Restore ${name}`}
                >
                  <Upload className="w-3 h-3" />
                  Restore
                </motion.button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="glass-elevated p-6 rounded-2xl border border-border-subtle">
        <h3 className="text-lg font-semibold mb-4 flex items-center gap-2">
          <Check className="w-5 h-5" />
          Defaults Reminder
        </h3>
        <p className="text-sm text-text-muted">
          New quotations use 15% Saudi VAT and SAR. Restoring a backup keeps these defaults unless the backup explicitly changes them.
        </p>
      </div>
    </div>
  )
}