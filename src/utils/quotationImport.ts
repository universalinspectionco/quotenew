import * as XLSX from 'xlsx'
import { parseNumeric } from '@/utils/pricebook'
import { generateId } from '@/utils/formatters'
import { defaultPdfHeading } from '@/utils/uicFormats'
import type { Client, Quotation, QuotationItem, Settings } from '@/types'

/**
 * Defensive, format-flexible import helpers shared by quotation, line-item and
 * price book imports. Supports deterministic Excel/CSV/JSON/PDF parsing with
 * column-X PDF bucketing, multi-row headers, flagged-row recovery, and optional
 * server-side Gemini AI extraction.
 */

export type ImportSource =
  | { kind: 'path'; path: string; name: string }
  | { kind: 'file'; file: File; name: string }

type UnknownRecord = Record<string, unknown>

export const SCANNED_PDF_MESSAGE =
  'This PDF has little or no extractable text (it may be a scanned image). Try "Smart Parse with AI" or use an Excel/CSV file.'

export interface ParsedImportRow {
  id: string
  include: boolean
  sNo: number
  description: string
  sizeInch: string
  classRating: string
  quantity: number
  unit: string
  rate: number
  amount: number
  hasFileRate: boolean
  rateSource: 'file' | 'pricebook' | 'manual'
  matchedPriceBookId?: string
  remarks: string
  serialNo?: string
  category: string
  companyName: string
  taxRate: number
  raw?: UnknownRecord
}

export interface FlaggedImportRow {
  id: string
  rowIndex: number
  rawText: string
  reason: string
  description: string
  quantity: number
  unit: string
  rate: number
  sizeInch: string
  classRating: string
  remarks: string
  companyName: string
  raw?: UnknownRecord
}

export interface ParsedEquipmentPayload {
  items: ParsedImportRow[]
  flagged: FlaggedImportRow[]
  detectedCompanyName: string
  quoteMeta: {
    attnTo?: string
    ref?: string
    date?: string
    location?: string
    project?: string
    clientCode?: string
    subtotal?: number
    tax?: number
    total?: number
    quoteType?: 'standard' | 'valve'
  }
  warnings: string[]
  usedAI?: boolean
  isScannedPdf?: boolean
}

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const normalizeKey = (key: string) => key.trim().toLowerCase().replace(/[^a-z0-9]/g, '')

const extensionOf = (name: string) => name.split('.').pop()?.toLowerCase() || ''

function pickField(row: UnknownRecord, aliases: string[]): unknown {
  const normalized = new Map<string, unknown>()
  for (const [key, value] of Object.entries(row)) {
    normalized.set(normalizeKey(key), value)
  }
  for (const alias of aliases) {
    const value = normalized.get(normalizeKey(alias))
    if (value !== undefined && value !== null && String(value).trim() !== '') return value
  }
  return undefined
}

function textValue(value: unknown, fallback = ''): string {
  if (value === undefined || value === null) return fallback
  if (typeof value === 'string') return value.trim() || fallback
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return Array.isArray(value) ? value.map((entry) => String(entry ?? '')).join(', ') : fallback
}

