import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { addDays, format, isSameMonth, isToday, startOfMonth } from 'date-fns'
import { AssistantPanel } from '@/components/assistant/AssistantPanel'
import type { ComposerHandle, IssueOption } from '@/components/assistant/Composer'
import type { AppError, ProjectSuggestions } from '@shared/domain'
import { mentionedDays } from '@/components/assistant/mentions'
import { planToGroups } from '@/components/assistant/planGroups'
import { ErrorBanner } from '@/components/common/ErrorBanner'
import { HelpTip } from '@/components/common/HelpTip'
import { NewIssuePanel, type IssueTarget } from '@/components/issues/NewIssuePanel'
import { Icon } from '@/components/common/Icon'
import { SuggestionWizard } from '@/components/wizard/SuggestionWizard'
import { findDraft, useAppStore } from '@/store/appStore'
import { useAssistantStore } from '@/store/assistantStore'
import { dateLocale, formatHours, toIsoDate } from '@/utils/format'
import { holidaysAround } from '@/utils/holidays'
import { jiraIssueUrl, openExternal } from '@/utils/external'
import { DayInspector, DayInspectorStrip } from './DayInspector'
import { DayView } from './DayView'
import { EntryEditor } from './EntryEditor'
import { ghostsByDate } from './ghosts'
import { MonthDayEntries } from './MonthDayEntries'
import { MonthSummary } from './MonthSummary'
import { useCalendar, type CalendarEntry } from './useCalendar'
import { WeekView } from './WeekView'
import './calendar.css'

const PANEL_KEY = 'jal.dayPanelCollapsed'

