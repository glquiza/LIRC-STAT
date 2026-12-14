import { SupabaseClient } from '@supabase/supabase-js';
import { UserProfile } from '../types/lirc';
import {
  fetchAllLoginDirectoryRows,
  invalidateLoginDirectoryCache,
} from './supabasePagination';

const SETTINGS_DIRECTORY_FILTER = {
  select: 'id,username,full_name,staff_code,shift_schedule',
  orFilter:
    'username.eq.inst_settings_registry,full_name.eq.INSTITUTIONAL_SETTINGS_REGISTRY,staff_code.eq.INST_SETTINGS',
};

export interface InstitutionalSettings {
  institutionName: string;
  departmentName: string;
  totalStudentPopulation: number;
  totalFacultyPopulation: number;
  semester: string;
  schoolYear: string;
  defaultPreparedByPosition: string;
  notedByName: string;
  notedByPosition: string;
  updatedAt?: string;
  updatedBy?: string;
}

export const INSTITUTIONAL_SETTINGS_STORAGE_KEY = 'lirc_institutional_settings_v1';
export const INSTITUTIONAL_SETTINGS_BROADCAST_CHANNEL = 'lirc_institutional_settings_realtime';
export const INST_REGISTRY_USERNAME = 'inst_settings_registry';
export const INST_REGISTRY_FULL_NAME = 'INSTITUTIONAL_SETTINGS_REGISTRY';
export const INST_REGISTRY_STAFF_CODE = 'INST_SETTINGS';

export function getDefaultSchoolYear(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  // Academic year typically runs Aug–Jul
  return m >= 6 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
}

export function getDefaultInstitutionalSettings(): InstitutionalSettings {
  return {
    institutionName: 'COR JESU COLLEGE, INC.',
    departmentName: 'Learning and Information Resource Center',
    totalStudentPopulation: 0,
    totalFacultyPopulation: 0,
    semester: 'First Semester',
    schoolYear: getDefaultSchoolYear(),
    defaultPreparedByPosition: "Readers' Services Librarian",
    notedByName: '',
    notedByPosition: 'LIRC Director',
  };
}

export function getInstitutionalSettingsFromCache(): InstitutionalSettings {
  const defaults = getDefaultInstitutionalSettings();
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = localStorage.getItem(INSTITUTIONAL_SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return {
          ...defaults,
          ...parsed,
          totalStudentPopulation: Math.max(0, Math.round(Number(parsed.totalStudentPopulation) || 0)),
          totalFacultyPopulation: Math.max(0, Math.round(Number(parsed.totalFacultyPopulation) || 0)),
        };
      }
    }
  } catch {
    // ignore corrupted cache
  }
  return defaults;
}

export function syncInstitutionalSettingsLocalStorage(settings: InstitutionalSettings): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(INSTITUTIONAL_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}

export function broadcastInstitutionalSettingsChange(settings: InstitutionalSettings): void {
  if (typeof window === 'undefined') return;
  try {
    const bc = new BroadcastChannel(INSTITUTIONAL_SETTINGS_BROADCAST_CHANNEL);
    bc.postMessage({ type: 'UPDATE', settings, timestamp: Date.now() });
    bc.close();
  } catch {
    // ignore if unsupported
  }
}

export function subscribeToInstitutionalSettingsChanges(
  onUpdate: (settings: InstitutionalSettings) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel(INSTITUTIONAL_SETTINGS_BROADCAST_CHANNEL);
    bc.onmessage = (event) => {
      if (event.data?.settings) {
        syncInstitutionalSettingsLocalStorage(event.data.settings);
        onUpdate(event.data.settings);
      }
    };
  } catch {
    // ignore
  }

  const handleStorage = (e: StorageEvent) => {
    if (e.key === INSTITUTIONAL_SETTINGS_STORAGE_KEY) {
      onUpdate(getInstitutionalSettingsFromCache());
    }
  };
  window.addEventListener('storage', handleStorage);

  return () => {
    try {
      bc?.close();
    } catch {
      // ignore
    }
    window.removeEventListener('storage', handleStorage);
  };
}

/**
 * Fetches Institutional & Population settings from Supabase carrier registry, falling back to local cache.
 */
