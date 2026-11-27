import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, ContactRound, MapPin, Pencil, Plus, ShieldCheck, Trash2, UsersRound } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { api, isHR, roles, write } from './api';
import type { Actor, Department, Page, Position } from './api';
import { Dialog, ErrorBox, Field, Skeleton, useNotify } from './ui';

type Kind = 'departments' | 'positions';
type RecordItem = Department | Position;
const labelOf = (row: RecordItem) => 'name' in row ? row.name : row.title;

export function Organization({ kind, actor }: { kind: Kind; actor: Actor }) {
  const path = '/' + kind;
  const isDepartment = kind === 'departments';
  const list = useQuery({ queryKey: [kind], queryFn: () => api<RecordItem[]>(path) });
  const [edit, setEdit] = useState<RecordItem | 'new'>();
  const [remove, setRemove] = useState<RecordItem>();
  const query = useQueryClient();
  const notify = useNotify();
  const refresh = async () => {
    await Promise.all([query.invalidateQueries({ queryKey: [kind] }), query.invalidateQueries({ queryKey: ['catalog'] }),
      query.invalidateQueries({ queryKey: ['employee'] })]);
  };
  const deletion = useMutation({
    mutationFn: (id: string) => write(path + '/' + id, 'DELETE'),
    onSuccess: async () => { await refresh(); setRemove(undefined); notify('Запись деактивирована'); },
  });
  function render(row: RecordItem): ReactNode {
    const children = isDepartment ? list.data?.filter(item => 'parent_department_id' in item && item.parent_department_id === row.id) : [];
    return <li key={row.id}>
      <article className="surface org-card">
        <span className={'tile ' + (isDepartment ? 'peach' : 'mint')}>{isDepartment ? <Building2 size={20} /> : <ContactRound size={20} />}</span>
        <div className="org-info"><h2>{labelOf(row)}</h2>{row.description && <p>{row.description}</p>}
          <div className="actions">
            {'name' in row ? <>
              <span className="pill"><UsersRound size={14} /> {row.employee_count} в отделе</span>
              {row.location && <span className="pill"><MapPin size={14} /> {row.location}</span>}
            </> : <span className="pill">Уровень {row.level}</span>}
          </div>
        </div>
        {isHR(actor) && <div className="actions org-actions">
          <button className="icon-button" aria-label={'Редактировать: ' + labelOf(row)} onClick={() => setEdit(row)}><Pencil size={17} /></button>
          <button className="icon-button" aria-label={'Деактивировать: ' + labelOf(row)} onClick={() => { deletion.reset(); setRemove(row); }}><Trash2 size={17} /></button>
        </div>}
      </article>
      {!!children?.length && <details className="org-branch" open><summary>Вложенные подразделения</summary><ul>{children.map(render)}</ul></details>}
    </li>;
  }
  const roots = isDepartment ? list.data?.filter(item => 'parent_department_id' in item && !item.parent_department_id) : list.data;
  return <>
    <div className="page-head"><div><h1>{isDepartment ? 'Подразделения' : 'Должности'}</h1>
      <p>{isDepartment ? 'Команды и иерархия компании.' : 'Роли, уровни и описания должностей.'}</p></div>
      {isHR(actor) && <button className="button primary" onClick={() => setEdit('new')}><Plus size={19} />{isDepartment ? 'Добавить подразделение' : 'Добавить должность'}</button>}
    </div>
    {list.isPending && <Skeleton />}
    <ErrorBox error={list.error} retry={() => void list.refetch()} />
    {roots && (roots.length ? <ul className="org-list">{roots.map(render)}</ul> : <div className="surface empty">
      <span className="tile">{isDepartment ? <Building2 size={23} /> : <ContactRound size={23} />}</span><h3>Справочник пока пуст</h3>
    </div>)}
    {edit && <OrganizationForm kind={kind} row={edit === 'new' ? undefined : edit} all={list.data ?? []}
      close={() => setEdit(undefined)} saved={async () => { await refresh(); setEdit(undefined); notify('Запись сохранена'); }} />}
    {remove && <Dialog title="Деактивировать запись?" close={() => { if (!deletion.isPending) setRemove(undefined); }}>
      <p>«{labelOf(remove)}» будет скрыта из справочника при отсутствии действующих связей.</p>
      <ErrorBox error={deletion.error} /><div className="actions">
        <button className="button danger" disabled={deletion.isPending} onClick={() => deletion.mutate(remove.id)}>Деактивировать</button>
        <button className="button" disabled={deletion.isPending} onClick={() => setRemove(undefined)}>Отмена</button>
      </div>
    </Dialog>}
  </>;
}

