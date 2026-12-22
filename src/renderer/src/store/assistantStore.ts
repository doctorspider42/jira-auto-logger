import { create } from 'zustand'
import type { AppError, AssistantPlanEntry, AssistantReply, AssistantStep, AssistantTurn, NewIssueDraft, ProjectSuggestions } from '@shared/domain'
import { toMessage, type MessagePart } from '@/components/assistant/mentions'
import { groupsToPlan } from '@/components/assistant/planGroups'
import { toAttributes } from '@/utils/attributes'
import { holidaysAround } from '@/utils/holidays'
import { useAppStore } from './appStore'

export interface PlanEntry extends AssistantPlanEntry {
  id: number
  /** Jira project the entry goes to, also while it has no issue yet. */
  projectKey: string
  /** Known once the issue was picked by hand; '' = unknown. */
  issueTypeName: string
  issueIsSubtask: boolean
  /** An issue to create instead of `issueKey`; only the review screen can log it. */
  newIssue?: NewIssueDraft
  /** Tempo id once written; null = still only a proposal. */
  worklogId: number | null
}

/**
 * `open` waits for the user, `replaced` means a later plan took over,
 * `saving`/`undoing` have requests in flight.
 */
export type PlanStatus = 'open' | 'saving' | 'done' | 'undoing' | 'rejected' | 'replaced'

export type ChatMessage =
  | { id: number; role: 'user'; parts: MessagePart[] }
  | { id: number; role: 'assistant'; reply: AssistantReply; plan: PlanEntry[]; status: PlanStatus; error: AppError | null }
  | { id: number; role: 'error'; error: AppError; retry: MessagePart[] }

type PlanMessage = Extract<ChatMessage, { role: 'assistant' }>

interface AssistantState {
  /** The assistant tab of the side panel is showing. */
  open: boolean
  messages: ChatMessage[]
  /** Unsent message: finished pieces, and the text being typed after them. */
  parts: MessagePart[]
  text: string
  thinking: boolean
  /** What was looked up so far for the answer being worked on. */
  steps: AssistantStep[]
  setOpen(open: boolean): void
  setDraft(parts: MessagePart[], text: string): void
  send(parts: MessagePart[]): Promise<void>
  /** Stops waiting for an answer and puts the question back in the field. */
  cancel(): void
  retry(messageId: number): void
  removeEntry(messageId: number, entryId: number): void
  reject(messageId: number): void
  /** Replaces what a plan has not logged yet with the entries edited on the review screen. */
  edit(messageId: number, groups: ProjectSuggestions[]): void
  /** Writes the plan to Tempo; what was written stays marked if a later entry fails. */
  accept(messageId: number): Promise<void>
  /** Deletes what accept() wrote and reopens the plan. */
  undo(messageId: number): Promise<void>
  reset(): void
}

let nextId = 1
/** Bumped by reset() and cancel(), so an answer nobody waits for is dropped. */
let conversation = 0

/** What the model sees of an earlier answer: enough to correct a plan or follow up on a total. */
function historyText(message: PlanMessage): string {
  const { reply, plan, status } = message
  if (reply.hours) {
    const { from, to, issueKeys, projectIds, totalHours } = reply.hours
    const scope = [...issueKeys, ...projectIds.map((id) => `project:${id}`)].join(', ') || 'everything'
    return `${reply.text} [shown: ${totalHours} h, ${scope}, ${from}..${to}]`
  }
  if (plan.length === 0) return reply.text
  const groups = new Map<string, string[]>()
  for (const entry of plan) {
    const fields = Object.entries(entry.customFields).map(([field, value]) => `, ${field}=${value}`)
    const key = `${entry.issueKey || 'no issue yet'} ${entry.hours} h/day "${entry.description}"${fields.join('')}`
    groups.set(key, [...(groups.get(key) ?? []), entry.date])
  }
  const rows = [...groups].map(([key, dates]) => `${key} on ${dates.join(', ')}`).join('; ')
  const outcome = { open: 'awaiting confirmation', saving: 'being logged', done: 'logged', undoing: 'being undone', rejected: 'rejected', replaced: 'replaced' }
  return `${reply.text} [plan, ${outcome[status]}: ${rows}]`
}

function toHistory(messages: ChatMessage[]): AssistantTurn[] {
  return messages.flatMap((message): AssistantTurn[] => {
    if (message.role === 'user') return [{ role: 'user', text: toMessage(message.parts) }]
    if (message.role === 'assistant') return [{ role: 'assistant', text: historyText(message) }]
    return []
  })
}

/**
 * The assistant chat. It lives outside the panel, so switching tabs or views
 * neither loses the conversation nor abandons a plan half way into Tempo.
 */
