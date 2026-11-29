/**
 * fork.selftest.ts 的 electron 桩：仅用于 esbuild + node 的本地落盘自检。
 * 打包时 --external:electron，运行时把本文件复制为 NODE_PATH 下的 electron/index.js。
 */
const noop = () => {};
const app = {
  getPath: () => '/tmp/fork-selftest-userdata',
  getName: () => 'fork-selftest',
  getVersion: () => '1.0.0',
  getLocale: () => 'zh-CN',
  whenReady: () => Promise.resolve(),
  on: noop, once: noop, quit: noop, isPackaged: false,
};
module.exports = {
  app,
  ipcMain: { on: noop, once: noop, handle: noop, removeHandler: noop, removeAllListeners: noop },
  contextBridge: { exposeInMainWorld: noop },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s, 'utf8'),
    decryptString: (b) => Buffer.from(b).toString('utf8'),
  },
  BrowserWindow: class { static getAllWindows() { return []; } },
  shell: { openExternal: async () => {}, openPath: async () => '' },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  Menu: { buildFromTemplate: () => ({ popup: noop }), setApplicationMenu: noop },
  Tray: class { setContextMenu = noop; setToolTip = noop; on = noop; destroy = noop },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 720 } }) },
  clipboard: { readText: () => '', writeText: noop },
  powerMonitor: { on: noop },
};
