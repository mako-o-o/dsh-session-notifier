/**
 * Host half of @makooo/dsh-session-notifier.
 *
 * Observes durable session events, applies the notification policy (per-kind
 * switches, quiet hours, dedupe windows, sub-agent classification), and queues
 * structured notices for the Client half, which composes the text, plays the
 * sound and raises the system notification.
 *
 * The Host never depends on the page being focused: the queue survives hidden
 * tabs, minimized windows and tab switches.
 */

import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const CHANNEL = '/dsh-session-notifier';
const MAX_EVENTS = 200;
/** Windows helper that raises the DSH Desktop main window (see raise-window.ps1). */
const RAISE_SCRIPT = fileURLToPath(new URL('./raise-window.ps1', import.meta.url));

/**
 * Whether this Host runs inside the DSH Desktop application.
 *
 * Desktop launches the profile runner through Electron's RunAsNode mode, so
 * `process.versions.electron` is set; the npm CLI (`dsh web`) has no Electron.
 */
function isDesktopHost() {
  return process.versions.electron !== undefined || process.env.DSH_PROFILE === 'desktop';
}

let raisingWindow = false;

/**
 * Bring the DSH Desktop window to the foreground.
 *
 * The Desktop page lives on `dsh-app://app/` inside Electron. There
 * `window.focus()` only touches the renderer object: a minimized, tray-hidden
 * or covered window stays where it is, and the Desktop preload exposes no
 * focus API. The Host is a child of the Electron main process, so on Windows
 * it can ask the OS to restore and foreground that process's window through
 * `raise-window.ps1`. Every other environment answers `ok: false` and the
 * page keeps its old `window.focus()` behaviour.
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
function raiseDesktopWindow() {
  if (!isDesktopHost()) return Promise.resolve({ ok: false, reason: 'not-desktop' });
  if (process.platform !== 'win32') return Promise.resolve({ ok: false, reason: 'unsupported-platform' });
  if (raisingWindow) return Promise.resolve({ ok: false, reason: 'busy' });
  raisingWindow = true;
  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      raisingWindow = false;
      resolve(value);
    };
    let child;
    try {
      child = spawn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', RAISE_SCRIPT, '-ProcessId', String(process.ppid),
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      finish({ ok: false, reason: 'spawn-failed' });
      return;
    }
    try { child.stdout.setEncoding('utf8'); } catch { /* the close handler still reports */ }
    child.stdout.on('data', (chunk) => { out += chunk; });
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish({ ok: false, reason: 'timeout' });
    }, 10000);
    child.on('error', () => { clearTimeout(timer); finish({ ok: false, reason: 'spawn-failed' }); });
    child.on('close', () => {
      clearTimeout(timer);
      const ok = /(?:^|\r?\n)FOCUSED=1\s*$/.test(out);
      finish(ok ? { ok: true } : { ok: false, reason: 'not-focused' });
    });
  });
}

const DEFAULTS = Object.freeze({
  enabled: true,
  notifyAssistant: true,
  notifyTurn: true,
  notifySessionDone: true,
  notifyApproval: true,
  notifyQuestion: true,
  notifyError: true,
  notifySubagent: false,
  notifyIdle: false,
  sound: true,
  summary: true,
  quietHours: false,
  quietStart: '22:00',
  quietEnd: '08:00',
  notifyOnlyWhenHidden: true,
  dedupeWindowMs: 5000,
  maxBodyChars: 96,
});

/** Booleans the settings panel may toggle. */
const BOOLEAN_KEYS = Object.freeze([
  'enabled',
  'notifyAssistant',
  'notifyTurn',
  'notifySessionDone',
  'notifyApproval',
  'notifyQuestion',
  'notifyError',
  'notifySubagent',
  'notifyIdle',
  'sound',
  'summary',
  'quietHours',
  'notifyOnlyWhenHidden',
]);

const STRING_KEYS = Object.freeze(['quietStart', 'quietEnd']);

const LIMITS = Object.freeze({
  dedupeWindowMs: { min: 0, max: 60000 },
  maxBodyChars: { min: 20, max: 400 },
});

/** Legacy field names accepted on read so an older patch row keeps working. */
const ALIASES = Object.freeze({ notifyTurnEnd: 'notifyTurn' });

/** Blocking notices ask the user to act; they are never suppressed by quiet hours. */
const BLOCKING_KINDS = Object.freeze(['approval', 'question']);

