import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, AudioLines, UsersRound, Video } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, NavLink, useNavigate, useParams } from 'react-router-dom';
import { api, isHR, write } from './api';
import type { Actor } from './api';
import { Dialog, ErrorBox, Skeleton } from './ui';
import { CallRecordings } from './call-recordings';
import './calls.css';

type Call = { id: string; title: string; organizer_id: string; created_at: string; ended_at: string | null; recording_enabled?: boolean };
type CallList = { calls: Call[]; conference_enabled: boolean };
type Admission = { origin: string; room: string; token: string };
type Presence = { user_id: string; email: string; joined_at: string; left_at: string | null };
const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
const displayDate = (value: string) => date.format(new Date(value));

async function admit(path: string, signal?: AbortSignal) {
  const admission = await api<Admission>(path + '/join', { method: 'POST', signal });
  const url = new URL('/' + encodeURIComponent(admission.room), admission.origin);
  url.searchParams.set('jwt', admission.token);
  url.hash = 'config.startWithAudioMuted=true&config.startWithVideoMuted=true';
  return url.href;
}

export function CallWindow() {
  const { id } = useParams();
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    const request = new AbortController();
    void admit('/calls/' + id, request.signal).then(source => {
      if (!request.signal.aborted) window.location.replace(source);
    }).catch(err => { if (!request.signal.aborted) setError(err); });
    return () => request.abort();
  }, [id]);
  return <section className="surface call-notice">
    <h1>Подключение к комнате</h1>
    {error ? <ErrorBox error={error} /> : <p>Получаем доступ к закрытому созвону…</p>}
    <Link to={'/meetings/calls/' + id}>К карточке встречи</Link>
  </section>;
}

export function MeetingNav({ archive }: { archive: boolean }) {
  return <nav className="call-nav" aria-label="Разделы встреч">
    <NavLink className="button" to="/meetings" end><Video size={18} /> Созвоны</NavLink>
    {archive && <NavLink className="button" to="/meetings/archive"><AudioLines size={18} /> Архив</NavLink>}
  </nav>;
}

export function Calls({ actor }: { actor: Actor }) {
  const [creating, setCreating] = useState(false);
  const listing = useQuery({ queryKey: ['calls', actor.id], queryFn: ({ signal }) => api<CallList>('/calls', { signal }) });
  return <>
    <MeetingNav archive={actor.role === 'admin'} />
    <div className="page-head">
      <div><h1>Встречи</h1><p>Закрытые созвоны для сотрудников</p></div>
      {isHR(actor) && listing.data?.conference_enabled && <button className="button primary"
        onClick={() => setCreating(true)}><Video size={18} /> Создать встречу</button>}
    </div>
    {listing.isPending && <Skeleton />}
    <ErrorBox error={listing.error} retry={() => void listing.refetch()} />
    {listing.data && <>
      {!listing.data.conference_enabled && <p className="surface call-notice">Сервис созвонов пока не настроен.</p>}
      {listing.data.calls.length ? <section className="surface meeting-archive" aria-label="Мои созвоны">
        {listing.data.calls.map(call => <article key={call.id} className="call-row">
          <Link className="identity" to={'/meetings/calls/' + call.id}>
            <span className="tile"><Video size={18} /></span>
            <span><strong>{call.title}</strong><small>{displayDate(call.created_at)}
              {' · '}{call.organizer_id === actor.id ? 'Вы организатор' : 'Вы приглашены'}</small></span>
          </Link>
          <span className="muted">{call.ended_at ? 'Завершена' : 'Открыта'}</span>
        </article>)}
      </section> : <section className="surface empty">
        <span className="tile"><Video size={20} /></span>
        <h2>Пока нет созвонов</h2>
        <p>Здесь появятся созданные вами встречи и приглашения.</p>
      </section>}
    </>}
    {creating && <CreateCall close={() => setCreating(false)} />}
  </>;
}

function CreateCall({ close }: { close: () => void }) {
  const [title, setTitle] = useState('');
  const [emails, setEmails] = useState('');
  const query = useQueryClient();
  const navigate = useNavigate();
  const creation = useMutation({
    mutationFn: () => write<Call>('/calls', 'POST', {
      title, invite_emails: emails.split(/[\s,;]+/).filter(Boolean),
    }),
    onSuccess: async call => {
      await query.invalidateQueries({ queryKey: ['calls'] });
      close();
      void navigate('/meetings/calls/' + call.id);
    },
  });
  return <Dialog title="Создать встречу" close={close}>
    <form className="call-form" onSubmit={e => { e.preventDefault(); creation.mutate(); }}>
      <label>Название встречи<input required maxLength={120} value={title} onChange={e => setTitle(e.target.value)} /></label>
      <label>Почта приглашённых<textarea value={emails} maxLength={13000} rows={3}
        onChange={e => setEmails(e.target.value)} aria-describedby="call-invite-help" /></label>
      <p className="muted" id="call-invite-help">До 50 адресов рабочих учётных записей, через запятую или с новой строки.</p>
      <ErrorBox error={creation.error} />
      <div className="call-actions">
        <button className="button primary" disabled={creation.isPending || !title.trim()}>Создать</button>
        <button type="button" className="button" onClick={close}>Отмена</button>
      </div>
    </form>
  </Dialog>;
}

