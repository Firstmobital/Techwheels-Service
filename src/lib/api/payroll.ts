import { supabase } from '../supabase'
import { fetchEmployeeBankDetails, withBankDetails } from './employeeBank'
import {
  computePayrollAmounts,
  isValidPayableDays,
  parseEmployeeIncentiveWriteFields,
  parsePayrollMonthInput,
} from '../payroll/calculations'
import { roundPayrollPaise } from '../payroll/advanceSchedule'
import { computeEmployeeMonth } from '../payroll/monthCalculation'
import { fetchMonthlyVariableEarnings } from '../payroll/variableEarnings'
import { isEmployeeIncentiveType } from '../payroll/types'
import type {
  EmployeeIncentiveCalculationMethod,
  EmployeeIncentiveType,
  PayrollAdvance,
  PayrollAdvanceSchedule,
  PayrollAttendance,
  PayrollCompensation,
  PayrollEmployee,
  PayrollEmployeeIncentive,
  PayrollEntry,
  PayrollMonth,
  SalaryType,
} from '../payroll/types'

/** Returns all employees including inactive. Do not use for current operational assignment pickers. */
export async function fetchPayrollEmployees(): Promise<PayrollEmployee[]> {
  const res = await supabase
    .from('employee_master')
    .select('id, employee_code, employee_name, department, location, role, is_active')
    .order('employee_name')
  if (res.error) throw new Error(res.error.message)
  // Bank fields are not selectable from employee_master; payroll users read them through the gated RPC.
  const bank = await fetchEmployeeBankDetails()
  const rows = withBankDetails((res.data ?? []) as Array<Omit<PayrollEmployee, 'bank_name' | 'account_number' | 'ifsc'>>, bank)
  return (rows as PayrollEmployee[]).map((row) => ({
    ...row,
    is_active: row.is_active !== false,
  }))
}

export async function fetchCompensationMap(): Promise<Map<string, PayrollCompensation>> {
  const res = await supabase.from('payroll_compensation').select('*')
  if (res.error) throw new Error(res.error.message)
  const map = new Map<string, PayrollCompensation>()
  ;(res.data ?? []).forEach((row) => {
    const code = String((row as PayrollCompensation).employee_code).trim().toUpperCase()
    map.set(code, row as PayrollCompensation)
  })
  return map
}

export async function upsertCompensation(
  employeeCode: string,
  baseSalary: number,
  salaryType: SalaryType,
): Promise<void> {
  const res = await supabase.from('payroll_compensation').upsert(
    {
      employee_code: employeeCode.trim().toUpperCase(),
      base_salary: baseSalary,
      salary_type: salaryType,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'employee_code' },
  )
  if (res.error) throw new Error(res.error.message)
}

export async function fetchAttendanceForMonth(payrollMonth: string): Promise<Map<string, PayrollAttendance>> {
  const month = parsePayrollMonthInput(payrollMonth)
  if (!month) throw new Error('Invalid payroll month')
  const res = await supabase.from('payroll_attendance').select('*').eq('payroll_month', month)
  if (res.error) throw new Error(res.error.message)
  const map = new Map<string, PayrollAttendance>()
  ;(res.data ?? []).forEach((row) => {
    map.set(String((row as PayrollAttendance).employee_code).trim().toUpperCase(), row as PayrollAttendance)
  })
  return map
}

export async function saveAttendance(
  employeeCode: string,
  payrollMonth: string,
  payableDays: number,
  notes: string | null,
): Promise<void> {
  const month = parsePayrollMonthInput(payrollMonth)
  if (!month) throw new Error('Invalid payroll month')
  if (!isValidPayableDays(payableDays)) {
    throw new Error('Payable days must be a non-negative number in 0.5 increments')
  }
  const res = await supabase.from('payroll_attendance').upsert(
    {
      employee_code: employeeCode.trim().toUpperCase(),
      payroll_month: month,
      payable_days: payableDays,
      notes,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'employee_code,payroll_month' },
  )
  if (res.error) throw new Error(res.error.message)
}

export async function fetchPayrollMonth(payrollMonth: string): Promise<PayrollMonth | null> {
  const month = parsePayrollMonthInput(payrollMonth)
  if (!month) return null
  const res = await supabase.from('payroll_months').select('*').eq('payroll_month', month).maybeSingle()
  if (res.error) throw new Error(res.error.message)
  return (res.data as PayrollMonth | null) ?? null
}

