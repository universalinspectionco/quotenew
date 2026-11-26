import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'

export interface ThemeConfig {
  id: 'glassmorphism' | 'maximalism' | 'minimalism'
  label: string
  gradient: string
  cssVars: Record<string, string>
}

export const themes: ThemeConfig[] = [
  {
    id: 'glassmorphism',
    label: 'iOS Glass',
    gradient: 'linear-gradient(135deg, #dbeafe 0%, #e0e7ff 50%, #fce7f3 100%)',
    cssVars: {
      '--color-bg-primary': '#edf2fb',
      '--color-bg-secondary': 'rgba(255, 255, 255, 0.84)',
      '--color-bg-tertiary': 'rgba(226, 232, 240, 0.72)',
      '--color-bg-glass': 'rgba(255, 255, 255, 0.66)',
      '--color-bg-glass-hover': 'rgba(255, 255, 255, 0.86)',
      '--color-text-primary': '#0f172a',
      '--color-text-secondary': '#1e293b',
      '--color-text-muted': '#475569',
      '--color-text-inverse': '#ffffff',
      '--color-border-subtle': 'rgba(255, 255, 255, 0.78)',
      '--color-border-default': 'rgba(148, 163, 184, 0.36)',
      '--color-border-strong': 'rgba(100, 116, 139, 0.48)',
      '--color-primary': '#4f46e5',
      '--color-primary-hover': '#4338ca',
      '--color-primary-light': '#e0e7ff',
      '--color-secondary': '#0284c7',
      '--color-accent': '#e11d48',
      '--color-success': '#059669',
      '--color-warning': '#d97706',
      '--color-error': '#dc2626',
    },
  },
  {
    id: 'maximalism',
    label: 'Maximalism',
    gradient: 'linear-gradient(135deg, #7c3aed, #db2777, #f59e0b)',
    cssVars: {
      '--color-bg-primary': '#160d2b',
      '--color-bg-secondary': '#241546',
      '--color-bg-tertiary': '#37205e',
      '--color-bg-glass': 'rgba(36, 21, 70, 0.86)',
      '--color-bg-glass-hover': 'rgba(55, 32, 94, 0.9)',
      '--color-text-primary': '#fdf4ff',
      '--color-text-secondary': '#f0abfc',
      '--color-text-muted': '#d8b4fe',
      '--color-text-inverse': '#0f172a',
      '--color-border-subtle': 'rgba(232, 121, 249, 0.22)',
      '--color-border-default': 'rgba(232, 121, 249, 0.4)',
      '--color-border-strong': 'rgba(232, 121, 249, 0.55)',
      '--color-primary': '#e879f9',
      '--color-primary-hover': '#d946ef',
      '--color-primary-light': '#f5d0fe',
      '--color-secondary': '#f59e0b',
      '--color-accent': '#fb7185',
      '--color-success': '#34d399',
      '--color-warning': '#fbbf24',
      '--color-error': '#fb7185',
    },
  },
  {
    id: 'minimalism',
    label: 'Minimalism',
    gradient: 'linear-gradient(135deg, #f8fafc, #e2e8f0)',
    cssVars: {
      '--color-bg-primary': '#f8fafc',
      '--color-bg-secondary': '#ffffff',
      '--color-bg-tertiary': '#f1f5f9',
      '--color-bg-glass': 'rgba(255, 255, 255, 0.92)',
      '--color-bg-glass-hover': 'rgba(241, 245, 249, 0.95)',
      '--color-text-primary': '#0f172a',
      '--color-text-secondary': '#334155',
      '--color-text-muted': '#64748b',
      '--color-text-inverse': '#ffffff',
      '--color-border-subtle': 'rgba(148, 163, 184, 0.18)',
      '--color-border-default': 'rgba(148, 163, 184, 0.32)',
      '--color-border-strong': 'rgba(100, 116, 139, 0.45)',
      '--color-primary': '#475569',
      '--color-primary-hover': '#334155',
      '--color-primary-light': '#e2e8f0',
      '--color-secondary': '#6366f1',
      '--color-accent': '#0f766e',
      '--color-success': '#059669',
      '--color-warning': '#d97706',
      '--color-error': '#dc2626',
    },
  },
]

import type { BrandingSettings } from '@/types'

interface ThemeState {
  theme: ThemeConfig['id']
  setTheme: (theme: ThemeConfig['id']) => void
  themes: ThemeConfig[]
  applyTheme: (themeId: string, branding?: Partial<BrandingSettings>) => void
}

export const normalizedTheme = (value: string): ThemeConfig['id'] => {
  if (value === 'neumorphism' || value === 'glass' || value === 'arctic') {
    return 'glassmorphism'
  }
  return themes.some((theme) => theme.id === value) ? (value as ThemeConfig['id']) : 'glassmorphism'
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

function parseHexRgb(hex: string): [number, number, number] | null {
  if (!HEX_COLOR.test(hex)) return null
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ]
}

