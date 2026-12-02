import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { GoatRecord, FilterOptions, CatatanKesehatan, StatusKesehatanUtama, CatatanPakanHarian, RiwayatBobot, KelompokTernak } from './types';
import { loadGoats, saveGoats, resetToInitialData, exportGoatsToCSV } from './utils/storage';
import { Navbar } from './components/Navbar';
import { DashboardStats } from './components/DashboardStats';
import { GoatTable } from './components/GoatTable';
import { RfidScannerModal } from './components/RfidScannerModal';
import { GoatDetailModal } from './components/GoatDetailModal';
import { GoatFormModal } from './components/GoatFormModal';
import { HealthRecordModal } from './components/HealthRecordModal';
import { WeightRecordModal } from './components/WeightRecordModal';
import { FeedRecordModal } from './components/FeedRecordModal';
import { EstrusRecordModal } from './components/EstrusRecordModal';
import { EstrusAlarmCenterModal } from './components/EstrusAlarmCenterModal';
import { AnalyticsView } from './components/AnalyticsView';
import { GoogleSheetsModal } from './components/GoogleSheetsModal';
import { OfflineSyncModal } from './components/OfflineSyncModal';
import { OfflineSyncIndicator } from './components/OfflineSyncIndicator';
import {
  useOfflineSync,
  addToOfflineQueue,
  getPendingOfflineOps,
  markQueueIdsAsSynced,
} from './services/offlineSync';
import {
  useRealtimeSync,
  applyOperationsToGoats,
  pushRealtimeOperations,
  broadcastLocalMutation,
  createOpId,
  SyncOperation,
} from './services/realtimeSync';
import { hitungPrediksiSiklusBirahi } from './utils/livestockScience';
import { Radio } from 'lucide-react';

