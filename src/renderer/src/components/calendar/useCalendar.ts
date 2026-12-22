import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  addDays,
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  isSameMonth,
  startOfMonth,
  startOfWeek
} from 'date-fns'
import type { AppError, Worklog } from '@shared/domain'
import { useAppStore } from '@/store/appStore'
import { toIsoDate } from '@/utils/format'

/** A Tempo worklog tagged with the connection and matched project. */
export interface CalendarEntry extends Worklog {
  connectionId: string
  connectionName: string
  /** Color of the matched configured project; '' = no match. */
  projectColor: string
  projectName: string
  /** Icons of custom fields marked "show in calendar" with a truthy value. */
  fieldIcons: string[]
}

/** A field marks an entry when its stored value is meaningfully set. */
export function isTruthyAttribute(type: 'string' | 'boolean', value: string | boolean | undefined): boolean {
  if (value === undefined) return false
  if (type === 'boolean') return value === true || value === 'true'
  return typeof value === 'string' && value.trim() !== '' && value !== 'false'
}

export type CalendarView = 'month' | 'week' | 'day'

export interface CalendarState {
  view: CalendarView
  setView(view: CalendarView): void
  month: Date
  /** Day focused in the day view; its week is the one the week view shows. */
  focusedDay: Date
  /** Monday..Sunday of the focused day's week. */
  weekDays: Date[]
  /** All days of the visible grid (full weeks covering the month). */
  days: Date[]
  worklogsByDate: Map<string, CalendarEntry[]>
  /** Current selection; during a drag it previews the dragged range. */
  selected: Set<string>
  /** The range being dragged right now, null between drags. */
  dragged: Set<string> | null
  loading: boolean
  error: AppError | null
  goToMonth(offset: number): void
  /** Switches to the month view of the month holding this day. */
  showMonth(date: Date): void
  goToDay(offset: number): void
  goToWeek(offset: number): void
  /** Focus a specific day and switch to the day view. */
  openDay(date: Date): void
  /** Focus a specific day and switch to the week view. */
  openWeek(date: Date): void
  goToToday(): void
  onDayMouseDown(date: Date): void
  onDayMouseEnter(date: Date): void
  clearSelection(): void
  /** Selects exactly this day, as a click on it does. */
  selectDay(date: Date): void
  reload(): void
}

/**
 * The month whose grid is fetched for a week: the month of its Thursday. That
 * month's grid always holds the whole week, also when the week crosses months.
 */
function monthOfWeek(date: Date): Date {
  return startOfMonth(addDays(startOfWeek(date, { weekStartsOn: 1 }), 3))
}

/** Continuous ISO date range between two ISO dates, in either order. */
function isoRange(a: string, b: string): string[] {
  const [from, to] = [a, b].sort()
  return eachDayOfInterval({ start: new Date(from), end: new Date(to) }).map(toIsoDate)
}

/**
 * Calendar data + selection behaviour: a click selects a day, click-and-drag
 * selects a range. Worklogs are fetched from every active connection and merged.
 *
 * With `onPick` the picked days go there and the selection stays as it was -
 * how the calendar feeds the assistant's message.
 */
