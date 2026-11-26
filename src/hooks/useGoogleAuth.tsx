import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from 'react'
import { onAuthStateChanged, type User } from 'firebase/auth'
import {
  auth,
  isFirebaseConfigured,
  signInWithGooglePopup,
  signOutGoogle,
  syncUserProfile,
} from '@/services/firebase'
import { useStore } from '@/services/store'

interface GoogleAuthContextValue {
  user: User | null
  loading: boolean
  signingIn: boolean
  isConfigured: boolean
  signInWithGoogle: () => Promise<User | null>
  signOutUser: () => Promise<void>
  getIdToken: () => Promise<string | null>
}

const GoogleAuthContext = createContext<GoogleAuthContextValue>({
  user: null,
  loading: false,
  signingIn: false,
  isConfigured: isFirebaseConfigured,
  signInWithGoogle: async () => null,
  signOutUser: async () => {},
  getIdToken: async () => null,
})

export function GoogleAuthProvider({ children }: { children: ReactNode }) {
  const { addToast } = useStore()
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState<boolean>(Boolean(auth))
  const [signingIn, setSigningIn] = useState(false)

  useEffect(() => {
    if (!auth) {
      setLoading(false)
      return
    }
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser)
      setLoading(false)
      if (nextUser) {
        void syncUserProfile(nextUser).catch(() => {
          // Non-fatal in offline desktop sessions
        })
      }
    })
    return () => unsubscribe()
  }, [])

  const signInWithGoogle = useCallback(async (): Promise<User | null> => {
    if (!auth) {
      addToast({
        type: 'error',
        title: 'Google Login Unavailable',
        message: 'Firebase configuration was not found in this build.',
      })
      return null
    }
    setSigningIn(true)
    try {
      const signedInUser = await signInWithGooglePopup()
      addToast({
        type: 'success',
        title: 'Signed In with Google',
        message: signedInUser.email || signedInUser.displayName || 'AI features unlocked',
      })
      return signedInUser
    } catch (error) {
      const code = (error as { code?: string })?.code || ''
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return null
      }
      const message =
        code === 'auth/popup-blocked'
          ? 'Sign-in popup was blocked. Allow popups for this window and try again.'
          : code === 'auth/network-request-failed'
            ? 'Network unavailable. Core quoting continues offline; connect to use Google Login & AI.'
            : error instanceof Error
              ? error.message
              : 'Could not complete Google Sign-In.'
      addToast({
        type: 'error',
        title: 'Google Sign-In Failed',
        message,
      })
      return null
    } finally {
      setSigningIn(false)
    }
  }, [addToast])

  const signOutUser = useCallback(async () => {
    try {
      await signOutGoogle()
      addToast({
        type: 'info',
        title: 'Signed Out',
        message: 'Google account disconnected. Local offline quoting remains active.',
      })
    } catch (error) {
      addToast({
        type: 'error',
        title: 'Sign-Out Error',
        message: error instanceof Error ? error.message : 'Could not sign out cleanly.',
      })
    }
  }, [addToast])

  const getIdToken = useCallback(async (): Promise<string | null> => {
    const activeUser = auth?.currentUser || user
    if (!activeUser) return null
    try {
      return await activeUser.getIdToken()
    } catch {
      return null
    }
  }, [user])

  return (
    <GoogleAuthContext.Provider
      value={{
        user,
        loading,
        signingIn,
        isConfigured: isFirebaseConfigured,
        signInWithGoogle,
        signOutUser,
        getIdToken,
      }}
    >
      {children}
    </GoogleAuthContext.Provider>
  )
}

export function useGoogleAuth() {
  return useContext(GoogleAuthContext)
}