export function CallDetail({ actor }: { actor: Actor }) {
  const { id } = useParams();
  const path = '/calls/' + id;
  const query = useQueryClient();
  const [frame, setFrame] = useState('');
  const [attendance, setAttendance] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const detail = useQuery({
    queryKey: ['call', actor.id, id], queryFn: ({ signal }) => api<Call>(path, { signal }), refetchInterval: 10000,
  });
  const isOrganizer = detail.data?.organizer_id === actor.id;
  const presence = useQuery({
    queryKey: ['call-attendance', actor.id, id], queryFn: ({ signal }) => api<Presence[]>(path + '/attendance', { signal }),
    enabled: attendance && isOrganizer, refetchInterval: attendance ? 5000 : false,
  });
  const join = useMutation({
    mutationFn: () => admit(path),
    onSuccess: source => { setFrame(source); join.reset(); },
  });
  const end = useMutation({
    mutationFn: () => write(path + '/end', 'POST'),
    onSuccess: async () => {
      setConfirmEnd(false);
      setFrame('');
      await Promise.all([query.invalidateQueries({ queryKey: ['calls'] }), detail.refetch()]);
    },
  });
  const open = detail.data && !detail.data.ended_at;
  return <>
    <Link to="/meetings" className="back"><ArrowLeft size={18} /> Созвоны</Link>
    {detail.isPending && <Skeleton />}
    <ErrorBox error={detail.error} retry={() => void detail.refetch()} />
    {detail.data && <>
      <div className="page-head">
        <div><h1>{detail.data.title}</h1><p>{open ? 'Закрытая комната' : 'Встреча завершена'}</p></div>
        <div className="call-actions">
          {open && !frame && <button className="button primary" disabled={join.isPending} onClick={() => join.mutate()}>
            <Video size={18} /> Подключиться
          </button>}
          {open && <Link className="button" to={'/meetings/calls/' + id + '/open'} target="_blank" rel="noopener noreferrer">
            Открыть в отдельной вкладке
          </Link>}
          {frame && <button className="button" onClick={() => setFrame('')}>Закрыть окно созвона</button>}
          {isOrganizer && open && <button className="button" onClick={() => setConfirmEnd(true)}>Закрыть вход</button>}
        </div>
      </div>
      <ErrorBox error={join.error} />
      {detail.data.recording_enabled && open && <p className="muted call-frame-guide">
        Запись выключена по умолчанию. Если организатор запустит её, Jitsi покажет уведомление участникам.
      </p>}
      {frame && open && <>
        <p className="muted call-frame-guide">Чтобы выйти из разговора, нажмите красную кнопку внутри комнаты.</p>
        <iframe className="call-frame" title="Комната встречи" src={frame} allowFullScreen
          allow="camera; microphone; display-capture; fullscreen; autoplay" referrerPolicy="no-referrer" />
      </>}
      {isOrganizer && <section className="surface call-notice">
        <button className="button" aria-expanded={attendance} onClick={() => setAttendance(!attendance)}>
          <UsersRound size={18} /> Посещаемость
        </button>
        {attendance && <>
          <ErrorBox error={presence.error} retry={() => void presence.refetch()} />
          {presence.isPending && <Skeleton />}
          {presence.data && (presence.data.length ? <ul className="presence-list">
            {presence.data.map((entry, index) => <li key={entry.user_id + entry.joined_at + index}>
              <strong>{entry.email}</strong><span>Вход: {displayDate(entry.joined_at)}</span>
              <span>{entry.left_at ? 'Выход: ' + displayDate(entry.left_at) : 'Выход не подтверждён'}</span>
            </li>)}
          </ul> : <p className="muted">Посещение не подтверждено: сервер ещё не зарегистрировал вход.</p>)}
        </>}
      </section>}
      {detail.data.recording_enabled && <CallRecordings path={path} organizer={isOrganizer} />}
    </>}
    {confirmEnd && <Dialog title="Закрыть вход во встречу?" close={() => setConfirmEnd(false)}>
      <p>Новые подключения из справочника станут недоступны. Если нужно завершить текущий разговор для всех, сначала воспользуйтесь командой Jitsi в комнате.</p>
      <ErrorBox error={end.error} />
      <div className="call-actions">
        <button className="button primary" disabled={end.isPending} onClick={() => end.mutate()}>Закрыть вход</button>
        <button className="button" onClick={() => setConfirmEnd(false)}>Отмена</button>
      </div>
    </Dialog>}
  </>;
}