export function useCalendar(onPick?: (dates: string[]) => void): CalendarState {
  const onPickRef = useRef(onPick)
  onPickRef.current = onPick
  const config = useAppStore((s) => s.config)
  const [view, setView] = useState<CalendarView>('month')
  const [month, setMonth] = useState(() => startOfMonth(new Date()))
  const [focusedDay, setFocusedDay] = useState(() => new Date())
  const [entries, setEntries] = useState<CalendarEntry[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [drag, setDrag] = useState<{ anchor: string; current: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<AppError | null>(null)
  const [reloadCounter, setReloadCounter] = useState(0)

  const activeConnections = useMemo(
    () => config.connections.filter((c) => config.activeConnectionIds.includes(c.id)),
    [config.connections, config.activeConnectionIds]
  )

  const days = useMemo(() => {
    const start = startOfWeek(startOfMonth(month), { weekStartsOn: 1 })
    const end = endOfWeek(endOfMonth(month), { weekStartsOn: 1 })
    return eachDayOfInterval({ start, end })
  }, [month])

  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      setLoading(true)
      setError(null)
      const from = toIsoDate(days[0])
      const to = toIsoDate(days[days.length - 1])

      const results = await Promise.all(
        activeConnections.map(async (connection) => ({
          connection,
          result: await window.api.tempo.getWorklogs(connection.id, from, to)
        }))
      )
      if (cancelled) return
      setLoading(false)

      const merged: CalendarEntry[] = []
      let firstError: AppError | null = null
      for (const { connection, result } of results) {
        if (result.ok) {
          merged.push(
            ...result.value.map((w) => {
              // Match through the targets: entries of one project coming from
              // different Jiras share the same color and name in the calendar.
              const project = config.projects.find((p) =>
                p.targets.some(
                  (t) =>
                    t.connectionId === connection.id &&
                    w.issueKey.startsWith(`${t.jiraProjectKey}-`)
                )
              )
              const attributeByKey = new Map(w.attributes.map((a) => [a.key, a.value]))
              const fieldIcons = config.customFields
                .filter(
                  (f) =>
                    f.connectionId === connection.id &&
                    f.showInCalendar &&
                    f.calendarIcon &&
                    isTruthyAttribute(f.type, attributeByKey.get(f.key))
                )
                .map((f) => f.calendarIcon)
              return {
                ...w,
                connectionId: connection.id,
                connectionName: connection.name || connection.jira.baseUrl,
                projectColor: project?.color ?? '',
                projectName: project?.name ?? '',
                fieldIcons
              }
            })
          )
        } else if (result.error.code !== 'CONFIG_INVALID') {
          // An unconfigured connection shows as empty, a broken one as an error.
          firstError = firstError ?? result.error
        }
      }
      setEntries(merged)
      setError(firstError)
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [days, reloadCounter, activeConnections, config.projects, config.customFields])

  const worklogsByDate = useMemo(() => {
    const map = new Map<string, CalendarEntry[]>()
    for (const entry of entries) {
      const list = map.get(entry.startDate) ?? []
      list.push(entry)
      map.set(entry.startDate, list)
    }
    return map
  }, [entries])

  // Finish the drag on mouseup anywhere: the day or range stays selected and
  // the panel beside the calendar offers what to do with it.
  useEffect(() => {
    if (!drag) return
    const onMouseUp = (): void => {
      setDrag(null)
      const dates = isoRange(drag.anchor, drag.current)
      if (onPickRef.current) onPickRef.current(dates)
      else setSelected(new Set(dates))
    }
    window.addEventListener('mouseup', onMouseUp)
    return () => window.removeEventListener('mouseup', onMouseUp)
  }, [drag])

  const onDayMouseDown = useCallback((date: Date): void => {
    const iso = toIsoDate(date)
    setDrag({ anchor: iso, current: iso })
  }, [])

  const onDayMouseEnter = useCallback((date: Date): void => {
    const iso = toIsoDate(date)
    setDrag((d) => (d && d.current !== iso ? { ...d, current: iso } : d))
  }, [])

  const dragged = useMemo(() => (drag ? new Set(isoRange(drag.anchor, drag.current)) : null), [drag])

  // Moving the focused day into another month re-points the fetch window (the
  // month grid) so its worklogs are loaded.
  const goToDay = useCallback((offset: number): void => {
    setFocusedDay((d) => {
      const next = addDays(d, offset)
      setMonth((m) => (isSameMonth(next, m) ? m : startOfMonth(next)))
      return next
    })
  }, [])

  const goToWeek = useCallback((offset: number): void => {
    setFocusedDay((d) => {
      const next = addDays(d, offset * 7)
      setMonth(monthOfWeek(next))
      return next
    })
  }, [])

  const openWeek = useCallback((date: Date): void => {
    setFocusedDay(date)
    setMonth(monthOfWeek(date))
    setView('week')
  }, [])

  const weekDays = useMemo(() => {
    const start = startOfWeek(focusedDay, { weekStartsOn: 1 })
    return eachDayOfInterval({ start, end: addDays(start, 6) })
  }, [focusedDay])

  const openDay = useCallback((date: Date): void => {
    setFocusedDay(date)
    setMonth((m) => (isSameMonth(date, m) ? m : startOfMonth(date)))
    setView('day')
  }, [])

  return {
    view,
    setView,
    month,
    focusedDay,
    weekDays,
    days,
    worklogsByDate,
    selected: dragged ?? selected,
    dragged,
    loading,
    error,
    goToMonth: (offset) => setMonth((m) => addMonths(m, offset)),
    showMonth: (date) => {
      setMonth(startOfMonth(date))
      setView('month')
    },
    goToDay,
    goToWeek,
    openDay,
    openWeek,
    goToToday: () => {
      const now = new Date()
      setMonth(view === 'week' ? monthOfWeek(now) : startOfMonth(now))
      setFocusedDay(now)
    },
    onDayMouseDown,
    onDayMouseEnter,
    clearSelection: () => setSelected(new Set()),
    selectDay: (date) => setSelected(new Set([toIsoDate(date)])),
    reload: () => setReloadCounter((c) => c + 1)
  }
}
