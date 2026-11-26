import { useEffect, useRef, useState } from 'react'
import { useStore } from '@/services/store'
import { matchesShortcut } from '@/utils/shortcuts'
import type { PreviewShortcutOption, Quotation, SaveShortcutOption } from '@/types'

export type DraftStatus = 'idle' | 'saving' | 'saved'

export interface UseQuoteAutoSaveOptions<T> {
  formData: T
  selectedQuoteId?: string
  autoSaveEnabled: boolean
  saveShortcut: SaveShortcutOption
  previewShortcut: PreviewShortcutOption
  isShortcutBlocked?: boolean
  debounceMs?: number
  getSnapshot: (data: T) => string
  hasMeaningfulContent: (data: T) => boolean
  buildPayload: (data: T, existingQuote?: Quotation) => Omit<Quotation, 'id'>
  onQuoteSelectionChanged: (nextQuote: Quotation | null) => T
  onManualSaveShortcut: () => void
  onPreviewShortcut: () => void
}

export function useQuoteAutoSave<T>({
  formData,
  selectedQuoteId,
  autoSaveEnabled,
  saveShortcut,
  previewShortcut,
  isShortcutBlocked = false,
  debounceMs = 600,
  getSnapshot,
  hasMeaningfulContent,
  buildPayload,
  onQuoteSelectionChanged,
  onManualSaveShortcut,
  onPreviewShortcut,
}: UseQuoteAutoSaveOptions<T>) {
  const { addQuotation, updateQuotation, setSelectedQuote } = useStore()

  const previousQuoteIdRef = useRef<string | undefined>(selectedQuoteId)
  const activeDraftIdRef = useRef<string | undefined>(selectedQuoteId)
  const latestFormDataRef = useRef<T>(formData)
  const lastSavedSnapshotRef = useRef<string>(getSnapshot(formData))
  const isDirtyRef = useRef(false)
  const skipAutoSaveRef = useRef(false)

  const [draftStatus, setDraftStatus] = useState<DraftStatus>(selectedQuoteId ? 'saved' : 'idle')
  const [lastDraftSavedAt, setLastDraftSavedAt] = useState<string>('')

  latestFormDataRef.current = formData

  const persistDraftNow = (options?: {
    force?: boolean
    explicitStatus?: Quotation['status']
  }): string | null => {
    if (skipAutoSaveRef.current) return null
    const current = latestFormDataRef.current
    const existingId = activeDraftIdRef.current
    const force = Boolean(options?.force)

    if (!force && !existingId && !hasMeaningfulContent(current)) {
      return null
    }

    const existingQuote = existingId
      ? useStore.getState().quotations.find((q) => q.id === existingId)
      : undefined
    const payload = buildPayload(current, existingQuote)
    const status = options?.explicitStatus ?? existingQuote?.status ?? 'draft'
    const now = new Date().toISOString()

    let savedId: string
    if (existingId && existingQuote) {
      updateQuotation(existingId, {
        ...payload,
        status,
        createdAt: existingQuote.createdAt || payload.createdAt || now,
        updatedAt: now,
      })
      savedId = existingId
    } else {
      savedId = existingId || `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
      activeDraftIdRef.current = savedId
      previousQuoteIdRef.current = savedId
      addQuotation({
        ...payload,
        id: savedId,
        status,
        createdAt: existingQuote?.createdAt || payload.createdAt || now,
        updatedAt: now,
      })
      setSelectedQuote(savedId)
    }

    lastSavedSnapshotRef.current = getSnapshot(current)
    isDirtyRef.current = false
    setDraftStatus('saved')
    setLastDraftSavedAt(
      new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    )
    return savedId
  }

  const persistDraftRef = useRef(persistDraftNow)
  persistDraftRef.current = persistDraftNow

  const onQuoteSelectionChangedRef = useRef(onQuoteSelectionChanged)
  onQuoteSelectionChangedRef.current = onQuoteSelectionChanged

  const onManualSaveShortcutRef = useRef(onManualSaveShortcut)
  onManualSaveShortcutRef.current = onManualSaveShortcut

  const onPreviewShortcutRef = useRef(onPreviewShortcut)
  onPreviewShortcutRef.current = onPreviewShortcut

  // Flush dirty edits on previous quote when switching to a different selectedQuoteId.
  useEffect(() => {
    if (previousQuoteIdRef.current === selectedQuoteId) return
    if (isDirtyRef.current && autoSaveEnabled && !skipAutoSaveRef.current) {
      persistDraftRef.current({ explicitStatus: 'draft' })
    }
    skipAutoSaveRef.current = false
    previousQuoteIdRef.current = selectedQuoteId
    activeDraftIdRef.current = selectedQuoteId

    const nextQuote = selectedQuoteId
      ? useStore.getState().quotations.find((q) => q.id === selectedQuoteId) || null
      : null
    const freshData = onQuoteSelectionChangedRef.current(nextQuote)
    lastSavedSnapshotRef.current = getSnapshot(freshData)
    isDirtyRef.current = false
    setDraftStatus(nextQuote ? 'saved' : 'idle')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedQuoteId])

  // Auto-save whenever quote state (formData) changes.
  useEffect(() => {
    const snap = getSnapshot(formData)
    if (snap === lastSavedSnapshotRef.current) return
    isDirtyRef.current = true
    if (!autoSaveEnabled || skipAutoSaveRef.current) return
    if (!activeDraftIdRef.current && !hasMeaningfulContent(formData)) return

    setDraftStatus('saving')
    const timer = window.setTimeout(() => {
      persistDraftRef.current()
    }, debounceMs)
    return () => window.clearTimeout(timer)
  }, [formData, autoSaveEnabled, debounceMs, getSnapshot, hasMeaningfulContent])

  // Flush pending draft edits on hide, window unload, or editor unmount (Electron desktop safety).
  useEffect(() => {
    const flushIfDirty = () => {
      if (isDirtyRef.current && autoSaveEnabled && !skipAutoSaveRef.current) {
        persistDraftRef.current()
      }
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushIfDirty()
      }
    }
    window.addEventListener('beforeunload', flushIfDirty)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      window.removeEventListener('beforeunload', flushIfDirty)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      flushIfDirty()
    }
  }, [autoSaveEnabled])

  // Global Ctrl+S hotkey (plus configured save/preview shortcuts) to save current draft to the store.
  useEffect(() => {
    const handleGlobalShortcut = (event: KeyboardEvent) => {
      if (isShortcutBlocked) return
      if (matchesShortcut(event, 'ctrl+s') || matchesShortcut(event, saveShortcut)) {
        event.preventDefault()
        event.stopPropagation()
        if (event.repeat) return
        onManualSaveShortcutRef.current()
        return
      }
      if (matchesShortcut(event, previewShortcut)) {
        event.preventDefault()
        event.stopPropagation()
        if (event.repeat) return
        onPreviewShortcutRef.current()
      }
    }
    window.addEventListener('keydown', handleGlobalShortcut, { capture: true })
    return () => window.removeEventListener('keydown', handleGlobalShortcut, { capture: true })
  }, [saveShortcut, previewShortcut, isShortcutBlocked])

  const markDeleted = () => {
    skipAutoSaveRef.current = true
    isDirtyRef.current = false
    activeDraftIdRef.current = undefined
  }

  return {
    draftStatus,
    lastDraftSavedAt,
    activeDraftIdRef,
    saveNow: persistDraftNow,
    markDeleted,
  }
}
