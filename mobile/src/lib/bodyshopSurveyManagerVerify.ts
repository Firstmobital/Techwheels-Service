export type BodyshopSurveyManagerVerifyStatus = 'pending' | 'verified' | 'rejected'

export function normalizeBodyshopSurveyManagerVerifyStatus(
  raw: unknown,
): BodyshopSurveyManagerVerifyStatus | null {
  const value = String(raw ?? '').trim().toLowerCase()
  if (value === 'pending' || value === 'verified' || value === 'rejected') return value
  return null
}

/** Manager verify gate removed (deferred). */
export function isBodyshopSurveyManagerVerified(_card: {
  bodyshop_survey_manager_verify_status?: string | null
  bodyshop_floor?: string | null
}): boolean {
  return true
}
