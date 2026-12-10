import { useQuery } from '@tanstack/react-query';
import { Activity, Building2, CalendarDays, ContactRound, ExternalLink, Heart, Mail, MapPin, Phone, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, dateLabel, isHR } from './api';
import type { Actor, Department, Employee, Page } from './api';
import { Avatar } from './ui';

interface ArchiveItem { id: number; created_at: string }
interface AuditEvent { id: number; created_at: string }

export function useCatalogOverview(actor: Actor, enabled: boolean) {
  const favorites = useQuery({
    queryKey: ['catalog', 'favorites-total'],
    queryFn: ({ signal }) => api<Page>('/me/favorites?page_size=1&is_active=true', { signal }),
    enabled,
  });
  const meetings = useQuery({
    queryKey: ['catalog', 'recent-meetings'],
    queryFn: async ({ signal }) => await api<ArchiveItem[] | null>('/meetings', { signal }) ?? [],
    enabled: enabled && actor.role === 'admin',
  });
  return { favorites: favorites.data?.total, meetings: meetings.data };
}

export function CatalogMetrics({ employeeCount, departmentCount, favoriteCount, meetings, showMeetings }: {
  employeeCount?: number; departmentCount?: number; favoriteCount?: number; meetings?: ArchiveItem[]; showMeetings: boolean;
}) {
  const today = new Date().toLocaleDateString('ru-RU');
  const meetingsToday = meetings?.filter(item => new Date(item.created_at).toLocaleDateString('ru-RU') === today).length;
  const metrics = [
    { icon: UsersRound, label: 'Активные сотрудники', value: employeeCount },
    { icon: Building2, label: 'Подразделения', value: departmentCount },
    ...(showMeetings ? [{ icon: CalendarDays, label: 'Записей встреч сегодня', value: meetingsToday === 50 ? '50+' : meetingsToday }] : []),
    { icon: Heart, label: 'В избранном', value: favoriteCount },
  ];
  return <dl className="directory-metrics" aria-label="Сводка справочника">
    {metrics.map(({ icon: Icon, label, value }) => <div className="glass directory-metric" key={label}>
      <Icon size={23} aria-hidden="true" /><div><dt>{label}</dt><dd>{value ?? '—'}</dd></div>
    </div>)}
  </dl>;
}

function dayKey(date: Date) { return date.toLocaleDateString('ru-RU'); }

export function CatalogProfile({ employee, department, actor, meetings, toggleFavorite, favoritePending }: {
  employee: Employee; department?: Department; actor: Actor; meetings?: ArchiveItem[];
  toggleFavorite: () => void; favoritePending: boolean;
}) {
  const [showActivity, setShowActivity] = useState(false);
  const path = '/employees/' + employee.id;
  const audit = useQuery({
    queryKey: ['employee-audit', employee.id, 'overview'],
    queryFn: ({ signal }) => api<AuditEvent[]>(path + '/audit', { signal }),
    enabled: isHR(actor),
  });
  const today = new Date();
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today);
    date.setDate(today.getDate() + index - 6);
    return { date, count: audit.data?.filter(event => dayKey(new Date(event.created_at)) === dayKey(date)).length ?? 0 };
  });
  const changedDays = days.filter(day => day.count > 0).length;
  const max = Math.max(1, ...days.map(day => day.count));
  const latest = meetings?.[0];
  const rows = [
    { icon: Building2, label: 'Подразделение', text: employee.department },
    { icon: CalendarDays, label: 'Дата найма', text: dateLabel(employee.hire_date) },
    { icon: Mail, label: 'Рабочая почта', text: employee.email, href: 'mailto:' + employee.email },
    { icon: Phone, label: 'Телефон', text: employee.phone ?? '—', href: employee.phone ? 'tel:' + employee.phone : undefined },
    { icon: MapPin, label: 'Локация отдела', text: department?.location ?? '—' },
  ];
  return <aside className="glass catalog-preview" id="catalog-profile" aria-label="Предпросмотр профиля">
    <div className="catalog-preview-heading">
      <Avatar name={employee.full_name} src={employee.avatar_url} size="large" />
      <div><h2>{employee.full_name}</h2><p>{employee.position}</p>
        <span className={'status ' + (employee.is_active ? 'live' : '')}>{employee.is_active ? 'Активен' : 'Неактивен'}</span>
      </div>
    </div>
    <div className="catalog-preview-actions">
      <a className="icon-button" aria-label="Написать на рабочую почту" href={'mailto:' + employee.email}><Mail size={18} /></a>
      {employee.phone && <a className="icon-button" aria-label="Позвонить" href={'tel:' + employee.phone}><Phone size={18} /></a>}
      <button type="button" className={'icon-button heart ' + (employee.favorite ? 'selected' : '')} aria-label="Избранное в профиле"
        aria-pressed={employee.favorite} disabled={favoritePending || !employee.is_active} onClick={toggleFavorite}><Heart size={18} /></button>
      <Link className="button compact" to={path}><ExternalLink size={15} /> Открыть профиль</Link>
    </div>
    <div className="preview-sections" role="group" aria-label="Разделы предпросмотра">
      <button className="button ghost" aria-pressed={!showActivity} onClick={() => setShowActivity(false)}>О сотруднике</button>
      {isHR(actor) && <button className="button ghost" aria-pressed={showActivity} onClick={() => setShowActivity(true)}>Журнал</button>}
    </div>
    {showActivity ? <div className="preview-journal">
      {audit.isPending ? <p>Загрузка журнала…</p> : audit.isError ? <p>Журнал недоступен</p> :
        <><strong>{audit.data.length} последних изменений</strong>
          {audit.data[0] && <p>Последнее изменение: {dateLabel(audit.data[0].created_at)}</p>}
          <Link to={path}>Перейти в профиль</Link></>}
    </div> : <dl className="preview-info">
      {rows.map(({ icon: Icon, label, text, href }) => <div key={label}>
        <dt><Icon size={16} aria-hidden="true" />{label}</dt><dd>{href ? <a href={href}>{text}</a> : text}</dd>
      </div>)}
    </dl>}
    {actor.role === 'admin' && <section className="preview-card">
      <h3><CalendarDays size={17} /> Архив встреч</h3>
      {latest ? <Link className="preview-meeting" to={'/meetings/' + latest.id}>
        <span>Последняя запись</span><small>{dateLabel(latest.created_at)}</small>
      </Link> : <Link to="/meetings">Открыть архив</Link>}
    </section>}
    {audit.data && <section className="preview-card">
      <div className="spread"><h3><Activity size={17} /> Активность профиля</h3><small>7 дней</small></div>
      <div className="preview-activity">
        <ul aria-label="Изменения по дням">{days.map(({ date, count }) => <li key={date.toISOString()}
          title={dayKey(date) + ': ' + count} aria-label={dayKey(date) + ': ' + count}>
          <span data-empty={count === 0} style={{ height: count ? Math.max(18, count / max * 100) + '%' : '4px' }} />
        </li>)}</ul>
        <div><strong>{changedDays} из 7</strong><small>дней с изменениями</small></div>
      </div>
    </section>}
  </aside>;
}

export function ProfilePlaceholder() {
  return <aside className="glass catalog-preview catalog-placeholder" id="catalog-profile" aria-label="Предпросмотр профиля">
    <ContactRound size={25} /><p>Выберите сотрудника</p>
  </aside>;
}
