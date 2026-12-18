import { useCallback, useEffect, useRef, useState } from 'react';

export type WsStatus = 'idle' | 'connecting' | 'open' | 'closed';

export function wsUrl(path: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${path}`;
}

export interface WsHandlers {
  onMessage: (ev: MessageEvent) => void;
  onOpen?: () => void;
  onClose?: () => void;
  onError?: () => void;
}

interface WsOptions {
  enabled?: boolean;
  reconnect?: boolean;
  maxDelay?: number;
}

export function useWebSocket(url: string | null, handlers: WsHandlers, options: WsOptions = {}) {
  const { enabled = true, reconnect = true, maxDelay = 10_000 } = options;
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const [status, setStatus] = useState<WsStatus>('idle');
  const [retryTick, setRetryTick] = useState(0);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef(reconnect);
  reconnectRef.current = reconnect;

  useEffect(() => {
    if (!enabled || !url) {
      setStatus('idle');
      return;
    }
    let disposed = false;
    let timer: number | undefined;
    let attempt = 0;

    const connect = () => {
      if (disposed) return;
      setStatus('connecting');
      let ws: WebSocket;
      try {
        ws = new WebSocket(wsUrl(url));
      } catch {
        setStatus('closed');
        if (reconnectRef.current) schedule();
        return;
      }
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) {
          ws.close();
          return;
        }
        attempt = 0;
        setStatus('open');
        handlersRef.current.onOpen?.();
      };
      ws.onmessage = (ev) => {
        if (!disposed) handlersRef.current.onMessage(ev);
      };
      ws.onerror = () => {
        if (!disposed) handlersRef.current.onError?.();
      };
      ws.onclose = () => {
        if (disposed) return;
        setStatus('closed');
        handlersRef.current.onClose?.();
        if (reconnectRef.current) schedule();
      };
    };

    const schedule = () => {
      if (disposed) return;
      const delay = Math.min(1000 * 2 ** attempt, maxDelay);
      attempt += 1;
      timer = window.setTimeout(connect, delay);
    };

    connect();

    return () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      const ws = wsRef.current;
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
      wsRef.current = null;
    };
  }, [url, enabled, maxDelay, retryTick]);

  const send = useCallback((data: string | ArrayBuffer | Blob) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(data);
      return true;
    }
    return false;
  }, []);

  const reconnectNow = useCallback(() => {
    setRetryTick((t) => t + 1);
  }, []);

  return { status, send, reconnect: reconnectNow };
}

export function useInterval(callback: () => void, delay: number | null) {
  const cbRef = useRef(callback);
  cbRef.current = callback;
  useEffect(() => {
    if (delay === null) return;
    const id = window.setInterval(() => cbRef.current(), delay);
    return () => window.clearInterval(id);
  }, [delay]);
}
