import '../env-compat'
import '../global.css'
import { useEffect, useState } from 'react'
import { Stack } from 'expo-router'
import * as Font from 'expo-font'
import * as SplashScreen from 'expo-splash-screen'
import {
  SpaceGrotesk_400Regular,
  SpaceGrotesk_500Medium,
  SpaceGrotesk_600SemiBold,
  SpaceGrotesk_700Bold,
} from '@expo-google-fonts/space-grotesk'
import {
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
} from '@expo-google-fonts/plus-jakarta-sans'
import {
  JetBrainsMono_400Regular,
  JetBrainsMono_500Medium,
  JetBrainsMono_600SemiBold,
} from '@expo-google-fonts/jetbrains-mono'
import { AuthProvider } from '../context/AuthContext'
import { CustomerSessionProvider } from '../context/CustomerSessionContext'
import { OfflineProvider } from '../context/OfflineContext'
import { DriverOutboxSync } from '../components/driver/DriverOutboxSync'
import MandatoryUpdateModal from '../components/MandatoryUpdateModal'
import { SessionBootstrapGate } from '../components/auth/SessionBootstrapGate'
import { useMandatoryOTAUpdate } from '../hooks/useMandatoryOTAUpdate'
import { useChatPush } from '../lib/notifications/useChatPush'

void SplashScreen.preventAutoHideAsync().catch(() => {})

// AppShell is inside all providers so hooks can safely access any context
function AppShell() {
  const {
    modalVisible,
    checkingUpdate,
    applyingUpdate,
    updateErrorMessage,
    applyMandatoryUpdate,
  } = useMandatoryOTAUpdate()
  useChatPush()

  return (
    <>
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="(audience)" options={{ headerShown: false }} />
        <Stack.Screen name="(customer-auth)" options={{ headerShown: false }} />
        <Stack.Screen name="(customer)" options={{ headerShown: false }} />
        <Stack.Screen name="(auth)" options={{ headerShown: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="bodyshop-receive" options={{ headerShown: false }} />
        <Stack.Screen name="bodyshop-claim-mail" options={{ headerShown: false }} />
        <Stack.Screen name="bodyshop-tracker" options={{ headerShown: false }} />
        <Stack.Screen name="bodyshop-steps" options={{ headerShown: false }} />
        <Stack.Screen name="bodyshop-floor-stage" options={{ headerShown: false }} />
        <Stack.Screen name="bodyshop-floor-job" options={{ headerShown: false }} />
        <Stack.Screen name="bodyshop-floor-board" options={{ headerShown: false }} />
        <Stack.Screen name="bodyshop-estimate" options={{ headerShown: false }} />
        <Stack.Screen name="bodyshop-insurance" options={{ headerShown: false }} />
        <Stack.Screen name="bodyshop-finish" options={{ headerShown: false }} />
        <Stack.Screen name="driver-trips" options={{ headerShown: false }} />
        <Stack.Screen name="claim-intimation" options={{ headerShown: false }} />
      </Stack>
      <DriverOutboxSync />
      <MandatoryUpdateModal
        visible={modalVisible}
        isApplyingUpdate={applyingUpdate}
        isCheckingUpdate={checkingUpdate}
        errorMessage={updateErrorMessage}
        onUpdateNow={applyMandatoryUpdate}
      />
    </>
  )
}

export default function RootLayout() {
  const [fontsLoaded, setFontsLoaded] = useState(false)

  useEffect(() => {
    let isMounted = true

    async function loadFonts() {
      try {
        await Font.loadAsync({
          'SpaceGrotesk_400Regular': SpaceGrotesk_400Regular,
          'SpaceGrotesk_500Medium': SpaceGrotesk_500Medium,
          'SpaceGrotesk_600SemiBold': SpaceGrotesk_600SemiBold,
          'SpaceGrotesk_700Bold': SpaceGrotesk_700Bold,
          'PlusJakartaSans_400Regular': PlusJakartaSans_400Regular,
          'PlusJakartaSans_500Medium': PlusJakartaSans_500Medium,
          'PlusJakartaSans_600SemiBold': PlusJakartaSans_600SemiBold,
          'PlusJakartaSans_700Bold': PlusJakartaSans_700Bold,
          'JetBrainsMono_400Regular': JetBrainsMono_400Regular,
          'JetBrainsMono_500Medium': JetBrainsMono_500Medium,
          'JetBrainsMono_600SemiBold': JetBrainsMono_600SemiBold,
        })
      } catch (e) {
        console.warn('Font load non-critical error:', e)
      } finally {
        if (isMounted) {
          setFontsLoaded(true)
        }
      }
    }

    void loadFonts()

    return () => {
      isMounted = false
    }
  }, [])

  return (
    <AuthProvider>
      <CustomerSessionProvider>
        <OfflineProvider>
          <SessionBootstrapGate fontsLoaded={fontsLoaded}>
            <AppShell />
          </SessionBootstrapGate>
        </OfflineProvider>
      </CustomerSessionProvider>
    </AuthProvider>
  )
}

