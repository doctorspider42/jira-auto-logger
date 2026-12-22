import { addDays } from 'date-fns'
import type { AppConfig } from '@shared/domain'
import { toIsoDate } from './format'

/** Easter Sunday of a year in the Gregorian calendar (Meeus/Jones/Butcher). */
function easterSunday(year: number): Date {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const g = Math.floor((8 * b + 13) / 25)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const n = h + l - 7 * m + 114
  return new Date(year, Math.floor(n / 31) - 1, (n % 31) + 1)
}

/** Statutory days off in Poland. */
function polishHolidays(year: number): string[] {
  const easter = easterSunday(year)
  const fixed = ['01-01', '01-06', '05-01', '05-03', '08-15', '11-01', '11-11', '12-25', '12-26']
  // Christmas Eve became a day off in 2025.
  if (year >= 2025) fixed.push('12-24')
  // Easter Sunday and Monday, Pentecost, Corpus Christi.
  const movable = [0, 1, 49, 60].map((offset) => toIsoDate(addDays(easter, offset)))
  return [...fixed.map((day) => `${year}-${day}`), ...movable].sort()
}

/** Public holidays of the years around a date, per the user's setting. */
export function holidaysAround(setting: AppConfig['holidays'], date: Date): string[] {
  if (setting !== 'pl') return []
  const year = date.getFullYear()
  return [year - 1, year, year + 1].flatMap(polishHolidays)
}
