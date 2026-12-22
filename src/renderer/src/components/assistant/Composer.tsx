import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { addDays } from 'date-fns'
import { Icon } from '@/components/common/Icon'
import { useAppStore } from '@/store/appStore'
import { useAssistantStore } from '@/store/assistantStore'
import { toIsoDate } from '@/utils/format'
import {
  parseTypedDates,
  partLabel,
  projectOfIssue,
  rangeLabel,
  thisMonth,
  thisWeek,
  type DateRange,
  type Mention,
  type MessagePart
} from './mentions'
import { RangePicker } from './RangePicker'

export interface IssueOption {
  key: string
  summary: string
}

export interface ComposerHandle {
  /** Puts a mention where the caret is, replacing a half-typed "@…". */
  insert(mention: Mention): void
  focus(): void
}

interface Props {
  /** Issues offered under "@", most recently logged first. */
  issues: IssueOption[]
  /** Days can be clicked into the message right now; says so in the field. */
  picksDays: boolean
  onSend: (parts: MessagePart[]) => void
}

interface MenuItem {
  id: string
  group: string
  label: string
  detail: string
  color?: string
  mono?: boolean
  /** Opens a calendar instead of inserting something. */
  opens?: 'date' | 'range'
  mention?: Mention
}

const RECENT_SHOWN = 6
const MATCHES_SHOWN = 12
/** Past this many characters the text gets a line of its own under the chips. */
const INLINE_TEXT = 22
const EDGE = 12
const RANGE_WIDTH = 560

/** The "@…" being typed right before the caret, if any. */
function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const match = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret))
  return match && { start: caret - match[1].length - 1, query: match[1] }
}

/**
 * The message field. Picked mentions become chips between pieces of text; the
 * last piece is a real text field. Backspace in an empty field takes the
 * piece before it back.
 */
