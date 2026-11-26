import ExcelJS from 'exceljs'
import { formatCurrency, formatDate, formatNumber } from '@/utils/formatters'
import {
  CLOSING_NOTE,
  CONFIDENTIALITY_NOTE,
  DEFAULT_CLIENT_PROVISIONS,
  DEFAULT_IMPORTANT_NOTES,
  DEFAULT_SCOPE_OF_WORK,
  DEFAULT_TERMS,
  defaultPdfHeading,
  numberedLines,
  sheetTitleFromHeading,
  signatureDesignation,
  signatureEnabled,
  signatureName,
  signatureSource,
} from '@/utils/uicFormats'
import type { DocumentHeaderFooterFormat, Quotation, Settings, WatermarkPosition } from '@/types'

const NAVY_RGB: [number, number, number] = [29, 59, 139] // #1D3B8B
const REPORT_NAVY_ARGB = 'FF1F4E78'
const UIC_NAVY_ARGB = 'FF1D3B8B'
const SILVER_HEADER_RGB: [number, number, number] = [203, 213, 225]
const SILVER_TITLE_RGB: [number, number, number] = [209, 213, 219]
const RED_RGB: [number, number, number] = [220, 38, 38]

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTHS_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

const safeNumber = (value: unknown, fallback = 0): number => {
  const numeric = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''))
  return Number.isFinite(numeric) ? numeric : fallback
}

const vatRateOf = (quote: Quotation): number => {
  const rate = safeNumber(quote.vat, 15)
  return rate > 0 ? rate : 15
}

const headingOf = (quote: Quotation): string => {
  const base = (quote.pdfHeading || '').trim() || defaultPdfHeading(quote.type)
  return quote.revised && !/\brevised\b/i.test(base) ? `${base} (REVISED)` : base
}

const companyNameOf = (quote: Quotation): string =>
  (quote.client?.company || quote.client?.name || '').trim() || '-'

const attnToOf = (quote: Quotation): string => {
  const explicitAttn = (quote.attnTo || quote.client?.contactPerson || '').trim()
  if (explicitAttn) return explicitAttn
  const clientName = (quote.client?.name || '').trim()
  const companyName = (quote.client?.company || '').trim()
  if (clientName && clientName.toLowerCase() !== companyName.toLowerCase()) {
    return clientName
  }
  return ''
}

const subtotalOf = (quote: Quotation): number => safeNumber(quote.subtotal)
const taxOf = (quote: Quotation): number => {
  const fallback = (subtotalOf(quote) * vatRateOf(quote)) / 100
  return safeNumber(quote.tax, fallback)
}
const totalOf = (quote: Quotation): number => {
  const fallback = subtotalOf(quote) + taxOf(quote)
  return safeNumber(quote.total, fallback)
}

const formatShortQuoteDate = (value: string): string => {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return formatDate(value)
  return `${String(parsed.getDate()).padStart(2, '0')}-${MONTHS_SHORT[parsed.getMonth()]}-${String(parsed.getFullYear()).slice(-2)}`
}

const formatLongQuoteDate = (value: string): string => {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return formatDate(value)
  return `${parsed.getDate()} ${MONTHS_LONG[parsed.getMonth()]} ${parsed.getFullYear()}`
}

const formatPaddedQty = (qty: number): string => {
  if (!Number.isInteger(qty)) return String(qty)
  return qty >= 0 && qty < 10 ? String(qty).padStart(2, '0') : String(qty)
}

const itemDescription = (item: Quotation['items'][number], multiline = true): string => {
  const base = (item.description || '').trim()
  if (!item.serialNo || base.toLowerCase().includes('s/n')) return base
  return multiline ? `${base}\nS/N: ${item.serialNo}` : `${base} S/N: ${item.serialNo}`
}

const listOrDefault = (entries: string[] | undefined, defaults: string[], minCount: number): string[] => {
  const cleaned = (entries || []).map((entry) => entry.replace(/^\s*\d+[.)]\s*/, '').trim()).filter(Boolean)
  if (cleaned.length > 0) return cleaned
  return defaults.slice(0, minCount)
}

/**
 * Estimates Excel row height in points so wrapped lines never clip vertically.
 */
export function estimateExcelRowHeight(
  cells: Array<{ text: string; width: number }>,
  lineHeightPt = 14.5,
  minHeight = 20,
  pad = 8,
): number {
  let maxLines = 1
  for (const { text, width } of cells) {
    const raw = String(text || '').trim()
    if (!raw) continue
    const charsPerLine = Math.max(8, Math.floor((width - 2) * 0.9))
    const paragraphs = raw.split(/\r?\n/)
    let totalLines = 0
    for (const para of paragraphs) {
      totalLines += Math.max(1, Math.ceil(para.length / charsPerLine))
    }
    if (totalLines > maxLines) {
      maxLines = totalLines
    }
  }
  return Math.max(minHeight, Math.ceil(maxLines * lineHeightPt + pad))
}

function resolveAutoTable(module: typeof import('jspdf-autotable')) {
  return (
    (module.default as unknown as { default?: typeof module.default })?.default ||
    module.default ||
    (module as unknown as { applyPlugin: typeof module.default }).applyPlugin
  )
}

interface LoadedImageAsset {
  data: string
  format: 'PNG' | 'JPEG'
  width: number
  height: number
}

interface ExcelImageAsset {
  buffer: ArrayBuffer
  extension: 'png' | 'jpeg'
  width: number
  height: number
}

const assetCache = new Map<string, LoadedImageAsset | null>()

function decodeDataUrlToBuffer(dataUrl: string): ArrayBuffer | null {
  const match = dataUrl.match(/^data:image\/[^;]+;base64,(.+)$/i)
  if (!match) return null
  const base64 = match[1]
  if (typeof atob === 'function') {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes.buffer
  }
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(base64, 'base64')
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  }
  return null
}

async function loadImageAsset(src: string): Promise<LoadedImageAsset | null> {
  if (!src) return null
  if (assetCache.has(src)) return assetCache.get(src) ?? null

  try {
    let dataUrl = src
    if (!src.startsWith('data:image/')) {
      const response = await fetch(src)
      if (!response.ok) {
        assetCache.set(src, null)
        return null
      }
      const blob = await response.blob()
      dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result || ''))
        reader.onerror = () => reject(new Error('Image read failed'))
        reader.readAsDataURL(blob)
      })
    }

    if (/^data:image\/(png|jpeg|jpg)/i.test(dataUrl)) {
      if (typeof Image === 'undefined') {
        const asset: LoadedImageAsset = {
          data: dataUrl,
          format: /jpeg|jpg/i.test(dataUrl) ? 'JPEG' : 'PNG',
          width: 900,
          height: 150,
        }
        assetCache.set(src, asset)
        return asset
      }
      const dims = await new Promise<{ width: number; height: number }>((resolve) => {
        const img = new Image()
        img.onload = () => resolve({ width: img.naturalWidth || 900, height: img.naturalHeight || 150 })
        img.onerror = () => resolve({ width: 900, height: 150 })
        img.src = dataUrl
      })
      const asset: LoadedImageAsset = {
        data: dataUrl,
        format: /jpeg|jpg/i.test(dataUrl) ? 'JPEG' : 'PNG',
        width: dims.width,
        height: dims.height,
      }
      assetCache.set(src, asset)
      return asset
    }

    if (typeof document === 'undefined' || typeof Image === 'undefined') {
      assetCache.set(src, null)
      return null
    }

    const image = new Image()
    image.src = dataUrl
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth || 420
    canvas.height = image.naturalHeight || 140
    const context = canvas.getContext('2d')
    if (!context) {
      assetCache.set(src, null)
      return null
    }
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const asset: LoadedImageAsset = {
      data: canvas.toDataURL('image/png'),
      format: 'PNG',
      width: canvas.width,
      height: canvas.height,
    }
    assetCache.set(src, asset)
    return asset
  } catch {
    assetCache.set(src, null)
    return null
  }
}

async function fetchAssetBuffer(src: string): Promise<ArrayBuffer | null> {
  try {
    const response = await fetch(src)
    if (!response.ok) return null
    return await response.arrayBuffer()
  } catch {
    return null
  }
}

async function loadExcelImageAsset(src: string): Promise<ExcelImageAsset | null> {
  if (!src) return null
  if (src.startsWith('data:image/')) {
    if (/^data:image\/(png|jpeg|jpg)/i.test(src) || typeof document === 'undefined') {
      const buffer = decodeDataUrlToBuffer(src)
      if (!buffer) return null
      const loaded = await loadImageAsset(src)
      return {
        buffer,
        extension: /jpeg|jpg/i.test(src) ? 'jpeg' : 'png',
        width: loaded?.width || 900,
        height: loaded?.height || 140,
      }
    }
    const rasterized = await loadImageAsset(src)
    if (!rasterized) return null
    const buffer = decodeDataUrlToBuffer(rasterized.data)
    if (!buffer) return null
    return {
      buffer,
      extension: rasterized.format === 'JPEG' ? 'jpeg' : 'png',
      width: rasterized.width,
      height: rasterized.height,
    }
  }

  const buffer = await fetchAssetBuffer(src)
  if (!buffer) return null
  const loaded = typeof document !== 'undefined' ? await loadImageAsset(src) : null
  return {
    buffer,
    extension: 'png',
    width: loaded?.width || 900,
    height: loaded?.height || 140,
  }
}

async function pdfSignature(dataUrl: string): Promise<{ data: string; format: 'PNG' | 'JPEG' } | null> {
  if (!dataUrl.startsWith('data:image/') && !dataUrl.startsWith('http') && !dataUrl.startsWith('./')) {
    return null
  }
  const asset = await loadImageAsset(dataUrl)
  return asset ? { data: asset.data, format: asset.format } : null
}

function fitRect(imgW: number, imgH: number, maxW: number, maxH: number): { width: number; height: number } {
  const safeW = Math.max(1, imgW)
  const safeH = Math.max(1, imgH)
  const ratio = Math.min(maxW / safeW, maxH / safeH)
  return {
    width: Math.round(safeW * ratio * 100) / 100,
    height: Math.round(safeH * ratio * 100) / 100,
  }
}

