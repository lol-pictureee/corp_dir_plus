import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Aperture, ArrowDownToLine, AudioLines, Building2, ChartNoAxesColumnIncreasing, ChevronDown, ContactRound, Heart, LayoutGrid,
  LogOut, Search, Settings2, ShieldCheck, UsersRound,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Link, Navigate, NavLink, Route, RouterProvider, Routes, useLocation, useNavigate } from 'react-router-dom';
import { api, APIError, isHR, roles, write } from './api';
import type { Actor } from './api';
import { Catalog } from './catalog';
import { Analytics } from './analytics';
import { EmployeeForm, Profile } from './employee';
import { Organization, Accounts } from './organization';
import { PhotoSearch } from './photos';
import { MeetingDetail, Meetings } from './meetings';
import { CallDetail, Calls, CallWindow, MeetingNav } from './calls';
import { Avatar, Brand, Dialog, ErrorBox, Field, Notifications, Skeleton } from './ui';
import { ru } from './locales/ru';
import './style.css';
import './dashboard.css';

const client = new QueryClient({
  defaultOptions: { queries: { staleTime: 12_000, retry: false, refetchOnWindowFocus: false } },
});

function Login({ onLogin }: { onLogin: () => Promise<void> }) {
  const [error, setError] = useState<unknown>();
  const [pending, setPending] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setError(null);
    setPending(true);
    try {
      await write('/auth/login', 'POST', { email: values.get('email'), password: values.get('password') });
      await onLogin();
    } catch (failure) { setError(failure); }
    finally { setPending(false); }
  }
  return <main className="login">
    <section className="surface login-card">
      <Brand />
      <h1>Вход в справочник</h1>
      <form onSubmit={submit} className="form-stack">
        <Field label="Служебная почта"><input autoComplete="username" type="email" name="email" placeholder="name@company.ru" required /></Field>
        <Field label="Пароль"><input autoComplete="current-password" type="password" name="password" required /></Field>
        <ErrorBox error={error} />
        <button className="button primary" disabled={pending}>{pending ? 'Входим…' : 'Войти'}</button>
      </form>
    </section>
  </main>;
}

function App() {
  const query = useQuery({ queryKey: ['actor'], queryFn: ({ signal }) => api<Actor>('/auth/me', { signal }) });
  const navigate = useNavigate();
  const path = useLocation();
  const queryClient = useQueryClient();
  useEffect(() => {
    const expire = () => { queryClient.clear(); void navigate('/login', { replace: true }); };
    window.addEventListener('session-expired', expire);
    return () => window.removeEventListener('session-expired', expire);
  }, [navigate, queryClient]);
  if (query.isPending) return <main className="initial"><Brand /><Skeleton /></main>;
  if (!query.data) {
    if (!(query.error instanceof APIError) || query.error.status !== 401) {
      return <main className="initial"><Brand /><ErrorBox error={query.error} retry={() => void query.refetch()} /></main>;
    }
    if (path.pathname !== '/login') return <Navigate to="/login" replace />;
    return <Login onLogin={async () => {
      const result = await query.refetch();
      if (result.error) throw result.error;
      void navigate('/employees', { replace: true });
    }} />;
  }
  return <Shell actor={query.data} />;
}

const nav = [
  { path: '/employees', label: ru.navigation.employees, short: 'Люди', icon: UsersRound },
  { path: '/departments', label: ru.navigation.departments, short: 'Отделы', icon: Building2 },
  { path: '/positions', label: ru.navigation.positions, short: 'Должности', icon: ContactRound },
  { path: '/favorites', label: ru.navigation.favorites, short: 'Избранное', icon: Heart },
];

