import { momentTimezoneAdapter } from 'caldate/moment-timezone'
import Holidays from 'date-holidays'
import { addDays, parseISO } from 'date-fns'
import type { AppConfig } from '@shared/domain'
import { toIsoDate } from './format'

const DAY_MS = 24 * 60 * 60 * 1000

/** Countries with holiday data, named in the app's language and sorted by name. */
export function holidayCountries(language: string): Array<{ code: string; name: string }> {
  const names = new Intl.DisplayNames([language], { type: 'region' })
  return Object.keys(new Holidays().getCountries())
    .map((code) => ({ code, name: names.of(code) ?? code }))
    .sort((a, b) => a.name.localeCompare(b.name, language))
}

const cache = new Map<string, Map<string, string>>()

/** Nationwide days off of one year: ISO date -> holiday name. */
function holidaysOfYear(country: string, year: number, language: string): Map<string, string> {
  const key = `${country}|${year}|${language}`
  const cached = cache.get(key)
  if (cached) return cached
  // The browser build defaults to `Temporal`, which macOS and Linux webviews lack.
  const source = new Holidays(country, { types: ['public'], timezoneAdapter: momentTimezoneAdapter })
  // Names missing in the app's language fall back to English.
  source.setLanguages([language, 'en'])
  const byDate = new Map<string, string>()
  for (const holiday of source.getHolidays(year)) {
    // Rounded, because a clock change makes a day 23 or 25 hours long.
    const length = (holiday.end.getTime() - holiday.start.getTime()) / DAY_MS
    // Half-days, e.g. Christmas Eve from 13:00 in Iceland, are still workdays.
    if (length < 0.9) continue
    // The holiday's own calendar date: `start` is an instant in its time zone.
    const first = parseISO(holiday.date.slice(0, 10))
    for (let i = 0; i < Math.round(length); i++) {
      const iso = toIsoDate(addDays(first, i))
      if (!byDate.has(iso)) byDate.set(iso, holiday.name)
    }
  }
  cache.set(key, byDate)
  return byDate
}

/** Public holidays of the years around a date, per the user's setting: ISO date -> name. */
export function holidaysAround(config: Pick<AppConfig, 'holidays' | 'language'>, date: Date): Map<string, string> {
  if (config.holidays === 'none') return new Map()
  const year = date.getFullYear()
  return new Map([year - 1, year, year + 1].flatMap((y) => [...holidaysOfYear(config.holidays, y, config.language)]))
}
