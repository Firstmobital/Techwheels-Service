import { useCallback, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  AppState,
  Image,
  Linking,
  Modal,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { useFocusEffect } from 'expo-router'
import { CustomerScreen } from '../../components/customer/CustomerScreen'
import {
  CustomerCard,
  CustomerToast,
  ModernErrorCard,
  PrimaryButton,
  asText,
  dash,
  formatInr,
  getDirectAdvisorOrWorkshopPhone,
} from '../../components/customer/customerUi'
import { CustomerApprovalHistorySection } from '../../components/customer/CustomerApprovalHistorySection'
import { useCustomerSession } from '../../context/CustomerSessionContext'
import { useCustomerVisit } from '../../context/CustomerVisitContext'
import { isEffectiveMechanicalCustomerVisit } from '../../lib/customer/mechanicalServiceType'
import { openReceptionDocument } from '../../lib/customer/openReceptionDocument'
import {
  customerGetRepairCard,
  customerListEstimates,
  customerOpenBodyshopEstimateDocument,
  customerSetEstimateDecision,
  parseBodyshopEstimateDocument,
} from '../../lib/api/customerPortal'
import { estimateStatusKind, parseEstimate, type EstimateView } from '../../lib/customer/math'
import { useCustomerScreenRefresh } from '../../components/customer/customerScreenRefresh'
import { CUSTOMER_ESTIMATE_POLL_MS } from '../../lib/customer/customerAdvisorPoll'

export default function CustomerEstimateScreen() {
  const { token, selectedReg, vehicles } = useCustomerSession()
  const selected = vehicles.find((v) => v.reg_number === selectedReg) || vehicles[0]
  const { isBodyshop, repairCard, mechCase, ready: visitReady, kind: visitKind } = useCustomerVisit()
  const isEffectiveMechanical = isEffectiveMechanicalCustomerVisit({
    visitReady,
    kind: visitKind,
    isBodyshop,
    repairCard,
  })
  const [rows, setRows] = useState<EstimateView[]>([])
  const [selectedIdx, setSelectedIdx] = useState(0)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [showReject, setShowReject] = useState(false)
  const [rejectReason, setRejectReason] = useState('')
  const [toast, setToast] = useState<{ ok: boolean; msg: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [bodyshopEstimateDoc, setBodyshopEstimateDoc] = useState<ReturnType<typeof parseBodyshopEstimateDocument>>(null)
  const [bodyshopEstimateAmount, setBodyshopEstimateAmount] = useState<number | null>(null)
  const [openingWorkshopDoc, setOpeningWorkshopDoc] = useState(false)
  const [workshopPreviewUri, setWorkshopPreviewUri] = useState<string | null>(null)
  const lastDecideRef = useRef<{ decision: 'approve' | 'reject'; reasonText: string } | null>(null)
  const [historyTick, setHistoryTick] = useState(0)

  const mechEstimateUrl = mechCase?.estimate_drive_url || selected?.estimate_drive_url
  const mechEstimatePath = mechCase?.estimate_storage_path || selected?.estimate_storage_path
  const hasMechEstimateDoc = Boolean(mechEstimateUrl || mechEstimatePath)
  const mechEstimateAmount = mechCase?.expected_invoice_amount ?? selected?.expected_invoice_amount

  const load = useCallback(async (isSilent = false) => {
    if (!token) return
    if (!isSilent) setLoading(true)
    setError(null)
    try {
      const [listResult, repairCard] = await Promise.all([
        customerListEstimates(token, selectedReg).catch(() => [] as Record<string, unknown>[]),
        customerGetRepairCard(token, selectedReg).catch(() => null),
      ])
      const list = listResult.map(parseEstimate)
      setRows(list)
      setBodyshopEstimateDoc(parseBodyshopEstimateDocument(repairCard))
      const amt = repairCard?.estimated_amount
      setBodyshopEstimateAmount(amt != null && !Number.isNaN(Number(amt)) ? Number(amt) : null)
      // If there's an active pending estimate requiring action, auto-select it
      const pendingIdx = list.findIndex(
        (e) => !e.status.toLowerCase().includes('approv') && !e.status.toLowerCase().includes('reject')
      )
      if (pendingIdx >= 0) {
        setSelectedIdx(pendingIdx)
      } else {
        setSelectedIdx((prev) => (prev < list.length ? prev : 0))
      }
    } catch (err) {
      if (!isSilent) {
        setError(err instanceof Error ? err.message : 'Unable to load estimates.')
      }
    } finally {
      if (!isSilent) setLoading(false)
    }
  }, [token, selectedReg])

  useFocusEffect(
    useCallback(() => {
      void load(false)
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') void load(true)
      }, CUSTOMER_ESTIMATE_POLL_MS)
      return () => clearInterval(timer)
    }, [load])
  )

  const onPullRefresh = useCallback(async () => {
    await load(true)
  }, [load])
  useCustomerScreenRefresh(onPullRefresh)

  const estimate = rows[selectedIdx]
  const kind = estimate ? estimateStatusKind(estimate.status) : 'pending'

  const advisorName =
    asText(repairCard?.sa_name)
    ?? asText(mechCase?.sa_name)
    ?? asText(selected?.sa_name)
    ?? asText(selected?.sa_display_name)
  const advisorPhone = getDirectAdvisorOrWorkshopPhone(
    {
      ...(repairCard ?? {}),
      ...(mechCase ?? {}),
      ...(selected as unknown as Record<string, unknown>),
    },
    advisorName,
  )

  const callServiceAdvisor = async () => {
    try {
      await Linking.openURL(`tel:${advisorPhone}`)
    } catch {
      Alert.alert('Call failed', 'Could not open the phone dialer.')
    }
  }

  const openWorkshopEstimate = async () => {
    if (!token) return
    setOpeningWorkshopDoc(true)
    try {
      if (isEffectiveMechanical && hasMechEstimateDoc) {
        await openReceptionDocument({
          driveUrl: mechEstimateUrl,
          storagePath: mechEstimatePath,
        })
        return
      }
      const result = await customerOpenBodyshopEstimateDocument(token, selectedReg, bodyshopEstimateDoc)
      if (result.mode === 'preview') {
        setWorkshopPreviewUri(result.uri)
      }
    } catch (err) {
      Alert.alert(
        'Workshop estimate',
        err instanceof Error ? err.message : 'Unable to open estimate document.'
      )
    } finally {
      setOpeningWorkshopDoc(false)
    }
  }

  const handleRemoveItem = (itemId: string) => {
    if (kind === 'approved') {
      Alert.alert('Locked', 'This quotation has been approved and locked. Items cannot be removed.')
      return
    }

    Alert.alert(
      'Remove Item',
      'Are you sure you want to remove this item from your quotation before approval?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            if (!estimate) return
            const updatedItems = estimate.items.filter((it) => it.id !== itemId)
            const updatedSubtotal = updatedItems.reduce(
              (sum, item) => sum + (item.total ?? ((item.quantity || 1) * (item.unit_price || 0))),
              0
            )

            let updatedGstTax: number | null = null
            if (estimate.gst_tax != null) {
              const origSub = estimate.subtotal || 0
              const gstRatio = origSub > 0 ? (estimate.gst_tax / origSub) : 0.18
              updatedGstTax = Math.round(updatedSubtotal * gstRatio)
            }

            const discount = estimate.discount || 0
            const updatedGrandTotal = Math.max(0, updatedSubtotal - discount + (updatedGstTax || 0))

            const updatedRows = rows.map((r, idx) =>
              idx === selectedIdx
                ? {
                    ...r,
                    items: updatedItems,
                    subtotal: updatedSubtotal,
                    gst_tax: updatedGstTax,
                    grand_total: updatedGrandTotal,
                  }
                : r
            )
            setRows(updatedRows)
          },
        },
      ]
    )
  }

  const decide = async (decision: 'approve' | 'reject') => {
    if (!token || !estimate?.estimate_id) return
    // Lock: if already approved, cannot reject or re-approve
    if (kind === 'approved') return

    const reasonText = rejectReason.trim()
    if (decision === 'reject' && !reasonText) return
    lastDecideRef.current = { decision, reasonText }

    // ── Optimistic Update Snapshot ─────────────────────────────────────────
    const prevRows = [...rows]
    const updatedStatus = decision === 'approve' ? 'Approved' : 'Rejected'
    const optimisticRows = rows.map((r, i) =>
      i === selectedIdx
        ? {
            ...r,
            status: updatedStatus,
            rejection_reason: decision === 'reject' ? reasonText : r.rejection_reason,
          }
        : r
    )

    // Apply optimistic state instantly
    setRows(optimisticRows)
    setShowReject(false)
    setRejectReason('')
    setToast({
      ok: decision === 'approve',
      msg:
        decision === 'approve'
          ? `Estimate #${estimate.estimate_no} Approved! Service Advisor & Technician notified.`
          : `Estimate #${estimate.estimate_no} Rejected. Service Advisor will create & send a revised estimate.`,
    })

    setBusy(true)
    setError(null)

    try {
      await customerSetEstimateDecision(
        token,
        estimate.estimate_id,
        decision,
        decision === 'reject' ? reasonText : undefined,
        selectedReg,
        estimate.items,
        {
          subtotal: estimate.subtotal,
          gst_tax: estimate.gst_tax,
          grand_total: estimate.grand_total,
        }
      )
      // Background sync fresh data
      const list = (await customerListEstimates(token, selectedReg)).map(parseEstimate)
      if (list.length > 0) setRows(list)
      setHistoryTick((t) => t + 1)
    } catch (err) {
      // Rollback to previous state on failure
      setRows(prevRows)
      setError(err instanceof Error ? err.message : 'Unable to update estimate. Changes rolled back.')
      setToast(null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <CustomerScreen
      title="Digital Service Estimate"
      subtitle="Transparent parts & labour quotation with instant approval"
    >
      <View className="flex-row items-center justify-between mb-3">
        <Text className="text-slate-500 text-xs font-bold">
          {rows.length > 0 ? `${rows.length} quotation(s) from workshop` : 'Waiting for workshop quotation'}
        </Text>
        <TouchableOpacity onPress={() => void load()} className="border border-slate-200 bg-white px-3 py-1.5 rounded-lg">
          <Text className="text-[12px] font-bold">{loading ? 'Checking…' : '🔄 Refresh'}</Text>
        </TouchableOpacity>
      </View>

      {toast ? <CustomerToast ok={toast.ok} message={toast.msg} /> : null}
      {error ? (
        <ModernErrorCard
          message={error}
          onRetry={() => {
            const last = lastDecideRef.current
            if (last) {
              setRejectReason(last.reasonText)
              void decide(last.decision)
            } else {
              void load(true)
            }
          }}
        />
      ) : null}

      {loading ? (
        <ActivityIndicator color="#2563eb" />
      ) : !estimate ? (
        isEffectiveMechanical && hasMechEstimateDoc ? (
          <CustomerCard>
            <Text className="text-slate-900 text-[16px] font-bold mb-1">Workshop Service Estimate</Text>
            <Text className="text-slate-500 text-[12px] mb-3">
              Quotation prepared by your Service Advisor for this service visit.
            </Text>
            {mechEstimateAmount != null && Number(mechEstimateAmount) > 0 ? (
              <Text className="text-emerald-700 font-extrabold text-[15px] mb-2">
                Estimated amount: {formatInr(Number(mechEstimateAmount))}
              </Text>
            ) : null}
            <PrimaryButton
              label={openingWorkshopDoc ? 'Opening…' : '📄 View Workshop Estimate Document'}
              onPress={() => void openWorkshopEstimate()}
              loading={openingWorkshopDoc}
            />
          </CustomerCard>
        ) : bodyshopEstimateDoc ? (
          <CustomerCard>
            <Text className="text-slate-900 text-[16px] font-bold mb-1">Workshop Repair Estimate</Text>
            <Text className="text-slate-500 text-[12px] mb-3">
              Uploaded by your Service Advisor for insurance / bodyshop repair (same file as workshop portal).
            </Text>
            {bodyshopEstimateAmount != null ? (
              <Text className="text-emerald-700 font-extrabold text-[15px] mb-2">
                Estimate amount: {formatInr(bodyshopEstimateAmount)}
              </Text>
            ) : null}
            <Text className="text-slate-600 text-[12.5px] mb-3" numberOfLines={2}>
              {String(bodyshopEstimateDoc.file_name || 'Estimate document')}
            </Text>
            <PrimaryButton
              label={openingWorkshopDoc ? 'Opening…' : '📄 View Workshop Estimate Document'}
              onPress={() => void openWorkshopEstimate()}
              loading={openingWorkshopDoc}
            />
          </CustomerCard>
        ) : (
          <CustomerCard>
            <Text className="text-slate-700">
              No estimate has been issued for this vehicle yet. Line items and totals appear only after the workshop sends a quotation.
            </Text>
          </CustomerCard>
        )
      ) : (
        <>
          {rows.length > 1 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} className="mb-3">
              {rows.map((row, idx) => {
                const state = estimateStatusKind(row.status)
                const selectedChip = idx === selectedIdx
                return (
                  <TouchableOpacity
                    key={row.estimate_id || idx}
                    onPress={() => setSelectedIdx(idx)}
                    className={`mr-2 px-3 py-2 rounded-xl border ${
                      selectedChip ? 'border-blue-600 bg-blue-50' : 'border-slate-200 bg-white'
                    }`}
                  >
                    <Text className="text-xs font-bold">
                      {state === 'approved' ? '✅' : state === 'rejected' ? '❌' : '⏳'} Quotation #{idx + 1}
                    </Text>
                    {row.grand_total != null ? (
                      <Text className="text-[11px] font-extrabold text-emerald-700 mt-0.5">
                        {formatInr(row.grand_total)}
                      </Text>
                    ) : null}
                  </TouchableOpacity>
                )
              })}
            </ScrollView>
          ) : null}

          <CustomerCard>
            <View className="flex-row items-start justify-between mb-3">
              <View className="flex-1 pr-2">
                <Text className="text-slate-900 text-[16px] font-bold">Quotation #{estimate.estimate_no}</Text>
                <Text className="text-slate-500 text-[12px]">Job Card #{dash(estimate.jc_number || selected?.jc_number)}</Text>
              </View>
              <View
                className={`px-2 py-1 rounded-full ${
                  kind === 'approved' ? 'bg-green-100' : kind === 'rejected' ? 'bg-red-100' : 'bg-blue-100'
                }`}
              >
                <Text
                  className={`text-[11px] font-bold ${
                    kind === 'approved' ? 'text-green-800' : kind === 'rejected' ? 'text-red-800' : 'text-blue-800'
                  }`}
                >
                  {kind === 'approved' ? '✅ Approved' : kind === 'rejected' ? '❌ Rejected' : '⏳ Action Required'}
                </Text>
              </View>
            </View>

            {estimate.items.length > 0 ? (
              <View className="mb-3">
                {kind !== 'approved' ? (
                  <Text className="text-[11.5px] text-blue-700 bg-blue-50 px-2.5 py-1.5 rounded-lg mb-2.5 font-medium">
                    💡 You can remove any unnecessary item before approving the quotation.
                  </Text>
                ) : null}
                <View className="flex-row border-b border-slate-200 pb-2 mb-1 items-center">
                  <Text className="flex-1 text-[11px] font-bold text-slate-500">Item / Description</Text>
                  <Text className="w-14 text-[11px] font-bold text-slate-500 text-center">Type</Text>
                  <Text className="w-20 text-[11px] font-bold text-slate-500 text-right">Amount</Text>
                  {kind !== 'approved' ? <View className="w-8" /> : null}
                </View>
                {estimate.items.map((item) => (
                  <View key={item.id} className="flex-row py-2 border-b border-slate-100 items-center">
                    <View className="flex-1 pr-2">
                      <Text className="text-[12.5px] font-semibold text-slate-900">{item.description}</Text>
                      {item.quantity != null && item.unit_price != null ? (
                        <Text className="text-[11px] text-slate-500">
                          Qty: {item.quantity} × {formatInr(item.unit_price)}
                        </Text>
                      ) : null}
                    </View>
                    <View className="w-14 items-center">
                      <Text
                        className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                          item.type.toLowerCase() === 'part' ? 'bg-sky-100 text-sky-800' : 'bg-purple-100 text-purple-800'
                        }`}
                      >
                        {item.type.toUpperCase()}
                      </Text>
                    </View>
                    <Text className="w-20 text-right text-[12.5px] font-bold">
                      {item.total != null ? formatInr(item.total) : '—'}
                    </Text>
                    {kind !== 'approved' ? (
                      <TouchableOpacity
                        onPress={() => handleRemoveItem(item.id)}
                        className="w-8 items-end pl-1 py-1"
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      >
                        <Text className="text-red-500 text-[14px]">🗑️</Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                ))}
              </View>
            ) : (
              <Text className="text-slate-600 text-[13px] mb-3">
                Line items have not been issued with this quotation yet.
              </Text>
            )}

            {estimate.subtotal != null || estimate.discount != null || estimate.gst_tax != null || estimate.grand_total != null ? (
              <View className="bg-slate-50 border border-slate-200 rounded-xl p-3 mb-3">
                {estimate.subtotal != null ? (
                  <View className="flex-row justify-between mb-1">
                    <Text className="text-slate-500 text-[12.5px]">Parts & Labour Subtotal</Text>
                    <Text className="font-semibold">{formatInr(estimate.subtotal)}</Text>
                  </View>
                ) : null}
                {estimate.discount != null && estimate.discount > 0 ? (
                  <View className="flex-row justify-between mb-1">
                    <Text className="text-emerald-700 text-[12.5px]">Special Discount</Text>
                    <Text className="text-emerald-700 font-semibold">- {formatInr(estimate.discount)}</Text>
                  </View>
                ) : null}
                {estimate.gst_tax != null ? (
                  <View className="flex-row justify-between mb-1">
                    <Text className="text-slate-500 text-[12.5px]">GST</Text>
                    <Text className="font-semibold">{formatInr(estimate.gst_tax)}</Text>
                  </View>
                ) : null}
                {estimate.grand_total != null ? (
                  <View className="flex-row justify-between pt-2 mt-1 border-t border-dashed border-slate-300">
                    <Text className="font-extrabold">Grand Total (Net Payable)</Text>
                    <Text className="font-extrabold text-[#00529B] text-[17px]">{formatInr(estimate.grand_total)}</Text>
                  </View>
                ) : null}
              </View>
            ) : null}

            {estimate.estimate_drive_url ? (
              <TouchableOpacity className="mb-3" onPress={() => void Linking.openURL(estimate.estimate_drive_url!)}>
                <Text className="text-blue-700 font-bold">📥 Open estimate document</Text>
              </TouchableOpacity>
            ) : null}

            {kind === 'rejected' && estimate.rejection_reason ? (
              <View className="bg-red-50 border border-red-200 rounded-lg p-3 mb-3">
                <Text className="text-red-800 text-xs">
                  <Text className="font-bold">Rejection Reason: </Text>
                  {estimate.rejection_reason}
                </Text>
              </View>
            ) : null}

            {kind === 'approved' ? (
              <View className="bg-emerald-50 border border-emerald-200 rounded-xl py-3 items-center">
                <Text className="text-emerald-800 font-extrabold">✅ You Have Approved This Quotation (Repair Authorized)</Text>
              </View>
            ) : kind === 'rejected' ? (
              <View className="bg-rose-50 border border-rose-200 rounded-xl py-3 items-center">
                <Text className="text-rose-800 font-bold text-center">
                  ❌ Quotation Rejected. Service Advisor will contact you with a revised quotation.
                </Text>
              </View>
            ) : (
              <View className="flex-row gap-2">
                <View className="flex-1">
                  <PrimaryButton
                    label="✅ Approve Estimate"
                    onPress={() => void decide('approve')}
                    loading={busy}
                    color="#16a34a"
                  />
                </View>
                <TouchableOpacity
                  className="flex-1 border border-red-300 rounded-[10px] py-3 items-center"
                  onPress={() => setShowReject(true)}
                  disabled={busy}
                >
                  <Text className="text-red-600 font-extrabold">❌ Reject / Need Revision</Text>
                </TouchableOpacity>
              </View>
            )}
          </CustomerCard>
        </>
      )}

      {token && selectedReg ? (
        <>
          <TouchableOpacity
            onPress={() => void callServiceAdvisor()}
            style={{
              marginTop: 8,
              marginBottom: 4,
              borderWidth: 1,
              borderColor: '#2563EB',
              borderRadius: 10,
              paddingVertical: 12,
              alignItems: 'center',
              backgroundColor: '#EFF6FF',
            }}
          >
            <Text style={{ color: '#2563EB', fontWeight: '800', fontSize: 14 }}>Call Service Advisor</Text>
          </TouchableOpacity>
          <CustomerApprovalHistorySection
            key={`est-hist-${historyTick}`}
            token={token}
            regNumber={selectedReg}
            kind="service_estimate"
            title="Service estimate history"
          />
        </>
      ) : null}

      <Modal visible={showReject} transparent animationType="fade" onRequestClose={() => setShowReject(false)}>
        <View className="flex-1 bg-black/60 items-center justify-center px-4">
          <View className="bg-white rounded-2xl p-5 w-full max-w-md">
            <Text className="text-slate-900 text-[16px] font-extrabold mb-1">Reason for Estimate Rejection</Text>
            <Text className="text-slate-500 text-xs mb-3">
              Please let your Service Advisor know why you are rejecting this quotation (e.g. price high, part not needed).
            </Text>
            <TextInput
              className="border border-slate-300 rounded-xl px-3 py-3 min-h-[90px] mb-4"
              placeholder="Enter reason for rejection…"
              value={rejectReason}
              onChangeText={setRejectReason}
              multiline
              textAlignVertical="top"
            />
            <View className="flex-row justify-end gap-2">
              <TouchableOpacity className="px-4 py-2" onPress={() => setShowReject(false)}>
                <Text className="text-slate-600 font-bold">Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                className="bg-red-600 px-4 py-2 rounded-lg"
                onPress={() => void decide('reject')}
                disabled={!rejectReason.trim() || busy}
              >
                <Text className="text-white font-bold">Submit Rejection</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={Boolean(workshopPreviewUri)}
        transparent
        animationType="fade"
        onRequestClose={() => setWorkshopPreviewUri(null)}
      >
        <View className="flex-1 bg-black/92 items-center justify-center p-4">
          <TouchableOpacity
            onPress={() => setWorkshopPreviewUri(null)}
            className="absolute top-12 right-6 w-10 h-10 rounded-full bg-white/20 items-center justify-center z-50"
          >
            <Text className="text-white font-black text-lg">×</Text>
          </TouchableOpacity>
          {workshopPreviewUri ? (
            <Image source={{ uri: workshopPreviewUri }} style={{ width: '100%', height: '82%' }} resizeMode="contain" />
          ) : null}
        </View>
      </Modal>
    </CustomerScreen>
  )
}
