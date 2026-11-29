import ExcelJS from 'exceljs'
import { formatCurrency, formatDate, formatNumber } from '@/utils/formatters'
import {
  uicBlueFooter,
  uicBlueFooterSize,
  uicBlueHeader,
  uicBlueHeaderSize,
  uicWatermark,
  uicWatermarkSize,
  uicWhiteFooter,
  uicWhiteFooterSize,
  uicWhiteHeader,
  uicWhiteHeaderSize,
} from '@/utils/uicAssets'
import { quoteFormatTemplateBase64, valveTestTemplateBase64 } from '@/utils/uicTemplates'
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

function decodeDataUrlToBuffer(dataUrl: string): ArrayBuffer | null {
  const match = dataUrl.match(/^data:image\/[^;]+;base64,(.+)$/i)
  if (!match) return null
  const binary = atob(match[1])
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

const assetCache = new Map<string, LoadedImageAsset | null>()

const BUILTIN_ASSETS: Record<string, { data: string; width: number; height: number }> = {
  './assets/uic-blue-header.png': { data: uicBlueHeader, ...uicBlueHeaderSize },
  './assets/uic-blue-footer.png': { data: uicBlueFooter, ...uicBlueFooterSize },
  './assets/uic-white-header.png': { data: uicWhiteHeader, ...uicWhiteHeaderSize },
  './assets/uic-white-footer.png': { data: uicWhiteFooter, ...uicWhiteFooterSize },
  './assets/uic-watermark.png': { data: uicWatermark, ...uicWatermarkSize },
  './assets/uic-header.png': { data: uicBlueHeader, ...uicBlueHeaderSize },
  './assets/uic-footer.png': { data: uicBlueFooter, ...uicBlueFooterSize },
}

function resolveAssetDataUrl(src: string): { data: string; width: number; height: number } | null {
  if (!src) return null
  const builtin = BUILTIN_ASSETS[src]
  if (builtin) return builtin
  if (src.startsWith('data:image/')) return { data: src, width: 900, height: 150 }
  return null
}

async function loadImageAsset(src: string): Promise<LoadedImageAsset | null> {
  if (!src) return null
  if (assetCache.has(src)) return assetCache.get(src) ?? null
  const resolved = resolveAssetDataUrl(src)
  if (!resolved) {
    assetCache.set(src, null)
    return null
  }
  const format: 'PNG' | 'JPEG' = /jpeg|jpg/i.test(resolved.data) ? 'JPEG' : 'PNG'
  let { width, height } = resolved
  if (src.startsWith('data:image/') && typeof Image !== 'undefined') {
    const measured = await new Promise<{ width: number; height: number }>((resolve) => {
      const img = new Image()
      img.onload = () => resolve({ width: img.naturalWidth || width, height: img.naturalHeight || height })
      img.onerror = () => resolve({ width, height })
      img.src = resolved.data
    })
    width = measured.width
    height = measured.height
  }
  const asset: LoadedImageAsset = { data: resolved.data, format, width, height }
  assetCache.set(src, asset)
  return asset
}

async function loadExcelImageAsset(src: string): Promise<ExcelImageAsset | null> {
  if (!src) return null
  const resolved = resolveAssetDataUrl(src)
  if (!resolved) return null
  const buffer = decodeDataUrlToBuffer(resolved.data)
  if (!buffer) return null
  return {
    buffer,
    extension: /jpeg|jpg/i.test(resolved.data) ? 'jpeg' : 'png',
    width: resolved.width,
    height: resolved.height,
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

function resolveEffectiveStyle(_quote: Quotation, settings: Settings): 'standard-navy' | 'blue-white' {
  const exportFormat = settings.letterhead?.exportFormat === 'blue' ? 'blue' : 'white'
  return exportFormat === 'blue' ? 'blue-white' : 'standard-navy'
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
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  const pageWidth = 612
  const pageHeight = 792
  const marginX = 36
  const heading = headingOf(quote)
  const isValve = quote.type === 'valve'
  const style = resolveEffectiveStyle(quote, settings)
  const isBlueFormat = style === 'blue-white'

  const customHeaderSrc = (settings.letterhead?.headerImage || '').trim()
  const customFooterSrc = (settings.letterhead?.footerImage || '').trim()
  const headerDefault = isBlueFormat ? './assets/uic-blue-header.png' : './assets/uic-white-header.png'
  const footerDefault = isBlueFormat ? './assets/uic-blue-footer.png' : './assets/uic-white-footer.png'
  const [headerAsset, footerAsset, watermarkAsset, signatureAsset] = await Promise.all([
    loadImageAsset(customHeaderSrc || headerDefault),
    loadImageAsset(customFooterSrc || footerDefault),
    loadImageAsset('./assets/uic-watermark.png'),
    signatureEnabled(quote, settings) ? pdfSignature(signatureSource(quote, settings)) : Promise.resolve(null),
  ])

  const headerH = headerAsset ? (pageWidth * headerAsset.height) / headerAsset.width : 47
  const footerH = footerAsset ? (pageWidth * footerAsset.height) / footerAsset.width : 75
  const topReserve = headerH + 14
  const bottomReserve = footerH + 18
  const drawnPages = new Set<number>()
  const totalPagesTag = '{uic_total_pages}'

  const drawPageChrome = (page: number) => {
    if (drawnPages.has(page)) return
    drawnPages.add(page)
    doc.setPage(page)
    if (headerAsset) doc.addImage(headerAsset.data, headerAsset.format, 0, 0, pageWidth, headerH)
    if (watermarkAsset) {
      doc.addImage(watermarkAsset.data, watermarkAsset.format, (pageWidth - 300) / 2, 280, 300, 225)
    }
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(90, 90, 90)
    doc.text(`Page ${page} of ${totalPagesTag}`, pageWidth / 2, pageHeight - footerH - 8, { align: 'center' })
    if (footerAsset) {
      doc.addImage(footerAsset.data, footerAsset.format, 0, pageHeight - footerH, pageWidth, footerH)
    }
  }

  drawPageChrome(1)
  let cursor = topReserve

  const ensureSpace = (needed: number) => {
    if (cursor + needed <= pageHeight - bottomReserve) return
    doc.addPage()
    drawPageChrome(doc.getNumberOfPages())
    cursor = topReserve
  }

  const writeWrapped = (text: string, fontSize = 9, lineHeight = 12) => {
    doc.setFontSize(fontSize)
    const parts = doc.splitTextToSize(text, pageWidth - marginX * 2) as string[]
    for (const part of parts) {
      ensureSpace(lineHeight)
      doc.text(part, marginX, cursor)
      cursor += lineHeight
    }
  }

  const writeNumbered = (lines: string[], fontSize = 8.5) => {
    lines.forEach((line, index) => writeWrapped(`${index + 1}) ${line}`, fontSize, fontSize + 3.4))
  }

  // Centered document title.
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(15)
  doc.setTextColor(0, 0, 0)
  doc.text(heading, pageWidth / 2, cursor + 8, { align: 'center', maxWidth: pageWidth - marginX * 2 })
  cursor += 26

  // Metadata blocks.
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9.5)
  doc.setTextColor(255, 0, 0)
  doc.text(`Attn To: ${attnToOf(quote)}`, marginX, cursor)
  doc.setTextColor(0, 32, 96)
  doc.text(`Ref.: ${quote.ref || quote.quoteNumber || '-'}`, pageWidth - marginX, cursor, { align: 'right' })
  cursor += 13
  doc.text(companyNameOf(quote), marginX, cursor)
  doc.text(`Date : ${formatShortQuoteDate(quote.date)}`, pageWidth - marginX, cursor, { align: 'right' })
  cursor += 13
  doc.text(`Location: ${quote.location || '-'}`, marginX, cursor)
  if (quote.project) {
    doc.text(`Project: ${quote.project}`, pageWidth - marginX, cursor, { align: 'right' })
  }
  cursor += 20

  // Intro + service terms.
  doc.setFont('helvetica', 'bold')
  writeWrapped(
    quote.introParagraph ||
      'Dear Sir, Thank you very much for your inquiry regarding our services. We appreciate the opportunity to assist your esteemed organization and look forward to the possibility of serving your needs with the highest standards of quality and performance.',
    9,
    12,
  )
  doc.setFont('helvetica', 'normal')
  if (quote.delivery) {
    writeWrapped(`Delivery Terms: ${quote.delivery}`, 8.5, 11.5)
  }
  if (quote.service) {
    writeWrapped(`Service Beginning Terms: ${quote.service}`, 8.5, 11.5)
  }
  cursor += 6

  const items = quote.items || []
  const head = isValve
    ? [['S No', 'Description', 'SIZE (Inch)', 'Class', 'QTY', 'Unite Rate in SR (Pass or Fail)', 'Amount in SR (Pass or Fail)', 'Remarks']]
    : [['S No', 'Description', 'Qty', 'Unit Rate (SAR)', 'Amount (SAR)']]
  const body = items.map((item, index) => {
    const description = itemDescription(item)
    const rate = safeNumber(item.rate)
    const amount = safeNumber(item.amount, safeNumber(item.quantity) * rate)
    if (isValve) {
      return [
        String(item.sNo ?? index + 1),
        description,
        item.sizeInch || '-',
        item.classRating || '-',
        formatPaddedQty(safeNumber(item.quantity)),
        rate.toFixed(2),
        amount.toFixed(2),
        item.remarks || '',
      ]
    }
    return [
      String(item.sNo ?? index + 1),
      description,
      formatPaddedQty(safeNumber(item.quantity)),
      rate.toFixed(2),
      amount.toFixed(2),
    ]
  })

  autoTable(doc, {
    head,
    body,
    startY: cursor,
    theme: 'grid',
    margin: { top: topReserve, bottom: bottomReserve, left: marginX, right: marginX },
    styles: {
      font: 'helvetica',
      fontSize: 8,
      cellPadding: 4,
      overflow: 'linebreak',
      lineColor: [176, 176, 176],
      lineWidth: 0.4,
      textColor: isBlueFormat ? [255, 255, 255] : [0, 32, 96],
    },
    headStyles: {
      fillColor: isBlueFormat ? [29, 59, 139] : [191, 191, 191], // Navy for blue, Light grey for white
      textColor: isBlueFormat ? [255, 255, 255] : [0, 32, 96],
      fontStyle: 'bold',
      fontSize: 8,
      lineColor: [120, 120, 120],
      lineWidth: 0.5,
    },
    didDrawPage: (data) => drawPageChrome(data.pageNumber),
  })

  cursor = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? cursor) + 16
  const totalQty = items.reduce((sum, item) => sum + safeNumber(item.quantity), 0)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9)

  if (isValve) {
    ensureSpace(14)
    doc.text('Vat 15% will be added to all invoices', marginX, cursor)
    cursor += 18
    doc.text('The above Price is inclusive of the following-UIC SCOPE OF WORK', marginX, cursor)
    cursor += 14
    writeNumbered(DEFAULT_SCOPE_OF_WORK, 8.5)
    cursor += 6
    doc.text(`Provisions by ${companyNameOf(quote)}:`, marginX, cursor)
    cursor += 14
    writeNumbered(DEFAULT_CLIENT_PROVISIONS, 8.5)
  } else {
    const totalsBody = [
      ['REQUESTED TOTAL QUANTITIES', String(totalQty)],
      ['Total Amount', formatCurrency(subtotalOf(quote), 'SAR')],
      ['Vat Amount 15%', formatCurrency(taxOf(quote), 'SAR')],
      ['Net Total Amount', formatCurrency(totalOf(quote), 'SAR')],
    ]
    const totalsWidth = 300
    autoTable(doc, {
      body: totalsBody,
      startY: cursor,
      theme: 'grid',
      tableWidth: totalsWidth,
      margin: {
        top: topReserve,
        bottom: bottomReserve,
        left: pageWidth - marginX - totalsWidth,
        right: marginX,
      },
      columnStyles: {
        0: { cellWidth: 180, halign: 'right' },
        1: { cellWidth: 120, halign: 'right' },
      },
      styles: {
        font: 'helvetica',
        fontSize: 9,
        fontStyle: 'bold',
        cellPadding: 4,
        lineColor: [176, 176, 176],
        lineWidth: 0.4,
        fillColor: isBlueFormat ? [29, 59, 139] : [217, 217, 217],
        textColor: isBlueFormat ? [255, 255, 255] : [0, 32, 96],
      },
      didParseCell: (data) => {
        if (data.row.index === 0 || data.row.index === 3) {
          data.cell.styles.textColor = isBlueFormat ? [255, 255, 255] : [255, 0, 0]
        }
      },
      didDrawPage: (data) => drawPageChrome(data.pageNumber),
    })
    cursor = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? cursor) + 14
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9)
    doc.setTextColor(isBlueFormat ? 255 : 255, isBlueFormat ? 255 : 0, isBlueFormat ? 255 : 0)
    doc.text('Terms & Conditions:', marginX, cursor)
    cursor += 14
    writeNumbered(DEFAULT_TERMS, 8.5)
    cursor += 6
    doc.text('Important Note:', marginX, cursor)
    cursor += 14
    writeNumbered(DEFAULT_IMPORTANT_NOTES, 8.5)
    cursor += 6
    doc.text('Confidentiality:', marginX, cursor)
    cursor += 14
    doc.setFont('helvetica', 'normal')
    writeWrapped(CONFIDENTIALITY_NOTE, 8.5, 11.5)
  }

  cursor += 6
  doc.setFont('helvetica', 'normal')
  for (const line of (quote.closingNote || CLOSING_NOTE).split(/\r?\n/).filter(Boolean)) {
    writeWrapped(line, 8.5, 11.5)
  }
  cursor += 8
  doc.setFont('helvetica', 'bold')
  ensureSpace(12)
  doc.text(isValve ? 'With Thanks & Best Regards,' : 'Thanks & Best Regards,', marginX, cursor)
  cursor += 16

  if (signatureEnabled(quote, settings) && signatureAsset) {
    doc.setFont('helvetica', 'normal')
    doc.addImage(signatureAsset.data, signatureAsset.format, marginX, cursor, 140, 42)
    cursor += 48
    doc.setFontSize(9)
    doc.text(signatureName(quote, settings), marginX, cursor)
    const designation = signatureDesignation(quote, settings)
    if (designation) doc.text(designation, marginX, cursor + 11)
  }

  ;(doc as unknown as { putTotalPages: (tag: string) => void }).putTotalPages(totalPagesTag)
  const safeFile = heading.replace(/[\\/?*\[\]:]/g, ' ').slice(0, 50).trim()
  doc.save(`${safeFile}_${quote.quoteNumber}.pdf`)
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
function templateBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

