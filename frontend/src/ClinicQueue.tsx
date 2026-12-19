import { useEffect, useRef, useState, type FormEvent } from 'react';
import { io } from 'socket.io-client';
import { messageFor, request, useResource } from './client';

type QueueState = 'waiting' | 'called' | 'skipped' | 'completed' | 'dismissed';
type Action = 'call' | 'recall' | 'skip' | 'return' | 'complete' | 'dismiss';
interface ClinicSession { id:string; doctorName:string; clinic:string; date:string; state:'open'|'closed'; issued:number; revision:number; openedAt:string; closedAt?:string }
interface StaffToken { id:string; number:number; rank:number; patientName:string; source:'walk-in'|'appointment'; appointmentReference?:string; state:QueueState; revision:number; admittedAt:string; updatedAt:string }
interface QueueEvent { sessionRevision:number; number?:number; action:string; state?:QueueState; at:string; reason?:string }
interface PatientToken { id:string; number:number; state:QueueState; source:'walk-in'|'appointment'; appointmentReference?:string; admittedAt:string; updatedAt:string; ahead:number|null; session:Pick<ClinicSession,'doctorName'|'clinic'|'date'|'state'>|null }
const labels: Record<QueueState,string> = { waiting:'Waiting', called:'Called', skipped:'Skipped', completed:'Completed', dismissed:'Dismissed' };
const actions: Record<Action,string> = { call:'Call next', recall:'Recall', skip:'Skip', return:'Return to queue', complete:'Complete visit', dismiss:'Dismiss' };
const eventLabels: Record<string,string> = { opened:'Session opened', admitted:'Patient checked in', call:'Token called', recall:'Token recalled', skip:'Token skipped', return:'Token returned to end', complete:'Visit completed', dismiss:'Token dismissed', closed:'Session closed' };
const time = (value:string) => new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Dhaka',hour:'numeric',minute:'2-digit',second:'2-digit'}).format(new Date(value));
const tokenLabel = (number:number) => String(number).padStart(3,'0');
const isActive = (state:QueueState) => ['waiting','called','skipped'].includes(state);

function useQueueRefresh(refresh:()=>void) {
  useEffect(()=>{
    const socket=io(); let timer:number|undefined;
    const invalidate=()=>{window.clearTimeout(timer);timer=window.setTimeout(refresh,180);};
    const visible=()=>{if(document.visibilityState==='visible')invalidate();};
    socket.on('connect',invalidate);socket.on('clinic-queue:changed',invalidate);
    const fallback=window.setInterval(visible,15_000);
    window.addEventListener('focus',visible);document.addEventListener('visibilitychange',visible);
    return ()=>{socket.disconnect();window.clearTimeout(timer);window.clearInterval(fallback);window.removeEventListener('focus',visible);document.removeEventListener('visibilitychange',visible);};
  },[refresh]);
}

