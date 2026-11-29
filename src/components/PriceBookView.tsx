"use client"

import { motion, AnimatePresence } from 'motion/react'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent, FormEvent } from 'react'
import {
  Plus, Search, Edit, Trash2, Copy, Download, Upload, Tag, ChevronLeft, ChevronRight,
  RotateCcw, X, Loader2, FileInput, AlertCircle, CheckCircle, Building2, History,
  Layers, Calculator, GitMerge, ArrowUpDown, Sparkles, AlertTriangle, ChevronDown, ChevronUp,
} from 'lucide-react'
import { useStore } from '@/services/store'
import { formatCurrency, formatDateTime, generateId } from '@/utils/formatters'
import type { Company, PriceBookItem } from '@/types'
import {
  DEFAULT_COMPANY_ID,
  DEFAULT_CURRENCY,
  DEFAULT_TAX_RATE,
  countDuplicateDrafts,
  lastRateChange,
  mergePriceBookItems,
  normalizeCompanyKey,
  normalizeImportedRowsWithFlagged,
  priceBookMatchKey,
  priceBookSearchText,
  resolveCompanySlug,
  toCsv,
} from '@/utils/pricebook'
import type {
  FlaggedPriceBookRow,
  PriceBookImportDraft,
  PriceBookMergeStrategy,
} from '@/utils/pricebook'
import {
  mapFlexiblePriceBookRow,
  parseEquipmentWithAI,
  readPriceBookSource,
} from '@/utils/quotationImport'
import type { ImportSource } from '@/utils/quotationImport'

const CATEGORIES = [
  'Valves', 'Fittings', 'Pipes', 'Instruments', 'Electrical', 'Mechanical',
  'Consumables', 'Services', 'Other',
]
const UNITS = ['PCS', 'MTR', 'KG', 'SET', 'LOT', 'HR', 'DAY', 'SQM', 'CBM']
const SERVICE_FIELDS = ['SDAH Ref', 'Calibration Std', 'Equipment ID', 'Model No', 'Serial No', 'Other']
const ITEMS_PER_PAGE = 15

type SortField = 'description' | 'category' | 'unit' | 'rate' | 'serviceRef'
type ImportStatus = 'idle' | 'reading' | 'ready' | 'importing' | 'complete' | 'error'

interface PriceBookFormValues {
  description: string
  category: string
  unit: string
  rate: number
  taxRate: number
  serviceRef: string
}

interface ImportResult {
  added: number
  updated: number
  skipped: number
  invalid: number
  companiesCount?: number
}

interface EditablePriceBookDraft extends PriceBookImportDraft {
  previewId: string
  sourceName: string
  include: boolean
}

interface ParsedFileEntry {
  source: ImportSource
  rows: Record<string, unknown>[]
  detectedCompany: string
  drafts: EditablePriceBookDraft[]
  flagged: FlaggedPriceBookRow[]
  invalid: number
}

const fileNameFromPath = (path: string) => path.split(/[\\/]/).pop() || path

const getVisiblePages = (current: number, total: number): number[] => {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1)
  const start = Math.max(1, Math.min(current - 3, total - 6))
  return Array.from({ length: 7 }, (_, index) => start + index)
}