async function buildWatermarkAssets(
  settings: Settings,
  fallbackHeaderAsset: LoadedImageAsset | null,
): Promise<{ pdfWatermark: LoadedImageAsset | null; excelWatermarkBuf: ArrayBuffer | null }> {
  if (settings.letterhead?.showWatermark === false) {
    return { pdfWatermark: null, excelWatermarkBuf: null }
  }
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { pdfWatermark: null, excelWatermarkBuf: null }
  }

  const opacity = Math.min(0.5, Math.max(0.04, settings.letterhead?.watermarkOpacity ?? 0.1))
  const scale = Math.min(1.5, Math.max(0.4, settings.letterhead?.watermarkScale ?? 1))
  const position: WatermarkPosition = settings.letterhead?.watermarkPosition ?? 'center'
  const customWatermarkSrc = (settings.letterhead?.watermarkImage || '').trim()

  let wmSourceAsset: LoadedImageAsset | null = null
  let cropRatio = 1
  if (customWatermarkSrc) {
    wmSourceAsset = await loadImageAsset(customWatermarkSrc)
  } else if (fallbackHeaderAsset) {
    wmSourceAsset = fallbackHeaderAsset
    cropRatio = 0.225
  }

  if (!wmSourceAsset?.data) {
    return { pdfWatermark: null, excelWatermarkBuf: null }
  }

  const img = new Image()
  img.src = wmSourceAsset.data
  const decoded = await img.decode().then(() => true).catch(() => false)
  if (!decoded) {
    return { pdfWatermark: null, excelWatermarkBuf: null }
  }

  const srcW = Math.max(1, Math.round(img.naturalWidth * cropRatio))
  const srcH = Math.max(1, img.naturalHeight)

  // Tightly cropped faded asset for jsPDF placement
  const pdfCanvas = document.createElement('canvas')
  pdfCanvas.width = 520
  pdfCanvas.height = Math.max(1, Math.round((520 * srcH) / srcW))
  const pdfCtx = pdfCanvas.getContext('2d')
  let pdfWatermark: LoadedImageAsset | null = null
  if (pdfCtx) {
    pdfCtx.globalAlpha = opacity
    pdfCtx.drawImage(img, 0, 0, srcW, srcH, 0, 0, pdfCanvas.width, pdfCanvas.height)
    pdfWatermark = {
      data: pdfCanvas.toDataURL('image/png'),
      format: 'PNG',
      width: pdfCanvas.width,
      height: pdfCanvas.height,
    }
  }

  // Full A4-proportioned transparent sheet canvas so Excel background aligns once per page instead of rapid tiling
  let excelWatermarkBuf: ArrayBuffer | null = null
  const pageCanvas = document.createElement('canvas')
  pageCanvas.width = 820
  pageCanvas.height = 1120
  const pageCtx = pageCanvas.getContext('2d')
  if (pageCtx) {
    const drawW = Math.round(310 * scale)
    const drawH = Math.max(1, Math.round((drawW * srcH) / srcW))
    const margin = 64
    let drawX = Math.round((pageCanvas.width - drawW) / 2)
    let drawY = Math.round((pageCanvas.height - drawH) / 2)
    if (position === 'top-left') {
      drawX = margin
      drawY = 140
    } else if (position === 'top-right') {
      drawX = pageCanvas.width - drawW - margin
      drawY = 140
    } else if (position === 'bottom-left') {
      drawX = margin
      drawY = pageCanvas.height - drawH - 120
    } else if (position === 'bottom-right') {
      drawX = pageCanvas.width - drawW - margin
      drawY = pageCanvas.height - drawH - 120
    }
    pageCtx.globalAlpha = opacity
    pageCtx.drawImage(img, 0, 0, srcW, srcH, drawX, drawY, drawW, drawH)
    excelWatermarkBuf = decodeDataUrlToBuffer(pageCanvas.toDataURL('image/png'))
  }

  return { pdfWatermark, excelWatermarkBuf }
}

/**
 * Generates crisp rasterized UIC banners from the official letterhead PNG:
 * - navyHeader: `UIC_L_5-Majan__9__e1d06edc.pdf` navy header bar
 * - navyFooter: `UIC_L_5-Majan__9__e1d06edc.pdf` navy footer bar
 */
async function buildStandardUicBanners(
  headerAsset: LoadedImageAsset | null,
  settings: Settings,
): Promise<{
  navyHeader: LoadedImageAsset | null
  navyFooter: LoadedImageAsset | null
}> {
  if (typeof document === 'undefined') {
    return { navyHeader: null, navyFooter: null }
  }

  let logoImg: HTMLImageElement | null = null
  if (headerAsset?.data) {
    logoImg = new Image()
    logoImg.src = headerAsset.data
    await logoImg.decode().catch(() => {
      logoImg = null
    })
  }

  const crValue =
    settings.company.vatNumber === '100123456789001' || !settings.company.vatNumber
      ? '2055011643'
      : settings.company.vatNumber

  let navyHeader: LoadedImageAsset | null = null
  {
    const hCanvas = document.createElement('canvas')
    hCanvas.width = 1800
    hCanvas.height = 240
    const ctx = hCanvas.getContext('2d')
    if (ctx) {
      ctx.fillStyle = '#1D3B8B'
      ctx.fillRect(0, 0, hCanvas.width, hCanvas.height)

      ctx.fillStyle = '#FFFFFF'
      ctx.fillRect(90, 26, 200, 178)
      if (logoImg) {
        const cropW = Math.round(logoImg.naturalWidth * 0.225)
        ctx.drawImage(logoImg, 0, 0, cropW, logoImg.naturalHeight, 94, 38, 192, 152)
      }

      ctx.fillStyle = '#FFFFFF'
      ctx.textAlign = 'center'
      ctx.font = 'bold 46px "Segoe UI", Tahoma, Arial, sans-serif'
      ctx.fillText('الشركة العالمية لخدمات التفتيش المحدودة', 900, 82)

      ctx.font = 'bold 46px Georgia, "Times New Roman", serif'
      ctx.fillText((settings.company.name || 'UNIVERSAL INSPECTION CO. LTD.').toUpperCase(), 900, 146)

      ctx.fillStyle = '#E2E8F0'
      ctx.fillRect(320, 162, 1160, 4)

      ctx.fillStyle = '#FFFFFF'
      ctx.textAlign = 'left'
      ctx.font = 'bold 24px "Segoe UI", Arial, sans-serif'
      ctx.fillText(`CR No. ${crValue}`, 320, 196)
      ctx.textAlign = 'right'
      ctx.fillText('س. ت ٢٠٥٥٠١١٦٤٣', 1480, 196)

      ctx.fillStyle = '#FFFFFF'
      ctx.fillRect(1520, 22, 150, 196)
      if (logoImg) {
        const ukasX = Math.round(logoImg.naturalWidth * 0.905)
        const ukasW = logoImg.naturalWidth - ukasX
        ctx.drawImage(logoImg, ukasX, 0, ukasW, logoImg.naturalHeight, 1526, 26, 138, 188)
      }

      navyHeader = {
        data: hCanvas.toDataURL('image/png'),
        format: 'PNG',
        width: hCanvas.width,
        height: hCanvas.height,
      }
    }
  }

  let navyFooter: LoadedImageAsset | null = null
  {
    const fCanvas = document.createElement('canvas')
    fCanvas.width = 1800
    fCanvas.height = 148
    const ctx = fCanvas.getContext('2d')
    if (ctx) {
      ctx.fillStyle = '#1D3B8B'
      ctx.fillRect(0, 0, fCanvas.width, fCanvas.height)

      ctx.fillStyle = '#FFFFFF'
      ctx.textAlign = 'left'
      ctx.font = 'bold 27px "Segoe UI", Arial, sans-serif'
      ctx.fillText(settings.company.address || 'P.O. Box No. 2072, Jubail 31951, K.S.A.', 95, 42)
      ctx.font = '26px "Segoe UI", Arial, sans-serif'
      ctx.fillText(
        `Tel: ${settings.company.phone || '+966 13 367 0515 / +966 13 344 8882'}`,
        95,
        82,
      )
      ctx.fillText(settings.company.website || 'www.ui.com.sa', 95, 120)

      ctx.textAlign = 'right'
      ctx.font = '26px "Segoe UI", Tahoma, Arial, sans-serif'
      ctx.fillText('ص. ب ٢٠٧٢ ، الجبيل ٣١٩٥١ - المملكة العربية السعودية', 1705, 42)
      ctx.fillText('+٩٦٦ ١٣ ٣٦٧ ٠٥١٥  /  فاكس +٩٦٦ ١٣ ٣٤٤ ٨٨٨١', 1705, 82)
      ctx.fillText('هاتف ٨٨٨٢ ٣٤٤ ١٣ ٩٦٦+', 1705, 120)

      navyFooter = {
        data: fCanvas.toDataURL('image/png'),
        format: 'PNG',
        width: fCanvas.width,
        height: fCanvas.height,
      }
    }
  }

  return { navyHeader, navyFooter }
}

function resolveEffectiveStyle(quote: Quotation, settings: Settings): 'standard-navy' | 'valve-white' {
  const docFormat: DocumentHeaderFooterFormat =
    settings.letterhead?.documentFormat === 'valve-test' ? 'valve-test' : 'uic-official'
  if (docFormat === 'valve-test') return 'valve-white'
  return quote.type === 'valve' ? 'valve-white' : 'standard-navy'
}

/**
 * Exports active quotation to styled PDF matching:
 * - Standard: `UIC_L_5-Majan__9__e1d06edc.pdf` & `Quote_Format__6fbe17ae.pdf`
 * - Valve: `95161-Mia_Arabia_Valve_Test_6e54e63a.pdf`
 */