export async function fetchPayrollEntries(payrollMonth: string): Promise<PayrollEntry[]> {
  const month = parsePayrollMonthInput(payrollMonth)
  if (!month) throw new Error('Invalid payroll month')
  const res = await supabase.from('payroll_entries').select('*').eq('payroll_month', month)
  if (res.error) throw new Error(res.error.message)
  return (res.data ?? []) as PayrollEntry[]
}

async function assertDraftPayrollMonth(payrollMonth: string): Promise<string> {
  const month = parsePayrollMonthInput(payrollMonth)
  if (!month) throw new Error('Invalid payroll month')
  const monthState = await fetchPayrollMonth(month)
  if (monthState?.status === 'finalized') {
    throw new Error(`Cannot change incentives for finalized payroll month ${month.slice(0, 7)}`)
  }
  return month
}

function normalizeDescription(description: string | null | undefined): string | null {
  const trimmed = String(description ?? '').trim()
  return trimmed ? trimmed : null
}

function parseIncentiveWriteInput(input: {
  employeeCode: string
  incentiveType: string
  calculationMethod?: string | null
  value?: number | string | null
  incentivePercent?: number | string | null
  amount?: number | string | null
  description?: string | null
}): {
  employeeCode: string
  incentiveType: EmployeeIncentiveType
  calculationMethod: EmployeeIncentiveCalculationMethod
  value: number | null
  incentivePercent: number | null
  amount: number
  description: string | null
} {
  const employeeCode = String(input.employeeCode ?? '').trim().toUpperCase()
  if (!employeeCode) throw new Error('Employee is required')
  const incentiveType = String(input.incentiveType ?? '').trim()
  if (!isEmployeeIncentiveType(incentiveType)) {
    throw new Error('Type must be Parts, Rusting, VAS, or Others')
  }
  const parsed = parseEmployeeIncentiveWriteFields({
    calculationMethod: input.calculationMethod,
    value: input.value,
    incentivePercent: input.incentivePercent,
    amount: input.amount,
  })
  if (!parsed.ok) throw new Error(parsed.error)
  return {
    employeeCode,
    incentiveType,
    calculationMethod: parsed.calculationMethod,
    value: parsed.value,
    incentivePercent: parsed.incentivePercent,
    amount: parsed.amount,
    description: normalizeDescription(input.description),
  }
}

export async function fetchEmployeeIncentivesForMonth(payrollMonth: string): Promise<PayrollEmployeeIncentive[]> {
  const month = parsePayrollMonthInput(payrollMonth)
  if (!month) throw new Error('Invalid payroll month')
  const res = await supabase
    .from('payroll_employee_incentives')
    .select('*')
    .eq('payroll_month', month)
    .order('id', { ascending: true })
  if (res.error) throw new Error(res.error.message)
  return ((res.data ?? []) as PayrollEmployeeIncentive[]).map((row) => ({
    ...row,
    calculation_method: row.calculation_method === 'fixed' ? 'fixed' : 'percentage',
    value: row.value == null ? null : Number(row.value),
    incentive_percent: row.incentive_percent == null ? null : Number(row.incentive_percent),
    amount: Number(row.amount),
  }))
}

export async function fetchIncentiveTotalsByEmployee(payrollMonth: string): Promise<Map<string, number>> {
  const rows = await fetchEmployeeIncentivesForMonth(payrollMonth)
  const map = new Map<string, number>()
  rows.forEach((row) => {
    const code = String(row.employee_code).trim().toUpperCase()
    map.set(code, roundPayrollPaise((map.get(code) ?? 0) + Number(row.amount ?? 0)))
  })
  return map
}

