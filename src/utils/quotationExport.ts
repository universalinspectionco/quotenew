import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { formatCurrency, formatDate } from '@/utils/formatters'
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

const BLUE_HEADER_PATH = './assets/aistudio/blue_head_UIC.jpg'
const BLUE_FOOTER_PATH = './assets/aistudio/blue_foot_UIC.jpg'
const WHITE_HEADER_PATH = './assets/aistudio/letter_head_UIC_bec4c0c3.png'
const WHITE_FOOTER_PATH = './assets/aistudio/letter_foot_UIC_8f7778cc.png'
const DEFAULT_WATERMARK_PATH = './assets/aistudio/uic_watermark_logo.jpg'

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
  if (!Number.isInteger(qty)) return Number(qty.toFixed(4)).toString()
  return qty >= 0 && qty < 10 ? String(qty).padStart(2, '0') : String(qty)
}

const formatTotalQty = (qty: number): string => {
  if (!Number.isInteger(qty)) return Number(qty.toFixed(4)).toString()
  return String(qty)
}

const formatMoney2 = (val: number): string =>
  safeNumber(val).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })

const excelQtyNumFmt = (qty: number): string => (Number.isInteger(qty) ? '00' : '#,##0.##')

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
  lineHeightPt = 15.5,
  minHeight = 20,
  pad = 10,
): number {
  let maxLines = 1
  for (const { text, width } of cells) {
    const raw = String(text || '').trim()
    if (!raw) continue
    const charsPerLine = Math.max(8, Math.floor((width - 2) * 0.8))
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
      const mimeIsJpeg = /^data:image\/jpe?g/i.test(dataUrl)
      if (typeof Image === 'undefined') {
        const asset: LoadedImageAsset = {
          data: dataUrl,
          format: mimeIsJpeg ? 'JPEG' : 'PNG',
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
        format: mimeIsJpeg ? 'JPEG' : 'PNG',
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

async function fetchAssetBufferAndType(src: string): Promise<{ buffer: ArrayBuffer; contentType: string } | null> {
  try {
    const response = await fetch(src)
    if (!response.ok) return null
    const contentType = response.headers.get('content-type') || ''
    const buffer = await response.arrayBuffer()
    return { buffer, contentType }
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
        extension: /^data:image\/jpe?g/i.test(src) ? 'jpeg' : 'png',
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

  const fetched = await fetchAssetBufferAndType(src)
  if (!fetched) return null
  const loaded = typeof document !== 'undefined' ? await loadImageAsset(src) : null
  const isJpeg =
    loaded?.format === 'JPEG' ||
    /jpeg|jpg/i.test(fetched.contentType) ||
    /\.(jpe?g)(\?|#|$)/i.test(src)
  return {
    buffer: fetched.buffer,
    extension: isJpeg ? 'jpeg' : 'png',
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
  fallbackLogoAsset: LoadedImageAsset | null,
): Promise<{ pdfWatermark: LoadedImageAsset | null; excelWatermarkAsset: ExcelImageAsset | null }> {
  if (settings.letterhead?.showWatermark === false) {
    return { pdfWatermark: null, excelWatermarkAsset: null }
  }
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { pdfWatermark: null, excelWatermarkAsset: null }
  }

  const opacity = Math.min(0.5, Math.max(0.04, settings.letterhead?.watermarkOpacity ?? 0.1))
  const scale = Math.min(1.5, Math.max(0.4, settings.letterhead?.watermarkScale ?? 1))
  const position: WatermarkPosition = settings.letterhead?.watermarkPosition ?? 'center'
  const customWatermarkSrc = (settings.letterhead?.watermarkImage || '').trim()

  const wmSourceAsset = customWatermarkSrc
    ? await loadImageAsset(customWatermarkSrc)
    : fallbackLogoAsset || (await loadImageAsset(DEFAULT_WATERMARK_PATH))

  if (!wmSourceAsset?.data) {
    return { pdfWatermark: null, excelWatermarkAsset: null }
  }

  const img = new Image()
  img.src = wmSourceAsset.data
  const decoded = await img.decode().then(() => true).catch(() => false)
  if (!decoded) {
    return { pdfWatermark: null, excelWatermarkAsset: null }
  }

  const srcW = Math.max(1, img.naturalWidth)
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

  // Transparent A4 body canvas for Excel Page Setup VML Center Header (&C&G)
  // Top padding ensures the watermark never collides with the Header banner
  let excelWatermarkAsset: ExcelImageAsset | null = null
  const pageCanvas = document.createElement('canvas')
  pageCanvas.width = 720
  pageCanvas.height = 880
  const pageCtx = pageCanvas.getContext('2d')
  if (pageCtx) {
    const drawW = Math.round(280 * scale)
    const drawH = Math.max(1, Math.round((drawW * srcH) / srcW))
    const padX = 48
    let drawX = Math.round((pageCanvas.width - drawW) / 2)
    let drawY = Math.round(140 + (pageCanvas.height - 200 - drawH) / 2)
    if (position === 'top-left') {
      drawX = padX
      drawY = 145
    } else if (position === 'top-right') {
      drawX = pageCanvas.width - drawW - padX
      drawY = 145
    } else if (position === 'bottom-left') {
      drawX = padX
      drawY = pageCanvas.height - drawH - 70
    } else if (position === 'bottom-right') {
      drawX = pageCanvas.width - drawW - padX
      drawY = pageCanvas.height - drawH - 70
    }
    pageCtx.globalAlpha = opacity
    pageCtx.drawImage(img, 0, 0, srcW, srcH, drawX, drawY, drawW, drawH)
    const wmBuf = decodeDataUrlToBuffer(pageCanvas.toDataURL('image/png'))
    if (wmBuf) {
      excelWatermarkAsset = {
        buffer: wmBuf,
        extension: 'png',
        width: pageCanvas.width,
        height: pageCanvas.height,
      }
    }
  }

  return { pdfWatermark, excelWatermarkAsset }
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r)
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

/**
 * Fallback procedural navy banners used only if official Blue JPG artwork cannot be loaded.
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
      drawRoundedRectPath(ctx, 88, 22, 206, 188, 16)
      ctx.fill()
      if (logoImg) {
        ctx.drawImage(logoImg, 0, 0, logoImg.naturalWidth, logoImg.naturalHeight, 96, 34, 190, 164)
      }

      ctx.fillStyle = '#FFFFFF'
      ctx.textAlign = 'center'
      ctx.font = 'bold 46px "Segoe UI", Tahoma, Arial, sans-serif'
      ctx.fillText('الشركة العالمية لخدمات التفتيش المحدودة', 900, 80)

      ctx.font = 'bold 44px Georgia, "Times New Roman", serif'
      ctx.fillText((settings.company.name || 'UNIVERSAL INSPECTION CO. LTD.').toUpperCase(), 900, 142)

      ctx.fillStyle = '#E2E8F0'
      ctx.fillRect(320, 160, 1160, 3)

      ctx.fillStyle = '#FFFFFF'
      ctx.textAlign = 'left'
      ctx.font = 'bold 24px "Segoe UI", Arial, sans-serif'
      ctx.fillText(`CR No. ${crValue}`, 320, 196)
      ctx.textAlign = 'right'
      ctx.fillText('س. ت ٢٠٥٥٠١١٦٤٣', 1480, 196)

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

      const defaultAddr = 'P.O. Box No. 2072, Jubail 31951, K.S.A.'
      const defaultTelFax = 'Tel: +966 13 367 0515  /  Fax: +966 13 344 8881'
      const customPhone = (settings.company.phone || '').trim()
      const telLine =
        !customPhone || customPhone.includes('367 0515')
          ? defaultTelFax
          : `Tel: ${customPhone}`

      ctx.fillStyle = '#FFFFFF'
      ctx.textAlign = 'left'
      ctx.font = 'bold 26px "Segoe UI", Arial, sans-serif'
      ctx.fillText(settings.company.address || defaultAddr, 95, 42)
      ctx.font = '24px "Segoe UI", Arial, sans-serif'
      ctx.fillText(telLine, 95, 82)
      ctx.fillText(settings.company.website || 'www.ui.com.sa', 95, 120)

      ctx.textAlign = 'right'
      ctx.font = '25px "Segoe UI", Tahoma, Arial, sans-serif'
      ctx.fillText('ص. ب ٢٠٧٢ ، الجبيل ٣١٩٥١ - المملكة العربية السعودية', 1705, 42)
      ctx.fillText('هاتف +٩٦٦ ١٣ ٣٦٧ ٠٥١٥  /  فاكس +٩٦٦ ١٣ ٣٤٤ ٨٨٨١', 1705, 82)
      ctx.fillText('هاتف +٩٦٦ ١٣ ٣٤٤ ٨٨٨٢', 1705, 120)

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
 * Builds the styled jsPDF document matching:
 * - Blue Format (`standard-navy`): Official UIC Blue header/footer (`blue_head_UIC.jpg` / `blue_foot_UIC.jpg`)
 * - White Format Standard/Calibration (`valve-white` & !isValve)
 * - White Format Valve Hydro Test (`isValve`)
 */
export async function buildQuotationPdfDocument(
  quote: Quotation,
  settings: Settings,
): Promise<{ doc: InstanceType<typeof import('jspdf').jsPDF>; fileName: string }> {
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

  const [
    blueHeaderAsset,
    blueFooterAsset,
    whiteHeaderAsset,
    whiteFooterAsset,
    watermarkLogoAsset,
    customHeaderAsset,
    customFooterAsset,
  ] = await Promise.all([
    loadImageAsset(BLUE_HEADER_PATH),
    loadImageAsset(BLUE_FOOTER_PATH),
    loadImageAsset(WHITE_HEADER_PATH),
    loadImageAsset(WHITE_FOOTER_PATH),
    loadImageAsset(DEFAULT_WATERMARK_PATH),
    customHeaderSrc ? loadImageAsset(customHeaderSrc) : Promise.resolve(null),
    customFooterSrc ? loadImageAsset(customFooterSrc) : Promise.resolve(null),
  ])

  const fallbackBanners =
    blueHeaderAsset && blueFooterAsset
      ? { navyHeader: blueHeaderAsset, navyFooter: blueFooterAsset }
      : await buildStandardUicBanners(watermarkLogoAsset || whiteHeaderAsset, settings)
  const navyHeader = blueHeaderAsset || fallbackBanners.navyHeader
  const navyFooter = blueFooterAsset || fallbackBanners.navyFooter
  const { pdfWatermark } = await buildWatermarkAssets(settings, watermarkLogoAsset)

  const topReserve = effectiveStyle === 'standard-navy' ? 32 : 34
  const bottomReserve = effectiveStyle === 'standard-navy' ? 23 : 26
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
    // STANDARD NAVY QUOTATION FORMAT (`image_b21a1057.png`)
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
      const attnLines = doc.splitTextToSize(attnTo, contentWidth - 78) as string[]
      doc.text(attnLines[0] || attnTo, marginX + 15.5, cursor)
    }
    doc.setTextColor(15, 23, 42)
    const navyMetaLabelX = pageWidth - marginX - 48
    doc.text('Ref.:', navyMetaLabelX, cursor)
    doc.text(quote.ref || quote.quoteNumber || '-', pageWidth - marginX, cursor, { align: 'right' })

    cursor += 5.2
    doc.setFont('helvetica', 'bold')
    doc.setTextColor(15, 23, 42)
    const wrappedCompanyLines = doc.splitTextToSize(companyName, contentWidth - 62) as string[]
    doc.text('Date :', navyMetaLabelX, cursor)
    doc.text(formatShortQuoteDate(quote.date), pageWidth - marginX, cursor, { align: 'right' })
    wrappedCompanyLines.forEach((line, idx) => {
      if (idx > 0) cursor += 4.6
      doc.text(line, marginX, cursor)
    })

    cursor += 5.2
    doc.setFont('helvetica', 'bold')
    const wrappedLocationLines = doc.splitTextToSize(`Location: ${quote.location || '-'}`, contentWidth - 52) as string[]
    if (quote.clientCode) {
      doc.text(`Code: ${quote.clientCode}`, pageWidth - marginX, cursor, { align: 'right' })
    }
    wrappedLocationLines.forEach((line, idx) => {
      if (idx > 0) cursor += 4.6
      doc.text(line, marginX, cursor)
    })

    if (quote.project) {
      cursor += 5.2
      doc.setTextColor(...NAVY_RGB)
      const wrappedProject = doc.splitTextToSize(`Project: ${quote.project}`, contentWidth) as string[]
      for (const pLine of wrappedProject) {
        doc.text(pLine, marginX, cursor)
        cursor += 4.6
      }
      cursor -= 4.6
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
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(8.5)
      if (quote.delivery) {
        const deliveryParts = doc.splitTextToSize(`Delivery Terms: ${quote.delivery}`, contentWidth) as string[]
        for (const p of deliveryParts) {
          ensureSpace(5)
          doc.text(p, marginX, cursor)
          cursor += 4.3
        }
      }
      if (quote.service) {
        const serviceParts = doc.splitTextToSize(`Service Beginning Terms: ${quote.service}`, contentWidth) as string[]
        for (const p of serviceParts) {
          ensureSpace(5)
          doc.text(p, marginX, cursor)
          cursor += 4.3
        }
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
        formatMoney2(rate),
        formatMoney2(amount),
      ]
    })

    const subtleTint: [number, number, number] = [244, 247, 252]
    const summaryRows = [
      [
        { content: '', styles: { halign: 'center' as const } },
        {
          content: 'REQUESTED TOTAL QUANTITIES',
          styles: { halign: 'right' as const, fontStyle: 'bold' as const, textColor: NAVY_RGB },
        },
        {
          content: formatTotalQty(totalQty),
          styles: { halign: 'center' as const, fontStyle: 'bold' as const, textColor: [15, 23, 42] as [number, number, number] },
        },
        { content: '' },
        { content: '' },
      ],
      [
        {
          content: 'Total Amount',
          colSpan: 4,
          styles: {
            fillColor: subtleTint,
            halign: 'right' as const,
            fontStyle: 'bold' as const,
            textColor: [15, 23, 42] as [number, number, number],
          },
        },
        {
          content: formatMoney2(subtotalOf(quote)),
          styles: {
            fillColor: subtleTint,
            halign: 'right' as const,
            fontStyle: 'bold' as const,
            textColor: [15, 23, 42] as [number, number, number],
          },
        },
      ],
      [
        {
          content: `Vat Amount ${vatRateOf(quote)}%`,
          colSpan: 4,
          styles: {
            fillColor: subtleTint,
            halign: 'right' as const,
            fontStyle: 'bold' as const,
            textColor: [15, 23, 42] as [number, number, number],
          },
        },
        {
          content: formatMoney2(taxOf(quote)),
          styles: {
            fillColor: subtleTint,
            halign: 'right' as const,
            fontStyle: 'bold' as const,
            textColor: [15, 23, 42] as [number, number, number],
          },
        },
      ],
      [
        {
          content: 'Net Total Amount',
          colSpan: 4,
          styles: {
            fillColor: NAVY_RGB,
            textColor: [255, 255, 255] as [number, number, number],
            halign: 'right' as const,
            fontStyle: 'bold' as const,
          },
        },
        {
          content: formatMoney2(totalOf(quote)),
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
    // WHITE UIC LETTERHEAD FORMAT
    // - Valve (`isValve === true`): 8 columns (`95161-Mia_Arabia_Valve_Test_6e54e63a.pdf`)
    // - Standard (`isValve === false`): 5 columns (`image_daeedcb3.png`)
    // =========================================================================
    doc.setFillColor(...SILVER_TITLE_RGB)
    doc.setDrawColor(15, 23, 42)
    doc.setLineWidth(0.3)
    doc.rect(marginX, cursor, contentWidth, 6.4, 'FD')
    doc.setFont('times', 'bold')
    doc.setFontSize(10.5)
    doc.setTextColor(15, 23, 42)
    doc.text(heading, pageWidth / 2, cursor + 4.5, { align: 'center' })
    cursor += 10

    doc.setFont('times', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(...RED_RGB)
    doc.text('Attn To:', marginX, cursor)
    if (attnTo) {
      doc.setTextColor(15, 23, 42)
      const attnLines = doc.splitTextToSize(attnTo, contentWidth - 78) as string[]
      doc.text(attnLines[0] || attnTo, marginX + 16, cursor)
    }
    doc.setTextColor(15, 23, 42)
    const whiteMetaLabelX = pageWidth - marginX - 48
    doc.text('Ref.:', whiteMetaLabelX, cursor)
    doc.text(quote.ref || quote.quoteNumber || '-', pageWidth - marginX, cursor, { align: 'right' })

    cursor += 4.8
    doc.setTextColor(15, 23, 42)
    const wrappedCompanyLines = doc.splitTextToSize(companyName, contentWidth - 62) as string[]
    doc.text('Date :', whiteMetaLabelX, cursor)
    doc.text(formatLongQuoteDate(quote.date), pageWidth - marginX, cursor, { align: 'right' })
    wrappedCompanyLines.forEach((line, idx) => {
      if (idx > 0) cursor += 4.5
      doc.text(line, marginX, cursor)
    })

    cursor += 4.8
    const wrappedLocationLines = doc.splitTextToSize(`Location: ${quote.location || 'Jubail, KSA'}`, contentWidth - 52) as string[]
    if (quote.clientCode) {
      doc.text(`Code: ${quote.clientCode}`, pageWidth - marginX, cursor, { align: 'right' })
    }
    wrappedLocationLines.forEach((line, idx) => {
      if (idx > 0) cursor += 4.5
      doc.text(line, marginX, cursor)
    })

    cursor += 7.5
    if (quote.project || isValve) {
      doc.setTextColor(...RED_RGB)
      const wrappedProject = doc.splitTextToSize(`Project : ${quote.project || '-'}`, contentWidth) as string[]
      for (const pLine of wrappedProject) {
        doc.text(pLine, marginX, cursor)
        cursor += 4.5
      }
      cursor += 2.5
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
    if (quote.delivery || quote.service) {
      cursor += 1
      doc.setFont('times', 'bold')
      doc.setFontSize(8.6)
      if (quote.delivery) {
        const dParts = doc.splitTextToSize(`Delivery Terms: ${quote.delivery}`, contentWidth) as string[]
        for (const p of dParts) {
          ensureSpace(5)
          doc.text(p, marginX, cursor)
          cursor += 4.0
        }
      }
      if (quote.service) {
        const sParts = doc.splitTextToSize(`Service Beginning Terms: ${quote.service}`, contentWidth) as string[]
        for (const p of sParts) {
          ensureSpace(5)
          doc.text(p, marginX, cursor)
          cursor += 4.0
        }
      }
    }
    cursor += 3

    if (isValve) {
      const rateNote = quote.rateNote?.trim() || '(Pass or Fail)'
      const head = [[
        'S No',
        'Description',
        'SIZE\n(Inch)',
        'Class',
        'QTY',
        `Unit Rate\nin SAR\n${rateNote}`,
        `Amount in\nSAR\n${rateNote}`,
        'Remarks',
      ]]

      const itemBody = items.map((item, idx) => {
        const qty = safeNumber(item.quantity)
        const rate = safeNumber(item.rate)
        const amount = safeNumber(item.amount, qty * rate)
        return [
          String(item.sNo ?? idx + 1),
          itemDescription(item, true),
          item.sizeInch || '-',
          item.classRating || '-',
          formatPaddedQty(qty),
          formatMoney2(rate),
          formatMoney2(amount),
          item.remarks || '',
        ]
      })

      const vatBannerRow = [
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

      const optionalTotalsRows = quote.showTot
        ? [
            [
              {
                content: 'Total Amount (SAR)',
                colSpan: 6,
                styles: { halign: 'right' as const, fontStyle: 'bold' as const, fillColor: [241, 245, 249] as [number, number, number] },
              },
              {
                content: formatMoney2(subtotalOf(quote)),
                styles: { halign: 'center' as const, fontStyle: 'bold' as const, fillColor: [241, 245, 249] as [number, number, number] },
              },
              { content: '', styles: { fillColor: [241, 245, 249] as [number, number, number] } },
            ],
            [
              {
                content: `VAT ${vatRateOf(quote)}% (SAR)`,
                colSpan: 6,
                styles: { halign: 'right' as const, fontStyle: 'bold' as const, fillColor: [241, 245, 249] as [number, number, number] },
              },
              {
                content: formatMoney2(taxOf(quote)),
                styles: { halign: 'center' as const, fontStyle: 'bold' as const, fillColor: [241, 245, 249] as [number, number, number] },
              },
              { content: '', styles: { fillColor: [241, 245, 249] as [number, number, number] } },
            ],
            [
              {
                content: 'Net Total (SAR)',
                colSpan: 6,
                styles: { halign: 'right' as const, fontStyle: 'bold' as const, textColor: RED_RGB, fillColor: [226, 232, 240] as [number, number, number] },
              },
              {
                content: formatMoney2(totalOf(quote)),
                styles: { halign: 'center' as const, fontStyle: 'bold' as const, textColor: RED_RGB, fillColor: [226, 232, 240] as [number, number, number] },
              },
              { content: '', styles: { fillColor: [226, 232, 240] as [number, number, number] } },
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
        columnStyles: {
          0: { cellWidth: 10, halign: 'center' },
          1: { cellWidth: 50, halign: 'left' },
          2: { cellWidth: 16, halign: 'center' },
          3: { cellWidth: 18, halign: 'center' },
          4: { cellWidth: 12, halign: 'center' },
          5: { cellWidth: 23, halign: 'center' },
          6: { cellWidth: 23, halign: 'center' },
          7: { cellWidth: 34, halign: 'left' },
        },
        margin: { top: topReserve, bottom: bottomReserve, left: marginX, right: marginX },
        styles: { cellPadding: 1.8, overflow: 'linebreak' },
      })
    } else {
      // 5-column White Letterhead Standard / Calibration table (`image_daeedcb3.png`)
      const head = [['S No', 'Description', 'Qty', 'Unit Rate In SR', 'Amount In SR']]
      const itemBody = items.map((item, idx) => {
        const qty = safeNumber(item.quantity)
        const rate = safeNumber(item.rate)
        const amount = safeNumber(item.amount, qty * rate)
        return [
          String(item.sNo ?? idx + 1),
          itemDescription(item, true),
          formatPaddedQty(qty),
          formatMoney2(rate),
          formatMoney2(amount),
        ]
      })

      const graySumFill: [number, number, number] = [217, 217, 217]
      const summaryRows = [
        [
          { content: '', styles: { halign: 'center' as const } },
          {
            content: 'REQUESTED TOTAL QUANTITIES',
            styles: { halign: 'center' as const, fontStyle: 'bold' as const, textColor: RED_RGB },
          },
          {
            content: formatTotalQty(totalQty),
            styles: { halign: 'center' as const, fontStyle: 'bold' as const, textColor: [15, 23, 42] as [number, number, number] },
          },
          { content: '' },
          { content: '' },
        ],
        [
          {
            content: 'Total Amount',
            colSpan: 4,
            styles: {
              fillColor: graySumFill,
              halign: 'right' as const,
              fontStyle: 'bold' as const,
              textColor: [15, 23, 42] as [number, number, number],
            },
          },
          {
            content: formatMoney2(subtotalOf(quote)),
            styles: {
              fillColor: graySumFill,
              halign: 'center' as const,
              fontStyle: 'bold' as const,
              textColor: [15, 23, 42] as [number, number, number],
            },
          },
        ],
        [
          {
            content: `Vat Amount ${vatRateOf(quote)}%`,
            colSpan: 4,
            styles: {
              fillColor: graySumFill,
              halign: 'right' as const,
              fontStyle: 'bold' as const,
              textColor: [15, 23, 42] as [number, number, number],
            },
          },
          {
            content: formatMoney2(taxOf(quote)),
            styles: {
              fillColor: graySumFill,
              halign: 'center' as const,
              fontStyle: 'bold' as const,
              textColor: [15, 23, 42] as [number, number, number],
            },
          },
        ],
        [
          {
            content: 'Net Total Amount',
            colSpan: 4,
            styles: {
              fillColor: graySumFill,
              halign: 'right' as const,
              fontStyle: 'bold' as const,
              textColor: RED_RGB,
            },
          },
          {
            content: formatMoney2(totalOf(quote)),
            styles: {
              fillColor: graySumFill,
              halign: 'center' as const,
              fontStyle: 'bold' as const,
              textColor: RED_RGB,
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
          fillColor: SILVER_HEADER_RGB,
          textColor: [15, 23, 42],
          lineColor: [15, 23, 42],
          lineWidth: 0.3,
          font: 'times',
          fontSize: 9,
          fontStyle: 'bold',
          halign: 'center',
          valign: 'middle',
        },
        bodyStyles: {
          font: 'times',
          fontSize: 9,
          textColor: [15, 23, 42],
          lineColor: [15, 23, 42],
          lineWidth: 0.3,
          valign: 'middle',
          fillColor: false,
        },
        columnStyles: {
          0: { cellWidth: 14, halign: 'center' },
          1: { cellWidth: 86, halign: 'left' },
          2: { cellWidth: 16, halign: 'center' },
          3: { cellWidth: 35, halign: 'center' },
          4: { cellWidth: 35, halign: 'center' },
        },
        margin: { top: topReserve, bottom: bottomReserve, left: marginX, right: marginX },
        styles: { cellPadding: 2, overflow: 'linebreak' },
      })
    }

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
      cursor += 3
      drawUnderlinedBlackHeading('Confidentiality:')
      drawBlackLines([CONFIDENTIALITY_NOTE])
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
    doc.setFont(effectiveStyle === 'standard-navy' ? 'helvetica' : 'times', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(15, 23, 42)
    doc.text(signatureName(quote, settings), marginX, cursor)
    cursor += 4.3
    const designation = signatureDesignation(quote, settings)
    if (designation) {
      doc.setFont(effectiveStyle === 'standard-navy' ? 'helvetica' : 'times', 'normal')
      doc.setFontSize(8.5)
      doc.setTextColor(71, 85, 105)
      doc.text(designation, marginX, cursor)
      cursor += 4.3
    }
    doc.setFont(effectiveStyle === 'standard-navy' ? 'helvetica' : 'times', 'normal')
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
  const showHeader = settings.letterhead?.showHeaderImage !== false
  const showFooter = settings.letterhead?.showFooterImage !== false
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
    } else if (showHeader && effectiveStyle === 'standard-navy' && !isValve) {
      if (navyHeader) {
        const blueHdrH = Math.min(28, (pageWidth * navyHeader.height) / Math.max(1, navyHeader.width))
        doc.addImage(navyHeader.data, navyHeader.format, 0, 0, pageWidth, blueHdrH)
      } else {
        doc.setFillColor(...NAVY_RGB)
        doc.rect(0, 0, pageWidth, 27, 'F')
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(14)
        doc.setTextColor(255, 255, 255)
        doc.text((settings.company.name || 'UNIVERSAL INSPECTION CO. LTD.').toUpperCase(), pageWidth / 2, 13, {
          align: 'center',
        })
        doc.setFontSize(9)
        doc.text(`CR No. ${settings.company.vatNumber || '2055011643'}`, pageWidth / 2, 21, { align: 'center' })
      }
    } else if (showHeader && whiteHeaderAsset) {
      const fitted = fitRect(whiteHeaderAsset.width, whiteHeaderAsset.height, pageWidth - 16, 27)
      doc.addImage(whiteHeaderAsset.data, whiteHeaderAsset.format, (pageWidth - fitted.width) / 2, 3.5, fitted.width, fitted.height)
    }

    // Footer rendering: custom footer image overrides default footer when set & visible
    if (showFooter && customFooterAsset) {
      const fitted = fitRect(customFooterAsset.width, customFooterAsset.height, pageWidth - 16, 18)
      doc.addImage(
        customFooterAsset.data,
        customFooterAsset.format,
        (pageWidth - fitted.width) / 2,
        pageHeight - fitted.height - 4,
        fitted.width,
        fitted.height,
      )
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8)
      doc.setTextColor(71, 85, 105)
      doc.text(`Page ${page} of ${totalPages}`, pageWidth - marginX, pageHeight - 2, { align: 'right' })
    } else if (effectiveStyle === 'standard-navy' && !isValve) {
      if (showFooter && navyFooter) {
        const footerH = Math.max(16, Math.min(20, (pageWidth * navyFooter.height) / Math.max(1, navyFooter.width)))
        doc.addImage(navyFooter.data, navyFooter.format, 0, pageHeight - footerH, pageWidth, footerH)
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(8)
        doc.setTextColor(255, 255, 255)
        doc.text(`Page ${page} of ${totalPages}`, pageWidth / 2, pageHeight - 4.2, { align: 'center' })
      } else if (showFooter) {
        const footerH = 18
        doc.setFillColor(...NAVY_RGB)
        doc.rect(0, pageHeight - footerH, pageWidth, footerH, 'F')
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(8)
        doc.setTextColor(255, 255, 255)
        doc.text(settings.company.address || 'P.O. Box No. 2072, Jubail 31951, K.S.A.', marginX, pageHeight - 11)
        doc.text(settings.company.website || 'www.ui.com.sa', marginX, pageHeight - 5)
        doc.text(`Page ${page} of ${totalPages}`, pageWidth / 2, pageHeight - 4.5, { align: 'center' })
      } else {
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(8)
        doc.setTextColor(71, 85, 105)
        doc.text(`Page ${page} of ${totalPages}`, pageWidth - marginX, pageHeight - 6, { align: 'right' })
      }
    } else {
      if (showFooter && whiteFooterAsset) {
        const fitted = fitRect(whiteFooterAsset.width, whiteFooterAsset.height, pageWidth - 20, 18.5)
        doc.addImage(
          whiteFooterAsset.data,
          whiteFooterAsset.format,
          (pageWidth - fitted.width) / 2,
          pageHeight - fitted.height - 6,
          fitted.width,
          fitted.height,
        )
      }
      doc.setFont('times', 'bold')
      doc.setFontSize(8.8)
      doc.setTextColor(...RED_RGB)
      doc.text(`Page ${page} of ${totalPages}`, pageWidth - marginX, pageHeight - 1.8, { align: 'right' })
    }
  }

  const safeFile = `${heading.replace(/[\\/?*\[\]:]/g, ' ').slice(0, 48).trim()}_${quote.quoteNumber}.pdf`
  return { doc, fileName: safeFile }
}

export async function exportQuotationPdf(quote: Quotation, settings: Settings): Promise<void> {
  const { doc, fileName } = await buildQuotationPdfDocument(quote, settings)
  doc.save(fileName)
}

async function downloadXlsxBuffer(buffer: ArrayBuffer, fileName: string): Promise<void> {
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

async function downloadWorkbook(workbook: ExcelJS.Workbook, fileName: string): Promise<void> {
  const buffer = await workbook.xlsx.writeBuffer()
  await downloadXlsxBuffer(buffer as ArrayBuffer, fileName)
}

interface ExcelPageHeaderFooterSpec {
  headerImage?: ExcelImageAsset | null
  footerImage?: ExcelImageAsset | null
  watermarkImage?: ExcelImageAsset | null
  oddHeaderFallback?: string
  oddFooterRightText?: string
  oddFooterFallback?: string
  orientation?: 'portrait' | 'landscape'
  usePageLayoutView?: boolean
}

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Ensures `<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>` and strips redundant `scale="100"`
 * from `<pageSetup>` when `fitToWidth` is specified so Excel & Calc never split horizontally.
 */
function enforceFitToPageXml(sheetXml: string): string {
  let updated = sheetXml

  if (/<sheetPr\b[^>]*\/>/.test(updated)) {
    updated = updated.replace(
      /<sheetPr\b([^>]*)\/>/,
      '<sheetPr$1><pageSetUpPr fitToPage="1"/></sheetPr>',
    )
  } else if (/<sheetPr\b[^>]*>/.test(updated)) {
    if (!/<pageSetUpPr\b/.test(updated)) {
      updated = updated.replace(/<sheetPr\b([^>]*)>/, '<sheetPr$1><pageSetUpPr fitToPage="1"/>')
    } else if (!/fitToPage=/.test(updated)) {
      updated = updated.replace(/<pageSetUpPr\b([^>]*)/, '<pageSetUpPr$1 fitToPage="1"')
    }
  } else {
    updated = updated.replace(
      /(<worksheet\b[^>]*>)/,
      '$1<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>',
    )
  }

  updated = updated.replace(/<pageSetup\b([^>]*?)(\/?)>/, (_full, attrs: string, selfClose: string) => {
    let cleaned = attrs
    if (/fitToWidth=["']\d+["']/.test(cleaned)) {
      cleaned = cleaned.replace(/\s+scale=["']\d+["']/g, '')
    }
    if (!/horizontalCentered=/.test(cleaned)) {
      cleaned += ' horizontalCentered="1"'
    }
    return `<pageSetup${cleaned}${selfClose}>`
  })

  updated = updated.replace(/(<c\b([^>]*)>)\s*(<f(?:\s[^>]*)?>[^<]*<\/f>)\s*<\/c>/g, (full, openTag: string, attrs: string, formulaTag: string) => {
    if (/\bt=["'](?:str|s|b|e)["']/i.test(attrs)) return full
    return `${openTag}${formulaTag}<v>0</v></c>`
  })

  return updated
}

/**
 * Post-processes an ExcelJS `.xlsx` buffer so Header, Footer, and Watermark images
 * live natively inside Excel Page Setup (`<headerFooter>` + `<legacyDrawingHF>` + `vmlDrawing1.vml`)
 * with safe print margins (`pageMargins`), strict 1-page-wide fit (`fitToPage="1"`), and `view="pageLayout"`.
 */
async function finalizeQuotationWorkbookBuffer(
  workbook: ExcelJS.Workbook,
  spec: ExcelPageHeaderFooterSpec,
): Promise<ArrayBuffer> {
  workbook.calcProperties.fullCalcOnLoad = true
  const rawBuffer = await workbook.xlsx.writeBuffer()
  const zip = await JSZip.loadAsync(rawBuffer)

  const isLandscape = spec.orientation === 'landscape'
  const maxHfWidthPt = isLandscape ? 770 : 540
  const maxWmWidthPt = isLandscape ? 540 : 460
  const maxWmHeightPt = isLandscape ? 420 : 560

  const headerMarginIn = 0.18
  const footerMarginIn = 0.18
  const headerFit = spec.headerImage
    ? fitRect(spec.headerImage.width, spec.headerImage.height, maxHfWidthPt, 72)
    : null
  const footerFit = spec.footerImage
    ? fitRect(spec.footerImage.width, spec.footerImage.height, maxHfWidthPt, 50)
    : null
  const wmFit = spec.watermarkImage
    ? fitRect(spec.watermarkImage.width, spec.watermarkImage.height, maxWmWidthPt, maxWmHeightPt)
    : null

  const topMarginIn = headerFit
    ? Number((headerMarginIn + headerFit.height / 72 + 0.24).toFixed(2))
    : isLandscape
      ? 0.55
      : 0.6
  const bottomMarginIn = footerFit
    ? Number((footerMarginIn + footerFit.height / 72 + 0.24).toFixed(2))
    : isLandscape
      ? 0.55
      : 0.6

  let vmlRelId: string | null = null
  const vmlRels: Array<{ id: string; target: string }> = []
  const vmlShapes: string[] = []
  let nextVmlRelIdx = 1
  let nextSpid = 1025

  if (spec.footerImage && footerFit) {
    const ext = spec.footerImage.extension
    const fileName = `hf_footer.${ext}`
    zip.file(`xl/media/${fileName}`, spec.footerImage.buffer)
    const relId = `rId${nextVmlRelIdx++}`
    vmlRels.push({ id: relId, target: `../media/${fileName}` })
    vmlShapes.push(
      `<v:shape id="CF" o:spid="_x0000_s${nextSpid++}" type="#_x0000_t75" style='position:absolute;margin-left:0;margin-top:0;width:${footerFit.width}pt;height:${footerFit.height}pt;z-index:1'><v:imagedata o:relid="${relId}" o:title="FOOTER"/><o:lock v:ext="edit" rotation="t"/></v:shape>`,
    )
  }

  if (spec.headerImage && headerFit) {
    const ext = spec.headerImage.extension
    const fileName = `hf_header.${ext}`
    zip.file(`xl/media/${fileName}`, spec.headerImage.buffer)
    const relId = `rId${nextVmlRelIdx++}`
    vmlRels.push({ id: relId, target: `../media/${fileName}` })
    vmlShapes.push(
      `<v:shape id="LH" o:spid="_x0000_s${nextSpid++}" type="#_x0000_t75" style='position:absolute;margin-left:0;margin-top:0;width:${headerFit.width}pt;height:${headerFit.height}pt;z-index:2'><v:imagedata o:relid="${relId}" o:title="HEADER"/><o:lock v:ext="edit" rotation="t"/></v:shape>`,
    )
  }

  if (spec.watermarkImage && wmFit) {
    const ext = spec.watermarkImage.extension
    const fileName = `hf_watermark.${ext}`
    zip.file(`xl/media/${fileName}`, spec.watermarkImage.buffer)
    const relId = `rId${nextVmlRelIdx++}`
    vmlRels.push({ id: relId, target: `../media/${fileName}` })
    vmlShapes.push(
      `<v:shape id="CH" o:spid="_x0000_s${nextSpid++}" type="#_x0000_t75" style='position:absolute;margin-left:0;margin-top:0;width:${wmFit.width}pt;height:${wmFit.height}pt;z-index:3' o:preferrelative="f"><v:imagedata o:relid="${relId}" o:title="WATERMARK"/><o:lock v:ext="edit" rotation="t"/></v:shape>`,
    )
  }

  if (vmlShapes.length > 0) {
    const ctFile = zip.file('[Content_Types].xml')
    if (ctFile) {
      let ctXml = await ctFile.async('string')
      const ensureDefault = (extension: string, contentType: string) => {
        if (!new RegExp(`Extension=["']${extension}["']`, 'i').test(ctXml)) {
          ctXml = ctXml.replace(
            '</Types>',
            `<Default Extension="${extension}" ContentType="${contentType}"/></Types>`,
          )
        }
      }
      ensureDefault('vml', 'application/vnd.openxmlformats-officedocument.vmlDrawing')
      ensureDefault('png', 'image/png')
      ensureDefault('jpeg', 'image/jpeg')
      zip.file('[Content_Types].xml', ctXml)
    }

    const vmlXml = [
      `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">`,
      `<o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="1"/></o:shapelayout>`,
      `<v:shapetype id="_x0000_t75" coordsize="21600,21600" o:spt="75" o:preferrelative="t" path="m@4@5l@4@11@9@11@9@5xe" filled="f" stroked="f">`,
      `<v:stroke joinstyle="miter"/><v:formulas><v:f eqn="if lineDrawn pixelLineWidth 0"/><v:f eqn="sum @0 1 0"/><v:f eqn="sum 0 0 @1"/><v:f eqn="prod @2 1 2"/><v:f eqn="prod @3 21600 pixelWidth"/><v:f eqn="prod @3 21600 pixelHeight"/><v:f eqn="sum @0 0 1"/><v:f eqn="prod @6 1 2"/><v:f eqn="prod @7 21600 pixelWidth"/><v:f eqn="sum @8 21600 0"/><v:f eqn="prod @7 21600 pixelHeight"/><v:f eqn="sum @10 21600 0"/></v:formulas>`,
      `<v:path o:extrusionok="f" gradientshapeok="t" o:connecttype="rect"/><o:lock v:ext="edit" aspectratio="t"/></v:shapetype>`,
      ...vmlShapes,
      `</xml>`,
    ].join('')
    zip.file('xl/drawings/vmlDrawing1.vml', vmlXml)

    const vmlRelsXml = [
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`,
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`,
      ...vmlRels.map(
        (rel) =>
          `<Relationship Id="${rel.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${rel.target}"/>`,
      ),
      `</Relationships>`,
    ].join('')
    zip.file('xl/drawings/_rels/vmlDrawing1.vml.rels', vmlRelsXml)

    const relsPath = 'xl/worksheets/_rels/sheet1.xml.rels'
    const existingRelsFile = zip.file(relsPath)
    let sheetRelsXml = existingRelsFile
      ? await existingRelsFile.async('string')
      : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`
    const usedIds = new Set<number>()
    for (const match of sheetRelsXml.matchAll(/Id=["']rId(\d+)["']/g)) {
      usedIds.add(Number.parseInt(match[1], 10))
    }
    let nextIdNum = 1
    while (usedIds.has(nextIdNum)) nextIdNum += 1
    vmlRelId = `rId${nextIdNum}`
    sheetRelsXml = sheetRelsXml.replace(
      '</Relationships>',
      `<Relationship Id="${vmlRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing" Target="../drawings/vmlDrawing1.vml"/></Relationships>`,
    )
    zip.file(relsPath, sheetRelsXml)
  }

  // Enforce fitToPage on any extra sheets (e.g., Serial Numbers)
  for (const sheetName of Object.keys(zip.files)) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(sheetName) || sheetName === 'xl/worksheets/sheet1.xml') {
      continue
    }
    const extraSheetFile = zip.file(sheetName)
    if (extraSheetFile) {
      const xml = await extraSheetFile.async('string')
      zip.file(sheetName, enforceFitToPageXml(xml))
    }
  }

  // Patch sheet1.xml page view, margins, fitToPage, headerFooter, and legacyDrawingHF
  const sheetFile = zip.file('xl/worksheets/sheet1.xml')
  if (sheetFile) {
    let sheetXml = await sheetFile.async('string')

    if (spec.usePageLayoutView !== false) {
      sheetXml = sheetXml.replace(/<sheetView\b([^>]*?)(\/?)>/, (_full, attrs: string, selfClose: string) => {
        const cleaned = attrs.replace(/\s+view=["'][^"']*["']/g, '')
        return `<sheetView${cleaned} view="pageLayout"${selfClose}>`
      })
    }

    sheetXml = enforceFitToPageXml(sheetXml)

    const marginsTag = `<pageMargins left="0.25" right="0.25" top="${topMarginIn}" bottom="${bottomMarginIn}" header="${headerMarginIn}" footer="${footerMarginIn}"/>`
    if (/<pageMargins\b[^>]*\/>/.test(sheetXml)) {
      sheetXml = sheetXml.replace(/<pageMargins\b[^>]*\/>/, marginsTag)
    } else if (/<pageMargins\b[^>]*>[\s\S]*?<\/pageMargins>/.test(sheetXml)) {
      sheetXml = sheetXml.replace(/<pageMargins\b[^>]*>[\s\S]*?<\/pageMargins>/, marginsTag)
    } else {
      sheetXml = sheetXml.replace('</worksheet>', `${marginsTag}</worksheet>`)
    }

    sheetXml = sheetXml
      .replace(/<headerFooter\b[^>]*\/>/g, '')
      .replace(/<headerFooter\b[^>]*>[\s\S]*?<\/headerFooter>/g, '')
      .replace(/<legacyDrawingHF\b[^>]*\/>/g, '')

    const oddHeader =
      (spec.headerImage ? '&L&G' : '') + (spec.watermarkImage ? '&C&G' : '') ||
      (spec.oddHeaderFallback ?? '')
    const oddFooter = spec.footerImage
      ? `&C&G${spec.oddFooterRightText || ''}`
      : (spec.oddFooterFallback ?? '')

    const headerFooterXml = `<headerFooter>${
      oddHeader ? `<oddHeader>${escapeXmlText(oddHeader)}</oddHeader>` : ''
    }${oddFooter ? `<oddFooter>${escapeXmlText(oddFooter)}</oddFooter>` : ''}</headerFooter>`

    if (/<pageSetup\b[^>]*\/>/.test(sheetXml)) {
      sheetXml = sheetXml.replace(/(<pageSetup\b[^>]*\/>)/, `$1${headerFooterXml}`)
    } else if (/<drawing\b/.test(sheetXml)) {
      sheetXml = sheetXml.replace(/(<drawing\b)/, `${headerFooterXml}$1`)
    } else {
      sheetXml = sheetXml.replace('</worksheet>', `${headerFooterXml}</worksheet>`)
    }

    if (vmlRelId) {
      const legacyTag = `<legacyDrawingHF r:id="${vmlRelId}"/>`
      if (/<ignoredErrors\b/.test(sheetXml)) {
        sheetXml = sheetXml.replace(/(<ignoredErrors\b)/, `${legacyTag}$1`)
      } else {
        sheetXml = sheetXml.replace('</worksheet>', `${legacyTag}</worksheet>`)
      }
    }

    zip.file('xl/worksheets/sheet1.xml', sheetXml)
  }

  return await zip.generateAsync({ type: 'arraybuffer' })
}

const THIN_GRAY_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  left: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  bottom: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  right: { style: 'thin', color: { argb: 'FFD9D9D9' } },
}

const THIN_SLATE_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FF94A3B8' } },
  left: { style: 'thin', color: { argb: 'FF94A3B8' } },
  bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
  right: { style: 'thin', color: { argb: 'FF94A3B8' } },
}

const THIN_BLACK_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FF1E293B' } },
  left: { style: 'thin', color: { argb: 'FF1E293B' } },
  bottom: { style: 'thin', color: { argb: 'FF1E293B' } },
  right: { style: 'thin', color: { argb: 'FF1E293B' } },
}

/**
 * Builds the styled Excel workbook AND Page Setup Header/Footer/Watermark OOXML spec:
 * - Blue Format (`standard-navy`, 5 columns)
 * - White Format Standard/Calibration (`valve-white` & !isValve, 5 columns)
 * - White Format Valve Hydro Test (`isValve`, 8 columns)
 */
async function buildQuotationWorkbookInternal(
  quote: Quotation,
  settings: Settings,
): Promise<{ workbook: ExcelJS.Workbook; fileName: string; pageHfSpec: ExcelPageHeaderFooterSpec }> {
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
  const vatRate = vatRateOf(quote)
  const subtotalVal = subtotalOf(quote)
  const taxVal = taxOf(quote)
  const totalVal = totalOf(quote)

  const showHeader = settings.letterhead?.showHeaderImage !== false
  const showFooter = settings.letterhead?.showFooterImage !== false
  const customHeaderSrc = (settings.letterhead?.headerImage || '').trim()
  const customFooterSrc = (settings.letterhead?.footerImage || '').trim()
  const sigSrc = signatureEnabled(quote, settings) ? signatureSource(quote, settings) : ''

  const [
    blueHeaderExcel,
    blueFooterExcel,
    whiteHeaderExcel,
    whiteFooterExcel,
    customHeaderExcel,
    customFooterExcel,
    watermarkLogoPdf,
    sigExcelAsset,
  ] = await Promise.all([
    loadExcelImageAsset(BLUE_HEADER_PATH),
    loadExcelImageAsset(BLUE_FOOTER_PATH),
    loadExcelImageAsset(WHITE_HEADER_PATH),
    loadExcelImageAsset(WHITE_FOOTER_PATH),
    customHeaderSrc ? loadExcelImageAsset(customHeaderSrc) : Promise.resolve(null),
    customFooterSrc ? loadExcelImageAsset(customFooterSrc) : Promise.resolve(null),
    loadImageAsset(DEFAULT_WATERMARK_PATH),
    sigSrc ? loadExcelImageAsset(sigSrc) : Promise.resolve(null),
  ])

  const { excelWatermarkAsset } = await buildWatermarkAssets(settings, watermarkLogoPdf)

  let fallbackBlueHeader: ExcelImageAsset | null = null
  let fallbackBlueFooter: ExcelImageAsset | null = null
  if (effectiveStyle === 'standard-navy' && (!blueHeaderExcel || !blueFooterExcel)) {
    const fallback = await buildStandardUicBanners(watermarkLogoPdf, settings)
    if (!blueHeaderExcel && fallback.navyHeader) {
      const buf = decodeDataUrlToBuffer(fallback.navyHeader.data)
      if (buf) fallbackBlueHeader = { buffer: buf, extension: 'png', width: fallback.navyHeader.width, height: fallback.navyHeader.height }
    }
    if (!blueFooterExcel && fallback.navyFooter) {
      const buf = decodeDataUrlToBuffer(fallback.navyFooter.data)
      if (buf) fallbackBlueFooter = { buffer: buf, extension: 'png', width: fallback.navyFooter.width, height: fallback.navyFooter.height }
    }
  }

  const activeHeaderExcel = showHeader
    ? customHeaderExcel ||
      (effectiveStyle === 'standard-navy' && !isValve
        ? blueHeaderExcel || fallbackBlueHeader
        : whiteHeaderExcel)
    : null

  const activeFooterExcel = showFooter
    ? customFooterExcel ||
      (effectiveStyle === 'standard-navy' && !isValve
        ? blueFooterExcel || fallbackBlueFooter
        : whiteFooterExcel)
    : null

  const companyHeaderLabel = settings.company.name || 'UNIVERSAL INSPECTION CO. LTD.'
  const pageHfSpec: ExcelPageHeaderFooterSpec = {
    headerImage: activeHeaderExcel,
    footerImage: activeFooterExcel,
    watermarkImage: excelWatermarkAsset,
    oddHeaderFallback: `&L${companyHeaderLabel}&R${quote.ref || quote.quoteNumber}`,
    oddFooterRightText: effectiveStyle === 'standard-navy' ? '' : '&R&11&KDC2626 Page &P of &N',
    oddFooterFallback:
      effectiveStyle === 'standard-navy'
        ? `&L${settings.company.address || 'Jubail 31951, K.S.A.'}&CPage &P of &N&R${settings.company.website || 'www.ui.com.sa'}`
        : `&L${settings.company.address || 'Jubail 31951, K.S.A.'}&C${settings.company.website || 'www.ui.com.sa'}&R&KDC2626Page &P of &N`,
  }

  const configurePrintSetup = (sheet: ExcelJS.Worksheet) => {
    sheet.pageSetup.margins = {
      left: 0.25,
      right: 0.25,
      top: activeHeaderExcel ? 1.4 : 0.65,
      bottom: activeFooterExcel ? 1.1 : 0.65,
      header: 0.2,
      footer: 0.2,
    }
    sheet.headerFooter = {
      oddHeader:
        (activeHeaderExcel ? '&L&G' : '') + (excelWatermarkAsset ? '&C&G' : '') ||
        pageHfSpec.oddHeaderFallback,
      oddFooter: activeFooterExcel
        ? `&C&G${pageHfSpec.oddFooterRightText || ''}`
        : pageHfSpec.oddFooterFallback,
    }
  }

  const appendExcelSignature = (
    sheet: ExcelJS.Worksheet,
    startRow: number,
    endCol: 'E' | 'H',
    fontName: string,
  ): number => {
    if (!signatureEnabled(quote, settings)) return startRow
    let r = startRow
    const sigName = signatureName(quote, settings)
    const sigDesig = signatureDesignation(quote, settings)

    if (sigExcelAsset) {
      const sigImgId = workbook.addImage({ buffer: sigExcelAsset.buffer, extension: sigExcelAsset.extension })
      const fitted = fitRect(sigExcelAsset.width, sigExcelAsset.height, 160, 52)
      sheet.addImage(sigImgId, {
        tl: { col: 0, row: r - 1 },
        ext: { width: fitted.width, height: fitted.height },
      })
      sheet.getRow(r).height = 18
      sheet.getRow(r + 1).height = 18
      sheet.getRow(r + 2).height = 18
      r += 3
    }

    sheet.mergeCells(`A${r}:${endCol}${r}`)
    sheet.getCell(`A${r}`).value = sigName
    sheet.getCell(`A${r}`).font = { name: fontName, size: 10.5, bold: true }
    sheet.getRow(r).height = 20
    r += 1

    if (sigDesig) {
      sheet.mergeCells(`A${r}:${endCol}${r}`)
      sheet.getCell(`A${r}`).value = sigDesig
      sheet.getCell(`A${r}`).font = { name: fontName, size: 9.5, color: { argb: 'FF475569' } }
      sheet.getRow(r).height = 18
      r += 1
    }

    sheet.mergeCells(`A${r}:${endCol}${r}`)
    sheet.getCell(`A${r}`).value = settings.company.name || 'Universal Inspection Co. Ltd.'
    sheet.getCell(`A${r}`).font = { name: fontName, size: 9.5, color: { argb: 'FF475569' } }
    sheet.getRow(r).height = 18
    return r + 2
  }

  const setAttnRichText = (
    sheet: ExcelJS.Worksheet,
    range: string,
    cellRef: string,
    fontName: string,
    labelArgb: string,
  ) => {
    sheet.mergeCells(range)
    const cell = sheet.getCell(cellRef)
    const runs: ExcelJS.RichText[] = [
      {
        text: 'Attn To: ',
        font: { name: fontName, size: 10.5, bold: true, color: { argb: labelArgb } },
      },
    ]
    if (attnTo) {
      runs.push({
        text: attnTo,
        font: { name: fontName, size: 10.5, bold: true, color: { argb: 'FF0F172A' } },
      })
    }
    cell.value = { richText: runs }
    cell.alignment = { horizontal: 'left', vertical: 'middle' }
  }

  if (!isValve && effectiveStyle === 'standard-navy') {
    // =========================================================================
    // BLUE FORMAT EXCEL (5 columns, Page Setup Header/Footer in margins, 1-page wide)
    // =========================================================================
    const sheet = workbook.addWorksheet(sheetTitleFromHeading(heading), {
      views: [{ showGridLines: true }],
      pageSetup: {
        paperSize: 9,
        orientation: 'portrait',
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        horizontalCentered: true,
      },
    })
    configurePrintSetup(sheet)

    const standardCols = [7, 46, 10, 17, 19]
    const totalColsWidth = standardCols.reduce((sum, w) => sum + w, 0) // 99 — crisp 1-page fit
    const leftMetaWidth = standardCols[0] + standardCols[1] + standardCols[2] // 63
    sheet.columns = standardCols.map((width) => ({ width }))

    let rowCursor = 1

    // Navy Title Strip (Row 1 — never overlaps Page Setup Header margin)
    sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
    const titleCell = sheet.getCell(`A${rowCursor}`)
    titleCell.value = heading
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: UIC_NAVY_ARGB } }
    titleCell.font = { name: 'Calibri', size: 12, bold: true, color: { argb: 'FFFFFFFF' } }
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' }
    sheet.getRow(rowCursor).height = 26
    rowCursor += 2

    // Metadata
    setAttnRichText(sheet, `A${rowCursor}:C${rowCursor}`, `A${rowCursor}`, 'Calibri', UIC_NAVY_ARGB)
    sheet.getCell(`A${rowCursor}`).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
    sheet.getCell(`D${rowCursor}`).value = 'Ref.:'
    sheet.getCell(`D${rowCursor}`).font = { name: 'Calibri', size: 10.5, bold: true }
    sheet.getCell(`D${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle' }
    sheet.getCell(`E${rowCursor}`).value = quote.ref || quote.quoteNumber
    sheet.getCell(`E${rowCursor}`).font = { name: 'Calibri', size: 10.5, bold: true }
    sheet.getCell(`E${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle', shrinkToFit: true }
    sheet.getRow(rowCursor).height = estimateExcelRowHeight(
      [{ text: `Attn To: ${attnTo}`, width: leftMetaWidth }],
      15.5,
      20,
      6,
    )
    rowCursor += 1

    sheet.mergeCells(`A${rowCursor}:C${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = companyName
    sheet.getCell(`A${rowCursor}`).font = { name: 'Calibri', size: 11, bold: true }
    sheet.getCell(`A${rowCursor}`).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
    sheet.getCell(`D${rowCursor}`).value = 'Date :'
    sheet.getCell(`D${rowCursor}`).font = { name: 'Calibri', size: 10.5, bold: true }
    sheet.getCell(`D${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle' }
    sheet.getCell(`E${rowCursor}`).value = formatShortQuoteDate(quote.date)
    sheet.getCell(`E${rowCursor}`).font = { name: 'Calibri', size: 10.5, bold: true }
    sheet.getCell(`E${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle', shrinkToFit: true }
    sheet.getRow(rowCursor).height = estimateExcelRowHeight(
      [{ text: companyName, width: leftMetaWidth }],
      16,
      20,
      6,
    )
    rowCursor += 1

    const locLabel = `Location: ${quote.location || '-'}`
    sheet.mergeCells(`A${rowCursor}:C${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = locLabel
    sheet.getCell(`A${rowCursor}`).font = { name: 'Calibri', size: 10.5, bold: true }
    sheet.getCell(`A${rowCursor}`).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
    if (quote.clientCode) {
      sheet.mergeCells(`D${rowCursor}:E${rowCursor}`)
      sheet.getCell(`D${rowCursor}`).value = `Code: ${quote.clientCode}`
      sheet.getCell(`D${rowCursor}`).font = { name: 'Calibri', size: 10.5, bold: true }
      sheet.getCell(`D${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle', shrinkToFit: true }
    }
    sheet.getRow(rowCursor).height = estimateExcelRowHeight(
      [{ text: locLabel, width: leftMetaWidth }],
      15.5,
      20,
      6,
    )
    rowCursor += 1

    if (quote.project) {
      const projLabel = `Project: ${quote.project}`
      sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
      sheet.getCell(`A${rowCursor}`).value = projLabel
      sheet.getCell(`A${rowCursor}`).font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: UIC_NAVY_ARGB } }
      sheet.getCell(`A${rowCursor}`).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
      sheet.getRow(rowCursor).height = estimateExcelRowHeight(
        [{ text: projLabel, width: totalColsWidth }],
        15.5,
        20,
        6,
      )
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
      16,
      48,
      12,
    )
    rowCursor += 1

    if (quote.delivery) {
      const delText = `Delivery Terms: ${quote.delivery}`
      sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
      sheet.getCell(`A${rowCursor}`).value = delText
      sheet.getCell(`A${rowCursor}`).font = { name: 'Calibri', size: 9.5, bold: true }
      sheet.getCell(`A${rowCursor}`).alignment = { wrapText: true, vertical: 'middle' }
      sheet.getRow(rowCursor).height = estimateExcelRowHeight([{ text: delText, width: totalColsWidth }], 15.5, 20, 8)
      rowCursor += 1
    }
    if (quote.service) {
      const svcText = `Service Beginning Terms: ${quote.service}`
      sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
      sheet.getCell(`A${rowCursor}`).value = svcText
      sheet.getCell(`A${rowCursor}`).font = { name: 'Calibri', size: 9.5, bold: true }
      sheet.getCell(`A${rowCursor}`).alignment = { wrapText: true, vertical: 'middle' }
      sheet.getRow(rowCursor).height = estimateExcelRowHeight([{ text: svcText, width: totalColsWidth }], 15.5, 20, 8)
      rowCursor += 1
    }

    sheet.getRow(rowCursor).height = 8
    rowCursor += 1

    // Table Header (ordered: S No, Description, Qty, Unit Rate, Amount — no currency symbol in rate values)
    const headerRow = sheet.getRow(rowCursor)
    headerRow.values = ['S No', 'Description', 'Qty', 'Unit Rate (SAR)', 'Amount (SAR)']
    headerRow.height = 30
    headerRow.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: UIC_NAVY_ARGB } }
      cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } }
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
      cell.border = THIN_SLATE_BORDER
    })
    rowCursor += 1

    const firstItemRow = rowCursor
    items.forEach((item, index) => {
      const qty = safeNumber(item.quantity)
      const rate = safeNumber(item.rate)
      const amount = safeNumber(item.amount, qty * rate)
      const descText = itemDescription(item, true)
      const r = sheet.getRow(rowCursor)
      r.getCell(1).value = item.sNo ?? index + 1
      r.getCell(2).value = descText
      r.getCell(3).value = qty
      r.getCell(4).value = rate
      r.getCell(5).value = { formula: `C${rowCursor}*D${rowCursor}`, result: amount }
      r.height = estimateExcelRowHeight([{ text: descText, width: standardCols[1] }], 15.5, 24, 10)
      r.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(2).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
      r.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(3).numFmt = excelQtyNumFmt(qty)
      r.getCell(4).alignment = { horizontal: 'right', vertical: 'middle' }
      r.getCell(4).numFmt = '#,##0.00'
      r.getCell(5).alignment = { horizontal: 'right', vertical: 'middle' }
      r.getCell(5).numFmt = '#,##0.00'
      for (let c = 1; c <= 5; c += 1) {
        const cell = r.getCell(c)
        cell.font = { name: 'Calibri', size: 10 }
        cell.border = THIN_SLATE_BORDER
      }
      rowCursor += 1
    })
    const lastItemRow = rowCursor - 1

    // Requested total quantities row
    const qtyRow = sheet.getRow(rowCursor)
    qtyRow.getCell(1).value = ''
    qtyRow.getCell(2).value = 'REQUESTED TOTAL QUANTITIES'
    qtyRow.getCell(3).value =
      items.length > 0 ? { formula: `SUM(C${firstItemRow}:C${lastItemRow})`, result: totalQty } : 0
    qtyRow.getCell(4).value = ''
    qtyRow.getCell(5).value = ''
    qtyRow.height = 22
    qtyRow.getCell(2).alignment = { horizontal: 'right', vertical: 'middle' }
    qtyRow.getCell(2).font = { name: 'Calibri', size: 10, bold: true, color: { argb: UIC_NAVY_ARGB } }
    qtyRow.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' }
    qtyRow.getCell(3).font = { name: 'Calibri', size: 10, bold: true }
    qtyRow.getCell(3).numFmt = Number.isInteger(totalQty) ? '#,##0' : '#,##0.##'
    for (let c = 1; c <= 5; c += 1) {
      qtyRow.getCell(c).border = THIN_SLATE_BORDER
    }
    rowCursor += 1

    const addSummaryLine = (
      label: string,
      cellValue: ExcelJS.CellValue,
      navyFill = false,
    ): number => {
      const rNum = rowCursor
      sheet.mergeCells(`A${rNum}:D${rNum}`)
      const r = sheet.getRow(rNum)
      r.getCell(1).value = label
      r.getCell(1).alignment = { horizontal: 'right', vertical: 'middle' }
      r.getCell(5).value = cellValue
      r.getCell(5).alignment = { horizontal: 'right', vertical: 'middle' }
      r.getCell(5).numFmt = '#,##0.00'
      r.height = 23
      for (let c = 1; c <= 5; c += 1) {
        const cell = r.getCell(c)
        cell.border = THIN_SLATE_BORDER
        if (navyFill) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: UIC_NAVY_ARGB } }
          cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } }
        } else {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4F7FC' } }
          cell.font = { name: 'Calibri', size: 10, bold: true }
        }
      }
      rowCursor += 1
      return rNum
    }

    const subRow = addSummaryLine(
      'Total Amount',
      items.length > 0 ? { formula: `SUM(E${firstItemRow}:E${lastItemRow})`, result: subtotalVal } : subtotalVal,
      false,
    )
    const vatRow = addSummaryLine(
      `Vat Amount ${vatRate}%`,
      { formula: `E${subRow}*${vatRate / 100}`, result: taxVal },
      false,
    )
    addSummaryLine('Net Total Amount', { formula: `E${subRow}+E${vatRow}`, result: totalVal }, true)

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
          15,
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

    for (const line of (quote.closingNote || CLOSING_NOTE).split(/\r?\n/).filter(Boolean)) {
      sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
      const c = sheet.getCell(`A${rowCursor}`)
      c.value = line
      c.font = { name: 'Calibri', size: 9.5 }
      c.alignment = { wrapText: true, vertical: 'middle' }
      sheet.getRow(rowCursor).height = estimateExcelRowHeight([{ text: line, width: totalColsWidth }], 15, 20, 8)
      rowCursor += 1
    }
    rowCursor += 1
    sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = 'Thanks & Best Regards,'
    sheet.getCell(`A${rowCursor}`).font = { name: 'Calibri', size: 10.5, bold: true }
    sheet.getRow(rowCursor).height = 20
    rowCursor += 1

    const finalEndRow = appendExcelSignature(sheet, rowCursor, 'E', 'Calibri')
    sheet.pageSetup.printArea = `A1:E${Math.max(1, finalEndRow - 1)}`
  } else if (isValve) {
    // =========================================================================
    // VALVE HYDRO TEST EXCEL (`Format _Valve Test` — 8 columns, Page Setup Header/Footer, 1-page wide)
    // =========================================================================
    const sheet = workbook.addWorksheet('Format _Valve Test', {
      views: [{ showGridLines: true }],
      pageSetup: {
        paperSize: 9,
        orientation: 'portrait',
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        horizontalCentered: true,
      },
    })
    configurePrintSetup(sheet)

    const valveCols = [6.5, 29, 10, 11, 8, 16, 16, 22]
    const totalColsWidth = valveCols.reduce((sum, w) => sum + w, 0) // 118.5
    const leftMetaWidth = valveCols[0] + valveCols[1] + valveCols[2] + valveCols[3] + valveCols[4] // 64.5
    sheet.columns = valveCols.map((width) => ({ width }))

    let rowCursor = 1

    // Silver-gray bordered title strip (Row 1 — clean Page Setup header margin above)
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
    setAttnRichText(sheet, `A${rowCursor}:E${rowCursor}`, `A${rowCursor}`, 'Times New Roman', 'FFDC2626')
    sheet.getCell(`A${rowCursor}`).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
    sheet.getCell(`F${rowCursor}`).value = 'Ref.:'
    sheet.getCell(`F${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`F${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle' }
    sheet.mergeCells(`G${rowCursor}:H${rowCursor}`)
    sheet.getCell(`G${rowCursor}`).value = quote.ref || quote.quoteNumber
    sheet.getCell(`G${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`G${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle', shrinkToFit: true }
    sheet.getRow(rowCursor).height = estimateExcelRowHeight(
      [{ text: `Attn To: ${attnTo}`, width: leftMetaWidth }],
      15.5,
      20,
      6,
    )
    rowCursor += 1

    sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = companyName
    sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`A${rowCursor}`).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
    sheet.getCell(`F${rowCursor}`).value = 'Date :'
    sheet.getCell(`F${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`F${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle' }
    sheet.mergeCells(`G${rowCursor}:H${rowCursor}`)
    sheet.getCell(`G${rowCursor}`).value = formatLongQuoteDate(quote.date)
    sheet.getCell(`G${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`G${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle', shrinkToFit: true }
    sheet.getRow(rowCursor).height = estimateExcelRowHeight(
      [{ text: companyName, width: leftMetaWidth }],
      16,
      20,
      6,
    )
    rowCursor += 1

    const valveLoc = `Location: ${quote.location || 'Jubail, KSA'}`
    sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = valveLoc
    sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`A${rowCursor}`).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
    if (quote.clientCode) {
      sheet.mergeCells(`G${rowCursor}:H${rowCursor}`)
      sheet.getCell(`G${rowCursor}`).value = `Code: ${quote.clientCode}`
      sheet.getCell(`G${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
      sheet.getCell(`G${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle', shrinkToFit: true }
    }
    sheet.getRow(rowCursor).height = estimateExcelRowHeight(
      [{ text: valveLoc, width: leftMetaWidth }],
      15.5,
      20,
      6,
    )
    rowCursor += 2

    const valveProj = `Project : ${quote.project || '-'}`
    sheet.mergeCells(`A${rowCursor}:H${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = valveProj
    sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true, color: { argb: 'FFDC2626' } }
    sheet.getCell(`A${rowCursor}`).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
    sheet.getRow(rowCursor).height = estimateExcelRowHeight(
      [{ text: valveProj, width: totalColsWidth }],
      15.5,
      20,
      6,
    )
    rowCursor += 2

    const greetingLine1 = 'Dear Sir,  Thank you very much for your inquiry regarding our services.'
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
      16,
      48,
      12,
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
    hdrRow.height = 54
    hdrRow.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFCBD5E1' } }
      cell.font = { name: 'Times New Roman', size: 10, bold: true, color: { argb: 'FF0F172A' } }
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
      cell.border = THIN_BLACK_BORDER
    })
    rowCursor += 1

    const firstItemRow = rowCursor
    items.forEach((item, idx) => {
      const qty = safeNumber(item.quantity)
      const rate = safeNumber(item.rate)
      const amount = safeNumber(item.amount, qty * rate)
      const descText = itemDescription(item, true)
      const remarksText = item.remarks || ''
      const r = sheet.getRow(rowCursor)
      r.getCell(1).value = item.sNo ?? idx + 1
      r.getCell(2).value = descText
      r.getCell(3).value = item.sizeInch || '-'
      r.getCell(4).value = item.classRating || '-'
      r.getCell(5).value = qty
      r.getCell(6).value = rate
      r.getCell(7).value = { formula: `E${rowCursor}*F${rowCursor}`, result: amount }
      r.getCell(8).value = remarksText
      r.height = estimateExcelRowHeight(
        [
          { text: descText, width: valveCols[1] },
          { text: remarksText, width: valveCols[7] },
        ],
        15.5,
        24,
        10,
      )
      r.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(2).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
      r.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(4).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(5).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(5).numFmt = excelQtyNumFmt(qty)
      r.getCell(6).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(6).numFmt = '#,##0.00'
      r.getCell(7).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(7).numFmt = '#,##0.00'
      r.getCell(8).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
      for (let c = 1; c <= 8; c += 1) {
        const cell = r.getCell(c)
        cell.font = { name: 'Times New Roman', size: 10 }
        cell.border = THIN_BLACK_BORDER
      }
      rowCursor += 1
    })
    const lastItemRow = rowCursor - 1

    // VAT note bottom row inside table
    sheet.mergeCells(`B${rowCursor}:G${rowCursor}`)
    const vatRow = sheet.getRow(rowCursor)
    vatRow.getCell(2).value = quote.vatNote || `Vat ${vatRate}% will be added to all invoices`
    vatRow.getCell(2).font = { name: 'Times New Roman', size: 10.5, bold: true, color: { argb: 'FFDC2626' } }
    vatRow.getCell(2).alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    for (let c = 1; c <= 8; c += 1) {
      vatRow.getCell(c).border = THIN_BLACK_BORDER
    }
    vatRow.height = 24
    rowCursor += 1

    if (quote.showTot) {
      const addTot = (label: string, val: ExcelJS.CellValue, fillArgb: string, isRed = false): number => {
        const rNum = rowCursor
        sheet.mergeCells(`A${rNum}:F${rNum}`)
        const r = sheet.getRow(rNum)
        r.getCell(1).value = label
        r.getCell(1).alignment = { horizontal: 'right', vertical: 'middle' }
        r.getCell(7).value = val
        r.getCell(7).numFmt = '#,##0.00'
        r.getCell(7).alignment = { horizontal: 'center', vertical: 'middle' }
        r.getCell(8).value = ''
        r.height = 22
        for (let c = 1; c <= 8; c += 1) {
          const cell = r.getCell(c)
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillArgb } }
          cell.font = {
            name: 'Times New Roman',
            size: 10,
            bold: true,
            color: { argb: isRed ? 'FFDC2626' : 'FF0F172A' },
          }
          cell.border = THIN_BLACK_BORDER
        }
        rowCursor += 1
        return rNum
      }
      const subRow = addTot(
        'Total Amount (SAR)',
        items.length > 0 ? { formula: `SUM(G${firstItemRow}:G${lastItemRow})`, result: subtotalVal } : subtotalVal,
        'FFF1F5F9',
      )
      const vatCalcRow = addTot(
        `VAT ${vatRate}% (SAR)`,
        { formula: `G${subRow}*${vatRate / 100}`, result: taxVal },
        'FFF1F5F9',
      )
      addTot('Net Total (SAR)', { formula: `G${subRow}+G${vatCalcRow}`, result: totalVal }, 'FFE2E8F0', true)
    }

    rowCursor += 1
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
          15.5,
          20,
          8,
        )
        rowCursor += 1
      }
      rowCursor += 1
    }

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

    const closingText = quote.closingNote || CLOSING_NOTE
    sheet.mergeCells(`A${rowCursor}:H${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = closingText
    sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 10 }
    sheet.getCell(`A${rowCursor}`).alignment = { wrapText: true, vertical: 'middle' }
    sheet.getRow(rowCursor).height = estimateExcelRowHeight(
      [{ text: closingText, width: totalColsWidth }],
      15.5,
      24,
      10,
    )
    rowCursor += 2

    sheet.mergeCells(`A${rowCursor}:H${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = 'With Thanks & Best Regards,'
    sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 10.5, bold: true }
    sheet.getRow(rowCursor).height = 20
    rowCursor += 2

    const finalEndRow = appendExcelSignature(sheet, rowCursor, 'H', 'Times New Roman')
    sheet.pageSetup.printArea = `A1:H${Math.max(1, finalEndRow - 1)}`
  } else {
    // =========================================================================
    // WHITE FORMAT STANDARD / CALIBRATION EXCEL (5 columns, Page Setup Header/Footer, 1-page wide)
    // =========================================================================
    const sheet = workbook.addWorksheet(sheetTitleFromHeading(heading), {
      views: [{ showGridLines: true }],
      pageSetup: {
        paperSize: 9,
        orientation: 'portrait',
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        horizontalCentered: true,
      },
    })
    configurePrintSetup(sheet)

    const standardCols = [7, 46, 10, 17, 19]
    const totalColsWidth = standardCols.reduce((sum, w) => sum + w, 0) // 99
    const leftMetaWidth = standardCols[0] + standardCols[1] + standardCols[2] // 63
    sheet.columns = standardCols.map((width) => ({ width }))

    let rowCursor = 1

    // Silver-gray bordered title strip (Row 1 — clean Page Setup header margin above)
    sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
    const titleCell = sheet.getCell(`A${rowCursor}`)
    titleCell.value = heading
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1D5DB' } }
    titleCell.font = { name: 'Times New Roman', size: 12, bold: true, color: { argb: 'FF0F172A' } }
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' }
    for (let c = 1; c <= 5; c += 1) {
      sheet.getRow(rowCursor).getCell(c).border = THIN_BLACK_BORDER
    }
    sheet.getRow(rowCursor).height = 24
    rowCursor += 2

    // Metadata
    setAttnRichText(sheet, `A${rowCursor}:C${rowCursor}`, `A${rowCursor}`, 'Times New Roman', 'FFDC2626')
    sheet.getCell(`A${rowCursor}`).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
    sheet.getCell(`D${rowCursor}`).value = 'Ref.:'
    sheet.getCell(`D${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`D${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle' }
    sheet.getCell(`E${rowCursor}`).value = quote.ref || quote.quoteNumber
    sheet.getCell(`E${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`E${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle', shrinkToFit: true }
    sheet.getRow(rowCursor).height = estimateExcelRowHeight(
      [{ text: `Attn To: ${attnTo}`, width: leftMetaWidth }],
      15.5,
      20,
      6,
    )
    rowCursor += 1

    sheet.mergeCells(`A${rowCursor}:C${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = companyName
    sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`A${rowCursor}`).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
    sheet.getCell(`D${rowCursor}`).value = 'Date :'
    sheet.getCell(`D${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`D${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle' }
    sheet.getCell(`E${rowCursor}`).value = formatLongQuoteDate(quote.date)
    sheet.getCell(`E${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`E${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle', shrinkToFit: true }
    sheet.getRow(rowCursor).height = estimateExcelRowHeight(
      [{ text: companyName, width: leftMetaWidth }],
      16,
      20,
      6,
    )
    rowCursor += 1

    const whiteLoc = `Location: ${quote.location || 'Jubail, KSA'}`
    sheet.mergeCells(`A${rowCursor}:C${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = whiteLoc
    sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
    sheet.getCell(`A${rowCursor}`).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
    if (quote.clientCode) {
      sheet.mergeCells(`D${rowCursor}:E${rowCursor}`)
      sheet.getCell(`D${rowCursor}`).value = `Code: ${quote.clientCode}`
      sheet.getCell(`D${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true }
      sheet.getCell(`D${rowCursor}`).alignment = { horizontal: 'right', vertical: 'middle', shrinkToFit: true }
    }
    sheet.getRow(rowCursor).height = estimateExcelRowHeight(
      [{ text: whiteLoc, width: leftMetaWidth }],
      15.5,
      20,
      6,
    )
    rowCursor += 1

    if (quote.project) {
      const whiteProj = `Project : ${quote.project}`
      sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
      sheet.getCell(`A${rowCursor}`).value = whiteProj
      sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 11, bold: true, color: { argb: 'FFDC2626' } }
      sheet.getCell(`A${rowCursor}`).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
      sheet.getRow(rowCursor).height = estimateExcelRowHeight(
        [{ text: whiteProj, width: totalColsWidth }],
        15.5,
        20,
        6,
      )
      rowCursor += 1
    }

    sheet.getRow(rowCursor).height = 8
    rowCursor += 1

    const greetingLine1 = 'Dear Sir,  Thank you very much for your inquiry regarding our services.'
    const greetingLine2 =
      quote.introParagraph &&
      quote.introParagraph.trim() !== 'We are pleased to submit our quotation for the following services:'
        ? quote.introParagraph.trim()
        : 'We appreciate the opportunity to assist your esteemed organization and look forward to the possibility of serving your needs with the highest standards of quality and performance.'
    const greetingText = `${greetingLine1}\n${greetingLine2}`

    sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = greetingText
    sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 10, bold: true }
    sheet.getCell(`A${rowCursor}`).alignment = { wrapText: true, vertical: 'middle' }
    sheet.getRow(rowCursor).height = estimateExcelRowHeight(
      [{ text: greetingText, width: totalColsWidth }],
      16,
      48,
      12,
    )
    rowCursor += 1

    if (quote.delivery) {
      const delText = `Delivery Terms: ${quote.delivery}`
      sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
      sheet.getCell(`A${rowCursor}`).value = delText
      sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 9.5, bold: true }
      sheet.getCell(`A${rowCursor}`).alignment = { wrapText: true, vertical: 'middle' }
      sheet.getRow(rowCursor).height = estimateExcelRowHeight([{ text: delText, width: totalColsWidth }], 15.5, 20, 8)
      rowCursor += 1
    }
    if (quote.service) {
      const svcText = `Service Beginning Terms: ${quote.service}`
      sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
      sheet.getCell(`A${rowCursor}`).value = svcText
      sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 9.5, bold: true }
      sheet.getCell(`A${rowCursor}`).alignment = { wrapText: true, vertical: 'middle' }
      sheet.getRow(rowCursor).height = estimateExcelRowHeight([{ text: svcText, width: totalColsWidth }], 15.5, 20, 8)
      rowCursor += 1
    }

    sheet.getRow(rowCursor).height = 8
    rowCursor += 1

    const hdrRow = sheet.getRow(rowCursor)
    hdrRow.values = ['S No', 'Description', 'Qty', 'Unit Rate In SR', 'Amount In SR']
    hdrRow.height = 28
    hdrRow.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFCBD5E1' } }
      cell.font = { name: 'Times New Roman', size: 10.5, bold: true, color: { argb: 'FF0F172A' } }
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
      cell.border = THIN_BLACK_BORDER
    })
    rowCursor += 1

    const firstItemRow = rowCursor
    items.forEach((item, index) => {
      const qty = safeNumber(item.quantity)
      const rate = safeNumber(item.rate)
      const amount = safeNumber(item.amount, qty * rate)
      const descText = itemDescription(item, true)
      const r = sheet.getRow(rowCursor)
      r.getCell(1).value = item.sNo ?? index + 1
      r.getCell(2).value = descText
      r.getCell(3).value = qty
      r.getCell(4).value = rate
      r.getCell(5).value = { formula: `C${rowCursor}*D${rowCursor}`, result: amount }
      r.height = estimateExcelRowHeight([{ text: descText, width: standardCols[1] }], 15.5, 24, 10)
      r.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(2).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
      r.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(3).numFmt = excelQtyNumFmt(qty)
      r.getCell(4).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(4).numFmt = '#,##0.00'
      r.getCell(5).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(5).numFmt = '#,##0.00'
      for (let c = 1; c <= 5; c += 1) {
        const cell = r.getCell(c)
        cell.font = { name: 'Times New Roman', size: 10 }
        cell.border = THIN_BLACK_BORDER
      }
      rowCursor += 1
    })
    const lastItemRow = rowCursor - 1

    // Requested total quantities row
    const qtyRow = sheet.getRow(rowCursor)
    qtyRow.getCell(1).value = ''
    qtyRow.getCell(2).value = 'REQUESTED TOTAL QUANTITIES'
    qtyRow.getCell(3).value =
      items.length > 0 ? { formula: `SUM(C${firstItemRow}:C${lastItemRow})`, result: totalQty } : 0
    qtyRow.getCell(4).value = ''
    qtyRow.getCell(5).value = ''
    qtyRow.height = 22
    qtyRow.getCell(2).alignment = { horizontal: 'center', vertical: 'middle' }
    qtyRow.getCell(2).font = { name: 'Times New Roman', size: 10, bold: true, color: { argb: 'FFDC2626' } }
    qtyRow.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' }
    qtyRow.getCell(3).font = { name: 'Times New Roman', size: 10, bold: true }
    qtyRow.getCell(3).numFmt = Number.isInteger(totalQty) ? '#,##0' : '#,##0.##'
    for (let c = 1; c <= 5; c += 1) {
      qtyRow.getCell(c).border = THIN_BLACK_BORDER
    }
    rowCursor += 1

    const addWhiteSummaryLine = (
      label: string,
      cellValue: ExcelJS.CellValue,
      isRed = false,
    ): number => {
      const rNum = rowCursor
      sheet.mergeCells(`A${rNum}:D${rNum}`)
      const r = sheet.getRow(rNum)
      r.getCell(1).value = label
      r.getCell(1).alignment = { horizontal: 'right', vertical: 'middle' }
      r.getCell(5).value = cellValue
      r.getCell(5).alignment = { horizontal: 'center', vertical: 'middle' }
      r.getCell(5).numFmt = '#,##0.00'
      r.height = 22
      for (let c = 1; c <= 5; c += 1) {
        const cell = r.getCell(c)
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } }
        cell.font = {
          name: 'Times New Roman',
          size: 10.5,
          bold: true,
          color: { argb: isRed ? 'FFDC2626' : 'FF0F172A' },
        }
        cell.border = THIN_BLACK_BORDER
      }
      rowCursor += 1
      return rNum
    }

    const subRow = addWhiteSummaryLine(
      'Total Amount',
      items.length > 0 ? { formula: `SUM(E${firstItemRow}:E${lastItemRow})`, result: subtotalVal } : subtotalVal,
    )
    const vatRow = addWhiteSummaryLine(
      `Vat Amount ${vatRate}%`,
      { formula: `E${subRow}*${vatRate / 100}`, result: taxVal },
    )
    addWhiteSummaryLine('Net Total Amount', { formula: `E${subRow}+E${vatRow}`, result: totalVal }, true)

    rowCursor += 1
    const addWhiteTextSection = (title: string, lines: string[]) => {
      sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
      const h = sheet.getCell(`A${rowCursor}`)
      h.value = title
      h.font = { name: 'Times New Roman', size: 11, bold: true, underline: true }
      sheet.getRow(rowCursor).height = 22
      rowCursor += 1
      for (const line of lines) {
        sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
        const c = sheet.getCell(`A${rowCursor}`)
        c.value = line
        c.font = { name: 'Times New Roman', size: 10 }
        c.alignment = { wrapText: true, vertical: 'middle' }
        sheet.getRow(rowCursor).height = estimateExcelRowHeight(
          [{ text: line, width: totalColsWidth }],
          15.5,
          20,
          8,
        )
        rowCursor += 1
      }
      rowCursor += 1
    }

    addWhiteTextSection('Terms & Conditions:', numberedLines(quote.terms, DEFAULT_TERMS, 9).map((l, i) => `${i + 1}) ${l}`))
    addWhiteTextSection('Important Note:', numberedLines(quote.notes, DEFAULT_IMPORTANT_NOTES, 3).map((l, i) => `${i + 1}) ${l}`))
    addWhiteTextSection('Confidentiality:', [CONFIDENTIALITY_NOTE])

    for (const line of (quote.closingNote || CLOSING_NOTE).split(/\r?\n/).filter(Boolean)) {
      sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
      const c = sheet.getCell(`A${rowCursor}`)
      c.value = line
      c.font = { name: 'Times New Roman', size: 10 }
      c.alignment = { wrapText: true, vertical: 'middle' }
      sheet.getRow(rowCursor).height = estimateExcelRowHeight([{ text: line, width: totalColsWidth }], 15.5, 20, 8)
      rowCursor += 1
    }
    rowCursor += 1

    sheet.mergeCells(`A${rowCursor}:E${rowCursor}`)
    sheet.getCell(`A${rowCursor}`).value = 'With Thanks & Best Regards,'
    sheet.getCell(`A${rowCursor}`).font = { name: 'Times New Roman', size: 10.5, bold: true }
    sheet.getRow(rowCursor).height = 20
    rowCursor += 2

    const finalEndRow = appendExcelSignature(sheet, rowCursor, 'E', 'Times New Roman')
    sheet.pageSetup.printArea = `A1:E${Math.max(1, finalEndRow - 1)}`
  }

  // Optional Serial Numbers worksheet
  const serialItems = items.filter((item) => Boolean(item.serialNo))
  if (serialItems.length > 0) {
    const sSheet = workbook.addWorksheet('Serial Numbers', {
      pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true },
    })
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
      r.height = estimateExcelRowHeight([{ text: desc, width: 55 }], 15.5, 22, 8)
      r.eachCell((cell) => { cell.border = THIN_GRAY_BORDER })
    })
    sSheet.pageSetup.printArea = `A1:D${serialItems.length + 1}`
  }

  const safeFile = `${heading.replace(/[\\/?*\[\]:]/g, ' ').slice(0, 48).trim()}_${quote.quoteNumber}.xlsx`
  return { workbook, fileName: safeFile, pageHfSpec }
}

export async function buildQuotationWorkbook(
  quote: Quotation,
  settings: Settings,
): Promise<{ workbook: ExcelJS.Workbook; fileName: string }> {
  const { workbook, fileName } = await buildQuotationWorkbookInternal(quote, settings)
  return { workbook, fileName }
}

export async function buildQuotationWorkbookBuffer(
  quote: Quotation,
  settings: Settings,
): Promise<{ buffer: ArrayBuffer; fileName: string }> {
  const { workbook, fileName, pageHfSpec } = await buildQuotationWorkbookInternal(quote, settings)
  const buffer = await finalizeQuotationWorkbookBuffer(workbook, pageHfSpec)
  return { buffer, fileName }
}

/**
 * Exports a richly styled Excel workbook with native OOXML Page Setup Header & Footer images.
 */
export async function exportQuotationExcel(quote: Quotation, settings: Settings): Promise<void> {
  const { buffer, fileName } = await buildQuotationWorkbookBuffer(quote, settings)
  await downloadXlsxBuffer(buffer, fileName)
}

const REPORT_STATUS_STYLE: Record<string, { fill: string; font: string }> = {
  Lost: { fill: 'FFFADBD8', font: 'FF9C0006' },
  Completed: { fill: 'FFE5E7EB', font: 'FF1F2937' },
  'Under Process': { fill: 'FFDBEAFE', font: 'FF1E40AF' },
  'Job Received': { fill: 'FFDCFCE7', font: 'FF166534' },
  'Waiting For PO': { fill: 'FFFEF3C7', font: 'FF92400E' },
  Draft: { fill: 'FFF3F4F6', font: 'FF4B5563' },
}

export interface FormattedReportOptions {
  title?: string
  sourceLabel?: string
  currency?: string
}

/**
 * Builds the All-Time / Formatted UIC Quotation Report workbook matching the updated report format:
 * - Navy #1F4E78 header row with AutoFilter (`A1:N1`) & frozen header
 * - Calibrated landscape column widths + wrapText + dynamic row heights (zero clipping / zero horizontal split)
 * - Live totals row directly below data rows
 * - Multi-block Summary Section (`Summary Metrics` in B:D, `Summary by status` in F:H, `Summary by Service Type` & `Top Companies` in J:M) using live COUNTIF/SUMIF/SUM/AVERAGE formulas
 * - Explicit `printArea`, `fitToWidth = 1`, `horizontalCentered = true`, `scale` stripped
 */
export function buildAllTimeReportWorkbook(
  quotations: Quotation[],
  options?: FormattedReportOptions,
): { workbook: ExcelJS.Workbook; fileName: string } {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Universal Inspection Co. Ltd.'
  workbook.created = new Date()

  const currency = options?.currency || 'SAR'
  const sheet = workbook.addWorksheet('Quotation Report', {
    views: [{ state: 'frozen', ySplit: 1, showGridLines: true }],
    pageSetup: {
      paperSize: 9,
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      horizontalCentered: true,
      margins: { left: 0.25, right: 0.25, top: 0.55, bottom: 0.55, header: 0.2, footer: 0.2 },
    },
  })

  sheet.headerFooter = {
    oddHeader: `&L${options?.title || 'Universal Inspection Co. Ltd. — Quotation Summary Report'}&RGenerated: ${new Date().toISOString().slice(0, 10)}`,
    oddFooter: `&L${options?.sourceLabel || 'All Quotations'}&CPage &P of &N&RCurrency: ${currency}`,
  }

  const reportCols = [
    { key: 'sNo', width: 7 },       // A: S.No
    { key: 'date', width: 13 },     // B: Date
    { key: 'week', width: 10 },     // C: Week
    { key: 'quote', width: 21 },    // D: Quotation
    { key: 'via', width: 21 },      // E: Via
    { key: 'company', width: 30 },  // F: Company Name
    { key: 'code', width: 15 },     // G: Client Code
    { key: 'svc', width: 24 },      // H: Service Type
    { key: 'dept', width: 20 },     // I: Department
    { key: 'spDept', width: 20 },   // J: Specific Dept
    { key: 'location', width: 24 }, // K: Location
    { key: 'status', width: 17 },   // L: Status
    { key: 'amount', width: 20 },   // M: Net Amount (SAR)
    { key: 'remarks', width: 36 },  // N: Remarks
  ]
  sheet.columns = reportCols

  const headerRow = sheet.getRow(1)
  headerRow.values = [
    'S.No', 'Date', 'Week', 'Quotation', 'Via', 'Company Name', 'Client Code',
    'Service Type', 'Department', 'Specific Dept', 'Location', 'Status',
    `Net Amount (${currency})`, 'Remarks',
  ]
  headerRow.height = 30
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
      cell.border = THIN_SLATE_BORDER
      cell.alignment = {
        vertical: 'middle',
        horizontal:
          colNumber <= 5 || colNumber === 7 || colNumber === 12
            ? 'center'
            : colNumber === 13
              ? 'right'
              : 'left',
        wrapText: colNumber >= 4 && colNumber !== 13,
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
  const hasData = sortedQuotes.length > 0
  const lastDataRow = hasData ? sortedQuotes.length + 1 : 2
  sheet.autoFilter = `A1:N${lastDataRow}`

  // Total Row immediately below data
  const totalAmountSum = sortedQuotes.reduce((acc, q) => acc + totalOf(q), 0)
  const totalRowNum = (hasData ? sortedQuotes.length + 1 : 1) + 1
  sheet.mergeCells(`A${totalRowNum}:L${totalRowNum}`)
  const totalRow = sheet.getRow(totalRowNum)
  totalRow.getCell(1).value = `Total (${sortedQuotes.length} Quotations)`
  totalRow.getCell(1).alignment = { horizontal: 'right', vertical: 'middle' }
  totalRow.getCell(13).value = hasData
    ? { formula: `SUM(M${firstDataRow}:M${lastDataRow})`, result: totalAmountSum }
    : 0
  totalRow.getCell(13).numFmt = '#,##0.00'
  totalRow.getCell(13).alignment = { horizontal: 'right', vertical: 'middle' }
  totalRow.getCell(14).value = ''
  totalRow.height = 24
  for (let c = 1; c <= 14; c += 1) {
    const cell = totalRow.getCell(c)
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } }
    cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: REPORT_NAVY_ARGB } }
    cell.border = THIN_SLATE_BORDER
  }

  // Multi-block Summary Section starting 2 rows below Total Row
  const summaryStartRow = totalRowNum + 2
  const styleSummaryHeader = (cell: ExcelJS.Cell, text: string, align: 'left' | 'center' | 'right' = 'left') => {
    cell.value = text
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: REPORT_NAVY_ARGB } }
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } }
    cell.alignment = { horizontal: align, vertical: 'middle', wrapText: true }
    cell.border = THIN_SLATE_BORDER
  }

  // 1) Left Block (B:D): Key Metrics Summary
  sheet.mergeCells(`B${summaryStartRow}:D${summaryStartRow}`)
  styleSummaryHeader(sheet.getCell(`B${summaryStartRow}`), 'Summary Metrics', 'center')
  const companyMap = new Map<string, { name: string; count: number; total: number }>()
  const categoryMap = new Map<string, { name: string; count: number; total: number }>()
  let wonCount = 0
  let wonValue = 0
  for (const q of sortedQuotes) {
    const st = q.statusTracking || q.status || 'Draft'
    const val = totalOf(q)
    if (st === 'Job Received' || st === 'Completed' || q.status === 'approved') {
      wonCount += 1
      wonValue += val
    }
    const compKey = companyNameOf(q)
    const compEntry = companyMap.get(compKey) || { name: compKey, count: 0, total: 0 }
    compEntry.count += 1
    compEntry.total += val
    companyMap.set(compKey, compEntry)

    const catKey = (q.svc || (q.type === 'valve' ? 'Valve Testing' : 'Inspection')).trim() || 'Other'
    const catEntry = categoryMap.get(catKey) || { name: catKey, count: 0, total: 0 }
    catEntry.count += 1
    catEntry.total += val
    categoryMap.set(catKey, catEntry)
  }
  const uniqueCompanyCount = [...companyMap.keys()].filter((name) => name && name !== '-').length
  const winRate = sortedQuotes.length > 0 ? wonCount / sortedQuotes.length : 0
  const avgVal = sortedQuotes.length > 0 ? totalAmountSum / sortedQuotes.length : 0

  const kpiRows: Array<{ label: string; value: ExcelJS.CellValue; numFmt?: string }> = [
    {
      label: 'Total Quotations',
      value: hasData ? { formula: `COUNTA(D${firstDataRow}:D${lastDataRow})`, result: sortedQuotes.length } : 0,
      numFmt: '#,##0',
    },
    { label: 'Unique Companies', value: uniqueCompanyCount, numFmt: '#,##0' },
    {
      label: `Total Quoted (${currency})`,
      value: hasData ? { formula: `SUM(M${firstDataRow}:M${lastDataRow})`, result: totalAmountSum } : 0,
      numFmt: '#,##0.00',
    },
    {
      label: `Approved / Won (${currency})`,
      value: hasData
        ? {
            formula: `SUMIF(L${firstDataRow}:L${lastDataRow},"Job Received",M${firstDataRow}:M${lastDataRow})+SUMIF(L${firstDataRow}:L${lastDataRow},"Completed",M${firstDataRow}:M${lastDataRow})`,
            result: wonValue,
          }
        : 0,
      numFmt: '#,##0.00',
    },
    {
      label: 'Approval / Win Rate',
      value: hasData
        ? {
            formula: `(COUNTIF(L${firstDataRow}:L${lastDataRow},"Job Received")+COUNTIF(L${firstDataRow}:L${lastDataRow},"Completed"))/MAX(1,COUNTA(D${firstDataRow}:D${lastDataRow}))`,
            result: winRate,
          }
        : 0,
      numFmt: '0.0%',
    },
    {
      label: `Average Value (${currency})`,
      value: hasData ? { formula: `AVERAGE(M${firstDataRow}:M${lastDataRow})`, result: avgVal } : 0,
      numFmt: '#,##0.00',
    },
  ]
  kpiRows.forEach((kpi, idx) => {
    const r = summaryStartRow + 1 + idx
    sheet.mergeCells(`B${r}:C${r}`)
    const lCell = sheet.getCell(`B${r}`)
    lCell.value = kpi.label
    lCell.font = { name: 'Calibri', size: 10, color: { argb: 'FF1E293B' } }
    lCell.alignment = { horizontal: 'left', vertical: 'middle' }
    lCell.border = THIN_SLATE_BORDER
    sheet.getCell(`C${r}`).border = THIN_SLATE_BORDER

    const vCell = sheet.getCell(`D${r}`)
    vCell.value = kpi.value
    vCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: REPORT_NAVY_ARGB } }
    vCell.alignment = { horizontal: 'right', vertical: 'middle' }
    if (kpi.numFmt) vCell.numFmt = kpi.numFmt
    vCell.border = THIN_SLATE_BORDER
  })
  const kpiEndRow = summaryStartRow + kpiRows.length

  // 2) Middle Block (F:H): Summary by status (live COUNTIF & SUMIF formulas)
  styleSummaryHeader(sheet.getCell(`F${summaryStartRow}`), 'Summary by status', 'left')
  styleSummaryHeader(sheet.getCell(`G${summaryStartRow}`), 'Count', 'center')
  styleSummaryHeader(sheet.getCell(`H${summaryStartRow}`), `Net Amount (${currency})`, 'right')

  const baseStatuses = ['Waiting For PO', 'Job Received', 'Under Process', 'Completed', 'Lost']
  const extraStatuses = Array.from(
    new Set(
      sortedQuotes
        .map((q) => q.statusTracking || q.status || 'Draft')
        .filter((st) => !baseStatuses.includes(st)),
    ),
  )
  const allStatuses = [...baseStatuses, ...extraStatuses]

  allStatuses.forEach((status, idx) => {
    const r = summaryStartRow + 1 + idx
    const count = sortedQuotes.filter((q) => (q.statusTracking || q.status) === status).length
    const sum = sortedQuotes
      .filter((q) => (q.statusTracking || q.status) === status)
      .reduce((acc, q) => acc + totalOf(q), 0)

    const labelCell = sheet.getCell(`F${r}`)
    labelCell.value = status
    labelCell.font = { name: 'Calibri', size: 10 }
    labelCell.alignment = { horizontal: 'left', vertical: 'middle' }
    labelCell.border = THIN_SLATE_BORDER

    const countCell = sheet.getCell(`G${r}`)
    countCell.value = hasData
      ? { formula: `COUNTIF(L${firstDataRow}:L${lastDataRow},"${status}")`, result: count }
      : 0
    countCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: REPORT_NAVY_ARGB } }
    countCell.alignment = { horizontal: 'center', vertical: 'middle' }
    countCell.border = THIN_SLATE_BORDER

    const sumCell = sheet.getCell(`H${r}`)
    sumCell.value = hasData
      ? { formula: `SUMIF(L${firstDataRow}:L${lastDataRow},"${status}",M${firstDataRow}:M${lastDataRow})`, result: sum }
      : 0
    sumCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: REPORT_NAVY_ARGB } }
    sumCell.numFmt = '#,##0.00'
    sumCell.alignment = { horizontal: 'right', vertical: 'middle' }
    sumCell.border = THIN_SLATE_BORDER
  })
  const statusTotalRow = summaryStartRow + 1 + allStatuses.length
  sheet.getCell(`F${statusTotalRow}`).value = 'Total'
  sheet.getCell(`F${statusTotalRow}`).font = { name: 'Calibri', size: 10, bold: true }
  sheet.getCell(`F${statusTotalRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } }
  sheet.getCell(`F${statusTotalRow}`).border = THIN_SLATE_BORDER
  sheet.getCell(`G${statusTotalRow}`).value = {
    formula: `SUM(G${summaryStartRow + 1}:G${statusTotalRow - 1})`,
    result: sortedQuotes.length,
  }
  sheet.getCell(`G${statusTotalRow}`).font = { name: 'Calibri', size: 10, bold: true, color: { argb: REPORT_NAVY_ARGB } }
  sheet.getCell(`G${statusTotalRow}`).alignment = { horizontal: 'center', vertical: 'middle' }
  sheet.getCell(`G${statusTotalRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } }
  sheet.getCell(`G${statusTotalRow}`).border = THIN_SLATE_BORDER
  sheet.getCell(`H${statusTotalRow}`).value = {
    formula: `SUM(H${summaryStartRow + 1}:H${statusTotalRow - 1})`,
    result: totalAmountSum,
  }
  sheet.getCell(`H${statusTotalRow}`).numFmt = '#,##0.00'
  sheet.getCell(`H${statusTotalRow}`).font = { name: 'Calibri', size: 10, bold: true, color: { argb: REPORT_NAVY_ARGB } }
  sheet.getCell(`H${statusTotalRow}`).alignment = { horizontal: 'right', vertical: 'middle' }
  sheet.getCell(`H${statusTotalRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } }
  sheet.getCell(`H${statusTotalRow}`).border = THIN_SLATE_BORDER

  // 3) Right Block (J:M): Summary by Service Type / Category
  sheet.mergeCells(`J${summaryStartRow}:K${summaryStartRow}`)
  styleSummaryHeader(sheet.getCell(`J${summaryStartRow}`), 'Summary by Service Type', 'left')
  sheet.getCell(`K${summaryStartRow}`).border = THIN_SLATE_BORDER
  styleSummaryHeader(sheet.getCell(`L${summaryStartRow}`), 'Count', 'center')
  styleSummaryHeader(sheet.getCell(`M${summaryStartRow}`), `Net Amount (${currency})`, 'right')

  const topCategories = [...categoryMap.values()].sort((a, b) => b.total - a.total).slice(0, 8)
  topCategories.forEach((cat, idx) => {
    const r = summaryStartRow + 1 + idx
    sheet.mergeCells(`J${r}:K${r}`)
    const lCell = sheet.getCell(`J${r}`)
    lCell.value = cat.name
    lCell.font = { name: 'Calibri', size: 10 }
    lCell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
    lCell.border = THIN_SLATE_BORDER
    sheet.getCell(`K${r}`).border = THIN_SLATE_BORDER

    const cCell = sheet.getCell(`L${r}`)
    cCell.value = hasData
      ? { formula: `COUNTIF(H${firstDataRow}:H${lastDataRow},"${cat.name.replace(/"/g, '')}")`, result: cat.count }
      : 0
    cCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: REPORT_NAVY_ARGB } }
    cCell.alignment = { horizontal: 'center', vertical: 'middle' }
    cCell.border = THIN_SLATE_BORDER

    const sCell = sheet.getCell(`M${r}`)
    sCell.value = hasData
      ? {
          formula: `SUMIF(H${firstDataRow}:H${lastDataRow},"${cat.name.replace(/"/g, '')}",M${firstDataRow}:M${lastDataRow})`,
          result: cat.total,
        }
      : 0
    sCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: REPORT_NAVY_ARGB } }
    sCell.numFmt = '#,##0.00'
    sCell.alignment = { horizontal: 'right', vertical: 'middle' }
    sCell.border = THIN_SLATE_BORDER
  })
  const catEndRow = summaryStartRow + Math.max(1, topCategories.length)

  // 4) Top Companies Summary directly below
  const compStartRow = Math.max(kpiEndRow, statusTotalRow, catEndRow) + 2
  sheet.mergeCells(`B${compStartRow}:F${compStartRow}`)
  styleSummaryHeader(sheet.getCell(`B${compStartRow}`), 'Summary by Company (Top Clients)', 'left')
  for (let c = 2; c <= 6; c += 1) sheet.getRow(compStartRow).getCell(c).border = THIN_SLATE_BORDER
  styleSummaryHeader(sheet.getCell(`G${compStartRow}`), 'Quotes', 'center')
  styleSummaryHeader(sheet.getCell(`H${compStartRow}`), `Net Amount (${currency})`, 'right')

  const topCompanies = [...companyMap.values()].filter((c) => c.name !== '-').sort((a, b) => b.total - a.total).slice(0, 10)
  topCompanies.forEach((comp, idx) => {
    const r = compStartRow + 1 + idx
    sheet.mergeCells(`B${r}:F${r}`)
    const lCell = sheet.getCell(`B${r}`)
    lCell.value = comp.name
    lCell.font = { name: 'Calibri', size: 10 }
    lCell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
    for (let c = 2; c <= 6; c += 1) sheet.getRow(r).getCell(c).border = THIN_SLATE_BORDER

    const cntCell = sheet.getCell(`G${r}`)
    cntCell.value = hasData
      ? { formula: `COUNTIF(F${firstDataRow}:F${lastDataRow},"${comp.name.replace(/"/g, '')}")`, result: comp.count }
      : 0
    cntCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: REPORT_NAVY_ARGB } }
    cntCell.alignment = { horizontal: 'center', vertical: 'middle' }
    cntCell.border = THIN_SLATE_BORDER

    const amtCell = sheet.getCell(`H${r}`)
    amtCell.value = hasData
      ? {
          formula: `SUMIF(F${firstDataRow}:F${lastDataRow},"${comp.name.replace(/"/g, '')}",M${firstDataRow}:M${lastDataRow})`,
          result: comp.total,
        }
      : 0
    amtCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: REPORT_NAVY_ARGB } }
    amtCell.numFmt = '#,##0.00'
    amtCell.alignment = { horizontal: 'right', vertical: 'middle' }
    amtCell.border = THIN_SLATE_BORDER
    sheet.getRow(r).height = 21
  })

  for (let r = summaryStartRow; r <= compStartRow + Math.max(1, topCompanies.length); r += 1) {
    if (!sheet.getRow(r).height) sheet.getRow(r).height = 21
  }

  const finalSheetEndRow = Math.max(totalRowNum, compStartRow + topCompanies.length)
  sheet.pageSetup.printArea = `A1:N${finalSheetEndRow}`

  const stamp = new Date().toISOString().slice(0, 10)
  return { workbook, fileName: `UIC-Quotation-Report-${stamp}.xlsx` }
}

