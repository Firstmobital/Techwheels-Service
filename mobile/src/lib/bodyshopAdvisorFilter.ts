/** Matches web tracker `getAdvisorFilterKey` / `getAdvisorFilterLabel` in `bodyshopRepair.ts`. */
export function getBodyshopAdvisorFilterKey(card: {
  sa_name?: string | null
  sa_employee_code?: string | null
}): string {
  const name = String(card.sa_name ?? '').trim()
  if (name) return `name:${name.toLowerCase()}`

  const code = String(card.sa_employee_code ?? '').trim().toUpperCase()
  if (code) return `code:${code}`

  return 'unknown'
}

export function getBodyshopAdvisorFilterLabel(card: {
  sa_name?: string | null
  sa_employee_code?: string | null
}): string {
  const code = String(card.sa_employee_code ?? '').trim().toUpperCase()
  const name = String(card.sa_name ?? '').trim()

  if (name && code) return `${name} (${code})`
  if (name) return name
  if (code) return code
  return 'Unknown advisor'
}