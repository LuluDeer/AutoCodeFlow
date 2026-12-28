import { useCallback, useEffect, useState } from 'react';

export type TableDensity = 'compact' | 'default' | 'comfortable';
export type AntdTableSize = 'small' | 'middle' | 'large';

export const DEFAULT_TABLE_DENSITY: TableDensity = 'default';

export const TABLE_DENSITY_VALUES: readonly TableDensity[] = [
  'compact',
  'default',
  'comfortable',
] as const;

export const TABLE_DENSITY_TO_SIZE: Record<TableDensity, AntdTableSize> = {
  compact: 'small',
  default: 'middle',
  comfortable: 'large',
};

export const TABLE_DENSITY_CLASS: Record<TableDensity, string> = {
  compact: 'acf-table-density--compact',
  default: 'acf-table-density--default',
  comfortable: 'acf-table-density--comfortable',
};

export function normalizeTableDensity(raw: unknown): TableDensity {
  if (raw === 'compact' || raw === 'default' || raw === 'comfortable') {
    return raw;
  }
  return DEFAULT_TABLE_DENSITY;
}

export function loadTableDensity(storageKey: string): TableDensity {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return DEFAULT_TABLE_DENSITY;
    }
    return normalizeTableDensity(window.localStorage.getItem(storageKey));
  } catch {
    return DEFAULT_TABLE_DENSITY;
  }
}

export function saveTableDensity(storageKey: string, density: TableDensity): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(storageKey, density);
  } catch {
    // Ignore storage quota or private-mode errors cleanly.
  }
}

export interface UseTableDensityResult {
  density: TableDensity;
  setDensity: (next: TableDensity) => void;
  tableSize: AntdTableSize;
  densityClassName: string;
}

/**
 * Persisted 3-step table row density hook (`compact | default | comfortable`).
 * Defaults to `'default'` (`size="middle"`) so existing table specs stay unchanged.
 */
export function useTableDensity(storageKey: string): UseTableDensityResult {
  const [density, setDensityState] = useState<TableDensity>(() => loadTableDensity(storageKey));

  useEffect(() => {
    setDensityState(loadTableDensity(storageKey));
  }, [storageKey]);

  const setDensity = useCallback(
    (next: TableDensity) => {
      const normalized = normalizeTableDensity(next);
      setDensityState(normalized);
      saveTableDensity(storageKey, normalized);
    },
    [storageKey],
  );

  return {
    density,
    setDensity,
    tableSize: TABLE_DENSITY_TO_SIZE[density],
    densityClassName: TABLE_DENSITY_CLASS[density],
  };
}
