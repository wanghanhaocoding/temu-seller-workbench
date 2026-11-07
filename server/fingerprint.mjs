/**
 * 浏览器指纹 —— 每店铺一套固定指纹，且互相不同
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 为什么需要这个（与 IP 隔离的分工）
 *   IP 隔离解决「网络身份」：让两个店看起来从不同网络出口来。
 *   指纹隔离解决「设备身份」：让两个店看起来是两台不同的电脑。
 *   平台把这两层 + 主体资质叠加判定，缺任一层都可能被关联。
 *   → 只做 IP 隔离是「换了网络但还在同一台机器上」，仍能串店。
 *
 * 竞品做了什么（实测，非推断）
 *   竞品只有 `puppeteer-extra-plugin-stealth`（反自动化检测）+ `ignoreDefaultArgs:
 *   ['--enable-automation']` + 一个 `--fingerprint=<name>` 启动参数。
 *   实测（Chromium 142，A/B 对照）：`--fingerprint` 对 UA / platform /
 *   hardwareConcurrency / timezone / language / WebGL renderer / Canvas **零影响**
 *   —— 官方 Chromium 静默忽略未知参数，竞品也没注入式指纹
 *   （全仓零命中 `addScriptToEvaluateOnNewDocument`）。
 *   所以竞品**没有**真正的指纹隔离，本模块比竞品多做了这一层。
 *
 * 三条设计原则
 *   1. **确定性**：指纹由 mallId 哈希派生，同一店铺任何时刻拿到同一套。
 *      （指纹漂移比指纹不变更可疑 —— 平台会记「这台设备变了」。）
 *   2. **互异性**：不同店铺派生出的值必须不同；靠哈希 + 池化取值保证。
 *   3. **地理自洽**：时区/语言/UA 由该店铺**代理 IP 的归属地**决定，
 *      而不是拍脑袋。美西代理配 Asia/Shanghai + zh-CN 是强关联信号。
 *
 * 能力边界（诚实声明）
 *   CDP 注入只能改 **JS 可见层**。改不了：
 *     · TLS/JA3 指纹（内核层）
 *     · 真实 GPU 驱动字符串在某些深检测下的一致性
 *     · 字体文件的真实字节 → 只能改 `document.fonts` 与测量结果
 *   要彻底隔离得上指纹浏览器（比特/AdsPower）。本模块是「够用的自建方案」。
 * ══════════════════════════════════════════════════════════════════════════
 */

import crypto from 'node:crypto';

/** 指纹强度档位 */
export const FINGERPRINT_LEVELS = Object.freeze(['full', 'conservative', 'off']);

/**
 * 国家/地区配置表。
 *
 * 为什么内置这张表而不是查 IP 归属地数据库：归属地查询要额外依赖 + 网络请求，
 * 且只在「分配代理」时才有意义。这里先给常见站点一套自洽的地理属性，
 * 代理表将来加 `country` 字段时直接按它取即可。
 *
 * 每项必须内部自洽：时区属于该国家、语言是该国常用语言、UA 平台与语言匹配。
 */
export const GEO_PROFILES = Object.freeze({
  US: {
    label: '美国',
    timezones: ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles'],
    locales: ['en-US'],
    acceptLanguages: ['en-US,en;q=0.9'],
  },
  CN: {
    label: '中国',
    timezones: ['Asia/Shanghai'],
    locales: ['zh-CN', 'zh'],
    acceptLanguages: ['zh-CN,zh;q=0.9'],
  },
  GB: {
    label: '英国',
    timezones: ['Europe/London'],
    locales: ['en-GB'],
    acceptLanguages: ['en-GB,en;q=0.9'],
  },
  DE: {
    label: '德国',
    timezones: ['Europe/Berlin'],
    locales: ['de-DE'],
    acceptLanguages: ['de-DE,de;q=0.9'],
  },
  JP: {
    label: '日本',
    timezones: ['Asia/Tokyo'],
    locales: ['ja-JP'],
    acceptLanguages: ['ja-JP,ja;q=0.9'],
  },
  KR: {
    label: '韩国',
    timezones: ['Asia/Seoul'],
    locales: ['ko-KR'],
    acceptLanguages: ['ko-KR,ko;q=0.9'],
  },
  HK: {
    label: '中国香港',
    timezones: ['Asia/Hong_Kong'],
    locales: ['zh-HK', 'zh-TW'],
    acceptLanguages: ['zh-HK,zh;q=0.9'],
  },
  TW: {
    label: '中国台湾',
    timezones: ['Asia/Taipei'],
    locales: ['zh-TW'],
    acceptLanguages: ['zh-TW,zh;q=0.9'],
  },
  MX: {
    label: '墨西哥',
    timezones: ['America/Mexico_City'],
    locales: ['es-MX', 'es'],
    acceptLanguages: ['es-MX,es;q=0.9'],
  },
  BR: {
    label: '巴西',
    timezones: ['America/Sao_Paulo'],
    locales: ['pt-BR'],
    acceptLanguages: ['pt-BR,pt;q=0.9'],
  },
});