export const useAssistantStore = create<AssistantState>((set, get) => {
  const patchPlan = (id: number, patch: (message: PlanMessage) => Partial<PlanMessage>): void =>
    set((state) => ({
      messages: state.messages.map((m) => (m.id === id && m.role === 'assistant' ? { ...m, ...patch(m) } : m))
    }))
  const planOf = (id: number): PlanMessage | undefined =>
    get().messages.find((m): m is PlanMessage => m.id === id && m.role === 'assistant')

  /** Drops the answer being worked on, in the backend too. */
  const abandon = (): void => {
    conversation++
    if (get().thinking) void window.api.llm.cancelAssistant()
  }

  return {
    open: false,
    messages: [],
    parts: [],
    text: '',
    thinking: false,
    steps: [],

    setOpen: (open) => set({ open }),
    setDraft: (parts, text) => set({ parts, text }),

    send: async (parts) => {
      if (get().thinking || toMessage(parts) === '') return
      const started = conversation
      const history = toHistory(get().messages)
      set((state) => ({ messages: [...state.messages, { id: nextId++, role: 'user', parts }], thinking: true, steps: [] }))
      const unsubscribe = window.api.llm.onAssistantStep((step) => {
        if (started === conversation) set((state) => ({ steps: [...state.steps, step] }))
      })
      const result = await window.api.llm.askAssistant({
        message: toMessage(parts),
        history,
        holidays: [...holidaysAround(useAppStore.getState().config, new Date()).keys()]
      })
      unsubscribe()
      if (started !== conversation) return
      if (!result.ok) {
        set((state) => ({
          messages: [...state.messages, { id: nextId++, role: 'error', error: result.error, retry: parts }],
          thinking: false
        }))
        return
      }
      const reply = result.value
      const plan = reply.entries.map((entry) => ({
        ...entry,
        id: nextId++,
        worklogId: null,
        projectKey: entry.issueKey.slice(0, entry.issueKey.lastIndexOf('-')),
        issueTypeName: '',
        issueIsSubtask: false
      }))
      set((state) => ({
        messages: [
          // A new plan corrects the one still waiting; two open ones would log the days twice.
          ...state.messages.map((m) =>
            plan.length > 0 && m.role === 'assistant' && m.status === 'open' && m.plan.length > 0
              ? { ...m, status: m.plan.some((e) => e.worklogId !== null) ? ('done' as const) : ('replaced' as const) }
              : m
          ),
          { id: nextId++, role: 'assistant', reply, plan, status: 'open', error: null }
        ],
        thinking: false
      }))
    },

    cancel: () => {
      const { messages, thinking, parts, text } = get()
      const asked = messages[messages.length - 1]
      if (!thinking || asked?.role !== 'user') return
      abandon()
      // Something already being typed is worth more than the old question.
      const draft = parts.length === 0 && text === '' ? { parts: asked.parts } : {}
      set({ messages: messages.slice(0, -1), thinking: false, ...draft })
    },

    retry: (messageId) => {
      const { messages, thinking } = get()
      const index = messages.findIndex((m) => m.id === messageId)
      const failed = messages[index]
      if (thinking || failed?.role !== 'error') return
      // The question is asked again, so its first copy and the error go.
      set({ messages: messages.filter((_, i) => i !== index && i !== index - 1) })
      void get().send(failed.retry)
    },

    removeEntry: (messageId, entryId) =>
      patchPlan(messageId, (m) => {
        if (m.status !== 'open') return {}
        const plan = m.plan.filter((e) => e.id !== entryId || e.worklogId !== null)
        if (plan.length === 0) return { plan, status: 'rejected' }
        return { plan, status: plan.every((e) => e.worklogId !== null) ? 'done' : 'open' }
      }),

    // Entries already written before a failure stay written, and undoable.
    reject: (messageId) =>
      patchPlan(messageId, (m) => {
        const written = m.plan.filter((e) => e.worklogId !== null)
        return written.length > 0 ? { plan: written, status: 'done', error: null } : { status: 'rejected', error: null }
      }),

    edit: (messageId, groups) =>
      patchPlan(messageId, (m) => {
        if (m.status !== 'open') return {}
        const plan = [...m.plan.filter((e) => e.worklogId !== null), ...groupsToPlan(groups, () => nextId++)]
        if (plan.length === 0) return { plan, status: 'rejected', error: null }
        return { plan, status: plan.every((e) => e.worklogId !== null) ? 'done' : 'open', error: null }
      }),

    accept: async (messageId) => {
      const message = planOf(messageId)
      if (message?.status !== 'open' || message.plan.some((e) => e.issueKey === '')) return
      const { customFields } = useAppStore.getState().config
      patchPlan(messageId, () => ({ status: 'saving', error: null }))
      // One request per entry: a batch that fails half way doesn't say what
      // it wrote, and then neither a retry nor an undo would be safe.
      for (const entry of message.plan.filter((e) => e.worklogId === null)) {
        const result = await window.api.tempo.createWorklogs(entry.connectionId, [
          {
            issueKey: entry.issueKey,
            description: entry.description,
            timeSpentSeconds: Math.round(entry.hours * 3600),
            startDate: entry.date,
            attributes: toAttributes(
              customFields.filter((f) => f.connectionId === entry.connectionId),
              entry.customFields
            )
          }
        ])
        if (!result.ok) {
          patchPlan(messageId, () => ({ status: 'open', error: result.error }))
          return
        }
        const worklogId = result.value[0]?.tempoWorklogId ?? 0
        patchPlan(messageId, (m) => ({ plan: m.plan.map((e) => (e.id === entry.id ? { ...e, worklogId } : e)) }))
      }
      patchPlan(messageId, () => ({ status: 'done' }))
    },

    undo: async (messageId) => {
      const message = planOf(messageId)
      if (message?.status !== 'done') return
      patchPlan(messageId, () => ({ status: 'undoing', error: null }))
      for (const entry of message.plan) {
        if (entry.worklogId === null) continue
        const result = await window.api.tempo.deleteWorklog(entry.connectionId, entry.worklogId)
        if (!result.ok) {
          patchPlan(messageId, () => ({ status: 'done', error: result.error }))
          return
        }
        patchPlan(messageId, (m) => ({ plan: m.plan.map((e) => (e.id === entry.id ? { ...e, worklogId: null } : e)) }))
      }
      // A plan that came after this one is the current one.
      const newer = get().messages.some((m) => m.id > messageId && m.role === 'assistant' && m.plan.length > 0)
      patchPlan(messageId, () => ({ status: newer ? 'replaced' : 'open' }))
    },

    reset: () => {
      abandon()
      set({ messages: [], parts: [], text: '', thinking: false })
    }
  }
})