async function loadTemplateWorkbook(src: string): Promise<ExcelJS.Workbook> {
  const base64 = src.includes('Valve') ? valveTestTemplateBase64 : quoteFormatTemplateBase64
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(templateBuffer(base64) as ExcelJS.Buffer)
  return workbook
}

function copyRowStyle(ws: ExcelJS.Worksheet, sourceRow: number, targetRow: number, columns: number[]): void {
  const source = ws.getRow(sourceRow)
  const target = ws.getRow(targetRow)
  for (const column of columns) {
    const from = source.getCell(column)
    const to = target.getCell(column)
    to.font = { ...from.font }
    to.border = { ...from.border }
    to.alignment = { ...from.alignment }
    to.fill = { ...from.fill }
    to.numFmt = from.numFmt
  }
}

function addTemplateSignatureRows(ws: ExcelJS.Worksheet, quote: Quotation, settings: Settings, startRow: number): void {
  if (!signatureEnabled(quote, settings)) return
  const base = startRow + 2
  ws.getCell(`B${base}`).value = 'Thanks & Best Regards,'
  ws.getCell(`B${base + 1}`).value = `Authorized Signatory: ${signatureName(quote, settings)}`
  const designation = signatureDesignation(quote, settings)
  if (designation) ws.getCell(`B${base + 2}`).value = `Designation: ${designation}`
  const image = signatureSource(quote, settings)
  if (image) ws.getCell(`B${base + 3}`).value = { text: 'View signature image', hyperlink: image }
}