/**
 * 本机所在国（直连时使用）。
 *
 * 为什么可被 `TEMU_LOCAL_COUNTRY` 覆盖：**没有代理时平台看到的就是本机 IP**，
 * 所以「本机在哪」才是自洽答案 —— 一概假定 CN 在非中国机器上会配出矛盾指纹。
 */
export const DEFAULT_COUNTRY = process.env.TEMU_LOCAL_COUNTRY || 'CN';

/**
 * 各硬件的可选值池。
 *
 * 两条硬要求：
 *   ① 每个值必须落在**真实浏览器可能报出的集合**里（造无中生有的值 = 自曝被改）；
 *   ② 池子要够大。`pickIndex` 是 `hash % poolSize`，池子小则多店必撞 ——
 *      而完全相同的两项硬件组合是「同一台设备」的弱证据。
 */
const CPU_POOL = [4, 6, 8, 10, 12, 16, 20, 24];
/**
 * deviceMemory 的**合法集合只有 2 的幂且夹在 [0.25, 8]**（Device Memory 规范），
 * 实测真实 Chromium 报 8（16GB/32GB 机器都被夹到 8）。
 * 之前池子里的 16 越界 —— 浏览器永远不会报 16，报了就自曝被改。
 * 熵天生就低（很多真实机器都报 8），这是 API 本身的性质，不是缺陷。
 */
const MEM_POOL = [2, 4, 8];
const SCREEN_POOL = [
  { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, colorDepth: 24 },
  { width: 1366, height: 768, availWidth: 1366, availHeight: 728, colorDepth: 24 },
  { width: 1536, height: 864, availWidth: 1536, availHeight: 824, colorDepth: 24 },
  { width: 1600, height: 900, availWidth: 1600, availHeight: 860, colorDepth: 24 },
  { width: 1680, height: 1050, availWidth: 1680, availHeight: 1010, colorDepth: 24 },
  { width: 1440, height: 900, availWidth: 1440, availHeight: 860, colorDepth: 24 },
  { width: 1280, height: 1024, availWidth: 1280, availHeight: 984, colorDepth: 24 },
  { width: 2560, height: 1440, availWidth: 2560, availHeight: 1400, colorDepth: 24 },
  { width: 2560, height: 1600, availWidth: 2560, availHeight: 1560, colorDepth: 24 },
  { width: 3840, height: 2160, availWidth: 3840, availHeight: 2120, colorDepth: 24 },
];
/** WebGL vendor/renderer 组合：必须成对自洽（AMD 的 renderer 不能配 Intel 的 vendor） */
const GPU_POOL = [
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 SUPER Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 2060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 580 Series Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 6600 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon Vega 8 Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)' },
];
/**
 * UA 对应的 Chromium 主版本。
 *
 * 池子必须贴近**实际安装的引擎版本**：引擎只有一份，UA 却按店铺不同 ——
 * 声明一个远低于引擎的版本，会让「UA 说 131、特性却支持 142」成为可检测的矛盾
 * （与本仓其他自洽问题同一族；本机实测引擎为 142）。
 * ⚠ **升级 Chromium 后这里要同步前移**，否则又会拉开差距。
 */
const CHROME_VERSIONS = ['138.0.0.0', '139.0.0.0', '140.0.0.0', '141.0.0.0', '142.0.0.0'];