export async function exportQuotationPdf(quote: Quotation, settings: Settings): Promise<void> {
  const [{ jsPDF }, autoTableModule] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ])
  const autoTable = resolveAutoTable(autoTableModule)
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  const marginX = 12
  const contentWidth = pageWidth - marginX * 2
  const heading = headingOf(quote)
  const isValve = quote.type === 'valve'
  const effectiveStyle = resolveEffectiveStyle(quote, settings)

  const customHeaderSrc = (settings.letterhead?.headerImage || '').trim()
  const customFooterSrc = (settings.letterhead?.footerImage || '').trim()

  const [whiteHeaderAsset, whiteFooterAsset, customHeaderAsset, customFooterAsset] = await Promise.all([
    loadImageAsset('./assets/aistudio/letter_head_UIC_bec4c0c3.png'),
    loadImageAsset('./assets/aistudio/letter_foot_UIC_8f7778cc.png'),
    customHeaderSrc ? loadImageAsset(customHeaderSrc) : Promise.resolve(null),
    customFooterSrc ? loadImageAsset(customFooterSrc) : Promise.resolve(null),
  ])
  const [{ navyHeader, navyFooter }, { pdfWatermark }] = await Promise.all([
    buildStandardUicBanners(whiteHeaderAsset, settings),
    buildWatermarkAssets(settings, whiteHeaderAsset),
  ])

  const topReserve = effectiveStyle === 'standard-navy' ? 32 : 35
  const bottomReserve = effectiveStyle === 'standard-navy' ? 22 : 24
  let cursor = topReserve

  const ensureSpace = (neededMm: number) => {
    if (cursor + neededMm > pageHeight - bottomReserve) {
      doc.addPage()
      cursor = topReserve
    }
  }

  const companyName = companyNameOf(quote)
  const attnTo = attnToOf(quote)
  const items = quote.items || []
  const totalQty = items.reduce((sum, item) => sum + safeNumber(item.quantity), 0)

  if (effectiveStyle === 'standard-navy' && !isValve) {
    // =========================================================================
    // STANDARD QUOTATION FORMAT (`UIC_L_5-Majan__9__e1d06edc.pdf`)
    // =========================================================================
    doc.setFillColor(...NAVY_RGB)
    doc.rect(marginX, cursor, contentWidth, 8.2, 'F')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10.5)
    doc.setTextColor(255, 255, 255)
    doc.text(heading, pageWidth / 2, cursor + 5.6, { align: 'center' })
    cursor += 14

    doc.setFontSize(9.5)
    doc.setFont('helvetica', 'bold')
    doc.setTextColor(...NAVY_RGB)
    doc.text('Attn To:', marginX, cursor)
    if (attnTo) {
      doc.setTextColor(15, 23, 42)
      doc.text(attnTo, marginX + 15.5, cursor)
    }
    doc.setTextColor(15, 23, 42)
    doc.text('Ref.:', pageWidth - marginX - 38, cursor)
    doc.text(quote.ref || quote.quoteNumber || '-', pageWidth - marginX, cursor, { align: 'right' })

    cursor += 5.2
    doc.setFont('helvetica', 'bold')
    doc.setTextColor(15, 23, 42)
    doc.text(companyName, marginX, cursor)
    doc.text('Date :', pageWidth - marginX - 38, cursor)
    doc.text(formatShortQuoteDate(quote.date), pageWidth - marginX, cursor, { align: 'right' })

    cursor += 5.2
    doc.setFont('helvetica', 'bold')
    doc.text(`Location: ${quote.location || '-'}`, marginX, cursor)

    if (quote.project) {
      cursor += 5.2
      doc.setTextColor(...NAVY_RGB)
      doc.text(`Project: ${quote.project}`, marginX, cursor)
      doc.setTextColor(15, 23, 42)
    }

    cursor += 9

    const greetingLine1 = 'Dear Sir, Thank you very much for your inquiry regarding our services.'
    const greetingLine2 =
      quote.introParagraph &&
      quote.introParagraph.trim() !== 'We are pleased to submit our quotation for the following services:'
        ? quote.introParagraph.trim()
        : 'We appreciate the opportunity to assist your esteemed organization and look forward to the possibility of serving your needs with the highest standards of quality and performance.'

    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8.8)
    doc.setTextColor(15, 23, 42)
    doc.text(greetingLine1, marginX, cursor)
    cursor += 4.8
    const wrappedIntro = doc.splitTextToSize(greetingLine2, contentWidth) as string[]
    for (const part of wrappedIntro) {
      ensureSpace(5)
      doc.text(part, marginX, cursor)
      cursor += 4.4
    }
    if (quote.delivery || quote.service) {
      cursor += 1
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8.3)
      if (quote.delivery) {
        doc.text(`Delivery Terms: ${quote.delivery}`, marginX, cursor)
        cursor += 4.3
      }
      if (quote.service) {
        doc.text(`Service Beginning Terms: ${quote.service}`, marginX, cursor)
        cursor += 4.3
      }
    }
    cursor += 3

    const head = [['S No', 'Description', 'Qty', 'Unit Rate (SAR)', 'Amount (SAR)']]
    const itemBody = items.map((item, idx) => {
      const qty = safeNumber(item.quantity)
      const rate = safeNumber(item.rate)
      const amount = safeNumber(item.amount, qty * rate)
      return [
        String(item.sNo ?? idx + 1),
        itemDescription(item, true),
        formatPaddedQty(qty),
        formatNumber(rate),
        formatNumber(amount),
      ]
    })

    const summaryRows = [
      [
        { content: '', styles: { halign: 'center' as const } },
        {
          content: 'REQUESTED TOTAL QUANTITIES',
          styles: { halign: 'right' as const, fontStyle: 'bold' as const, textColor: NAVY_RGB },
        },
        {
          content: String(totalQty),
          styles: { halign: 'center' as const, fontStyle: 'bold' as const, textColor: [15, 23, 42] as [number, number, number] },
        },
        { content: '' },
        { content: '' },
      ],
      [
        { content: '' },
        {
          content: 'Total Amount',
          colSpan: 3,
          styles: { halign: 'right' as const, fontStyle: 'bold' as const, textColor: [15, 23, 42] as [number, number, number] },
        },
        {
          content: formatNumber(subtotalOf(quote)),
          styles: { halign: 'right' as const, fontStyle: 'bold' as const, textColor: [15, 23, 42] as [number, number, number] },
        },
      ],
      [
        { content: '' },
        {
          content: `Vat Amount ${vatRateOf(quote)}%`,
          colSpan: 3,
          styles: { halign: 'right' as const, fontStyle: 'bold' as const, textColor: [15, 23, 42] as [number, number, number] },
        },
        {
          content: formatNumber(taxOf(quote)),
          styles: { halign: 'right' as const, fontStyle: 'bold' as const, textColor: [15, 23, 42] as [number, number, number] },
        },
      ],
      [
        {
          content: '',
          styles: { fillColor: NAVY_RGB, textColor: [255, 255, 255] as [number, number, number] },
        },
        {
          content: 'Net Total Amount',
          colSpan: 3,
          styles: {
            fillColor: NAVY_RGB,
            textColor: [255, 255, 255] as [number, number, number],
            halign: 'right' as const,
            fontStyle: 'bold' as const,
          },
        },
        {
          content: formatNumber(totalOf(quote)),
          styles: {
            fillColor: NAVY_RGB,
            textColor: [255, 255, 255] as [number, number, number],
            halign: 'right' as const,
            fontStyle: 'bold' as const,
          },
        },
      ],
    ]

    autoTable(doc, {
      head,
      body: [...itemBody, ...summaryRows],
      startY: cursor,
      theme: 'grid',
      headStyles: {
        fillColor: NAVY_RGB,
        textColor: [255, 255, 255],
        lineColor: [148, 163, 184],
        lineWidth: 0.25,
        fontSize: 8.8,
        fontStyle: 'bold',
        halign: 'center',
        valign: 'middle',
      },
      bodyStyles: {
        fontSize: 8.6,
        textColor: [15, 23, 42],
        lineColor: [148, 163, 184],
        lineWidth: 0.25,
        valign: 'middle',
        fillColor: false,
      },
      columnStyles: {
        0: { cellWidth: 14, halign: 'center' },
        1: { cellWidth: 86, halign: 'left' },
        2: { cellWidth: 16, halign: 'center' },
        3: { cellWidth: 35, halign: 'right' },
        4: { cellWidth: 35, halign: 'right' },
      },
      margin: { top: topReserve, bottom: bottomReserve, left: marginX, right: marginX },
      styles: { cellPadding: 2.3, overflow: 'linebreak' },
    })

    cursor = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? cursor + 24) + 9

    const drawNavyHeading = (title: string) => {
      ensureSpace(12)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(9.8)
      doc.setTextColor(...NAVY_RGB)
      doc.text(title, marginX, cursor)
      doc.setDrawColor(...NAVY_RGB)
      doc.setLineWidth(0.35)
      doc.line(marginX, cursor + 1.5, pageWidth - marginX, cursor + 1.5)
      cursor += 6
    }

    const drawSectionLines = (lines: string[]) => {
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8.4)
      doc.setTextColor(30, 41, 59)
      for (const line of lines) {
        const parts = doc.splitTextToSize(line, contentWidth) as string[]
        for (const part of parts) {
          ensureSpace(4.8)
          doc.text(part, marginX, cursor)
          cursor += 4.1
        }
        cursor += 0.8
      }
    }

    drawNavyHeading('Terms & Conditions:')
    drawSectionLines(numberedLines(quote.terms, DEFAULT_TERMS, 9).map((l, i) => `${i + 1}) ${l}`))
    cursor += 3

    drawNavyHeading('Important Note:')
    drawSectionLines(numberedLines(quote.notes, DEFAULT_IMPORTANT_NOTES, 3).map((l, i) => `${i + 1}) ${l}`))
    cursor += 3

    drawNavyHeading('Confidentiality:')
    drawSectionLines([CONFIDENTIALITY_NOTE])
    cursor += 4

    const closing = (quote.closingNote || CLOSING_NOTE).split(/\r?\n/).filter(Boolean)
    drawSectionLines(closing)
    cursor += 3

    ensureSpace(signatureEnabled(quote, settings) ? 34 : 10)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(15, 23, 42)
    doc.text('Thanks & Best Regards,', marginX, cursor)
    cursor += 5
  } else {
    // =========================================================================
    // VALVE HYDRO TEST FORMAT (`95161-Mia_Arabia_Valve_Test_6e54e63a.pdf`)
    // =========================================================================
    doc.setFillColor(...SILVER_TITLE_RGB)
    doc.setDrawColor(15, 23, 42)
    doc.setLineWidth(0.3)
    doc.rect(marginX, cursor, contentWidth, 6.2, 'FD')
    doc.setFont('times', 'bold')
    doc.setFontSize(10.5)
    doc.setTextColor(15, 23, 42)
    doc.text(heading, pageWidth / 2, cursor + 4.4, { align: 'center' })
    cursor += 10

    doc.setFont('times', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(...RED_RGB)
    doc.text('Attn To:', marginX, cursor)
    if (attnTo) {
      doc.setTextColor(15, 23, 42)
      doc.text(attnTo, marginX + 16, cursor)
    }
    doc.setTextColor(15, 23, 42)
    doc.text(`Ref.: ${quote.ref || quote.quoteNumber || '-'}`, pageWidth - marginX, cursor, { align: 'right' })

    cursor += 4.8
    doc.setTextColor(15, 23, 42)
    doc.text(companyName, marginX, cursor)
    doc.text('Date :', pageWidth - marginX - 44, cursor)
    doc.text(formatLongQuoteDate(quote.date), pageWidth - marginX, cursor, { align: 'right' })

    cursor += 4.8
    doc.text(`Location: ${quote.location || 'Jubail, KSA'}`, marginX, cursor)

    cursor += 8
    if (quote.project || isValve) {
      doc.setTextColor(...RED_RGB)
      doc.text(`Project : ${quote.project || '-'}`, marginX, cursor)
      cursor += 7.5
    }

    const greeting1 = 'Dear Sir,  Thank you very much for your inquiry regarding our services.'
    const greeting2 =
      quote.introParagraph &&
      quote.introParagraph.trim() !== 'We are pleased to submit our quotation for the following services:'
        ? quote.introParagraph.trim()
        : 'We appreciate the opportunity to assist your esteemed organization and look forward to the possibility of serving your needs with the highest standards of quality and performance.'

    doc.setFont('times', 'bold')
    doc.setFontSize(9.2)
    doc.setTextColor(15, 23, 42)
    doc.text(greeting1, marginX, cursor)
    cursor += 4.3
    const wrappedValveIntro = doc.splitTextToSize(greeting2, contentWidth) as string[]
    for (const part of wrappedValveIntro) {
      ensureSpace(5)
      doc.text(part, marginX, cursor)
      cursor += 4.1
    }
    cursor += 3

    const rateNote = quote.rateNote?.trim() || '(Pass or Fail)'
    const head = isValve
      ? [[
          'S No',
          'Description',
          'SIZE\n(Inch)',
          'Class',
          'QTY',
          `Unit Rate\nin SAR\n${rateNote}`,
          `Amount in\nSAR\n${rateNote}`,
          'Remarks',
        ]]
      : [['S No', 'Description', 'Unit', 'QTY', 'Unit Rate\nin SAR', 'Amount\nin SAR', 'Remarks']]

    const itemBody = items.map((item, idx) => {
      const qty = safeNumber(item.quantity)
      const rate = safeNumber(item.rate)
      const amount = safeNumber(item.amount, qty * rate)
      if (isValve) {
        return [
          String(item.sNo ?? idx + 1),
          itemDescription(item, true),
          item.sizeInch || '-',
          item.classRating || '-',
          formatPaddedQty(qty),
          formatNumber(rate),
          formatNumber(amount),
          item.remarks || '',
        ]
      }
      return [
        String(item.sNo ?? idx + 1),
        itemDescription(item, true),
        item.unit || 'PCS',
        formatPaddedQty(qty),
        formatNumber(rate),
        formatNumber(amount),
        item.remarks || '',
      ]
    })

    const vatBannerRow = isValve
      ? [
          { content: '' },
          {
            content: quote.vatNote || `Vat ${vatRateOf(quote)}% will be added to all invoices`,
            colSpan: 6,
            styles: {
              halign: 'center' as const,
              fontStyle: 'bold' as const,
              textColor: RED_RGB,
            },
          },
          { content: '' },
        ]
      : [
          { content: '' },
          {
            content: quote.vatNote || `Vat ${vatRateOf(quote)}% will be added to all invoices`,
            colSpan: 5,
            styles: {
              halign: 'center' as const,
              fontStyle: 'bold' as const,
              textColor: RED_RGB,
            },
          },
          { content: '' },
        ]

    const optionalTotalsRows = quote.showTot
      ? [
          [
            { content: '' },
            { content: 'Total Amount (SAR)', colSpan: isValve ? 5 : 4, styles: { halign: 'right' as const, fontStyle: 'bold' as const } },
            { content: formatNumber(subtotalOf(quote)), styles: { halign: 'right' as const, fontStyle: 'bold' as const } },
            { content: '' },
          ],
          [
            { content: '' },
            { content: `VAT ${vatRateOf(quote)}% (SAR)`, colSpan: isValve ? 5 : 4, styles: { halign: 'right' as const, fontStyle: 'bold' as const } },
            { content: formatNumber(taxOf(quote)), styles: { halign: 'right' as const, fontStyle: 'bold' as const } },
            { content: '' },
          ],
          [
            { content: '' },
            { content: 'Net Total (SAR)', colSpan: isValve ? 5 : 4, styles: { halign: 'right' as const, fontStyle: 'bold' as const } },
            { content: formatNumber(totalOf(quote)), styles: { halign: 'right' as const, fontStyle: 'bold' as const } },
            { content: '' },
          ],
        ]
      : []

    autoTable(doc, {
      head,
      body: [...itemBody, vatBannerRow, ...optionalTotalsRows],
      startY: cursor,
      theme: 'grid',
      headStyles: {
        fillColor: SILVER_HEADER_RGB,
        textColor: [15, 23, 42],
        lineColor: [15, 23, 42],
        lineWidth: 0.3,
        font: 'times',
        fontSize: 8.5,
        fontStyle: 'bold',
        halign: 'center',
        valign: 'middle',
      },
      bodyStyles: {
        font: 'times',
        fontSize: 8.5,
        textColor: [15, 23, 42],
        lineColor: [15, 23, 42],
        lineWidth: 0.3,
        valign: 'middle',
        fillColor: false,
      },
      columnStyles: isValve
        ? {
            0: { cellWidth: 10, halign: 'center' },
            1: { cellWidth: 50, halign: 'left' },
            2: { cellWidth: 16, halign: 'center' },
            3: { cellWidth: 18, halign: 'center' },
            4: { cellWidth: 12, halign: 'center' },
            5: { cellWidth: 23, halign: 'center' },
            6: { cellWidth: 23, halign: 'center' },
            7: { cellWidth: 34, halign: 'left' },
          }
        : {
            0: { cellWidth: 12, halign: 'center' },
            1: { cellWidth: 74, halign: 'left' },
            2: { cellWidth: 16, halign: 'center' },
            3: { cellWidth: 14, halign: 'center' },
            4: { cellWidth: 24, halign: 'right' },
            5: { cellWidth: 24, halign: 'right' },
            6: { cellWidth: 22, halign: 'left' },
          },
      margin: { top: topReserve, bottom: bottomReserve, left: marginX, right: marginX },
      styles: { cellPadding: 1.8, overflow: 'linebreak' },
    })

    cursor = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? cursor + 24) + 7

    const drawUnderlinedBlackHeading = (title: string) => {
      ensureSpace(12)
      doc.setFont('times', 'bold')
      doc.setFontSize(9.8)
      doc.setTextColor(15, 23, 42)
      doc.text(title, marginX, cursor)
      const width = doc.getTextWidth(title)
      doc.setDrawColor(15, 23, 42)
      doc.setLineWidth(0.35)
      doc.line(marginX, cursor + 0.9, marginX + width, cursor + 0.9)
      cursor += 5.5
    }

    const drawBlackLines = (lines: string[], highlightVat = false) => {
      doc.setFont('times', 'normal')
      doc.setFontSize(8.8)
      for (const line of lines) {
        const isVatLine = highlightVat && /\bvat\b/i.test(line)
        doc.setTextColor(...(isVatLine ? RED_RGB : ([15, 23, 42] as [number, number, number])))
        const parts = doc.splitTextToSize(line, contentWidth) as string[]
        for (const part of parts) {
          ensureSpace(4.8)
          doc.text(part, marginX, cursor)
          cursor += 4.2
        }
        cursor += 0.6
      }
      doc.setTextColor(15, 23, 42)
    }

    if (isValve) {
      const scopeItems = listOrDefault(quote.scopeOfWork, DEFAULT_SCOPE_OF_WORK, 4)
      drawUnderlinedBlackHeading('The above Price is inclusive of the following-UIC SCOPE OF WORK')
      drawBlackLines(scopeItems.map((line, idx) => `${idx + 1}) ${line}`))
      cursor += 4

      const provisionItems = listOrDefault(quote.clientProvisions, DEFAULT_CLIENT_PROVISIONS, 8)
      drawUnderlinedBlackHeading(`Provisions by ${companyName}:`)
      drawBlackLines(provisionItems.map((line, idx) => `${idx + 1}) ${line}`), true)
    } else {
      drawUnderlinedBlackHeading('Terms & Conditions:')
      drawBlackLines(numberedLines(quote.terms, DEFAULT_TERMS, 9).map((l, i) => `${i + 1}) ${l}`))
      cursor += 3
      drawUnderlinedBlackHeading('Important Note:')
      drawBlackLines(numberedLines(quote.notes, DEFAULT_IMPORTANT_NOTES, 3).map((l, i) => `${i + 1}) ${l}`))
    }

    cursor += 4
    drawBlackLines((quote.closingNote || CLOSING_NOTE).split(/\r?\n/).filter(Boolean))
    cursor += 3

    ensureSpace(signatureEnabled(quote, settings) ? 34 : 10)
    doc.setFont('times', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(15, 23, 42)
    doc.text('With Thanks & Best Regards,', marginX, cursor)
    cursor += 5
  }

  // Signature block (shared)
  if (signatureEnabled(quote, settings)) {
    const sigImage = await pdfSignature(signatureSource(quote, settings))
    if (sigImage) {
      try {
        doc.addImage(sigImage.data, sigImage.format, marginX, cursor, 48, 16)
      } catch {
        // Ignore broken image
      }
      cursor += 18
    } else {
      cursor += 3
    }
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(15, 23, 42)
    doc.text(signatureName(quote, settings), marginX, cursor)
    cursor += 4.3
    const designation = signatureDesignation(quote, settings)
    if (designation) {
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8.5)
      doc.setTextColor(71, 85, 105)
      doc.text(designation, marginX, cursor)
      cursor += 4.3
    }
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8.5)
    doc.text(settings.company.name || 'Universal Inspection Co. Ltd.', marginX, cursor)
  }

  // Annexure pages
  for (const page of quote.annexurePages || []) {
    if (!page.title?.trim() && !page.content?.trim()) continue
    doc.addPage()
    cursor = topReserve
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10.5)
    doc.setTextColor(...NAVY_RGB)
    doc.text(page.title?.trim() || 'Annexure', marginX, cursor)
    cursor += 6
    if (page.content?.trim()) {
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8.8)
      doc.setTextColor(30, 41, 59)
      for (const line of page.content.split(/\r?\n/)) {
        const parts = doc.splitTextToSize(line, contentWidth) as string[]
        for (const part of parts) {
          ensureSpace(5)
          doc.text(part, marginX, cursor)
          cursor += 4.3
        }
      }
    }
  }

  // Stamp header, footer, watermark, and page numbers onto every page
  const totalPages = doc.getNumberOfPages()
  const showBanner = settings.letterhead?.showLogo !== false
  const showHeader = showBanner && settings.letterhead?.showHeaderImage !== false
  const showFooter = showBanner && settings.letterhead?.showFooterImage !== false
  const wmScale = Math.min(1.5, Math.max(0.4, settings.letterhead?.watermarkScale ?? 1))
  const wmPosition: WatermarkPosition = settings.letterhead?.watermarkPosition ?? 'center'

  for (let page = 1; page <= totalPages; page += 1) {
    doc.setPage(page)

    if (pdfWatermark) {
      const wmW = Math.min(contentWidth, 88 * wmScale)
      const wmH = (wmW * pdfWatermark.height) / Math.max(1, pdfWatermark.width)
      let wmX = (pageWidth - wmW) / 2
      let wmY = (pageHeight - wmH) / 2 + 6
      if (wmPosition === 'top-left') {
        wmX = marginX + 2
        wmY = topReserve + 4
      } else if (wmPosition === 'top-right') {
        wmX = pageWidth - marginX - wmW - 2
        wmY = topReserve + 4
      } else if (wmPosition === 'bottom-left') {
        wmX = marginX + 2
        wmY = pageHeight - bottomReserve - wmH - 4
      } else if (wmPosition === 'bottom-right') {
        wmX = pageWidth - marginX - wmW - 2
        wmY = pageHeight - bottomReserve - wmH - 4
      }
      doc.addImage(pdfWatermark.data, pdfWatermark.format, wmX, wmY, wmW, wmH)
    }

    // Header rendering: custom header image overrides default banner when set & visible
    if (showHeader && customHeaderAsset) {
      const fitted = fitRect(customHeaderAsset.width, customHeaderAsset.height, pageWidth - 16, 26)
      doc.addImage(
        customHeaderAsset.data,
        customHeaderAsset.format,
        (pageWidth - fitted.width) / 2,
        3.5,
        fitted.width,
        fitted.height,
      )
    } else if (showHeader && effectiveStyle === 'standard-navy' && !isValve && navyHeader) {
      doc.addImage(navyHeader.data, navyHeader.format, 0, 0, pageWidth, 27)
    } else if (showHeader && whiteHeaderAsset) {
      const fitted = fitRect(whiteHeaderAsset.width, whiteHeaderAsset.height, pageWidth - 16, 27)
      doc.addImage(whiteHeaderAsset.data, whiteHeaderAsset.format, 8, 4, fitted.width, fitted.height)
    }

    // Footer rendering: custom footer image overrides default footer when set & visible
    if (showFooter && customFooterAsset) {
      const fitted = fitRect(customFooterAsset.width, customFooterAsset.height, pageWidth - 16, 18)
      doc.addImage(
        customFooterAsset.data,
        customFooterAsset.format,
        (pageWidth - fitted.width) / 2,
        pageHeight - fitted.height - 2,
        fitted.width,
        fitted.height,
      )
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8)
      doc.setTextColor(71, 85, 105)
      doc.text(`Page ${page} of ${totalPages}`, pageWidth - marginX, pageHeight - 2.5, { align: 'right' })
    } else if (effectiveStyle === 'standard-navy' && !isValve) {
      if (showFooter && navyFooter) {
        const footerH = 18
        doc.addImage(navyFooter.data, navyFooter.format, 0, pageHeight - footerH, pageWidth, footerH)
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(8)
        doc.setTextColor(255, 255, 255)
        doc.text(`Page ${page} of ${totalPages}`, pageWidth / 2, pageHeight - 4.2, { align: 'center' })
      } else {
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(8)
        doc.setTextColor(71, 85, 105)
        doc.text(`Page ${page} of ${totalPages}`, pageWidth - marginX, pageHeight - 6, { align: 'right' })
      }
    } else {
      if (showFooter && whiteFooterAsset) {
        const fitted = fitRect(whiteFooterAsset.width, whiteFooterAsset.height, pageWidth - 16, 18)
        doc.addImage(
          whiteFooterAsset.data,
          whiteFooterAsset.format,
          8,
          pageHeight - fitted.height - 2,
          fitted.width,
          fitted.height,
        )
      }
      doc.setFont('times', 'bold')
      doc.setFontSize(11)
      doc.setTextColor(15, 23, 42)
      doc.text(`Page ${page} of ${totalPages}`, pageWidth - 9, pageHeight - 4, { align: 'right' })
    }
  }

  const safeFile = `${heading.replace(/[\\/?*\[\]:]/g, ' ').slice(0, 48).trim()}_${quote.quoteNumber}`
  doc.save(`${safeFile}.pdf`)
}