export async function fetchInstitutionalSettings(
  supabase: SupabaseClient
): Promise<InstitutionalSettings> {
  const cached = getInstitutionalSettingsFromCache();
  try {
    const { rows: dirData, error } = await fetchAllLoginDirectoryRows(supabase, 8000, {
      ...SETTINGS_DIRECTORY_FILTER,
      dedupMs: 5000,
    });
    if (!error && Array.isArray(dirData)) {
      const row = dirData.find(
        (r: any) =>
          r.username === INST_REGISTRY_USERNAME ||
          r.full_name === INST_REGISTRY_FULL_NAME ||
          r.staff_code === INST_REGISTRY_STAFF_CODE
      );
      if (row && row.shift_schedule) {
        const parsed = JSON.parse(row.shift_schedule);
        if (parsed && typeof parsed === 'object') {
          const merged: InstitutionalSettings = {
            ...getDefaultInstitutionalSettings(),
            ...parsed,
            totalStudentPopulation: Math.max(
              0,
              Math.round(Number(parsed.totalStudentPopulation) || 0)
            ),
            totalFacultyPopulation: Math.max(
              0,
              Math.round(Number(parsed.totalFacultyPopulation) || 0)
            ),
          };
          syncInstitutionalSettingsLocalStorage(merged);
          return merged;
        }
      }
    }
  } catch {
    // fallback to cache
  }
  return cached;
}

/**
 * Persists Institutional & Population settings to localStorage, BroadcastChannel, and Supabase carrier registry.
 */
export async function saveInstitutionalSettings(
  supabase: SupabaseClient,
  partial: Partial<InstitutionalSettings>,
  actor?: UserProfile
): Promise<InstitutionalSettings> {
  const current = getInstitutionalSettingsFromCache();
  const now = new Date().toISOString();
  const next: InstitutionalSettings = {
    ...current,
    ...partial,
    institutionName: (partial.institutionName ?? current.institutionName).trim() || 'COR JESU COLLEGE, INC.',
    departmentName:
      (partial.departmentName ?? current.departmentName).trim() ||
      'Learning and Information Resource Center',
    totalStudentPopulation: Math.max(
      0,
      Math.round(Number(partial.totalStudentPopulation ?? current.totalStudentPopulation) || 0)
    ),
    totalFacultyPopulation: Math.max(
      0,
      Math.round(Number(partial.totalFacultyPopulation ?? current.totalFacultyPopulation) || 0)
    ),
    semester: (partial.semester ?? current.semester).trim() || 'First Semester',
    schoolYear: (partial.schoolYear ?? current.schoolYear).trim() || getDefaultSchoolYear(),
    defaultPreparedByPosition:
      (partial.defaultPreparedByPosition ?? current.defaultPreparedByPosition).trim() ||
      "Readers' Services Librarian",
    notedByName: (partial.notedByName ?? current.notedByName).trim(),
    notedByPosition: (partial.notedByPosition ?? current.notedByPosition).trim() || 'LIRC Director',
    updatedAt: now,
    updatedBy: actor?.full_name || current.updatedBy || 'Librarian',
  };

  syncInstitutionalSettingsLocalStorage(next);
  broadcastInstitutionalSettingsChange(next);

  try {
    const payload = JSON.stringify(next);
    invalidateLoginDirectoryCache('inst_settings_registry');
    const { rows: dirData } = await fetchAllLoginDirectoryRows(supabase, 8000, {
      ...SETTINGS_DIRECTORY_FILTER,
      forceFresh: true,
    });
    const registryRow = Array.isArray(dirData)
      ? dirData.find(
          (r: any) =>
            r.username === INST_REGISTRY_USERNAME ||
            r.full_name === INST_REGISTRY_FULL_NAME ||
            r.staff_code === INST_REGISTRY_STAFF_CODE
        )
      : null;

    if (registryRow) {
      await supabase.rpc('admin_update_staff_account', {
        p_user_id: registryRow.id,
        p_full_name: INST_REGISTRY_FULL_NAME,
        p_username: INST_REGISTRY_USERNAME,
        p_staff_code: INST_REGISTRY_STAFF_CODE,
        p_role: 'student_assistant',
        p_assigned_area_id: null,
        p_shift_schedule: payload,
        p_is_active: false,
        p_new_password: null,
      });
    } else {
      await supabase.rpc('admin_create_staff_account', {
        p_full_name: INST_REGISTRY_FULL_NAME,
        p_username: INST_REGISTRY_USERNAME,
        p_staff_code: INST_REGISTRY_STAFF_CODE,
        p_role: 'student_assistant',
        p_assigned_area_id: null,
        p_shift_schedule: payload,
        p_password: `InstReg_${Date.now()}!`,
        p_is_active: false,
      });
    }
  } catch (err) {
    console.warn('Could not sync institutional settings to cloud carrier, cached locally:', err);
  }

  return next;
}