const UIC_THIN_BLACK: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FF000000' } },
  left: { style: 'thin', color: { argb: 'FF000000' } },
  bottom: { style: 'thin', color: { argb: 'FF000000' } },
  right: { style: 'thin', color: { argb: 'FF000000' } },
}

function uicFill(argb: string): ExcelJS.Fill {
  return { type: 'pattern', pattern: 'solid', fgColor: { argb } }
}

/** Writes only the master cell of a merged range, clearing stale template text in its peers. */
function setMergedValue(ws: ExcelJS.Worksheet, address: string, value: ExcelJS.CellValue): void {
  const target = ws.getCell(address)
  for (const merge of ws.model.merges || []) {
    const [start, end] = String(merge).split(':')
    if (!start || !end) continue
    const topLeft = ws.getCell(start)
    const bottomRight = ws.getCell(end)
    if (
      target.row >= topLeft.row &&
      target.row <= bottomRight.row &&
      target.col >= topLeft.col &&
      target.col <= bottomRight.col
    ) {
      for (let row = topLeft.row; row <= bottomRight.row; row += 1) {
        for (let col = topLeft.col; col <= bottomRight.col; col += 1) {
          ws.getCell(row, col).value = row === target.row && col === target.col ? value : null
        }
      }
      return
    }
  }
  target.value = value
}

