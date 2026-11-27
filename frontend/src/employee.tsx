import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, BriefcaseBusiness, Heart, Mail, Pencil, Phone, Trash2, UserRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Link, useBlocker, useNavigate, useParams } from 'react-router-dom';
import { api, dateLabel, isHR, write } from './api';
import type { Actor, Department, Employee, Position } from './api';
import { ProfilePhotos } from './photos';
import { Avatar, Dialog, ErrorBox, Field, Skeleton, useNotify } from './ui';

export function EmployeeForm({ editing = false }: { editing?: boolean }) {
  const { id } = useParams();
  const client = useQueryClient();
  const navigate = useNavigate();
  const notify = useNotify();
  const dirty = useRef(false);
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    dirty.current && currentLocation.pathname !== nextLocation.pathname);
  const existing = useQuery({
    queryKey: ['employee', id], queryFn: () => api<Employee>('/employees/' + id), enabled: editing,
  });
  const departments = useQuery({ queryKey: ['departments'], queryFn: () => api<Department[]>('/departments') });
  const positions = useQuery({ queryKey: ['positions'], queryFn: () => api<Position[]>('/positions') });
  const back = editing ? '/employees/' + id : '/employees';
  const mutation = useMutation({
    mutationFn: (body: Record<string, unknown>) => write<{ id: string }>(editing ? '/employees/' + id : '/employees', editing ? 'PATCH' : 'POST', body),
    onSuccess: async (saved) => {
      dirty.current = false;
      await Promise.all([client.invalidateQueries({ queryKey: ['catalog'] }), client.invalidateQueries({ queryKey: ['departments'] }),
        client.invalidateQueries({ queryKey: ['employee', saved.id] })]);
      notify(editing ? 'Изменения сохранены' : 'Сотрудник добавлен');
      void navigate('/employees/' + saved.id);
    },
  });
  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => {
      if (dirty.current) event.preventDefault();
    };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, []);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const body: Record<string, unknown> = {};
    for (const [key, raw] of fields) {
      const text = String(raw).trim();
      body[key] = key === 'skills' ? text.split(',').map(value => value.trim()).filter(Boolean) : text || null;
    }
    body.is_verified = fields.get('is_verified') === 'on';
    mutation.mutate(body);
  }
  if (existing.isLoading || departments.isPending || positions.isPending) return <Skeleton />;
  if (existing.error || departments.error || positions.error) return <ErrorBox error={existing.error || departments.error || positions.error} />;
  const row = existing.data;
  const input = (label: string, name: keyof Employee, options: { required?: boolean; type?: string; maxLength?: number } = {}) =>
    <Field label={label}><input name={name} defaultValue={String(row?.[name] ?? '')} maxLength={255} {...options} /></Field>;
  const cancel = () => void navigate(back);
  const missing = !departments.data?.length || !positions.data?.length;
  return <>
    <button className="back" onClick={cancel}><ArrowLeft size={18} /> {editing ? 'Профиль сотрудника' : 'Сотрудники'}</button>
    <div className="page-head"><div><h1>{editing ? 'Редактирование профиля' : 'Новый сотрудник'}</h1>
      <p>{editing ? row?.full_name : 'Создайте карточку для корпоративного справочника.'}</p></div></div>
    {missing && <div className="surface card">Перед созданием сотрудника добавьте <Link to="/departments">подразделение</Link> и <Link to="/positions">должность</Link>.</div>}
    <form className="employee-form form-stack" onSubmit={submit} onChange={() => { dirty.current = true; }}>
      <section className="surface card"><h2>Личная информация</h2><div className="fields">
        {input('Фамилия', 'last_name', { required: true, maxLength: 100 })}
        {input('Имя', 'first_name', { required: true, maxLength: 100 })}
        {input('Отчество', 'middle_name', { maxLength: 100 })}
        {input('Дата рождения', 'birth_date', { type: 'date' })}
        {input('Адрес', 'address')}
        {input('Экстренный контакт', 'emergency_contact')}
      </div></section>
      <section className="surface card"><h2>Рабочие данные</h2><div className="fields">
        {input('Служебная почта', 'email', { required: true, type: 'email' })}
        {input('Служебный телефон', 'phone', { type: 'tel', maxLength: 20 })}
        {input('Внутренний номер', 'internal_number', { required: true, maxLength: 20 })}
        {input('Дата найма', 'hire_date', { required: true, type: 'date' })}
        <Field label="Подразделение"><select name="department_id" required defaultValue={row?.department_id ?? ''}>
          <option value="">Выберите отдел</option>{departments.data?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
        <Field label="Должность"><select name="position_id" required defaultValue={row?.position_id ?? ''}>
          <option value="">Выберите должность</option>{positions.data?.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></Field>
        <label className="check"><input type="checkbox" name="is_verified" defaultChecked={row?.is_verified} /> Данные проверены</label>
      </div></section>
      <section className="surface card"><h2>Дополнительные сведения</h2><div className="fields">
        {input('Образование', 'education')}
        {input('Telegram', 'telegram_username', { maxLength: 100 })}
        <Field label="Навыки через запятую"><input name="skills" defaultValue={row?.skills?.join(', ')} maxLength={2000} /></Field>
        <Field label="Кадровые заметки"><textarea name="notes" defaultValue={row?.notes ?? ''} rows={3} maxLength={4000} /></Field>
      </div></section>
      <ErrorBox error={mutation.error} />
      <div className="actions"><button className="button primary" disabled={mutation.isPending || missing}>{mutation.isPending ? 'Сохранение…' : 'Сохранить'}</button>
        <button type="button" className="button" onClick={cancel}>Отмена</button></div>
    </form>
    {blocker.state === 'blocked' && <Dialog title="Выйти без сохранения?" close={blocker.reset}>
      <p>Изменённые поля будут потеряны.</p><div className="actions">
        <button className="button danger" onClick={() => { dirty.current = false; blocker.proceed(); }}>Выйти</button>
        <button className="button" onClick={blocker.reset}>Продолжить редактирование</button>
      </div>
    </Dialog>}
  </>;
}

const tabs = ['Общее', 'Работа', 'Дополнительно', 'Биометрия', 'Журнал'];

export function Profile({ actor }: { actor: Actor }) {
  const id = useParams().id!;
  const profile = useQuery({ queryKey: ['employee', id], queryFn: () => api<Employee>('/employees/' + id) });
  const [tab, setTab] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const query = useQueryClient();
  const navigate = useNavigate();
  const notify = useNotify();
  const deactivate = useMutation({
    mutationFn: () => write('/employees/' + id, 'DELETE'),
    onSuccess: async () => {
      await query.invalidateQueries({ queryKey: ['catalog'] });
      await query.invalidateQueries({ queryKey: ['departments'] });
      notify('Сотрудник деактивирован');
      void navigate('/employees');
    },
  });
  const favorite = useMutation({
    mutationFn: (wasFavorite: boolean) => write('/me/favorites/' + id, wasFavorite ? 'DELETE' : 'POST'),
    onSuccess: async () => {
      await query.invalidateQueries({ queryKey: ['employee', id] });
      await query.invalidateQueries({ queryKey: ['catalog'] });
      notify('Избранное обновлено');
    },
  });
  if (profile.isPending) return <Skeleton />;
  if (!profile.data) return <ErrorBox error={profile.error} retry={() => void profile.refetch()} />;
  const row = profile.data;
  const showPrivate = isHR(actor) || actor.employee_id === id;
  const count = isHR(actor) ? tabs.length : showPrivate ? 4 : 2;
  return <>
    <Link className="back" to="/employees"><ArrowLeft size={18} /> Сотрудники</Link>
    <section className="surface profile-hero"><Avatar name={row.full_name} src={row.avatar_url} size="large" />
      <div className="profile-title"><h1>{row.full_name}</h1><p>{row.position} · {row.department}</p>
        <span className={'status ' + (row.is_active ? 'live' : '')}>{row.is_active ? 'Активный профиль' : 'Деактивирован'}</span></div>
      <div className="actions">
        {row.is_active && <button className={'button heart ' + (row.favorite ? 'selected' : '')} aria-pressed={row.favorite}
          disabled={favorite.isPending} onClick={() => favorite.mutate(row.favorite)}><Heart size={18} /> {row.favorite ? 'В избранном' : 'В избранное'}</button>}
        {isHR(actor) && <Link className="button primary" to={'/employees/' + id + '/edit'}><Pencil size={17} /> Редактировать</Link>}
      </div>
    </section>
    <ErrorBox error={favorite.error} />
    <div className="glass tabs" role="tablist" aria-label="Разделы профиля">
      <span className="tab-indicator" aria-hidden="true" style={{ width: (100 / count) + '%', transform: 'translateX(' + tab * 100 + '%)' }} />
      {tabs.slice(0, count).map((label, index) => <button role="tab" key={label} id={'tab-' + index} aria-controls="profile-panel"
        aria-selected={tab === index} tabIndex={tab === index ? 0 : -1} onClick={() => setTab(index)}
        onKeyDown={event => {
          const next = event.key === 'ArrowRight' ? (index + 1) % count : event.key === 'ArrowLeft' ?
            (index + count - 1) % count : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : null;
          if (next === null) return;
          event.preventDefault();
          setTab(next);
          document.getElementById('tab-' + next)?.focus();
        }}>{label}</button>)}
    </div>
    <div id="profile-panel" role="tabpanel" aria-labelledby={'tab-' + tab} className="panel-enter" key={tab} tabIndex={0}>
      {tab === 0 && <section className="surface card"><h2 className="inline"><UserRound size={20} /> Контакты</h2><div className="profile-fields">
        <Info label="Служебная почта"><a className="inline" href={'mailto:' + row.email}><Mail size={16} />{row.email}</a></Info>
        <Info label="Служебный телефон">{row.phone ? <a className="inline" href={'tel:' + row.phone}><Phone size={16} />{row.phone}</a> : '—'}</Info>
        <Info label="Внутренний номер">{row.internal_number}</Info>
        {showPrivate && <><Info label="Дата рождения">{row.birth_date ? dateLabel(row.birth_date) : '—'}</Info>
          <Info label="Адрес">{row.address || '—'}</Info><Info label="Экстренный контакт">{row.emergency_contact || '—'}</Info></>}
      </div></section>}
      {tab === 1 && <section className="surface card"><h2 className="inline"><BriefcaseBusiness size={20} /> Работа</h2><div className="profile-fields">
        <Info label="Подразделение">{row.department}</Info><Info label="Должность">{row.position}</Info>
        <Info label="Дата найма">{dateLabel(row.hire_date)}</Info><Info label="Проверка данных">{row.is_verified ? 'Проверены' : 'Ожидают проверки'}</Info>
      </div></section>}
      {tab === 2 && showPrivate && <section className="surface card"><h2>Дополнительные сведения</h2><div className="profile-fields">
        <Info label="Образование">{row.education || '—'}</Info><Info label="Telegram">{row.telegram_username || '—'}</Info>
        <Info label="Навыки">{row.skills?.length ? row.skills.join(', ') : '—'}</Info>
        {isHR(actor) && <Info label="Кадровые заметки">{row.notes || '—'}</Info>}
      </div></section>}
      {tab === 3 && showPrivate && <ProfilePhotos actor={actor} employee={row} />}
      {tab === 4 && isHR(actor) && <EmployeeAudit id={id} />}
    </div>
    {isHR(actor) && row.is_active && <button className="button ghost remove-profile" onClick={() => setConfirm(true)}><Trash2 size={16} /> Деактивировать сотрудника</button>}
    {confirm && <Dialog title="Деактивировать сотрудника?" close={() => { if (!deactivate.isPending) setConfirm(false); }}>
      <p>Карточка исчезнет из активного каталога. Аватар и биометрический шаблон будут удалены.</p>
      <ErrorBox error={deactivate.error} />
      <div className="actions"><button className="button danger" disabled={deactivate.isPending} onClick={() => deactivate.mutate()}>Деактивировать</button>
        <button className="button" disabled={deactivate.isPending} onClick={() => setConfirm(false)}>Отмена</button></div>
    </Dialog>}
  </>;
}

function Info({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}

const auditLabels: Record<string, string> = {
  'employee.save': 'Карточка сохранена',
  'employee.deactivate': 'Карточка деактивирована',
  'avatar.save': 'Аватар загружен',
  'avatar.delete': 'Аватар удалён',
  'face_search.delete': 'Шаблон удалён',
  'consent.grant.avatar': 'Основание для аватара зафиксировано',
  'consent.revoke.avatar': 'Основание для аватара отозвано',
  'consent.grant.face_search': 'Основание для биометрии зафиксировано',
  'consent.revoke.face_search': 'Основание для биометрии отозвано',
};

function EmployeeAudit({ id }: { id: string }) {
  const events = useQuery({
    queryKey: ['employee-audit', id], staleTime: 0,
    queryFn: () => api<{ id: number; operation: string; created_at: string }[]>('/employees/' + id + '/audit'),
  });
  if (events.isPending) return <Skeleton />;
  if (!events.data) return <ErrorBox error={events.error} retry={() => void events.refetch()} />;
  return <section className="surface card"><h2>Последние изменения</h2>
    {events.data.length === 0 && <p className="muted">В журнале ещё нет записей.</p>}
    {events.data.map(event => <div className="spread" key={event.id}>
      <strong>{auditLabels[event.operation] ?? event.operation}</strong>
      <time className="muted" dateTime={event.created_at}>{dateLabel(event.created_at)}</time>
    </div>)}
  </section>;
}
