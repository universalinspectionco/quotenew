import { generateId } from '@/utils/formatters'
import { parseNumeric } from '@/utils/pricebook'
import {
  clientNameFromFileName,
  extractPdfContent,
  isCompleteQuoteRef,
  isGenericImportName,
  isVendorName,
  normalizeImportedQuotation,
  parseEquipmentFile,
  parseQuoteAndClientFromFileName,
  parseRawCsvMatrix,
  readBytes,
  readRawWorkbookMatrices,
  readTextSource,
  stripLeadingQuotePrefix,
  type ImportSource,
} from '@/utils/quotationImport'
import type { Quotation, QuotationItem, Settings } from '@/types'

export type ImportSourceKind = 'past-report' | 'past-quotation'

export interface ImportedLineItem {
  id: string
  description: string
  quantity: number
  rate: number
  sizeInch?: string
  classRating?: string
  remarks?: string
}

export interface ImportedReportRecord {
  id: string
  include: boolean
  sourceKind: ImportSourceKind
  sourceFileName: string
  quoteNumber: string
  ref: string
  date: string
  week: string
  via: string
  companyName: string
  attnTo: string
  clientCode: string
  serviceType: string
  department: string
  specificDept: string
  location: string
  project: string
  quoteType: 'standard' | 'valve'
  statusTracking: Quotation['statusTracking']
  status: Quotation['status']
  vatRate: number
  subtotal: number
  tax: number
  netAmount: number
  remarks: string
  items: ImportedLineItem[]
  validationStatus: 'valid' | 'warning'
  validationIssues: string[]
  isDuplicateRef: boolean
}

export interface ReportParseBatchResult {
  records: ImportedReportRecord[]
  errors: string[]
  filesProcessed: string[]
}

export interface ReportSummaryBreakdownItem {
  label: string
  count: number
  sharePct: number
  totalAmount: number
  wonCount?: number
  wonAmount?: number
}

export interface ReportSummaryStats {
  totalQuotes: number
  uniqueCompanies: number
  totalQuotedAmount: number
  subtotalAmount: number
  vatAmount: number
  wonQuotes: number
  wonAmount: number
  winRate: number
  avgQuoteValue: number
  totalLineItems: number
  totalLineQuantity: number
  byStatus: ReportSummaryBreakdownItem[]
  byCompany: ReportSummaryBreakdownItem[]
  byCategory: ReportSummaryBreakdownItem[]
}

const cleanCellText = (val: unknown): string => {
  if (val === undefined || val === null) return ''
  return String(val).replace(/\s+/g, ' ').trim()
}

const normalizeHeader = (val: unknown): string =>
  cleanCellText(val).toLowerCase().replace(/[^a-z0-9]/g, '')

function excelDateSerialToIso(serial: number): string {
  // Excel epoch starts 1899-12-30 (serial 1 = 1900-01-01 with leap year bug offset)
  const utcMs = Math.round((serial - 25569) * 86400 * 1000)
  const d = new Date(utcMs)
  if (Number.isNaN(d.getTime())) return ''
  return d.toISOString().slice(0, 10)
}