async function downloadWorkbook(workbook: ExcelJS.Workbook, fileName: string): Promise<void> {
  const buffer = await workbook.xlsx.writeBuffer()
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const THIN_GRAY_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  left: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  bottom: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  right: { style: 'thin', color: { argb: 'FFD9D9D9' } },
}

const THIN_BLACK_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FF1E293B' } },
  left: { style: 'thin', color: { argb: 'FF1E293B' } },
  bottom: { style: 'thin', color: { argb: 'FF1E293B' } },
  right: { style: 'thin', color: { argb: 'FF1E293B' } },
}

/**
 * Builds the styled Excel workbook using ExcelJS matching Standard or Valve layouts.
 * Exported directly to support both download and automated inspection.
 */
export async function buildQuotationWorkbook(
  quote: Quotation,
  settings: Settings,
): Promise<{ workbook: ExcelJS.Workbook; fileName: string }> {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = settings.company.name || 'Universal Inspection Co. Ltd.'
  workbook.created = new Date()

  const isValve = quote.type === 'valve'
  const effectiveStyle = resolveEffectiveStyle(quote, settings)
  const companyName = companyNameOf(quote)
  const attnTo = attnToOf(quote)
  const heading = headingOf(quote)
  const items = quote.items || []
  const totalQty = items.reduce((sum, item) => sum + safeNumber(item.quantity), 0)

  const showBanner = settings.letterhead?.showLogo !== false
  const showHeader = showBanner && settings.letterhead?.showHeaderImage !== false
  const showFooter = showBanner && settings.letterhead?.showFooterImage !== false
  const customHeaderSrc = (settings.letterhead?.headerImage || '').trim()
  const customFooterSrc = (settings.letterhead?.footerImage || '').trim()

  const [whiteHeaderAsset, whiteFooterAsset, customHeaderExcel, customFooterExcel, fallbackHeaderPdf] = await Promise.all([
    loadExcelImageAsset('./assets/aistudio/letter_head_UIC_bec4c0c3.png'),
    loadExcelImageAsset('./assets/aistudio/letter_foot_UIC_8f7778cc.png'),
    customHeaderSrc ? loadExcelImageAsset(customHeaderSrc) : Promise.resolve(null),
    customFooterSrc ? loadExcelImageAsset(customFooterSrc) : Promise.resolve(null),
    loadImageAsset('./assets/aistudio/letter_head_UIC_bec4c0c3.png'),
  ])

  const { excelWatermarkBuf } = await buildWatermarkAssets(settings, fallbackHeaderPdf)
  const headerImgAsset = customHeaderExcel || whiteHeaderAsset
  const footerImgAsset = customFooterExcel || whiteFooterAsset

  const crValue =
    settings.company.vatNumber === '100123456789001' || !settings.company.vatNumber
      ? '2055011643'
      : settings.company.vatNumber
  const companyHeaderLabel = settings.company.name || 'UNIVERSAL INSPECTION CO. LTD.'
  const footerContactText = `${settings.company.address || 'P.O. Box No. 2072, Jubail 31951, K.S.A.'}  |  Tel: ${settings.company.phone || '+966 13 367 0515'}  |  ${settings.company.website || 'www.ui.com.sa'}`

  const attachWatermarkAndPrintHeaderFooter = (sheet: ExcelJS.Worksheet) => {
    sheet.pageSetup.margins = {
      left: 0.45,
      right: 0.45,
      top: 0.65,
      bottom: 0.65,
      header: 0.25,
      footer: 0.25,
    }
    sheet.headerFooter = {
      oddHeader: `&L${companyHeaderLabel}&R${quote.ref || quote.quoteNumber}`,
      oddFooter: `&L${settings.company.address || 'Jubail 31951, K.S.A.'}&CPage &P of &N&R${settings.company.website || 'www.ui.com.sa'}`,
    }
    if (excelWatermarkBuf) {
      const wmId = workbook.addImage({ buffer: excelWatermarkBuf, extension: 'png' })
      sheet.addBackgroundImage(wmId)
    }
  }

  const appendExcelSignature = (sheet: ExcelJS.Worksheet, startRow: number, totalCols: number): number => {
    if (!signatureEnabled(quote, settings)) return startRow
    let r = startRow
    const endCol = totalCols === 5 ? 'E' : 'H'
    const sigName = signatureName(quote, settings)
    const sigDesig = signatureDesignation(quote, settings)

    sheet.mergeCells(`A${r}:${endCol}${r}`)
    sheet.getCell(`A${r}`).value = sigName
    sheet.getCell(`A${r}`).font = { name: isValve ? 'Times New Roman' : 'Calibri', size: 10.5, bold: true }
    sheet.getRow(r).height = 20
    r += 1

    if (sigDesig) {
      sheet.mergeCells(`A${r}:${endCol}${r}`)
      sheet.getCell(`A${r}`).value = sigDesig
      sheet.getCell(`A${r}`).font = { name: isValve ? 'Times New Roman' : 'Calibri', size: 9.5, color: { argb: 'FF475569' } }
      sheet.getRow(r).height = 18
      r += 1
    }

    sheet.mergeCells(`A${r}:${endCol}${r}`)
    sheet.getCell(`A${r}`).value = settings.company.name || 'Universal Inspection Co. Ltd.'
    sheet.getCell(`A${r}`).font = { name: isValve ? 'Times New Roman' : 'Calibri', size: 9.5, color: { argb: 'FF475569' } }
    sheet.getRow(r).height = 18
    return r + 1
  }

  if (!isValve && effectiveStyle === 'standard-navy') {
    const sheet = workbook.addWorksheet(sheetTitleFromHeading(heading), {
      views: [{ showGridLines: true }],
      pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    })
    attachWatermarkAndPrintHeaderFooter(sheet)

    const standardCols = [8, 52, 12, 20, 20]
    const totalColsWidth = standardCols.reduce((sum, w) => sum + w, 0) // 112
    sheet.columns = standardCols.map((width) => ({ width }))

    let rowCursor = 1
    if (showHeader && customHeaderExcel) {
      const imgId = workbook.addImage({ buffer: customHeaderExcel.buffer, extension: customHeaderExcel.extension })
      const fitted = fitRect(customHeaderExcel.width, customHeaderExcel.height, 640, 108)
      sheet.addImage(imgId, {
        tl: { col: 0, row: 0 },
        ext: { width: fitted.width, height: fitted.height },
      })
      sheet.getRow(1).height = 24
      sheet.getRow(2).height = 24
      sheet.getRow(3).height = 24
      sheet.getRow(4).height = 18
      rowCursor = 5
    } else if (showHeader) {
      sheet.mergeCells('A1:E1')
      const h1 = sheet.getCell('A1')
      h1.value = `${companyHeaderLabel.toUpperCase()}   |   الشركة العالمية لخدمات التفتيش المحدودة`
      h1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: UIC_NAVY_ARGB } }
      h1.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FFFFFFFF' } }
      h1.alignment = { horizontal: 'center', vertical: 'middle' }
      sheet.getRow(1).height = 28

      sheet.mergeCells('A2:E2')
      const h2 = sheet.getCell('A2')
      h2.value = `CR No. ${crValue}  ·  ${settings.company.address || 'P.O. Box No. 2072, Jubail 31951, K.S.A.'}  ·  ${settings.company.website || 'www.ui.com.sa'}`
      h2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: UIC_NAVY_ARGB } }
      h2.font = { name: 'Calibri', size: 9.5, color: { argb: 'FFE2E8F0' } }
      h2.alignment = { horizontal: 'center', vertical: 'middle' }
      sheet.getRow(2).height = 20

      sheet.getRow(3).height = 8
      rowCursor = 4
    }

    // Navy Title Strip
    sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
    const titleCell = sheet.getCell(`A${rowCursor}`)
    titleCell.value = heading
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: UIC_NAVY_ARGB } }
    titleCell.font = { name: 'Calibri', size: 12, bold: true, color: { argb: 'FFFFFFFF' } }
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' }
    sheet.getRow(rowCursor).height = 26
    rowCursor += 1

    // Metadata
    sheet.getCell(`A${rowCursor}`).value = 'Attn To:'
    sheet.getCell(`A${rowCursor}`).font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: UIC_NAVY_ARGB } }
    sheet.mergeCells(`B${rowCursor}:C${rowCursor}`)
    sheet.getCell(`B${rowCursor}`).value = attnTo || ''
    sheet.getCell(`B${rowCursor}`).font = { name: 'Calibri', size: 10.5, bold: true }
    sheet.getCell(`D${rowCursor}`).value = 'Ref.:'
    sheet.getCell(`D${rowCursor}`).font = { name: 'Calibri', size: 10.5, bold: true }
    sheet.getCell(`D${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle' }
    sheet.getCell(`E${rowCursor}`).value = quote.ref || quote.quoteNumber
    sheet.getCell(`E${rowCursor}`).font = { name: 'Calibri', size: 10.5, bold: true }
    sheet.getCell(`E${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle' }
    sheet.getRow(rowCursor).height = 20
    rowCursor += 1

    sheet.mergeCells(`A${rowCursor}:C${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = companyName
    sheet.getCell(`A${rowCursor}`).font = { name: 'Calibri', size: 11, bold: true }
    sheet.getCell(`D${rowCursor}`).value = 'Date :'
    sheet.getCell(`D${rowCursor}`).font = { name: 'Calibri', size: 10.5, bold: true }
    sheet.getCell(`D${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle' }
    sheet.getCell(`E${rowCursor}`).value = formatShortQuoteDate(quote.date)
    sheet.getCell(`E${rowCursor}`).font = { name: 'Calibri', size: 10.5, bold: true }
    sheet.getCell(`E${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle' }
    sheet.getRow(rowCursor).height = 20
    rowCursor += 1

    sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = `Location: ${quote.location || '-'}`
    sheet.getCell(`A${rowCursor}`).font = { name: 'Calibri', size: 10.5, bold: true }
    sheet.getRow(rowCursor).height = 20
    rowCursor += 1

    if (quote.project) {
      sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
      sheet.getCell(`A${rowCursor}`).value = `Project: ${quote.project}`
      sheet.getCell(`A${rowCursor}`).font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: UIC_NAVY_ARGB } }
      sheet.getRow(rowCursor).height = 20
      rowCursor += 1
    }

    sheet.getRow(rowCursor).height = 8
    rowCursor += 1

    const greetingLine1 = 'Dear Sir, Thank you very much for your inquiry regarding our services.'
    const greetingLine2 =
      quote.introParagraph &&
      quote.introParagraph.trim() !== 'We are pleased to submit our quotation for the following services:'
        ? quote.introParagraph.trim()
        : 'We appreciate the opportunity to assist your esteemed organization and look forward to the possibility of serving your needs with the highest standards of quality and performance.'
    const greetingText = `${greetingLine1}\n${greetingLine2}`

    sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = greetingText
    sheet.getCell(`A${rowCursor}`).font = { name: 'Calibri', size: 10, bold: true }
    sheet.getCell(`A${rowCursor}`).alignment = { wrapText: true, vertical: 'middle' }
    sheet.getRow(rowCursor).height = estimateExcelRowHeight(
      [{ text: greetingText, width: totalColsWidth }],
      15,
      44,
      10,
    )
    rowCursor += 2

    // Table Header
    const headerRow = sheet.getRow(rowCursor)
    headerRow.values = ['S No', 'Description', 'Qty', 'Unit Rate (SAR)', 'Amount (SAR)']
    headerRow.height = 28
    headerRow.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: UIC_NAVY_ARGB } }
      cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } }
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
      cell.border = THIN_GRAY_BORDER
    })
    rowCursor += 1

    // Line items
    items.forEach((item, index) => {
      const qty = safeNumber(item.quantity)
      const rate = safeNumber(item.rate)
      const amount = safeNumber(item.amount, qty * rate)
      const descText = itemDescription(item, true)
      const r = sheet.getRow(rowCursor)
      r.values = [
        item.sNo ?? index + 1,
        descText,
        qty,
        rate,
        amount,
      ]
      r.height = estimateExcelRowHeight([{ text: descText, width: standardCols[1] }], 14.5, 22, 8)
      r.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(2).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
      r.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(3).numFmt = '00'
      r.getCell(4).alignment = { horizontal: 'right', vertical: 'middle' }
      r.getCell(4).numFmt = '#,##0.00'
      r.getCell(5).alignment = { horizontal: 'right', vertical: 'middle' }
      r.getCell(5).numFmt = '#,##0.00'
      r.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 10 }
        cell.border = THIN_GRAY_BORDER
      })
      rowCursor += 1
    })

    // Requested total quantities row
    const qtyRow = sheet.getRow(rowCursor)
    qtyRow.values = ['', 'REQUESTED TOTAL QUANTITIES', totalQty, '', '']
    qtyRow.height = 22
    qtyRow.getCell(2).alignment = { horizontal: 'right', vertical: 'middle' }
    qtyRow.getCell(2).font = { name: 'Calibri', size: 10, bold: true, color: { argb: UIC_NAVY_ARGB } }
    qtyRow.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' }
    qtyRow.getCell(3).font = { name: 'Calibri', size: 10, bold: true }
    qtyRow.eachCell((cell) => { cell.border = THIN_GRAY_BORDER })
    rowCursor += 1

    // Subtotal & VAT
    const addSummaryLine = (label: string, amount: number, navyFill = false) => {
      sheet.mergeCells(`B${rowCursor}:D${rowCursor}`)
      const r = sheet.getRow(rowCursor)
      r.getCell(2).value = label
      r.getCell(2).alignment = { horizontal: 'right', vertical: 'middle' }
      r.getCell(5).value = amount
      r.getCell(5).alignment = { horizontal: 'right', vertical: 'middle' }
      r.getCell(5).numFmt = '#,##0.00'
      r.height = 23
      for (let c = 1; c <= 5; c += 1) {
        const cell = r.getCell(c)
        cell.border = THIN_GRAY_BORDER
        if (navyFill) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: UIC_NAVY_ARGB } }
          cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } }
        } else {
          cell.font = { name: 'Calibri', size: 10, bold: true }
        }
      }
      rowCursor += 1
    }

    addSummaryLine('Total Amount', subtotalOf(quote), false)
    addSummaryLine(`Vat Amount ${vatRateOf(quote)}%`, taxOf(quote), false)
    addSummaryLine('Net Total Amount', totalOf(quote), true)

    rowCursor += 1
    const addTextSection = (title: string, lines: string[]) => {
      sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
      const headingCell = sheet.getCell(`A${rowCursor}`)
      headingCell.value = title
      headingCell.font = { name: 'Calibri', size: 10.5, bold: true, underline: true, color: { argb: UIC_NAVY_ARGB } }
      sheet.getRow(rowCursor).height = 20
      rowCursor += 1
      for (const line of lines) {
        sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
        const c = sheet.getCell(`A${rowCursor}`)
        c.value = line
        c.font = { name: 'Calibri', size: 9.5 }
        c.alignment = { wrapText: true, vertical: 'middle' }
        sheet.getRow(rowCursor).height = estimateExcelRowHeight(
          [{ text: line, width: totalColsWidth }],
          14.5,
          20,
          8,
        )
        rowCursor += 1
      }
      rowCursor += 1
    }

    addTextSection('Terms & Conditions:', numberedLines(quote.terms, DEFAULT_TERMS, 9).map((l, i) => `${i + 1}) ${l}`))
    addTextSection('Important Note:', numberedLines(quote.notes, DEFAULT_IMPORTANT_NOTES, 3).map((l, i) => `${i + 1}) ${l}`))
    addTextSection('Confidentiality:', [CONFIDENTIALITY_NOTE])
    addTextSection('Closing:', [...(quote.closingNote || CLOSING_NOTE).split(/\r?\n/).filter(Boolean), 'Thanks & Best Regards,'])

    rowCursor = appendExcelSignature(sheet, rowCursor, 5)

    // Footer bar or custom footer image
    if (showFooter && customFooterExcel) {
      const footId = workbook.addImage({ buffer: customFooterExcel.buffer, extension: customFooterExcel.extension })
      const fitted = fitRect(customFooterExcel.width, customFooterExcel.height, 640, 80)
      sheet.addImage(footId, {
        tl: { col: 0, row: rowCursor },
        ext: { width: fitted.width, height: fitted.height },
      })
    } else if (showFooter) {
      sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
      const footCell = sheet.getCell(`A${rowCursor}`)
      footCell.value = footerContactText
      footCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: UIC_NAVY_ARGB } }
      footCell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FFFFFFFF' } }
      footCell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
      sheet.getRow(rowCursor).height = 26
    }
  } else {
    // =========================================================================
    // VALVE HYDRO TEST EXCEL (`Format _Valve Test` — matching 95161-Mia Arabia)
    // =========================================================================
    const sheetName = isValve ? 'Format _Valve Test' : sheetTitleFromHeading(heading)
    const sheet = workbook.addWorksheet(sheetName, {
      views: [{ showGridLines: true }],
      pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    })
    attachWatermarkAndPrintHeaderFooter(sheet)

    const valveCols = [8, 32, 12, 13, 9, 18, 18, 28]
    const totalColsWidth = valveCols.reduce((sum, w) => sum + w, 0) // 138
    sheet.columns = valveCols.map((width) => ({ width }))

    let rowCursor = 1
    if (showHeader && headerImgAsset) {
      const imgId = workbook.addImage({ buffer: headerImgAsset.buffer, extension: headerImgAsset.extension })
      const fitted = fitRect(headerImgAsset.width, headerImgAsset.height, 760, 112)
      sheet.addImage(imgId, {
        tl: { col: 0, row: 0 },
        ext: { width: fitted.width, height: fitted.height },
      })
      sheet.getRow(1).height = 24
      sheet.getRow(2).height = 24
      sheet.getRow(3).height = 24
      sheet.getRow(4).height = 20
      rowCursor = 5
    } else if (showHeader) {
      sheet.mergeCells('A1:H1')
      sheet.getCell('A1').value = companyHeaderLabel
      sheet.getCell('A1').font = { name: 'Times New Roman', size: 14, bold: true, color: { argb: UIC_NAVY_ARGB } }
      sheet.getRow(1).height = 24
      rowCursor = 3
    }

    // Silver-gray bordered title strip
    sheet.mergeCells(`A${rowCursor}:H${rowCursor}`)
    const titleCell = sheet.getCell(`A${rowCursor}`)
    titleCell.value = heading
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1D5DB' } }
    titleCell.font = { name: 'Times New Roman', size: 12, bold: true, color: { argb: 'FF0F172A' } }
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' }
    for (let c = 1; c <= 8; c += 1) {
      sheet.getRow(rowCursor).getCell(c).border = THIN_BLACK_BORDER
    }
    sheet.getRow(rowCursor).height = 24
    rowCursor += 2

    // Metadata
    sheet.getCell(`A${rowCursor}`).value = 'Attn To:'
    sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true, color: { argb: 'FFDC2626' } }
    sheet.mergeCells(`B${rowCursor}:E${rowCursor}`)
    sheet.getCell(`B${rowCursor}`).value = attnTo
    sheet.getCell(`B${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`F${rowCursor}`).value = 'Ref.:'
    sheet.getCell(`F${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`F${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle' }
    sheet.mergeCells(`G${rowCursor}:H${rowCursor}`)
    sheet.getCell(`G${rowCursor}`).value = quote.ref || quote.quoteNumber
    sheet.getCell(`G${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`G${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle' }
    sheet.getRow(rowCursor).height = 20
    rowCursor += 1

    sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = companyName
    sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`F${rowCursor}`).value = 'Date :'
    sheet.getCell(`F${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`F${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle' }
    sheet.mergeCells(`G${rowCursor}:H${rowCursor}`)
    sheet.getCell(`G${rowCursor}`).value = formatLongQuoteDate(quote.date)
    sheet.getCell(`G${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`G${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle' }
    sheet.getRow(rowCursor).height = 20
    rowCursor += 1

    sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = `Location: ${quote.location || 'Jubail, KSA'}`
    sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getRow(rowCursor).height = 20
    rowCursor += 2

    if (quote.project || isValve) {
      sheet.mergeCells(`A${rowCursor}:H${rowCursor}`)
      sheet.getCell(`A${rowCursor}`).value = `Project : ${quote.project || '-'}`
      sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true, color: { argb: 'FFDC2626' } }
      sheet.getRow(rowCursor).height = 20
      rowCursor += 2
    }

    const greetingLine1 = 'Dear Sir, Thank you very much for your inquiry regarding our services.'
    const greetingLine2 =
      quote.introParagraph &&
      quote.introParagraph.trim() !== 'We are pleased to submit our quotation for the following services:'
        ? quote.introParagraph.trim()
        : 'We appreciate the opportunity to assist your esteemed organization and look forward to the possibility of serving your needs with the highest standards of quality and performance.'
    const greetingText = `${greetingLine1}\n${greetingLine2}`

    sheet.mergeCells(`A${rowCursor}:H${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = greetingText
    sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 10, bold: true }
    sheet.getCell(`A${rowCursor}`).alignment = { wrapText: true, vertical: 'middle' }
    sheet.getRow(rowCursor).height = estimateExcelRowHeight(
      [{ text: greetingText, width: totalColsWidth }],
      15,
      44,
      10,
    )
    rowCursor += 2

    const rateNote = quote.rateNote?.trim() || '(Pass or Fail)'
    const hdrRow = sheet.getRow(rowCursor)
    hdrRow.values = [
      'S No',
      'Description',
      'SIZE (Inch)',
      'Class',
      'QTY',
      `Unit Rate in SAR\n${rateNote}`,
      `Amount in SAR\n${rateNote}`,
      'Remarks',
    ]
    hdrRow.height = 48
    hdrRow.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFCBD5E1' } }
      cell.font = { name: 'Times New Roman', size: 10, bold: true, color: { argb: 'FF0F172A' } }
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
      cell.border = THIN_BLACK_BORDER
    })
    rowCursor += 1

    items.forEach((item, idx) => {
      const qty = safeNumber(item.quantity)
      const rate = safeNumber(item.rate)
      const amount = safeNumber(item.amount, qty * rate)
      const descText = itemDescription(item, true)
      const remarksText = item.remarks || ''
      const r = sheet.getRow(rowCursor)
      r.values = [
        item.sNo ?? idx + 1,
        descText,
        item.sizeInch || '',
        item.classRating || '',
        qty,
        rate,
        amount,
        remarksText,
      ]
      r.height = estimateExcelRowHeight(
        [
          { text: descText, width: valveCols[1] },
          { text: remarksText, width: valveCols[7] },
        ],
        14.5,
        22,
        8,
      )
      r.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(2).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
      r.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(4).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(5).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(5).numFmt = '00'
      r.getCell(6).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(6).numFmt = '#,##0.00'
      r.getCell(7).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(7).numFmt = '#,##0.00'
      r.getCell(8).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
      r.eachCell((cell) => {
        cell.font = { name: 'Times New Roman', size: 10 }
        cell.border = THIN_BLACK_BORDER
      })
      rowCursor += 1
    })

    // VAT note bottom row inside table
    sheet.mergeCells(`B${rowCursor}:G${rowCursor}`)
    const vatRow = sheet.getRow(rowCursor)
    vatRow.getCell(2).value = quote.vatNote || `Vat ${vatRateOf(quote)}% will be added to all invoices`
    vatRow.getCell(2).font = { name: 'Times New Roman', size: 10.5, bold: true, color: { argb: 'FFDC2626' } }
    vatRow.getCell(2).alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    for (let c = 1; c <= 8; c += 1) {
      vatRow.getCell(c).border = THIN_BLACK_BORDER
    }
    vatRow.height = 24
    rowCursor += 2

    if (quote.showTot) {
      const addTot = (label: string, val: number) => {
        const r = sheet.getRow(rowCursor)
        r.getCell(6).value = label
        r.getCell(6).font = { name: 'Times New Roman', size: 10, bold: true }
        r.getCell(6).alignment = { horizontal: 'right', vertical: 'middle' }
        r.getCell(7).value = val
        r.getCell(7).font = { name: 'Times New Roman', size: 10, bold: true }
        r.getCell(7).numFmt = '#,##0.00'
        r.getCell(7).alignment = { horizontal: 'right', vertical: 'middle' }
        r.height = 20
        rowCursor += 1
      }
      addTot('Total Amount', subtotalOf(quote))
      addTot(`VAT ${vatRateOf(quote)}%`, taxOf(quote))
      addTot('Net Total', totalOf(quote))
      rowCursor += 1
    }

    const addValveTextSection = (title: string, lines: string[], redVat = false) => {
      sheet.mergeCells(`A${rowCursor}:H${rowCursor}`)
      const h = sheet.getCell(`A${rowCursor}`)
      h.value = title
      h.font = { name: 'Times New Roman', size: 11, bold: true, underline: true }
      sheet.getRow(rowCursor).height = 22
      rowCursor += 1
      for (const line of lines) {
        sheet.mergeCells(`A${rowCursor}:H${rowCursor}`)
        const c = sheet.getCell(`A${rowCursor}`)
        c.value = line
        const isRed = redVat && /\bvat\b/i.test(line)
        c.font = { name: 'Times New Roman', size: 10, color: isRed ? { argb: 'FFDC2626' } : undefined }
        c.alignment = { wrapText: true, vertical: 'middle' }
        sheet.getRow(rowCursor).height = estimateExcelRowHeight(
          [{ text: line, width: totalColsWidth }],
          14.5,
          20,
          8,
        )
        rowCursor += 1
      }
      rowCursor += 1
    }

    if (isValve) {
      const scopeItems = listOrDefault(quote.scopeOfWork, DEFAULT_SCOPE_OF_WORK, 4)
      addValveTextSection(
        'The above Price is inclusive of the following-UIC SCOPE OF WORK',
        scopeItems.map((l, i) => `${i + 1}) ${l}`),
      )
      const provisionItems = listOrDefault(quote.clientProvisions, DEFAULT_CLIENT_PROVISIONS, 8)
      addValveTextSection(
        `Provisions by ${companyName}:`,
        provisionItems.map((l, i) => `${i + 1}) ${l}`),
        true,
      )
    } else {
      addValveTextSection(
        'Terms & Conditions:',
        numberedLines(quote.terms, DEFAULT_TERMS, 9).map((l, i) => `${i + 1}) ${l}`),
      )
      addValveTextSection(
        'Important Note:',
        numberedLines(quote.notes, DEFAULT_IMPORTANT_NOTES, 3).map((l, i) => `${i + 1}) ${l}`),
      )
    }

    const closingText = quote.closingNote || CLOSING_NOTE
    sheet.mergeCells(`A${rowCursor}:H${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = closingText
    sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 10 }
    sheet.getCell(`A${rowCursor}`).alignment = { wrapText: true, vertical: 'middle' }
    sheet.getRow(rowCursor).height = estimateExcelRowHeight(
      [{ text: closingText, width: totalColsWidth }],
      15,
      30,
      8,
    )
    rowCursor += 2

    sheet.getCell(`A${rowCursor}`).value = 'With Thanks & Best Regards,'
    sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 10.5, bold: true }
    sheet.getRow(rowCursor).height = 20
    rowCursor += 2

    rowCursor = appendExcelSignature(sheet, rowCursor, 8)

    if (showFooter && footerImgAsset) {
      const footImgId = workbook.addImage({ buffer: footerImgAsset.buffer, extension: footerImgAsset.extension })
      const fitted = fitRect(footerImgAsset.width, footerImgAsset.height, 760, 82)
      sheet.addImage(footImgId, {
        tl: { col: 0, row: rowCursor },
        ext: { width: fitted.width, height: fitted.height },
      })
    }
  }

  // Optional Serial Numbers worksheet
  const serialItems = items.filter((item) => Boolean(item.serialNo))
  if (serialItems.length > 0) {
    const sSheet = workbook.addWorksheet('Serial Numbers')
    sSheet.columns = [{ width: 10 }, { width: 55 }, { width: 12 }, { width: 28 }]
    const hdr = sSheet.getRow(1)
    hdr.values = ['Item #', 'Description', 'S No', 'Serial No.']
    hdr.height = 24
    hdr.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: UIC_NAVY_ARGB } }
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } }
      cell.alignment = { horizontal: 'center', vertical: 'middle' }
    })
    serialItems.forEach((item, idx) => {
      const desc = itemDescription(item, false).replace(/\s+S\/N:.*$/i, '').trim()
      const r = sSheet.addRow([
        idx + 1,
        desc,
        item.sNo ?? idx + 1,
        item.serialNo,
      ])
      r.getCell(2).alignment = { wrapText: true, vertical: 'middle' }
      r.height = estimateExcelRowHeight([{ text: desc, width: 55 }], 14.5, 20, 8)
      r.eachCell((cell) => { cell.border = THIN_GRAY_BORDER })
    })
  }

  const safeFile = `${heading.replace(/[\\/?*\[\]:]/g, ' ').slice(0, 48).trim()}_${quote.quoteNumber}.xlsx`
  return { workbook, fileName: safeFile }
}

