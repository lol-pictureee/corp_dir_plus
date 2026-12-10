import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ScanFace, ArrowDownToLine, ChevronLeft, ChevronRight, Heart, Plus, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, dateLabel, isHR, write } from './api';
import type { Actor, Department, Employee, Page, Position } from './api';
import { Avatar, ErrorBox, Skeleton, useNotify } from './ui';
import { CatalogMetrics, CatalogProfile, ProfilePlaceholder, useCatalogOverview } from './catalog-overview';

const pageSize = 12;

export function Catalog({ actor, favorites = false, photoAction }: {
  actor: Actor; favorites?: boolean; photoAction?: () => void;
}) {
  const [url, setUrl] = useSearchParams();
  const applied = url.get('search') ?? '';
  const [draft, setDraft] = useState(applied);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<unknown>();
  const [selectedID, setSelectedID] = useState<string>();
  const overview = useCatalogOverview(actor, !favorites);
  const client = useQueryClient();
  const notify = useNotify();
  const page = Math.min(100000, Math.max(1, Number.parseInt(url.get('page') ?? '1', 10) || 1));
  const department = url.get('department_id') ?? '';
  const position = url.get('position_id') ?? '';
  const sort = url.get('sort') ?? 'name';
  const active = url.get('is_active') ?? 'true';
  const endpoint = favorites ? '/me/favorites' : '/employees';
  useEffect(() => { setDraft(applied); }, [applied]);
  useEffect(() => {
    if (draft === applied) return;
    const timer = window.setTimeout(() => {
      const next = new URLSearchParams(url);
      if (draft.trim()) next.set('search', draft.trim()); else next.delete('search');
      next.delete('page');
      setUrl(next, { replace: true });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [draft, applied, url, setUrl]);
  function filter(key: string, value: string) {
    const next = new URLSearchParams(url);
    if (value) next.set(key, value); else next.delete(key);
    if (key !== 'page') next.delete('page');
    setUrl(next);
  }
  const parameters = new URLSearchParams({
    page: String(page), page_size: String(pageSize), search: applied, department_id: department,
    position_id: position, sort, is_active: active,
  });
  const list = useQuery({
    queryKey: ['catalog', endpoint, parameters.toString()],
    queryFn: ({ signal }) => api<Page>(endpoint + '?' + parameters, { signal }),
    placeholderData: keepPreviousData,
  });
  const departments = useQuery({ queryKey: ['departments'], queryFn: () => api<Department[]>('/departments') });
  const positions = useQuery({ queryKey: ['positions'], queryFn: () => api<Position[]>('/positions') });
  const totals = useQuery({
    queryKey: ['catalog', 'active-total'],
    queryFn: ({ signal }) => api<Page>('/employees?page_size=1&is_active=true', { signal }),
    enabled: !favorites,
  });
  const toggle = useMutation({
    mutationFn: (row: Employee) => write('/me/favorites/' + row.id, row.favorite ? 'DELETE' : 'POST'),
    onSuccess: async (_data, row) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['catalog'] }),
        client.invalidateQueries({ queryKey: ['employee', row.id] }),
      ]);
      notify(row.favorite ? 'Удалено из избранного' : 'Добавлено в избранное');
    },
  });
  async function exportCSV() {
    setExporting(true);
    setExportError(null);
    try {
      const all: Employee[] = [];
      const query = new URLSearchParams(parameters);
      query.set('page_size', '100');
      for (let page = 1; ; page++) {
        query.set('page', String(page));
        const data = await api<Page>(endpoint + '?' + query);
        all.push(...data.items);
        if (data.items.length < 100 || page * 100 >= data.total) break;
      }
      const csvCell = (text: string) => {
        const safe = /^[\s\uFEFF]*[=+\-@\t\r\n]/.test(text) ? "'" + text : text;
        return '"' + safe.replaceAll('"', '""') + '"';
      };
      const rows = [['ФИО', 'Подразделение', 'Должность', 'Почта', 'Телефон', 'Дата найма'],
        ...all.map(row => [row.full_name, row.department, row.position, row.email, row.phone ?? '', row.hire_date])];
      const link = document.createElement('a');
      const url = URL.createObjectURL(new Blob(['\uFEFF', rows.map(row => row.map(csvCell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
      link.href = url;
      link.download = 'employees.csv';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify('CSV сформирован');
    } catch (failure) { setExportError(failure); }
    finally { setExporting(false); }
  }
  const total = list.data?.total ?? 0;
  const last = Math.max(1, Math.ceil(total / pageSize));
  useEffect(() => {
    if (!list.data || list.isPlaceholderData || page <= last) return;
    const next = new URLSearchParams(url);
    next.set('page', String(last));
    setUrl(next, { replace: true });
  }, [list.data, list.isPlaceholderData, page, last, url, setUrl]);
  const selected = list.data?.items.find(row => row.id === selectedID) ?? list.data?.items[0];
  return <div className={favorites ? 'catalog-layout' : 'catalog-layout with-preview'}>
    <div className="catalog-main">
    <div className="page-head"><div><h1>{favorites ? 'Избранное' : 'Сотрудники'}</h1>
      {!favorites && <p className="directory-count">{totals.data ? `${totals.data.total} активных · ${departments.data?.length ?? '—'} подразделений` : 'Корпоративный справочник'}</p>}</div>
      <div className="actions">
        {photoAction && <button className="button photo-button" onClick={photoAction}><ScanFace size={18} /> Поиск по фото</button>}
        {!favorites && isHR(actor) && <Link className="button primary" to="/employees/new"><Plus size={20} /> Добавить сотрудника</Link>}
      </div>
    </div>
    {!favorites && <CatalogMetrics employeeCount={totals.data?.total} departmentCount={departments.data?.length}
      favoriteCount={overview.favorites} meetings={overview.meetings} showMeetings={actor.role === 'admin'} />}
    <ErrorBox error={departments.error ?? positions.error ?? toggle.error ?? exportError} />
    <section className="glass filters" aria-label="Фильтры каталога">
      <div className="search-field"><Search size={19} /><input aria-label="Поиск сотрудников" type="search" placeholder="ФИО, почта, номер или должность"
        value={draft} onChange={event => setDraft(event.target.value)} maxLength={140} />
      {draft && <button className="icon-button" aria-label="Очистить поиск" onClick={() => setDraft('')}><X size={16} /></button>}</div>
      <div className="filter-selects">
        <select aria-label="Подразделение" value={department} onChange={e => filter('department_id', e.target.value)}>
          <option value="">Все отделы</option>{departments.data?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        <select aria-label="Должность" value={position} onChange={e => filter('position_id', e.target.value)}>
          <option value="">Все должности</option>{positions.data?.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select>
        {isHR(actor) && <select aria-label="Статус" value={active} onChange={e => filter('is_active', e.target.value)}>
          <option value="true">Активные</option><option value="false">Неактивные</option><option value="all">Все статусы</option></select>}
        <select aria-label="Сортировка" value={sort} onChange={e => filter('sort', e.target.value)}>
          <option value="name">По имени</option><option value="-name">Имя в обратном порядке</option><option value="-hire_date">Сначала недавно нанятые</option><option value="hire_date">По дате найма</option><option value="department">По отделу</option></select>
      </div>
    </section>
    {list.isPending && <Skeleton />}
    <ErrorBox error={list.error} retry={() => void list.refetch()} />
    {list.data && <section className="surface roster" aria-busy={list.isFetching}>
      <div className="spread roster-title"><div><h2>{favorites ? 'Сохранённые карточки' : 'Каталог сотрудников'}</h2><span className="muted">Записей: {total}</span></div>
        <button className="button compact" disabled={exporting || total === 0} onClick={() => void exportCSV()}><ArrowDownToLine size={17} /> {exporting ? 'Готовим…' : 'Скачать CSV'}</button>
      </div>
      {list.data.items.length === 0 ? <div className="empty"><span className="tile"><Search size={25} /></span>
        <h3>{applied || department || position ? 'Сотрудники не найдены' : favorites ? 'Ещё нет избранных' : 'Нет сотрудников'}</h3>
        <p>{applied || department || position ? 'Измените запрос или сбросьте фильтры.' : favorites ? 'Нажмите на сердечко рядом с именем в каталоге.' : 'Здесь появятся записи сотрудников.'}</p>
        {(applied || department || position) && <button className="button" onClick={() => { setDraft(''); setUrl({}); }}>Сбросить фильтры</button>}
      </div> : <table>
        <thead><tr><th scope="col">Сотрудник</th><th scope="col">Подразделение</th><th scope="col">Рабочие контакты</th><th scope="col">Дата найма</th><th scope="col"><span className="sr-only">Избранное</span></th></tr></thead>
        <tbody>{list.data.items.map(row => <tr key={row.id} className={!favorites && selected?.id === row.id ? 'is-current' : ''}>
          <td><Link className="identity" to={'/employees/' + row.id}
            aria-current={!favorites && selected?.id === row.id ? 'true' : undefined}
            onClick={event => {
              if (favorites || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
                !window.matchMedia('(min-width: 1210px)').matches) return;
              event.preventDefault();
              setSelectedID(row.id);
            }}><Avatar name={row.full_name} src={row.avatar_url} />
            <span><strong>{row.full_name}</strong><small>{row.position}{row.is_active ? '' : ' · Неактивен'}</small></span></Link></td>
          <td><span className="pill">{row.department}</span></td>
          <td><a className="email" href={'mailto:' + row.email}>{row.email}</a><small>{row.phone || '—'}</small></td>
          <td className="hire">{dateLabel(row.hire_date)}</td>
          <td><button className={'icon-button heart ' + (row.favorite ? 'selected' : '')} aria-pressed={row.favorite} disabled={toggle.isPending || !row.is_active}
            aria-label={row.favorite ? 'Удалить из избранного: ' + row.full_name : 'В избранное: ' + row.full_name} onClick={() => toggle.mutate(row)}><Heart size={19} /></button></td>
        </tr>)}</tbody>
      </table>}
      {total > 0 && <div className="spread pagination"><span>Страница {page} из {last}</span><div className="actions">
        <button className="icon-button" disabled={page <= 1 || list.isPlaceholderData} onClick={() => filter('page', String(page - 1))} aria-label="Предыдущая страница"><ChevronLeft size={19} /></button>
        <button className="icon-button" disabled={page >= last || list.isPlaceholderData} onClick={() => filter('page', String(page + 1))} aria-label="Следующая страница"><ChevronRight size={19} /></button>
      </div></div>}
    </section>}
    </div>
    {!favorites && <div className="catalog-side">{selected ?
      <CatalogProfile key={selected.id} employee={selected} actor={actor} meetings={overview.meetings}
        department={departments.data?.find(item => item.id === selected.department_id)}
        favoritePending={toggle.isPending} toggleFavorite={() => toggle.mutate(selected)} /> : <ProfilePlaceholder />}</div>}
  </div>;
}
