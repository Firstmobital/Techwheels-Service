import { useMemo } from 'react'
import { ScrollView, Text, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useRouter } from 'expo-router'
import { Icon } from '../components/ui/Icon'
import { ClaimIntimationFormView } from '../components/claimIntimation/ClaimIntimationFormView'

export default function StaffClaimIntimationScreen() {
  const router = useRouter()
  const auth = useMemo(() => ({ mode: 'staff' as const }), [])

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#f1f5f9' }} edges={['top']}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          paddingHorizontal: 14,
          paddingVertical: 12,
          backgroundColor: '#ffffff',
          borderBottomWidth: 1,
          borderBottomColor: '#e2e8f0',
        }}
      >
        <TouchableOpacity
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Back"
          style={{
            width: 36,
            height: 36,
            borderRadius: 10,
            backgroundColor: '#f1f5f9',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Icon name="arrow-left" size={18} color="#0f172a" strokeWidth={2.4} />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 16, fontWeight: '900', color: '#0f172a' }}>Claim Intimation (Advisor)</Text>
          <Text style={{ fontSize: 11.5, color: '#64748b' }}>RC auto-fill &amp; insurer Claim Form PDF</Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={{ padding: 14 }} keyboardShouldPersistTaps="handled">
        <ClaimIntimationFormView
          auth={auth}
          title="Claim Intimation · Advisor Desk"
          subtitle="Fill on behalf of a customer or open a customer-submitted intimation below to print the filled insurer Claim Form PDF."
        />
      </ScrollView>
    </SafeAreaView>
  )
}
