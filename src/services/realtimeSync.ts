import { useState, useEffect, useRef, useCallback } from 'react';
import { GoatRecord, KelompokTernak } from '../types';

export const REMOTE_SYNC_URL = 'https://digikambing.ai.studio/';

export type SyncOperation =
  | { opId: string; type: 'UPSERT'; goat: GoatRecord; timestamp: string }
  | { opId: string; type: 'DELETE'; goatId: string; timestamp: string }
  | { opId: string; type: 'BATCH_UPDATE_KELOMPOK'; kelompokTernak: KelompokTernak; timestamp: string }
  | { opId: string; type: 'REPLACE_ALL'; goats: GoatRecord[]; timestamp: string };

export interface RealtimeStateResponse {
  version: number;
  updatedAt: string;
  goats: GoatRecord[];
  connectedClients?: number;
}

const CLIENT_ID_KEY = 'rfid_realtime_client_id_v1';
const SERVER_VERSION_KEY = 'rfid_realtime_server_version_v1';
const BROADCAST_CHANNEL_NAME = 'digikambing_realtime_sync_v1';

const seenOpIds = new Set<string>();
const seenOpQueue: string[] = [];

export function markOpSeen(opId?: string): boolean {
  if (!opId) return false;
  if (seenOpIds.has(opId)) return false;
  seenOpIds.add(opId);
  seenOpQueue.push(opId);
  if (seenOpQueue.length > 500) {
    const oldest = seenOpQueue.shift();
    if (oldest) seenOpIds.delete(oldest);
  }
  return true;
}

