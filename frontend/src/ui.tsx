import { AlertCircle, Check, ImagePlus, Plus, X } from 'lucide-react';
import { cloneElement, createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { message } from './api';
import { ru } from './locales/ru';

export function Brand() {
  return <div className="brand"><span className="brand-mark"><Plus size={23} strokeWidth={3} /></span>
    <span>{ru.brand}<small>{ru.directory}</small></span></div>;
}

export function Avatar({ name, src, size = '' }: { name: string; src?: string | null; size?: string }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => word[0]?.toUpperCase()).join('');
  const [failed, setFailed] = useState<string>();
  const shade = (name.codePointAt(0) ?? 0) % 5;
  return <span className={`avatar shade-${shade} ${size}`} aria-hidden="true">
    {src && failed !== src ? <img src={src} alt="" onError={() => setFailed(src)} /> : initials || '·'}
  </span>;
}

export function ErrorBox({ error, retry }: { error: unknown; retry?: () => void }) {
  if (!error) return null;
  return <div className="error t-shake-target" role="alert"><AlertCircle size={18} /><span>{message(error)}</span>
    {retry && <button className="button ghost" onClick={retry}>Повторить</button>}</div>;
}

export function Skeleton() {
  return <div className="surface skeleton-area t-sk-skeleton" role="status" aria-label="Загрузка">
    {Array.from({ length: 5 }, (_, i) => <div className="skeleton t-sk-bar" key={i} />)}
  </div>;
}

const Notify = createContext<(text: string) => void>(() => {});
export const useNotify = () => useContext(Notify);

export function Notifications({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ text: string; time: number }>();
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(undefined), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);
  return <Notify.Provider value={text => setToast({ text, time: Date.now() })}>
    {children}
    <div className="toast-stack" aria-live="polite">{toast && <div className="toast glass" key={toast.time}>
      <span className="toast-check"><Check size={16} /></span>{toast.text}
      <button className="icon-button" type="button" aria-label="Закрыть уведомление" onClick={() => setToast(undefined)}><X size={17} /></button>
    </div>}</div>
  </Notify.Provider>;
}

export function Dialog({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleID = useId();
  useEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) {
        queueMicrotask(() => {
          if (!document.querySelector('dialog[open]')) trigger.focus();
        });
      }
    };
  }, []);
  return <dialog className="glass dialog" ref={ref} aria-labelledby={titleID}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="dialog-inner">
      <header className="spread"><h2 id={titleID}>{title}</h2><button className="icon-button" type="button" aria-label="Закрыть окно" onClick={close}><X size={20} /></button></header>
      {children}
    </div>
  </dialog>;
}

export function PhotoPicker({ file, onChange }: { file: File | null; onChange: (file: File | null) => void }) {
  const id = useId();
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!file) { setPreview(''); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  function choose(value?: File) {
    setError('');
    if (!value) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(value.type) || value.size > 5 * 1024 * 1024) {
      setError('Выберите JPEG, PNG или WebP до 5 МБ.');
      return;
    }
    onChange(value);
  }
  return <div>
    {!file && <div className="dropzone" onDragOver={event => event.preventDefault()}
      onDrop={event => { event.preventDefault(); choose(event.dataTransfer.files[0]); }}>
      <input className="sr-only" id={id} type="file" accept="image/jpeg,image/png,image/webp"
        onChange={event => choose(event.target.files?.[0])} />
      <label htmlFor={id}><ImagePlus size={26} /><strong>Выбрать или перетащить фото</strong><small>JPEG, PNG или WebP · до 5 МБ</small></label>
    </div>}
    {file && <div className="picked"><img src={preview} alt="Предпросмотр загруженного фото" />
      <span>{file.name}</span><button type="button" onClick={() => onChange(null)} className="icon-button" aria-label="Удалить предпросмотр"><X size={19} /></button></div>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}

export function Field({ label, children }: { label: string; children: ReactElement<{ id?: string }> }) {
  const generated = useId();
  const id = children.props.id || generated;
  return <div className="field"><label htmlFor={id}>{label}</label>{cloneElement(children, { id })}</div>;
}