/** 稳定哈希 → 32 位无符号整数 */
function hash32(input) {
  const h = crypto.createHash('sha256').update(String(input)).digest();
  return h.readUInt32BE(0);
}

/** 由种子 + 用途派生一个索引，保证同种子同用途结果稳定、不同用途互不相关 */
function pickIndex(seed, purpose, poolSize) {
  return hash32(seed + '|' + purpose) % poolSize;
}

/**
 * 按店铺派生一套固定指纹。
 *
 * @param {object} opts
 * @param {string|number} opts.mallId    店铺 ID（指纹种子的唯一来源 —— 同店必须同指纹）
 * @param {string} [opts.country]        国家码（决定时区/语言/UA，见 GEO_PROFILES）
 * @param {string} [opts.level]          'full' | 'conservative' | 'off'
 * @returns {object} 指纹描述（可直接交给 CDP 注入与启动参数）
 */
export function deriveFingerprint({ mallId, country = DEFAULT_COUNTRY, level = 'full' } = {}) {
  if (!FINGERPRINT_LEVELS.includes(level)) {
    throw new Error('[fingerprint] level 非法（需 ' + FINGERPRINT_LEVELS.join(' / ') + '）：' + level);
  }
  const id = mallId == null || String(mallId).trim() === '' ? 'default' : String(mallId).trim();
  const seed = 'temu|' + id;
  // 显式给了国家却不在 GEO_PROFILES 里 → **报错，不静默改成默认国家**。
  // 静默改值会让「美国代理 + 中文时区」这类矛盾指纹毫无提示地产生（见 countryFromProxy）。
  if (!GEO_PROFILES[country]) {
    throw new Error('[fingerprint] 未知国家码：' + JSON.stringify(country)
      + '。可选：' + Object.keys(GEO_PROFILES).join(' / '));
  }
  const cc = country;
  const geo = GEO_PROFILES[cc];

  const timezone = geo.timezones[pickIndex(seed, 'tz', geo.timezones.length)];
  const locale = geo.locales[pickIndex(seed, 'locale', geo.locales.length)];
  const acceptLanguage = geo.acceptLanguages[pickIndex(seed, 'al', geo.acceptLanguages.length)];
  const chromeVersion = CHROME_VERSIONS[pickIndex(seed, 'cv', CHROME_VERSIONS.length)];
  const cpu = CPU_POOL[pickIndex(seed, 'cpu', CPU_POOL.length)];
  const mem = MEM_POOL[pickIndex(seed, 'mem', MEM_POOL.length)];
  const screen = SCREEN_POOL[pickIndex(seed, 'scr', SCREEN_POOL.length)];
  const gpu = GPU_POOL[pickIndex(seed, 'gpu', GPU_POOL.length)];

  // 每个店铺一个 32 位噪声种子（Canvas / Audio 共用，保证同店同值）
  const noise = hash32(seed + '|noise');

  // UA：Windows 平台 + 由 locale 决定的语言标记
  const uaPlatformToken = locale.startsWith('zh') || locale.startsWith('ja') || locale.startsWith('ko')
    ? 'Windows NT 10.0; Win64; x64'
    : 'Windows NT 10.0; Win64; x64';
  const ua = `Mozilla/5.0 (${uaPlatformToken}) AppleWebKit/537.36 (KHTML, like Gecko) `
    + `Chrome/${chromeVersion} Safari/537.36`;

  return {
    level,
    seed: 'sha256:' + crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16),
    mallId: id,
    country: cc,
    countryLabel: geo.label,
    // 启动参数层（内核级生效，最稳）
    launch: {
      lang: locale,
      acceptLanguage,
      windowSize: `${screen.availWidth},${screen.availHeight}`,
      ua,
    },
    // CDP 注入层（JS 可见层）
    inject: {
      userAgent: ua,
      platform: 'Win32',
      timezone,
      locale,
      languages: acceptLanguage.split(',').map((s) => s.split(';')[0].trim()),
      hardwareConcurrency: cpu,
      deviceMemory: mem,
      screen,
      gpu,
      canvasNoise: noise,
      audioNoise: (noise ^ 0x9e3779b9) >>> 0,
      webglNoise: (noise ^ 0x85ebca6b) >>> 0,
    },
  };
}

