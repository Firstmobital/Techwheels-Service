/**
 * What the Claim Intimation page must have before the claim form PDF is made, so that the claim can also be
 * filed on the TMI portal. The TMI rules are the same as in the database (bodyshop_tmi_problems, DBL-0311).
 */
import type { ClaimIntimationAccidentData } from './api/claimIntimationForm'

export const INDIAN_STATES = [
  'Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh',
  'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir',
  'Jharkhand', 'Karnataka', 'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya',
  'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura',
  'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
] as const

/** The answer of a saved application. The mobile apps only know third_party_injury, so that one wins. */
export function savedThirdParty(a: Partial<ClaimIntimationAccidentData>): '' | 'yes' | 'no' {
  if (a.third_party_injury) return 'yes'
  return a.third_party === 'no' ? 'no' : ''
}

export function savedPoliceCase(a: Partial<ClaimIntimationAccidentData>): '' | 'yes' | 'no' {
  if (a.police_reported) return 'yes'
  return a.police_case === 'no' ? 'no' : ''
}

/** The TMI portal takes only letters, numbers and spaces in "what happened". */
export const tmiDescription = (s: string) => s.replace(/[^A-Za-z0-9]+/g, ' ').trim()
const letters = (s: string) => s.replace(/[^A-Za-z]+/g, ' ').trim()

export function claimIntimationProblems(a: ClaimIntimationAccidentData, policyNo: string, now = new Date()): string[] {
  const p: string[] = []
  if (!a.policy_type) p.push('Choose the policy type (TMI or Non-TMI).')
  if (!a.third_party) p.push('Answer Yes or No for injury / third party.')
  if (!a.police_case) p.push('Answer Yes or No for police FIR / GD.')
  if (a.accident_pincode && !/^[1-9]\d{5}$/.test(a.accident_pincode)) p.push('Accident pincode must have 6 digits.')
  if (a.policy_type !== 'TMI') return p

  if (!policyNo.trim()) p.push('Insurance policy no. is missing.')
  if (!a.accident_time) p.push('Time of accident is missing.')
  // the typed date and time are Indian time
  const at = a.accident_date ? new Date(`${a.accident_date}T${a.accident_time || '00:00'}:00+05:30`).getTime() : NaN
  if (at > now.getTime()) p.push('The accident date and time are in the future.')
  if (letters(a.accident_place).length < 3) p.push('Place of accident is missing or not in English letters.')
  if (!a.accident_city.trim()) p.push('City of accident is missing.')
  if (!a.accident_state) p.push('State of accident is missing.')
  if (!a.accident_pincode) p.push('Accident pincode is missing.')
  if (!a.loss_type) p.push('Choose the type of loss.')
  if (!a.vehicle_parked) p.push('Answer whether the vehicle was parked.')
  if (!a.damage_sides.length) p.push('Choose the damaged side.')
  const n = tmiDescription(a.cause_of_loss).length
  if (n < 20 || n > 250) p.push(`How the accident happened must have 20 to 250 letters for TMI (now ${n}).`)
  return p
}

/** Why the AI employee cannot file this TMI claim by itself; a person files it on the portal. */
export function tmiByHandReasons(a: ClaimIntimationAccidentData, now = new Date()): string[] {
  if (a.policy_type !== 'TMI') return []
  const r: string[] = []
  if (a.loss_type === 'total' || a.loss_type === 'theft') r.push('total loss or theft')
  if (a.third_party === 'yes') r.push('injury or third party')
  if (a.police_reported) r.push('police case')
  if (a.vehicle_parked === 'yes') r.push('vehicle was parked')
  if (a.accident_date && now.getTime() - new Date(`${a.accident_date}T00:00:00+05:30`).getTime() > 180 * 86_400_000) r.push('accident more than 6 months ago')
  return r
}