/**
 * Exports a richly styled Excel workbook using ExcelJS matching the Standard or Valve PDF layouts.
 */
export async function exportQuotationExcel(quote: Quotation, settings: Settings): Promise<void> {
  const { workbook, fileName } = await buildQuotationWorkbook(quote, settings)
  await downloadWorkbook(workbook, fileName)
}

const REPORT_STATUS_STYLE: Record<string, { fill: string; font: string }> = {
  Lost: { fill: 'FFFADBD8', font: 'FF9C0006' },
  Completed: { fill: 'FFE5E7EB', font: 'FF1F2937' },
  'Under Process': { fill: 'FFDBEAFE', font: 'FF1E40AF' },
  'Job Received': { fill: 'FFDCFCE7', font: 'FF166534' },
  'Waiting For PO': { fill: 'FFFEF3C7', font: 'FF92400E' },
  Draft: { fill: 'FFF3F4F6', font: 'FF4B5563' },
}

/**
 * Builds the All-Time Quotation Report workbook matching the reference report image:
 * - Navy #1F4E78 header row with AutoFilter (`A1:N1`)
 * - Generous column widths & wrapText on all text columns so zero content clips
 * - Dynamic row heights across all columns
 * - Bordered `Summary by status` block in `F:H` with live COUNTIF & SUMIF formulas
 */
