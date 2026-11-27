import { ru } from './locales/ru';

export interface Actor {
  id: string; email: string; role: string; employee_id: string | null;
  biometric_search: boolean; biometric_manage: boolean;
}
export interface Employee {
  id: string; first_name: string; last_name: string; middle_name: string | null;
  full_name: string; email: string; phone: string | null; hire_date: string; internal_number: string;
  department_id: string; department: string; position_id: string; position: string;
  avatar_url: string | null; is_active: boolean; is_verified: boolean; favorite: boolean;
  birth_date?: string | null; address?: string | null; emergency_contact?: string | null;
  education?: string | null; telegram_username?: string | null; notes?: string | null; skills?: string[];
}
export interface Page { items: Employee[]; page: number; page_size: number; total: number }
export interface Department {
  id: string; name: string; description: string | null; parent_department_id: string | null;
  manager_id: string | null; location: string | null; budget?: number | null; employee_count: number;
}
export interface Position {
  id: string; title: string; description: string | null; level: number;
  salary_range_min?: number | null; salary_range_max?: number | null;
}
export const isHR = (actor: Actor) => ['admin', 'hr'].includes(actor.role);
const dateFormat = new Intl.DateTimeFormat(ru.locale, { dateStyle: 'medium', timeZone: 'UTC' });
export const dateLabel = (raw: string) => dateFormat.format(new Date(raw));
export const roles: Record<string, string> = ru.roles;

export class APIError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === 'string') headers.set('Content-Type', 'application/json');
  const response = await fetch('/api' + path, { ...init, headers, credentials: 'same-origin' });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    if (response.status === 401 && path !== '/auth/login' && path !== '/auth/me') {
      window.dispatchEvent(new Event('session-expired'));
    }
    throw new APIError(response.status, data?.error?.message ?? 'Не удалось выполнить запрос', data?.error?.code);
  }
  return response.status === 204 || (response.status === 202 && init.method === 'DELETE') ? undefined as T : response.json();
}

export function write<T>(path: string, method: string, body?: unknown) {
  return api<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
}

export function message(error: unknown) {
  return error instanceof APIError ? error.message : 'Связь с сервером прервана. Повторите попытку.';
}