/** Gives long merged text rows enough height to wrap cleanly. */
function fitMergedRowHeight(ws: ExcelJS.Worksheet, row: number, text: string, charsPerLine = 95): void {
  const lines = text.split('\n').reduce((total, line) => total + Math.max(1, Math.ceil(line.length / charsPerLine)), 0)
  ws.getRow(row).height = Math.max(16, lines * 15)
}

function styleHeaderRow(ws: ExcelJS.Worksheet, row: number, columns: number[], fontName: string, exportFormat: 'white' | 'blue' = 'white'): void {
  const isBlue = exportFormat === 'blue'
  const fillColor = isBlue ? 'FF1D3B8B' : 'FFBFBFBF' // Navy for blue, Light grey for white
  const textColor = isBlue ? 'FFFFFFFF' : 'FF002060' // White for blue, Navy for white
  for (const col of columns) {
    const cell = ws.getCell(row, col)
    cell.fill = uicFill(fillColor)
    cell.font = { name: fontName, size: 11, bold: true, color: { argb: textColor } }
    cell.border = UIC_THIN_BLACK
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
  }
}

function styleItemRow(ws: ExcelJS.Worksheet, row: number, columns: number[], fontName: string): void {
  for (const col of columns) {
    const cell = ws.getCell(row, col)
    cell.fill = { type: 'pattern', pattern: 'none' }
    cell.font = { name: fontName, size: 11, color: { argb: 'FF002060' } }
    cell.border = UIC_THIN_BLACK
    cell.alignment = { vertical: 'middle', wrapText: true }
  }
}