export function buildAllTimeReportWorkbook(
  quotations: Quotation[],
): { workbook: ExcelJS.Workbook; fileName: string } {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Universal Inspection Co. Ltd.'
  workbook.created = new Date()

  const sheet = workbook.addWorksheet('Quotation Report', {
    views: [{ state: 'frozen', ySplit: 1, showGridLines: true }],
    pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  })

  const reportCols = [
    { key: 'sNo', width: 9 },       // A: S.No
    { key: 'date', width: 14 },     // B: Date
    { key: 'week', width: 12 },     // C: Week
    { key: 'quote', width: 16 },    // D: Quotation
    { key: 'via', width: 26 },      // E: Via
    { key: 'company', width: 34 },  // F: Company Name
    { key: 'code', width: 16 },     // G: Client Code
    { key: 'svc', width: 28 },      // H: Service Type
    { key: 'dept', width: 24 },     // I: Department
    { key: 'spDept', width: 24 },   // J: Specific Dept
    { key: 'location', width: 28 }, // K: Location
    { key: 'status', width: 18 },   // L: Status
    { key: 'amount', width: 22 },   // M: Net Amount (SAR)
    { key: 'remarks', width: 48 },  // N: Remarks
  ]
  sheet.columns = reportCols

  const headerRow = sheet.getRow(1)
  headerRow.values = [
    'S.No', 'Date', 'Week', 'Quotation', 'Via', 'Company Name', 'Client Code',
    'Service Type', 'Department', 'Specific Dept', 'Location', 'Status',
    'Net Amount (SAR)', 'Remarks',
  ]
  headerRow.height = 28
  headerRow.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: REPORT_NAVY_ARGB } }
    cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } }
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF1F4E78' } },
      left: { style: 'thin', color: { argb: 'FF3B6998' } },
      bottom: { style: 'thin', color: { argb: 'FF1F4E78' } },
      right: { style: 'thin', color: { argb: 'FF3B6998' } },
    }
  })

  const weekOf = (date: string): string => {
    const parsed = new Date(date)
    if (Number.isNaN(parsed.getTime())) return '1-Week'
    const start = new Date(parsed.getFullYear(), 0, 1)
    const week = Math.max(1, Math.ceil((parsed.getTime() - start.getTime()) / 604800000))
    return `${week}-Week`
  }

  const sortedQuotes = [...quotations].sort(
    (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
  )

  sortedQuotes.forEach((quote, index) => {
    const statusLabel = quote.statusTracking || quote.status || 'Draft'
    const netAmount = totalOf(quote)
    const rowValues = [
      index + 1,
      formatShortQuoteDate(quote.date),
      weekOf(quote.date),
      quote.quoteNumber,
      quote.via || '',
      companyNameOf(quote),
      quote.clientCode || '',
      quote.svc || (quote.type === 'valve' ? 'Valve Testing' : 'Inspection'),
      quote.dept || '',
      quote.spDept || '',
      quote.location || '',
      statusLabel,
      netAmount,
      quote.notes || '',
    ]
    const row = sheet.addRow(rowValues)
    row.height = estimateExcelRowHeight(
      rowValues.map((val, colIdx) => ({
        text: typeof val === 'number' ? String(val) : String(val || ''),
        width: reportCols[colIdx]?.width || 18,
      })),
      15,
      24,
      10,
    )

    row.eachCell((cell, colNumber) => {
      cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } }
      cell.border = THIN_GRAY_BORDER
      cell.alignment = {
        vertical: 'middle',
        horizontal:
          colNumber <= 5 || colNumber === 7 || colNumber === 12
            ? 'center'
            : colNumber === 13
              ? 'right'
              : 'left',
        wrapText: colNumber >= 5 && colNumber !== 13,
      }
      if (colNumber === 13) {
        cell.numFmt = '#,##0.00'
      }
      if (colNumber === 12) {
        const badge = REPORT_STATUS_STYLE[statusLabel] || REPORT_STATUS_STYLE.Draft
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: badge.fill } }
        cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: badge.font } }
      }
    })
  })

  const firstDataRow = 2
  const lastDataRow = Math.max(firstDataRow, sortedQuotes.length + 1)
  sheet.autoFilter = `A1:N${lastDataRow}`

  // Summary by status block starting 1 blank row below data
  let summaryRow = lastDataRow + 2
  const summaryTitleCell = sheet.getCell(`F${summaryRow}`)
  summaryTitleCell.value = 'Summary by status'
  summaryTitleCell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: REPORT_NAVY_ARGB } }
  sheet.getRow(summaryRow).height = 21
  summaryRow += 1

  const statuses = ['Waiting For PO', 'Job Received', 'Under Process', 'Completed', 'Lost']
  for (const status of statuses) {
    const count = sortedQuotes.filter((q) => (q.statusTracking || q.status) === status).length
    const sum = sortedQuotes
      .filter((q) => (q.statusTracking || q.status) === status)
      .reduce((acc, q) => acc + totalOf(q), 0)

    const labelCell = sheet.getCell(`F${summaryRow}`)
    labelCell.value = status
    labelCell.font = { name: 'Calibri', size: 10 }
    labelCell.alignment = { horizontal: 'left', vertical: 'middle' }
    labelCell.border = THIN_GRAY_BORDER

    const countCell = sheet.getCell(`G${summaryRow}`)
    countCell.value = {
      formula: `COUNTIF(L${firstDataRow}:L${lastDataRow},"${status}")`,
      result: count,
    }
    countCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: REPORT_NAVY_ARGB } }
    countCell.alignment = { horizontal: 'center', vertical: 'middle' }
    countCell.border = THIN_GRAY_BORDER

    const sumCell = sheet.getCell(`H${summaryRow}`)
    sumCell.value = {
      formula: `SUMIF(L${firstDataRow}:L${lastDataRow},"${status}",M${firstDataRow}:M${lastDataRow})`,
      result: sum,
    }
    sumCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: REPORT_NAVY_ARGB } }
    sumCell.numFmt = '#,##0.00'
    sumCell.alignment = { horizontal: 'right', vertical: 'middle' }
    sumCell.border = THIN_GRAY_BORDER

    sheet.getRow(summaryRow).height = 21
    summaryRow += 1
  }

  const stamp = new Date().toISOString().slice(0, 10)
  return { workbook, fileName: `UIC-Quotation-Report-All-Time-${stamp}.xlsx` }
}

