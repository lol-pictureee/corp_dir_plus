import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, AudioLines, Clock3, Download, FileAudio, Mic, RotateCw, Search, Trash2, Upload } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, write } from './api';
import { Dialog, ErrorBox, Skeleton, useNotify } from './ui';

export type Status = 'loaded' | 'transcribing' | 'analyzing' | 'completed' | 'error';
interface Meeting {
  id: number; original_name: string; size_bytes: number; status: Status; created_at: string;
}
interface Segment { start_time: number; end_time: number; text: string; speaker?: string }
export interface Protocol {
  summary: string; decisions: string[]; risks: string[]; open_questions: string[];
  tasks: { text: string; assigned_to?: string; due_date?: string }[];
  quotes: { text: string; start_time?: number | null }[];
}
export interface SpeechOverlap { start_time: number; end_time: number }
export interface Detail { meeting: Meeting; segments: Segment[] | null; summary?: Protocol; speech_overlaps?: SpeechOverlap[] }

export const statusLabels: Record<Status, string> = {
  loaded: 'Загружено', transcribing: 'Расшифровка', analyzing: 'Анализ',
  completed: 'Готово', error: 'Ошибка обработки',
};
const busy = (meeting: Meeting) => meeting.status === 'transcribing' || meeting.status === 'analyzing';
const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
const sizeLabel = (bytes: number) => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 }).format(bytes / (bytes >= 1048576 ? 1048576 : 1024)) + (bytes >= 1048576 ? ' МБ' : ' КБ');
export function timestamp(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const parts = [Math.floor(total / 60) % 60, total % 60].map(value => String(value).padStart(2, '0'));
  if (total >= 3600) parts.unshift(String(Math.floor(total / 3600)));
  return parts.join(':');
}

function StatusChip({ meeting }: { meeting: Meeting }) {
  return <span className={'status meeting-status ' + (meeting.status === 'completed' ? 'live' : meeting.status)}>
    {busy(meeting) && <Clock3 size={14} />}{statusLabels[meeting.status] ?? 'Неизвестно'}
  </span>;
}

