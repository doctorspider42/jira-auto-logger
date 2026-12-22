import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { addDays, addMonths, endOfMonth, format, parseISO, startOfMonth } from 'date-fns'
import { Icon } from '@/components/common/Icon'
import { useAppStore } from '@/store/appStore'
import { dateLocale, toIsoDate } from '@/utils/format'
import { holidaysAround } from '@/utils/holidays'
import { mentionedDays, rangeLabel, type DateRange } from './mentions'

interface Props {
  /** One month for a day, two side by side for a range. */
  mode: 'date' | 'range'
  onPick: (range: DateRange) => void
  onClose: () => void
}

/**
 * The calendar behind "@". Focus stays in the message, so the keyboard is
 * taken over at the window while the picker is up: arrows move, Enter picks,
 * Escape goes back. Days with entries carry a dot.
 */
export function RangePicker({ mode, onPick, onClose }: Props): JSX.Element {
  const { t } = useTranslation()
  const config = useAppStore((s) => s.config)
  const language = config.language
  const locale = dateLocale(language)
  const today = toIsoDate(new Date())
  const [first, setFirst] = useState(() => startOfMonth(new Date()))
  const [cursor, setCursor] = useState(today)
  const [anchor, setAnchor] = useState<string | null>(null)
  const count = mode === 'range' ? 2 : 1
  const months = Array.from({ length: count }, (_, i) => addMonths(first, i))
  const weekdays = t('calendar.weekdays', { returnObjects: true }) as string[]
  const holidays = useMemo(() => holidaysAround(config, first), [config, first])

  const [logged, setLogged] = useState<Set<string>>(new Set())
  useEffect(() => {
    let cancelled = false
    const [from, to] = [toIsoDate(first), toIsoDate(endOfMonth(addMonths(first, count - 1)))]
    for (const id of config.activeConnectionIds) {
      void window.api.tempo.getWorklogs(id, from, to).then((result) => {
        // The dots are a hint; without Tempo the calendar still picks days.
        if (cancelled || !result.ok) return
        setLogged((current) => new Set([...current, ...result.value.map((w) => w.startDate)]))
      })
    }
    return () => {
      cancelled = true
    }
  }, [first, count, config.activeConnectionIds])

  const moveTo = (iso: string): void => {
    setCursor(iso)
    const month = startOfMonth(parseISO(iso))
    if (month < first) setFirst(month)
    else if (month > addMonths(first, count - 1)) setFirst(addMonths(month, 1 - count))
  }
  const page = (offset: number): void => {
    setFirst((month) => addMonths(month, offset))
    setCursor((iso) => toIsoDate(addMonths(parseISO(iso), offset)))
  }
  const pick = (iso: string): void => {
    if (mode === 'date') onPick({ from: iso, to: iso })
    else if (anchor === null) {
      setAnchor(iso)
      setCursor(iso)
    } else {
      const [from, to] = [anchor, iso].sort()
      onPick({ from, to })
    }
  }

  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
    if (e.key in steps) moveTo(toIsoDate(addDays(parseISO(cursor), steps[e.key])))
    else if (e.key === 'PageUp') page(-1)
    else if (e.key === 'PageDown') page(1)
    else if (e.key === 'Enter' || e.key === 'Tab') pick(cursor)
    else if (e.key === 'Escape') {
      if (anchor !== null) setAnchor(null)
      else onClose()
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => keys.current(e)
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  const [from, to] = anchor === null ? [cursor, cursor] : [anchor, cursor].sort()
  const workdays = [...mentionedDays([{ kind: 'dates', from, to }])].filter((iso) => {
    const day = parseISO(iso).getDay()
    return day !== 0 && day !== 6 && !holidays.has(iso)
  }).length
  const hint =
    mode === 'date'
      ? t('assistant.pickDateHint')
      : anchor === null
        ? t('assistant.pickStartHint')
        : `${rangeLabel({ from, to }, language)} · ${t('assistant.workdays', { count: workdays })}`

  return (
    <div className="range-picker" role="dialog" aria-label={t(mode === 'date' ? 'assistant.pickDate' : 'assistant.pickRange')}>
      <div className="range-picker-months">
        {months.map((month, index) => {
          const lead = (month.getDay() + 6) % 7
          return (
            <div key={toIsoDate(month)} className="range-picker-month">
              <div className="range-picker-head">
                <button
                  className="btn btn-ghost btn-icon btn-sm"
                  style={{ visibility: index === 0 ? 'visible' : 'hidden' }}
                  aria-label={t('calendar.previousMonth')}
                  onClick={() => page(-1)}
                >
                  <Icon name="chevronLeft" />
                </button>
                <span>{format(month, 'LLLL yyyy', { locale })}</span>
                <button
                  className="btn btn-ghost btn-icon btn-sm"
                  style={{ visibility: index === count - 1 ? 'visible' : 'hidden' }}
                  aria-label={t('calendar.nextMonth')}
                  onClick={() => page(1)}
                >
                  <Icon name="chevronRight" />
                </button>
              </div>
              <div className="range-picker-grid range-picker-weekdays" aria-hidden>
                {weekdays.map((day) => (
                  <span key={day}>{day}</span>
                ))}
              </div>
              <div className="range-picker-grid">
                {Array.from({ length: endOfMonth(month).getDate() }, (_, i) => {
                  const day = addDays(month, i)
                  const iso = toIsoDate(day)
                  const off = day.getDay() === 0 || day.getDay() === 6 || holidays.has(iso)
                  const inside = anchor !== null && iso >= from && iso <= to
                  const classes = [
                    'range-picker-day',
                    off && 'off',
                    holidays.has(iso) && 'holiday',
                    iso === today && 'today',
                    iso === cursor && 'cursor',
                    inside && 'inside',
                    anchor !== null && (iso === from || iso === to) && 'edge'
                  ]
                  return (
                    <button
                      key={iso}
                      className={classes.filter(Boolean).join(' ')}
                      style={i === 0 ? { gridColumnStart: lead + 1 } : undefined}
                      aria-label={[format(day, 'PPPP', { locale }), holidays.get(iso)].filter(Boolean).join(', ')}
                      title={holidays.get(iso)}
                      onMouseEnter={() => setCursor(iso)}
                      onClick={() => pick(iso)}
                    >
                      {day.getDate()}
                      {logged.has(iso) && <span className="range-picker-dot" />}
                    </button>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>
      <div className="range-picker-hint">{hint}</div>
    </div>
  )
}