export async function exportAllTimeReport(quotations: Quotation[], _settings: Settings): Promise<void> {
  const { workbook, fileName } = buildAllTimeReportWorkbook(quotations)
  await downloadWorkbook(workbook, fileName)
}

interface ExportRow {
  quote: Quotation
  subtotal: number
  vatRate: number
  tax: number
  total: number
}

function exportRows(quotes: Quotation[]): ExportRow[] {
  return quotes.map((quote) => {
    const vatRate = vatRateOf(quote)
    const subtotal = safeNumber(quote.subtotal)
    const total = safeNumber(quote.total)
    const tax = safeNumber(quote.tax, Math.max(0, total - subtotal))
    return { quote, subtotal, vatRate, tax, total }
  })
}

/** Compact multi-quotation list exports used by the Quotations dashboard. */
export async function exportQuotationsToExcel(quotes: Quotation[]): Promise<void> {
  if (quotes.length === 0) return
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Quotations')
  sheet.columns = [
    { width: 6 },  { width: 18 }, { width: 13 }, { width: 30 }, { width: 24 },
    { width: 12 }, { width: 14 }, { width: 9 },  { width: 16 }, { width: 10 },
    { width: 16 }, { width: 18 }, { width: 14 },
  ]
  const hdr = sheet.getRow(1)
  hdr.values = [
    '#', 'Quote #', 'Date', 'Company Name', 'Attn To', 'Type', 'Status',
    'Items', 'Subtotal', 'VAT %', 'VAT Amount', 'Total (SAR)', 'Follow-up',
  ]
  hdr.height = 24
  hdr.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: REPORT_NAVY_ARGB } }
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } }
    cell.alignment = { horizontal: 'center', vertical: 'middle' }
  })

  exportRows(quotes).forEach(({ quote, subtotal, vatRate, tax, total }, index) => {
    const r = sheet.addRow([
      index + 1,
      quote.quoteNumber,
      quote.date,
      companyNameOf(quote),
      attnToOf(quote),
      quote.type,
      quote.status,
      quote.items?.length || 0,
      subtotal,
      vatRate,
      tax,
      total,
      quote.followUpDate || '',
    ])
    r.eachCell((cell, col) => {
      cell.border = THIN_GRAY_BORDER
      if ([9, 11, 12].includes(col)) {
        cell.numFmt = '#,##0.00'
        cell.alignment = { horizontal: 'right', vertical: 'middle' }
      }
    })
  })

  const stamp = new Date().toISOString().slice(0, 10)
  await downloadWorkbook(workbook, `Quotations_${stamp}.xlsx`)
}

