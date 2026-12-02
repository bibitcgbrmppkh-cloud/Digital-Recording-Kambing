import { useState, useEffect, useCallback } from 'react';
import { KelompokTernak } from '../types';
import { pushRealtimeOperations, SyncOperation } from './realtimeSync';

export interface OfflineQueueItem {
  id: string;
  timestamp: string; // ISO string
  action: 'TAMBAH_TERNAK' | 'EDIT_TERNAK' | 'HAPUS_TERNAK' | 'TIMBANG_BOBOT' | 'CATAT_MEDIS' | 'CATAT_PAKAN' | 'CATAT_BIRAHI';
  nomorEartag: string;
  namaPeternak: string;
  kelompokTernak?: KelompokTernak;
  deskripsi: string;
  synced: boolean;
  syncOp?: SyncOperation;
}

const OFFLINE_QUEUE_KEY = 'rfid_offline_sync_queue_v1';
const LAST_SYNC_KEY = 'rfid_last_sync_timestamp';

export function getOfflineQueue(): OfflineQueueItem[] {
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    if (!raw) return [];
    return JSON.parse(raw);
  } catch (e) {
    console.error('Error reading offline queue:', e);
    return [];
  }
}

export function saveOfflineQueue(queue: OfflineQueueItem[]): void {
  try {
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
  } catch (e) {
    console.error('Error saving offline queue:', e);
  }
}

export function addToOfflineQueue(item: {
  action: OfflineQueueItem['action'];
  nomorEartag: string;
  namaPeternak?: string;
  kelompokTernak?: KelompokTernak;
  deskripsi: string;
  syncOp?: SyncOperation;
}): OfflineQueueItem {
  const queue = getOfflineQueue();
  const newItem: OfflineQueueItem = {
    id: `sync_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    timestamp: new Date().toISOString(),
    action: item.action,
    nomorEartag: item.nomorEartag,
    namaPeternak: item.namaPeternak || 'Peternak Lapangan',
    kelompokTernak: item.kelompokTernak,
    deskripsi: item.deskripsi,
    synced: false,
    syncOp: item.syncOp,
  };

  const updatedQueue = [newItem, ...queue].slice(0, 100); // keep up to 100 recent entries
  saveOfflineQueue(updatedQueue);

  // Dispatch custom event for reactive UI updates
  window.dispatchEvent(new CustomEvent('rfid_offline_queue_updated'));
  return newItem;
}

export function markQueueIdsAsSynced(ids: string[]): number {
  if (ids.length === 0) return 0;
  const idSet = new Set(ids);
  const queue = getOfflineQueue();
  let count = 0;
  const updatedQueue = queue.map((q) => {
    if (!q.synced && idSet.has(q.id)) {
      count += 1;
      return { ...q, synced: true };
    }
    return q;
  });
  saveOfflineQueue(updatedQueue);
  localStorage.setItem(LAST_SYNC_KEY, new Date().toISOString());
  window.dispatchEvent(new CustomEvent('rfid_offline_queue_updated'));
  return count;
}

export function getPendingOfflineOps(): { ids: string[]; ops: SyncOperation[] } {
  const pending = getOfflineQueue().filter((q) => !q.synced).reverse();
  const ids = pending.map((q) => q.id);
  const ops = pending.map((q) => q.syncOp).filter((op): op is SyncOperation => Boolean(op));
  return { ids, ops };
}

export function markQueueAsSynced(): number {
  const queue = getOfflineQueue();
  const pendingCount = queue.filter((q) => !q.synced).length;
  const updatedQueue = queue.map((q) => ({ ...q, synced: true }));
  saveOfflineQueue(updatedQueue);
  localStorage.setItem(LAST_SYNC_KEY, new Date().toISOString());
  window.dispatchEvent(new CustomEvent('rfid_offline_queue_updated'));
  return pendingCount;
}

export function clearSyncedHistory(): void {
  const queue = getOfflineQueue().filter((q) => !q.synced);
  saveOfflineQueue(queue);
  window.dispatchEvent(new CustomEvent('rfid_offline_queue_updated'));
}

export function getLastSyncTime(): string | null {
  return localStorage.getItem(LAST_SYNC_KEY);
}

/**
 * Hook untuk memantau status koneksi online/offline dan antrean data lapangan
 */
export function useOfflineSync(onAutoSyncSuccess?: (syncedCount: number) => void) {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [queue, setQueue] = useState<OfflineQueueItem[]>(() => getOfflineQueue());
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [lastSyncTime, setLastSyncTime] = useState<string | null>(() => getLastSyncTime());

  const refreshQueue = useCallback(() => {
    setQueue(getOfflineQueue());
    setLastSyncTime(getLastSyncTime());
  }, []);

  const pendingItems = queue.filter((item) => !item.synced);
  const pendingCount = pendingItems.length;

  // Manual or automatic sync execution against digikambing.ai.studio
  const executeSync = useCallback(async (): Promise<{ success: boolean; count: number }> => {
    if (!navigator.onLine) {
      return { success: false, count: 0 };
    }

    setIsSyncing(true);
    try {
      const { ids, ops } = getPendingOfflineOps();
      let count = 0;
      if (ops.length > 0) {
        await pushRealtimeOperations(ops);
        count = markQueueIdsAsSynced(ids);
      } else if (ids.length > 0) {
        count = markQueueIdsAsSynced(ids);
      } else {
        localStorage.setItem(LAST_SYNC_KEY, new Date().toISOString());
      }

      window.dispatchEvent(new CustomEvent('rfid_request_server_reconcile'));
      refreshQueue();

      if (count > 0 && onAutoSyncSuccess) {
        onAutoSyncSuccess(count);
      }
      return { success: true, count };
    } catch (err) {
      console.warn('Sinkronisasi server tertunda:', err);
      return { success: false, count: 0 };
    } finally {
      setIsSyncing(false);
    }
  }, [onAutoSyncSuccess, refreshQueue]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      const currentQueue = getOfflineQueue();
      const count = currentQueue.filter((q) => !q.synced).length;
      if (count > 0) {
        executeSync();
      } else {
        window.dispatchEvent(new CustomEvent('rfid_request_server_reconcile'));
      }
    };

    const handleOffline = () => {
      setIsOnline(false);
    };

    const handleQueueChange = () => {
      refreshQueue();
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('rfid_offline_queue_updated', handleQueueChange);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('rfid_offline_queue_updated', handleQueueChange);
    };
  }, [executeSync, refreshQueue]);

  return {
    isOnline,
    queue,
    pendingItems,
    pendingCount,
    isSyncing,
    lastSyncTime,
    executeSync,
    clearSyncedHistory: () => {
      clearSyncedHistory();
      refreshQueue();
    },
  };
}
