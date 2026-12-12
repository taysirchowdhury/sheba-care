import { useEffect, useRef, useState, type FormEvent } from 'react';
import { messageFor, request, RequestError } from './client';
import { taka } from './inventory-view';
import { CareIcon } from './CareHome';

interface Exchange {
  requestId: string;
  question: string;
  answer: {
    text: string;
    source: string;
    records: Record<string, string | number>[];
    generated?: boolean;
    followUps?: string[];
    actions?: ('doctors' | 'pharmacies' | 'medicines')[];
  };
  sentAt: string;
}
interface ConversationSummary {
  _id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}
interface Conversation extends ConversationSummary { exchanges: Exchange[] }
interface HistoryPage { conversations: ConversationSummary[]; hasMore: boolean }
const api = '/assistant/conversations';
const suggestions = [
  { icon: 'doctor', question: 'How do I find a doctor?', title: 'Find a doctor', detail: 'Explore approved practices' },
  { icon: 'medicine', question: 'How do I compare medicine prices?', title: 'Compare medicines', detail: 'Understand prices and availability' },
  { icon: 'pharmacy', question: 'How does pharmacy pickup work?', title: 'Explore pharmacies', detail: 'Find and use pharmacy listings' },
];
const formatDate = new Intl.DateTimeFormat('en-BD', { dateStyle: 'medium', timeStyle: 'short' });

function BotIcon() {
  return <span className="assistant-bot-wrap" aria-hidden="true"><span className="assistant-bot" /></span>;
}

function ExpandIcon({ expanded }: { expanded: boolean }) {
  return <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {expanded ? <path d="M9 3v6H3m12-6v6h6M3 15h6v6m12-6h-6v6"/> : <path d="M3 9V3h6m12 6V3h-6M3 15v6h6m12-6v6h-6"/>}
  </svg>;
}

function AnswerRecords({ records }: { records: Exchange['answer']['records'] }) {
  return records.length > 0 && <ul className="assistant-records">
    {records.map((record, index) => (
      <li key={index}>
        {record.kind && <span className="eyebrow">{record.kind === 'medicine' ? 'Medicine offer' : record.kind === 'doctor' ? 'Doctor' : 'Pharmacy'}</span>}
        {typeof record.brand === 'string' ? <>
          <strong>{record.brand} {record.strength}</strong>
          <span>{[record.generic, record.form, record.packageLabel].filter(Boolean).join(' · ')}</span>
          <span>{record.pharmacyName}</span>
          <span>{typeof record.pricePoisha === 'number' ? taka(record.pricePoisha) : ''} per {record.sellingUnit} · {record.available === 0 ? 'Out of stock' : `${record.available} available`}</span>
          {record.lowestComparable === 1 && <span className="assistant-lowest-price">Lowest comparable price among shown offers</span>}
        </> : <>
          <strong>{record.name}</strong>
          {record.organization && <span>{record.organization}</span>}
          {record.location && <span>{record.location}</span>}
        </>}
      </li>
    ))}
  </ul>;
}