/**
 * Same-session guards for facts that arrive through more than one event.
 *
 * A question reaches this plugin twice (the tool call and the question request)
 * and a failure can reach it twice (the turn ending in error and the session
 * error event). Their dedupe keys are built from different fields, so the
 * general window cannot collapse them. The windows below are far shorter than
 * the time a person needs to answer or to trigger a genuinely new failure, so
 * they remove the duplicate without hiding a real second request.
 */
const KIND_GUARD_MS = Object.freeze({ approval: 1200, question: 1200, error: 2500 });

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block && (block.type === 'text' || typeof block.text === 'string'))
    .map((block) => String(block.text ?? ''))
    .join('\n')
    .trim();
}

function truncate(input, limit) {
  const text = String(input ?? '').replace(/\s+/g, ' ').trim();
  const max = Number(limit) > 0 ? Number(limit) : 96;
  if (!text) return '';
  // Truncate by code point so a surrogate pair is never split.
  const points = Array.from(text);
  return points.length > max ? `${points.slice(0, Math.max(1, max - 1)).join('')}…` : text;
}

function plainReason(reason) {
  if (reason === undefined || reason === null) return '';
  if (typeof reason === 'string') return reason;
  if (typeof reason === 'object') {
    if (typeof reason.kind === 'string') return reason.kind;
    if (typeof reason.reason === 'string') return reason.reason;
  }
  return String(reason);
}

/** Coerce one raw settings value onto the declared default's type. */
function coerceValue(key, raw, current) {
  const fallback = current;
  if (typeof fallback === 'boolean') {
    if (typeof raw === 'boolean') return raw;
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return fallback;
  }
  if (typeof fallback === 'string') {
    return typeof raw === 'string' ? raw.slice(0, 32) : fallback;
  }
  const limit = LIMITS[key];
  const number = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(number)) return fallback;
  const minimum = limit ? limit.min : 0;
  const maximum = limit ? limit.max : Number.MAX_SAFE_INTEGER;
  return Math.min(maximum, Math.max(minimum, Math.round(number)));
}

/** `HH:MM` -> minute of day, or undefined for a value we should ignore. */
function parseClockMinutes(value) {
  if (typeof value !== 'string') return undefined;
  const match = /^(\d{1,2}):(\d{2})/u.exec(value.trim());
  if (match === null) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return undefined;
  return hour * 60 + minute;
}

/** Whether the current wall clock falls inside the (possibly overnight) window. */
function quietHoursActive(nowMinutes, startMinutes, endMinutes) {
  if (startMinutes === endMinutes) return false;
  if (startMinutes < endMinutes) return nowMinutes >= startMinutes && nowMinutes < endMinutes;
  return nowMinutes >= startMinutes || nowMinutes < endMinutes;
}

function priorityOf(kind) {
  return BLOCKING_KINDS.includes(kind) ? 'blocking' : 'info';
}

