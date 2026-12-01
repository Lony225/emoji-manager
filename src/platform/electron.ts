import type { EmojiBridge } from '../../electron/bridge-types';
import type { Platform } from './types';

export function createElectronPlatform(bridge: EmojiBridge): Platform {
  return {
    kind: 'electron',
    os: bridge.os,
    arch: bridge.arch,
    windowRole: bridge.windowRole,
    capabilities: {
      copyImage: true,
      copyFile: bridge.os === 'windows' || bridge.os === 'mac',
      share: false,
      revealInFolder: true,
      changeLibraryDir: true,
      corsRestricted: false,
      desktop: true,
      multiFolderPick: true,
      memeTemplates: true,
      lanSync: true,
      installUpdates: bridge.installUpdates,
      sitePublish: true,
    },
    defaultPackSource: bridge.defaultPackSource,
    e2e: bridge.e2e,
    async init() {},
    readText: (rel) => bridge.readText(rel),
    writeText: (rel, text) => bridge.writeText(rel, text),
    readBytes: (rel) => bridge.readBytes(rel),
    writeBytes: (rel, bytes) => bridge.writeBytes(rel, bytes),
    remove: (rel) => bridge.remove(rel),
    rename: (from, to) => bridge.rename(from, to),
    exists: (rel) => bridge.exists(rel),
    fileUrlSync: (rel) => stickerUrl(rel),
    fileUrl: async (rel) => stickerUrl(rel),
    fetchText: (url, timeoutMs = 30000) => bridge.fetchText(url, timeoutMs),
    download: (url, rel, timeoutMs = 60000) => bridge.download(url, rel, timeoutMs),
    bundledPack: () => bridge.bundledPack(),
    copyBundled: (hash, rel) => bridge.copyBundled(hash, rel),
    relinkBundled: (hash, rel) => bridge.relinkBundled(hash, rel),
    fetchBytes: (url, timeoutMs = 20000) => bridge.fetchBytes(url, timeoutMs),
    siteRequest: (req) => bridge.siteRequest(req),
    siteUpload: (req) => bridge.siteUpload(req),
    copyImagePng: (png) => bridge.copyImagePng(png),
    async triggerPaste() {
      await bridge.paste();
      return true;
    },
    copyFile: (rel) => bridge.copyFile(rel),
    copyFiles: (rels) => bridge.copyFiles(rels),
    copyFileBytes: (name, bytes) => bridge.copyFileBytes(name, bytes),
    saveFile: (name, bytes) => bridge.saveFile(name, bytes),
    async pickFolders() {
      const r = await bridge.pickFolders();
      if (!r) return null;
      return {
        parentName: r.parentName,
        folders: r.folders.map((f) => ({
          name: f.name,
          files: f.files.map((e) => ({ name: e.name, rel: e.rel, size: e.size, read: () => bridge.readPicked(r.token, e.path) })),
        })),
      };
    },
    async share() {
      throw new Error('桌面端不支持系统分享');
    },
    async shareMany() {
      throw new Error('桌面端不支持系统分享');
    },
    async readClipboard() {
      return null;
    },
    onReceivedFiles() {},
    onBack() {},
    revealInFolder: (rel) => bridge.revealInFolder(rel),
    openExternal: (url) => bridge.openExternal(url),
    getLibraryPath: () => bridge.getLibraryPath(),
    chooseLibraryDir: () => bridge.chooseLibraryDir(),
    openLibraryDir: () => bridge.openLibraryDir(),
    relaunch: () => bridge.relaunch(),
    onBeforeQuit: (cb) => bridge.onBeforeQuit(cb),
    onDeepLink: (cb) => bridge.onDeepLink(cb),
    takePendingDeepLink: () => bridge.takePendingDeepLink(),

    getUsage: () => bridge.getUsage(),
    recordUsage: (id) => bridge.recordUsage(id),
    onUsageChanged: (cb) => bridge.onUsageChanged(cb),

    onLibraryChanged: (cb) => bridge.onLibraryChanged(cb),
    onFloatShown: (cb) => bridge.onFloatShown(cb),
    showFloat: () => bridge.showFloat(),
    hideFloat: () => bridge.hideFloat(),
    showMain: () => bridge.showMain(),
    applyDesktopSettings: (s) => bridge.applyDesktopSettings(s),
    getLaunchAtLogin: () => bridge.getLaunchAtLogin(),
    setLaunchAtLogin: (on) => bridge.setLaunchAtLogin(on),
    setWindowBackground: (color) => bridge.setWindowBackground(color),

    memeStatus: () => bridge.memeStatus(),
    memeList: () => bridge.memeList(),
    memePreview: (key, options) => bridge.memePreview(key, options ?? {}),
    memeGenerate: (key, images, texts, options) => bridge.memeGenerate(key, images, texts, options),
    memeDownloadFonts: () => bridge.memeDownloadFonts(),
    onMemeProgress: (cb) => bridge.onMemeProgress(cb),

    updateState: () => bridge.updateState(),
    updateDownload: (req) => bridge.updateDownload(req),
    updateCancel: () => bridge.updateCancel(),
    updateInstall: () => bridge.updateInstall(),
    onUpdateState: (cb) => bridge.onUpdateState(cb),

    lanStart: (config) => bridge.lanStart(config),
    lanStop: () => bridge.lanStop(),
    lanConfigure: (config) => bridge.lanConfigure(config),
    lanDefaultName: () => bridge.lanDefaultName(),
    onLanDevices: (cb) => bridge.onLanDevices(cb),
    onLanRequest: (cb) => bridge.onLanRequest(cb),
    lanRequest: (target, token, path, body, timeoutMs) => bridge.lanRequest(target, token, path, body, timeoutMs),
    lanUpload: (target, token, path, rel) => bridge.lanUpload(target, token, path, rel),
    lanDownload: (target, token, path, rel) => bridge.lanDownload(target, token, path, rel),
  };
}

function stickerUrl(rel: string): string {
  // sticker://library/<rel>，由主进程的协议处理器提供文件
  return 'sticker://library/' + rel.split('/').map(encodeURIComponent).join('/');
}
