import type * as fs from 'fs';

/**
 * Windows fallback fixture for `lib/download.ts` (`openDownloadDestStream`).
 *
 * On POSIX the shared downloader uses O_NOFOLLOW and these three automocked
 * methods are unused. On Windows (no O_NOFOLLOW) it calls `lstatSync` +
 * `fstatSync` and checks `isFile()` / `dev` / `ino`; `jest.mock('fs')` leaves
 * them undefined, masking real Bearer/redirect/checksum assertions behind a
 * TypeError. Install a consistent Stats-like regular-file snapshot so the
 * Windows fallback is faithfully exercised and real assertions stay live.
 */
export function mockDownloadDestFs(mockFs: jest.Mocked<typeof fs>): void {
  const regularFileStat = {
    isFile: () => true,
    isSymbolicLink: () => false,
    dev: 1,
    ino: 1,
  };
  (mockFs.openSync as jest.Mock).mockReturnValue(3);
  (mockFs.lstatSync as jest.Mock).mockReturnValue(regularFileStat);
  (mockFs.fstatSync as jest.Mock).mockReturnValue(regularFileStat);
}

/** Restore fs automock defaults so the Stats-like fixture never leaks across describes. */
export function resetDownloadDestFsMock(
  mockFs: jest.Mocked<typeof fs>,
  restoreLstatDefault = false,
): void {
  (mockFs.openSync as jest.Mock).mockReset();
  (mockFs.fstatSync as jest.Mock).mockReset();
  (mockFs.lstatSync as jest.Mock).mockReset();
  if (restoreLstatDefault) {
    (mockFs.lstatSync as jest.Mock).mockReturnValue({ isSymbolicLink: () => false } as any);
  }
}
