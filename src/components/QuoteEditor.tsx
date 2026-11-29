"use client"

import { motion, AnimatePresence } from "motion/react"
import { Fragment, useEffect, useMemo, useRef, useState } from "react"
import {
  Save,
  Trash2,
  Copy,
  Download,
  FileText,
  Plus,
  ChevronUp,
  ChevronDown,
  X,
  Eye,
  Mail,
  MapPin,
  Phone,
  Hash,
  Building2,
  User,
  Settings,
  FilePlus,
  RotateCcw,
  AlertCircle,
  CheckCircle,
  GripVertical,
  DollarSign,
  Upload,
  Loader2,
  PenLine,
  Landmark,
  Wand2,
  Keyboard,
  Sparkles,
  Check,
} from "lucide-react"
import type { LucideIcon } from "lucide-react"
import { useStore } from "@/services/store"
import { useGoogleAuth } from "@/hooks/useGoogleAuth"
import { requestAIAssist } from "@/services/aiClient"
import type { AIAssistAction } from "@/services/aiClient"
import { useQuoteAutoSave } from "@/hooks/useQuoteAutoSave"
import {
  formatShortcutLabel,
  PREVIEW_SHORTCUT_OPTIONS,
  SAVE_SHORTCUT_OPTIONS,
} from "@/utils/shortcuts"
import { SignaturePad } from "@/components/SignaturePad"
import { CollapsibleSection } from "@/components/CollapsibleSection"
import { ImportPreviewModal } from "@/components/ImportPreviewModal"
import type { ImportPreviewCommitPayload } from "@/components/ImportPreviewModal"
import { exportQuotationExcel, exportQuotationPdf } from "@/utils/quotationExport"
import { parseEquipmentFile } from "@/utils/quotationImport"
import type { ImportSource, ParsedEquipmentPayload } from "@/utils/quotationImport"
import { matchPriceBookItem, normalizeCompanyKey, resolveCompanySlug } from "@/utils/pricebook"
import {
  CLOSING_NOTE,
  CONFIDENTIALITY_NOTE,
  DEFAULT_CLIENT_PROVISIONS,
  DEFAULT_IMPORTANT_NOTES,
  DEFAULT_SCOPE_OF_WORK,
  DEFAULT_TERMS,
  HEADING_HYDRO,
  HEADING_INSPECTION,
  defaultPdfHeading,
  numberedLines,
  signatureDesignation,
  signatureEnabled,
  signatureName,
  signatureSource,
} from "@/utils/uicFormats"
import { formatCurrency, formatDate, formatNumber, generateId } from "@/utils/formatters"
import type {
  AnnexurePage,
  Client,
  PreviewShortcutOption,
  Quotation,
  QuotationItem,
  SaveShortcutOption,
  Settings as AppSettings,
} from "@/types"

const VAT_RATE = 15
const CURRENCY = "SAR"
const UNITS = ["PCS", "MTR", "KG", "SET", "LOT", "HR", "DAY", "SQM", "CBM"]

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100

const todayISO = () => new Date().toISOString().split("T")[0]

const createEmptyItem = (): QuotationItem => ({
  id: generateId(),
  description: "",
  quantity: 1,
  unit: "PCS",
  rate: 0,
  taxRate: VAT_RATE,
  amount: 0,
  taxAmount: 0,
  sizeInch: "",
  classRating: "",
  remarks: "",
})

const normalizeItem = (item: Partial<QuotationItem>): QuotationItem => {
  const quantity = Number(item.quantity) || 0
  const rate = Number(item.rate) || 0
  return {
    ...item,
    id: item.id || generateId(),
    description: item.description || "",
    quantity,
    unit: item.unit || "PCS",
    rate,
    taxRate: VAT_RATE,
    amount: round2(quantity * rate),
    taxAmount: round2((quantity * rate * VAT_RATE) / 100),
    sizeInch: item.sizeInch || "",
    classRating: item.classRating || "",
    remarks: item.remarks || "",
  }
}

const makeClient = (client?: Partial<Client>): Client => ({
  id: client?.id || "",
  name: client?.name || "",
  email: client?.email || "",
  phone: client?.phone || "",
  address: client?.address || "",
  vatNumber: client?.vatNumber || "",
  company: client?.company || "",
  contactPerson: client?.contactPerson || "",
})

const computeTotals = (items: QuotationItem[]) => {
  const subtotal = round2(
    items.reduce((sum, item) => sum + (Number(item.quantity) || 0) * (Number(item.rate) || 0), 0)
  )
  const tax = round2((subtotal * VAT_RATE) / 100)
  return { subtotal, tax, total: round2(subtotal + tax) }
}

type QuoteFormData = {
  type: "standard" | "valve"
  quoteNumber: string
  date: string
  client: Client
  items: QuotationItem[]
  notes: string
  terms: string
  serialNumber: string
  annexurePages: AnnexurePage[]
  title: string
  attnTo: string
  ref: string
  poNumber: string
  location: string
  project: string
  introParagraph: string
  vatNote: string
  scopeOfWork: string[]
  clientProvisions: string[]
  closingNote: string
  statusTracking: Quotation["statusTracking"]
  via: string
  clientCode: string
  svc: string
  dept: string
  spDept: string
  showRm: boolean
  signatureOption: Quotation["signatureOption"]
  pdfHeading: string
  signatureImage: string
  sub: string
  revised: boolean
  rateNote: string
  showTot: boolean
  delivery: string
  service: string
  intro: string
  vat: number
  closing: string
  sign: boolean
  isNew: boolean
}

const buildFormData = (
  quote: Quotation | null,
  settings: AppSettings,
  quoteNumber: string
): QuoteFormData => ({
  type: quote?.type || "standard",
  pdfHeading: quote?.pdfHeading || defaultPdfHeading(quote?.type || "standard"),
  signatureImage: quote?.signatureImage || "",
  quoteNumber: quote?.quoteNumber || quoteNumber,
  date: quote?.date || todayISO(),
  client: makeClient({
    ...quote?.client,
    name: quote?.client?.name || quote?.attnTo || "",
  }),
  items:
    Array.isArray(quote?.items) && quote.items.length
      ? quote.items.map(normalizeItem)
      : [createEmptyItem()],
  notes: quote?.notes || "",
  terms: quote?.terms || settings.defaults.paymentTerms,
  serialNumber: quote?.serialNumber || "",
  annexurePages: Array.isArray(quote?.annexurePages) ? quote.annexurePages : [],
  title: quote?.title || "Hydro Test Services",
  attnTo: quote?.attnTo || quote?.client?.name || "",
  ref: quote?.ref || "",
  poNumber: quote?.poNumber || "",
  location: quote?.location || "",
  project: quote?.project || "",
  introParagraph:
    quote?.introParagraph ||
    "We are pleased to submit our quotation for the following services:",
  vatNote: quote?.vatNote || "15% VAT will be charged extra as per KSA regulations.",
  scopeOfWork:
    Array.isArray(quote?.scopeOfWork) && quote.scopeOfWork.length
      ? quote.scopeOfWork
      : [...DEFAULT_SCOPE_OF_WORK],
  clientProvisions:
    Array.isArray(quote?.clientProvisions) && quote.clientProvisions.length
      ? quote.clientProvisions
      : [...DEFAULT_CLIENT_PROVISIONS],
  closingNote: quote?.closingNote || CLOSING_NOTE,
  statusTracking: quote?.statusTracking || "Draft",
  via: quote?.via || "Email",
  clientCode: quote?.clientCode || "",
  svc: quote?.svc || "Valve Test",
  dept: quote?.dept || "",
  spDept: quote?.spDept || "",
  showRm: quote?.showRm || false,
  signatureOption: quote?.signatureOption || "none",
  sub: quote?.sub || "",
  revised: quote?.revised || false,
  rateNote: quote?.rateNote || "",
  showTot: quote?.showTot || false,
  delivery: quote?.delivery || "",
  service: quote?.service || "",
  intro: quote?.intro || "",
  vat: VAT_RATE,
  closing: quote?.closing || "",
  sign: quote?.sign || false,
  isNew: quote?.isNew || false,
})

const clientFields: Array<{
  key: keyof Client
  label: string
  icon: LucideIcon
  required?: boolean
  type?: string
  multiline?: boolean
  placeholder?: string
}> = [
  { key: "company", label: "Company Name", icon: Building2, required: true, placeholder: "Required — e.g. Mia Arabia Co." },
  { key: "name", label: "Attn to:", icon: User, required: false, placeholder: "Optional contact person" },
  { key: "email", label: "Email", icon: Mail, type: "email" },
  { key: "phone", label: "Phone", icon: Phone, type: "tel" },
  { key: "address", label: "Address", icon: MapPin, multiline: true },
  { key: "vatNumber", label: "VAT Number", icon: Hash, multiline: true },
]

const hasMeaningfulDraftContent = (data: QuoteFormData): boolean => {
  if (
    Boolean(data.client.company?.trim()) ||
    Boolean(data.client.name?.trim()) ||
    Boolean(data.client.email?.trim()) ||
    Boolean(data.client.phone?.trim()) ||
    Boolean(data.client.address?.trim()) ||
    Boolean(data.client.vatNumber?.trim()) ||
    Boolean(data.attnTo?.trim()) ||
    Boolean(data.project?.trim()) ||
    Boolean(data.location?.trim()) ||
    Boolean(data.ref?.trim()) ||
    Boolean(data.poNumber?.trim()) ||
    Boolean(data.notes?.trim()) ||
    data.annexurePages.length > 0
  ) {
    return true
  }
  return data.items.some(
    (item) =>
      Boolean(item.description?.trim()) ||
      Boolean(item.remarks?.trim()) ||
      (Number(item.quantity) || 1) !== 1 ||
      (Number(item.rate) || 0) > 0 ||
      Boolean(item.sizeInch?.trim()) ||
      Boolean(item.classRating?.trim()) ||
      Boolean(item.serialNo?.trim()),
  )
}

const formSnapshot = (data: QuoteFormData): string => JSON.stringify(data)