function Shell({ actor }: { actor: Actor }) {
  const loc = useLocation();
  const navigate = useNavigate();
  const query = useQueryClient();
  const [command, setCommand] = useState(false);
  const [photo, setPhoto] = useState(false);
  const [error, setError] = useState<unknown>();
  const menu = useRef<HTMLDetailsElement>(null);
  const menuTrigger = useRef<HTMLElement>(null);
  const navigation = [...nav, { path: '/meetings', label: 'Встречи', short: 'Встречи', icon: AudioLines }];
  const active = navigation.find(item => loc.pathname.startsWith(item.path))?.label ??
    (loc.pathname === '/accounts' ? ru.navigation.accounts : loc.pathname === '/analytics' ? 'Аналитика' : ru.navigation.settings);
  useEffect(() => {
    const open = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommand(true);
      }
      if (event.key === 'Escape' && menu.current?.open) {
        menu.current.open = false;
        menuTrigger.current?.focus();
      }
    };
    const outside = (event: PointerEvent) => {
      if (menu.current?.open && event.target instanceof Node && !menu.current.contains(event.target)) {
        menu.current.open = false;
      }
    };
    window.addEventListener('keydown', open);
    window.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('keydown', open);
      window.removeEventListener('pointerdown', outside);
    };
  }, []);
  async function logout() {
    try {
      await write('/auth/logout', 'POST');
      query.clear();
      void navigate('/login', { replace: true });
    } catch (failure) { setError(failure); }
  }
  function runSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = new FormData(event.currentTarget).get('global-search');
    setCommand(false);
    void navigate('/employees?search=' + encodeURIComponent(String(input)));
  }
  const photoAction = actor.biometric_search || actor.role === 'admin' ? () => setPhoto(true) : undefined;
  return <div className="shell">
    <a className="skip" href="#content">Перейти к содержимому</a>
    <aside className="sidebar glass">
      <Link to="/employees" aria-label={ru.product}><Brand /></Link>
      <nav aria-label="Разделы справочника" className="section-nav">{navigation.map(({ icon: Icon, label, short, path }) =>
        <NavLink key={path} to={path} aria-label={label}><Icon size={18} /><span className="nav-full">{label}</span><span aria-hidden="true" className="nav-short">{short}</span></NavLink>)}
      </nav>
      <nav aria-label="Отчёты" className="rail-reports"><NavLink to="/analytics"><ChartNoAxesColumnIncreasing size={18} /> Аналитика</NavLink></nav>
      <div className="rail-bottom"><nav aria-label="Управление">
        {actor.role === 'admin' && <NavLink to="/accounts"><ShieldCheck size={19} /><span>Учётные записи</span></NavLink>}
        <NavLink to="/settings"><Settings2 size={19} /><span>Настройки</span></NavLink>
      </nav></div>
    </aside>
    <div className="workspace">
      <header className="topbar glass">
        <div className="crumb"><LayoutGrid size={17} /><span>Справочник</span><b>/</b><strong>{active}</strong></div>
        <div className="top-actions">
          <button className="quick-search" onClick={() => setCommand(true)}><Search size={18} /><span>Быстрый поиск</span><kbd>Ctrl K</kbd></button>
          <details className="profile-menu" ref={menu}>
            <summary ref={menuTrigger}><Avatar name={actor.email} /><span className="top-role">{roles[actor.role]}</span><ChevronDown size={15} /></summary>
            <div className="menu glass"><p>{actor.email}</p>
              <Link to="/settings" onClick={() => { if (menu.current) menu.current.open = false; }}><Settings2 size={17} /> Настройки</Link>
              {actor.role === 'admin' && <Link to="/accounts" onClick={() => { if (menu.current) menu.current.open = false; }}><ShieldCheck size={17} /> Учётные записи</Link>}
              <Link to="/analytics" onClick={() => { if (menu.current) menu.current.open = false; }}><ChartNoAxesColumnIncreasing size={17} /> Аналитика</Link>
              <button onClick={() => void logout()}><LogOut size={17} /> Выйти</button>
            </div>
          </details>
        </div>
      </header>
      <main id="content" className="content">
        <ErrorBox error={error} />
        <div className="page-enter" key={loc.pathname}>
          <Routes>
            <Route path="/employees" element={<Catalog actor={actor} photoAction={photoAction} />} />
            <Route path="/favorites" element={<Catalog actor={actor} favorites />} />
            <Route path="/employees/new" element={isHR(actor) ? <EmployeeForm /> : <Navigate to="/employees" replace />} />
            <Route path="/employees/:id" element={<Profile actor={actor} />} />
            <Route path="/employees/:id/edit" element={isHR(actor) ? <EmployeeForm editing /> : <Navigate to="/employees" replace />} />
            <Route path="/departments" element={<Organization actor={actor} kind="departments" />} />
            <Route path="/positions" element={<Organization actor={actor} kind="positions" />} />
            <Route path="/accounts" element={actor.role === 'admin' ? <Accounts /> : <Navigate to="/employees" replace />} />
            <Route path="/meetings" element={<Calls actor={actor} />} />
            <Route path="/meetings/calls/:id" element={<CallDetail key={loc.pathname} actor={actor} />} />
            <Route path="/meetings/calls/:id/open" element={<CallWindow />} />
            <Route path="/meetings/archive" element={actor.role === 'admin' ? <>
              <MeetingNav archive /><Meetings />
            </> : <Navigate to="/meetings" replace />} />
            <Route path="/meetings/:id" element={actor.role === 'admin' ? <MeetingDetail /> : <Navigate to="/employees" replace />} />
            <Route path="/analytics" element={<Analytics />} />
            <Route path="/settings" element={<Preferences actor={actor} />} />
            <Route path="*" element={<Navigate to="/employees" replace />} />
          </Routes>
        </div>
      </main>
    </div>
    {command && <Dialog title="Быстрый поиск" close={() => setCommand(false)}>
      <form className="form-stack" onSubmit={runSearch}>
        <Field label="ФИО, почта, номер или должность"><input autoFocus name="global-search" type="search" placeholder="Введите запрос" /></Field>
        <div className="actions"><button className="button primary"><Search size={18} /> Найти сотрудников</button>
          {photoAction && <button className="button" type="button" onClick={() => { setCommand(false); photoAction(); }}><Aperture size={18} /> По фото</button>}</div>
      </form>
    </Dialog>}
    {photo && (actor.biometric_search ? <PhotoSearch close={() => setPhoto(false)} /> :
      <Dialog title="Поиск по фото" close={() => setPhoto(false)}>
        <p>Для этой учётной записи выключено разрешение «Поиск по фото».</p>
        <Link to="/accounts" className="button primary" onClick={() => setPhoto(false)}>Открыть учётные записи</Link>
      </Dialog>)}
  </div>;
}

