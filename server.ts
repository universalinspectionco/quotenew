import 'dotenv/config'
import express from 'express'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { GoogleGenAI, Type } from '@google/genai'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT) || 3000
const IS_PROD = process.env.NODE_ENV === 'production'

const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'

function loadFirebaseProjectId(): string {
  try {
    const raw = fs.readFileSync(path.resolve(__dirname, 'firebase-applet-config.json'), 'utf8')
    const parsed = JSON.parse(raw) as { projectId?: string }
    return typeof parsed.projectId === 'string' ? parsed.projectId : ''
  } catch {
    return ''
  }
}

const FIREBASE_PROJECT_ID = loadFirebaseProjectId()

let cachedCerts: Record<string, string> = {}
let cachedCertsExpiresAt = 0

async function getFirebasePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now()
  if (!forceRefresh && Object.keys(cachedCerts).length > 0 && now < cachedCertsExpiresAt) {
    return cachedCerts
  }
  const response = await fetch(FIREBASE_CERTS_URL)
  if (!response.ok) {
    throw new Error(`Could not fetch Google auth certificates (${response.status})`)
  }
  const cacheControl = response.headers.get('cache-control') || ''
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i)
  const ttlMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 3600 * 1000
  cachedCerts = (await response.json()) as Record<string, string>
  cachedCertsExpiresAt = now + ttlMs
  return cachedCerts
}

function decodeBase64Url(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  return Buffer.from(padded, 'base64')
}

interface VerifiedGoogleUser {
  uid: string
  email: string
  name?: string
}

