import { createRoot } from 'react-dom/client'
import { useMemo, useState } from 'react'
import { ChefHat, ChevronDown, ReceiptText, SlidersHorizontal, Sparkles, Store } from 'lucide-react'
import '@fontsource-variable/inter'
import './style.css'
import { Session } from './api'
import SettingsView from './Settings'
import Orders from './Orders'
import Assistant from './Assistant'

const views = [
  ['Settings', SlidersHorizontal], ['Orders', ReceiptText], ['AI Assistant', Sparkles],
] as const
type View = typeof views[number][0]

function App() {
  const [view, setView] = useState<View>('Settings')
  const [token, setToken] = useState('demo-olive')
  const options = useMemo(() => ({ headers: { Authorization: 'Bearer ' + token } }), [token])
  return <>
    <header><div className="bar">
      <div className="brand"><span><ChefHat size={24}/></span>Odyssey</div>
      <nav>{views.map(([label, Icon]) =>
        <button key={label} aria-current={view === label ? 'page' : undefined}
          onClick={() => setView(label)}><Icon/>{label}</button>)}</nav>
      <label className="picker"><Store/><select aria-label="Restaurant" value={token}
        onChange={e => setToken(e.target.value)}>
        <option value="demo-olive">Olive Kitchen</option>
        <option value="demo-luna">Luna Night Café</option>
      </select><ChevronDown/></label>
    </div></header>
    <Session.Provider key={token} value={options}>
      <Workspace view={view}/>
    </Session.Provider>
  </>
}

function Workspace({ view }: { view: View }) {
  const [revision, setRevision] = useState({ settings: 0, orders: 0 })
  return <main>
    {view === 'Settings' && <SettingsView key={revision.settings}/>}
    {view === 'Orders' && <Orders key={revision.orders}/>}
    <div hidden={view !== 'AI Assistant'}>
      <Assistant refresh={target => setRevision(prev => ({ ...prev, [target]: prev[target] + 1 }))}/>
    </div>
  </main>
}

createRoot(document.getElementById('root')!).render(<App/>)
