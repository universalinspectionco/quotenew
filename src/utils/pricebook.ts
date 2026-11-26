import type { PriceBookItem, PriceHistoryEntry } from '@/types'
import { generateId } from '@/utils/formatters'

export const DEFAULT_COMPANY_ID = 'company-uic'
export const DEFAULT_TAX_RATE = 15
export const DEFAULT_CURRENCY = 'SAR'

export type PriceBookMergeStrategy = 'merge' | 'skip' | 'add'

export interface PriceBookImportDraft {
  description: string
  category: string
  unit: string
  rate: number
  hasFileRate?: boolean
  taxRate: number
  serviceRef: string
  companyId: string
  companyName?: string
}

export interface FlaggedPriceBookRow {
  rowIndex: number
  description: string
  category: string
  unit: string
  rate: number
  taxRate: number
  serviceRef: string
  companyName: string
  reason: string
  raw: Record<string, unknown>
}

export interface NormalizedImport {
  drafts: PriceBookImportDraft[]
  flagged?: FlaggedPriceBookRow[]
  invalid: number
}

export interface PriceBookMatchResult {
  item: PriceBookItem
  score: number
}

export interface PriceBookMergeResult {
  priceBook: PriceBookItem[]
  added: number
  updated: number
  skipped: number
}

type UnknownRecord = Record<string, unknown>

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const normalizeKey = (key: string) => key.trim().toLowerCase().replace(/[^a-z0-9]/g, '')

const HEADER_ALIASES: Record<Exclude<keyof PriceBookImportDraft, 'companyName' | 'hasFileRate'> | 'company', string[]> = {
  description: [
    'description', 'itemdescription', 'item', 'name', 'particulars', 'details',
    'product', 'productname', 'service', 'servicedescription', 'title',
    'equipment', 'equipmentdescription', 'workdescription', 'scope',
  ],
  category: ['category', 'type', 'group', 'itemcategory', 'servicecategory', 'class'],
  unit: ['unit', 'uom', 'unitofmeasure', 'units'],
  rate: [
    'rate', 'price', 'unitprice', 'unitrate', 'uniterate',
    'unitrateinsar', 'unitrateinsr', 'uniterateinsr', 'uniterateinsar',
    'rateinsar', 'rateinsr', 'ratesar', 'pricesar', 'unitpriceinsar', 'unitpriceinsr',
    'unitratepassorfail', 'uniteratepassorfail', 'unitrateinsarpassorfail',
    'uniterateinsrpassorfail', 'passorfail',
    'charges', 'fee', 'sr', 'sar', 'value', 'cost', 'amount', 'rateaed', 'priceaed',
  ],
  taxRate: ['taxrate', 'vat', 'vatrate', 'tax', 'taxpercent', 'vatpercent'],
  serviceRef: [
    'serviceref', 'servicereference', 'ref', 'reference', 'hsncode', 'hsn',
    'code', 'itemcode', 'sdahref', 'serialno',
  ],
  companyId: ['companyid'],
  company: [
    'company', 'companyname', 'branch', 'entity', 'division',
    'client', 'clientname', 'customer', 'customername', 'clientcompany',
    'buyer', 'vendor', 'attnto', '__detectedcompany',
  ],
}

/** Parses numbers written as "SAR 1,250.50", "350/-", "1 250,50 SR", "(25)", "15%" etc. */
export function parseNumeric(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN
  if (value === null || value === undefined) return NaN
  let text = String(value).trim()
  if (!text) return NaN

  let negative = false
  if (/^\(.*\)$/.test(text)) {
    negative = true
    text = text.slice(1, -1).trim()
  }
  // Strip Indian/Middle-East invoice suffix "/-" before stripping characters so it isn't parsed as negative
  text = text.replace(/\/\s*-\s*$/g, '').trim()
  text = text.replace(/[^0-9.,+\-]/g, '')
  if (!text || text === '-' || text === '+' || text === '.') return NaN

  // Handle both 1,234.56 and 1.234,56 layouts.
  const lastComma = text.lastIndexOf(',')
  const lastDot = text.lastIndexOf('.')
  if (lastComma > lastDot) {
    text = text.replace(/\./g, '').replace(',', '.')
  } else {
    text = text.replace(/,/g, '')
  }
  text = text.replace(/^\+/, '')
  const parsed = Number.parseFloat(text)
  if (!Number.isFinite(parsed)) return NaN
  return negative ? -parsed : parsed
}

function pickField(row: UnknownRecord, aliases: string[]): unknown {
  const normalized = new Map<string, unknown>()
  for (const [key, value] of Object.entries(row)) {
    normalized.set(normalizeKey(key), value)
  }
  for (const alias of aliases) {
    const value = normalized.get(normalizeKey(alias))
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return value
    }
  }
  return undefined
}

