import { useContext, useState, type FormEvent } from 'react'
import { Check, Clock3, Euro, Globe, Info, SlidersHorizontal } from 'lucide-react'
import { changeSettings, getSettings, type Settings, type ChangeSettingsBody } from './generated/ordering'
import { explain, read, RequestError, Session, useResource } from './api'

const flags = [
  ['acceptingOrders', 'Accepting orders', 'Allow customers to place new orders.'],
  ['pickupEnabled', 'Pickup', 'Let customers collect orders in person.'],
  ['deliveryEnabled', 'Delivery', 'Offer delivery to customers.'],
  ['autoAccept', 'Auto-accept orders', 'Accept new orders without manual review.'],
] as const
const prices = [
  ['pickupMinimumCents', 'Pickup minimum'],
  ['deliveryMinimumCents', 'Delivery minimum'],
  ['deliveryFeeCents', 'Delivery fee'],
] as const
const days = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday',
  fri: 'Friday', sat: 'Saturday', sun: 'Sunday' }
type Day = keyof typeof days
const week = Object.keys(days) as Day[]
const zones = Intl.supportedValuesOf('timeZone')
const fetchSettings = (options: RequestInit) => read<Settings>(getSettings(options))

export default function SettingsView() {
  const { data, error, refresh } = useResource(fetchSettings)
  if (!data) return error ? <p role="alert">{error} <button onClick={refresh}>Retry</button></p> : <p>Loading settings…</p>
  return <Editor settings={data} refresh={refresh}/>
}

function Editor({ settings, refresh }: {settings: Settings; refresh: () => void}) {
  const options = useContext(Session)
  const [current, setCurrent] = useState(settings)
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [closed, setClosed] = useState(() => new Set(week.filter(day => !settings.weeklyHours[day])))

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy || !dirty || conflict) return
    const form = new FormData(e.currentTarget)
    const value = (name: string) => String(form.get(name)).trim()
    const weeklyHours = { ...current.weeklyHours }
    for (const day of week) {
      weeklyHours[day] = closed.has(day) ? null : { open: value(day + 'Open'), close: value(day + 'Close') }
    }
    const patch: ChangeSettingsBody['patch'] = {
      preparationMinutes: Number(value('minutes')), timezone: value('timezone'), weeklyHours,
    }
    for (const [key] of flags) patch[key] = form.has(key)
    for (const [key] of prices) patch[key] = Math.round(Number(value(key)) * 100)
    setBusy(true)
    setError('')
    try {
      const updated = await read<Settings>(changeSettings({ patch, expectedVersion: current.version }, options))
      setCurrent(updated)
      setDirty(false)
    } catch (err) {
      setConflict(err instanceof RequestError && err.status === 409)
      setError(explain(err))
    } finally {
      setBusy(false)
    }
  }

  return <form onSubmit={save} onChange={() => setDirty(true)}>
    <div className="heading">
      <div><h1>Restaurant settings</h1><p>Manage ordering, pricing and opening hours.</p></div>
      <div className="actions">
        {dirty && <button type="button" disabled={busy} onClick={refresh}>{conflict ? 'Reload latest' : 'Discard'}</button>}
        <button className="primary" disabled={!dirty || busy || conflict}><Check/>{busy ? 'Saving…' : 'Save changes'}</button>
      </div>
    </div>
    {error && <p role="alert">{error}</p>}
    {!dirty && current !== settings && <p role="status">Changes saved · Version {current.version}</p>}
    <fieldset className="grid" disabled={busy} key={current.version}>
      <div className="stack">
        <section>
          <h2><SlidersHorizontal/>Order preferences</h2>
          {flags.map(([key, label, description]) => <label className="row" key={key}>
            <span>{label}<small>{description}</small></span>
            <input name={key} type="checkbox" role="switch" aria-label={label} defaultChecked={current[key]}/>
          </label>)}
          <label className="row">Preparation time<span className="field">
            <input name="minutes" type="number" min="0" step="1" required defaultValue={current.preparationMinutes}/>min
          </span></label>
        </section>
        <section>
          <h2><Euro/>Pricing</h2>
          {prices.map(([key, label]) => <label className="row" key={key}>{label}
            <span className="field">€<input name={key} type="number" step=".01" min="0" required
              defaultValue={(current[key] / 100).toFixed(2)}/></span>
          </label>)}
        </section>
      </div>
      <section className="hours">
        <h2><Clock3/>Opening hours</h2>
        <label>Restaurant timezone
          <span className="field zone"><Globe/><input name="timezone" list="zones" required defaultValue={current.timezone}/></span>
        </label>
        <datalist id="zones">{zones.map(zone => <option key={zone}>{zone}</option>)}</datalist>
        {week.map(day => {
          const hours = current.weeklyHours[day]
          return <div className="row day" key={day}>
            <label><input type="checkbox" role="switch" checked={!closed.has(day)}
              onChange={e => {
                const next = new Set(closed)
                if (e.target.checked) next.delete(day)
                else next.add(day)
                setClosed(next)
              }}/>{days[day]}</label>
            {closed.has(day) && <span className="muted">Closed</span>}
            <span className="times" hidden={closed.has(day)}>
              <input aria-label={days[day] + ' opens'} name={day + 'Open'} required disabled={closed.has(day)}
                placeholder="09:00" maxLength={5} defaultValue={hours?.open ?? '09:00'}/>
              to
              <input aria-label={days[day] + ' closes'} name={day + 'Close'} required disabled={closed.has(day)}
                placeholder="18:00" maxLength={5} defaultValue={hours?.close ?? '18:00'}/>
            </span>
          </div>
        })}
        <p className="hint"><Info/>Use 24-hour time. An earlier closing time ends the next day. Use 00:00 to 24:00 for all-day service.</p>
      </section>
    </fieldset>
  </form>
}
