import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Aperture, Camera, ShieldCheck, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, dateLabel, isHR, write } from './api';
import type { Actor, Employee } from './api';
import { Avatar, Dialog, ErrorBox, Field, PhotoPicker, Skeleton, useNotify } from './ui';

interface Candidate {
  employee_id: string; full_name: string; department: string; position: string;
  email: string; avatar_url: string | null; match_percentage: number;
}

function formPhoto(file: File) {
  const body = new FormData();
  body.set('photo', file);
  return body;
}

export function PhotoSearch({ close }: { close: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [threshold, setThreshold] = useState(80);
  const [count, setCount] = useState(5);
  const [pending, setPending] = useState(false);
  const [results, setResults] = useState<Candidate[]>();
  const [error, setError] = useState<unknown>();
  const controller = useRef<AbortController | null>(null);
  const service = useQuery({
    queryKey: ['photo-readiness'],
    queryFn: () => api<{ biometrics_ready: boolean }>('/system/ready'),
    staleTime: 0,
  });
  useEffect(() => () => controller.current?.abort(), []);
  async function search(event: FormEvent) {
    event.preventDefault();
    if (!file || pending) return;
    const request = new AbortController();
    controller.current = request;
    const body = formPhoto(file);
    body.set('threshold', String(threshold / 100));
    body.set('max_results', String(count));
    setResults(undefined);
    setError(null);
    setPending(true);
    try {
      const response = await api<{ results: Candidate[] }>('/employees/search-by-photo', { method: 'POST', body, signal: request.signal });
      setResults(response.results);
    } catch (failure) { if (!request.signal.aborted) setError(failure); }
    finally { if (!request.signal.aborted) setPending(false); }
  }
  return <Dialog title="Поиск по фотографии" close={close}>
    <p className="muted">Загрузите фотографию с одним лицом. Снимок используется только для этого запроса.</p>
    <ErrorBox error={service.error} retry={() => void service.refetch()} />
    {service.data?.biometrics_ready === false && <p className="error" role="status">Сервис обработки фото временно недоступен.</p>}
    <form className="form-stack" onSubmit={search}>
      <PhotoPicker file={file} onChange={next => { if (!pending) { setFile(next); setResults(undefined); } }} />
      <div className="fields">
        <Field label={'Порог сходства: ' + threshold + ' %'}><input type="range" min="0" max="100" value={threshold}
          disabled={pending} onChange={e => setThreshold(Number(e.target.value))} /></Field>
        <Field label="Максимум кандидатов"><input type="number" min="1" max="20" required value={count || ''} disabled={pending}
          onChange={e => setCount(Number(e.target.value))} /></Field>
      </div>
      <ErrorBox error={error} />
      <div className="actions"><button className="button primary" disabled={pending || !file}><Aperture size={18} /> {pending ? 'Обработка…' : 'Найти совпадения'}</button>
        <button className="button" type="button" onClick={close}>{pending ? 'Отменить поиск' : 'Закрыть'}</button></div>
    </form>
    <div aria-live="polite">
      {pending && <p className="muted">Сравниваем признаки лица с доступными шаблонами.</p>}
      {results && <div className="results">
        <h3>{results.length ? 'Кандидаты' : 'Совпадений нет'}</h3>
        <p className="muted">{results.length ? 'Сходство признаков — вспомогательная оценка, не подтверждение личности.' :
          'В доступной базе нет подходящих шаблонов при выбранном пороге.'}</p>
        {results.map(row => <article className="surface result-row" key={row.employee_id}>
          <Link onClick={close} className="identity" to={'/employees/' + row.employee_id}>
            <Avatar name={row.full_name} src={row.avatar_url} />
            <span><strong>{row.full_name}</strong><small>{row.department} · {row.position}</small></span>
          </Link>
          <span className="pill" title="Косинусное сходство">{row.match_percentage.toLocaleString('ru-RU')} %</span>
        </article>)}
      </div>}
    </div>
  </Dialog>;
}

type Scope = 'avatar' | 'face_search';
interface Consent { scope: Scope; status: 'granted' | 'revoked' | 'expired'; expires_at: string }
interface Status { has_template: boolean; face_embedding_created_at: string | null; face_embedding_model_version: string | null; consents: Consent[] }
type PhotoAction = 'grant' | 'revoke' | 'upload' | 'delete';
const consentText: Record<string, string> = { granted: 'Действует', revoked: 'Отозвано', expired: 'Срок истёк' };

export function ProfilePhotos({ actor, employee }: { actor: Actor; employee: Employee }) {
  const [action, setAction] = useState<{ scope: Scope; kind: PhotoAction }>();
  const staff = isHR(actor);
  const self = actor.employee_id === employee.id;
  const path = '/employees/' + employee.id;
  const status = useQuery({ queryKey: ['photo-status', employee.id], queryFn: () => api<Status>(path + '/biometrics/status') });
  const client = useQueryClient();
  const notify = useNotify();
  if (status.isPending) return <Skeleton />;
  if (!status.data) return <ErrorBox error={status.error} retry={() => void status.refetch()} />;
  const state = status.data;
  const scopes: { scope: Scope; label: string; allowed: boolean }[] = [{ scope: 'avatar', label: 'Аватар профиля', allowed: staff }];
  if (self || (staff && actor.biometric_manage)) {
    scopes.push({ scope: 'face_search', label: 'Биометрический шаблон', allowed: staff && actor.biometric_manage });
  }
  return <div className="settings-grid">
    {scopes.map(({ scope, label, allowed }) => {
      const consent = state.consents.find(item => item.scope === scope);
      const exists = scope === 'avatar' ? !!employee.avatar_url : state.has_template;
      return <section className="surface card" key={scope}>
        <h2 className="inline">{scope === 'avatar' ? <Camera size={19} /> : <ShieldCheck size={19} />}{label}</h2>
        <p className="muted">{scope === 'avatar' ? 'Фото доступно только пользователям, которые видят карточку.' :
          'Шаблон хранится отдельно от аватара и используется для поиска по фото.'}</p>
        <div className="spread"><span>Основание обработки</span><strong>{consent ? consentText[consent.status] : 'Отсутствует'}</strong></div>
        {consent?.status === 'granted' && <p className="muted">Действует до {dateLabel(consent.expires_at)}</p>}
        <p>{exists ? 'Загружен' : 'Не загружен'}
          {scope === 'face_search' && exists && state.face_embedding_created_at && ' · ' + dateLabel(state.face_embedding_created_at) + ' · ' + state.face_embedding_model_version}</p>
        <div className="actions">
          {allowed && employee.is_active && consent?.status !== 'granted' && <button className="button" onClick={() => setAction({ scope, kind: 'grant' })}>Зафиксировать основание</button>}
          {(allowed || self) && consent?.status === 'granted' && <button className="button" onClick={() => setAction({ scope, kind: 'revoke' })}>Отозвать</button>}
          {allowed && employee.is_active && consent?.status === 'granted' && <button className="button primary" onClick={() => setAction({ scope, kind: 'upload' })}>
            {scope === 'avatar' ? exists ? 'Заменить аватар' : 'Загрузить аватар' : exists ? 'Обновить шаблон' : 'Создать шаблон'}</button>}
          {allowed && exists && <button className="button ghost" onClick={() => setAction({ scope, kind: 'delete' })}><Trash2 size={17} /> Удалить</button>}
        </div>
      </section>;
    })}
    {action && <PhotoActionDialog action={action} path={path} hasTemplate={state.has_template} close={() => setAction(undefined)}
      success={async () => {
        for (const key of [['photo-status', employee.id], ['employee', employee.id], ['catalog']]) {
          await client.invalidateQueries({ queryKey: key });
        }
        setAction(undefined); notify('Изменения сохранены');
      }} />}
  </div>;
}

function PhotoActionDialog({ action, path, hasTemplate, close, success }: {
  action: { scope: Scope; kind: PhotoAction }; path: string; hasTemplate: boolean;
  close: () => void; success: () => Promise<void>;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  const avatar = action.scope === 'avatar';
  const title = { grant: 'Зафиксировать основание', revoke: 'Отозвать основание?', upload: avatar ? 'Загрузка аватара' : 'Загрузка биометрического шаблона', delete: avatar ? 'Удалить аватар?' : 'Удалить шаблон?' }[action.kind];
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setPending(true);
    setError(null);
    try {
      if (action.kind === 'grant') {
        const expiry = new Date(String(values.get('expires_at')));
        expiry.setHours(23, 59, 59, 999);
        await write(path + '/biometrics/consent', 'POST', {
          scope: action.scope, legal_basis: values.get('legal_basis'), expires_at: expiry.toISOString(),
        });
      } else if (action.kind === 'revoke') {
        await write(path + '/biometrics/revoke-consent', 'POST', { scope: action.scope });
      } else if (action.kind === 'delete') {
        await write(path + (avatar ? '/avatar' : '/biometrics/template'), 'DELETE');
      } else if (file) {
        const suffix = avatar ? '/avatar' : hasTemplate ? '/create-embedding-manual' : '/create-embedding';
        await api(path + suffix, { method: 'POST', body: formPhoto(file) });
      }
      await success();
    } catch (failure) { setError(failure); }
    finally { setPending(false); }
  }
  return <Dialog title={title} close={() => { if (!pending) close(); }}>
    <form className="form-stack" onSubmit={submit}>
      {action.kind === 'grant' && <>
        <p className="muted">Запишите ссылку на оформленное основание для {avatar ? 'хранения аватара' : 'обработки биометрии'}.</p>
        <Field label="Ссылка или номер документа"><input name="legal_basis" required maxLength={500} /></Field>
        <Field label="Действует до"><input name="expires_at" type="date" required /></Field>
      </>}
      {action.kind === 'revoke' && <p>После отзыва {avatar ? 'аватар' : 'шаблон'} будет удалён из рабочего хранилища.</p>}
      {action.kind === 'delete' && <p>Запись об основании сохранится. Для повторной загрузки понадобится действующее основание.</p>}
      {action.kind === 'upload' && <PhotoPicker file={file} onChange={setFile} />}
      <ErrorBox error={error} />
      <div className="actions"><button className={'button ' + (action.kind === 'delete' || action.kind === 'revoke' ? 'danger' : 'primary')}
        disabled={pending || (action.kind === 'upload' && !file)}>{pending ? 'Выполняется…' : 'Подтвердить'}</button>
        <button className="button" type="button" disabled={pending} onClick={close}>Отмена</button></div>
    </form>
  </Dialog>;
}