/**
 * 生成 CDP 注入脚本（页面脚本执行**之前**注入）。
 *
 * 为什么所有补丁都包 try/catch：任何一个补丁抛错都会污染页面 JS 环境，
 * 可能导致目标站点白屏或功能异常 —— 宁可某一项指纹没改成，也不能让页面跑不起来。
 *
 * @param {object} fp deriveFingerprint() 的返回值
 * @returns {string|null} 'off' 档位返回 null
 */
export function buildInjectScript(fp) {
  if (!fp || fp.level === 'off') return null;

  const full = fp.level === 'full';
  const i = fp.inject;

  // conservative 档：只动「不改就不一致」的软指标（时区/语言/硬件），不碰渲染层
  const payload = {
    userAgent: full ? i.userAgent : null,
    platform: i.platform,
    timezone: i.timezone,
    locale: i.locale,
    languages: i.languages,
    hardwareConcurrency: i.hardwareConcurrency,
    deviceMemory: i.deviceMemory,
    screen: i.screen,
    gpu: full ? i.gpu : null,
    canvasNoise: full ? i.canvasNoise : 0,
    audioNoise: full ? i.audioNoise : 0,
    webglNoise: full ? i.webglNoise : 0,
  };

  return `(() => {
  'use strict';
  const P = ${JSON.stringify(payload)};
  const safe = (label, fn) => { try { fn(); } catch (e) { /* 单项失败不影响页面 */ } };
  const define = (obj, prop, getter) => {
    try {
      Object.defineProperty(obj, prop, { get: getter, configurable: true, enumerable: true });
    } catch (e) {}
  };

  // ── 语言 / UA / 平台 ──────────────────────────────
  safe('lang', () => {
    define(navigator, 'language', () => P.locale);
    define(navigator, 'languages', () => Object.freeze(P.languages.slice()));
  });
  safe('ua', () => {
    if (P.userAgent) define(navigator, 'userAgent', () => P.userAgent);
    define(navigator, 'platform', () => P.platform);
    // 一致性：vendor 与 appVersion 跟着 UA 走，否则平台一眼看出被改过
    define(navigator, 'appVersion', () => (P.userAgent || navigator.userAgent).replace('Mozilla/', ''));
    if (P.userAgent && /Chrome\\/(\\d+)/.test(P.userAgent)) {
      const major = RegExp.$1;
      define(navigator, 'vendor', () => 'Google Inc.');
      // userAgentData（Client Hints）是较新的检测点，不同步会被识破
      if (navigator.userAgentData) {
        try {
          Object.defineProperty(navigator.userAgentData, 'platform', { get: () => 'Windows' });
          const orig = navigator.userAgentData.getHighEntropyValues &&
            navigator.userAgentData.getHighEntropyValues.bind(navigator.userAgentData);
          if (orig) {
            navigator.userAgentData.getHighEntropyValues = (hints) =>
              orig(hints).then((v) => ({ ...v, platformVersion: '15.0.0', uaFullVersion: P.userAgent.match(/Chrome\\/([\\d.]+)/)?.[1] || v.uaFullVersion }));
          }
        } catch (e) {}
      }
      void major;
    }
  });

  // ── 时区 ──────────────────────────────────────────
  safe('tz', () => {
    const origDTF = Intl.DateTimeFormat;
    const origResolved = origDTF.prototype.resolvedOptions;
    origDTF.prototype.resolvedOptions = function () {
      const r = origResolved.call(this);
      try { r.timeZone = P.timezone; } catch (e) {}
      return r;
    };
    // Date.getTimezoneOffset 必须和时区一致，否则两处矛盾
    const zones = { 'Asia/Shanghai': -480, 'Asia/Tokyo': -540, 'Asia/Seoul': -540,
      'Asia/Hong_Kong': -480, 'Asia/Taipei': -480, 'Europe/London': 0, 'Europe/Berlin': -60,
      'America/New_York': 300, 'America/Chicago': 360, 'America/Denver': 420,
      'America/Los_Angeles': 480, 'America/Mexico_City': 360, 'America/Sao_Paulo': 180 };
    if (Object.prototype.hasOwnProperty.call(zones, P.timezone)) {
      const off = zones[P.timezone];
      Date.prototype.getTimezoneOffset = function () { return off; };
    }
  });

  // ── 硬件 ──────────────────────────────────────────
  safe('hw', () => {
    define(navigator, 'hardwareConcurrency', () => P.hardwareConcurrency);
    define(navigator, 'deviceMemory', () => P.deviceMemory);
    define(navigator, 'maxTouchPoints', () => 0);
  });

  // ── 屏幕 ──────────────────────────────────────────
  safe('screen', () => {
    const S = P.screen;
    for (const [k, v] of Object.entries({
      width: S.width, height: S.height, availWidth: S.availWidth,
      availHeight: S.availHeight, colorDepth: S.colorDepth, pixelDepth: S.colorDepth,
    })) define(window.screen, k, () => v);
  });

  ${full ? `// ── WebGL vendor/renderer ───────────────────────
  safe('webgl', () => {
    const patch = (proto) => {
      if (!proto) return;
      const orig = proto.getParameter;
      proto.getParameter = function (p) {
        // 37445 = UNMASKED_VENDOR_WEBGL, 37446 = UNMASKED_RENDERER_WEBGL
        if (p === 37445) return P.gpu.vendor;
        if (p === 37446) return P.gpu.renderer;
        return orig.call(this, p);
      };
    };
    patch(window.WebGLRenderingContext && WebGLRenderingContext.prototype);
    patch(window.WebGL2RenderingContext && WebGL2RenderingContext.prototype);
  });

  // ── Canvas 确定性噪声 ────────────────────────────
  // 为什么是「确定性」：同店铺必须每次得到同一个 canvas 哈希，
  // 随机噪声会让同一家店在两次访问里指纹不同 —— 那比不伪装更可疑。
  safe('canvas', () => {
    const origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function (x, y, w, h) {
      const d = origGetImageData.call(this, x, y, w, h);
      try {
        const n = P.canvasNoise;
        for (let k = 0; k < d.data.length; k += 4) {
          // 只扰动 RGB 的最低位，肉眼不可见但足以改变哈希
          d.data[k] = (d.data[k] + (n & 1)) & 0xff;
          d.data[k + 1] = (d.data[k + 1] + ((n >> 3) & 1)) & 0xff;
          d.data[k + 2] = (d.data[k + 2] + ((n >> 7) & 1)) & 0xff;
        }
      } catch (e) {}
      return d;
    };
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (...args) {
      try {
        const ctx = this.getContext('2d');
        if (ctx && this.width > 0 && this.height > 0) {
          // 触发一次 getImageData 让噪声落到实际像素上
          ctx.getImageData(0, 0, Math.min(this.width, 8), Math.min(this.height, 8));
        }
      } catch (e) {}
      return origToDataURL.apply(this, args);
    };
  });

  // ── Audio 噪声 ───────────────────────────────────
  safe('audio', () => {
    const origGetChannelData = AudioBuffer.prototype.getChannelData;
    AudioBuffer.prototype.getChannelData = function (...args) {
      const d = origGetChannelData.apply(this, args);
      try {
        const n = P.audioNoise;
        for (let k = 0; k < Math.min(d.length, 32); k++) {
          d[k] = d[k] + ((n >> (k % 16)) & 1) * 1e-7;
        }
      } catch (e) {}
      return d;
    };
    if (window.AnalyserNode) {
      const origF = AnalyserNode.prototype.getFloatFrequencyData;
      AnalyserNode.prototype.getFloatFrequencyData = function (arr) {
        origF.call(this, arr);
        try {
          const n = P.audioNoise;
          for (let k = 0; k < Math.min(arr.length, 16); k++) {
            arr[k] = arr[k] + ((n >> (k % 16)) & 1) * 1e-7;
          }
        } catch (e) {}
      };
    }
  });

  // ── 一致性兜底：消除被改过的痕迹 ──────────────────
  safe('clean', () => {
    // 原生函数 toString 会暴露函数被替换过
    const natives = ['getParameter', 'getImageData', 'toDataURL', 'getChannelData',
      'getFloatFrequencyData', 'resolvedOptions', 'getTimezoneOffset', 'getHighEntropyValues'];
    const nativeSrc = 'function () { [native code] }';
    for (const name of natives) {
      try {
        const proto = [CanvasRenderingContext2D.prototype, HTMLCanvasElement.prototype,
          AudioBuffer.prototype, Intl.DateTimeFormat.prototype, Date.prototype,
          (window.AnalyserNode || function () {}).prototype || {}];
        for (const p of proto) {
          if (p && typeof p[name] === 'function' && !p[name].__patched) {
            Object.defineProperty(p[name], 'toString', { value: () => nativeSrc, configurable: true });
            Object.defineProperty(p[name], '__patched', { value: true, configurable: true });
          }
        }
      } catch (e) {}
    }
    // WebGL getParameter 的 toString 也要处理
    try {
      const gp = WebGLRenderingContext.prototype.getParameter;
      if (gp) Object.defineProperty(gp, 'toString', { value: () => nativeSrc, configurable: true });
    } catch (e) {}
  });` : ''}
})();`;
}