export function AssistantWidget() {
  const dialog = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const requestInProgress = useRef(false);
  const retry = useRef<{ conversationId: string; question: string; requestId: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [renameError, setRenameError] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<ConversationSummary[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [active, setActive] = useState<Conversation | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingQuestion, setPendingQuestion] = useState('');
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);

  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);

  useEffect(() => {
    if (!historyOpen && !renaming && scroll.current) scroll.current.scrollTop = active?.exchanges.length || pendingQuestion ? scroll.current.scrollHeight : 0;
  }, [active, pendingQuestion, historyOpen, open, expanded]);

  async function refreshHistory(nextPage = 1) {
    setHistoryBusy(true);
    setHistoryError('');
    try {
      const result = await request<HistoryPage>(`${api}?page=${nextPage}`);
      setHistory(previous => nextPage === 1 ? result.conversations : [
        ...previous, ...result.conversations.filter(item => !previous.some(saved => saved._id === item._id)),
      ]);
      setPage(nextPage);
      setHasMore(result.hasMore);
    } catch (failure) {
      setHistoryError(messageFor(failure));
    } finally {
      setHistoryBusy(false);
    }
  }

  function startNew() {
    if (requestInProgress.current) return;
    retry.current = null;
    setActive(null);
    setDraft('');
    setError('');
    setDeleting(null);
    setRenaming(null);
    setRenameError('');
    setHistoryOpen(false);
  }

  async function openConversation(id: string) {
    if (requestInProgress.current) return;
    requestInProgress.current = true;
    setBusy(true);
    setError('');
    setHistoryError('');
    try {
      const { conversation } = await request<{ conversation: Conversation }>(`${api}/${id}`);
      setActive(conversation);
      retry.current = null;
      setDraft('');
      setDeleting(null);
      setRenaming(null);
      setRenameError('');
      setHistoryOpen(false);
    } catch (failure) {
      setHistoryError(messageFor(failure));
    } finally {
      requestInProgress.current = false;
      setBusy(false);
    }
  }

  function beginRename(item: ConversationSummary) {
    setDeleting(null);
    setRenameError('');
    setRenaming({ id: item._id, title: item.title });
  }

  async function renameConversation(event: FormEvent) {
    event.preventDefault();
    if (!renaming || !renaming.title.trim() || requestInProgress.current) return;
    const { id, title } = renaming;
    requestInProgress.current = true;
    setBusy(true);
    setRenameError('');
    try {
      const { conversation } = await request<{ conversation: ConversationSummary }>(`${api}/${id}`, {
        method: 'PATCH', body: { title: title.trim() },
      });
      setHistory(previous => previous.map(item => item._id === id ? conversation : item));
      setActive(previous => previous?._id === id ? { ...previous, ...conversation } : previous);
      setRenaming(null);
      if (historyOpen) await refreshHistory();
    } catch (failure) {
      setRenameError(messageFor(failure));
    } finally {
      requestInProgress.current = false;
      setBusy(false);
    }
  }

  function renameForm() {
    if (!renaming) return null;
    return <form className="assistant-rename-form" onSubmit={renameConversation}>
      <label>Conversation title<input autoFocus maxLength={80} required value={renaming.title}
        onChange={event => setRenaming(previous => previous && { ...previous, title: event.target.value })} disabled={busy} /></label>
      {renameError && <p className="form-message" role="alert">{renameError}</p>}
      <div><button className="button secondary" type="button" disabled={busy} onClick={() => { setRenaming(null); setRenameError(''); }}>Cancel</button>
      <button className="button" type="submit" disabled={busy || !renaming.title.trim()}>{busy ? 'Saving…' : 'Save title'}</button></div>
    </form>;
  }

  async function deleteConversation(id: string) {
    if (requestInProgress.current) return;
    requestInProgress.current = true;
    setBusy(true);
    setHistoryError('');
    try {
      await request(`${api}/${id}`, { method: 'DELETE' });
      setHistory(previous => previous.filter(item => item._id !== id));
      if (active?._id === id) {
        setActive(null);
        retry.current = null;
        setDraft('');
        setError('');
      }
      setDeleting(null);
      setRenaming(null);
      await refreshHistory();
    } catch (failure) {
      setHistoryError(messageFor(failure));
    } finally {
      requestInProgress.current = false;
      setBusy(false);
    }
  }

  async function send(question: string) {
    const text = question.trim();
    if (!text || text.length > 600 || requestInProgress.current) return;
    requestInProgress.current = true;
    setBusy(true);
    setDraft(text);
    setPendingQuestion(text);
    setError('');
    let conversation = active;
    try {
      if (!conversation) {
        const created = await request<{ conversation: Conversation }>(api, { body: {} });
        conversation = created.conversation;
        setActive(conversation);
      }
      if (retry.current?.conversationId !== conversation._id || retry.current.question !== text) {
        retry.current = { conversationId: conversation._id, question: text, requestId: crypto.randomUUID() };
      }
      const result = await request<{ exchange: Exchange }>(`${api}/${conversation._id}/messages`, {
        body: { message: text, requestId: retry.current.requestId },
      });
      setActive(previous => previous && {
        ...previous,
        exchanges: previous.exchanges.some(item => item.requestId === result.exchange.requestId)
          ? previous.exchanges : [...previous.exchanges, result.exchange],
      });
      retry.current = null;
      setDraft('');
      // Reload the saved title and any concurrently persisted exchanges.
      try {
        const saved = await request<{ conversation: Conversation }>(`${api}/${conversation._id}`);
        setActive(saved.conversation);
      } catch {
        // The exchange returned by the successful save is already displayed.
      }
    } catch (failure) {
      setError(messageFor(failure));
      if (failure instanceof RequestError && failure.status === 409 && conversation) {
        try {
          const saved = await request<{ conversation: Conversation }>(`${api}/${conversation._id}`);
          setActive(saved.conversation);
        } catch {
          // Keep the draft and retry ID so the patient can retry or start a new chat.
        }
      }
    } finally {
      setPendingQuestion('');
      requestInProgress.current = false;
      setBusy(false);
      input.current?.focus();
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void send(draft);
  }

  function showHistory() {
    setRenaming(null);
    setRenameError('');
    setHistoryOpen(true);
    if (!historyBusy) void refreshHistory();
  }

  return <>
    <div className="assistant-dock">
      <button ref={launcher} className="assistant-launcher" type="button" aria-haspopup="dialog"
        aria-controls="sheba-assistant" onClick={() => setOpen(true)}>
        <BotIcon /><span>Ask Sheba</span>
      </button>
    </div>
    <dialog ref={dialog} id="sheba-assistant" className="assistant-dialog" data-expanded={expanded} aria-labelledby="assistant-title"
      onClose={() => { setOpen(false); launcher.current?.focus(); }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) setOpen(false);
      }}>
      <header className="assistant-header">
        <BotIcon />
        <div className="assistant-header-copy"><h2 id="assistant-title">Sheba-Care Assistant</h2><p>AI chat · Sheba-Care data</p></div>
        <button className="assistant-expand" type="button" aria-label={expanded ? 'Restore assistant size' : 'Expand assistant'} aria-pressed={expanded}
          onClick={() => setExpanded(value => !value)}><ExpandIcon expanded={expanded} /></button>
        <button className="assistant-close" type="button" aria-label="Close assistant" onClick={() => setOpen(false)}>×</button>
      </header>
      <div className="assistant-toolbar">
        <button type="button" disabled={busy} onClick={startNew}>＋ New chat</button>
        <button type="button" disabled={busy} aria-pressed={historyOpen} onClick={() => { setRenaming(null); setRenameError(''); if (historyOpen) setHistoryOpen(false); else showHistory(); }}>Conversation history</button>
      </div>
      {historyOpen ? <div className="assistant-thread assistant-history">
        <div className="assistant-history-heading"><p className="eyebrow">Your library</p><h3>Saved conversations</h3><p>Resume, rename or delete your previous chats.</p></div>
        {historyError && <p role="alert" className="form-message">{historyError}</p>}
        {!history.length && !historyBusy && !historyError && <p>Your saved conversations will appear here.</p>}
        {history.map(item => <div className="assistant-history-row" key={item._id}>
          <button className="assistant-history-open" type="button" disabled={busy || historyBusy} onClick={() => void openConversation(item._id)}>
            <strong>{item.title}</strong><small>{formatDate.format(new Date(item.updatedAt))}</small>
          </button>
          {renaming?.id === item._id ? renameForm() : deleting === item._id ? <div className="assistant-delete-confirm">
            <p>Delete this conversation?</p>
            <button className="assistant-delete" type="button" disabled={busy} onClick={() => void deleteConversation(item._id)}>Delete</button>
            <button type="button" disabled={busy} onClick={() => setDeleting(null)}>Cancel</button>
          </div> : <div className="assistant-history-actions">
            <button type="button" className="assistant-rename" disabled={busy || historyBusy} onClick={() => beginRename(item)}>Rename</button>
            <button type="button" className="assistant-delete" disabled={busy || historyBusy} onClick={() => { setRenaming(null); setDeleting(item._id); }}>Delete</button>
          </div>}
        </div>)}
        {historyBusy && <p role="status">Loading conversations…</p>}
        {historyError && !historyBusy && <button type="button" className="text-link" onClick={() => void refreshHistory()}>Try again</button>}
        {hasMore && !historyBusy && <button type="button" className="text-link" disabled={busy} onClick={() => void refreshHistory(page + 1)}>Load more</button>}
      </div> : <>
        <div className="assistant-thread" ref={scroll}>
          {active && <div className="assistant-chat-title">
            <div><span className="eyebrow">Conversation</span><strong>{active.title}</strong></div>
            <button className="assistant-rename" type="button" disabled={busy} onClick={() => beginRename(active)}>Rename</button>
            {renaming?.id === active._id && renameForm()}
          </div>}
          {!active?.exchanges.length && !pendingQuestion && <div className="assistant-welcome">
            <span className="assistant-welcome-mark"><BotIcon /></span>
            <p className="eyebrow">Your care companion</p>
            <h3>How can I help today?</h3>
            <p>Ask a question, explore healthcare listings or compare medicine offers using live Sheba-Care data.</p>
            <div className="assistant-prompts">{suggestions.map(({ icon, question, title, detail }) =>
              <button type="button" key={question} disabled={busy} onClick={() => void send(question)}>
                <span className={`assistant-prompt-icon assistant-prompt-${icon}`}><CareIcon kind={icon as 'doctor' | 'medicine' | 'pharmacy'} /></span>
                <span><strong>{title}</strong><small>{detail}</small></span><span className="care-arrow" aria-hidden="true" />
              </button>
            )}</div>
          </div>}
          <div className="assistant-messages" role="log" aria-label="Conversation">
            {active?.exchanges.map(exchange => <div className="assistant-exchange" key={exchange.requestId}>
              <p className="assistant-message assistant-user">{exchange.question}</p>
              <div className="assistant-message assistant-answer">
                <div className="assistant-answer-label"><BotIcon /><strong>Sheba</strong></div>
                <p className="assistant-answer-text">{exchange.answer.text}</p>
                <AnswerRecords records={exchange.answer.records} />
              </div>
            </div>)}
            {pendingQuestion && <div className="assistant-exchange">
              <p className="assistant-message assistant-user">{pendingQuestion}</p>
              <div className="assistant-message assistant-answer assistant-thinking" role="status"><BotIcon /><span>Checking available information…</span><span className="assistant-typing" aria-hidden="true"><i/><i/><i/></span></div>
            </div>}
          </div>
        </div>
        <div className="assistant-composer">
          {error && <p className="form-message" role="alert">{error}</p>}
          <form onSubmit={submit}>
            <textarea ref={input} rows={2} maxLength={600} required aria-label="Your question" placeholder="Ask Sheba a question"
              disabled={busy} value={draft} onChange={event => setDraft(event.target.value)}
              onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (!busy) void send(draft); } }} />
            <button type="submit" className="button" disabled={busy || !draft.trim()}>{busy ? 'Sending…' : 'Send'}</button>
          </form>
          <div className="assistant-composer-foot"><p>AI can make mistakes. Avoid sharing personal or medical information.</p><span>{draft.length}/600</span></div>
        </div>
      </>}
    </dialog>
  </>;
}
