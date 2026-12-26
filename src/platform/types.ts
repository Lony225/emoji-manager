import type { QqImage, QqSource } from '../core/qq';

export interface PickedFile {
  name: string;
  bytes: Uint8Array;
}

/** 文件夹里的一个文件；rel 是相对所选文件夹根的路径（不含文件夹自己的名字），用 / 分隔 */
export interface FolderFile {
  name: string;
  rel: string;
  size: number;
  read: () => Promise<Uint8Array>;
}

export interface PickedFolder {
  name: string;
  files: FolderFile[];
}

export interface PickedFolders {
  folders: PickedFolder[];
  /** 所选文件夹共同的上级目录名（用作“新建一级分类”的默认名） */
  parentName?: string;
}

/** 从系统剪贴板或其他应用的分享里拿到的一个文件 */
export interface ClipboardFile {
  name: string;
  mime: string;
  bytes: Uint8Array;
}

export interface ClipboardContent {
  files: ClipboardFile[];
  text: string;
  html: string;
}

export interface FetchTextResult {
  ok: boolean;
  status: number;
  text: string;
  finalUrl: string;
}

export interface DownloadResult {
  size: number;
  contentType: string | null;
  /** 下载下来的内容的 SHA-256（小写十六进制）；平台算得出来就给，同步时拿它和清单里的哈希核对 */
  sha256?: string;
}

/** 安装包自带的一份默认表情包（Windows 安装版、macOS 的安装包里带着；便携版、手机、浏览器没有） */
export interface BundledPack {
  /** 清单快照的文本（和表情包网站 /manifest.json 一样的格式） */
  manifest: string;
  /** 自带的图片：内容的 sha256 → 格式、大小 */
  files: Record<string, { ext: string; size: number }>;
}

/**
 * 把资料目录里的一张图重新指回安装包自带的那一份的结果：
 * linked 换好了；same 本来就是同一份；different 内容对不上、或者文件不在了（不动）；
 * busy 文件正被占用（下次再试）；unsupported 做不了（不在一个盘、文件系统不支持、这个平台没有这回事）
 */
export type RelinkResult = 'linked' | 'same' | 'different' | 'busy' | 'unsupported';

export interface FetchBytesResult {
  bytes: Uint8Array;
  contentType: string | null;
}

// ---------------------------------------------------------------- 模板表情（meme-generator）

export interface MemeOptionSchema {
  name: string;
  type: 'boolean' | 'string' | 'integer' | 'float';
  default: boolean | string | number | null;
  description: string | null;
  /** 字符串选项的可选值 */
  choices?: string[];
  minimum: number | null;
  maximum: number | null;
}

/** 用户给选项填的值（按选项名） */
export type MemeOptionValues = Record<string, boolean | string | number>;

export interface MemeTemplate {
  key: string;
  keywords: string[];
  tags: string[];
  minImages: number;
  maxImages: number;
  minTexts: number;
  maxTexts: number;
  defaultTexts: string[];
  options: MemeOptionSchema[];
  shortcuts: { pattern: string; humanized: string | null }[];
  dateCreated: string;
  dateModified: string;
}

export interface MemeStatus {
  /** 当前平台有没有可用的模板引擎 */
  available: boolean;
  version: string;
  templates: number;
  fontsTotal: number;
  fontsReady: number;
  downloading: boolean;
  error?: string;
}

export interface MemeProgress {
  kind: 'fonts' | 'images';
  key?: string;
  done: number;
  total: number;
  file?: string;
}

export interface MemeImageInput {
  name: string;
  data: Uint8Array;
}

export interface MemeResult {
  bytes: Uint8Array;
  ext: string;
}

// ---------------------------------------------------------------- 局域网同步

/** 局域网里发现的一台装了本应用的设备 */
export interface LanDevice {
  id: string;
  name: string;
  os: OsKind;
  version: string;
  /** 连它的 HTTP 服务用的地址（同一台机器上的另一个实例会是 127.0.0.1） */
  host: string;
  port: number;
  lastSeen: number;
}

/** 交给原生层的配置：本机身份 + 已配对设备的令牌（请求带着其中之一才放行） */
export interface LanConfig {
  id: string;
  name: string;
  tokens: { deviceId: string; token: string }[];
}

/** 原生层收到、转交给页面处理的请求（文件传输由原生层自己完成，不经过这里） */
export interface LanIncoming {
  kind: 'pair' | 'begin' | 'apply' | 'end' | 'unpair';
  /** 带了有效令牌时，是哪台已配对设备发来的 */
  from?: string;
  body: unknown;
}

