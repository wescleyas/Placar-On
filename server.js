import http from "node:http";
import os from "node:os";
import { readFile, stat as statFile, writeFile, rename, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { randomBytes, createHmac } from "node:crypto";
import { demoDay } from "./src/demo.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, "public");
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";

const APP_VERSION = "1.7.1";

// Cache persistente em disco. No Render o disco é efêmero (some a cada deploy),
// mas dentro de uma execução ele evita começar do zero depois de um restart.
const DATA_DIR = process.env.PLACAR_DATA_DIR
  ? path.resolve(process.env.PLACAR_DATA_DIR)
  : path.join(__dirname, ".cache");
const STORE_VERSION = 1;

const STARTED_AT = Date.now();

const LS_API = "https://prod-public-api.livescore.com/v1/api/app/date/soccer";
const LS_DETAIL = "https://prod-cdn-public-api.lsmedia1.com/v1/api/app";
const LS_TEAM = "https://prod-cdn-team-api.lsmedia1.com/v1/api/app";
// 64 px: o escudo de 48 px era esticado nos ícones do celular.
const LS_TEAM_IMG = "https://storage.lsmedia1.com/images/team/high/";
const LS_COMP_IMG = "https://storage.lsmedia1.com/images/competition/high/";
const YT_SEARCH = "https://www.youtube.com/results";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const FEED_TTL_LIVE = 45_000;
const FEED_TTL_STATIC = 6 * 60 * 60_000;
const DAY_TTL = 25_000;
const DETAIL_TTL = 45_000;
const LEAGUE_TTL = 5 * 60_000;
const LEADERS_TTL = 30 * 60_000;
const SEASON_LEADERS_TTL = 30 * 60_000;
const VIDEO_TTL = 20 * 60_000;
const TEAM_TTL = 6 * 3_600_000;
const H2H_TTL = 10 * 60_000;
// O que importa é ver os gols do jogo como eles aconteceram. Um resumo de 8,
// 10, 12 minutos continua sendo gravação real; cortar em 8 min descartava
// justamente as compilações mais completas.
const VIDEO_MIN_SECONDS = 30;
const VIDEO_MAX_SECONDS = 45 * 60;
// Muda quando o ranking muda: o cache em disco de uma versão antiga não pode
// continuar servindo a lista antiga por horas.
const VIDEO_STORE = "videos:v4:";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

// ---------------------------------------------------------------- caches ---

const feedCache = new Map(); // yyyymmdd -> { data, expires }
const dayCache = new Map(); // `${date}|${tz}` -> { payload, expires }
const detailCache = new Map(); // eventId -> { data, expires }
const leagueCache = new Map(); // compId|tz -> { data, expires }
const incidentCache = new Map(); // eventId -> { data, expires }
const seasonLeadersCache = new Map(); // compId -> { data, expires }
const videoCache = new Map(); // eventId -> { data, expires }
const eventIndex = new Map(); // eventId -> { home, away, league, kickoff, state, scores }
const streamClients = new Set();

/* ------------------------------------------------- log e métricas --- */

// Log em uma linha JSON: fácil de ler no painel do Render e de filtrar com jq.
const metrics = {
  startedAt: STARTED_AT,
  requests: 0,
  errors: 0,
  routes: new Map(), // pathname -> contagem
  upstream: new Map(), // host -> { ok, fail, lastError, lastAt }
  lastDayBuild: null,
  lastVideoBuild: null,
};

function log(level, event, fields = {}) {
  const line = { t: new Date().toISOString(), level, event, ...fields };
  if (level === "error") console.error(JSON.stringify(line));
  else console.log(JSON.stringify(line));
}

function noteUpstream(url, ok, error) {
  let host = "?";
  try {
    host = new URL(url).host;
  } catch {
    // url relativa: mantém o rótulo genérico
  }
  const entry = metrics.upstream.get(host) || { ok: 0, fail: 0, lastError: null, lastAt: 0 };
  if (ok) entry.ok += 1;
  else {
    entry.fail += 1;
    entry.lastError = String(error?.message || error).slice(0, 160);
  }
  entry.lastAt = Date.now();
  metrics.upstream.set(host, entry);
}

/* --------------------------------------------------- cache em disco --- */

const diskStore = new Map(); // chave -> { savedAt, value }
const storeTimers = new Map();
let storeReady = false;

function storeFile(key) {
  // Nome seguro e estável: a chave vira hash para não escapar do diretório.
  const hash = createHmac("sha1", "placar-store").update(key).digest("hex").slice(0, 24);
  return path.join(DATA_DIR, `${hash}.json`);
}

async function storeLoad() {
  try {
    await mkdir(DATA_DIR, { recursive: true });
    const files = await readdir(DATA_DIR);
    for (const file of files) {
      if (!file.endsWith(".json") || file === "vapid.json") continue;
      try {
        const raw = JSON.parse(await readFile(path.join(DATA_DIR, file), "utf8"));
        if (raw?.key && raw?.value !== undefined) {
          diskStore.set(raw.key, { savedAt: Number(raw.savedAt) || 0, value: raw.value });
        }
      } catch {
        // arquivo corrompido: ignora e segue
      }
    }
    storeReady = true;
    log("info", "store.loaded", { entries: diskStore.size, dir: DATA_DIR });
  } catch (error) {
    storeReady = false;
    log("error", "store.failed", { error: String(error?.message || error) });
  }
}

function storeGet(key, maxAgeMs) {
  const hit = diskStore.get(key);
  if (!hit) return null;
  if (maxAgeMs && Date.now() - hit.savedAt > maxAgeMs) return null;
  return hit.value;
}

// Gravações são agrupadas: durante um dia movimentado o mesmo cache é salvo
// várias vezes por minuto, e um write por disparo custaria I/O sem motivo.
function storeSet(key, value, delay = 1500) {
  if (!storeReady) return;
  diskStore.set(key, { savedAt: Date.now(), value });
  if (storeTimers.has(key)) return;
  storeTimers.set(key, setTimeout(async () => {
    storeTimers.delete(key);
    const entry = diskStore.get(key);
    if (!entry) return;
    const target = storeFile(key);
    const temp = `${target}.${process.pid}.tmp`;
    try {
      await writeFile(temp, JSON.stringify({ key, savedAt: entry.savedAt, value: entry.value }));
      await rename(temp, target);
    } catch (error) {
      log("error", "store.write", { key, error: String(error?.message || error) });
    }
  }, delay));
}

/* ------------------------------------------------------ rate limit --- */

const buckets = new Map(); // `${ip}|${name}` -> { count, resetAt }

function clientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || req.socket?.remoteAddress || "local";
}

/** Janela deslizante simples por IP e rota. Retorna false quando estourou. */
function rateLimit(req, name, max, windowMs) {
  if (process.env.PLACAR_RATE_LIMIT === "0") return true;
  const key = `${clientIp(req)}|${name}`;
  const now = Date.now();
  const entry = buckets.get(key);
  if (!entry || entry.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    if (buckets.size > 5000) {
      for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
    }
    return true;
  }
  if (entry.count >= max) return false;
  entry.count += 1;
  return true;
}

/* -------------------------------------------------- segurança / HTTP --- */

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

// O app não usa script inline; só precisa liberar o player e as imagens
// externas (escudos e capas do YouTube).
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src https://www.youtube.com https://www.youtube-nocookie.com",
  "media-src 'self' https:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

function readBody(req, limit = 32_768) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("Corpo grande demais."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("JSON inválido."));
      }
    });
    req.on("error", reject);
  });
}

function broadcast(message) {
  if (!streamClients.size) return;
  const frame = `data: ${JSON.stringify(message)}\n\n`;
  for (const client of streamClients) {
    try {
      client.write(frame);
    } catch {
      streamClients.delete(client);
    }
  }
}

function lanAddresses() {
  const list = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === "IPv4" && !entry.internal) list.push(entry.address);
    }
  }
  return list;
}

function pruneCache(cache, max) {
  if (cache.size <= max) return;
  const now = Date.now();
  for (const [key, value] of cache) {
    if (!value?.expires || value.expires <= now) cache.delete(key);
  }
  let overflow = cache.size - max;
  for (const key of cache.keys()) {
    if (overflow-- <= 0) break;
    cache.delete(key);
  }
}

/* -------------------------------------------------- avisos de gol --- */

// Push de verdade: assinatura do navegador (VAPID) + disparo quando o placar
// de um jogo seguido muda. Sem conta e sem SDK — só a permissão do aparelho.
let webpush = null;
let vapidPublicKey = null;
let pushSubs = [];
let pushSaveTimer = 0;
let pushReady = false;

const PUSH_MAX_SUBS = 800;
const PUSH_WATCH_MS = 60_000;

function validSub(sub) {
  return Boolean(
    sub
    && /^https:\/\/[\w.-]+\/[^\s]{4,}$/i.test(String(sub.endpoint || ""))
    && sub.keys
    && /^[\w-]{20,200}$/.test(String(sub.keys.p256dh || ""))
    && /^[\w-]{8,100}$/.test(String(sub.keys.auth || "")),
  );
}

function sanitizeSub(raw) {
  if (!validSub(raw)) return null;
  const teams = Array.isArray(raw.teams)
    ? raw.teams.map((name) => String(name).trim()).filter((name) => name.length >= 2 && name.length <= 60).slice(0, 40)
    : [];
  const matches = Array.isArray(raw.matches)
    ? raw.matches.map((id) => String(id)).filter((id) => /^\d{6,12}$/.test(id)).slice(0, 40)
    : [];
  const leagues = Array.isArray(raw.leagues)
    ? raw.leagues.map((name) => String(name).trim()).filter((name) => name.length >= 2 && name.length <= 80).slice(0, 20)
    : [];
  return {
    endpoint: String(raw.endpoint),
    keys: { p256dh: String(raw.keys.p256dh), auth: String(raw.keys.auth) },
    tz: /^[A-Za-z_+-]+\/[A-Za-z_+-]+$/.test(String(raw.tz || "")) ? String(raw.tz) : "America/Sao_Paulo",
    teams,
    matches,
    leagues,
    seen: raw.seen && typeof raw.seen === "object" ? raw.seen : {},
    createdAt: Number(raw.createdAt) || Date.now(),
    updatedAt: Date.now(),
  };
}

async function savePushSubs(delay = 800) {
  if (pushSaveTimer) return;
  pushSaveTimer = setTimeout(async () => {
    pushSaveTimer = 0;
    if (!pushReady) return;
    const target = path.join(DATA_DIR, "push-subs.json");
    const temp = `${target}.${process.pid}.tmp`;
    try {
      await writeFile(temp, JSON.stringify({ savedAt: Date.now(), subs: pushSubs }));
      await rename(temp, target);
    } catch (error) {
      log("error", "push.save", { error: String(error?.message || error) });
    }
  }, delay);
}

async function initPush() {
  try {
    const mod = await import("web-push");
    webpush = mod.default || mod;
  } catch {
    log("info", "push.disabled", { reason: "pacote web-push nao instalado" });
    return;
  }

  const envPublic = process.env.VAPID_PUBLIC_KEY || "";
  const envPrivate = process.env.VAPID_PRIVATE_KEY || "";
  let keys = null;

  if (envPublic && envPrivate) {
    keys = { publicKey: envPublic, privateKey: envPrivate };
  } else {
    try {
      const saved = JSON.parse(await readFile(path.join(DATA_DIR, "vapid.json"), "utf8"));
      if (saved?.publicKey && saved?.privateKey) keys = saved;
    } catch {
      // primeira execução: gera e guarda
    }
    if (!keys) {
      keys = webpush.generateVAPIDKeys();
      try {
        await mkdir(DATA_DIR, { recursive: true });
        await writeFile(path.join(DATA_DIR, "vapid.json"), JSON.stringify(keys));
      } catch (error) {
        log("error", "push.vapid", { error: String(error?.message || error) });
      }
    }
  }

  try {
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT || "mailto:placar@example.com",
      keys.publicKey,
      keys.privateKey,
    );
  } catch (error) {
    log("error", "push.vapid.invalid", { error: String(error?.message || error) });
    return;
  }

  vapidPublicKey = keys.publicKey;

  try {
    const saved = JSON.parse(await readFile(path.join(DATA_DIR, "push-subs.json"), "utf8"));
    pushSubs = (Array.isArray(saved?.subs) ? saved.subs : []).map(sanitizeSub).filter(Boolean);
  } catch {
    pushSubs = [];
  }

  pushReady = true;
  log("info", "push.ready", { subscriptions: pushSubs.length });
  setInterval(pushWatch, PUSH_WATCH_MS).unref?.();
}

function pushFind(endpoint) {
  return pushSubs.find((sub) => sub.endpoint === endpoint) || null;
}

async function sendPush(sub, payload) {
  if (!webpush) return false;
  try {
    await webpush.sendNotification(
      { endpoint: sub.endpoint, keys: sub.keys },
      JSON.stringify(payload),
      { TTL: 900, urgency: "high" },
    );
    return true;
  } catch (error) {
    const status = error?.statusCode;
    if (status === 404 || status === 410) {
      pushSubs = pushSubs.filter((item) => item.endpoint !== sub.endpoint);
      savePushSubs();
      log("info", "push.pruned", { endpoint: sub.endpoint.slice(0, 60) });
    } else {
      log("error", "push.send", { status: status || null, error: String(error?.message || error).slice(0, 140) });
    }
    return false;
  }
}

function sameTeamName(a, b) {
  const clean = (value) => plain(value).replace(/[^a-z0-9]/g, "");
  const left = clean(a);
  const right = clean(b);
  if (!left || !right) return false;
  return left === right || (left.length >= 4 && right.includes(left)) || (right.length >= 4 && left.includes(right));
}

function followedBy(sub, match) {
  if (sub.matches.includes(match.id)) return true;
  if ((sub.leagues || []).some((name) => sameTeamName(name, match.leagueName))) return true;
  return sub.teams.some((name) => sameTeamName(name, match.home.name) || sameTeamName(name, match.away.name));
}

function scoreTag(match) {
  return `${match.home.score ?? "-"}-${match.away.score ?? "-"}|${match.state}`;
}

function goalText(match) {
  const home = match.home.name;
  const away = match.away.name;
  const minute = match.statusText && /^\d/.test(match.statusText) ? `${match.statusText} · ` : "";
  return {
    title: `Gol! ${home} ${match.home.score ?? 0}–${match.away.score ?? 0} ${away}`,
    body: `${minute}${match.leagueName}${match.round ? ` · ${match.round}` : ""}`,
    tag: `goal-${match.id}-${scoreTag(match)}`,
  };
}

async function pushWatch() {
  if (!webpush || !pushSubs.length) return;

  const byTz = new Map();
  for (const sub of pushSubs) {
    const tz = sub.tz || "America/Sao_Paulo";
    if (!byTz.has(tz)) byTz.set(tz, []);
    byTz.get(tz).push(sub);
  }

  for (const [tz, subs] of byTz) {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: tz });
    let payload;
    try {
      payload = await buildDay(today, tz);
    } catch (error) {
      log("error", "push.day", { tz, error: String(error?.message || error) });
      continue;
    }

    for (const sub of subs) {
      const touched = new Set();
      for (const match of payload.matches || []) {
        if (!followedBy(sub, match)) continue;
        touched.add(match.id);
        const tag = scoreTag(match);
        const before = sub.seen[match.id];
        sub.seen[match.id] = tag;
        // Primeira leitura de um jogo seguido: só registra, não avisa.
        if (before === undefined) continue;
        if (before === tag) continue;

        const wasPre = before.endsWith("|pre");
        const isPost = match.state === "post";
        const scoreChanged = before.split("|")[0] !== tag.split("|")[0];

        if (wasPre && match.state === "in" && !scoreChanged) {
          await sendPush(sub, {
            title: `Começou: ${match.home.name} x ${match.away.name}`,
            body: `${match.leagueName} · acompanhe no Placar`,
            url: `/jogo/${match.id}`,
            tag: `kickoff-${match.id}`,
          });
        }
        if (scoreChanged && match.home.score !== null && match.away.score !== null) {
          await sendPush(sub, {
            ...goalText(match),
            url: `/jogo/${match.id}`,
          });
        }
        if (isPost && !before.endsWith("|post")) {
          await sendPush(sub, {
            title: `Fim de jogo: ${match.home.name} ${match.home.score ?? 0}–${match.away.score ?? 0} ${match.away.name}`,
            body: `${match.leagueName} · ver resumo e gols`,
            url: `/jogo/${match.id}`,
            tag: `ft-${match.id}`,
          });
        }
      }
      // Jogos que saíram do dia não precisam ficar no registro.
      for (const id of Object.keys(sub.seen)) {
        if (!touched.has(id)) delete sub.seen[id];
      }
    }
  }
  savePushSubs();
}

// ------------------------------------------------------------- utilities ---

function tzOffsetMs(tz, date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(date).reduce((acc, p) => {
    if (p.type !== "literal") acc[p.type] = p.value;
    return acc;
  }, {});
  const asUtc = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour) % 24, Number(parts.minute), Number(parts.second),
  );
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

function localDayBounds(dateStr, tz) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, 12);
  const start = Date.UTC(y, m - 1, d) - tzOffsetMs(tz, new Date(guess));
  return { start, end: start + 86_400_000 };
}

function utcFeeds(start, end) {
  const feeds = [];
  let cursor = start - 3_600_000;
  const limit = end + 3_600_000;
  while (cursor <= limit) {
    const d = new Date(cursor);
    feeds.push(`${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`);
    cursor += 43_200_000;
  }
  return [...new Set(feeds)];
}

const dayKeyFmtCache = new Map();
function dateKeyFormatter(tz) {
  let fmt = dayKeyFmtCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    dayKeyFmtCache.set(tz, fmt);
  }
  return fmt;
}

function localDateKey(date, tz) {
  return dateKeyFormatter(tz).format(date);
}

const timeFmtCache = new Map();
function timeOf(date, tz) {
  let fmt = timeFmtCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("pt-BR", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    timeFmtCache.set(tz, fmt);
  }
  return fmt.format(date);
}

function todayUtcDate() {
  return new Date().toISOString().slice(0, 10);
}

function resolveTz(raw) {
  const tz = String(raw || "").trim() || "America/Sao_Paulo";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    return "UTC";
  }
}

function isFeedFresh(feed) {
  const today = todayUtcDate().replaceAll("-", "");
  return Math.abs(Number(feed) - Number(today)) <= 2;
}

async function fetchJson(url, timeout = 12_000) {
  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent": UA,
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
      },
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    noteUpstream(url, true);
    return data;
  } catch (error) {
    noteUpstream(url, false, error);
    throw error;
  }
}

// ------------------------------------------------------------- live feed ---

async function dayFeed(feed) {
  const hit = feedCache.get(feed);
  if (hit && hit.expires > Date.now()) return hit.data;

  const data = await fetchJson(`${LS_API}/${feed}/0?locale=pt`);
  feedCache.set(feed, {
    data,
    expires: Date.now() + (isFeedFresh(feed) ? FEED_TTL_LIVE : FEED_TTL_STATIC),
  });
  pruneCache(feedCache, 24);
  return data;
}

// ----------------------------------------------------------- normalizing ---

const SPECIAL_STATUS = {
  NS: { state: "pre", label: null },
  FT: { state: "post", label: "ENC" },
  AET: { state: "post", label: "PRO" },
  AP: { state: "post", label: "PÊN" },
  HT: { state: "in", label: "INT" },
  "Postp.": { state: "pre", label: "Adiado" },
  "Canc.": { state: "pre", label: "Cancelado" },
  "Abn.": { state: "post", label: "Abandonado" },
  "Abd.": { state: "post", label: "Abandonado" },
  "Int.": { state: "in", label: "Interrompido" },
  "Susp.": { state: "in", label: "Suspenso" },
  "Delay": { state: "pre", label: "Atrasado" },
  "Aw.": { state: "pre", label: "Aguardando" },
};