export function apply(ctx, rawConfig) {
  const raw = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  const initial = { ...DEFAULTS };
  for (const [alias, key] of Object.entries(ALIASES)) {
    if (raw[alias] !== undefined && raw[key] === undefined) initial[key] = coerceValue(key, raw[alias], initial[key]);
  }
  for (const key of [...BOOLEAN_KEYS, ...STRING_KEYS, ...Object.keys(LIMITS)]) {
    if (raw[key] !== undefined) initial[key] = coerceValue(key, raw[key], initial[key]);
  }
  const config = initial;

  const events = [];
  /** kind+session -> last emission time, for the generic dedupe window. */
  const seen = new Map();
  /** kind+session -> last emission time, for the duplicate-source guards. */
  const guardSeen = new Map();
  /** per-session last turn notice, so a reply plus its turn end stay one notice. */
  const repliedSessions = new Map();
  /** sessionId -> { label, subagent }, retained after the row disappears. */
  const sessionFacts = new Map();
  let seq = 0;

  /**
   * Persist one settings patch into the bundle row so the choice survives a
   * reload. The editor refuses when a higher layer overrides the row, so the
   * in-memory value still applies for this process.
   */
  const persist = async (patch) => {
    const entry = ctx.fiber && ctx.fiber.entry;
    const editor = ctx.get('configEditor');
    if (entry === undefined || entry === null || !editor || typeof editor.edit !== 'function') return false;
    try {
      await editor.edit(entry, (current) => ({ ...(current || {}), ...patch }));
      return true;
    } catch {
      return false;
    }
  };

  const titleOf = (session) => {
    try {
      const service = ctx.get('sessionTitle');
      const snapshot = service && typeof service.get === 'function' ? service.get(session) : undefined;
      if (snapshot && typeof snapshot.title === 'string' && snapshot.title) return snapshot.title;
    } catch {
      /* title is cosmetic; never block a notification for it */
    }
    const id = session && typeof session.id === 'string' ? session.id : '';
    return id ? `会话 ${id.slice(0, 8)}` : 'DSH 会话';
  };

  /** Remember the label and sub-agent classification of one session. */
  const remember = (session) => {
    if (!session || typeof session.id !== 'string') return;
    const label = titleOf(session);
    const subagent = Boolean(session.header && session.header.origin === 'subagent');
    sessionFacts.set(session.id, { label, subagent });
  };

  const labelOf = (sessionId) => {
    const facts = sessionFacts.get(sessionId);
    if (facts) return facts.label;
    return sessionId ? `会话 ${String(sessionId).slice(0, 8)}` : 'DSH 会话';
  };

  const isSubagent = (sessionId) => sessionFacts.get(sessionId)?.subagent === true;

  /** Whether the current local time is inside a configured quiet window. */
  const quietNow = (kind) => {
    if (!config.quietHours) return false;
    if (BLOCKING_KINDS.includes(kind) || kind === 'error') return false;
    const start = parseClockMinutes(config.quietStart);
    const end = parseClockMinutes(config.quietEnd);
    if (start === undefined || end === undefined) return false;
    const now = new Date();
    return quietHoursActive(now.getHours() * 60 + now.getMinutes(), start, end);
  };

  /** Which per-event switch governs one kind. Sub-agent runs follow their own switch. */
  const kindEnabled = (kind, sessionId) => {
    if (config.enabled !== true) return false;
    if (kind !== 'subagent' && isSubagent(sessionId)) return config.notifySubagent === true;
    switch (kind) {
      case 'assistant': return config.notifyAssistant === true;
      case 'turn': return config.notifyTurn === true;
      case 'sessionDone': return config.notifySessionDone === true;
      case 'approval': return config.notifyApproval === true;
      case 'question': return config.notifyQuestion === true;
      case 'error': return config.notifyError === true;
      case 'subagent': return config.notifySubagent === true;
      case 'idle': return config.notifyIdle === true;
      default: return false;
    }
  };

  const enqueue = (notice) => {
    const sessionId = String(notice.sessionId ?? '');
    let kind = String(notice.kind ?? 'info');
    if (kind !== 'subagent' && sessionId && isSubagent(sessionId)) kind = 'subagent';
    if (!kindEnabled(kind, sessionId)) return;
    if (quietNow(kind)) return;

    const now = Date.now();

    const guardMs = KIND_GUARD_MS[kind];
    if (guardMs !== undefined) {
      const guardKey = `${kind}:${sessionId}`;
      const at = guardSeen.get(guardKey);
      if (typeof at === 'number' && now - at < guardMs) return;
      guardSeen.set(guardKey, now);
      if (guardSeen.size > 200) {
        for (const [key, stamp] of guardSeen) {
          if (now - stamp > 10000) guardSeen.delete(key);
        }
      }
    }

    const dedupeKey = notice.dedupeKey || `${kind}:${sessionId}`;
    const previous = seen.get(dedupeKey);
    if (typeof previous === 'number' && now - previous < Number(config.dedupeWindowMs || 0)) return;
    seen.set(dedupeKey, now);
    if (seen.size > 500) {
      for (const [key, at] of seen) if (now - at > 60000) seen.delete(key);
    }

    const priority = priorityOf(kind);
    events.push({
      id: ++seq,
      kind,
      priority,
      sessionId,
      label: truncate(notice.label || labelOf(sessionId), 80),
      // Raw facts; the Client composes the localized text so one language
      // decision lives in one place.
      detail: notice.detail === undefined ? null : notice.detail,
      at: now,
    });
    if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
  };

  // Durable events fire after commit; this is the notification source of truth.
  ctx.on('session/event', (session, event) => {
    if (!event || typeof event.type !== 'string') return;
    const sessionId = session && typeof session.id === 'string' ? session.id : '';
    remember(session);

    switch (event.type) {
      case 'assistant/message': {
        const data = event.data || {};
        if (data.interrupted === true) return;
        const body = textOf(data.message && data.message.content);
        if (!body) return;
        // The closing summary of the same turn would otherwise raise a second
        // notification for one reply.
        repliedSessions.set(sessionId, Date.now());
        enqueue({ kind: 'assistant', sessionId, label: titleOf(session), detail: { text: body } });
        return;
      }
      case 'turn/end': {
        const reason = plainReason(event.data && event.data.reason);
        if (reason === 'error') {
          enqueue({ kind: 'error', sessionId, label: titleOf(session), detail: { text: 'turn-error' } });
          return;
        }
        const repliedAt = repliedSessions.get(sessionId);
        if (reason === 'completed' && typeof repliedAt === 'number' && Date.now() - repliedAt < 6000) {
          repliedSessions.delete(sessionId);
          return;
        }
        enqueue({
          kind: 'turn',
          sessionId,
          label: titleOf(session),
          detail: { reason },
          dedupeKey: `turn:${sessionId}`,
        });
        return;
      }
      // A question is announced by `user-questions/request` below, which fires
      // while the prompt is actually waiting and carries the question text and
      // header. The `tool/call` for the same ask used to enqueue here too, with
      // a different dedupe key, so one prompt produced two banners at once.
      default:
        return;
    }
  });

  ctx.on('session/created', (session) => {
    remember(session);
  });

  // Waterfall taps: observe only, always delegate. Never claim the decision.
  ctx.on('approval/request', (request, next) => {
    try {
      if (request && request.agent) {
        const session = request.agent.session;
        remember(session);
        enqueue({
          kind: 'approval',
          sessionId: session && typeof session.id === 'string' ? session.id : '',
          label: titleOf(session),
          detail: {
            toolName: typeof request.toolName === 'string' ? request.toolName : '',
            reason: typeof request.reason === 'string' ? request.reason : '',
            displayReason: request.displayReason ?? null,
          },
          // Same request never notifies twice; different requests each do.
          dedupeKey: `approval:${String(request.callId ?? '')}:${String(request.toolName ?? '')}`,
        });
      }
    } catch {
      /* containment: notification must never affect approval dispatch */
    }
    return next();
  }, { global: true, prepend: true });

  ctx.on('user-questions/request', (request, next) => {
    try {
      if (request) {
        const session = request.agent && request.agent.session;
        if (session) remember(session);
        const first = Array.isArray(request.questions) && request.questions[0] ? request.questions[0] : undefined;
        enqueue({
          kind: 'question',
          sessionId: session && typeof session.id === 'string' ? session.id : '',
          label: titleOf(session),
          detail: {
            question: typeof first?.question === 'string' ? first.question : '',
            header: typeof first?.header === 'string' ? first.header : '',
            planReview: first?.intent === 'plan-review',
          },
          dedupeKey: `question:${String(request.wait?.callId ?? '')}:${String(first?.id ?? '')}`,
        });
      }
    } catch {
      /* containment */
    }
    return next();
  }, { global: true, prepend: true });

  ctx.on('subagent/end', (info) => {
    try {
      const parent = info && typeof info.parentSessionId === 'string' ? info.parentSessionId : '';
      const stop = info && info.stopReason;
      enqueue({
        kind: 'subagent',
        sessionId: info && typeof info.id === 'string' ? info.id : '',
        label: labelOf(info && typeof info.id === 'string' ? info.id : parent),
        detail: { parentSessionId: parent, stopReason: plainReason(stop) },
        dedupeKey: `subagent:${String(info?.runId ?? info?.id ?? '')}`,
      });
    } catch {
      /* containment */
    }
  });

  ctx.on('api-session/error', (sessionId, message) => {
    const id = String(sessionId ?? '');
    const text = truncate(message, 200);
    enqueue({
      kind: 'error',
      sessionId: id,
      label: labelOf(id),
      detail: { text },
      // Different errors in the same window each notify; repeats do not.
      dedupeKey: `error:${id}:${text.slice(0, 96)}`,
    });
  });

  ctx.on('api-session/status', (sessionId, running) => {
    if (running !== false) return;
    const id = String(sessionId ?? '');
    enqueue({ kind: 'idle', sessionId: id, label: labelOf(id), detail: null });
  });

  // A session leaving the live registry has finished its work.
  ctx.on('api-session/removed', (sessionId) => {
    const id = String(sessionId ?? '');
    enqueue({
      kind: 'sessionDone',
      sessionId: id,
      label: labelOf(id),
      detail: null,
      dedupeKey: `sessionDone:${id}`,
    });
    sessionFacts.delete(id);
    repliedSessions.delete(id);
  });

  // HTTP carriers: the page can be hidden and still receive frames.
  ctx.inject(['connection', 'webServer'], (raw) => {
    const scope = raw;
    /** Open SSE pages, so a settings write reaches every tab. */
    const settingsClients = new Set();

    const send = (res, item) => {
      try {
        res.write(`data: ${JSON.stringify(item)}\n\n`);
      } catch {
        /* a closed socket is handled by the close listeners */
      }
    };

    const serveEvents = (res, req) => {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      send(res, {
        type: 'hello',
        notifyOnlyWhenHidden: config.notifyOnlyWhenHidden === true,
        sound: config.sound === true,
        summary: config.summary === true,
        now: Date.now(),
      });

      const client = { cursor: seq, res };
      settingsClients.add(client);

      const tick = () => {
        if (client.cursor < seq) {
          for (const item of events) {
            if (item.id <= client.cursor) continue;
            client.cursor = item.id;
            send(res, item);
          }
        }
        try {
          res.write(': ping\n\n');
        } catch {
          /* ignore */
        }
      };
      const timer = setInterval(tick, 300);
      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        settingsClients.delete(client);
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
    };

    const settingsView = () => ({
      config: {
        enabled: config.enabled === true,
        notifyAssistant: config.notifyAssistant === true,
        notifyTurn: config.notifyTurn === true,
        notifySessionDone: config.notifySessionDone === true,
        notifyApproval: config.notifyApproval === true,
        notifyQuestion: config.notifyQuestion === true,
        notifyError: config.notifyError === true,
        notifySubagent: config.notifySubagent === true,
        notifyIdle: config.notifyIdle === true,
        sound: config.sound === true,
        summary: config.summary === true,
        quietHours: config.quietHours === true,
        quietStart: String(config.quietStart),
        quietEnd: String(config.quietEnd),
        notifyOnlyWhenHidden: config.notifyOnlyWhenHidden === true,
        dedupeWindowMs: Number(config.dedupeWindowMs) || 0,
        maxBodyChars: Number(config.maxBodyChars) || 96,
      },
      bounds: LIMITS,
    });

    const readJson = async (req) => {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        size += buffer.length;
        if (size > 65536) throw new Error('settings payload too large');
        chunks.push(buffer);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    };

    const replyJson = (res, status, value) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    };

    const handler = async (req, res) => {
      let rejection;
      try {
        rejection = scope.connection.requestRejection(req);
      } catch {
        rejection = undefined;
      }
      if (rejection !== undefined) {
        res.writeHead(rejection);
        res.end(rejection === 401 ? 'unauthorized' : 'forbidden');
        return;
      }
      const pathname = new URL(req.url || '/', 'http://localhost').pathname;
      if (req.method === 'GET' && pathname === `${CHANNEL}/events`) {
        serveEvents(res, req);
        return;
      }
      if (req.method === 'GET' && pathname === `${CHANNEL}/ping`) {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(`ok ${events.length}`);
        return;
      }
      if (pathname === `${CHANNEL}/config`) {
        if (req.method === 'GET') {
          replyJson(res, 200, settingsView());
          return;
        }
        if (req.method === 'POST') {
          let body;
          try {
            body = await readJson(req);
          } catch {
            replyJson(res, 400, { ok: false, error: 'invalid JSON body' });
            return;
          }
          const patch = {};
          for (const key of BOOLEAN_KEYS) {
            if (body && Object.prototype.hasOwnProperty.call(body, key)) {
              patch[key] = coerceValue(key, body[key], config[key]);
            }
          }
          for (const key of STRING_KEYS) {
            if (body && Object.prototype.hasOwnProperty.call(body, key)) {
              patch[key] = coerceValue(key, body[key], config[key]);
            }
          }
          for (const key of Object.keys(LIMITS)) {
            if (body && Object.prototype.hasOwnProperty.call(body, key)) {
              patch[key] = coerceValue(key, body[key], config[key]);
            }
          }
          if (Object.keys(patch).length === 0) {
            replyJson(res, 400, { ok: false, error: 'no known settings in the request' });
            return;
          }
          Object.assign(config, patch);
          // Answer first, persist afterwards. `configEditor.edit()` reconciles
          // the profile patches, which hot-reloads and RESTARTS this plugin —
          // awaiting it here would tear down the very route that owes the
          // response, so every toggle would appear dead.
          replyJson(res, 200, { ok: true, persisted: false, ...settingsView() });
          // Every open page reflects the new settings without a reload.
          for (const client of settingsClients) {
            try {
              send(client.res, { type: 'settings', config: settingsView().config });
            } catch {
              /* a closed page is removed by its own close listener */
            }
          }
          // Keep the write off the response path; the reload it triggers is
          // expected and the new config is what `apply` starts from.
          void persist(patch);
          return;
        }
      }
      if (req.method === 'POST' && pathname === `${CHANNEL}/raise`) {
        replyJson(res, 200, await raiseDesktopWindow());
        return;
      }
      res.writeHead(404);
      res.end('not found');
    };

    scope.effect(() => scope.webServer.register({
      kind: 'prefix',
      path: CHANNEL,
      handler,
    }), `${CHANNEL}: notification channel`);
  });
}