function isoDate(value: unknown, fallback: string): string {
  const text = textValue(value)
  if (!text) return fallback
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  const dmyShort = text.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,9})[-\s/](\d{2,4})$/)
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
  const parsed = new Date(text)
  if (Number.isNaN(parsed.getTime())) return fallback
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`
}

const VALID_STATUSES: Quotation['status'][] = ['draft', 'sent', 'approved', 'rejected', 'expired']
const VALID_STATUS_TRACKING: Quotation['statusTracking'][] = [
  'Draft', 'Waiting For PO', 'Job Received', 'Under Process', 'Completed', 'Lost',
]

function asStatus(value: unknown): Quotation['status'] {
  const normalized = textValue(value).toLowerCase()
  return VALID_STATUSES.find((status) => status === normalized) || 'draft'
}

function asStatusTracking(value: unknown): Quotation['statusTracking'] {
  const normalized = textValue(value).toLowerCase()
  return VALID_STATUS_TRACKING.find((status) => status.toLowerCase() === normalized) || 'Draft'
}

const VENDOR_NAME_RE =
  /(?:universal\s+inspection|الشركة\s+العالمية|\buic\b(?!\s*[/\\_-])(?:\s+co)?|ui\.com\.sa|2055011643|367\s*0515|344\s*888[12])/i

export function isVendorName(value: string): boolean {
  return VENDOR_NAME_RE.test(value.trim())
}

const NON_EQUIPMENT_PATTERNS: RegExp[] = [
  /\bsample\s*(holding|storage|retention|note|bottle|container)\b/i,
  /\bsamples?\b[^.]{0,60}\b(held|stored|retained|kept)\b/i,
  /\b(held|stored|retained|kept)\s+for\s+\d+\s+days?\b/i,
  /\bdays?\s+after\s+(collection|receipt|sampling)\b/i,
  /\bholding\s*(days|period|time|charges)\b/i,
  /\b(terms\s*(and|&)?\s*conditions?|important\s+note|confidentiality)\b/i,
  /^\s*(ref(erence)?\.?|ref\s*(no\.?)?|po\s*(no\.?)?|quote\s*(no\.?)?|quotation\s*(no\.?)?)\s*[:#-]?\s*[\w\-\/]+\s*$/i,
  /^\s*(page\s*\d+(\s*of\s*\d+)?|date\s*[:.]|attn\s*to\s*:|location\s*:|project\s*:)/i,
  /\b(dear\s+sir|thanks\s*(and|&)?\s*best\s+regards|with\s+thanks|we\s+are\s+pleased\s+to\s+submit|we\s+hope|vat\s+amount|net\s+total\s+amount|requested\s+total\s+quantities|vat\s+15%\s+will\s+be\s+added)\b/i,
  /\b(universal\s+inspection\s+co|p\.?o\.?\s*box\s*no\.?\s*2072|cr\s*no\.?\s*2055011643|www\.ui\.com\.sa|iso\s*9001\s*:\s*2008|ohsas\s*18001|ukas\s+management)\b/i,
  /^\s*(uic\s+scope\s+of\s+work|provisions\s+by\b|payment\s+terms\s*:|payment\s+mode\s*:|quotation\s+validity\s*:)\b/i,
]

/** True for prose/policy/letterhead lines that must never become equipment rows. */
export function isNonEquipmentLine(value: string): boolean {
  const text = value.trim()
  if (!text) return true
  if (NON_EQUIPMENT_PATTERNS.some((pattern) => pattern.test(text))) return true
  // Reject bare sequential row numbers or single punctuation symbols, while keeping equipment codes like PT-101
  if (/^\d{1,5}$/.test(text)) return true
  if (/^[^\w]+$/.test(text)) return true
  return false
}

const GENERIC_NAME_RE =
  /^(sheet\s*\d*|price\s*book|pricebook|prices?|rates?|rate\s*card|rate\s*list|equipment(\s*list)?|items?|quotation|quote|import|list|data|export|format[\s_]*valve\s*test|serial\s*numbers?|all\s*companies|5)$/i

/** True when a filename or sheet name is generic rather than a company/client identifier. */
export function isGenericImportName(value: string): boolean {
  const cleaned = value.trim().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ')
  if (!cleaned || /^\d+$/.test(cleaned)) return true
  return GENERIC_NAME_RE.test(cleaned)
}

/** True when an extracted `Ref.` value contains a complete identifier (digits present, not just `UIC/L/`). */
export function isCompleteQuoteRef(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed || !/\d/.test(trimmed)) return false
  if (/^[-/_.]+$|[-/_]$/.test(trimmed)) return false
  if (isVendorName(trimmed)) return false
  return true
}

function cleanRemainderCompanyName(raw: string): string {
  let name = raw
    .replace(/_/g, ' ')
    .replace(/^[\s\-–—:]+/, '')
    .replace(/[\s\-–—_]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (/\.$/.test(name) && !/\b(?:co|ltd|inc|corp|est|gen|eng|cont|svc|llc|wll|fze|ksa|s\.a)\.?$/i.test(name)) {
    name = name.replace(/\.+$/, '').trim()
  }
  name = name.replace(/\.{2,}$/, '.').trim()
  return isVendorName(name) ? '' : name
}

/**
 * Strips any leading quote/reference prefix (`76076R-New Horizon`, `57547VI-Nesma`, `8378- Muroj`)
 * that remained glued onto an inferred company name.
 */
export function stripLeadingQuotePrefix(companyName: string, quoteNumberHint?: string): string {
  let cleaned = companyName.trim()
  if (!cleaned) return ''
  if (quoteNumberHint) {
    const escaped = quoteNumberHint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const hintedRe = new RegExp(`^\\s*${escaped}(?:\\s*[-–—:_]+\\s*|\\s+)(.+)$`, 'i')
    const m = cleaned.match(hintedRe)
    if (m?.[1]) return cleanRemainderCompanyName(m[1]) || cleaned
  }
  const genericPrefix = cleaned.match(/^\s*(?:\d{3,}[A-Za-z0-9]*|UIC[-_/]?[A-Za-z]?(?:[-_/]?\d+)+[A-Za-z0-9]*)\s*[-–—:]+\s*(.+)$/i)
  if (genericPrefix?.[1]) {
    return cleanRemainderCompanyName(genericPrefix[1]) || cleaned
  }
  return cleaned
}

/**
 * Parses leading alphanumeric quote numbers (`8378`, `57547VI`, `58336R`, `63546RIII`,
 * `75691R1`, `76076R`, `UIC_L_8801`, etc.) and clean company names from `.pdf`/`.xlsx` filenames.
 */
export function parseQuoteAndClientFromFileName(fileName: string): { quoteNumber: string; clientName: string } {
  let stem = fileName.replace(/\.[^.]+$/, '').replace(/^\uFEFF/, '')
  // Strip trailing numeric copy suffix like " (9)" or " (1)" while keeping "(CQAZ)"
  stem = stem.replace(/\s*\(\d+\)\s*$/, '').trim()

  if (/^\d{3,}[A-Za-z0-9]*$/.test(stem) || /^UIC[-_/]?[A-Za-z]?(?:[-_/]?\d+)+[A-Za-z0-9]*$/i.test(stem)) {
    return { quoteNumber: stem.replace(/\s+/g, ''), clientName: '' }
  }

  // 1) Explicit UIC prefix codes with separator or space
  const uicSepMatch = stem.match(
    /^\s*(UIC(?:[-_/ ]*[A-Za-z]{1,3})?(?:[-_/ ]*\d+){1,3}[A-Za-z0-9]*)(?:\s*[-–—:]+\s*|_+)(.+)$/i,
  )
  if (uicSepMatch) {
    return {
      quoteNumber: uicSepMatch[1].trim().replace(/\s+/g, '-'),
      clientName: cleanRemainderCompanyName(uicSepMatch[2]),
    }
  }
  const uicSpaceMatch = stem.match(
    /^\s*(UIC(?:\s+[A-Za-z]{1,3})?(?:\s+\d+){1,3}[A-Za-z0-9]*)\s+(.+)$/i,
  )
  if (uicSpaceMatch) {
    return {
      quoteNumber: uicSpaceMatch[1].trim().replace(/\s+/g, '-'),
      clientName: cleanRemainderCompanyName(uicSpaceMatch[2]),
    }
  }

  // 2) Leading short alpha + digits prefix (e.g. "QT-101-Acme", "VT-95161 - Mia", "ENQ 2026 - Co")
  const alphaDashMatch = stem.match(
    /^\s*([A-Za-z]{1,4}\s*-\s*\d{2,}[A-Za-z0-9]*)(?:\s*[-–—:]+\s*|_+|\s+)(.+)$/,
  )
  if (alphaDashMatch) {
    return {
      quoteNumber: alphaDashMatch[1].replace(/\s+/g, ''),
      clientName: cleanRemainderCompanyName(alphaDashMatch[2]),
    }
  }
  const alphaSpaceMatch = stem.match(
    /^\s*([A-Za-z]{1,4}\s+\d{3,}[A-Za-z0-9]*)\s*[-–—:]+\s*(.+)$/,
  )
  if (alphaSpaceMatch) {
    return {
      quoteNumber: alphaSpaceMatch[1].replace(/\s+/g, '-'),
      clientName: cleanRemainderCompanyName(alphaSpaceMatch[2]),
    }
  }

  // 3) Leading digits + optional alphanumeric suffix before `-`, `–`, `—`, `:`, or `_`
  const numSepMatch = stem.match(
    /^\s*(\d{2,}[A-Za-z0-9]*(?:\s*-\s*[Rr]\d*(?=\s*[-–—:]))?)(?:\s*[-–—:]+\s*|_+)(.+)$/,
  )
  if (numSepMatch) {
    return {
      quoteNumber: numSepMatch[1].replace(/\s+/g, ''),
      clientName: cleanRemainderCompanyName(numSepMatch[2]),
    }
  }

  // 4) Leading digits(+letters) separated only by spaces before the company name
  const numSpaceMatch = stem.match(/^\s*(\d{3,}[A-Za-z]+[A-Za-z0-9]*|\d{4,})\s+(.+)$/)
  if (numSpaceMatch) {
    return {
      quoteNumber: numSpaceMatch[1].trim(),
      clientName: cleanRemainderCompanyName(numSpaceMatch[2]),
    }
  }

  return {
    quoteNumber: '',
    clientName: cleanRemainderCompanyName(stem),
  }
}

/**
 * Turns `95161-Mia_Arabia_Valve_Test.pdf`, `75691R1 - Chongqing Industrial.xlsx`,
 * or `UIC_L_5-Majan (9).pdf` into a clean editable company name.
 */
export function clientNameFromFileName(fileName: string): string {
  return parseQuoteAndClientFromFileName(fileName).clientName
}

/** Split a CSV row while honouring quoted cells, escaped quotes and CRLF. */
function splitCsvLine(line: string): string[] {
  const cells: string[] = []
  let current = ''
  let inQuotes = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (char === '"') {
      if (inQuotes && line[index + 1] === '"') {
        current += '"'
        index += 1
      } else {
        inQuotes = !inQuotes
      }
    } else if (char === ',' && !inQuotes) {
      cells.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }
  cells.push(current.trim())
  return cells
}

/** Flexible column aliases — header text is normalized to lowercase alphanumerics. */
const ITEM_ALIASES: Record<string, string[]> = {
  description: [
    'description', 'item', 'itemdescription', 'equipment', 'equipmentdescription',
    'service', 'servicedescription', 'particulars', 'details', 'product',
    'productname', 'name', 'workdescription', 'scope', 'instrument', 'instrumentname',
  ],
  sNo: ['sno', 'srno', 'slno', 'itemno', 'itemnumber', 'no'],
  quantity: ['quantity', 'qty', 'q', 'nos', 'noofitems', 'pcs', 'count'],
  rate: [
    'rate', 'unitrate', 'uniterate', 'price', 'unitprice',
    'unitrateinsar', 'unitrateinsr', 'uniterateinsr', 'uniterateinsar',
    'rateinsar', 'rateinsr', 'ratesar', 'priceinsar', 'priceinsr', 'pricesar',
    'unitratepassorfail', 'uniteratepassorfail', 'unitrateinsrpassorfail',
    'unitrateinsarpassorfail', 'uniterateinsrpassorfail', 'uniterateinsarpassorfail',
    'unitratepassfail', 'unitcost', 'cost', 'charges', 'fee', 'sr', 'sar',
  ],
  amount: [
    'amount', 'lineamount', 'total', 'totalamount', 'amountinsar', 'amountinsr',
    'amountsar', 'amountpassorfail', 'amountinsrpassorfail', 'totalpassorfail', 'value',
  ],
  unit: ['unit', 'uom', 'unitofmeasure', 'units'],
  size: ['size', 'sizeinch', 'sizeinches', 'sizein', 'pipesize', 'valvesize', 'dn'],
  class: ['class', 'classrating', 'rating', 'classratings', 'pressureclass'],
  remarks: ['remarks', 'remark', 'note', 'notes', 'comment', 'comments'],
  serial: ['serialno', 'serialnumber', 'serial', 'serno', 'sn', 'serialnumbers'],
  category: ['category', 'type', 'group', 'itemcategory', 'servicecategory'],
  taxRate: ['taxrate', 'vat', 'vatrate', 'tax', 'taxpercent', 'vatpercent'],
  quoteNumber: ['quotenumber', 'quotationnumber', 'quoteno', 'quote', 'number', 'ref', 'refno'],
  client: ['client', 'clientname', 'customer', 'customername', 'company', 'companyname', 'clientcompany', 'attnto', 'attn', 'buyer'],
  date: ['date', 'quotedate', 'quotationdate'],
}

function matchesAlias(cell: unknown, aliases: string[]): boolean {
  const key = normalizeKey(textValue(cell))
  if (!key) return false
  if (aliases.some((alias) => normalizeKey(alias) === key)) return true
  // Flexible partial header matches for verbose multi-word columns
  if (key.includes('uniterate') || key.includes('unitrate') || key.includes('unitprice')) {
    return aliases === ITEM_ALIASES.rate
  }
  if (key.includes('description') || key.includes('equipment') || key.includes('particulars')) {
    return aliases === ITEM_ALIASES.description
  }
  if (key.startsWith('size') && key.includes('inch')) {
    return aliases === ITEM_ALIASES.size
  }
  if (key.startsWith('amount')) {
    return aliases === ITEM_ALIASES.amount
  }
  return false
}

function isFooterRow(cells: unknown[]): boolean {
  if (cells.some((cell) => typeof cell === 'string' && cell.trim().startsWith('='))) return true
  const normalized = cells.map((cell) => textValue(cell).trim().toLowerCase())
  const footerLabels = new Set([
    'total', 'grand total', 'subtotal', 'sub total', 'net total', 'net total amount',
    'total amount', 'summary', 'balance due', 'amount due', 'total qty',
    'requested total quantities', 'vat amount', 'vat amount 15%', 'vat', 'tax', 'sum',
  ])
  if (normalized.some((cell) => footerLabels.has(cell))) return true
  return normalized.some((cell) =>
    /^(total|subtotal|net total|grand total|vat amount|requested total|summary)\b/i.test(cell),
  )
}

function findHeaderIndex(usable: unknown[][]): number {
  let headerIndex = 0
  let bestScore = -1
  const scanLimit = Math.min(usable.length, 45)
  for (let index = 0; index < scanLimit; index += 1) {
    const cells = usable[index]
    const score = Object.values(ITEM_ALIASES).reduce(
      (total, aliases) => total + (cells.some((cell) => matchesAlias(cell, aliases)) ? 1 : 0),
      0,
    )
    if (score > bestScore) {
      bestScore = score
      headerIndex = index
    }
    if (score >= 4) break
  }
  return bestScore >= 2 ? headerIndex : 0
}

/** True when row H+1 continues header labels from row H (e.g. "(Pass or Fail)", "(SAR)"). */
function isHeaderContinuationRow(row: unknown[]): boolean {
  const nonEmpty = row.map((c) => textValue(c)).filter(Boolean)
  if (nonEmpty.length === 0) return false
  // Continuation header rows must have no obvious equipment numbers/prices on their own
  const hasPureNumbers = nonEmpty.some((cell) => /^\d+(\.\d+)?$/.test(cell))
  if (hasPureNumbers) return false
  return nonEmpty.some((cell) =>
    /^\(.*\)$|pass\s*or\s*fail|in\s*s\.?a?\.?r\.?|inch|rating|remarks|qty/i.test(cell),
  )
}

const COMPANY_LABEL_RE =
  /^(client(?:\s*name)?|company(?:\s*name)?|customer(?:\s*name)?|buyer|vendor|entity|division|branch|attn\.?\s*to|m\/s)\s*[:\-]?\s*(.*)$/i

function cleanDetectedCompanyName(value: string): string {
  const cleaned = value.trim().replace(/^[:\-\s]+/, '').trim()
  if (!cleaned || /^(unknown client|unknown|n\/a|na|none|-+)$/i.test(cleaned)) return ''
  if (isVendorName(cleaned)) return ''
  return cleaned
}

function extractMetaFromPreHeader(
  matrix: unknown[][],
  headerIndex: number,
): ParsedEquipmentPayload['quoteMeta'] & { company?: string } {
  const usable = matrix.filter((row) => Array.isArray(row) && row.some((cell) => textValue(cell)))
  const preHeaderRows = usable.slice(0, Math.min(headerIndex || 15, 18))
  const meta: ParsedEquipmentPayload['quoteMeta'] & { company?: string } = {}

  for (let rowIdx = 0; rowIdx < preHeaderRows.length; rowIdx += 1) {
    const row = preHeaderRows[rowIdx]
    let rowHasAttn = false
    for (let col = 0; col < row.length; col += 1) {
      const cellText = textValue(row[col])
      if (!cellText) continue
      const nextText = textValue(row[col + 1])

      if (/^attn\.?\s*to\b/i.test(cellText)) {
        rowHasAttn = true
        const inline = cellText.replace(/^attn\.?\s*to\s*[:\-]?\s*/i, '').trim()
        meta.attnTo = inline || (nextText && !/^(ref|date|code)\b/i.test(nextText) ? nextText : '') || meta.attnTo
      } else if (/^ref\.?\b/i.test(cellText)) {
        const inline = cellText.replace(/^ref\.?\s*(?:no\.?)?\s*[:\-]?\s*/i, '').trim()
        const candidate = inline || nextText || ''
        if (isCompleteQuoteRef(candidate)) meta.ref = candidate
      } else if (/^location\b/i.test(cellText)) {
        const inline = cellText.replace(/^location\s*[:\-]?\s*/i, '').trim()
        meta.location = inline || nextText || meta.location
      } else if (/^project\b/i.test(cellText)) {
        const inline = cellText.replace(/^project\s*[:\-]?\s*/i, '').trim()
        meta.project = inline || nextText || meta.project
      } else if (/^code\b/i.test(cellText)) {
        const inline = cellText.replace(/^code\s*[:\-]?\s*/i, '').trim()
        meta.clientCode = inline || nextText || meta.clientCode
      } else if (/^date\b/i.test(cellText)) {
        const inline = cellText.replace(/^date\s*[:\-]?\s*/i, '').trim()
        const iso = isoDate(inline || nextText, '')
        if (iso) meta.date = iso
      }

      const companyMatch = cellText.match(COMPANY_LABEL_RE)
      if (companyMatch && !meta.company) {
        const candidate = cleanDetectedCompanyName(companyMatch[2] || nextText)
        if (candidate && !/^attn/i.test(companyMatch[1])) {
          meta.company = candidate
        }
      }
    }

    // In UIC layouts, the row immediately after `Attn To:` holds the Client Company Name in col 0
    if (rowHasAttn && !meta.company && preHeaderRows[rowIdx + 1]) {
      const candidateText = textValue(preHeaderRows[rowIdx + 1][0])
      if (
        candidateText &&
        !/^(location|project|dear\s+sir|ref|date|code)\b/i.test(candidateText) &&
        !isVendorName(candidateText)
      ) {
        const cleaned = cleanDetectedCompanyName(candidateText)
        if (cleaned) meta.company = cleaned
      }
    }
  }
  return meta
}

function extractCompanyFromMatrixHeader(
  matrix: unknown[][],
  headerIndex: number,
  sheetName?: string,
): string {
  const usable = matrix.filter((row) => Array.isArray(row) && row.some((cell) => textValue(cell)))
  const preHeaderRows = usable.slice(0, Math.min(headerIndex, 18))

  for (const row of preHeaderRows) {
    for (let col = 0; col < row.length; col += 1) {
      const cellText = textValue(row[col])
      if (!cellText) continue
      const match = cellText.match(COMPANY_LABEL_RE)
      if (!match) continue
      const inlineValue = cleanDetectedCompanyName(match[2] || '')
      if (inlineValue) return inlineValue
      for (let nextCol = col + 1; nextCol < row.length; nextCol += 1) {
        const nextValue = cleanDetectedCompanyName(textValue(row[nextCol]))
        if (nextValue) return nextValue
      }
    }
  }

  if (sheetName && !isGenericImportName(sheetName) && !isVendorName(sheetName)) {
    return sheetName.trim()
  }
  return ''
}

/**
 * Converts a raw spreadsheet/CSV matrix into records.
 * Supports multi-row headers (e.g. `Unite Rate in SR` + `(Pass or Fail)`),
 * headerless spreadsheets (heuristic detection), and preserves rows missing prices.
 */
export function rowsFromMatrix(matrix: unknown[][], detectedCompany = ''): UnknownRecord[] {
  const usable = matrix.filter((row) => Array.isArray(row) && row.some((cell) => textValue(cell)))
  if (usable.length === 0) return []

  const headerIndex = findHeaderIndex(usable)
  const headerScore = Object.values(ITEM_ALIASES).reduce(
    (total, aliases) => total + (usable[headerIndex].some((cell) => matchesAlias(cell, aliases)) ? 1 : 0),
    0,
  )

  const preMeta = extractMetaFromPreHeader(matrix, headerIndex)

  // Handle headerless spreadsheets by heuristic inference
  if (headerScore < 2) {
    const rows: UnknownRecord[] = []
    for (const cells of usable) {
      if (isFooterRow(cells)) continue
      const texts = cells.map((c) => textValue(c))
      const textCandidate = texts.find((t) => t && Number.isNaN(Number(t.replace(/,/g, ''))) && !isNonEquipmentLine(t))
      if (!textCandidate) continue
      const nums = cells
        .map((c) => parseNumeric(c))
        .filter((n) => Number.isFinite(n))
      const row: UnknownRecord = {
        description: textCandidate,
        quantity: nums.length >= 2 ? nums[0] : 1,
        rate: nums.length >= 2 ? nums[1] : (nums[0] ?? 0),
        __hasFileRate: nums.length >= 1,
      }
      if (nums.length >= 3) row.amount = nums[2]
      if (detectedCompany) row.__detectedCompany = detectedCompany
      if (Object.keys(preMeta).length > 0) row.__meta = preMeta
      rows.push(row)
    }
    return rows
  }

  let dataStart = headerIndex + 1
  let headerCells = [...usable[headerIndex]]
  if (usable[dataStart] && isHeaderContinuationRow(usable[dataStart])) {
    const nextRow = usable[dataStart]
    const maxLen = Math.max(headerCells.length, nextRow.length)
    headerCells = Array.from({ length: maxLen }, (_, idx) => {
      const top = textValue(headerCells[idx])
      const bottom = textValue(nextRow[idx])
      return [top, bottom].filter(Boolean).join(' ')
    })
    dataStart += 1
  }

  const headerKeys = headerCells.map((cell, index) => {
    const raw = textValue(cell)
    const key = normalizeKey(raw)
    if (!key) return `column${index + 1}`
    if (matchesAlias(raw, ITEM_ALIASES.rate)) return 'rate'
    if (matchesAlias(raw, ITEM_ALIASES.amount)) return 'amount'
    if (matchesAlias(raw, ITEM_ALIASES.description)) return 'description'
    if (matchesAlias(raw, ITEM_ALIASES.quantity)) return 'quantity'
    if (matchesAlias(raw, ITEM_ALIASES.size)) return 'sizeInch'
    if (matchesAlias(raw, ITEM_ALIASES.class)) return 'classRating'
    if (matchesAlias(raw, ITEM_ALIASES.remarks)) return 'remarks'
    if (matchesAlias(raw, ITEM_ALIASES.unit)) return 'unit'
    if (matchesAlias(raw, ITEM_ALIASES.sNo)) return 'sNo'
    return key
  })

  const rows: UnknownRecord[] = []
  for (let index = dataStart; index < usable.length; index += 1) {
    const cells = usable[index]
    if (isFooterRow(cells)) continue
    const row: UnknownRecord = {}
    cells.forEach((cell, columnIndex) => {
      const key = headerKeys[columnIndex] || `column${columnIndex + 1}`
      if (row[key] === undefined || textValue(row[key]) === '') {
        row[key] = cell
      }
    })
    const combinedText = Object.values(row).map((v) => textValue(v)).join(' ').trim()
    if (!combinedText || isNonEquipmentLine(combinedText)) continue
    if (detectedCompany) row.__detectedCompany = detectedCompany
    if (Object.keys(preMeta).length > 0) row.__meta = preMeta
    rows.push(row)
  }
  return rows
}

export function parseRawCsvMatrix(content: string): string[][] {
  return content
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => splitCsvLine(line))
}

export function parseCsvRows(content: string): UnknownRecord[] {
  const matrix = parseRawCsvMatrix(content)
  const usable = matrix.filter((row) => Array.isArray(row) && row.some((cell) => textValue(cell)))
  const headerIndex = usable.length > 0 ? findHeaderIndex(usable) : 0
  const detectedCompany = extractCompanyFromMatrixHeader(matrix, headerIndex)
  return rowsFromMatrix(matrix, detectedCompany)
}

function extractRowsFromJson(data: unknown): UnknownRecord[] {
  if (Array.isArray(data)) return data.filter(isRecord)
  if (!isRecord(data)) return []

  const topLevelCompany = cleanDetectedCompanyName(
    textValue(pickField(data, ['company', 'companyName', 'client', 'clientName'])),
  )

  const tagCompany = (list: UnknownRecord[]) =>
    topLevelCompany
      ? list.map((item) => (item.company || item.client ? item : { ...item, __detectedCompany: topLevelCompany }))
      : list

  const candidates = ['quotations', 'quotes', 'items', 'priceBook', 'pricebook', 'rows', 'records', 'data', 'lineItems']
  for (const key of candidates) {
    const candidate = data[key]
    if (Array.isArray(candidate)) return tagCompany(candidate.filter(isRecord))
  }

  const state = data.state
  if (isRecord(state)) {
    for (const key of candidates) {
      const candidate = state[key]
      if (Array.isArray(candidate)) return tagCompany(candidate.filter(isRecord))
    }
  }

  if ('quoteNumber' in data || 'client' in data || 'items' in data) return [data]

  const values = Object.values(data).filter(isRecord)
  if (values.length > 0 && values.some((value) => 'quoteNumber' in value || 'client' in value || 'description' in value)) {
    return tagCompany(values)
  }
  return []
}

export async function readRawWorkbookMatrices(
  bytes: Uint8Array,
): Promise<Array<{ sheetName: string; matrix: unknown[][] }>> {
  const workbook = XLSX.read(bytes, { type: 'array', cellDates: false })
  return workbook.SheetNames.map((sheetName) => {
    const sheet = workbook.Sheets[sheetName]
    const matrix = sheet
      ? XLSX.utils.sheet_to_json<unknown[]>(sheet, {
          header: 1,
          defval: '',
          blankrows: false,
          raw: true,
        })
      : []
    return { sheetName, matrix }
  })
}

async function rowsFromWorkbook(
  input: string | Uint8Array,
  type: 'string' | 'base64' | 'array',
): Promise<UnknownRecord[]> {
  const workbook = XLSX.read(input, { type })
  const rows: UnknownRecord[] = []
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet) continue
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
      blankrows: false,
      raw: true,
    })
    const usable = matrix.filter((row) => Array.isArray(row) && row.some((cell) => textValue(cell)))
    const headerIndex = usable.length > 0 ? findHeaderIndex(usable) : 0
    const metaPre = extractMetaFromPreHeader(matrix, headerIndex)
    const detectedCompany = metaPre.company || extractCompanyFromMatrixHeader(matrix, headerIndex, sheetName)
    rows.push(...rowsFromMatrix(matrix, detectedCompany))
  }
  return rows
}

async function workbookToCsvText(bytes: Uint8Array): Promise<string> {
  const workbook = XLSX.read(bytes, { type: 'array' })
  const parts: string[] = []
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet) continue
    const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false })
    if (csv.trim()) {
      parts.push(`=== Sheet: ${sheetName} ===\n${csv}`)
    }
  }
  return parts.join('\n\n')
}

interface PdfWord {
  text: string
  x: number
  y: number
  width: number
  pageNumber: number
}

interface PdfLine {
  pageNumber: number
  y: number
  text: string
  cells: string[]
  words: PdfWord[]
}

interface ExtractedPdf {
  fields: UnknownRecord
  items: UnknownRecord[]
  lines: PdfLine[]
  fullText: string
}

function splitLineCells(words: PdfWord[]): string[] {
  const cells: string[] = []
  let current = ''
  let previousEnd: number | null = null
  for (const word of [...words].sort((a, b) => a.x - b.x)) {
    const gap = previousEnd === null ? 0 : word.x - previousEnd
    if (previousEnd !== null && gap > 10 && current.trim()) {
      cells.push(current.trim())
      current = ''
    }
    current += `${current ? ' ' : ''}${word.text}`
    previousEnd = word.x + Math.max(word.width || 0, Math.max(5, word.text.length * 2.8))
  }
  if (current.trim()) cells.push(current.trim())
  return cells
}

function groupWordsIntoColumns(words: PdfWord[]): Array<{ text: string; minX: number; maxX: number; centerX: number }> {
  const sorted = [...words].sort((a, b) => a.x - b.x)
  const columns: Array<{ text: string; minX: number; maxX: number; centerX: number }> = []
  for (const w of sorted) {
    const wEnd = w.x + Math.max(w.width || 0, w.text.length * 2.8)
    const last = columns[columns.length - 1]
    if (last && w.x - last.maxX <= 11) {
      last.text = `${last.text} ${w.text}`.trim()
      last.maxX = Math.max(last.maxX, wEnd)
      last.centerX = (last.minX + last.maxX) / 2
    } else {
      columns.push({ text: w.text, minX: w.x, maxX: wEnd, centerX: (w.x + wEnd) / 2 })
    }
  }
  return columns
}

export async function extractPdfContent(bytes: Uint8Array): Promise<ExtractedPdf> {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ])
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default

  const pdf = await pdfjs.getDocument({ data: bytes }).promise
  const allWords: PdfWord[] = []
  const lines: PdfLine[] = []

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber)
    const content = await page.getTextContent()
    const pageWords: PdfWord[] = []
    for (const entry of content.items as Array<{ str?: string; transform?: number[]; width?: number }>) {
      const text = String(entry.str ?? '').trim()
      if (!text) continue
      const word: PdfWord = {
        text,
        x: entry.transform?.[4] ?? 0,
        y: entry.transform?.[5] ?? 0,
        width: Number(entry.width) || text.length * 3.2,
        pageNumber,
      }
      allWords.push(word)
      pageWords.push(word)
    }

    const groups = new Map<number, PdfWord[]>()
    for (const word of pageWords) {
      const key = Math.round(word.y / 2.5) * 2.5
      const group = groups.get(key) || []
      group.push(word)
      groups.set(key, group)
    }

    const pageLines = [...groups.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([yKey, group]) => {
        const sorted = [...group].sort((a, b) => a.x - b.x)
        return {
          pageNumber,
          y: yKey,
          text: sorted.map((word) => word.text).join(' ').trim(),
          cells: splitLineCells(sorted),
          words: sorted,
        }
      })
      .filter((line) => line.text)

    lines.push(...pageLines)
  }

  const alphaCount = allWords.reduce(
    (total, word) => total + (word.text.match(/[A-Za-z]/g)?.length || 0),
    0,
  )
  if (allWords.length === 0 || alphaCount < 12) throw new Error(SCANNED_PDF_MESSAGE)

  const fullText = lines.map((l) => l.text).join('\n')
  return { fields: {}, items: [], lines, fullText }
}

const PDF_STOP_SECTION_RE =
  /^\s*(uic\s+scope\s+of\s+work|provisions\s+by\b|terms\s*(and|&)?\s*conditions?\s*:|important\s+note\s*:|confidentiality\s*:|with\s+thanks\s*(and|&)?\s*best\s+regards)/i

function detectCanonicalPdfHeaderKey(label: string): string {
  if (matchesAlias(label, ITEM_ALIASES.rate)) return 'rate'
  if (matchesAlias(label, ITEM_ALIASES.amount)) return 'amount'
  if (matchesAlias(label, ITEM_ALIASES.description)) return 'description'
  if (matchesAlias(label, ITEM_ALIASES.quantity)) return 'quantity'
  if (matchesAlias(label, ITEM_ALIASES.size)) return 'sizeInch'
  if (matchesAlias(label, ITEM_ALIASES.class)) return 'classRating'
  if (matchesAlias(label, ITEM_ALIASES.remarks)) return 'remarks'
  if (matchesAlias(label, ITEM_ALIASES.unit)) return 'unit'
  if (matchesAlias(label, ITEM_ALIASES.sNo)) return 'sNo'
  return normalizeKey(label)
}

/**
 * Extracts structured quotation/equipment rows from any text-based PDF layout
 * using X-coordinate header column bucketing so optional blank cells (SIZE, Class,
 * Remarks) never shift subsequent Unit Rate / Amount columns left!
 */
export async function extractPdfRows(bytes: Uint8Array): Promise<UnknownRecord[]> {
  const { lines } = await extractPdfContent(bytes)
  if (lines.length === 0) throw new Error(SCANNED_PDF_MESSAGE)

  let headerIndex = -1
  let bestScore = 0
  lines.forEach((line, index) => {
    const cols = groupWordsIntoColumns(line.words)
    const score = Object.values(ITEM_ALIASES).reduce(
      (total, aliases) => total + (cols.some((col) => matchesAlias(col.text, aliases)) ? 1 : 0),
      0,
    )
    if (score > bestScore) {
      bestScore = score
      headerIndex = index
    }
  })

  // Extract metadata (Attn To, Ref, Date, Code, Location, Project, Company) from lines above the table
  let pdfDetectedCompany = ''
  const pdfMeta: ParsedEquipmentPayload['quoteMeta'] = {}
  const scanTop = headerIndex > 0 ? lines.slice(0, headerIndex) : lines.slice(0, 25)
  for (let i = 0; i < scanTop.length; i += 1) {
    const text = scanTop[i].text
    if (isVendorName(text) && !/\b(?:attn\.?\s*to|ref\.?)\s*:/i.test(text)) continue
    const attn = text.match(/\bAttn\.?\s*To\s*[:\-]?\s*(.+?)(?:\s+(?:Ref\.?|Quote|Date|Location)\b|$)/i)
    if (attn?.[1] && !pdfMeta.attnTo) {
      const cleanedAttn = attn[1].trim()
      if (!/^(ref|date)\b/i.test(cleanedAttn)) pdfMeta.attnTo = cleanedAttn
    }
    const refMatch = text.match(/\bRef\.?\s*[:\-]\s*([A-Za-z0-9\-/_]+)/i)
    if (refMatch?.[1] && !pdfMeta.ref && isCompleteQuoteRef(refMatch[1])) {
      pdfMeta.ref = refMatch[1].trim()
    }
    const dateMatch = text.match(/\bDate\s*[:\-]\s*([0-9]{1,2}[-\s/][A-Za-z0-9]{2,12}[-\s/][0-9]{2,4}|\d{4}-\d{2}-\d{2})/i)
    if (dateMatch?.[1] && !pdfMeta.date) {
      const parsedIso = isoDate(dateMatch[1].trim(), '')
      if (parsedIso) pdfMeta.date = parsedIso
    }
    const codeMatch = text.match(/\bCode\s*[:\-]\s*([A-Za-z0-9\-_/]+)/i)
    if (codeMatch?.[1] && !pdfMeta.clientCode) pdfMeta.clientCode = codeMatch[1].trim()
    const locMatch = text.match(/\bLocation\s*[:\-]\s*(.+?)(?:\s{2,}|\s+(?:Ref\.?|Date|Code|Currency)\b|$)/i)
    if (locMatch?.[1] && !pdfMeta.location) pdfMeta.location = locMatch[1].trim()
    const projMatch = text.match(/\bProject\s*[:\-]\s*(.+)$/i)
    if (projMatch?.[1] && !pdfMeta.project) pdfMeta.project = projMatch[1].trim()
    const headingMatch = text.match(/^QUOTATION\s+FOR\s+(.+)$/i)
    if (headingMatch?.[1] && !(pdfMeta as Record<string, unknown>).serviceHeading) {
      ;(pdfMeta as Record<string, unknown>).serviceHeading = headingMatch[1].trim()
    }

    const companyMatch = text.match(COMPANY_LABEL_RE)
    if (companyMatch?.[2] && !pdfDetectedCompany && !/^attn/i.test(companyMatch[1])) {
      const candidate = cleanDetectedCompanyName(
        companyMatch[2].split(/\s{2,}|\s+(?:Ref|Quote|Date|PO|Code)\b/i)[0] || '',
      )
      if (candidate) pdfDetectedCompany = candidate
    }

    // In UIC PDFs, the client company name typically sits directly beneath the `Attn To:` line
    if (/\bAttn\.?\s*To\s*:/i.test(text) && !pdfDetectedCompany && scanTop[i + 1]) {
      const nextCells = scanTop[i + 1].cells
      const leftCell = (nextCells[0] || scanTop[i + 1].text || '').split(/\b(?:Date|Ref\.?)\s*:/i)[0].trim()
      if (
        leftCell &&
        !/^(location|project|dear\s+sir|quotation\s+for|terms|ref\.?|date)\b/i.test(leftCell) &&
        !isVendorName(leftCell)
      ) {
        const candidate = cleanDetectedCompanyName(leftCell)
        if (candidate) pdfDetectedCompany = candidate
      }
    }
  }

  const rows: UnknownRecord[] = []

  if (bestScore >= 2 && headerIndex >= 0) {
    const headerLine = lines[headerIndex]
    const baseColumns = groupWordsIntoColumns(headerLine.words)

    // Check if the line directly below the header (same page, <= 18pt below) has continuation labels like "(Pass or Fail)"
    let dataStartIndex = headerIndex + 1
    const subLine = lines[headerIndex + 1]
    if (
      subLine &&
      subLine.pageNumber === headerLine.pageNumber &&
      Math.abs(headerLine.y - subLine.y) <= 18 &&
      isHeaderContinuationRow(subLine.cells)
    ) {
      const subCols = groupWordsIntoColumns(subLine.words)
      for (const sc of subCols) {
        const nearest = baseColumns.reduce((best, cur) =>
          Math.abs(cur.centerX - sc.centerX) < Math.abs(best.centerX - sc.centerX) ? cur : best,
        )
        if (nearest && Math.abs(nearest.centerX - sc.centerX) < 60) {
          nearest.text = `${nearest.text} ${sc.text}`.trim()
        }
      }
      dataStartIndex += 1
    }

    // Build non-overlapping X-intervals for each header column
    const columnDefs = baseColumns
      .sort((a, b) => a.minX - b.minX)
      .map((col, idx, arr) => {
        const prev = arr[idx - 1]
        const next = arr[idx + 1]
        const leftBound = prev ? (prev.maxX + col.minX) / 2 : -Infinity
        const rightBound = next ? (col.maxX + next.minX) / 2 : Infinity
        return {
          key: detectCanonicalPdfHeaderKey(col.text) || `column${idx + 1}`,
          leftBound,
          rightBound,
          centerX: col.centerX,
        }
      })

    const bucketPdfWords = (words: PdfWord[]): Record<string, string> => {
      const vals: Record<string, string> = {}
      for (const word of words) {
        const wCenter = word.x + (word.width || 0) / 2
        let colDef = columnDefs.find((c) => wCenter >= c.leftBound && wCenter < c.rightBound)
        if (!colDef) {
          colDef = columnDefs.reduce((best, cur) =>
            Math.abs(cur.centerX - wCenter) < Math.abs(best.centerX - wCenter) ? cur : best,
          )
        }
        if (colDef) {
          vals[colDef.key] = vals[colDef.key] ? `${vals[colDef.key]} ${word.text}` : word.text
        }
      }
      return vals
    }

    let inStoppedSection = false
    const pendingTopDesc: string[] = []
    const pendingTopRemarks: string[] = []

    for (let i = dataStartIndex; i < lines.length; i += 1) {
      const line = lines[i]

      // If another page repeats the exact table header, resume and skip the header line
      const lineCols = groupWordsIntoColumns(line.words)
      const headerRepeatScore = Object.values(ITEM_ALIASES).reduce(
        (total, aliases) => total + (lineCols.some((col) => matchesAlias(col.text, aliases)) ? 1 : 0),
        0,
      )
      if (headerRepeatScore >= 3) {
        inStoppedSection = false
        pendingTopDesc.length = 0
        pendingTopRemarks.length = 0
        continue
      }

      if (PDF_STOP_SECTION_RE.test(line.text)) {
        inStoppedSection = true
        continue
      }
      if (inStoppedSection) continue
      if (isFooterRow(line.cells) || isNonEquipmentLine(line.text)) continue

      const rowValues = bucketPdfWords(line.words)
      const hasDesc = Boolean(rowValues.description?.trim())
      const hasSNo = Boolean(rowValues.sNo?.trim())
      const hasQty = Boolean(rowValues.quantity?.trim())
      const hasRate = Boolean(rowValues.rate?.trim())
      const hasAmount = Boolean(rowValues.amount?.trim())
      const hasRemarks = Boolean(rowValues.remarks?.trim())
      const hasNumericCell = hasSNo || hasQty || hasRate || hasAmount

      // Description-only line (no S No / Qty / Rate / Amount)
      if (!hasNumericCell && (hasDesc || hasRemarks)) {
        // Look ahead to check if the next line holds vertically centered numbers WITHOUT description text
        let nextIsCenteredNumbers = false
        for (let look = i + 1; look < Math.min(i + 3, lines.length); look += 1) {
          const nextLine = lines[look]
          if (nextLine.pageNumber !== line.pageNumber || line.y - nextLine.y > 22) break
          if (PDF_STOP_SECTION_RE.test(nextLine.text) || isFooterRow(nextLine.cells)) break
          const nextVals = bucketPdfWords(nextLine.words)
          const nextHasNum = Boolean(
            nextVals.sNo?.trim() || nextVals.quantity?.trim() || nextVals.rate?.trim() || nextVals.amount?.trim(),
          )
          const nextHasDesc = Boolean(nextVals.description?.trim())
          if (nextHasNum && !nextHasDesc) {
            nextIsCenteredNumbers = true
            break
          }
          if (nextHasNum) break
        }

        if (nextIsCenteredNumbers || rows.length === 0) {
          if (hasDesc) pendingTopDesc.push(rowValues.description.trim())
          if (hasRemarks) pendingTopRemarks.push(rowValues.remarks.trim())
          continue
        }

        const prev = rows[rows.length - 1]
        if (hasDesc) {
          prev.description = `${String(prev.description || '').trim()} ${rowValues.description.trim()}`.trim()
        }
        if (hasRemarks) {
          prev.remarks = `${String(prev.remarks || '').trim()} ${rowValues.remarks.trim()}`.trim()
        }
        continue
      }

      if (!hasDesc && !hasRate && !hasAmount && !hasQty && pendingTopDesc.length === 0) continue

      const combinedDesc = [...pendingTopDesc, rowValues.description?.trim() || ''].filter(Boolean).join(' ').trim()
      const combinedRemarks = [...pendingTopRemarks, rowValues.remarks?.trim() || ''].filter(Boolean).join(' ').trim()
      pendingTopDesc.length = 0
      pendingTopRemarks.length = 0

      const row: UnknownRecord = {
        ...rowValues,
        ...(combinedDesc ? { description: combinedDesc } : {}),
        ...(combinedRemarks ? { remarks: combinedRemarks } : {}),
      }
      if (pdfDetectedCompany) row.__detectedCompany = pdfDetectedCompany
      if (Object.keys(pdfMeta).length > 0) row.__meta = pdfMeta
      rows.push(row)
    }
  }

  // Fallback for unstructured / borderless text PDFs
  if (rows.length === 0) {
    const draft: UnknownRecord = {}
    const fieldAliases: Array<[string, string[]]> = [
      ['quoteNumber', ITEM_ALIASES.quoteNumber],
      ['client', ITEM_ALIASES.client],
      ['date', ITEM_ALIASES.date],
      ['ref', ['ref', 'reference']],
      ['project', ['project']],
      ['location', ['location']],
      ['title', ['title', 'subject']],
    ]
    for (const line of lines) {
      const separator = line.text.indexOf(':')
      if (separator <= 0) continue
      const key = normalizeKey(line.text.slice(0, separator))
      const value = line.text.slice(separator + 1).trim()
      const field = fieldAliases.find(([, aliases]) =>
        aliases.some((alias) => normalizeKey(alias) === key),
      )
      if (field && value && !isVendorName(value)) draft[field[0]] = value
    }

    for (const line of lines) {
      if (isFooterRow(line.cells) || isNonEquipmentLine(line.text)) continue
      const numbers = line.text.match(/-?\d+(?:[.,]\d+)*/g) || []
      if (numbers.length < 1) continue
      const words = line.text.replace(/[^\w\s]/g, ' ').trim().split(/\s+/).filter(Boolean).length
      if (words < 2) continue

      const serialMatch = line.text.match(/(?:S\/N|Serial\s*No\.?|Serial)[\s:#-]*([A-Za-z0-9-]+)/i)
      const sizeMatch = line.text.match(/(\d+(?:\.\d+)?)\s*(?:"|inch|inches)\b/i)
      const classMatch = line.text.match(/\bClass\s*([A-Za-z0-9]+)/i)
      const qty = parseNumeric(numbers[0])
      const rate = numbers.length > 1 ? parseNumeric(numbers[1]) : NaN
      const amount = numbers.length > 2 ? parseNumeric(numbers[2]) : NaN
      const description = line.text
        .replace(numbers[0] || '', '')
        .replace(/\s+/g, ' ')
        .trim() || line.text.trim()
      if (isNonEquipmentLine(description)) continue

      rows.push({
        description,
        quantity: Number.isFinite(qty) ? qty : 1,
        rate: Number.isFinite(rate) ? rate : 0,
        __hasFileRate: Number.isFinite(rate),
        amount: Number.isFinite(amount) ? amount : undefined,
        sizeInch: sizeMatch ? sizeMatch[1] : '',
        classRating: classMatch ? classMatch[1] : '',
        serialNo: serialMatch ? serialMatch[1] : '',
        ...(pdfDetectedCompany ? { __detectedCompany: pdfDetectedCompany } : {}),
        ...(Object.keys(pdfMeta).length > 0 ? { __meta: pdfMeta } : {}),
      })
    }

    if (rows.length > 0) {
      draft.items = rows
      if (pdfDetectedCompany && !draft.client) draft.client = pdfDetectedCompany
    }
    if (Object.keys(draft).length === 0) throw new Error(SCANNED_PDF_MESSAGE)
    return [draft]
  }

  return rows
}

export async function readBytes(source: ImportSource): Promise<Uint8Array> {
  if (source.kind === 'file') return new Uint8Array(await source.file.arrayBuffer())
  const api = window.electronAPI
  if (!api?.readFileBase64) throw new Error('Binary file reading is not available in this runtime')
  const base64 = await api.readFileBase64(source.path)
  if (!base64) throw new Error('Could not read the selected file')
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export async function readTextSource(source: ImportSource): Promise<string> {
  if (source.kind === 'file') return await source.file.text()
  const api = window.electronAPI
  if (!api?.readFile) throw new Error('File reading is not available in this runtime')
  const result = await api.readFile(source.path)
  if (result === null) throw new Error('Could not read the selected file')
  return result
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

/** Reads one import source into loose row objects. */
export async function readQuotationImportRows(source: ImportSource): Promise<UnknownRecord[]> {
  const extension = extensionOf(source.name)

  if (extension === 'json') {
    const content = await readTextSource(source)
    return extractRowsFromJson(JSON.parse(content.replace(/^\uFEFF/, '')))
  }

  if (extension === 'csv' || extension === 'txt') {
    const content = await readTextSource(source)
    return parseCsvRows(content)
  }

  if (extension === 'xlsx' || extension === 'xls') {
    return rowsFromWorkbook(await readBytes(source), 'array')
  }

  if (extension === 'pdf') return extractPdfRows(await readBytes(source))

  throw new Error(`Unsupported file type: .${extension || '?'}`)
}

export interface ImportGroup {
  source: ImportSource
  rows: UnknownRecord[]
  clientName: string
  quoteNumber?: string
}

/**
 * Infers the Company Name for an imported file, prioritizing the cleaned filename
 * when non-generic, and falling back to explicit non-vendor header fields.
 */
export function inferClientName(source: ImportSource, rows: UnknownRecord[]): string {
  const parsedFile = parseQuoteAndClientFromFileName(source.name)
  const fromFileName = parsedFile.clientName
  if (fromFileName && !isGenericImportName(fromFileName) && !isVendorName(fromFileName)) {
    return fromFileName
  }
  for (const row of rows) {
    for (const alias of ITEM_ALIASES.client) {
      const value = stripLeadingQuotePrefix(textValue(pickField(row, [alias])), parsedFile.quoteNumber)
      if (value && !/^(unknown client|unknown|n\/a|-)$/i.test(value) && !isVendorName(value)) {
        return value
      }
    }
    const detected = stripLeadingQuotePrefix(textValue(row.__detectedCompany), parsedFile.quoteNumber)
    if (detected && !isVendorName(detected)) return detected
  }
  return fromFileName || ''
}

/** Reads several files in one pass, keeping each file's rows grouped with its own client/company. */
export async function readImportSources(
  sources: ImportSource[],
): Promise<{ rows: UnknownRecord[]; groups: ImportGroup[]; errors: string[]; files: string[] }> {
  const rows: UnknownRecord[] = []
  const groups: ImportGroup[] = []
  const errors: string[] = []
  const files: string[] = []
  for (const source of sources) {
    try {
      const parsed = await readQuotationImportRows(source)
      const parsedFile = parseQuoteAndClientFromFileName(source.name)
      const firstRow = parsed[0]
      const metaRef = firstRow && isRecord(firstRow.__meta) ? textValue(firstRow.__meta.ref) : ''
      const rowQuote = firstRow ? textValue(pickField(firstRow, ITEM_ALIASES.quoteNumber)) : ''
      const quoteNumber =
        (isCompleteQuoteRef(metaRef) ? metaRef : '') ||
        (isCompleteQuoteRef(rowQuote) ? rowQuote : '') ||
        parsedFile.quoteNumber
      rows.push(...parsed)
      files.push(source.name)
      groups.push({
        source,
        rows: parsed,
        clientName: stripLeadingQuotePrefix(inferClientName(source, parsed), quoteNumber),
        quoteNumber,
      })
    } catch (error) {
      errors.push(`${source.name}: ${error instanceof Error ? error.message : 'Could not read file'}`)
    }
  }
  return { rows, groups, errors, files }
}

export function importedHeaderPreview(rows: UnknownRecord[]): string[] {
  const headers = new Set<string>()
  for (const row of rows.slice(0, 5)) {
    for (const key of Object.keys(row)) {
      if (key && key !== 'items' && !key.startsWith('column') && !key.startsWith('__')) {
        headers.add(key)
      }
    }
  }
  return [...headers]
}

/** Maps any flexible row into an editable quotation line item (preserving missing rates cleanly). */
export function mapFlexibleItem(row: UnknownRecord, index = 0): QuotationItem | null {
  if (!isRecord(row)) return null
  const rawDescription = textValue(pickField(row, ITEM_ALIASES.description))
  const serialFromText = rawDescription.match(/(?:S\/N|Serial\s*No\.?|Serial)[\s:#-]*([A-Za-z0-9-]+)/i)
  const serialNo = textValue(pickField(row, ITEM_ALIASES.serial)) || (serialFromText ? serialFromText[1] : '')
  let description = rawDescription
  if (serialNo && !description.toLowerCase().includes('s/n')) {
    description = `${description} S/N: ${serialNo}`.trim()
  }
  if (!description || isNonEquipmentLine(description)) return null

  const quantity = parseNumeric(pickField(row, ITEM_ALIASES.quantity))
  const rate = parseNumeric(pickField(row, ITEM_ALIASES.rate))
  const amount = parseNumeric(pickField(row, ITEM_ALIASES.amount))
  const sNo = parseNumeric(pickField(row, ITEM_ALIASES.sNo))
  const taxRate = parseNumeric(pickField(row, ITEM_ALIASES.taxRate))
  const safeQuantity = Number.isFinite(quantity) && quantity > 0 ? quantity : 1
  const hasExplicitRate = Number.isFinite(rate)
  const safeRate = hasExplicitRate
    ? Math.max(0, rate)
    : Number.isFinite(amount) && amount > 0
      ? Math.max(0, amount / safeQuantity)
      : 0

  return {
    id: textValue(pickField(row, ['id', 'itemid']), generateId()) || generateId(),
    description,
    quantity: safeQuantity,
    unit: textValue(pickField(row, ITEM_ALIASES.unit), 'PCS') || 'PCS',
    rate: safeRate,
    amount: Number.isFinite(amount) ? Math.max(0, amount) : safeQuantity * safeRate,
    taxRate: Number.isFinite(taxRate) ? taxRate : 15,
    taxAmount: Number.isFinite(taxRate) ? (safeQuantity * safeRate * taxRate) / 100 : undefined,
    sizeInch: textValue(pickField(row, ITEM_ALIASES.size)),
    classRating: textValue(pickField(row, ITEM_ALIASES.class)),
    remarks: textValue(pickField(row, ITEM_ALIASES.remarks)),
    serialNo: serialNo || undefined,
    sNo: Number.isFinite(sNo) ? sNo : index + 1,
    rateSource: hasExplicitRate || (Number.isFinite(amount) && amount > 0) ? 'file' : 'manual',
  }
}

export interface PriceBookParsedSource {
  source: ImportSource
  rows: UnknownRecord[]
  detectedCompany: string
}

/** Infers a company name for Price Book imports using filename first (unless generic), then row columns/headers. */
export function inferPriceBookCompany(source: ImportSource, rows: UnknownRecord[]): string {
  const fromFile = clientNameFromFileName(source.name)
  if (fromFile && !isGenericImportName(fromFile) && !isVendorName(fromFile)) {
    return fromFile
  }
  for (const row of rows) {
    const explicit = cleanDetectedCompanyName(
      textValue(pickField(row, [...ITEM_ALIASES.client, '__detectedCompany'])),
    )
    if (explicit) return explicit
  }
  return ''
}

/** Reads one Excel/CSV/PDF/JSON source for Price Book import and flattens nested items while preserving company tags. */
export async function readPriceBookSource(source: ImportSource): Promise<PriceBookParsedSource> {
  const rawRows = await readQuotationImportRows(source)
  const flattened: UnknownRecord[] = []

  for (const row of rawRows) {
    const parentCompany = cleanDetectedCompanyName(
      textValue(pickField(row, [...ITEM_ALIASES.client, '__detectedCompany'])),
    )
    const nested = Array.isArray(row.items) ? row.items : null
    if (nested && nested.length > 0) {
      for (const entry of nested) {
        if (!isRecord(entry)) continue
        flattened.push(
          parentCompany && !entry.company && !entry.client && !entry.__detectedCompany
            ? { ...entry, __detectedCompany: parentCompany }
            : entry,
        )
      }
    } else {
      flattened.push(row)
    }
  }

  const detectedCompany = inferPriceBookCompany(source, flattened)
  const taggedRows = detectedCompany
    ? flattened.map((row) =>
        row.company || row.client || row.__detectedCompany
          ? row
          : { ...row, __detectedCompany: detectedCompany },
      )
    : flattened

  return { source, rows: taggedRows, detectedCompany }
}

/** Maps flexible equipment columns onto canonical price book fields. */
export function mapFlexiblePriceBookRow(row: UnknownRecord): UnknownRecord {
  const item = mapFlexibleItem(row)
  if (!item) return {}
  const extras = [
    item.sizeInch ? `Size ${item.sizeInch}` : '',
    item.classRating ? `Class ${item.classRating}` : '',
    item.serialNo ? `S/N ${item.serialNo}` : '',
  ]
    .filter(Boolean)
    .join(' | ')
  const detectedCompany = cleanDetectedCompanyName(
    textValue(pickField(row, [...ITEM_ALIASES.client, '__detectedCompany'])),
  )
  const companyId = textValue(pickField(row, ['companyid']))
  const rawRate = parseNumeric(pickField(row, ITEM_ALIASES.rate))
  const rawAmount = parseNumeric(pickField(row, ITEM_ALIASES.amount))
  const hasParsedRate = Number.isFinite(rawRate) || (Number.isFinite(rawAmount) && rawAmount > 0)
  return {
    description: item.description.replace(/\s+S\/N:.*$/i, '').trim() || item.description,
    category: textValue(pickField(row, ITEM_ALIASES.category), 'Other') || 'Other',
    unit: item.unit,
    rate: hasParsedRate ? item.rate : '',
    taxRate: item.taxRate ?? 15,
    serviceRef: extras || textValue(pickField(row, ['serviceref', 'hsncode', 'code'])),
    ...(detectedCompany ? { company: detectedCompany } : {}),
    ...(companyId ? { companyId } : {}),
  }
}

/**
 * Deterministic preview parser that converts a file into preview rows + flagged rows
 * without discarding rows that simply lack prices.
 */
export async function parseEquipmentFile(
  source: ImportSource,
  _mode: 'quotation' | 'pricebook' = 'quotation',
): Promise<ParsedEquipmentPayload> {
  const warnings: string[] = []
  let rawRows: UnknownRecord[] = []
  try {
    rawRows = await readQuotationImportRows(source)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not parse file'
    if (message === SCANNED_PDF_MESSAGE) {
      return {
        items: [],
        flagged: [],
        detectedCompanyName: clientNameFromFileName(source.name),
        quoteMeta: {},
        warnings: [message],
        isScannedPdf: true,
      }
    }
    throw err
  }

  const flattened: UnknownRecord[] = []
  let quoteMeta: ParsedEquipmentPayload['quoteMeta'] = {}

  for (const row of rawRows) {
    if (isRecord(row.__meta)) {
      quoteMeta = {
        ...quoteMeta,
        ...(row.__meta as ParsedEquipmentPayload['quoteMeta']),
      }
    }
    if (!quoteMeta.attnTo && textValue(row.attnTo)) quoteMeta.attnTo = textValue(row.attnTo)
    if (!quoteMeta.ref && textValue(row.ref)) quoteMeta.ref = textValue(row.ref)
    if (!quoteMeta.location && textValue(row.location)) quoteMeta.location = textValue(row.location)
    if (!quoteMeta.project && textValue(row.project)) quoteMeta.project = textValue(row.project)

    const nested = Array.isArray(row.items) ? row.items : null
    if (nested && nested.length > 0) {
      for (const entry of nested) {
        if (isRecord(entry)) flattened.push(entry)
      }
    } else {
      flattened.push(row)
    }
  }

  const parsedFile = parseQuoteAndClientFromFileName(source.name)
  if (!quoteMeta.ref || !isCompleteQuoteRef(quoteMeta.ref)) {
    quoteMeta.ref = parsedFile.quoteNumber || undefined
  }

  const rawCompany = inferPriceBookCompany(source, flattened) || inferClientName(source, flattened)
  const detectedCompanyName = stripLeadingQuotePrefix(rawCompany, quoteMeta.ref || parsedFile.quoteNumber)

  const items: ParsedImportRow[] = []
  const flagged: FlaggedImportRow[] = []

  flattened.forEach((row, idx) => {
    const mapped = mapFlexibleItem(row, items.length)
    const rawText = Object.entries(row)
      .filter(([k]) => !k.startsWith('__'))
      .map(([, v]) => textValue(v))
      .filter(Boolean)
      .join(' | ')

    if (!mapped) {
      if (rawText) {
        flagged.push({
          id: generateId(),
          rowIndex: idx + 1,
          rawText,
          reason: 'Could not identify equipment description (may be header/note row)',
          description: textValue(pickField(row, ITEM_ALIASES.description)) || rawText.slice(0, 100),
          quantity: Math.max(1, parseNumeric(pickField(row, ITEM_ALIASES.quantity)) || 1),
          unit: textValue(pickField(row, ITEM_ALIASES.unit), 'PCS') || 'PCS',
          rate: Math.max(0, parseNumeric(pickField(row, ITEM_ALIASES.rate)) || 0),
          sizeInch: textValue(pickField(row, ITEM_ALIASES.size)),
          classRating: textValue(pickField(row, ITEM_ALIASES.class)),
          remarks: textValue(pickField(row, ITEM_ALIASES.remarks)),
          companyName: cleanDetectedCompanyName(textValue(pickField(row, [...ITEM_ALIASES.client, '__detectedCompany']))) || detectedCompanyName,
          raw: row,
        })
      }
      return
    }

    const rawRate = parseNumeric(pickField(row, ITEM_ALIASES.rate))
    const rawAmount = parseNumeric(pickField(row, ITEM_ALIASES.amount))
    const hasFileRate =
      (Number.isFinite(rawRate) && rawRate > 0) ||
      (Number.isFinite(rawAmount) && rawAmount > 0) ||
      (row.__hasFileRate === true && mapped.rate > 0)

    const rowCompany =
      cleanDetectedCompanyName(
        textValue(pickField(row, [...ITEM_ALIASES.client, '__detectedCompany'])),
      ) || detectedCompanyName

    items.push({
      id: mapped.id,
      include: true,
      sNo: items.length + 1,
      description: mapped.description,
      sizeInch: mapped.sizeInch || '',
      classRating: mapped.classRating || '',
      quantity: mapped.quantity,
      unit: mapped.unit || 'PCS',
      rate: hasFileRate ? mapped.rate : 0,
      amount: hasFileRate ? mapped.quantity * mapped.rate : 0,
      hasFileRate,
      rateSource: hasFileRate ? 'file' : 'manual',
      remarks: mapped.remarks || '',
      serialNo: mapped.serialNo,
      category: textValue(pickField(row, ITEM_ALIASES.category), 'Other') || 'Other',
      companyName: rowCompany,
      taxRate: mapped.taxRate ?? 15,
      raw: row,
    })
  })

  const isValveDoc =
    items.some((it) => Boolean(it.sizeInch || it.classRating)) ||
    /valve|hydro/i.test(source.name)

  quoteMeta.quoteType = isValveDoc ? 'valve' : 'standard'

  if (items.length === 0) {
    warnings.push('No structured items found deterministically. Use "Smart Parse with AI" for unstructured layouts.')
  }

  return {
    items,
    flagged,
    detectedCompanyName,
    quoteMeta,
    warnings,
    usedAI: false,
  }
}

/**
 * Calls server-side `/api/parse-equipment` powered by Gemini to extract messy
 * Excel, CSV, or PDF (including scanned PDF) equipment lists & prices.
 */
export async function parseEquipmentWithAI(
  source: ImportSource,
  mode: 'quotation' | 'pricebook' = 'quotation',
): Promise<ParsedEquipmentPayload> {
  const ext = extensionOf(source.name)
  let fileBase64: string | undefined
  let mimeType: string | undefined
  let extractedText: string | undefined

  if (ext === 'pdf') {
    const bytes = await readBytes(source)
    fileBase64 = uint8ToBase64(bytes)
    mimeType = 'application/pdf'
    try {
      const pdf = await extractPdfContent(bytes)
      extractedText = pdf.fullText
    } catch {
      // Scanned PDF: rely on multimodal inlineData
    }
  } else if (ext === 'xlsx' || ext === 'xls') {
    const bytes = await readBytes(source)
    extractedText = await workbookToCsvText(bytes)
  } else {
    extractedText = await readTextSource(source)
  }

  const configuredBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim()
  const parseEndpoint = configuredBase
    ? `${configuredBase.replace(/\/+$/, '')}/api/parse-equipment`
    : typeof window !== 'undefined' && window.location?.protocol === 'file:'
      ? ''
      : '/api/parse-equipment'

  if (!parseEndpoint) {
    throw new Error(
      'AI file parsing requires a connected QuoteFlow AI server when running offline in standalone desktop mode. Deterministic Excel/CSV/PDF parsing remains available offline.',
    )
  }

  const response = await fetch(parseEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName: source.name,
      mimeType,
      fileBase64,
      extractedText,
      mode,
      modelMode: 'auto',
    }),
  })

  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error((data && data.error) || `AI parse failed (${response.status})`)
  }

  const fileCompany = clientNameFromFileName(source.name)
  const rawCompany = cleanDetectedCompanyName(String(data.companyName || ''))
  const detectedCompanyName =
    rawCompany && !isGenericImportName(rawCompany)
      ? rawCompany
      : !isGenericImportName(fileCompany)
        ? fileCompany
        : ''

  const rawItems = Array.isArray(data.items) ? data.items : []
  const items: ParsedImportRow[] = rawItems
    .filter((it: unknown): it is UnknownRecord => isRecord(it) && Boolean(textValue(it.description)))
    .map((it: UnknownRecord, idx: number) => {
      const qty = Math.max(1, parseNumeric(it.quantity) || 1)
      const rate = Math.max(0, parseNumeric(it.rate) || 0)
      const hasFileRate = Boolean(it.hasFileRate) && rate > 0
      const rowCompany = cleanDetectedCompanyName(textValue(it.companyName)) || detectedCompanyName
      return {
        id: generateId(),
        include: true,
        sNo: Number.isFinite(Number(it.sNo)) ? Number(it.sNo) : idx + 1,
        description: textValue(it.description),
        sizeInch: textValue(it.sizeInch),
        classRating: textValue(it.classRating),
        quantity: qty,
        unit: textValue(it.unit, 'PCS') || 'PCS',
        rate: hasFileRate ? rate : 0,
        amount: hasFileRate ? qty * rate : 0,
        hasFileRate,
        rateSource: hasFileRate ? 'file' : 'manual',
        remarks: textValue(it.remarks),
        serialNo: textValue(it.serialNo) || undefined,
        category: textValue(it.category, 'Other') || 'Other',
        companyName: rowCompany,
        taxRate: 15,
      }
    })

  return {
    items,
    flagged: [],
    detectedCompanyName,
    quoteMeta: {
      attnTo: textValue(data.attnTo) || undefined,
      ref: textValue(data.ref) || undefined,
      date: textValue(data.date) || undefined,
      location: textValue(data.location) || undefined,
      project: textValue(data.project) || undefined,
      quoteType: data.quoteType === 'valve' ? 'valve' : 'standard',
    },
    warnings: Array.isArray(data.warnings) ? data.warnings.map(String) : [],
    usedAI: true,
  }
}

function mapClient(value: unknown, row: UnknownRecord, overrideName?: string): Client {
  const source = isRecord(value) ? value : {}
  const companyRaw =
    (overrideName && !/^(unknown client|unknown|n\/a|-)$/i.test(overrideName) && !isVendorName(overrideName)
      ? overrideName
      : '') ||
    cleanDetectedCompanyName(textValue(pickField(source, ['company', 'companyName']))) ||
    cleanDetectedCompanyName(textValue(pickField(row, ['clientCompany', 'company', '__detectedCompany']))) ||
    ''
  const attnRaw =
    textValue(pickField(source, ['name', 'contactPerson', 'attnTo'])) ||
    textValue(pickField(row, ['attnTo', 'contactPerson', 'clientName'])) ||
    ''
  const idSeed = companyRaw || attnRaw || 'company'
  return {
    id:
      textValue(pickField(source, ['id', 'clientId'])) ||
      `client-${idSeed.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`,
    name: isVendorName(attnRaw) ? '' : attnRaw,
    email: textValue(pickField(source, ['email', 'clientEmail']) || pickField(row, ['clientEmail', 'email'])),
    phone: textValue(pickField(source, ['phone', 'clientPhone']) || pickField(row, ['clientPhone', 'phone'])),
    address: textValue(pickField(source, ['address', 'clientAddress']) || pickField(row, ['clientAddress', 'address'])),
    vatNumber: textValue(pickField(source, ['vatNumber', 'vat', 'taxNumber']) || pickField(row, ['clientVatNumber', 'vatNumber'])),
    company: companyRaw,
    contactPerson: isVendorName(attnRaw) ? '' : attnRaw,
  }
}

/** Converts one loose imported row into a complete, renderable Quotation. */
export function normalizeImportedQuotation(
  raw: unknown,
  options: { settings: Settings; index?: number; now?: Date; clientName?: string } | undefined,
): Quotation | null {
  if (!isRecord(raw)) return null

  const row = raw
  const settings = options?.settings
  const index = options?.index ?? 0
  const now = options?.now ?? new Date()
  const createdAt = now.toISOString()
  const today = createdAt.slice(0, 10)
  const defaultTaxRate = settings && Number.isFinite(settings.defaults.taxRate)
    ? settings.defaults.taxRate
    : 15

  const rawItems = pickField(row, ['items', 'lineItems', 'quotationItems'])
  const items: QuotationItem[] = Array.isArray(rawItems)
    ? rawItems.map((item, itemIndex) => mapFlexibleItem(isRecord(item) ? item : {}, itemIndex)).filter((item): item is QuotationItem => item !== null)
    : []

  const inlineItem = mapFlexibleItem(row, 0)
  if (items.length === 0 && inlineItem) items.push(inlineItem)

  const type: Quotation['type'] =
    textValue(pickField(row, ['type'])).toLowerCase() === 'valve' ||
    /hydro/i.test(textValue(pickField(row, ['pdfHeading', 'title', 'subject']))) ||
    items.some((it) => Boolean(it.sizeInch || it.classRating))
      ? 'valve'
      : 'standard'
  const quoteNumber =
    textValue(pickField(row, ITEM_ALIASES.quoteNumber)) ||
    `IMP-${today.replace(/-/g, '')}-${String(index + 1).padStart(4, '0')}`
  const client = mapClient(pickField(row, ['client', 'customer']), row, options?.clientName)

  const subtotalRaw = parseNumeric(pickField(row, ['subtotal', 'subTotal', 'netAmount']))
  const taxRaw = parseNumeric(pickField(row, ['tax', 'vatAmount', 'taxAmount']))
  const totalRaw = parseNumeric(pickField(row, ['total', 'grandTotal', 'netTotal']))

  const computedSubtotal = items.reduce((sum, item) => sum + item.quantity * item.rate, 0)
  const subtotal = Number.isFinite(subtotalRaw)
    ? subtotalRaw
    : computedSubtotal || (Number.isFinite(totalRaw) ? totalRaw / (1 + defaultTaxRate / 100) : 0)
  const tax = Number.isFinite(taxRaw)
    ? taxRaw
    : (Number.isFinite(totalRaw) ? totalRaw - subtotal : (subtotal * defaultTaxRate) / 100)
  const total = Number.isFinite(totalRaw) ? totalRaw : subtotal + tax

  const vatRaw = parseNumeric(pickField(row, ['vat', 'vatRate', 'taxRate', 'tax']))
  const vat = Number.isFinite(vatRaw) && vatRaw > 0 ? vatRaw : defaultTaxRate
  const scopeOfWork = pickField(row, ['scopeOfWork', 'scope'])
  const clientProvisions = pickField(row, ['clientProvisions', 'provisions'])
  const annexurePages = pickField(row, ['annexurePages', 'annexures'])
  const signatureOption = textValue(pickField(row, ['signatureOption'])).toLowerCase()

  return {
    id: textValue(pickField(row, ['id', 'quoteId']), generateId()) || generateId(),
    type,
    quoteNumber,
    date: isoDate(pickField(row, ITEM_ALIASES.date), today),
    client,
    items,
    subtotal,
    tax: Number.isFinite(tax) ? tax : 0,
    total: Number.isFinite(total) ? total : subtotal,
    status: asStatus(pickField(row, ['status'])),
    notes: textValue(pickField(row, ['notes', 'note'])),
    terms: textValue(pickField(row, ['terms', 'paymentTerms']), settings?.defaults.paymentTerms || 'Net 30'),
    createdAt: `${isoDate(pickField(row, ['createdAt']), today)}T00:00:00.000Z`,
    updatedAt: createdAt,
    serialNumber: textValue(pickField(row, ['serialNumber', 'serialNo'])),
    annexurePages: Array.isArray(annexurePages)
      ? annexurePages.map((page, pageIndex) => ({
          id: generateId(),
          title: textValue(isRecord(page) ? page.title : undefined, `Annexure ${pageIndex + 1}`),
          content: textValue(isRecord(page) ? page.content : undefined),
          order: pageIndex + 1,
        }))
      : [],
    title: textValue(pickField(row, ['title', 'subject']), 'Hydro Test Services'),
    attnTo: textValue(pickField(row, ['attnTo', 'attention'])) || client.name || '',
    ref: textValue(pickField(row, ['ref', 'reference'])),
    poNumber: textValue(pickField(row, ['poNumber', 'po'])),
    location: textValue(pickField(row, ['location'])),
    project: textValue(pickField(row, ['project'])),
    introParagraph: textValue(
      pickField(row, ['introParagraph', 'intro']),
      'We are pleased to submit our quotation for the following services:',
    ),
    vatNote: textValue(pickField(row, ['vatNote']), `${vat}% VAT will be charged extra as per KSA regulations.`),
    scopeOfWork: Array.isArray(scopeOfWork)
      ? scopeOfWork.map((entry) => textValue(entry)).filter(Boolean)
      : [],
    clientProvisions: Array.isArray(clientProvisions)
      ? clientProvisions.map((entry) => textValue(entry)).filter(Boolean)
      : [],
    closingNote: textValue(pickField(row, ['closingNote', 'closing'])),
    statusTracking: asStatusTracking(pickField(row, ['statusTracking'])),
    followUpDate: isoDate(pickField(row, ['followUpDate', 'followup']), ''),
    via: textValue(pickField(row, ['via']), 'Email'),
    clientCode: textValue(pickField(row, ['clientCode', 'code'])),
    svc: textValue(pickField(row, ['svc']), 'Valve Test'),
    dept: textValue(pickField(row, ['dept', 'department'])),
    spDept: textValue(pickField(row, ['spDept'])),
    showRm: Boolean(pickField(row, ['showRm', 'showRates']) ?? false),
    signatureOption: signatureOption === 'digital' || signatureOption === 'handwritten'
      ? signatureOption
      : 'none',
    pdfHeading: textValue(pickField(row, ['pdfHeading', 'heading']), defaultPdfHeading(type)),
    signatureImage: textValue(pickField(row, ['signatureImage'])),
    sub: textValue(pickField(row, ['sub', 'subject'])),
    revised: Boolean(pickField(row, ['revised']) ?? false),
    rateNote: textValue(pickField(row, ['rateNote'])),
    showTot: Boolean(pickField(row, ['showTot', 'showTotal']) ?? false),
    delivery: textValue(pickField(row, ['delivery'])),
    service: textValue(pickField(row, ['service'])),
    intro: textValue(pickField(row, ['intro'])),
    vat,
    closing: textValue(pickField(row, ['closing'])),
    sign: Boolean(pickField(row, ['sign']) ?? false),
    isNew: Boolean(pickField(row, ['isNew']) ?? false),
  }
}