function normalizeDateToIso(val: unknown, fallback = ''): string {
  if (typeof val === 'number' && Number.isFinite(val) && val > 25000 && val < 90000) {
    return excelDateSerialToIso(val) || fallback
  }
  const raw = cleanCellText(val)
  if (!raw) return fallback
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
  const dmyShort = raw.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,9})[-\s/](\d{2,4})$/)
  if (dmyShort) {
    const day = Number(dmyShort[1])
    const monStr = dmyShort[2].slice(0, 3).toLowerCase()
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
    const monIdx = months.indexOf(monStr)
    if (monIdx >= 0) {
      let yr = Number(dmyShort[3])
      if (yr < 100) yr += 2000
      return `${yr}-${String(monIdx + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    }
  }
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return fallback
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`
}

function computeWeekLabel(isoDate: string): string {
  const parsed = new Date(isoDate)
  if (Number.isNaN(parsed.getTime())) return '1-Week'
  const start = new Date(parsed.getFullYear(), 0, 1)
  const week = Math.max(1, Math.ceil((parsed.getTime() - start.getTime()) / 604800000))
  return `${week}-Week`
}

function normalizeStatusTracking(raw: unknown): Quotation['statusTracking'] {
  const txt = cleanCellText(raw).toLowerCase()
  if (!txt) return 'Draft'
  if (/job\s*receiv|approved|won|accepted|po\s*receiv/i.test(txt)) return 'Job Received'
  if (/waiting|pending|sent|submitted/i.test(txt)) return 'Waiting For PO'
  if (/under\s*process|in\s*progress|ongoing/i.test(txt)) return 'Under Process'
  if (/complet|closed|done|finished/i.test(txt)) return 'Completed'
  if (/lost|reject|cancel|declin|expired/i.test(txt)) return 'Lost'
  return 'Draft'
}

export function statusTrackingToStatus(tracking: Quotation['statusTracking']): Quotation['status'] {
  switch (tracking) {
    case 'Job Received':
    case 'Completed':
      return 'approved'
    case 'Waiting For PO':
    case 'Under Process':
      return 'sent'
    case 'Lost':
      return 'rejected'
    default:
      return 'draft'
  }
}

export function revalidateImportedRecord(
  rec: ImportedReportRecord,
  existingQuoteNumbers?: Set<string>,
): ImportedReportRecord {
  const issues: string[] = []
  if (!rec.quoteNumber.trim()) issues.push('Missing quotation/reference number')
  if (!rec.companyName.trim() || rec.companyName.trim() === '-') issues.push('Missing company name')
  if (!rec.date.trim()) issues.push('Missing date')
  if (!Number.isFinite(rec.netAmount) || rec.netAmount <= 0) {
    issues.push('Net amount is 0 or missing')
  }
  if (rec.sourceKind === 'past-quotation' && rec.items.length === 0) {
    issues.push('No line items detected')
  }
  if (rec.items.some((it) => !Number.isFinite(it.rate) || it.rate <= 0)) {
    issues.push('One or more line items have 0 rate')
  }
  const dup = existingQuoteNumbers
    ? existingQuoteNumbers.has(rec.quoteNumber.trim().toLowerCase())
    : rec.isDuplicateRef
  if (dup) {
    issues.push('Duplicate quote number matches existing stored quotation')
  }

  return {
    ...rec,
    isDuplicateRef: dup,
    validationIssues: issues,
    validationStatus: issues.length === 0 ? 'valid' : 'warning',
  }
}

const REPORT_COLUMN_ALIASES: Record<string, string[]> = {
  sNo: ['sno', 'srno', 'slno', 'no', 'hash', 'item'],
  date: ['date', 'quotedate', 'quotationdate', 'createdat'],
  week: ['week', 'wk'],
  quoteNumber: ['quotation', 'quotenumber', 'quotationnumber', 'quoteno', 'ref', 'refno', 'reference'],
  via: ['via', 'channel', 'source', 'medium'],
  companyName: ['companyname', 'company', 'clientname', 'client', 'customer', 'customername'],
  attnTo: ['attnto', 'attn', 'contact', 'contactperson'],
  clientCode: ['clientcode', 'code', 'customercode'],
  serviceType: ['servicetype', 'service', 'svc', 'category', 'type'],
  department: ['department', 'dept'],
  specificDept: ['specificdept', 'spdept', 'subdepartment', 'division'],
  location: ['location', 'city', 'site'],
  status: ['status', 'statustracking', 'stage', 'state'],
  subtotal: ['subtotal', 'totalamount', 'amountbeforevat'],
  tax: ['vat', 'vatamount', 'tax', 'taxamount'],
  netAmount: ['netamountsar', 'netamount', 'nettotalamount', 'nettotal', 'total', 'totalsar', 'grandtotal', 'amount', 'value'],
  remarks: ['remarks', 'remark', 'notes', 'note', 'comments'],
}

function mapReportHeaderKey(headerCell: unknown): string | null {
  const norm = normalizeHeader(headerCell)
  if (!norm) return null
  for (const [canonical, aliases] of Object.entries(REPORT_COLUMN_ALIASES)) {
    if (aliases.includes(norm)) return canonical
  }
  if (norm.includes('netamount') || norm.includes('grandtotal')) return 'netAmount'
  if (norm.includes('company')) return 'companyName'
  if (norm.includes('service')) return 'serviceType'
  if (norm.includes('specificdept')) return 'specificDept'
  if (norm.includes('quotation') || norm.includes('quoteno')) return 'quoteNumber'
  return null
}

const SUMMARY_STOP_RE =
  /^(summary\s*(by|metrics)|top\s*companies|total\s*\(|grand\s*total|subtotal|net\s*total\s*amount)/i

function isSummaryOrTotalRow(cells: unknown[]): boolean {
  const nonEmpty = cells.map(cleanCellText).filter(Boolean)
  if (nonEmpty.length === 0) return true
  if (nonEmpty.some((txt) => SUMMARY_STOP_RE.test(txt))) return true
  // Detect "Summary by status" continuation rows where col F has status & col G/H have count/amount, while A..D are empty
  const leftColsEmpty = cells.slice(0, 4).every((c) => !cleanCellText(c))
  if (leftColsEmpty && nonEmpty.length <= 4) return true
  return false
}

function findReportHeaderRow(matrix: unknown[][]): number {
  let bestIdx = -1
  let bestScore = 0
  const limit = Math.min(matrix.length, 30)
  for (let i = 0; i < limit; i += 1) {
    const row = matrix[i]
    if (!Array.isArray(row)) continue
    const mapped = new Set<string>()
    for (const cell of row) {
      const k = mapReportHeaderKey(cell)
      if (k) mapped.add(k)
    }
    if (mapped.size > bestScore) {
      bestScore = mapped.size
      bestIdx = i
    }
  }
  return bestScore >= 3 ? bestIdx : -1
}

function recordsFromReportMatrix(
  matrix: unknown[][],
  sourceName: string,
  defaultVatRate: number,
  existingQuoteNumbers?: Set<string>,
): ImportedReportRecord[] {
  const headerIdx = findReportHeaderRow(matrix)
  if (headerIdx < 0) return []

  const headerRow = matrix[headerIdx]
  const colMap = new Map<number, string>()
  headerRow.forEach((cell, colIdx) => {
    const k = mapReportHeaderKey(cell)
    if (k) colMap.set(colIdx, k)
  })

  const results: ImportedReportRecord[] = []
  const today = new Date().toISOString().slice(0, 10)

  for (let r = headerIdx + 1; r < matrix.length; r += 1) {
    const row = matrix[r]
    if (!Array.isArray(row)) continue
    if (isSummaryOrTotalRow(row)) {
      // Once we hit the summary/total section of an exported report, stop parsing further footer lines
      if (row.some((c) => /summary\s*(by|metrics)|^total\s*\(/i.test(cleanCellText(c)))) break
      continue
    }

    const mapped: Record<string, unknown> = {}
    colMap.forEach((key, colIdx) => {
      const val = row[colIdx]
      if (mapped[key] === undefined || cleanCellText(mapped[key]) === '') {
        mapped[key] = val
      }
    })

    const quoteNumber = cleanCellText(mapped.quoteNumber)
    const companyName = cleanCellText(mapped.companyName)
    if (!quoteNumber && !companyName) continue

    const isoDate = normalizeDateToIso(mapped.date, today)
    const netRaw = parseNumeric(mapped.netAmount)
    const subRaw = parseNumeric(mapped.subtotal)
    const taxRaw = parseNumeric(mapped.tax)
    const netAmount = Number.isFinite(netRaw)
      ? Math.max(0, netRaw)
      : Number.isFinite(subRaw)
        ? Math.max(0, subRaw + (Number.isFinite(taxRaw) ? taxRaw : (subRaw * defaultVatRate) / 100))
        : 0
    const subtotal = Number.isFinite(subRaw)
      ? Math.max(0, subRaw)
      : netAmount > 0
        ? Number((netAmount / (1 + defaultVatRate / 100)).toFixed(2))
        : 0
    const tax = Number.isFinite(taxRaw)
      ? Math.max(0, taxRaw)
      : Number(Math.max(0, netAmount - subtotal).toFixed(2))

    const tracking = normalizeStatusTracking(mapped.status)
    const svc = cleanCellText(mapped.serviceType) || 'Inspection'
    const rec: ImportedReportRecord = {
      id: generateId(),
      include: true,
      sourceKind: 'past-report',
      sourceFileName: sourceName,
      quoteNumber: quoteNumber || `RPT-${String(results.length + 1).padStart(4, '0')}`,
      ref: quoteNumber,
      date: isoDate,
      week: cleanCellText(mapped.week) || computeWeekLabel(isoDate),
      via: cleanCellText(mapped.via) || 'Email',
      companyName,
      attnTo: cleanCellText(mapped.attnTo),
      clientCode: cleanCellText(mapped.clientCode),
      serviceType: svc,
      department: cleanCellText(mapped.department),
      specificDept: cleanCellText(mapped.specificDept),
      location: cleanCellText(mapped.location),
      project: '',
      quoteType: /valve|hydro/i.test(svc) ? 'valve' : 'standard',
      statusTracking: tracking,
      status: statusTrackingToStatus(tracking),
      vatRate: defaultVatRate,
      subtotal,
      tax,
      netAmount,
      remarks: cleanCellText(mapped.remarks),
      items: [],
      validationStatus: 'valid',
      validationIssues: [],
      isDuplicateRef: false,
    }
    results.push(revalidateImportedRecord(rec, existingQuoteNumbers))
  }

  return results
}

function quotationToImportedRecord(
  quote: Quotation,
  sourceKind: ImportSourceKind,
  sourceFileName: string,
  existingQuoteNumbers?: Set<string>,
): ImportedReportRecord {
  const items: ImportedLineItem[] = (quote.items || []).map((item) => ({
    id: item.id || generateId(),
    description: (item.description || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim(),
    quantity: Number.isFinite(item.quantity) && item.quantity > 0 ? item.quantity : 1,
    rate: Number.isFinite(item.rate) && item.rate >= 0 ? item.rate : 0,
    sizeInch: item.sizeInch || '',
    classRating: item.classRating || '',
    remarks: item.remarks || '',
  }))
  const computedSub = items.reduce((s, it) => s + it.quantity * it.rate, 0)
  const vatRate = Number.isFinite(quote.vat) && quote.vat > 0 ? quote.vat : 15
  const subtotal = Number.isFinite(quote.subtotal) && quote.subtotal > 0 ? quote.subtotal : computedSub
  const tax = Number.isFinite(quote.tax) && quote.tax > 0 ? quote.tax : (subtotal * vatRate) / 100
  const netAmount = Number.isFinite(quote.total) && quote.total > 0 ? quote.total : subtotal + tax
  const tracking = quote.statusTracking || normalizeStatusTracking(quote.status)

  return revalidateImportedRecord(
    {
      id: quote.id || generateId(),
      include: true,
      sourceKind,
      sourceFileName,
      quoteNumber: (quote.ref || quote.quoteNumber || '').trim(),
      ref: (quote.ref || quote.quoteNumber || '').trim(),
      date: normalizeDateToIso(quote.date, new Date().toISOString().slice(0, 10)),
      week: computeWeekLabel(quote.date),
      via: quote.via || 'Email',
      companyName: (quote.client?.company || quote.client?.name || '').trim(),
      attnTo: quote.attnTo || quote.client?.contactPerson || '',
      clientCode: quote.clientCode || '',
      serviceType: quote.svc || (quote.type === 'valve' ? 'Valve Testing' : 'Inspection'),
      department: quote.dept || '',
      specificDept: quote.spDept || '',
      location: quote.location || '',
      project: quote.project || '',
      quoteType: quote.type || 'standard',
      statusTracking: tracking,
      status: quote.status || statusTrackingToStatus(tracking),
      vatRate,
      subtotal: Number(subtotal.toFixed(2)),
      tax: Number(tax.toFixed(2)),
      netAmount: Number(netAmount.toFixed(2)),
      remarks: quote.notes || '',
      items,
      validationStatus: 'valid',
      validationIssues: [],
      isDuplicateRef: false,
    },
    existingQuoteNumbers,
  )
}

/**
 * Parses one or multiple Past Report files (`.xlsx`, `.xls`, `.csv`, `.pdf`, `.json`)
 * into validated `ImportedReportRecord[]`, cleanly filtering out trailing Summary rows.
 */
export async function parsePastReportFiles(
  sources: ImportSource[],
  settings: Settings,
  existingQuotes: Quotation[] = [],
): Promise<ReportParseBatchResult> {
  const existingNums = new Set(existingQuotes.map((q) => (q.quoteNumber || '').trim().toLowerCase()).filter(Boolean))
  const defaultVatRate = Number.isFinite(settings?.defaults?.taxRate) ? settings.defaults.taxRate : 15
  const records: ImportedReportRecord[] = []
  const errors: string[] = []
  const filesProcessed: string[] = []

  for (const source of sources) {
    const ext = source.name.split('.').pop()?.toLowerCase() || ''
    try {
      let fileRecords: ImportedReportRecord[] = []

      if (ext === 'csv' || ext === 'txt') {
        const text = await readTextSource(source)
        const matrix = parseRawCsvMatrix(text)
        fileRecords = recordsFromReportMatrix(matrix, source.name, defaultVatRate, existingNums)
      } else if (ext === 'xlsx' || ext === 'xls') {
        const bytes = await readBytes(source)
        const sheets = await readRawWorkbookMatrices(bytes)
        for (const sheet of sheets) {
          fileRecords.push(
            ...recordsFromReportMatrix(sheet.matrix, source.name, defaultVatRate, existingNums),
          )
        }
      } else if (ext === 'json') {
        const content = await readTextSource(source)
        const parsedJson = JSON.parse(content.replace(/^\uFEFF/, '')) as Record<string, unknown> | unknown[]
        const list = Array.isArray(parsedJson)
          ? parsedJson
          : Array.isArray(parsedJson.quotations)
            ? parsedJson.quotations
            : Array.isArray(parsedJson.records)
              ? parsedJson.records
              : Array.isArray(parsedJson.rows)
                ? parsedJson.rows
                : Array.isArray(parsedJson.data)
                  ? parsedJson.data
                  : []
        list.forEach((raw, idx) => {
          const norm = normalizeImportedQuotation(raw, { settings, index: idx })
          if (norm) fileRecords.push(quotationToImportedRecord(norm, 'past-report', source.name, existingNums))
        })
      } else if (ext === 'pdf') {
        const bytes = await readBytes(source)
        const pdf = await extractPdfContent(bytes)
        const pdfMatrix = pdf.lines.map((line) => line.cells)
        fileRecords = recordsFromReportMatrix(pdfMatrix, source.name, defaultVatRate, existingNums)
      } else {
        errors.push(`${source.name}: Unsupported report file format (.${ext})`)
        continue
      }

      if (fileRecords.length === 0) {
        errors.push(`${source.name}: No structured report rows detected. Ensure columns like Quotation, Company Name, Status, and Net Amount are present.`)
      } else {
        records.push(...fileRecords)
        filesProcessed.push(source.name)
      }
    } catch (err) {
      errors.push(`${source.name}: ${err instanceof Error ? err.message : 'Failed to parse report file'}`)
    }
  }

  return { records, errors, filesProcessed }
}

/**
 * Parses one or multiple Past Quotation files (`.xlsx`, `.xls`, `.csv`, `.pdf`, `.json`)
 * into structured `ImportedReportRecord[]`, extracting quote metadata and line items
 * strictly in Description, Quantity, Rate order with NO currency symbols in rates.
 */
export async function parsePastQuotationFiles(
  sources: ImportSource[],
  settings: Settings,
  existingQuotes: Quotation[] = [],
): Promise<ReportParseBatchResult> {
  const existingNums = new Set(existingQuotes.map((q) => (q.quoteNumber || '').trim().toLowerCase()).filter(Boolean))
  const defaultVatRate = Number.isFinite(settings?.defaults?.taxRate) ? settings.defaults.taxRate : 15
  const records: ImportedReportRecord[] = []
  const errors: string[] = []
  const filesProcessed: string[] = []

  for (const source of sources) {
    const ext = source.name.split('.').pop()?.toLowerCase() || ''
    try {
      if (ext === 'json') {
        const content = await readTextSource(source)
        const parsedJson = JSON.parse(content.replace(/^\uFEFF/, '')) as Record<string, unknown> | unknown[]
        const list = Array.isArray(parsedJson)
          ? parsedJson
          : Array.isArray(parsedJson.quotations)
            ? parsedJson.quotations
            : Array.isArray(parsedJson.quotes)
              ? parsedJson.quotes
              : [parsedJson]
        let added = 0
        list.forEach((raw, idx) => {
          const norm = normalizeImportedQuotation(raw, { settings, index: idx })
          if (norm) {
            records.push(quotationToImportedRecord(norm, 'past-quotation', source.name, existingNums))
            added += 1
          }
        })
        if (added > 0) {
          filesProcessed.push(source.name)
        } else {
          errors.push(`${source.name}: No valid quotation records found in JSON.`)
        }
        continue
      }

      const payload = await parseEquipmentFile(source, 'quotation')

      // Fallback PDF/Excel footer net-total / VAT extraction if available
      let extractedNetTotal = 0
      let extractedSubtotal = 0
      let extractedTax = 0
      if (ext === 'pdf') {
        try {
          const pdf = await extractPdfContent(await readBytes(source))
          for (const line of pdf.lines) {
            const txt = line.text
            if (/\bnet\s+total\s+amount\b/i.test(txt)) {
              const m = txt.match(/([0-9,]+\.\d{2})\s*$/)
              if (m) extractedNetTotal = parseNumeric(m[1]) || 0
            } else if (/\btotal\s+amount\b/i.test(txt) && !/net/i.test(txt)) {
              const m = txt.match(/([0-9,]+\.\d{2})\s*$/)
              if (m) extractedSubtotal = parseNumeric(m[1]) || 0
            } else if (/\bvat\s+amount\b/i.test(txt)) {
              const m = txt.match(/([0-9,]+\.\d{2})\s*$/)
              if (m) extractedTax = parseNumeric(m[1]) || 0
            }
          }
        } catch {
          // Ignore PDF footer scan errors
        }
      }

      const parsedFile = parseQuoteAndClientFromFileName(source.name)
      const validMetaRef = payload.quoteMeta.ref && isCompleteQuoteRef(payload.quoteMeta.ref)
        ? payload.quoteMeta.ref.trim()
        : ''
      const quoteNumber = (validMetaRef || parsedFile.quoteNumber || `QT-${records.length + 1}`).trim()
      const fileClient = parsedFile.clientName || clientNameFromFileName(source.name)
      const cleanedDetected =
        payload.detectedCompanyName && !isVendorName(payload.detectedCompanyName)
          ? stripLeadingQuotePrefix(payload.detectedCompanyName, parsedFile.quoteNumber || quoteNumber)
          : ''
      const companyName =
        (cleanedDetected && !isVendorName(cleanedDetected) ? cleanedDetected : '') ||
        (!isGenericImportName(fileClient) ? fileClient : '')

      const items: ImportedLineItem[] = payload.items.map((it) => ({
        id: it.id || generateId(),
        description: it.description.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim(),
        quantity: Number.isFinite(it.quantity) && it.quantity > 0 ? it.quantity : 1,
        rate: Number.isFinite(it.rate) && it.rate >= 0 ? it.rate : 0,
        sizeInch: it.sizeInch || '',
        classRating: it.classRating || '',
        remarks: it.remarks || '',
      }))

      const computedSubtotal = items.reduce((s, it) => s + it.quantity * it.rate, 0)
      const subtotal = computedSubtotal > 0 ? computedSubtotal : extractedSubtotal
      const tax = extractedTax > 0 && computedSubtotal === 0
        ? extractedTax
        : (subtotal * defaultVatRate) / 100
      const netAmount = extractedNetTotal > 0 && computedSubtotal === 0
        ? extractedNetTotal
        : subtotal + tax

      const headingText = String((payload.quoteMeta as { serviceHeading?: string }).serviceHeading || '')
      const quoteType = payload.quoteMeta.quoteType || (items.some((i) => i.sizeInch || i.classRating) ? 'valve' : 'standard')
      const serviceType = quoteType === 'valve' || /hydro|valve/i.test(headingText)
        ? 'Valve Testing'
        : /calibrat/i.test(`${headingText} ${source.name}`)
          ? 'Calibration Services'
          : 'Inspection'

      const rec = revalidateImportedRecord(
        {
          id: generateId(),
          include: true,
          sourceKind: 'past-quotation',
          sourceFileName: source.name,
          quoteNumber,
          ref: validMetaRef || quoteNumber,
          date: normalizeDateToIso(payload.quoteMeta.date, new Date().toISOString().slice(0, 10)),
          week: computeWeekLabel(payload.quoteMeta.date || new Date().toISOString().slice(0, 10)),
          via: 'Imported File',
          companyName,
          attnTo: payload.quoteMeta.attnTo || '',
          clientCode: payload.quoteMeta.clientCode || '',
          serviceType,
          department: quoteType === 'valve' ? 'Valve Testing' : 'Inspection',
          specificDept: '',
          location: payload.quoteMeta.location || '',
          project: payload.quoteMeta.project || '',
          quoteType,
          statusTracking: 'Waiting For PO',
          status: 'sent',
          vatRate: defaultVatRate,
          subtotal: Number(subtotal.toFixed(2)),
          tax: Number(tax.toFixed(2)),
          netAmount: Number(netAmount.toFixed(2)),
          remarks: payload.warnings.join('; '),
          items,
          validationStatus: 'valid',
          validationIssues: [],
          isDuplicateRef: false,
        },
        existingNums,
      )

      records.push(rec)
      filesProcessed.push(source.name)
    } catch (err) {
      errors.push(`${source.name}: ${err instanceof Error ? err.message : 'Failed to parse quotation file'}`)
    }
  }

  return { records, errors, filesProcessed }
}

/** Converts confirmed `ImportedReportRecord[]` into canonical `Quotation[]` for report export & local library saving. */
export function importedRecordsToQuotations(
  records: ImportedReportRecord[],
  settings: Settings,
): Quotation[] {
  const nowIso = new Date().toISOString()
  return records
    .filter((rec) => rec.include)
    .map((rec) => {
      const hasItems = rec.items.length > 0
      const vatRate = rec.vatRate || settings.defaults.taxRate || 15
      const items: QuotationItem[] = hasItems
        ? rec.items.map((it, idx) => ({
            id: it.id || generateId(),
            sNo: idx + 1,
            description: it.description,
            quantity: it.quantity,
            unit: 'PCS',
            rate: it.rate,
            amount: Number((it.quantity * it.rate).toFixed(2)),
            sizeInch: it.sizeInch || '',
            classRating: it.classRating || '',
            remarks: it.remarks || '',
            taxRate: vatRate,
            rateSource: it.rate > 0 ? 'file' : 'manual',
          }))
        : []

      const subtotal = hasItems
        ? Number(items.reduce((s, it) => s + it.quantity * it.rate, 0).toFixed(2))
        : rec.subtotal > 0
          ? rec.subtotal
          : Number((rec.netAmount / (1 + vatRate / 100)).toFixed(2))
      const total = hasItems
        ? Number((subtotal * (1 + vatRate / 100)).toFixed(2))
        : rec.netAmount
      const tax = Number(Math.max(0, total - subtotal).toFixed(2))
      const compName = rec.companyName.trim() || 'Unknown Client'

      return {
        id: rec.id || generateId(),
        type: rec.quoteType,
        quoteNumber: rec.quoteNumber || rec.ref || `IMP-${Date.now()}`,
        date: rec.date || nowIso.slice(0, 10),
        client: {
          id: `client-${compName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
          name: rec.attnTo || compName,
          company: compName,
          contactPerson: rec.attnTo || '',
        },
        items,
        subtotal,
        tax,
        total,
        status: rec.status || statusTrackingToStatus(rec.statusTracking),
        notes: rec.remarks,
        terms: settings.defaults.paymentTerms || 'Net 30',
        createdAt: `${rec.date || nowIso.slice(0, 10)}T00:00:00.000Z`,
        updatedAt: nowIso,
        title: rec.serviceType || 'Inspection Services',
        attnTo: rec.attnTo,
        ref: rec.ref || rec.quoteNumber,
        location: rec.location,
        project: rec.project,
        introParagraph: 'We are pleased to submit our quotation for the following services:',
        vatNote: `${vatRate}% VAT will be charged extra as per KSA regulations.`,
        scopeOfWork: [],
        clientProvisions: [],
        closingNote: '',
        statusTracking: rec.statusTracking || 'Draft',
        via: rec.via || 'Email',
        clientCode: rec.clientCode || '',
        svc: rec.serviceType || (rec.quoteType === 'valve' ? 'Valve Testing' : 'Inspection'),
        dept: rec.department || '',
        spDept: rec.specificDept || '',
        showRm: false,
        signatureOption: 'none',
        delivery: '',
        service: '',
        intro: '',
        vat: vatRate,
        closing: '',
        sign: false,
      }
    })
}

/** Aggregates comprehensive summary metrics across any quotation dataset (stored, imported, or combined). */
export function computeReportSummary(quotations: Quotation[]): ReportSummaryStats {
  let totalQuotedAmount = 0
  let subtotalAmount = 0
  let vatAmount = 0
  let wonQuotes = 0
  let wonAmount = 0
  let totalLineItems = 0
  let totalLineQuantity = 0

  const companyMap = new Map<string, { count: number; totalAmount: number; wonCount: number; wonAmount: number }>()
  const categoryMap = new Map<string, { count: number; totalAmount: number; wonCount: number; wonAmount: number }>()
  const statusMap = new Map<string, { count: number; totalAmount: number }>()

  for (const q of quotations) {
    const net = Number(q.total) || 0
    const sub = Number(q.subtotal) || 0
    const tax = Number(q.tax) || Math.max(0, net - sub)
    const statusLabel = q.statusTracking || q.status || 'Draft'
    const isWon = statusLabel === 'Job Received' || statusLabel === 'Completed' || q.status === 'approved'

    totalQuotedAmount += net
    subtotalAmount += sub
    vatAmount += tax
    if (isWon) {
      wonQuotes += 1
      wonAmount += net
    }

    const qItems = q.items || []
    totalLineItems += qItems.length
    totalLineQuantity += qItems.reduce((s, it) => s + (Number(it.quantity) || 0), 0)

    const company = (q.client?.company || q.client?.name || 'Unspecified').trim() || 'Unspecified'
    const cEntry = companyMap.get(company) || { count: 0, totalAmount: 0, wonCount: 0, wonAmount: 0 }
    cEntry.count += 1
    cEntry.totalAmount += net
    if (isWon) {
      cEntry.wonCount += 1
      cEntry.wonAmount += net
    }
    companyMap.set(company, cEntry)

    const category = (q.svc || (q.type === 'valve' ? 'Valve Testing' : 'Inspection')).trim() || 'Other'
    const catEntry = categoryMap.get(category) || { count: 0, totalAmount: 0, wonCount: 0, wonAmount: 0 }
    catEntry.count += 1
    catEntry.totalAmount += net
    if (isWon) {
      catEntry.wonCount += 1
      catEntry.wonAmount += net
    }
    categoryMap.set(category, catEntry)

    const stEntry = statusMap.get(statusLabel) || { count: 0, totalAmount: 0 }
    stEntry.count += 1
    stEntry.totalAmount += net
    statusMap.set(statusLabel, stEntry)
  }

  const totalQuotes = quotations.length
  const uniqueCompanies = [...companyMap.keys()].filter((name) => name && name !== 'Unspecified' && name !== '-').length

  const byStatus: ReportSummaryBreakdownItem[] = [...statusMap.entries()]
    .map(([label, v]) => ({
      label,
      count: v.count,
      sharePct: totalQuotes > 0 ? (v.count / totalQuotes) * 100 : 0,
      totalAmount: v.totalAmount,
    }))
    .sort((a, b) => b.totalAmount - a.totalAmount)

  const byCompany: ReportSummaryBreakdownItem[] = [...companyMap.entries()]
    .map(([label, v]) => ({
      label,
      count: v.count,
      sharePct: totalQuotedAmount > 0 ? (v.totalAmount / totalQuotedAmount) * 100 : 0,
      totalAmount: v.totalAmount,
      wonCount: v.wonCount,
      wonAmount: v.wonAmount,
    }))
    .sort((a, b) => b.totalAmount - a.totalAmount)

  const byCategory: ReportSummaryBreakdownItem[] = [...categoryMap.entries()]
    .map(([label, v]) => ({
      label,
      count: v.count,
      sharePct: totalQuotedAmount > 0 ? (v.totalAmount / totalQuotedAmount) * 100 : 0,
      totalAmount: v.totalAmount,
      wonCount: v.wonCount,
      wonAmount: v.wonAmount,
    }))
    .sort((a, b) => b.totalAmount - a.totalAmount)

  return {
    totalQuotes,
    uniqueCompanies,
    totalQuotedAmount,
    subtotalAmount,
    vatAmount,
    wonQuotes,
    wonAmount,
    winRate: totalQuotes > 0 ? (wonQuotes / totalQuotes) * 100 : 0,
    avgQuoteValue: totalQuotes > 0 ? totalQuotedAmount / totalQuotes : 0,
    totalLineItems,
    totalLineQuantity,
    byStatus,
    byCompany,
    byCategory,
  }
}
