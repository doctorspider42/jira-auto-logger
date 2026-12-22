import { forwardRef, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { addDays, format, parseISO } from 'date-fns'
import type { AssistantHours, AssistantSkippedDay, AssistantStep } from '@shared/domain'
import { ErrorBanner } from '@/components/common/ErrorBanner'
import { FunnyLoader } from '@/components/common/FunnyLoader'
import { Icon } from '@/components/common/Icon'
import { useAppStore } from '@/store/appStore'
import { useAssistantStore, type ChatMessage, type PlanEntry } from '@/store/assistantStore'
import { useThemeText } from '@/theme/useThemeCopy'
import { dateLocale, formatHours, toIsoDate } from '@/utils/format'
import { Composer, type ComposerHandle, type IssueOption } from './Composer'
import { dayLabel, partLabel, projectOfIssue, rangeLabel, type MessagePart } from './mentions'
import './assistant.css'

interface Props {
  issues: IssueOption[]
  /** The calendar shows days to click into the message. */
  picksDays: boolean
  /** Issue the calendar is filtered to, '' = none. */
  taskFilter: string
  /** Shows an answer's issue and period in the calendar; null clears it. */
  onShowInCalendar: (target: { issueKey: string; date: string } | null) => void
  /** Opens a plan on the review screen. */
  onEdit: (messageId: number) => void
  /** Reloads the calendar after entries were written or removed. */
  onChanged: () => void
}

/** A longer answer is summed per month: nobody reads two hundred day rows. */
const MAX_DAY_ROWS = 31
/** Seconds after which an answer counts as slow; most take ten to fifteen. */
const SLOW_AFTER = 20
/** Every look-up may bring another round with the model. */
const SLOW_PER_STEP = 10

const hoursText = (hours: number): string => formatHours(Math.round(hours * 3600))
const sumHours = (entries: Array<{ hours: number }>): number => entries.reduce((sum, e) => sum + e.hours, 0)

/** The assistant tab of the side panel: a conversation and the field to write in. */
export const AssistantPanel = forwardRef<ComposerHandle, Props>(function AssistantPanel(
  { issues, picksDays, taskFilter, onShowInCalendar, onEdit, onChanged },
  ref
) {
  const { t } = useTranslation()
  const tt = useThemeText()
  const language = useAppStore((s) => s.config.language)
  const hasRepos = useAppStore((s) => s.config.projects.some((p) => !p.archived && p.gitFolders.length > 0))
  const { messages, thinking, steps, send, retry } = useAssistantStore()
  const logRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const log = logRef.current
    if (log) log.scrollTop = log.scrollHeight
  }, [messages.length, thinking, steps.length])

  const suggestions = useMemo<MessagePart[][]>(() => {
    const issue = issues[0]
    const hours: MessagePart[] = issue
      ? [{ kind: 'text', text: t('assistant.askIssueHours') }, { kind: 'issue', key: issue.key }]
      : [{ kind: 'text', text: t('assistant.askHours') }]
    const asks: MessagePart[][] = [hours, [{ kind: 'text', text: t('assistant.askLeave') }]]
    return hasRepos ? [[{ kind: 'text', text: t('assistant.askCommits') }], ...asks] : asks
  }, [issues, hasRepos, t])

  const renderParts = (parts: MessagePart[]): JSX.Element[] =>
    parts.map((part, index) => (
      <span key={index}>
        {index > 0 && ' '}
        <span className={part.kind === 'text' ? '' : 'mention'}>{partLabel(part, language)}</span>
      </span>
    ))

  const renderMessage = (message: ChatMessage): JSX.Element => {
    if (message.role === 'user') return <div className="assistant-bubble">{renderParts(message.parts)}</div>
    if (message.role === 'error') return <ErrorBanner error={message.error} onRetry={() => retry(message.id)} />
    const { reply } = message
    if (reply.kind === 'plan') {
      return (
        <>
          <LookedUp steps={reply.steps} />
          <Plan message={message} onEdit={onEdit} onChanged={onChanged} />
        </>
      )
    }
    return (
      <>
        <LookedUp steps={reply.steps} />
        {reply.text && <p>{reply.text}</p>}
        {reply.hours && <HoursAnswer hours={reply.hours} taskFilter={taskFilter} onShowInCalendar={onShowInCalendar} />}
      </>
    )
  }

  return (
    <>
      <div className="assistant-log" ref={logRef} aria-live="polite">
        {messages.length === 0 && (
          <div className="assistant-empty">
            <h2>{tt('assistant.emptyTitle')}</h2>
            <p className="muted">{t(hasRepos ? 'assistant.emptyNoteRepos' : 'assistant.emptyNote')}</p>
            {suggestions.map((parts, index) => (
              <button key={index} className="assistant-suggestion" onClick={() => void send(parts)}>
                {renderParts(parts)}
              </button>
            ))}
          </div>
        )}
        {messages.map((message) => (
          <div key={message.id} className="assistant-message">
            {renderMessage(message)}
          </div>
        ))}
        {thinking && <Waiting />}
      </div>
      <Composer ref={ref} issues={issues} picksDays={picksDays} onSend={(parts) => void send(parts)} />
    </>
  )
})

