import type { AIQuoteResponse } from '@/types'

export type AIAssistAction =
  | 'polish-intro'
  | 'suggest-scope'
  | 'polish-notes'
  | 'fill-rates'
  | 'cover-email'

export interface AIAssistResult {
  introParagraph?: string
  scopeOfWork?: string[]
  clientProvisions?: string[]
  notes?: string
  rateSuggestions?: Array<{ index: number; rate: number; reason?: string }>
  emailSubject?: string
  emailBody?: string
  mode?: 'auto'
  modelUsed?: string
}

export function resolveApiUrl(path: string): string {
  const configuredBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim()
  if (configuredBase) {
    return `${configuredBase.replace(/\/+$/, '')}${path}`
  }
  if (typeof window !== 'undefined' && window.location?.protocol === 'file:') {
    throw new Error(
      'AI features require a connected QuoteFlow AI server (set VITE_API_BASE_URL) when running offline in standalone desktop mode. Local quoting, price book matching, and exports remain fully available.',
    )
  }
  return path
}

async function postAuthedJson<T>(
  url: string,
  token: string,
  body: Record<string, unknown>,
): Promise<T> {
  const targetUrl = resolveApiUrl(url)
  const response = await fetch(targetUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ ...body, modelMode: 'auto' }),
  })
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>
  if (!response.ok) {
    throw new Error(
      typeof data.error === 'string' && data.error
        ? data.error
        : `Request failed (${response.status})`,
    )
  }
  return data as T
}

export async function requestAIQuote(
  token: string,
  payload: { prompt: string; quoteType?: 'standard' | 'valve' },
): Promise<AIQuoteResponse> {
  return postAuthedJson<AIQuoteResponse>('/api/ai-quote', token, payload)
}

export async function requestAIAssist(
  token: string,
  action: AIAssistAction,
  context: Record<string, unknown>,
): Promise<AIAssistResult> {
  return postAuthedJson<AIAssistResult>('/api/ai-assist', token, { action, context })
}
