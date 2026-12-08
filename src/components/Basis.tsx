// One line under an advice: how sure it is and the numbers it stands on.
import { useMemo } from 'react'
import { basisOf, type Fact } from '../core/basis'
import type { FlightLog } from '../core/blackbox'
import type { SummaryItem } from '../core/summary'
import { fill, useI18n, type Key } from '../i18n'

const AXIS = ['Roll', 'Pitch', 'Yaw']

export function Basis({ log, item }: { log: FlightLog; item: SummaryItem }) {
  const { t } = useI18n()
  const b = useMemo(() => basisOf(log, item), [log, item])
  const fact = (f: Fact) => f.key === 'moves' ? fill(t('basis.moves'), { axis: AXIS[f.axis], n: f.n })
    : f.key === 'noRaw' ? t('basis.noRaw') : fill(t(`basis.${f.key}` as Key), f as unknown as Record<string, string | number>)
  return (
    <p className={`basis basis-${b.level}`} title={t('basis.hint')}>
      <b>{t(`basis.level.${b.level}` as Key)}</b> — {b.facts.map(fact).join(' · ')}
    </p>
  )
}
