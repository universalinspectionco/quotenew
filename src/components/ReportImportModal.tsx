"use client"

import React, { useMemo, useState } from 'react'
import {
  X,
  CheckCircle2,
  AlertTriangle,
  FileSpreadsheet,
  FileText,
  ChevronDown,
  ChevronRight,
  Trash2,
  Save,
  Layers,
  Building2,
} from 'lucide-react'
import { formatCurrency } from '@/utils/formatters'
import {
  computeReportSummary,
  importedRecordsToQuotations,
  revalidateImportedRecord,
  statusTrackingToStatus,
  type ImportedLineItem,
  type ImportedReportRecord,
} from '@/utils/reportImport'
import type { Quotation, Settings } from '@/types'

interface ReportImportModalProps {
  open: boolean
  onClose: () => void
  records: ImportedReportRecord[]
  parseErrors: string[]
  filesProcessed: string[]
  existingQuotations: Quotation[]
  settings: Settings
  includeExistingInReport: boolean
  onToggleIncludeExisting: (val: boolean) => void
  onUpdateRecords: (records: ImportedReportRecord[]) => void
  onApplyToDashboard: () => void
  onSaveToLibrary: (quotes: Quotation[]) => void
  onGenerateExcel: (quotes: Quotation[]) => Promise<void>
  onGeneratePdf: (quotes: Quotation[]) => Promise<void>
}

const TRACKING_OPTIONS: Quotation['statusTracking'][] = [
  'Draft',
  'Waiting For PO',
  'Job Received',
  'Under Process',
  'Completed',
  'Lost',
]

