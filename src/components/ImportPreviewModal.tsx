"use client"

import { useEffect, useMemo, useState } from 'react'
import { motion, AnimatePresence } from 'motion/react'
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  User,
  Wand2,
  X,
} from 'lucide-react'
import type { Company, PriceBookItem } from '@/types'
import type {
  FlaggedImportRow,
  ImportSource,
  ParsedEquipmentPayload,
  ParsedImportRow,
} from '@/utils/quotationImport'
import { parseEquipmentWithAI } from '@/utils/quotationImport'
import { matchPriceBookItem, normalizeCompanyKey } from '@/utils/pricebook'
import { formatNumber, generateId } from '@/utils/formatters'

export interface ImportPreviewCommitPayload {
  mode: 'quotation' | 'lineItems'
  companyName: string
  attnTo: string
  quoteMeta: ParsedEquipmentPayload['quoteMeta']
  items: ParsedImportRow[]
}

interface ImportPreviewModalProps {
  isOpen: boolean
  sources: ImportSource[]
  initialPayload: ParsedEquipmentPayload
  initialMode?: 'quotation' | 'lineItems'
  companies: Company[]
  priceBook: PriceBookItem[]
  activeCompanyId: string
  onClose: () => void
  onCommit: (payload: ImportPreviewCommitPayload) => void
}

function applyPriceBookMatches(
  rows: ParsedImportRow[],
  priceBook: PriceBookItem[],
  companyId: string | undefined,
  overwriteExisting: boolean,
): { rows: ParsedImportRow[]; matchedCount: number } {
  let matchedCount = 0
  const next = rows.map((row) => {
    const shouldCheck = overwriteExisting || !row.hasFileRate || row.rate <= 0
    if (!shouldCheck) return row
    const match = matchPriceBookItem(
      {
        description: row.description,
        sizeInch: row.sizeInch,
        classRating: row.classRating,
        unit: row.unit,
      },
      priceBook,
      companyId,
    )
    if (!match) return row
    matchedCount += 1
    const rate = Number(match.item.rate) || 0
    return {
      ...row,
      rate,
      amount: Math.round((row.quantity * rate + Number.EPSILON) * 100) / 100,
      unit: row.unit || match.item.unit || 'PCS',
      rateSource: 'pricebook' as const,
      matchedPriceBookId: match.item.id,
    }
  })
  return { rows: next, matchedCount }
}