export async function createEmployeeIncentive(input: {
  employeeCode: string
  payrollMonth: string
  incentiveType: string
  calculationMethod?: string | null
  value?: number | string | null
  incentivePercent?: number | string | null
  amount?: number | string | null
  description?: string | null
  createdBy: string
}): Promise<PayrollEmployeeIncentive> {
  const month = await assertDraftPayrollMonth(input.payrollMonth)
  const parsed = parseIncentiveWriteInput(input)
  const compensation = await supabase
    .from('payroll_compensation')
    .select('employee_code')
    .eq('employee_code', parsed.employeeCode)
    .maybeSingle()
  if (compensation.error) throw new Error(compensation.error.message)
  if (!compensation.data) {
    throw new Error(`Employee ${parsed.employeeCode} has no payroll compensation profile and cannot receive incentives`)
  }
  const res = await supabase.from('payroll_employee_incentives').insert({
    employee_code: parsed.employeeCode,
    payroll_month: month,
    incentive_type: parsed.incentiveType,
    calculation_method: parsed.calculationMethod,
    value: parsed.value,
    incentive_percent: parsed.incentivePercent,
    amount: parsed.amount,
    description: parsed.description,
    created_by: input.createdBy,
    updated_at: new Date().toISOString(),
  }).select('*').single()
  if (res.error) throw new Error(res.error.message)
  return res.data as PayrollEmployeeIncentive
}

export async function updateEmployeeIncentive(input: {
  id: number
  employeeCode: string
  incentiveType: string
  calculationMethod?: string | null
  value?: number | string | null
  incentivePercent?: number | string | null
  amount?: number | string | null
  description?: string | null
}): Promise<PayrollEmployeeIncentive> {
  const existingRes = await supabase.from('payroll_employee_incentives').select('*').eq('id', input.id).single()
  if (existingRes.error) throw new Error(existingRes.error.message)
  const existing = existingRes.data as PayrollEmployeeIncentive
  await assertDraftPayrollMonth(existing.payroll_month)
  const parsed = parseIncentiveWriteInput(input)
  const compensation = await supabase
    .from('payroll_compensation')
    .select('employee_code')
    .eq('employee_code', parsed.employeeCode)
    .maybeSingle()
  if (compensation.error) throw new Error(compensation.error.message)
  if (!compensation.data) {
    throw new Error(`Employee ${parsed.employeeCode} has no payroll compensation profile and cannot receive incentives`)
  }
  const res = await supabase.from('payroll_employee_incentives').update({
    employee_code: parsed.employeeCode,
    incentive_type: parsed.incentiveType,
    calculation_method: parsed.calculationMethod,
    value: parsed.value,
    incentive_percent: parsed.incentivePercent,
    amount: parsed.amount,
    description: parsed.description,
    updated_at: new Date().toISOString(),
  }).eq('id', input.id).select('*').single()
  if (res.error) throw new Error(res.error.message)
  return res.data as PayrollEmployeeIncentive
}

export async function deleteEmployeeIncentive(id: number): Promise<void> {
  const existingRes = await supabase.from('payroll_employee_incentives').select('payroll_month').eq('id', id).single()
  if (existingRes.error) throw new Error(existingRes.error.message)
  await assertDraftPayrollMonth((existingRes.data as { payroll_month: string }).payroll_month)
  const res = await supabase.from('payroll_employee_incentives').delete().eq('id', id)
  if (res.error) throw new Error(res.error.message)
}

export async function fetchAdvances(): Promise<PayrollAdvance[]> {
  const res = await supabase.from('payroll_advances').select('*').order('created_at', { ascending: false })
  if (res.error) throw new Error(res.error.message)
  return (res.data ?? []) as PayrollAdvance[]
}

export async function fetchAdvanceSchedules(advanceId?: number): Promise<PayrollAdvanceSchedule[]> {
  let q = supabase.from('payroll_advance_schedules').select('*').order('payroll_month')
  if (advanceId) q = q.eq('advance_id', advanceId)
  const res = await q
  if (res.error) throw new Error(res.error.message)
  return (res.data ?? []) as PayrollAdvanceSchedule[]
}

