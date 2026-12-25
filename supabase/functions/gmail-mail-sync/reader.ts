import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { openFile } from './files.ts'
import { fileNeeded, readInsurerMail, RULES_VERSION, SENDERS, type OpenedFile } from './insurers.ts'

const PER_RUN = 5

type Row = {
  id: number
  from_address: string
  subject: string | null
  body_html: string | null
  body_text: string | null
  gmail_attachments: { file_name: string | null; storage_bucket: string; storage_path: string }[]
}

/** Reads a few copied insurer mails that the present rules have not read yet (DBL-0298). */
export async function readNewMails(sb: SupabaseClient): Promise<void> {
  const { data, error } = await sb.from('gmail_messages')
    .select('id, from_address, subject, body_html, body_text, gmail_attachments(file_name, storage_bucket, storage_path)')
    .eq('status', 'stored').eq('is_sent', false)
    .or(`rules_version.is.null,rules_version.lt.${RULES_VERSION}`)
    .or(SENDERS.map((s) => `from_address.ilike.*${s}`).join(','))
    .order('id', { ascending: false }).limit(PER_RUN)
  if (error) throw new Error(error.message)
  for (const m of data as unknown as Row[]) {
    try {
      await readOne(sb, m)
    } catch (e) {
      console.error('insurer mail', m.id, e instanceof Error ? e.message : e) // tried again in the next run
    }
  }
}

async function readOne(sb: SupabaseClient, m: Row): Promise<void> {
  const mail = { from: m.from_address, subject: m.subject ?? '', html: m.body_html, text: m.body_text }
  const need = fileNeeded(mail, m.gmail_attachments.map((a) => ({ ...a, name: a.file_name ?? '' })))
  let file: OpenedFile | null = null
  if (need) {
    const { data, error } = await sb.storage.from(need.storage_bucket).download(need.storage_path)
    if (error) throw new Error(`attachment: ${error.message}`)
    // A file that cannot be opened leaves its amounts in `need`, for a person.
    file = await openFile(need.name, new Uint8Array(await data.arrayBuffer())).catch((e) => {
      console.error('insurer mail', m.id, e instanceof Error ? e.message : e)
      return null
    })
  }
  const rows = readInsurerMail(mail, file).map((r, line) => ({ ...r, message_id: m.id, line, rules_version: RULES_VERSION }))
  const gone = await sb.from('insurer_mail_readings').delete().eq('message_id', m.id)
  if (gone.error) throw new Error(gone.error.message)
  if (rows.length) {
    const { error } = await sb.from('insurer_mail_readings').insert(rows)
    if (error) throw new Error(error.message)
  }
  const { error } = await sb.from('gmail_messages').update({ rules_version: RULES_VERSION }).eq('id', m.id)
  if (error) throw new Error(error.message)
}
