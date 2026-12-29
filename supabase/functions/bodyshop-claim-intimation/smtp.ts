/** Sends one mail through Gmail as the workshop's own mailbox, so it also shows in that account's Sent folder. */
import nodemailer from 'npm:nodemailer@6.9.16'

export type Mail = {
  from: string; password: string; to: string[]; cc: string[]; subject: string; html: string; text: string
  attachments: { filename: string; content: Uint8Array; contentType?: string }[]
  inReplyTo?: string | null
  references?: string | null
}
export type MailServer = { host: string; port: number; tls?: Record<string, unknown> }
/** unsure = the connection broke while the mail was being handed over: it may or may not have gone. */
export type MailResult = { status: 'sent'; messageId: string } | { status: 'failed' | 'unsure'; error: string }

export const GMAIL: MailServer = { host: 'smtp.gmail.com', port: 465 }

const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 300)

export function mailer(from: string, password: string, server: MailServer = GMAIL) {
  const transport = nodemailer.createTransport({
    host: server.host, port: server.port, secure: true, auth: { user: from, pass: password }, tls: server.tls,
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 60_000, disableFileAccess: true, disableUrlAccess: true,
  })
  return {
    /** Login only. Returns the reason when it does not work; nothing has been sent then. */
    async check(): Promise<string | null> {
      try {
        await transport.verify()
        return null
      } catch (e) {
        const x = e as { code?: string; response?: string }
        if (x.code !== 'EAUTH') return `Gmail could not be reached: ${message(e)}`
        console.error('Gmail login refused', from, x.response ?? message(e)) // Google's own words; never holds the password
        return 'Gmail refused the login of the mailbox. The secret must hold a Google app password (16 letters); the normal Gmail password does not work here.'
      }
    },
    async send(m: Omit<Mail, 'from' | 'password'>): Promise<MailResult> {
      try {
        const headers: Record<string, string> = {}
        if (m.inReplyTo) {
          headers['In-Reply-To'] = m.inReplyTo
          headers.References = m.references ?? m.inReplyTo
        }
        const info = await transport.sendMail({
          from: { name: 'Techwheels BodyShop', address: from }, to: m.to, cc: m.cc.length ? m.cc : undefined,
          subject: m.subject, html: m.html, text: m.text,
          headers: Object.keys(headers).length ? headers : undefined,
          attachments: m.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.content })),
        })
        return { status: 'sent', messageId: info.messageId }
      } catch (e) {
        const x = e as { code?: string; responseCode?: number }
        // an answer from Gmail, or a refusal before the text was sent, means it did not go
        const refused = Boolean(x.responseCode) || x.code === 'EAUTH' || x.code === 'EENVELOPE' || x.code === 'EMESSAGE'
        return refused ? { status: 'failed', error: `Gmail refused the mail: ${message(e)}` }
          : { status: 'unsure', error: `The connection to Gmail broke while sending (${message(e)}). The mail may have gone: look in the Sent folder before sending again.` }
      }
    },
  }
}