export function Meetings() {
  const [upload, setUpload] = useState(false);
  const [remove, setRemove] = useState<Meeting>();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Status | ''>('');
  const history = useInfiniteQuery({
    queryKey: ['meetings'],
    initialPageParam: 0,
    queryFn: async ({ signal, pageParam }) => await api<Meeting[] | null>('/meetings?offset=' + pageParam, { signal }) ?? [],
    getNextPageParam: (last, _pages, offset) => last.length === 50 ? offset + last.length : undefined,
    refetchInterval: query => query.state.data?.pages.some(page => page.some(busy)) ? 3000 : false,
    staleTime: 0,
  });
  const rows = [...new Map(history.data?.pages.flat().map(row => [row.id, row])).values()];
  const visible = rows.filter(row => (!filter || row.status === filter) &&
    row.original_name.toLocaleLowerCase('ru').includes(search.trim().toLocaleLowerCase('ru')));
  return <>
    <div className="page-head">
      <div><h1>Встречи</h1><p>{history.data ? `Записей в списке: ${rows.length} · В обработке: ${rows.filter(busy).length}` : 'Записи и протоколы'}</p></div>
      <button className="button primary" onClick={() => setUpload(true)}><Upload size={19} /> Загрузить запись</button>
    </div>
    <section className="glass filters meeting-filters" aria-label="Фильтры встреч">
      <div className="search-field"><Search size={18} />
        <input type="search" aria-label="Поиск встреч" placeholder="Поиск по названию записи" value={search} onChange={e => setSearch(e.target.value)} />
      </div>
      <select aria-label="Статус встречи" value={filter} onChange={e => setFilter(e.target.value as Status | '')}>
        <option value="">Все статусы</option>
        {Object.entries(statusLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </section>
    {history.isPending && <Skeleton />}
    <ErrorBox error={history.error} retry={() => void history.refetch()} />
    {history.data && (visible.length ? <section className="surface meeting-archive" aria-label="Архив встреч">
      {visible.map(row => <article className="meeting-row" key={row.id}>
        <Link className="identity" to={'/meetings/' + row.id}>
          <span className="tile"><FileAudio size={20} /></span>
          <span><strong>{row.original_name}</strong><small>{dateFormat.format(new Date(row.created_at))} · {sizeLabel(row.size_bytes)}</small></span>
        </Link>
        <StatusChip meeting={row} />
        <button className="icon-button" disabled={busy(row)} aria-label={'Удалить запись ' + row.original_name}
          title={busy(row) ? 'Дождитесь окончания обработки' : 'Удалить запись'} onClick={() => setRemove(row)}><Trash2 size={17} /></button>
      </article>)}
    </section> : <div className="surface empty"><span className="tile"><Mic size={24} /></span>
      <h3>{rows.length ? 'Встречи не найдены' : 'В архиве пока нет встреч'}</h3>
      <p>{rows.length ? 'Попробуйте другой запрос или статус.' : 'Загрузите аудио или видео встречи, чтобы получить расшифровку.'}</p>
    </div>)}
    {history.hasNextPage && <div className="meeting-actions">
      <button className="button" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
        {history.isFetchingNextPage ? 'Загружаем…' : 'Показать ещё'}
      </button>
    </div>}
    {upload && <MeetingUpload close={() => setUpload(false)} />}
    {remove && <MeetingRemoval meeting={remove} close={() => setRemove(undefined)} />}
  </>;
}

export function MeetingDetail() {
  const { id } = useParams();
  const [remove, setRemove] = useState(false);
  const query = useQueryClient();
  const navigate = useNavigate();
  const notify = useNotify();
  const detail = useQuery({
    queryKey: ['meeting', id],
    queryFn: ({ signal }) => api<Detail>('/meetings/' + id, { signal }),
    refetchInterval: query => query.state.data && busy(query.state.data.meeting) ? 3000 : false,
    staleTime: 0,
  });
  const retry = useMutation({
    mutationFn: () => write('/meetings/' + id + '/reprocess', 'POST'),
    onSuccess: async () => {
      await Promise.all([query.invalidateQueries({ queryKey: ['meeting', id] }), query.invalidateQueries({ queryKey: ['meetings'] })]);
      notify('Повторная обработка запущена');
    },
  });
  return <>
    <Link to="/meetings/archive" className="back"><ArrowLeft size={18} /> Архив встреч</Link>
    {detail.isPending && <Skeleton />}
    <ErrorBox error={detail.error ?? retry.error} retry={detail.error ? () => void detail.refetch() : undefined} />
    {detail.data && <><section className="surface meeting-hero">
      <span className="tile"><AudioLines size={24} /></span>
      <div className="profile-title"><h1>{detail.data.meeting.original_name}</h1>
        <p>{dateFormat.format(new Date(detail.data.meeting.created_at))} · {sizeLabel(detail.data.meeting.size_bytes)}</p></div>
      <StatusChip meeting={detail.data.meeting} />
    </section>
    <div className="actions meeting-actions">
      {detail.data.summary && <>
        <a className="button" href={'/api/meetings/' + id + '/export?format=markdown'} download><Download size={17} /> Markdown</a>
        <a className="button" href={'/api/meetings/' + id + '/export?format=json'} download><Download size={17} /> JSON</a>
      </>}
      {(detail.data.meeting.status === 'error' || detail.data.meeting.status === 'loaded') &&
        <button className="button" disabled={retry.isPending} onClick={() => retry.mutate()}><RotateCw size={17} /> Повторить обработку</button>}
      <button className="button ghost" disabled={busy(detail.data.meeting)} onClick={() => setRemove(true)}><Trash2 size={17} /> Удалить встречу</button>
    </div>
    <div className="meeting-detail-grid">
      <section className="surface card">
        <h2>Протокол</h2>
        {detail.data.summary ? <ProtocolView protocol={detail.data.summary} /> :
          <p className="muted">{detail.data.meeting.status === 'error' ? 'Обработка прервалась. Можно запустить её повторно.' : 'Протокол появится после анализа записи.'}</p>}
      </section>
      <section className="surface card meeting-transcript">
        <h2>Расшифровка</h2>
        {!!detail.data.segments?.length && !detail.data.segments.some(seg => seg.speaker) &&
          <p className="muted">Говорящие не размечены.</p>}
        {detail.data.segments?.length ? <ol>{detail.data.segments.map((segment, index) => <li key={index}>
          <time>{timestamp(segment.start_time)}</time><p>{segment.speaker && <strong>{segment.speaker}: </strong>}{segment.text}</p>
        </li>)}</ol> : <p className="muted">Текст расшифровки пока недоступен.</p>}
      </section>
    </div>
    {remove && <MeetingRemoval meeting={detail.data.meeting} close={() => setRemove(false)} after={() => void navigate('/meetings/archive', { replace: true })} />}
    </>}
  </>;
}

export function ProtocolView({ protocol }: { protocol: Protocol }) {
  const sections = [['Решения', protocol.decisions], ['Риски', protocol.risks], ['Открытые вопросы', protocol.open_questions]] as const;
  return <div className="meeting-protocol">
    <p>{protocol.summary}</p>
    {sections.map(([label, rows]) => !!rows?.length && <section key={label}><h3>{label}</h3><ul>{rows.map((row, i) => <li key={i}>{row}</li>)}</ul></section>)}
    {!!protocol.tasks?.length && <section><h3>Задачи</h3><ul>{protocol.tasks.map((task, i) => <li key={i}>
      {task.text}{(task.assigned_to || task.due_date) && <small>{[task.assigned_to, task.due_date].filter(Boolean).join(' · ')}</small>}
    </li>)}</ul></section>}
    {!!protocol.quotes?.length && <section><h3>Цитаты</h3>{protocol.quotes.map((quote, i) => <blockquote key={i}>
      {quote.start_time != null && <time>{timestamp(quote.start_time)} </time>}{quote.text}
    </blockquote>)}</section>}
  </div>;
}

function MeetingUpload({ close }: { close: () => void }) {
  const [file, setFile] = useState<File>();
  const [invalid, setInvalid] = useState('');
  const navigate = useNavigate();
  const query = useQueryClient();
  const notify = useNotify();
  const upload = useMutation({
    mutationFn: (recording: File) => {
      const body = new FormData();
      body.set('file', recording);
      return api<{ id: number }>('/meetings/upload', { method: 'POST', body });
    },
    onSuccess: async ({ id }) => {
      await query.invalidateQueries({ queryKey: ['meetings'] });
      close();
      notify('Запись загружена. Расшифровка запущена');
      void navigate('/meetings/' + id);
    },
  });
  function choose(value?: File) {
    setInvalid('');
    setFile(undefined);
    if (!value) return;
    if (!/\.(wav|mp3|m4a|mp4|webm)$/i.test(value.name) || value.size === 0 || value.size > 200 * 1024 * 1024) {
      setInvalid('Выберите непустую запись WAV, MP3, M4A, MP4 или WebM до 200 МБ.');
    } else setFile(value);
  }
  return <Dialog title="Загрузить запись встречи" close={() => { if (!upload.isPending) close(); }}>
    <form className="form-stack" onSubmit={e => { e.preventDefault(); if (file) upload.mutate(file); }}>
      <div className="dropzone" onDragOver={e => e.preventDefault()} onDrop={e => {
        e.preventDefault();
        if (!upload.isPending) choose(e.dataTransfer.files[0]);
      }}>
        <input id="meeting-file" type="file" accept=".wav,.mp3,.m4a,.mp4,.webm" className="sr-only"
          disabled={upload.isPending} onChange={e => choose(e.currentTarget.files?.[0])} />
        <label htmlFor="meeting-file"><FileAudio size={24} /><strong>{file?.name ?? 'Выберите или перетащите запись'}</strong>
          <small>{file ? sizeLabel(file.size) : 'WAV, MP3, M4A, MP4, WebM · до 200 МБ'}</small></label>
      </div>
      {invalid && <p className="error" role="alert">{invalid}</p>}
      <ErrorBox error={upload.error} />
      <div className="actions">
        <button className="button primary" disabled={upload.isPending || !file}>{upload.isPending ? 'Загружаем…' : 'Начать обработку'}</button>
        <button className="button" type="button" disabled={upload.isPending} onClick={close}>Отмена</button>
      </div>
    </form>
  </Dialog>;
}

function MeetingRemoval({ meeting, close, after }: { meeting: Meeting; close: () => void; after?: () => void }) {
  const query = useQueryClient();
  const notify = useNotify();
  const removal = useMutation({
    mutationFn: () => write('/meetings/' + meeting.id, 'DELETE'),
    onSuccess: async () => {
      close();
      after?.();
      await query.invalidateQueries({ queryKey: ['meetings'] });
      query.removeQueries({ queryKey: ['meeting', String(meeting.id)] });
      notify('Встреча удалена из архива');
    },
    onError: () => query.invalidateQueries({ queryKey: ['meetings'] }),
  });
  return <Dialog title="Удалить встречу?" close={() => { if (!removal.isPending) close(); }}>
    <p>Запись «{meeting.original_name}», её расшифровка и протокол будут удалены. Восстановить их через приложение нельзя.</p>
    <ErrorBox error={removal.error} />
    <div className="actions">
      <button className="button danger" disabled={removal.isPending} onClick={() => removal.mutate()}>{removal.isPending ? 'Удаляем…' : 'Удалить встречу'}</button>
      <button className="button" disabled={removal.isPending} onClick={close}>Отмена</button>
    </div>
  </Dialog>;
}
