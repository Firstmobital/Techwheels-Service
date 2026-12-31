/**
 * mobile/src/app/(tabs)/reception.tsx
 * Mobile mirror of web ReceptionPage — business logic 100% identical to web.
 * UI is mobile-specific (React Native). All data columns, filtering, validation,
 * SA logic, and bodyshop card creation match the web version exactly.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Modal, Platform,
  RefreshControl, ScrollView, Text, TextInput, TouchableOpacity, View,
} from 'react-native'
import { useFocusEffect } from 'expo-router'
import { SafeAreaView } from 'react-native-safe-area-context'
import { StaffNavigationChrome } from '../../components/staff/StaffScreenShell'
import { OptimisticActionErrorBar } from '../../components/OptimisticActionErrorBar'
import { useOptimisticAction } from '../../hooks/useOptimisticAction'
import { useListSearch } from '../../hooks/useListSearch'
import { supabase } from '../../lib/supabase'
import { isServiceAdvisorRole } from '../../lib/businessRoles'
import { useAuth } from '../../context/AuthContext'
import { getReceptionRevisitContext, type ReceptionRevisitContext } from '../../lib/api/receptionRevisit'
import { getReceptionUpdationContext, type ReceptionUpdationContext } from '../../lib/api/receptionUpdation'
import { lookupVehicleByRegNumber, type VehicleLookupResult } from '../../lib/api/vehicleLookup'
import { fetchReceptionEntriesLegacyFull } from '../../lib/staff/staffListLoadLegacy'
import { JobCardPendingBar } from '../../components/staff/JobCardPendingBar'
import { PickupInwardDue } from '../../components/staff/PickupInwardDue'
import { pickupPrefill, type ReceptionPickupDue } from '../../lib/api/receptionPickups'
import { fillBlanks, parseReceptionDuplicate, REPEAT_REASON_MIN, type ReceptionDuplicate } from '../../lib/receptionDuplicate'
import { ACCIDENT_KM_ERROR, isAccidentKmRequired, isAccidentServiceType, parseKmInput } from '../../lib/receptionKm'
import { StaffListLoadErrorBanner } from '../../components/staff/StaffListLoadErrorBanner'

// ─── Constants (exact match with web ReceptionPage) ─────────────────────────────
const SOURCE_OPTIONS = ['Self', 'Driver Pickup', 'Walk-in', 'RSA']

const RECEPTION_SERVICE_TYPE_OPTIONS = [
  'Running Repairs', 'First Free Service', 'Second Free Service',
  'Third Free Service', 'Paid Service', 'Mini Paid Service', 'Accident', 'Rusting',
  'PDI', 'Campaign', 'E Breakdown', 'Updation',
]

const FLOOR_INCHARGE_SERVICE_TYPES = new Set([
  'Running Repairs',
  'First Free Service',
  'Second Free Service',
  'Third Free Service',
  'Paid Service',
  'Mini Paid Service',
  'Updation',
  'E Breakdown',
  'Campaign',
])

function isFloorInchargeServiceType(serviceType: string | null | undefined): boolean {
  const normalized = String(serviceType ?? '').trim()
  return normalized.length > 0 && FLOOR_INCHARGE_SERVICE_TYPES.has(normalized)
}

const SERVICE_TYPE_ABB: Record<string, string> = {
  'running repairs': 'RR', 'first free service': 'FFS', 'second free service': 'SFS',
  'third free service': 'TFS', 'paid service': 'PS', 'mini paid service': 'MPS', 'accident': 'ACC',
  'rusting': 'RST', 'pdi': 'PDI', 'campaign': 'CMP', 'e breakdown': 'EBD',
  'updation': 'UPD', 'null': 'NULL',
}

const ST_COLOR: Record<string, { bg: string; text: string }> = {
  'RR':  { bg: '#eff6ff', text: '#2563eb' }, 'FFS': { bg: '#f0fdf4', text: '#16a34a' },
  'SFS': { bg: '#f0fdf4', text: '#15803d' }, 'TFS': { bg: '#dcfce7', text: '#14532d' },
  'PS':  { bg: '#faf5ff', text: '#7c3aed' }, 'ACC': { bg: '#fef2f2', text: '#dc2626' },
  'RST': { bg: '#fff7ed', text: '#c2410c' }, 'PDI': { bg: '#f0f9ff', text: '#0284c7' },
  'CMP': { bg: '#fffbeb', text: '#b45309' }, 'EBD': { bg: '#fdf4ff', text: '#a21caf' },
  'UPD': { bg: '#f8fafc', text: '#475569' }, 'NULL': { bg: '#f1f5f9', text: '#94a3b8' },
}

// Exact same select columns as web RECEPTION_ENTRY_SELECT_COLUMNS
const ENTRY_SELECT = [
  'id', 'dealer_code', 'reg_number', 'model', 'service_type',
  'sa_name', 'sa_employee_code', 'sa_display_name', 'jc_number',
  'owner_name', 'owner_phone', 'branch', 'location', 'portal',
  'branch_label', 'km_reading', 'source', 'remark',
  'is_revisit', 'prior_reception_entry_id', 'suggested_technician_code', 'suggested_technician_name',
  'has_updation_available', 'updation_code', 'updation_name',
  'created_by', 'created_at', 'updated_at',
].join(', ')

// ─── Types (mirrors web ReceptionEntryRow) ────────────────────────────────────
interface ReceptionEntry {
  id: number
  dealer_code: string | null
  reg_number: string
  model: string | null
  service_type: string | null
  sa_name: string | null
  sa_employee_code: string | null
  sa_display_name: string | null
  jc_number: string | null
  owner_name: string | null
  owner_phone: string | null
  branch: string | null
  location: string | null
  portal: string | null
  branch_label: string | null
  km_reading: number | null
  source: string
  remark: string | null
  is_revisit?: boolean
  has_updation_available?: boolean
  updation_code?: string | null
  updation_name?: string | null
  prior_reception_entry_id?: number | null
  suggested_technician_code?: string | null
  suggested_technician_name?: string | null
  created_by: string
  created_at: string
  updated_at: string | null
  fuel_type?: string | null  // runtime-enriched, not in DB
}

interface Employee {
  employee_code: string
  employee_name: string
  department: string | null
  fuel_type: string | null
  role: string | null
  location: string | null
}

type FormState = {
  reg_number: string
  km_reading: string
  model: string
  service_type: string
  fuel_type: 'EV' | 'PV' | ''
  sa_employee_code: string
  owner_name: string
  owner_phone: string
  source: string
}

const EMPTY_FORM: FormState = {
  reg_number: '', km_reading: '', model: '', service_type: '',
  fuel_type: '', sa_employee_code: '', owner_name: '', owner_phone: '', source: '',
}

// ─── Pure helpers — exact same logic as web ──────────────────────────────────
function normalizeServiceType(v: string | null | undefined): string {
  const s = String(v ?? '').trim()
  if (!s || s.toLowerCase() === 'null') return 'Null'
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function getServiceTypeAbbr(st: string | null | undefined): string {
  const key = normalizeServiceType(st).toLowerCase()
  return SERVICE_TYPE_ABB[key] ?? (st?.slice(0, 3).toUpperCase() ?? '?')
}

function normalizeDept(v: string | null | undefined): string {
  const s = String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
  if (s === 'BODYSHOP') return 'BODY SHOP'
  return s
}

// Exact web: Accident->BODY SHOP, PDI->PDI, else->SERVICE
function getRequiredDeptForServiceType(st: string | null | undefined): 'SERVICE' | 'BODY SHOP' | 'PDI' {
  const key = normalizeServiceType(st).toLowerCase()
  if (key === 'accident') return 'BODY SHOP'
  if (key === 'pdi') return 'PDI'
  return 'SERVICE'
}

// Exact web: EV if contains EV, else PV
function normFuelBucket(v: string | null | undefined): 'EV' | 'PV' | '' {
  const s = String(v ?? '').trim().toUpperCase()
  if (!s) return ''
  return s.includes('EV') ? 'EV' : 'PV'
}

// Exact web: model contains EV => EV, else PV
function inferFuelFromModel(model: string | null | undefined): 'EV' | 'PV' {
  return String(model ?? '').trim().toUpperCase().includes('EV') ? 'EV' : 'PV'
}

// Exact web: Accident exempt from fuel filter
function shouldApplyFuelFilter(st: string | null | undefined): boolean {
  return normalizeServiceType(st).toLowerCase() !== 'accident'
}

function getLocationLabel(branch: string | null | undefined): string {
  return String(branch ?? '').trim() || 'Unknown'
}

function getFuelTypeLabel(v: string | null | undefined): string {
  const s = String(v ?? '').trim().toUpperCase()
  if (!s) return 'Unknown'
  return s.includes('EV') ? 'EV' : 'PV'
}

// Exact web: derive fuel from portal column, then employee lookup
function getEntryFuelLabel(
  entry: ReceptionEntry,
  empFuelByCode: Map<string, string>,
  empFuelByName: Map<string, string>,
): string {
  const raw = String(entry.portal ?? entry.fuel_type ?? '').trim()
  if (raw) return raw
  const code = String(entry.sa_employee_code ?? '').trim().toUpperCase()
  if (code) { const v = empFuelByCode.get(code); if (v) return v }
  const name = String(entry.sa_name ?? '').trim().toLowerCase()
  if (name) { const v = empFuelByName.get(name); if (v) return v }
  return 'Unknown'
}

// Exact web IST today key
function getTodayKey(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date())
}

function getEntryDateKey(createdAt: string): string {
  const d = new Date(createdAt)
  if (isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d)
}

function normalizePhone(v: string | null | undefined): string | null {
  const digits = String(v ?? '').replace(/\D/g, '')
  if (!digits) return null
  return digits.slice(0, 10)
}

// ─── Supabase helpers (mirrors web reception.ts) ──────────────────────────────

const MOBILE_RECEPTION_LOOKBACK_DAYS = 30

function getIstDayBounds(dayKey: string): { from: string; to: string } {
  return {
    from: new Date(`${dayKey}T00:00:00+05:30`).toISOString(),
    to: new Date(`${dayKey}T23:59:59.999+05:30`).toISOString(),
  }
}

function getMobileReceptionRange(listMode: 'today' | 'month'): { from: string; to: string } {
  const to = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
  if (listMode === 'today') {
    return { ...getIstDayBounds(getTodayKey()), to }
  }
  const d = new Date()
  d.setDate(d.getDate() - MOBILE_RECEPTION_LOOKBACK_DAYS)
  return { from: d.toISOString(), to }
}

async function getEmployeeNameByCode(code: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('employee_master')
    .select('employee_name')
    .eq('employee_code', code)
    .single()
  if (error || !data) return null
  return String((data as { employee_name?: string }).employee_name ?? '').trim() || null
}

// Exact web enrichEntriesWithEmployeeBranch
async function enrichEntries(entries: ReceptionEntry[]): Promise<ReceptionEntry[]> {
  const needEnrich = entries.filter(e => !e.branch && e.sa_employee_code)
  if (!needEnrich.length) return entries
  const codes = [...new Set(needEnrich.map(e => e.sa_employee_code).filter(Boolean))] as string[]
  const { data: emps } = await supabase
    .from('employee_master')
    .select('employee_code, location, fuel_type')
    .in('employee_code', codes)
  const metaMap = new Map<string, { location: string; fuelType: string }>(
    (emps ?? []).map((emp: { employee_code?: string; location?: string | null; fuel_type?: string | null }) => [
      String(emp.employee_code ?? '').trim().toUpperCase(),
      { location: String(emp.location ?? '').trim(), fuelType: String(emp.fuel_type ?? '').trim() },
    ])
  )
  return entries.map(e => {
    if (!e.sa_employee_code) return e
    const meta = metaMap.get(e.sa_employee_code.trim().toUpperCase())
    if (!meta) return e
    const nextBranch = meta.location || e.branch || null
    const nextFuel = meta.fuelType || e.fuel_type || null
    return { ...e, branch: nextBranch, fuel_type: nextFuel }
  })
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function ReceptionScreen() {
  const optimistic = useOptimisticAction()
  const { user } = useAuth()

  const [entries, setEntries] = useState<ReceptionEntry[]>([])
  const [employees, setEmployees] = useState<Employee[]>([])
  const [modelOptions, setModelOptions] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [canDelete, setCanDelete] = useState(false)

  const [listMode, setListMode] = useState<'today' | 'month'>('today')
  const [selectedLocation, setSelectedLocation] = useState<string>('all')
  const [selectedFuelType, setSelectedFuelType] = useState<string>('all')
  const [selectedServiceType, setSelectedServiceType] = useState<string>('all')
  const listSearch = useListSearch()
  const [loadError, setLoadError] = useState<string | null>(null)
  const loadSeqRef = useRef(0)

  const [showModal, setShowModal] = useState(false)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  // The server found this car already entered as Accident; for = the car it answered about.
  const [duplicate, setDuplicate] = useState<(ReceptionDuplicate & { for: string }) | null>(null)
  const [repeatReason, setRepeatReason] = useState('')

  const [showPicker, setShowPicker] = useState<'model' | 'service_type' | 'source' | 'sa' | null>(null)
  const [pickerSearch, setPickerSearch] = useState('')
  const [revisitContext, setRevisitContext] = useState<ReceptionRevisitContext | null>(null)
  const [vehicleInfo, setVehicleInfo] = useState<VehicleLookupResult | null>(null)
  const [vehicleLooking, setVehicleLooking] = useState(false)
  const [vehicleError, setVehicleError] = useState<string | null>(null)
  const vehicleDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Only the newest lookup may fill the form (a slower one can belong to another car).
  const vehicleLookupSeq = useRef(0)
  // Picked-up car this new entry is for.
  const [pickupTrip, setPickupTrip] = useState<ReceptionPickupDue | null>(null)
  const [pickupRefreshKey, setPickupRefreshKey] = useState(0)
  const [revisitChecking, setRevisitChecking] = useState(false)
  const [updationContext, setUpdationContext] = useState<ReceptionUpdationContext | null>(null)
  const [updationChecking, setUpdationChecking] = useState(false)
  const revisitDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const updationDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const reloadEntries = useCallback(
    async (searchQuery: string): Promise<string | null> => {
      const range = getMobileReceptionRange(listMode)
      const rows = await fetchReceptionEntriesLegacyFull({
        createdAtFrom: range.from,
        createdAtTo: range.to,
        searchQuery: searchQuery.trim() || null,
      })
      const enriched = await enrichEntries(rows as unknown as ReceptionEntry[])
      setEntries(enriched)
      return null
    },
    [listMode],
  )

  const loadAll = useCallback(async (isRefresh = false) => {
    const seq = ++loadSeqRef.current
    if (!isRefresh) setLoading(true)
    else setRefreshing(true)
    setLoadError(null)
    try {
      const [empRes, modelsRes, listErr] = await Promise.all([
        supabase
          .from('employee_master')
          .select('employee_code,employee_name,department,fuel_type,role,location')
          .eq('is_active', true)
          .order('employee_name'),
        supabase
          .from('settings_model_options')
          .select('model_name')
          .eq('is_active', true)
          .order('sort_order', { ascending: true })
          .order('model_name', { ascending: true }),
        reloadEntries(''),
      ])
      if (seq !== loadSeqRef.current) return
      if (listErr) setLoadError(listErr)

      const empData = (empRes.data ?? []) as Employee[]
      const seenCodes = new Set<string>()
      setEmployees(
        empData
          .filter(
            (e) =>
              isServiceAdvisorRole(e.role) && String(e.employee_code ?? '').trim().length > 0,
          )
          .filter((e) => {
            const code = String(e.employee_code ?? '').trim().toUpperCase()
            if (seenCodes.has(code)) return false
            seenCodes.add(code)
            return true
          }),
      )

      if (modelsRes.data && modelsRes.data.length > 0) {
        setModelOptions([
          ...new Set(
            (modelsRes.data as { model_name: string }[])
              .map((r) => String(r.model_name ?? '').trim())
              .filter(Boolean),
          ),
        ])
      }
    } catch (e) {
      if (seq !== loadSeqRef.current) return
      setLoadError(e instanceof Error ? e.message : 'Reception load failed')
      console.warn('Reception load failed:', e)
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [reloadEntries])

  useFocusEffect(useCallback(() => { void loadAll() }, [loadAll]))

  useEffect(() => {
    let mounted = true
    void supabase.rpc('has_module_delete', { p_module: 'reception' }).then(({ data }) => {
      if (mounted) setCanDelete(Boolean(data))
    })
    return () => {
      mounted = false
    }
  }, [])

  // ── Derived state ─────────────────────────────────────────────────────────
  const todayKey = useMemo(() => getTodayKey(), [])
  const todayEntries = useMemo(() =>
    entries.filter(e => getEntryDateKey(e.created_at) === todayKey), [entries, todayKey])
  const baseEntries = useMemo(() =>
    todayEntries, [todayEntries])  // Always show today's entries only

  const empFuelByCode = useMemo(() =>
    new Map(employees.map(e => [String(e.employee_code ?? '').trim().toUpperCase(), getFuelTypeLabel(e.fuel_type)])),
    [employees])
  const empFuelByName = useMemo(() =>
    new Map(employees.map(e => [String(e.employee_name ?? '').trim().toLowerCase(), getFuelTypeLabel(e.fuel_type)])),
    [employees])

  const locationOptions = useMemo(() => {
    const vals = [...new Set(baseEntries.map(e => getLocationLabel(e.branch)))]
    return vals.sort((a, b) => a.localeCompare(b))
  }, [baseEntries])

  const locFiltered = useMemo(() =>
    selectedLocation === 'all' ? baseEntries
      : baseEntries.filter(e => getLocationLabel(e.branch) === selectedLocation),
    [baseEntries, selectedLocation])

  const fuelTypeOptions = useMemo(() => {
    const vals = [...new Set(locFiltered.map(e => getEntryFuelLabel(e, empFuelByCode, empFuelByName)))]
    return vals.sort((a, b) => a.localeCompare(b))
  }, [locFiltered, empFuelByCode, empFuelByName])

  const fuelFiltered = useMemo(() =>
    selectedFuelType === 'all' ? locFiltered
      : locFiltered.filter(e => getEntryFuelLabel(e, empFuelByCode, empFuelByName) === selectedFuelType),
    [locFiltered, selectedFuelType, empFuelByCode, empFuelByName])

  const serviceTypeCounts = useMemo(() => {
    const m = new Map<string, number>()
    fuelFiltered.forEach(e => {
      const label = normalizeServiceType(e.service_type)
      m.set(label, (m.get(label) ?? 0) + 1)
    })
    return m
  }, [fuelFiltered])

  const stFiltered = useMemo(() =>
    selectedServiceType === 'all' ? fuelFiltered
      : fuelFiltered.filter(e => normalizeServiceType(e.service_type) === selectedServiceType),
    [fuelFiltered, selectedServiceType])

  const displayEntries = useMemo(() => {
    const q = listSearch.appliedNorm
    if (!q) return stFiltered
    return stFiltered.filter(e =>
      (e.reg_number ?? '').toLowerCase().includes(q) ||
      (e.model ?? '').toLowerCase().includes(q) ||
      (e.sa_name ?? '').toLowerCase().includes(q) ||
      (e.sa_display_name ?? '').toLowerCase().includes(q) ||
      (e.jc_number ?? '').toLowerCase().includes(q) ||
      (e.owner_name ?? '').toLowerCase().includes(q)
    )
  }, [stFiltered, listSearch.appliedNorm])

  // ── SA dropdown — STRICT fuel_type filter: EV shows EV SAs only, PV shows PV SAs only ────
  // Rule: fuel_type MUST be selected first; model inference never overrides explicit fuel selection
  const filteredSAs = useMemo(() => {
    // If no fuel type selected, return empty — user must pick EV or PV first
    if (!form.fuel_type) return []
    const reqDept = getRequiredDeptForServiceType(form.service_type)
    const useFuel = shouldApplyFuelFilter(form.service_type)
    const hasServiceType = !!form.service_type.trim()
    return employees
      .filter(e => {
        const dept = normalizeDept(e.department)
        // Department filter (service type driven)
        if (hasServiceType && dept !== reqDept) return false
        // Only show Sitapura location SAs
        const empLoc = String(e.location ?? '').trim().toLowerCase()
        if (empLoc !== 'sitapura') return false
        // Accident: skip fuel filter
        if (!useFuel) return true
        // Strict: EV fuel → EV SAs only, PV fuel → PV SAs only
        return normFuelBucket(e.fuel_type) === (form.fuel_type as 'EV' | 'PV')
      })
      .sort((a, b) => a.employee_name.localeCompare(b.employee_name))
  }, [employees, form.service_type, form.fuel_type])

  // Clear SA when it's no longer valid after service_type / fuel_type / model change
  useEffect(() => {
    if (!form.sa_employee_code) return
    if (revisitContext?.is_revisit) return
    const code = form.sa_employee_code.trim().toUpperCase()
    const valid = filteredSAs.some(e => e.employee_code.trim().toUpperCase() === code)
    if (!valid) setForm(p => ({ ...p, sa_employee_code: '' }))
  }, [form.sa_employee_code, filteredSAs, revisitContext?.is_revisit])

  async function checkRevisitForReg(
    regNumber: string,
    serviceType: string,
    excludeEntryId?: number | null,
  ) {
    const normalized = regNumber.trim().toUpperCase()
    if (!normalized || !isFloorInchargeServiceType(serviceType)) {
      setRevisitContext(null)
      return
    }

    setRevisitChecking(true)
    const result = await getReceptionRevisitContext(normalized, serviceType, excludeEntryId ?? null)
    setRevisitChecking(false)

    if (result.error || !result.data) {
      setRevisitContext(null)
      return
    }

    setRevisitContext(result.data)

    if (result.data.is_revisit && result.data.prior_entry?.sa_employee_code) {
      const priorCode = result.data.prior_entry.sa_employee_code.trim().toUpperCase()
      const existsInMaster = employees.some(
        (employee) => String(employee.employee_code ?? '').trim().toUpperCase() === priorCode,
      )
      if (existsInMaster) {
        setForm((prev) => ({ ...prev, sa_employee_code: priorCode }))
      }
    }
  }

  function scheduleRevisitCheck(
    regNumber: string,
    serviceType: string,
    excludeEntryId?: number | null,
  ) {
    if (revisitDebounceRef.current) clearTimeout(revisitDebounceRef.current)
    revisitDebounceRef.current = setTimeout(() => {
      void checkRevisitForReg(regNumber, serviceType, excludeEntryId)
    }, 400)
  }

  async function checkUpdationForReg(regNumber: string) {
    const normalized = regNumber.trim().toUpperCase()
    if (!normalized) {
      setUpdationContext(null)
      return
    }

    setUpdationChecking(true)
    const result = await getReceptionUpdationContext(normalized)
    setUpdationChecking(false)

    if (result.error || !result.data) {
      setUpdationContext(null)
      return
    }

    setUpdationContext(result.data)
  }

  function scheduleUpdationCheck(regNumber: string) {
    if (updationDebounceRef.current) clearTimeout(updationDebounceRef.current)
    updationDebounceRef.current = setTimeout(() => {
      void checkUpdationForReg(regNumber)
    }, 400)
  }

  /** keepFilled: details from the driver's trip stay; the lookup only fills what is empty. */
  function scheduleVehicleLookup(regNumber: string, keepFilled = false) {
    if (vehicleDebounceRef.current) clearTimeout(vehicleDebounceRef.current)
    const seq = ++vehicleLookupSeq.current
    setVehicleInfo(null)
    setVehicleError(null)
    const normalized = regNumber.trim().toUpperCase()
    if (!normalized || normalized.length < 4) {
      setVehicleLooking(false)
      return
    }
    setVehicleLooking(true)
    vehicleDebounceRef.current = setTimeout(async () => {
      const result = await lookupVehicleByRegNumber(normalized)
      if (seq !== vehicleLookupSeq.current) return
      setVehicleLooking(false)
      if (result.error || !result.data) {
        setVehicleError('Failed to lookup vehicle.')
        return
      }
      const info = result.data
      setVehicleInfo(info)
      if (info.found) {
        setForm((prev) => ({
          ...prev,
          model: (keepFilled && prev.model) || (info.model ?? prev.model),
          owner_name: (keepFilled && prev.owner_name) || (info.owner_name ?? prev.owner_name),
          owner_phone: (keepFilled && prev.owner_phone) || (info.owner_phone ?? prev.owner_phone),
          ...(info.vehicle_type && !(keepFilled && prev.fuel_type) ? { fuel_type: info.vehicle_type } : {}),
          ...(info.sa_employee_code ? { sa_employee_code: info.sa_employee_code } : {}),
        }))
      } else if (!keepFilled) {
        setVehicleError('Vehicle details not found. Please enter manually.')
      }
    }, 700)
  }

  // ── Form actions ──────────────────────────────────────────────────────────
  function openAdd() {
    vehicleLookupSeq.current += 1
    if (vehicleDebounceRef.current) clearTimeout(vehicleDebounceRef.current)
    setPickupTrip(null); setDuplicate(null); setForm(EMPTY_FORM); setEditingId(null); setFormError(null); setRevisitContext(null); setUpdationContext(null); setVehicleInfo(null); setVehicleError(null); setVehicleLooking(false); setShowModal(true)
  }

  function openPickup(trip: ReceptionPickupDue) {
    openAdd()
    const filled = pickupPrefill(trip, modelOptions)
    setPickupTrip(trip)
    setForm({ ...EMPTY_FORM, ...filled })
    scheduleUpdationCheck(filled.reg_number)
    scheduleVehicleLookup(filled.reg_number, true)
  }

  async function openDuplicateEntry() {
    if (!duplicate) return
    setSaving(true)
    const { data, error } = await supabase.from('service_reception_entries').select(ENTRY_SELECT).eq('id', duplicate.entryId).maybeSingle()
    setSaving(false)
    if (error || !data) {
      setFormError(error?.message ?? `You cannot open this entry. Ask ${duplicate.saName ?? 'the Service Advisor'} to update it.`)
      return
    }
    optimistic.clearFailure()
    openEdit(fillBlanks(data as unknown as ReceptionEntry, { km_reading: parseKmInput(form.km_reading), jc_number: null }))
  }

  function openEdit(entry: ReceptionEntry) {
    setPickupTrip(null)
    setDuplicate(null)
    const entryFuel = (() => {
      const raw = String(entry.portal ?? entry.fuel_type ?? '').trim().toUpperCase()
      if (raw.includes('EV')) return 'EV' as const
      if (raw.includes('PV')) return 'PV' as const
      return '' as const
    })()
    setForm({
      reg_number:       entry.reg_number ?? '',
      km_reading:       entry.km_reading != null ? String(entry.km_reading) : '',
      model:            entry.model ?? '',
      service_type:     entry.service_type ?? '',
      fuel_type:        entryFuel,
      sa_employee_code: entry.sa_employee_code ?? '',
      owner_name:       entry.owner_name ?? '',
      owner_phone:      entry.owner_phone ?? '',
      source:           entry.source ?? '',
    })
    setEditingId(entry.id); setFormError(null); setShowModal(true)
    void checkRevisitForReg(entry.reg_number ?? '', entry.service_type ?? '', entry.id)
    void checkUpdationForReg(entry.reg_number ?? '')
  }

  const kmRequired = isAccidentKmRequired(
    form.service_type,
    editingId === null ? null : entries.find((e) => e.id === editingId),
  )

  // ── Save — exact web validation + payload + bodyshop card logic ───────────
  async function handleSave(reason: string | null = null) {
    setFormError(null)

    // Exact web required-field check
    if (!form.reg_number.trim() || !form.model.trim() || !form.sa_employee_code.trim() ||
        !form.owner_name.trim() || !form.owner_phone.trim() || !form.source.trim()) {
      setFormError('Please fill all required fields: Registration No, Model, SA Name, Owner Name, Owner Phone, Source')
      return
    }
    if (pickupTrip && !form.service_type.trim()) {
      setFormError('Please select the Service Type for this pickup car')
      return
    }
    if (kmRequired && !parseKmInput(form.km_reading)) {
      setFormError(ACCIDENT_KM_ERROR)
      return
    }
    if (form.reg_number.trim().length > 10) {
      setFormError('Registration number must be 10 characters or less')
      return
    }
    if (form.owner_phone.replace(/\D/g, '').length !== 10) {
      setFormError('Owner phone must be exactly 10 digits')
      return
    }

    const payload = {
      reg_number:       form.reg_number.trim().toUpperCase(),
      model:            form.model.trim() || null,
      service_type:     form.service_type.trim() || null,
      sa_employee_code: form.sa_employee_code.trim().toUpperCase(),
      owner_name:       form.owner_name.trim() || null,
      owner_phone:      normalizePhone(form.owner_phone),
      km_reading:       parseKmInput(form.km_reading),
      source:           form.source.trim(),
      branch:           null as string | null,
      portal:           form.fuel_type || null,
    }

    setSaving(true)
    const saName = await getEmployeeNameByCode(payload.sa_employee_code)
    if (!saName) {
      setSaving(false)
      setFormError(`Employee code '${payload.sa_employee_code}' not found`)
      return
    }

    const isCreate = editingId === null
    const editId = editingId
    const prevEntries = entries
    const prevForm = form
    const prevShowModal = showModal
    const serviceTypeForAccident = form.service_type
    const pickup = isCreate ? pickupTrip : null

    await optimistic.run('reception-save', {
      apply: () => {
        setSaving(true)
        setShowModal(false)
        setForm(EMPTY_FORM)
        setEditingId(null)
        if (!isCreate && editId !== null) {
          setEntries(prev => prev.map(e => e.id === editId ? {
            ...e,
            reg_number: payload.reg_number,
            model: payload.model ?? e.model,
            service_type: payload.service_type,
            sa_employee_code: payload.sa_employee_code,
            sa_name: saName,
            sa_display_name: saName,
            owner_name: payload.owner_name,
            owner_phone: payload.owner_phone,
            km_reading: payload.km_reading,
            source: payload.source,
            portal: payload.portal,
          } : e))
        } else {
          const optimisticEntry = {
            id: -Date.now(),
            jc_number: '…',
            created_at: new Date().toISOString(),
            reg_number: payload.reg_number,
            model: payload.model,
            service_type: payload.service_type,
            sa_employee_code: payload.sa_employee_code,
            sa_name: saName,
            sa_display_name: saName,
            owner_name: payload.owner_name,
            owner_phone: payload.owner_phone,
            km_reading: payload.km_reading,
            source: payload.source,
            portal: payload.portal,
            branch: null,
          } as ReceptionEntry
          setEntries(prev => [optimisticEntry, ...prev])
        }
      },
      rollback: () => {
        setEntries(prevEntries)
        setForm(prevForm)
        setEditingId(editId)
        setShowModal(prevShowModal)
        setSaving(false)
      },
      execute: async () => {
        let resultData: ReceptionEntry | null = null
        if (isCreate) {
          const args = {
            p_reg_number: payload.reg_number,
            p_model: payload.model,
            p_service_type: payload.service_type,
            p_sa_employee_code: payload.sa_employee_code,
            p_owner_name: payload.owner_name,
            p_owner_phone: payload.owner_phone,
            p_km_reading: payload.km_reading,
            p_branch: payload.branch,
            p_portal: payload.portal,
            ...(reason ? { p_repeat_reason: reason } : {}),
          }
          const { data, error } = pickup
            ? await supabase.rpc('reception_inward_from_trip', { ...args, p_trip_id: pickup.trip_id })
            : await supabase.rpc('create_reception_entry', { ...args, p_source: payload.source })
          resultData = (Array.isArray(data) ? data[0] : data) as ReceptionEntry | null
          const repeat = parseReceptionDuplicate(error)
          if (repeat) {
            setRepeatReason('')
            setDuplicate({ ...repeat, for: payload.reg_number })
            throw new Error(repeat.message)
          }
          if (error) throw new Error(error.message)
        } else if (editId !== null) {
          // The form has no job card field and the server clears what is not sent, so send the saved one back.
          const { data: current, error: currentError } = await supabase
            .from('service_reception_entries').select('jc_number').eq('id', editId).single()
          if (currentError) throw new Error(currentError.message)
          const { data, error } = await supabase.rpc('update_reception_entry', {
            p_reception_entry_id: editId,
            p_reg_number: payload.reg_number,
            p_model: payload.model,
            p_service_type: payload.service_type,
            p_sa_employee_code: payload.sa_employee_code,
            p_owner_name: payload.owner_name,
            p_owner_phone: payload.owner_phone,
            p_source: payload.source,
            p_km_reading: payload.km_reading,
            p_jc_number: (current as { jc_number: string | null }).jc_number,
            p_branch: payload.branch,
            p_portal: payload.portal,
          })
          resultData = (Array.isArray(data) ? data[0] : data) as ReceptionEntry | null
          if (error) throw new Error(error.message)
        }

        if (isCreate && serviceTypeForAccident === 'Accident' && resultData) {
          const entry = resultData
          const jcNo = String(entry.jc_number ?? '').trim().toUpperCase()
          const receptionEntryId = Number(entry.id)
          let existingCard: { id: number } | null = null
          if (isFinite(receptionEntryId)) {
            const { data: byRec } = await supabase
              .from('bodyshop_repair_cards')
              .select('id')
              .eq('reception_entry_id', receptionEntryId)
              .order('updated_at', { ascending: false })
              .order('created_at', { ascending: false })
              .limit(1)
            existingCard = ((byRec ?? []) as { id: number }[])[0] ?? null
          }
          if (!existingCard && jcNo) {
            const { data: byJc } = await supabase
              .from('bodyshop_repair_cards')
              .select('id')
              .eq('job_card_no', jcNo)
              .order('updated_at', { ascending: false })
              .order('created_at', { ascending: false })
              .limit(1)
            existingCard = ((byJc ?? []) as { id: number }[])[0] ?? null
          }
          if (!existingCard) {
            await supabase.from('bodyshop_repair_cards').insert({
              reception_entry_id: isFinite(receptionEntryId) ? receptionEntryId : null,
              job_card_no: jcNo || '',
              reg_number: payload.reg_number,
              customer_name: payload.owner_name,
              customer_phone: payload.owner_phone,
              customer_type: null,
              branch: entry.branch ?? null,
              sa_name: saName,
              current_stage: 1,
              current_stage_name: 'Vehicle Receiving',
              overall_status: 'active',
              received_at: new Date().toISOString(),
            })
          }
        }
        await loadAll()
      },
      onSuccess: () => {
        setSaving(false)
        // Close the filled form: a second tap on Create would enter the car again.
        setShowModal(false)
        setDuplicate(null)
        setForm(EMPTY_FORM)
        setEditingId(null)
        setPickupTrip((p) => (p === pickup ? null : p))
        setPickupRefreshKey((k) => k + 1)
        Alert.alert('Success', isCreate ? 'Entry created successfully' : 'Entry updated successfully')
      },
      errorMessage: (err) => {
        const message = err instanceof Error ? err.message : 'Save failed'
        setSaving(false)
        setFormError(message)
        return message
      },
    })
  }

  async function handleDelete(id: number) {
    if (!canDelete) {
      Alert.alert('Error', 'You are not allowed to delete reception entries.')
      return
    }
    Alert.alert('Delete Entry', 'Are you sure?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => {
        const { error } = await supabase.rpc('delete_reception_entry_cascade', { p_id: id })
        if (error) { Alert.alert('Error', error.message); return }
        await loadAll()
      }},
    ])
  }

  // ── Picker helpers ────────────────────────────────────────────────────────
  function pickerItems(): string[] {
    const q = pickerSearch.toLowerCase()
    if (showPicker === 'model') {
      // Filter by fuel_type if selected (EV → EV models, PV → non-EV models)
      const fuelFiltered = form.fuel_type
        ? modelOptions.filter(m => {
            const isEV = m.toUpperCase().includes('EV')
            return form.fuel_type === 'EV' ? isEV : !isEV
          })
        : modelOptions  // no fuel selected → show all
      return fuelFiltered.filter(m => m.toLowerCase().includes(q))
    }
    if (showPicker === 'service_type') return RECEPTION_SERVICE_TYPE_OPTIONS.filter(s => s.toLowerCase().includes(q))
    if (showPicker === 'source') return SOURCE_OPTIONS.filter(s => s.toLowerCase().includes(q))
    if (showPicker === 'sa') return filteredSAs
      .filter(e => e.employee_name.toLowerCase().includes(q))
      .map(e => e.employee_code)
    return []
  }

  function pickerLabel(item: string): string {
    if (showPicker === 'sa') {
      const emp = employees.find(e => e.employee_code === item)
      // Show ONLY the employee name — no code, no dept
      return emp ? emp.employee_name : item
    }
    return item
  }

  function pickerSubLabel(_item: string): string {
    // No sub-label for SA picker — name only
    return ''
  }

  function onPickerSelect(item: string) {
    if (showPicker === 'model') setForm(p => ({ ...p, model: item }))
    else if (showPicker === 'service_type') {
      setForm(p => ({ ...p, service_type: item }))
      scheduleRevisitCheck(form.reg_number, item, editingId)
    }
    else if (showPicker === 'source') setForm(p => ({ ...p, source: item }))
    else if (showPicker === 'sa') setForm(p => ({ ...p, sa_employee_code: item }))
    setShowPicker(null); setPickerSearch('')
  }

  function getFormSALabel(): string {
    if (!form.sa_employee_code) return ''
    const emp = employees.find(e =>
      e.employee_code.trim().toUpperCase() === form.sa_employee_code.trim().toUpperCase()
    )
    return emp ? emp.employee_name : form.sa_employee_code
  }

  // ─── Render ───────────────────────────────────────────────────────────────
  const s = styles

  function EntryCard({ entry }: { entry: ReceptionEntry }) {
    const abbr = getServiceTypeAbbr(entry.service_type)
    const col = ST_COLOR[abbr] ?? ST_COLOR['NULL']
    const fuelLabel = getEntryFuelLabel(entry, empFuelByCode, empFuelByName)
    return (
      <View style={s.card}>
        {/* Row 1: Reg No + Service Type chip */}
        <View style={s.cardHeader}>
          <Text style={s.regNo}>{entry.reg_number}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {entry.is_revisit && (
              <View style={s.revisitChip}>
                <Text style={s.revisitChipText}>Revisit</Text>
              </View>
            )}
            {entry.has_updation_available && (
              <View style={s.updationChip}>
                <Text style={s.updationChipText}>Updation Available</Text>
              </View>
            )}
            <View style={[s.stChip, { backgroundColor: col.bg }]}>
              <Text style={[s.stChipText, { color: col.text }]}>{abbr}</Text>
            </View>
          </View>
        </View>
        {/* Row 2: Model + Fuel */}
        <View style={s.cardRow}>
          <Text style={s.cardLabel}>Model</Text>
          <Text style={s.cardValue}>{entry.model ?? '—'}</Text>
          <Text style={[s.cardLabel, { marginLeft: 12 }]}>Fuel</Text>
          <Text style={s.cardValue}>{fuelLabel}</Text>
        </View>
        {/* Row 3: SA Name */}
        <View style={s.cardRow}>
          <Text style={s.cardLabel}>SA</Text>
          <Text style={s.cardValue}>{entry.sa_display_name ?? entry.sa_name ?? '—'}</Text>
        </View>
        {/* Actions */}
        <View style={s.cardActions}>
          <TouchableOpacity style={s.editBtn} onPress={() => openEdit(entry)}>
            <Text style={s.editBtnText}>✏️  Edit</Text>
          </TouchableOpacity>
          {canDelete && (
            <TouchableOpacity style={s.delBtn} onPress={() => handleDelete(entry.id)}>
              <Text style={s.delBtnText}>🗑️  Delete</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    )
  }

  return (
    <SafeAreaView style={s.root}>
      {optimistic.failure ? (
        <OptimisticActionErrorBar
          message={optimistic.failure.message}
          onRetry={() => void optimistic.retry()}
          onDismiss={optimistic.clearFailure}
        />
      ) : null}

      <StaffNavigationChrome
        title="Reception"
        subtitle={`${todayEntries.length} entries today`}
        rightAction={
          <TouchableOpacity
            style={s.addBtn}
            onPress={openAdd}
            accessibilityRole="button"
            accessibilityLabel="Create new reception entry"
          >
            <Text style={s.addBtnText}>+ New Entry</Text>
          </TouchableOpacity>
        }
      />

      <View style={s.searchRow}>
        <TextInput
          style={[s.searchInput, { flex: 1 }]}
          placeholder="Reg / JC / name… then tap Search"
          placeholderTextColor="#94a3b8"
          value={listSearch.draft}
          onChangeText={listSearch.setDraft}
          returnKeyType="search"
          onSubmitEditing={listSearch.apply}
          clearButtonMode="while-editing"
          accessibilityLabel="Search reception entries"
        />
        <TouchableOpacity style={s.searchApplyBtn} onPress={listSearch.apply} accessibilityLabel="Apply search">
          <Text style={s.searchApplyBtnText}>Search</Text>
        </TouchableOpacity>
      </View>
      {listSearch.hasApplied ? (
        <Text style={s.searchAppliedHint}>Showing matches for “{listSearch.applied}”</Text>
      ) : null}

      <JobCardPendingBar />
      <PickupInwardDue refreshKey={pickupRefreshKey} onSelect={openPickup} />

      {/* Fuel Type filter — All / EV / PV */}
      <View style={s.fuelTabBar}>
        {(['all', 'EV', 'PV'] as const).map(ft => (
          <TouchableOpacity
            key={ft}
            style={[s.fuelTab, selectedFuelType === ft && (ft === 'EV' ? s.fuelTabEVActive : ft === 'PV' ? s.fuelTabPVActive : s.fuelTabAllActive)]}
            onPress={() => setSelectedFuelType(ft)}
          >
            <Text style={[s.fuelTabText, selectedFuelType === ft && s.fuelTabTextActive]}>
              {ft === 'all'
                ? `All (${locFiltered.length})`
                : ft === 'EV'
                  ? `EV (${locFiltered.filter(e => getEntryFuelLabel(e, empFuelByCode, empFuelByName) === 'EV').length})`
                  : `PV (${locFiltered.filter(e => getEntryFuelLabel(e, empFuelByCode, empFuelByName) === 'PV').length})`}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <StaffListLoadErrorBanner message={loadError ?? ''} onRetry={() => void loadAll(true)} />

      {loading ? (
        <ActivityIndicator style={{ marginTop: 40 }} size="large" color="#2563eb" />
      ) : (
        <FlatList
          data={displayEntries}
          keyExtractor={(e) => String(e.id)}
          renderItem={({ item }) => <EntryCard entry={item} />}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true)
                void loadAll(true)
              }}
            />
          }
          contentContainerStyle={{ padding: 12, paddingBottom: 80, flexGrow: 1 }}
          ListEmptyComponent={
            <View style={s.empty}>
              <Text style={s.emptyIcon}>🏁</Text>
              <Text style={s.emptyTitle}>No entries found</Text>
              <Text style={s.emptySub}>Pull to refresh or add a new entry</Text>
              <TouchableOpacity style={[s.addBtn, { marginTop: 16 }]} onPress={openAdd}>
                <Text style={s.addBtnText}>+ Add Entry</Text>
              </TouchableOpacity>
            </View>
          }
        />
      )}

      {/* ── Add / Edit Modal ──────────────────────────────────────────────── */}
      <Modal visible={showModal} animationType="slide" presentationStyle="pageSheet">
        <SafeAreaView style={{ flex: 1, backgroundColor: '#f8fafc' }}>
          <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
            <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
              <View style={s.modalHeader}>
                <Text style={s.modalTitle}>{editingId ? 'Edit Entry' : 'New Reception Entry'}</Text>
                <TouchableOpacity onPress={() => setShowModal(false)}>
                  <Text style={{ fontSize: 24, color: '#64748b' }}>✕</Text>
                </TouchableOpacity>
              </View>

              {formError && <View style={s.errorBox}><Text style={s.errorText}>⚠️  {formError}</Text></View>}

              {pickupTrip && !editingId ? (
                <View style={s.revisitNotice}>
                  <Text style={s.revisitNoticeText}>🚗 Pickup car: select Service Type and SA, then save.</Text>
                  <Text style={{ color: '#92400e', fontSize: 12, marginTop: 2 }}>
                    {[
                      pickupTrip.driver_name && `Driver ${pickupTrip.driver_name}`,
                      pickupTrip.handed_over_to_name && `Handed to ${pickupTrip.handed_over_to_name}`,
                      pickupTrip.service_type && `Booked for ${pickupTrip.service_type}`,
                      pickupTrip.complaint_description,
                    ].filter(Boolean).join(' · ')}
                  </Text>
                </View>
              ) : null}

              {form.service_type === 'Accident' && (
                <View style={s.warningBox}>
                  <Text style={s.warningText}>⚠️  Accident — will appear in Bodyshop Repair Tracker</Text>
                </View>
              )}

              <FormField label="Fuel Type *">
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  {(['EV', 'PV'] as const).map(ft => (
                    <TouchableOpacity
                      key={ft}
                      style={{
                        flex: 1, paddingVertical: 12, borderRadius: 10, alignItems: 'center',
                        borderWidth: 2,
                        borderColor: form.fuel_type === ft ? (ft === 'EV' ? '#16a34a' : '#2563eb') : '#e2e8f0',
                        backgroundColor: form.fuel_type === ft ? (ft === 'EV' ? '#f0fdf4' : '#eff6ff') : '#fff',
                      }}
                      onPress={() => setForm(p => ({ ...p, fuel_type: p.fuel_type === ft ? '' : ft, model: '', sa_employee_code: '' }))}>
                      <Text style={{
                        fontWeight: '800', fontSize: 18,
                        color: form.fuel_type === ft ? (ft === 'EV' ? '#16a34a' : '#2563eb') : '#94a3b8',
                      }}>{ft}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </FormField>

              <FormField label="Model *">
                <TouchableOpacity style={s.select} onPress={() => { setShowPicker('model'); setPickerSearch('') }}>
                  <Text style={form.model ? s.selectText : s.selectPlaceholder}>{form.model || 'Select model'}</Text>
                  <Text style={s.chevron}>▼</Text>
                </TouchableOpacity>
              </FormField>

              <FormField label="Registration No *">
                <TextInput style={s.input}
                  placeholder="e.g. RJ14AB1234"
                  placeholderTextColor="#94a3b8"
                  value={form.reg_number}
                  maxLength={10}
                  autoCapitalize="characters"
                  onChangeText={(t) => {
                    const nextReg = t.toUpperCase()
                    setForm(p => ({ ...p, reg_number: nextReg }))
                    scheduleRevisitCheck(nextReg, form.service_type, editingId)
                    scheduleUpdationCheck(nextReg)
                    scheduleVehicleLookup(nextReg, !!pickupTrip)
                  }}
                  onBlur={() => {
                    void checkRevisitForReg(form.reg_number, form.service_type, editingId)
                    void checkUpdationForReg(form.reg_number)
                  }}
                />
                {(revisitChecking || updationChecking) && (
                  <Text style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>Checking vehicle history...</Text>
                )}
                {updationContext?.has_updation_available && (
                  <View style={s.updationNotice}>
                    <Text style={s.updationNoticeText}>
                      Updation Available — {updationContext.updation_name || 'Pending campaign'}
                      {updationContext.updation_code ? ` · ${updationContext.updation_code}` : ''}
                    </Text>
                  </View>
                )}
                {revisitContext?.is_revisit && revisitContext.prior_entry && (
                  <View style={s.revisitNotice}>
                    <Text style={s.revisitNoticeText}>
                      Revisit — last visit {new Date(revisitContext.prior_entry.created_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}
                      {' · '}{revisitContext.prior_entry.service_type || 'Service'}
                      {revisitContext.prior_entry.jc_number ? ` · JC# ${revisitContext.prior_entry.jc_number}` : ''}
                    </Text>
                  </View>
                )}
                {vehicleLooking && (
                  <Text style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>Looking up vehicle...</Text>
                )}
                {vehicleError && (
                  <View style={{ marginTop: 4, padding: 8, borderRadius: 8, backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca' }}>
                    <Text style={{ fontSize: 12, color: '#dc2626' }}>⚠️  {vehicleError}</Text>
                  </View>
                )}
                {vehicleInfo && vehicleInfo.found && (
                  <View style={{ marginTop: 4, padding: 8, borderRadius: 8, backgroundColor: '#f0fdf4', borderWidth: 1, borderColor: '#bbf7d0' }}>
                    <Text style={{ fontSize: 12, color: '#16a34a', fontWeight: '600' }}>
                      ✓ Vehicle found — {vehicleInfo.source === 'reception' ? 'Previous visit' : vehicleInfo.source === 'vehicles' ? 'Vehicle master' : 'Service data'}
                    </Text>
                    {vehicleInfo.model && <Text style={{ fontSize: 11, color: '#15803d', marginTop: 2 }}>Model: {vehicleInfo.model}</Text>}
                    {vehicleInfo.owner_name && <Text style={{ fontSize: 11, color: '#15803d', marginTop: 2 }}>Owner: {vehicleInfo.owner_name}</Text>}
                    {vehicleInfo.vehicle_type && <Text style={{ fontSize: 11, color: '#15803d', marginTop: 2 }}>Fuel: {vehicleInfo.vehicle_type}</Text>}
                  </View>
                )}
              </FormField>

              <FormField label={pickupTrip ? 'Service Type *' : 'Service Type'}>
                <TouchableOpacity style={s.select} onPress={() => { setShowPicker('service_type'); setPickerSearch('') }}>
                  <Text style={form.service_type ? s.selectText : s.selectPlaceholder}>{form.service_type || 'Select service type'}</Text>
                  <Text style={s.chevron}>▼</Text>
                </TouchableOpacity>
              </FormField>

              {isAccidentServiceType(form.service_type) && (
                <FormField label={kmRequired ? 'KM Reading *' : 'KM Reading'}>
                  <TextInput style={s.input}
                    placeholder="e.g. 45230"
                    placeholderTextColor="#94a3b8"
                    value={form.km_reading}
                    keyboardType="number-pad"
                    maxLength={7}
                    onChangeText={t => setForm(p => ({ ...p, km_reading: t.replace(/\D/g, '') }))}
                  />
                </FormField>
              )}

              <FormField label="SA Name *">
                <TouchableOpacity style={s.select} onPress={() => { setShowPicker('sa'); setPickerSearch('') }}>
                  <Text style={form.sa_employee_code ? s.selectText : s.selectPlaceholder}>{getFormSALabel() || 'Select SA'}</Text>
                  <Text style={s.chevron}>▼</Text>
                </TouchableOpacity>
              </FormField>

              <FormField label="Source *">
                <TouchableOpacity style={s.select} disabled={!!pickupTrip} onPress={() => { setShowPicker('source'); setPickerSearch('') }}>
                  <Text style={form.source ? s.selectText : s.selectPlaceholder}>{form.source || 'Select source'}</Text>
                  <Text style={s.chevron}>▼</Text>
                </TouchableOpacity>
              </FormField>

              <FormField label="Owner Name *">
                <TextInput style={s.input}
                  placeholder="Customer name"
                  placeholderTextColor="#94a3b8"
                  value={form.owner_name}
                  onChangeText={t => setForm(p => ({ ...p, owner_name: t }))}
                />
              </FormField>

              <FormField label="Owner Phone *">
                <TextInput style={s.input}
                  placeholder="10-digit mobile number"
                  placeholderTextColor="#94a3b8"
                  value={form.owner_phone}
                  keyboardType="phone-pad"
                  maxLength={10}
                  onChangeText={t => setForm(p => ({ ...p, owner_phone: t.replace(/\D/g, '') }))}
                />
              </FormField>

              {duplicate && !editingId && duplicate.for === form.reg_number.trim().toUpperCase() && isAccidentServiceType(form.service_type) ? (
                <View style={[s.revisitNotice, { marginBottom: 12 }]}>
                  <Text style={s.revisitNoticeText}>Not saved. {duplicate.message}</Text>
                  <TouchableOpacity style={s.saveBtn} disabled={saving} onPress={() => void openDuplicateEntry()}>
                    <Text style={s.saveBtnText}>Open existing entry</Text>
                  </TouchableOpacity>
                  {duplicate.canAddNew ? (
                    <>
                      <TextInput
                        style={[s.input, { marginTop: 12 }]}
                        placeholder="Reason for a new visit, e.g. second accident"
                        placeholderTextColor="#94a3b8"
                        value={repeatReason}
                        maxLength={300}
                        onChangeText={setRepeatReason}
                      />
                      <TouchableOpacity
                        style={[s.saveBtn, { backgroundColor: '#b45309' }, (saving || repeatReason.trim().length < REPEAT_REASON_MIN) && { opacity: 0.5 }]}
                        disabled={saving || repeatReason.trim().length < REPEAT_REASON_MIN}
                        onPress={() => void handleSave(repeatReason.trim())}
                      >
                        <Text style={s.saveBtnText}>Save as new visit</Text>
                      </TouchableOpacity>
                    </>
                  ) : null}
                </View>
              ) : null}

              <TouchableOpacity style={[s.saveBtn, saving && { opacity: 0.6 }]} onPress={() => void handleSave()} disabled={saving}>
                {saving
                  ? <ActivityIndicator color="#fff" />
                  : <Text style={s.saveBtnText}>{editingId ? 'Update Entry' : 'Create Entry'}</Text>
                }
              </TouchableOpacity>
            </ScrollView>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </Modal>

      {/* ── Picker Modal ─────────────────────────────────────────────────── */}
      <Modal visible={showPicker !== null} animationType="slide" presentationStyle="pageSheet">
        <SafeAreaView style={{ flex: 1, backgroundColor: '#fff' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', padding: 16, borderBottomWidth: 1, borderColor: '#e2e8f0' }}>
            <TextInput
              style={{ flex: 1, fontSize: 15, backgroundColor: '#f1f5f9', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 }}
              placeholder="Search..."
              placeholderTextColor="#94a3b8"
              value={pickerSearch}
              onChangeText={setPickerSearch}
              autoFocus
            />
            <TouchableOpacity onPress={() => { setShowPicker(null); setPickerSearch('') }} style={{ marginLeft: 12 }}>
              <Text style={{ fontSize: 16, color: '#2563eb', fontWeight: '600' }}>Cancel</Text>
            </TouchableOpacity>
          </View>
          <FlatList
            data={pickerItems()}
            keyExtractor={item => item}
            renderItem={({ item }) => {
              const sub = pickerSubLabel(item)
              return (
                <TouchableOpacity style={{ padding: 14, paddingHorizontal: 16, borderBottomWidth: 1, borderColor: '#f1f5f9' }} onPress={() => onPickerSelect(item)}>
                  <Text style={{ fontSize: 15, color: '#1e293b', fontWeight: '500' }}>{pickerLabel(item)}</Text>
                  {sub ? <Text style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>{sub}</Text> : null}
                </TouchableOpacity>
              )
            }}
            ListEmptyComponent={<Text style={{ textAlign: 'center', color: '#94a3b8', marginTop: 40 }}>No options found</Text>}
          />
        </SafeAreaView>
      </Modal>

    </SafeAreaView>
  )
}

// ── Layout helper ─────────────────────────────────────────────────────────────
function FormField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={{ marginBottom: 14 }}>
      <Text style={{ fontSize: 12, fontWeight: '600', color: '#475569', marginBottom: 4 }}>{label}</Text>
      {children}
    </View>
  )
}

// ── Styles ────────────────────────────────────────────────────────────────────
const styles = {
  root:               { flex: 1, backgroundColor: '#f8fafc' } as const,
  header:             { flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'space-between' as const, paddingHorizontal: 16, paddingVertical: 12, backgroundColor: '#fff', borderBottomWidth: 1, borderColor: '#e2e8f0' },
  headerLeft:         { alignItems: 'flex-start' as const },
  headerLeftLabel:    { fontSize: 10, fontWeight: '700' as const, color: '#64748b', textTransform: 'uppercase' as const, letterSpacing: 0.5 },
  headerLeftCount:    { fontSize: 22, fontWeight: '800' as const, color: '#2563eb', lineHeight: 26 },
  headerTitle:        { fontSize: 17, fontWeight: '800' as const, color: '#0f172a', flex: 1, textAlign: 'center' as const },
  headerSub:          { fontSize: 12, color: '#64748b', marginTop: 2 },
  addBtn:             { backgroundColor: '#2563eb', borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8 },
  addBtnText:         { color: '#fff', fontWeight: '700' as const, fontSize: 14 },
  fuelTabBar:         { flexDirection: 'row' as const, backgroundColor: '#f1f5f9', marginHorizontal: 12, marginTop: 8, marginBottom: 4, borderRadius: 10, padding: 3 },
  fuelTab:            { flex: 1, paddingVertical: 7, borderRadius: 8, alignItems: 'center' as const, justifyContent: 'center' as const },
  fuelTabAllActive:   { backgroundColor: '#fff', shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 4, elevation: 2 },
  fuelTabEVActive:    { backgroundColor: '#dcfce7', shadowColor: '#16a34a', shadowOpacity: 0.15, shadowRadius: 4, elevation: 2 },
  fuelTabPVActive:    { backgroundColor: '#dbeafe', shadowColor: '#2563eb', shadowOpacity: 0.15, shadowRadius: 4, elevation: 2 },
  fuelTabText:        { fontSize: 13, fontWeight: '600' as const, color: '#94a3b8' },
  fuelTabTextActive:  { color: '#0f172a', fontWeight: '700' as const },
  toggleRow:          { flexDirection: 'row' as const, padding: 10, gap: 8, backgroundColor: '#fff', borderBottomWidth: 1, borderColor: '#e2e8f0' },
  toggleBtn:          { borderRadius: 6, paddingHorizontal: 14, paddingVertical: 6, backgroundColor: '#f1f5f9' },
  toggleBtnActive:    { backgroundColor: '#2563eb' },
  toggleBtnText:      { fontSize: 13, fontWeight: '600' as const, color: '#64748b' },
  toggleBtnTextActive:{ color: '#fff' },
  searchRow:          { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 8, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: '#fff' },
  searchInput:        { backgroundColor: '#f1f5f9', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14, color: '#1e293b' },
  searchApplyBtn:     { backgroundColor: '#1a1b21', borderRadius: 8, paddingHorizontal: 14, paddingVertical: 10 },
  searchApplyBtnText: { color: '#fff', fontSize: 13, fontWeight: '800' as const },
  searchAppliedHint:  { fontSize: 11, color: '#64748b', paddingHorizontal: 12, paddingBottom: 6, backgroundColor: '#fff' },
  filterRow:          { paddingHorizontal: 10, paddingVertical: 6, backgroundColor: '#fff', borderBottomWidth: 1, borderColor: '#f1f5f9', maxHeight: 44 },
  chip:               { borderRadius: 20, paddingHorizontal: 12, paddingVertical: 4, backgroundColor: '#f1f5f9', borderWidth: 1, borderColor: '#e2e8f0', marginRight: 6, alignSelf: 'center' as const },
  chipActive:         { backgroundColor: '#eff6ff', borderColor: '#2563eb' },
  chipText:           { fontSize: 12, fontWeight: '600' as const, color: '#64748b' },
  chipTextActive:     { color: '#2563eb' },
  card:               { backgroundColor: '#fff', borderRadius: 12, padding: 14, marginBottom: 10, shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 4, elevation: 2 },
  cardHeader:         { flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'space-between' as const, marginBottom: 8 },
  regNo:              { fontSize: 16, fontWeight: '800' as const, color: '#1e293b', letterSpacing: 0.5 },
  stChip:             { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  stChipText:         { fontSize: 11, fontWeight: '700' as const },
  revisitChip:        { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3, backgroundColor: '#fef3c7' },
  revisitChipText:      { fontSize: 11, fontWeight: '700' as const, color: '#b45309' },
  updationChip:       { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3, backgroundColor: '#ede9fe' },
  updationChipText:   { fontSize: 11, fontWeight: '700' as const, color: '#6d28d9' },
  revisitNotice:      { backgroundColor: '#fffbeb', borderRadius: 8, padding: 10, marginTop: 6, borderWidth: 1, borderColor: '#fde68a' },
  revisitNoticeText:  { color: '#b45309', fontSize: 12, fontWeight: '600' as const },
  updationNotice:     { backgroundColor: '#f5f3ff', borderRadius: 8, padding: 10, marginTop: 6, borderWidth: 1, borderColor: '#ddd6fe' },
  updationNoticeText: { color: '#6d28d9', fontSize: 12, fontWeight: '600' as const },
  cardRow:            { flexDirection: 'row' as const, flexWrap: 'wrap' as const, marginBottom: 4 },
  cardLabel:          { fontSize: 11, color: '#94a3b8', marginRight: 4, minWidth: 36 },
  cardValue:          { fontSize: 12, color: '#334155', fontWeight: '500' as const, marginRight: 4 },
  cardActions:        { flexDirection: 'row' as const, marginTop: 10, gap: 8 },
  editBtn:            { flex: 1, backgroundColor: '#eff6ff', borderRadius: 6, paddingVertical: 8, alignItems: 'center' as const },
  editBtnText:        { fontSize: 13, fontWeight: '600' as const, color: '#2563eb' },
  delBtn:             { flex: 1, backgroundColor: '#fef2f2', borderRadius: 6, paddingVertical: 8, alignItems: 'center' as const },
  delBtnText:         { fontSize: 13, fontWeight: '600' as const, color: '#dc2626' },
  empty:              { flex: 1, alignItems: 'center' as const, justifyContent: 'center' as const, paddingTop: 60 },
  emptyIcon:          { fontSize: 48, marginBottom: 12 },
  emptyTitle:         { fontSize: 16, fontWeight: '700' as const, color: '#1e293b' },
  emptySub:           { fontSize: 13, color: '#94a3b8', marginTop: 4 },
  modalHeader:        { flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'space-between' as const, marginBottom: 16 },
  modalTitle:         { fontSize: 18, fontWeight: '700' as const, color: '#1e293b' },
  errorBox:           { backgroundColor: '#fef2f2', borderRadius: 8, padding: 12, marginBottom: 12 },
  errorText:          { color: '#dc2626', fontSize: 13 },
  warningBox:         { backgroundColor: '#fff7ed', borderRadius: 8, padding: 10, marginBottom: 12 },
  warningText:        { color: '#c2410c', fontSize: 13 },
  input:              { backgroundColor: '#fff', borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: '#1e293b' },
  select:             { backgroundColor: '#fff', borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'space-between' as const },
  selectText:         { fontSize: 14, color: '#1e293b' },
  selectPlaceholder:  { fontSize: 14, color: '#94a3b8' },
  chevron:            { fontSize: 10, color: '#94a3b8' },
  saveBtn:            { backgroundColor: '#2563eb', borderRadius: 10, paddingVertical: 14, alignItems: 'center' as const, marginTop: 8 },
  saveBtnText:        { color: '#fff', fontWeight: '700' as const, fontSize: 16 },
}