export async function buildFormattedReportWorkbookBuffer(
  quotations: Quotation[],
  settings?: Settings,
  options?: FormattedReportOptions,
): Promise<{ buffer: ArrayBuffer; fileName: string }> {
  const { workbook, fileName } = buildAllTimeReportWorkbook(quotations, {
    ...options,
    currency: options?.currency || settings?.defaults?.currency || 'SAR',
  })
  const buffer = await finalizeQuotationWorkbookBuffer(workbook, {
    orientation: 'landscape',
    usePageLayoutView: false,
    oddHeaderFallback: `&L${options?.title || settings?.company?.name || 'Universal Inspection Co. Ltd.'}&RGenerated: ${new Date().toISOString().slice(0, 10)}`,
    oddFooterFallback: `&L${options?.sourceLabel || 'Quotation Report'}&CPage &P of &N&RCurrency: ${options?.currency || settings?.defaults?.currency || 'SAR'}`,
  })
  return { buffer, fileName }
}

export async function exportAllTimeReport(
  quotations: Quotation[],
  settings: Settings,
  options?: FormattedReportOptions,
): Promise<void> {
  const { buffer, fileName } = await buildFormattedReportWorkbookBuffer(quotations, settings, options)
  await downloadXlsxBuffer(buffer, fileName)
}

