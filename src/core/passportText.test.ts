import { describe, expect, it } from 'vitest'
import { clean } from './passport'
import { parseDescription } from './passportText'

describe('passport from one sentence', () => {
  it('reads a dictated Russian description with digits', () => {
    expect(parseDescription('Рама 3,5 дюйма Mario, пропеллеры 3.5 на 2.5, три лопасти, моторы 1804 2850 кв, батарея 4S 650 мАч, без батареи 185 грамм, батарея 95 грамм'))
      .toEqual({ frameInch: 3.5, frameModel: 'mario', propInch: 3.5, propPitch: 2.5, propBlades: 3, motorSize: '1804', motorKv: 2850, cells: 4, batteryMah: 650, weightDry: 185, weightBattery: 95 })
  })

  it('reads number words and «с половиной»', () => {
    expect(parseDescription('рама три с половиной дюйма, трёхлопастные пропеллеры, четыре банки'))
      .toEqual({ frameInch: 3.5, propBlades: 3, cells: 4 })
  })

  it('reads Ukrainian', () => {
    expect(parseDescription('рама п\'ять дюймів, пропелери 5.1 на 3.6, мотори 2207 1950 кв, акумулятор 6 банок 1100 мАг, вага без акумулятора 420 грам'))
      .toMatchObject({ frameInch: 5, propInch: 5.1, propPitch: 3.6, motorSize: '2207', motorKv: 1950, cells: 6, weightDry: 420 })
  })

  it('takes 3525 style props as written with x and brands in Latin', () => {
    expect(parseDescription('пропеллеры HQ 3.5x2.5x3, моторы T-Motor 1804 2850kv 14 полюсов'))
      .toMatchObject({ propModel: 'hq', propInch: 3.5, propPitch: 2.5, propBlades: 3, motorBrand: 't-motor', motorSize: '1804', motorKv: 2850, motorPoles: 14 })
  })

  it('leaves out what it cannot place, and the result passes the passport check', () => {
    const p = parseDescription('ну короче летает хорошо 100 процентов')
    expect(p).toEqual({})
    expect(clean(parseDescription('батарея 40 банок')) ).toEqual({})
  })
})
