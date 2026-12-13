import { supabase } from '../supabase'
import { fail, ok, type ApiResult } from './types'

export interface EmailLog {
  id: string
  job_card_id: string
  recipient_email: string
  subject: string
  body: string
  attachments: string[] | null
  sent_at: string | null
  created_at: string
}

export interface EmailAttachmentRef {
  filename: string
  storagePath: string
  bucket?: string
  driveFileId?: string | null
  driveUrl?: string | null
}

export interface TechnicianDailyEarningsTestResult {
  success: boolean
  reportDateIst: string
  reportFromIst?: string
  reportToIst?: string
  reportLabel?: string
  recipients: string[]
  rowCount: number
  totalEarnings: number
  attachment: {
    bucket: string
    storagePath: string
    filename: string
  }
}

export interface TechnicianDailyEarningsSendParams {
  runDateIst?: string
  runFromIst?: string
  runToIst?: string
  reportScopeLabel?: string
  rows?: Array<{
    technicianCode: string
    technicianName: string
    earnings: number
  }>
}

export async function sendTechnicianDailyEarningsTestEmail(
  params: TechnicianDailyEarningsSendParams = {},
): Promise<ApiResult<TechnicianDailyEarningsTestResult>> {
  try {
    const { data: { session } } = await supabase.auth.getSession()
    const accessToken = session?.access_token
    if (!accessToken) return fail('No authenticated session for report email send')

    const payload: Record<string, string> = { runMode: 'test' }
    if (params.runDateIst) payload.runDateIst = params.runDateIst
    if (params.runFromIst) payload.runFromIst = params.runFromIst
    if (params.runToIst) payload.runToIst = params.runToIst
    if (params.reportScopeLabel) payload.reportScopeLabel = params.reportScopeLabel

    const body: Record<string, unknown> = payload
    if (params.rows && params.rows.length > 0) {
      body.rows = params.rows
    }

    const baseUrl = (process.env.EXPO_PUBLIC_SUPABASE_URL || 'https://jmdndcphkmaljhwgzqxq.supabase.co').replace(/\/$/, '')
    const response = await fetch(
      `${baseUrl}/functions/v1/technician-daily-earnings-report`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(body),
      },
    )

    if (!response.ok) {
      const details = await response.text()
      return fail(`Technician report email failed: ${details}`)
    }

    const responsePayload = await response.json() as TechnicianDailyEarningsTestResult
    return ok<TechnicianDailyEarningsTestResult>(responsePayload)
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'Unknown error sending technician report email')
  }
}