/** 代理 host 是否为 IP 字面量（IP 没有 TLD 可推，不能拿最后一段瞎猜） */
export function isIpLiteral(host) {
  if (!host) return false;
  if (host.includes(':')) return true;                 // IPv6
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host);         // IPv4
}

/** 域名后缀 → 国家码（仅启发式，只对域名生效） */
const TLD_MAP = {
  US: 'US', UK: 'GB', GB: 'GB', DE: 'DE', JP: 'JP', KR: 'KR',
  HK: 'HK', TW: 'TW', MX: 'MX', BR: 'BR', CN: 'CN',
};

/**
 * 由代理归属地推导国家码。
 *
 * **绝不在「有代理但国家未知」时静默回落默认国家。**
 * 那正是「美国 IP 配出 Asia/Shanghai + zh-CN」的成因 —— 时区/语言与出口地不符是平台
 * 最容易识别的强关联信号之一。判断不出就抛 `COUNTRY_UNRESOLVED`，由调用方明确失败
 * 并告诉用户去哪补（同一个口径：宁可不给，也不静默给错）。
 *
 * @param {object|null} proxyRow null = 本店铺没有代理（= 直连）
 * @returns {string} GEO_PROFILES 中的国家码
 * @throws {Error & {code:'COUNTRY_UNRESOLVED'}} 有代理但国家推不出来
 */
