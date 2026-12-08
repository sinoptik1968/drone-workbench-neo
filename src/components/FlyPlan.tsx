// «Как слетать»: when the stick response of an axis could not be judged, the moves the next flight needs,
// in plain steps, shown openly (not behind «?») in «Мастер» and «Итог».
import { fill, useI18n, type Key } from '../i18n'

export function FlyPlan({ axes }: { axes: number[] }) {
  const { t } = useI18n()
  if (!axes.length) return null
  const names = axes.map((a) => t(`fly.axis.${a}` as Key))
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} ${t('fly.and')} ${names[names.length - 1]}` : names[0]
  return (
    <div className="fly-plan">
      <h4>{fill(t('fly.title'), { axes: list })}</h4>
      <ol>
        <li>{t('fly.up')}</li>
        {axes.includes(0) && <li>{t('fly.roll')}</li>}
        {axes.includes(1) && <li>{t('fly.pitch')}</li>}
        {axes.includes(2) && <li>{t('fly.yaw')}</li>}
        <li>{t('fly.flips')}</li>
      </ol>
      <p className="note">{t('fly.after')}</p>
    </div>
  )
}
