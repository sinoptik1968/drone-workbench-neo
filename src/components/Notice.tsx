// The author's word, shown once on the first start: a free program from Ukraine, for hobby and sport only.
// «О программе» in the sidebar shows it again.
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'

const KEY = 'dw.notice.v1'
const seen = () => { try { return localStorage.getItem(KEY) === '1' } catch { return false } }
const remember = () => { try { localStorage.setItem(KEY, '1') } catch { /* shown again next start */ } }

export function Notice() {
  const { t } = useI18n()
  const [open, setOpen] = useState(() => !seen())
  const close = () => { remember(); setOpen(false) }
  return (
    <>
      <button className="chip adv-toggle" onClick={() => setOpen(true)}>ⓘ {t('notice.about')}</button>
      {open && createPortal(
        <div className="notice-back" role="dialog" aria-modal="true" aria-labelledby="notice-title">
          <div className="notice card">
            <h2 id="notice-title">{t('notice.title')}</h2>
            <p className="notice-ban">{t('notice.free')}</p>
            <p className="note small">{t('notice.data')}</p>
            <button className="btn" autoFocus onClick={close}>{t('notice.ok')}</button>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
