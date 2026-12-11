import { useState } from 'react';
import { Building2, ContactRound, Heart, AudioLines, UsersRound } from 'lucide-react';
import { Dialog, Field } from './ui';
import { ru } from './locales/ru';

export const navigation = [
  { path: '/employees', label: ru.navigation.employees, short: 'Люди', icon: UsersRound, required: true },
  { path: '/departments', label: ru.navigation.departments, short: 'Отделы', icon: Building2 },
  { path: '/positions', label: ru.navigation.positions, short: 'Должности', icon: ContactRound },
  { path: '/favorites', label: ru.navigation.favorites, short: 'Избранное', icon: Heart },
  { path: '/meetings', label: 'Встречи', short: 'Встречи', icon: AudioLines, required: true },
] as const;

type Path = typeof navigation[number]['path'];
export type Appearance = {
  theme: 'light' | 'dark' | 'system';
  reducedMotion: boolean;
  solid: boolean;
  order: Path[];
  hidden: Path[];
  configured: boolean;
};
const paths = navigation.map(item => item.path);
const defaults: Appearance = { theme: 'dark', reducedMotion: false, solid: false, order: paths, hidden: [], configured: false };
const key = (id: string) => 'directory-appearance:' + id;

export function readAppearance(id: string): Appearance {
  try {
    const saved = localStorage.getItem(key(id));
    const value = JSON.parse(saved ?? localStorage.getItem('directory-appearance') ?? 'null');
    if (!value) return defaults;
    const order = Array.isArray(value.order)
      ? [...new Set(value.order.filter((item: unknown): item is Path => paths.some(path => path === item)) as Path[])] : [];
    return {
      theme: ['light', 'dark', 'system'].includes(value.theme) ? value.theme : defaults.theme,
      reducedMotion: value.reducedMotion === true,
      solid: value.solid === true,
      order: [...order, ...paths.filter(path => !order.includes(path))],
      hidden: navigation.filter(item => !('required' in item) && Array.isArray(value.hidden) && value.hidden.includes(item.path))
        .map(item => item.path),
      configured: saved !== null && value.configured === true,
    };
  } catch { return defaults; }
}

export function saveAppearance(id: string, value: Appearance) {
  try { localStorage.setItem(key(id), JSON.stringify(value)); }
  catch { /* The changes remain active for this session. */ }
}

export function applyAppearance(value: Appearance = defaults) {
  const root = document.documentElement;
  root.dataset.theme = value.theme;
  root.dataset.motion = value.reducedMotion ? 'reduced' : 'normal';
  root.dataset.transparency = value.solid ? 'reduced' : 'normal';
}

export function AppearanceFields({ value, change }: { value: Appearance; change: (update: Partial<Appearance>) => void }) {
  return <>
    <Field label="Тема"><select value={value.theme} onChange={event => change({ theme: event.target.value as Appearance['theme'] })}>
      <option value="system">Как в системе</option><option value="light">Светлая</option><option value="dark">Тёмная</option>
    </select></Field>
    <label className="check"><input type="checkbox" checked={value.reducedMotion} onChange={event => change({ reducedMotion: event.target.checked })} /> Уменьшить движение</label>
    <label className="check"><input type="checkbox" checked={value.solid} onChange={event => change({ solid: event.target.checked })} /> Уменьшить прозрачность</label>
  </>;
}

const presets = [
  { id: 'directory', label: 'Справочник', description: 'Сотрудники и избранное — в начале.', order: ['/employees', '/favorites', '/meetings', '/departments', '/positions'] },
  { id: 'hr', label: 'Работа с кадрами', description: 'Подразделения и должности — рядом с каталогом.', order: paths },
  { id: 'admin', label: 'Администрирование', description: 'Встречи и сотрудники — в начале.', order: ['/meetings', '/employees', '/departments', '/positions', '/favorites'] },
] satisfies { id: string; label: string; description: string; order: Path[] }[];

export function Welcome({ value, role, finish }: { value: Appearance; role: string; finish: (update?: Partial<Appearance>) => void }) {
  const [draft, setDraft] = useState(value);
  const [choice, setChoice] = useState(role === 'admin' ? 'admin' : role === 'hr' ? 'hr' : 'directory');
  return <Dialog title="Добро пожаловать!" close={() => finish()}>
    <form className="form-stack appearance-welcome" onSubmit={event => {
      event.preventDefault();
      const preset = presets.find(item => item.id === choice) ?? presets[0];
      finish({ ...draft, order: preset.order, hidden: [] });
    }}>
      <p>Настройте рабочее пространство под себя. Это изменит оформление и порядок разделов, но не права доступа.</p>
      <fieldset className="appearance-presets">
        <legend>Вариант рабочего пространства</legend>
        {presets.map(item => <label key={item.id}>
          <input type="radio" name="workspace-preset" value={item.id} checked={choice === item.id} onChange={() => setChoice(item.id)} />
          <span><strong>{item.label}</strong><small>{item.description}</small></span>
        </label>)}
      </fieldset>
      <AppearanceFields value={draft} change={update => setDraft(previous => ({ ...previous, ...update }))} />
      <div className="actions">
        <button className="button primary">Сохранить и продолжить</button>
        <button type="button" className="button" onClick={() => finish()}>Оставить как есть</button>
      </div>
    </form>
  </Dialog>;
}

export function NavigationSettings({ value, change }: { value: Appearance; change: (update: Partial<Appearance>) => void }) {
  function move(index: number, step: number) {
    const order = [...value.order];
    const target = index + step;
    if (target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target], order[index]];
    change({ order });
  }
  return <section className="surface card form-stack">
    <h2>Боковое меню</h2>
    <p className="muted">Меняйте порядок и закрепляйте нужные разделы. «Сотрудники» и «Встречи» всегда остаются в меню.</p>
    <ol className="appearance-navigation">
      {value.order.map((path, index) => {
        const item = navigation.find(entry => entry.path === path)!;
        const hidden = value.hidden.includes(path);
        return <li key={path}>
          <span>{item.label}</span>
          <div className="appearance-nav-actions">
            {'required' in item ? <small className="muted">Всегда в меню</small> :
              <button type="button" className="button" aria-label={(hidden ? 'Закрепить: ' : 'Открепить: ') + item.label}
                onClick={() => change({ hidden: hidden ? value.hidden.filter(entry => entry !== path) : [...value.hidden, path] })}>
                {hidden ? 'Закрепить' : 'Открепить'}
              </button>}
            <button type="button" className="button" aria-label={'Выше: ' + item.label} disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
            <button type="button" className="button" aria-label={'Ниже: ' + item.label} disabled={index === value.order.length - 1} onClick={() => move(index, 1)}>↓</button>
          </div>
        </li>;
      })}
    </ol>
    <button type="button" className="button" onClick={() => change({ order: paths, hidden: [] })}>Восстановить меню</button>
  </section>;
}