export async function createAdvance(input: {
  employeeCode: string
  originalAmount: number
  deductionType: 'lump_sum' | 'emi' | 'custom'
  issueDate: string
  notes?: string
  createdBy: string
  schedules: Array<{ payrollMonth: string; scheduledAmount: number }>
}): Promise<void> {
  const issueDate = parsePayrollMonthInput(input.issueDate)
  if (!issueDate) throw new Error('Invalid issue month')
  if (input.schedules.length === 0) throw new Error('Advance schedule is required')
  for (const schedule of input.schedules) {
    const scheduleMonth = parsePayrollMonthInput(schedule.payrollMonth)
    if (!scheduleMonth) throw new Error('Invalid advance schedule month')
    const monthState = await fetchPayrollMonth(scheduleMonth)
    if (monthState?.status === 'finalized') {
      throw new Error(`Cannot schedule an advance deduction in finalized payroll month ${scheduleMonth.slice(0, 7)}`)
    }
  }
  const originalAmount = roundPayrollPaise(Number(input.originalAmount))
  if (!Number.isFinite(originalAmount) || originalAmount <= 0) {
    throw new Error('Advance amount must be greater than 0')
  }

  const advRes = await supabase.from('payroll_advances').insert({
    employee_code: input.employeeCode.trim().toUpperCase(),
    issue_date: issueDate,
    original_amount: originalAmount,
    recovered_amount: 0,
    deduction_type: input.deductionType,
    status: 'active',
    notes: input.notes ?? null,
    created_by: input.createdBy,
  }).select('id').single()
  if (advRes.error) throw new Error(advRes.error.message)
  const advanceId = (advRes.data as { id: number }).id

  if (input.schedules.length > 0) {
    const schedRes = await supabase.from('payroll_advance_schedules').insert(
      input.schedules.map((s) => ({
        advance_id: advanceId,
        payroll_month: parsePayrollMonthInput(s.payrollMonth),
        scheduled_amount: s.scheduledAmount,
        applied_amount: 0,
        status: 'pending',
      })),
    )
    if (schedRes.error) throw new Error(schedRes.error.message)
  }
}

async function getAdvanceDeductionForMonth(employeeCode: string, payrollMonth: string): Promise<number> {
  const month = parsePayrollMonthInput(payrollMonth)
  if (!month) return 0
  const code = employeeCode.trim().toUpperCase()

  // Closed advances are read too: a Cash Book salary recovery (DBL-0198) can close an advance
  // while that recovery still belongs in this month's deduction.
  const advRes = await supabase
    .from('payroll_advances')
    .select('id, status, original_amount, recovered_amount')
    .eq('employee_code', code)
    .in('status', ['active', 'closed'])
  if (advRes.error) throw new Error(advRes.error.message)
  const advances = new Map(
    (advRes.data ?? []).map((r) => {
      const a = r as { id: number; status: string; original_amount: number; recovered_amount: number }
      return [a.id, a] as const
    }),
  )
  if (advances.size === 0) return 0

  const schedRes = await supabase
    .from('payroll_advance_schedules')
    .select('advance_id, scheduled_amount, applied_amount, status, cash_book_entry_id')
    .eq('payroll_month', month)
    .in('advance_id', [...advances.keys()])
    .in('status', ['pending', 'applied'])
  if (schedRes.error) throw new Error(schedRes.error.message)

  return (schedRes.data ?? []).reduce((sum, row) => {
    const r = row as { advance_id: number; scheduled_amount: number; applied_amount: number; status: string; cash_book_entry_id: number | null }
    const adv = advances.get(r.advance_id)
    if (!adv) return sum
    // Already recovered from a cash salary in the Cash Book: keep it in the deduction so the
    // net payable matches the cash paid (it is already counted in recovered_amount).
    if (r.status === 'applied' && r.cash_book_entry_id != null) return sum + Number(r.applied_amount ?? 0)
    // Pending instalment: payroll deducts it, never more than is still outstanding
    // (same cap as payroll_finalize_month).
    if (r.status === 'pending' && adv.status === 'active') {
      const outstanding = Math.max(0, Number(adv.original_amount ?? 0) - Number(adv.recovered_amount ?? 0))
      return sum + Math.min(Number(r.scheduled_amount ?? 0), outstanding)
    }
    return sum
  }, 0)
}

