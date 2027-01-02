import { describe, expect, it } from 'vitest'
import { paperStatus, withoutRejected, type PaperFile } from './receivePapers'

const file = (doc_key: string, uploaded_by: string): PaperFile => ({ doc_key, uploaded_by, storage_bucket: 'b', storage_path: 'p', drive_url: null })

describe('paperStatus', () => {
  it('a file from the customer is there before it is checked', () => {
    const s = paperStatus({ doc_rc: false }, [file('doc_rc', 'customer:9')], 'doc_rc')
    expect(s.kind).toBe('waiting')
    expect(s.text).toContain('customer')
    expect(paperStatus({}, [file('doc_rc', 'a@b.c')], 'doc_rc').text).toBe('Uploaded. Please check it.')
  })
  it('front and back are separate', () => {
    expect(paperStatus({ doc_rejected_keys: ['doc_rc_back::dark'] }, [file('doc_rc', 'customer:9')], 'doc_rc').kind).toBe('waiting')
    expect(paperStatus({}, [file('doc_rc', 'customer:9')], 'doc_rc_back').kind).toBe('none')
  })
  it('checked and rejected', () => {
    expect(paperStatus({ doc_rc: true }, [], 'doc_rc').kind).toBe('checked')
    const s = paperStatus({ doc_rc: false, doc_rejected_keys: ['doc_rc::dark'] }, [file('doc_rc', 'customer:9')], 'doc_rc')
    expect(s).toMatchObject({ kind: 'rejected', text: 'Rejected: dark. Add a new one.' })
  })
  it('takes one paper off the rejected list', () => {
    expect(withoutRejected(['doc_rc::dark', 'doc_rc_back', 'doc_pan'], 'doc_rc')).toEqual(['doc_rc_back', 'doc_pan'])
    expect(withoutRejected(null, 'doc_rc')).toEqual([])
  })
})