export function PriceBookView() {
  const {
    priceBook,
    companies,
    activeCompanyId,
    settings,
    addPriceBookItem,
    updatePriceBookItem,
    deletePriceBookItem,
    setPriceBook,
    setActiveCompany,
    addCompany,
    updateCompany,
    addToast,
  } = useStore()

  const [searchInput, setSearchInput] = useState('')
  const searchQuery = useDeferredValue(searchInput)
  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [sortField, setSortField] = useState<SortField>('category')
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [showForm, setShowForm] = useState(false)
  const [editingItem, setEditingItem] = useState<PriceBookItem | null>(null)
  const [historyItemId, setHistoryItemId] = useState<string | null>(null)
  const [showLookup, setShowLookup] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [showCompanies, setShowCompanies] = useState(false)
  const [editCompanyInitialId, setEditCompanyInitialId] = useState<string | null>(null)

  const currency = settings.defaults.currency || DEFAULT_CURRENCY
  const defaultTaxRate = Number.isFinite(settings.defaults.taxRate)
    ? settings.defaults.taxRate
    : DEFAULT_TAX_RATE

  // Never trust a persisted company id that no longer has a company record.
  const companyList = companies.length > 0 ? companies : [{
    id: DEFAULT_COMPANY_ID,
    name: settings.company.name,
    vatNumber: settings.company.vatNumber,
    currency,
    taxRate: defaultTaxRate,
    isDefault: true,
  }]
  const resolvedCompanyId =
    companyList.some((company) => company.id === activeCompanyId)
      ? activeCompanyId
      : companyList[0].id
  const activeCompany = companyList.find((company) => company.id === resolvedCompanyId) ?? companyList[0]
  const companyNames = useMemo(() => {
    const names = new Map<string, string>()
    companyList.forEach((company) => names.set(company.id, company.name))
    return names
  }, [companyList])

  const companyItems = useMemo(
    () => priceBook.filter((item) => (item.companyId || DEFAULT_COMPANY_ID) === resolvedCompanyId),
    [priceBook, resolvedCompanyId],
  )

  const companyCounts = useMemo(() => {
    const counts = new Map<string, number>()
    priceBook.forEach((item) => {
      const id = item.companyId || DEFAULT_COMPANY_ID
      counts.set(id, (counts.get(id) || 0) + 1)
    })
    return counts
  }, [priceBook])

  const categoryOptions = useMemo(() => {
    const counts = new Map<string, number>()
    companyItems.forEach((item) => {
      const category = item.category || 'Other'
      counts.set(category, (counts.get(category) || 0) + 1)
    })
    return Array.from(counts.entries())
      .sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: 'base' }))
      .map(([name, count]) => ({ name, count }))
  }, [companyItems])

  const historyCount = useMemo(
    () => companyItems.reduce((sum, item) => sum + (Array.isArray(item.history) ? item.history.length : 0), 0),
    [companyItems],
  )

  const filteredItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase().replace(/\s+/g, ' ')
    const matches = companyItems.filter((item) => {
      const matchesCategory = categoryFilter === 'all' || item.category === categoryFilter
      if (!matchesCategory) return false
      if (!query) return true
      return priceBookSearchText(item, companyNames.get(item.companyId || DEFAULT_COMPANY_ID) || '').includes(query)
    })

    return matches.sort((a, b) => {
      let comparison = 0
      if (sortField === 'rate') {
        comparison = Number(a.rate) - Number(b.rate)
      } else {
        const left = String(a[sortField] ?? '')
        const right = String(b[sortField] ?? '')
        comparison = left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' })
      }
      if (comparison === 0) {
        comparison = a.description.localeCompare(b.description, undefined, { sensitivity: 'base' })
      }
      return sortOrder === 'asc' ? comparison : -comparison
    })
  }, [companyItems, searchQuery, categoryFilter, sortField, sortOrder, companyNames])

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / ITEMS_PER_PAGE))
  const paginatedItems = useMemo(
    () => filteredItems.slice((currentPage - 1) * ITEMS_PER_PAGE, currentPage * ITEMS_PER_PAGE),
    [filteredItems, currentPage],
  )
  const visiblePages = useMemo(() => getVisiblePages(currentPage, totalPages), [currentPage, totalPages])

  useEffect(() => {
    setCurrentPage(1)
  }, [resolvedCompanyId, searchQuery, categoryFilter])

  useEffect(() => {
    setCurrentPage((page) => Math.min(page, totalPages))
  }, [totalPages])

  useEffect(() => {
    if (categoryFilter !== 'all' && !categoryOptions.some((option) => option.name === categoryFilter)) {
      setCategoryFilter('all')
    }
  }, [categoryFilter, categoryOptions])

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortOrder((order) => (order === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortField(field)
      setSortOrder('asc')
    }
  }

  const openCreateModal = () => {
    setEditingItem(null)
    setShowForm(true)
  }

  const openEditModal = (item: PriceBookItem) => {
    setEditingItem(item)
    setShowForm(true)
  }

  const handleSave = (values: PriceBookFormValues) => {
    if (editingItem) {
      updatePriceBookItem(editingItem.id, values, 'Manual rate update')
      addToast({ type: 'success', title: 'Updated', message: 'Price book item updated' })
    } else {
      const now = new Date().toISOString()
      addPriceBookItem({
        id: generateId(),
        companyId: resolvedCompanyId,
        ...values,
        history: [],
        createdAt: now,
        updatedAt: now,
      })
      addToast({ type: 'success', title: 'Created', message: 'Price book item added' })
    }
    setShowForm(false)
  }

  const handleDelete = (item: PriceBookItem) => {
    if (!window.confirm(`Delete "${item.description}" from the price book?`)) return
    deletePriceBookItem(item.id)
    addToast({ type: 'success', title: 'Deleted', message: 'Price book item removed' })
  }

  const handleDuplicate = (item: PriceBookItem) => {
    const now = new Date().toISOString()
    addPriceBookItem({
      ...item,
      id: generateId(),
      companyId: item.companyId || resolvedCompanyId,
      description: `${item.description} (Copy)`,
      history: [],
      createdAt: now,
      updatedAt: now,
    })
    addToast({ type: 'success', title: 'Duplicated', message: 'Item duplicated successfully' })
  }

  const handleExport = async () => {
    const rows = filteredItems.length > 0 ? filteredItems : companyItems
    if (rows.length === 0) {
      addToast({ type: 'warning', title: 'Nothing to export', message: 'Add items to this company first' })
      return
    }
    const date = new Date().toISOString().slice(0, 10)
    const safeName = activeCompany.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'company'
    const fileName = `pricebook-${safeName}-${date}`

    try {
      const api = window.electronAPI
      if (api?.showSaveDialog && api.writeFile) {
        const result = await api.showSaveDialog({
          defaultPath: `${fileName}.csv`,
          filters: [{ name: 'CSV', extensions: ['csv'] }, { name: 'JSON', extensions: ['json'] }],
        })
        if (result?.canceled) return
        const path = result?.filePath as string | undefined
        if (!path) return
        const asJson = path.toLowerCase().endsWith('.json')
        const content = asJson
          ? JSON.stringify({ company: activeCompany.name, currency, items: rows }, null, 2)
          : toCsv(rows, activeCompany.name)
        const written = await api.writeFile(path, content)
        if (!written) throw new Error('Could not write the export file')
      } else {
        const blob = new Blob([toCsv(rows, activeCompany.name)], { type: 'text/csv;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = `${fileName}.csv`
        link.click()
        URL.revokeObjectURL(url)
      }
      addToast({ type: 'success', title: 'Exported', message: `${rows.length} items exported` })
    } catch (error) {
      addToast({
        type: 'error',
        title: 'Export Failed',
        message: error instanceof Error ? error.message : 'Could not export price book',
      })
    }
  }

  const handleImported = (companyId: string, result: ImportResult) => {
    setActiveCompany(companyId)
    setCurrentPage(1)
    const companySummary =
      result.companiesCount && result.companiesCount > 1
        ? ` across ${result.companiesCount} companies`
        : ''
    addToast({
      type: 'success',
      title: 'Import Complete',
      message: `${result.added} added, ${result.updated} updated, ${result.skipped} skipped${companySummary}`,
    })
  }

  const historyItem = historyItemId
    ? priceBook.find((item) => item.id === historyItemId) ?? null
    : null

  const stats = [
    { label: 'Items in company', value: companyItems.length, icon: Tag, color: 'text-primary' },
    { label: 'Categories', value: categoryOptions.length, icon: Layers, color: 'text-secondary' },
    { label: 'Rate changes', value: historyCount, icon: History, color: 'text-success' },
    { label: 'Matching filters', value: filteredItems.length, icon: Search, color: 'text-accent' },
  ]

  return (
    <div className="h-full flex flex-col animate-in">
      <motion.div
        initial={{ opacity: 0, y: -20 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-4"
      >
        <div>
          <h1 className="text-2xl md:text-3xl font-bold bg-gradient-to-r from-text-primary to-text-secondary bg-clip-text text-transparent">
            Price Book
          </h1>
          <p className="text-text-muted mt-1">
            Company-segregated items, rates and price history · {activeCompany.name}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <motion.button
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            onClick={() => {
              setEditCompanyInitialId(null)
              setShowCompanies(true)
            }}
            className="glass-hover px-3 py-2 rounded-xl text-sm font-medium text-text-secondary hover:text-text-primary flex items-center gap-1.5"
            title="Manage & edit companies"
            aria-label="Manage companies"
          >
            <Building2 className="w-4 h-4" />
            <span>Companies</span>
          </motion.button>
          <motion.button
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            onClick={() => setShowLookup(true)}
            className="glass-hover p-2 rounded-xl text-text-secondary hover:text-text-primary"
            title="Look up a rate"
            aria-label="Look up a rate"
          >
            <Calculator className="w-4 h-4" />
          </motion.button>
          <motion.button
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            onClick={handleExport}
            className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2"
          >
            <Download className="w-4 h-4" />
            Export
          </motion.button>
          <motion.button
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            onClick={() => setShowImport(true)}
            className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2"
          >
            <Upload className="w-4 h-4" />
            Import
          </motion.button>
          <motion.button
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            onClick={openCreateModal}
            className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2 bg-primary text-white hover:bg-primary-hover"
          >
            <Plus className="w-4 h-4" />
            Add Item
          </motion.button>
        </div>
      </motion.div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
        {stats.map((stat, index) => (
          <motion.div
            key={stat.label}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.03 * index }}
            className="glass-elevated p-3 rounded-xl border border-border-subtle flex items-center justify-between gap-3"
          >
            <div>
              <p className="text-xs text-text-muted">{stat.label}</p>
              <p className="text-xl font-bold text-text-primary mt-0.5">{stat.value}</p>
            </div>
            <stat.icon className={`w-5 h-5 ${stat.color} shrink-0`} />
          </motion.div>
        ))}
      </div>

      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.05 }}
        className="glass-elevated rounded-2xl border border-border-subtle overflow-hidden flex-1 flex flex-col min-h-0"
      >
        <div className="p-4 border-b border-border-subtle flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted" />
            <input
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search items, categories, refs, history..."
              className="w-full glass-hover pl-10 pr-4 py-2 rounded-xl text-sm focus-ring transition-all bg-transparent border border-border-subtle"
              aria-label="Search price book"
            />
          </div>
          <div className="flex items-center gap-1.5 w-full sm:w-auto">
            <select
              value={resolvedCompanyId}
              onChange={(event) => setActiveCompany(event.target.value)}
              className="glass-hover px-3 py-2 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary w-full sm:w-56"
              aria-label="Filter by company"
            >
              {companyList.map((company) => (
                <option key={company.id} value={company.id}>
                  {company.name} ({companyCounts.get(company.id) || 0})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                setEditCompanyInitialId(resolvedCompanyId)
                setShowCompanies(true)
              }}
              className="glass-hover p-2 rounded-xl border border-border-subtle text-text-secondary hover:text-primary shrink-0"
              title={`Edit ${activeCompany.name}`}
              aria-label={`Edit ${activeCompany.name}`}
            >
              <Edit className="w-4 h-4" />
            </button>
          </div>
          <select
            value={categoryFilter}
            onChange={(event) => setCategoryFilter(event.target.value)}
            className="glass-hover px-3 py-2 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary w-full sm:w-48"
            aria-label="Filter by category"
          >
            <option value="all">All Categories ({companyItems.length})</option>
            {categoryOptions.map((option) => (
              <option key={option.name} value={option.name}>
                {option.name} ({option.count})
              </option>
            ))}
          </select>
        </div>

        <div className="flex-1 overflow-auto min-h-0">
          <table className="w-full table-auto" role="grid">
            <thead className="sticky top-0 z-10">
              <tr className="border-b border-border-subtle bg-bg-secondary/95 backdrop-blur">
                <th
                  className="w-0 flex-1 min-w-[220px] px-4 py-3 text-left text-sm font-medium text-text-secondary hover:text-text-primary cursor-pointer select-none"
                  onClick={() => handleSort('description')}
                  aria-sort={sortField === 'description' ? (sortOrder === 'asc' ? 'ascending' : 'descending') : 'none'}
                >
                  Description <ArrowUpDown className={`w-3 h-3 inline ${sortField === 'description' ? 'text-primary' : ''}`} />
                </th>
                <th
                  className="w-0 flex-1 min-w-[120px] px-4 py-3 text-left text-sm font-medium text-text-secondary hover:text-text-primary cursor-pointer select-none"
                  onClick={() => handleSort('category')}
                  aria-sort={sortField === 'category' ? (sortOrder === 'asc' ? 'ascending' : 'descending') : 'none'}
                >
                  Category <ArrowUpDown className={`w-3 h-3 inline ${sortField === 'category' ? 'text-primary' : ''}`} />
                </th>
                <th
                  className="w-[80px] px-4 py-3 text-center text-sm font-medium text-text-secondary hover:text-text-primary cursor-pointer select-none"
                  onClick={() => handleSort('unit')}
                  aria-sort={sortField === 'unit' ? (sortOrder === 'asc' ? 'ascending' : 'descending') : 'none'}
                >
                  Unit <ArrowUpDown className={`w-3 h-3 inline ${sortField === 'unit' ? 'text-primary' : ''}`} />
                </th>
                <th
                  className="w-[130px] px-4 py-3 text-right text-sm font-medium text-text-secondary hover:text-text-primary cursor-pointer select-none"
                  onClick={() => handleSort('rate')}
                  aria-sort={sortField === 'rate' ? (sortOrder === 'asc' ? 'ascending' : 'descending') : 'none'}
                >
                  Rate <ArrowUpDown className={`w-3 h-3 inline ${sortField === 'rate' ? 'text-primary' : ''}`} />
                </th>
                <th className="w-[80px] px-4 py-3 text-center text-sm font-medium text-text-secondary">VAT %</th>
                <th
                  className="w-[150px] px-4 py-3 text-left text-sm font-medium text-text-secondary hover:text-text-primary cursor-pointer select-none"
                  onClick={() => handleSort('serviceRef')}
                  aria-sort={sortField === 'serviceRef' ? (sortOrder === 'asc' ? 'ascending' : 'descending') : 'none'}
                >
                  Service Ref <ArrowUpDown className={`w-3 h-3 inline ${sortField === 'serviceRef' ? 'text-primary' : ''}`} />
                </th>
                <th className="w-[140px] px-4 py-3 text-left text-sm font-medium text-text-secondary">Rate History</th>
                <th className="w-[150px] px-4 py-3 text-right text-sm font-medium text-text-secondary">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              <AnimatePresence mode="popLayout">
                {paginatedItems.length > 0 ? (
                  paginatedItems.map((item, index) => {
                    const last = lastRateChange(item)
                    return (
                      <motion.tr
                        key={item.id}
                        initial={{ opacity: 0, x: -20 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={{ opacity: 0, x: 20 }}
                        transition={{ delay: Math.min(index * 0.02, 0.2) }}
                        className="hover:bg-bg-secondary/50 transition-colors"
                      >
                        <td className="px-4 py-3">
                          <p className="font-medium text-text-primary">{item.description}</p>
                          {item.category && <p className="text-xs text-text-muted">{item.category}</p>}
                        </td>
                        <td className="px-4 py-3">
                          <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-secondary/20 text-secondary">
                            {item.category || 'Other'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-text-secondary">{item.unit || 'PCS'}</td>
                        <td className="px-4 py-3 font-mono font-medium text-text-primary text-right">
                          {formatCurrency(Number(item.rate) || 0, currency)}
                        </td>
                        <td className="px-4 py-3 text-text-secondary text-center">
                          {item.taxRate ?? defaultTaxRate}%
                        </td>
                        <td className="px-4 py-3 text-text-muted">{item.serviceRef || '-'}</td>
                        <td className="px-4 py-3">
                          {last ? (
                            <button
                              type="button"
                              onClick={() => setHistoryItemId(item.id)}
                              className="text-left hover:text-primary transition-colors"
                              title="View rate history"
                            >
                              <p className="font-mono text-xs text-text-secondary">
                                {formatCurrency(last.rate, currency)}
                                {last.previousRate !== undefined && last.previousRate !== last.rate && (
                                  <span className="text-text-muted ml-1">
                                    (was {formatCurrency(last.previousRate, currency)})
                                  </span>
                                )}
                              </p>
                              <p className="text-[11px] text-text-muted mt-0.5">
                                {formatDateTime(last.date)}
                              </p>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setHistoryItemId(item.id)}
                              className="text-xs text-text-muted hover:text-primary transition-colors"
                            >
                              No changes yet
                            </button>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="flex items-center justify-end gap-1">
                            <motion.button
                              whileHover={{ scale: 1.1 }}
                              whileTap={{ scale: 0.9 }}
                              onClick={() => setHistoryItemId(item.id)}
                              className="glass-hover p-2 rounded-xl text-text-secondary hover:text-secondary focus-ring"
                              aria-label={`Rate history for ${item.description}`}
                              title="Rate history"
                            >
                              <History className="w-4 h-4" />
                            </motion.button>
                            <motion.button
                              whileHover={{ scale: 1.1 }}
                              whileTap={{ scale: 0.9 }}
                              onClick={() => openEditModal(item)}
                              className="glass-hover p-2 rounded-xl text-text-secondary hover:text-primary focus-ring"
                              aria-label={`Edit ${item.description}`}
                              title="Edit"
                            >
                              <Edit className="w-4 h-4" />
                            </motion.button>
                            <motion.button
                              whileHover={{ scale: 1.1 }}
                              whileTap={{ scale: 0.9 }}
                              onClick={() => handleDuplicate(item)}
                              className="glass-hover p-2 rounded-xl text-text-secondary hover:text-secondary focus-ring"
                              aria-label={`Duplicate ${item.description}`}
                              title="Duplicate"
                            >
                              <Copy className="w-4 h-4" />
                            </motion.button>
                            <motion.button
                              whileHover={{ scale: 1.1 }}
                              whileTap={{ scale: 0.9 }}
                              onClick={() => handleDelete(item)}
                              className="glass-hover p-2 rounded-xl text-text-secondary hover:text-error focus-ring"
                              aria-label={`Delete ${item.description}`}
                              title="Delete"
                            >
                              <Trash2 className="w-4 h-4" />
                            </motion.button>
                          </div>
                        </td>
                      </motion.tr>
                    )
                  })
                ) : (
                  <motion.tr initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                    <td colSpan={8} className="px-4 py-12 text-center">
                      <Tag className="w-12 h-12 mx-auto text-text-muted/50 mb-4" />
                      <h3 className="text-lg font-medium text-text-secondary mb-1">
                        {companyItems.length === 0 ? 'No items for this company' : 'No items found'}
                      </h3>
                      <p className="text-text-muted mb-4">
                        {companyItems.length === 0
                          ? 'Add an item or import a price book to get started'
                          : 'Try a different search or category filter'}
                      </p>
                      {companyItems.length === 0 ? (
                        <motion.button
                          whileHover={{ scale: 1.02 }}
                          whileTap={{ scale: 0.98 }}
                          onClick={openCreateModal}
                          className="glass-hover px-6 py-2 rounded-xl font-medium inline-flex items-center gap-2"
                        >
                          <Plus className="w-4 h-4" />
                          Add Item
                        </motion.button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => { setSearchInput(''); setCategoryFilter('all') }}
                          className="glass-hover px-6 py-2 rounded-xl font-medium inline-flex items-center gap-2"
                        >
                          <RotateCcw className="w-4 h-4" />
                          Clear filters
                        </button>
                      )}
                    </td>
                  </motion.tr>
                )}
              </AnimatePresence>
            </tbody>
          </table>
        </div>

        {filteredItems.length > 0 && (
          <div className="p-4 border-t border-border-subtle flex flex-col sm:flex-row items-center justify-between gap-3">
            <p className="text-sm text-text-muted">
              Showing {(currentPage - 1) * ITEMS_PER_PAGE + 1} to{' '}
              {Math.min(currentPage * ITEMS_PER_PAGE, filteredItems.length)} of {filteredItems.length} items
              {filteredItems.length !== companyItems.length && ` (${companyItems.length} in company)`}
            </p>
            {totalPages > 1 && (
              <div className="flex items-center gap-2">
                <motion.button
                  whileHover={{ scale: 1.05 }}
                  whileTap={{ scale: 0.95 }}
                  onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                  disabled={currentPage === 1}
                  className="glass-hover p-2 rounded-xl disabled:opacity-50 disabled:cursor-not-allowed focus-ring"
                  aria-label="Previous page"
                >
                  <ChevronLeft className="w-4 h-4" />
                </motion.button>
                {visiblePages[0] > 1 && <span className="text-text-muted text-sm">…</span>}
                {visiblePages.map((page) => (
                  <motion.button
                    key={page}
                    whileHover={{ scale: 1.1 }}
                    whileTap={{ scale: 0.95 }}
                    onClick={() => setCurrentPage(page)}
                    className={`w-8 h-8 rounded-xl font-medium transition-all ${
                      page === currentPage ? 'bg-primary text-white shadow-glow' : 'glass-hover text-text-secondary'
                    }`}
                    aria-label={`Page ${page}`}
                    aria-current={page === currentPage ? 'page' : undefined}
                  >
                    {page}
                  </motion.button>
                ))}
                {visiblePages[visiblePages.length - 1] < totalPages && (
                  <span className="text-text-muted text-sm">…</span>
                )}
                <motion.button
                  whileHover={{ scale: 1.05 }}
                  whileTap={{ scale: 0.95 }}
                  onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))}
                  disabled={currentPage === totalPages}
                  className="glass-hover p-2 rounded-xl disabled:opacity-50 disabled:cursor-not-allowed focus-ring"
                  aria-label="Next page"
                >
                  <ChevronRight className="w-4 h-4" />
                </motion.button>
              </div>
            )}
          </div>
        )}
      </motion.div>

      <AnimatePresence>
        {showForm && (
          <ModalShell
            title={editingItem ? 'Edit Price Book Item' : 'Add Price Book Item'}
            subtitle={`Company: ${activeCompany.name}`}
            onClose={() => setShowForm(false)}
            width="max-w-md"
          >
            <PriceBookForm
              initialData={editingItem}
              defaultTaxRate={defaultTaxRate}
              onSave={handleSave}
              onCancel={() => setShowForm(false)}
            />
          </ModalShell>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {historyItem && (
          <HistoryModal
            item={historyItem}
            companyName={companyNames.get(historyItem.companyId || DEFAULT_COMPANY_ID) || 'Unassigned'}
            currency={currency}
            defaultTaxRate={defaultTaxRate}
            onClose={() => setHistoryItemId(null)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showLookup && (
          <RateLookupModal
            priceBook={priceBook}
            companyNames={companyNames}
            companyList={companyList}
            currency={currency}
            defaultTaxRate={defaultTaxRate}
            defaultCompanyId={resolvedCompanyId}
            onClose={() => setShowLookup(false)}
            onViewHistory={(item) => {
              setShowLookup(false)
              setHistoryItemId(item.id)
            }}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showImport && (
          <ImportDialog
            priceBook={priceBook}
            companies={companyList}
            defaultCompanyId={resolvedCompanyId}
            defaultTaxRate={defaultTaxRate}
            onClose={() => setShowImport(false)}
            onAddCompany={(company) => addCompany(company)}
            onApply={(items) => setPriceBook(items)}
            onImported={handleImported}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showCompanies && (
          <CompanyModal
            companies={companyList}
            companyCounts={companyCounts}
            activeCompanyId={resolvedCompanyId}
            initialEditCompanyId={editCompanyInitialId}
            currency={currency}
            taxRate={defaultTaxRate}
            onAdd={(company) => {
              addCompany(company)
              addToast({ type: 'success', title: 'Company Added', message: `${company.name} created` })
            }}
            onUpdate={(id, patch) => {
              updateCompany(id, patch)
              addToast({ type: 'success', title: 'Company Updated', message: `${patch.name || 'Company'} saved with all linked items` })
            }}
            onSelect={(id) => setActiveCompany(id)}
            onClose={() => {
              setShowCompanies(false)
              setEditCompanyInitialId(null)
            }}
          />
        )}
      </AnimatePresence>
    </div>
  )
}

function ModalShell({
  title,
  subtitle,
  onClose,
  children,
  width = 'max-w-2xl',
}: {
  title: string
  subtitle?: string
  onClose: () => void
  children: React.ReactNode
  width?: string
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[100] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 20 }}
        transition={{ type: 'spring', stiffness: 400, damping: 30 }}
        className={`glass-elevated w-full ${width} rounded-2xl shadow-elevated border border-border-default overflow-hidden max-h-[90vh] flex flex-col`}
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="p-4 border-b border-border-subtle flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h3 className="text-lg font-semibold">{title}</h3>
            {subtitle && <p className="text-xs text-text-muted mt-0.5 truncate">{subtitle}</p>}
          </div>
          <motion.button
            whileHover={{ scale: 1.1 }}
            whileTap={{ scale: 0.9 }}
            onClick={onClose}
            className="glass-hover p-2 rounded-xl focus-ring shrink-0"
            aria-label="Close dialog"
          >
            <X className="w-5 h-5" />
          </motion.button>
        </div>
        {children}
      </motion.div>
    </motion.div>
  )
}

function PriceBookForm({
  initialData,
  defaultTaxRate,
  onSave,
  onCancel,
}: {
  initialData: PriceBookItem | null
  defaultTaxRate: number
  onSave: (data: PriceBookFormValues) => void
  onCancel: () => void
}) {
  const [formData, setFormData] = useState<PriceBookFormValues>({
    description: initialData?.description || '',
    category: initialData?.category || 'Valves',
    unit: initialData?.unit || 'PCS',
    rate: Number(initialData?.rate) || 0,
    taxRate: Number.isFinite(Number(initialData?.taxRate))
      ? Number(initialData?.taxRate)
      : defaultTaxRate,
    serviceRef: initialData?.serviceRef || '',
  })

  const taxOptions = useMemo(
    () =>
      Array.from(new Set([0, 5, 12, 15, 18, 28, defaultTaxRate, formData.taxRate]))
        .filter((rate) => Number.isFinite(rate))
        .sort((a, b) => a - b),
    [defaultTaxRate, formData.taxRate],
  )

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    const description = formData.description.trim()
    const rate = Number(formData.rate)
    if (!description || !Number.isFinite(rate) || rate < 0) return
    onSave({ ...formData, description, rate })
  }

  return (
    <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto">
      <div>
        <label className="block text-sm font-medium text-text-secondary mb-2" htmlFor="pb-description">
          Description *
        </label>
        <input
          id="pb-description"
          type="text"
          value={formData.description}
          onChange={(event) => setFormData((prev) => ({ ...prev, description: event.target.value }))}
          className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-transparent border border-border-subtle"
          required
          autoFocus
        />
      </div>
      <div>
        <label className="block text-sm font-medium text-text-secondary mb-2" htmlFor="pb-category">
          Category
        </label>
        <select
          id="pb-category"
          value={formData.category}
          onChange={(event) => setFormData((prev) => ({ ...prev, category: event.target.value }))}
          className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle"
        >
          {Array.from(new Set([...CATEGORIES, formData.category])).map((category) => (
            <option key={category} value={category}>{category}</option>
          ))}
        </select>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-text-secondary mb-2" htmlFor="pb-unit">
            Unit
          </label>
          <select
            id="pb-unit"
            value={formData.unit}
            onChange={(event) => setFormData((prev) => ({ ...prev, unit: event.target.value }))}
            className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle"
          >
            {Array.from(new Set([...UNITS, formData.unit])).map((unit) => (
              <option key={unit} value={unit}>{unit}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-sm font-medium text-text-secondary mb-2" htmlFor="pb-tax">
            VAT %
          </label>
          <select
            id="pb-tax"
            value={formData.taxRate}
            onChange={(event) => setFormData((prev) => ({ ...prev, taxRate: Number(event.target.value) }))}
            className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle"
          >
            {taxOptions.map((rate) => <option key={rate} value={rate}>{rate}%</option>)}
          </select>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-text-secondary mb-2" htmlFor="pb-rate">
            Rate *
          </label>
          <input
            id="pb-rate"
            type="number"
            value={formData.rate}
            onChange={(event) => setFormData((prev) => ({ ...prev, rate: Number(event.target.value) }))}
            min="0"
            step="0.01"
            className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-transparent border border-border-subtle"
            required
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-text-secondary mb-2" htmlFor="pb-service-ref">
            Service Ref
          </label>
          <input
            id="pb-service-ref"
            type="text"
            list="pb-service-fields"
            value={formData.serviceRef}
            onChange={(event) => setFormData((prev) => ({ ...prev, serviceRef: event.target.value }))}
            placeholder="e.g. SDAH-2026-001"
            className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-transparent border border-border-subtle"
          />
          <datalist id="pb-service-fields">
            {SERVICE_FIELDS.map((field) => <option key={field} value={field} />)}
          </datalist>
        </div>
      </div>
      <div className="flex justify-end gap-3 pt-4 border-t border-border-subtle">
        <motion.button
          whileHover={{ scale: 1.02 }}
          whileTap={{ scale: 0.98 }}
          type="button"
          onClick={onCancel}
          className="glass-hover px-4 py-2 rounded-xl font-medium"
        >
          Cancel
        </motion.button>
        <motion.button
          whileHover={{ scale: 1.02 }}
          whileTap={{ scale: 0.98 }}
          type="submit"
          className="glass-hover px-4 py-2 rounded-xl font-medium bg-primary text-white hover:bg-primary-hover"
        >
          {initialData ? 'Update' : 'Add Item'}
        </motion.button>
      </div>
    </form>
  )
}

function HistoryModal({
  item,
  companyName,
  currency,
  defaultTaxRate,
  onClose,
}: {
  item: PriceBookItem
  companyName: string
  currency: string
  defaultTaxRate: number
  onClose: () => void
}) {
  const history = Array.isArray(item.history) ? [...item.history].reverse() : []
  return (
    <ModalShell
      title="Rate History"
      subtitle={`${item.description} · ${companyName}`}
      onClose={onClose}
      width="max-w-lg"
    >
      <div className="p-5 border-b border-border-subtle grid grid-cols-3 gap-3">
        <div className="glass-hover p-3 rounded-xl">
          <p className="text-xs text-text-muted">Current rate</p>
          <p className="font-mono font-semibold text-primary mt-1">
            {formatCurrency(Number(item.rate) || 0, currency)}
          </p>
        </div>
        <div className="glass-hover p-3 rounded-xl">
          <p className="text-xs text-text-muted">VAT</p>
          <p className="font-semibold text-text-primary mt-1">{item.taxRate ?? defaultTaxRate}%</p>
        </div>
        <div className="glass-hover p-3 rounded-xl">
          <p className="text-xs text-text-muted">Changes</p>
          <p className="font-semibold text-text-primary mt-1">{history.length}</p>
        </div>
      </div>
      <div className="p-5 overflow-y-auto space-y-3 min-h-[140px]">
        {history.length > 0 ? history.map((entry, index) => (
          <div key={`${entry.date}-${index}`} className="glass-hover p-4 rounded-xl border border-border-subtle">
            <div className="flex items-center justify-between gap-3">
              <p className="font-mono font-semibold text-text-primary">
                {formatCurrency(Number(entry.rate) || 0, currency)}
              </p>
              {entry.previousRate !== undefined && (
                <p className="text-xs text-text-muted">
                  From {formatCurrency(Number(entry.previousRate) || 0, currency)}
                </p>
              )}
            </div>
            <p className="text-xs text-text-muted mt-1">
              {formatDateTime(entry.date)}
              {entry.changedBy ? ` · ${entry.changedBy}` : ''}
            </p>
            {entry.reason && <p className="text-sm text-text-secondary mt-2">{entry.reason}</p>}
          </div>
        )) : (
          <div className="text-center py-6">
            <History className="w-10 h-10 mx-auto text-text-muted/50 mb-3" />
            <p className="text-sm text-text-secondary">No rate changes recorded yet</p>
            <p className="text-xs text-text-muted mt-1">
              Updating an item's rate will add an entry here automatically.
            </p>
          </div>
        )}
      </div>
    </ModalShell>
  )
}

function RateLookupModal({
  priceBook,
  companyNames,
  companyList,
  currency,
  defaultTaxRate,
  defaultCompanyId,
  onClose,
  onViewHistory,
}: {
  priceBook: PriceBookItem[]
  companyNames: Map<string, string>
  companyList: Company[]
  currency: string
  defaultTaxRate: number
  defaultCompanyId: string
  onClose: () => void
  onViewHistory: (item: PriceBookItem) => void
}) {
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [companyFilter, setCompanyFilter] = useState(defaultCompanyId)
  const [quantityInput, setQuantityInput] = useState('1')
  const quantity = Math.max(0, Number(quantityInput) || 1)

  const results = useMemo(() => {
    const normalizedQuery = deferredQuery.trim().toLowerCase().replace(/\s+/g, ' ')
    return priceBook
      .filter((item) => companyFilter === 'all' || (item.companyId || DEFAULT_COMPANY_ID) === companyFilter)
      .filter((item) =>
        !normalizedQuery ||
        priceBookSearchText(item, companyNames.get(item.companyId || DEFAULT_COMPANY_ID) || '').includes(normalizedQuery),
      )
      .sort((a, b) => a.description.localeCompare(b.description, undefined, { sensitivity: 'base' }))
      .slice(0, 100)
  }, [priceBook, deferredQuery, companyFilter, companyNames])

  return (
    <ModalShell
      title="Rate Lookup"
      subtitle="Search catalogue rates across companies and estimate a line total"
      onClose={onClose}
      width="max-w-3xl"
    >
      <div className="p-4 border-b border-border-subtle flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search description, category or service ref..."
            className="w-full glass-hover pl-10 pr-4 py-2 rounded-xl text-sm focus-ring bg-transparent border border-border-subtle"
            autoFocus
          />
        </div>
        <select
          value={companyFilter}
          onChange={(event) => setCompanyFilter(event.target.value)}
          className="glass-hover px-3 py-2 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary w-full sm:w-52"
          aria-label="Lookup company"
        >
          <option value="all">All companies</option>
          {companyList.map((company) => (
            <option key={company.id} value={company.id}>{company.name}</option>
          ))}
        </select>
        <div className="flex items-center gap-2">
          <label className="text-sm text-text-muted" htmlFor="lookup-qty">Qty</label>
          <input
            id="lookup-qty"
            type="number"
            min="0"
            step="any"
            value={quantityInput}
            onChange={(event: ChangeEvent<HTMLInputElement>) => setQuantityInput(event.target.value)}
            className="w-20 glass-hover px-3 py-2 rounded-xl text-sm focus-ring bg-transparent border border-border-subtle"
          />
        </div>
      </div>
      <div className="p-4 overflow-y-auto space-y-2 min-h-[180px] max-h-[55vh]">
        <p className="text-xs text-text-muted">Showing up to 100 matches · {results.length} found</p>
        {results.length > 0 ? results.map((item) => {
          const taxRate = Number.isFinite(Number(item.taxRate)) ? Number(item.taxRate) : defaultTaxRate
          const lineTotal = quantity * (Number(item.rate) || 0) * (1 + taxRate / 100)
          const last = lastRateChange(item)
          return (
            <div key={item.id} className="glass-hover p-3 rounded-xl border border-border-subtle flex items-center justify-between gap-4">
              <div className="min-w-0 flex-1">
                <p className="font-medium text-text-primary truncate">{item.description}</p>
                <p className="text-xs text-text-muted mt-0.5 truncate">
                  {item.category} · {item.unit || 'PCS'} ·{' '}
                  {companyNames.get(item.companyId || DEFAULT_COMPANY_ID) || 'Unassigned'}
                  {item.serviceRef ? ` · ${item.serviceRef}` : ''}
                  {last ? ` · updated ${formatDateTime(last.date)}` : ''}
                </p>
              </div>
              <div className="text-right shrink-0">
                <p className="font-mono font-semibold text-primary">
                  {formatCurrency(Number(item.rate) || 0, currency)}
                </p>
                <p className="text-xs text-text-muted">VAT {taxRate}% · {formatCurrency(lineTotal, currency)}</p>
              </div>
              <motion.button
                whileHover={{ scale: 1.1 }}
                whileTap={{ scale: 0.9 }}
                onClick={() => onViewHistory(item)}
                className="glass-hover p-2 rounded-xl text-text-secondary hover:text-secondary focus-ring shrink-0"
                aria-label={`Rate history for ${item.description}`}
                title="View rate history"
              >
                <History className="w-4 h-4" />
              </motion.button>
            </div>
          )
        }) : (
          <div className="text-center py-8">
            <Search className="w-10 h-10 mx-auto text-text-muted/50 mb-3" />
            <p className="text-sm text-text-secondary">No matching rates found</p>
          </div>
        )}
      </div>
    </ModalShell>
  )
}

function ImportDialog({
  priceBook,
  companies,
  defaultCompanyId,
  defaultTaxRate,
  onClose,
  onAddCompany,
  onApply,
  onImported,
}: {
  priceBook: PriceBookItem[]
  companies: Company[]
  defaultCompanyId: string
  defaultTaxRate: number
  onClose: () => void
  onAddCompany: (company: Company) => void
  onApply: (items: PriceBookItem[]) => void
  onImported: (companyId: string, result: ImportResult) => void
}) {
  const [sources, setSources] = useState<ImportSource[]>([])
  const [parsedFiles, setParsedFiles] = useState<ParsedFileEntry[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [status, setStatus] = useState<ImportStatus>('idle')
  const [error, setError] = useState('')
  const [targetCompanyId, setTargetCompanyId] = useState(defaultCompanyId)
  const [segregateByCompany, setSegregateByCompany] = useState(true)
  const [companyNameOverrides, setCompanyNameOverrides] = useState<Record<string, string>>({})
  const [strategy, setStrategy] = useState<PriceBookMergeStrategy>('merge')
  const [progress, setProgress] = useState(0)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [showFlagged, setShowFlagged] = useState(false)
  const [aiLoading, setAiLoading] = useState(false)
  const [aiError, setAiError] = useState('')
  const [usedAI, setUsedAI] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const fallbackCompany = useMemo(
    () => companies.find((company) => company.id === targetCompanyId) ?? companies[0],
    [companies, targetCompanyId],
  )

  const totalRows = useMemo(
    () => parsedFiles.reduce((sum, entry) => sum + entry.rows.length, 0),
    [parsedFiles],
  )
  const totalInvalid = useMemo(
    () => parsedFiles.reduce((sum, entry) => sum + entry.invalid, 0),
    [parsedFiles],
  )
  const allFlagged = useMemo(
    () =>
      parsedFiles.flatMap((entry, fileIdx) =>
        entry.flagged.map((f) => ({ ...f, fileIdx, sourceName: entry.source.name })),
      ),
    [parsedFiles],
  )
  const allDraftsWithSource = useMemo(
    () =>
      parsedFiles.flatMap((entry) =>
        entry.drafts
          .filter((draft) => draft.include && draft.description.trim())
          .map((draft) => ({ draft, sourceName: entry.source.name })),
      ),
    [parsedFiles],
  )

  const companyGroups = useMemo(() => {
    const existingKeys = new Set(priceBook.map(priceBookMatchKey))
    if (!segregateByCompany) {
      const targetName = fallbackCompany?.name || 'Default Company'
      const drafts = allDraftsWithSource.map((entry) => ({
        ...entry.draft,
        companyId: targetCompanyId,
        companyName: targetName,
      }))
      const matchCount = drafts.filter((draft) => existingKeys.has(priceBookMatchKey(draft))).length
      return [
        {
          rawKey: '__single__',
          detectedName: targetName,
          targetName,
          existingCompany: fallbackCompany,
          fileNames: parsedFiles.map((file) => file.source.name),
          drafts,
          matchCount,
        },
      ]
    }

    const grouped = new Map<
      string,
      {
        rawKey: string
        detectedName: string
        fileNames: Set<string>
        drafts: EditablePriceBookDraft[]
      }
    >()

    for (const { draft, sourceName } of allDraftsWithSource) {
      const detectedName = (draft.companyName || '').trim() || fallbackCompany?.name || 'Imported Company'
      const rawKey = normalizeCompanyKey(detectedName)
      const current = grouped.get(rawKey)
      if (current) {
        current.fileNames.add(sourceName)
        current.drafts.push(draft)
      } else {
        grouped.set(rawKey, {
          rawKey,
          detectedName,
          fileNames: new Set([sourceName]),
          drafts: [draft],
        })
      }
    }

    return Array.from(grouped.values()).map((group) => {
      const targetName = (companyNameOverrides[group.rawKey] ?? group.detectedName).trim() || group.detectedName
      const existingCompany = companies.find(
        (company) => normalizeCompanyKey(company.name) === normalizeCompanyKey(targetName),
      )
      const previewCompanyId = existingCompany?.id || `preview-${resolveCompanySlug(targetName)}`
      const matchCount = existingCompany
        ? group.drafts.filter((draft) =>
            existingKeys.has(priceBookMatchKey({ ...draft, companyId: previewCompanyId })),
          ).length
        : 0

      return {
        rawKey: group.rawKey,
        detectedName: group.detectedName,
        targetName,
        existingCompany,
        fileNames: Array.from(group.fileNames),
        drafts: group.drafts,
        matchCount,
      }
    })
  }, [
    allDraftsWithSource,
    companies,
    companyNameOverrides,
    fallbackCompany,
    parsedFiles,
    priceBook,
    segregateByCompany,
    targetCompanyId,
  ])

  const duplicateCount = useMemo(
    () =>
      countDuplicateDrafts(
        companyGroups.flatMap((group) =>
          group.drafts.map((draft) => ({
            ...draft,
            companyId: group.existingCompany?.id || `new-${resolveCompanySlug(group.targetName)}`,
          })),
        ),
      ),
    [companyGroups],
  )

  const totalDraftCount = allDraftsWithSource.length
  const totalMergeableCount = useMemo(
    () => companyGroups.reduce((sum, group) => sum + group.matchCount, 0),
    [companyGroups],
  )

  const updatePreviewDraft = (previewId: string, patch: Partial<EditablePriceBookDraft>) => {
    setParsedFiles((prev) =>
      prev.map((fileEntry) => ({
        ...fileEntry,
        drafts: fileEntry.drafts.map((draft) =>
          draft.previewId === previewId ? { ...draft, ...patch } : draft,
        ),
      })),
    )
  }

  const recoverFlaggedRow = (fileIdx: number, row: FlaggedPriceBookRow) => {
    const sourceName = parsedFiles[fileIdx]?.source.name || 'recovered'
    const fallbackName = parsedFiles[fileIdx]?.detectedCompany || fallbackCompany?.name || ''
    const nextDraft: EditablePriceBookDraft = {
      previewId: generateId(),
      sourceName,
      include: true,
      description: row.description,
      category: row.category || 'Other',
      unit: row.unit || 'PCS',
      rate: row.rate || 0,
      hasFileRate: row.rate > 0,
      taxRate: row.taxRate || defaultTaxRate,
      serviceRef: row.serviceRef || '',
      companyId: targetCompanyId,
      companyName: row.companyName || fallbackName,
    }
    setParsedFiles((prev) =>
      prev.map((entry, idx) =>
        idx === fileIdx
          ? {
              ...entry,
              drafts: [...entry.drafts, nextDraft],
              flagged: entry.flagged.filter((f) => f.rowIndex !== row.rowIndex),
            }
          : entry,
      ),
    )
  }

  const loadSources = async (nextSources: ImportSource[]) => {
    if (nextSources.length === 0) return
    setSources(nextSources)
    setParsedFiles([])
    setWarnings([])
    setCompanyNameOverrides({})
    setError('')
    setAiError('')
    setUsedAI(false)
    setShowFlagged(false)
    setResult(null)
    setProgress(0)
    setStatus('reading')
    try {
      const collected: ParsedFileEntry[] = []
      const problems: string[] = []
      for (const file of nextSources) {
        try {
          const parsed = await readPriceBookSource(file)
          if (parsed.rows.length === 0) {
            problems.push(`${file.name}: no rows found`)
            continue
          }
          const mappedRows = parsed.rows.map(mapFlexiblePriceBookRow)
          const normalized = normalizeImportedRowsWithFlagged(mappedRows, {
            companyId: targetCompanyId,
            defaultCompanyName: parsed.detectedCompany,
            defaultTaxRate,
            allowMissingRate: true,
          })
          if (normalized.drafts.length === 0 && normalized.flagged.length === 0) {
            problems.push(`${file.name}: no equipment rows found`)
            continue
          }
          collected.push({
            source: file,
            rows: parsed.rows,
            detectedCompany: parsed.detectedCompany,
            drafts: normalized.drafts.map((d) => ({
              ...d,
              previewId: generateId(),
              sourceName: file.name,
              include: true,
            })),
            flagged: normalized.flagged,
            invalid: normalized.invalid,
          })
        } catch (caught) {
          problems.push(`${file.name}: ${caught instanceof Error ? caught.message : 'Could not read file'}`)
        }
      }
      if (collected.length === 0) {
        throw new Error(problems.join(' · ') || 'No data rows were found in the selected files')
      }
      setParsedFiles(collected)
      setWarnings(problems)
      setTargetCompanyId((current) =>
        companies.some((company) => company.id === current) ? current : defaultCompanyId,
      )
      setStatus('ready')
    } catch (caught) {
      console.warn('Price book import preview failed:', caught)
      setError(caught instanceof Error ? caught.message : 'Could not read the selected files')
      setStatus('error')
    }
  }

  const handleSmartAIParse = async () => {
    if (sources.length === 0) return
    setAiLoading(true)
    setAiError('')
    try {
      const collected: ParsedFileEntry[] = []
      const problems: string[] = []
      for (const file of sources) {
        try {
          const aiParsed = await parseEquipmentWithAI(file, 'pricebook')
          collected.push({
            source: file,
            rows: aiParsed.items as unknown as Record<string, unknown>[],
            detectedCompany: aiParsed.detectedCompanyName,
            drafts: aiParsed.items.map((item) => ({
              previewId: item.id || generateId(),
              sourceName: file.name,
              include: true,
              description: item.description,
              category: item.category || 'Other',
              unit: item.unit || 'PCS',
              rate: item.rate || 0,
              hasFileRate: item.hasFileRate,
              taxRate: item.taxRate ?? defaultTaxRate,
              serviceRef: [
                item.sizeInch ? `Size ${item.sizeInch}` : '',
                item.classRating ? `Class ${item.classRating}` : '',
                item.serialNo ? `S/N ${item.serialNo}` : '',
              ]
                .filter(Boolean)
                .join(' | '),
              companyId: targetCompanyId,
              companyName: item.companyName || aiParsed.detectedCompanyName,
            })),
            flagged: [],
            invalid: 0,
          })
        } catch (err) {
          problems.push(`${file.name}: ${err instanceof Error ? err.message : 'AI parse failed'}`)
        }
      }
      if (collected.length === 0) {
        throw new Error(problems.join(' · ') || 'AI parsing returned no equipment items')
      }
      setParsedFiles(collected)
      setWarnings(problems)
      setUsedAI(true)
      setStatus('ready')
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'AI smart parsing failed')
    } finally {
      setAiLoading(false)
    }
  }

  const pickElectronFile = async () => {
    const api = window.electronAPI
    if (!api?.showOpenDialog) return
    const selected = await api.showOpenDialog({
      filters: [
        { name: 'All Supported', extensions: ['json', 'xlsx', 'xls', 'csv', 'pdf'] },
        { name: 'JSON', extensions: ['json'] },
        { name: 'Excel', extensions: ['xlsx', 'xls'] },
        { name: 'CSV', extensions: ['csv'] },
        { name: 'PDF', extensions: ['pdf'] },
      ],
      properties: ['openFile', 'multiSelections'],
    })
    if (!selected?.canceled && selected?.filePaths?.length > 0) {
      await loadSources(
        selected.filePaths.map((path) => ({
          kind: 'path' as const,
          path: String(path),
          name: fileNameFromPath(String(path)),
        })),
      )
    }
  }

  const handleFileInput = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || [])
    if (files.length > 0) {
      void loadSources(files.map((file) => ({ kind: 'file' as const, file, name: file.name })))
    }
    event.target.value = ''
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    const files = Array.from(event.dataTransfer.files || [])
    if (files.length > 0) {
      void loadSources(files.map((file) => ({ kind: 'file' as const, file, name: file.name })))
    }
  }

  const handleImport = async () => {
    if (totalDraftCount === 0) return
    setStatus('importing')
    setProgress(25)
    setError('')
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      setProgress(55)

      const knownCompanies = new Map<string, Company>()
      for (const company of companies) {
        knownCompanies.set(normalizeCompanyKey(company.name), company)
      }
      const usedCompanyIds = new Set(companies.map((company) => company.id))
      const resolvedDrafts: PriceBookImportDraft[] = []
      const importedCompanyIds: string[] = []

      for (const group of companyGroups) {
        let resolvedCompanyId = targetCompanyId

        if (segregateByCompany) {
          const normalizedTarget = normalizeCompanyKey(group.targetName)
          let company = knownCompanies.get(normalizedTarget)
          if (!company) {
            const baseId = `company-${resolveCompanySlug(group.targetName)}`
            let candidateId = baseId
            while (usedCompanyIds.has(candidateId)) {
              candidateId = `${baseId}-${generateId().slice(-4)}`
            }
            usedCompanyIds.add(candidateId)
            company = {
              id: candidateId,
              name: group.targetName,
              currency: DEFAULT_CURRENCY,
              taxRate: defaultTaxRate,
            }
            knownCompanies.set(normalizedTarget, company)
            onAddCompany(company)
          }
          resolvedCompanyId = company.id
        }

        if (!importedCompanyIds.includes(resolvedCompanyId)) {
          importedCompanyIds.push(resolvedCompanyId)
        }

        for (const draft of group.drafts) {
          resolvedDrafts.push({
            description: draft.description,
            category: draft.category,
            unit: draft.unit,
            rate: Number(draft.rate) || 0,
            taxRate: draft.taxRate,
            serviceRef: draft.serviceRef,
            companyId: resolvedCompanyId,
            companyName: group.targetName,
          })
        }
      }

      setProgress(80)
      const merged = mergePriceBookItems(
        priceBook,
        resolvedDrafts,
        strategy,
        `Import: ${sources.map((item) => item.name).join(', ') || 'price book'}`,
      )
      onApply(merged.priceBook)
      setProgress(100)
      const summary: ImportResult = {
        added: merged.added,
        updated: merged.updated,
        skipped: merged.skipped + totalInvalid,
        invalid: totalInvalid,
        companiesCount: importedCompanyIds.length,
      }
      setResult(summary)
      setStatus('complete')
      onImported(importedCompanyIds[0] || targetCompanyId, summary)
    } catch (caught) {
      console.error('Price book import failed:', caught)
      setError(caught instanceof Error ? caught.message : 'Could not import the selected file')
      setStatus('error')
    }
  }

  const reset = () => {
    setSources([])
    setParsedFiles([])
    setWarnings([])
    setCompanyNameOverrides({})
    setStatus('idle')
    setError('')
    setAiError('')
    setUsedAI(false)
    setShowFlagged(false)
    setProgress(0)
    setResult(null)
  }

  const strategies: Array<{ value: PriceBookMergeStrategy; label: string; hint: string }> = [
    { value: 'merge', label: 'Merge & update rates', hint: 'Update matching items and log rate changes' },
    { value: 'skip', label: 'Skip duplicates', hint: 'Only insert items that do not already exist' },
    { value: 'add', label: 'Add all as new', hint: 'Always create new items, even for duplicates' },
  ]

  return (
    <ModalShell
      title="Import Price Book"
      subtitle="Multi-file Excel, CSV, PDF or JSON · Preview & edit rates segregated by company"
      onClose={onClose}
      width="max-w-5xl"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,.csv,.txt,.xlsx,.xls,.pdf"
        multiple
        onChange={handleFileInput}
        className="hidden"
      />

      <div className="p-6 overflow-y-auto flex-1">
        {status === 'idle' && (
          <div
            className="glass-hover border-2 border-dashed border-border-subtle rounded-xl p-10 text-center cursor-pointer hover:border-primary/50 transition-colors"
            onClick={() => {
              if (window.electronAPI?.showOpenDialog) void pickElectronFile()
              else fileInputRef.current?.click()
            }}
            onDragOver={(event) => event.preventDefault()}
            onDrop={handleDrop}
          >
            <FileInput className="w-12 h-12 mx-auto text-text-muted mb-4" />
            <p className="text-text-secondary mb-2">Select multiple Excel, CSV, PDF or JSON files or drop them here</p>
            <p className="text-xs text-text-muted">
              Company names detected from filenames, headers & sheet names · interactive equipment & rate preview before import
            </p>
          </div>
        )}

        {status === 'reading' && (
          <div className="text-center py-12">
            <Loader2 className="w-10 h-10 mx-auto text-primary animate-spin mb-4" />
            <p className="font-medium text-text-primary">Reading files...</p>
            <p className="text-sm text-text-muted mt-1">
              {sources.map((item) => item.name).join(', ')}
            </p>
          </div>
        )}

        {status === 'ready' && sources.length > 0 && (
          <div className="space-y-4">
            <div className="flex items-center justify-between p-4 glass-hover rounded-xl gap-3 flex-wrap">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="font-medium text-text-primary truncate">
                    {sources.length} {sources.length === 1 ? 'file' : 'files'}: {sources.map((item) => item.name).join(', ')}
                  </p>
                  {usedAI && (
                    <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-primary/15 text-primary border border-primary/30 inline-flex items-center gap-1">
                      <Sparkles className="w-3 h-3" />
                      AI Extracted
                    </span>
                  )}
                </div>
                <p className="text-xs text-text-muted mt-0.5">
                  {totalRows} rows · {totalDraftCount} selected · {duplicateCount} duplicates · {companyGroups.length}{' '}
                  {companyGroups.length === 1 ? 'company' : 'companies'}
                </p>
                {warnings.length > 0 && (
                  <p className="text-xs text-warning mt-1">{warnings.join(' · ')}</p>
                )}
                {aiError && (
                  <p className="text-xs text-error mt-1">{aiError}</p>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleSmartAIParse()}
                  disabled={aiLoading}
                  className="glass-hover px-3 py-1.5 rounded-lg text-xs font-semibold text-primary border border-primary/35 bg-primary/10 hover:bg-primary/20 flex items-center gap-1.5 disabled:opacity-50"
                >
                  {aiLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  {aiLoading ? 'Parsing...' : 'Smart Parse with AI'}
                </button>
                <button
                  type="button"
                  onClick={reset}
                  className="glass-hover px-3 py-1.5 rounded-lg text-sm text-text-secondary hover:text-error"
                >
                  <X className="w-4 h-4 mr-1 inline" />
                  Remove
                </button>
              </div>
            </div>

            {/* Company Grouping */}
            <div className="p-3.5 rounded-xl border border-border-subtle bg-bg-secondary/40 space-y-3">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <label className="flex items-center gap-2 text-sm font-medium text-text-primary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={segregateByCompany}
                    onChange={(event) => setSegregateByCompany(event.target.checked)}
                    className="w-4 h-4 rounded border-border-default text-primary focus:ring-primary"
                  />
                  Segregate & group equipment rates by company name
                </label>
                <span className="text-xs text-text-muted">
                  {totalMergeableCount} of {totalDraftCount} match existing items
                </span>
              </div>

              {segregateByCompany ? (
                <div className="space-y-2 max-h-36 overflow-y-auto pr-1">
                  {companyGroups.map((group) => (
                    <div
                      key={group.rawKey}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2 rounded-xl glass border border-border-subtle"
                    >
                      <div className="flex items-center gap-2 flex-1 min-w-0">
                        <Building2 className="w-4 h-4 text-primary shrink-0" />
                        <input
                          type="text"
                          value={companyNameOverrides[group.rawKey] ?? group.detectedName}
                          onChange={(event) =>
                            setCompanyNameOverrides((prev) => ({
                              ...prev,
                              [group.rawKey]: event.target.value,
                            }))
                          }
                          aria-label={`Company name for ${group.detectedName}`}
                          className="w-full px-2.5 py-1 rounded-lg text-sm font-medium bg-bg-secondary border border-border-subtle focus-ring"
                        />
                      </div>
                      <div className="flex items-center gap-2 text-xs shrink-0">
                        <span
                          className={`px-2 py-0.5 rounded-md font-medium ${
                            group.existingCompany
                              ? 'bg-secondary/15 text-secondary'
                              : 'bg-success/15 text-success'
                          }`}
                        >
                          {group.existingCompany ? 'Existing company' : 'New company'}
                        </span>
                        <span className="text-text-secondary font-medium">
                          {group.drafts.length} {group.drafts.length === 1 ? 'item' : 'items'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-text-secondary mb-1.5" htmlFor="import-company">
                    Import all items into single company
                  </label>
                  <select
                    id="import-company"
                    value={targetCompanyId}
                    onChange={(event) => setTargetCompanyId(event.target.value)}
                    className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle"
                  >
                    {companies.map((company) => (
                      <option key={company.id} value={company.id}>{company.name}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {/* Interactive Equipment & Rate Preview Table */}
            <div className="rounded-xl border border-border-subtle overflow-hidden bg-bg-secondary/20">
              <div className="px-3.5 py-2 border-b border-border-subtle flex items-center justify-between text-xs font-medium text-text-secondary bg-bg-secondary/60">
                <span>Equipment & Rate Preview (edit inline before saving)</span>
                <span className="text-text-muted">{totalDraftCount} selected for import</span>
              </div>
              <div className="max-h-60 overflow-auto">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-bg-secondary/95 border-b border-border-subtle text-text-muted">
                    <tr>
                      <th className="w-9 px-2 py-2 text-center">Add</th>
                      <th className="min-w-[200px] px-2 py-2 text-left">Description</th>
                      <th className="w-28 px-2 py-2 text-left">Company</th>
                      <th className="w-24 px-2 py-2 text-left">Category</th>
                      <th className="w-16 px-2 py-2 text-center">Unit</th>
                      <th className="w-28 px-2 py-2 text-right">Rate (SAR)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle">
                    {parsedFiles.flatMap((fileEntry) =>
                      fileEntry.drafts.map((draft) => (
                        <tr key={draft.previewId} className={draft.include ? 'hover:bg-bg-secondary/40' : 'opacity-45'}>
                          <td className="px-2 py-1.5 text-center">
                            <input
                              type="checkbox"
                              checked={draft.include}
                              onChange={(e) => updatePreviewDraft(draft.previewId, { include: e.target.checked })}
                              className="w-3.5 h-3.5 accent-primary rounded"
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <input
                              type="text"
                              value={draft.description}
                              onChange={(e) => updatePreviewDraft(draft.previewId, { description: e.target.value })}
                              className="w-full px-2 py-1 rounded bg-transparent border border-border-subtle focus-ring"
                            />
                          </td>
                          <td className="px-2 py-1.5 text-text-muted truncate max-w-[120px]">
                            {segregateByCompany
                              ? (companyNameOverrides[normalizeCompanyKey(draft.companyName || fallbackCompany?.name || 'Imported Company')] ??
                                  draft.companyName) || fallbackCompany?.name
                              : fallbackCompany?.name}
                          </td>
                          <td className="px-2 py-1.5">
                            <input
                              type="text"
                              value={draft.category}
                              onChange={(e) => updatePreviewDraft(draft.previewId, { category: e.target.value })}
                              className="w-full px-1.5 py-1 rounded bg-transparent border border-border-subtle focus-ring"
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <input
                              type="text"
                              value={draft.unit}
                              onChange={(e) => updatePreviewDraft(draft.previewId, { unit: e.target.value })}
                              className="w-full px-1.5 py-1 rounded text-center bg-transparent border border-border-subtle focus-ring"
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={draft.rate}
                              onChange={(e) => updatePreviewDraft(draft.previewId, { rate: Number(e.target.value) || 0 })}
                              className={`w-full px-2 py-1 rounded text-right font-mono bg-transparent border focus-ring ${
                                draft.rate <= 0 ? 'border-warning/60 text-warning' : 'border-border-subtle'
                              }`}
                            />
                          </td>
                        </tr>
                      )),
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {allFlagged.length > 0 && (
              <div className="rounded-xl border border-warning/30 bg-warning/5 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowFlagged((prev) => !prev)}
                  className="w-full px-3.5 py-2 flex items-center justify-between text-xs font-medium text-warning"
                >
                  <span className="flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    {allFlagged.length} Flagged Row{allFlagged.length === 1 ? '' : 's'} (click to recover)
                  </span>
                  {showFlagged ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
                {showFlagged && (
                  <div className="px-3.5 pb-3 max-h-32 overflow-y-auto space-y-1.5">
                    {allFlagged.map((row) => (
                      <div
                        key={`${row.fileIdx}-${row.rowIndex}`}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-bg-secondary/60 border border-border-subtle text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-text-primary">{row.description}</p>
                          <p className="text-[11px] text-text-muted">{row.sourceName} · {row.reason}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => recoverFlaggedRow(row.fileIdx, row)}
                          className="px-2 py-1 rounded bg-primary/15 text-primary hover:bg-primary/25 font-medium shrink-0"
                        >
                          + Recover
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {strategies.map((option) => (
                <label
                  key={option.value}
                  className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-colors ${
                    strategy === option.value
                      ? 'border-primary/60 bg-primary/10'
                      : 'border-border-subtle hover:bg-bg-secondary/50'
                  }`}
                >
                  <input
                    type="radio"
                    name="import-strategy"
                    value={option.value}
                    checked={strategy === option.value}
                    onChange={() => setStrategy(option.value)}
                    className="mt-0.5 accent-primary"
                  />
                  <span>
                    <span className="block text-xs font-medium text-text-primary">{option.label}</span>
                    <span className="block text-[11px] text-text-muted mt-0.5">{option.hint}</span>
                  </span>
                </label>
              ))}
            </div>

            <motion.button
              whileHover={{ scale: 1.01 }}
              whileTap={{ scale: 0.99 }}
              onClick={() => void handleImport()}
              disabled={totalDraftCount === 0}
              className="w-full glass-hover px-4 py-3 rounded-xl font-medium flex items-center justify-center gap-2 bg-primary text-white hover:bg-primary-hover disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <GitMerge className="w-4 h-4" />
              Import {totalDraftCount} {totalDraftCount === 1 ? 'item' : 'items'}
              {segregateByCompany && companyGroups.length > 1 ? ` across ${companyGroups.length} companies` : ''}
            </motion.button>
          </div>
        )}

        {status === 'importing' && (
          <div className="space-y-4 py-8">
            <Loader2 className="w-10 h-10 mx-auto text-primary animate-spin" />
            <p className="text-center font-medium text-text-primary">Processing price book...</p>
            <div className="w-full bg-bg-tertiary rounded-full h-2 overflow-hidden">
              <motion.div
                initial={{ width: 0 }}
                animate={{ width: `${progress}%` }}
                className="h-full bg-primary rounded-full"
                transition={{ duration: 0.3 }}
              />
            </div>
            <p className="text-center text-sm text-text-muted">{progress}% complete</p>
          </div>
        )}

        {status === 'complete' && result && (
          <div className="space-y-4 text-center py-6">
            <CheckCircle className="w-16 h-16 mx-auto text-success" />
            <p className="font-medium text-text-primary">
              Import Complete
              {result.companiesCount && result.companiesCount > 1
                ? ` (${result.companiesCount} companies)`
                : ''}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <span className="px-3 py-1 rounded-full bg-success/15 text-success text-sm">{result.added} added</span>
              <span className="px-3 py-1 rounded-full bg-secondary/15 text-secondary text-sm">{result.updated} updated</span>
              <span className="px-3 py-1 rounded-full bg-bg-tertiary text-text-secondary text-sm">{result.skipped} skipped</span>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-full glass-hover px-4 py-3 rounded-xl font-medium bg-primary text-white hover:bg-primary-hover"
            >
              Done
            </button>
          </div>
        )}

        {status === 'error' && (
          <div className="space-y-4 text-center py-6">
            <AlertCircle className="w-16 h-16 mx-auto text-error" />
            <p className="font-medium text-text-primary">Import Failed</p>
            <p className="text-sm text-text-muted">{error}</p>
            {aiError && <p className="text-xs text-error">{aiError}</p>}
            <div className="flex flex-col sm:flex-row gap-3">
              {sources.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleSmartAIParse()}
                  disabled={aiLoading}
                  className="flex-1 glass-hover px-4 py-3 rounded-xl font-medium flex items-center justify-center gap-2 text-primary border border-primary/35 bg-primary/10 hover:bg-primary/20 disabled:opacity-50"
                >
                  {aiLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                  {aiLoading ? 'Parsing with AI...' : 'Smart Parse with AI'}
                </button>
              )}
              <button
                type="button"
                onClick={reset}
                className="flex-1 glass-hover px-4 py-3 rounded-xl font-medium flex items-center justify-center gap-2 text-error hover:bg-error/10 hover:border-error/30"
              >
                <RotateCcw className="w-4 h-4" />
                Try Again
              </button>
            </div>
          </div>
        )}
      </div>
    </ModalShell>
  )
}

function CompanyModal({
  companies,
  companyCounts,
  activeCompanyId,
  initialEditCompanyId,
  currency,
  taxRate,
  onAdd,
  onUpdate,
  onSelect,
  onClose,
}: {
  companies: Company[]
  companyCounts: Map<string, number>
  activeCompanyId: string
  initialEditCompanyId?: string | null
  currency: string
  taxRate: number
  onAdd: (company: Company) => void
  onUpdate: (id: string, patch: Partial<Company>) => void
  onSelect: (id: string) => void
  onClose: () => void
}) {
  const initialTarget = initialEditCompanyId
    ? companies.find((c) => c.id === initialEditCompanyId) ?? null
    : null

  const [editingId, setEditingId] = useState<string | null>(initialTarget?.id ?? null)
  const [name, setName] = useState(initialTarget?.name ?? '')
  const [vatNumber, setVatNumber] = useState(initialTarget?.vatNumber ?? '')
  const [companyCurrency, setCompanyCurrency] = useState(initialTarget?.currency ?? currency)
  const [companyTax, setCompanyTax] = useState(
    initialTarget ? String(initialTarget.taxRate) : String(taxRate),
  )
  const [error, setError] = useState('')

  const startEdit = (company: Company) => {
    setEditingId(company.id)
    setName(company.name)
    setVatNumber(company.vatNumber || '')
    setCompanyCurrency(company.currency || currency)
    setCompanyTax(String(company.taxRate ?? taxRate))
    setError('')
  }

  const resetFormToAdd = () => {
    setEditingId(null)
    setName('')
    setVatNumber('')
    setCompanyCurrency(currency)
    setCompanyTax(String(taxRate))
    setError('')
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError('Company name is required')
      return
    }
    const duplicate = companies.some(
      (company) =>
        company.id !== editingId &&
        normalizeCompanyKey(company.name) === normalizeCompanyKey(trimmedName),
    )
    if (duplicate) {
      setError('A company with this name already exists')
      return
    }

    const parsedTax = Number(companyTax)
    const normalizedTax = Number.isFinite(parsedTax)
      ? Math.min(100, Math.max(0, parsedTax))
      : DEFAULT_TAX_RATE
    const normalizedCurrency = companyCurrency.trim().toUpperCase() || DEFAULT_CURRENCY

    if (editingId) {
      onUpdate(editingId, {
        name: trimmedName,
        vatNumber: vatNumber.trim() || undefined,
        currency: normalizedCurrency,
        taxRate: normalizedTax,
      })
      resetFormToAdd()
      return
    }

    onAdd({
      id: generateId(),
      name: trimmedName,
      vatNumber: vatNumber.trim() || undefined,
      currency: normalizedCurrency,
      taxRate: normalizedTax,
    })
    onClose()
  }

  return (
    <ModalShell
      title="Companies"
      subtitle="Add or edit companies — linked Price Book items stay intact when renamed"
      onClose={onClose}
      width="max-w-lg"
    >
      <div className="p-5 border-b border-border-subtle space-y-2 max-h-[35vh] overflow-y-auto">
        {companies.map((company) => {
          const isEditingThis = editingId === company.id
          return (
            <div
              key={company.id}
              className={`glass-hover p-3 rounded-xl flex items-center justify-between gap-3 border ${
                isEditingThis ? 'border-primary bg-primary/10' : 'border-transparent'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelect(company.id)}
                className="min-w-0 flex-1 text-left"
              >
                <p className="font-medium text-text-primary truncate">
                  {company.name}
                  {company.id === activeCompanyId && (
                    <span className="ml-2 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-primary/15 text-primary">
                      Active
                    </span>
                  )}
                </p>
                <p className="text-xs text-text-muted mt-0.5 tabular-nums">
                  {companyCounts.get(company.id) || 0} items · {company.currency} · VAT {company.taxRate}%
                  {company.vatNumber ? ` · ${company.vatNumber}` : ''}
                </p>
              </button>
              <button
                type="button"
                onClick={() => startEdit(company)}
                className="glass-hover p-2 rounded-lg text-text-secondary hover:text-primary border border-border-subtle shrink-0"
                aria-label={`Edit ${company.name}`}
                title={`Edit ${company.name}`}
              >
                <Edit className="w-4 h-4" />
              </button>
            </div>
          )
        })}
      </div>
      <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">
        <div className="flex items-center justify-between">
          <h4 className="font-medium text-text-primary">
            {editingId ? 'Edit company details' : 'Add a company'}
          </h4>
          {editingId && (
            <button
              type="button"
              onClick={resetFormToAdd}
              className="text-xs text-primary hover:underline"
            >
              + Switch to Add New
            </button>
          )}
        </div>
        <div>
          <label className="block text-sm font-medium text-text-secondary mb-2" htmlFor="company-name">
            Company name *
          </label>
          <input
            id="company-name"
            value={name}
            onChange={(event) => { setName(event.target.value); setError('') }}
            className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle"
            placeholder="e.g. UIC Trading Division"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-text-secondary mb-2" htmlFor="company-vat">
            CR / VAT number
          </label>
          <input
            id="company-vat"
            value={vatNumber}
            onChange={(event) => setVatNumber(event.target.value)}
            className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle"
            placeholder="Optional"
          />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2" htmlFor="company-currency">
              Currency
            </label>
            <input
              id="company-currency"
              value={companyCurrency}
              onChange={(event) => setCompanyCurrency(event.target.value)}
              className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2" htmlFor="company-tax">
              Default VAT %
            </label>
            <input
              id="company-tax"
              type="number"
              min="0"
              max="100"
              step="0.5"
              value={companyTax}
              onChange={(event) => setCompanyTax(event.target.value)}
              className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring bg-bg-secondary border border-border-subtle"
            />
          </div>
        </div>
        {error && <p className="text-sm text-error">{error}</p>}
        <div className="flex justify-end gap-3 pt-2 border-t border-border-subtle">
          <button
            type="button"
            onClick={editingId ? resetFormToAdd : onClose}
            className="glass-hover px-4 py-2 rounded-xl font-medium"
          >
            {editingId ? 'Cancel Edit' : 'Cancel'}
          </button>
          <button
            type="submit"
            className="glass-hover px-4 py-2 rounded-xl font-medium bg-primary text-white hover:bg-primary-hover"
          >
            {editingId ? 'Save Changes' : 'Add Company'}
          </button>
        </div>
      </form>
    </ModalShell>
  )
}
