import { useContext, useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, Check, Send, Sparkles, X } from 'lucide-react'
import { chat, confirmProposal, getOrder, getSettings, rejectProposal,
  type AgentReply, type DecisionReceipt, type OrderDetail, type Proposal, type Settings } from './generated/ordering'
import { dateTime, explain, money, read, RequestError, Session } from './api'

const examples = [
  "Why can't customers place delivery orders right now?",
  'Set the delivery minimum to €20 and the fee to €3.50. Leave pickup unchanged.',
  'Change the minimum.',
]
type Turn = { message: string; reply?: AgentReply; error?: string }

type Refresh = (target: 'orders' | 'settings') => void

export default function Assistant({ refresh }: { refresh: Refresh }) {
  const options = useContext(Session)
  const [turns, setTurns] = useState<Turn[]>([])
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)

  async function send(e: FormEvent) {
    e.preventDefault()
    const message = draft.trim()
    if (!message || pending) return
    setPending(true)
    setDraft('')
    let turn: Turn
    try {
      turn = { message, reply: await read<AgentReply>(chat({ message }, options)) }
    } catch (err) {
      turn = { message, error: explain(err) }
    } finally {
      setPending(false)
    }
    setTurns(previous => [...previous, turn])
  }

  return <div className="chat">
    <div className="heading"><div><h1>AI Assistant</h1>
      <p>Include all details in each message. For order requests, paste the full order ID.</p></div>
    </div>
    {!turns.length && !pending && <section className="examples">
      <h2><Sparkles/>Try a request</h2>
      {examples.map(example => <button key={example} onClick={() => {
        setDraft(example)
        input.current?.focus()
      }}>{example}<ArrowRight/></button>)}
    </section>}
    {turns.map(({ message, reply, error }, index) => <article key={index}>
      <p className="bubble">{message}</p>
      {error && <p role="alert">{error}</p>}
      {reply && <section>
        <h2><Sparkles/>{reply.proposal ? 'Proposed change' : reply.outcome.replaceAll('_', ' ')}</h2>
        {!reply.proposal && <p role={reply.outcome === 'failed' ? 'alert' : undefined}>{reply.message}</p>}
        {reply.proposal && <Review proposal={reply.proposal} refresh={refresh}/>}
        <details><summary>Tool trace ({reply.trace.length})</summary>
          {reply.proposal && <p>{reply.message}</p>}
          <pre>{JSON.stringify(reply.trace, null, 2)}</pre>
        </details>
      </section>}
    </article>)}
    {pending && <p role="status">Checking your request…</p>}
    <form className="composer" onSubmit={send}>
      <textarea aria-label="Message" ref={input} value={draft} disabled={pending} maxLength={2000}
        placeholder="Ask about orders or request a change…" onChange={e => setDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            e.currentTarget.form?.requestSubmit()
          }
        }}/>
      <button className="primary" disabled={pending || !draft.trim()}><Send/>Send</button>
    </form>
  </div>
}

function display(key: string, value: unknown): string {
  if (key.endsWith('Cents') && typeof value === 'number') return money(value)
  if (typeof value === 'boolean') return value ? 'On' : 'Off'
  if (key === 'weeklyHours') {
    const hours = value as Settings['weeklyHours']
    return Object.entries(hours).map(([day, time]) =>
      day + ' ' + (time ? time.open + '–' + time.close : 'Closed')).join('\n')
  }
  return String(value)
}

function Review({ proposal, refresh }: { proposal: Proposal; refresh: Refresh }) {
  const options = useContext(Session)
  const [expired, setExpired] = useState(() => Date.now() >= Date.parse(proposal.expiresAt))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [receipt, setReceipt] = useState<DecisionReceipt>()
  const [fresh, setFresh] = useState('')
  const op = proposal.operation
  useEffect(() => {
    const timer = window.setTimeout(() => setExpired(true), Date.parse(proposal.expiresAt) - Date.now())
    return () => clearTimeout(timer)
  }, [proposal.expiresAt])

  async function decide(approve: boolean) {
    if (busy || expired || conflict || receipt) return
    setBusy(true)
    setError('')
    const decision = approve ? confirmProposal : rejectProposal
    try {
      const result = await read<DecisionReceipt>(decision(proposal.id, { expectedVersion: proposal.version }, options))
      setReceipt(result)
      if (result.status === 'confirmed') {
        // Invalidate a view opened while the decision was in flight.
        refresh(proposal.orderId ? 'orders' : 'settings')
        try {
          const data = proposal.orderId
            ? await read<OrderDetail>(getOrder(proposal.orderId, options))
            : await read<Settings>(getSettings(options))
          setFresh('Current version ' + data.version + ('status' in data ? ' · ' + data.status : ''))
        } catch {
          setError('Confirmed, but refresh failed. Open the affected view to check current data.')
        }
      }
    } catch (err) {
      setConflict(err instanceof RequestError && err.status === 409)
      setError(explain(err))
    } finally {
      setBusy(false)
    }
  }

  return <div className="review">
    <strong>{op.kind === 'settings' ? 'Restaurant settings' : op.action + ' order ' + proposal.orderId}</strong>
    <small>Target version {proposal.targetVersion}
      {!receipt && !conflict && !expired && ' · Expires ' + dateTime(proposal.expiresAt)}
    </small>
    <div className="diff muted"><span>Change</span><span>Before</span><span>After</span></div>
    {op.kind === 'settings' ? Object.entries(op.patch).map(([key, value]) =>
      <div className="diff" key={key}>
        <span>{key.replace(/Cents$/, '').replace(/[A-Z]/g, letter => ' ' + letter.toLowerCase())}</span>
        <span>{display(key, op.before[key as keyof typeof op.before])}</span><b>{display(key, value)}</b>
      </div>) : <div className="diff"><span>Status</span><span>{op.before}</span><b>{op.after}</b></div>}
    {error && <p role="alert">{error}</p>}
    {receipt ? <p role="status">{receipt.status === 'confirmed' ? 'Confirmed. ' + fresh : 'Rejected. No changes applied.'}</p>
      : expired ? <p role="alert">Expired. Request a new proposal.</p>
      : !conflict && <div className="actions">
        <button className="primary" disabled={busy} onClick={() => decide(true)}><Check/>Confirm</button>
        <button disabled={busy} onClick={() => decide(false)}><X/>Reject</button>
      </div>}
  </div>
}
