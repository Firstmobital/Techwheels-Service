import { inr } from '../accounts/format'
import { CUSTOMER_TYPE_LABEL, SENIOR_REASON_LABEL } from '../../lib/api/accountsProcess'
import type { DeskCreditCheck } from '../../lib/api/branchDesk'

export function LimitCheck({ c }: { c: DeskCreditCheck }) {
  return (
    <div className="adk-limit">
      <table>
        <tbody>
          <tr><td>Customer</td><td>{c.customer_name || c.customer_phone || 'No phone on the bill'} · {CUSTOMER_TYPE_LABEL[c.customer_type]}</td></tr>
          <tr><td>Credit limit</td><td>{c.limit_amount == null ? 'No limit set' : inr(c.limit_amount)}{c.max_days != null ? ` · ${c.max_days} days` : ''}</td></tr>
          <tr><td>Already on credit (other bills, both workshops)</td><td>{inr(c.already_on_credit)}</td></tr>
          <tr><td>With this request</td><td>{inr(c.after_request)}</td></tr>
        </tbody>
      </table>
      <div className={`adk-limit__verdict ${c.needs_senior ? 'is-senior' : 'is-ok'}`}>
        {c.needs_senior ? `Needs a senior manager: ${c.senior_reasons.map((r) => SENIOR_REASON_LABEL[r] ?? r).join('; ')}.` : 'Within the limit: any Ajmer Road credit approver can approve.'}
      </div>
    </div>
  )
}