export function ReportImportModal({
  open,
  onClose,
  records,
  parseErrors,
  filesProcessed,
  existingQuotations,
  settings,
  includeExistingInReport,
  onToggleIncludeExisting,
  onUpdateRecords,
  onApplyToDashboard,
  onSaveToLibrary,
  onGenerateExcel,
  onGeneratePdf,
}: ReportImportModalProps) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set())
  const [isExporting, setIsExporting] = useState<'excel' | 'pdf' | null>(null)
  const currency = settings.defaults.currency || 'SAR'

  const existingNumbers = useMemo(
    () => new Set(existingQuotations.map((q) => (q.quoteNumber || '').trim().toLowerCase()).filter(Boolean)),
    [existingQuotations],
  )

  const includedRecords = useMemo(() => records.filter((r) => r.include), [records])
  const validCount = useMemo(
    () => includedRecords.filter((r) => r.validationStatus === 'valid').length,
    [includedRecords],
  )
  const warningCount = includedRecords.length - validCount

  const previewQuotations = useMemo(() => {
    const importedQuotes = importedRecordsToQuotations(records, settings)
    if (!includeExistingInReport) return importedQuotes
    return [...existingQuotations, ...importedQuotes]
  }, [records, settings, includeExistingInReport, existingQuotations])

  const summary = useMemo(() => computeReportSummary(previewQuotations), [previewQuotations])

  if (!open) return null

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const updateOneRecord = (id: string, patch: Partial<ImportedReportRecord>) => {
    onUpdateRecords(
      records.map((rec) => {
        if (rec.id !== id) return rec
        const merged: ImportedReportRecord = {
          ...rec,
          ...patch,
          status: patch.statusTracking ? statusTrackingToStatus(patch.statusTracking) : rec.status,
        }
        return revalidateImportedRecord(merged, existingNumbers)
      }),
    )
  }

  const updateLineItem = (
    recordId: string,
    itemId: string,
    patch: Partial<ImportedLineItem>,
  ) => {
    onUpdateRecords(
      records.map((rec) => {
        if (rec.id !== recordId) return rec
        const nextItems = rec.items.map((it) => (it.id === itemId ? { ...it, ...patch } : it))
        const sub = Number(
          nextItems.reduce((sum, it) => sum + (Number(it.quantity) || 0) * (Number(it.rate) || 0), 0).toFixed(2),
        )
        const tax = Number(((sub * (rec.vatRate || 15)) / 100).toFixed(2))
        const net = Number((sub + tax).toFixed(2))
        return revalidateImportedRecord(
          { ...rec, items: nextItems, subtotal: sub, tax, netAmount: net },
          existingNumbers,
        )
      }),
    )
  }

  const removeRecord = (id: string) => {
    onUpdateRecords(records.filter((r) => r.id !== id))
  }

  const toggleAllInclude = (checked: boolean) => {
    onUpdateRecords(records.map((r) => ({ ...r, include: checked })))
  }

  const handleGenerate = async (kind: 'excel' | 'pdf') => {
    if (previewQuotations.length === 0) return
    setIsExporting(kind)
    try {
      if (kind === 'excel') await onGenerateExcel(previewQuotations)
      else await onGeneratePdf(previewQuotations)
      onApplyToDashboard()
      onClose()
    } finally {
      setIsExporting(null)
    }
  }

  const handleSave = () => {
    const toSave = importedRecordsToQuotations(records, settings)
    if (toSave.length === 0) return
    onSaveToLibrary(toSave)
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Import Preview and Report Generator"
    >
      <div className="w-full max-w-6xl max-h-[92vh] flex flex-col bg-bg-primary border border-border-subtle rounded-2xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between gap-4 bg-bg-secondary/60">
          <div>
            <h2 className="text-lg font-bold text-text-primary flex items-center gap-2">
              <Layers className="w-5 h-5 text-primary" />
              Import Preview, Validation &amp; Report Builder
            </h2>
            <p className="text-xs text-text-muted mt-0.5">
              {filesProcessed.length > 0
                ? `Parsed ${filesProcessed.length} file(s): ${filesProcessed.join(', ')}`
                : 'Review imported records and line items before generating the formatted report'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-tertiary transition-colors"
            aria-label="Close preview"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Parse errors if any */}
          {parseErrors.length > 0 && (
            <div className="p-3.5 rounded-xl bg-error/10 border border-error/30 text-sm text-error space-y-1">
              <p className="font-semibold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                Some files reported warnings:
              </p>
              {parseErrors.map((err, i) => (
                <p key={i} className="text-xs pl-6">
                  {err}
                </p>
              ))}
            </div>
          )}

          {/* Validation + Report Scope Controls */}
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 p-4 rounded-xl bg-bg-secondary/50 border border-border-subtle">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-primary/15 text-primary font-semibold">
                Total Parsed: {records.length}
              </span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-success/15 text-success font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Valid: {validCount}
              </span>
              {warningCount > 0 && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-warning/15 text-warning font-semibold">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Needs Review: {warningCount}
                </span>
              )}
              <button
                type="button"
                onClick={() => toggleAllInclude(includedRecords.length < records.length)}
                className="text-xs text-primary hover:underline font-medium ml-1"
              >
                {includedRecords.length < records.length ? 'Select All' : 'Deselect All'}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-text-muted font-medium">Report Dataset:</span>
              <button
                type="button"
                onClick={() => onToggleIncludeExisting(false)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                  !includeExistingInReport
                    ? 'bg-primary text-white border-primary'
                    : 'bg-bg-primary text-text-secondary border-border-subtle hover:bg-bg-tertiary'
                }`}
              >
                Imported Only ({includedRecords.length})
              </button>
              <button
                type="button"
                onClick={() => onToggleIncludeExisting(true)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                  includeExistingInReport
                    ? 'bg-primary text-white border-primary'
                    : 'bg-bg-primary text-text-secondary border-border-subtle hover:bg-bg-tertiary'
                }`}
              >
                Combined with Stored ({existingQuotations.length + includedRecords.length})
              </button>
            </div>
          </div>

          {/* Pre-Generation Summary Preview */}
          <div className="rounded-xl border border-primary/25 bg-primary/5 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-text-primary flex items-center gap-2">
                <Building2 className="w-4 h-4 text-primary" />
                Live Report Summary Preview ({summary.totalQuotes} Quotations)
              </h3>
              <span className="text-xs text-text-muted">
                Win Rate: <strong className="text-text-primary">{summary.winRate.toFixed(1)}%</strong> • Avg Quote:{' '}
                <strong className="text-text-primary">{formatCurrency(summary.avgQuoteValue, currency)}</strong>
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3 rounded-lg bg-bg-primary border border-border-subtle">
                <p className="text-[11px] text-text-muted uppercase">Total Quotes</p>
                <p className="text-base font-bold text-text-primary tabular-nums">{summary.totalQuotes}</p>
              </div>
              <div className="p-3 rounded-lg bg-bg-primary border border-border-subtle">
                <p className="text-[11px] text-text-muted uppercase">Unique Companies</p>
                <p className="text-base font-bold text-text-primary tabular-nums">{summary.uniqueCompanies}</p>
              </div>
              <div className="p-3 rounded-lg bg-bg-primary border border-border-subtle">
                <p className="text-[11px] text-text-muted uppercase">Total Quoted ({currency})</p>
                <p className="text-base font-bold text-primary tabular-nums">
                  {formatCurrency(summary.totalQuotedAmount, currency)}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-bg-primary border border-border-subtle">
                <p className="text-[11px] text-text-muted uppercase">Approved / Won</p>
                <p className="text-base font-bold text-success tabular-nums">
                  {formatCurrency(summary.wonAmount, currency)}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-lg bg-bg-primary border border-border-subtle">
                <p className="font-semibold text-text-secondary mb-1.5">Status Breakdown</p>
                <div className="space-y-1">
                  {summary.byStatus.slice(0, 5).map((st) => (
                    <div key={st.label} className="flex items-center justify-between gap-2">
                      <span className="text-text-secondary">{st.label}</span>
                      <span className="tabular-nums text-text-primary font-medium">
                        {st.count} ({st.sharePct.toFixed(0)}%) — {formatCurrency(st.totalAmount, currency)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-bg-primary border border-border-subtle">
                <p className="font-semibold text-text-secondary mb-1.5">Service Type Breakdown</p>
                <div className="space-y-1">
                  {summary.byCategory.slice(0, 5).map((cat) => (
                    <div key={cat.label} className="flex items-center justify-between gap-2">
                      <span className="text-text-secondary truncate">{cat.label}</span>
                      <span className="tabular-nums text-text-primary font-medium shrink-0">
                        {cat.count} — {formatCurrency(cat.totalAmount, currency)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Records Validation Table */}
          <div className="rounded-xl border border-border-subtle overflow-hidden bg-bg-primary">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-bg-secondary text-text-muted border-b border-border-subtle">
                  <tr>
                    <th className="py-2.5 px-2.5 text-center w-9">Use</th>
                    <th className="py-2.5 px-2.5 text-left">Quote # / Ref</th>
                    <th className="py-2.5 px-2.5 text-left">Date</th>
                    <th className="py-2.5 px-2.5 text-left">Company Name</th>
                    <th className="py-2.5 px-2.5 text-left">Attn To</th>
                    <th className="py-2.5 px-2.5 text-left">Service Type</th>
                    <th className="py-2.5 px-2.5 text-left">Status</th>
                    <th className="py-2.5 px-2.5 text-right">Net Amount</th>
                    <th className="py-2.5 px-2.5 text-center">Items</th>
                    <th className="py-2.5 px-2.5 text-left">Validation</th>
                    <th className="py-2.5 px-2 text-center w-9"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {records.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="py-10 text-center text-text-muted">
                        No imported records remaining. Import past report or quotation files to preview them here.
                      </td>
                    </tr>
                  ) : (
                    records.map((rec) => {
                      const isExpanded = expandedIds.has(rec.id)
                      return (
                        <React.Fragment key={rec.id}>
                          <tr className={rec.include ? 'hover:bg-bg-secondary/40' : 'opacity-50 bg-bg-secondary/20'}>
                            <td className="py-2 px-2.5 text-center">
                              <input
                                type="checkbox"
                                checked={rec.include}
                                onChange={(e) => updateOneRecord(rec.id, { include: e.target.checked })}
                                className="rounded border-border-subtle"
                              />
                            </td>
                            <td className="py-2 px-2">
                              <input
                                type="text"
                                value={rec.quoteNumber}
                                onChange={(e) => updateOneRecord(rec.id, { quoteNumber: e.target.value, ref: e.target.value })}
                                className="w-28 px-2 py-1 rounded border border-border-subtle bg-bg-secondary text-text-primary text-xs"
                              />
                            </td>
                            <td className="py-2 px-2">
                              <input
                                type="date"
                                value={rec.date}
                                onChange={(e) => updateOneRecord(rec.id, { date: e.target.value })}
                                className="px-1.5 py-1 rounded border border-border-subtle bg-bg-secondary text-text-primary text-xs"
                              />
                            </td>
                            <td className="py-2 px-2">
                              <input
                                type="text"
                                value={rec.companyName}
                                placeholder="Company Name"
                                onChange={(e) => updateOneRecord(rec.id, { companyName: e.target.value })}
                                className="w-40 px-2 py-1 rounded border border-border-subtle bg-bg-secondary text-text-primary text-xs"
                              />
                            </td>
                            <td className="py-2 px-2">
                              <input
                                type="text"
                                value={rec.attnTo}
                                placeholder="Attn To"
                                onChange={(e) => updateOneRecord(rec.id, { attnTo: e.target.value })}
                                className="w-28 px-2 py-1 rounded border border-border-subtle bg-bg-secondary text-text-primary text-xs"
                              />
                            </td>
                            <td className="py-2 px-2">
                              <input
                                type="text"
                                value={rec.serviceType}
                                onChange={(e) => updateOneRecord(rec.id, { serviceType: e.target.value })}
                                className="w-28 px-2 py-1 rounded border border-border-subtle bg-bg-secondary text-text-primary text-xs"
                              />
                            </td>
                            <td className="py-2 px-2">
                              <select
                                value={rec.statusTracking}
                                onChange={(e) =>
                                  updateOneRecord(rec.id, {
                                    statusTracking: e.target.value as Quotation['statusTracking'],
                                  })
                                }
                                className="px-2 py-1 rounded border border-border-subtle bg-bg-secondary text-text-primary text-xs"
                              >
                                {TRACKING_OPTIONS.map((opt) => (
                                  <option key={opt} value={opt}>
                                    {opt}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="py-2 px-2 text-right">
                              <input
                                type="number"
                                min={0}
                                step="0.01"
                                value={rec.netAmount}
                                onChange={(e) =>
                                  updateOneRecord(rec.id, {
                                    netAmount: Math.max(0, Number.parseFloat(e.target.value) || 0),
                                  })
                                }
                                className="w-24 px-2 py-1 rounded border border-border-subtle bg-bg-secondary text-text-primary text-right tabular-nums text-xs"
                              />
                            </td>
                            <td className="py-2 px-2 text-center">
                              {rec.items.length > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => toggleExpand(rec.id)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-bg-secondary border border-border-subtle text-text-secondary hover:text-primary"
                                >
                                  {isExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                                  {rec.items.length}
                                </button>
                              ) : (
                                <span className="text-text-muted">—</span>
                              )}
                            </td>
                            <td className="py-2 px-2">
                              {rec.validationStatus === 'valid' ? (
                                <span className="inline-flex items-center gap-1 text-success font-medium">
                                  <CheckCircle2 className="w-3.5 h-3.5" /> Ready
                                </span>
                              ) : (
                                <span
                                  className="inline-flex items-center gap-1 text-warning font-medium"
                                  title={rec.validationIssues.join(' • ')}
                                >
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                  <span className="max-w-[140px] truncate">{rec.validationIssues[0]}</span>
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-2 text-center">
                              <button
                                type="button"
                                onClick={() => removeRecord(rec.id)}
                                className="p-1 text-text-muted hover:text-error"
                                title="Remove record"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>

                          {/* Expanded Line Items Preview (Strictly Description | Quantity | Rate | Amount — NO currency symbols in Rate) */}
                          {isExpanded && rec.items.length > 0 && (
                            <tr className="bg-bg-secondary/40">
                              <td colSpan={11} className="px-6 py-3">
                                <div className="rounded-lg border border-border-subtle overflow-hidden bg-bg-primary">
                                  <div className="px-3 py-1.5 bg-bg-secondary text-[11px] font-semibold text-text-secondary flex items-center justify-between">
                                    <span>Line Items for {rec.quoteNumber} ({rec.sourceFileName})</span>
                                    <span>
                                      Subtotal: {rec.subtotal.toFixed(2)} | VAT {rec.vatRate}%: {rec.tax.toFixed(2)} | Net: {rec.netAmount.toFixed(2)}
                                    </span>
                                  </div>
                                  <table className="w-full text-xs">
                                    <thead className="bg-bg-secondary/60 text-text-muted border-b border-border-subtle">
                                      <tr>
                                        <th className="py-1.5 px-2.5 text-center w-12">S No</th>
                                        <th className="py-1.5 px-2.5 text-left">Description</th>
                                        <th className="py-1.5 px-2.5 text-center w-24">Quantity</th>
                                        <th className="py-1.5 px-2.5 text-right w-28">Rate</th>
                                        <th className="py-1.5 px-2.5 text-right w-28">Amount</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-border-subtle">
                                      {rec.items.map((item, idx) => (
                                        <tr key={item.id}>
                                          <td className="py-1.5 px-2.5 text-center text-text-muted">{idx + 1}</td>
                                          <td className="py-1.5 px-2.5">
                                            <input
                                              type="text"
                                              value={item.description}
                                              onChange={(e) =>
                                                updateLineItem(rec.id, item.id, { description: e.target.value })
                                              }
                                              className="w-full px-2 py-0.5 rounded border border-border-subtle bg-bg-secondary text-text-primary text-xs"
                                            />
                                          </td>
                                          <td className="py-1.5 px-2.5 text-center">
                                            <input
                                              type="number"
                                              min={0.01}
                                              step="any"
                                              value={item.quantity}
                                              onChange={(e) =>
                                                updateLineItem(rec.id, item.id, {
                                                  quantity: Math.max(0.01, Number.parseFloat(e.target.value) || 1),
                                                })
                                              }
                                              className="w-20 px-1.5 py-0.5 rounded border border-border-subtle bg-bg-secondary text-text-primary text-center tabular-nums text-xs"
                                            />
                                          </td>
                                          <td className="py-1.5 px-2.5 text-right">
                                            <input
                                              type="number"
                                              min={0}
                                              step="0.01"
                                              value={item.rate}
                                              onChange={(e) =>
                                                updateLineItem(rec.id, item.id, {
                                                  rate: Math.max(0, Number.parseFloat(e.target.value) || 0),
                                                })
                                              }
                                              className="w-24 px-1.5 py-0.5 rounded border border-border-subtle bg-bg-secondary text-text-primary text-right tabular-nums text-xs"
                                            />
                                          </td>
                                          <td className="py-1.5 px-2.5 text-right tabular-nums font-medium text-text-primary">
                                            {(item.quantity * item.rate).toFixed(2)}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      )
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-border-subtle bg-bg-secondary/60 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSave}
              disabled={includedRecords.length === 0}
              className="px-3.5 py-2 rounded-xl text-xs font-medium border border-border-subtle bg-bg-primary text-text-secondary hover:text-text-primary disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              Save Imported to Quotes ({includedRecords.length})
            </button>
            <button
              type="button"
              onClick={() => {
                onApplyToDashboard()
                onClose()
              }}
              disabled={includedRecords.length === 0}
              className="px-3.5 py-2 rounded-xl text-xs font-medium border border-border-subtle bg-bg-primary text-text-primary hover:bg-bg-tertiary disabled:opacity-50"
            >
              Apply to Analytics View
            </button>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => handleGenerate('excel')}
              disabled={previewQuotations.length === 0 || isExporting !== null}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50 inline-flex items-center gap-2 transition-colors"
            >
              <FileSpreadsheet className="w-4 h-4" />
              {isExporting === 'excel' ? 'Generating Excel...' : 'Generate Excel Report'}
            </button>
            <button
              type="button"
              onClick={() => handleGenerate('pdf')}
              disabled={previewQuotations.length === 0 || isExporting !== null}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-primary hover:bg-primary/90 text-white disabled:opacity-50 inline-flex items-center gap-2 transition-colors"
            >
              <FileText className="w-4 h-4" />
              {isExporting === 'pdf' ? 'Generating PDF...' : 'Generate PDF Report'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