function mixHex(hexA: string, hexB: string, weightB: number): string {
  const a = parseHexRgb(hexA)
  const b = parseHexRgb(hexB)
  if (!a || !b) return hexA
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
  const r = clamp(a[0] * (1 - weightB) + b[0] * weightB)
  const g = clamp(a[1] * (1 - weightB) + b[1] * weightB)
  const bl = clamp(a[2] * (1 - weightB) + b[2] * weightB)
  return `#${[r, g, bl].map((n) => n.toString(16).padStart(2, '0')).join('')}`
}

const FONT_STACKS: Record<string, string> = {
  'Plus Jakarta Sans': "'Plus Jakarta Sans', 'Segoe UI', system-ui, -apple-system, sans-serif",
  Outfit: "'Outfit', 'Segoe UI', system-ui, -apple-system, sans-serif",
  Manrope: "'Manrope', 'Segoe UI', system-ui, -apple-system, sans-serif",
  'DM Sans': "'DM Sans', 'Segoe UI', system-ui, -apple-system, sans-serif",
  Inter: "'Plus Jakarta Sans', 'Inter', 'Segoe UI', system-ui, sans-serif",
  Georgia: "Georgia, 'Times New Roman', serif",
}

const RADIUS_PRESETS: Record<string, { sm: string; md: string; lg: string; xl: string }> = {
  sm: { sm: '4px', md: '6px', lg: '8px', xl: '12px' },
  md: { sm: '6px', md: '10px', lg: '14px', xl: '18px' },
  lg: { sm: '6px', md: '10px', lg: '16px', xl: '24px' },
  xl: { sm: '10px', md: '14px', lg: '20px', xl: '28px' },
  full: { sm: '12px', md: '18px', lg: '26px', xl: '34px' },
}

export const useTheme = create<ThemeState>()(
  persist(
    (set, get) => ({
      theme: 'glassmorphism',
      themes,
      setTheme: (themeId) => {
        const next = normalizedTheme(themeId)
        get().applyTheme(next)
        set({ theme: next })
      },
      applyTheme: (themeId, branding) => {
        if (typeof document === 'undefined') return
        const next = normalizedTheme(themeId)
        const theme = themes.find((item) => item.id === next) || themes[0]
        const root = document.documentElement
        const isDark = next === 'maximalism'
        root.setAttribute('data-theme', next)
        root.style.colorScheme = isDark ? 'dark' : 'light'

        Object.entries(theme.cssVars).forEach(([key, value]) => {
          root.style.setProperty(key, value)
        })

        if (branding) {
          if (branding.primaryColor && HEX_COLOR.test(branding.primaryColor)) {
            const rgb = parseHexRgb(branding.primaryColor)!
            root.style.setProperty('--color-primary', branding.primaryColor)
            root.style.setProperty('--color-primary-hover', mixHex(branding.primaryColor, '#000000', 0.16))
            root.style.setProperty(
              '--color-primary-light',
              mixHex(branding.primaryColor, isDark ? '#1e1b4b' : '#ffffff', isDark ? 0.65 : 0.85),
            )
            root.style.setProperty(
              '--shadow-glow',
              `0 0 24px rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.28)`,
            )
          }
          if (branding.secondaryColor && HEX_COLOR.test(branding.secondaryColor)) {
            const rgb = parseHexRgb(branding.secondaryColor)!
            root.style.setProperty('--color-secondary', branding.secondaryColor)
            root.style.setProperty(
              '--shadow-glow-secondary',
              `0 0 24px rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.25)`,
            )
          }
          if (branding.accentColor && HEX_COLOR.test(branding.accentColor)) {
            root.style.setProperty('--color-accent', branding.accentColor)
          }
          if (branding.fontFamily) {
            root.style.setProperty(
              '--font-sans',
              FONT_STACKS[branding.fontFamily] || FONT_STACKS['Plus Jakarta Sans'],
            )
          }
          const radius = RADIUS_PRESETS[branding.borderRadius || 'lg'] || RADIUS_PRESETS.lg
          root.style.setProperty('--radius-sm', radius.sm)
          root.style.setProperty('--radius-md', radius.md)
          root.style.setProperty('--radius-lg', radius.lg)
          root.style.setProperty('--radius-xl', radius.xl)
        }
      },
    }),
    {
      name: 'quoteflow-theme',
      storage: createJSONStorage(() => localStorage),
      onRehydrateStorage: () => (state) => {
        if (state?.setTheme) state.setTheme(normalizedTheme(state.theme))
      },
    }
  )
)
