import { useMemo } from 'react'
import { Text, View } from 'react-native'
import { CustomerScreen } from '../../components/customer/CustomerScreen'
import { ClaimIntimationFormView } from '../../components/claimIntimation/ClaimIntimationFormView'
import { useCustomerSession } from '../../context/CustomerSessionContext'

export default function CustomerClaimIntimationScreen() {
  const { token, selectedReg, vehicles } = useCustomerSession()

  const selected = useMemo(
    () => vehicles.find((v) => v.reg_number === selectedReg) || vehicles[0] || null,
    [vehicles, selectedReg],
  )

  const auth = useMemo(
    () => ({ mode: 'customer' as const, sessionToken: token ?? '' }),
    [token],
  )

  if (!token) {
    return (
      <CustomerScreen title="Claim Intimation" showBackButton>
        <View style={{ padding: 16 }}>
          <Text style={{ color: '#475569', fontSize: 14 }}>Please sign in to fill your insurance claim form.</Text>
        </View>
      </CustomerScreen>
    )
  }

  return (
    <CustomerScreen title="Insurance Claim Form" showBackButton>
      <ClaimIntimationFormView
        auth={auth}
        initialRegNo={selected?.reg_number ?? selectedReg ?? ''}
        initialPhone={selected?.owner_phone ?? ''}
        title="Fast Insurance Claim Form"
        subtitle="Tap Fetch RC to auto-fill your car & policy details, add 5 quick accident fields, and generate the filled Claim Form PDF ready to print and sign."
      />
    </CustomerScreen>
  )
}