function styleTotalRow(
  ws: ExcelJS.Worksheet,
  row: number,
  labelCol: number,
  valueCol: number,
  color: string,
  doubleBottom = false,
  exportFormat: 'white' | 'blue' = 'white',
): void {
  const isBlue = exportFormat === 'blue'
  for (const col of [labelCol, valueCol]) {
    const cell = ws.getCell(row, col)
    cell.fill = uicFill(isBlue ? 'FF1D3B8B' : 'FFD9D9D9')
    cell.font = { name: 'Calisto MT', size: 11, bold: true, color: { argb: isBlue ? 'FFFFFFFF' : color } }
    cell.border = {
      ...UIC_THIN_BLACK,
      bottom: doubleBottom
        ? { style: 'double', color: { argb: isBlue ? 'FFFFFFFF' : 'FF000000' } }
        : UIC_THIN_BLACK.bottom,
    }
  }
}

/** Approximate on-screen pixel width of a contiguous column span (Excel's width unit is characters). */
function columnSpanPx(ws: ExcelJS.Worksheet, startCol: number, endCol: number): number {
  let px = 0
  for (let col = startCol; col <= endCol; col += 1) {
    const width = ws.getColumn(col).width ?? 8.43
    px += Math.round(width * 7) + 5
  }
  return px
}