export interface LanJsonResponse {
  status: number;
  body: unknown;
}

export interface LanTarget {
  host: string;
  port: number;
}

export type PlatformKind = 'electron' | 'web' | 'capacitor';
export type OsKind = 'windows' | 'mac' | 'linux' | 'android' | 'ios' | 'unknown';
/** 当前渲染进程是主窗口还是桌面浮窗 */
export type WindowRole = 'main' | 'float';

export interface UsageEntry {
  count: number;
  last: number;
}
/** 表情使用记录：id → 次数 / 最近一次时间 */
export type UsageMap = Record<string, UsageEntry>;

/** 需要主进程配合的桌面设置 */
export interface DesktopSettings {
  /** 浮窗全局快捷键（Electron accelerator 写法），空字符串表示关闭 */
  floatHotkey: string;
  /** 关闭主窗口时最小化到托盘 */
  closeToTray: boolean;
}

export interface PlatformCapabilities {
  /** 能把图片放进系统剪贴板 */
  copyImage: boolean;
  /** 能把文件放进系统剪贴板（保留动图） */
  copyFile: boolean;
  /** 系统分享面板（移动端） */
  share: boolean;
  revealInFolder: boolean;
  /** 可以更改数据目录 */
  changeLibraryDir: boolean;
  /** 网络请求是否受浏览器跨域限制 */
  corsRestricted: boolean;
  /** 桌面浮窗、托盘、全局快捷键、开机自启 */
  desktop: boolean;
  /** 系统文件夹选择框可以一次选多个文件夹 */
  multiFolderPick: boolean;
  /** 用 meme-generator 的模板做表情（桌面端） */
  memeTemplates: boolean;
  /** 局域网同步：UDP 发现 + 内置 HTTP 服务（桌面端、安卓） */
  lanSync: boolean;
  /** 内置更新：在应用里下载新版本安装包并自动安装（Windows 安装版） */
  installUpdates: boolean;
  /** 管理员把本机的表情“上传同步”到表情包网站（桌面端；需要能带令牌发请求、上传资料目录里的文件） */
  sitePublish: boolean;
  /** 从 QQ 的目录里按日期挑收到的图片（Windows） */
  qqPictures: boolean;
}

// ---------------------------------------------------------------- 表情包网站的管理接口（上传同步）

export interface SiteRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** 完整地址 */
  url: string;
  /** 管理员令牌，放在 Authorization: Bearer 里；登录请求不带 */
  token?: string;
  /** 以 JSON 发送 */
  body?: unknown;
  timeoutMs?: number;
}

export interface SiteUpload {
  url: string;
  token: string;
  /** 资料目录里的文件（stickers/…） */
  rel: string;
  /** 告诉服务器的文件名，只用 ASCII（真正的表情名放在 meta 里） */
  filename: string;
  /** 随文件一起发的 meta 字段（会序列化成 JSON），排在文件前面 */
  meta?: unknown;
  timeoutMs?: number;
}

export interface SiteResult {
  status: number;
  /** 响应体：是 JSON 就解析好，否则为 null */
  body: unknown;
  /** Retry-After 头（秒），被限速时有 */
  retryAfter?: number;
}

// ---------------------------------------------------------------- 内置更新

export type UpdatePhase = 'idle' | 'checking' | 'downloading' | 'downloaded' | 'error';

/** 主进程里内置更新的进度（所有窗口共享一份） */
export interface UpdateState {
  phase: UpdatePhase;
  /** 正在下载 / 已下载的版本号 */
  version: string;
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
  /** phase 为 error 时的原因 */
  error?: string;
  /** 从哪个主机下载（显示用） */
  via?: string;
}

export interface UpdateDownloadRequest {
  /** 安装包所在目录的地址（以 / 结尾，可带加速站前缀），该目录下须有 latest.yml */
  baseUrl: string;
  /** 要装的版本号，和 latest.yml 里的核对 */
  version: string;
  /** 显示用：经哪个站点下载 */
  via?: string;
  /** GitHub API 给出的安装包 SHA-256（十六进制），有的话下载完再核对一次 */
  sha256?: string;
}

// ---------------------------------------------------------------- 往浮窗里拖图片

/** 浮窗交给主窗口导入的一个文件（字段含义同 store 的 ImportFile） */
export interface RelayFile {
  name: string;
  bytes: Uint8Array;
  displayName?: string;
  tags?: string[];
  categoryId?: string | null;
}