function statusOf(rawEps) {
  const raw = String(rawEps ?? "").trim();
  if (SPECIAL_STATUS[raw]) return SPECIAL_STATUS[raw];
  if (/^\d{1,3}(\+\d{1,2})?'$/.test(raw)) return { state: "in", label: raw };
  if (/^(1H|2H|LIVE)$/i.test(raw)) return { state: "in", label: "AO VIVO" };
  if (/^PEN/i.test(raw)) return { state: "in", label: "PÊN" };
  if (/^ET/i.test(raw)) return { state: "in", label: "ET" };
  if (!raw) return { state: "pre", label: null };
  return { state: "pre", label: raw };
}

function parseEsd(value) {
  const s = String(value ?? "").padStart(14, "0");
  const date = new Date(Date.UTC(
    Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)),
    Number(s.slice(8, 10)), Number(s.slice(10, 12)), Number(s.slice(12, 14)),
  ));
  return Number.isNaN(date.getTime()) ? null : date;
}

function teamOf(list) {
  const team = Array.isArray(list) ? list[0] : null;
  if (!team) return null;
  return {
    id: team.ID ? String(team.ID) : null,
    name: team.Nm || "-",
    short: team.Abr || String(team.Nm || "").slice(0, 3).toUpperCase(),
    logo: team.Img ? LS_TEAM_IMG + team.Img : null,
  };
}

function scoreOf(value, done) {
  if (!done) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeEvent(event, stage, tz) {
  if (!event || !event.Eid) return null;
  const kickoff = parseEsd(event.Esd);
  if (!kickoff) return null;

  const home = teamOf(event.T1);
  const away = teamOf(event.T2);
  if (!home || !away) return null;

  const status = statusOf(event.Eps);
  const done = status.state !== "pre";
  const homeScore = scoreOf(event.Tr1, done);
  const awayScore = scoreOf(event.Tr2, done);
  const decided = status.state === "post";

  return {
    id: String(event.Eid),
    leagueKey: `ls:${stage.Sid}`,
    leagueName: stage.Snm || "Competição",
    country: stage.Cnm || null,
    round: event.ErnInf || null,
    kickoff: kickoff.toISOString(),
    time: timeOf(kickoff, tz),
    state: status.state,
    statusText: status.label,
    venue: null,
    home: {
      ...home,
      score: homeScore,
      pens: null,
      winner: decided && homeScore !== null && awayScore !== null && homeScore > awayScore,
      form: null,
    },
    away: {
      ...away,
      score: awayScore,
      pens: null,
      winner: decided && homeScore !== null && awayScore !== null && awayScore > homeScore,
      form: null,
    },
  };
}

function stageMeta(stage, order) {
  return {
    key: `ls:${stage.Sid}`,
    stageId: String(stage.Sid),
    compId: stage.CompId ? String(stage.CompId) : null,
    name: stage.Snm || "Competição",
    country: stage.Cnm || null,
    countryCode: stage.Ccd || null,
    slug: stage.Scd || null,
    logo: stage.badgeUrl ? LS_COMP_IMG + stage.badgeUrl : null,
    order,
  };
}

// ------------------------------------------------------- detalhe da partida ---

function minuteLabel(min, extra) {
  const value = Number(min);
  if (!Number.isFinite(value)) return null;
  return Number(extra) > 0 ? `${value}+${extra}'` : `${value}'`;
}

function personName(person) {
  if (!person) return null;
  return person.Pn
    || [person.Fn, person.Ln].filter(Boolean).join(" ")
    || person.Snm
    || null;
}

function positionAbbr(person) {
  const label = String(person?.Pon || "").toLowerCase();
  if (label.includes("gol")) return "GOL";
  if (label.includes("zague") || label.includes("defens") || label.includes("lateral")) return "DEF";
  if (label.includes("meio") || label.includes("volante") || label.includes("meia") || label.includes("médio")) return "MEI";
  if (label.includes("avan") || label.includes("atac") || label.includes("ponta") || label.includes("centro")) return "ATA";
  return "";
}

function gridValue(grid) {
  const [row, col] = String(grid || "9:9").split(":").map(Number);
  return (Number.isFinite(row) ? row : 9) * 10 + (Number.isFinite(col) ? col : 9);
}

function parseGoals(incidentData) {
  const goals = [];
  const halves = incidentData?.Incs && typeof incidentData.Incs === "object"
    ? Object.values(incidentData.Incs)
    : [];

  for (const list of halves) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const nested = Array.isArray(entry.Incs) ? entry.Incs : [];
      const candidates = nested.length ? nested : [entry];
      const goal = candidates.find((item) => [36, 37, 39].includes(Number(item.IT)));
      if (!goal) continue;

      const assist = candidates.find((item) => Number(item.IT) === 63);
      const minute = Number(goal.Min ?? entry.Min);
      goals.push({
        minute: minuteLabel(goal.Min ?? entry.Min, goal.MinEx ?? entry.MinEx),
        min: Number.isFinite(minute) ? minute : 0,
        side: Number(goal.Nm ?? entry.Nm) === 2 ? "away" : "home",
        player: personName(goal) || "—",
        assist: personName(assist) || null,
        type: Number(goal.IT) === 37 ? "pen" : Number(goal.IT) === 39 ? "own" : null,
        score: Array.isArray(entry.Sc) ? entry.Sc.map(Number) : null,
      });
    }
  }

  goals.sort((a, b) => a.min - b.min);
  return goals;
}

function parseCards(incidentData) {
  const halves = incidentData?.Incs && typeof incidentData.Incs === "object"
    ? Object.values(incidentData.Incs)
    : [];
  const cards = [];

  for (const list of halves) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const nested = Array.isArray(entry.Incs) ? entry.Incs : [entry];
      for (const item of nested) {
        const type = Number(item.IT);
        if (type !== 43 && type !== 44 && type !== 45) continue;
        const minute = Number(item.Min ?? entry.Min);
        cards.push({
          minute: minuteLabel(item.Min ?? entry.Min, item.MinEx ?? entry.MinEx),
          min: Number.isFinite(minute) ? minute : 0,
          side: Number(item.Nm ?? entry.Nm) === 2 ? "away" : "home",
          player: personName(item) || personName(entry) || "—",
          type: type === 43 ? "yellow" : type === 44 ? "red" : "yellow-red",
        });
      }
    }
  }

  cards.sort((a, b) => a.min - b.min);
  return cards;
}

const STAT_DEFS = [
  ["Pss", "Posse de bola", "%"],
  ["Ths", "Finalizações", ""],
  ["Shon", "No alvo", ""],
  ["Shof", "Para fora", ""],
  ["Shbl", "Bloqueadas", ""],
  ["Crs", "Cruzamentos", ""],
  ["Cos", "Escanteios", ""],
  ["Fls", "Faltas", ""],
  ["Ofs", "Impedimentos", ""],
  ["Gks", "Defesas", ""],
  ["Ycs", "Amarelos", ""],
  ["Rcs", "Vermelhos", ""],
  ["Xg", "xG", "x"],
];

function parseStats(statsData) {
  const rows = Array.isArray(statsData?.Stat) ? statsData.Stat : [];
  if (!rows.length) return [];

  const bySide = { home: null, away: null };
  for (const row of rows) {
    if (Number(row.Tnb) === 2) bySide.away = row;
    else if (Number(row.Tnb) === 1) bySide.home = row;
  }
  if (!bySide.home && !bySide.away) return [];

  return STAT_DEFS.map(([key, label, unit]) => {
    const home = Number(bySide.home?.[key] ?? 0);
    const away = Number(bySide.away?.[key] ?? 0);
    return {
      key,
      label,
      unit: unit || null,
      home: Number.isFinite(home) ? home : 0,
      away: Number.isFinite(away) ? away : 0,
    };
  }).filter((stat) => stat.home || stat.away);
}

function buildLineups(lineupData) {
  const teams = Array.isArray(lineupData?.Lu) ? lineupData.Lu : [];
  if (!teams.length) return { lineups: null, playersById: new Map() };

  const lineups = { home: null, away: null };
  const playersById = new Map();

  for (const team of teams) {
    const side = Number(team.Tnb) === 2 ? "away" : "home";
    const roster = (Array.isArray(team.Ps) ? team.Ps : []).filter((person) => {
      if (person.Pon === "COACH" || Number(person.Pos) === 10) return false;
      if (person.Pon === "UNKNOWN_PERSON_TYPE") return false;
      return person.Fn || person.Ln || person.Pn;
    });

    for (const person of roster) {
      for (const id of [person.Aid, person.Pid]) {
        if (id) playersById.set(String(id), person);
      }
    }

    const toPlayer = (person) => ({
      id: String(person.Aid || person.Pid || ""),
      number: person.Snu ?? person.Pnum ?? null,
      name: [person.Fn, person.Ln].filter(Boolean).join(" ") || person.Pn || "—",
      position: positionAbbr(person),
      grid: typeof person.Fp === "string" ? person.Fp : null,
      inMinute: null,
      outMinute: null,
    });

    const starters = roster.filter((person) => person.Fp)
      .sort((a, b) => gridValue(a.Fp) - gridValue(b.Fp))
      .map(toPlayer);
    const bench = roster.filter((person) => !person.Fp)
      .sort((a, b) => Number(a.Snu ?? 99) - Number(b.Snu ?? 99))
      .map(toPlayer);

    if (starters.length) {
      lineups[side] = {
        formation: Array.isArray(team.Fo) && team.Fo.length ? team.Fo.join("-") : null,
        starters,
        bench,
      };
    }
  }

  return { lineups: lineups.home || lineups.away ? lineups : null, playersById };
}

// ------------------------------------------------- foto dos jogadores ---

// A fonte entrega só o nome do arquivo (`imageUrl`), sem host público: testar
// os caminhos conhecidos dá 404. A foto do jogador então vem da Wikipédia, que
// tem retrato de quase todo profissional das ligas grandes, é estável e não
// pede chave. A descrição precisa falar de futebol — é o que evita trazer o
// retrato de outra pessoa com o mesmo nome.
const PHOTO_TTL = 30 * 24 * 3_600_000;
const PHOTO_STORE = "photo:v2:";
const photoCache = new Map();
const PHOTO_ALLOWED = /footballer|football player|soccer player|goalkeeper|futebolista|jogador de futebol|futbolista|jugador de f[úu]tbol|calciatore|fussballspieler|voetballer|fotbollsspelare/i;

// A mesma consulta que traz o retrato traz altura/largura e o identificador do
// Wikidata. A proporção é o que permite enquadrar o rosto no ícone: foto de
// corpo inteiro precisa de corte bem mais fechado que um busto.
function photoEntry(page) {
  if (!page?.thumbnail?.source) return null;
  if (!PHOTO_ALLOWED.test(page.description || "")) return null;
  return {
    url: page.thumbnail.source.split("?")[0],
    w: Number(page.thumbnail.width) || null,
    h: Number(page.thumbnail.height) || null,
    title: page.title || null,
    qid: page.pageprops?.wikibase_item || null,
    description: page.description || null,
    ptTitle: page.langlinks?.[0]?.["*"] || null,
  };
}

// Jogador sem retrato na Wikipédia ainda tem ficha: aqui a página vale mesmo
// sem imagem, desde que a descrição confirme que é jogador de futebol.
function profileEntry(page) {
  const photo = photoEntry(page);
  if (photo) return photo;
  if (!page?.title || page?.missing) return null;
  if (!PHOTO_ALLOWED.test(page.description || "")) return null;
  return {
    url: null,
    w: null,
    h: null,
    title: page.title,
    qid: page.pageprops?.wikibase_item || null,
    description: page.description || null,
    ptTitle: page.langlinks?.[0]?.["*"] || null,
  };
}

async function wikipediaPhotos(names) {
  const found = new Map();
  const pending = [];

  for (const name of names) {
    const memory = photoCache.get(name);
    if (memory && memory.expires > Date.now()) {
      found.set(name, memory.data || null);
      continue;
    }
    const disk = storeGet(`${PHOTO_STORE}${plain(name)}`, PHOTO_TTL);
    if (disk) {
      const data = disk.url ? disk : null;
      photoCache.set(name, { data, expires: Date.now() + PHOTO_TTL });
      found.set(name, data);
      continue;
    }
    pending.push(name);
  }

  for (let start = 0; start < pending.length; start += 40) {
    const batch = pending.slice(start, start + 40);
    try {
      const query = new URLSearchParams({
        action: "query",
        format: "json",
        prop: "pageimages|description|pageprops|langlinks",
        piprop: "thumbnail",
        pithumbsize: "320",
        ppprop: "wikibase_item",
        lllang: "pt",
        redirects: "1",
        titles: batch.join("|"),
      });
      const response = await fetch(`https://en.wikipedia.org/w/api.php?${query}`, {
        headers: { "User-Agent": "Placar/1.2 (https://github.com/wescleyas/placar)", Accept: "application/json" },
        signal: AbortSignal.timeout(4_000),
      });
      if (!response.ok) throw new Error(`Wikipedia HTTP ${response.status}`);
      const data = await response.json();
      const byTitle = new Map();
      for (const page of Object.values(data?.query?.pages || {})) {
        const entry = photoEntry(page);
        if (entry) byTitle.set(plain(page.title), entry);
      }
      const redirects = data?.query?.redirects || [];
      const normalized = data?.query?.normalized || [];
      for (const name of batch) {
        let key = plain(name);
        const viaNormalized = normalized.find((item) => plain(item.from) === key);
        if (viaNormalized) key = plain(viaNormalized.to);
        const viaRedirect = redirects.find((item) => plain(item.from) === key);
        if (viaRedirect) key = plain(viaRedirect.to);
        const entry = byTitle.get(key) || null;
        photoCache.set(name, { data: entry, expires: Date.now() + PHOTO_TTL });
        storeSet(`${PHOTO_STORE}${plain(name)}`, { ...(entry || {}), url: entry?.url || null, savedAt: Date.now() });
        found.set(name, entry);
      }
    } catch (error) {
      log("warn", "photos.fetch", { size: batch.length, error: String(error?.message || error).slice(0, 100) });
    }
  }

  return found;
}

async function attachPlayerPhotos(lineups) {
  if (!lineups) return;
  const players = [
    ...(lineups.home?.starters || []),
    ...(lineups.home?.bench || []),
    ...(lineups.away?.starters || []),
    ...(lineups.away?.bench || []),
  ];
  const names = [...new Set(players.map((player) => player.name).filter((name) => name && name !== "—" && name.includes(" ")))];
  if (!names.length) return;
  const photos = await wikipediaPhotos(names);
  for (const player of players) {
    const entry = photos.get(player.name) || null;
    player.photo = entry?.url || null;
    // Proporção altura/largura do retrato: o ícone usa isso para fechar no
    // rosto quando a foto é de corpo inteiro.
    player.photoRatio = entry?.w && entry?.h ? Math.round((entry.h / entry.w) * 100) / 100 : null;
  }
}

// ------------------------------------------------------- ficha do jogador ---

// A ficha sai da Wikipédia/Wikidata: texto de carreira, data e local de
// nascimento, altura, posição, clubes e a seção de conquistas. Tudo em duas ou
// três chamadas por jogador, cacheado por 7 dias.
const PLAYER_TTL = 7 * 24 * 3_600_000;
const PLAYER_STORE = "player:v1:";
const playerCache = new Map();
const WIKI_HEADERS = {
  "User-Agent": "Placar/1.4 (https://github.com/wescleyas/placar)",
  Accept: "application/json",
};

async function wikiApi(host, params) {
  const query = new URLSearchParams({ format: "json", ...params });
  const response = await fetch(`https://${host}/w/api.php?${query}`, {
    headers: WIKI_HEADERS,
    signal: AbortSignal.timeout(9_000),
  });
  if (!response.ok) throw new Error(`Wikipedia HTTP ${response.status}`);
  return response.json();
}

