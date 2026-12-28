/**
 * Client half of @makooo/dsh-session-notifier.
 *
 * Subscribes to the Host SSE channel, composes localized text, plays a
 * synthesized tone per event class, and raises the browser system notification.
 * One compact bell sits in the session header's utilities (left of the theme
 * switcher) with a settings popover behind it.
 *
 * Design borrowed from dsh-notify (bitterSmilezzz, MIT):
 * - blocking notices (approval / question) must never be replaced by a later
 *   informational notice, because closing one removes it from the Windows
 *   action center and the request would vanish;
 * - system sound is always suppressed, so the "sound off" switch really means
 *   silent instead of leaving the OS chime on;
 * - summary off means the banner carries only the session label.
 */

window.__ModuleLoader__.load({
  id: '@makooo/dsh-session-notifier',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const CHANNEL = '/dsh-session-notifier';
    const STORAGE_KEY = 'dsh-session-notifier.enabled';
    const ICON = `${CHANNEL}/icon.svg`;
    const BODY_MAX = 96;
    const SOUND_THROTTLE_MS = 300;

    /** Per-kind tone motifs: rise for action-required, fall for failure. */
    const SOUND_PATTERNS = Object.freeze({
      approval: [
        { frequency: 784, start: 0, duration: 0.14, wave: 'sine', gain: 0.16 },
        { frequency: 1047, start: 0.16, duration: 0.26, wave: 'sine', gain: 0.16 },
      ],
      question: [
        { frequency: 784, start: 0, duration: 0.14, wave: 'sine', gain: 0.16 },
        { frequency: 1047, start: 0.16, duration: 0.26, wave: 'sine', gain: 0.16 },
      ],
      turn: [{ frequency: 880, start: 0, duration: 0.16, wave: 'sine', gain: 0.12 }],
      assistant: [{ frequency: 880, start: 0, duration: 0.16, wave: 'sine', gain: 0.12 }],
      sessionDone: [
        { frequency: 659, start: 0, duration: 0.14, wave: 'sine', gain: 0.13 },
        { frequency: 523, start: 0.16, duration: 0.24, wave: 'sine', gain: 0.13 },
      ],
      error: [
        { frequency: 440, start: 0, duration: 0.16, wave: 'triangle', gain: 0.16 },
        { frequency: 349, start: 0.18, duration: 0.3, wave: 'triangle', gain: 0.16 },
      ],
      subagent: [{ frequency: 880, start: 0, duration: 0.16, wave: 'sine', gain: 0.08 }],
      idle: [{ frequency: 659, start: 0, duration: 0.14, wave: 'sine', gain: 0.1 }],
      info: [{ frequency: 880, start: 0, duration: 0.16, wave: 'sine', gain: 0.1 }],
    });

    /** Copy per language. The Host sends facts, the Client words them. */
    const TEXT = Object.freeze({
      zh: {
        titleTurn: '轮次完成',
        titleSessionDone: '会话结束',
        titleError: '会话出错',
        titleApproval: '需要确认',
        titleQuestion: '需要回答',
        titleSubagent: '子代理完成',
        titleIdle: '会话空闲',
        titleAssistant: '新回复',
        titleTest: 'DSH 会话通知测试',
        bodyTest: '如果你看到这条通知，说明通知链路正常',
        bodyTurn: '已完成',
        bodyIdle: '任务已停止运行',
        bodySessionDone: '会话已结束',
        bodyUnknownError: '会话出错',
        bodyPlanReview: '计划等待你审阅',
        bodyQuestion: '会话向你提出了问题',
        approvalToolFallback: '工具执行',
        reasonLabels: {
          completed: '已完成',
          aborted: '已中断',
          blocked: '已阻塞',
          'max-tokens': '达到 token 上限',
          interrupted: '已打断',
          forked: '已分叉',
          error: '出错',
        },
        enable: '系统通知',
        off: '已关闭',
        panelTitle: '会话通知',
        testButton: '发送测试通知',
        refresh: '刷新',
      },
      en: {
        titleTurn: 'Turn complete',
        titleSessionDone: 'Session ended',
        titleError: 'Session error',
        titleApproval: 'Approval needed',
        titleQuestion: 'Question waiting',
        titleSubagent: 'Subagent done',
        titleIdle: 'Session idle',
        titleAssistant: 'New reply',
        titleTest: 'DSH notification test',
        bodyTest: 'Seeing this banner means the notification path works',
        bodyTurn: 'Completed',
        bodyIdle: 'Work stopped',
        bodySessionDone: 'The session has ended',
        bodyUnknownError: 'The session failed',
        bodyPlanReview: 'A plan is waiting for your review',
        bodyQuestion: 'The session is asking you something',
        approvalToolFallback: 'A tool call',
        reasonLabels: {
          completed: 'Completed',
          aborted: 'Aborted',
          blocked: 'Blocked',
          'max-tokens': 'Token limit reached',
          interrupted: 'Interrupted',
          forked: 'Forked',
          error: 'Error',
        },
        enable: 'System notifications',
        off: 'Off',
        panelTitle: 'Session notifications',
        testButton: 'Send test notification',
        refresh: 'Refresh',
      },
    });

    function readEnabled() {
      try {
        return window.localStorage.getItem(STORAGE_KEY) !== '0';
      } catch {
        return true;
      }
    }

    function writeEnabled(value) {
      try {
        window.localStorage.setItem(STORAGE_KEY, value ? '1' : '0');
      } catch {
        /* storage is optional */
      }
    }

    function permissionState() {
      if (typeof Notification === 'undefined') return 'unsupported';
      return Notification.permission;
    }

    async function requestPermission() {
      if (typeof Notification === 'undefined') return 'unsupported';
      if (Notification.permission !== 'default') return Notification.permission;
      try {
        return await Notification.requestPermission();
      } catch {
        return Notification.permission;
      }
    }

    function platformOf() {
      if (typeof navigator === 'undefined') return '';
      return `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`;
    }

    /**
     * Windows browsers are the one host where `tag` is unreliable, so there the
     * plugin closes the previous card explicitly instead of merging system-side.
     */
    function tagSupported() {
      const platform = platformOf();
      if (!/\bwin/iu.test(platform)) return true;
      return /\bElectron\//iu.test(platform);
    }

    function watchingNow() {
      if (typeof document === 'undefined') return false;
      return document.visibilityState === 'visible' && document.hasFocus();
    }

    function truncate(text, max = BODY_MAX) {
      const oneLine = String(text ?? '').replace(/\s+/gu, ' ').trim();
      if (!oneLine) return '';
      const points = Array.from(oneLine);
      return points.length > max ? `${points.slice(0, Math.max(1, max - 1)).join('')}…` : oneLine;
    }

    // ---- synthesized sound ----------------------------------------------------

    let audioContext = null;
    let lastSoundAt = 0;

    /** Lazily create one AudioContext; browsers allow it after a user gesture. */
    function audio() {
      if (typeof window === 'undefined') return null;
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return null;
      if (!audioContext) {
        try {
          audioContext = new Ctor();
        } catch {
          return null;
        }
      }
      if (audioContext.state === 'suspended' && typeof audioContext.resume === 'function') {
        void audioContext.resume().catch(() => {});
      }
      return audioContext;
    }

    /**
     * Play one event class tone. Throttled per burst so a fan-out of subagents
     * cannot turn into a jingle, and every motif stays under 0.6s.
     */
    function playSound(kind, enabled) {
      if (!enabled) return;
      const pattern = SOUND_PATTERNS[kind] || SOUND_PATTERNS.info;
      const now = Date.now();
      if (now - lastSoundAt < SOUND_THROTTLE_MS) return;
      lastSoundAt = now;
      const context = audio();
      if (!context) return;
      try {
        const base = context.currentTime;
        for (const tone of pattern) {
          const oscillator = context.createOscillator();
          const gain = context.createGain();
          oscillator.type = tone.wave;
          oscillator.frequency.value = tone.frequency;
          gain.gain.setValueAtTime(tone.gain, base + tone.start);
          gain.gain.exponentialRampToValueAtTime(0.0001, base + tone.start + tone.duration);
          oscillator.connect(gain);
          gain.connect(context.destination);
          oscillator.start(base + tone.start);
          oscillator.stop(base + tone.start + tone.duration);
        }
      } catch {
        /* audio is a nicety, never a dependency */
      }
    }

    // ---- shared runtime state -------------------------------------------------

    const listeners = new Set();
    const shared = {
      enabled: readEnabled(),
      permission: permissionState(),
      config: null,
      bounds: null,
      status: '',
      locale: 'zh',
    };

    const emitChange = () => {
      for (const fn of listeners) fn(shared);
    };

    const setShared = (patch) => {
      Object.assign(shared, patch);
      emitChange();
    };

    const strings = () => TEXT[shared.locale] || TEXT.zh;

    /** Localized approval hint: displayReason dict, then reason, then nothing. */
    function approvalDetailOf(detail, locale) {
      if (!detail || typeof detail !== 'object') return undefined;
      const dict = detail.displayReason;
      if (dict && typeof dict === 'object') {
        const normalized = String(locale || '').toLowerCase();
        const primary = normalized.split(/[-_]/u)[0] || '';
        const exact = typeof dict[normalized] === 'string' ? dict[normalized] : '';
        const byPrimary = typeof dict[primary] === 'string' ? dict[primary] : '';
        const en = typeof dict.en === 'string' ? dict.en : '';
        if (exact) return exact;
        if (byPrimary) return byPrimary;
        if (en) return en;
      }
      if (typeof detail.reason === 'string' && detail.reason) return detail.reason;
      return undefined;
    }

    /** Compose title and body for one Host-sent notice. */
    function compose(notice) {
      const t = strings();
      const config = shared.config || {};
      const showDetail = config.summary !== false;
      const kind = String(notice.kind || 'info');
      const label = notice.label || '';

      const titles = {
        turn: t.titleTurn,
        sessionDone: t.titleSessionDone,
        error: t.titleError,
        approval: t.titleApproval,
        question: t.titleQuestion,
        subagent: t.titleSubagent,
        idle: t.titleIdle,
        assistant: t.titleAssistant,
      };
      const title = label ? `${titles[kind] || titles.turn} · ${label}` : titles[kind] || t.titleTurn;

      let detail = '';
      const raw = notice.detail;
      if (raw && typeof raw === 'object') {
        if (typeof raw.text === 'string' && raw.text) {
          if (raw.text === 'turn-error' || raw.text === 'session-error') detail = t.bodyUnknownError;
          else detail = raw.text;
        }
        if (typeof raw.question === 'string' && raw.question) detail = raw.question;
        else if (raw.planReview === true) detail = t.bodyPlanReview;
        else if (typeof raw.header === 'string' && raw.header && !detail) detail = raw.header;
        if (kind === 'error' && raw.text === 'turn-error') detail = t.bodyUnknownError;
        if (kind === 'turn' && (detail === '' || detail === undefined)) {
          const reason = typeof raw.reason === 'string' ? raw.reason : '';
          detail = t.reasonLabels[reason] || t.bodyTurn;
        }
        if (kind === 'approval') {
          const tool = typeof raw.toolName === 'string' && raw.toolName ? raw.toolName : t.approvalToolFallback;
          const hint = approvalDetailOf(raw, shared.locale);
          detail = hint ? `${tool} · ${hint}` : tool;
        }
        if (kind === 'subagent') {
          const stop = typeof raw.stopReason === 'string' ? raw.stopReason : '';
          detail = stop === 'completed' || stop === '' ? '' : (t.reasonLabels[stop] || stop);
        }
      } else if (kind === 'sessionDone') {
        detail = t.bodySessionDone;
      } else if (kind === 'idle') {
        detail = t.bodyIdle;
      } else if (kind === 'question') {
        detail = t.bodyQuestion;
      }

      // Summary off: the banner carries the label only, so the notification
      // center never accumulates work content.
      if (!showDetail) {
        return { title, body: label || title, kind };
      }
      const body = detail ? truncate(`${label ? `${label} · ` : ''}${detail}`, BODY_MAX) : title;
      return { title, body, kind };
    }

    // ---- notification delivery ------------------------------------------------

    /** Held notifications: informational and blocking are tracked separately. */
    const infoLive = new Map();
    const blockingLive = new Map();
    const HOLD_MS = 5 * 60 * 1000;

    function release(map, sessionId, notification) {
      if (map.get(sessionId)?.notification === notification) map.delete(sessionId);
    }

    function sweep() {
      const now = Date.now();
      for (const [key, entry] of infoLive) if (now - entry.at >= HOLD_MS) infoLive.delete(key);
      for (const [key, entry] of blockingLive) if (now - entry.at >= HOLD_MS) blockingLive.delete(key);
    }

    let openSession = null;

    /**
     * Ask the Desktop shell to bring its native window to the front.
     *
     * Electron's renderer `window.focus()` only touches the page object: a
     * minimized, tray-hidden or covered window stays where it is. On the DSH
     * Desktop page (`dsh-app://app/`) the Host is asked to raise the window
     * instead (Windows: its PowerShell helper activates the Electron process's
     * window). A shell that exposes its own bridge is used first; plain
     * browsers keep the old `window.focus()` path.
     */
    function raiseWindow() {
      try { window.focus(); } catch { /* ignore */ }
      try {
        const bridge = window.dshDesktop && window.dshDesktop.window;
        if (bridge && typeof bridge.focus === 'function') {
          bridge.focus();
          return;
        }
      } catch { /* ignore */ }
      try {
        if (typeof location !== 'undefined' && location.protocol === 'dsh-app:') {
          void fetch(`${CHANNEL}/raise`, { method: 'POST', credentials: 'same-origin' }).catch(() => {});
        }
      } catch { /* ignore */ }
    }

    function focusSession(sessionId) {
      raiseWindow();
      if (!sessionId || typeof openSession !== 'function') return false;
      try {
        openSession(sessionId);
        return true;
      } catch {
        return false;
      }
    }

    /**
     * Windows caps the native notification id at 64 UTF-16 code units, and
     * Chromium does not pass the bare tag: it sends `n#<origin>#<tag>`. The
     * Desktop origin `dsh-app://app` plus that envelope already costs 16 chars
     * (budget 48), so a tag that fits 64 on paper can still be rejected. Our
     * first shortening used `dn:<44-char sessionId>:i` = 49 chars, exactly one
     * over the Desktop budget, and the toast stayed invisible.
     *
     * Keep a readable form when it fits the origin-aware budget, and fall back
     * to a compact deterministic hash otherwise. Blocking and informational
     * notices keep distinct tags so replacement still works.
     */
    function notificationTagBudget() {
      const envelope = (() => {
        try {
          if (typeof location !== 'undefined' && location && location.origin) {
            return `n#${location.origin}#`.length;
          }
        } catch { /* ignore */ }
        return 16; // n#dsh-app://app# — the DSH Desktop envelope
      })();
      return Math.max(8, 64 - envelope);
    }

    function notificationTag(sessionId, blocking) {
      const budget = notificationTagBudget();
      const suffix = blocking ? 'b' : 'i';
      const full = `d:${sessionId}:${suffix}`;
      if (full.length <= budget) return full;
      // Two independent FNV-1a passes over UTF-16 units give a stable 64-bit
      // hex key; no crypto dependency and identical for every call.
      let h1 = 0x811c9dc5;
      let h2 = 0x01000193;
      for (let i = 0; i < sessionId.length; i++) {
        const unit = sessionId.charCodeAt(i);
        h1 = Math.imul(h1 ^ unit, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ unit, 0x01000193) >>> 0;
      }
      return `d:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}:${suffix}`;
    }

    /** Raise the actual system notification, with replacement rules applied. */
    function deliver(notice) {
      if (typeof Notification === 'undefined') return false;
      if (Notification.permission !== 'granted') return false;
      // Read the persisted flag live: another tab may have toggled it.
      const enabled = readEnabled();
      if (enabled !== shared.enabled) setShared({ enabled });
      if (!enabled) return false;

      sweep();
      const { title, body, kind } = compose(notice);
      const sessionId = String(notice.sessionId || '');
      const blocking = notice.priority === 'blocking' || kind === 'approval' || kind === 'question';
      const target = blocking ? blockingLive : infoLive;

      // A blocking card is only replaced by another blocking card; an
      // informational notice must never close the approval the user still has
      // to act on (closing removes it from the Windows action center).
      if (blocking) {
        const previous = blockingLive.get(sessionId);
        if (previous) {
          try { previous.notification.close(); } catch { /* already closed */ }
          blockingLive.delete(sessionId);
        }
      } else {
        const previous = infoLive.get(sessionId);
        if (previous) {
          try { previous.notification.close(); } catch { /* already closed */ }
          infoLive.delete(sessionId);
        }
      }

      const options = {
        body,
        // The tone is synthesized below; suppressing the OS chime keeps a
        // single sound and makes the sound switch honest.
        silent: true,
        requireInteraction: blocking,
      };
      if (tagSupported()) options.tag = notificationTag(sessionId, blocking);

      let notification;
      try {
        notification = new Notification(title, options);
      } catch {
        try {
          notification = new Notification(title, { body, silent: true });
        } catch {
          return false;
        }
      }

      playSound(kind, shared.config ? shared.config.sound !== false : true);

      const entry = { notification, at: Date.now() };
      target.set(sessionId, entry);

      notification.onclick = () => {
        release(infoLive, sessionId, notification);
        release(blockingLive, sessionId, notification);
        if (!focusSession(sessionId)) {
          raiseWindow();
        }
        try { notification.close(); } catch { /* ignore */ }
      };
      notification.onclose = () => {
        release(infoLive, sessionId, notification);
        release(blockingLive, sessionId, notification);
      };
      notification.onerror = () => {
        release(infoLive, sessionId, notification);
        release(blockingLive, sessionId, notification);
      };
      return true;
    }

    /**
     * Raise one sample notification so the user can confirm permission, sound
     * and icon. Ignores the hidden-only gate: a test must be visible now.
     */
    const sendTestNotification = async () => {
      if (typeof Notification === 'undefined') {
        setShared({ status: strings().off });
        return;
      }
      let permission = permissionState();
      if (permission === 'default') permission = await requestPermission();
      setShared({ permission });
      if (permission !== 'granted') {
        setShared({ status: permission === 'denied' ? '权限被拒绝，请在浏览器站点设置里允许通知' : '未授予通知权限' });
        return;
      }
      const t = strings();
      const stamp = new Date().toLocaleTimeString();
      const body = `${t.bodyTest}（${stamp}）`;
      // Same silent + fixed tag as real notices, so what is heard matches.
      const options = { body, silent: true };
      if (tagSupported()) options.tag = 'dsh-session-notifier:test';
      try {
        const notification = new Notification(t.titleTest, options);
        notification.onclick = () => {
          raiseWindow();
        };
      } catch {
        setShared({ status: '通知发送失败' });
        return;
      }
      playSound('turn', shared.config ? shared.config.sound !== false : true);
      setShared({ status: `已发送测试通知 ${stamp}` });
    };

    let source = null;
    let retry = null;
    let stopped = false;

    const fetchConfig = async () => {
      try {
        const response = await fetch(`${CHANNEL}/config`, { credentials: 'same-origin' });
        if (!response.ok) return;
        const payload = await response.json();
        setShared({ config: payload.config || null, bounds: payload.bounds || null });
      } catch {
        /* the panel still renders its defaults */
      }
    };

    const saveConfig = async (patch) => {
      try {
        const response = await fetch(`${CHANNEL}/config`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(patch),
        });
        if (!response.ok) {
          setShared({ status: '设置保存失败' });
          return;
        }
        const payload = await response.json();
        setShared({
          config: payload.config || null,
          bounds: payload.bounds || null,
          // The Host answers before it persists (the write restarts the plugin
          // and would otherwise cut this response), so the honest wording is
          // "applied"; durability is confirmed by the next reload.
          status: '已保存',
        });
      } catch {
        setShared({ status: '设置保存失败' });
      }
    };

    const connect = () => {
      if (stopped) return;
      try {
        source = new EventSource(`${CHANNEL}/events`);
      } catch {
        retry = reconnectLater();
        return;
      }

      source.onmessage = (message) => {
        let frame;
        try {
          frame = JSON.parse(message.data);
        } catch {
          return;
        }
        if (frame && frame.type === 'hello') {
          if (typeof frame.notifyOnlyWhenHidden === 'boolean') {
            window.__dshNotifierOnlyWhenHidden = frame.notifyOnlyWhenHidden;
          }
          return;
        }
        if (frame && frame.type === 'settings') {
          setShared({ config: frame.config || null });
          return;
        }
        if (!frame || typeof frame.kind !== 'string') return;

        // Re-read the persisted flag and permission so a toggle from another
        // tab, or a revoked grant, takes effect without a reload.
        const enabled = readEnabled();
        if (enabled !== shared.enabled) setShared({ enabled });
        if (!enabled) return;
        const permission = permissionState();
        if (permission !== shared.permission) setShared({ permission });
        if (permission !== 'granted') return;

        // Blocking notices always arrive; informational ones respect the
        // hidden gate and never interrupt while the user watches that session.
        const blocking = frame.priority === 'blocking';
        if (!blocking) {
          if (window.__dshNotifierOnlyWhenHidden !== false && !watchingNow()) {
            /* the user is away: this is exactly when to notify */
          } else if (window.__dshNotifierOnlyWhenHidden !== false && watchingNow()) {
            return;
          }
        }
        deliver(frame);
      };

      source.onerror = () => {
        try { source.close(); } catch { /* ignore */ }
        if (!stopped) retry = reconnectLater();
      };
    };

    function reconnectLater() {
      return setTimeout(() => connect(), 5000);
    }

    // ---- header control + settings popover ------------------------------------

    const SETTING_ROWS = [
      { key: 'notifyAssistant', label: '助手新回复', hint: '一条回复完成后提醒' },
      { key: 'notifyTurn', label: '轮次完成', hint: '一轮结束收尾时提醒' },
      { key: 'notifySessionDone', label: '会话结束', hint: '会话离开运行列表时提醒' },
      { key: 'notifyApproval', label: '需要确认', hint: '工具执行等待你批准，始终送达' },
      { key: 'notifyQuestion', label: '需要回答', hint: '会话向你提问，始终送达' },
      { key: 'notifyError', label: '会话出错', hint: '异常退出时提醒，不受免打扰限制' },
      { key: 'notifySubagent', label: '子代理完成', hint: '子任务收尾时提醒' },
      { key: 'notifyIdle', label: '转为空闲', hint: '任务停止运行时提醒' },
      { key: 'notifyOnlyWhenHidden', label: '仅页面隐藏时提醒', hint: '关闭后，正在看的会话也会弹通知' },
      { key: 'sound', label: '提示音', hint: '按事件类型合成音色，关闭则完全静音' },
      { key: 'summary', label: '正文显示详情', hint: '关闭后横幅只显示会话名，内容不进通知中心' },
    ];

    const NUMERIC_ROWS = [
      { key: 'dedupeWindowMs', label: '合并窗口', unit: 'ms', min: 0, max: 60000, step: 500 },
      { key: 'maxBodyChars', label: '正文长度', unit: '字', min: 20, max: 400, step: 10 },
    ];

    const styles = {
      trigger: {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '28px',
        height: '28px',
        padding: 0,
        border: 'none',
        borderRadius: '6px',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)',
        cursor: 'pointer',
        flex: 'none',
      },
      panel: {
        position: 'absolute',
        top: 'calc(100% + 6px)',
        right: 0,
        zIndex: 1200,
        width: '316px',
        maxHeight: 'min(70vh, 620px)',
        overflowY: 'auto',
        padding: '12px',
        borderRadius: 'var(--dsw-radius-lg, 12px)',
        border: '1px solid var(--dsw-alias-border-l1)',
        // --dsw-specific-menu is a translucent material (#303136a3 in dark).
        // Official menus pair it with a backdrop blur; using it bare lets the
        // conversation text show through once a narrow window puts the panel
        // over content. Flatten it onto an opaque layer instead, so the panel
        // keeps the theme's menu tint but reads as a solid surface at any size.
        backgroundColor: 'var(--dsw-alias-bg-layer-2, #2c2c2e)',
        backgroundImage: 'linear-gradient(var(--dsw-specific-menu, transparent), var(--dsw-specific-menu, transparent))',
        isolation: 'isolate',
        boxShadow: 'var(--dsw-elevation-prominent)',
        color: 'var(--dsw-alias-label-secondary)',
        fontSize: '12px',
        lineHeight: '18px',
      },
      row: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
        padding: '5px 0',
      },
      rowText: { display: 'flex', flexDirection: 'column', minWidth: 0 },
      rowLabel: { color: 'var(--dsw-alias-label-primary)' },
      rowHint: { color: 'var(--dsw-alias-label-tertiary)', fontSize: '11px', lineHeight: '15px' },
      rule: { borderTop: '1px solid var(--dsw-alias-border-l2)', margin: '8px 0' },
      title: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        color: 'var(--dsw-alias-label-primary)',
        fontWeight: 500,
        marginBottom: '8px',
      },
      footer: { marginTop: '10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' },
      note: { color: 'var(--dsw-alias-label-tertiary)', fontSize: '11px' },
      button: {
        padding: '4px 10px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-interactive-bg-hover)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        cursor: 'pointer',
      },
      number: {
        width: '76px',
        padding: '3px 6px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-surface-primary, transparent)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        textAlign: 'right',
      },
      text: {
        width: '68px',
        padding: '3px 6px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-surface-primary, transparent)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        textAlign: 'center',
      },
    };

    // Mirrors the host's own switch: off track is a visible border tone, the
    // checked track is the brand fill, and the thumb switches between the
    // on-label foreground and --dsw-alias-switch-thumb. That last pair matters
    // in dark mode, where the brand fill is near white: a white thumb on it
    // would be invisible. (--dsw-alias-surface-primary does not exist.)
    function Switch({ checked, onChange, label }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked ? 'true' : 'false',
        'aria-label': label,
        onClick: () => onChange(!checked),
        style: {
          boxSizing: 'border-box',
          position: 'relative',
          flex: 'none',
          width: '36px',
          height: '20px',
          padding: '2px',
          border: 'none',
          borderRadius: '999px',
          cursor: 'pointer',
          background: checked
            ? 'var(--dsw-alias-brand-primary, #5b8def)'
            : 'var(--dsw-alias-border-l3, rgba(127,127,127,.35))',
          transition: 'background .15s ease',
        },
      }, h('span', {
        'aria-hidden': 'true',
        style: {
          display: 'block',
          width: '16px',
          height: '16px',
          borderRadius: '50%',
          background: checked
            ? 'var(--dsw-alias-label-primary-foreground, #fff)'
            : 'var(--dsw-alias-switch-thumb, #8b8b8b)',
          transition: 'transform .12s',
          transform: checked ? 'translateX(16px)' : 'translateX(0)',
        },
      }));
    }

    const DEFAULTS_FOR_PANEL = {
      enabled: true,
      notifyAssistant: true,
      notifyTurn: true,
      notifySessionDone: true,
      notifyApproval: true,
      notifyQuestion: true,
      notifyError: true,
      notifySubagent: false,
      notifyIdle: false,
      notifyOnlyWhenHidden: true,
      sound: true,
      summary: true,
      quietHours: false,
      quietStart: '22:00',
      quietEnd: '08:00',
      dedupeWindowMs: 5000,
      maxBodyChars: 96,
    };

    function SettingsPanel({ onClose }) {
      const [state, setState] = React.useState({ ...shared });

      React.useEffect(() => {
        const listener = (next) => setState({ ...next });
        listeners.add(listener);
        void fetchConfig();
        return () => listeners.delete(listener);
      }, []);

      React.useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape') onClose();
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
      }, [onClose]);

      const config = state.config || DEFAULTS_FOR_PANEL;
      const bounds = state.bounds || {};
      const t = strings();

      /**
       * Apply the change locally at once, then persist.
       *
       * Persisting through the Host restarts this plugin (the config editor
       * reconciles profile patches), so the authoritative echo can lag by a
       * whole reload. Tracking the switch optimistically keeps it responsive
       * and the Host response simply confirms the same value.
       */
      const setConfig = (localPatch, remotePatch = localPatch) => {
        setState((previous) => ({
          ...previous,
          config: { ...(previous.config || DEFAULTS_FOR_PANEL), ...localPatch },
        }));
        // Keep the shared snapshot in step so a reconnect or a settings echo
        // cannot snap the switch back to the pre-click value.
        setShared({ config: { ...(shared.config || DEFAULTS_FOR_PANEL), ...localPatch } });
        void saveConfig(remotePatch);
      };

      const enableToggle = async () => {
        if (!state.enabled) {
          writeEnabled(true);
          const result = await requestPermission();
          setShared({ enabled: true, permission: result, status: result === 'granted' ? '已开启系统通知' : `权限未授予：${result}` });
          return;
        }
        if (state.permission !== 'granted') {
          const result = await requestPermission();
          setShared({ enabled: true, permission: result, status: result === 'granted' ? '已开启系统通知' : `权限未授予：${result}` });
          return;
        }
        writeEnabled(false);
        setShared({ enabled: false, status: '已关闭系统通知' });
      };

      const permissionLine = () => {
        if (state.permission === 'unsupported') return '当前浏览器不支持系统通知';
        if (state.permission === 'granted') return '系统通知权限已授予';
        if (state.permission === 'denied') return '权限被拒绝，请在浏览器站点设置里允许通知';
        return '尚未授予系统通知权限';
      };

      const head = h('div', { style: styles.title }, [
        h('span', { key: 'k' }, t.panelTitle),
        h('button', {
          key: 'x',
          type: 'button',
          'aria-label': '关闭设置',
          onClick: onClose,
          style: { ...styles.trigger, width: '22px', height: '22px' },
        }, '×'),
      ]);

      const enableRow = h('div', { style: styles.row, key: 'enable' }, [
        h('div', { key: 't', style: styles.rowText }, [
          h('span', { key: 'l', style: styles.rowLabel }, t.enable),
          h('span', { key: 'h', style: styles.rowHint }, permissionLine()),
        ]),
        h(Switch, {
          key: 's',
          checked: state.enabled && state.permission === 'granted',
          onChange: () => void enableToggle(),
          label: t.enable,
        }),
      ]);

      const toggleRows = SETTING_ROWS.map((row) => h('div', { style: styles.row, key: row.key }, [
        h('div', { key: 't', style: styles.rowText }, [
          h('span', { key: 'l', style: styles.rowLabel }, row.label),
          h('span', { key: 'h', style: styles.rowHint }, row.hint),
        ]),
        h(Switch, {
          key: 's',
          checked: config[row.key] === true,
          // Apply locally first so the switch tracks the click immediately,
          // then let the Host confirm. Without this the control looks dead
          // until the round-trip lands.
          onChange: (next) => setConfig({ [row.key]: next }, { [row.key]: next }),
          label: row.label,
        }),
      ]));

      const numberRows = NUMERIC_ROWS.map((row) => {
        const limit = bounds[row.key] || row;
        return h('div', { style: styles.row, key: row.key }, [
          h('div', { key: 't', style: styles.rowText }, [
            h('span', { key: 'l', style: styles.rowLabel }, row.label),
            h('span', { key: 'h', style: styles.rowHint }, `${limit.min}–${limit.max} ${row.unit}`),
          ]),
          h('input', {
            key: 'i',
            type: 'number',
            min: limit.min,
            max: limit.max,
            step: row.step,
            value: String(config[row.key] ?? limit.min),
            'aria-label': row.label,
            style: styles.number,
            onChange: (event) => {
              const value = Number(event.target.value);
              if (!Number.isFinite(value)) return;
              setConfig({ [row.key]: value });
            },
          }),
        ]);
      });

      // Quiet hours: an overnight range silences informational notices only.
      const quietRows = [
        h('div', { style: styles.row, key: 'quietHours' }, [
          h('div', { key: 't', style: styles.rowText }, [
            h('span', { key: 'l', style: styles.rowLabel }, '免打扰时段'),
            h('span', { key: 'h', style: styles.rowHint }, '只静音信息类；审批、提问与出错不受影响'),
          ]),
          h(Switch, {
            key: 's',
            checked: config.quietHours === true,
            onChange: (next) => setConfig({ quietHours: next }),
            label: '免打扰时段',
          }),
        ]),
      ];
      if (config.quietHours === true) {
        quietRows.push(h('div', { style: styles.row, key: 'quietRange' }, [
          h('div', { key: 't', style: styles.rowText }, [
            h('span', { key: 'l', style: styles.rowLabel }, '起止时间'),
            h('span', { key: 'h', style: styles.rowHint }, '支持跨午夜，如 22:00 → 08:00'),
          ]),
          h('div', { key: 'i', style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
            h('input', {
              key: 's',
              type: 'time',
              value: String(config.quietStart || '22:00'),
              'aria-label': '免打扰开始时间',
              style: styles.text,
              onChange: (event) => setConfig({ quietStart: event.target.value }),
            }),
            h('span', { key: 'd', style: { color: 'var(--dsw-alias-label-tertiary)' } }, '→'),
            h('input', {
              key: 'e',
              type: 'time',
              value: String(config.quietEnd || '08:00'),
              'aria-label': '免打扰结束时间',
              style: styles.text,
              onChange: (event) => setConfig({ quietEnd: event.target.value }),
            }),
          ]),
        ]));
      }

      const testButton = h('button', {
        key: 'test',
        type: 'button',
        style: { ...styles.button, width: '100%', marginTop: '2px' },
        onClick: () => void sendTestNotification(),
      }, t.testButton);

      return h('div', {
        role: 'dialog',
        'aria-label': t.panelTitle,
        style: styles.panel,
        onClick: (event) => event.stopPropagation(),
      }, [
        head,
        enableRow,
        h('div', { key: 'r1', style: styles.rule, 'aria-hidden': 'true' }),
        ...toggleRows,
        h('div', { key: 'r2', style: styles.rule, 'aria-hidden': 'true' }),
        ...quietRows,
        h('div', { key: 'r3', style: styles.rule, 'aria-hidden': 'true' }),
        ...numberRows,
        h('div', { key: 'r4', style: styles.rule, 'aria-hidden': 'true' }),
        testButton,
        h('div', { key: 'f', style: styles.footer }, [
          h('span', { key: 'n', style: styles.note }, state.status || '设置在主机端持久化'),
          h('button', {
            key: 'b',
            type: 'button',
            style: styles.button,
            onClick: () => void fetchConfig(),
          }, t.refresh),
        ]),
      ]);
    }

    /**
     * Header bell drawn in the host's line-icon language (24 grid, 1.8 stroke,
     * round caps) instead of the platform's colourful bell emoji. `currentColor`
     * follows the header's secondary/primary label colour in both themes. When
     * armed, a small ripple at the upper right says "ringing"; the muted state
     * keeps the same silhouette with a slash through it instead.
     */
    function BellIcon({ muted = false }) {
      return h('svg', {
        viewBox: '0 0 24 24',
        width: 16,
        height: 16,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
        style: { display: 'block' },
      }, [
        h('path', { key: 'bell', d: 'M10.268 21a2 2 0 0 0 3.464 0' }),
        h('path', { key: 'body', d: 'M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326' }),
        muted
          ? h('path', { key: 'mute', d: 'M4 4l16 16', strokeWidth: 1.6 })
          : h('path', { key: 'ring', d: 'M19.6 3.7c1.05.95 1.7 2.2 1.85 3.55' }),
      ]);
    }

    function NotifierButton() {
      const [open, setOpen] = React.useState(false);
      const [state, setState] = React.useState({ ...shared });
      const rootRef = React.useRef(null);

      React.useEffect(() => {
        const listener = (next) => setState({ ...next });
        listeners.add(listener);
        const refresh = () => setShared({ permission: permissionState() });
        const timer = setInterval(refresh, 2000);
        return () => {
          listeners.delete(listener);
          clearInterval(timer);
        };
      }, []);

      React.useEffect(() => {
        if (!open) return;
        const onPointerDown = (event) => {
          const root = rootRef.current;
          if (root && !root.contains(event.target)) setOpen(false);
        };
        document.addEventListener('pointerdown', onPointerDown);
        return () => document.removeEventListener('pointerdown', onPointerDown);
      }, [open]);

      React.useEffect(() => {
        if (open) void fetchConfig();
      }, [open]);

      // Blocking notices still pending: shown as a badge so the bell is
      // actionable even when the notification center was dismissed.
      const armed = state.enabled && state.permission === 'granted';
      const label = armed ? '会话通知已开启' : '会话通知未开启';

      return h('div', { ref: rootRef, style: { position: 'relative', display: 'inline-flex' } }, [
        h('button', {
          key: 'trigger',
          type: 'button',
          title: `${label} · 点击配置`,
          'aria-label': label,
          'aria-haspopup': 'dialog',
          'aria-expanded': open ? 'true' : 'false',
          onClick: () => setOpen((value) => !value),
          style: {
            ...styles.trigger,
            ...(open ? {
              background: 'var(--dsw-alias-interactive-bg-hover)',
              color: 'var(--dsw-alias-label-primary)',
            } : {}),
          },
        }, h(BellIcon, { muted: !armed })),
        open ? h(SettingsPanel, { key: 'panel', onClose: () => setOpen(false) }) : null,
      ]);
    }

    return {
      inject: ['slots'],
      // Underscored test seams: let a harness drive delivery and composition
      // without emulating React. Nothing else uses them.
      __test: Object.freeze({
        deliver,
        compose,
        sendTestNotification,
        playSound,
        shared,
        settingsView: () => ({ ...shared }),
        setShared,
        SettingsPanel,
        Switch,
        DEFAULTS_FOR_PANEL,
      }),
      apply(ctx) {
        const workspace = ctx.get('uiWorkspace');
        if (workspace && typeof workspace.openSession === 'function') {
          openSession = (id) => workspace.openSession(id);
        }

        // Follow the interface language so banner copy matches the app.
        try {
          const locale = ctx.get('locale');
          if (locale && typeof locale.getSnapshot === 'function') {
            const snapshot = locale.getSnapshot();
            const id = typeof snapshot?.locale === 'string' ? snapshot.locale : '';
            if (id) setShared({ locale: id.toLowerCase().startsWith('en') ? 'en' : 'zh' });
          }
          if (locale && typeof locale.subscribe === 'function') {
            ctx.effect(() => locale.subscribe(() => {
              const snapshot = locale.getSnapshot();
              const id = typeof snapshot?.locale === 'string' ? snapshot.locale : '';
              if (id) setShared({ locale: id.toLowerCase().startsWith('en') ? 'en' : 'zh' });
            }), 'dsh-session-notifier: locale');
          }
        } catch {
          /* the panel falls back to Chinese copy */
        }

        connect();
        void fetchConfig();

        // `order` only ranks registrations inside this slot; it cannot outrank
        // a theme that prepends straight into the utilities row. Measured on a
        // live host: bloom's switcher landed at x=1361 and this control at
        // x=1452, i.e. to its right. So register with the lowest order and then
        // move the element to sit before any `.dsh-bloom-switcher` sibling.
        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: '@makooo/dsh-session-notifier',
          order: -1000,
        }, NotifierButton));

        const placeBeforeThemeSwitcher = () => {
          if (typeof document === 'undefined') return;
          const utilities = document.querySelector('[class*="_headerUtilities"]');
          if (!utilities) return;
          const switcher = utilities.querySelector('.dsh-bloom-switcher');
          if (!switcher) return;
          // Find our wrapper: the bell button's parent inside this row.
          const bell = utilities.querySelector("button[aria-label*='会话通知']");
          const mine = bell && bell.parentElement;
          if (!mine || mine === switcher) return;
          if (mine.compareDocumentPosition(switcher) & Node.DOCUMENT_POSITION_PRECEDING) {
            utilities.insertBefore(mine, switcher);
          }
        };

        // Re-run whenever the row's contents change: a theme may install its
        // switcher after us, and a session switch rebuilds the header.
        ctx.effect(() => {
          if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return () => {};
          placeBeforeThemeSwitcher();
          const observer = new MutationObserver(() => placeBeforeThemeSwitcher());
          observer.observe(document.body, { childList: true, subtree: true });
          return () => observer.disconnect();
        }, 'dsh-session-notifier: header placement');

        ctx.effect(() => () => {
          stopped = true;
          if (retry) clearTimeout(retry);
          if (source) {
            try { source.close(); } catch { /* ignore */ }
          }
          for (const entry of [...infoLive.values(), ...blockingLive.values()]) {
            try { entry.notification.close(); } catch { /* ignore */ }
          }
          infoLive.clear();
          blockingLive.clear();
          listeners.clear();
          if (audioContext) {
            try { void audioContext.close(); } catch { /* ignore */ }
            audioContext = null;
          }
        }, '@makooo/dsh-session-notifier client cleanup');
      },
    };
  },
});