export default function App() {
  const [goats, setGoats] = useState<GoatRecord[]>(() => loadGoats());
  const [activeTab, setActiveTab] = useState<'data' | 'analytics'>('data');
  const [formDefaultKelompok, setFormDefaultKelompok] = useState<KelompokTernak>('Ternak Desa Sukamaju');

  // Filter state
  const [filterOptions, setFilterOptions] = useState<FilterOptions>({
    searchQuery: '',
    peternak: '',
    lokasi: '',
    bangsa: '',
    jenisKelamin: '',
    umur: '',
    statusKesehatan: '',
    kelompokTernak: 'all',
  });

  // Modals state
  const [isRfidScannerOpen, setIsRfidScannerOpen] = useState(false);
  const [selectedGoatForDetail, setSelectedGoatForDetail] = useState<GoatRecord | null>(null);
  const [isGoatFormOpen, setIsGoatFormOpen] = useState(false);
  const [goatToEdit, setGoatToEdit] = useState<GoatRecord | null>(null);
  const [newRfidPrefill, setNewRfidPrefill] = useState<string>('');
  const [goatForQuickWeight, setGoatForQuickWeight] = useState<GoatRecord | null>(null);
  const [goatForQuickHealth, setGoatForQuickHealth] = useState<GoatRecord | null>(null);
  const [goatForQuickFeed, setGoatForQuickFeed] = useState<GoatRecord | null>(null);
  const [goatForEstrusRecord, setGoatForEstrusRecord] = useState<GoatRecord | null>(null);
  const [isEstrusAlarmCenterOpen, setIsEstrusAlarmCenterOpen] = useState(false);
  const [isOfflineSyncModalOpen, setIsOfflineSyncModalOpen] = useState(false);
  const [isGoogleSheetsOpen, setIsGoogleSheetsOpen] = useState(false);
  const [notification, setNotification] = useState<string | null>(null);

  // Offline and network synchronization hook
  const {
    isOnline,
    pendingCount,
    queue: offlineQueue,
    isSyncing,
    lastSyncTime,
    executeSync,
    clearSyncedHistory,
  } = useOfflineSync((syncedCount) => {
    showNotification(`Koneksi pulih! ${syncedCount} catatan rekaman lapangan berhasil disinkronkan.`);
  });

  // Active alarm count for reproduction cycle
  const estrusAlarmCount = useMemo(() => {
    return goats.filter((g) => {
      if (g.jenisKelamin !== 'Betina') return false;
      const pred = hitungPrediksiSiklusBirahi(g);
      return pred.isEligible && pred.isAlarmActive;
    }).length;
  }, [goats]);

  const showNotification = useCallback((msg: string) => {
    setNotification(msg);
    setTimeout(() => {
      setNotification((prev) => (prev === msg ? null : prev));
    }, 3000);
  }, []);

  const goatsRef = useRef<GoatRecord[]>(goats);
  useEffect(() => {
    goatsRef.current = goats;
  }, [goats]);

  // Persist goats on change
  const updateGoatsState = useCallback((updater: (prev: GoatRecord[]) => GoatRecord[]) => {
    setGoats((prev) => {
      const updated = updater(prev);
      goatsRef.current = updated;
      saveGoats(updated);
      return updated;
    });
  }, []);

  const applyRemoteGoats = useCallback((nextGoats: GoatRecord[]) => {
    goatsRef.current = nextGoats;
    setGoats(nextGoats);
    saveGoats(nextGoats);
    setSelectedGoatForDetail((prev) => (prev ? nextGoats.find((g) => g.id === prev.id) || null : null));
  }, []);

  const {
    isRealtimeConnected,
    connectedDevicesCount,
    serverVersion,
    reconcileWithServer,
  } = useRealtimeSync({
    isOnline,
    getPendingOps: getPendingOfflineOps,
    onMarkPendingSynced: (ids) => {
      markQueueIdsAsSynced(ids);
    },
    onApplyRemoteSnapshot: (remoteGoats) => {
      applyRemoteGoats(remoteGoats);
    },
    onApplyRemoteOperations: (ops, _version, summary) => {
      const merged = applyOperationsToGoats(goatsRef.current, ops);
      applyRemoteGoats(merged);
      showNotification(`Sinkronisasi real-time: ${summary}`);
    },
  });

  const commitRealtimeChange = useCallback(
    (
      queueMeta: {
        action: 'TAMBAH_TERNAK' | 'EDIT_TERNAK' | 'HAPUS_TERNAK' | 'TIMBANG_BOBOT' | 'CATAT_MEDIS' | 'CATAT_PAKAN' | 'CATAT_BIRAHI';
        nomorEartag: string;
        namaPeternak?: string;
        kelompokTernak?: KelompokTernak;
        deskripsi: string;
      },
      syncOp: SyncOperation
    ) => {
      const queueItem = addToOfflineQueue({
        ...queueMeta,
        syncOp,
      });
      broadcastLocalMutation([syncOp], queueMeta.deskripsi);

      if (navigator.onLine) {
        pushRealtimeOperations([syncOp])
          .then(() => {
            markQueueIdsAsSynced([queueItem.id]);
          })
          .catch(() => {
            // Kept in offline queue until reconnected
          });
      }
    },
    []
  );

  // Handlers
  const handleSaveGoat = (goatToSave: GoatRecord) => {
    const timestamp = new Date().toISOString();
    const normalizedGoat: GoatRecord = {
      ...goatToSave,
      updatedAt: goatToSave.updatedAt || timestamp,
    };

    const isExisting = goatsRef.current.some((g) => g.id === normalizedGoat.id);
    updateGoatsState((prev) => {
      const idx = prev.findIndex((g) => g.id === normalizedGoat.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = normalizedGoat;
        return next;
      }
      return [normalizedGoat, ...prev];
    });

    commitRealtimeChange(
      {
        action: isExisting ? 'EDIT_TERNAK' : 'TAMBAH_TERNAK',
        nomorEartag: normalizedGoat.nomorEartag,
        namaPeternak: normalizedGoat.namaPeternak,
        kelompokTernak: normalizedGoat.kelompokTernak,
        deskripsi: isExisting
          ? `Perbarui profil kambing #${normalizedGoat.nomorEartag} [${normalizedGoat.kelompokTernak === 'Bibit Kambing Terseleksi' ? 'Bibit Terseleksi' : 'Desa Sukamaju'}] (${normalizedGoat.bangsaTernak})`
          : `Registrasi ternak baru #${normalizedGoat.nomorEartag} [${normalizedGoat.kelompokTernak === 'Bibit Kambing Terseleksi' ? 'Bibit Terseleksi' : 'Desa Sukamaju'}] (${normalizedGoat.bangsaTernak})`,
      },
      {
        opId: createOpId(),
        type: 'UPSERT',
        goat: normalizedGoat,
        timestamp: normalizedGoat.updatedAt,
      }
    );

    if (selectedGoatForDetail && selectedGoatForDetail.id === normalizedGoat.id) {
      setSelectedGoatForDetail(normalizedGoat);
    }

    showNotification(
      !isOnline
        ? `[Tersimpan Lokal - ${normalizedGoat.kelompokTernak === 'Bibit Kambing Terseleksi' ? 'Bibit Terseleksi' : 'Desa Sukamaju'}] Data eartag #${normalizedGoat.nomorEartag} disimpan & siap disinkronkan saat online.`
        : `Data ternak eartag #${normalizedGoat.nomorEartag} (${normalizedGoat.kelompokTernak === 'Bibit Kambing Terseleksi' ? 'Bibit Terseleksi' : 'Desa Sukamaju'}) tersinkron real-time.`
    );
  };

  const handleDeleteGoat = (id: string) => {
    const target = goatsRef.current.find((g) => g.id === id);
    if (window.confirm('Apakah Anda yakin ingin menghapus data ternak ini dari sistem digital recording?')) {
      updateGoatsState((prev) => prev.filter((g) => g.id !== id));
      if (selectedGoatForDetail?.id === id) setSelectedGoatForDetail(null);

      if (target) {
        commitRealtimeChange(
          {
            action: 'HAPUS_TERNAK',
            nomorEartag: target.nomorEartag,
            namaPeternak: target.namaPeternak,
            kelompokTernak: target.kelompokTernak,
            deskripsi: `Penghapusan ternak #${target.nomorEartag}`,
          },
          {
            opId: createOpId(),
            type: 'DELETE',
            goatId: id,
            timestamp: new Date().toISOString(),
          }
        );
      }
      showNotification('Data ternak berhasil dihapus.');
    }
  };

  const handleToggleKelompok = (goatId: string) => {
    const target = goatsRef.current.find((g) => g.id === goatId);
    if (!target) return;
    const newKelompok: KelompokTernak =
      target.kelompokTernak === 'Bibit Kambing Terseleksi'
        ? 'Ternak Desa Sukamaju'
        : 'Bibit Kambing Terseleksi';
    const updatedGoat: GoatRecord = {
      ...target,
      kelompokTernak: newKelompok,
      updatedAt: new Date().toISOString(),
    };

    updateGoatsState((prev) => prev.map((g) => (g.id === goatId ? updatedGoat : g)));
    if (selectedGoatForDetail?.id === goatId) {
      setSelectedGoatForDetail(updatedGoat);
    }

    commitRealtimeChange(
      {
        action: 'EDIT_TERNAK',
        nomorEartag: updatedGoat.nomorEartag,
        namaPeternak: updatedGoat.namaPeternak,
        kelompokTernak: newKelompok,
        deskripsi: `Pindah kelompok #${updatedGoat.nomorEartag} ke ${newKelompok}`,
      },
      {
        opId: createOpId(),
        type: 'UPSERT',
        goat: updatedGoat,
        timestamp: updatedGoat.updatedAt,
      }
    );

    showNotification(
      `Ternak #${target.nomorEartag} dipindahkan ke ${
        newKelompok === 'Bibit Kambing Terseleksi'
          ? 'Kelompok 2: Bibit Terseleksi'
          : 'Kelompok 1: Ternak Desa Sukamaju'
      }`
    );
  };

  const handleMoveAllKelompok2ToKelompok1 = () => {
    const k2Count = goatsRef.current.filter((g) => g.kelompokTernak === 'Bibit Kambing Terseleksi').length;
    if (k2Count === 0) {
      showNotification(
        `Semua data (${goatsRef.current.length} ekor) saat ini sudah berada di Kelompok 1 (Ternak Desa Sukamaju). Kolom Kelompok 2 tetap aktif dan siap untuk pencatatan bibit baru.`
      );
      return;
    }
    const nowIso = new Date().toISOString();
    updateGoatsState((prev) =>
      prev.map((g) => ({
        ...g,
        kelompokTernak: 'Ternak Desa Sukamaju' as KelompokTernak,
        updatedAt: nowIso,
      }))
    );
    if (selectedGoatForDetail) {
      setSelectedGoatForDetail({
        ...selectedGoatForDetail,
        kelompokTernak: 'Ternak Desa Sukamaju',
        updatedAt: nowIso,
      });
    }

    commitRealtimeChange(
      {
        action: 'EDIT_TERNAK',
        nomorEartag: 'BATCH',
        namaPeternak: 'Semua Peternak',
        kelompokTernak: 'Ternak Desa Sukamaju',
        deskripsi: `Pindah ${k2Count} ekor dari Kelompok 2 ke Kelompok 1`,
      },
      {
        opId: createOpId(),
        type: 'BATCH_UPDATE_KELOMPOK',
        kelompokTernak: 'Ternak Desa Sukamaju',
        timestamp: nowIso,
      }
    );

    showNotification(
      `Berhasil memindahkan ${k2Count} ekor dari Kelompok 2 ke Kelompok 1 (Ternak Desa Sukamaju). Kolom Kelompok 2 tetap dipertahankan.`
    );
  };

  const handleSaveWeight = (
    goatId: string,
    newBobot: number,
    tanggal: string,
    catatan: string,
    pakanSaatTimbang?: string,
    lingkarDadaCm?: number,
    petugasPenimbang?: string
  ) => {
    const target = goatsRef.current.find((g) => g.id === goatId);
    if (!target) return;

    const newHistory = [
      ...(target.riwayatBobot || []),
      {
        id: `weight-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        tanggal,
        bobot: newBobot,
        catatan: catatan || 'Penimbangan berkala',
        pakanSaatTimbang,
        lingkarDadaCm,
        petugasPenimbang,
      },
    ];
    const updatedGoat: GoatRecord = {
      ...target,
      bobotBadan: newBobot,
      riwayatBobot: newHistory,
      updatedAt: new Date().toISOString(),
    };

    updateGoatsState((prev) => prev.map((g) => (g.id === goatId ? updatedGoat : g)));
    if (selectedGoatForDetail?.id === goatId) {
      setSelectedGoatForDetail(updatedGoat);
    }

    commitRealtimeChange(
      {
        action: 'TIMBANG_BOBOT',
        nomorEartag: target.nomorEartag,
        namaPeternak: target.namaPeternak,
        kelompokTernak: target.kelompokTernak,
        deskripsi: `Timbang cepat: ${newBobot} kg (${tanggal})`,
      },
      {
        opId: createOpId(),
        type: 'UPSERT',
        goat: updatedGoat,
        timestamp: updatedGoat.updatedAt,
      }
    );

    showNotification(`Penimbangan berkala dicatat: bobot diperbarui menjadi ${newBobot} kg.`);
  };

  const handleSaveWeightRecord = (
    goatId: string,
    record: RiwayatBobot,
    recordIndex?: number
  ) => {
    const target = goatsRef.current.find((g) => g.id === goatId);
    if (!target) return;

    const currentHistory = [...(target.riwayatBobot || [])];
    let newHistory: RiwayatBobot[];

    if (recordIndex !== undefined && recordIndex >= 0 && recordIndex < currentHistory.length) {
      newHistory = [...currentHistory];
      newHistory[recordIndex] = record;
    } else {
      newHistory = [...currentHistory, record];
    }

    const sorted = [...newHistory].sort(
      (a, b) => new Date(a.tanggal).getTime() - new Date(b.tanggal).getTime()
    );
    const latestWeight = sorted.length > 0 ? sorted[sorted.length - 1].bobot : target.bobotBadan;

    const updatedGoat: GoatRecord = {
      ...target,
      bobotBadan: latestWeight,
      riwayatBobot: newHistory,
      updatedAt: new Date().toISOString(),
    };

    updateGoatsState((prev) => prev.map((g) => (g.id === goatId ? updatedGoat : g)));
    if (selectedGoatForDetail?.id === goatId) {
      setSelectedGoatForDetail(updatedGoat);
    }

    commitRealtimeChange(
      {
        action: 'TIMBANG_BOBOT',
        nomorEartag: target.nomorEartag,
        namaPeternak: target.namaPeternak,
        kelompokTernak: target.kelompokTernak,
        deskripsi: `Riwayat bobot: ${record.bobot} kg (${record.tanggal})`,
      },
      {
        opId: createOpId(),
        type: 'UPSERT',
        goat: updatedGoat,
        timestamp: updatedGoat.updatedAt,
      }
    );

    showNotification(
      recordIndex !== undefined
        ? `Data penimbangan tanggal ${record.tanggal} (${record.bobot} kg) berhasil diperbarui.`
        : `Data penimbangan baru tanggal ${record.tanggal} (${record.bobot} kg) berhasil ditambahkan.`
    );
  };

  const handleDeleteWeightRecord = (goatId: string, recordIndex: number) => {
    const target = goatsRef.current.find((g) => g.id === goatId);
    if (!target) return;

    const currentHistory = [...(target.riwayatBobot || [])];
    const newHistory = currentHistory.filter((_, idx) => idx !== recordIndex);
    const sorted = [...newHistory].sort(
      (a, b) => new Date(a.tanggal).getTime() - new Date(b.tanggal).getTime()
    );
    const latestWeight = sorted.length > 0 ? sorted[sorted.length - 1].bobot : target.bobotBadan;

    const updatedGoat: GoatRecord = {
      ...target,
      bobotBadan: latestWeight,
      riwayatBobot: newHistory,
      updatedAt: new Date().toISOString(),
    };

    updateGoatsState((prev) => prev.map((g) => (g.id === goatId ? updatedGoat : g)));
    if (selectedGoatForDetail?.id === goatId) {
      setSelectedGoatForDetail(updatedGoat);
    }

    commitRealtimeChange(
      {
        action: 'TIMBANG_BOBOT',
        nomorEartag: target.nomorEartag,
        namaPeternak: target.namaPeternak,
        kelompokTernak: target.kelompokTernak,
        deskripsi: `Hapus riwayat bobot #${target.nomorEartag}`,
      },
      {
        opId: createOpId(),
        type: 'UPSERT',
        goat: updatedGoat,
        timestamp: updatedGoat.updatedAt,
      }
    );

    showNotification('Data penimbangan berhasil dihapus.');
  };

  const handleSaveHealthRecord = (
    goatId: string,
    record: CatatanKesehatan,
    newStatus: StatusKesehatanUtama
  ) => {
    const target = goatsRef.current.find((g) => g.id === goatId);
    if (!target) return;

    const newHistory = [...(target.riwayatKesehatan || []), record];
    const updatedGoat: GoatRecord = {
      ...target,
      statusKesehatan: newStatus,
      riwayatKesehatan: newHistory,
      updatedAt: new Date().toISOString(),
    };

    updateGoatsState((prev) => prev.map((g) => (g.id === goatId ? updatedGoat : g)));
    if (selectedGoatForDetail?.id === goatId) {
      setSelectedGoatForDetail(updatedGoat);
    }

    commitRealtimeChange(
      {
        action: 'CATAT_MEDIS',
        nomorEartag: target.nomorEartag,
        namaPeternak: target.namaPeternak,
        kelompokTernak: target.kelompokTernak,
        deskripsi: `Kesehatan: ${record.jenisPenyakit} - ${newStatus}`,
      },
      {
        opId: createOpId(),
        type: 'UPSERT',
        goat: updatedGoat,
        timestamp: updatedGoat.updatedAt,
      }
    );

    showNotification(`Pemeriksaan kesehatan (${record.jenisPenyakit}) berhasil dicatat.`);
  };

  const handleSaveFeedRecord = (goatId: string, record: CatatanPakanHarian) => {
    const target = goatsRef.current.find((g) => g.id === goatId);
    if (!target) return;

    const currentFeedHistory = target.riwayatPakanHarian || [];
    const existingIdx = currentFeedHistory.findIndex((f) => f.id === record.id);
    const newFeedHistory: CatatanPakanHarian[] =
      existingIdx >= 0
        ? currentFeedHistory.map((item, idx) => (idx === existingIdx ? record : item))
        : [...currentFeedHistory, record];

    const updatedGoat: GoatRecord = {
      ...target,
      riwayatPakanHarian: newFeedHistory,
      updatedAt: new Date().toISOString(),
    };

    updateGoatsState((prev) => prev.map((g) => (g.id === goatId ? updatedGoat : g)));
    if (selectedGoatForDetail?.id === goatId) {
      setSelectedGoatForDetail(updatedGoat);
    }

    const feedDesc = record.jenisHijauan
      ? `${record.jenisHijauan} (${record.takaranHijauanKg} kg) + ${record.jenisKonsentrat} (${record.takaranKonsentratKg} kg)`
      : `Pakan harian ${record.tanggal}`;

    commitRealtimeChange(
      {
        action: 'CATAT_PAKAN',
        nomorEartag: target.nomorEartag,
        namaPeternak: target.namaPeternak,
        kelompokTernak: target.kelompokTernak,
        deskripsi: feedDesc,
      },
      {
        opId: createOpId(),
        type: 'UPSERT',
        goat: updatedGoat,
        timestamp: updatedGoat.updatedAt,
      }
    );

    showNotification(`Catatan pakan harian tanggal ${record.tanggal} berhasil disimpan.`);
  };

  const handleDeleteFeedRecord = (goatId: string, recordId: string) => {
    const target = goatsRef.current.find((g) => g.id === goatId);
    if (!target) return;

    const newFeedHistory = (target.riwayatPakanHarian || []).filter((f) => f.id !== recordId);
    const updatedGoat: GoatRecord = {
      ...target,
      riwayatPakanHarian: newFeedHistory,
      updatedAt: new Date().toISOString(),
    };

    updateGoatsState((prev) => prev.map((g) => (g.id === goatId ? updatedGoat : g)));
    if (selectedGoatForDetail?.id === goatId) {
      setSelectedGoatForDetail(updatedGoat);
    }

    commitRealtimeChange(
      {
        action: 'CATAT_PAKAN',
        nomorEartag: target.nomorEartag,
        namaPeternak: target.namaPeternak,
        kelompokTernak: target.kelompokTernak,
        deskripsi: `Hapus catatan pakan #${target.nomorEartag}`,
      },
      {
        opId: createOpId(),
        type: 'UPSERT',
        goat: updatedGoat,
        timestamp: updatedGoat.updatedAt,
      }
    );

    showNotification('Catatan pakan harian berhasil dihapus.');
  };

  const handleResetData = () => {
    if (
      window.confirm(
        'Muat ulang dataset awal dari registrasi lapangan Sukamaju? Perubahan lokal akan dikembalikan.'
      )
    ) {
      const reset = resetToInitialData();
      goatsRef.current = reset;
      setGoats(reset);
      setSelectedGoatForDetail(null);

      commitRealtimeChange(
        {
          action: 'EDIT_TERNAK',
          nomorEartag: 'RESET',
          namaPeternak: 'Semua Peternak',
          deskripsi: `Reset dataset awal (${reset.length} ekor)`,
        },
        {
          opId: createOpId(),
          type: 'REPLACE_ALL',
          goats: reset,
          timestamp: new Date().toISOString(),
        }
      );

      showNotification('Dataset berhasil dimuat ulang sesuai data lapangan asli.');
    }
  };

  const handleExportCsv = () => {
    exportGoatsToCSV(goats);
    showNotification('Data recording kambing berhasil diexport ke CSV.');
  };

  const handleImportGoatsFromSheets = (importedGoats: GoatRecord[]) => {
    updateGoatsState(() => importedGoats);
    setSelectedGoatForDetail(null);

    commitRealtimeChange(
      {
        action: 'TAMBAH_TERNAK',
        nomorEartag: 'IMPORT',
        namaPeternak: 'Google Sheets',
        deskripsi: `Impor ${importedGoats.length} ekor dari Google Sheets`,
      },
      {
        opId: createOpId(),
        type: 'REPLACE_ALL',
        goats: importedGoats,
        timestamp: new Date().toISOString(),
      }
    );

    showNotification(`Berhasil mengimpor ${importedGoats.length} data kambing & disinkronkan real-time.`);
  };

  const handleQuickFilter = (type: string, value: string) => {
    setActiveTab('data');
    if (type === 'all') {
      setFilterOptions({
        searchQuery: '',
        peternak: '',
        lokasi: '',
        bangsa: '',
        jenisKelamin: '',
        umur: '',
        statusKesehatan: '',
        statusBirahi: '',
        kelompokTernak: 'all',
      });
    } else {
      setFilterOptions((prev) => ({
        ...prev,
        [type]: value,
      }));
    }
  };

  // Existing farmers and locations for forms
  const existingPeternak = useMemo(() => {
    return Array.from(new Set(goats.map((g) => g.namaPeternak.trim()).filter(Boolean))).sort();
  }, [goats]);

  const existingLokasi = useMemo(() => {
    return Array.from(new Set(goats.map((g) => g.lokasi.trim()).filter(Boolean))).sort();
  }, [goats]);

  return (
    <div className="min-h-screen bg-slate-100/70 text-slate-900 font-sans pb-16 sm:pb-8 flex flex-col">
      
      {/* Top Navigation */}
      <Navbar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        onOpenRfidScanner={() => setIsRfidScannerOpen(true)}
        onOpenAddModal={() => {
          setGoatToEdit(null);
          setNewRfidPrefill('');
          setFormDefaultKelompok(
            filterOptions.kelompokTernak === 'Bibit Kambing Terseleksi'
              ? 'Bibit Kambing Terseleksi'
              : 'Ternak Desa Sukamaju'
          );
          setIsGoatFormOpen(true);
        }}
        onExportCsv={handleExportCsv}
        onResetData={handleResetData}
        onOpenGoogleSheets={() => setIsGoogleSheetsOpen(true)}
        onOpenEstrusAlarmCenter={() => setIsEstrusAlarmCenterOpen(true)}
        estrusAlarmCount={estrusAlarmCount}
        totalGoats={goats.length}
        isOnline={isOnline}
        isRealtimeConnected={isRealtimeConnected}
        connectedDevicesCount={connectedDevicesCount}
        pendingSyncCount={pendingCount}
        isSyncing={isSyncing}
        onOpenOfflineSyncModal={() => setIsOfflineSyncModalOpen(true)}
      />

      {/* Notification Toast */}
      {notification && (
        <div className="fixed top-20 right-4 z-50 bg-emerald-900 text-white text-xs sm:text-sm font-semibold px-4 py-2.5 rounded-2xl shadow-xl border border-emerald-700 animate-fade-in flex items-center gap-2">
          <span>✓</span>
          <span>{notification}</span>
        </div>
      )}

      {/* Main Container */}
      <main className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6 flex-1 w-full">
        
        {/* Top KPI Metrics */}
        <DashboardStats 
          goats={goats} 
          onSelectQuickFilter={handleQuickFilter}
          onOpenEstrusAlarmCenter={() => setIsEstrusAlarmCenterOpen(true)} 
        />

        {/* View Switcher: Data Table vs Analytics */}
        {activeTab === 'data' ? (
          <GoatTable
            goats={goats}
            filterOptions={filterOptions}
            setFilterOptions={setFilterOptions}
            onSelectGoat={(g) => setSelectedGoatForDetail(g)}
            onEditGoat={(g) => {
              setGoatToEdit(g);
              setFormDefaultKelompok(g.kelompokTernak || 'Ternak Desa Sukamaju');
              setIsGoatFormOpen(true);
            }}
            onDeleteGoat={handleDeleteGoat}
            onOpenQuickWeight={(g) => setGoatForQuickWeight(g)}
            onOpenQuickHealth={(g) => setGoatForQuickHealth(g)}
            onOpenFeedRecord={(g) => setGoatForQuickFeed(g)}
            onOpenEstrusRecord={(g) => setGoatForEstrusRecord(g)}
            onOpenAddModalWithKelompok={(kelompok) => {
              setGoatToEdit(null);
              setNewRfidPrefill('');
              setFormDefaultKelompok(kelompok);
              setIsGoatFormOpen(true);
            }}
            onToggleKelompok={handleToggleKelompok}
            onMoveAllKelompok2ToKelompok1={handleMoveAllKelompok2ToKelompok1}
          />
        ) : (
          <AnalyticsView
            goats={goats}
            onFilterByBangsa={(b) => {
              handleQuickFilter('bangsa', b);
            }}
            onFilterByPeternak={(p) => {
              handleQuickFilter('peternak', p);
            }}
          />
        )}

      </main>

      {/* Floating Action Button for Mobile Field Recording */}
      <div className="fixed right-4 bottom-5 sm:hidden z-40 flex flex-col gap-2.5">
        <button
          onClick={() => setIsRfidScannerOpen(true)}
          className="w-14 h-14 rounded-full bg-amber-500 text-slate-950 font-black flex items-center justify-center shadow-xl border-2 border-white active:scale-95 transition-transform"
          title="Scan RFID Lapangan"
        >
          <Radio className="w-6 h-6" />
        </button>
      </div>

      {/* Modals */}
      <RfidScannerModal
        isOpen={isRfidScannerOpen}
        onClose={() => setIsRfidScannerOpen(false)}
        goats={goats}
        onSelectGoat={(g) => {
          setSelectedGoatForDetail(g);
        }}
        onOpenQuickWeight={(g) => {
          setGoatForQuickWeight(g);
        }}
        onOpenQuickHealth={(g) => {
          setGoatForQuickHealth(g);
        }}
        onOpenFeedRecord={(g) => {
          setGoatForQuickFeed(g);
        }}
        onOpenEstrusRecord={(g) => {
          setGoatForEstrusRecord(g);
        }}
        onRegisterNewRfid={(rfid) => {
          setGoatToEdit(null);
          setNewRfidPrefill(rfid);
          setIsGoatFormOpen(true);
        }}
      />

      {selectedGoatForDetail && (
        <GoatDetailModal
          goat={selectedGoatForDetail}
          onClose={() => setSelectedGoatForDetail(null)}
          onOpenQuickWeight={(g) => {
            setGoatForQuickWeight(g);
          }}
          onOpenQuickHealth={(g) => {
            setGoatForQuickHealth(g);
          }}
          onOpenFeedRecord={(g) => {
            setGoatForQuickFeed(g);
          }}
          onOpenEstrusRecord={(g) => {
            setGoatForEstrusRecord(g);
          }}
          onEditGoat={(g) => {
            setGoatToEdit(g);
            setIsGoatFormOpen(true);
          }}
          onToggleKelompok={handleToggleKelompok}
          onSaveWeightRecord={handleSaveWeightRecord}
          onDeleteWeightRecord={handleDeleteWeightRecord}
        />
      )}

      {goatForEstrusRecord && (
        <EstrusRecordModal
          goat={goatForEstrusRecord}
          onClose={() => setGoatForEstrusRecord(null)}
          onSave={(updatedGoat) => {
            const normalizedGoat: GoatRecord = {
              ...updatedGoat,
              updatedAt: updatedGoat.updatedAt || new Date().toISOString(),
            };
            updateGoatsState((prev) =>
              prev.map((g) => (g.id === normalizedGoat.id ? normalizedGoat : g))
            );
            if (selectedGoatForDetail?.id === normalizedGoat.id) {
              setSelectedGoatForDetail(normalizedGoat);
            }
            commitRealtimeChange(
              {
                action: 'CATAT_BIRAHI',
                nomorEartag: normalizedGoat.nomorEartag,
                namaPeternak: normalizedGoat.namaPeternak,
                kelompokTernak: normalizedGoat.kelompokTernak,
                deskripsi: `Siklus birahi: ${normalizedGoat.statusReproduksi || 'Observasi'} (${normalizedGoat.tanggalBirahiTerakhir || 'Tercatat'})`,
              },
              {
                opId: createOpId(),
                type: 'UPSERT',
                goat: normalizedGoat,
                timestamp: normalizedGoat.updatedAt,
              }
            );
            setGoatForEstrusRecord(null);
            showNotification(`Siklus birahi kambing #${normalizedGoat.nomorEartag} berhasil disimpan.`);
          }}
        />
      )}

      <EstrusAlarmCenterModal
        isOpen={isEstrusAlarmCenterOpen}
        onClose={() => setIsEstrusAlarmCenterOpen(false)}
        goats={goats}
        onSelectGoat={(g) => {
          setSelectedGoatForDetail(g);
          setIsEstrusAlarmCenterOpen(false);
        }}
        onOpenRecordEstrus={(g) => {
          setIsEstrusAlarmCenterOpen(false);
          setGoatForEstrusRecord(g);
        }}
      />

      <GoatFormModal
        isOpen={isGoatFormOpen}
        onClose={() => {
          setIsGoatFormOpen(false);
          setGoatToEdit(null);
          setNewRfidPrefill('');
        }}
        onSave={handleSaveGoat}
        initialGoat={goatToEdit}
        existingPeternak={existingPeternak}
        existingLokasi={existingLokasi}
        initialRfidPrefill={newRfidPrefill}
        defaultKelompok={formDefaultKelompok}
      />

      <HealthRecordModal
        goat={goatForQuickHealth}
        onClose={() => setGoatForQuickHealth(null)}
        onSaveHealthRecord={handleSaveHealthRecord}
      />

      <WeightRecordModal
        goat={goatForQuickWeight}
        onClose={() => setGoatForQuickWeight(null)}
        onSaveWeight={handleSaveWeight}
        onSaveFeedRecord={handleSaveFeedRecord}
      />

      <FeedRecordModal
        goat={goatForQuickFeed}
        onClose={() => setGoatForQuickFeed(null)}
        onSaveFeedRecord={handleSaveFeedRecord}
        onDeleteFeedRecord={handleDeleteFeedRecord}
      />

      <GoogleSheetsModal
        isOpen={isGoogleSheetsOpen}
        onClose={() => setIsGoogleSheetsOpen(false)}
        goats={goats}
        onImportSuccess={handleImportGoatsFromSheets}
        onNotification={showNotification}
      />

      {/* Floating Offline Sync Status Indicator */}
      <OfflineSyncIndicator
        isOnline={isOnline}
        isRealtimeConnected={isRealtimeConnected}
        connectedDevicesCount={connectedDevicesCount}
        pendingCount={pendingCount}
        isSyncing={isSyncing}
        onOpenModal={() => setIsOfflineSyncModalOpen(true)}
        variant="floating"
      />

      {/* Offline Sync & Cache Center Modal */}
      <OfflineSyncModal
        isOpen={isOfflineSyncModalOpen}
        onClose={() => setIsOfflineSyncModalOpen(false)}
        isOnline={isOnline}
        isRealtimeConnected={isRealtimeConnected}
        connectedDevicesCount={connectedDevicesCount}
        serverVersion={serverVersion}
        pendingCount={pendingCount}
        queue={offlineQueue}
        isSyncing={isSyncing}
        lastSyncTime={lastSyncTime}
        onSyncNow={executeSync}
        onForceReconcile={() => {
          reconcileWithServer(true);
          showNotification('Menarik data real-time terbaru dari digikambing.ai.studio...');
        }}
        onClearHistory={clearSyncedHistory}
      />

    </div>
  );
}