// Wikitexto de conquistas vira texto de cartão: sem referência, sem predefinição,
// sem link duplo. "[[2020–21 Serie A|2020–21]]" → "2020–21".
function cleanWikiText(value) {
  let text = String(value || "");
  text = text.replace(/<ref[^>]*\/>/gi, "");
  text = text.replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, "");
  text = text.replace(/<!--[\s\S]*?-->/g, "");
  for (let i = 0; i < 6; i += 1) {
    const next = text.replace(/\{\{[^{}]*\}\}/g, "");
    if (next === text) break;
    text = next;
  }
  text = text.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2");
  text = text.replace(/\[\[([^\]]+)\]\]/g, "$1");
  text = text.replace(/\[https?:\/\/[^\s\]]+\s*([^\]]*)\]/g, "$1");
  text = text.replace(/'''?/g, "");
  text = text.replace(/<[^>]+>/g, "");
  text = text.replace(/&nbsp;|&thinsp;|&#160;/g, " ");
  text = text.replace(/&amp;/g, "&");
  text = text.replace(/\s+([,;:.])/g, "$1");
  text = text.replace(/[,;:]\s*$/g, "");
  return text.replace(/\s+/g, " ").trim();
}

// Seção de conquistas: nome do time em negrito, títulos em tópicos. Cada
// grupo vira { team, items } e o clube/seleção aparece como cabeçalho.
function parseHonours(wikitext) {
  const groups = [];
  let current = null;
  for (const line of String(wikitext || "").split("\n")) {
    const heading = line.match(/^\s*'{3}(.+?)'{3}\s*$/)
      || line.match(/^\s*={2,6}\s*(.+?)\s*={2,6}\s*$/)
      || line.match(/^\s*;\s*(.+?)\s*$/);
    if (heading) {
      const team = cleanWikiText(heading[1]).replace(/^:+\s*/, "");
      current = team ? { team, items: [] } : null;
      if (current) groups.push(current);
      continue;
    }
    const bullet = line.match(/^\s*\*+\s*(.+)$/);
    if (!bullet) continue;
    const text = cleanWikiText(bullet[1]);
    if (!text) continue;
    if (!current) {
      current = { team: "", items: [] };
      groups.push(current);
    }
    if (text.length <= 160) current.items.push(text);
  }
  return groups
    .filter((group) => group.items.length)
    .slice(0, 14);
}

// Conquistas que só existem em inglês passam por este dicionário antes de ir
// para a tela; o texto em português já vem pronto do artigo pt.
const HONOUR_EN_PT = [
  [/\bUEFA Champions League\b/g, "Liga dos Campeões da UEFA"],
  [/\bUEFA Europa Conference League\b/g, "Liga Conferência da UEFA"],
  [/\bUEFA Europa League\b/g, "Liga Europa da UEFA"],
  [/\bUEFA Super Cup\b/g, "Supercopa da UEFA"],
  [/\bUEFA Nations League\b/g, "Liga das Nações da UEFA"],
  [/\bFIFA Club World Cup\b/g, "Mundial de Clubes FIFA"],
  [/\bFIFA Confederations Cup\b/g, "Copa das Confederações FIFA"],
  [/\bFIFA World Cup\b/g, "Copa do Mundo FIFA"],
  [/\bSummer Olympics\b/g, "Jogos Olímpicos"],
  [/\bOlympic Games\b/g, "Jogos Olímpicos"],
  [/\bCoupe de France\b/g, "Copa da França"],
  [/\bCoupe de la Ligue\b/g, "Copa da Liga Francesa"],
  [/\bTrophée des Champions\b/g, "Supercopa da França"],
  [/\bDFB-Pokal\b/g, "Copa da Alemanha"],
  [/\bDFL-Supercup\b/g, "Supercopa da Alemanha"],
  [/\bCoppa Italia\b/g, "Copa da Itália"],
  [/\bSupercoppa Italiana\b/g, "Supercopa da Itália"],
  [/\bCopa del Rey\b/g, "Copa do Rei"],
  [/\bSupercopa de España\b/g, "Supercopa da Espanha"],
  [/\bFA Community Shield\b/g, "Community Shield"],
  [/\bFA Cup\b/g, "Copa da Inglaterra"],
  [/\bEFL Cup\b/g, "Copa da Liga Inglesa"],
  [/\bTaça de Portugal\b/g, "Taça de Portugal"],
  [/\bCampeonato Brasileiro\b/g, "Campeonato Brasileiro"],
  [/\bCopa do Brasil\b/g, "Copa do Brasil"],
  [/\bPrimeira Liga\b/g, "Primeira Liga"],
  [/\bSegunda División\b/g, "Segunda Divisão"],
  [/\bSegunda Liga\b/g, "Segunda Liga"],
  [/\bPremier League\b/g, "Premier League"],
  [/\bLa Liga\b/g, "La Liga"],
  [/\bBundesliga\b/g, "Bundesliga"],
  [/\bLigue 1\b/g, "Ligue 1"],
  [/\bSerie A\b/g, "Serie A"],
  [/\bEredivisie\b/g, "Eredivisie"],
  [/\bEerste Divisie\b/g, "Eerste Divisie"],
  [/\bJ1 League\b/g, "J1 League"],
  [/\bMajor League Soccer\b/g, "Major League Soccer"],
  [/\bTop scorer\b/gi, "Artilheiro"],
  [/\bTop assist provider\b/gi, "Líder de assistências"],
  [/\brunner-up\b/gi, "vice-campeão"],
  [/\bwinners?\b/gi, "campeão"],
  [/\bTeam of the Season\b/gi, "Time da Temporada"],
  [/\bTeam of the Year\b/gi, "Time do Ano"],
  [/\bTeam of the Tournament\b/gi, "Time do Torneio"],
  [/\bSquad of the Season\b/gi, "Seleção da Temporada"],
  [/\bPlayer of the Season\b/gi, "Jogador da Temporada"],
  [/\bPlayer of the Year\b/gi, "Jogador do Ano"],
  [/\bPlayer of the Month\b/gi, "Jogador do Mês"],
  [/\bMost Valuable Player\b/gi, "Melhor Jogador"],
  [/\bGolden Boot\b/gi, "Chuteira de Ouro"],
  [/\bGolden Ball\b/gi, "Bola de Ouro"],
  [/\bGolden Glove\b/gi, "Luva de Ouro"],
  [/\bBest Striker\b/gi, "Melhor Atacante"],
  [/\bBest Goalkeeper\b/gi, "Melhor Goleiro"],
  [/\bBest Defender\b/gi, "Melhor Zagueiro"],
  [/\bBest Midfielder\b/gi, "Melhor Meio-campista"],
  [/\bBest Player\b/gi, "Melhor Jogador"],
  [/\bBreakthrough Player\b/gi, "Revelação"],
  [/\bYoung Player\b/gi, "Jovem Jogador"],
  [/\bsilver medal\b/gi, "medalha de prata"],
  [/\bbronze medal\b/gi, "medalha de bronze"],
  [/\bgold medal\b/gi, "medalha de ouro"],
  [/\bUEFA European Under-(\d+) Championship\b/g, "Campeonato Europeu Sub-$1 da UEFA"],
  [/\bFIFA U-(\d+) World Cup\b/g, "Copa do Mundo Sub-$1 da FIFA"],
  [/\bRookie of the Month\b/gi, "Revelação do Mês"],
  [/\bRookie of the Year\b/gi, "Revelação do Ano"],
  [/\bGoal of the Month\b/gi, "Gol do Mês"],
  [/\bGoal of the Year\b/gi, "Gol do Ano"],
  [/\bfourth place\b/gi, "quarto lugar"],
  [/\bthird place\b/gi, "terceiro lugar"],
  [/\bsecond place\b/gi, "segundo lugar"],
  [/\bChristmas Truce Tournament\b/g, "Torneio Christmas Truce"],
];

const MONTH_PT = {
  january: "janeiro", february: "fevereiro", march: "março", april: "abril", may: "maio",
  june: "junho", july: "julho", august: "agosto", september: "setembro", october: "outubro",
  november: "novembro", december: "dezembro",
};

function translateHonour(value) {
  let text = String(value || "");
  text = text.replace(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/g, (month) => MONTH_PT[month.toLowerCase()]);
  text = text.replace(/\b(janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\s+(\d{4})\b/g, "$1 de $2");
  // "Coupe de la Ligue runner-up: 2018–19" vira "Copa da Liga Francesa: vice-campeão em 2018–19".
  text = text.replace(/^(.+?)\s+runner-up:\s*(.+)$/i, "$1: vice-campeão em $2");
  text = text.replace(/^(.+?)\s+(second|third|fourth) place:\s*(.+)$/i, (_, competition, place, rest) => {
    const label = { second: "segundo", third: "terceiro", fourth: "quarto" }[place.toLowerCase()];
    return `${competition}: ${label} lugar em ${rest}`;
  });
  for (const [pattern, replacement] of HONOUR_EN_PT) text = text.replace(pattern, replacement);
  return text;
}

function translateHonourGroup(group) {
  const team = String(group?.team || "").trim();
  const under = team.match(/^(.+?)\s+U(\d{2})$/);
  let label;
  if (under) label = `${countryName(under[1])} Sub-${under[2]}`;
  else if (/^orders$/i.test(team)) label = "Honrarias";
  else if (/^individual$/i.test(team)) label = "Prêmios individuais";
  else label = simplifyClub(countryName(team));
  return {
    team: translateHonour(label),
    items: (group?.items || []).map(translateHonour),
  };
}

// "+1997-08-22T00:00:00Z" → "1997-08-22"; "+2018-00-00T00:00:00Z" → "2018".
function parseWikiDate(value) {
  const match = String(value || "").match(/^\+?(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const [, year, month, day] = match;
  if (month === "00" || day === "00") return year;
  return `${year}-${month}-${day}`;
}

function wikiAge(birth) {
  const date = Date.parse(`${birth}T00:00:00Z`);
  if (!Number.isFinite(date)) return null;
  const now = new Date();
  const born = new Date(date);
  let age = now.getUTCFullYear() - born.getUTCFullYear();
  const month = now.getUTCMonth() - born.getUTCMonth();
  if (month < 0 || (month === 0 && now.getUTCDate() < born.getUTCDate())) age -= 1;
  return age >= 0 && age < 120 ? age : null;
}

// Jogador novo costuma ter a carreira só no infobox da Wikipédia, sem P54 no
// Wikidata. Aqui o infobox vira a mesma lista de clubes/anos do P54.
function parseInfobox(wikitext) {
  const text = String(wikitext || "");
  const field = (name) => {
    const match = text.match(new RegExp(`\\|\\s*${name}\\s*=\\s*([^\\n]*)`, "i"));
    return match ? match[1] : "";
  };
  const clubs = [];
  for (let i = 1; i <= 20; i += 1) {
    const raw = cleanWikiText(field(`clubs${i}`));
    if (!raw) continue;
    // "→ Basel (loan)" é empréstimo; time B e categoria de base ficam fora.
    const name = raw.replace(/^→\s*/, "").replace(/\s*\(loan\)$/i, " (empréstimo)").trim();
    if (/\breserves\b|\bB team\b|\bII\b|\sB$|under-\d+/i.test(name)) continue;
    const years = cleanWikiText(field(`years${i}`)).replace(/[^0-9–—−-]/g, "");
    const parts = years.split(/[–—−-]/).map((part) => part.trim());
    const from = (parts[0] || "").match(/\d{4}/)?.[0] || null;
    const to = (parts[1] || "").match(/\d{4}/)?.[0] || null;
    if (clubs.some((club) => club.name === name)) continue;
    clubs.push({ name, from, to, national: /national/i.test(name) });
  }
  const position = cleanWikiText(field("position"));
  return { clubs, position };
}

function labelOf(labels, id, lang = "en") {
  const item = labels.get(id);
  if (!item) return null;
  const pick = (code) => {
    const value = item[code];
    if (typeof value === "string") return value;
    return value?.value || null;
  };
  return pick(lang) || pick("pt") || pick("en") || null;
}

// Na carreira o nome do clube fica como é conhecido ("Inter Milan", "Barcelona"),
// sem o nome jurídico; seleções viram "Seleção da Argentina".
const CLUB_NAME_PT = {
  "inter milan": "Inter de Milão",
  "internazionale": "Inter de Milão",
  "bayern munich": "Bayern de Munique",
  "bayern munchen": "Bayern de Munique",
  "bayern münchen": "Bayern de Munique",
  "atletico madrid": "Atlético de Madrid",
  "atlético madrid": "Atlético de Madrid",
  "olympique lyonnais": "Lyon",
  "olympique de marseille": "Marseille",
  "paris saint-germain": "Paris Saint-Germain",
  "tottenham hotspur": "Tottenham",
  "bayer 04 leverkusen": "Bayer Leverkusen",
  "wolverhampton wanderers": "Wolverhampton",
  "manchester united": "Manchester United",
  "manchester city": "Manchester City",
  "newcastle united": "Newcastle",
  "real madrid": "Real Madrid",
  "real betis": "Real Betis",
  "real sociedad": "Real Sociedad",
  "athletic bilbao": "Athletic Bilbao",
  "sporting cp": "Sporting",
  "sl benfica": "Benfica",
  "fc porto": "Porto",
  "ajax": "Ajax",
  "psv": "PSV",
  "feyenoord": "Feyenoord",
  "futbol club barcelona": "Barcelona",
  "real madrid club de fútbol": "Real Madrid",
  "club atlético de madrid": "Atlético de Madrid",
  "club atletico de madrid": "Atlético de Madrid",
};

function simplifyClub(name) {
  let text = String(name || "")
    .replace(/\s*\((?:football club|club|team)\)\s*$/i, "")
    .replace(/\s+(?:F\.?C\.?|A\.?F\.?C\.?|S\.?C\.?|C\.?F\.?|C\.?F\.?C\.?|Football Club|Calcio|CF|FC|CFC)$/i, "")
    .replace(/^(?:FC|CF|AFC|AS|SS|SSD|CS)\s+/i, "")
    .trim();
  const mapped = CLUB_NAME_PT[text.toLowerCase()];
  if (mapped) text = mapped;
  return text;
}

const COUNTRY_PT = {
  france: "França", argentina: "Argentina", brazil: "Brasil", spain: "Espanha", italy: "Itália",
  germany: "Alemanha", england: "Inglaterra", netherlands: "Países Baixos", portugal: "Portugal",
  belgium: "Bélgica", croatia: "Croácia", uruguay: "Uruguai", colombia: "Colômbia", mexico: "México",
  "united states": "Estados Unidos", japan: "Japão", "south korea": "Coreia do Sul", morocco: "Marrocos",
  senegal: "Senegal", nigeria: "Nigéria", ghana: "Gana", cameroon: "Camarões", egypt: "Egito",
  algeria: "Argélia", serbia: "Sérvia", poland: "Polônia", switzerland: "Suíça", austria: "Áustria",
  denmark: "Dinamarca", sweden: "Suécia", norway: "Noruega", scotland: "Escócia", wales: "País de Gales",
  ireland: "Irlanda", turkey: "Turquia", greece: "Grécia", russia: "Rússia", ukraine: "Ucrânia",
  ecuador: "Equador", peru: "Peru", chile: "Chile", paraguay: "Paraguai", venezuela: "Venezuela",
  bolivia: "Bolívia", "ivory coast": "Costa do Marfim", "czech republic": "República Tcheca",
  romania: "Romênia", hungary: "Hungria", slovakia: "Eslováquia", slovenia: "Eslovênia",
  "bosnia and herzegovina": "Bósnia e Herzegovina", albania: "Albânia", finland: "Finlândia",
  iceland: "Islândia", canada: "Canadá", australia: "Austrália", "new zealand": "Nova Zelândia",
};

const COUNTRY_ADJ = {
  argentina: "Argentina", austrália: "Australiana", austria: "Austríaca", bélgica: "Belga",
  "bosnia and herzegovina": "Bósnia", bolivia: "Boliviana", brasil: "Brasileira", brazil: "Brasileira",
  camarões: "Camaronesa", cameroon: "Camaronesa", canada: "Canadense", chile: "Chilena",
  colômbia: "Colombiana", colombia: "Colombiana", "coreia do sul": "Sul-coreana", "south korea": "Sul-coreana",
  croácia: "Croata", croatia: "Croata", dinamarca: "Dinamarquesa", denmark: "Dinamarquesa",
  egito: "Egípcia", egypt: "Egípcia", equador: "Equatoriana", ecuador: "Equatoriana",
  escócia: "Escocesa", scotland: "Escocesa", eslováquia: "Eslovaca", slovakia: "Eslovaca",
  eslovênia: "Eslovena", slovenia: "Eslovena", espanha: "Espanhola", spain: "Espanhola",
  "estados unidos": "Norte-americana", "united states": "Norte-americana", finlândia: "Finlandesa",
  finland: "Finlandesa", frança: "Francesa", france: "Francesa", gana: "Ganesa", ghana: "Ganesa",
  grécia: "Grega", greece: "Grega", hungria: "Húngara", hungary: "Húngara", inglaterra: "Inglesa",
  england: "Inglesa", irlanda: "Irlandesa", ireland: "Irlandesa", islândia: "Islandesa",
  iceland: "Islandesa", itália: "Italiana", italy: "Italiana", japão: "Japonesa", japan: "Japonesa",
  marrocos: "Marroquina", morocco: "Marroquina", méxico: "Mexicana", mexico: "Mexicana",
  nigéria: "Nigeriana", nigeria: "Nigeriana", noruega: "Norueguesa", norway: "Norueguesa",
  "nova zelândia": "Neozelandesa", "new zealand": "Neozelandesa", "país de gales": "Galesa",
  wales: "Galesa", "países baixos": "Neerlandesa", netherlands: "Neerlandesa", paraguai: "Paraguaia",
  paraguay: "Paraguaia", peru: "Peruana", polônia: "Polonesa", poland: "Polonesa", portugal: "Portuguesa",
  "república tcheca": "Tcheca", "czech republic": "Tcheca", romênia: "Romena", romania: "Romena",
  rússia: "Russa", russia: "Russa", senegal: "Senegalesa", sérvia: "Sérvia", serbia: "Sérvia",
  suécia: "Sueca", sweden: "Sueca", suíça: "Suíça", switzerland: "Suíça", turquia: "Turca",
  turkey: "Turca", ucrânia: "Ucraniana", ukraine: "Ucraniana", uruguai: "Uruguaia", uruguay: "Uruguaia",
  venezuela: "Venezuelana", áustria: "Austríaca", argélia: "Argelina", algeria: "Argelina",
  albânia: "Albanesa", albania: "Albanesa", "costa do marfim": "Costa-marfinense", "ivory coast": "Costa-marfinense",
};

function countryAdjective(name) {
  const label = countryName(name);
  return COUNTRY_ADJ[label.toLowerCase()] || COUNTRY_ADJ[String(name).toLowerCase()] || null;
}

function countryName(name) {
  const key = String(name || "").toLowerCase().trim();
  return COUNTRY_PT[key] || String(name || "");
}

function nationalTeamName(label) {
  const match = String(label || "").match(/^(.*?)\s+(?:(?:men's|women's)\s+)?national\s+(?:association\s+)?(?:under-(\d+)\s+)?(?:football|soccer)\s+team$/i);
  if (!match) return null;
  const [, country, age] = match;
  const women = /\bwomen's\b/i.test(label);
  const adjective = countryAdjective(country);
  const base = adjective
    ? `Seleção ${adjective}${women ? " Feminina" : ""}`
    : `Seleção de ${countryName(country)}${women ? " Feminina" : ""}`;
  return age ? `${base} Sub-${age}` : base;
}

async function resolvePlayerPage(name) {
  const cached = storeGet(`${PHOTO_STORE}${plain(name)}`, PHOTO_TTL);
  if (cached?.qid && cached?.title && "ptTitle" in cached) return cached;

  const data = await wikiApi("en.wikipedia.org", {
    action: "query",
    prop: "pageimages|description|pageprops|langlinks",
    piprop: "thumbnail",
    pithumbsize: "480",
    ppprop: "wikibase_item",
    lllang: "pt",
    redirects: "1",
    titles: name,
  });
  const pages = Object.values(data?.query?.pages || {}).filter((page) => !page.missing);
  let entry = pages.map(profileEntry).find(Boolean) || null;

  // Nome ambíguo ou página sem retrato: procura "nome footballer" e aceita só
  // resultado cuja descrição confirme que é jogador.
  if (!entry) {
    const search = await wikiApi("en.wikipedia.org", {
      action: "query",
      list: "search",
      srsearch: `${name} footballer`,
      srlimit: "4",
    });
    const titles = (search?.query?.search || []).map((item) => item.title).filter(Boolean);
    const found = titles.length
      ? await wikiApi("en.wikipedia.org", {
          action: "query",
          prop: "pageimages|description|pageprops|langlinks",
          piprop: "thumbnail",
          pithumbsize: "480",
          ppprop: "wikibase_item",
          lllang: "pt",
          redirects: "1",
          titles: titles.join("|"),
        })
      : null;
    const candidates = Object.values(found?.query?.pages || {});
    entry = candidates.map(profileEntry).find(Boolean) || null;
  }

  if (entry) {
    photoCache.set(name, { data: entry, expires: Date.now() + PHOTO_TTL });
    storeSet(`${PHOTO_STORE}${plain(name)}`, { ...entry, savedAt: Date.now() });
  }
  return entry;
}

async function wikipediaSummary(lang, title) {
  const slug = encodeURIComponent(String(title).replace(/\s+/g, "_"));
  const response = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${slug}`, {
    headers: WIKI_HEADERS,
    signal: AbortSignal.timeout(9_000),
  });
  if (!response.ok) return null;
  const data = await response.json();
  return {
    description: data.description || null,
    extract: data.extract || null,
    url: data.content_urls?.desktop?.page || null,
  };
}

const HONOURS_SECTION = /^\s*(honou?rs|t[íi]tulos|titulos|conquistas|honrarias|pr[êe]mios|premios|achievements|awards)\s*$/i;

async function wikipediaHonours(lang, title) {
  try {
    const host = `${lang}.wikipedia.org`;
    const sections = await wikiApi(host, { action: "parse", prop: "sections", page: title });
    const list = sections?.parse?.sections || [];
    const section = list.find((item) => HONOURS_SECTION.test(item.line || ""))
      || list.find((item) => /honou?rs|conquistas|t[íi]tulos|honrarias|pr[êe]mios|achievements/i.test(item.line || ""));
    if (!section) return [];
    const data = await wikiApi(host, {
      action: "parse",
      prop: "wikitext",
      page: title,
      section: section.index,
    });
    return parseHonours(data?.parse?.wikitext?.["*"] || "");
  } catch (error) {
    log("warn", "player.honours", { error: String(error?.message || error).slice(0, 100) });
    return [];
  }
}

async function playerProfile(name) {
  const key = plain(name);
  const memory = playerCache.get(key);
  if (memory && memory.expires > Date.now()) return memory.data;
  const disk = storeGet(`${PLAYER_STORE}${key}`, PLAYER_TTL);
  if (disk) {
    playerCache.set(key, { data: disk, expires: Date.now() + 12 * 3_600_000 });
    return disk;
  }

  const page = await resolvePlayerPage(name);
  if (!page?.qid && !page?.title) throw new Error("Ficha não encontrada para este jogador.");

  let entity = null;
  const labels = new Map();
  if (page.qid) {
    const data = await wikiApi("www.wikidata.org", {
      action: "wbgetentities",
      ids: page.qid,
      props: "claims|labels",
      languages: "en|pt",
    });
    entity = data?.entities?.[page.qid] || null;
    const refs = new Set();
    for (const prop of ["P19", "P413", "P27", "P54", "P166"]) {
      for (const claim of entity?.claims?.[prop] || []) {
        const id = claim.mainsnak?.datavalue?.value?.id;
        if (id) refs.add(id);
      }
    }
    if (refs.size) {
      const found = await wikiApi("www.wikidata.org", {
        action: "wbgetentities",
        ids: [...refs].slice(0, 50).join("|"),
        props: "labels",
        languages: "en|pt",
      });
      for (const [id, item] of Object.entries(found?.entities || {})) {
        labels.set(id, item?.labels || {});
      }
    }
  }

  const claims = entity?.claims || {};
  const values = (prop) => (claims[prop] || []).map((claim) => claim.mainsnak?.datavalue?.value).filter(Boolean);
  const timeValue = (prop) => parseWikiDate(values(prop)[0]?.time);
  const birthDate = timeValue("P569");
  const birthPlace = values("P19").map((value) => labelOf(labels, value.id, "pt")).filter(Boolean)[0] || null;
  const nationality = values("P27").map((value) => labelOf(labels, value.id, "pt")).filter(Boolean);
  let position = values("P413").map((value) => labelOf(labels, value.id, "en")).filter(Boolean);
  const heightClaim = (claims.P2048 || [])[0]?.mainsnak?.datavalue?.value;
  // A altura vem em centímetro (Q174728) ou em metro (Q11573). Arredondar o
  // metro cru transformava 1,85 m em "2 cm".
  let height = null;
  if (heightClaim?.amount) {
    const amount = Number(heightClaim.amount);
    const unit = String(heightClaim.unit || "").split("/").pop();
    if (Number.isFinite(amount)) {
      height = unit === "Q11573" ? `${Math.round(amount * 100)} cm` : `${Math.round(amount)} cm`;
    }
  }

  const clubs = [];
  for (const claim of claims.P54 || []) {
    const raw = labelOf(labels, claim.mainsnak?.datavalue?.value?.id, "en");
    if (!raw) continue;
    const nationalTeam = nationalTeamName(raw);
    // Categorias de base e times B poluem a linha do tempo: ficam fora.
    if (!nationalTeam && /youth|under-?\d+|academy|reserves|\bB team\b/i.test(raw)) continue;
    const name = nationalTeam || simplifyClub(raw);
    const from = parseWikiDate(claim.qualifiers?.P580?.[0]?.datavalue?.value?.time);
    const to = parseWikiDate(claim.qualifiers?.P582?.[0]?.datavalue?.value?.time);
    if (clubs.some((club) => club.name === name && club.from === (from ? String(from).slice(0, 4) : null))) continue;
    clubs.push({
      name,
      from: from ? String(from).slice(0, 4) : null,
      to: to ? String(to).slice(0, 4) : null,
      national: Boolean(nationalTeam),
    });
  }

  // Sem P54/P413 no Wikidata (comum em jogador recém-promovido), o infobox da
  // própria página preenche a carreira e a posição.
  if (page.title && (!clubs.length || !position.length)) {
    try {
      const data = await wikiApi("en.wikipedia.org", { action: "parse", prop: "wikitext", page: page.title, section: "0" });
      const info = parseInfobox(data?.parse?.wikitext?.["*"] || "");
      if (!clubs.length) {
        clubs.push(...info.clubs
          .filter((club) => !club.national)
          .map((club) => ({ ...club, name: simplifyClub(club.name) })));
      }
      if (!position.length && info.position && info.position.length <= 40) position = [info.position];
    } catch (error) {
      log("warn", "player.infobox", { error: String(error?.message || error).slice(0, 80) });
    }
  }

  // Resumo em português quando existe artigo pt (via langlink), inglês como
  // reserva — o cliente gera texto próprio quando só há inglês.
  let summary = null;
  let summaryLang = null;
  if (page.ptTitle) {
    summary = await wikipediaSummary("pt", page.ptTitle);
    if (summary?.extract) summaryLang = "pt";
  }
  if (!summary?.extract && page.title) {
    summary = await wikipediaSummary("en", page.title);
    if (summary?.extract) summaryLang = "en";
  }
  // Conquistas vêm do artigo em português quando existe; o artigo em inglês
  // passa pelo tradutor de termos antes de aparecer.
  let honours = page.ptTitle
    ? (await wikipediaHonours("pt", page.ptTitle)).map(translateHonourGroup)
    : [];
  if (!honours.length && page.title) {
    honours = (await wikipediaHonours("en", page.title)).map(translateHonourGroup);
  }
  const awards = values("P166").map((value) => labelOf(labels, value.id, "pt")).filter(Boolean).slice(0, 8);

  const profile = {
    name: page.title || name,
    photo: page.url || null,
    photoRatio: page.w && page.h ? Math.round((page.h / page.w) * 100) / 100 : null,
    description: summaryLang === "pt" ? summary?.description || null : summary?.description || page.description || null,
    bio: summary?.extract ? summary.extract.slice(0, 1100) : null,
    summaryLang,
    birth: {
      date: birthDate,
      place: birthPlace,
      age: birthDate && birthDate.length === 10 ? wikiAge(birthDate) : null,
    },
    height,
    position,
    nationality,
    clubs: mergeClubs(clubs),
    honours,
    awards,
    source: summary?.url || (page.title ? `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/\s+/g, "_"))}` : null),
    ptSource: page.ptTitle ? `https://pt.wikipedia.org/wiki/${encodeURIComponent(page.ptTitle.replace(/\s+/g, "_"))}` : null,
    updatedAt: new Date().toISOString(),
  };

  playerCache.set(key, { data: profile, expires: Date.now() + 12 * 3_600_000 });
  if (playerCache.size > 400) {
    const overflow = playerCache.size - 400;
    let removed = 0;
    for (const cacheKey of playerCache.keys()) {
      playerCache.delete(cacheKey);
      if (++removed >= overflow) break;
    }
  }
  storeSet(`${PLAYER_STORE}${key}`, profile);
  return profile;
}

// Duas passagens seguidas pelo mesmo clube (empréstimo que virou compra, por
// exemplo) viram um período só: 2019–2020 + 2020– → 2019–.
function mergeClubs(list) {
  const sorted = [...(list || [])].sort((a, b) => {
    if (a.from && b.from) return Number(a.from) - Number(b.from);
    if (!a.from && !b.from) return 0;
    return a.from ? 1 : -1;
  });
  const merged = [];
  for (const club of sorted) {
    const previous = [...merged].reverse().find((item) => item.name.toLowerCase() === club.name.toLowerCase());
    if (previous) {
      const previousTo = previous.to ? Number(previous.to) : null;
      const currentFrom = club.from ? Number(club.from) : null;
      if (previousTo === null || (currentFrom !== null && currentFrom <= previousTo + 1)) {
        if (club.from && (!previous.from || Number(club.from) < Number(previous.from))) previous.from = club.from;
        previous.to = club.to ?? null;
        continue;
      }
    }
    merged.push({ ...club });
  }
  return merged;
}

function parseSubs(lineupData, playersById) {
  const records = lineupData?.Subs && typeof lineupData.Subs === "object"
    ? Object.values(lineupData.Subs).flat()
    : [];
  const seen = new Set();
  const subs = [];

  for (const record of records) {
    if (Number(record.IT) !== 5) continue;
    const key = `${record.Nm}-${record.Min}-${record.ID}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const incoming = playersById.get(String(record.ID)) || null;
    const outgoing = playersById.get(String(record.IDo)) || null;
    const minute = Number(record.Min);

    subs.push({
      minute: minuteLabel(record.Min, record.MinEx),
      min: Number.isFinite(minute) ? minute : 0,
      side: Number(record.Nm) === 2 ? "away" : "home",
      in: {
        id: String(record.ID || ""),
        name: personName(record) || personName(incoming) || "—",
        number: record.Pnum ?? null,
      },
      out: {
        id: String(record.IDo || ""),
        name: personName(outgoing),
        number: record.PnumO ?? null,
      },
    });
  }

  subs.sort((a, b) => a.min - b.min);
  return subs;
}

function annotateLineups(lineups, subs) {
  if (!lineups) return;
  const bySide = { home: lineups.home, away: lineups.away };

  for (const sub of subs) {
    const team = bySide[sub.side];
    if (!team) continue;

    const starter = team.starters.find((player) => player.id && player.id === sub.out.id);
    if (starter && !starter.outMinute) starter.outMinute = sub.minute;

    const replacement = team.bench.find((player) => player.id && player.id === sub.in.id);
    if (replacement && !replacement.inMinute) replacement.inMinute = sub.minute;
  }
}

async function matchDetail(id) {
  const hit = detailCache.get(id);
  if (hit && hit.expires > Date.now()) return hit.data;

  const [incidentResult, lineupResult, statsResult] = await Promise.allSettled([
    fetchJson(`${LS_DETAIL}/incidents/soccer/${id}?locale=pt`),
    fetchJson(`${LS_DETAIL}/lineups/soccer/${id}?locale=pt`),
    fetchJson(`${LS_DETAIL}/statistics/soccer/${id}?locale=pt`),
  ]);

  const incidentData = incidentResult.status === "fulfilled" ? incidentResult.value : null;
  const lineupData = lineupResult.status === "fulfilled" ? lineupResult.value : null;
  const statsData = statsResult.status === "fulfilled" ? statsResult.value : null;

  if (!incidentData && !lineupData && !statsData) {
    const cached = storeGet(`match:${id}`, 24 * 3_600_000);
    if (cached) return cached;
    throw new Error("Detalhes indisponíveis na fonte.");
  }

  const { lineups, playersById } = buildLineups(lineupData);
  const subs = parseSubs(lineupData, playersById);
  annotateLineups(lineups, subs);
  await attachPlayerPhotos(lineups);
  const goals = parseGoals(incidentData);
  const cards = parseCards(incidentData);
  const stats = parseStats(statsData);

  const detail = {
    id,
    updatedAt: new Date().toISOString(),
    goals,
    cards,
    subs,
    stats,
    lineups: lineups ? { home: lineups.home, away: lineups.away } : null,
  };

  detailCache.set(id, { data: detail, expires: Date.now() + DETAIL_TTL });
  pruneCache(detailCache, 80);
  storeSet(`match:${id}`, detail, 4000);
  return detail;
}

// ----------------------------------------------------------- liga / vídeos ---

function rememberEvents(matches) {
  for (const match of matches) {
    eventIndex.delete(match.id);
    eventIndex.set(match.id, {
      id: match.id,
      home: match.home.name,
      away: match.away.name,
      homeId: match.home.id || null,
      awayId: match.away.id || null,
      homeShort: match.home.short || null,
      awayShort: match.away.short || null,
      homeLogo: match.home.logo || null,
      awayLogo: match.away.logo || null,
      homeScore: match.home.score,
      awayScore: match.away.score,
      league: match.leagueName,
      leagueKey: match.leagueKey || null,
      country: match.country || null,
      round: match.round || null,
      kickoff: match.kickoff,
      state: match.state,
    });
  }
  recordHistory(matches);
  if (eventIndex.size > 40_000) {
    const overflow = eventIndex.size - 40_000;
    let removed = 0;
    for (const key of eventIndex.keys()) {
      eventIndex.delete(key);
      if (++removed >= overflow) break;
    }
  }
}

/* ------------------------------------------------- arquivo de jogos --- */

// Cada partida encerrada que passa pelo servidor entra num arquivo próprio.
// É ele que responde "últimos confrontos" sem depender de uma API de H2H.
const historyIndex = new Map(); // id -> jogo encerrado
const HISTORY_MAX = 15_000;

function recordHistory(matches) {
  let changed = 0;
  for (const match of matches) {
    if (match.state !== "post") continue;
    if (match.home?.score === null || match.away?.score === null) continue;
    if (!match.home?.score && match.home?.score !== 0) continue;

    const entry = {
      id: match.id,
      home: match.home.name,
      away: match.away.name,
      homeId: match.home.id || null,
      awayId: match.away.id || null,
      homeShort: match.home.short || null,
      awayShort: match.away.short || null,
      homeLogo: match.home.logo || null,
      awayLogo: match.away.logo || null,
      homeScore: match.home.score,
      awayScore: match.away.score,
      league: match.leagueName,
      leagueKey: match.leagueKey || null,
      country: match.country || null,
      round: match.round || null,
      kickoff: match.kickoff,
    };

    // Entradas antigas (de antes dos escudos) ganham o que faltava quando o
    // jogo passa de novo pelo servidor, sem duplicar o arquivo.
    const existing = historyIndex.get(match.id);
    if (existing) {
      let dirty = false;
      for (const key of ["homeId", "awayId", "homeShort", "awayShort", "homeLogo", "awayLogo", "round", "country", "leagueKey"]) {
        if (!existing[key] && entry[key]) {
          existing[key] = entry[key];
          dirty = true;
        }
      }
      if (dirty) changed += 1;
      continue;
    }

    historyIndex.set(match.id, entry);
    changed += 1;
  }

  if (changed) {
    if (historyIndex.size > HISTORY_MAX) {
      let overflow = historyIndex.size - HISTORY_MAX;
      for (const key of historyIndex.keys()) {
        historyIndex.delete(key);
        if (--overflow <= 0) break;
      }
    }
    storeSet("history", [...historyIndex.values()], 4000);
  }
}

function historyBetween(home, away, limit = 12) {
  const found = [];
  for (const match of historyIndex.values()) {
    const direct = sameTeamName(home, match.home) && sameTeamName(away, match.away);
    const reverse = sameTeamName(home, match.away) && sameTeamName(away, match.home);
    if (direct || reverse) found.push(match);
  }
  return found.sort((a, b) => String(b.kickoff).localeCompare(String(a.kickoff))).slice(0, limit);
}

/* ------------------------------------------------- arquivo por time --- */

// A fonte tem um endpoint por time (team/<id>/details) que devolve várias
// temporadas e competições de uma vez. É ele que sustenta o histórico do
// confronto: sem depender de "quantos jogos este servidor já viu".
const teamCache = new Map(); // id -> { data, expires }
const h2hCache = new Map(); // par -> { data, expires }

function isFriendlyLeague(name) {
  return /amistos|friendl/i.test(String(name || ""));
}

async function teamHistory(teamId) {
  const id = String(teamId || "");
  if (!/^\d{1,10}$/.test(id)) return null;

  const hit = teamCache.get(id);
  if (hit && hit.expires > Date.now()) return hit.data;

  const cached = storeGet(`team:v3:${id}`, 7 * 24 * 3_600_000);
  const fresh = cached?.data && Date.now() - (cached.savedAt || 0) < TEAM_TTL;
  if (fresh) {
    teamCache.set(id, { data: cached.data, expires: Date.now() + TEAM_TTL });
    return cached.data;
  }

  try {
    // A fonte às vezes recusa a primeira chamada de um time; uma segunda
    // tentativa curta evita um retrospecto pobre entrando no cache.
    const raw = await fetchJson(`${LS_TEAM}/team/${id}/details?locale=pt`, 20_000)
      .catch(() => new Promise((resolve) => setTimeout(resolve, 600))
        .then(() => fetchJson(`${LS_TEAM}/team/${id}/details?locale=pt`, 20_000)));
    const events = [];
    const seen = new Set();

    for (const stage of raw?.Stages || []) {
      const league = stage.CompN || stage.Snm || "Competição";
      if (isFriendlyLeague(league)) continue;

      for (const event of stage.Events || []) {
        if (!event?.Eid || seen.has(String(event.Eid))) continue;
        const kickoff = parseEsd(event.Esd);
        if (!kickoff) continue;

        const home = event.T1?.[0];
        const away = event.T2?.[0];
        if (!home || !away) continue;

        const status = statusOf(event.Eps);
        if (status.state !== "post") continue;
        if (isFriendlyLeague(stage.Snm)) continue;

        seen.add(String(event.Eid));
        events.push({
          id: String(event.Eid),
          homeId: home.ID ? String(home.ID) : null,
          awayId: away.ID ? String(away.ID) : null,
          home: home.Nm || "-",
          away: away.Nm || "-",
          homeLogo: home.Img ? LS_TEAM_IMG + home.Img : null,
          awayLogo: away.Img ? LS_TEAM_IMG + away.Img : null,
          homeScore: scoreOf(event.Tr1, true),
          awayScore: scoreOf(event.Tr2, true),
          kickoff: kickoff.toISOString(),
          league,
          leagueKey: stage.Sid ? `ls:${stage.Sid}` : null,
          country: stage.Cnm || stage.CompST || null,
          round: null,
          state: "post",
          statusText: status.label,
        });
      }
    }

    events.sort((a, b) => b.kickoff.localeCompare(a.kickoff));
    const data = {
      id,
      name: raw?.Nm || null,
      logo: raw?.Img ? LS_TEAM_IMG + raw.Img : null,
      events,
      updatedAt: new Date().toISOString(),
    };

    teamCache.set(id, { data, expires: Date.now() + TEAM_TTL });
    pruneCache(teamCache, 120);
    if (events.length) {
      storeSet(`team:v3:${id}`, { data: { ...data, events: events.slice(0, 400) }, savedAt: Date.now() });
    }
    return data;
  } catch {
    if (cached?.data) return cached.data;
    throw new Error("Histórico do time indisponível.");
  }
}

async function teamDetail(name, comp, tz) {
  const teamName = String(name || "").trim();
  if (teamName.length < 2) throw new Error("Nome do time inválido.");

  let league = null;
  if (comp) {
    try {
      league = await leagueDetail(comp, tz);
    } catch {
      league = null;
    }
  }

  const pool = league ? [...league.results, ...league.upcoming, ...league.live] : [];
  const teamMatches = pool
    .filter((match) => sameTeamName(teamName, match.home.name) || sameTeamName(teamName, match.away.name))
    .sort((a, b) => b.kickoff.localeCompare(a.kickoff));
  for (const match of teamMatches) recordHistory([match]);

  const results = teamMatches.filter((match) => match.state === "post");
  const upcoming = teamMatches
    .filter((match) => match.state === "pre")
    .sort((a, b) => a.kickoff.localeCompare(b.kickoff));
  const live = teamMatches.filter((match) => match.state === "in");

  const row = league?.table?.find((entry) => sameTeamName(teamName, entry.team.name)) || null;
  const canonical = row?.team?.name
    || pool.find((match) => sameTeamName(teamName, match.home.name))?.home?.name
    || pool.find((match) => sameTeamName(teamName, match.away.name))?.away?.name
    || teamName;

  const logo = row?.team?.logo
    || pool.find((match) => sameTeamName(teamName, match.home.name))?.home?.logo
    || pool.find((match) => sameTeamName(teamName, match.away.name))?.away?.logo
    || null;

  // Jogos de outras competições que já passaram por aqui.
  const others = [...historyIndex.values()]
    .filter((match) => sameTeamName(teamName, match.home) || sameTeamName(teamName, match.away))
    .sort((a, b) => b.kickoff.localeCompare(a.kickoff))
    .slice(0, 20);

  const played = results.length;
  const goalsFor = results.reduce((sum, match) => {
    const home = sameTeamName(teamName, match.home.name);
    return sum + (home ? match.home.score || 0 : match.away.score || 0);
  }, 0);
  const goalsAgainst = results.reduce((sum, match) => {
    const home = sameTeamName(teamName, match.home.name);
    return sum + (home ? match.away.score || 0 : match.home.score || 0);
  }, 0);
  const wins = results.filter((match) => {
    const home = sameTeamName(teamName, match.home.name);
    return home ? match.home.score > match.away.score : match.away.score > match.home.score;
  }).length;
  const draws = results.filter((match) => match.home.score === match.away.score).length;

  return {
    team: {
      name: canonical,
      logo,
      league: league?.comp
        ? { id: league.comp.id, name: league.comp.name, logo: league.comp.logo, country: league.comp.country }
        : null,
    },
    position: row
      ? { rank: row.rank, points: row.points, played: row.played, form: row.form, tableSize: league.table.length }
      : null,
    stats: {
      played,
      wins,
      draws,
      losses: played - wins - draws,
      goalsFor,
      goalsAgainst,
      average: played ? Number((goalsFor / played).toFixed(2)) : 0,
    },
    results: results.slice(0, 10),
    upcoming: upcoming.slice(0, 6),
    live,
    otherCompetitions: others.filter((match) => !league || match.leagueKey !== `ls:${league.comp.stageId}`).slice(0, 6),
    updatedAt: new Date().toISOString(),
  };
}

function teamIdByName(name) {
  const wanted = String(name || "");
  if (!wanted) return null;
  for (const match of historyIndex.values()) {
    if (match.homeId && sameTeamName(wanted, match.home)) return String(match.homeId);
    if (match.awayId && sameTeamName(wanted, match.away)) return String(match.awayId);
  }
  return null;
}

async function headToHead(home, away, comp, tz, homeId, awayId) {
  if (!home || !away) throw new Error("Times não informados.");

  let hid = /^\d{1,10}$/.test(String(homeId || "")) ? String(homeId) : teamIdByName(home);
  let aid = /^\d{1,10}$/.test(String(awayId || "")) ? String(awayId) : teamIdByName(away);

  const cacheKey = `${hid || home}|${aid || away}|${comp || ""}`;
  const memo = h2hCache.get(cacheKey);
  if (memo && memo.expires > Date.now()) return memo.data;

  const found = new Map();
  let league = null;

  const put = (entry) => {
    if (!entry?.id) return;
    const current = found.get(entry.id);
    if (!current) {
      found.set(entry.id, { ...entry });
      return;
    }
    for (const [key, value] of Object.entries(entry)) {
      if (value === null || value === undefined || value === "") continue;
      if (current[key] === null || current[key] === undefined || current[key] === "") current[key] = value;
    }
  };

  if (comp) {
    try {
      league = await leagueDetail(comp, tz);
      for (const match of league.results) {
        const direct = sameTeamName(home, match.home.name) && sameTeamName(away, match.away.name);
        const reverse = sameTeamName(home, match.away.name) && sameTeamName(away, match.home.name);
        if (!direct && !reverse) continue;
        put({
          id: match.id,
          home: match.home.name,
          away: match.away.name,
          homeId: match.home.id || null,
          awayId: match.away.id || null,
          homeLogo: match.home.logo || null,
          awayLogo: match.away.logo || null,
          homeScore: match.home.score,
          awayScore: match.away.score,
          league: match.leagueName,
          leagueKey: match.leagueKey || null,
          country: match.country || null,
          kickoff: match.kickoff,
          round: match.round || null,
          state: match.state,
        });
      }
      recordHistory(league.results);

      if (!hid) hid = league.table.find((row) => sameTeamName(home, row.team.name))?.team.id || null;
      if (!aid) aid = league.table.find((row) => sameTeamName(away, row.team.name))?.team.id || null;
    } catch {
      // sem a liga, valem o arquivo do time e o histórico local
    }
  }

  // A fonte guarda o histórico de cada time separado. Cruzar os dois arquivos
  // dá o retrospecto completo, inclusive temporadas que este servidor nunca viu.
  const [homeData, awayData] = await Promise.all([
    hid ? teamHistory(hid).catch(() => null) : Promise.resolve(null),
    aid ? teamHistory(aid).catch(() => null) : Promise.resolve(null),
  ]);

  const pairIds = new Set([hid, aid, homeData?.id, awayData?.id].filter(Boolean).map(String));
  const samePair = (event) => {
    const eHome = String(event.homeId || "");
    const eAway = String(event.awayId || "");
    if (pairIds.size >= 2 && (pairIds.has(eHome) || pairIds.has(eAway))) {
      const direct = pairIds.has(eHome) && pairIds.has(eAway);
      if (direct) return true;
      // Um dos ids pode faltar na fonte; o nome desempata.
    }
    const nameDirect = sameTeamName(home, event.home) && sameTeamName(away, event.away);
    const nameReverse = sameTeamName(home, event.away) && sameTeamName(away, event.home);
    if (nameDirect || nameReverse) return true;
    if (!hid || !aid) return false;
    return (eHome === String(hid) && eAway === String(aid)) || (eHome === String(aid) && eAway === String(hid));
  };

  for (const event of [...(homeData?.events || []), ...(awayData?.events || [])]) {
    if (!samePair(event)) continue;
    put({ ...event, state: "post" });
  }

  for (const match of historyBetween(home, away, 40)) put({ ...match, state: "post" });

  const allMatches = [...found.values()]
    .filter((match) => match.kickoff)
    .sort((a, b) => String(b.kickoff).localeCompare(String(a.kickoff)));

  let homeWins = 0;
  let awayWins = 0;
  let draws = 0;
  let goals = 0;
  let homeGoals = 0;
  let awayGoals = 0;

  for (const match of allMatches) {
    const hs = Number(match.homeScore);
    const as = Number(match.awayScore);
    if (!Number.isFinite(hs) || !Number.isFinite(as)) continue;
    const homeIsHome = (hid && match.homeId && String(match.homeId) === String(hid))
      || sameTeamName(home, match.home);
    const ours = homeIsHome ? hs : as;
    const theirs = homeIsHome ? as : hs;
    goals += ours + theirs;
    homeGoals += ours;
    awayGoals += theirs;
    if (ours > theirs) homeWins += 1;
    else if (theirs > ours) awayWins += 1;
    else draws += 1;
  }

  const formOf = (data, teamName, id) => {
    const events = (data?.events || []).filter((event) => event.state === "post");
    if (events.length) {
      return events.slice(0, 5).map((event) => {
        const isHome = (id && event.homeId && String(event.homeId) === String(id))
          || sameTeamName(teamName, event.home);
        const ours = isHome ? event.homeScore : event.awayScore;
        const theirs = isHome ? event.awayScore : event.homeScore;
        return {
          id: event.id,
          result: ours > theirs ? "V" : ours < theirs ? "D" : "E",
          ours,
          theirs,
          opponent: isHome ? event.away : event.home,
          kickoff: event.kickoff,
        };
      });
    }
    if (!league) return [];
    return league.results
      .filter((match) => sameTeamName(teamName, match.home.name) || sameTeamName(teamName, match.away.name))
      .slice(0, 5)
      .map((match) => {
        const isHome = sameTeamName(teamName, match.home.name);
        const ours = isHome ? match.home.score : match.away.score;
        const theirs = isHome ? match.away.score : match.home.score;
        return {
          id: match.id,
          result: ours > theirs ? "V" : ours < theirs ? "D" : "E",
          ours,
          theirs,
          opponent: isHome ? match.away.name : match.home.name,
          kickoff: match.kickoff,
        };
      });
  };

  const data = {
    home,
    away,
    ids: { home: hid || null, away: aid || null },
    matches: allMatches.slice(0, 30),
    form: {
      home: formOf(homeData, home, hid),
      away: formOf(awayData, away, aid),
    },
    totals: { matches: allMatches.length, homeWins, awayWins, draws, goals, homeGoals, awayGoals },
    span: allMatches.length
      ? { from: allMatches[allMatches.length - 1].kickoff, to: allMatches[0].kickoff }
      : null,
    updatedAt: new Date().toISOString(),
  };

  // Sem o histórico de nenhum dos dois times, o resultado é só o arquivo
  // local: não vale guardar por 10 min, porque a próxima tentativa pode
  // trazer as temporadas antigas que faltaram.
  const historyOk = Boolean(homeData?.events?.length || awayData?.events?.length);
  if (historyOk || !hid || !aid) {
    h2hCache.set(cacheKey, { data, expires: Date.now() + H2H_TTL });
    pruneCache(h2hCache, 200);
  }
  return data;
}


function findEvent(id) {
  const hit = eventIndex.get(id);
  if (hit) return hit;
  for (const entry of dayCache.values()) {
    const match = entry.payload?.matches?.find((item) => item.id === id);
    if (match) {
      rememberEvents([match]);
      return eventIndex.get(id);
    }
  }
  return null;
}

// Link direto de uma partida que este processo ainda não viu (servidor
// reiniciado, deploy novo): o histórico pode não ter o jogo, mas a fonte sabe
// a data. Com a data em mãos, o dia é montado (e cacheado) e o jogo entra no
// arquivo. Só roda quando o id não aparece em lugar nenhum.
async function findEventEverywhere(id) {
  const hit = findEvent(id) || (historyIndex.has(id) ? historyIndex.get(id) : null);
  if (hit) return hit;

  for (const [key, entry] of diskStore) {
    if (!key.startsWith("day:")) continue;
    const match = entry.value?.matches?.find((item) => item.id === id);
    if (match) {
      rememberEvents([match]);
      return eventIndex.get(id);
    }
  }

  try {
    const info = await fetchJson(`${LS_DETAIL}/info/soccer/${id}?locale=pt`);
    const esd = String(info?.Esd || "");
    if (/^\d{12,14}$/.test(esd)) {
      const utcKey = `${esd.slice(0, 4)}-${esd.slice(4, 6)}-${esd.slice(6, 8)}`;
      for (const key of [utcKey, shiftDateKey(utcKey, -1), shiftDateKey(utcKey, 1)]) {
        try {
          const payload = await buildDay(key, "UTC");
          const match = payload.matches.find((item) => item.id === id);
          if (match) {
            rememberEvents([match]);
            return eventIndex.get(id);
          }
        } catch {
          // dia indisponível: tenta o vizinho
        }
      }
    }
  } catch {
    // sem info da fonte: o link não existe mais
  }

  return null;
}

function leagueTableRows(tableData) {
  const stage = tableData?.Stages?.[0] || null;
  const group = stage?.LeagueTable?.L?.[0] || null;
  const rows = (group?.Tables || []).find((table) => Number(table.LTT) === 1)?.team
    || group?.Tables?.[0]?.team
    || [];
  const formRows = (group?.["Tables-f"] || []).find((table) => Array.isArray(table.team))?.team || [];
  const forms = new Map(formRows.map((row) => [String(row.Tid), row.Form || []]));

  return rows.map((row) => ({
    rank: Number(row.rnk) || 0,
    team: {
      id: String(row.Tid || ""),
      name: row.Tnm || "—",
      logo: row.Img ? LS_TEAM_IMG + row.Img : null,
    },
    played: Number(row.pld) || 0,
    win: Number(row.win) || 0,
    draw: Number(row.drw) || 0,
    loss: Number(row.lst) || 0,
    goalsFor: Number(row.gf) || 0,
    goalsAgainst: Number(row.ga) || 0,
    diff: Number(row.gd) || 0,
    points: Number(row.pts) || 0,
    form: (forms.get(String(row.Tid)) || []).map((item) => Number(item.r) || 0).slice(-5),
  })).sort((a, b) => a.rank - b.rank);
}

async function leagueDetail(compId, tz) {
  const memoKey = `${compId}|${tz}`;
  const hit = leagueCache.get(memoKey);
  if (hit && hit.expires > Date.now()) return hit.data;

  const [tableResult, eventsResult] = await Promise.allSettled([
    fetchJson(`${LS_DETAIL}/competition/${compId}/leagueTable?locale=pt`),
    fetchJson(`${LS_DETAIL}/competition/${compId}/details/-3?locale=pt`, 20_000),
  ]);

  const tableData = tableResult.status === "fulfilled" ? tableResult.value : null;
  const eventsData = eventsResult.status === "fulfilled" ? eventsResult.value : null;
  if (!tableData && !eventsData) {
    // Fonte fora do ar: a última cópia em disco vale mais que uma tela de erro.
    const cached = storeGet(`league:${memoKey}`, 7 * 24 * 3_600_000);
    if (cached) return cached;
    throw new Error("Liga indisponível na fonte.");
  }

  const tableStage = tableData?.Stages?.[0] || null;
  const eventsStage = eventsData?.Stages?.[0] || null;
  const meta = tableStage || eventsStage || {};
  const stageForEvents = eventsStage
    ? { ...eventsStage, Cnm: meta.Cnm, badgeUrl: meta.badgeUrl }
    : null;

  const table = leagueTableRows(tableData);
  const matches = stageForEvents
    ? (stageForEvents.Events || [])
      .map((event) => normalizeEvent(event, stageForEvents, tz))
      .filter(Boolean)
    : [];

  const now = Date.now();
  const results = matches
    .filter((match) => match.state === "post")
    .sort((a, b) => b.kickoff.localeCompare(a.kickoff));
  const upcoming = matches
    .filter((match) => match.state === "pre" && Date.parse(match.kickoff) > now - 3_600_000)
    .sort((a, b) => a.kickoff.localeCompare(b.kickoff));
  const live = matches.filter((match) => match.state === "in").slice(0, 4);

  const played = matches.filter((match) => match.state === "post");
  const goals = played.reduce((sum, match) => sum + (match.home.score || 0) + (match.away.score || 0), 0);
  const stats = {
    played: played.length,
    goals,
    average: played.length ? Number((goals / played.length).toFixed(2)) : 0,
    homeWins: played.filter((match) => (match.home.score || 0) > (match.away.score || 0)).length,
    draws: played.filter((match) => match.home.score === match.away.score).length,
  };

  const data = {
    comp: {
      id: String(compId),
      stageId: String(meta.Sid || ""),
      name: meta.CompN || meta.Snm || "Competição",
      country: meta.Cnm || null,
      countryCode: meta.Ccd || null,
      slug: meta.CompUrlName || meta.Scd || null,
      logo: meta.badgeUrl ? LS_COMP_IMG + meta.badgeUrl : null,
    },
    table,
    results,
    upcoming,
    live,
    stats,
    updatedAt: new Date().toISOString(),
  };

  leagueCache.set(memoKey, { data, expires: Date.now() + LEAGUE_TTL });
  pruneCache(leagueCache, 40);
  rememberEvents(matches);
  storeSet(`league:${memoKey}`, data);
  return data;
}

// ------------------------------------------------------ artilharia da temporada ---

async function matchIncidents(id) {
  const hit = incidentCache.get(id);
  if (hit && hit.expires > Date.now()) return hit.data;
  const data = await fetchJson(`${LS_DETAIL}/incidents/soccer/${id}?locale=pt`);
  incidentCache.set(id, { data, expires: Date.now() + LEADERS_TTL });
  pruneCache(incidentCache, 400);
  return data;
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      try {
        results[index] = await worker(items[index], index);
      } catch {
        results[index] = null;
      }
    }
  });
  await Promise.all(runners);
  return results;
}

async function seasonLeaders(compId, tz) {
  const memo = seasonLeadersCache.get(String(compId));
  if (memo && memo.expires > Date.now()) return memo.data;

  const league = await leagueDetail(compId, tz);
  const played = league.results;

  // Uma leitura de lances por partida, com concorrência limitada para não
  // derrubar a fonte. Tudo fica em cache, então a próxima chamada é instantânea.
  const rows = await mapLimit(played, 6, async (match) => ({
    match,
    goals: parseGoals(await matchIncidents(match.id)),
  }));

  const scorers = new Map();
  const assists = new Map();
  const bump = (map, name, team, logo) => {
    if (!name || name === "—") return;
    const id = `${name}|${team}`;
    const entry = map.get(id) || { name, team, logo: logo || null, value: 0 };
    entry.value += 1;
    map.set(id, entry);
  };

  for (const row of rows) {
    if (!row) continue;
    const { match, goals } = row;
    for (const goal of goals) {
      const away = goal.side === "away";
      const team = away ? match.away.name : match.home.name;
      const logo = away ? match.away.logo : match.home.logo;
      if (goal.type !== "own") bump(scorers, goal.player, team, logo);
      if (goal.assist) bump(assists, goal.assist, team, logo);
    }
  }

  const top = (map) => [...map.values()]
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, "pt-BR"))
    .slice(0, 20);

  const data = {
    comp: league.comp,
    matches: played.length,
    goals: top(scorers),
    assists: top(assists),
    updatedAt: new Date().toISOString(),
  };

  seasonLeadersCache.set(String(compId), { data, expires: Date.now() + SEASON_LEADERS_TTL });
  pruneCache(seasonLeadersCache, 20);
  return data;
}

// ------------------------------------------------------------ vídeo dos gols ---

function plain(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function parseDuration(value) {
  const raw = String(value || "").trim();
  const match = raw.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const [, hours, minutes, seconds] = match;
  return (Number(hours || 0) * 3600) + (Number(minutes) * 60) + Number(seconds);
}

function extractYouTubeVideos(html) {
  const match = html.match(/var ytInitialData = (\{.*?\});<\/script>/s)
    || html.match(/ytInitialData"\]\s*=\s*(\{.*?\});/s);
  if (!match) return [];

  let data;
  try {
    data = JSON.parse(match[1]);
  } catch {
    return [];
  }

  const videos = [];
  const stack = [data];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      for (const item of node) stack.push(item);
      continue;
    }
    const renderer = node.videoRenderer;
    if (renderer?.videoId) {
      const title = renderer.title?.runs?.map((run) => run.text).join("") || "";
      // Selo de canal verificado: é o sinal mais confiável de que o clipe vem
      // de quem produziu a transmissão, não de um reupload.
      const badges = []
        .concat(renderer.ownerBadges || [])
        .concat(renderer.badges || []);
      const verified = badges.some((badge) => /VERIFIED|verificado/i.test(JSON.stringify(badge)));
      const link = renderer.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url || "";
      videos.push({
        id: renderer.videoId,
        title,
        length: renderer.lengthText?.simpleText || null,
        channel: renderer.ownerText?.runs?.[0]?.text || null,
        published: renderer.publishedTimeText?.simpleText || null,
        viewsText: renderer.viewCountText?.simpleText
          || renderer.shortViewCountText?.simpleText
          || renderer.viewCountText?.runs?.map((run) => run.text).join("")
          || null,
        verified,
        short: /\/shorts\//.test(link) || /#shorts?\b/i.test(title),
      });
    }
    for (const key in node) {
      if (key !== "videoRenderer") stack.push(node[key]);
    }
  }
  return videos;
}

/** "1,2 mi de visualizações", "850 mil", "1.2M views", "1.234 visualizações". */
function parseViews(text) {
  if (!text) return null;
  const raw = plain(text).toLowerCase();
  const match = raw.match(/([\d.,]+)\s*(mil|milh\w*|mi|m|k|bi|b)?/);
  if (!match) return null;
  let value;
  if (/^\d{1,3}(\.\d{3})+$/.test(match[1])) value = Number(match[1].replace(/\./g, ""));
  else value = Number(match[1].replace(/,/g, "."));
  if (!Number.isFinite(value)) return null;
  const unit = match[2];
  if (unit === "mil" || unit === "milh" || unit === "k") value *= 1e3;
  else if (unit === "mi" || unit === "m") value *= 1e6;
  else if (unit === "bi" || unit === "b") value *= 1e9;
  return Math.round(value);
}

// "É HD mesmo?" — o YouTube só gera o maxresdefault em 1280×720+. Quando não
// existe, a imagem responde 404 (ou vem o placeholder de 120×90, ~1 KB).
// Custa uma requisição por vídeo, então roda só nos finalistas e fica em cache.
const hdCache = new Map();
const HD_TTL = 6 * 3_600_000;

async function probeHd(id) {
  const hit = hdCache.get(id);
  if (hit && hit.expires > Date.now()) return hit.hd;

  let hd = false;
  try {
    const response = await fetch(`https://i.ytimg.com/vi/${id}/maxresdefault.jpg`, {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(4000),
    });
    const size = Number(response.headers.get("content-length") || 0);
    hd = response.ok && size >= 15_000;
    try {
      await response.body?.cancel();
    } catch {
      // corpo já descartado
    }
  } catch {
    hd = false;
  }
  hdCache.set(id, { hd, expires: Date.now() + HD_TTL });
  if (hdCache.size > 4000) {
    const overflow = hdCache.size - 4000;
    let removed = 0;
    for (const key of hdCache.keys()) {
      hdCache.delete(key);
      if (++removed >= overflow) break;
    }
  }
  return hd;
}

// O que o YouTube sabe do vídeo: duração real, audiência, data de publicação e
// o texto (título + descrição + tags). É a única forma de conferir se o clipe
// é mesmo desta partida — o resultado da busca só entrega o título.
const videoInfoCache = new Map();
const VIDEO_INFO_TTL = 6 * 3_600_000;
const VIDEO_INFO_STORE = "videoinfo:v2:";

// O player toca dentro do app quando o dono do vídeo liberou o embed. Duas
// armadilhas: numa checagem de bot (IP de servidor) o YouTube devolve
// playableInEmbed: false mesmo em vídeo liberado, e o motivo vem traduzido
// ("faça login para confirmar que você não é um robô"). Nesse caso o dado não
// vale e o player avisa o app (onError) se o vídeo realmente não tocar.
function embedAllowed(details = {}, playability = {}) {
  const status = playability.status || "OK";
  const reason = String(playability.reason || "");
  // Motivo da checagem de bot, em qualquer idioma: "not a bot", "não é um bot",
  // "no es un robot". Aqui o playableInEmbed não vale.
  if (/not a bot|\bbot\b|rob[oô]|robot/i.test(reason)) return true;
  // Restrição de idade é o caso em que o embed realmente não toca.
  if (status !== "OK" && /\bage\b|idade|edad|alter|età|âge/i.test(reason)) return false;
  if (details.playableInEmbed === false) return false;
  return status === "OK";
}

async function videoInfo(id) {
  const hit = videoInfoCache.get(id);
  if (hit && hit.expires > Date.now()) return hit.data;

  const disk = storeGet(`${VIDEO_INFO_STORE}${id}`, 30 * 24 * 3_600_000);
  if (disk?.data) {
    videoInfoCache.set(id, { data: disk.data, expires: Date.now() + VIDEO_INFO_TTL });
    return disk.data;
  }

  const response = await fetch(`https://www.youtube.com/watch?v=${id}&hl=pt&gl=BR`, {
    headers: {
      "User-Agent": UA,
      "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
      Accept: "text/html,application/xhtml+xml",
      "Accept-Encoding": "identity",
    },
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`YouTube HTTP ${response.status}`);
  const html = await response.text();
  const raw = html.match(/var ytInitialPlayerResponse = (\{.*?\});(?:var|<\/script>)/s)?.[1];
  if (!raw) throw new Error("Sem dados do vídeo.");
  const parsed = JSON.parse(raw);
  const details = parsed?.videoDetails || {};
  const playability = parsed?.playabilityStatus || {};
  // O player toca dentro do app quando o dono do vídeo liberou o embed e a
  // página abre sem login. Só que o YouTube também devolve LOGIN_REQUIRED para
  // "confirme que você não é um robô" em IP de servidor — isso não diz nada
  // sobre o embed e não pode rebaixar o clipe. Nesse caso o player avisa o app
  // (onError) se o vídeo realmente não tocar.
  const playStatus = playability.status || "OK";
  const playReason = playability.reason || "";
  const data = {
    id,
    seconds: Number(details.lengthSeconds) || null,
    views: Number(details.viewCount),
    publishedAt: details.publishDate || null,
    channel: details.author || null,
    embedOk: embedAllowed(details, playability),
    playStatus,
    playReason: playReason || null,
    text: [details.title, details.shortDescription, (details.keywords || []).join(" ")]
      .filter(Boolean)
      .join(" ")
      .slice(0, 4000),
  };
  videoInfoCache.set(id, { data, expires: Date.now() + VIDEO_INFO_TTL });
  if (videoInfoCache.size > 2000) {
    const overflow = videoInfoCache.size - 2000;
    let removed = 0;
    for (const key of videoInfoCache.keys()) {
      videoInfoCache.delete(key);
      if (++removed >= overflow) break;
    }
  }
  storeSet(`${VIDEO_INFO_STORE}${id}`, { data, savedAt: Date.now() });
  return data;
}

// O YouTube limita buscas em rajada (HTTP 429). Guardar o resultado da busca
// por 30 min e repetir uma vez resolve sem castigar o tempo de resposta.
const searchCache = new Map();
const SEARCH_TTL = 30 * 60_000;

async function searchYouTube(query) {
  const cacheKey = plain(query);
  const hit = searchCache.get(cacheKey);
  if (hit && hit.expires > Date.now()) return hit.data;
  let url = `${YT_SEARCH}?search_query=${encodeURIComponent(query)}&hl=pt&gl=BR`;
  let response = null;
  // Duas tentativas no site normal e uma no móvel: a busca do YouTube às vezes
  // derruba a conexão em rajada, e o espelho móvel responde com o mesmo HTML.
  const hosts = [YT_SEARCH, "https://m.youtube.com/results"];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt === 1) url = `${hosts[1]}?search_query=${encodeURIComponent(query)}&hl=pt&gl=BR`;
    try {
      response = await fetch(url, {
        headers: {
          "User-Agent": UA,
          "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
          Accept: "text/html,application/xhtml+xml",
          "Accept-Encoding": "identity",
        },
        signal: AbortSignal.timeout(8_000),
      });
      if (response.ok) break;
    } catch {
      response = null;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  if (!response?.ok) throw new Error(`YouTube HTTP ${response?.status || "sem resposta"}`);
  const list = extractYouTubeVideos(await response.text()).map((video) => ({
    provider: "youtube",
    id: video.id,
    title: video.title,
    length: video.length,
    channel: video.channel,
    published: video.published,
    views: parseViews(video.viewsText),
    viewsText: video.viewsText,
    verified: video.verified,
    short: video.short,
    thumb: `https://i.ytimg.com/vi/${video.id}/mqdefault.jpg`,
    url: `https://www.youtube.com/watch?v=${video.id}`,
    // O player do YouTube (não o nocookie) é o que menos pede confirmação de
    // conta dentro do WebView; o APK ainda remove o "wv" do user-agent.
    embed: `https://www.youtube.com/embed/${video.id}?rel=0&modestbranding=1&playsinline=1`,
  }));
  searchCache.set(cacheKey, { data: list, expires: Date.now() + SEARCH_TTL });
  if (searchCache.size > 400) {
    const overflow = searchCache.size - 400;
    let removed = 0;
    for (const key of searchCache.keys()) {
      searchCache.delete(key);
      if (++removed >= overflow) break;
    }
  }
  return list;
}

// Animações, jogos e "resumos animados" têm título parecido com o de um
// highlight real e já apareceram no lugar dos gols. Ficam de fora. O mesmo
// vale para vertical (Shorts/TikTok) e repost de WhatsApp: imagem ruim.
const VIDEO_BLOCKLIST = /ao vivo|aovivo|\blive\b|simula|efootball|\bfifa\b|\bea fc|eafc|fc ?2[0-9]|\bpes\b|gaming|gameplay|mobile|\bapk\b|dream ?league|watch along|preview|previa|prévia|pronostico|prediction|aposta|betting|odds|palpite|jogo completo|full match|reaction|reacao|podcast|analise|analysis|escalacao|lineups?|animac(ao|oes|ão|ões)|anima(d[oa]s?|dos|das|cion|ci[oó]n|ted)|animated|desenho|cartoon|\banime\b|motion|parodia|parody|fan ?made|concept|dibuj|stickman|minecraft|robux|previs(ao|ão)|fict[ií]cio|#shorts?\b|\bshorts\b|tiktok|kwai|\breels?\b|vertical|whatsapp|telegram|status ?video|video ?status/;

// Canais oficiais (liga, clube, emissora) entregam o jogo real; o resto é
// reupload e costuma vir com corte errado, capa enganosa ou animação.
const VIDEO_CHANNEL_GOOD = /laliga|la liga|premier league|bundesliga|serie a|ligue 1|uefa|conmebol|espn|nbc|dazn|tnt sports|sky sports|be ?in|supersport|canal goat|caz[ée]|globo|sportv|band\b|record|cnn|fox sports|paramount|prime video|disney|clube|real madrid|barcelona|atl[ée]tico|betis|sevilla|valencia|villarreal|racing|sporting|benfica|porto|flamengo|corinthians|palmeiras|s[ãa]o paulo|santos|gr[êe]mio|internacional|cruzeiro|botafogo|fluminense|vasco|bahia|fortaleza|bragantino|athletico|liverpool|arsenal|chelsea|manchester|tottenham|newcastle|aston villa|west ham|everton|brighton|wolves|crystal palace|fulham|brentford|bournemouth|burnley|sunderland|nottingham/i;

// Canal de torcedor usa o nome do clube e não é o clube: "Arsenal Fans
// Assemble" passava como oficial só por causa da palavra Arsenal.
const VIDEO_FAN_MEDIA = /fans?\b|fan ?(channel|tv|media|page|zone)|assemble|nation\b|xtra|army\b|community|talk\b|debate|podcast|reaction|watch ?along|not[íi]cias|blog/i;

const VIDEO_RECENT = /(min|minuto|hora|hour|dia\b|day\b|semana|week)/;
const VIDEO_OLD = /(ano\b|anos\b|year|m[eê]s|months?\b)/;

// Canais que publicam "resumo" montado com imagem de outro jogo (ou animação)
// e aparecem na busca com o título certo. Nome de canal é sinal grosseiro, mas
// junto com audiência mínima e duração evita o pior.
const VIDEO_SLOP_CHANNEL = /goal ?storm|cric7|dollar ?vfx|sports? ?analyst|sports? ?360|djsport|osompa|highlights? ?(zone|hub|world|daily)|goal ?zone|football ?(zone|hub)|futebol ?(total|hd)/;

// Idade aproximada a partir do texto relativo do YouTube: "há 7 semanas",
// "Transmitido há 2 meses", "Streamed 3 weeks ago". Sem isso o servidor não
// tinha como comparar a publicação com a data do jogo.
function publishedAgeDays(text) {
  const raw = plain(text);
  if (!raw) return null;
  const match = raw.match(/(\d+)\s*(segundo|minuto|hora|dia|semana|m[eê]s|mes|ano|second|minute|hour|day|week|month|year)/);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;
  const unit = match[2];
  if (/segundo|second/.test(unit)) return amount / 86_400;
  if (/minuto|minute/.test(unit)) return amount / 1_440;
  if (/hora|hour/.test(unit)) return amount / 24;
  if (/dia|day/.test(unit)) return amount;
  if (/semana|week/.test(unit)) return amount * 7;
  if (/m[eê]s|mes|month/.test(unit)) return amount * 30;
  return amount * 365;
}

// Canal que fala de futebol (qualquer idioma). Canal de "curiosidades",
// militar ou de cortes aleatórios aparece com clipe de gol de vez em quando —
// e é justamente o que estraga a experiência.
const VIDEO_CHANNEL_FOOTBALL = /futbol|futebol|football|soccer|calcio|fussball|fussbal|sport|esporte|deporte|liga\b|league|libertadores|champions|copa\b|\bcup\b|gol\b|goal|jogo|partido|match|jugada|clube|club|\bfc\b|\bcf\b|oficial|official|canal\b|\btv\b|fifa|conmebol|uefa|resumen|resumo|highlights/;

// Título em outro alfabeto num jogo de liga europeia/sul-americana: quase
// sempre repost de terceiros, com capa e corte piores.
const VIDEO_FOREIGN_SCRIPT = /[\u0400-\u04FF\u0600-\u06FF\u0900-\u097F\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/;

function titleHasScore(title, homeScore, awayScore) {
  if (homeScore === null || awayScore === null) return true;
  const pairs = [...title.matchAll(/(\d{1,2})\s*[-x×:–—]\s*(\d{1,2})/g)].map((match) => [Number(match[1]), Number(match[2])]);
  if (!pairs.length) return true;
  return pairs.some(([a, b]) => (a === homeScore && b === awayScore) || (a === awayScore && b === homeScore));
}

// Nome de time em palavras úteis. "Real Madrid CF" vira {tokens: [real, madrid],
// key: "real"} — "madrid" sozinho também aparece em Atlético de Madrid e já fez
// resumo do jogo errado entrar como se fosse o certo.
const TEAM_WORD_STOP = new Set(["fc", "cf", "sc", "ac", "afc", "cd", "club", "the", "de", "do", "da", "dos", "das", "e", "futebol", "football", "and"]);
const TEAM_SHARED_PLACE = new Set(["madrid", "manchester", "milan", "milao", "milano", "rome", "roma", "lisbon", "lisboa", "seville", "sevilha", "london", "londres", "paris", "munich", "munique"]);

// A fonte traduz o nome do clube ("FC Turino", "Inter de Milão") e o YouTube
// publica no original ("Torino", "Inter"). Sem isso o resumo certo é recusado
// porque a palavra do título não é a mesma da lista.
const TEAM_ALIAS = new Map([
  ["milao", "milan"], ["milano", "milan"],
  ["turino", "torino"], ["turim", "torino"],
  ["napoles", "napoli"], ["genova", "genoa"], ["padua", "padova"],
  ["marselha", "marseille"], ["bordeus", "bordeaux"], ["estrasburgo", "strasbourg"],
  ["munique", "munich"], ["londres", "london"], ["lisboa", "lisbon"],
  ["sevilha", "seville"], ["valencia", "valencia"], ["saragoça", "zaragoza"],
  ["copenhague", "copenhagen"], ["varsovia", "warsaw"], ["praga", "prague"],
  ["bucareste", "bucuresti"], ["moscovo", "moscow"], ["kiev", "kyiv"],
]);

const teamAlias = (token) => TEAM_ALIAS.get(token) || token;

function teamTokens(name) {
  return plain(name).split(/[^a-z0-9]+/).filter((word) => word.length >= 3 && !TEAM_WORD_STOP.has(word));
}

// Palavra que identifica o clube: a mais longa fora dos nomes de cidade
// compartilhados. "Brighton & Hove Albion" → brighton; "Real Madrid" → real.
function teamKeys(name) {
  const tokens = teamTokens(name);
  if (!tokens.length) return { key: "", forms: [] };
  const canonical = tokens.map(teamAlias);
  const unique = canonical.filter((token) => !TEAM_SHARED_PLACE.has(token));
  const pool = unique.length ? unique : canonical;
  const key = pool.reduce((best, token) => (token.length > best.length ? token : best), pool[0]);
  const forms = new Set([key]);
  tokens.forEach((token, index) => {
    if (canonical[index] === key) forms.add(token);
  });
  return { key, forms: [...forms] };
}

function teamKey(name) {
  return teamKeys(name).key;
}

async function rankVideos(candidates, meta, hooks = {}) {
  const probe = typeof hooks.probeHd === "function" ? hooks.probeHd : probeHd;
  const homeTokens = teamTokens(meta.home);
  const awayTokens = teamTokens(meta.away);
  const home = teamKeys(meta.home);
  const away = teamKeys(meta.away);
  const homeKey = home.key;
  const awayKey = away.key;
  const kickoffMs = Date.parse(meta.kickoff || "");
  const daysSinceKickoff = Number.isFinite(kickoffMs) ? (Date.now() - kickoffMs) / 86_400_000 : null;
  const seen = new Set();
  const scored = [];

  // Contadores só para diagnóstico (entram no erro quando nada sobra).
  const stats = hooks.stats || {};
  const bump = (name) => { stats[name] = (stats[name] || 0) + 1; };

  for (const video of candidates) {
    const key = `${video.provider || "youtube"}:${video.id}`;
    if (!video.id || seen.has(key)) continue;
    seen.add(key);

    const title = plain(video.title);
    const seconds = Number(video.seconds) || parseDuration(video.length);
    if (seconds === null || seconds < VIDEO_MIN_SECONDS || seconds > VIDEO_MAX_SECONDS) { bump("duracao"); continue; }
    if (VIDEO_BLOCKLIST.test(title)) { bump("bloqueado"); continue; }
    if (VIDEO_SLOP_CHANNEL.test(plain(video.channel || ""))) { bump("canal"); continue; }
    if (video.short) { bump("short"); continue; }

    // O que importa não é o vídeo ser novo, é ter sido publicado perto do
    // jogo. Vídeo de semanas antes é outra edição do confronto; meses depois é
    // reupload de compilação. Assim o jogo de hoje e o de dois meses atrás
    // acham o resumo certo, em vez de o arquivo ficar sem vídeo nenhum.
    const ageDays = Number.isFinite(video.ageDays) ? video.ageDays : publishedAgeDays(video.published);
    const gapDays = ageDays !== null && daysSinceKickoff !== null ? daysSinceKickoff - ageDays : null;
    if (gapDays !== null && gapDays < -7) { bump("data"); continue; }
    if (gapDays !== null && gapDays > 120) { bump("data"); continue; }
    if (gapDays === null && VIDEO_OLD.test(plain(video.published || "")) && daysSinceKickoff !== null && daysSinceKickoff < 30) { bump("data"); continue; }
    const hasHome = home.forms.length
      ? home.forms.some((form) => title.includes(form))
      : homeTokens.some((token) => title.includes(token));
    const hasAway = away.forms.length
      ? away.forms.some((form) => title.includes(form))
      : awayTokens.some((token) => title.includes(token));
    // Os dois times no título: evita clipe de outro jogo com o mesmo placar.
    if (!hasHome || !hasAway) { bump("times"); continue; }

    const channelEarly = plain(video.channel || "");
    const clubChannelEarly = [homeKey, awayKey].some((key) => key.length >= 4 && channelEarly.includes(key));
    const officialEarly = !VIDEO_FAN_MEDIA.test(channelEarly)
      && (VIDEO_CHANNEL_GOOD.test(channelEarly) || clubChannelEarly);
    // Placar no título é a prova mais forte, mas a liga nem sempre escreve o
    // placar ("K LEAGUE Playoffs ..."). Canal oficial dispensa a exigência só
    // quando o título não traz placar nenhum; placar diferente segue fora.
    const titleScore = title.match(/\d{1,2}\s*[-x×:]\s*\d{1,2}/);
    if (!titleHasScore(title, meta.homeScore, meta.awayScore)
      && (titleScore || !officialEarly)) { bump("placar"); continue; }

    const explicitGoal = /gols?\b|goals?\b|goles\b/.test(title);
    const goalish = explicitGoal || /melhores momentos|resumo|resumen|highlights?/.test(title);
    // Título em coreano/japonês do canal da própria liga também é resumo.
    if (!goalish && !officialEarly) { bump("formato"); continue; }

    let score = 0;
    score += 5;
    score += explicitGoal ? 4 : 2;
    if (/all goals|todos os gols|os gols|the goals/.test(title)) score += 2;

    // --- de quem veio o vídeo (peso alto: é o que separa transmissão de reupload)
    const channel = channelEarly;
    // Canal do próprio clube ("Málaga CF", "Real Madrid") também é oficial.
    const clubChannel = clubChannelEarly;
    const officialChannel = officialEarly;
    if (video.verified) score += 5;
    if (officialChannel) score += 8;
    if (homeTokens.concat(awayTokens).some((token) => token.length >= 4 && channel.includes(token))) score += 2;
    const leagueToken = meta.league
      ? plain(meta.league).split(/\s+/).find((word) => word.length >= 4) || ""
      : "";
    if (leagueToken && channel.includes(leagueToken)) score += 2;
    if (/oficial|official/.test(title)) score += 2;
    // Canal de futebol (ou oficial) versus canal aleatório que publicou um gol.
    if (VIDEO_CHANNEL_FOOTBALL.test(channel)) score += 2;
    else score -= 4;
    // Rádio/podcast entrega áudio com slides, não gravação de TV.
    if (/podcast|radio\b|carrusel|deportes? ?unidos/.test(channel)) score -= 6;
    // Título em outro alfabeto vindo da liga oficial é o resumo da própria liga
    // (K League, J. League); de canal aleatório, é recorte sem relação.
    if (VIDEO_FOREIGN_SCRIPT.test(video.title || "")) score -= officialChannel ? 1 : 10;
    if (VIDEO_FOREIGN_SCRIPT.test(video.channel || "")) score -= officialChannel ? 0 : 8;
    // Compilação de gols/resumo é o que o torcedor quer; vídeo de "história do
    // jogo" ou de um lance solto fica atrás.
    const compilation = /resumen|resumo|melhores momentos|highlights?|extended highlights|resumen extendido|resumo estendido|todos os gols|todos os golos|all goals|os gols|the goals|gols da partida/.test(title);
    if (compilation) score += 3;

    // --- audiência: clipe bom de jogo grande tem gente assistindo
    if (Number.isFinite(video.views)) {
      score += Math.min(3, Math.log10(video.views + 1) / 2);
      if (video.views < 500) score -= 6;
      else if (video.views < 3000) score -= 3;
    }

    // --- duração: o resumo completo de gols manda; tamanho não é defeito
    if (seconds < 45) score -= 3;
    else if (seconds <= 90) score += 1;
    else if (seconds <= 6 * 60) score += 4;
    else if (seconds <= 10 * 60) score += 2;
    else score -= 1;

    if (gapDays !== null) {
      if (gapDays <= 3) score += 4;
      else if (gapDays <= 10) score += 1;
      else if (gapDays > 60) score -= 3;
    } else if (VIDEO_RECENT.test(plain(video.published || ""))) {
      score += 2;
    } else {
      score -= 3;
    }

    // Título que anuncia resolução baixa entrega imagem ruim no player.
    if (/\b(240p|360p|480p|720p)\b/.test(title)) score -= 3;

    scored.push({
      score,
      video: {
        provider: video.provider || "youtube",
        id: video.id,
        title: video.title,
        duration: video.length,
        seconds,
        channel: video.channel,
        published: video.published,
        views: Number.isFinite(video.views) ? video.views : null,
        official: officialChannel,
        verified: Boolean(video.verified),
        reupload: false,
        thumb: video.thumb,
        url: video.url,
        embed: video.embed,
      },
    });
  }

  scored.sort((a, b) => b.score - a.score);

  // --- conferência no próprio YouTube -------------------------------------
  // Título é o que o canal quiser escrever: "Brighton x Everton" pode ser
  // animação, jogo de outro time ou recorte. A página do vídeo devolve a data
  // real, a audiência e a descrição — com isso dá para exigir que o clipe seja
  // desta partida, deste período e com gente assistindo de verdade.
  const infoFn = typeof hooks.videoInfo === "function" ? hooks.videoInfo : null;
  let pool = scored;
  if (infoFn) {
    const shortlist = scored.slice(0, 10);
    // A página do vídeo é lida para todos os finalistas, inclusive canal
    // oficial: é ela que diz se o clipe toca dentro do app ou se o dono
    // liberou só no site do YouTube. Sem isso o iframe pode abrir travado.
    const resolved = await mapLimit(shortlist, 4, (entry) =>
      infoFn(entry.video.id).catch((error) => {
        log("warn", "videos.info", { id: entry.video.id, error: String(error?.message || error).slice(0, 120) });
        return null;
      }));
    const byId = new Map(shortlist.map((entry, index) => [entry.video.id, resolved[index]]));
    const anyInfo = resolved.some(Boolean);
    if (anyInfo) {
      const kickoff = Date.parse(meta.kickoff || "");
      const checked = [];
      shortlist.forEach((entry) => {
        const info = byId.get(entry.video.id);
        // Canal oficial continua valendo quando a página não respondeu.
        if (!entry.video.official && !info) return;
        // A descrição e as tags também contam: resumo oficial às vezes deixa o
        // time fora do título mas cita o confronto no texto.
        const haystack = plain(`${entry.video.title} ${info?.text || ""}`);
        if (!home.forms.some((form) => haystack.includes(form)) && !homeTokens.some((token) => haystack.includes(token))) return;
        if (!away.forms.some((form) => haystack.includes(form)) && !awayTokens.some((token) => haystack.includes(token))) return;
        const published = Date.parse(info?.publishedAt || "");
        if (Number.isFinite(published) && Number.isFinite(kickoff)) {
          const gap = (published - kickoff) / 86_400_000;
          if (gap < -2 || gap > 12) return; // outra edição do confronto
        }
        const fallbackViews = entry.video.views;
        const views = Number.isFinite(info?.views) ? info.views : fallbackViews;
        // Selo de verificado não é prova de nada: canal de recorte também tem.
        // Quem manda é ser canal oficial (liga, clube, emissora).
        const known = Boolean(entry.video.official);
        const seconds = Number.isFinite(info?.seconds) && info.seconds > 0 ? info.seconds : entry.video.seconds;
        if (seconds < VIDEO_MIN_SECONDS || seconds > VIDEO_MAX_SECONDS) return;
        if (!known) {
          if (VIDEO_SLOP_CHANNEL.test(plain(entry.video.channel || ""))) return;
          if (views < 5000) return;
          if (seconds < 150) return;
        }
        entry.video.reupload = !known;
        // Promete compilação e entrega recorte de um lance: fora.
        if (/extended|estendid|extendid|todos os gols|all goals/.test(plain(entry.video.title)) && seconds < 120) return;
        entry.video.views = Number.isFinite(views) ? views : entry.video.views;
        entry.video.seconds = seconds;
        entry.video.publishedAt = info?.publishedAt || null;
        entry.video.verifiedBy = "youtube";
        // O que toca no app vem antes do que só abre no site, mesmo com mais
        // audiência: a ideia é assistir aqui dentro.
        entry.video.embedOk = info ? info.embedOk !== false : null;
        entry.video.external = entry.video.embedOk === false;
        if (info?.playStatus) entry.video.playStatus = info.playStatus;
        if (info?.playReason) entry.video.playReason = String(info.playReason).slice(0, 90);
        if (entry.video.external) entry.score -= 12;
        if (views >= 20_000) entry.score += 2;
        else if (views >= 5_000) entry.score += 1;
        checked.push(entry);
      });
      stats.verificados = checked.length;
      stats.semInfo = shortlist.length - resolved.filter(Boolean).length;
      pool = checked.sort((a, b) => b.score - a.score);
    }
  }

  // Só os finalistas passam pela checagem de HD (uma requisição por vídeo).
  const finalists = pool.slice(0, 8);
  const hds = await Promise.all(finalists.map((entry) => probe(entry.video.id)));

  finalists.forEach((entry, index) => {
    const hd = hds[index];
    entry.video.hd = hd;
    if (hd) {
      entry.score += 6;
      entry.video.thumb = `https://i.ytimg.com/vi/${entry.video.id}/maxresdefault.jpg`;
    } else {
      entry.score -= 2;
      entry.video.thumb = `https://i.ytimg.com/vi/${entry.video.id}/hqdefault.jpg`;
    }
  });

  return finalists
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map((entry) => entry.video);
}

// Plano B: quando nenhum clipe passa na conferência (liga pequena, resumo sem
// placar no título), ainda há vídeos do MESMO jogo — com os dois times no
// título/canal — que tocam dentro do app. É isso que evita mandar o usuário
// para o YouTube.
function relatedVideos(candidates, meta, limit = 6) {
  const kickoff = Date.parse(meta.kickoff || "");
  const daysSinceKickoff = Number.isFinite(kickoff) ? Math.max(0, (Date.now() - kickoff) / 86_400_000) : null;

  // "Seoul E-Land" não é "Seoul": o nome composto precisa aparecer inteiro,
  // com as duas palavras, ou abreviado logo depois da palavra-chave ("Seoul E").
  const teamPresent = (haystack, name) => {
    const key = teamKeys(name).key;
    const tokens = [...new Set(teamTokens(name))];
    const compact = plain(name).replace(/[^a-z0-9]/g, "").replace(/(fc|cf)$/, "");
    if (compact.length >= 6 && haystack.replace(/[^a-z0-9]/g, "").includes(compact)) return true;
    if (tokens.length === 1) return haystack.includes(tokens[0]);
    const hits = tokens.filter((token) => haystack.includes(token));
    if (hits.length >= 2) return true;
    if (key && new RegExp(`${key}\\s+[a-z]\\b`).test(haystack)) return true;
    return false;
  };
  const seen = new Set();
  const pool = [];
  for (const video of candidates) {
    if (!video?.id || seen.has(video.id)) continue;
    seen.add(video.id);
    const title = plain(video.title);
    if (VIDEO_BLOCKLIST.test(title)) continue;
    const channel = plain(video.channel || "");
    if (VIDEO_SLOP_CHANNEL.test(channel)) continue;
    const seconds = Number(video.seconds) || parseDuration(video.length);
    if (!Number.isFinite(seconds) || seconds < 20 || seconds > VIDEO_MAX_SECONDS) continue;
    const haystack = `${title} ${channel}`;
    if (!teamPresent(haystack, meta.home)) continue;
    if (!teamPresent(haystack, meta.away)) continue;
    // Mesmo confronto, mesma rodada: resumo de outro ano também cita os dois
    // times e não pode entrar. Só vale o que foi publicado em volta do jogo.
    const ageDays = Number.isFinite(video.ageDays) ? video.ageDays : publishedAgeDays(video.published);
    const gapDays = ageDays !== null && daysSinceKickoff !== null ? daysSinceKickoff - ageDays : null;
    if (gapDays !== null && (gapDays < -7 || gapDays > 30)) continue;
    const titleScore = title.match(/\d{1,2}\s*[-x×:]\s*\d{1,2}/);
    if (titleScore && !titleHasScore(title, meta.homeScore, meta.awayScore)) continue;
    // Jogo de ida e de volta têm os dois times no título: o mando (primeiro
    // nome) separa um do outro. "Seoul E vs Gwangju" não é o jogo do Gwangju
    // em casa.
    const homeAt = title.indexOf(teamKeys(meta.home).key);
    const awayAt = title.indexOf(teamKeys(meta.away).key);
    if (homeAt >= 0 && awayAt >= 0 && homeAt > awayAt) continue;
    const official = !VIDEO_FAN_MEDIA.test(channel) && VIDEO_CHANNEL_GOOD.test(channel);
    let score = official ? 6 : 0;
    if (/highlight|gols?\b|goals?\b|resumo|resumen|melhores/.test(title)) score += 3;
    if (/live|ao vivo/.test(title)) score -= 6;
    score += Math.min(2, (Number(video.views) || 0) / 500_000);
    pool.push({ score, video, seconds, official });
  }
  pool.sort((a, b) => b.score - a.score);
  return pool.slice(0, limit).map(({ video, seconds, official }) => ({
    provider: video.provider || "youtube",
    id: video.id,
    title: video.title,
    duration: video.length,
    seconds,
    channel: video.channel,
    published: video.published,
    views: Number.isFinite(video.views) ? video.views : null,
    official,
    verified: Boolean(video.verified),
    reupload: false,
    related: true,
    thumb: video.thumb,
    url: video.url,
    embed: video.embed,
  }));
}

async function matchVideos(id) {
  const hit = videoCache.get(id);
  if (hit && hit.expires > Date.now()) return hit.data;

  // Cópia em disco: o clipe de um jogo encerrado não muda. Serve na hora e
  // evita 4 buscas no YouTube a cada reinício do servidor.
  const disk = storeGet(`${VIDEO_STORE}${id}`, 7 * 24 * 3_600_000);
  const diskFresh = disk && Date.now() - (disk.savedAt || 0) < 3 * 3_600_000;

  // Cópia recente em disco não precisa da grade do dia: o jogo encerrado não
  // muda e o servidor pode ter acabado de reiniciar.
  if (diskFresh) {
    videoCache.set(id, { data: disk.data, expires: Date.now() + VIDEO_TTL });
    return disk.data;
  }

  // Link direto ou servidor recém-reiniciado: busca o jogo como o /api/event
  // faz, em vez de exigir que o dia já esteja em memória.
  const meta = await findEventEverywhere(id);
  if (!meta) throw new Error("Partida desconhecida. Recarregue a lista de jogos.");

  const score = meta.homeScore !== null && meta.awayScore !== null ? `${meta.homeScore}-${meta.awayScore}` : "";
  const home = plain(meta.home);
  const away = plain(meta.away);
  // A lista de jogos fala português ("Inter de Milão", "FC Turino"); os canais
  // publicam no nome original ("Inter", "Torino"). Buscar também pela palavra
  // que identifica o clube é o que acha o resumo certo nesses casos.
  const homeKey = teamKey(meta.home);
  const awayKey = teamKey(meta.away);
  const kickoffYear = Number(String(meta.kickoff || "").slice(0, 4));
  const season = Number.isFinite(kickoffYear) && kickoffYear > 1900 ? kickoffYear : new Date().getUTCFullYear();
  // Quatro buscas cobrem o essencial sem estourar o limite do YouTube; o
  // resultado de cada uma fica cacheado por 30 min.
  const queries = [...new Set([
    `${homeKey} ${awayKey} ${score} highlights`.trim(),
    `${homeKey} ${awayKey} ${score} gols`.trim(),
    `${meta.home} ${meta.away} melhores momentos`.trim(),
    // Liga + temporada: pega o resumo oficial de campeonato pequeno, que a
    // busca por nome de clube não acha (J3, K League, ligas de base).
    `${meta.league || ""} ${homeKey} ${awayKey} ${season} highlights`.trim(),
  ])];

  const settled = await mapLimit(queries, 3, async (query) => {
    try {
      return { status: "fulfilled", value: await searchYouTube(query) };
    } catch (error) {
      return { status: "rejected", reason: error };
    }
  });
  const candidates = settled
    .filter((result) => result.status === "fulfilled")
    .flatMap((result) => result.value);

  if (!candidates.length) {
    log("warn", "videos.search.empty", {
      id,
      queries: queries.length,
      failed: settled.filter((result) => result.status !== "fulfilled").length,
      firstError: String(settled.find((result) => result.status !== "fulfilled")?.reason?.message || "").slice(0, 100),
    });
  }

  if (!candidates.length) {
    const stale = hit?.data || (disk ? disk.data : null);
    if (stale) return stale;
    throw new Error("Nenhum vídeo de gols encontrado para esta partida.");
  }

  const stats = { candidatos: candidates.length };
  let videos = await rankVideos(candidates, meta, { videoInfo, stats });
  let related = false;
  if (!videos.length) {
    videos = relatedVideos(candidates, meta);
    related = videos.length > 0;
    if (related) log("info", "videos.related", { id, found: videos.length });
  }
  if (!videos.length) {
    const stale = hit?.data || (disk ? disk.data : null);
    if (stale) return stale;
    throw new Error(`Nenhum vídeo com os gols encontrado para esta partida. ${JSON.stringify(stats)}`);
  }

  const data = {
    id,
    match: meta,
    videos,
    related,
    // Quantos vieram em HD comprovado, para o cliente destacar a qualidade.
    hdCount: videos.filter((video) => video.hd).length,
    updatedAt: new Date().toISOString(),
  };
  videoCache.set(id, { data, expires: Date.now() + VIDEO_TTL });
  pruneCache(videoCache, 60);
  storeSet(`${VIDEO_STORE}${id}`, { data, savedAt: Date.now() });
  metrics.lastVideoBuild = Date.now();
  return data;
}

// --------------------------------------------------------------- payload ---

function buildPayload(dateStr, tz, matches, leagues, source, degraded) {
  matches.sort((a, b) => {
    if (a.state !== b.state) {
      const rank = { in: 0, pre: 1, post: 2 };
      return rank[a.state] - rank[b.state];
    }
    return a.kickoff.localeCompare(b.kickoff);
  });

  return {
    date: dateStr,
    tz,
    updatedAt: new Date().toISOString(),
    source,
    degraded,
    totals: {
      matches: matches.length,
      live: matches.filter((m) => m.state === "in").length,
      scheduled: matches.filter((m) => m.state === "pre").length,
      finished: matches.filter((m) => m.state === "post").length,
      leagues: leagues.length,
    },
    leagues,
    matches,
  };
}

function demoPayload(dateStr, tz, failures = 0) {
  const demo = demoDay(dateStr, tz);
  const payload = buildPayload(dateStr, tz, demo.matches, demo.leagues, "demo", true);
  payload.leagues = demo.leagues;
  payload.degraded = true;
  return payload;
}

async function buildDay(dateStr, tz) {
  const memoKey = `${dateStr}|${tz}`;
  const memo = dayCache.get(memoKey);
  if (memo && memo.expires > Date.now()) return memo.payload;

  if (process.env.PLACAR_DEMO === "1") return demoPayload(dateStr, tz);

  const { start, end } = localDayBounds(dateStr, tz);
  const feeds = utcFeeds(start, end).sort((a, b) => {
    const own = dateStr.replaceAll("-", "");
    return (a === own ? -1 : 0) - (b === own ? -1 : 0);
  });

  const results = await Promise.allSettled(feeds.map((feed) => dayFeed(feed)));
  const successful = results.filter((r) => r.status === "fulfilled");
  const failures = results.length - successful.length;

  if (successful.length === 0) {
    const cached = storeGet(`day:${memoKey}`, 8 * 3_600_000);
    if (cached) {
      const payload = { ...cached, degraded: true, cached: true, updatedAt: new Date().toISOString() };
      dayCache.set(memoKey, { payload, expires: Date.now() + DAY_TTL });
      return payload;
    }
    const payload = demoPayload(dateStr, tz, failures);
    dayCache.set(memoKey, { payload, expires: Date.now() + DAY_TTL });
    return payload;
  }

  const seen = new Set();
  const stageOrder = new Map();
  const stageInfo = new Map();
  const matches = [];

  for (const result of successful) {
    const stages = Array.isArray(result.value.Stages) ? result.value.Stages : [];
    for (const [index, stage] of stages.entries()) {
      if (!stage?.Sid) continue;
      const key = `ls:${stage.Sid}`;
      if (!stageOrder.has(key) || stageOrder.get(key) > index) stageOrder.set(key, index);
      if (!stageInfo.has(key)) stageInfo.set(key, stage);

      for (const event of stage.Events || []) {
        if (!event?.Eid || seen.has(String(event.Eid))) continue;
        const kickoff = parseEsd(event.Esd);
        if (!kickoff) continue;
        if (localDateKey(kickoff, tz) !== dateStr) continue;

        const match = normalizeEvent(event, stage, tz);
        if (!match) continue;
        seen.add(match.id);
        matches.push(match);
      }
    }
  }

  const counts = new Map();
  for (const match of matches) {
    const entry = counts.get(match.leagueKey) || { count: 0, live: 0 };
    entry.count += 1;
    if (match.state === "in") entry.live += 1;
    counts.set(match.leagueKey, entry);
  }

  const leagues = [...counts.entries()]
    .map(([key, stats]) => {
      const stage = stageInfo.get(key);
      const meta = stageMeta(stage, stageOrder.get(key) ?? 500);
      return { ...meta, ...stats };
    })
    .filter((league) => league.count > 0)
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, "pt-BR"));

  const payload = buildPayload(dateStr, tz, matches, leagues, "livescore", failures > 0);
  rememberEvents(matches);
  dayCache.set(memoKey, { payload, expires: Date.now() + DAY_TTL });
  pruneCache(dayCache, 40);
  if (dateStr === new Date().toLocaleDateString("en-CA", { timeZone: tz })) {
    storeSet(`day:${memoKey}`, payload);
  }
  metrics.lastDayBuild = Date.now();
  broadcast({ type: "day", date: dateStr, tz, at: Date.now(), totals: payload.totals });
  return payload;
}

// ---------------------------------------------------------------- server ---

function shiftDateKey(key, days) {
  const date = new Date(`${key}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Próximo dia (ou anterior) que tem pelo menos um jogo. */
async function nearestDate(dateStr, tz, direction) {
  const dir = Number(direction) < 0 ? -1 : 1;
  for (let step = 1; step <= 7; step += 1) {
    const key = shiftDateKey(dateStr, step * dir);
    const { start, end } = localDayBounds(key, tz);
    const results = await Promise.allSettled(utcFeeds(start, end).map((feed) => dayFeed(feed)));
    let count = 0;
    for (const result of results) {
      if (result.status !== "fulfilled") continue;
      for (const stage of result.value?.Stages || []) {
        for (const event of stage.Events || []) {
          const kickoff = parseEsd(event.Esd);
          if (kickoff && localDateKey(kickoff, tz) === key) count += 1;
        }
      }
    }
    if (count) return { date: key, matches: count, days: step, dir };
  }
  return { date: null, matches: 0, days: 0, dir };
}

function cacheFootprint() {
  const age = (entry) => (entry?.expires ? Math.max(0, Math.round((entry.expires - Date.now()) / 1000)) : 0);
  return {
    day: { entries: dayCache.size, ttl: Math.round(DAY_TTL / 1000), sample: age([...dayCache.values()][0]) },
    league: { entries: leagueCache.size, ttl: Math.round(LEAGUE_TTL / 1000), sample: age([...leagueCache.values()][0]) },
    detail: { entries: detailCache.size, ttl: Math.round(DETAIL_TTL / 1000), sample: age([...detailCache.values()][0]) },
    video: { entries: videoCache.size, ttl: Math.round(VIDEO_TTL / 1000), sample: age([...videoCache.values()][0]) },
    history: { entries: historyIndex.size },
    disk: { entries: diskStore.size, dir: DATA_DIR },
  };
}

function healthReport() {
  const upstream = {};
  for (const [host, entry] of metrics.upstream) {
    const total = entry.ok + entry.fail;
    upstream[host] = {
      ok: entry.ok,
      fail: entry.fail,
      rate: total ? Number(((entry.fail / total) * 100).toFixed(1)) : 0,
      lastError: entry.lastError,
      lastAt: entry.lastAt ? new Date(entry.lastAt).toISOString() : null,
    };
  }
  return {
    ok: true,
    version: APP_VERSION,
    env: process.env.NODE_ENV || "dev",
    uptime: Math.round((Date.now() - STARTED_AT) / 1000),
    startedAt: new Date(STARTED_AT).toISOString(),
    lastDayBuild: metrics.lastDayBuild ? new Date(metrics.lastDayBuild).toISOString() : null,
    lastVideoBuild: metrics.lastVideoBuild ? new Date(metrics.lastVideoBuild).toISOString() : null,
    requests: metrics.requests,
    serverErrors: metrics.errors,
    routes: Object.fromEntries(metrics.routes),
    upstream,
    caches: cacheFootprint(),
    memoryMB: Math.round(process.memoryUsage().rss / 1_048_576),
    push: { enabled: Boolean(vapidPublicKey), subscriptions: pushSubs.length },
  };
}

// ---------------------------------------------------------------- server ---

const GZIP_MIN = 1024;
const COMPRESSIBLE = /^(?:text\/|application\/(?:json|javascript|manifest\+json))/i;

function acceptsGzip(req) {
  return /\bgzip\b/i.test(req?.headers?.["accept-encoding"] || "");
}

// Responde já comprimido quando o cliente aceita gzip — economiza dados no 4G.
function sendBody(req, res, status, type, body, extra = {}) {
  let data = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const headers = { ...SECURITY_HEADERS, "Content-Type": type, ...extra };
  if (/^text\/html/i.test(type)) headers["Content-Security-Policy"] = CSP;
  if (data.length >= GZIP_MIN && COMPRESSIBLE.test(type) && acceptsGzip(req)) {
    data = gzipSync(data, { level: 6 });
    headers["Content-Encoding"] = "gzip";
    headers["Vary"] = "Accept-Encoding";
  }
  headers["Content-Length"] = data.length;
  res.writeHead(status, headers);
  res.end(data);
}

function sendJson(res, status, body) {
  sendBody(res.req, res, status, "application/json; charset=utf-8", JSON.stringify(body), {
    "Cache-Control": "no-store",
  });
}

async function serveStatic(res, pathname) {
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const filePath = path.resolve(PUBLIC, relative);
  const indexFile = path.join(PUBLIC, "index.html");
  if (!filePath.startsWith(PUBLIC + path.sep) && filePath !== indexFile) {
    res.writeHead(403).end("Forbidden");
    return;
  }
  try {
    const [body, stat] = await Promise.all([readFile(filePath), statFile(filePath)]);
    const type = MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream";

    // ETag fraco por tamanho + mtime: o WebView e o navegador reaproveitam o
    // arquivo sem baixar de novo, mas ainda pegam a versão nova depois de um
    // deploy. O shell (HTML/JS/CSS) continua revalidando a cada abertura.
    const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    const headers = {
      "Cache-Control": "no-cache, must-revalidate",
      ETag: etag,
    };
    const inm = res.req.headers["if-none-match"];
    if (inm && inm.split(",").some((tag) => tag.trim() === etag)) {
      res.writeHead(304, { ...headers, "Content-Length": 0 });
      res.end();
      return;
    }

    sendBody(res.req, res, 200, type, body, headers);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Não encontrado");
  }
}

const PUBLIC_URL_FILE = path.join(__dirname, "public-url.txt");
// Endereço fixo do servidor publicado (Docker/Fly/Render ou túnel nomeado).
// Quando existe, é ele que o app usa em qualquer rede — não muda nunca.
const FIXED_PUBLIC_URL = (process.env.PUBLIC_URL || "").trim().replace(/\/+$/, "") || null;
let publicUrlState = { value: null, readAt: 0 };

async function currentPublicUrl() {
  if (FIXED_PUBLIC_URL) return FIXED_PUBLIC_URL;
  if (Date.now() - publicUrlState.readAt < 15_000) return publicUrlState.value;
  publicUrlState.readAt = Date.now();
  try {
    const raw = (await readFile(PUBLIC_URL_FILE, "utf8")).trim();
    publicUrlState.value = /^https?:\/\/[^\s/]+/i.test(raw) ? raw : null;
  } catch {
    publicUrlState.value = null;
  }
  return publicUrlState.value;
}

function isTunnelHost(host) {
  return /\.trycloudflare\.com$/i.test(String(host).split(":")[0]);
}

function wantsHtml(req) {
  return req.headers["sec-fetch-mode"] === "navigate" || /text\/html/i.test(req.headers.accept || "");
}

// Antes de mandar alguém para o endereço novo, confirma que ele responde —
// arquivo desatualizado não pode virar tela de erro.
let canonicalCheck = { url: null, ok: false, at: 0 };
async function canonicalReachable(canonical) {
  if (Date.now() - canonicalCheck.at < 120_000 && canonicalCheck.url === canonical) return canonicalCheck.ok;
  canonicalCheck = { url: canonical, ok: false, at: Date.now() };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const response = await fetch(`${canonical.replace(/\/+$/, "")}/manifest.webmanifest`, {
      method: "GET",
      headers: { "User-Agent": UA },
      signal: controller.signal,
    });
    clearTimeout(timer);
    canonicalCheck.ok = response.ok;
  } catch {
    canonicalCheck.ok = false;
  }
  return canonicalCheck.ok;
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  } catch {
    res.writeHead(400).end("Bad request");
    return;
  }

  metrics.requests += 1;
  const routeKey = url.pathname.startsWith("/api/") ? url.pathname : "static";
  metrics.routes.set(routeKey, (metrics.routes.get(routeKey) || 0) + 1);
  res.on("finish", () => {
    if (res.statusCode >= 500) metrics.errors += 1;
    if (process.env.PLACAR_LOG_REQUESTS === "1") {
      log("info", "http", {
        method: req.method,
        path: url.pathname,
        status: res.statusCode,
        ip: clientIp(req).slice(0, 40),
      });
    }
  });

  const pushWrite = req.method === "POST" && /^\/api\/push\/(subscribe|unsubscribe|test)$/.test(url.pathname);
  if (req.method !== "GET" && req.method !== "HEAD" && !pushWrite) {
    res.writeHead(405, { Allow: "GET, HEAD, POST", ...SECURITY_HEADERS }).end("Method not allowed");
    return;
  }

  // Rate limit só nas rotas de API (os arquivos do app e o health ficam livres).
  if (url.pathname.startsWith("/api/") && url.pathname !== "/api/health" && url.pathname !== "/api/ping") {
    const limits = {
      "/api/videos": [30, 60_000],
      "/api/day": [150, 60_000],
      "/api/push/subscribe": [20, 3_600_000],
      "/api/push/test": [10, 3_600_000],
      "/api/nearest": [30, 60_000],
    };
    const [max, windowMs] = limits[url.pathname] || [240, 60_000];
    if (!rateLimit(req, url.pathname, max, windowMs)) {
      sendJson(res, 429, { error: "Muitas requisições. Tente de novo em instantes." });
      return;
    }
  }

  // Quem abriu o app por um túnel antigo cai direto no endereço atual, em vez
  // de ficar sem resposta. Só navegação (HTML) é redirecionada: as chamadas de
  // API continuam no mesmo servidor, sem esbarrar em CORS.
  if (url.pathname !== "/api/url") {
    const host = String(req.headers.host || "").toLowerCase();
    if (isTunnelHost(host)) {
      const canonical = await currentPublicUrl();
      if (canonical) {
        try {
          const target = new URL(canonical);
          if (target.host.toLowerCase() !== host && wantsHtml(req) && await canonicalReachable(canonical)) {
            res.writeHead(302, {
              Location: `${canonical.replace(/\/+$/, "")}${url.pathname}${url.search}`,
              "Cache-Control": "no-store",
            });
            res.end();
            return;
          }
        } catch {
          // endereço inválido no arquivo: segue servindo normalmente
        }
      }
    }
  }

  if (url.pathname === "/api/url") {
    const canonical = await currentPublicUrl();
    sendJson(res, 200, { url: canonical });
    return;
  }

  if (url.pathname === "/api/ping") {
    sendJson(res, 200, { ok: true, v: APP_VERSION, at: Date.now() });
    return;
  }

  if (url.pathname === "/api/health") {
    sendJson(res, 200, healthReport());
    return;
  }

  if (url.pathname === "/api/nearest") {
    const date = url.searchParams.get("date") || "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T12:00:00Z`))) {
      sendJson(res, 400, { error: "Parâmetro 'date' inválido. Use YYYY-MM-DD." });
      return;
    }
    try {
      const nearest = await nearestDate(date, resolveTz(url.searchParams.get("tz")), url.searchParams.get("dir"));
      sendJson(res, 200, nearest);
    } catch (error) {
      sendJson(res, 502, { error: "Não foi possível procurar outro dia.", detail: String(error?.message || error) });
    }
    return;
  }

  if (url.pathname === "/api/team") {
    const name = (url.searchParams.get("name") || "").trim();
    const comp = (url.searchParams.get("comp") || "").trim();
    if (name.length < 2 || name.length > 80) {
      sendJson(res, 400, { error: "Parâmetro 'name' inválido." });
      return;
    }
    if (comp && !/^\d{1,7}$/.test(comp)) {
      sendJson(res, 400, { error: "Parâmetro 'comp' inválido." });
      return;
    }
    try {
      const team = await teamDetail(name, comp || null, resolveTz(url.searchParams.get("tz")));
      sendJson(res, 200, team);
    } catch (error) {
      sendJson(res, 502, { error: "Página do time indisponível agora.", detail: String(error?.message || error) });
    }
    return;
  }

  if (url.pathname === "/api/h2h") {
    const home = (url.searchParams.get("home") || "").trim();
    const away = (url.searchParams.get("away") || "").trim();
    const comp = (url.searchParams.get("comp") || "").trim();
    const homeId = (url.searchParams.get("homeId") || "").trim();
    const awayId = (url.searchParams.get("awayId") || "").trim();
    if (!home || !away || home.length > 80 || away.length > 80) {
      sendJson(res, 400, { error: "Informe os dois times." });
      return;
    }
    try {
      const h2h = await headToHead(home, away, /^\d{1,7}$/.test(comp) ? comp : null, resolveTz(url.searchParams.get("tz")), homeId, awayId);
      sendJson(res, 200, h2h);
    } catch (error) {
      sendJson(res, 502, { error: "Confrontos indisponíveis agora.", detail: String(error?.message || error) });
    }
    return;
  }

  if (url.pathname === "/api/push/key") {
    sendJson(res, 200, {
      enabled: Boolean(vapidPublicKey),
      key: vapidPublicKey,
      subscriptions: pushSubs.length,
    });
    return;
  }

  if (url.pathname === "/api/push/status") {
    const endpoint = url.searchParams.get("endpoint") || "";
    const sub = endpoint ? pushFind(endpoint) : null;
    sendJson(res, 200, { subscribed: Boolean(sub), teams: sub?.teams || [], matches: sub?.matches || [] });
    return;
  }

  if (pushWrite) {
    let body;
    try {
      body = await readBody(req);
    } catch (error) {
      sendJson(res, 400, { error: String(error?.message || error) });
      return;
    }

    if (!vapidPublicKey) {
      sendJson(res, 503, { error: "Avisos push não estão disponíveis neste servidor." });
      return;
    }

    if (url.pathname === "/api/push/subscribe") {
      const sub = sanitizeSub(body.subscription || body);
      if (!sub) {
        sendJson(res, 400, { error: "Assinatura inválida." });
        return;
      }
      const existing = pushFind(sub.endpoint);
      if (existing) {
        existing.keys = sub.keys;
        existing.teams = sub.teams;
        existing.matches = sub.matches;
        existing.leagues = sub.leagues;
        existing.tz = sub.tz;
        existing.updatedAt = Date.now();
      } else if (pushSubs.length < PUSH_MAX_SUBS) {
        pushSubs.push(sub);
      } else {
        sendJson(res, 507, { error: "Limite de assinaturas do servidor atingido." });
        return;
      }
      await savePushSubs(0);
      log("info", "push.subscribe", { teams: sub.teams.length, matches: sub.matches.length, total: pushSubs.length });
      sendJson(res, 200, { ok: true, teams: sub.teams.length, matches: sub.matches.length });
      return;
    }

    if (url.pathname === "/api/push/unsubscribe") {
      const endpoint = String(body.endpoint || "").trim();
      const before = pushSubs.length;
      pushSubs = pushSubs.filter((sub) => sub.endpoint !== endpoint);
      await savePushSubs(0);
      sendJson(res, 200, { ok: true, removed: before - pushSubs.length });
      return;
    }

    if (url.pathname === "/api/push/test") {
      const endpoint = String(body.endpoint || "").trim();
      const sub = pushFind(endpoint);
      if (!sub) {
        sendJson(res, 404, { error: "Assinatura não encontrada. Ative os avisos de novo." });
        return;
      }
      const sent = await sendPush(sub, {
        title: "Placar: avisos ativos",
        body: "Você vai receber um aviso quando o placar dos seus jogos mudar.",
        url: "/",
        tag: "test",
      });
      sendJson(res, sent ? 200 : 502, { ok: sent });
      return;
    }
  }

  if (url.pathname === "/api/event") {
    const id = url.searchParams.get("id") || "";
    if (!/^\d{6,12}$/.test(id)) {
      sendJson(res, 400, { error: "Parâmetro 'id' inválido." });
      return;
    }
    const found = await findEventEverywhere(id);
    if (!found) {
      sendJson(res, 404, { error: "Partida não encontrada no arquivo." });
      return;
    }
    const homeScore = Number.isFinite(Number(found.homeScore)) ? Number(found.homeScore) : null;
    const awayScore = Number.isFinite(Number(found.awayScore)) ? Number(found.awayScore) : null;
    sendJson(res, 200, {
      id,
      home: {
        name: found.home,
        short: found.homeShort || String(found.home).slice(0, 3).toUpperCase(),
        logo: found.homeLogo || null,
        score: homeScore,
        winner: homeScore !== null && awayScore !== null && homeScore > awayScore,
      },
      away: {
        name: found.away,
        short: found.awayShort || String(found.away).slice(0, 3).toUpperCase(),
        logo: found.awayLogo || null,
        score: awayScore,
        winner: homeScore !== null && awayScore !== null && awayScore > homeScore,
      },
      leagueName: found.league || "Competição",
      leagueKey: found.leagueKey || null,
      country: found.country || null,
      round: found.round || null,
      kickoff: found.kickoff,
      state: found.state || "post",
      statusText: found.state === "post" ? "ENC" : null,
      time: "",
    });
    return;
  }

  if (url.pathname === "/api/match") {
    const id = url.searchParams.get("id") || "";
    if (!/^\d{6,12}$/.test(id)) {
      sendJson(res, 400, { error: "Parâmetro 'id' inválido." });
      return;
    }
    try {
      const detail = await matchDetail(id);
      sendJson(res, 200, detail);
    } catch (error) {
      sendJson(res, 502, { error: "Detalhes indisponíveis para esta partida.", detail: String(error?.message || error) });
    }
    return;
  }

  if (url.pathname === "/api/player") {
    const name = (url.searchParams.get("name") || "").trim();
    if (!/^[\p{L}\p{M}.'’\- ]{2,64}$/u.test(name)) {
      sendJson(res, 400, { error: "Parâmetro 'name' inválido." });
      return;
    }
    try {
      const profile = await playerProfile(name);
      sendJson(res, 200, profile);
    } catch (error) {
      const missing = /não encontrada/i.test(String(error?.message || ""));
      sendJson(res, missing ? 404 : 502, {
        error: missing ? "Jogador não encontrado." : "Ficha indisponível para este jogador.",
        detail: String(error?.message || error),
      });
    }
    return;
  }

  if (url.pathname === "/api/league") {
    const comp = url.searchParams.get("comp") || "";
    if (!/^\d{1,7}$/.test(comp)) {
      sendJson(res, 400, { error: "Parâmetro 'comp' inválido." });
      return;
    }
    try {
      const league = await leagueDetail(comp, resolveTz(url.searchParams.get("tz")));
      sendJson(res, 200, league);
    } catch (error) {
      sendJson(res, 502, { error: "Não foi possível carregar esta competição.", detail: String(error?.message || error) });
    }
    return;
  }

  if (url.pathname === "/api/leaders") {
    const comp = url.searchParams.get("comp") || "";
    if (!/^\d{1,7}$/.test(comp)) {
      sendJson(res, 400, { error: "Parâmetro 'comp' inválido." });
      return;
    }
    try {
      const leaders = await seasonLeaders(comp, resolveTz(url.searchParams.get("tz")));
      sendJson(res, 200, leaders);
    } catch (error) {
      sendJson(res, 502, { error: "Não foi possível montar os números da competição.", detail: String(error?.message || error) });
    }
    return;
  }

  if (url.pathname === "/api/videos") {
    const id = url.searchParams.get("id") || "";
    if (!/^\d{6,12}$/.test(id)) {
      sendJson(res, 400, { error: "Parâmetro 'id' inválido." });
      return;
    }
    try {
      const videos = await matchVideos(id);
      sendJson(res, 200, videos);
    } catch (error) {
      sendJson(res, 502, { error: "Sem vídeo de gols para esta partida.", detail: String(error?.message || error) });
    }
    return;
  }

  if (url.pathname === "/api/stream") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();
    res.socket?.setNoDelay?.(true);
    res.write("retry: 4000\n\n");
    res.write(`data: ${JSON.stringify({ type: "hello", at: Date.now() })}\n\n`);
    streamClients.add(res);

    const ping = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        clearInterval(ping);
        streamClients.delete(res);
      }
    }, 20_000);

    req.on("close", () => {
      clearInterval(ping);
      streamClients.delete(res);
    });
    return;
  }

  if (url.pathname === "/api/day") {
    const date = url.searchParams.get("date") || "";

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T12:00:00Z`))) {
      sendJson(res, 400, { error: "Parâmetro 'date' inválido. Use YYYY-MM-DD." });
      return;
    }

    const safeTz = resolveTz(url.searchParams.get("tz"));

    try {
      const payload = await buildDay(date, safeTz);
      sendJson(res, 200, payload);
    } catch (error) {
      sendJson(res, 502, { error: "Falha ao consultar a fonte de dados.", detail: String(error?.message || error) });
    }
    return;
  }

  if (url.pathname.startsWith("/api/")) {
    sendJson(res, 404, { error: "Rota não encontrada." });
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400).end("Bad request");
    return;
  }

  // Endereço próprio para cada tela: /jogo/123, /liga/456, /time/Flamengo e
  // /ao-vivo. O servidor entrega o shell; o cliente monta a tela pela URL.
  const deepLink = /^\/(jogo|liga|time)\/[^/]+\/?$/.test(pathname) || pathname === "/ao-vivo";
  if (deepLink) {
    await serveStatic(res, "/");
    return;
  }

  await serveStatic(res, pathname);
});

async function start() {
  // Cache em disco e chaves de push antes de aceitar o primeiro pedido de verdade.
  await storeLoad();
  const savedHistory = storeGet("history", 30 * 24 * 3_600_000);
  if (Array.isArray(savedHistory)) {
    for (const match of savedHistory) {
      if (match?.id) historyIndex.set(String(match.id), match);
    }
  }

  await initPush();

  server.listen(PORT, HOST, () => {
    const local = `http://127.0.0.1:${PORT}`;
    console.log(`Placar no ar em ${local}`);
    for (const address of lanAddresses()) {
      console.log(`  celular na mesma rede: http://${address}:${PORT}`);
    }
    if (FIXED_PUBLIC_URL) {
      console.log(`  endereco fixo (qualquer rede): ${FIXED_PUBLIC_URL}`);
      // Auto keep-alive: uma visita ao próprio endereço público a cada 10 min
      // conta como tráfego e evita a hibernação do host (Render free).
      const wake = () => {
        fetch(`${FIXED_PUBLIC_URL}/api/ping`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20_000) })
          .catch(() => {});
      };
      setTimeout(wake, 60_000).unref?.();
      setInterval(wake, 10 * 60_000).unref?.();
    }
    console.log(`  ${historyIndex.size} partidas no arquivo · ${pushSubs.length} assinaturas de aviso`);
    console.log("  instale no Android: abra o endereço de rede no Chrome e use 'Instalar aplicativo'.");
  });
}

const invokedDirectly = (() => {
  try {
    const entry = process.argv[1] ? path.resolve(process.argv[1]) : "";
    return entry.toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  start().catch((error) => {
    log("error", "boot", { error: String(error?.message || error) });
    process.exit(1);
  });
}

process.on("SIGINT", () => server.close(() => process.exit(0)));
process.on("SIGTERM", () => server.close(() => process.exit(0)));

// Exportado para os testes (node --test) usarem as funções puras.
export {
  server,
  start,
  rankVideos,
  relatedVideos,
  searchYouTube,
  teamKey,
  videoInfo,
  embedAllowed,
  playerProfile,
  cleanWikiText,
  parseInfobox,
  mergeClubs,
  translateHonour,
  simplifyClub,
  parseHonours,
  parseWikiDate,
  wikiAge,
  parseViews,
  titleHasScore,
  parseDuration,
  parseGoals,
  parseStats,
  plain,
  sameTeamName,
  historyBetween,
  headToHead,
  teamDetail,
  nearestDate,
  shiftDateKey,
  healthReport,
};