export function ImportPreviewModal({
  isOpen,
  sources,
  initialPayload,
  initialMode = 'quotation',
  companies,
  priceBook,
  activeCompanyId,
  onClose,
  onCommit,
}: ImportPreviewModalProps) {
  const [mode, setMode] = useState<'quotation' | 'lineItems'>(initialMode)
  const [companyName, setCompanyName] = useState(initialPayload.detectedCompanyName || '')
  const [attnTo, setAttnTo] = useState(initialPayload.quoteMeta?.attnTo || '')
  const [quoteMeta, setQuoteMeta] = useState(initialPayload.quoteMeta || {})
  const [rows, setRows] = useState<ParsedImportRow[]>([])
  const [flagged, setFlagged] = useState<FlaggedImportRow[]>(initialPayload.flagged || [])
  const [warnings, setWarnings] = useState<string[]>(initialPayload.warnings || [])
  const [showFlagged, setShowFlagged] = useState(false)
  const [aiLoading, setAiLoading] = useState(false)
  const [aiError, setAiError] = useState('')
  const [usedAI, setUsedAI] = useState(Boolean(initialPayload.usedAI))

  // Match company name to an existing Price Book company ID (or fallback to activeCompanyId)
  const resolvedCompanyId = useMemo(() => {
    const key = normalizeCompanyKey(companyName)
    if (key) {
      const exact = companies.find((c) => normalizeCompanyKey(c.name) === key)
      if (exact) return exact.id
      const partial = companies.find(
        (c) => normalizeCompanyKey(c.name).includes(key) || key.includes(normalizeCompanyKey(c.name)),
      )
      if (partial) return partial.id
    }
    return activeCompanyId
  }, [companyName, companies, activeCompanyId])

  useEffect(() => {
    setMode(initialMode)
    setCompanyName(initialPayload.detectedCompanyName || '')
    setAttnTo(initialPayload.quoteMeta?.attnTo || '')
    setQuoteMeta(initialPayload.quoteMeta || {})
    setFlagged(initialPayload.flagged || [])
    setWarnings(initialPayload.warnings || [])
    setUsedAI(Boolean(initialPayload.usedAI))
    setAiError('')
    setShowFlagged(false)

    // Auto-fill missing prices from the matched company's Price Book on initial preview load
    const key = normalizeCompanyKey(initialPayload.detectedCompanyName || '')
    const matchedCo = key
      ? companies.find((c) => normalizeCompanyKey(c.name) === key) ||
        companies.find(
          (c) => normalizeCompanyKey(c.name).includes(key) || key.includes(normalizeCompanyKey(c.name)),
        )
      : undefined
    const targetCompanyId = matchedCo?.id || activeCompanyId
    const { rows: autoMatched } = applyPriceBookMatches(
      initialPayload.items || [],
      priceBook,
      targetCompanyId,
      false,
    )
    setRows(autoMatched)
  }, [initialPayload, initialMode, companies, priceBook, activeCompanyId])

  if (!isOpen) return null

  const includedRows = rows.filter((r) => r.include && r.description.trim())
  const fileRateCount = includedRows.filter((r) => r.rateSource === 'file' && r.rate > 0).length
  const pricebookCount = includedRows.filter((r) => r.rateSource === 'pricebook').length
  const missingRateCount = includedRows.filter((r) => r.rate <= 0).length
  const canCommit = companyName.trim().length > 0 && includedRows.length > 0 && !aiLoading

  const updateRow = (id: string, patch: Partial<ParsedImportRow>) => {
    setRows((prev) =>
      prev.map((row) => {
        if (row.id !== id) return row
        const next = { ...row, ...patch }
        const qty = Number(next.quantity) || 0
        const rate = Number(next.rate) || 0
        return {
          ...next,
          amount: Math.round((qty * rate + Number.EPSILON) * 100) / 100,
        }
      }),
    )
  }

  const removeRow = (id: string) => {
    setRows((prev) => prev.filter((row) => row.id !== id))
  }

  const recoverFlagged = (item: FlaggedImportRow) => {
    const recovered: ParsedImportRow = {
      id: generateId(),
      include: true,
      sNo: rows.length + 1,
      description: item.description || item.rawText,
      sizeInch: item.sizeInch || '',
      classRating: item.classRating || '',
      quantity: item.quantity || 1,
      unit: item.unit || 'PCS',
      rate: item.rate || 0,
      amount: (item.quantity || 1) * (item.rate || 0),
      hasFileRate: item.rate > 0,
      rateSource: item.rate > 0 ? 'file' : 'manual',
      remarks: item.remarks || '',
      category: 'Other',
      companyName: companyName || item.companyName,
      taxRate: 15,
    }
    const { rows: matched } = applyPriceBookMatches([recovered], priceBook, resolvedCompanyId, false)
    setRows((prev) => [...prev, ...matched])
    setFlagged((prev) => prev.filter((f) => f.id !== item.id))
  }

  const handlePricebookSync = (overwrite: boolean) => {
    const { rows: updated } = applyPriceBookMatches(rows, priceBook, resolvedCompanyId, overwrite)
    setRows(updated)
  }

  const handleSmartAIParse = async () => {
    if (sources.length === 0) return
    setAiLoading(true)
    setAiError('')
    try {
      const mergedItems: ParsedImportRow[] = []
      let detectedName = companyName
      let meta = { ...quoteMeta }
      const nextWarnings: string[] = []

      for (const source of sources) {
        const result = await parseEquipmentWithAI(source, 'quotation')
        if (!detectedName && result.detectedCompanyName) {
          detectedName = result.detectedCompanyName
        }
        meta = { ...meta, ...result.quoteMeta }
        if (result.warnings?.length) nextWarnings.push(...result.warnings)
        mergedItems.push(...result.items)
      }

      if (detectedName && !companyName.trim()) {
        setCompanyName(detectedName)
      }
      setAttnTo((prev) => prev || meta.attnTo || '')
      setQuoteMeta(meta)
      setWarnings(nextWarnings)
      setUsedAI(true)

      const key = normalizeCompanyKey(detectedName || companyName)
      const matchedCo = key ? companies.find((c) => normalizeCompanyKey(c.name) === key) : undefined
      const { rows: autoMatched } = applyPriceBookMatches(
        mergedItems,
        priceBook,
        matchedCo?.id || resolvedCompanyId,
        false,
      )
      setRows(autoMatched)
      setFlagged([])
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'AI smart parsing failed')
    } finally {
      setAiLoading(false)
    }
  }

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="fixed inset-0 z-[110] bg-black/55 backdrop-blur-md flex items-center justify-center p-4"
        onClick={onClose}
        role="dialog"
        aria-modal="true"
        aria-label="Preview Imported Equipment"
      >
        <motion.div
          initial={{ opacity: 0, scale: 0.96, y: 18 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.96, y: 18 }}
          transition={{ type: 'spring', stiffness: 380, damping: 28 }}
          className="glass-elevated w-full max-w-6xl rounded-2xl shadow-elevated border border-border-default overflow-hidden max-h-[92vh] flex flex-col"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between gap-4 flex-wrap">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h3 className="text-lg font-semibold text-text-primary">
                  Import Preview & Verification
                </h3>
                {usedAI && (
                  <span className="px-2 py-0.5 rounded-md text-xs font-medium bg-primary/15 text-primary border border-primary/30 inline-flex items-center gap-1">
                    <Sparkles className="w-3 h-3" />
                    AI Extracted
                  </span>
                )}
              </div>
              <p className="text-xs text-text-muted mt-0.5 truncate">
                {sources.map((s) => s.name).join(', ')} · {rows.length} parsed · {pricebookCount} pricebook · {missingRateCount} missing price
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleSmartAIParse}
                disabled={aiLoading}
                className="glass-hover px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 text-primary border border-primary/35 bg-primary/10 hover:bg-primary/20 disabled:opacity-50"
              >
                {aiLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                {aiLoading ? 'Parsing with AI...' : 'Smart Parse with AI'}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="glass-hover p-2 rounded-xl text-text-secondary hover:text-text-primary"
                aria-label="Close preview"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Company & Mode Controls */}
          <div className="px-6 py-4 border-b border-border-subtle bg-bg-secondary/35 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-5">
              <label
                htmlFor="preview-company-name"
                className="flex items-center gap-1.5 text-xs font-semibold text-text-secondary mb-1.5"
              >
                <Building2 className="w-3.5 h-3.5 text-primary" />
                Company Name <span className="text-error">*</span>
              </label>
              <input
                id="preview-company-name"
                type="text"
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                placeholder="Required — auto-detected from filename"
                className={`w-full px-3 py-2 rounded-xl text-sm bg-bg-secondary border focus-ring ${
                  companyName.trim() ? 'border-border-subtle' : 'border-error/60'
                }`}
              />
            </div>

            <div className="md:col-span-4">
              <label
                htmlFor="preview-attn-to"
                className="flex items-center gap-1.5 text-xs font-semibold text-text-secondary mb-1.5"
              >
                <User className="w-3.5 h-3.5 text-text-muted" />
                Attn to: <span className="text-text-muted font-normal">(optional)</span>
              </label>
              <input
                id="preview-attn-to"
                type="text"
                value={attnTo}
                onChange={(e) => setAttnTo(e.target.value)}
                placeholder="Optional contact person"
                className="w-full px-3 py-2 rounded-xl text-sm bg-bg-secondary border border-border-subtle focus-ring"
              />
            </div>

            <div className="md:col-span-3 flex gap-1.5">
              {(['quotation', 'lineItems'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={`flex-1 px-2.5 py-2 rounded-xl text-xs font-medium border transition-colors ${
                    mode === m
                      ? 'border-primary/50 bg-primary/15 text-primary'
                      : 'border-border-subtle text-text-muted hover:text-text-primary'
                  }`}
                >
                  {m === 'quotation' ? 'Replace Quote' : 'Append Items'}
                </button>
              ))}
            </div>
          </div>

          {/* Alerts / Pricebook Toolbar */}
          <div className="px-6 py-2.5 border-b border-border-subtle flex items-center justify-between gap-3 flex-wrap text-xs">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2 py-0.5 rounded-md bg-success/15 text-success font-medium">
                {fileRateCount} from file
              </span>
              <span className="px-2 py-0.5 rounded-md bg-primary/15 text-primary font-medium">
                {pricebookCount} matched from Pricebook
              </span>
              {missingRateCount > 0 && (
                <span className="px-2 py-0.5 rounded-md bg-warning/15 text-warning font-medium">
                  {missingRateCount} missing price
                </span>
              )}
              {aiError && (
                <span className="text-error flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5" />
                  {aiError}
                </span>
              )}
              {!aiError && warnings.length > 0 && (
                <span className="text-warning flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  {warnings[0]}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handlePricebookSync(false)}
                className="glass-hover px-2.5 py-1 rounded-lg text-xs font-medium text-text-secondary hover:text-primary flex items-center gap-1"
              >
                <Wand2 className="w-3.5 h-3.5" />
                Fill Missing from Pricebook
              </button>
              <button
                type="button"
                onClick={() => handlePricebookSync(true)}
                className="glass-hover px-2.5 py-1 rounded-lg text-xs font-medium text-text-secondary hover:text-secondary flex items-center gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Override All from Pricebook
              </button>
            </div>
          </div>

          {/* Preview Table */}
          <div className="flex-1 overflow-auto min-h-[220px]">
            {rows.length > 0 ? (
              <table className="w-full text-sm">
                <thead className="sticky top-0 z-10 bg-bg-secondary/95 backdrop-blur border-b border-border-subtle text-xs text-text-secondary">
                  <tr>
                    <th className="w-10 px-3 py-2.5 text-center">Add</th>
                    <th className="w-12 px-2 py-2.5 text-center">S No</th>
                    <th className="min-w-[230px] px-3 py-2.5 text-left">Description</th>
                    <th className="w-20 px-2 py-2.5 text-center">Size</th>
                    <th className="w-20 px-2 py-2.5 text-center">Class</th>
                    <th className="w-16 px-2 py-2.5 text-center">Qty</th>
                    <th className="w-20 px-2 py-2.5 text-center">Unit</th>
                    <th className="w-28 px-2 py-2.5 text-right">Rate (SAR)</th>
                    <th className="w-28 px-2 py-2.5 text-right">Amount</th>
                    <th className="w-32 px-3 py-2.5 text-center">Source</th>
                    <th className="w-10 px-2 py-2.5 text-center"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {rows.map((row, idx) => {
                    const sourceBadge =
                      row.rateSource === 'pricebook'
                        ? { label: 'Pricebook Match', cls: 'bg-primary/15 text-primary border-primary/30' }
                        : row.rate <= 0
                          ? { label: 'Missing Price', cls: 'bg-warning/15 text-warning border-warning/30' }
                          : row.rateSource === 'file'
                            ? { label: 'Imported File', cls: 'bg-success/15 text-success border-success/30' }
                            : { label: 'Manual Edit', cls: 'bg-secondary/15 text-secondary border-secondary/30' }

                    return (
                      <tr
                        key={row.id}
                        className={`transition-colors ${row.include ? 'hover:bg-bg-secondary/40' : 'opacity-50 bg-bg-secondary/20'}`}
                      >
                        <td className="px-3 py-2 text-center">
                          <input
                            type="checkbox"
                            checked={row.include}
                            onChange={(e) => updateRow(row.id, { include: e.target.checked })}
                            className="w-4 h-4 accent-primary rounded"
                            aria-label={`Include row ${idx + 1}`}
                          />
                        </td>
                        <td className="px-2 py-2 text-center text-xs font-mono text-text-muted">
                          {idx + 1}
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="text"
                            value={row.description}
                            onChange={(e) => updateRow(row.id, { description: e.target.value })}
                            className="w-full px-2 py-1 rounded-lg text-xs bg-transparent border border-border-subtle focus-ring"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="text"
                            value={row.sizeInch}
                            onChange={(e) => updateRow(row.id, { sizeInch: e.target.value })}
                            placeholder='-'
                            className="w-full px-1.5 py-1 rounded-lg text-xs text-center bg-transparent border border-border-subtle focus-ring"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="text"
                            value={row.classRating}
                            onChange={(e) => updateRow(row.id, { classRating: e.target.value })}
                            placeholder='-'
                            className="w-full px-1.5 py-1 rounded-lg text-xs text-center bg-transparent border border-border-subtle focus-ring"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={row.quantity}
                            onChange={(e) => updateRow(row.id, { quantity: Number(e.target.value) || 0 })}
                            className="w-full px-1.5 py-1 rounded-lg text-xs text-center bg-transparent border border-border-subtle focus-ring"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="text"
                            value={row.unit}
                            onChange={(e) => updateRow(row.id, { unit: e.target.value })}
                            className="w-full px-1.5 py-1 rounded-lg text-xs text-center bg-transparent border border-border-subtle focus-ring"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={row.rate}
                            onChange={(e) =>
                              updateRow(row.id, {
                                rate: Number(e.target.value) || 0,
                                rateSource: 'manual',
                              })
                            }
                            className={`w-full px-2 py-1 rounded-lg text-xs text-right font-mono bg-transparent border focus-ring ${
                              row.rate <= 0 ? 'border-warning/60 text-warning' : 'border-border-subtle'
                            }`}
                          />
                        </td>
                        <td className="px-2 py-2 text-right font-mono text-xs font-medium text-text-primary">
                          {formatNumber(row.amount || 0)}
                        </td>
                        <td className="px-3 py-2 text-center">
                          <span className={`inline-block px-2 py-0.5 rounded-md text-[11px] font-medium border ${sourceBadge.cls}`}>
                            {sourceBadge.label}
                          </span>
                        </td>
                        <td className="px-2 py-2 text-center">
                          <button
                            type="button"
                            onClick={() => removeRow(row.id)}
                            className="p-1 rounded-lg text-text-muted hover:text-error"
                            aria-label={`Remove preview row ${idx + 1}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            ) : (
              <div className="py-12 px-6 text-center space-y-3">
                <AlertCircle className="w-10 h-10 mx-auto text-warning" />
                <p className="font-medium text-text-primary">No equipment rows extracted automatically</p>
                <p className="text-xs text-text-muted max-w-md mx-auto">
                  {initialPayload.isScannedPdf
                    ? 'This PDF appears scanned or image-based. Click "Smart Parse with AI" above to read it with Gemini.'
                    : 'Click "Smart Parse with AI" above to extract equipment and rates from unstructured layouts, or recover flagged rows below.'}
                </p>
              </div>
            )}
          </div>

          {/* Collapsible Flagged / Skipped Rows */}
          {flagged.length > 0 && (
            <div className="border-t border-border-subtle bg-bg-secondary/30">
              <button
                type="button"
                onClick={() => setShowFlagged((prev) => !prev)}
                className="w-full px-6 py-2.5 flex items-center justify-between text-xs font-medium text-warning hover:bg-bg-secondary/60"
              >
                <span className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4" />
                  {flagged.length} Flagged / Skipped Row{flagged.length === 1 ? '' : 's'} (click to inspect or recover)
                </span>
                {showFlagged ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
              {showFlagged && (
                <div className="px-6 pb-3 max-h-40 overflow-y-auto space-y-1.5">
                  {flagged.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl border border-border-subtle bg-bg-secondary/60 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-text-primary truncate">{item.rawText || item.description}</p>
                        <p className="text-[11px] text-text-muted">Row {item.rowIndex} · {item.reason}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => recoverFlagged(item)}
                        className="px-2.5 py-1 rounded-lg bg-primary/15 text-primary hover:bg-primary/25 font-medium inline-flex items-center gap-1 shrink-0"
                      >
                        <Plus className="w-3 h-3" />
                        Recover
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Footer */}
          <div className="px-6 py-4 border-t border-border-subtle flex items-center justify-between gap-4 flex-wrap">
            <div className="text-xs text-text-muted">
              {!companyName.trim() ? (
                <span className="text-error font-medium flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5" />
                  Company Name is required before adding items
                </span>
              ) : (
                <span className="flex items-center gap-1 text-text-secondary">
                  <CheckCircle2 className="w-3.5 h-3.5 text-success" />
                  Ready to add {includedRows.length} item{includedRows.length === 1 ? '' : 's'} for{' '}
                  <strong className="text-text-primary">{companyName.trim()}</strong>
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="glass-hover px-4 py-2 rounded-xl text-sm font-medium text-text-secondary"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!canCommit}
                onClick={() =>
                  onCommit({
                    mode,
                    companyName: companyName.trim(),
                    attnTo: attnTo.trim(),
                    quoteMeta,
                    items: includedRows,
                  })
                }
                className="px-5 py-2 rounded-xl text-sm font-semibold bg-primary text-white hover:bg-primary-hover disabled:opacity-45 disabled:cursor-not-allowed flex items-center gap-2 shadow-glow"
              >
                <Check className="w-4 h-4" />
                Approve & Add {includedRows.length} Item{includedRows.length === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  )
}