export function CalendarView(): JSX.Element {
  const { t } = useTranslation()
  const config = useAppStore((s) => s.config)
  const saveConfig = useAppStore((s) => s.saveConfig)
  const autoLoggerPrompt = useAppStore((s) => s.autoLoggerPrompt)
  const consumeAutoLoggerPrompt = useAppStore((s) => s.consumeAutoLoggerPrompt)
  const language = config.language
  const locale = dateLocale(language)
  const [wizardDates, setWizardDates] = useState<string[] | null>(null)
  const [wizardAutoStart, setWizardAutoStart] = useState(false)
  /** The assistant's plan open on the review screen. */
  const [reviewed, setReviewed] = useState<{ messageId: number; dates: string[]; groups: ProjectSuggestions[] } | null>(null)
  const [editing, setEditing] = useState<CalendarEntry | null>(null)
  const [taskFilter, setTaskFilter] = useState('')
  const drafts = useAppStore((s) => s.drafts)
  // A day that belongs to an unsubmitted generation reopens that whole run
  // instead of starting a blank one beside it.
  const openWizard = useCallback((dates: string[]) => {
    setWizardAutoStart(false)
    setWizardDates(findDraft(useAppStore.getState().drafts, dates)?.dates ?? dates)
  }, [])

  /** Days carrying suggestions that were generated but never submitted. */
  const draftDates = useMemo(
    () =>
      new Set(
        Object.values(drafts)
          .filter((draft) => draft.groups.length > 0)
          .flatMap((draft) => draft.dates)
      ),
    [drafts]
  )
  // The day panel can fold into a strip, like a side bar; remembered per machine.
  const [panelCollapsed, setPanelCollapsed] = useState(() => {
    try {
      return localStorage.getItem(PANEL_KEY) === '1'
    } catch {
      return false
    }
  })
  // While the chat is on screen the calendar writes into it: clicking a day
  // or dragging across several mentions them instead of selecting them.
  const assistant = useAssistantStore()
  const chatting = assistant.open && !panelCollapsed
  const composerRef = useRef<ComposerHandle>(null)
  const calendar = useCalendar(
    chatting
      ? (dates) => composerRef.current?.insert({ kind: 'dates', from: dates[0], to: dates[dates.length - 1] })
      : undefined
  )
  const ghosts = useMemo(() => ghostsByDate(assistant.messages, config), [assistant.messages, config])
  const mentioned = useMemo(() => mentionedDays(assistant.parts), [assistant.parts])
  const highlighted = chatting ? new Set([...mentioned, ...(calendar.dragged ?? [])]) : calendar.selected
  const [newIssueOpen, setNewIssueOpen] = useState(false)
  // In a narrow window the task filter is an icon that opens a row under the
  // toolbar; Ctrl+K opens and focuses it at any width.
  const [filterOpen, setFilterOpen] = useState(false)
  const filterInputs = useRef<HTMLInputElement[]>([])

  // How far the toolbar has to shrink to stay on one line (see calendar.css).
  // Measured on every resize: try each step on the live element, keep the
  // first that fits.
  const headerRef = useRef<HTMLElement>(null)
  const [compact, setCompact] = useState(0)
  useLayoutEffect(() => {
    const header = headerRef.current
    if (!header) return
    const fitsOnOneLine = (): boolean => {
      const items = [...header.children].filter((c) => (c as HTMLElement).offsetParent !== null)
      const rects = items.map((c) => c.getBoundingClientRect())
      const top = Math.min(...rects.map((r) => r.top))
      const bottom = Math.max(...rects.map((r) => r.bottom))
      const tallest = Math.max(...rects.map((r) => r.height))
      return bottom - top <= tallest + 2
    }
    const measure = (): void => {
      let level = 0
      for (; level < 3; level++) {
        if (level) header.dataset.compact = String(level)
        else delete header.dataset.compact
        if (fitsOnOneLine()) break
      }
      header.dataset.compact = String(level)
      if (!level) delete header.dataset.compact
      setCompact(level)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    return () => observer.disconnect()
  }, [language])
  /** Focuses whichever filter field is on screen at this width, once it has rendered. */
  const focusFilter = (): void => {
    setTimeout(() => filterInputs.current.find((input) => input?.offsetParent)?.focus(), 0)
  }
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setFilterOpen(true)
        focusFilter()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
  const togglePanel = useCallback(() => {
    setPanelCollapsed((current) => {
      try {
        localStorage.setItem(PANEL_KEY, current ? '0' : '1')
      } catch {
        // Not remembered, still toggled.
      }
      return !current
    })
  }, [])
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        togglePanel()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [togglePanel])
  const [createdIssue, setCreatedIssue] = useState<{ key: string; summary: string; url: string } | null>(null)

  // Confirmation mode generates straight away; notify-only opens the wizard
  // untouched, exactly as asking for suggestions for that day does.
  useEffect(() => {
    if (!autoLoggerPrompt) return
    const date = autoLoggerPrompt.date
    setWizardAutoStart(autoLoggerPrompt.autoStart)
    setWizardDates(findDraft(useAppStore.getState().drafts, [date])?.dates ?? [date])
    consumeAutoLoggerPrompt()
  }, [autoLoggerPrompt, consumeAutoLoggerPrompt])

  // ---------- Task filter ----------
  // Autocomplete is sourced from the tasks that actually have entries in the
  // loaded range - filtering by a task with no entries would highlight nothing.
  const loadedEntries = useMemo(
    () => [...calendar.worklogsByDate.values()].flat(),
    [calendar.worklogsByDate]
  )

  const taskOptions = useMemo(() => {
    const byKey = new Map<string, { key: string; summary: string }>()
    for (const entry of loadedEntries) {
      const current = byKey.get(entry.issueKey) ?? { key: entry.issueKey, summary: entry.issueSummary }
      if (!current.summary && entry.issueSummary) current.summary = entry.issueSummary
      byKey.set(entry.issueKey, current)
    }
    return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key))
  }, [loadedEntries])

  /** Issues for the assistant's "@" list, most recently logged first. */
  const recentIssues = useMemo<IssueOption[]>(() => {
    const byKey = new Map<string, IssueOption>()
    for (const entry of [...loadedEntries].sort((a, b) => b.startDate.localeCompare(a.startDate))) {
      if (!byKey.has(entry.issueKey)) byKey.set(entry.issueKey, { key: entry.issueKey, summary: entry.issueSummary })
    }
    return [...byKey.values()]
  }, [loadedEntries])

  const filterKey = taskFilter.trim().toUpperCase()
  const filterActive = filterKey.length > 0
  // A complete key means that issue alone: APP-10 is not APP-103.
  const filterExact = taskOptions.some((option) => option.key.toUpperCase() === filterKey)
  const matchEntry = useCallback(
    (entry: CalendarEntry): boolean => {
      const key = entry.issueKey.toUpperCase()
      return filterExact ? key === filterKey : key.includes(filterKey)
    },
    [filterKey, filterExact]
  )
  // The total is scoped to what's on screen: the focused day in the day view,
  // its week in the week view, the whole month in the month view.
  const isDayView = calendar.view === 'day'
  const isWeekView = calendar.view === 'week'
  const shownDate = calendar.view === 'month' ? calendar.month : calendar.focusedDay
  const holidays = useMemo(() => holidaysAround(config, shownDate), [config, shownDate])
  const scopedEntries = useMemo(() => {
    if (isDayView) {
      const iso = toIsoDate(calendar.focusedDay)
      return loadedEntries.filter((e) => e.startDate === iso)
    }
    if (isWeekView) {
      const week = new Set(calendar.weekDays.map(toIsoDate))
      return loadedEntries.filter((e) => week.has(e.startDate))
    }
    const monthPrefix = format(calendar.month, 'yyyy-MM')
    return loadedEntries.filter((e) => e.startDate.startsWith(monthPrefix))
  }, [loadedEntries, isDayView, isWeekView, calendar.focusedDay, calendar.weekDays, calendar.month])
  const filteredSeconds = filterActive
    ? scopedEntries.filter(matchEntry).reduce((sum, e) => sum + e.timeSpentSeconds, 0)
    : 0
  /** Predicate handed to the day/month renderers; undefined = no active filter. */
  const entryMatcher = filterActive ? matchEntry : undefined

  /**
   * The task filter field. It is rendered twice - inline in a wide toolbar
   * and as its own row in a narrow one - and CSS shows the one that fits.
   */
  const filterField = (className: string, index: number): JSX.Element => (
    <label className={`search-field ${className}`}>
      <Icon name="search" size={15} />
      <span className="visually-hidden">{t('calendar.filterPlaceholder')}</span>
      <input
        ref={(input) => {
          if (input) filterInputs.current[index] = input
        }}
        list="calendar-task-filter"
        value={taskFilter}
        placeholder={t('calendar.filterPlaceholder')}
        spellCheck={false}
        onChange={(e) => setTaskFilter(e.target.value.split('—')[0].trim())}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setTaskFilter('')
            setFilterOpen(false)
          }
        }}
      />
      {index === 0 && <kbd className="search-field-kbd">Ctrl K</kbd>}
      {index === 0 && (
        <datalist id="calendar-task-filter">
          {taskOptions.map((option) => (
            <option key={option.key} value={option.key}>
              {`${option.key} — ${option.summary}`}
            </option>
          ))}
        </datalist>
      )}
    </label>
  )

  const toggleConnection = (id: string): void => {
    const active = config.activeConnectionIds.includes(id)
      ? config.activeConnectionIds.filter((a) => a !== id)
      : [...config.activeConnectionIds, id]
    void saveConfig({ ...config, activeConnectionIds: active })
  }

  /** Jira projects of the configured (not archived) projects, for "New issue". */
  const issueTargets = useMemo<IssueTarget[]>(() => {
    const seen = new Set<string>()
    return config.projects
      .filter((project) => !project.archived)
      .flatMap((project) =>
        project.targets.flatMap((target) => {
          const connection = config.connections.find((c) => c.id === target.connectionId)
          const id = `${target.connectionId}|${target.jiraProjectKey}`
          if (!connection || !target.jiraProjectKey || seen.has(id)) return []
          seen.add(id)
          return [
            {
              connectionId: connection.id,
              connectionName: connection.name || connection.jira.baseUrl,
              projectKey: target.jiraProjectKey,
              projectName: project.name
            }
          ]
        })
      )
  }, [config.projects, config.connections])

  const showWeekends = config.showWeekends
  const isWeekendDay = (d: Date): boolean => d.getDay() === 0 || d.getDay() === 6
  const toggleWeekends = (): void => void saveConfig({ ...config, showWeekends: !config.showWeekends })
  const allWeekdays = t('calendar.weekdays', { returnObjects: true }) as string[]
  // Weekday labels run Mon..Sun; dropping the last two hides Sat/Sun.
  const weekdays = showWeekends ? allWeekdays : allWeekdays.slice(0, 5)
  const focusedIso = toIsoDate(calendar.focusedDay)
  const selectedDates = [...calendar.selected].sort()
  const weekDays = calendar.weekDays.filter((day) => showWeekends || !isWeekendDay(day))
  // Nothing selected: the panel shows today, or else the first day on screen.
  const todayIso = toIsoDate(new Date())
  const inspectedDates =
    selectedDates.length > 0
      ? selectedDates
      : isWeekView
        ? [weekDays.some((d) => toIsoDate(d) === todayIso) ? todayIso : focusedIso]
        : [toIsoDate(isSameMonth(new Date(), calendar.month) ? new Date() : startOfMonth(calendar.month))]
  const panelDates = isDayView ? [focusedIso] : inspectedDates
  const panelEntries = panelDates.flatMap((d) => calendar.worklogsByDate.get(d) ?? [])
  const isoDay = (iso: string): Date => new Date(`${iso}T00:00:00`)
  const step = (offset: number): void =>
    isDayView ? calendar.goToDay(offset) : isWeekView ? calendar.goToWeek(offset) : calendar.goToMonth(offset)
  const dayTarget = config.workingHoursPerDay * 3600
  const monthPrefix = format(calendar.month, 'yyyy-MM')
  const waitingHours = [...ghosts.values()]
    .flat()
    .filter((ghost) => ghost.date.startsWith(monthPrefix))
    .reduce((sum, ghost) => sum + ghost.hours, 0)
  const planBusy = assistant.messages.some((m) => m.role === 'assistant' && (m.status === 'saving' || m.status === 'undoing'))

  const waitingGroups = (messageId: number): ProjectSuggestions[] => {
    const message = useAssistantStore.getState().messages.find((m) => m.id === messageId)
    if (message?.role !== 'assistant') return []
    return planToGroups(message.plan.filter((e) => e.worklogId === null), config, message.reply.model)
  }

  const reviewPlan = (messageId: number): void => {
    const groups = waitingGroups(messageId)
    const dates = [...new Set(groups.flatMap((g) => g.suggestions.map((s) => s.date)))].sort()
    if (dates.length > 0) setReviewed({ messageId, dates, groups })
  }

  const logReviewed = async (messageId: number, groups: ProjectSuggestions[]): Promise<{ error: AppError | null; groups: ProjectSuggestions[] }> => {
    assistant.edit(messageId, groups)
    await assistant.accept(messageId)
    calendar.reload()
    const message = useAssistantStore.getState().messages.find((m) => m.id === messageId)
    return { error: message?.role === 'assistant' ? message.error : null, groups: waitingGroups(messageId) }
  }

  const onWizardDone = (): void => {
    setWizardDates(null)
    setWizardAutoStart(false)
    calendar.clearSelection()
    calendar.reload()
  }

  return (
    <div className="calendar">
      <header className="page-header" ref={headerRef} data-compact={compact || undefined}>
        <div className="calendar-nav">
          <button
            className="btn btn-ghost btn-icon"
            onClick={() => step(-1)}
            aria-label={t(isDayView ? 'calendar.previousDay' : isWeekView ? 'calendar.previousWeek' : 'calendar.previousMonth')}
          >
            <Icon name="chevronLeft" />
          </button>
          <button
            className="btn btn-ghost btn-icon"
            onClick={() => step(1)}
            aria-label={t(isDayView ? 'calendar.nextDay' : isWeekView ? 'calendar.nextWeek' : 'calendar.nextMonth')}
          >
            <Icon name="chevronRight" />
          </button>
          <h1 className="page-title calendar-title">
            {isDayView ? (
              <span className={holidays.has(focusedIso) ? 'calendar-title-holiday' : undefined} title={holidays.get(focusedIso)}>
                {format(calendar.focusedDay, 'EEEE', { locale })}{' '}
                <span className="soft">{format(calendar.focusedDay, 'd MMMM', { locale })}</span>
              </span>
            ) : isWeekView ? (
              <>
                {format(weekDays[0], 'd MMM', { locale })} – {format(weekDays[weekDays.length - 1], 'd MMM', { locale })}{' '}
                <span className="soft">{format(weekDays[weekDays.length - 1], 'yyyy')}</span>
              </>
            ) : (
              <>
                {format(calendar.month, 'LLLL', { locale })}{' '}
                <span className="soft">{format(calendar.month, 'yyyy')}</span>
              </>
            )}
          </h1>
        </div>
        <div className="segmented calendar-views" role="group" aria-label={t('calendar.view')}>
          <button
            className={calendar.view === 'month' ? 'active' : ''}
            onClick={() => calendar.setView('month')}
            title={t('calendar.viewMonth')}
          >
            <span className="label-full">{t('calendar.viewMonth')}</span>
            <span className="label-short">{t('calendar.viewMonth').charAt(0)}</span>
          </button>
          <button
            className={isWeekView ? 'active' : ''}
            onClick={() => calendar.openWeek(new Date(`${inspectedDates[0]}T00:00:00`))}
            title={t('calendar.viewWeek')}
          >
            <span className="label-full">{t('calendar.viewWeek')}</span>
            <span className="label-short">{t('calendar.viewWeek').charAt(0)}</span>
          </button>
          <button className={isDayView ? 'active' : ''} onClick={() => calendar.setView('day')} title={t('calendar.viewDay')}>
            <span className="label-full">{t('calendar.viewDay')}</span>
            <span className="label-short">{t('calendar.viewDay').charAt(0)}</span>
          </button>
        </div>
        <button className="btn" onClick={calendar.goToToday}>
          {t('calendar.today')}
        </button>
        <HelpTip label={t('calendar.helpLabel')}>{t('calendar.selectHint')}</HelpTip>
        {calendar.loading && <span className="spinner" />}
        <div className="spacer" />
        {taskOptions.length > 0 && (
          <>
            {filterField('calendar-search-inline', 0)}
            <button
              className={`btn btn-icon calendar-search-toggle ${filterOpen || filterActive ? 'active' : ''}`}
              onClick={() => {
                setFilterOpen((open) => !open)
                focusFilter()
              }}
              aria-expanded={filterOpen}
              aria-label={t('calendar.filterPlaceholder')}
              title={`${t('calendar.filterPlaceholder')} (Ctrl+K)`}
            >
              <Icon name="search" size={15} />
            </button>
          </>
        )}
        {issueTargets.length > 0 && (
          <button className="btn calendar-new-issue" onClick={() => setNewIssueOpen(true)} title={t('issues.newButton')}>
            <Icon name="issueNew" size={15} />
            <span className="label-full">{t('issues.newButton')}</span>
          </button>
        )}
        <button
          className="btn btn-primary calendar-new-entries"
          onClick={() => openWizard(isDayView ? [focusedIso] : inspectedDates)}
          title={t('calendar.newEntries')}
        >
          <Icon name="plus" size={15} />
          <span className="label-full">{t('calendar.newEntries')}</span>
        </button>
        <button
          className={`btn btn-icon panel-toggle ${panelCollapsed ? '' : 'active'}`}
          onClick={togglePanel}
          aria-pressed={!panelCollapsed}
          aria-label={t('calendar.dayPanel')}
          title={`${t(panelCollapsed ? 'calendar.showPanel' : 'calendar.hidePanel')} (Ctrl+B)`}
        >
          <Icon name="panel" />
        </button>
      </header>

      {taskOptions.length > 0 && (filterOpen || filterActive) && (
        <div className={`calendar-search-row ${compact > 0 ? 'shown' : ''}`}>{filterField('', 1)}</div>
      )}

      {filterActive && (
        <div className="calendar-filter-row">
          <span>
            <b className="mono">{filterKey}</b>{' '}
            <span className="muted">
              {t(isDayView ? 'calendar.filterTotalDay' : isWeekView ? 'calendar.filterTotalWeek' : 'calendar.filterTotalMonth', {
                hours: formatHours(filteredSeconds)
              })}
            </span>
          </span>
          <button className="link" onClick={() => setTaskFilter('')}>
            {t('calendar.clearFilter')}
          </button>
        </div>
      )}

      {calendar.error && <ErrorBanner error={calendar.error} onRetry={calendar.reload} />}

      {createdIssue && (
        <div className="banner banner-success">
          <Icon name="check" size={16} />
          <span className="spacer">
            {t('issues.created', { key: createdIssue.key })} <span className="muted">{createdIssue.summary}</span>
          </span>
          {createdIssue.url && (
            <button className="btn btn-sm" onClick={() => openExternal(createdIssue.url)}>
              {t('wizard.openInJira')} ↗
            </button>
          )}
          <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setCreatedIssue(null)} aria-label={t('app.close')}>
            <Icon name="close" size={14} />
          </button>
        </div>
      )}

      {newIssueOpen && (
        <NewIssuePanel
          mode="create"
          targets={issueTargets}
          onCreated={(issue, target) => {
            const connection = config.connections.find((c) => c.id === target.connectionId)
            setCreatedIssue({
              key: issue.key,
              summary: issue.summary,
              url: jiraIssueUrl(connection?.jira.baseUrl ?? '', issue.key)
            })
          }}
          onClose={() => setNewIssueOpen(false)}
        />
      )}

      {calendar.view === 'month' && (
        <MonthSummary
          config={config}
          month={calendar.month}
          days={calendar.days}
          holidays={holidays}
          worklogsByDate={calendar.worklogsByDate}
          waitingHours={waitingHours}
          loading={calendar.loading}
          onToggleConnection={toggleConnection}
          onFillMissing={openWizard}
        />
      )}

      <div className="calendar-body">
        {isDayView ? (
          <DayView
            day={calendar.focusedDay}
            entries={calendar.worklogsByDate.get(focusedIso) ?? []}
            connections={config.connections.filter((c) => config.activeConnectionIds.includes(c.id))}
            workingHoursPerDay={config.workingHoursPerDay}
            onEditEntry={setEditing}
            matchEntry={entryMatcher}
          />
        ) : isWeekView ? (
          <WeekView
            days={weekDays}
            holidays={holidays}
            worklogsByDate={calendar.worklogsByDate}
            ghosts={ghosts}
            selected={highlighted}
            draftDates={draftDates}
            dayTarget={dayTarget}
            loading={calendar.loading}
            onDayMouseDown={calendar.onDayMouseDown}
            onDayMouseEnter={calendar.onDayMouseEnter}
            picking={chatting}
            onAddEntries={openWizard}
            onEditEntry={setEditing}
            matchEntry={entryMatcher}
          />
        ) : (
          <div className="calendar-month">
            <div className={`calendar-weekdays ${showWeekends ? '' : 'no-weekends'}`}>
              {weekdays.map((day, index) =>
                showWeekends && index === 6 ? (
                  <span key={day} className="calendar-weekday-last">
                    {day}
                    <button
                      className="calendar-weekend-toggle"
                      onClick={toggleWeekends}
                      aria-label={t('calendar.foldWeekend')}
                      title={t('calendar.foldWeekend')}
                    >
                      <Icon name="foldLeft" size={13} />
                    </button>
                  </span>
                ) : (
                  <span key={day}>{day}</span>
                )
              )}
              {!showWeekends && (
                <button
                  className="calendar-weekend-toggle"
                  onClick={toggleWeekends}
                  aria-label={t('calendar.showWeekend')}
                  title={t('calendar.showWeekend')}
                >
                  <Icon name="foldRight" size={13} />
                </button>
              )}
            </div>
            <div className={`calendar-grid ${showWeekends ? '' : 'no-weekends'}`} role="grid">
              {calendar.days.map((day) => {
                  // A hidden weekend folds into one narrow cell per week.
                  if (!showWeekends && isWeekendDay(day)) {
                    if (day.getDay() !== 6) return null
                    const sunday = addDays(day, 1)
                    const weekendSeconds = [day, sunday]
                      .flatMap((d) => calendar.worklogsByDate.get(toIsoDate(d)) ?? [])
                      .reduce((sum, w) => sum + w.timeSpentSeconds, 0)
                    const label = t('calendar.weekendFold', {
                      from: day.getDate(),
                      to: sunday.getDate(),
                      hours: formatHours(weekendSeconds)
                    })
                    return (
                      <button
                        key={toIsoDate(day)}
                        className={`calendar-weekend-fold ${isSameMonth(day, calendar.month) ? '' : 'outside'}`}
                        onClick={toggleWeekends}
                        title={weekendSeconds > 0 ? label : t('calendar.showWeekend')}
                        aria-label={weekendSeconds > 0 ? label : t('calendar.showWeekend')}
                      >
                        <span className="calendar-weekend-fold-label">
                          {day.getDate()}–{sunday.getDate()}
                        </span>
                        {weekendSeconds > 0 && <span className="calendar-weekend-fold-dot" />}
                      </button>
                    )
                  }
                  const iso = toIsoDate(day)
                  const worklogs = calendar.worklogsByDate.get(iso) ?? []
                  const proposed = ghosts.get(iso) ?? []
                  const totalSeconds = worklogs.reduce((sum, w) => sum + w.timeSpentSeconds, 0)
                  const weekend = isWeekendDay(day)
                  const holiday = holidays.get(iso)
                  const past = day < new Date() && !isToday(day)
                  // Unknown until the month has loaded - an empty day is not a missing one yet.
                  const missing =
                    !calendar.loading &&
                    isSameMonth(day, calendar.month) &&
                    !weekend &&
                    !holiday &&
                    past &&
                    worklogs.length === 0 &&
                    proposed.length === 0
                  // A day logged to two Jiras is two full days of work, not an overrun.
                  const jiras = new Set(worklogs.map((w) => w.connectionId)).size
                  const target = dayTarget * Math.max(1, jiras)
                  const complete = totalSeconds >= target
                  const classes = [
                    'calendar-day',
                    !isSameMonth(day, calendar.month) && 'outside',
                    weekend && 'weekend',
                    holiday && 'holiday',
                    isToday(day) && 'today',
                    highlighted.has(iso) && 'selected'
                  ]
                    .filter(Boolean)
                    .join(' ')

                  return (
                    <div
                      key={iso}
                      className={classes}
                      role="gridcell"
                      aria-selected={highlighted.has(iso)}
                      aria-label={`${format(day, 'PPPP', { locale })}${holiday ? `, ${holiday}` : ''}, ${formatHours(totalSeconds)} ${t('app.hoursShort')}`}
                      onMouseDown={(e) => {
                        if (e.button !== 0) return
                        // The message field keeps the caret while days are picked for it.
                        if (chatting) e.preventDefault()
                        calendar.onDayMouseDown(day)
                      }}
                      onMouseEnter={() => calendar.onDayMouseEnter(day)}
                      onDoubleClick={() => !chatting && openWizard([iso])}
                    >
                      <div className="calendar-day-head">
                        <span className="calendar-day-number">{day.getDate()}</span>
                        {holiday && (
                          <span className="calendar-day-holiday" title={holiday}>
                            {holiday}
                          </span>
                        )}
                        <span className="calendar-day-meta">
                          {draftDates.has(iso) && (
                            <span className="calendar-day-draft" title={t('calendar.draftPending')}>
                              ✎
                            </span>
                          )}
                          {totalSeconds > 0 && (
                            <span className={`calendar-day-total mono ${complete ? '' : 'partial'}`}>
                              {formatHours(totalSeconds)}
                              {t('app.hoursShort')}
                            </span>
                          )}
                        </span>
                      </div>
                      <MonthDayEntries
                        entries={worklogs}
                        ghosts={proposed}
                        onEditEntry={setEditing}
                        onShowMore={() => calendar.openDay(day)}
                        matchEntry={entryMatcher}
                      />
                      {missing && <span className="calendar-day-missing">{t('calendar.nothingLogged')}</span>}
                      {(totalSeconds > 0 || missing) && (
                        <span className="calendar-day-bar" aria-hidden>
                          <span
                            className={complete ? 'complete' : 'partial'}
                            style={{ width: `${Math.min(100, (totalSeconds / target) * 100)}%` }}
                          />
                        </span>
                      )}
                    </div>
                  )
                })}
            </div>
          </div>
        )}

        {panelCollapsed ? (
          <DayInspectorStrip
            title={
              panelDates.length > 1
                ? `${format(isoDay(panelDates[0]), 'd MMM', { locale })} – ${format(isoDay(panelDates[panelDates.length - 1]), 'd MMM', { locale })}`
                : format(isoDay(panelDates[0]), 'd MMMM', { locale })
            }
            totalSeconds={panelEntries.reduce((sum, e) => sum + e.timeSpentSeconds, 0)}
            entries={panelEntries}
            onExpand={togglePanel}
          />
        ) : (
          <aside className={`inspector side-panel ${chatting ? 'chat' : ''}`} aria-label={t('assistant.panelLabel')}>
            <div className="side-panel-head">
              <div className="segmented" role="group" aria-label={t('assistant.panelLabel')}>
                <button className={chatting ? '' : 'active'} aria-pressed={!chatting} onClick={() => assistant.setOpen(false)}>
                  {t('assistant.tabDay')}
                </button>
                <button className={chatting ? 'active' : ''} aria-pressed={chatting} onClick={() => assistant.setOpen(true)}>
                  <Icon name="sparkle" size={14} />
                  {t('assistant.tabAssistant')}
                </button>
              </div>
              <span className="spacer" />
              {chatting && assistant.messages.length > 0 && (
                <button className="btn btn-ghost btn-sm" disabled={planBusy} onClick={assistant.reset}>
                  {t('assistant.newChat')}
                </button>
              )}
            </div>
            {chatting ? (
              <AssistantPanel
                ref={composerRef}
                issues={recentIssues}
                picksDays={!isDayView}
                taskFilter={taskFilter}
                onShowInCalendar={(target) => {
                  setTaskFilter(target?.issueKey ?? '')
                  if (target) calendar.showMonth(isoDay(target.date))
                }}
                onEdit={reviewPlan}
                onChanged={calendar.reload}
              />
            ) : (
              <DayInspector
                config={config}
                dates={panelDates}
                holidays={holidays}
                worklogsByDate={calendar.worklogsByDate}
                draftDates={draftDates}
                onSuggest={openWizard}
                onOpenDay={calendar.openDay}
                onEditEntry={setEditing}
                onClearSelection={calendar.clearSelection}
                onSelectDay={calendar.selectDay}
                onLogged={calendar.reload}
              />
            )}
          </aside>
        )}
      </div>

      {reviewed && (
        <SuggestionWizard
          key={`plan-${reviewed.messageId}`}
          dates={reviewed.dates}
          plan={{
            groups: reviewed.groups,
            onLeave: (groups) => assistant.edit(reviewed.messageId, groups),
            onSubmit: (groups) => logReviewed(reviewed.messageId, groups)
          }}
          loggedByDate={calendar.worklogsByDate}
          onClose={() => setReviewed(null)}
          onDone={() => setReviewed(null)}
        />
      )}

      {/* A scheduled run waits until the plan is dealt with. */}
      {wizardDates && !reviewed && (
        <SuggestionWizard
          key={`${wizardDates.join(',')}:${wizardAutoStart ? 'auto' : 'manual'}`}
          dates={wizardDates}
          autoStart={wizardAutoStart}
          loggedByDate={calendar.worklogsByDate}
          onClose={() => {
            setWizardDates(null)
            setWizardAutoStart(false)
          }}
          onDone={onWizardDone}
        />
      )}

      {editing && (
        <EntryEditor
          entry={editing}
          jiraBaseUrl={
            config.connections.find((c) => c.id === editing.connectionId)?.jira.baseUrl ?? ''
          }
          customFields={config.customFields.filter((f) => f.connectionId === editing.connectionId)}
          instruction={
            config.projects
              .flatMap((p) => p.targets)
              .find(
                (t) =>
                  t.connectionId === editing.connectionId &&
                  editing.issueKey.startsWith(`${t.jiraProjectKey}-`)
              )?.instruction ?? ''
          }
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            calendar.reload()
          }}
        />
      )}
    </div>
  )
}