function OrganizationForm({ kind, row, all, close, saved }: {
  kind: Kind; row?: RecordItem; all: RecordItem[]; close: () => void; saved: () => Promise<void>;
}) {
  const department = row && 'name' in row ? row : undefined;
  const position = row && 'title' in row ? row : undefined;
  const isDepartment = kind === 'departments';
  const employees = useQuery({
    queryKey: ['department-managers', row?.id],
    queryFn: async () => {
      const result = [];
      for (let page = 1; ; page++) {
        const data = await api<Page>('/employees?is_active=true&page_size=100&department_id=' + department?.id + '&page=' + page);
        result.push(...data.items);
        if (result.length >= data.total || data.items.length === 0) return result;
      }
    },
    enabled: !!department,
  });
  const mutation = useMutation({
    mutationFn: (data: Record<string, unknown>) => write('/' + kind + (row ? '/' + row.id : ''), row ? 'PATCH' : 'POST', data),
    onSuccess: saved,
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data: Record<string, unknown> = {};
    for (const [field, value] of new FormData(event.currentTarget)) {
      const raw = String(value).trim();
      data[field] = raw === '' ? null : ['budget', 'level', 'salary_range_min', 'salary_range_max'].includes(field) ? Number(raw) : raw;
    }
    mutation.mutate(data);
  }
  return <Dialog title={row ? 'Редактирование записи' : isDepartment ? 'Новое подразделение' : 'Новая должность'}
    close={() => { if (!mutation.isPending) close(); }}>
    <form className="form-stack" onSubmit={submit}>
      <Field label="Название"><input name={isDepartment ? 'name' : 'title'} defaultValue={row ? labelOf(row) : ''} maxLength={255} required /></Field>
      <Field label="Описание"><textarea name="description" defaultValue={row?.description ?? ''} rows={3} maxLength={4000} /></Field>
      {isDepartment ? <>
        <div className="fields">
          <Field label="Локация"><input name="location" defaultValue={department?.location ?? ''} maxLength={255} /></Field>
          <Field label="Бюджет"><input name="budget" type="number" min="0" step=".01" defaultValue={department?.budget ?? ''} /></Field>
        </div>
        <Field label="Вышестоящее подразделение"><select name="parent_department_id" defaultValue={department?.parent_department_id ?? ''}>
          <option value="">Нет</option>{all.filter(item => item.id !== row?.id).map(item => <option key={item.id} value={item.id}>{labelOf(item)}</option>)}
        </select></Field>
        {department && employees.data && <Field label="Руководитель"><select name="manager_id" defaultValue={department.manager_id ?? ''}>
          <option value="">Не назначен</option>{employees.data.map(item => <option key={item.id} value={item.id}>{item.full_name}</option>)}
        </select></Field>}
      </> : <>
        <Field label="Уровень"><input name="level" type="number" min="1" step="1" defaultValue={position?.level ?? 1} required /></Field>
        <div className="fields">
          <Field label="Оклад от"><input name="salary_range_min" type="number" min="0" step=".01" defaultValue={position?.salary_range_min ?? ''} /></Field>
          <Field label="Оклад до"><input name="salary_range_max" type="number" min="0" step=".01" defaultValue={position?.salary_range_max ?? ''} /></Field>
        </div>
      </>}
      <ErrorBox error={mutation.error ?? employees.error} />
      <div className="actions"><button className="button primary" disabled={mutation.isPending}>Сохранить</button>
        <button type="button" className="button" disabled={mutation.isPending} onClick={close}>Отмена</button></div>
    </form>
  </Dialog>;
}

interface Account extends Actor { is_active: boolean }

export function Accounts() {
  const query = useQueryClient();
  const notify = useNotify();
  const users = useQuery({ queryKey: ['accounts'], queryFn: () => api<Account[]>('/users') });
  const [target, setTarget] = useState<Account | 'new'>();
  const [accountRole, setAccountRole] = useState('employee');
  const employees = useQuery({
    queryKey: ['account-employees'],
    enabled: !!target,
    queryFn: async () => {
      const rows = [];
      for (let page = 1; ; page++) {
        const result = await api<Page>('/employees?is_active=true&page_size=100&page=' + page);
        rows.push(...result.items);
        if (rows.length >= result.total || result.items.length === 0) return rows;
      }
    },
  });
  const mutation = useMutation({
    mutationFn: (input: Record<string, unknown>) => write('/users' + (target && target !== 'new' ? '/' + target.id : ''), target === 'new' ? 'POST' : 'PATCH', input),
    onSuccess: async () => {
      await query.invalidateQueries({ queryKey: ['accounts'] });
      await query.invalidateQueries({ queryKey: ['actor'] });
      setTarget(undefined); notify('Учётная запись сохранена');
    },
  });
  const row = target && target !== 'new' ? target : undefined;
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    mutation.mutate({
      email: values.get('email'), password: values.get('password'), role: values.get('role'),
      employee_id: values.get('employee_id') || null, is_active: values.has('active'),
      biometric_search: values.has('search'), biometric_manage: values.has('manage'),
    });
  }
  return <>
    <div className="page-head"><div><h1>Учётные записи</h1><p>Роли и отдельные разрешения на обработку фотографий.</p></div>
      <button className="button primary" onClick={() => { mutation.reset(); setAccountRole('employee'); setTarget('new'); }}><Plus size={19} /> Создать учётную запись</button></div>
    {users.isPending && <Skeleton />}
    <ErrorBox error={users.error} retry={() => void users.refetch()} />
    <ul className="org-list">{users.data?.map(account => <li key={account.id}><article className="surface org-card">
      <span className="tile"><ShieldCheck size={20} /></span><div className="org-info"><h2>{account.email}</h2>
        <p>{roles[account.role]} · {account.is_active ? 'Активна' : 'Отключена'}</p></div>
      <button className="button" onClick={() => { mutation.reset(); setAccountRole(account.role); setTarget(account); }}><Pencil size={17} /> Изменить</button>
    </article></li>)}</ul>
    {target && <Dialog title={row ? 'Редактирование учётной записи' : 'Новая учётная запись'} close={() => { if (!mutation.isPending) setTarget(undefined); }}>
      <form className="form-stack" onSubmit={save}>
        <Field label="Служебная почта"><input name="email" type="email" defaultValue={row?.email} required /></Field>
        <Field label={row ? 'Новый пароль (необязательно)' : 'Пароль'}><input name="password" type="password" autoComplete="new-password" minLength={14} maxLength={72} required={!row} /></Field>
        <Field label="Роль"><select name="role" value={accountRole} onChange={event => setAccountRole(event.target.value)}>
          {Object.entries(roles).map(([key, role]) => <option key={key} value={key}>{role}</option>)}</select></Field>
        {employees.data && <Field label="Привязка к сотруднику"><select name="employee_id" defaultValue={row?.employee_id ?? ''}>
          <option value="">Без привязки</option>
          {row?.employee_id && !employees.data.some(item => item.id === row.employee_id) && <option value={row.employee_id}>Неактивный профиль</option>}
          {employees.data.map(item => <option key={item.id} value={item.id}>{item.full_name}</option>)}</select></Field>}
        <label className="check"><input type="checkbox" name="active" defaultChecked={row?.is_active ?? true} /> Активная учётная запись</label>
        {accountRole !== 'employee' && <label className="check"><input type="checkbox" name="search" defaultChecked={row?.biometric_search} /> Поиск по фото</label>}
        {['admin', 'hr'].includes(accountRole) && <label className="check"><input type="checkbox" name="manage" defaultChecked={row?.biometric_manage} /> Управление шаблонами</label>}
        <ErrorBox error={mutation.error ?? employees.error} />
        <button className="button primary" disabled={mutation.isPending || !employees.data}>Сохранить</button>
      </form>
    </Dialog>}
  </>;
}
