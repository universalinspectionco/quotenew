"use client"

import { motion, AnimatePresence } from 'motion/react'
import { useState, useRef, useEffect, useMemo } from 'react'
import {
  Search,
  User,
  Menu,
  ChevronDown,
  RotateCcw,
  Palette,
  Keyboard,
  Settings,
  Minimize,
  Maximize,
  X,
  FileText,
  Database,
  LogIn,
  LogOut,
  Sparkles,
} from 'lucide-react'
import { useStore } from '@/services/store'
import { useTheme } from '@/hooks/useTheme'
import { useGoogleAuth } from '@/hooks/useGoogleAuth'

export function Header() {
  const { currentView, setView, quotations, priceBook, setSelectedQuote } = useStore()
  const { theme, setTheme, themes } = useTheme()
  const { user, signingIn, signInWithGoogle, signOutUser } = useGoogleAuth()
  const [searchQuery, setSearchQuery] = useState('')
  const [searchFocused, setSearchFocused] = useState(false)
  const [showThemePicker, setShowThemePicker] = useState(false)
  const [showUserMenu, setShowUserMenu] = useState(false)
  const themePickerRef = useRef<HTMLDivElement>(null)
  const userMenuRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLDivElement>(null)

  const isElectron = typeof window !== 'undefined' && Boolean(window.electronAPI)

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowThemePicker(false)
        setShowUserMenu(false)
        setSearchFocused(false)
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [])

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (themePickerRef.current && !themePickerRef.current.contains(e.target as Node)) {
        setShowThemePicker(false)
      }
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setShowUserMenu(false)
      }
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setSearchFocused(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const viewLabels: Record<string, string> = {
    dashboard: 'Dashboard',
    quotes: 'Quotations',
    editor: 'Editor',
    pricebook: 'Price Book',
    reports: 'Reports',
    settings: 'Settings',
    'ai-studio': 'AI Studio',
    diagnostics: 'Diagnostics',
  }

  const quickResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return { quotes: [], items: [] }
    const matchingQuotes = quotations
      .filter(
        (quote) =>
          quote.quoteNumber.toLowerCase().includes(q) ||
          (quote.client?.company || '').toLowerCase().includes(q) ||
          (quote.client?.name || '').toLowerCase().includes(q) ||
          (quote.location || '').toLowerCase().includes(q) ||
          (quote.project || '').toLowerCase().includes(q),
      )
      .slice(0, 4)
    const matchingItems = priceBook
      .filter(
        (item) =>
          item.description.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q),
      )
      .slice(0, 4)
    return { quotes: matchingQuotes, items: matchingItems }
  }, [searchQuery, quotations, priceBook])

  const activeThemeMeta = themes.find((t) => t.id === theme) || themes[0]

  const handleMinimize = () => {
    window.electronAPI?.minimize()
  }

  const handleMaximize = () => {
    window.electronAPI?.maximize()
  }

  const handleClose = () => {
    window.electronAPI?.close()
  }

  return (
    <header
      className="glass-elevated h-16 flex items-center justify-between px-4 md:px-6 border-b border-border-subtle relative z-30"
      style={isElectron ? { paddingRight: 140 } : undefined}
    >
      <div className="flex items-center gap-4 flex-1 max-w-xl">
        <motion.button
          onClick={() => setView('dashboard')}
          whileHover={{ scale: 1.05 }}
          whileTap={{ scale: 0.95 }}
          className="glass-hover p-2 rounded-xl md:hidden"
          aria-label="Menu"
        >
          <Menu className="w-5 h-5" />
        </motion.button>

        <div className="relative flex-1 max-w-md hidden sm:block" ref={searchRef}>
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted" />
          <input
            type="search"
            value={searchQuery}
            onFocus={() => setSearchFocused(true)}
            onChange={(e) => {
              setSearchQuery(e.target.value)
              setSearchFocused(true)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && quickResults.quotes[0]) {
                setSelectedQuote(quickResults.quotes[0].id)
                setView('editor')
                setSearchQuery('')
                setSearchFocused(false)
              }
            }}
            placeholder="Search quotes, clients, items... (⌘K)"
            className="w-full glass-hover pl-10 pr-16 py-2 rounded-xl text-sm focus-ring transition-all border border-border-subtle bg-bg-secondary/70"
            aria-label="Search"
          />
          <kbd className="absolute right-3 top-1/2 -translate-y-1/2 hidden md:flex items-center gap-1 px-1.5 py-0.5 rounded bg-bg-secondary text-xs text-text-muted font-mono border border-border-subtle">
            <Keyboard className="w-3.5 h-3.5" />K
          </kbd>

          <AnimatePresence>
            {searchFocused && searchQuery.trim().length > 0 && (
              <motion.div
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                className="absolute left-0 right-0 top-full mt-2 glass-elevated rounded-xl p-2 shadow-elevated border border-border-default z-[100] max-h-80 overflow-y-auto"
              >
                {quickResults.quotes.length === 0 && quickResults.items.length === 0 ? (
                  <p className="px-3 py-4 text-xs text-text-muted text-center">
                    No matching quotations or price book items
                  </p>
                ) : (
                  <div className="space-y-2">
                    {quickResults.quotes.length > 0 && (
                      <div>
                        <p className="px-2 py-1 text-[10px] font-semibold text-text-muted uppercase tracking-wider">
                          Quotations
                        </p>
                        {quickResults.quotes.map((q) => (
                          <button
                            key={q.id}
                            onClick={() => {
                              setSelectedQuote(q.id)
                              setView('editor')
                              setSearchQuery('')
                              setSearchFocused(false)
                            }}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left hover:bg-bg-tertiary transition-colors"
                          >
                            <FileText className="w-4 h-4 text-primary shrink-0" />
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-semibold text-text-primary truncate">
                                {q.quoteNumber} · {q.client?.company || q.client?.name || 'Company'}
                              </p>
                              <p className="text-[11px] text-text-muted truncate">
                                {q.project || q.location || q.date}
                              </p>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                    {quickResults.items.length > 0 && (
                      <div>
                        <p className="px-2 py-1 text-[10px] font-semibold text-text-muted uppercase tracking-wider">
                          Price Book
                        </p>
                        {quickResults.items.map((item) => (
                          <button
                            key={item.id}
                            onClick={() => {
                              setView('pricebook')
                              setSearchQuery('')
                              setSearchFocused(false)
                            }}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left hover:bg-bg-tertiary transition-colors"
                          >
                            <Database className="w-4 h-4 text-secondary shrink-0" />
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-medium text-text-primary truncate">{item.description}</p>
                              <p className="text-[11px] text-text-muted truncate">
                                {item.category} · {item.rate.toFixed(2)} SAR
                              </p>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <motion.div
          animate={{ opacity: currentView !== 'dashboard' ? 1 : 0, width: currentView !== 'dashboard' ? 'auto' : 0 }}
          className="hidden md:flex items-center gap-2 overflow-hidden"
        >
          <span className="text-sm font-medium text-text-secondary whitespace-nowrap">{viewLabels[currentView]}</span>
        </motion.div>
      </div>

      <div className="flex items-center gap-2">
        <div className="relative" ref={themePickerRef}>
          <motion.button
            onClick={() => setShowThemePicker(!showThemePicker)}
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.97 }}
            className="glass-hover flex items-center gap-2 px-3 py-2 rounded-xl focus-ring border border-border-subtle"
            aria-label="Change theme"
            aria-expanded={showThemePicker}
          >
            <Palette className="w-4 h-4 text-primary" />
            <span className="hidden lg:inline text-xs font-medium text-text-secondary">
              {activeThemeMeta?.label || 'Theme'}
            </span>
          </motion.button>

          <AnimatePresence>
            {showThemePicker && (
              <motion.div
                initial={{ opacity: 0, y: -8, scale: 0.95 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.95 }}
                className="absolute right-0 top-full mt-2 w-56 glass-elevated rounded-xl p-2 shadow-elevated border border-border-default z-[100]"
                role="menu"
              >
                <p className="px-2 py-1 text-xs font-medium text-text-muted uppercase tracking-wider">Appearance</p>
                {themes.map((t) => (
                  <motion.button
                    key={t.id}
                    onClick={() => { setTheme(t.id); setShowThemePicker(false) }}
                    whileHover={{ scale: 1.02 }}
                    whileTap={{ scale: 0.98 }}
                    className={`w-full flex items-center gap-3 p-2 rounded-lg transition-all ${
                      theme === t.id ? 'bg-primary/15 text-primary' : 'text-text-secondary hover:text-text-primary hover:bg-bg-tertiary'
                    }`}
                    role="menuitem"
                    aria-selected={theme === t.id}
                  >
                    <div className="w-3 h-3 rounded-full" style={{ background: t.gradient }} />
                    <span className="text-sm font-medium">{t.label}</span>
                  </motion.button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div className="relative" ref={userMenuRef}>
          <motion.button
            onClick={() => setShowUserMenu(!showUserMenu)}
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.97 }}
            className="glass-hover flex items-center gap-2 px-3 py-1.5 rounded-xl focus-ring border border-border-subtle"
            aria-label="User menu"
            aria-expanded={showUserMenu}
          >
            {user?.photoURL ? (
              <img
                src={user.photoURL}
                alt={user.displayName || 'Google account'}
                referrerPolicy="no-referrer"
                className="w-7 h-7 rounded-lg object-cover border border-border-subtle"
              />
            ) : (
              <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-primary to-secondary flex items-center justify-center">
                <User className="w-4 h-4 text-white" />
              </div>
            )}
            <span className="hidden md:block text-sm font-medium max-w-[140px] truncate">
              {user ? (user.displayName || user.email?.split('@')[0] || 'Google User') : 'UIC User'}
            </span>
            {user && (
              <Sparkles className="w-3.5 h-3.5 text-primary hidden sm:inline" aria-label="Gemini AI Connected" />
            )}
            <ChevronDown className="w-4 h-4 text-text-muted" />
          </motion.button>

          <AnimatePresence>
            {showUserMenu && (
              <motion.div
                initial={{ opacity: 0, y: -8, scale: 0.95 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.95 }}
                className="absolute right-0 top-full mt-2 w-60 glass-elevated rounded-xl p-1.5 shadow-elevated border border-border-default z-[100]"
                role="menu"
              >
                {user ? (
                  <div className="px-3 py-2 mb-1 rounded-lg bg-bg-secondary/70 border border-border-subtle">
                    <p className="text-xs font-semibold text-text-primary truncate">
                      {user.displayName || 'Google Account'}
                    </p>
                    <p className="text-[11px] text-text-muted truncate">{user.email}</p>
                    <p className="text-[10px] text-primary mt-1 flex items-center gap-1 font-medium">
                      <Sparkles className="w-3 h-3" />
                      Gemini AI unlocked
                    </p>
                  </div>
                ) : (
                  <motion.button
                    onClick={() => { setShowUserMenu(false); void signInWithGoogle() }}
                    disabled={signingIn}
                    whileHover={{ backgroundColor: 'var(--color-bg-tertiary)' }}
                    className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium text-primary hover:bg-primary/10 focus-ring mb-1"
                    role="menuitem"
                  >
                    <LogIn className="w-4 h-4" />
                    {signingIn ? 'Signing in...' : 'Sign in with Google (AI)'}
                  </motion.button>
                )}
                <motion.button
                  onClick={() => { setView('settings'); setShowUserMenu(false) }}
                  whileHover={{ backgroundColor: 'var(--color-bg-tertiary)' }}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-text-secondary hover:text-text-primary focus-ring"
                  role="menuitem"
                >
                  <Settings className="w-4 h-4" />
                  Settings
                </motion.button>
                <motion.button
                  onClick={() => { setView('diagnostics'); setShowUserMenu(false) }}
                  whileHover={{ backgroundColor: 'var(--color-bg-tertiary)' }}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-text-secondary hover:text-text-primary focus-ring"
                  role="menuitem"
                >
                  <RotateCcw className="w-4 h-4" />
                  Diagnostics
                </motion.button>
                {user && (
                  <motion.button
                    onClick={() => { setShowUserMenu(false); void signOutUser() }}
                    whileHover={{ backgroundColor: 'var(--color-bg-tertiary)' }}
                    className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-text-secondary hover:text-error focus-ring"
                    role="menuitem"
                  >
                    <LogOut className="w-4 h-4" />
                    Sign out
                  </motion.button>
                )}
                <hr className="border-border-subtle my-1" />
                <div className="px-3 py-1.5 text-xs text-text-muted">
                  QuoteFlow Pro v3.0.0
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Electron Desktop Window Controls */}
        {isElectron && (
          <div className="flex items-center gap-1 ml-1">
            <motion.button
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              onClick={handleMinimize}
              className="glass-hover p-1.5 rounded-lg focus-ring text-text-secondary hover:text-text-primary"
              aria-label="Minimize"
            >
              <Minimize className="w-4 h-4" />
            </motion.button>
            <motion.button
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              onClick={handleMaximize}
              className="glass-hover p-1.5 rounded-lg focus-ring text-text-secondary hover:text-text-primary"
              aria-label="Maximize"
            >
              <Maximize className="w-4 h-4" />
            </motion.button>
            <motion.button
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              onClick={handleClose}
              className="glass-hover p-1.5 rounded-lg focus-ring text-text-secondary hover:text-error"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </motion.button>
          </div>
        )}
      </div>
    </header>
  )
}