function StateBadge({state}:{state:QueueState}) {return <span className={'queue-badge queue-'+state}>{labels[state]}</span>;}
function Pagination({page,more,change}:{page:number;more:boolean;change:(page:number)=>void}) {
  return <div className="queue-pagination"><button className="button secondary" onClick={()=>change(page-1)} disabled={page<=1}>Previous</button><span>Page {page}</span><button className="button secondary" onClick={()=>change(page+1)} disabled={!more}>Next</button></div>;
}
// Preserve the same mutation key after a dropped response. A different operation gets a new key.
function useQueueCommand(refresh:()=>void) {
  const pending=useRef<{signature:string;key:string}|null>(null);
  const lock=useRef(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
  async function run(path:string,body:object,success:string) {
    if(lock.current)return false;
    const signature=JSON.stringify([path,body]);
    if(pending.current?.signature!==signature)pending.current={signature,key:crypto.randomUUID()};
    lock.current=true;setBusy(true);setNotice('');setError('');
    try {
      await request(path,{body:{...body,requestKey:pending.current.key}});
      pending.current=null;setNotice(success);refresh();return true;
    } catch(err) {setError(messageFor(err));refresh();return false;}
    finally {lock.current=false;setBusy(false);}
  }
  return {run,busy,notice,error};
}

export function DoctorQueue() {
  const [page,setPage]=useState(1),[selected,setSelected]=useState('');
  const {data,error,loading,refresh}=useResource<{active:ClinicSession|null;history:ClinicSession[];hasMore:boolean;today:string}>('/clinic-sessions?page='+page);
  useQueueRefresh(refresh);
  const command=useQueueCommand(refresh);
  const sessionId=selected||data?.active?.id;
  return <main id="main-content" className="inventory-main queue-workspace">
    <div className="queue-heading"><div><h1>Clinic queue</h1><p>Admit patients, manage consultation calls and review session history.</p></div><button className="button secondary" onClick={refresh}>Refresh</button></div>
    {error?<section className="queue-panel" role="alert">{error} <button className="button secondary" onClick={refresh}>Try again</button></section>:!data?<p role="status">Loading clinic sessions…</p>:<>
      <section className="queue-panel queue-session-bar"><div><h2>{data.active?'Open consultation session':'No open consultation session'}</h2><p>{data.active?data.active.clinic+' · '+data.active.date+' (Dhaka)':'Open a session when the clinic is ready to admit patients.'}</p></div>
        {data.active?<button className="button" onClick={()=>setSelected('')}>View active queue</button>:<button className="button" disabled={command.busy||loading} onClick={async()=>{if(await command.run('/clinic-sessions',{},'Clinic session opened.'))setSelected('');}}>Open session</button>}
      </section>
      {command.notice&&<p className="queue-feedback" role="status">{command.notice}</p>}{command.error&&<p className="form-message" role="alert">{command.error}</p>}
      {sessionId&&<SessionDetail key={sessionId} id={sessionId} refreshSessions={refresh}/>}
      <section className="queue-panel"><h2>Session history</h2>{data.history.length?<div className="queue-history-list">{data.history.map(row=><div key={row.id}><div><strong>{row.date} · {row.clinic}</strong><small>{row.issued} token(s) issued · Closed {row.closedAt?time(row.closedAt):''}</small></div><button className="button secondary" onClick={()=>setSelected(row.id)} aria-pressed={selected===row.id}>View session</button></div>)}</div>:<p>No closed sessions yet.</p>}
        {(page>1||data.hasMore)&&<Pagination page={page} more={data.hasMore} change={setPage}/>}
      </section>
    </>}
  </main>;
}
function SessionDetail({id,refreshSessions}:{id:string;refreshSessions:()=>void}) {
  const endpoint='/clinic-sessions/'+id;
  const {data,error,loading,refresh}=useResource<{session:ClinicSession;tokens:StaffToken[];today:string}>(endpoint);
  useQueueRefresh(refresh);
  const [source,setSource]=useState<'walk-in'|'appointment'>(()=>new URLSearchParams(window.location.search).has('appointment')?'appointment':'walk-in');
  const [code,setCode]=useState(''),[reference,setReference]=useState(()=>new URLSearchParams(window.location.search).get('appointment')??'');
  const [confirmClose,setConfirmClose]=useState(false),[dismiss,setDismiss]=useState<{id:string;revision:number;number:number}|null>(null),[reason,setReason]=useState('');
  const [showHistory,setShowHistory]=useState(false);
  const command=useQueueCommand(()=>{refresh();refreshSessions();});
  const canAdmit=data?.session.state==='open'&&data.session.date===data.today;
  const active=data?.tokens.filter(t=>isActive(t.state))??[];
  const waiting=active.filter(t=>t.state==='waiting').sort((a,b)=>a.rank-b.rank);
  const called=active.find(t=>t.state==='called'),skipped=active.filter(t=>t.state==='skipped');
  const finished=data?.tokens.filter(t=>!isActive(t.state))??[];
  async function admit(event:FormEvent) {
    event.preventDefault();
    const body=source==='walk-in'?{source,code:code.trim()}:{source,reference:reference.trim().toUpperCase()};
    if(await command.run(endpoint+'/tokens',body,'Patient checked in. Token issued.')){setCode('');setReference('');}
  }
  const act=(token:StaffToken,action:Action)=>command.run(endpoint+'/tokens/'+token.id,{action,expectedRevision:token.revision},actions[action]+' saved.');
  function tokenCard(token:StaffToken) {
    const buttons: Action[]=token.state==='called'?['recall','skip','complete']:token.state==='waiting'?(waiting[0]?.id===token.id&&!called?['call','dismiss']:['dismiss']):token.state==='skipped'?['return','dismiss']:[];
    return <article className="queue-token" key={token.id}>
      <div className="queue-token-number" aria-label={'Token '+token.number}>{tokenLabel(token.number)}</div>
      <div className="queue-token-person"><strong>{token.patientName}</strong><small>{token.source==='appointment'?'Appointment':'Walk-in'} · {time(token.admittedAt)}</small>{token.appointmentReference&&<small>{token.appointmentReference}</small>}</div>
      <StateBadge state={token.state}/>
      {data?.session.state==='open'&&buttons.length>0&&<div className="queue-token-actions">{buttons.map(action=><button key={action} className={'button '+(action==='call'||action==='complete'?'':'secondary')} disabled={command.busy||Boolean(dismiss)||confirmClose} onClick={()=>{if(action==='dismiss'){setDismiss({id:token.id,revision:token.revision,number:token.number});setReason('');}else void act(token,action);}}>{actions[action]}</button>)}</div>}
    </article>;
  }
  if(error)return <section className="queue-panel" role="alert">{error} <button className="button secondary" onClick={refresh}>Try again</button></section>;
  if(!data)return <section className="queue-panel" role="status">Loading session…</section>;
  return <>
    <section className="queue-panel"><div className="queue-heading"><div><h2>{data.session.clinic} · {data.session.date}</h2><p>{data.session.state==='open'?'Session open':'Session closed'} · {loading?'Checking updates…':'Current session'}</p></div>{data.session.state==='open'&&<button className="button secondary" disabled={command.busy||Boolean(dismiss)} onClick={()=>setConfirmClose(!confirmClose)}>Close session</button>}</div>
      {confirmClose&&<div className="queue-inline-form"><p>{active.length?'Resolve all waiting, called and skipped tokens before closing.':'Close this session? The history will remain available.'}</p><button className="button" disabled={command.busy||active.length>0} onClick={async()=>{if(await command.run(endpoint+'/close',{expectedRevision:data.session.revision},'Session closed.'))setConfirmClose(false);}}>Confirm close</button><button className="button secondary" onClick={()=>setConfirmClose(false)}>Keep open</button></div>}
      <div className="queue-metrics">{[['Issued',data.session.issued],['Waiting',waiting.length],['In consultation',called?1:0],['Skipped',skipped.length],['Completed',finished.filter(t=>t.state==='completed').length]].map(([label,n])=><div key={label}><small>{label}</small><strong>{n}</strong></div>)}</div>
    </section>
    {data.session.state==='open'&&<section className="queue-panel"><h2>Check in patient</h2>{!canAdmit?<p className="queue-warning">This session is from a previous day. Resolve its tokens and close it before admitting new patients.</p>:<form className="queue-admit" onSubmit={admit}>
      <label>Check-in type<select value={source} onChange={e=>setSource(e.target.value as typeof source)}><option value="walk-in">Registered walk-in</option><option value="appointment">Existing appointment</option></select></label>
      {source==='walk-in'?<label>Patient check-in code<input value={code} onChange={e=>setCode(e.target.value)} required maxLength={40} autoComplete="off" placeholder="Code from the patient’s account"/></label>:<label>Appointment reference<input value={reference} onChange={e=>setReference(e.target.value)} required maxLength={21} placeholder="SC-A-…" autoComplete="off"/></label>}
      <button className="button" disabled={command.busy||confirmClose||Boolean(dismiss)}>{command.busy?'Saving…':'Issue token'}</button>
      <p className="queue-admit-note">{source==='walk-in'?'Ask the signed-in patient to generate a one-time code in My account → Clinic queue.':'Use an unchecked confirmed booking for today. '} {source==='appointment'&&<a className="text-link" href="/home/doctor/appointments">View appointments</a>}</p>
    </form>}</section>}
    {command.notice&&<p className="queue-feedback" role="status">{command.notice}</p>}{command.error&&<p className="form-message" role="alert">{command.error}</p>}
    {dismiss&&<form className="queue-panel queue-inline-form" onSubmit={async e=>{e.preventDefault();if(await command.run(endpoint+'/tokens/'+dismiss.id,{action:'dismiss',expectedRevision:dismiss.revision,reason:reason.trim()},'Token dismissed.'))setDismiss(null);}}>
      <label>Dismiss token {tokenLabel(dismiss.number)} — reason<input required minLength={3} maxLength={200} value={reason} onChange={e=>setReason(e.target.value)} /></label><button className="button" disabled={command.busy}>Confirm dismissal</button><button type="button" className="button secondary" onClick={()=>setDismiss(null)}>Cancel</button>
    </form>}
    <div className="queue-columns">
      <section className="queue-panel"><h2>Current call</h2>{called?tokenCard(called):<p>No patient has been called.</p>}<h2 className="queue-subheading">Waiting list ({waiting.length})</h2>{waiting.length?waiting.map(tokenCard):<p>No patients waiting.</p>}</section>
      <section className="queue-panel"><h2>Skipped ({skipped.length})</h2><p>Returned tokens join the end of the waiting list.</p>{skipped.length?skipped.map(tokenCard):<p>No skipped tokens.</p>}<h2 className="queue-subheading">Finished ({finished.length})</h2>{finished.length?finished.slice().reverse().map(tokenCard):<p>No finished visits.</p>}</section>
    </div>
    <section className="queue-panel"><div className="queue-heading"><h2>Session activity</h2><button className="button secondary" onClick={()=>setShowHistory(!showHistory)} aria-expanded={showHistory}>{showHistory?'Hide activity':'Show activity'}</button></div>{showHistory&&<SessionEvents key={id} id={id}/>}</section>
  </>;
}
function SessionEvents({id}:{id:string}) {
  const [page,setPage]=useState(1);
  const {data,error,loading,refresh}=useResource<{events:QueueEvent[];hasMore:boolean}>('/clinic-sessions/'+id+'/events?page='+page);
  useQueueRefresh(refresh);
  return <>{error?<p role="alert">{error}</p>:!data?<p role="status">Loading activity…</p>:<div className="queue-history-list" aria-busy={loading}>{data.events.map(event=><div key={event.sessionRevision}><div><strong>{event.number?'Token '+tokenLabel(event.number)+' · ':''}{eventLabels[event.action]??event.action}</strong>{event.reason&&<small>{event.reason}</small>}</div><small>{time(event.at)} (Dhaka)</small></div>)}</div>}{(page>1||data?.hasMore)&&<Pagination page={page} more={Boolean(data?.hasMore)} change={setPage}/>}</>;
}

export function PatientQueue() {
  const [page,setPage]=useState(1),[pass,setPass]=useState<{code:string;expiresAt:string}|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[copied,setCopied]=useState(false);
  const {data,error:loadError,loading,refresh}=useResource<{active:PatientToken[];history:PatientToken[];hasMore:boolean}>('/clinic-queue?page='+page);
  useQueueRefresh(refresh);
  // Expire the displayed credential; the server independently enforces expiry at redemption.
  useEffect(()=>{if(!pass)return;const timer=window.setTimeout(()=>setPass(null),Math.max(0,new Date(pass.expiresAt).getTime()-Date.now()));return()=>window.clearTimeout(timer);},[pass]);
  async function generate() {
    setBusy(true);setError('');setCopied(false);
    try{setPass(await request('/clinic-queue/pass',{body:{}}));}catch(err){setError(messageFor(err));}finally{setBusy(false);}
  }
  function card(token:PatientToken) {
    return <article className="queue-panel patient-token" key={token.id}>
      <div className="queue-heading"><div><p className="queue-kicker">Queue token</p><strong className="patient-token-number">{tokenLabel(token.number)}</strong></div><StateBadge state={token.state}/></div>
      {token.session&&<><h2>{token.session.doctorName}</h2><p>{token.session.clinic} · {token.session.date}</p></>}
      <p>{token.source==='appointment'?'Appointment check-in':'Walk-in check-in'}{token.appointmentReference&&' · '+token.appointmentReference}</p>
      {token.state==='waiting'&&<div className="queue-position"><strong>{token.ahead??'—'} ahead of you</strong><span>Approximate position; not a guaranteed waiting time.</span></div>}
      {token.state==='called'&&<div className="queue-position queue-call" role="status"><strong>It is your turn</strong><span>Please proceed as directed by your clinic.</span></div>}
      {token.state==='skipped'&&<div className="queue-position"><strong>Your token is skipped</strong><span>Speak with the clinic to return to the waiting list.</span></div>}
      {token.state==='dismissed'&&<p>Contact the clinic if you still need a consultation.</p>}
      <small>Last token update {time(token.updatedAt)} (Dhaka)</small>
    </article>;
  }
  return <main id="main-content" className="comparison-page patient-queue"><a className="text-link" href="/account">← My account</a>
    <div className="queue-heading queue-patient-heading"><div><h1>My clinic queue</h1><p>Check in at the clinic and follow your own token.</p></div><button className="button secondary" onClick={refresh}>Refresh status</button></div>
    <div className="queue-columns patient-queue-columns"><section>
      <h2>Active tokens</h2>{loadError?<div className="queue-panel" role="alert">{loadError} <button className="button secondary" onClick={refresh}>Try again</button></div>:!data?<p role="status">Loading your queue…</p>:data.active.length?<div aria-busy={loading}>{data.active.map(card)}</div>:<section className="queue-panel"><h3>No active check-in</h3><p>For a walk-in, share a check-in code with the clinic. For a booked visit, bring your appointment reference.</p></section>}
    </section><section className="queue-panel queue-pass"><h2>Walk-in check-in</h2><p>Generate a private one-time code and show it only to your doctor or clinic at your visit. A new code replaces the previous one; it expires after 15 minutes.</p>
      <button className="button" onClick={generate} disabled={busy}>{busy?'Generating…':pass?'Generate new code':'Generate check-in code'}</button>{error&&<p role="alert" className="form-message">{error}</p>}
      {pass&&<div className="queue-code" aria-live="polite"><code>{pass.code.match(/.{1,4}/g)?.join(' ')}</code><small>Valid until {time(pass.expiresAt)} (Dhaka), unless already used.</small><button className="button secondary" onClick={async()=>{try{await navigator.clipboard.writeText(pass.code);setCopied(true);}catch{setError('Copy unavailable. Show or type the code instead.');}}}>{copied?'Copied':'Copy code'}</button></div>}
      <a className="text-link" href="/appointments">My appointments</a>
    </section></div>
    <h2>Previous visits</h2>{loadError?null:!data?<p role="status">Loading…</p>:data.history.length?<div className="queue-history-cards">{data.history.map(card)}</div>:<section className="queue-panel">No previous queue tokens.</section>}
    {(page>1||data?.hasMore)&&<Pagination page={page} more={Boolean(data?.hasMore)} change={setPage}/>}
  </main>;
}
