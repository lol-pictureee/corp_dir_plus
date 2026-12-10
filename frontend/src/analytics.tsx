import { useQuery } from '@tanstack/react-query';
import { Building2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api } from './api';
import type { Department, Page } from './api';
import { ErrorBox, Skeleton } from './ui';

export function Analytics() {
  const departments = useQuery({ queryKey: ['departments'], queryFn: () => api<Department[]>('/departments') });
  const active = useQuery({
    queryKey: ['catalog', 'active-total'],
    queryFn: ({ signal }) => api<Page>('/employees?page_size=1&is_active=true', { signal }),
  });
  const rows = departments.data?.slice().sort((a, b) => b.employee_count - a.employee_count ||
    a.name.localeCompare(b.name, 'ru'));
  const max = Math.max(1, ...(rows ?? []).map(row => row.employee_count));
  return <>
    <div className="page-head"><div><h1>Аналитика</h1><p>Численность сотрудников по подразделениям</p></div></div>
    {(departments.isPending || active.isPending) && <Skeleton />}
    <ErrorBox error={departments.error ?? active.error} retry={() => { void departments.refetch(); void active.refetch(); }} />
    {rows && <section className="surface card directory-analytics">
      <div className="spread"><h2>Активные сотрудники</h2><strong>{active.data?.total ?? '—'}</strong></div>
      {rows.length ? <ul>{rows.map(department => <li key={department.id}>
        <div className="spread"><Link to={'/employees?department_id=' + department.id} className="inline">
          <Building2 size={16} aria-hidden="true" /> {department.name}
        </Link><span>{department.employee_count}</span></div>
        <div className="analytics-track" aria-hidden="true">
          <span style={{ width: department.employee_count / max * 100 + '%' }} />
        </div>
      </li>)}</ul> : <p className="muted">Подразделений пока нет</p>}
    </section>}
  </>;
}