/** "Commit 1a2b3c4 in api": a look-up as a short label. */
function useStepText(): (step: AssistantStep) => string {
  const { t } = useTranslation()
  const language = useAppStore((s) => s.config.language)
  return ({ kind, repo, detail }) => {
    const [from, to] = detail.split('..')
    const shown = kind === 'log' || kind === 'worklogs' ? rangeLabel({ from, to }, language) : detail
    return t(`assistant.step.${kind}`, { repo, detail: shown })
  }
}

/** What an answer is based on, folded away until somebody wants to check. */
function LookedUp({ steps }: { steps: AssistantStep[] }): JSX.Element | null {
  const { t } = useTranslation()
  const stepText = useStepText()
  if (steps.length === 0) return null
  return (
    <details className="assistant-steps">
      <summary>{t('assistant.lookedUp', { count: steps.length })}</summary>
      <ul>
        {steps.map((step, index) => (
          <li key={index}>{stepText(step)}</li>
        ))}
      </ul>
    </details>
  )
}

/** The wait for an answer: a way out, and after a while an honest clock. */
function Waiting(): JSX.Element {
  const { t } = useTranslation()
  const { cancel, steps } = useAssistantStore()
  const stepText = useStepText()
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const started = Date.now()
    const timer = setInterval(() => setSeconds(Math.round((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <div className="assistant-waiting">
      <FunnyLoader />
      {steps.length > 0 && (
        <ul className="assistant-steps">
          {steps.map((step, index) => (
            <li key={index}>{stepText(step)}</li>
          ))}
        </ul>
      )}
      <div className="assistant-waiting-row">
        {/* Silent: the log is a live region and would read out every second. */}
        <span className="muted spacer" aria-hidden>
          {seconds >= SLOW_AFTER + steps.length * SLOW_PER_STEP && t('assistant.slow', { seconds })}
        </span>
        <button className="btn btn-sm" onClick={cancel}>
          {t('assistant.cancel')}
        </button>
      </div>
    </div>
  )
}

function HoursAnswer({
  hours,
  taskFilter,
  onShowInCalendar
}: { hours: AssistantHours } & Pick<Props, 'taskFilter' | 'onShowInCalendar'>): JSX.Element {
  const { t } = useTranslation()
  const config = useAppStore((s) => s.config)
  const language = config.language
  const perMonth = hours.rows.length > MAX_DAY_ROWS
  const rows = useMemo(() => {
    if (!perMonth) return hours.rows.map((row) => ({ label: dayLabel(row.date, language), hours: row.hours }))
    const months = new Map<string, number>()
    for (const row of hours.rows) months.set(row.date.slice(0, 7), (months.get(row.date.slice(0, 7)) ?? 0) + row.hours)
    return [...months].map(([month, sum]) => ({
      label: format(parseISO(`${month}-01`), 'LLL yyyy', { locale: dateLocale(language) }),
      hours: sum
    }))
  }, [hours.rows, perMonth, language])
  const longest = Math.max(...rows.map((row) => row.hours), 0)
  const issueKey = hours.issueKeys.length === 1 && hours.projectIds.length === 0 ? hours.issueKeys[0] : null
  const color =
    (issueKey
      ? projectOfIssue(config, issueKey)?.color
      : hours.projectIds.length === 1
        ? config.projects.find((p) => p.id === hours.projectIds[0])?.color
        : '') || 'var(--accent)'
  const shown = issueKey !== null && taskFilter.toUpperCase() === issueKey

  return (
    <>
      <div className="assistant-total">
        <span className="mono">
          {hoursText(hours.totalHours)}
          {t('app.hoursShort')}
        </span>
        <span className="muted">
          {hours.rows.length > 0 && `${t('assistant.onDays', { count: hours.rows.length })}, `}
          {rangeLabel(hours, language)}
        </span>
      </div>
      {rows.length > 0 && (
        <ul className="assistant-rows">
          {rows.map((row) => (
            <li key={row.label}>
              <span className="assistant-row-day">{row.label}</span>
              <span className="assistant-row-track" aria-hidden>
                <span style={{ width: `${(row.hours / longest) * 100}%`, background: color }} />
              </span>
              <span className="mono assistant-row-hours">
                {hoursText(row.hours)}
                {t('app.hoursShort')}
              </span>
            </li>
          ))}
        </ul>
      )}
      {issueKey && hours.rows.length > 0 && (
        <button
          className="btn btn-sm assistant-show"
          onClick={() => onShowInCalendar(shown ? null : { issueKey, date: hours.rows[hours.rows.length - 1].date })}
        >
          {t(shown ? 'calendar.clearFilter' : 'assistant.showInCalendar')}
        </button>
      )}
    </>
  )
}

/** "24–26 Dec (holiday), 27 Dec (weekend)": neighbouring days with one reason read as one. */
function useSkippedText(skipped: AssistantSkippedDay[]): string {
  const { t } = useTranslation()
  const language = useAppStore((s) => s.config.language)
  const runs: Array<AssistantSkippedDay & { to: string }> = []
  for (const day of skipped) {
    const last = runs[runs.length - 1]
    if (last && last.reason === day.reason && toIsoDate(addDays(parseISO(last.to), 1)) === day.date) last.to = day.date
    else runs.push({ ...day, to: day.date })
  }
  return runs.map((run) => `${rangeLabel({ from: run.date, to: run.to }, language)} (${t(`assistant.skip.${run.reason}`)})`).join(', ')
}

function Plan({
  message,
  onEdit,
  onChanged
}: { message: Extract<ChatMessage, { role: 'assistant' }> } & Pick<Props, 'onEdit' | 'onChanged'>): JSX.Element {
  const { t } = useTranslation()
  const config = useAppStore((s) => s.config)
  const { accept, undo, reject, removeEntry, thinking } = useAssistantStore()
  const { reply, plan, status, error } = message
  const skipped = useSkippedText(reply.skipped)
  const busy = status === 'saving' || status === 'undoing'
  const written = plan.filter((e) => e.worklogId !== null)
  const waiting = plan.filter((e) => e.worklogId === null)
  // Left without an issue on the review screen, which can also create one.
  const incomplete = waiting.some((e) => e.issueKey === '')

  /** "🖌️ Creative work": ticked fields and filled-in texts. */
  const fieldsText = (entry: PlanEntry): string =>
    config.customFields
      .filter((f) => f.connectionId === entry.connectionId && entry.customFields[f.key])
      .map((f) => {
        const value = entry.customFields[f.key]
        return [f.calendarIcon, value === true ? f.label : `${f.label}: ${value}`].filter(Boolean).join(' ')
      })
      .join(', ')

  // One card per issue, description and field values, in the order they were proposed.
  const groups = new Map<string, PlanEntry[]>()
  for (const entry of plan) {
    const key = JSON.stringify([entry.connectionId, entry.issueKey, entry.newIssue?.summary, entry.description, entry.customFields])
    groups.set(key, [...(groups.get(key) ?? []), entry])
  }
  const run = async (action: (id: number) => Promise<void>): Promise<void> => {
    await action(message.id)
    onChanged()
  }

  return (
    <>
      <p>{reply.entries.length > 0 ? reply.text : t('assistant.nothingToLog')}</p>
      {reply.unknownIssues.length > 0 && (
        <p className="assistant-warning">{t('assistant.unknownIssues', { keys: reply.unknownIssues.join(', ') })}</p>
      )}
      {(plan.length > 0 || skipped) && (
        <div className={`assistant-plan ${status}`}>
          {[...groups.values()].map((entries) => {
            const { connectionId, projectKey, issueKey, newIssue, description } = entries[0]
            const issueSummary = newIssue?.summary ?? entries[0].issueSummary
            const fields = fieldsText(entries[0])
            const connection = config.connections.find((c) => c.id === connectionId)
            return (
              <div key={entries[0].id}>
                <div className="assistant-plan-head">
                  <span
                    className="chip-dot"
                    style={{ background: projectOfIssue(config, issueKey || `${projectKey}-`, connectionId)?.color || 'var(--muted)' }}
                  />
                  <span className="mono">{issueKey || t(newIssue ? 'issues.newBadge' : 'wizard.noIssue')}</span>
                  <span className="muted" title={issueSummary}>
                    {issueSummary}
                  </span>
                  {config.connections.length > 1 && connection && <span className="muted">{connection.name}</span>}
                </div>
                {description && description !== issueSummary && <div className="assistant-plan-text">{description}</div>}
                {fields && <div className="assistant-plan-text muted">{fields}</div>}
                <ul>
                  {entries.map((entry) => (
                    <li key={entry.id}>
                      <span className="spacer">{dayLabel(entry.date, config.language)}</span>
                      <span className="mono">
                        {hoursText(entry.hours)}
                        {t('app.hoursShort')}
                      </span>
                      {entry.worklogId !== null ? (
                        <span className="assistant-plan-written">
                          <Icon name="check" size={13} />
                        </span>
                      ) : (
                        status === 'open' && (
                          <button
                            className="btn btn-ghost btn-icon btn-sm"
                            aria-label={t('assistant.removeDay', { day: dayLabel(entry.date, config.language) })}
                            title={t('assistant.removeDay', { day: dayLabel(entry.date, config.language) })}
                            onClick={() => removeEntry(message.id, entry.id)}
                          >
                            <Icon name="close" size={13} />
                          </button>
                        )
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )
          })}
          {skipped && <div className="assistant-plan-skipped">{t('assistant.skipped', { days: skipped })}</div>}
        </div>
      )}
      {error && <ErrorBanner error={error} />}
      {(status === 'open' || status === 'saving') && waiting.length > 0 && (
        <div className="assistant-plan-actions">
          {!incomplete && (
            <button className="btn btn-primary" disabled={busy} onClick={() => void run(accept)}>
              {busy && <span className="spinner" />}
              {t('assistant.logHours', { hours: hoursText(sumHours(waiting)) })}
            </button>
          )}
          {/* An answer on its way may replace the plan under the editor. */}
          <button className={`btn ${incomplete ? 'btn-primary' : ''}`} disabled={busy || thinking} onClick={() => onEdit(message.id)}>
            {t('assistant.edit')}
          </button>
          <button className="btn" disabled={busy} onClick={() => reject(message.id)}>
            {t('assistant.reject')}
          </button>
        </div>
      )}
      {(status === 'done' || status === 'undoing') && (
        <div className="assistant-plan-done">
          <Icon name="check" />
          <span className="spacer">{t('assistant.logged', { hours: hoursText(sumHours(written)) })}</span>
          <button className="btn btn-sm" disabled={busy} onClick={() => void run(undo)}>
            {busy && <span className="spinner" />}
            {t('assistant.undo')}
          </button>
        </div>
      )}
      {status === 'rejected' && <p className="muted">{t('assistant.rejected')}</p>}
      {status === 'replaced' && <p className="muted">{t('assistant.replaced')}</p>}
    </>
  )
}
