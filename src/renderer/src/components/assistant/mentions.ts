import { addDays, differenceInCalendarDays, eachDayOfInterval, endOfMonth, format, isValid, parseISO, startOfMonth } from 'date-fns'
import type { AppConfig, ProjectConfig } from '@shared/domain'
import { dateLocale, toIsoDate } from '@/utils/format'

/** A piece of a chat message: typed words, or something picked with "@". */
export type MessagePart =
  | { kind: 'text'; text: string }
  /** One day (from === to) or an inclusive range, ISO dates. */
  | { kind: 'dates'; from: string; to: string }
  | { kind: 'issue'; key: string }
  | { kind: 'project'; id: string; name: string }

export type Mention = Exclude<MessagePart, { kind: 'text' }>

export interface DateRange {
  from: string
  to: string
}

/** date-fns shortens Sunday to "nie", which reads as "not 27 Dec" in a sentence. */
const PL_WEEKDAYS = ['nd', 'pn', 'wt', 'śr', 'cz', 'pt', 'sb']

/** "Wed 23 Dec", "śr 23 gru". */
export function dayLabel(iso: string, language: string): string {
  const date = parseISO(iso)
  const locale = dateLocale(language)
  const weekday = language === 'pl' ? PL_WEEKDAYS[date.getDay()] : format(date, 'EEE', { locale })
  return `${weekday} ${format(date, 'd MMM', { locale })}`
}

/** One day by name, a range as briefly as it stays clear: "16–18 Dec", "30 Dec – 5 Jan". */
export function rangeLabel({ from, to }: DateRange, language: string): string {
  if (from === to) return dayLabel(from, language)
  const locale = dateLocale(language)
  const end = format(parseISO(to), 'd MMM', { locale })
  return from.slice(0, 7) === to.slice(0, 7)
    ? `${parseISO(from).getDate()}–${end}`
    : `${format(parseISO(from), 'd MMM', { locale })} – ${end}`
}

export function partLabel(part: MessagePart, language: string): string {
  if (part.kind === 'text') return part.text
  if (part.kind === 'issue') return `@${part.key}`
  if (part.kind === 'project') return `@${part.name}`
  return `@${rangeLabel(part, language)}`
}

/** The message as the backend reads it, mentions spelled out exactly. */
export function toMessage(parts: MessagePart[]): string {
  return parts
    .map((part) => {
      if (part.kind === 'text') return part.text.trim()
      if (part.kind === 'issue') return `@${part.key}`
      if (part.kind === 'project') return `@project:${part.id}`
      return part.from === part.to ? `@${part.from}` : `@${part.from}..${part.to}`
    })
    .filter(Boolean)
    .join(' ')
}

export function mentionedDays(parts: MessagePart[]): Set<string> {
  const days = new Set<string>()
  for (const part of parts) {
    if (part.kind !== 'dates') continue
    for (const day of eachDayOfInterval({ start: parseISO(part.from), end: parseISO(part.to) })) days.add(toIsoDate(day))
  }
  return days
}

/** A date from typed numbers; without a year, the one nearest to today. */
function dateOf(day: number, month: number, year: number | null, today: Date): Date | null {
  const make = (y: number): Date | null => {
    const date = new Date(y, month - 1, day)
    return isValid(date) && date.getMonth() === month - 1 && date.getDate() === day ? date : null
  }
  if (year !== null) return make(year < 100 ? 2000 + year : year)
  const now = today.getFullYear()
  return (
    [now - 1, now, now + 1]
      .map(make)
      .filter((d): d is Date => d !== null)
      .sort((a, b) => Math.abs(differenceInCalendarDays(a, today)) - Math.abs(differenceInCalendarDays(b, today)))[0] ?? null
  )
}

/**
 * Dates typed after "@": 24.12, 24.12.2026, 2026-12-24, 23-31 (this month),
 * 23-31.12, 23.12-5.01. Null = not a date.
 */
export function parseTypedDates(query: string, today: Date): DateRange | null {
  const iso = /^(\d{4}-\d{2}-\d{2})(?:\.\.(\d{4}-\d{2}-\d{2}))?$/.exec(query)
  if (iso) {
    const [from, to] = [iso[1], iso[2] ?? iso[1]].sort()
    return isValid(parseISO(from)) && isValid(parseISO(to)) ? { from, to } : null
  }
  const match =
    /^(\d{1,2})(?:[./](\d{1,2})(?:[./](\d{4}|\d{2}))?)?\.?(?:[-–](\d{1,2})(?:[./](\d{1,2})(?:[./](\d{4}|\d{2}))?)?\.?)?$/.exec(query)
  if (!match) return null
  const [d1, m1, y1, d2, m2, y2] = match.slice(1).map((v) => (v ? Number(v) : null))
  if (d1 === null) return null
  const thisMonth = today.getMonth() + 1
  if (d2 === null) {
    const day = dateOf(d1, m1 ?? thisMonth, m1 === null ? today.getFullYear() : y1, today)
    return day && { from: toIsoDate(day), to: toIsoDate(day) }
  }
  const endMonth = m2 ?? m1 ?? thisMonth
  const end = dateOf(d2, endMonth, m2 === null && m1 === null ? today.getFullYear() : (y2 ?? y1), today)
  if (!end) return null
  const startMonth = m1 ?? endMonth
  // The start is never after the end: 23.12-5.01 began the year before.
  const startYear = y1 ?? (startMonth > endMonth ? end.getFullYear() - 1 : end.getFullYear())
  const start = dateOf(d1, startMonth, startYear, today)
  return start && start <= end ? { from: toIsoDate(start), to: toIsoDate(end) } : null
}

export function thisWeek(today: Date): DateRange {
  const monday = addDays(today, -((today.getDay() + 6) % 7))
  return { from: toIsoDate(monday), to: toIsoDate(addDays(monday, 6)) }
}

export function thisMonth(today: Date): DateRange {
  return { from: toIsoDate(startOfMonth(today)), to: toIsoDate(endOfMonth(today)) }
}

/** The configured project an issue belongs to in one Jira (any Jira when omitted). */
export function projectOfIssue(config: AppConfig, issueKey: string, connectionId?: string): ProjectConfig | undefined {
  return config.projects.find((p) =>
    p.targets.some(
      (target) =>
        target.jiraProjectKey !== '' &&
        (connectionId === undefined || target.connectionId === connectionId) &&
        issueKey.startsWith(`${target.jiraProjectKey}-`)
    )
  )
}
