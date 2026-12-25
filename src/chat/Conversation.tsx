import './chat.css'
import { useStore } from '../lib/store'
import { Composer } from './Composer'
import { Discuss, DuoColumn, MainHead, useDuoOn } from './Duo'
import { QueueStrip } from './QueueStrip'
import { QuestionCard, useOpenQuestions } from './QuestionCard'
import { TodoStrip } from './TodoStrip'
import { Transcript } from './Transcript'
/** Transcript + composer. Used by both spaces; without an open session it is a composer ready for the first message. */
export default function Conversation() {
  const session = useStore(s => s.session), project = useStore(s => s.project?.name), code = useStore(s => s.space === 'code'), duo = useDuoOn(), asks = useOpenQuestions()
  return (
    <div className="ch-conv">
      {session ? (duo ? <div className="ch-duo"><section className="ch-duo-col" aria-label="First AI"><MainHead /><Transcript session={session} /></section><DuoColumn /></div> : <Transcript session={session} />) : <div className="ch-start"><h2>{code ? (project ? `What should change in “${project}”?` : 'Open a folder to start') : 'New chat'}</h2>{code && <p>The AI works in this folder. Choose below what it may do.</p>}</div>}
      <div className="ch-dock">{duo && session && <Discuss />}{session && <TodoStrip key={`t${session.id}`} />}{session && <QueueStrip key={session.id} sid={session.id} />}{asks && <QuestionCard key={asks.id} id={asks.id} list={asks.list} />}<Composer /></div>
    </div>
  )
}