/** Builds the workbook by cloning the actual UIC Excel templates. */
export async function buildQuotationWorkbook(
  quote: Quotation,
  settings: Settings,
): Promise<{ workbook: ExcelJS.Workbook; fileName: string }> {
  const isValve = quote.type === 'valve'
  const heading = headingOf(quote)
  const items = quote.items || []
  const exportFormat = settings.letterhead?.exportFormat === 'blue' ? 'blue' : 'white'
  const isBlueFormat = exportFormat === 'blue'
  const workbook = isValve
    ? await loadTemplateWorkbook('./templates/Format _Valve Test.xlsx')
    : await loadTemplateWorkbook('./templates/Quote format.xlsx')
  workbook.creator = settings.company.name || 'Universal Inspection Co. Ltd.'
  workbook.created = new Date()
  const ws = isValve
    ? (workbook.getWorksheet('68598') || workbook.worksheets[0])
    : (workbook.getWorksheet('5') || workbook.worksheets[0])

  const customHeaderSrc = (settings.letterhead?.headerImage || '').trim()
  const customFooterSrc = (settings.letterhead?.footerImage || '').trim()
  const headerDefault = isBlueFormat ? './assets/uic-blue-header.png' : './assets/uic-white-header.png'
  const footerDefault = isBlueFormat ? './assets/uic-blue-footer.png' : './assets/uic-white-footer.png'
  const [headerImage, footerImage] = await Promise.all([
    loadExcelImageAsset(customHeaderSrc || headerDefault),
    loadExcelImageAsset(customFooterSrc || footerDefault),
  ])

  // Dedicated banner rows keep the letterhead visible on screen without relying on VML print headers.
  // The banner image is anchored across the table span (B:F standard, B:I valve) so it can never
  // widen the print area and force a horizontal page split.
  const bannerStartCol = 1 // zero-based index of column B
  const bannerEndCol = isValve ? 9 : 6 // column I or F
  const bannerWidthPx = columnSpanPx(ws, bannerStartCol + 1, bannerEndCol)
  const headerHeightPx = headerImage ? (bannerWidthPx * headerImage.height) / headerImage.width : 0
  const bannerRows = 4
  const bannerRowHeightPt = headerImage ? Math.max(15, (headerHeightPx * 0.75) / bannerRows) : 15
  const originalMerges = [...(ws.model.merges || [])]
  ws.spliceRows(1, 0, ...Array.from({ length: bannerRows }, () => [] as ExcelJS.CellValue[]))
  const shiftAddress = (address: string) =>
    address.replace(/^([A-Z]+)(\d+)$/, (_, column: string, row: string) => `${column}${Number(row) + bannerRows}`)
  // spliceRows leaves merges at their original rows, so remove every original merge first.
  // Doing this in one pass avoids a later original row (e.g. B26) unmerging an already-shifted
  // merge from an earlier row (e.g. B22 -> B26).
  for (const merge of originalMerges) {
    const [start] = String(merge).split(':')
    if (!start) continue
    try { ws.unMergeCells(start) } catch { /* merge may already be absent */ }
  }
  for (const merge of originalMerges) {
    const [start, end] = String(merge).split(':')
    if (!start || !end) continue
    ws.mergeCells(`${shiftAddress(start)}:${shiftAddress(end)}`)
  }
  for (let row = 1; row <= bannerRows; row += 1) ws.getRow(row).height = bannerRowHeightPt
  const r = (row: number) => row + bannerRows
  const fontName = isValve ? 'Garamond' : 'Calisto MT'

  if (headerImage) {
    const id = workbook.addImage({ buffer: headerImage.buffer, extension: headerImage.extension })
    ws.addImage(id, {
      tl: { col: bannerStartCol, row: 0 },
      ext: { width: bannerWidthPx, height: headerHeightPx },
    })
  }

  // Standard format page setup matches Quote format.xlsx reference
  // Valve format page setup matches Format _Valve Test.xlsx reference
  const isStandard = !isValve
  // fitToPage + fitToWidth:1 is written by ExcelJS to <pageSetUpPr fitToPage="1"/>,
  // which is what actually keeps the table on one page wide.
  ws.pageSetup = {
    paperSize: 9,
    orientation: 'portrait',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    margins: {
      left: isStandard ? 0.20625 : 0.20625,
      right: isStandard ? 0.2856878827646544 : 0.2856878827646544,
      top: isStandard ? 1.3528182414698162 : 1.3528182414698162,
      bottom: isStandard ? 0.958332239720035 : 0.958332239720035,
      header: 0.3,
      footer: 0.3,
    },
  }

  // Clear headerFooter inherited from template (uses VML images that are broken).
  // We render banner images via anchored drawings instead (row 0 and footer row).
  ws.headerFooter.oddHeader = ''
  ws.headerFooter.oddFooter = ''

  if (isValve) {
    setMergedValue(ws, `A${r(1)}`, heading)
    ws.getCell(`B${r(2)}`).value = `Attn To: ${attnToOf(quote)}`
    ws.getCell(`D${r(2)}`).value = `Ref.: ${quote.ref || quote.quoteNumber || '-'}`
    ws.getCell(`B${r(3)}`).value = companyNameOf(quote)
    ws.getCell(`G${r(3)}`).value = formatLongQuoteDate(quote.date)
    ws.getCell(`B${r(4)}`).value = `Location: ${quote.location || '-'}`
    ws.getCell(`B${r(6)}`).value = `Project : ${quote.project || '-'}`
    const valveIntro =
      quote.introParagraph ||
      'Dear Sir,   Thank you very much for your inquiry regarding our services. We appreciate the opportunity to assist your esteemed organization and look forward to the possibility of serving your needs with the highest standards of quality and performance.'
    setMergedValue(ws, `B${r(8)}`, valveIntro)
    fitMergedRowHeight(ws, r(8), valveIntro)

    const firstItemRow = r(14)
    const lastTemplateRow = r(58)
    const extra = Math.max(0, items.length - (lastTemplateRow - firstItemRow + 1))
    if (extra > 0) {
      ws.spliceRows(lastTemplateRow + 1, 0, ...Array.from({ length: extra }, () => [] as ExcelJS.CellValue[]))
    }
    for (let row = r(14); row <= lastTemplateRow; row += 1) {
      for (let col = 2; col <= 9; col += 1) ws.getCell(row, col).value = null
    }
    items.forEach((item, index) => {
      const row = firstItemRow + index
      copyRowStyle(ws, firstItemRow, row, [2, 3, 4, 5, 6, 7, 8, 9])
      const rate = safeNumber(item.rate)
      const values: ExcelJS.CellValue[] = [
        item.sNo ?? index + 1,
        itemDescription(item),
        item.sizeInch || '',
        item.classRating || '',
        safeNumber(item.quantity),
        rate,
        { formula: `G${row}*F${row}` },
        item.remarks || '',
      ]
      values.forEach((value, offset) => { ws.getCell(row, 2 + offset).value = value })
      styleItemRow(ws, row, [2, 3, 4, 5, 6, 7, 8, 9], fontName)
    })
    styleHeaderRow(ws, r(12), [2, 3, 4, 5, 6, 7, 8, 9], fontName, exportFormat)
    styleHeaderRow(ws, r(13), [2, 3, 4, 5, 6, 7, 8, 9], fontName, exportFormat)

    const titleCell = ws.getCell(`A${r(1)}`)
    titleCell.fill = isBlueFormat ? uicFill('FF1D3B8B') : uicFill('FFD9D9D9')
    titleCell.font = { name: fontName, size: 12, bold: true, color: { argb: isBlueFormat ? 'FFFFFFFF' : 'FF000000' } }
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' }

    const vatRow = r(59) + extra
    setMergedValue(ws, `B${vatRow}`, 'Vat 15% will be added to all invoices')
    const scopeStart = vatRow + 2
    setMergedValue(ws, `B${scopeStart}`, 'The above Price is inclusive of the following-UIC SCOPE OF WORK')
    DEFAULT_SCOPE_OF_WORK.forEach((line, index) => {
      const text = `${index + 1}) ${line}`
      setMergedValue(ws, `B${scopeStart + 1 + index}`, text)
      fitMergedRowHeight(ws, scopeStart + 1 + index, text)
    })
    const provisionsStart = scopeStart + 12
    const provisionsText =
      `Provisions by ${companyNameOf(quote)}:\n\n` +
      DEFAULT_CLIENT_PROVISIONS.map((line, index) => `${index + 1}) ${line}`).join('\n') +
      '\n8) VAT 15% amount will be added to all invoices.'
    setMergedValue(ws, `B${provisionsStart}`, provisionsText)
    fitMergedRowHeight(ws, provisionsStart, provisionsText, 70)
    const closingText =
      quote.closingNote ||
      'We hope our proposal, terms and conditions are very genuine & satisfactory, meeting your requirements. Please issue the Purchase Order and advise us in 30 days advance Notification.'
    setMergedValue(ws, `B${provisionsStart + 10}`, closingText)
    fitMergedRowHeight(ws, provisionsStart + 10, closingText, 70)
    setMergedValue(ws, `B${provisionsStart + 12}`, 'With Thanks & Best Regards,')
    addTemplateSignatureRows(ws, quote, settings, provisionsStart + 12)
  } else {
    setMergedValue(ws, `B${r(1)}`, heading)
    // Column widths per reference: A=1.6, B=7, C=42, D=10, E=20, F=20
    ws.getColumn(1).width = 1.6
    ws.getColumn(2).width = 7
    ws.getColumn(3).width = 42
    ws.getColumn(4).width = 10
    ws.getColumn(5).width = 20
    ws.getColumn(6).width = 20

    // Title merge is inherited from the template and shifted with the banner rows.
    ws.getCell(`B${r(1)}`).font = { name: fontName, size: 12, bold: true, color: { argb: isBlueFormat ? 'FFFFFFFF' : 'FF000000' } }
    ws.getCell(`B${r(1)}`).alignment = { horizontal: 'center', vertical: 'middle' }

    // Row 2: Attn, Ref, Company, Location
    ws.getCell(`B${r(2)}`).value = `Attn To: ${attnToOf(quote)}`
    ws.getCell(`B${r(3)}`).value = ''
    ws.getCell(`B${r(4)}`).value = companyNameOf(quote)
    ws.getCell(`B${r(5)}`).value = `Location: ${quote.location || '-'}`
    ws.getCell(`F${r(2)}`).value = quote.quoteNumber
    ws.getCell(`F${r(3)}`).value = formatLongQuoteDate(quote.date)

    // Row 3-empty row (per reference gap)
    // Row 4: empty or continues location

    // Row 5: empty

    // Row 6: Intro text merged B6:F6 (per reference)
    const introText =
      quote.introParagraph ||
      'Dear Sir, Thank you very much for your inquiry regarding our services.\nWe appreciate the opportunity to assist your esteemed organization and look forward to the possibility of serving your needs with the highest standards of quality and performance.'
    setMergedValue(ws, `B${r(6)}`, introText)
    fitMergedRowHeight(ws, r(6), introText)

    // Item rows: 7-20 (header row 8, data rows 9-20 per reference)
    const firstItemRow = r(9)
    const lastTemplateItemRow = r(20)
    const extra = Math.max(0, items.length - (lastTemplateItemRow - firstItemRow + 1))
    if (extra > 0) {
      ws.spliceRows(lastTemplateItemRow + 1, 0, ...Array.from({ length: extra }, () => [] as ExcelJS.CellValue[]))
    }
    for (let row = firstItemRow; row <= lastTemplateItemRow; row += 1) {
      for (let col = 2; col <= 6; col += 1) ws.getCell(row, col).value = null
    }
    items.forEach((item, index) => {
      const row = firstItemRow + index
      // Column order: B=S No, C=Description, D=Qty, E=Unit Rate, F=Amount
      copyRowStyle(ws, r(9), row, [2, 3, 4, 5, 6])
      const rate = safeNumber(item.rate)
      const values: ExcelJS.CellValue[] = [
        item.sNo ?? index + 1,
        itemDescription(item),
        safeNumber(item.quantity),
        rate,
        { formula: `E${row}*D${row}` },
      ]
      values.forEach((value, offset) => { ws.getCell(row, 2 + offset).value = value })
      styleItemRow(ws, row, [2, 3, 4, 5, 6], fontName)
    })
    styleHeaderRow(ws, r(8), [2, 3, 4, 5, 6], fontName, exportFormat)

    // Qty total row: Row 21 (per reference)
    const qtyRow = r(21) + extra
    const totalRow = qtyRow + 1  // Row 22
    const vatRow = qtyRow + 2     // Row 23
    const netRow = qtyRow + 3     // Row 24
    const lastItemRow = firstItemRow + items.length - 1

    // The label lives inside the merged B:C range, so write to the master cell (B) or it is hidden.
    ws.getCell(`B${qtyRow}`).value = 'REQUESTED TOTAL QUANTITIES'
    ws.getCell(`C${qtyRow}`).value = null
    ws.getCell(`B${qtyRow}`).font = { name: fontName, size: 11, bold: true, color: { argb: 'FFFF0000' } }
    ws.getCell(`B${qtyRow}`).alignment = { horizontal: 'left', vertical: 'middle' }
    ws.getCell(`B${qtyRow}`).border = UIC_THIN_BLACK
    ws.getCell(`C${qtyRow}`).border = UIC_THIN_BLACK

    // Column D (col 4): Quantity SUM formula (per reference =SUM(D9:D20))
    ws.getCell(`D${qtyRow}`).value = { formula: `SUM(D${firstItemRow}:D${lastItemRow})` }
    ws.getCell(`D${qtyRow}`).font = { name: fontName, size: 11, bold: true, color: { argb: 'FFFF0000' } }
    ws.getCell(`D${qtyRow}`).alignment = { horizontal: 'center', vertical: 'middle' }
    ws.getCell(`D${qtyRow}`).border = UIC_THIN_BLACK

    // Totals keep the reference layout: label in E (Unit Rate column), live value in F (Amount column).
    ws.getCell(`E${totalRow}`).value = 'Total Amount'
    ws.getCell(`E${vatRow}`).value = 'Vat Amount 15%'
    ws.getCell(`E${netRow}`).value = 'Net Total Amount'
    ws.getCell(`F${totalRow}`).value = { formula: `SUM(F${firstItemRow}:F${lastItemRow})` }
    ws.getCell(`F${vatRow}`).value = { formula: `F${totalRow}*0.15` }
    ws.getCell(`F${netRow}`).value = { formula: `F${vatRow}+F${totalRow}` }

    // Total row styling (per reference rows 22-24)
    styleTotalRow(ws, totalRow, 5, 6, 'FF000000', false, exportFormat)
    styleTotalRow(ws, vatRow, 5, 6, 'FF000000', false, exportFormat)
    styleTotalRow(ws, netRow, 5, 6, 'FFFF0000', true, exportFormat)

    const attn = ws.getCell(`B${r(2)}`)
    // Excel has a white page background, so blue format uses navy text (white text would be invisible).
    attn.font = { name: fontName, size: 12, bold: true, color: { argb: isBlueFormat ? 'FF1D3B8B' : 'FFFF0000' } }
    for (const address of [`B${r(3)}`, `B${r(4)}`, `B${r(5)}`]) {
      ws.getCell(address).font = { name: fontName, size: 12, color: { argb: isBlueFormat ? 'FF1D3B8B' : 'FF000000' } }
    }
    for (const address of [`F${r(2)}`, `F${r(3)}`]) {
      ws.getCell(address).alignment = { horizontal: 'right', vertical: 'middle' }
    }

    const termsStart = r(27) + extra
    DEFAULT_TERMS.forEach((line, index) => {
      const text = `${index + 1}) ${line}`
      setMergedValue(ws, `B${termsStart + index}`, text)
      fitMergedRowHeight(ws, termsStart + index, text)
    })
    const notesStart = r(38) + extra
    DEFAULT_IMPORTANT_NOTES.forEach((line, index) => {
      const text = `${index + 1}) ${line}`
      setMergedValue(ws, `B${notesStart + index}`, text)
      fitMergedRowHeight(ws, notesStart + index, text)
    })
    setMergedValue(ws, `B${r(42) + extra}`, 'Confidentiality: ')
    setMergedValue(ws, `B${r(43) + extra}`, CONFIDENTIALITY_NOTE)
    fitMergedRowHeight(ws, r(43) + extra, CONFIDENTIALITY_NOTE)
    addTemplateSignatureRows(ws, quote, settings, r(43) + extra)
  }

  // Visible footer banner at the bottom of the sheet, anchored across the same table span as the header.
  if (footerImage) {
    const id = workbook.addImage({ buffer: footerImage.buffer, extension: footerImage.extension })
    const footerRow = ws.rowCount + 3
    const footerHeightPx = (bannerWidthPx * footerImage.height) / footerImage.width
    ws.addImage(id, {
      tl: { col: bannerStartCol, row: footerRow - 1 },
      ext: { width: bannerWidthPx, height: footerHeightPx },
    })
    ws.getRow(footerRow).height = Math.max(15, footerHeightPx * 0.75)
  }

  // Serial Numbers tab: clone the template sheet when serials exist.
  const serialItems = items.filter((item) => Boolean(item.serialNo))
  const serialSheet = workbook.getWorksheet('Serial Numbers')
  if (serialItems.length > 0) {
    const target = serialSheet || workbook.addWorksheet('Serial Numbers')
    for (let row = target.rowCount; row >= 2; row -= 1) {
      target.spliceRows(row, 1)
    }
    serialItems.forEach((item, index) => {
      const row = target.getRow(2 + index)
      row.values = [
        item.sNo ?? index + 1,
        (item.description || '').replace(/\s+S\/N:.*$/i, '').trim(),
        index + 1,
        item.serialNo || '',
      ]
    })
  } else if (serialSheet) {
    workbook.removeWorksheet(serialSheet.id)
  }

  const safeFile = `${heading.replace(/[\\/?*\[\]:]/g, ' ').slice(0, 48).trim()}_${quote.quoteNumber}.xlsx`
  return { workbook, fileName: safeFile }
}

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