export function countryFromProxy(proxyRow) {
  // 无代理 = 直连 = 平台看到的就是本机 IP，按本机所在国才算自洽
  if (!proxyRow) return DEFAULT_COUNTRY;

  // 记录里显式标了国家：合法就用；**非法也报错**，不静默改成 CN
  const marked = proxyRow.country == null ? '' : String(proxyRow.country).trim().toUpperCase();
  if (marked) {
    if (GEO_PROFILES[marked]) return marked;
    const e = new Error('[fingerprint] 代理 #' + (proxyRow.id ?? '?')
      + ' 记录里的国家「' + proxyRow.country + '」不被支持（可选：'
      + Object.keys(GEO_PROFILES).join(' / ') + '）');
    e.code = 'COUNTRY_UNRESOLVED';
    throw e;
  }

  // 未标注时只能从域名后缀启发；IP 没有后缀可推
  const host = String(proxyRow.host ?? '');
  if (!isIpLiteral(host)) {
    const tld = host.split('.').pop()?.toUpperCase();
    if (TLD_MAP[tld]) return TLD_MAP[tld];
  }

  const e = new Error('[fingerprint] 无法确定代理 #' + (proxyRow.id ?? '?')
    + ' 的归属国：host 是 IP（' + host + '），没有可推断的后缀，记录里也没填「国家」。'
    + '不能默认按中国处理（境外代理配 Asia/Shanghai + zh-CN 是平台的强关联信号）。'
    + '请在「IP 管理」里编辑这条代理并选择「国家」，或改用域名形式的代理地址。');
  e.code = 'COUNTRY_UNRESOLVED';
  throw e;
}