export const Composer = forwardRef<ComposerHandle, Props>(function Composer({ issues, picksDays, onSend }, ref) {
  const { t } = useTranslation()
  const config = useAppStore((s) => s.config)
  const language = config.language
  const { parts, text, thinking, setDraft } = useAssistantStore()
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const [caret, setCaret] = useState(text.length)
  const [menu, setMenu] = useState<'list' | 'date' | 'range' | null>(null)
  const [active, setActive] = useState(0)

  const typed = mentionAt(text, caret)
  const query = typed?.query ?? ''
  const items = useMemo<MenuItem[]>(() => {
    const now = new Date()
    const q = query.toLowerCase()
    const has = (...values: string[]): boolean => values.some((v) => v.toLowerCase().includes(q))
    const dates = t('assistant.groupDates')
    const day = (offset: number): DateRange => ({ from: toIsoDate(addDays(now, offset)), to: toIsoDate(addDays(now, offset)) })
    const dated = (id: string, label: string, range: DateRange): MenuItem => ({
      id,
      group: dates,
      label,
      detail: rangeLabel(range, language),
      mention: { kind: 'dates', ...range }
    })
    const parsed = parseTypedDates(query, now)
    const days = [
      dated('today', t('assistant.today'), day(0)),
      // Extra words worth typing but not worth a row in the full list.
      ...(q ? [dated('yesterday', t('assistant.yesterday'), day(-1)), dated('tomorrow', t('assistant.tomorrow'), day(1))] : []),
      dated('week', t('assistant.thisWeek'), thisWeek(now)),
      dated('month', t('assistant.thisMonth'), thisMonth(now)),
      { id: 'date', group: dates, label: t('assistant.pickDate'), detail: '', opens: 'date' as const },
      { id: 'range', group: dates, label: t('assistant.pickRange'), detail: '', opens: 'range' as const }
    ].filter((item) => has(item.label))
    const projects = q
      ? config.projects
          .filter((p) => !p.archived && has(p.name))
          .map((p): MenuItem => ({
            id: `project:${p.id}`,
            group: t('assistant.groupProjects'),
            label: p.name,
            detail: p.targets.map((target) => target.jiraProjectKey).join(', '),
            color: p.color,
            mention: { kind: 'project', id: p.id, name: p.name }
          }))
      : []
    const found = issues
      .filter((issue) => has(issue.key, issue.summary))
      .slice(0, q ? MATCHES_SHOWN : RECENT_SHOWN)
      .map((issue): MenuItem => ({
        id: issue.key,
        group: t(q ? 'assistant.groupIssues' : 'assistant.groupRecent'),
        label: issue.key,
        detail: issue.summary,
        color: projectOfIssue(config, issue.key)?.color || 'var(--muted)',
        mono: true,
        mention: { kind: 'issue', key: issue.key }
      }))
    return [
      ...(parsed ? [{ ...dated('typed', rangeLabel(parsed, language), parsed), detail: '' }] : []),
      ...days,
      ...found,
      ...projects
    ]
  }, [query, issues, config, language, t])
  const highlighted = Math.min(active, items.length - 1)
  const listOpen = menu === 'list' && typed !== null

  const edit = (next: string, position: number): void => {
    setDraft(parts, next)
    setCaret(position)
    setActive(0)
    setMenu(mentionAt(next, position) ? 'list' : null)
  }

  const focusAt = (position: number): void => {
    setCaret(position)
    // After React has written the new value, which moves the caret to its end.
    setTimeout(() => {
      inputRef.current?.focus()
      inputRef.current?.setSelectionRange(position, position)
    }, 0)
  }

  const insert = (mention: Mention): void => {
    // Read the store, not the render: two quick clicks both have to land.
    const draft = useAssistantStore.getState()
    const position = Math.min(caret, draft.text.length)
    const token = mentionAt(draft.text, position)
    const before = draft.text.slice(0, token ? token.start : position).trim()
    const after = draft.text.slice(position).trimStart()
    const pieces: MessagePart[] = before ? [...draft.parts, { kind: 'text', text: before }] : [...draft.parts]
    const last = pieces[pieces.length - 1]
    const repeated = last !== undefined && last.kind !== 'text' && JSON.stringify(last) === JSON.stringify(mention)
    setDraft(repeated ? pieces : [...pieces, mention], after)
    setMenu(null)
    focusAt(0)
  }
  useImperativeHandle(ref, () => ({ insert, focus: () => inputRef.current?.focus() }))

  const choose = (item: MenuItem | undefined): void => {
    if (item?.opens) setMenu(item.opens)
    else if (item?.mention) insert(item.mention)
  }

  const send = (): void => {
    const message: MessagePart[] = text.trim() ? [...parts, { kind: 'text', text: text.trim() }] : parts
    if (thinking || message.length === 0) return
    setDraft([], '')
    setCaret(0)
    setMenu(null)
    onSend(message)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    // Enter that confirms an input-method candidate is not ours.
    if (e.nativeEvent.isComposing) return
    if (listOpen) {
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
      if (step !== 0 && items.length > 0) {
        e.preventDefault()
        setActive((highlighted + step + items.length) % items.length)
        return
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && items.length > 0) {
        e.preventDefault()
        choose(items[highlighted])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setMenu(null)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send()
      return
    }
    const input = e.currentTarget
    if (e.key === 'Backspace' && input.selectionStart === 0 && input.selectionEnd === 0 && parts.length > 0) {
      e.preventDefault()
      const last = parts[parts.length - 1]
      const back = last.kind === 'text' ? `${last.text}${text && ' '}` : ''
      setDraft(parts.slice(0, -1), back + text)
      focusAt(last.kind === 'text' ? last.text.length : 0)
    }
  }

  const openMenu = (): void => {
    if (menu) {
      setMenu(null)
      return
    }
    const position = Math.min(caret, text.length)
    if (!mentionAt(text, position)) {
      const before = text.slice(0, position)
      const at = before && !/\s$/.test(before) ? ' @' : '@'
      setDraft(parts, before + at + text.slice(position))
      focusAt(position + at.length)
    } else focusAt(position)
    setActive(0)
    setMenu('list')
  }

  // The field grows with its text up to a few lines (max-height in CSS).
  const ownLine = text.length > INLINE_TEXT || text.includes('\n')
  useLayoutEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.style.height = '0'
    input.style.height = `${input.scrollHeight}px`
  }, [text, ownLine])

  // The popover hangs over the calendar, outside the panel: themes clip the
  // panel's own box. It follows the field when the window changes under it.
  const popover = listOpen ? 'list' : menu === 'date' || menu === 'range' ? menu : null
  const [box, setBox] = useState<DOMRect | null>(null)
  useLayoutEffect(() => {
    if (!popover) return
    const measure = (): void => setBox(boxRef.current?.getBoundingClientRect() ?? null)
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [popover, parts.length, ownLine])
  const popoverRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!popover) return
    const onMouseDown = (e: MouseEvent): void => {
      const target = e.target as Node
      if (!boxRef.current?.contains(target) && !popoverRef.current?.contains(target)) setMenu(null)
    }
    document.addEventListener('mousedown', onMouseDown)
    return () => document.removeEventListener('mousedown', onMouseDown)
  }, [popover])
  useEffect(() => {
    popoverRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [highlighted, popover])

  const width = box ? Math.min(popover === 'range' ? RANGE_WIDTH : box.width, window.innerWidth - 2 * EDGE) : 0
  const canSend = !thinking && (parts.length > 0 || text.trim() !== '')

  return (
    <div
      className="assistant-composer"
      ref={boxRef}
      onMouseDown={(e) => {
        // Anywhere in the box is the field, except its buttons - and the
        // popover, whose events bubble here through the portal.
        const target = e.target as HTMLElement
        if (!boxRef.current?.contains(target) || target.closest('button, textarea')) return
        e.preventDefault()
        inputRef.current?.focus()
      }}
    >
      <div className="assistant-draft">
        {parts.map((part, index) =>
          part.kind === 'text' ? (
            <span key={index}>{part.text}</span>
          ) : (
            <span key={index} className="mention">
              {partLabel(part, language)}
            </span>
          )
        )}
        <textarea
          ref={inputRef}
          rows={1}
          className={ownLine ? 'own-line' : ''}
          aria-label={t('assistant.inputLabel')}
          aria-expanded={listOpen}
          aria-controls="assistant-mentions"
          aria-activedescendant={listOpen && highlighted >= 0 ? `assistant-mention-${highlighted}` : undefined}
          placeholder={parts.length === 0 ? t('assistant.placeholder') : ''}
          autoFocus
          value={text}
          onChange={(e) => edit(e.target.value, e.target.selectionStart)}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
        />
      </div>
      <div className="assistant-composer-actions">
        <button
          className="btn btn-icon assistant-at"
          aria-label={t('assistant.insertMention')}
          title={t('assistant.insertMention')}
          onMouseDown={(e) => e.preventDefault()}
          onClick={openMenu}
        >
          @
        </button>
        <span className="spacer assistant-composer-hint" title={picksDays ? t('assistant.calendarHintFull') : undefined}>
          {picksDays && t('assistant.calendarHint')}
        </span>
        <button className="btn btn-primary btn-icon" aria-label={t('assistant.send')} title={t('assistant.send')} disabled={!canSend} onClick={send}>
          <Icon name="send" />
        </button>
      </div>

      {popover &&
        box &&
        createPortal(
          <div
            ref={popoverRef}
            className="assistant-popover"
            style={{
              left: Math.max(EDGE, box.right - width),
              bottom: window.innerHeight - box.top + 6,
              width,
              maxHeight: Math.max(160, box.top - 6 - EDGE)
            }}
            // Keeps the caret in the message while the mouse is in here.
            onMouseDown={(e) => e.preventDefault()}
          >
            {popover === 'list' ? (
              <div id="assistant-mentions" role="listbox" aria-label={t('assistant.insertMention')}>
                {items.map((item, index) => (
                  <div key={item.id} role="presentation">
                    {item.group !== items[index - 1]?.group && <div className="mention-group">{item.group}</div>}
                    <button
                      id={`assistant-mention-${index}`}
                      role="option"
                      aria-selected={index === highlighted}
                      className="mention-option"
                      onMouseMove={() => setActive(index)}
                      onClick={() => choose(item)}
                    >
                      {item.color && <span className="chip-dot" style={{ background: item.color }} />}
                      <span className={item.mono ? 'mono' : ''}>{item.label}</span>
                      <span className={`mention-detail ${item.color ? '' : 'end'}`}>{item.detail}</span>
                      {item.opens && <Icon name="chevronRight" size={14} />}
                    </button>
                  </div>
                ))}
                {items.length === 0 && <div className="mention-none">{t('assistant.noMatch')}</div>}
              </div>
            ) : (
              <RangePicker
                mode={popover}
                onPick={(range) => insert({ kind: 'dates', ...range })}
                onClose={() => setMenu(typed ? 'list' : null)}
              />
            )}
          </div>,
          document.body
        )}
    </div>
  )
})