/** 浮窗自己不写资料，拖进来的东西交给主窗口的页面导入：图片，或者一个 zip 表情包 */
export type RelayImport =
  | { kind: 'files'; files: RelayFile[]; categoryId: string | null }
  | { kind: 'package'; bytes: Uint8Array };

/** 没固定的浮窗焦点不在身上时什么时候收起来，由主进程看着这几件事决定：失去焦点、有东西拖进来、又拖走了、添加完了 */
export type FloatDragEvent = 'blur' | 'enter' | 'leave' | 'done';

// ---------------------------------------------------------------- 从 QQ 收到的图片里挑

/** QQ 资料目录里的一个账号 */
export interface QqAccount {
  /** QQ 号（目录名） */
  id: string;
  /** 它放图片的目录，扫描时用它指明是哪个账号 */
  dir: string;
  /** 最近一次存进图片大约是什么时候（毫秒，0 = 没有图片） */
  lastUsed: number;
}

export interface QqLocation {
  /** 装着各个账号的目录（一般叫 Tencent Files） */
  root: string;
  /** 最近在用的排前面 */
  accounts: QqAccount[];
  /** 给的目录在某个账号里面时，是哪个账号 */
  picked?: string;
}

export interface QqScanRequest {
  /** 哪个账号（QqAccount.dir） */
  dir: string;
  source: QqSource;
  /** 时间范围（毫秒）：从 from（含）到 to（不含，不给就是到现在） */
  from: number;
  to?: number;
}

/**
 * 平台适配层：Web 核心只依赖这个接口。
 * Electron / 浏览器 各有一个实现，以后加 Android（Capacitor）只需再写一个实现。
 */
export interface Platform {
  readonly kind: PlatformKind;
  readonly os: OsKind;
  /** CPU 架构（x64 / arm64 / unknown） */
  readonly arch: string;
  readonly windowRole: WindowRole;
  readonly capabilities: PlatformCapabilities;
  /**
   * 覆盖内置的默认表情包源地址（桌面端由环境变量 EMOJI_DEFAULT_SOURCE 给出，测试 / 自建服务器用）；
   * 'none' 表示关掉这个功能。一般没有
   */
  readonly defaultPackSource?: string;
  /**
   * 这次运行是自动测试启动的（桌面端：端到端测试脚本启动的，或者是安装升级测试打的测试版）。
   * 测试不该去连线上的服务，结果也不该取决于线上有什么：是的话不做启动后的自动检查更新。一般没有
   */
  readonly e2e?: boolean;

  init(): Promise<void>;