/**
 * Pulls row-like objects out of common JSON price book shapes:
 * an array, `{ items: [...] }`, a persisted store snapshot, or a keyed map.
 */
export function extractRowsFromParsedJson(data: unknown): UnknownRecord[] {
  if (Array.isArray(data)) return data.filter(isRecord)
  if (!isRecord(data)) return []

  const directCandidates = ['items', 'priceBook', 'pricebook', 'rows', 'records', 'data']
  for (const key of directCandidates) {
    const candidate = data[key]
    if (Array.isArray(candidate)) return candidate.filter(isRecord)
  }

  const state = data.state
  if (isRecord(state) && Array.isArray(state.priceBook)) {
    return state.priceBook.filter(isRecord)
  }

  // A map keyed by id, e.g. { "item-1": { description, rate } }
  const values = Object.values(data).filter(isRecord)
  if (values.length > 0 && values.some((value) => 'description' in value || 'rate' in value)) {
    return values
  }

  return []
}

export function normalizeCompanyKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function resolveCompanySlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'imported'
}

function tokenizeForMatch(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/["'“”″]/g, ' inch ')
    .replace(/[^a-z0-9/.]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !['the', 'and', 'for', 'with', 'of', 'in', 'to', 'a', 'an'].includes(t))
}

/**
 * Fuzzy-matches an equipment description (plus optional valve size/class/unit)
 * against a company's Price Book entries.
 */
export function matchPriceBookItem(
  query: {
    description: string
    sizeInch?: string
    classRating?: string
    unit?: string
  },
  priceBook: PriceBookItem[],
  companyId?: string,
  minScore = 0.45,
): PriceBookMatchResult | null {
  const desc = (query.description || '').trim()
  if (!desc || priceBook.length === 0) return null

  const pool = companyId
    ? priceBook.filter((item) => (item.companyId || DEFAULT_COMPANY_ID) === companyId)
    : priceBook
  if (pool.length === 0) return null

  const normQuery = desc.toLowerCase().replace(/\s+/g, ' ')
  const queryCombined = [desc, query.sizeInch, query.classRating].filter(Boolean).join(' ')
  const queryTokens = new Set(tokenizeForMatch(queryCombined))
  const normSize = (query.sizeInch || '').toLowerCase().replace(/["'\s]/g, '')
  const normClass = (query.classRating || '').toLowerCase().replace(/[^a-z0-9]/g, '')

  let bestMatch: PriceBookMatchResult | null = null

  for (const item of pool) {
    const itemDesc = (item.description || '').trim()
    if (!itemDesc) continue
    const normItem = itemDesc.toLowerCase().replace(/\s+/g, ' ')
    const itemFull = `${itemDesc} ${item.serviceRef || ''} ${item.category || ''}`
    const itemTokens = new Set(tokenizeForMatch(itemFull))

    let score = 0
    if (normItem === normQuery) {
      score = 0.96
    } else {
      let intersection = 0
      for (const token of queryTokens) {
        if (itemTokens.has(token)) {
          intersection += 1
        } else {
          // Partial prefix match for stemmed tokens like calibrate / calibration
          for (const candidateToken of itemTokens) {
            if (
              token.length >= 4 &&
              candidateToken.length >= 4 &&
              (candidateToken.startsWith(token.slice(0, 4)) || token.startsWith(candidateToken.slice(0, 4)))
            ) {
              intersection += 0.65
              break
            }
          }
        }
      }
      const union = new Set([...queryTokens, ...itemTokens]).size || 1
      const jaccard = intersection / union
      const recall = intersection / (queryTokens.size || 1)
      score = jaccard * 0.6 + recall * 0.4

      if (normQuery.length >= 5 && (normItem.includes(normQuery) || normQuery.includes(normItem))) {
        score = Math.max(score, 0.72)
      }
    }

    const itemLower = itemFull.toLowerCase()
    if (normSize) {
      const sizeMatched =
        itemLower.includes(`size ${normSize}`) ||
        itemLower.includes(`${normSize}"`) ||
        itemLower.includes(`${normSize} inch`) ||
        itemTokens.has(normSize)
      if (sizeMatched) {
        score += 0.14
      } else {
        const otherSize = itemFull.match(/(?:size\s*|(\d+(?:\.\d+)?)\s*(?:"|inch))/i)
        if (otherSize && otherSize[1] && otherSize[1].toLowerCase() !== normSize) {
          score -= 0.15
        }
      }
    }

    if (normClass) {
      const classMatched =
        itemLower.includes(`class ${normClass}`) ||
        itemLower.includes(`${normClass}#`) ||
        itemTokens.has(normClass)
      if (classMatched) {
        score += 0.1
      } else {
        const otherClass = itemFull.match(/\bclass\s*([a-z0-9]+)/i)
        if (otherClass && otherClass[1] && otherClass[1].toLowerCase() !== normClass) {
          score -= 0.12
        }
      }
    }

    if (query.unit && item.unit && query.unit.toUpperCase() === item.unit.toUpperCase()) {
      score += 0.04
    }

    const clamped = Math.min(1, Math.max(0, score))
    if (clamped >= minScore && (!bestMatch || clamped > bestMatch.score)) {
      bestMatch = { item, score: clamped }
    }
  }

  return bestMatch
}

/**
 * Converts loose spreadsheet/JSON rows into price book drafts and separates
 * flagged rows (e.g., missing rates or descriptions) for recovery in the Preview Modal.
 */
export function normalizeImportedRowsWithFlagged(
  rows: UnknownRecord[],
  options: {
    companyId: string
    defaultCompanyName?: string
    defaultTaxRate?: number
    allowMissingRate?: boolean
  },
): { drafts: PriceBookImportDraft[]; flagged: FlaggedPriceBookRow[]; invalid: number } {
  const defaultTaxRate = Number.isFinite(options.defaultTaxRate)
    ? Number(options.defaultTaxRate)
    : DEFAULT_TAX_RATE
  const drafts: PriceBookImportDraft[] = []
  const flagged: FlaggedPriceBookRow[] = []
  let invalid = 0

  rows.forEach((row, rowIndex) => {
    const description = String(pickField(row, HEADER_ALIASES.description) ?? '').trim()
    const rawRate = parseNumeric(pickField(row, HEADER_ALIASES.rate))
    const hasFileRate = Number.isFinite(rawRate) && rawRate > 0
    const rate = Number.isFinite(rawRate) ? Math.max(0, rawRate) : NaN

    const taxValue = parseNumeric(pickField(row, HEADER_ALIASES.taxRate))
    const taxRate = Number.isFinite(taxValue)
      ? Math.min(100, Math.max(0, taxValue))
      : defaultTaxRate

    const category = String(pickField(row, HEADER_ALIASES.category) ?? '').trim() || 'Other'
    const unit = String(pickField(row, HEADER_ALIASES.unit) ?? '').trim() || 'PCS'
    const serviceRef = String(pickField(row, HEADER_ALIASES.serviceRef) ?? '').trim()
    const rowCompanyId = String(pickField(row, HEADER_ALIASES.companyId) ?? '').trim()
    const rawCompanyName = String(pickField(row, HEADER_ALIASES.company) ?? '').trim()
    const cleanCompanyName =
      rawCompanyName && !/^(unknown client|unknown|n\/a|na|none|-+)$/i.test(rawCompanyName)
        ? rawCompanyName
        : options.defaultCompanyName || ''

    if (!description) {
      invalid += 1
      flagged.push({
        rowIndex,
        description: Object.values(row).map((v) => String(v ?? '').trim()).filter(Boolean).join(' | ').slice(0, 120) || '(Empty description)',
        category,
        unit,
        rate: Number.isFinite(rate) ? rate : 0,
        taxRate,
        serviceRef,
        companyName: cleanCompanyName,
        reason: 'Missing description',
        raw: row,
      })
      return
    }

    if (!Number.isFinite(rate)) {
      if (options.allowMissingRate) {
        drafts.push({
          description,
          category,
          unit,
          rate: 0,
          hasFileRate: false,
          taxRate,
          serviceRef,
          companyId: rowCompanyId || options.companyId,
          companyName: cleanCompanyName,
        })
      } else {
        invalid += 1
        flagged.push({
          rowIndex,
          description,
          category,
          unit,
          rate: 0,
          taxRate,
          serviceRef,
          companyName: cleanCompanyName,
          reason: 'Missing or unparsed unit rate',
          raw: row,
        })
      }
      return
    }

    drafts.push({
      description,
      category,
      unit,
      rate,
      hasFileRate: hasFileRate || rate === 0,
      taxRate,
      serviceRef,
      companyId: rowCompanyId || options.companyId,
      companyName: cleanCompanyName,
    })
  })

  return { drafts, flagged, invalid }
}

export function normalizeImportedRows(
  rows: UnknownRecord[],
  options: { companyId: string; defaultCompanyName?: string; defaultTaxRate?: number; allowMissingRate?: boolean },
): NormalizedImport {
  return normalizeImportedRowsWithFlagged(rows, options)
}

export const priceBookMatchKey = (
  item: Pick<PriceBookItem, 'description' | 'category' | 'companyId'>,
) =>
  [
    item.companyId || DEFAULT_COMPANY_ID,
    item.description.trim().toLowerCase().replace(/\s+/g, ' '),
    item.category.trim().toLowerCase(),
  ].join('|')

export function countDuplicateDrafts(drafts: PriceBookImportDraft[]): number {
  const seen = new Set<string>()
  let duplicates = 0
  for (const draft of drafts) {
    const key = priceBookMatchKey(draft)
    if (seen.has(key)) duplicates += 1
    else seen.add(key)
  }
  return duplicates
}

function rateHistoryEntry(
  previousRate: number,
  nextRate: number,
  reason: string,
  changedBy: string,
): PriceHistoryEntry {
  return {
    date: new Date().toISOString(),
    rate: nextRate,
    previousRate,
    changedBy,
    reason,
  }
}

/**
 * Merges imported drafts into the existing price book in one pass.
 * `merge` updates matching items (and records a history entry when the rate
 * changes), `skip` leaves existing items untouched, `add` always creates new
 * items. Duplicate rows inside the file are resolved by the same strategy.
 */
export function mergePriceBookItems(
  existing: PriceBookItem[],
  drafts: PriceBookImportDraft[],
  strategy: PriceBookMergeStrategy,
  changedBy = 'Price Book Import',
): PriceBookMergeResult {
  const working = existing.map((item) => ({
    ...item,
    history: Array.isArray(item.history) ? [...item.history] : [],
  }))
  const indexByKey = new Map<string, number>()
  working.forEach((item, index) => indexByKey.set(priceBookMatchKey(item), index))

  let added = 0
  let updated = 0
  let skipped = 0

  for (const draft of drafts) {
    const key = priceBookMatchKey(draft)
    const existingIndex = indexByKey.get(key)
    const now = new Date().toISOString()

    if (existingIndex !== undefined) {
      if (strategy === 'skip') {
        skipped += 1
        continue
      }
      if (strategy === 'add') {
        const created: PriceBookItem = {
          id: generateId(),
          companyId: draft.companyId || DEFAULT_COMPANY_ID,
          description: draft.description,
          category: draft.category,
          unit: draft.unit,
          rate: draft.rate,
          taxRate: draft.taxRate,
          serviceRef: draft.serviceRef || undefined,
          history: [],
          createdAt: now,
          updatedAt: now,
        }
        working.push(created)
        indexByKey.set(key, working.length - 1)
        added += 1
        continue
      }

      const current = working[existingIndex]
      const rateChanged = current.rate !== draft.rate
      const changed =
        rateChanged ||
        current.description !== draft.description ||
        current.category !== draft.category ||
        current.unit !== draft.unit ||
        (current.taxRate ?? DEFAULT_TAX_RATE) !== draft.taxRate ||
        (current.serviceRef ?? '') !== (draft.serviceRef ?? '')

      if (!changed) {
        skipped += 1
        continue
      }

      working[existingIndex] = {
        ...current,
        description: draft.description,
        category: draft.category,
        unit: draft.unit,
        rate: draft.rate,
        taxRate: draft.taxRate,
        serviceRef: draft.serviceRef || undefined,
        history: rateChanged
          ? [...current.history, rateHistoryEntry(current.rate, draft.rate, 'Rate updated by import', changedBy)]
          : current.history,
        updatedAt: now,
      }
      updated += 1
      continue
    }

    const created: PriceBookItem = {
      id: generateId(),
      companyId: draft.companyId || DEFAULT_COMPANY_ID,
      description: draft.description,
      category: draft.category,
      unit: draft.unit,
      rate: draft.rate,
      taxRate: draft.taxRate,
      serviceRef: draft.serviceRef || undefined,
      history: [],
      createdAt: now,
      updatedAt: now,
    }
    working.push(created)
    indexByKey.set(key, working.length - 1)
    added += 1
  }

  return { priceBook: working, added, updated, skipped }
}

export function lastRateChange(item: PriceBookItem): PriceHistoryEntry | undefined {
  if (!Array.isArray(item.history) || item.history.length === 0) return undefined
  return item.history[item.history.length - 1]
}

export function priceBookSearchText(item: PriceBookItem, companyName: string): string {
  const last = lastRateChange(item)
  return [
    item.description,
    item.category,
    item.unit,
    item.serviceRef ?? '',
    companyName,
    last?.reason ?? '',
  ]
    .join(' ')
    .toLowerCase()
}

export function toCsv(rows: PriceBookItem[], companyName: string): string {
  const escape = (value: unknown) => {
    const text = String(value ?? '')
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }
  const header = ['Company', 'Description', 'Category', 'Unit', 'Rate', 'Tax Rate', 'Service Ref', 'Updated']
  const lines = rows.map((item) =>
    [
      companyName,
      item.description,
      item.category,
      item.unit,
      item.rate,
      item.taxRate ?? DEFAULT_TAX_RATE,
      item.serviceRef ?? '',
      item.updatedAt,
    ]
      .map(escape)
      .join(','),
  )
  return [header.join(','), ...lines].join('\r\n')
}