/**
 * Builds the formatted landscape A4 PDF Quotation Report containing:
 * - Official UIC Header Strip & Metadata
 * - Executive Summary KPIs + Status Breakdown + Service Type & Top Companies Breakdown
 * - Full Quotations Detail Table fitted cleanly to page width with zero clipping
 */
export async function buildFormattedReportPdfDocument(
  quotations: Quotation[],
  settings: Settings,
  options?: FormattedReportOptions,
): Promise<{ doc: InstanceType<typeof import('jspdf').jsPDF>; fileName: string }> {
  const [{ jsPDF }, autoTableModule] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ])
  const autoTable = resolveAutoTable(autoTableModule)
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const pageWidth = doc.internal.pageSize.getWidth() // 297
  const pageHeight = doc.internal.pageSize.getHeight() // 210
  const marginX = 10
  const contentWidth = pageWidth - marginX * 2 // 277
  const currency = options?.currency || settings.defaults.currency || 'SAR'
  const sortedQuotes = [...quotations].sort(
    (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
  )

  const blueHeaderAsset = await loadImageAsset(BLUE_HEADER_PATH)
  const topReserve = 21
  const bottomReserve = 13

  // Aggregate metrics
  let totalQuoted = 0
  let wonValue = 0
  let wonCount = 0
  const companyTotals = new Map<string, { name: string; count: number; total: number }>()
  const categoryTotals = new Map<string, { name: string; count: number; total: number }>()
  const statusTotals = new Map<string, { status: string; count: number; total: number }>()

  for (const q of sortedQuotes) {
    const val = totalOf(q)
    const statusLabel = q.statusTracking || q.status || 'Draft'
    totalQuoted += val
    if (statusLabel === 'Job Received' || statusLabel === 'Completed' || q.status === 'approved') {
      wonCount += 1
      wonValue += val
    }

    const compName = companyNameOf(q)
    const cEntry = companyTotals.get(compName) || { name: compName, count: 0, total: 0 }
    cEntry.count += 1
    cEntry.total += val
    companyTotals.set(compName, cEntry)

    const catName = (q.svc || (q.type === 'valve' ? 'Valve Testing' : 'Inspection')).trim() || 'Other'
    const sEntry = categoryTotals.get(catName) || { name: catName, count: 0, total: 0 }
    sEntry.count += 1
    sEntry.total += val
    categoryTotals.set(catName, sEntry)

    const stEntry = statusTotals.get(statusLabel) || { status: statusLabel, count: 0, total: 0 }
    stEntry.count += 1
    stEntry.total += val
    statusTotals.set(statusLabel, stEntry)
  }

  const uniqueCompanies = [...companyTotals.keys()].filter((name) => name && name !== '-').length
  const winRatePct = sortedQuotes.length > 0 ? (wonCount / sortedQuotes.length) * 100 : 0
  const avgVal = sortedQuotes.length > 0 ? totalQuoted / sortedQuotes.length : 0

  let cursor = topReserve + 1

  // Title banner
  doc.setFillColor(...NAVY_RGB)
  doc.rect(marginX, cursor, contentWidth, 7.5, 'F')
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(10.5)
  doc.setTextColor(255, 255, 255)
  doc.text(options?.title || 'QUOTATION SUMMARY REPORT', pageWidth / 2, cursor + 5.1, { align: 'center' })
  cursor += 10.5

  // Scope + generated line
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.2)
  doc.setTextColor(71, 85, 105)
  doc.text(`Scope: ${options?.sourceLabel || 'All Quotations'}`, marginX, cursor)
  doc.text(`Generated: ${formatShortQuoteDate(new Date().toISOString())}`, pageWidth - marginX, cursor, { align: 'right' })
  cursor += 4

  // KPI Summary Cards (4 clean cards across 277mm)
  const kpiCards = [
    { label: 'Total Quotations', value: `${sortedQuotes.length} quotes`, sub: `${uniqueCompanies} unique companies` },
    { label: `Total Quoted (${currency})`, value: formatMoney2(totalQuoted), sub: `Avg: ${formatMoney2(avgVal)}` },
    { label: `Approved / Won (${currency})`, value: formatMoney2(wonValue), sub: `${wonCount} approved / completed` },
    { label: 'Win / Approval Rate', value: `${winRatePct.toFixed(1)}%`, sub: `${sortedQuotes.length - wonCount} pending / other` },
  ]
  const cardGap = 4
  const cardW = (contentWidth - cardGap * 3) / 4
  kpiCards.forEach((card, idx) => {
    const cx = marginX + idx * (cardW + cardGap)
    doc.setFillColor(244, 247, 252)
    doc.setDrawColor(148, 163, 184)
    doc.setLineWidth(0.25)
    doc.roundedRect(cx, cursor, cardW, 15, 1.5, 1.5, 'FD')

    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7.2)
    doc.setTextColor(71, 85, 105)
    doc.text(card.label.toUpperCase(), cx + 3, cursor + 4.3)

    doc.setFontSize(10.5)
    doc.setTextColor(...NAVY_RGB)
    doc.text(card.value, cx + 3, cursor + 9.6)

    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.2)
    doc.setTextColor(100, 116, 139)
    doc.text(card.sub, cx + 3, cursor + 13.4)
  })
  cursor += 18.5

  // Side-by-side Summary Breakdowns: Status (left 135mm) & Service Type (right 136mm)
  const leftTableY = cursor
  const statusRows = [...statusTotals.values()].sort((a, b) => b.total - a.total)
  autoTable(doc, {
    head: [['Summary by Status', 'Count', 'Share', `Net Amount (${currency})`]],
    body: statusRows.map((s) => [
      s.status,
      String(s.count),
      `${sortedQuotes.length > 0 ? ((s.count / sortedQuotes.length) * 100).toFixed(0) : 0}%`,
      formatMoney2(s.total),
    ]),
    startY: leftTableY,
    theme: 'grid',
    headStyles: { fillColor: [31, 78, 120], textColor: 255, fontSize: 7.8, fontStyle: 'bold' },
    bodyStyles: { fontSize: 7.6, textColor: [15, 23, 42] },
    columnStyles: {
      0: { cellWidth: 55, halign: 'left' },
      1: { cellWidth: 18, halign: 'center' },
      2: { cellWidth: 18, halign: 'center' },
      3: { cellWidth: 44, halign: 'right' },
    },
    margin: { left: marginX, right: pageWidth - marginX - 135, top: topReserve, bottom: bottomReserve },
    styles: { cellPadding: 1.6, overflow: 'linebreak' },
  })
  const afterLeftY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? leftTableY + 20)

  const catRows = [...categoryTotals.values()].sort((a, b) => b.total - a.total).slice(0, 6)
  autoTable(doc, {
    head: [['Summary by Service Type', 'Count', `Net Amount (${currency})`]],
    body: catRows.map((c) => [c.name, String(c.count), formatMoney2(c.total)]),
    startY: leftTableY,
    theme: 'grid',
    headStyles: { fillColor: [31, 78, 120], textColor: 255, fontSize: 7.8, fontStyle: 'bold' },
    bodyStyles: { fontSize: 7.6, textColor: [15, 23, 42] },
    columnStyles: {
      0: { cellWidth: 74, halign: 'left' },
      1: { cellWidth: 18, halign: 'center' },
      2: { cellWidth: 44, halign: 'right' },
    },
    margin: { left: marginX + 141, right: marginX, top: topReserve, bottom: bottomReserve },
    styles: { cellPadding: 1.35, overflow: 'linebreak' },
  })
  const afterRightY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? leftTableY + 20)
  cursor = Math.max(afterLeftY, afterRightY) + 3.5

  // Top Companies Summary Table (compact)
  const topCompanies = [...companyTotals.values()].filter((c) => c.name !== '-').sort((a, b) => b.total - a.total).slice(0, 5)
  if (topCompanies.length > 0) {
    autoTable(doc, {
      head: [['Top Companies Summary', 'Quotes', 'Share of Value', `Net Amount (${currency})`]],
      body: topCompanies.map((c) => [
        c.name,
        String(c.count),
        `${totalQuoted > 0 ? ((c.total / totalQuoted) * 100).toFixed(1) : '0.0'}%`,
        formatMoney2(c.total),
      ]),
      startY: cursor,
      theme: 'grid',
      headStyles: { fillColor: [31, 78, 120], textColor: 255, fontSize: 7.8, fontStyle: 'bold' },
      bodyStyles: { fontSize: 7.5, textColor: [15, 23, 42] },
      columnStyles: {
        0: { cellWidth: 165, halign: 'left' },
        1: { cellWidth: 26, halign: 'center' },
        2: { cellWidth: 34, halign: 'center' },
        3: { cellWidth: 52, halign: 'right' },
      },
      margin: { left: marginX, right: marginX, top: topReserve, bottom: bottomReserve },
      styles: { cellPadding: 1.35, overflow: 'linebreak' },
    })
    cursor = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? cursor + 20) + 4
  }

  // Detailed Quotations Table (all columns cleanly fitted inside 277mm!)
  const detailRows = sortedQuotes.map((q, idx) => [
    String(idx + 1),
    formatShortQuoteDate(q.date),
    q.quoteNumber,
    companyNameOf(q),
    attnToOf(q) || '-',
    q.svc || (q.type === 'valve' ? 'Valve Testing' : 'Inspection'),
    q.location || '-',
    q.statusTracking || q.status || 'Draft',
    formatMoney2(totalOf(q)),
    q.notes || '',
  ])
  detailRows.push([
    '', '', '', `Total (${sortedQuotes.length} Quotations)`, '', '', '', 'TOTAL', formatMoney2(totalQuoted), '',
  ])

  autoTable(doc, {
    head: [[
      'S.No', 'Date', 'Quotation', 'Company Name', 'Attn To',
      'Service Type', 'Location', 'Status', `Net Amount (${currency})`, 'Remarks',
    ]],
    body: detailRows,
    startY: cursor,
    theme: 'grid',
    headStyles: {
      fillColor: [31, 78, 120],
      textColor: [255, 255, 255],
      lineColor: [148, 163, 184],
      lineWidth: 0.2,
      fontSize: 7.6,
      fontStyle: 'bold',
      halign: 'center',
      valign: 'middle',
    },
    bodyStyles: {
      fontSize: 7.3,
      textColor: [15, 23, 42],
      lineColor: [203, 213, 225],
      lineWidth: 0.2,
      valign: 'middle',
    },
    columnStyles: {
      0: { cellWidth: 10, halign: 'center' },
      1: { cellWidth: 20, halign: 'center' },
      2: { cellWidth: 28, halign: 'center' },
      3: { cellWidth: 48, halign: 'left' },
      4: { cellWidth: 28, halign: 'left' },
      5: { cellWidth: 32, halign: 'left' },
      6: { cellWidth: 28, halign: 'left' },
      7: { cellWidth: 25, halign: 'center' },
      8: { cellWidth: 27, halign: 'right' },
      9: { cellWidth: 31, halign: 'left' },
    },
    didParseCell: (hookData) => {
      if (hookData.section === 'body' && hookData.row.index === detailRows.length - 1) {
        hookData.cell.styles.fillColor = [226, 232, 240]
        hookData.cell.styles.fontStyle = 'bold'
        hookData.cell.styles.textColor = [31, 78, 120]
      }
    },
    margin: { top: topReserve, bottom: bottomReserve, left: marginX, right: marginX },
    styles: { cellPadding: 1.5, overflow: 'linebreak' },
  })

  const totalPages = doc.getNumberOfPages()
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p)
    if (blueHeaderAsset) {
      const hdrH = Math.min(20, (pageWidth * blueHeaderAsset.height) / Math.max(1, blueHeaderAsset.width))
      doc.addImage(blueHeaderAsset.data, blueHeaderAsset.format, 0, 0, pageWidth, hdrH)
    } else {
      doc.setFillColor(...NAVY_RGB)
      doc.rect(0, 0, pageWidth, 18, 'F')
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(12)
      doc.setTextColor(255, 255, 255)
      doc.text((settings.company.name || 'UNIVERSAL INSPECTION CO. LTD.').toUpperCase(), pageWidth / 2, 11, { align: 'center' })
    }

    doc.setFillColor(...NAVY_RGB)
    doc.rect(0, pageHeight - 10, pageWidth, 10, 'F')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8)
    doc.setTextColor(255, 255, 255)
    doc.text(settings.company.name || 'Universal Inspection Co. Ltd.', marginX, pageHeight - 3.8)
    doc.text(`Page ${p} of ${totalPages}`, pageWidth / 2, pageHeight - 3.8, { align: 'center' })
    doc.text(settings.company.website || 'www.ui.com.sa', pageWidth - marginX, pageHeight - 3.8, { align: 'right' })
  }

  const stamp = new Date().toISOString().slice(0, 10)
  return { doc, fileName: `UIC-Quotation-Report-${stamp}.pdf` }
}

export async function exportFormattedReportPdf(
  quotations: Quotation[],
  settings: Settings,
  options?: FormattedReportOptions,
): Promise<void> {
  const { doc, fileName } = await buildFormattedReportPdfDocument(quotations, settings, options)
  doc.save(fileName)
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