  // —— 数据目录内的文件（rel 为相对路径，如 stickers/x.png）——
  readText(rel: string): Promise<string | null>;
  writeText(rel: string, text: string): Promise<void>;
  readBytes(rel: string): Promise<Uint8Array | null>;
  writeBytes(rel: string, bytes: Uint8Array): Promise<void>;
  remove(rel: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  exists(rel: string): Promise<boolean>;

  /** 可直接用于 <img src> 的地址；浏览器实现需要异步生成 */
  fileUrl(rel: string): Promise<string>;
  /** 同步快速路径；返回 undefined 表示需要走异步 */
  fileUrlSync(rel: string): string | undefined;

  // —— 网络 ——
  fetchText(url: string, timeoutMs?: number): Promise<FetchTextResult>;
  download(url: string, rel: string, timeoutMs?: number): Promise<DownloadResult>;
  /** 安装包自带的默认表情包；这种运行方式没带时返回 null */
  bundledPack(): Promise<BundledPack | null>;
  /**
   * 把自带的某张图（按内容哈希）放到数据目录的 rel 下：同一个盘上是硬链接或克隆（不多占空间），否则复制。
   * 返回放过去的内容的大小和 sha256
   */
  copyBundled(hash: string, rel: string): Promise<{ size: number; sha256: string }>;
  /**
   * 把资料目录里的一张图重新指回安装包自带的那一份（硬链接），腾出重复占用的空间：应用升级之后安装目录里是新写的一份，
   * 原来和它共用存储的文件就各占各的了。两边内容核对一致才换
   */
  relinkBundled(hash: string, rel: string): Promise<RelinkResult>;
  /** 把一个 http(s) 地址的内容读进内存（导入从网页复制 / 拖来的图片） */
  fetchBytes(url: string, timeoutMs?: number): Promise<FetchBytesResult>;
  /** 向表情包网站发一个 JSON 请求（管理员登录、整理表情包）；不带 cookie。先看 capabilities.sitePublish */
  siteRequest(req: SiteRequest): Promise<SiteResult>;
  /** 把资料目录里的一个文件以 multipart 传给表情包网站 */
  siteUpload(req: SiteUpload): Promise<SiteResult>;

  // —— 动作 ——
  copyImagePng(png: Uint8Array): Promise<void>;
  /**
   * 触发一次系统粘贴：桌面端由主进程执行“粘贴”命令，页面会收到带剪贴板内容的 paste 事件（含文件）；
   * 返回 false 表示这个平台做不到，调用方要自己用 navigator.clipboard 读
   */
  triggerPaste(): Promise<boolean>;
  copyFile(rel: string): Promise<void>;
  /** 把多个文件一起放进剪贴板 */
  copyFiles(rels: string[]): Promise<void>;
  /** 把一段还没存进资料库的图片数据作为文件放进剪贴板（桌面端先写到临时目录），动图粘贴后仍是动图 */
  copyFileBytes(name: string, bytes: Uint8Array): Promise<void>;
  /** 让用户选择位置保存一个文件（桌面端弹保存对话框，浏览器触发下载） */
  saveFile(suggestedName: string, bytes: Uint8Array): Promise<{ saved: boolean; path?: string }>;
  /** 选择一个或多个文件夹（取消返回 null）；只列出图片文件，内容按需读取 */
  pickFolders(): Promise<PickedFolders | null>;
  /** 系统分享面板（移动端）；返回 false 表示用户取消了 */
  share(rel: string, name: string): Promise<boolean>;
  /** 把多个表情一起分享（移动端）；返回 false 表示用户取消了 */
  shareMany(rels: string[]): Promise<boolean>;
  /** 原生读取系统剪贴板（安卓）；返回 null 表示这个平台没有原生实现，调用方改用 navigator.clipboard */
  readClipboard(): Promise<ClipboardContent | null>;
  revealInFolder(rel: string): Promise<void>;
  openExternal(url: string): Promise<void>;

  getLibraryPath(): Promise<string>;
  chooseLibraryDir(): Promise<{ changed: boolean; path?: string; error?: string }>;
  openLibraryDir(): Promise<void>;
  relaunch(): Promise<void>;

  /** 应用退出前的回调（用于把未落盘的数据写完） */
  onBeforeQuit(cb: () => Promise<void> | void): void;

  // —— 协议链接：网页上的“一键导入”会打开 emojimanager://subscribe?url=… ——
  onDeepLink(cb: () => void): void;
  takePendingDeepLink(): Promise<string | null>;

  // —— 移动端 ——
  /** 其他应用“分享到本应用”的图片 / zip（安卓）；注册时会先把启动时带来的内容交出来 */
  onReceivedFiles(cb: (files: ClipboardFile[], text: string) => void): void;
  /** 系统返回键（安卓）：回调返回 true 表示界面自己消化了这次返回，false 则把应用退到后台 */
  onBack(cb: () => boolean): void;

  // —— 使用记录（“最近使用”）——
  getUsage(): Promise<UsageMap>;
  recordUsage(id: string): Promise<void>;
  /** 任一窗口记录了使用之后，所有窗口都会收到最新的记录 */
  onUsageChanged(cb: (usage: UsageMap) => void): void;

  // —— 多窗口 / 桌面集成（非桌面平台为空实现）——
  /** 其他窗口改写了 library.json */
  onLibraryChanged(cb: () => void): void;
  /** 浮窗被显示出来（用于聚焦搜索框） */
  onFloatShown(cb: () => void): void;
  showFloat(): Promise<void>;
  hideFloat(): Promise<void>;
  showMain(): Promise<void>;
  applyDesktopSettings(s: DesktopSettings): Promise<{ hotkeyOk: boolean }>;
  getLaunchAtLogin(): Promise<{ enabled: boolean; available: boolean }>;
  setLaunchAtLogin(on: boolean): Promise<void>;
  /** 窗口底色跟随界面主题（桌面端），避免深色模式下窗口边缘露白 */
  setWindowBackground(color: string): Promise<void>;

  // —— 往浮窗里拖图片（桌面端；只有浮窗和主窗口之间用）——
  /** 浮窗：请主窗口的页面导入，等它写完盘；返回主窗口那边 importFiles / importPackage 的结果。主窗口没开着就在后台建一个 */
  importViaMain(req: RelayImport): Promise<unknown>;
  /** 主窗口：处理浮窗交来的导入。资料加载完再注册，注册之前来的请求会等着 */
  onImportRequest(cb: (req: RelayImport) => Promise<unknown>): void;
  /** 浮窗：把拖进来的文件夹交给主窗口，在那边选怎么建分类（浮窗里没有对话框） */
  foldersToMain(dirs: File[]): Promise<void>;
  /** 主窗口：收到浮窗交来的文件夹 */
  onFoldersReceived(cb: (picked: PickedFolders) => void): void;
  /** 浮窗：失去焦点、有东西拖进来 / 拖走、添加完了，告诉主进程（固定时不用告诉） */
  floatDrag(ev: FloatDragEvent): void;

  // —— 从 QQ 收到的图片里挑（Windows；先看 capabilities.qqPictures）。只读，不动 QQ 的文件 ——
  /** 认 QQ 的资料目录：不给 dir 就自动找，找不到返回 null；给了但认不出来就报错，说明原因 */
  qqLocate(dir?: string): Promise<QqLocation | null>;
  /** 让用户选目录；取消返回 null */
  qqPickDir(current?: string): Promise<string | null>;
  /** 列出一个账号在一段时间里存下的某种图，新的在前 */
  qqScan(req: QqScanRequest): Promise<QqImage[]>;
  /** 扫描时列出来的一张图的地址：可以放进 <img src>，也可以 fetch 它的内容 */
  qqPictureUrl(id: string): string;
  /** 用完了：列过的图不用再记着，之前的地址跟着失效 */
  qqRelease(): Promise<void>;

  // —— 模板表情（meme-generator，桌面端）——
  memeStatus(): Promise<MemeStatus>;
  memeList(): Promise<MemeTemplate[]>;
  memePreview(key: string, options?: MemeOptionValues): Promise<MemeResult>;
  memeGenerate(key: string, images: MemeImageInput[], texts: string[], options: MemeOptionValues): Promise<MemeResult>;
  /** 下载模板用的字体（一次性）；进度走 onMemeProgress */
  memeDownloadFonts(): Promise<void>;
  /** 字体 / 素材下载进度；返回取消订阅的函数 */
  onMemeProgress(cb: (p: MemeProgress) => void): () => void;

  // —— 内置更新（Windows 安装版；其他平台这几个方法会报错，先看 capabilities.installUpdates）——
  /** 当前的下载状态 */
  updateState(): Promise<UpdateState>;
  /**
   * 读取 baseUrl 下的 latest.yml，下载并校验该版本的安装包（同一版本已下载过的直接返回）。
   * 返回最终状态：downloaded 为成功；否则 error 字段是原因（取消时为“已取消”）。进度走 onUpdateState
   */
  updateDownload(req: UpdateDownloadRequest): Promise<UpdateState>;
  updateCancel(): Promise<void>;
  /** 退出应用并运行已下载的安装包，装完自动重新启动 */
  updateInstall(): Promise<void>;
  onUpdateState(cb: (state: UpdateState) => void): void;

  // —— 局域网同步（协议逻辑在 src/core/lan，这里只是网络）——
  /** 启动发现广播和 HTTP 服务；返回服务端口 */
  lanStart(config: LanConfig): Promise<{ port: number }>;
  lanStop(): Promise<void>;
  /** 本机名称或配对列表变了 */
  lanConfigure(config: LanConfig): Promise<void>;
  /** 本机的默认名称（主机名 / 手机型号） */
  lanDefaultName(): Promise<string>;
  /** 在线设备列表有变化（上线、下线、改名） */
  onLanDevices(cb: (devices: LanDevice[]) => void): void;
  /** 其他设备发来的请求：页面处理后返回状态码和 JSON；只有主窗口注册 */
  onLanRequest(cb: (req: LanIncoming) => Promise<LanJsonResponse>): void;
  /** 向某台设备发 JSON 请求（path 相对协议前缀，如 /begin） */
  lanRequest(target: LanTarget, token: string, path: string, body: unknown, timeoutMs: number): Promise<LanJsonResponse>;
  /** 把资料目录里的文件传给对方；返回 HTTP 状态码 */
  lanUpload(target: LanTarget, token: string, path: string, rel: string): Promise<number>;
  /** 从对方取文件存到资料目录；返回 HTTP 状态码 */
  lanDownload(target: LanTarget, token: string, path: string, rel: string): Promise<number>;
}