export async function exportQuotationsToPdf(
  quotes: Quotation[],
  currency: string,
  companyName = 'Universal Inspection Co. Ltd.',
): Promise<void> {
  if (quotes.length === 0) return
  const [{ jsPDF }, autoTableModule] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ])
  const autoTable = resolveAutoTable(autoTableModule)
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const rows = exportRows(quotes)

  doc.setFontSize(14)
  doc.text('Quotations Summary', 14, 16)
  doc.setFontSize(9)
  doc.text(companyName, 14, 22)
  doc.text(`Generated: ${formatDate(new Date().toISOString())}`, 14, 27)

  autoTable(doc, {
    head: [[
      '#', 'Quote #', 'Date', 'Company Name', 'Attn To', 'Type', 'Status',
      `Subtotal (${currency})`, 'VAT %', `VAT (${currency})`, `Total (${currency})`,
    ]],
    body: rows.map(({ quote, subtotal, vatRate, tax, total }, index) => [
      String(index + 1),
      quote.quoteNumber,
      formatDate(quote.date),
      companyNameOf(quote),
      attnToOf(quote) || '-',
      quote.type,
      quote.status,
      formatCurrency(subtotal, currency),
      `${vatRate}%`,
      formatCurrency(tax, currency),
      formatCurrency(total, currency),
    ]),
    startY: 32,
    theme: 'grid',
    headStyles: { fillColor: NAVY_RGB, textColor: 255, fontSize: 8 },
    bodyStyles: { fontSize: 8 },
    margin: { left: 14, right: 14 },
  })

  const subtotal = rows.reduce((sum, row) => sum + row.subtotal, 0)
  const tax = rows.reduce((sum, row) => sum + row.tax, 0)
  const total = rows.reduce((sum, row) => sum + row.total, 0)
  const finalY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 40

  doc.setFontSize(10)
  doc.text(`Subtotal: ${formatCurrency(subtotal, currency)}`, 280, finalY + 10, { align: 'right' })
  doc.text(`VAT: ${formatCurrency(tax, currency)}`, 280, finalY + 16, { align: 'right' })
  doc.text(`Net Total: ${formatCurrency(total, currency)}`, 280, finalY + 22, { align: 'right' })

  const stamp = new Date().toISOString().slice(0, 10)
  doc.save(`Quotations_${stamp}.pdf`)
}
