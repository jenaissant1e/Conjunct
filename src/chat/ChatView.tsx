import './chat.css'
import { useStore } from '../lib/store'
import { Composer } from './Composer'
import Conversation from './Conversation'
import { GetStarted } from './GetStarted'
import { AppIcon } from '../ui/Mark'

const greeting = (h: number) => (h < 5 ? 'Still up' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening')
function Home() {
  const name = useStore(s => s.settings?.profile.name.trim().split(/\s+/)[0])
  return (
    <div className="ch-home"><div className="ch-home-in">
      <h1><AppIcon size={46} className="ch-mark" />{greeting(new Date().getHours())}{name && name !== 'You' ? `, ${name}` : ''}</h1>
      <Composer home placeholder="Ask a question or describe a task" />
      <GetStarted />
    </div></div>
  )
}

/** The artifact panel beside the session is placed by the app frame, for both spaces. */
export default function ChatView() {
  const open = useStore(s => s.space === 'chat' && !!s.session)
  return open ? <Conversation /> : <Home />
}
