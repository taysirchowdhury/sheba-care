import { io } from 'socket.io-client';
import { useCallback, useEffect, useState } from 'react';

export type Role = 'patient' | 'doctor' | 'pharmacy' | 'admin';
export type ProviderStatus = 'pending' | 'approved' | 'rejected' | 'suspended';
export interface Account {
  name: string;
  email: string;
  role: Role;
  provider?: { organization: string; location: string; status: ProviderStatus; reviewNote?: string };
}

export const portalHome: Record<Role, string> = {
  patient: '/home', doctor: '/home/doctor', pharmacy: '/home/pharmacy', admin: '/home/admin',
};

const defaultMessage = 'We couldn’t connect. Please try again.';

export async function request<T>(path: string, options?: { body?: object; method?: 'DELETE' | 'PATCH'; signal?: AbortSignal; anonymous?: boolean }): Promise<T> {
  const write = options?.body !== undefined || options?.method !== undefined;
  const response = await fetch(`/api/v1${path}`, {
    signal: options?.signal,
    ...(write && {
      method: options?.method ?? 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sheba-Request': '1' },
      ...(options?.body !== undefined && { body: JSON.stringify(options.body) }),
    }),
  });
  if (response.status === 401 && options?.anonymous) return { account: null } as T;
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const assistantRequest = path.startsWith('/assistant/');
    const assistantCode = typeof data?.code === 'string' && /^AI_(?:UNAVAILABLE|CONFIGURATION|RATE_LIMIT|TIMEOUT|NETWORK|UPSTREAM|INVALID_OUTPUT|UNSAFE_OUTPUT|BLOCKED)$/.test(data.code);
    const message = (response.status < 500 || (assistantRequest && assistantCode)) && typeof data?.message === 'string'
      ? data.message : assistantRequest && !data ? 'Could not reach the Sheba-Care backend. Check that it is running, then retry.' : defaultMessage;
    throw new RequestError(response.status, message, typeof data?.code === 'string' ? data.code : undefined);
  }
  return data as T;
}

export class RequestError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function messageFor(error: unknown) {
  return error instanceof RequestError ? error.message : defaultMessage;
}

export function useResource<T>(path: string, anonymous = false, timeoutMs?: number) {
  const [state, setState] = useState<{ data: T | null; error: string; loading: boolean }>({
    data: null, error: '', loading: true,
  });
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setState(previous => ({ ...previous, error: '', loading: true }));
    // Optional read-only request deadline. Never retry a write or infer a guest
    // session from a timeout; preserve the error until the user retries.
    const timer = timeoutMs === undefined ? undefined : window.setTimeout(() => {
      controller.abort();
      setState(previous => ({ ...previous, error: 'The server is taking longer than expected. Please try again.', loading: false }));
    }, timeoutMs);
    request<T>(path, { signal: controller.signal, anonymous }).then(
      data => { if (!controller.signal.aborted) setState({ data, error: '', loading: false }); },
      error => {
        if (!controller.signal.aborted) setState(previous => ({ ...previous, error: messageFor(error), loading: false }));
      },
    ).finally(() => window.clearTimeout(timer));
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [path, anonymous, revision, timeoutMs]);

  return { ...state, refresh };
}

// Only resume allowlisted local patient routes after sign-in.
export function patientBookingReturn() {
  const value = new URLSearchParams(window.location.search).get('returnTo');
  if (value && value.length <= 1500 && /^\/medicines\/[a-zA-Z0-9-]{1,100}\/comparison(?:\?[^#\s]*)?$/.test(value)) return value;
  return value && /^\/doctors\/[a-f0-9]{24}\/availability(?:\?date=\d{4}-\d{2}-\d{2})?$/i.test(value) ? value : undefined;
}

/** API stays same-origin through Vite/Vercel; hosted sockets connect directly to Render.
 * Every reconnect requests a new opaque grant using the HttpOnly website session cookie.
 */
export function createLiveSocket() {
  const origin = import.meta.env.VITE_SHEBA_BACKEND_ORIGIN?.trim();
  if (!origin) return io(); // local Vite development proxy
  return io(origin, {
    transports: ['websocket'],
    withCredentials: false,
    auth: callback => {
      void request<{ grant: string | null }>('/auth/socket-grant', { body: {} })
        .then(({ grant }) => callback(grant ? { grant } : {}), () => callback({}));
    },
  });
}

/** Live inventory invalidation plus bounded refresh if change streams or sockets fail. */
export function useStockRefresh(refresh: () => void) {
  useEffect(() => {
    const socket = createLiveSocket();
    let timer: number | undefined;
    const invalidate = () => { window.clearTimeout(timer); timer = window.setTimeout(refresh, 200); };
    const visible = () => { if (document.visibilityState === 'visible') invalidate(); };
    socket.on('connect', invalidate);
    socket.on('medicine-offers:changed', invalidate);
    const fallback = window.setInterval(visible, 30_000);
    document.addEventListener('visibilitychange', visible);
    return () => { socket.disconnect(); window.clearTimeout(timer); window.clearInterval(fallback); document.removeEventListener('visibilitychange', visible); };
  }, [refresh]);
}