async function verifyFirebaseIdToken(authHeader?: string): Promise<VerifiedGoogleUser> {
  if (!FIREBASE_PROJECT_ID) {
    throw new Error('Firebase project configuration is missing on server.')
  }
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new Error('Sign in with Google to use AI features.')
  }
  const token = authHeader.slice(7).trim()
  const segments = token.split('.')
  if (segments.length !== 3) {
    throw new Error('Invalid authentication token format.')
  }
  const [headerB64, payloadB64, signatureB64] = segments
  const header = JSON.parse(decodeBase64Url(headerB64).toString('utf8')) as {
    alg?: string
    kid?: string
  }
  const payload = JSON.parse(decodeBase64Url(payloadB64).toString('utf8')) as {
    aud?: string
    iss?: string
    sub?: string
    exp?: number
    iat?: number
    email?: string
    email_verified?: boolean
    name?: string
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported authentication token algorithm.')
  }

  let certs = await getFirebasePublicCerts(false)
  let pem = certs[header.kid]
  if (!pem) {
    certs = await getFirebasePublicCerts(true)
    pem = certs[header.kid]
  }
  if (!pem) {
    throw new Error('Authentication signing key not recognized.')
  }

  const verifier = crypto.createVerify('RSA-SHA256')
  verifier.update(`${headerB64}.${payloadB64}`)
  verifier.end()
  const signature = decodeBase64Url(signatureB64)
  if (!verifier.verify(pem, signature)) {
    throw new Error('Invalid Google authentication signature.')
  }

  const nowSec = Math.floor(Date.now() / 1000)
  const expectedIssuer = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`
  if (payload.aud !== FIREBASE_PROJECT_ID || payload.iss !== expectedIssuer) {
    throw new Error('Token audience or issuer mismatch.')
  }
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new Error('Missing user subject in token.')
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec - 30) {
    throw new Error('Your Google session expired. Please sign in again.')
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Token issued-at timestamp is invalid.')
  }
  if (!payload.email || payload.email_verified !== true) {
    throw new Error('A verified Google email account is required.')
  }

  return {
    uid: payload.sub,
    email: payload.email,
    name: payload.name,
  }
}

const EQUIPMENT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    companyName: {
      type: Type.STRING,
      description: 'Client or company name inferred from header or cleaned filename.',
    },
    attnTo: {
      type: Type.STRING,
      description: 'Optional recipient contact person name (Attn To), empty if not present.',
    },
    ref: {
      type: Type.STRING,
      description: 'Quotation or enquiry reference number if present.',
    },
    date: {
      type: Type.STRING,
      description: 'Document date in YYYY-MM-DD format if present.',
    },
    location: {
      type: Type.STRING,
      description: 'Site or delivery location if present.',
    },
    project: {
      type: Type.STRING,
      description: 'Project title or description if present.',
    },
    quoteType: {
      type: Type.STRING,
      description: 'Either "valve" (hydro test / valves with size & class) or "standard".',
    },
    items: {
      type: Type.ARRAY,
      description: 'Every equipment, instrument, valve, or service line item found in the document.',
      items: {
        type: Type.OBJECT,
        properties: {
          sNo: { type: Type.NUMBER, description: 'Serial/line number from the table.' },
          description: { type: Type.STRING, description: 'Full equipment or service description.' },
          quantity: { type: Type.NUMBER, description: 'Quantity (default 1 if omitted).' },
          unit: { type: Type.STRING, description: 'Unit of measure such as PCS, SET, LOT, EA, HR.' },
          rate: {
            type: Type.NUMBER,
            description: 'Unit rate / unit price in SAR if listed in the document; 0 if no price is listed.',
          },
          hasFileRate: {
            type: Type.BOOLEAN,
            description: 'True if an explicit unit rate or price was extracted from the file.',
          },
          amount: {
            type: Type.NUMBER,
            description: 'Line total amount if listed, otherwise quantity * rate.',
          },
          sizeInch: { type: Type.STRING, description: 'Valve/pipe size e.g. 2", 4", 12" if present.' },
          classRating: { type: Type.STRING, description: 'Pressure class e.g. Class 150, 300# if present.' },
          serialNo: { type: Type.STRING, description: 'Equipment serial number (S/N) if present.' },
          remarks: { type: Type.STRING, description: 'Remarks or notes for the line item if present.' },
          category: { type: Type.STRING, description: 'Category such as Valves, Instruments, Electrical, Calibration, Mechanical, Other.' },
          companyName: { type: Type.STRING, description: 'Row-level company name if multi-company table.' },
        },
        required: ['description', 'quantity', 'rate', 'hasFileRate'],
      },
    },
    warnings: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Any ambiguities or notes found while reading the file.',
    },
  },
  required: ['companyName', 'quoteType', 'items'],
}

const AI_QUOTE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING, description: 'Concise quotation heading/title.' },
    project: { type: Type.STRING, description: 'Project summary inferred from prompt.' },
    quoteType: { type: Type.STRING, description: 'Either "standard" or "valve".' },
    items: {
      type: Type.ARRAY,
      description: 'Realistic inspection, calibration, or valve hydro-testing line items priced in SAR.',
      items: {
        type: Type.OBJECT,
        properties: {
          description: { type: Type.STRING },
          quantity: { type: Type.NUMBER },
          unit: { type: Type.STRING },
          rate: { type: Type.NUMBER },
          sizeInch: { type: Type.STRING },
          classRating: { type: Type.STRING },
          remarks: { type: Type.STRING },
        },
        required: ['description', 'quantity', 'unit', 'rate'],
      },
    },
    scopeOfWork: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '4 to 6 concise scope-of-work bullet points.',
    },
    notes: { type: Type.STRING, description: 'Concise inspection notes.' },
    terms: { type: Type.STRING, description: 'Payment and validity terms.' },
    confidence: { type: Type.NUMBER, description: 'Confidence score between 75 and 98.' },
  },
  required: ['quoteType', 'items', 'notes', 'terms', 'confidence'],
}

const AI_ASSIST_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    introParagraph: { type: Type.STRING },
    scopeOfWork: { type: Type.ARRAY, items: { type: Type.STRING } },
    clientProvisions: { type: Type.ARRAY, items: { type: Type.STRING } },
    notes: { type: Type.STRING },
    rateSuggestions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          index: { type: Type.NUMBER },
          rate: { type: Type.NUMBER },
          reason: { type: Type.STRING },
        },
        required: ['index', 'rate'],
      },
    },
    emailSubject: { type: Type.STRING },
    emailBody: { type: Type.STRING },
  },
}

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) return null
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  })
}

const DEPRECATED_OR_UNSUPPORTED_MODEL_RE =
  /^(?:models\/)?(?:gemini-1\.5|gemini-2\.0|gemini-pro|gemini-1\.0)/i

// Paid-key-only models per Gemini API guidelines (not included in default free auto pool unless explicitly configured)
const PAID_KEY_ONLY_MODELS = new Set([
  'gemini-4-carbon',
  'gemini-4-neon',
  'gemini-4-argon',
])

const NON_TEXT_GENERATION_RE =
  /(?:image|imagen|veo|omni|genie|lyria|transcribe|tts|live|embedding|decision)/i

type GeminiTaskComplexity = 'light' | 'standard' | 'multimodal'

function normalizeModelName(name: string): string {
  return name.replace(/^models\//i, '').trim()
}

function isUsableAutoModel(modelName: string, allowExplicitPaid = false): boolean {
  const clean = normalizeModelName(modelName)
  if (!clean) return false
  if (DEPRECATED_OR_UNSUPPORTED_MODEL_RE.test(clean)) return false
  if (NON_TEXT_GENERATION_RE.test(clean)) return false
  if (!allowExplicitPaid && PAID_KEY_ONLY_MODELS.has(clean.toLowerCase())) return false
  return clean.toLowerCase().startsWith('gemini')
}

function buildAutoCandidatePool(
  complexity: GeminiTaskComplexity,
  requestedModel?: string,
): string[] {
  const candidates: string[] = []
  const envModel = typeof process.env.GEMINI_MODEL === 'string'
    ? normalizeModelName(process.env.GEMINI_MODEL)
    : ''

  if (requestedModel && requestedModel !== 'auto' && isUsableAutoModel(requestedModel, true)) {
    candidates.push(normalizeModelName(requestedModel))
  }
  if (envModel && isUsableAutoModel(envModel, true)) {
    candidates.push(envModel)
  }

  // Task-based Auto Mode routing across active Gemini text/multimodal models
  const orderedDefaults =
    complexity === 'light'
      ? ['gemini-3.1-flash-lite', 'gemini-4-hydrogen']
      : ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']

  for (const m of orderedDefaults) {
    if (!candidates.includes(m)) candidates.push(m)
  }
  return Array.from(new Set(candidates))
}

async function discoverLiveGeminiModels(ai: GoogleGenAI): Promise<string[]> {
  try {
    const pager = await ai.models.list()
    const discovered: string[] = []
    for await (const model of pager) {
      const rawName = typeof model?.name === 'string' ? model.name : ''
      const clean = normalizeModelName(rawName)
      const actions = Array.isArray((model as { supportedActions?: unknown }).supportedActions)
        ? ((model as { supportedActions?: string[] }).supportedActions || [])
        : []
      const supportsGenerate =
        actions.length === 0 || actions.some((a) => /generateContent/i.test(String(a)))
      if (supportsGenerate && isUsableAutoModel(clean, false)) {
        discovered.push(clean)
      }
      if (discovered.length >= 12) break
    }
    return discovered
  } catch {
    return []
  }
}

function isRetryableModelError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || '')
  return /\b(404|429|500|502|503)\b|not found|not supported|quota|rate limit|overloaded|unavailable/i.test(
    message,
  )
}

async function generateWithGeminiAuto(
  ai: GoogleGenAI,
  options: {
    complexity: GeminiTaskComplexity
    requestedModel?: string
    contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents']
    config: Parameters<GoogleGenAI['models']['generateContent']>[0]['config']
  },
) {
  const candidates = buildAutoCandidatePool(options.complexity, options.requestedModel)
  let lastError: unknown = null

  for (const model of candidates) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: options.contents,
        config: options.config,
      })
      return { response, modelUsed: model, mode: 'auto' as const }
    } catch (err) {
      lastError = err
      if (!isRetryableModelError(err)) throw err
    }
  }

  // Dynamic model discovery fallback if initial auto candidates fail or are unavailable
  const discovered = await discoverLiveGeminiModels(ai)
  for (const model of discovered) {
    if (candidates.includes(model)) continue
    try {
      const response = await ai.models.generateContent({
        model,
        contents: options.contents,
        config: options.config,
      })
      return { response, modelUsed: model, mode: 'auto' as const }
    } catch (err) {
      lastError = err
      if (!isRetryableModelError(err)) throw err
    }
  }

  throw lastError instanceof Error ? lastError : new Error('All auto-routed Gemini models failed.')
}

async function startServer() {
  const app = express()
  app.use(express.json({ limit: '25mb' }))

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      aiConfigured: Boolean(process.env.GEMINI_API_KEY),
      aiMode: 'auto',
      authConfigured: Boolean(FIREBASE_PROJECT_ID),
    })
  })

  app.post('/api/parse-equipment', async (req, res) => {
    const ai = getAiClient()
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured. Configure it in Settings > Secrets to use AI parsing.',
      })
      return
    }

    const {
      fileName = 'equipment-list',
      mimeType,
      fileBase64,
      extractedText,
      mode = 'quotation',
    } = (req.body || {}) as {
      fileName?: string
      mimeType?: string
      fileBase64?: string
      extractedText?: string
      mode?: 'quotation' | 'pricebook'
    }

    if (!fileBase64 && (!extractedText || !String(extractedText).trim())) {
      res.status(400).json({ error: 'No file content was provided to parse.' })
      return
    }

    const systemInstruction = [
      'You are an expert industrial inspection, calibration, and valve hydro-testing document parser for Universal Inspection Co. Ltd. (UIC).',
      'Your job is to extract EVERY valid equipment/service line item and accurate unit price/rate from messy Excel, CSV, or PDF files.',
      'Rules:',
      '1. Never discard valid equipment rows just because they start with a number (e.g. "1) Pressure Gauge"), contain codes, or lack a price.',
      '2. Extract unit prices/rates accurately even when column headers span multiple lines (e.g. "Unite Rate in SR / (Pass or Fail)") or include currency text ("SAR 350.00", "350/-"). If only Amount and Qty are given, compute rate = Amount / Qty.',
      '3. Set hasFileRate = true ONLY when a unit rate or price actually exists in the source; if price is blank or missing, set rate = 0 and hasFileRate = false.',
      '4. Never use "Universal Inspection Co. Ltd." or "UIC" (the vendor letterhead) as companyName. Use the client/customer company from the filename (stripping leading job numbers, underscores, and extensions) or explicit client header.',
      '5. Ignore Terms & Conditions, Confidential notes, Important Notes, page footers, and subtotal/VAT summary rows.',
      mode === 'pricebook'
        ? '6. If multiple sheets or sections belong to different companies, populate companyName on each item accordingly.'
        : '6. Set quoteType to "valve" if items have valve sizes (Inch), pressure classes (# / Class), or hydro test references; otherwise "standard".',
    ].join('\n')

    const promptText = [
      `Source filename: ${fileName}`,
      `Import mode: ${mode}`,
      extractedText ? `\nExtracted document content:\n${String(extractedText).slice(0, 120000)}` : '',
    ]
      .filter(Boolean)
      .join('\n')

    try {
      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = []
      if (fileBase64 && mimeType) {
        parts.push({
          inlineData: {
            mimeType,
            data: fileBase64,
          },
        })
      }
      parts.push({ text: promptText })

      const { response, modelUsed, mode: aiMode } = await generateWithGeminiAuto(ai, {
        complexity: fileBase64 ? 'multimodal' : 'standard',
        contents: { parts },
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: EQUIPMENT_RESPONSE_SCHEMA,
        },
      })

      const rawText = (response.text ?? '{}').trim()
      const parsed = JSON.parse(rawText)
      res.json({
        ...parsed,
        usedAI: true,
        mode: aiMode,
        modelUsed,
      })
    } catch (error) {
      console.error('[AI Parse Error]', error)
      const message = error instanceof Error ? error.message : 'AI parsing failed'
      res.status(502).json({ error: message })
    }
  })

  app.post('/api/ai-quote', async (req, res) => {
    let googleUser: VerifiedGoogleUser
    try {
      googleUser = await verifyFirebaseIdToken(req.headers.authorization)
    } catch (authError) {
      res.status(401).json({
        error: authError instanceof Error ? authError.message : 'Google authentication required.',
      })
      return
    }

    const ai = getAiClient()
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the server.',
      })
      return
    }

    const { prompt, quoteType, modelMode } = (req.body || {}) as {
      prompt?: string
      quoteType?: 'standard' | 'valve'
      modelMode?: string
    }
    const cleanPrompt = typeof prompt === 'string' ? prompt.trim() : ''
    if (cleanPrompt.length < 3 || cleanPrompt.length > 4000) {
      res.status(400).json({ error: 'Provide a quotation description between 3 and 4000 characters.' })
      return
    }

    try {
      const { response, modelUsed, mode: aiMode } = await generateWithGeminiAuto(ai, {
        complexity: 'standard',
        requestedModel: modelMode,
        contents: [
          `Requested by signed-in UIC user: ${googleUser.email}`,
          quoteType ? `Preferred quotation type: ${quoteType}` : '',
          `Quotation brief:\n${cleanPrompt}`,
        ]
          .filter(Boolean)
          .join('\n\n'),
        config: {
          systemInstruction: [
            'You are a senior quotation engineer at Universal Inspection Co. Ltd. (UIC) in Jubail, Saudi Arabia.',
            'Generate realistic, industry-accurate industrial inspection, NDT, calibration, or valve hydro-testing quotation line items in SAR.',
            'For valve / hydro test requests, set quoteType to "valve" and include realistic sizeInch (e.g. 2", 4", 8") and classRating (e.g. 150, 300, 600).',
            'Keep descriptions crisp, technical, and ready for a formal KSA commercial proposal.',
          ].join('\n'),
          responseMimeType: 'application/json',
          responseSchema: AI_QUOTE_SCHEMA,
        },
      })

      const parsed = JSON.parse((response.text ?? '{}').trim())
      res.json({
        ...parsed,
        mode: aiMode,
        modelUsed,
      })
    } catch (error) {
      console.error('[AI Quote Error]', error)
      res.status(502).json({
        error: error instanceof Error ? error.message : 'Failed to generate quotation with Gemini.',
      })
    }
  })

  app.post('/api/ai-assist', async (req, res) => {
    let googleUser: VerifiedGoogleUser
    try {
      googleUser = await verifyFirebaseIdToken(req.headers.authorization)
    } catch (authError) {
      res.status(401).json({
        error: authError instanceof Error ? authError.message : 'Google authentication required.',
      })
      return
    }

    const ai = getAiClient()
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the server.',
      })
      return
    }

    const { action, context, modelMode } = (req.body || {}) as {
      action?: 'polish-intro' | 'suggest-scope' | 'polish-notes' | 'fill-rates' | 'cover-email'
      context?: Record<string, unknown>
      modelMode?: string
    }

    const allowedActions = new Set([
      'polish-intro',
      'suggest-scope',
      'polish-notes',
      'fill-rates',
      'cover-email',
    ])
    if (!action || !allowedActions.has(action)) {
      res.status(400).json({ error: 'Unsupported AI assist action.' })
      return
    }

    const serializedContext = JSON.stringify(context ?? {}).slice(0, 18000)

    const actionPrompts: Record<string, string> = {
      'polish-intro':
        'Write a crisp, formal 2-sentence introductoryParagraph for a UIC commercial quotation matching the client company, project, location, and service type.',
      'suggest-scope':
        'Return tailored scopeOfWork (4 to 6 concise operational steps for UIC) and clientProvisions (5 to 7 concise site/safety provisions by the client) matching the quoted items and location.',
      'polish-notes':
        'Clean and organize the raw inspection notes into clear, concise numbered clauses in `notes` suitable for a formal Saudi industrial inspection quotation.',
      'fill-rates':
        'For any line item in `items` with rate <= 0, suggest a realistic Saudi industrial inspection/calibration/valve testing unit rate in SAR inside `rateSuggestions` (preserving each item `index`). Do not include items that already have rate > 0.',
      'cover-email':
        'Draft a brief, polite commercial cover email (`emailSubject` and `emailBody`) to send this quotation to the client, referencing quoteNumber, companyName, total SAR (including 15% VAT), and validity.',
    }

    const taskComplexity: GeminiTaskComplexity =
      action === 'fill-rates' || action === 'suggest-scope' ? 'standard' : 'light'

    try {
      const { response, modelUsed, mode: aiMode } = await generateWithGeminiAuto(ai, {
        complexity: taskComplexity,
        requestedModel: modelMode,
        contents: [
          `Signed-in user: ${googleUser.email}`,
          `Action: ${action}`,
          actionPrompts[action],
          `Quotation context JSON:\n${serializedContext}`,
        ].join('\n\n'),
        config: {
          systemInstruction:
            'You are a concise commercial assistant for Universal Inspection Co. Ltd. (UIC), Jubail, KSA. Return clean structured JSON only matching the requested fields.',
          responseMimeType: 'application/json',
          responseSchema: AI_ASSIST_SCHEMA,
        },
      })

      const parsed = JSON.parse((response.text ?? '{}').trim())
      res.json({
        ...parsed,
        mode: aiMode,
        modelUsed,
      })
    } catch (error) {
      console.error('[AI Assist Error]', error)
      res.status(502).json({
        error: error instanceof Error ? error.message : 'Gemini AI assist failed.',
      })
    }
  })

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite')
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    })
    app.use(vite.middlewares)
  } else {
    const distDir = path.resolve(__dirname, 'dist')
    app.use(express.static(distDir))
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'))
    })
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`QuoteFlow Pro server listening on http://0.0.0.0:${PORT}`)
  })
}

startServer().catch((err) => {
  console.error('Failed to start server:', err)
  process.exit(1)
})
