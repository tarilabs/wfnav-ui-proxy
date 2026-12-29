import { useCallback, useEffect, useRef, useState } from 'react';

// The local preview uses the CLI login and has no dashboard status endpoint.
export const preview = process.env.NODE_ENV === 'development';

export class SessionError extends Error {
  constructor(state) {
    super('The request was interrupted by a session error.');
    this.state = state;
  }
}

export function sessionFailure(response, code) {
  if (response.type === 'opaqueredirect' || response.redirected ||
      response.status === 401 || code === 'session_expired') return 'expired';
  if (code === 'session_unavailable') return 'unavailable';
  if (response.status === 403) return 'denied';
}

async function dashboardStatus(signal) {
  const response = await fetch('/api/status', {
    signal, credentials: 'same-origin', cache: 'no-store', redirect: 'manual',
    headers: { Accept: 'application/json' },
  });
  const data = await response.json().catch(() => null);
  const failure = sessionFailure(response, data?.error?.code);
  if (failure) return failure;
  if (!response.ok || !data?.kube?.userName) return 'unavailable';
  return data.kube.isAllowed === false ? 'denied' : 'valid';
}

export function useSession(open) {
  const [state, setState] = useState(preview ? 'valid' : 'checking');
  const current = useRef(null);

  // A status check started before a failed send cannot clear its error.
  const pause = useCallback((reason) => {
    current.current?.abort();
    setState(reason);
  }, []);

  const check = useCallback(async () => {
    if (preview || !open || document.hidden) return;
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
    const result = await dashboardStatus(signal).catch(() => 'unavailable');
    if (!controller.signal.aborted) setState(result);
  }, [open]);

  useEffect(() => {
    if (preview) return;
    if (!open) {
      setState('checking');
      return;
    }
    check();
    const timer = setInterval(check, 60000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      current.current?.abort();
      clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [check, open]);

  return { state, pause, check };
}