export function createOpId(): string {
  return `op_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
}

export function getRealtimeClientId(): string {
  try {
    const existing = sessionStorage.getItem(CLIENT_ID_KEY);
    if (existing) return existing;
    const created = `dev_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    sessionStorage.setItem(CLIENT_ID_KEY, created);
    return created;
  } catch {
    return `dev_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
  }
}

export function getSavedServerVersion(): number {
  try {
    const raw = localStorage.getItem(SERVER_VERSION_KEY);
    const num = raw ? Number(raw) : 0;
    return Number.isFinite(num) ? num : 0;
  } catch {
    return 0;
  }
}

export function saveServerVersion(version: number): void {
  try {
    localStorage.setItem(SERVER_VERSION_KEY, String(version));
  } catch {
    // ignore storage errors
  }
}

export function applyOperationsToGoats(
  currentGoats: GoatRecord[],
  operations: SyncOperation[]
): GoatRecord[] {
  let next = [...currentGoats];
  for (const op of operations) {
    if (!op || !op.type) continue;

    if (op.type === 'UPSERT' && op.goat && op.goat.id) {
      const idx = next.findIndex((g) => g.id === op.goat.id);
      if (idx >= 0) {
        const existingTs = next[idx].updatedAt ? new Date(next[idx].updatedAt).getTime() : 0;
        const incomingTs = op.timestamp ? new Date(op.timestamp).getTime() : Date.now();
        if (!existingTs || incomingTs >= existingTs) {
          next[idx] = op.goat;
        }
      } else {
        next = [op.goat, ...next];
      }
    } else if (op.type === 'DELETE' && op.goatId) {
      next = next.filter((g) => g.id !== op.goatId);
    } else if (op.type === 'BATCH_UPDATE_KELOMPOK' && op.kelompokTernak) {
      next = next.map((g) => ({
        ...g,
        kelompokTernak: op.kelompokTernak,
        updatedAt: op.timestamp || new Date().toISOString(),
      }));
    } else if (op.type === 'REPLACE_ALL' && Array.isArray(op.goats)) {
      next = op.goats;
    }
  }
  return next;
}

export async function fetchRealtimeState(): Promise<RealtimeStateResponse> {
  const res = await fetch('/api/realtime/state', {
    method: 'GET',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
}

export async function pushRealtimeOperations(
  operations: SyncOperation[]
): Promise<{ ok?: boolean; version?: number; connectedClients?: number }> {
  const clientId = getRealtimeClientId();
  for (const op of operations) {
    if (op.opId) markOpSeen(op.opId);
  }
  const res = await fetch('/api/realtime/mutate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ clientId, operations }),
  });
  if (!res.ok) {
    throw new Error(`Sync failed: HTTP ${res.status}`);
  }
  const data = await res.json();
  if (typeof data.version === 'number') {
    saveServerVersion(data.version);
  }
  return data;
}

export function broadcastLocalMutation(operations: SyncOperation[], summary: string): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    channel.postMessage({
      kind: 'LOCAL_MUTATION',
      sourceClientId: getRealtimeClientId(),
      summary,
      operations,
    });
    channel.close();
  } catch {
    // ignore BroadcastChannel failures
  }
}

interface UseRealtimeSyncOptions {
  isOnline: boolean;
  getPendingOps: () => { ids: string[]; ops: SyncOperation[] };
  onMarkPendingSynced: (ids: string[]) => void;
  onApplyRemoteSnapshot: (goats: GoatRecord[], version: number) => void;
  onApplyRemoteOperations: (operations: SyncOperation[], version: number, summary: string) => void;
}

export function useRealtimeSync({
  isOnline,
  getPendingOps,
  onMarkPendingSynced,
  onApplyRemoteSnapshot,
  onApplyRemoteOperations,
}: UseRealtimeSyncOptions) {
  const [isRealtimeConnected, setIsRealtimeConnected] = useState(false);
  const [connectedDevicesCount, setConnectedDevicesCount] = useState(1);
  const [serverVersion, setServerVersion] = useState<number>(() => getSavedServerVersion());
  const isReconcilingRef = useRef(false);

  const callbacksRef = useRef({
    getPendingOps,
    onMarkPendingSynced,
    onApplyRemoteSnapshot,
    onApplyRemoteOperations,
  });

  useEffect(() => {
    callbacksRef.current = {
      getPendingOps,
      onMarkPendingSynced,
      onApplyRemoteSnapshot,
      onApplyRemoteOperations,
    };
  }, [getPendingOps, onMarkPendingSynced, onApplyRemoteSnapshot, onApplyRemoteOperations]);

  const reconcileWithServer = useCallback(async (forceSnapshot = false) => {
    if (!navigator.onLine || isReconcilingRef.current) return;
    isReconcilingRef.current = true;
    try {
      // Push any pending offline operations first so local edits are not overwritten
      const { ids, ops } = callbacksRef.current.getPendingOps();
      if (ops.length > 0) {
        try {
          const mutateRes = await pushRealtimeOperations(ops);
          callbacksRef.current.onMarkPendingSynced(ids);
          if (typeof mutateRes.version === 'number') {
            setServerVersion(mutateRes.version);
          }
          if (typeof mutateRes.connectedClients === 'number') {
            setConnectedDevicesCount(Math.max(1, mutateRes.connectedClients));
          }
        } catch {
          return;
        }
      }

      const remoteState = await fetchRealtimeState();
      if (typeof remoteState.connectedClients === 'number') {
        setConnectedDevicesCount(Math.max(1, remoteState.connectedClients));
      }

      const localVer = getSavedServerVersion();
      if (forceSnapshot || remoteState.version !== localVer) {
        saveServerVersion(remoteState.version);
        setServerVersion(remoteState.version);
        if (Array.isArray(remoteState.goats)) {
          callbacksRef.current.onApplyRemoteSnapshot(remoteState.goats, remoteState.version);
        }
      }
    } catch (err) {
      console.warn('Gagal rekonsiliasi data real-time:', err);
    } finally {
      isReconcilingRef.current = false;
    }
  }, []);

  // SSE stream subscription
  useEffect(() => {
    if (!isOnline) {
      setIsRealtimeConnected(false);
      return;
    }

    const clientId = getRealtimeClientId();
    const streamUrl = `/api/realtime/stream?clientId=${encodeURIComponent(clientId)}`;
    const eventSource = new EventSource(streamUrl);

    eventSource.addEventListener('connected', (event) => {
      setIsRealtimeConnected(true);
      try {
        const data = JSON.parse((event as MessageEvent).data);
        if (typeof data.connectedClients === 'number') {
          setConnectedDevicesCount(Math.max(1, data.connectedClients));
        }
      } catch {
        // ignore parse errors
      }
      reconcileWithServer(false);
    });

    eventSource.addEventListener('presence', (event) => {
      try {
        const data = JSON.parse((event as MessageEvent).data);
        if (typeof data.connectedClients === 'number') {
          setConnectedDevicesCount(Math.max(1, data.connectedClients));
        }
      } catch {
        // ignore parse errors
      }
    });

    eventSource.addEventListener('sync', (event) => {
      try {
        const data = JSON.parse((event as MessageEvent).data);
        const currentClientId = getRealtimeClientId();
        if (data.sourceClientId === currentClientId) {
          if (typeof data.version === 'number') {
            saveServerVersion(data.version);
            setServerVersion(data.version);
          }
          return;
        }

        const freshOps: SyncOperation[] = (data.operations || []).filter((op: SyncOperation) =>
          markOpSeen(op.opId)
        );
        if (freshOps.length === 0) {
          if (typeof data.version === 'number') {
            saveServerVersion(data.version);
            setServerVersion(data.version);
          }
          return;
        }

        const localVer = getSavedServerVersion();
        if (data.version === localVer + 1 || localVer === 0) {
          saveServerVersion(data.version);
          setServerVersion(data.version);
          callbacksRef.current.onApplyRemoteOperations(
            freshOps,
            data.version,
            data.summary || 'Data ternak diperbarui dari digikambing.ai.studio'
          );
        } else {
          // Version gap detected, reconcile full snapshot
          reconcileWithServer(true);
        }
      } catch (err) {
        console.warn('Error processing realtime SSE sync event:', err);
      }
    });

    eventSource.onerror = () => {
      setIsRealtimeConnected(false);
    };

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        reconcileWithServer(false);
      }
    };

    const handleForceReconcile = () => {
      if (navigator.onLine) {
        reconcileWithServer(true);
      }
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('rfid_request_server_reconcile', handleForceReconcile);

    return () => {
      eventSource.close();
      setIsRealtimeConnected(false);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('rfid_request_server_reconcile', handleForceReconcile);
    };
  }, [isOnline, reconcileWithServer]);

  // Same-browser tab sync via BroadcastChannel
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    const clientId = getRealtimeClientId();

    const handleMessage = (event: MessageEvent) => {
      const payload = event.data;
      if (!payload || payload.kind !== 'LOCAL_MUTATION' || payload.sourceClientId === clientId) {
        return;
      }
      const freshOps: SyncOperation[] = (payload.operations || []).filter((op: SyncOperation) =>
        markOpSeen(op.opId)
      );
      if (freshOps.length > 0) {
        callbacksRef.current.onApplyRemoteOperations(
          freshOps,
          getSavedServerVersion(),
          payload.summary || 'Perubahan dari tab lain'
        );
      }
    };

    channel.addEventListener('message', handleMessage);
    return () => {
      channel.removeEventListener('message', handleMessage);
      channel.close();
    };
  }, []);

  return {
    isRealtimeConnected,
    connectedDevicesCount,
    serverVersion,
    reconcileWithServer,
  };
}