type PreferencesState = { theme: 'light' | 'dark' | 'system'; reducedMotion: boolean; solid: boolean };
const defaults: PreferencesState = { theme: 'dark', reducedMotion: false, solid: false };
function readPreferences(): PreferencesState {
  try {
    const value = JSON.parse(localStorage.getItem('directory-appearance') ?? 'null');
    if (!value) return defaults;
    return {
      theme: value.theme === 'dark' || value.theme === 'light' ? value.theme : 'system',
      reducedMotion: value.reducedMotion === true, solid: value.solid === true,
    };
  } catch { return defaults; }
}
function applyPreferences(value: PreferencesState) {
  const root = document.documentElement;
  root.dataset.theme = value.theme;
  root.dataset.motion = value.reducedMotion ? 'reduced' : 'normal';
  root.dataset.transparency = value.solid ? 'reduced' : 'normal';
}
applyPreferences(readPreferences());

function Preferences({ actor }: { actor: Actor }) {
  const [settings, setSettings] = useState(readPreferences);
  function change(update: Partial<PreferencesState>) {
    const next = { ...settings, ...update };
    setSettings(next);
    applyPreferences(next);
    try { localStorage.setItem('directory-appearance', JSON.stringify(next)); }
    catch { /* The selected appearance still applies for this session. */ }
  }
  return <><div className="page-head"><div><h1>Настройки</h1><p>Ваш профиль и оформление справочника.</p></div></div>
    <div className="settings-grid">
      <section className="surface card"><h2>Учётная запись</h2><div className="identity"><Avatar name={actor.email} />
        <div><strong>{actor.email}</strong><div className="muted">{roles[actor.role]}</div></div></div>
        {actor.employee_id && <Link className="button" to={'/employees/' + actor.employee_id}>Открыть мой профиль</Link>}
      </section>
      <section className="surface card form-stack"><h2>Оформление</h2>
        <Field label="Тема"><select value={settings.theme} onChange={e => change({ theme: e.target.value as PreferencesState['theme'] })}>
          <option value="system">Как в системе</option><option value="light">Светлая</option><option value="dark">Тёмная</option></select></Field>
        <label className="check"><input type="checkbox" checked={settings.reducedMotion} onChange={e => change({ reducedMotion: e.target.checked })} /> Уменьшить движение</label>
        <label className="check"><input type="checkbox" checked={settings.solid} onChange={e => change({ solid: e.target.checked })} /> Уменьшить прозрачность</label>
        <div className="spread"><span>Язык интерфейса</span><span className="muted">Русский</span></div>
        <span className="muted inline"><ArrowDownToLine size={16} /> Оформление сохраняется в этом браузере</span>
      </section>
    </div></>;
}

const router = createBrowserRouter([{ path: '*', element: <Notifications><App /></Notifications> }]);
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}>
  <RouterProvider router={router} />
</QueryClientProvider>);