export async function recomputePayrollMonth(payrollMonth: string): Promise<PayrollEntry[]> {
  const month = parsePayrollMonthInput(payrollMonth)
  if (!month) throw new Error('Invalid payroll month')

  const monthState = await fetchPayrollMonth(month)
  if (monthState?.status === 'finalized') {
    throw new Error('Cannot recompute a finalized payroll month')
  }

  const [employees, compMap, attendanceMap, existingEntries, incentiveTotals] = await Promise.all([
    fetchPayrollEmployees(),
    fetchCompensationMap(),
    fetchAttendanceForMonth(month),
    fetchPayrollEntries(month),
    fetchIncentiveTotalsByEmployee(month),
  ])

  const existingByCode = new Map(existingEntries.map((e) => [e.employee_code.trim().toUpperCase(), e]))
  const employeeCodes = employees.map((e) => e.employee_code.trim().toUpperCase())
  const variableMap = await fetchMonthlyVariableEarnings(month, employeeCodes)

  const upsertRows: Array<Record<string, unknown>> = []

  for (const emp of employees) {
    const code = emp.employee_code.trim().toUpperCase()
    const comp = compMap.get(code)
    if (!comp) continue

    const payableDays = attendanceMap.get(code)?.payable_days ?? 0
    const variable = variableMap.get(code)
    const existing = existingByCode.get(code)
    const advanceDeduction = await getAdvanceDeductionForMonth(code, month)
    const result = computeEmployeeMonth({
      employee: emp,
      compensation: comp,
      payableDays,
      variable,
      existing,
      incentiveAmount: incentiveTotals.get(code) ?? 0,
      advanceDeduction,
    })
    if (!result) continue
    const { amounts, needsReview } = result

    upsertRows.push({
      employee_code: code,
      payroll_month: month,
      salary_type_snapshot: comp.salary_type,
      base_salary_snapshot: comp.base_salary,
      payable_days_snapshot: payableDays,
      employee_name_snapshot: emp.employee_name ?? null,
      department_snapshot: emp.department ?? null,
      branch_snapshot: emp.location ?? null,
      role_snapshot: emp.role ?? null,
      bank_name_snapshot: emp.bank_name ?? null,
      account_number_snapshot: emp.account_number ?? null,
      ifsc_snapshot: emp.ifsc ?? null,
      earned_base: amounts.earnedBase,
      sa_variable_earning: result.saEarning,
      technician_variable_earning: result.technicianEarning,
      bodyshop_variable_earning: result.bodyshopEarning,
      variable_earning_total: amounts.variableTotal,
      incentive_amount: amounts.incentiveAmount,
      custom_additions: result.customAdditions,
      other_deductions: result.otherDeductions,
      advance_deduction: advanceDeduction,
      gross_payout: amounts.grossPayout,
      net_payable: amounts.netPayable,
      variable_source_detail: {
        ...(variable?.detail ?? {}),
        role: emp.role,
        needsReview,
        reviewReason: needsReview ? 'No applicable variable source for payroll month' : undefined,
      },
      review_flags: needsReview ? { needsReview: true } : null,
      computed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
  }

  if (upsertRows.length > 0) {
    const res = await supabase.from('payroll_entries').upsert(upsertRows, { onConflict: 'employee_code,payroll_month' })
    if (res.error) throw new Error(res.error.message)
  }

  return fetchPayrollEntries(month)
}

export type FinalizePayrollMonthOptions = {
  /** When true, lock current saved rows without recomputing from today's earnings data. */
  preserveSavedSnapshot?: boolean
}

export async function finalizePayrollMonth(
  payrollMonth: string,
  actor: string,
  options?: FinalizePayrollMonthOptions,
): Promise<void> {
  const month = parsePayrollMonthInput(payrollMonth)
  if (!month) throw new Error('Invalid payroll month')
  if (!options?.preserveSavedSnapshot) {
    await recomputePayrollMonth(month)
  }
  const res = await supabase.rpc('payroll_finalize_month', { p_month: month, p_actor: actor })
  if (res.error) throw new Error(res.error.message)
}

export async function unlockPayrollMonth(
  payrollMonth: string,
  reason: string,
  securityCode: string,
  actor: string,
): Promise<void> {
  const month = parsePayrollMonthInput(payrollMonth)
  if (!month) throw new Error('Invalid payroll month')
  const res = await supabase.rpc('payroll_unlock_month', {
    p_month: month,
    p_reason: reason,
    p_security_code: securityCode,
    p_actor: actor,
  })
  if (res.error) {
    const message = res.error.message || ''
    if (message.includes('Incorrect security code')) throw new Error('Incorrect security code.')
    if (message.includes('Unlock reason is required')) throw new Error('Unlock reason is required')
    throw new Error(message)
  }
}

export async function addPayrollAdjustment(input: {
  payrollEntryId: number
  adjustmentType: 'addition' | 'deduction'
  amount: number
  reason: string
  actor: string
}): Promise<void> {
  const adjRes = await supabase.from('payroll_adjustments').insert({
    payroll_entry_id: input.payrollEntryId,
    adjustment_type: input.adjustmentType,
    amount: input.amount,
    reason: input.reason,
    actor: input.actor,
  })
  if (adjRes.error) throw new Error(adjRes.error.message)

  const entryRes = await supabase.from('payroll_entries').select('*').eq('id', input.payrollEntryId).single()
  if (entryRes.error) throw new Error(entryRes.error.message)
  const entry = entryRes.data as PayrollEntry

  const customAdditions = entry.custom_additions + (input.adjustmentType === 'addition' ? input.amount : 0)
  const otherDeductions = entry.other_deductions + (input.adjustmentType === 'deduction' ? input.amount : 0)

  const amounts = computePayrollAmounts({
    salaryType: entry.salary_type_snapshot,
    baseSalary: entry.base_salary_snapshot,
    payableDays: entry.payable_days_snapshot,
    saVariableEarning: entry.sa_variable_earning,
    technicianVariableEarning: entry.technician_variable_earning,
    bodyshopVariableEarning: Number(entry.bodyshop_variable_earning ?? 0),
    incentiveAmount: Number(entry.incentive_amount ?? 0),
    customAdditions,
    otherDeductions,
    advanceDeduction: entry.advance_deduction,
  })

  const updRes = await supabase.from('payroll_entries').update({
    custom_additions: customAdditions,
    other_deductions: otherDeductions,
    gross_payout: amounts.grossPayout,
    net_payable: amounts.netPayable,
    updated_at: new Date().toISOString(),
  }).eq('id', input.payrollEntryId)
  if (updRes.error) throw new Error(updRes.error.message)
}

export async function createSalaryTypeEmployee(input: {
  employeeCode: string
  employeeName: string
  department: string | null
  location: string | null
  role: string | null
  fuelType: string | null
  accountNumber: string | null
  ifsc: string | null
  bankName: string | null
  baseSalary: number
  salaryType: SalaryType
}): Promise<void> {
  const res = await supabase.rpc('payroll_create_salary_type_employee', {
    p_employee_code: input.employeeCode,
    p_employee_name: input.employeeName,
    p_department: input.department,
    p_location: input.location,
    p_role: input.role,
    p_fuel_type: input.fuelType,
    p_account_number: input.accountNumber,
    p_ifsc: input.ifsc,
    p_bank_name: input.bankName,
    p_base_salary: input.baseSalary,
    p_salary_type: input.salaryType,
  })
  if (res.error) throw new Error(res.error.message)
}

export async function saveSalaryTypeMasterRow(input: {
  employeeCode: string
  department: string | null
  location: string | null
  accountNumber: string | null
  ifsc: string | null
  bankName: string | null
  baseSalary: number
  salaryType: SalaryType
}): Promise<void> {
  const res = await supabase.rpc('payroll_save_salary_type_master', {
    p_employee_code: input.employeeCode,
    p_department: input.department,
    p_location: input.location,
    p_account_number: input.accountNumber,
    p_ifsc: input.ifsc,
    p_bank_name: input.bankName,
    p_base_salary: input.baseSalary,
    p_salary_type: input.salaryType,
  })
  if (res.error) throw new Error(res.error.message)
}

export async function setEmployeeActive(employeeCode: string, isActive: boolean): Promise<void> {
  const res = await supabase.rpc('payroll_set_employee_active', {
    p_employee_code: employeeCode,
    p_is_active: isActive,
  })
  if (res.error) throw new Error(res.error.message)
}

export async function checkPayrollPermissions(): Promise<{
  canView: boolean
  canModify: boolean
  canDelete: boolean
  isAdmin: boolean
}> {
  const [viewRes, modRes, delRes, adminRes] = await Promise.all([
    supabase.rpc('has_module_view', { p_module: 'payroll' }),
    supabase.rpc('has_module_modify', { p_module: 'payroll' }),
    supabase.rpc('has_module_delete', { p_module: 'payroll' }),
    supabase.rpc('is_admin'),
  ])
  return {
    canView: Boolean(viewRes.data),
    canModify: Boolean(modRes.data),
    canDelete: Boolean(delRes.data),
    isAdmin: Boolean(adminRes.data),
  }
}
