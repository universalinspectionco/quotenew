"use client"

import { motion, AnimatePresence } from 'motion/react'
import { useState, useRef, useEffect } from 'react'
import {
  Sparkles,
  Plus,
  Check,
  Loader2,
  Zap,
  Brain,
  MessageSquare,
  LogIn,
} from 'lucide-react'
import { useStore } from '@/services/store'
import { useGoogleAuth } from '@/hooks/useGoogleAuth'
import { requestAIQuote } from '@/services/aiClient'
import { generateId } from '@/utils/formatters'
import { defaultPdfHeading, DEFAULT_CLIENT_PROVISIONS, DEFAULT_SCOPE_OF_WORK } from '@/utils/uicFormats'
import type { AIQuoteResponse } from '@/types'

const examplePrompts = [
  'Create a standard quotation for pressure gauge and transmitter calibration services',
  'Generate a valve hydro test quotation for oil & gas pipeline project (2" to 12" Class 150/300)',
  'Quote for annual inspection and certification of lifting gear and pressure vessels',
  'Create quotation for safety relief valve (PSV) testing and calibration for a refinery',
  'Generate a quotation for hydrostatic piping and flange testing services',
]

export function AIQuoteStudio() {
  const {
    settings,
    addQuotation,
    aiQuoteResponse,
    setAIQuoteResponse,
    addToast,
    nextQuoteNumber,
    setSelectedQuote,
    setView,
  } = useStore()
  const { user, signingIn, signInWithGoogle, getIdToken } = useGoogleAuth()
  const [prompt, setPrompt] = useState('')
  const [preferredType, setPreferredType] = useState<'auto' | 'standard' | 'valve'>('auto')
  const [isGenerating, setIsGenerating] = useState(false)
  const [history, setHistory] = useState<
    Array<{ id: string; prompt: string; response: (AIQuoteResponse & { error?: string }) | null; timestamp: Date }>
  >([])
  const [selectedExample, setSelectedExample] = useState<string | null>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [history, aiQuoteResponse])

  const handleGenerate = async () => {
    if (!prompt.trim() || isGenerating) return

    let token = await getIdToken()
    if (!token) {
      const signedIn = await signInWithGoogle()
      if (!signedIn) return
      token = await signedIn.getIdToken()
    }
    if (!token) return

    const currentPrompt = prompt.trim()
    const historyId = generateId()
    setPrompt('')
    setIsGenerating(true)

    setHistory((prev) => [
      ...prev,
      { id: historyId, prompt: currentPrompt, response: null, timestamp: new Date() },
    ])

    try {
      const response = await requestAIQuote(token, {
        prompt: currentPrompt,
        quoteType: preferredType === 'auto' ? undefined : preferredType,
      })
      setHistory((prev) =>
        prev.map((h) => (h.id === historyId ? { ...h, response } : h)),
      )
      setAIQuoteResponse(response)
      addToast({
        type: 'success',
        title: 'AI Generated',
        message: `Created ${response.items?.length || 0} line items (Gemini Auto)`,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to generate quotation'
      setHistory((prev) =>
        prev.map((h) =>
          h.id === historyId
            ? { ...h, response: { items: [], confidence: 0, error: message } }
            : h,
        ),
      )
      addToast({
        type: 'error',
        title: 'Generation Failed',
        message,
      })
    } finally {
      setIsGenerating(false)
    }
  }

  const applyAIResponse = () => {
    if (!aiQuoteResponse) return

    const vatRate = settings.defaults.taxRate || 15
    const quoteType = aiQuoteResponse.quoteType === 'valve' ? 'valve' : 'standard'
    const items = (aiQuoteResponse.items || []).map((item, idx) => {
      const quantity = Number(item.quantity) || 1
      const rate = Number(item.rate) || 0
      const amount = Math.round((quantity * rate + Number.EPSILON) * 100) / 100
      return {
        id: generateId(),
        sNo: idx + 1,
        description: item.description,
        quantity,
        unit: item.unit || 'PCS',
        rate,
        amount,
        taxRate: vatRate,
        taxAmount: Math.round(((amount * vatRate) / 100 + Number.EPSILON) * 100) / 100,
        sizeInch: item.sizeInch || '',
        classRating: item.classRating || '',
        remarks: item.remarks || '',
        rateSource: 'manual' as const,
      }
    })

    const subtotal = Math.round((items.reduce((sum, item) => sum + item.amount, 0) + Number.EPSILON) * 100) / 100
    const tax = Math.round(((subtotal * vatRate) / 100 + Number.EPSILON) * 100) / 100
    const id = generateId()

    addQuotation({
      id,
      type: quoteType,
      pdfHeading: defaultPdfHeading(quoteType),
      quoteNumber: nextQuoteNumber(),
      date: new Date().toISOString().split('T')[0],
      client: {
        id: '',
        name: '',
        email: '',
        phone: '',
        address: '',
        vatNumber: '',
        company: '',
        contactPerson: '',
      },
      items,
      notes: aiQuoteResponse.notes || '',
      terms: aiQuoteResponse.terms || settings.defaults.paymentTerms,
      subtotal,
      tax,
      total: Math.round((subtotal + tax + Number.EPSILON) * 100) / 100,
      status: 'draft',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      serialNumber: '',
      annexurePages: [],
      title: aiQuoteResponse.title || (quoteType === 'valve' ? 'Hydro Test Services' : 'Inspection Services'),
      attnTo: '',
      ref: '',
      poNumber: '',
      location: '',
      project: aiQuoteResponse.project || '',
      introParagraph: 'We are pleased to submit our quotation for the following services:',
      vatNote: '15% VAT will be charged extra as per KSA regulations.',
      scopeOfWork:
        Array.isArray(aiQuoteResponse.scopeOfWork) && aiQuoteResponse.scopeOfWork.length > 0
          ? aiQuoteResponse.scopeOfWork
          : [...DEFAULT_SCOPE_OF_WORK],
      clientProvisions: [...DEFAULT_CLIENT_PROVISIONS],
      closingNote:
        'We hope that our proposal, terms, and conditions are very genuine & meeting your requirements.\nPlease issue the Purchase Order and arrange for the schedule to perform the services.',
      statusTracking: 'Draft',
      via: 'Email',
      clientCode: '',
      svc: quoteType === 'valve' ? 'Valve Test' : 'Inspection',
      dept: '',
      spDept: '',
      showRm: false,
      signatureOption: 'none',
      sub: '',
      revised: false,
      rateNote: quoteType === 'valve' ? '(Pass or Fail)' : '',
      showTot: false,
      delivery: '',
      service: '',
      intro: '',
      vat: vatRate,
      closing: '',
      sign: false,
      isNew: false,
    })

    setAIQuoteResponse(null)
    setSelectedQuote(id)
    setView('editor')
    addToast({
      type: 'success',
      title: 'Draft Quotation Created',
      message: 'Opened in Quote Editor — add Company Name before exporting',
    })
  }

  return (
    <div className="h-full flex flex-col animate-in">
      <motion.div
        initial={{ opacity: 0, y: -20 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6"
      >
        <div>
          <h1 className="text-2xl md:text-3xl font-bold bg-gradient-to-r from-text-primary to-text-secondary bg-clip-text text-transparent">
            AI Quote Studio
          </h1>
          <p className="text-text-muted mt-1">
            Draft UIC quotations with Gemini AI through your Google account
          </p>
        </div>
        <div className="flex items-center gap-2">
          {user ? (
            <div className="glass-hover px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-2 text-primary border border-primary/25">
              <Zap className="w-4 h-4" />
              <span>Gemini Auto · {user.email}</span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void signInWithGoogle()}
              disabled={signingIn}
              className="p-2 rounded-xl bg-primary text-white hover:bg-primary-hover disabled:opacity-60"
              title={signingIn ? 'Signing in...' : 'Sign in with Google to use Gemini'}
              aria-label={signingIn ? 'Signing in' : 'Sign in with Google to use Gemini'}
            >
              <LogIn className="w-4 h-4" />
            </button>
          )}
        </div>
      </motion.div>

      <div className="flex-1 flex flex-col lg:flex-row overflow-hidden rounded-2xl border border-border-subtle">
        <motion.div
          initial={{ opacity: 0, x: -20 }}
          animate={{ opacity: 1, x: 0 }}
          className="w-full lg:w-1/2 glass-elevated border-b lg:border-b-0 lg:border-r border-border-subtle flex flex-col overflow-y-auto"
        >
          <div className="p-4 border-b border-border-subtle flex items-center justify-between gap-2">
            <h3 className="font-semibold text-text-primary flex items-center gap-2">
              <Brain className="w-5 h-5" />
              Generate Quotation
            </h3>
            <div className="flex items-center gap-1">
              {(['auto', 'standard', 'valve'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setPreferredType(t)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                    preferredType === t
                      ? 'bg-primary text-white'
                      : 'glass-hover text-text-secondary'
                  }`}
                >
                  {t === 'auto' ? 'Auto' : t === 'valve' ? 'Valve' : 'Standard'}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 flex flex-col p-4">
            <div className="mb-5">
              <label className="block text-sm font-medium text-text-secondary mb-2">
                Describe what you need
              </label>
              <textarea
                value={prompt}
                onChange={(e) => {
                  setPrompt(e.target.value)
                  setSelectedExample(null)
                }}
                placeholder="e.g., Hydrostatic test quotation for 40 gate and ball valves (2 inch to 10 inch Class 150/300) at Jubail plant..."
                rows={4}
                className="w-full glass-hover px-4 py-3 rounded-xl text-sm focus-ring bg-bg-secondary/60 border border-border-subtle resize-none"
              />
              <p className="text-xs text-text-muted mt-2">
                Include equipment types, sizes/classes, quantities, or site requirements.
              </p>
            </div>

            <div className="mb-5">
              <label className="block text-sm font-medium text-text-secondary mb-2">
                Quick Examples
              </label>
              <div className="flex flex-wrap gap-2">
                {examplePrompts.map((ex, i) => (
                  <motion.button
                    key={i}
                    whileHover={{ scale: 1.02 }}
                    whileTap={{ scale: 0.98 }}
                    onClick={() => {
                      setPrompt(ex)
                      setSelectedExample(ex)
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium text-left transition-all ${
                      selectedExample === ex
                        ? 'bg-primary text-white shadow-glow'
                        : 'glass-hover text-text-secondary'
                    }`}
                  >
                    {ex}
                  </motion.button>
                ))}
              </div>
            </div>

            <motion.button
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              onClick={() => void handleGenerate()}
              disabled={!prompt.trim() || isGenerating}
              className="self-start p-2.5 rounded-xl bg-primary text-white hover:bg-primary-hover disabled:opacity-50 disabled:cursor-not-allowed"
              title={user ? 'Generate quotation with Gemini' : 'Sign in with Google and generate with Gemini'}
              aria-label={user ? 'Generate quotation with Gemini' : 'Sign in with Google and generate with Gemini'}
            >
              {isGenerating ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <Sparkles className="w-5 h-5" />
              )}
            </motion.button>

            {aiQuoteResponse && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className="mt-5 p-4 glass-hover rounded-xl border border-primary/30 bg-primary/10"
              >
                <div className="flex items-center justify-between mb-2">
                  <h4 className="font-semibold text-text-primary flex items-center gap-2">
                    <Check className="w-4 h-4 text-success" />
                    Generated {aiQuoteResponse.items.length} Items (
                    {aiQuoteResponse.quoteType === 'valve' ? 'Valve' : 'Standard'})
                  </h4>
                  <span className="text-xs font-medium px-2 py-0.5 rounded-md bg-success/20 text-success">
                    {aiQuoteResponse.confidence}% Confidence
                  </span>
                </div>
                <p className="text-xs text-text-muted mb-3">{aiQuoteResponse.notes}</p>
                <motion.button
                  whileHover={{ scale: 1.05 }}
                  whileTap={{ scale: 0.95 }}
                  onClick={applyAIResponse}
                  className="p-2 rounded-lg bg-primary text-white hover:bg-primary-hover"
                  title="Open generated quotation as a draft in Quote Editor"
                  aria-label="Open generated quotation as a draft in Quote Editor"
                >
                  <Plus className="w-4 h-4" />
                </motion.button>
              </motion.div>
            )}
          </div>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, x: 20 }}
          animate={{ opacity: 1, x: 0 }}
          className="w-full lg:w-1/2 flex flex-col overflow-hidden"
        >
          <div className="p-4 border-b border-border-subtle">
            <h3 className="font-semibold text-text-primary flex items-center gap-2">
              <MessageSquare className="w-5 h-5" />
              Generation History
            </h3>
          </div>

          <div className="flex-1 overflow-y-auto p-4">
            <AnimatePresence mode="popLayout">
              {history.length > 0 ? (
                history
                  .slice()
                  .reverse()
                  .map((entry, index) => (
                    <motion.div
                      key={entry.id}
                      initial={{ opacity: 0, y: 20 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -20 }}
                      transition={{ delay: index * 0.03 }}
                      className="glass-hover p-4 rounded-xl border border-border-subtle mb-3"
                    >
                      <div className="flex items-start justify-between gap-4 mb-3">
                        <div className="flex-1 min-w-0">
                          <p className="font-medium text-text-primary mb-1">{entry.prompt}</p>
                          <p className="text-xs text-text-muted">{entry.timestamp.toLocaleString()}</p>
                        </div>
                        <div className="flex items-center gap-1">
                          {entry.response && !entry.response.error && (
                            <span className="text-xs font-medium px-2 py-0.5 rounded-md bg-success/20 text-success">
                              {entry.response.items.length} items
                            </span>
                          )}
                          {entry.response?.error && (
                            <span className="text-xs font-medium px-2 py-0.5 rounded-md bg-error/20 text-error">
                              Failed
                            </span>
                          )}
                        </div>
                      </div>
                      {entry.response && !entry.response.error && (
                        <div className="space-y-1.5 max-h-44 overflow-y-auto">
                          {entry.response.items.slice(0, 5).map((item, i) => (
                            <div
                              key={i}
                              className="flex items-center justify-between text-xs p-2 glass rounded-lg gap-2"
                            >
                              <span className="text-text-secondary truncate flex-1">
                                {item.description}
                              </span>
                              <span className="text-text-primary font-mono shrink-0">
                                {item.quantity} × {item.unit} @ {item.rate} SAR
                              </span>
                            </div>
                          ))}
                          {entry.response.items.length > 5 && (
                            <p className="text-xs text-text-muted text-center">
                              + {entry.response.items.length - 5} more items
                            </p>
                          )}
                        </div>
                      )}
                      {entry.response?.error && (
                        <p className="text-sm text-error">{entry.response.error}</p>
                      )}
                    </motion.div>
                  ))
              ) : (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  className="h-full flex flex-col items-center justify-center text-center text-text-muted"
                >
                  <Brain className="w-16 h-16 opacity-20 mb-4" />
                  <h4 className="text-lg font-medium text-text-secondary mb-2">
                    No generation history yet
                  </h4>
                  <p className="text-sm max-w-sm">
                    Sign in with Google and describe a quotation on the left to generate real SAR line items with Gemini.
                  </p>
                </motion.div>
              )}
            </AnimatePresence>
            <div ref={messagesEndRef} />
          </div>
        </motion.div>
      </div>
    </div>
  )
}