export function QuoteEditor({ selectedQuoteId }: { selectedQuoteId?: string }) {
  const {
    quotations,
    settings,
    preferences,
    updatePreferences,
    priceBook,
    activeCompanyId,
    addQuotation,
    updateQuotation,
    deleteQuotation,
    addToast,
    nextQuoteNumber,
    setSelectedQuote,
    companies,
    addCompany,
    setActiveCompany,
  } = useStore()
  const { user, signInWithGoogle, getIdToken } = useGoogleAuth()

  const quote = selectedQuoteId
    ? quotations.find((q) => q.id === selectedQuoteId) || null
    : null
  const isEditing = Boolean(quote)

  const [formData, setFormData] = useState<QuoteFormData>(() =>
    buildFormData(quote, settings, nextQuoteNumber())
  )

  const [showShortcutMenu, setShowShortcutMenu] = useState(false)
  const shortcutMenuRef = useRef<HTMLDivElement>(null)
  const [aiBusyAction, setAiBusyAction] = useState<AIAssistAction | null>(null)

  const autoSaveDrafts = preferences.autoSaveDrafts !== false
  const autoPreviewOnSave = preferences.autoPreviewOnSave !== false
  const saveShortcut: SaveShortcutOption = preferences.saveShortcut || "ctrl+s"
  const previewShortcut: PreviewShortcutOption = preferences.previewShortcut || "ctrl+p"

  const [showImportDialog, setShowImportDialog] = useState(false)
  const [importType, setImportType] = useState<"quotation" | "lineItems">("quotation")
  const [importSources, setImportSources] = useState<ImportSource[]>([])
  const [importWarnings, setImportWarnings] = useState<string[]>([])
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [importStatus, setImportStatus] = useState<"idle" | "reading" | "error">("idle")
  const [previewPayload, setPreviewPayload] = useState<ParsedEquipmentPayload | null>(null)
  const [showPreviewModal, setShowPreviewModal] = useState(false)
  const [showDocPreview, setShowDocPreview] = useState(false)

  const buildPayloadFromFormData = (
    data: QuoteFormData,
    existingQuote?: Quotation,
  ): Omit<Quotation, "id"> => {
    const items = data.items.map(normalizeItem)
    const itemTotals = computeTotals(items)
    const now = new Date().toISOString()
    return {
      ...data,
      items,
      subtotal: itemTotals.subtotal,
      tax: itemTotals.tax,
      total: itemTotals.total,
      status: existingQuote?.status ?? "draft",
      createdAt: existingQuote?.createdAt || now,
      updatedAt: now,
    }
  }

  const handleSaveRef = useRef<(options?: { fromShortcut?: boolean }) => void>(() => {})

  const {
    draftStatus,
    lastDraftSavedAt,
    activeDraftIdRef,
    saveNow,
    markDeleted,
  } = useQuoteAutoSave<QuoteFormData>({
    formData,
    selectedQuoteId,
    autoSaveEnabled: autoSaveDrafts,
    saveShortcut,
    previewShortcut,
    isShortcutBlocked: showPreviewModal || showImportDialog,
    getSnapshot: formSnapshot,
    hasMeaningfulContent: hasMeaningfulDraftContent,
    buildPayload: buildPayloadFromFormData,
    onQuoteSelectionChanged: (nextQuote) => {
      const fresh = buildFormData(nextQuote, settings, nextQuoteNumber())
      setFormData(fresh)
      return fresh
    },
    onManualSaveShortcut: () => handleSaveRef.current({ fromShortcut: true }),
    onPreviewShortcut: () => setShowDocPreview((prev) => !prev),
  })

  useEffect(() => {
    const onOutsideClick = (e: MouseEvent) => {
      if (shortcutMenuRef.current && !shortcutMenuRef.current.contains(e.target as Node)) {
        setShowShortcutMenu(false)
      }
    }
    document.addEventListener("mousedown", onOutsideClick)
    return () => document.removeEventListener("mousedown", onOutsideClick)
  }, [])

  const totals = useMemo(() => computeTotals(formData.items), [formData.items])
  const isValve = formData.type === "valve"
  const [showSerials, setShowSerials] = useState(false)

  const matchedCompanyId = useMemo(() => {
    const key = normalizeCompanyKey(formData.client.company || "")
    if (key) {
      const exact = companies.find((c) => normalizeCompanyKey(c.name) === key)
      if (exact) return exact.id
      const partial = companies.find(
        (c) => normalizeCompanyKey(c.name).includes(key) || key.includes(normalizeCompanyKey(c.name)),
      )
      if (partial) return partial.id
    }
    return activeCompanyId
  }, [formData.client.company, companies, activeCompanyId])

  const addItem = () => {
    setFormData((prev) => ({ ...prev, items: [...prev.items, createEmptyItem()] }))
  }

  const removeItem = (id: string) => {
    setFormData((prev) => {
      if (prev.items.length <= 1) return prev
      return { ...prev, items: prev.items.filter((item) => item.id !== id) }
    })
  }

  const updateItem = (id: string, field: keyof QuotationItem, value: unknown) => {
    setFormData((prev) => ({
      ...prev,
      items: prev.items.map((item) => {
        if (item.id !== id) return item
        const next = { ...item, [field]: value } as QuotationItem
        const quantity = field === "quantity" ? Number(value) || 0 : Number(next.quantity) || 0
        const rate = field === "rate" ? Number(value) || 0 : Number(next.rate) || 0
        if (field === "rate") {
          next.rateSource = "manual"
          next.matchedPriceBookId = undefined
        }
        return {
          ...next,
          quantity,
          rate,
          taxRate: VAT_RATE,
          amount: round2(quantity * rate),
          taxAmount: round2((quantity * rate * VAT_RATE) / 100),
        }
      }),
    }))
  }

  const autoMatchItemFromPriceBook = (id: string, force = false) => {
    setFormData((prev) => ({
      ...prev,
      items: prev.items.map((item) => {
        if (item.id !== id) return item
        if (!force && item.rate > 0 && item.rateSource === "manual") return item
        const match = matchPriceBookItem(
          {
            description: item.description,
            sizeInch: item.sizeInch,
            classRating: item.classRating,
            unit: item.unit,
          },
          priceBook,
          matchedCompanyId,
        )
        if (!match) return item
        const nextRate = Number(match.item.rate) || 0
        const qty = Number(item.quantity) || 0
        return {
          ...item,
          rate: nextRate,
          unit: item.unit || match.item.unit || "PCS",
          amount: round2(qty * nextRate),
          taxAmount: round2((qty * nextRate * VAT_RATE) / 100),
          rateSource: "pricebook",
          matchedPriceBookId: match.item.id,
        }
      }),
    }))
  }

  const handleAutoFillAllFromPriceBook = () => {
    let matchedCount = 0
    setFormData((prev) => ({
      ...prev,
      items: prev.items.map((item) => {
        if (item.rate > 0 && item.rateSource === "file") return item
        const match = matchPriceBookItem(
          {
            description: item.description,
            sizeInch: item.sizeInch,
            classRating: item.classRating,
            unit: item.unit,
          },
          priceBook,
          matchedCompanyId,
        )
        if (!match) return item
        matchedCount += 1
        const nextRate = Number(match.item.rate) || 0
        const qty = Number(item.quantity) || 0
        return {
          ...item,
          rate: nextRate,
          unit: item.unit || match.item.unit || "PCS",
          amount: round2(qty * nextRate),
          taxAmount: round2((qty * nextRate * VAT_RATE) / 100),
          rateSource: "pricebook",
          matchedPriceBookId: match.item.id,
        }
      }),
    }))
    if (matchedCount > 0) {
      addToast({
        type: "success",
        title: "Pricebook Matched",
        message: `Auto-filled rates for ${matchedCount} item${matchedCount === 1 ? "" : "s"}`,
      })
    } else {
      addToast({
        type: "info",
        title: "No New Matches",
        message: "No additional items matched the active company's Price Book",
      })
    }
  }

  const moveItem = (index: number, direction: "up" | "down") => {
    setFormData((prev) => {
      const newItems = [...prev.items]
      const targetIndex = direction === "up" ? index - 1 : index + 1
      if (targetIndex < 0 || targetIndex >= newItems.length) return prev
      ;[newItems[index], newItems[targetIndex]] = [newItems[targetIndex], newItems[index]]
      return { ...prev, items: newItems }
    })
  }

  const validate = () => {
    if (!formData.client.company?.trim()) {
      addToast({ type: "error", title: "Validation Error", message: "Company Name is required" })
      return false
    }
    if (formData.items.length === 0) {
      addToast({ type: "error", title: "Validation Error", message: "Add at least one line item" })
      return false
    }
    if (formData.items.some((item) => !item.description.trim())) {
      addToast({ type: "error", title: "Validation Error", message: "All items must have a description" })
      return false
    }
    return true
  }

  const handleSave = (options?: { fromShortcut?: boolean }) => {
    const hasCompany = Boolean(formData.client.company?.trim())
    const hasItems = formData.items.length > 0 && formData.items.every((item) => item.description.trim())

    if (!hasCompany || !hasItems) {
      const savedDraftId = saveNow({
        force: Boolean(options?.fromShortcut),
        explicitStatus: "draft",
      })
      if (savedDraftId) {
        addToast({
          type: "warning",
          title: "Saved as Draft",
          message: !hasCompany
            ? "Draft saved. Enter Company Name before exporting PDF/Excel."
            : "Draft saved. Complete item descriptions before exporting.",
        })
        if (options?.fromShortcut && autoPreviewOnSave) {
          setShowDocPreview(true)
        }
      } else {
        validate()
      }
      return
    }

    const wasEditing = Boolean(activeDraftIdRef.current && isEditing)
    saveNow({ force: true })
    addToast({
      type: "success",
      title: wasEditing ? "Saved" : "Created",
      message: wasEditing
        ? "Quotation updated successfully"
        : "New quotation saved successfully",
    })
    if (options?.fromShortcut && autoPreviewOnSave) {
      setShowDocPreview(true)
    }
  }

  handleSaveRef.current = handleSave

  const runAIAssist = async (action: AIAssistAction) => {
    if (aiBusyAction) return
    let token = await getIdToken()
    if (!token) {
      const signedIn = await signInWithGoogle()
      if (!signedIn) return
      token = await signedIn.getIdToken()
    }
    if (!token) return

    setAiBusyAction(action)
    try {
      const result = await requestAIAssist(token, action, {
        companyName: formData.client.company || "",
        attnTo: formData.attnTo || formData.client.name || "",
        quoteNumber: formData.quoteNumber,
        type: formData.type,
        project: formData.project,
        location: formData.location,
        introParagraph: formData.introParagraph,
        notes: formData.notes,
        terms: formData.terms,
        items: formData.items.map((item, index) => ({
          index,
          description: item.description,
          sizeInch: item.sizeInch,
          classRating: item.classRating,
          quantity: item.quantity,
          unit: item.unit,
          rate: item.rate,
        })),
        subtotal: totals.subtotal,
        total: totals.total,
      })

      if (action === "polish-intro" && result.introParagraph) {
        setFormData((prev) => ({ ...prev, introParagraph: result.introParagraph || prev.introParagraph }))
        addToast({ type: "success", title: "AI Drafted Intro", message: "Updated introductory paragraph" })
      } else if (action === "suggest-scope") {
        setFormData((prev) => ({
          ...prev,
          scopeOfWork:
            Array.isArray(result.scopeOfWork) && result.scopeOfWork.length > 0
              ? result.scopeOfWork
              : prev.scopeOfWork,
          clientProvisions:
            Array.isArray(result.clientProvisions) && result.clientProvisions.length > 0
              ? result.clientProvisions
              : prev.clientProvisions,
        }))
        addToast({ type: "success", title: "AI Tailored Scope", message: "Updated Scope of Work and Client Provisions" })
      } else if (action === "polish-notes" && result.notes) {
        setFormData((prev) => ({ ...prev, notes: result.notes || prev.notes }))
        addToast({ type: "success", title: "AI Polished Notes", message: "Formatted quotation notes cleanly" })
      } else if (action === "fill-rates") {
        const map = new Map<number, number>()
        for (const s of result.rateSuggestions || []) {
          if (Number.isFinite(s.rate) && s.rate > 0) map.set(s.index, round2(s.rate))
        }
        if (map.size === 0) {
          addToast({ type: "info", title: "No Missing Rates", message: "All items already have rates or could not be estimated" })
        } else {
          setFormData((prev) => ({
            ...prev,
            items: prev.items.map((item, idx) => {
              if ((Number(item.rate) || 0) > 0) return item
              const suggested = map.get(idx)
              if (!suggested) return item
              const qty = Number(item.quantity) || 0
              return {
                ...item,
                rate: suggested,
                amount: round2(qty * suggested),
                taxAmount: round2((qty * suggested * VAT_RATE) / 100),
                rateSource: "manual",
              }
            }),
          }))
          addToast({
            type: "success",
            title: "AI Estimated Rates",
            message: `Filled ${map.size} missing unit rate${map.size === 1 ? "" : "s"} (review before exporting)`,
          })
        }
      }
    } catch (error) {
      addToast({
        type: "error",
        title: "AI Assist Failed",
        message: error instanceof Error ? error.message : "Could not complete Gemini request",
      })
    } finally {
      setAiBusyAction(null)
    }
  }

  const handleDelete = () => {
    if (!isEditing || !quote) return
    markDeleted()
    deleteQuotation(quote.id)
    setSelectedQuote(undefined)
    addToast({ type: "success", title: "Deleted", message: "Quotation removed" })
  }

  const handleDuplicate = () => {
    const items = formData.items.map((item) => ({ ...normalizeItem(item), id: generateId() }))
    const itemTotals = computeTotals(items)
    const id = generateId()
    const newQuote: Quotation = {
      ...formData,
      id,
      quoteNumber: nextQuoteNumber(),
      items,
      subtotal: itemTotals.subtotal,
      tax: itemTotals.tax,
      total: itemTotals.total,
      status: "draft",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      annexurePages: formData.annexurePages.map((page) => ({ ...page, id: generateId() })),
      isNew: true,
    }
    addQuotation(newQuote)
    setSelectedQuote(id)
    addToast({ type: "success", title: "Duplicated", message: "Quotation duplicated successfully" })
  }

  const exportableQuote = (): Quotation => {
    const now = new Date().toISOString()
    return {
      ...formData,
      id: quote?.id || generateId(),
      status: quote?.status || "draft",
      subtotal: totals.subtotal,
      tax: totals.tax,
      total: totals.total,
      createdAt: quote?.createdAt || now,
      updatedAt: now,
    } as Quotation
  }

  const handleExportPDF = async () => {
    if (!validate()) return
    addToast({ type: "info", title: "Exporting PDF", message: "Generating UIC PDF..." })
    try {
      await exportQuotationPdf(exportableQuote(), settings)
      addToast({ type: "success", title: "Exported", message: "PDF generated successfully" })
    } catch (err) {
      console.error("PDF export error:", err)
      addToast({ type: "error", title: "Export Failed", message: "Could not generate PDF. Please try again." })
    }
  }

  const handleExportExcel = async () => {
    if (!validate()) return
    addToast({ type: "info", title: "Exporting Excel", message: "Generating UIC Excel..." })
    try {
      await exportQuotationExcel(exportableQuote(), settings)
      addToast({ type: "success", title: "Exported", message: "Excel generated successfully" })
    } catch (err) {
      console.error("Excel export error:", err)
      addToast({ type: "error", title: "Export Failed", message: "Could not generate Excel. Please try again." })
    }
  }

  const loadImportSources = async (sources: ImportSource[]) => {
    if (sources.length === 0) return
    setImportSources(sources)
    setImportWarnings([])
    setImportStatus("reading")
    try {
      const combinedItems: ParsedEquipmentPayload["items"] = []
      const combinedFlagged: ParsedEquipmentPayload["flagged"] = []
      const warnings: string[] = []
      let detectedCompanyName = ""
      let quoteMeta: ParsedEquipmentPayload["quoteMeta"] = {}
      let isScannedPdf = false

      for (const source of sources) {
        const parsed = await parseEquipmentFile(source, "quotation")
        if (!detectedCompanyName && parsed.detectedCompanyName) {
          detectedCompanyName = parsed.detectedCompanyName
        }
        quoteMeta = { ...quoteMeta, ...parsed.quoteMeta }
        if (parsed.isScannedPdf) isScannedPdf = true
        if (parsed.warnings.length > 0) warnings.push(...parsed.warnings)
        combinedItems.push(...parsed.items)
        combinedFlagged.push(...parsed.flagged)
      }

      setPreviewPayload({
        items: combinedItems,
        flagged: combinedFlagged,
        detectedCompanyName,
        quoteMeta,
        warnings,
        isScannedPdf,
      })
      setShowImportDialog(false)
      setImportStatus("idle")
      setShowPreviewModal(true)
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not read selected files"
      setImportWarnings([message])
      setImportStatus("error")
    }
  }

  const handleElectronImportFile = async () => {
    const result = await window.electronAPI?.showOpenDialog({
      title: "Import Quotation Files",
      filters: [
        { name: "All Supported", extensions: ["json", "xlsx", "xls", "csv", "pdf"] },
        { name: "Excel", extensions: ["xlsx", "xls"] },
        { name: "CSV", extensions: ["csv"] },
        { name: "PDF", extensions: ["pdf"] },
        { name: "JSON", extensions: ["json"] },
      ],
      properties: ["openFile", "multiSelections"],
    })
    if (result?.canceled || !result?.filePaths?.length) return
    await loadImportSources(
      result.filePaths.map((filePath) => ({
        kind: "path" as const,
        path: String(filePath),
        name: String(filePath).split(/[\\/]/).pop() || String(filePath),
      })),
    )
  }

  const handleFileInput = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || [])
    if (files.length > 0) {
      void loadImportSources(files.map((file) => ({ kind: "file" as const, file, name: file.name })))
    }
    event.target.value = ""
  }

  const handlePreviewCommit = (payload: ImportPreviewCommitPayload) => {
    const getOrCreateCompany = (companyName: string): string => {
      const existing = companies.find(
        (company) => normalizeCompanyKey(company.name) === normalizeCompanyKey(companyName),
      )
      if (existing) return existing.id
      const companyId = `company-${resolveCompanySlug(companyName)}`
      addCompany({ id: companyId, name: companyName, currency: "SAR", taxRate: 15 })
      return companyId
    }

    const companyId = getOrCreateCompany(payload.companyName)
    setActiveCompany(companyId)

    const convertedItems: QuotationItem[] = payload.items.map((row, idx) =>
      normalizeItem({
        id: row.id || generateId(),
        sNo: idx + 1,
        description: row.description,
        sizeInch: row.sizeInch,
        classRating: row.classRating,
        quantity: row.quantity,
        unit: row.unit || "PCS",
        rate: row.rate,
        remarks: row.remarks,
        serialNo: row.serialNo,
        rateSource: row.rateSource,
        matchedPriceBookId: row.matchedPriceBookId,
      }),
    )

    const detectedType: "standard" | "valve" =
      payload.quoteMeta.quoteType === "valve" ||
      convertedItems.some((item) => Boolean(item.sizeInch || item.classRating))
        ? "valve"
        : formData.type

    setFormData((prev) => ({
      ...prev,
      type: payload.mode === "quotation" ? detectedType : prev.type,
      pdfHeading:
        payload.mode === "quotation" ? defaultPdfHeading(detectedType) : prev.pdfHeading,
      date: payload.quoteMeta.date || prev.date,
      ref: payload.quoteMeta.ref || prev.ref,
      location: payload.quoteMeta.location || prev.location,
      project: payload.quoteMeta.project || prev.project,
      attnTo: payload.attnTo || prev.attnTo,
      client: {
        ...prev.client,
        id: prev.client.id || companyId,
        company: payload.companyName,
        name: payload.attnTo || prev.client.name,
        contactPerson: payload.attnTo || prev.client.contactPerson,
      },
      items:
        payload.mode === "quotation"
          ? convertedItems
          : [...prev.items.filter((i) => i.description.trim() || i.rate > 0), ...convertedItems],
    }))

    setShowPreviewModal(false)
    setPreviewPayload(null)
    addToast({
      type: "success",
      title: "Import Applied",
      message: `Added ${convertedItems.length} equipment item${convertedItems.length === 1 ? "" : "s"} for ${payload.companyName}`,
    })
  }

  return (
    <>
      <div className="h-full flex flex-col animate-in">
        {/* Header */}
        <motion.div
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6"
        >
          <div>
            <div className="flex items-center gap-3 flex-wrap">
              <h1 className="text-2xl md:text-3xl font-bold bg-gradient-to-r from-text-primary to-text-secondary bg-clip-text text-transparent">
                {isEditing ? "Edit Quotation" : "New Quotation"}
              </h1>
              {draftStatus !== "idle" && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg text-xs font-medium bg-bg-secondary/80 border border-border-subtle text-text-muted">
                  {draftStatus === "saving" ? (
                    <>
                      <Loader2 className="w-3 h-3 animate-spin text-primary" />
                      Saving draft...
                    </>
                  ) : (
                    <>
                      <Check className="w-3 h-3 text-success" />
                      {quote?.status === "draft" || !quote ? "Draft saved" : "Changes saved"}
                      {lastDraftSavedAt ? ` · ${lastDraftSavedAt}` : ""}
                    </>
                  )}
                </span>
              )}
            </div>
            <p className="text-text-muted mt-1">
              {isEditing
                ? `Editing ${quote?.quoteNumber}`
                : "Unsaved entries are automatically stored as drafts"}
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative" ref={shortcutMenuRef}>
              <motion.button
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
                type="button"
                onClick={() => setShowShortcutMenu((prev) => !prev)}
                className="glass-hover px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-1.5 text-text-secondary hover:text-text-primary border border-border-subtle"
                title="Configure save & preview shortcuts"
              >
                <Keyboard className="w-4 h-4 text-primary" />
                <span className="hidden xl:inline">Shortcuts</span>
              </motion.button>
              <AnimatePresence>
                {showShortcutMenu && (
                  <motion.div
                    initial={{ opacity: 0, y: -6, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -6, scale: 0.96 }}
                    className="absolute right-0 top-full mt-2 w-72 glass-elevated rounded-xl p-3.5 shadow-elevated border border-border-default z-[100] space-y-3"
                  >
                    <p className="text-xs font-semibold text-text-primary flex items-center gap-1.5">
                      <Keyboard className="w-3.5 h-3.5 text-primary" />
                      Editor Shortcuts &amp; Drafts
                    </p>
                    <label className="flex items-center justify-between gap-2 text-xs text-text-secondary cursor-pointer">
                      <span>Auto-save unsaved as Draft</span>
                      <input
                        type="checkbox"
                        checked={autoSaveDrafts}
                        onChange={(e) => updatePreferences({ autoSaveDrafts: e.target.checked })}
                        className="w-4 h-4 rounded border-border-default text-primary focus:ring-primary"
                      />
                    </label>
                    <label className="flex items-center justify-between gap-2 text-xs text-text-secondary cursor-pointer">
                      <span>Auto-open Preview on Save</span>
                      <input
                        type="checkbox"
                        checked={autoPreviewOnSave}
                        onChange={(e) => updatePreferences({ autoPreviewOnSave: e.target.checked })}
                        className="w-4 h-4 rounded border-border-default text-primary focus:ring-primary"
                      />
                    </label>
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-text-muted">Save Shortcut</label>
                      <select
                        value={saveShortcut}
                        onChange={(e) => updatePreferences({ saveShortcut: e.target.value as SaveShortcutOption })}
                        className="w-full glass-hover px-2.5 py-1.5 rounded-lg text-xs border border-border-subtle bg-bg-secondary"
                      >
                        {SAVE_SHORTCUT_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-text-muted">Preview Shortcut</label>
                      <select
                        value={previewShortcut}
                        onChange={(e) => updatePreferences({ previewShortcut: e.target.value as PreviewShortcutOption })}
                        className="w-full glass-hover px-2.5 py-1.5 rounded-lg text-xs border border-border-subtle bg-bg-secondary"
                      >
                        {PREVIEW_SHORTCUT_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <motion.button
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              onClick={() => setShowDocPreview(true)}
              className="glass-hover px-3.5 py-2 rounded-xl font-medium flex items-center gap-2 text-primary border border-primary/25"
              title={`Preview formatted quotation (${formatShortcutLabel(previewShortcut)})`}
            >
              <Eye className="w-4 h-4" />
              <span>Preview</span>
              <kbd className="hidden sm:inline text-[10px] px-1.5 py-0.5 rounded bg-bg-secondary/80 text-text-muted font-mono border border-border-subtle">
                {formatShortcutLabel(previewShortcut)}
              </kbd>
            </motion.button>
            <motion.button
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              onClick={handleExportExcel}
              className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2 text-text-secondary hover:text-text-primary"
              title="Export to Excel"
            >
              <Download className="w-4 h-4" />
              Excel
            </motion.button>
            <motion.button
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              onClick={handleExportPDF}
              className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2 text-text-secondary hover:text-text-primary"
              title="Export to PDF"
            >
              <FileText className="w-4 h-4" />
              PDF
            </motion.button>
            {isEditing && (
              <motion.button
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
                onClick={handleDuplicate}
                className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2 text-text-secondary hover:text-secondary"
                title="Duplicate"
              >
                <Copy className="w-4 h-4" />
                Duplicate
              </motion.button>
            )}
            <motion.button
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              onClick={() => setShowImportDialog(true)}
              className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2 text-text-secondary hover:text-text-primary"
              title="Import a quotation or line items"
            >
              <Upload className="w-4 h-4" />
              Import
            </motion.button>
            <motion.button
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              onClick={handleDelete}
              disabled={!isEditing}
              className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2 text-text-secondary hover:text-error disabled:opacity-50 disabled:cursor-not-allowed"
              title="Delete"
            >
              <Trash2 className="w-4 h-4" />
              Delete
            </motion.button>
            <motion.button
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              onClick={() => handleSave({ fromShortcut: false })}
              className="glass-hover px-4 py-2 rounded-xl font-medium flex items-center gap-2 bg-primary text-white hover:bg-primary-hover shadow-glow"
              title={`Save quotation (${formatShortcutLabel(saveShortcut)}${autoPreviewOnSave ? " + Preview" : ""})`}
            >
              <Save className="w-4 h-4" />
              <span>Save</span>
              <kbd className="hidden sm:inline text-[10px] px-1.5 py-0.5 rounded bg-white/20 text-white/90 font-mono">
                {formatShortcutLabel(saveShortcut)}
              </kbd>
            </motion.button>
          </div>
        </motion.div>

        {/* Main Content */}
        <div className="flex-1 overflow-auto">
          <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
            {/* Left Panel - Form */}
            <motion.div
              initial={{ opacity: 0, x: -20 }}
              animate={{ opacity: 1, x: 0 }}
              className="lg:col-span-3 space-y-6"
            >
              {/* Client Details */}
              <motion.section
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.05 }}
                className="glass-elevated rounded-2xl border border-border-subtle overflow-hidden"
              >
                <div className="p-5 border-b border-border-subtle flex items-center justify-between">
                  <h2 className="text-lg font-semibold flex items-center gap-2">
                    <User className="w-5 h-5" />
                    Client Details
                  </h2>
                  <span className="text-sm text-text-muted">
                    {isEditing ? "Editing existing client" : "New client"}
                  </span>
                </div>
                <div className="p-5 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {clientFields.map((field) => (
                      <div
                        key={field.key}
                        className={`flex flex-col gap-1.5 ${
                          field.multiline ? "lg:col-span-3" : field.required ? "sm:col-span-2" : ""
                        }`}
                      >
                        <label className="flex items-center gap-1.5 text-sm font-medium text-text-secondary">
                          <field.icon className="w-4 h-4 text-text-muted" />
                          {field.label}
                          {field.required && <span className="text-error">*</span>}
                        </label>
                        {field.multiline ? (
                          <textarea
                            value={formData.client[field.key] || ""}
                            onChange={(e) =>
                              setFormData((prev) => ({
                                ...prev,
                                client: { ...prev.client, [field.key]: e.target.value },
                              }))
                            }
                            className="glass-hover px-3 py-2.5 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary resize-none min-h-[80px]"
                            placeholder={field.placeholder || `Enter ${field.label.toLowerCase()}`}
                          />
                        ) : (
                          <input
                            type={field.type || "text"}
                            value={formData.client[field.key] || ""}
                            onChange={(e) => {
                              const nextVal = e.target.value
                              setFormData((prev) => ({
                                ...prev,
                                attnTo: field.key === "name" ? nextVal : prev.attnTo,
                                client: { ...prev.client, [field.key]: nextVal },
                              }))
                            }}
                            className={`glass-hover px-3 py-2.5 rounded-xl text-sm focus-ring border bg-bg-secondary ${
                              field.required && !(formData.client[field.key] || "").trim()
                                ? "border-error/50"
                                : "border-border-subtle"
                            }`}
                            placeholder={field.placeholder || `Enter ${field.label.toLowerCase()}`}
                          />
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </motion.section>

              {/* Quote Details */}
              <motion.section
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.1 }}
                className="glass-elevated rounded-2xl border border-border-subtle overflow-hidden"
              >
                <div className="p-5 border-b border-border-subtle flex items-center justify-between">
                  <h2 className="text-lg font-semibold flex items-center gap-2">
                    <FileText className="w-5 h-5" />
                    Quotation Details
                  </h2>
                  <span className="text-sm text-text-muted">
                    {formData.type === "valve" ? "Valve quotation" : "Standard quotation"}
                  </span>
                </div>
                <div className="p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="flex flex-col gap-1.5">
                    <label className="flex items-center gap-1.5 text-sm font-medium text-text-secondary">
                      <Hash className="w-4 h-4 text-text-muted" />
                      Quote Number
                    </label>
                    <input
                      type="text"
                      value={formData.quoteNumber}
                      onChange={(e) =>
                        setFormData((prev) => ({ ...prev, quoteNumber: e.target.value }))
                      }
                      className="glass-hover px-3 py-2.5 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary font-mono"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="flex items-center gap-1.5 text-sm font-medium text-text-secondary">
                      <FileText className="w-4 h-4 text-text-muted" />
                      Date
                    </label>
                    <input
                      type="date"
                      value={formData.date}
                      onChange={(e) => setFormData((prev) => ({ ...prev, date: e.target.value }))}
                      className="glass-hover px-3 py-2.5 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="flex items-center gap-1.5 text-sm font-medium text-text-secondary">
                      <Settings className="w-4 h-4 text-text-muted" />
                      Type
                    </label>
                    <select
                      value={formData.type}
                      onChange={(e) => {
                        const nextType = e.target.value as "standard" | "valve"
                        setFormData((prev) => ({
                          ...prev,
                          type: nextType,
                          pdfHeading:
                            prev.pdfHeading === HEADING_HYDRO || prev.pdfHeading === HEADING_INSPECTION || !prev.pdfHeading
                              ? defaultPdfHeading(nextType)
                              : prev.pdfHeading,
                        }))
                      }}
                      className="glass-hover px-3 py-2.5 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary"
                    >
                      <option value="standard">Standard</option>
                      <option value="valve">Valve</option>
                    </select>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="flex items-center gap-1.5 text-sm font-medium text-text-secondary">
                      <RotateCcw className="w-4 h-4 text-text-muted" />
                      Serial Number
                    </label>
                    <input
                      type="text"
                      value={formData.serialNumber}
                      onChange={(e) =>
                        setFormData((prev) => ({ ...prev, serialNumber: e.target.value }))
                      }
                      className="glass-hover px-3 py-2.5 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary"
                      placeholder="Optional"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="flex items-center gap-1.5 text-sm font-medium text-text-secondary">
                      <Landmark className="w-4 h-4 text-text-muted" />
                      PO Number
                    </label>
                    <input
                      type="text"
                      value={formData.poNumber}
                      onChange={(e) =>
                        setFormData((prev) => ({ ...prev, poNumber: e.target.value }))
                      }
                      className="glass-hover px-3 py-2.5 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary"
                      placeholder="Customer PO number"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="flex items-center gap-1.5 text-sm font-medium text-text-secondary">
                      <Hash className="w-4 h-4 text-text-muted" />
                      Reference
                    </label>
                    <input
                      type="text"
                      value={formData.ref}
                      onChange={(e) => setFormData((prev) => ({ ...prev, ref: e.target.value }))}
                      className="glass-hover px-3 py-2.5 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary"
                      placeholder="Reference / enquiry no."
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="flex items-center gap-1.5 text-sm font-medium text-text-secondary">
                      <Building2 className="w-4 h-4 text-text-muted" />
                      Project
                    </label>
                    <input
                      type="text"
                      value={formData.project}
                      onChange={(e) => setFormData((prev) => ({ ...prev, project: e.target.value }))}
                      className="glass-hover px-3 py-2.5 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary"
                      placeholder="Project name"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5 lg:col-span-2">
                    <label className="flex items-center gap-1.5 text-sm font-medium text-text-secondary">
                      <MapPin className="w-4 h-4 text-text-muted" />
                      Location
                    </label>
                    <input
                      type="text"
                      value={formData.location}
                      onChange={(e) =>
                        setFormData((prev) => ({ ...prev, location: e.target.value }))
                      }
                      className="glass-hover px-3 py-2.5 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary"
                      placeholder="Site / delivery location"
                    />
                  </div>
                </div>
              </motion.section>

              {/* PDF Heading */}
              <CollapsibleSection
                title="PDF Heading"
                icon={<FileText className="w-4 h-4" />}
                summary={formData.pdfHeading || "Heading used on exported documents"}
              >
                <div className="flex items-center gap-2 flex-wrap mb-3">
                    <button
                      type="button"
                      onClick={() => setFormData((prev) => ({ ...prev, pdfHeading: HEADING_INSPECTION }))}
                      className={`glass-hover px-3 py-1.5 rounded-lg text-xs font-medium ${
                        formData.pdfHeading === HEADING_INSPECTION ? 'text-primary border border-primary/40' : 'text-text-secondary'
                      }`}
                    >
                      Inspection Services
                    </button>
                    <button
                      type="button"
                      onClick={() => setFormData((prev) => ({ ...prev, pdfHeading: HEADING_HYDRO }))}
                      className={`glass-hover px-3 py-1.5 rounded-lg text-xs font-medium ${
                        formData.pdfHeading === HEADING_HYDRO ? 'text-primary border border-primary/40' : 'text-text-secondary'
                      }`}
                    >
                      Hydro Test Services
                    </button>
                  </div>
                <div className="space-y-2">
                  <input
                    type="text"
                    value={formData.pdfHeading}
                    onChange={(e) => setFormData((prev) => ({ ...prev, pdfHeading: e.target.value }))}
                    className="w-full glass-hover px-3 py-2.5 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary font-semibold"
                    placeholder="QUOTATION FOR THE HYDRO TEST SERVICES"
                    aria-label="PDF Heading"
                  />
                </div>
              </CollapsibleSection>

              {/* Line Items */}
              <motion.section
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.15 }}
                className="glass-elevated rounded-2xl border border-border-subtle overflow-hidden"
              >
                <div className="p-5 border-b border-border-subtle flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-3">
                    <h2 className="text-lg font-semibold flex items-center gap-2">
                      <FilePlus className="w-5 h-5" />
                      Line Items
                    </h2>
                    <span className="text-xs text-text-muted">
                      {isValve ? "Valve / Hydro Test format" : "Inspection format"}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-1.5 text-xs text-text-secondary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={showSerials}
                        onChange={(e) => setShowSerials(e.target.checked)}
                        className="w-3.5 h-3.5 rounded border-border-default text-primary focus:ring-primary"
                      />
                      Show S/N
                    </label>
                    <motion.button
                      whileHover={{ scale: 1.03 }}
                      whileTap={{ scale: 0.97 }}
                      type="button"
                      onClick={handleAutoFillAllFromPriceBook}
                      className="glass-hover px-3 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 text-primary border border-primary/25"
                      title="Match descriptions against the active company Price Book"
                    >
                      <Wand2 className="w-3.5 h-3.5" />
                      Auto-Fill from Pricebook
                    </motion.button>
                    {formData.items.some((i) => i.description.trim() && (Number(i.rate) || 0) <= 0) && (
                      <button
                        type="button"
                        onClick={() => void runAIAssist("fill-rates")}
                        disabled={Boolean(aiBusyAction)}
                        className="glass-hover p-1.5 rounded-lg text-text-secondary hover:text-primary border border-border-subtle disabled:opacity-50"
                        title={user ? "Estimate missing SAR rates with Gemini AI" : "Sign in with Google to estimate rates with Gemini"}
                        aria-label={user ? "Estimate missing SAR rates with Gemini AI" : "Sign in with Google to estimate rates with Gemini"}
                      >
                        {aiBusyAction === "fill-rates" ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5 text-primary" />
                        )}
                      </button>
                    )}
                    <motion.button
                      whileHover={{ scale: 1.05 }}
                      whileTap={{ scale: 0.95 }}
                      onClick={addItem}
                      className="glass-hover px-3 py-1.5 rounded-xl text-sm font-medium flex items-center gap-1.5"
                    >
                      <Plus className="w-4 h-4" />
                      Add Item
                    </motion.button>
                  </div>
                </div>
                <div className="p-5">
                  <div className="overflow-x-auto">
                    <table className="w-full table-auto" role="grid">
                      <thead>
                        <tr className="border-b border-border-subtle bg-bg-secondary/50">
                          <th className="w-[40px] px-2 py-3 text-center text-xs font-medium text-text-secondary">S No</th>
                          <th className="w-0 flex-1 min-w-[220px] px-3 py-3 text-left text-xs font-medium text-text-secondary">Description</th>
                          {isValve && (
                            <>
                              <th className="w-[90px] px-2 py-3 text-center text-xs font-medium text-text-secondary">SIZE (Inch)</th>
                              <th className="w-[90px] px-2 py-3 text-center text-xs font-medium text-text-secondary">Class</th>
                            </>
                          )}
                          <th className="w-[70px] px-2 py-3 text-center text-xs font-medium text-text-secondary">Qty</th>
                          {!isValve && (
                            <th className="w-[80px] px-2 py-3 text-center text-xs font-medium text-text-secondary">Unit</th>
                          )}
                          <th className="w-[115px] px-2 py-3 text-right text-xs font-medium text-text-secondary">
                            {isValve ? "Unit Rate (SAR) (Pass or Fail)" : "Unit Rate (SAR)"}
                          </th>
                          <th className="w-[110px] px-2 py-3 text-right text-xs font-medium text-text-secondary">
                            {isValve ? "Amount (SAR) (Pass or Fail)" : "Amount (SAR)"}
                          </th>
                          {isValve && (
                            <th className="w-0 flex-1 min-w-[160px] px-3 py-3 text-left text-xs font-medium text-text-secondary">Remarks</th>
                          )}
                          <th className="w-[40px] px-2 py-3 text-center text-xs font-medium text-text-secondary">
                            <GripVertical className="w-3 h-3 mx-auto text-text-muted" />
                          </th>
                          <th className="w-[40px] px-2 py-3 text-center text-xs font-medium text-text-secondary"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-subtle">
                        <AnimatePresence mode="popLayout">
                          {formData.items.map((item, index) => (
                            <Fragment key={item.id}>
                            <motion.tr
                              initial={{ opacity: 0, y: -10 }}
                              animate={{ opacity: 1, y: 0 }}
                              exit={{ opacity: 0, y: 10 }}
                              transition={{ delay: index * 0.03 }}
                              className="hover:bg-bg-secondary transition-colors"
                            >
                              <td className="px-2 py-3 text-center text-xs font-mono text-text-muted">
                                {index + 1}
                              </td>
                              <td className="px-3 py-3">
                                <input
                                  type="text"
                                  value={item.description || ""}
                                  onChange={(e) => updateItem(item.id, "description", e.target.value)}
                                  onBlur={() => autoMatchItemFromPriceBook(item.id, false)}
                                  className="w-full glass-hover px-2 py-1.5 rounded-lg text-sm focus-ring border border-border-subtle bg-bg-secondary"
                                  placeholder="Enter description..."
                                />
                              </td>
                              {isValve && (
                                <>
                                  <td className="px-2 py-3">
                                    <input
                                      type="text"
                                      value={item.sizeInch || ""}
                                      onChange={(e) => updateItem(item.id, "sizeInch", e.target.value)}
                                      onBlur={() => autoMatchItemFromPriceBook(item.id, false)}
                                      className="w-full glass-hover px-1.5 py-1 rounded-lg text-xs text-center focus-ring border border-border-subtle bg-bg-secondary"
                                      placeholder='e.g., 2"'
                                    />
                                  </td>
                                  <td className="px-2 py-3">
                                    <input
                                      type="text"
                                      value={item.classRating || ""}
                                      onChange={(e) => updateItem(item.id, "classRating", e.target.value)}
                                      onBlur={() => autoMatchItemFromPriceBook(item.id, false)}
                                      className="w-full glass-hover px-1.5 py-1 rounded-lg text-xs text-center focus-ring border border-border-subtle bg-bg-secondary"
                                      placeholder="e.g., 150"
                                    />
                                  </td>
                                </>
                              )}
                              <td className="px-2 py-3">
                                <input
                                  type="number"
                                  value={item.quantity ?? 0}
                                  onChange={(e) => updateItem(item.id, "quantity", Number(e.target.value))}
                                  min="0"
                                  step="any"
                                  className="w-full glass-hover px-1.5 py-1 rounded-lg text-xs text-center focus-ring border border-border-subtle bg-bg-secondary"
                                />
                              </td>
                              {!isValve && (
                                <td className="px-2 py-3">
                                  <select
                                    value={item.unit || "PCS"}
                                    onChange={(e) => updateItem(item.id, "unit", e.target.value)}
                                    className="w-full glass-hover px-1.5 py-1 rounded-lg text-xs focus-ring border border-border-subtle bg-bg-secondary"
                                  >
                                    {UNITS.map((unit) => (
                                      <option key={unit} value={unit}>
                                        {unit}
                                      </option>
                                    ))}
                                  </select>
                                </td>
                              )}
                              <td className="px-2 py-3">
                                <input
                                  type="number"
                                  value={item.rate ?? 0}
                                  onChange={(e) => updateItem(item.id, "rate", Number(e.target.value))}
                                  min="0"
                                  step="0.01"
                                  className="w-full glass-hover px-1.5 py-1 rounded-lg text-xs text-right focus-ring border border-border-subtle bg-bg-secondary font-mono"
                                />
                                {item.rateSource && item.rate > 0 && (
                                  <p className={`text-[10px] text-right mt-0.5 ${
                                    item.rateSource === "pricebook"
                                      ? "text-primary"
                                      : item.rateSource === "file"
                                        ? "text-success"
                                        : "text-text-muted"
                                  }`}>
                                    {item.rateSource === "pricebook"
                                      ? "Pricebook"
                                      : item.rateSource === "file"
                                        ? "From file"
                                        : "Manual"}
                                  </p>
                                )}
                              </td>
                              <td className="px-2 py-3 text-right font-mono tabular-nums font-medium text-text-primary">
                                {formatNumber(item.amount || 0)}
                              </td>
                              {isValve && (
                                <td className="px-3 py-3">
                                  <input
                                    type="text"
                                    value={item.remarks || ""}
                                    onChange={(e) => updateItem(item.id, "remarks", e.target.value)}
                                    className="w-full glass-hover px-2 py-1.5 rounded-lg text-sm focus-ring border border-border-subtle bg-bg-secondary"
                                    placeholder="Remarks..."
                                  />
                                </td>
                              )}
                              <td className="px-2 py-3 text-center">
                                <div className="flex items-center justify-center gap-0.5">
                                  <motion.button
                                    whileHover={{ scale: 1.1 }}
                                    whileTap={{ scale: 0.9 }}
                                    onClick={() => moveItem(index, "up")}
                                    disabled={index === 0}
                                    className="glass-hover p-1 rounded-lg disabled:opacity-30 disabled:cursor-not-allowed text-text-muted hover:text-primary focus-ring"
                                    aria-label="Move up"
                                  >
                                    <ChevronUp className="w-3 h-3" />
                                  </motion.button>
                                  <motion.button
                                    whileHover={{ scale: 1.1 }}
                                    whileTap={{ scale: 0.9 }}
                                    onClick={() => moveItem(index, "down")}
                                    disabled={index === formData.items.length - 1}
                                    className="glass-hover p-1 rounded-lg disabled:opacity-30 disabled:cursor-not-allowed text-text-muted hover:text-primary focus-ring"
                                    aria-label="Move down"
                                  >
                                    <ChevronDown className="w-3 h-3" />
                                  </motion.button>
                                </div>
                              </td>
                              <td className="px-2 py-3 text-center">
                                {formData.items.length > 1 && (
                                  <motion.button
                                    whileHover={{ scale: 1.1 }}
                                    whileTap={{ scale: 0.9 }}
                                    onClick={() => removeItem(item.id)}
                                    className="glass-hover p-1 rounded-lg text-text-muted hover:text-error hover:bg-error/10 focus-ring"
                                    aria-label="Remove item"
                                  >
                                    <X className="w-3 h-3" />
                                  </motion.button>
                                )}
                              </td>
                            </motion.tr>
                            {(showSerials || Boolean(item.serialNo)) && (
                              <tr className="border-b border-border-subtle bg-bg-secondary/30">
                                <td colSpan={isValve ? 10 : 8} className="px-4 py-2">
                                  <div className="flex items-center gap-2 max-w-md">
                                    <span className="text-xs font-medium text-text-muted whitespace-nowrap">
                                      S/N
                                    </span>
                                    <input
                                      type="text"
                                      value={item.serialNo || ""}
                                      onChange={(e) => updateItem(item.id, "serialNo", e.target.value)}
                                      className="w-full glass-hover px-2 py-1 rounded-lg text-xs focus-ring border border-border-subtle bg-bg-secondary"
                                      placeholder={`Serial number for item ${index + 1}`}
                                      aria-label={`Serial number for item ${index + 1}`}
                                    />
                                  </div>
                                </td>
                              </tr>
                            )}
                            </Fragment>
                          ))}
                        </AnimatePresence>
                        {formData.items.length === 0 && (
                          <motion.tr initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                            <td colSpan={11} className="px-4 py-12 text-center">
                              <FileText className="w-12 h-12 mx-auto text-text-muted/50 mb-4" />
                              <h3 className="text-lg font-medium text-text-secondary mb-1">No items yet</h3>
                              <p className="text-text-muted mb-4">Add your first line item to get started</p>
                              <motion.button
                                whileHover={{ scale: 1.02 }}
                                whileTap={{ scale: 0.98 }}
                                onClick={addItem}
                                className="glass-hover px-6 py-2 rounded-xl font-medium inline-flex items-center gap-2"
                              >
                                <Plus className="w-4 h-4" />
                                Add Item
                              </motion.button>
                            </td>
                          </motion.tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </motion.section>

              {/* Notes & Terms */}
              <CollapsibleSection
                title="Notes & Terms"
                icon={<FileText className="w-4 h-4" />}
                summary="Client notes and payment terms"
              >
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-sm font-medium text-text-secondary">Notes</label>
                      <button
                        type="button"
                        onClick={() => void runAIAssist("polish-notes")}
                        disabled={Boolean(aiBusyAction)}
                        className="p-1.5 rounded-lg text-primary hover:bg-primary/10 disabled:opacity-50"
                        title={user ? "Polish inspection notes with Gemini" : "Sign in with Google to polish notes with Gemini"}
                        aria-label={user ? "Polish inspection notes with Gemini" : "Sign in with Google to polish notes with Gemini"}
                      >
                        {aiBusyAction === "polish-notes" ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Sparkles className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                    <textarea
                      value={formData.notes}
                      onChange={(e) => setFormData((prev) => ({ ...prev, notes: e.target.value }))}
                      rows={4}
                      className="glass-hover px-3 py-2.5 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary resize-none"
                      placeholder="Additional notes for the client..."
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <label className="text-sm font-medium text-text-secondary">Payment Terms</label>
                    <textarea
                      value={formData.terms}
                      onChange={(e) => setFormData((prev) => ({ ...prev, terms: e.target.value }))}
                      rows={4}
                      className="glass-hover px-3 py-2.5 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary resize-none"
                      placeholder="Payment terms and conditions..."
                    />
                  </div>
                </div>
              </CollapsibleSection>

              {/* Scope of Work, Client Provisions & Document Sections */}
              <CollapsibleSection
                title="Scope of Work, Provisions & Delivery"
                icon={<Landmark className="w-4 h-4" />}
                summary={`${formData.scopeOfWork.length} scope items · ${formData.clientProvisions.length} client provisions`}
                defaultOpen={isValve}
              >
                <div className="space-y-4">
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div className="flex flex-col gap-1.5">
                      <label className="text-sm font-medium text-text-secondary">Delivery Terms</label>
                      <input
                        type="text"
                        value={formData.delivery}
                        onChange={(e) => setFormData((prev) => ({ ...prev, delivery: e.target.value }))}
                        className="glass-hover px-3 py-2 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary"
                        placeholder="e.g., As per schedule / site readiness"
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <label className="text-sm font-medium text-text-secondary">Service Beginning Terms</label>
                      <input
                        type="text"
                        value={formData.service}
                        onChange={(e) => setFormData((prev) => ({ ...prev, service: e.target.value }))}
                        className="glass-hover px-3 py-2 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary"
                        placeholder="e.g., Within 2 working days after PO"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-sm font-medium text-text-secondary">Introductory Paragraph</label>
                        <button
                          type="button"
                          onClick={() => void runAIAssist("polish-intro")}
                          disabled={Boolean(aiBusyAction)}
                          className="p-1.5 rounded-lg text-primary hover:bg-primary/10 disabled:opacity-50"
                          title={user ? "Draft tailored intro with Gemini" : "Sign in with Google to draft intro with Gemini"}
                          aria-label={user ? "Draft tailored intro with Gemini" : "Sign in with Google to draft intro with Gemini"}
                        >
                          {aiBusyAction === "polish-intro" ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Sparkles className="w-3 h-3" />
                          )}
                        </button>
                      </div>
                      <textarea
                        value={formData.introParagraph}
                        onChange={(e) => setFormData((prev) => ({ ...prev, introParagraph: e.target.value }))}
                        rows={2}
                        className="glass-hover px-3 py-2 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary resize-none"
                        placeholder="Introductory statement before the items table..."
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <label className="text-sm font-medium text-text-secondary">VAT Note</label>
                      <textarea
                        value={formData.vatNote}
                        onChange={(e) => setFormData((prev) => ({ ...prev, vatNote: e.target.value }))}
                        rows={2}
                        className="glass-hover px-3 py-2 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary resize-none"
                        placeholder="15% VAT will be charged extra as per KSA regulations."
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-sm font-medium text-text-secondary">
                          UIC Scope of Work (one line per item)
                        </label>
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => void runAIAssist("suggest-scope")}
                            disabled={Boolean(aiBusyAction)}
                            className="p-1.5 rounded-lg text-primary hover:bg-primary/10 disabled:opacity-50"
                            title={user ? "Tailor scope & provisions to quoted items with Gemini" : "Sign in with Google to tailor scope with Gemini"}
                            aria-label={user ? "Tailor scope & provisions to quoted items with Gemini" : "Sign in with Google to tailor scope with Gemini"}
                          >
                            {aiBusyAction === "suggest-scope" ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Sparkles className="w-3 h-3" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setFormData((prev) => ({ ...prev, scopeOfWork: [...DEFAULT_SCOPE_OF_WORK] }))
                            }
                            className="text-xs text-text-muted hover:text-primary hover:underline"
                          >
                            Reset defaults
                          </button>
                        </div>
                      </div>
                      <textarea
                        value={formData.scopeOfWork.join("\n")}
                        onChange={(e) =>
                          setFormData((prev) => ({
                            ...prev,
                            scopeOfWork: e.target.value.split(/\r?\n/),
                          }))
                        }
                        rows={5}
                        className="glass-hover px-3 py-2.5 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary resize-y"
                        placeholder="Enter one scope item per line..."
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-sm font-medium text-text-secondary">
                          Client Provisions (one line per item)
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            setFormData((prev) => ({ ...prev, clientProvisions: [...DEFAULT_CLIENT_PROVISIONS] }))
                          }
                          className="text-xs text-primary hover:underline"
                        >
                          Reset defaults
                        </button>
                      </div>
                      <textarea
                        value={formData.clientProvisions.join("\n")}
                        onChange={(e) =>
                          setFormData((prev) => ({
                            ...prev,
                            clientProvisions: e.target.value.split(/\r?\n/),
                          }))
                        }
                        rows={5}
                        className="glass-hover px-3 py-2.5 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary resize-y"
                        placeholder="Enter one client provision per line..."
                      />
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label className="text-sm font-medium text-text-secondary">Closing Note</label>
                    <textarea
                      value={formData.closingNote}
                      onChange={(e) => setFormData((prev) => ({ ...prev, closingNote: e.target.value }))}
                      rows={2}
                      className="glass-hover px-3 py-2 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary resize-none"
                    />
                  </div>

                  <label className="flex items-center gap-2 text-sm text-text-secondary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formData.revised}
                      onChange={(e) => setFormData((prev) => ({ ...prev, revised: e.target.checked }))}
                      className="w-4 h-4 rounded border-border-default text-primary focus:ring-primary"
                    />
                    Mark quotation as REVISED on exported PDF & Excel
                  </label>
                </div>
              </CollapsibleSection>

              {/* Signature & Options */}
              <CollapsibleSection
                title="Signature & Options"
                icon={<PenLine className="w-4 h-4" />}
                summary={`${formData.signatureOption === "none" ? "No signature" : formData.signatureOption} · ${settings.signature.name}`}
              >
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="flex flex-col gap-2">
                    <label className="text-sm font-medium text-text-secondary">Signature Option</label>
                    <select
                      value={formData.signatureOption}
                      onChange={(e) =>
                        setFormData((prev) => ({
                          ...prev,
                          signatureOption: e.target.value as Quotation["signatureOption"],
                        }))
                      }
                      className="glass-hover px-3 py-2.5 rounded-xl text-sm focus-ring border border-border-subtle bg-bg-secondary"
                    >
                      <option value="none">No signature</option>
                      <option value="digital">Digital signature</option>
                      <option value="handwritten">Handwritten signature</option>
                    </select>
                  </div>
                  <div className="flex flex-col justify-end gap-2">
                    <label className="flex items-center gap-2 text-sm text-text-secondary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={formData.sign}
                        onChange={(e) =>
                          setFormData((prev) => ({ ...prev, sign: e.target.checked }))
                        }
                        className="w-4 h-4 rounded border-border-default text-primary focus:ring-primary"
                      />
                      Attach signature block
                    </label>
                    <p className="text-xs text-text-muted">
                      {settings.signature.name} — {settings.signature.designation}
                    </p>
                  </div>
                  <div className="lg:col-span-2">
                    <SignaturePad
                      value={formData.signatureImage}
                      onChange={(dataUrl) => setFormData((prev) => ({ ...prev, signatureImage: dataUrl }))}
                      label="Quotation Signature"
                    />
                    <p className="text-xs text-text-muted mt-2">
                      Leave empty to use the signature saved in Settings. Uploaded images are stored as base64 on this quotation.
                    </p>
                  </div>
                </div>
              </CollapsibleSection>

              {/* Annexure Pages */}
              <CollapsibleSection
                title="Annexure Pages"
                icon={<FilePlus className="w-4 h-4" />}
                summary={`${formData.annexurePages.length} page${formData.annexurePages.length === 1 ? '' : 's'} attached`}
              >
                <div className="flex justify-end mb-3">
                  <button
                    type="button"
                    onClick={() =>
                      setFormData((prev) => ({
                        ...prev,
                        annexurePages: [
                          ...prev.annexurePages,
                          { id: generateId(), title: "", content: "", order: prev.annexurePages.length },
                        ],
                      }))
                    }
                    className="glass-hover px-3 py-1.5 rounded-xl text-sm font-medium flex items-center gap-1.5"
                  >
                    <Plus className="w-4 h-4" />
                    Add Page
                  </button>
                </div>
                <div className="space-y-4">
                  {formData.annexurePages.length === 0 ? (
                    <div className="text-center py-8">
                      <FileText className="w-12 h-12 mx-auto text-text-muted/50 mb-4" />
                      <h3 className="text-lg font-medium text-text-secondary mb-1">No annexure pages</h3>
                      <p className="text-text-muted mb-4">Add annexure pages for additional documentation</p>
                      <motion.button
                        whileHover={{ scale: 1.02 }}
                        whileTap={{ scale: 0.98 }}
                        onClick={() =>
                          setFormData((prev) => ({
                            ...prev,
                            annexurePages: [
                              ...prev.annexurePages,
                              { id: generateId(), title: "", content: "", order: prev.annexurePages.length },
                            ],
                          }))
                        }
                        className="glass-hover px-6 py-2 rounded-xl font-medium inline-flex items-center gap-2"
                      >
                        <Plus className="w-4 h-4" />
                        Add Page
                      </motion.button>
                    </div>
                  ) : (
                    formData.annexurePages.map((page, index) => (
                      <motion.div
                        key={page.id}
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: index * 0.05 }}
                        className="glass-hover p-4 rounded-xl border border-border-subtle"
                      >
                        <div className="flex items-start gap-4">
                          <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center font-bold text-lg flex-shrink-0">
                            {index + 1}
                          </div>
                          <div className="flex-1 space-y-3 min-w-0">
                            <input
                              type="text"
                              value={page.title}
                              onChange={(e) =>
                                setFormData((prev) => ({
                                  ...prev,
                                  annexurePages: prev.annexurePages.map((p, i) =>
                                    i === index ? { ...p, title: e.target.value } : p
                                  ),
                                }))
                              }
                              className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring border border-border-subtle bg-bg-secondary"
                              placeholder="Page title..."
                            />
                            <textarea
                              value={page.content}
                              onChange={(e) =>
                                setFormData((prev) => ({
                                  ...prev,
                                  annexurePages: prev.annexurePages.map((p, i) =>
                                    i === index ? { ...p, content: e.target.value } : p
                                  ),
                                }))
                              }
                              rows={3}
                              className="w-full glass-hover px-3 py-2 rounded-lg text-sm focus-ring border border-border-subtle bg-bg-secondary resize-none"
                              placeholder="Page content..."
                            />
                          </div>
                          {formData.annexurePages.length > 1 && (
                            <motion.button
                              whileHover={{ scale: 1.1 }}
                              whileTap={{ scale: 0.9 }}
                              onClick={() =>
                                setFormData((prev) => ({
                                  ...prev,
                                  annexurePages: prev.annexurePages.filter((_, i) => i !== index),
                                }))
                              }
                              className="glass-hover p-2 rounded-lg text-text-muted hover:text-error hover:bg-error/10 focus-ring flex-shrink-0 self-start"
                              aria-label="Remove page"
                            >
                              <Trash2 className="w-5 h-5" />
                            </motion.button>
                          )}
                        </div>
                      </motion.div>
                    ))
                  )}
                </div>
              </CollapsibleSection>
            </motion.div>

            {/* Right Panel - Totals */}
            <motion.div
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: 0.1 }}
              className="lg:col-span-1"
            >
              <div className="sticky top-6 space-y-6">
                {/* Totals Card */}
                <motion.section
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="glass-elevated rounded-2xl border border-border-subtle overflow-hidden"
                >
                  <div className="p-5 border-b border-border-subtle">
                    <h2 className="text-lg font-semibold flex items-center gap-2">
                      <DollarSign className="w-5 h-5" />
                      Totals
                    </h2>
                  </div>
                  <div className="p-5 space-y-4">
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-text-secondary">Subtotal</span>
                        <span className="font-mono tabular-nums font-semibold text-text-primary">
                          {formatCurrency(totals.subtotal, CURRENCY)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-text-secondary">VAT ({VAT_RATE}%)</span>
                        <span className="font-mono tabular-nums font-semibold text-text-primary">
                          {formatCurrency(totals.tax, CURRENCY)}
                        </span>
                      </div>
                      <div className="pt-3 border-t border-border-subtle flex items-center justify-between">
                        <span className="text-lg font-bold text-text-primary">Net Total</span>
                        <span className="text-lg font-bold font-mono tabular-nums bg-gradient-to-r from-primary to-secondary bg-clip-text text-transparent">
                          {formatCurrency(totals.total, CURRENCY)}
                        </span>
                      </div>
                    </div>

                    <div className="pt-4 border-t border-border-subtle space-y-2 text-sm text-text-muted">
                      <p className="flex items-center gap-2">
                        <CheckCircle className="w-4 h-4 text-success" />
                        {formData.items.length} line item{formData.items.length !== 1 ? "s" : ""}
                      </p>
                      <p className="flex items-center gap-2">
                        <CheckCircle className="w-4 h-4 text-success" />
                        Company: {formData.client.company || "Not set"}
                      </p>
                      <p className="flex items-center gap-2">
                        <CheckCircle className="w-4 h-4 text-success" />
                        Attn to: {formData.client.name || formData.attnTo || "Optional"}
                      </p>
                      <p className="flex items-center gap-2">
                        <CheckCircle className="w-4 h-4 text-success" />
                        Quote: {formData.quoteNumber}
                      </p>
                      <p className="flex items-center gap-2">
                        <CheckCircle className="w-4 h-4 text-success" />
                        Date: {formatDate(formData.date)}
                      </p>
                      <p className="flex items-center gap-2">
                        <CheckCircle className="w-4 h-4 text-success" />
                        Currency: {CURRENCY}
                      </p>
                      <p className="flex items-center gap-2">
                        <CheckCircle className="w-4 h-4 text-success" />
                        Header/Footer:{' '}
                        {settings.letterhead?.documentFormat === 'valve-test'
                          ? 'Valve Hydro Test'
                          : 'UIC Official Banner'}
                      </p>
                    </div>

                    {formData.items.some((item) => !item.description.trim()) && (
                      <div className="p-3 rounded-lg bg-warning/10 border border-warning/30 flex items-center gap-2">
                        <AlertCircle className="w-5 h-5 text-warning flex-shrink-0" />
                        <span className="text-sm text-warning">Some items are missing descriptions</span>
                      </div>
                    )}
                    {!formData.client.company?.trim() && (
                      <div className="p-3 rounded-lg bg-error/10 border border-error/30 flex items-center gap-2">
                        <AlertCircle className="w-5 h-5 text-error flex-shrink-0" />
                        <span className="text-sm text-error">Company name is required</span>
                      </div>
                    )}
                  </div>
                </motion.section>

              </div>
            </motion.div>
          </div>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".json,.csv,.txt,.xlsx,.xls,.pdf"
        multiple
        onChange={handleFileInput}
        className="hidden"
        aria-label="Choose quotation import files"
      />

      {/* Import File Selection Dialog */}
      <AnimatePresence>
        {showImportDialog && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={() => setShowImportDialog(false)}
            role="dialog"
            aria-modal="true"
            aria-label={importType === "quotation" ? "Import Quotation" : "Import Line Items"}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              transition={{ type: "spring", stiffness: 400, damping: 30 }}
              className="glass-elevated w-full max-w-2xl rounded-2xl shadow-elevated border border-border-default overflow-hidden max-h-[90vh] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="p-4 border-b border-border-subtle flex items-center justify-between">
                <h3 className="text-lg font-semibold">
                  Import Equipment List (with Preview & Pricebook Matching)
                </h3>
                <motion.button
                  whileHover={{ scale: 1.1 }}
                  whileTap={{ scale: 0.9 }}
                  onClick={() => {
                    setShowImportDialog(false)
                    setImportSources([])
                    setImportWarnings([])
                    setImportStatus("idle")
                  }}
                  className="glass-hover p-2 rounded-xl focus-ring"
                >
                  <X className="w-5 h-5" />
                </motion.button>
              </div>
              <div className="px-6 pt-4 flex gap-2">
                {(["quotation", "lineItems"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setImportType(mode)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                      importType === mode
                        ? "border-primary/40 text-primary bg-primary/10"
                        : "border-border-subtle text-text-muted hover:text-text-primary"
                    }`}
                  >
                    {mode === "quotation" ? "Import as quotation" : "Add line items"}
                  </button>
                ))}
              </div>

              <div className="p-6 pt-4 overflow-y-auto flex-1">
                {importStatus === "reading" ? (
                  <div className="text-center py-12">
                    <Loader2 className="w-10 h-10 mx-auto text-primary animate-spin mb-4" />
                    <p className="font-medium text-text-primary">Reading equipment & rates...</p>
                    <p className="text-sm text-text-muted mt-1">
                      {importSources.map((source) => source.name).join(", ")}
                    </p>
                  </div>
                ) : importStatus === "error" ? (
                  <div className="space-y-4 text-center py-6">
                    <AlertCircle className="w-14 h-14 mx-auto text-error" />
                    <p className="font-medium text-text-primary">Import Failed</p>
                    <p className="text-sm text-text-muted">
                      {importWarnings.join(" · ") || "Could not read selected file"}
                    </p>
                    <button
                      type="button"
                      onClick={() => setImportStatus("idle")}
                      className="glass-hover px-5 py-2.5 rounded-xl font-medium text-error border border-error/30"
                    >
                      Try Again
                    </button>
                  </div>
                ) : (
                  <div
                    className="glass-hover border-2 border-dashed border-border-subtle rounded-xl p-10 text-center cursor-pointer hover:border-primary/50 transition-colors"
                    onClick={() => {
                      if (window.electronAPI?.showOpenDialog) void handleElectronImportFile()
                      else fileInputRef.current?.click()
                    }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault()
                      const files = Array.from(e.dataTransfer.files || [])
                      if (files.length > 0) {
                        void loadImportSources(files.map((file) => ({ kind: "file" as const, file, name: file.name })))
                      }
                    }}
                  >
                    <Upload className="w-12 h-12 mx-auto text-text-muted mb-4" />
                    <p className="text-text-secondary mb-2">Select equipment list files or drop them here</p>
                    <p className="text-xs text-text-muted">
                      Supports Excel (.xlsx/.xls), CSV, PDF & JSON · Opens interactive preview with AI Smart Parse & Pricebook auto-matching
                    </p>
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Interactive Equipment & Rate Preview Modal */}
      {previewPayload && (
        <ImportPreviewModal
          isOpen={showPreviewModal}
          sources={importSources}
          initialPayload={previewPayload}
          initialMode={importType}
          companies={companies}
          priceBook={priceBook}
          activeCompanyId={matchedCompanyId}
          onClose={() => setShowPreviewModal(false)}
          onCommit={handlePreviewCommit}
        />
      )}

      {/* Document Print / Export Preview Modal */}
      <AnimatePresence>
        {showDocPreview && (
          <QuotationDocumentPreviewModal
            quote={exportableQuote()}
            settings={settings}
            onClose={() => setShowDocPreview(false)}
            onExportPdf={() => void handleExportPDF()}
            onExportExcel={() => void handleExportExcel()}
          />
        )}
      </AnimatePresence>
    </>
  )
}

function QuotationDocumentPreviewModal({
  quote,
  settings,
  onClose,
  onExportPdf,
  onExportExcel,
}: {
  quote: Quotation
  settings: AppSettings
  onClose: () => void
  onExportPdf: () => void
  onExportExcel: () => void
}) {
  const { user, signInWithGoogle, getIdToken } = useGoogleAuth()
  const { addToast } = useStore()
  const [coverDraft, setCoverDraft] = useState<{ subject: string; body: string } | null>(null)
  const [loadingCover, setLoadingCover] = useState(false)

  const handleGenerateCoverEmail = async () => {
    if (loadingCover) return
    let token = await getIdToken()
    if (!token) {
      const signedIn = await signInWithGoogle()
      if (!signedIn) return
      token = await signedIn.getIdToken()
    }
    if (!token) return
    setLoadingCover(true)
    try {
      const res = await requestAIAssist(token, "cover-email", {
        quoteNumber: quote.quoteNumber,
        companyName: quote.client?.company || "",
        attnTo: quote.attnTo || quote.client?.name || "",
        project: quote.project || "",
        location: quote.location || "",
        itemCount: quote.items?.length || 0,
        subtotal: quote.subtotal,
        total: quote.total,
        validityDays: settings.defaults.validityDays,
      })
      if (res.emailSubject || res.emailBody) {
        setCoverDraft({
          subject: res.emailSubject || `Quotation ${quote.quoteNumber}`,
          body: res.emailBody || "",
        })
      }
    } catch (error) {
      addToast({
        type: "error",
        title: "Cover Email Failed",
        message: error instanceof Error ? error.message : "Could not draft cover email",
      })
    } finally {
      setLoadingCover(false)
    }
  }

  const isValve = quote.type === "valve"
  const useWhiteLetterhead =
    isValve || settings.letterhead?.documentFormat === "valve-test"
  const heading = (quote.pdfHeading || "").trim() || defaultPdfHeading(quote.type)
  const displayHeading =
    quote.revised && !/\brevised\b/i.test(heading) ? `${heading} (REVISED)` : heading
  const companyName = (quote.client?.company || quote.client?.name || "").trim() || "Company Name Required"
  const attnTo = (quote.attnTo || quote.client?.name || "").trim()

  const showBanner = settings.letterhead?.showLogo !== false
  const showHeader = showBanner && settings.letterhead?.showHeaderImage !== false
  const showFooter = showBanner && settings.letterhead?.showFooterImage !== false
  const showWatermark = settings.letterhead?.showWatermark !== false
  const wmOpacity = Math.min(0.5, Math.max(0.04, settings.letterhead?.watermarkOpacity ?? 0.1))
  const wmScale = Math.min(1.5, Math.max(0.4, settings.letterhead?.watermarkScale ?? 1))
  const wmPos = settings.letterhead?.watermarkPosition ?? "center"
  const wmPlacementClass =
    wmPos === "top-left"
      ? "items-start justify-start p-10"
      : wmPos === "top-right"
        ? "items-start justify-end p-10"
        : wmPos === "bottom-left"
          ? "items-end justify-start p-10"
          : wmPos === "bottom-right"
            ? "items-end justify-end p-10"
            : "items-center justify-center"

  const customHeader = (settings.letterhead?.headerImage || "").trim()
  const customFooter = (settings.letterhead?.footerImage || "").trim()
  const customWatermark = (settings.letterhead?.watermarkImage || "").trim()
  const sigSrc = signatureSource(quote, settings)

  const totalQty = (quote.items || []).reduce((s, i) => s + (Number(i.quantity) || 0), 0)

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[120] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Quotation Document Preview"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 16 }}
        className="glass-elevated w-full max-w-4xl max-h-[92vh] rounded-2xl border border-border-default shadow-elevated flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-border-subtle flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h3 className="text-base font-semibold text-text-primary">Document Preview</h3>
            <p className="text-xs text-text-muted">
              {useWhiteLetterhead ? "Valve Hydro Test Letterhead" : "UIC Official Navy Format"} · {quote.quoteNumber}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleGenerateCoverEmail()}
              disabled={loadingCover}
              className="glass-hover px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 text-primary border border-primary/25 disabled:opacity-50"
              title={user ? "Draft cover email with Gemini" : "Sign in with Google to draft cover email"}
            >
              {loadingCover ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              AI Cover Email
            </button>
            <button
              type="button"
              onClick={onExportExcel}
              className="glass-hover px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 text-text-primary border border-border-subtle"
            >
              <Download className="w-3.5 h-3.5" />
              Export Excel
            </button>
            <button
              type="button"
              onClick={onExportPdf}
              className="px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 bg-primary text-white hover:bg-primary-hover"
            >
              <FileText className="w-3.5 h-3.5" />
              Export PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              className="glass-hover p-1.5 rounded-lg text-text-muted hover:text-text-primary"
              aria-label="Close preview"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {coverDraft && (
          <div className="px-5 py-3 border-b border-border-subtle bg-primary/5 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-primary flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                {coverDraft.subject}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(`Subject: ${coverDraft.subject}\n\n${coverDraft.body}`)
                    addToast({ type: "success", title: "Copied", message: "Cover email copied to clipboard" })
                  }}
                  className="text-xs font-medium text-primary hover:underline"
                >
                  Copy
                </button>
                <button
                  type="button"
                  onClick={() => setCoverDraft(null)}
                  className="text-xs text-text-muted hover:text-text-primary"
                >
                  Dismiss
                </button>
              </div>
            </div>
            <p className="text-xs text-text-secondary whitespace-pre-line">{coverDraft.body}</p>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-4 md:p-6 bg-slate-900/20">
          <div className="relative mx-auto max-w-[790px] bg-white text-slate-900 rounded-lg shadow-xl overflow-hidden border border-slate-200">
            {/* Watermark Overlay */}
            {showWatermark && (
              <div className={`pointer-events-none absolute inset-0 flex ${wmPlacementClass} z-0`}>
                <img
                  src={customWatermark || "./assets/aistudio/letter_head_UIC_bec4c0c3.png"}
                  alt=""
                  className="max-w-[260px] max-h-[160px] object-contain"
                  style={{ opacity: wmOpacity, transform: `scale(${wmScale})` }}
                />
              </div>
            )}

            {/* Header */}
            {showHeader && (
              <div className="relative z-10">
                {customHeader ? (
                  <div className="px-5 pt-3">
                    <img src={customHeader} alt="Custom letterhead header" className="w-full max-h-24 object-contain" />
                  </div>
                ) : !useWhiteLetterhead ? (
                  <div className="bg-[#1D3B8B] text-white px-6 py-4 flex items-center justify-between gap-4">
                    <div className="text-left">
                      <p className="text-base font-bold tracking-wide">{(settings.company.name || "UNIVERSAL INSPECTION CO. LTD.").toUpperCase()}</p>
                      <p className="text-xs text-slate-200 mt-0.5">CR No. {settings.company.vatNumber || "2055011643"} · {settings.company.website || "www.ui.com.sa"}</p>
                    </div>
                    <p className="text-sm font-bold text-right">الشركة العالمية لخدمات التفتيش المحدودة</p>
                  </div>
                ) : (
                  <div className="px-5 pt-3">
                    <img
                      src="./assets/aistudio/letter_head_UIC_bec4c0c3.png"
                      alt="UIC Letterhead"
                      className="w-full max-h-24 object-contain"
                    />
                  </div>
                )}
              </div>
            )}

            {/* Body */}
            <div className="relative z-10 px-6 py-5 space-y-4 text-xs">
              <div
                className={`py-1.5 px-3 text-center font-bold text-sm ${
                  useWhiteLetterhead
                    ? "bg-slate-200 border border-slate-800 text-slate-900 font-serif"
                    : "bg-[#1D3B8B] text-white"
                }`}
              >
                {displayHeading}
              </div>

              <div className="grid grid-cols-2 gap-3 font-semibold">
                <div className="space-y-1">
                  <p>
                    <span className={useWhiteLetterhead ? "text-red-600" : "text-[#1D3B8B]"}>Attn To: </span>
                    <span>{attnTo || "-"}</span>
                  </p>
                  <p>{companyName}</p>
                  <p>Location: {quote.location || "-"}</p>
                  {quote.project && (
                    <p className={useWhiteLetterhead ? "text-red-600" : "text-[#1D3B8B]"}>
                      Project: {quote.project}
                    </p>
                  )}
                </div>
                <div className="space-y-1 text-right">
                  <p>Ref.: {quote.ref || quote.quoteNumber}</p>
                  <p>Date: {formatDate(quote.date)}</p>
                </div>
              </div>

              <div className="font-semibold leading-relaxed text-slate-800">
                <p>Dear Sir, Thank you very much for your inquiry regarding our services.</p>
                <p className="mt-0.5 font-normal">
                  {quote.introParagraph &&
                  quote.introParagraph.trim() !== "We are pleased to submit our quotation for the following services:"
                    ? quote.introParagraph
                    : "We appreciate the opportunity to assist your esteemed organization and look forward to the possibility of serving your needs with the highest standards of quality and performance."}
                </p>
              </div>

              {/* Table */}
              <div className="overflow-x-auto">
                <table className="w-full border-collapse border border-slate-400 text-xs">
                  <thead>
                    <tr className={useWhiteLetterhead ? "bg-slate-200 text-slate-900" : "bg-[#1D3B8B] text-white"}>
                      <th className="border border-slate-400 px-2 py-1.5 text-center w-10">S No</th>
                      <th className="border border-slate-400 px-2 py-1.5 text-left">Description</th>
                      {isValve && (
                        <>
                          <th className="border border-slate-400 px-2 py-1.5 text-center">SIZE (Inch)</th>
                          <th className="border border-slate-400 px-2 py-1.5 text-center">Class</th>
                        </>
                      )}
                      <th className="border border-slate-400 px-2 py-1.5 text-center w-14">Qty</th>
                      <th className="border border-slate-400 px-2 py-1.5 text-right">
                        Unit Rate (SAR){isValve ? ` ${quote.rateNote || "(Pass or Fail)"}` : ""}
                      </th>
                      <th className="border border-slate-400 px-2 py-1.5 text-right">
                        Amount (SAR){isValve ? ` ${quote.rateNote || "(Pass or Fail)"}` : ""}
                      </th>
                      {isValve && <th className="border border-slate-400 px-2 py-1.5 text-left">Remarks</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {(quote.items || []).map((item, idx) => (
                      <tr key={item.id}>
                        <td className="border border-slate-400 px-2 py-1.5 text-center">{idx + 1}</td>
                        <td className="border border-slate-400 px-2 py-1.5">
                          {item.description}
                          {item.serialNo ? <div className="text-[11px] text-slate-600">S/N: {item.serialNo}</div> : null}
                        </td>
                        {isValve && (
                          <>
                            <td className="border border-slate-400 px-2 py-1.5 text-center">{item.sizeInch || "-"}</td>
                            <td className="border border-slate-400 px-2 py-1.5 text-center">{item.classRating || "-"}</td>
                          </>
                        )}
                        <td className="border border-slate-400 px-2 py-1.5 text-center tabular-nums">{item.quantity}</td>
                        <td className="border border-slate-400 px-2 py-1.5 text-right tabular-nums">{formatNumber(item.rate || 0)}</td>
                        <td className="border border-slate-400 px-2 py-1.5 text-right tabular-nums font-medium">{formatNumber(item.amount || 0)}</td>
                        {isValve && <td className="border border-slate-400 px-2 py-1.5">{item.remarks || ""}</td>}
                      </tr>
                    ))}

                    {!isValve ? (
                      <>
                        <tr className="font-bold">
                          <td className="border border-slate-400 px-2 py-1" />
                          <td className="border border-slate-400 px-2 py-1 text-right text-[#1D3B8B]">REQUESTED TOTAL QUANTITIES</td>
                          <td className="border border-slate-400 px-2 py-1 text-center tabular-nums">{totalQty}</td>
                          <td className="border border-slate-400 px-2 py-1" />
                          <td className="border border-slate-400 px-2 py-1" />
                        </tr>
                        <tr className="font-bold">
                          <td className="border border-slate-400 px-2 py-1" />
                          <td colSpan={3} className="border border-slate-400 px-2 py-1 text-right">Total Amount</td>
                          <td className="border border-slate-400 px-2 py-1 text-right tabular-nums">{formatNumber(quote.subtotal)}</td>
                        </tr>
                        <tr className="font-bold">
                          <td className="border border-slate-400 px-2 py-1" />
                          <td colSpan={3} className="border border-slate-400 px-2 py-1 text-right">Vat Amount {quote.vat || 15}%</td>
                          <td className="border border-slate-400 px-2 py-1 text-right tabular-nums">{formatNumber(quote.tax)}</td>
                        </tr>
                        <tr className="font-bold bg-[#1D3B8B] text-white">
                          <td className="border border-slate-400 px-2 py-1.5" />
                          <td colSpan={3} className="border border-slate-400 px-2 py-1.5 text-right">Net Total Amount</td>
                          <td className="border border-slate-400 px-2 py-1.5 text-right tabular-nums">{formatNumber(quote.total)}</td>
                        </tr>
                      </>
                    ) : (
                      <tr>
                        <td className="border border-slate-400 px-2 py-1.5" />
                        <td colSpan={6} className="border border-slate-400 px-2 py-1.5 text-center font-bold text-red-600">
                          {quote.vatNote || "15% VAT will be added to all invoices"}
                        </td>
                        <td className="border border-slate-400 px-2 py-1.5" />
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Terms / Scope */}
              {isValve ? (
                <div className="space-y-3 text-[11px] leading-relaxed">
                  <div>
                    <p className="font-bold underline mb-1">The above Price is inclusive of the following-UIC SCOPE OF WORK</p>
                    {(quote.scopeOfWork?.length ? quote.scopeOfWork : DEFAULT_SCOPE_OF_WORK).map((line, i) => (
                      <p key={i}>{i + 1}) {line}</p>
                    ))}
                  </div>
                  <div>
                    <p className="font-bold underline mb-1">Provisions by {companyName}:</p>
                    {(quote.clientProvisions?.length ? quote.clientProvisions : DEFAULT_CLIENT_PROVISIONS).map((line, i) => (
                      <p key={i} className={/\bvat\b/i.test(line) ? "text-red-600 font-medium" : ""}>
                        {i + 1}) {line}
                      </p>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-3 text-[11px] leading-relaxed">
                  <div>
                    <p className="font-bold text-[#1D3B8B] border-b border-[#1D3B8B] pb-0.5 mb-1">Terms & Conditions:</p>
                    {numberedLines(quote.terms, DEFAULT_TERMS, 9).map((line, i) => (
                      <p key={i}>{i + 1}) {line}</p>
                    ))}
                  </div>
                  <div>
                    <p className="font-bold text-[#1D3B8B] border-b border-[#1D3B8B] pb-0.5 mb-1">Important Note:</p>
                    {numberedLines(quote.notes, DEFAULT_IMPORTANT_NOTES, 3).map((line, i) => (
                      <p key={i}>{i + 1}) {line}</p>
                    ))}
                  </div>
                  <div>
                    <p className="font-bold text-[#1D3B8B] border-b border-[#1D3B8B] pb-0.5 mb-1">Confidentiality:</p>
                    <p>{CONFIDENTIALITY_NOTE}</p>
                  </div>
                </div>
              )}

              <div className="pt-2 space-y-1 text-[11px]">
                <p className="whitespace-pre-line">{quote.closingNote || CLOSING_NOTE}</p>
                <p className="font-bold pt-1">
                  {useWhiteLetterhead ? "With Thanks & Best Regards," : "Thanks & Best Regards,"}
                </p>
                {signatureEnabled(quote, settings) && (
                  <div className="pt-2 space-y-0.5">
                    {sigSrc && (
                      <img src={sigSrc} alt="Signature" className="h-12 object-contain" />
                    )}
                    <p className="font-bold">{signatureName(quote, settings)}</p>
                    {signatureDesignation(quote, settings) && (
                      <p className="text-slate-600">{signatureDesignation(quote, settings)}</p>
                    )}
                    <p className="text-slate-600">{settings.company.name}</p>
                  </div>
                )}
              </div>
            </div>

            {/* Footer */}
            {showFooter && (
              <div className="relative z-10">
                {customFooter ? (
                  <div className="px-5 pb-3">
                    <img src={customFooter} alt="Custom letterhead footer" className="w-full max-h-20 object-contain" />
                  </div>
                ) : !useWhiteLetterhead ? (
                  <div className="bg-[#1D3B8B] text-white px-6 py-2.5 flex items-center justify-between text-[11px]">
                    <span>{settings.company.address || "P.O. Box No. 2072, Jubail 31951, K.S.A."}</span>
                    <span>{settings.company.website || "www.ui.com.sa"}</span>
                  </div>
                ) : (
                  <div className="px-5 pb-3">
                    <img
                      src="./assets/aistudio/letter_foot_UIC_8f7778cc.png"
                      alt="UIC Footer"
                      className="w-full max-h-16 object-contain"
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </motion.div>
    </motion.div>
  )
}

