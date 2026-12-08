// «Отзыв» and «Поддержать» in the sidebar. The addresses come from package.json "links"; a button whose
// link is not set up yet is not shown. Nothing is sent from the app: the pilot's own browser or Telegram opens.
import { useState } from 'react'
import { fill, useI18n } from '../i18n'

const os = () => (/Windows/i.test(navigator.userAgent) ? 'Windows' : /Mac/i.test(navigator.userAgent) ? 'macOS' : 'other')

/** A new GitHub issue with the feedback form, version and system already filled in. */
export const issueUrl = (repo: string, version: string, system: string) =>
  `https://github.com/${repo}/issues/new?template=feedback.yml&version=${encodeURIComponent(version)}&os=${encodeURIComponent(system)}`

export function Support() {
  const { t } = useI18n()
  const [open, setOpen] = useState<'' | 'fb' | 'don'>('')
  const { feedbackRepo, telegram, donate } = __LINKS__
  if (!feedbackRepo && !telegram && !donate) return null
  const toggle = (k: 'fb' | 'don') => setOpen(open === k ? '' : k)

  return (
    <div className="update-box support">
      <div className="support-row">
        {(feedbackRepo || telegram) && <button className={`chip adv-toggle ${open === 'fb' ? 'on' : ''}`} onClick={() => toggle('fb')}>✉ {t('fb.button')}</button>}
        {donate && <button className={`chip adv-toggle ${open === 'don' ? 'on' : ''}`} onClick={() => toggle('don')}>♥ {t('don.button')}</button>}
      </div>
      {open === 'fb' && (
        <div className="update-panel">
          <p>{t('fb.text')}</p>
          {telegram && <a className="btn" href={telegram} target="_blank" rel="noreferrer">{t('fb.telegram')}</a>}
          {feedbackRepo && <a className="chip support-link" href={issueUrl(feedbackRepo, __APP_VERSION__, os())} target="_blank" rel="noreferrer">{t('fb.github')}</a>}
          <p className="note small">{fill(t('fb.version'), { v: __APP_VERSION__, os: os() })}</p>
        </div>
      )}
      {open === 'don' && donate && (
        <div className="update-panel">
          <p>{t('don.text')}</p>
          <a className="btn" href={donate} target="_blank" rel="noreferrer">{t('don.mono')}</a>
        </div>
      )}
    </div>
  )
}
