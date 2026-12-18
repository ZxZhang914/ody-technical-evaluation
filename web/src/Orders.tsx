import { useCallback, useContext, useState } from 'react'
import { Copy, History, ReceiptText, RefreshCw } from 'lucide-react'
import { applyOrderAction, listOrders, getOrder, type Order, type OrderDetail } from './generated/ordering'
import { dateTime, explain, money, read, Session, useResource } from './api'

const fetchOrders = (options: RequestInit) => read<Order[]>(listOrders(undefined, options))
const shortId = (id: string) => '#' + id.slice(-6)

export default function Orders() {
  const { data, error, refresh } = useResource(fetchOrders)
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const id = selected || data?.[0]?.id
  return <>
    <div className="heading">
      <div><h1>Orders</h1><p>Review order details and update their status.</p></div>
      <button disabled={busy || (!data && !error)} onClick={refresh}><RefreshCw/>Refresh</button>
    </div>
    {error ? <p role="alert">{error}</p> : !data ? <p>Loading orders…</p> : !id ? <p>No orders yet.</p> :
      <div className="grid orders">
        <section className="list">
          <h2><ReceiptText/>All orders <small>{data.length}</small></h2>
          {data.map(order => <button disabled={busy} key={order.id} aria-pressed={id === order.id}
            onClick={() => setSelected(order.id)}>
            <span>{shortId(order.id)}<small>{dateTime(order.createdAt)}</small></span>
            <span><span className={'badge ' + order.status}>{order.status}</span><small>{money(order.totalCents)}</small></span>
          </button>)}
        </section>
        <Detail key={id} id={id} refresh={refresh} busy={busy} setBusy={setBusy}/>
      </div>}
  </>
}

function Detail({ id, refresh, busy, setBusy }: {
  id: string; refresh: () => void; busy: boolean; setBusy: (value: boolean) => void
}) {
  const options = useContext(Session)
  const load = useCallback((opts: RequestInit) => read<OrderDetail>(getOrder(id, opts)), [id])
  const { data: order, error } = useResource(load)
  const [failure, setFailure] = useState('')
  const [copy, setCopy] = useState('Copy ID')
  if (!order) return error ? <p role="alert">{error}</p> : <p>Loading order…</p>

  async function act(action: Order['allowedActions'][number]) {
    if (!order || busy) return
    setBusy(true)
    try {
      await read<Order>(applyOrderAction(id, { action, expectedVersion: order.version }, options))
      refresh()
    } catch (err) {
      setFailure(explain(err))
    } finally {
      setBusy(false)
    }
  }

  return <div className="stack">
    <section>
      <div className="between">
        <h2>Order {shortId(id)} <span className={'badge ' + order.status}>{order.status}</span></h2>
        <button onClick={async () => {
          try { await navigator.clipboard.writeText(id); setCopy('Copied') }
          catch { setCopy('Select ID below') }
        }}><Copy/>{copy}</button>
      </div>
      <code>{id}</code>
      <p className="method">{order.method} · Due {dateTime(order.fulfillmentAt)}</p>
      {order.note && <p>Note — {order.note}</p>}
      {order.items.map(item => <div className="row" key={item.menuItemId}>
        <span>{item.name}<small>{item.quantity} × {money(item.unitPriceCents)}</small></span>
        {money(item.lineTotalCents)}
      </div>)}
      <div className="row muted">Subtotal<span>{money(order.subtotalCents)}</span></div>
      <div className="row muted">Delivery fee<span>{money(order.feeCents)}</span></div>
      <div className="row"><strong>Total</strong><strong>{money(order.totalCents)}</strong></div>
      {failure && <p role="alert">{failure}</p>}
      {!!order.allowedActions.length && <div className="actions">
        {order.allowedActions.map(action => <button key={action} disabled={busy || !!failure}
          className={action === 'accept' || action === 'complete' ? 'primary' : ''}
          onClick={() => act(action)}>{action[0]!.toUpperCase() + action.slice(1)} order</button>)}
      </div>}
    </section>
    <section><h2><History/>Order history</h2>
      {order.history.map(event => <div className="row" key={event.version}>
        <span className="method">{event.action} → {event.toStatus}<small>{event.source} · {event.operatorId}</small></span>
        <small>{dateTime(event.createdAt)}</small>
      </div>)}
    </section>
  </div>
}
