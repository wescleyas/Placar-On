const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Sao_Paulo";
const POLL_MS = 45_000;
const FILTER_KEY = "placar.leagues.v1";
const FAV_KEY = "placar.favs.v1";
const PREFS_KEY = "placar.prefs.v1";

const state = {
  date: todayKey(),
  filter: "all",
  league: null,
  query: "",
  data: null,
  error: null,
  offline: null,
  loading: true,
  collapsed: new Set(),
  details: new Map(),
  videos: new Map(),
  clip: new Map(),
  cinema: null,
  player: null,
  playerRequest: 0,
  updatedAt: null,
  sig: null,
  requestId: 0,
  view: "day",
  leagueKey: null,
  leagueData: null,
  leagueError: null,
  leagueLoading: false,
  leagueTab: "table",
  leagueRequestId: 0,
  leagueFilter: readLeagueFilter(),
  leagueRound: { results: null, upcoming: null },
  leaders: null,
  leadersRound: null,
  leadersComp: null,
  leadersLoading: false,
  leadersError: null,
  leadersRequestId: 0,
  matchId: null,
  matchFrom: "day",
  matchTab: "summary",
  matchData: null,
  matchError: null,
  matchLoading: false,
  matchRequestId: 0,
  matchLeague: null,
  matchLeagueError: null,
  matchLeagueLoading: false,
  matchLeagueId: 0,
  deepMatch: null,
  h2h: null,
  h2hLoading: false,
  h2hError: null,
  h2hRequestId: 0,
  h2hExpanded: null,
  lastScore: null,
  teamName: null,
  teamComp: null,
  team: null,
  teamError: null,
  teamLoading: false,
  teamRequestId: 0,
  favs: readFavs(),
  prefs: readPrefs(),
  searchFocus: -1,
};

const els = {
  days: document.getElementById("days"),
  prev: document.getElementById("prevDay"),
  next: document.getElementById("nextDay"),
  title: document.getElementById("dayTitle"),
  meta: document.getElementById("dayMeta"),
  chips: document.getElementById("chips"),
  sidebar: document.getElementById("sidebar"),
  board: document.getElementById("board"),
  notice: document.getElementById("notice"),
  search: document.getElementById("search"),
  refresh: document.getElementById("refresh"),
  refreshLabel: document.getElementById("refreshLabel"),
  updateLabel: document.getElementById("updateLabel"),
  tzLabel: document.getElementById("tzLabel"),
  toast: document.getElementById("toast"),
  layout: document.querySelector(".layout"),
  subbar: document.querySelector(".subbar"),
  leagueView: document.getElementById("leagueView"),
  matchView: document.getElementById("matchView"),
  liveView: document.getElementById("liveView"),
  teamView: document.getElementById("teamView"),
  cinema: document.getElementById("cinema"),
  player: document.getElementById("player"),
  leagueFilterBtn: document.getElementById("leagueFilterBtn"),
  leagueFilterCount: document.getElementById("leagueFilterCount"),
  leagueSheet: document.getElementById("leagueSheet"),
  leagueOptions: document.getElementById("leagueOptions"),
  leagueAll: document.getElementById("leagueAll"),
  leagueNone: document.getElementById("leagueNone"),
  searchPanel: document.getElementById("searchPanel"),
  liveJump: document.getElementById("liveJump"),
  chipFav: document.getElementById("chipFav"),
  settingsBtn: document.getElementById("settingsBtn"),
  settingsSheet: document.getElementById("settingsSheet"),
  themeSeg: document.getElementById("themeSeg"),
  densitySeg: document.getElementById("densitySeg"),
  pushToggle: document.getElementById("pushToggle"),
  pushTest: document.getElementById("pushTest"),
  pushState: document.getElementById("pushState"),
  clearLocal: document.getElementById("clearLocal"),
  themeColor: document.getElementById("themeColor"),
};

/* ------------------------------------------------------------ helpers --- */

function todayKey() {
  return new Date().toLocaleDateString("en-CA", { timeZone: TZ });
}

function dateObj(key) {
  return new Date(`${key}T12:00:00Z`);
}

function shiftKey(key, days) {
  const d = dateObj(key);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function longDate(key) {
  const sameYear = key.slice(0, 4) === todayKey().slice(0, 4);
  // Mês curto sem "de" e sem ponto: "segunda-feira, 14 dez". O título do dia
  // cabe em uma linha no celular; "14 de dezembro" quebrava em duas.
  const parts = new Intl.DateTimeFormat("pt-BR", {
    weekday: "long", day: "numeric", month: "short",
    year: sameYear ? undefined : "numeric",
    timeZone: "UTC",
  }).formatToParts(dateObj(key));
  const part = (type) => parts.find((item) => item.type === type)?.value || "";
  const month = part("month").replace(/\.$/, "");
  const year = sameYear ? "" : ` ${part("year")}`;
  const text = `${part("weekday")}, ${part("day")} ${month}${year}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function shortWeekday(key) {
  return dateObj(key)
    .toLocaleDateString("pt-BR", { weekday: "short", timeZone: "UTC" })
    .replace(".", "")
    .slice(0, 3)
    .toUpperCase();
}

function fullDateTime(iso) {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: TZ, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date(iso));
}

function tzName() {
  try {
    const parts = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, timeZoneName: "short" }).formatToParts(new Date());
    return parts.find((p) => p.type === "timeZoneName")?.value || TZ;
  } catch {
    return TZ;
  }
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

function initialsOf(name) {
  const words = String(name || "").replace(/[^\p{L}\s]/gu, " ").split(/\s+/).filter(Boolean);
  if (!words.length) return "•";
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/* --------------------------------------------------- filtro de ligas --- */

function readLeagueFilter() {
  try {
    const raw = localStorage.getItem(FILTER_KEY);
    if (raw === null) return null;
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((key) => typeof key === "string") : null;
  } catch {
    return null;
  }
}
function saveLeagueFilter() {
  try {
    if (state.leagueFilter === null) localStorage.removeItem(FILTER_KEY);
    else localStorage.setItem(FILTER_KEY, JSON.stringify(state.leagueFilter));
  } catch {
    // armazenamento indisponível (modo privado): filtro vale só nesta sessão
  }
}

function leagueAllowed(league) {
  return !state.leagueFilter || state.leagueFilter.includes(league.key);
}

function visibleLeagues() {
  return (state.data?.leagues || []).filter(leagueAllowed);
}

function renderLeagueFilterButton() {
  const leagues = state.data?.leagues || [];
  const total = leagues.length;
  const active = state.leagueFilter !== null;
  const present = new Set(leagues.map((league) => league.key));
  // Só conta o que existe no dia carregado: a seleção salva pode citar
  // campeonatos que não jogam hoje.
  const count = active ? state.leagueFilter.filter((key) => present.has(key)).length : total;
  if (els.leagueFilterCount) els.leagueFilterCount.textContent = count;
  els.leagueFilterBtn?.classList.toggle("is-active", active && count < total);
  els.leagueFilterBtn?.setAttribute("title", active
    ? `${count} de ${total} campeonatos na tela principal`
    : "Escolher campeonatos da tela principal");
}

function renderLeagueSheet() {
  if (!els.leagueOptions) return;
  const leagues = state.data?.leagues || [];
  if (!leagues.length) {
    els.leagueOptions.innerHTML = `<p class="dmsg">Carregue um dia com jogos para escolher os campeonatos.</p>`;
    return;
  }

  const selected = state.leagueFilter === null ? null : new Set(state.leagueFilter);
  els.leagueOptions.innerHTML = leagues.map((league) => {
    const checked = selected === null || selected.has(league.key);
    return `<label class="lopt ${checked ? "is-on" : ""}">
      <input type="checkbox" value="${esc(league.key)}" ${checked ? "checked" : ""}>
      ${leagueIcon(league, 20)}
      <span class="lopt-name">${esc(league.name)}</span>
      <span class="lopt-country">${esc(league.country || "")}</span>
      <span class="lopt-count">${league.count}</span>
    </label>`;
  }).join("");
}

function openLeagueSheet() {
  if (!els.leagueSheet) return;
  renderLeagueSheet();
  els.leagueSheet.hidden = false;
  els.leagueSheet.classList.add("is-open");
  document.body.classList.add("sheet-open");
}

function closeLeagueSheet() {
  if (!els.leagueSheet) return;
  els.leagueSheet.hidden = true;
  els.leagueSheet.classList.remove("is-open");
  document.body.classList.remove("sheet-open");
}

function toggleLeagueFilter(key) {
  const all = (state.data?.leagues || []).map((league) => league.key);
  const current = state.leagueFilter === null ? new Set(all) : new Set(state.leagueFilter);
  if (current.has(key)) current.delete(key);
  else current.add(key);

  // Tudo marcado volta ao estado "sem filtro", que se adapta a novos campeonatos.
  state.leagueFilter = current.size === all.length ? null : [...current];
  if (state.league && !leagueAllowed({ key: state.league })) state.league = null;
  saveLeagueFilter();
  renderLeagueFilterButton();
  renderLeagueSheet();
  renderSidebar();
  renderBoard();
}

function crest(url) {
  return url ? String(url).replace("/team/medium/", "/team/high/") : "";
}

// Um escudo "high" que não existe na fonte cai para o "medium" sem deixar
// o ícone quebrado nem apagar o time da tela.
document.addEventListener("error", (event) => {
  const img = event.target;
  if (!(img instanceof HTMLImageElement)) return;
  const src = img.getAttribute("src") || "";
  if (!src.includes("/team/high/")) return;
  event.stopPropagation();
  img.src = src.replace("/team/high/", "/team/medium/");
}, true);

function leagueIcon(league, size = 17) {
  if (league.logo) {
    return `<span class="flag"><img src="${esc(league.logo)}" alt="" loading="lazy" onerror="this.remove()"></span>`;
  }
  return `<span class="flag mono">${esc(initialsOf(league.name))}</span>`;
}

function toast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { els.toast.hidden = true; }, 3200);
}

/* -------------------------------------------------------- preferências --- */

function readJson(key, fallback) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || "null");
    return raw && typeof raw === "object" ? raw : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // modo privado ou cota cheia: segue sem salvar
  }
}

function readFavs() {
  const raw = readJson(FAV_KEY, {});
  return {
    teams: Array.isArray(raw.teams) ? raw.teams.filter((name) => typeof name === "string").slice(0, 60) : [],
    leagues: Array.isArray(raw.leagues)
      ? raw.leagues
        .filter((entry) => entry && typeof entry.name === "string")
        .map((entry) => ({ key: String(entry.key || ""), name: entry.name, compId: entry.compId ? String(entry.compId) : null }))
        .slice(0, 30)
      : [],
  };
}

function saveFavs() {
  saveJson(FAV_KEY, state.favs);
  renderFavUi();
  syncPushFollows();
}

function teamKey(name) {
  return String(name || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
}

function isFavTeam(name) {
  const key = teamKey(name);
  if (!key) return false;
  return state.favs.teams.some((item) => {
    const other = teamKey(item);
    return other === key || (other.length >= 4 && key.includes(other)) || (key.length >= 4 && other.includes(key));
  });
}

function toggleFavTeam(name) {
  if (!name) return;
  const wasOn = isFavTeam(name);
  if (wasOn) {
    state.favs.teams = state.favs.teams.filter((item) => teamKey(item) !== teamKey(name) && !isFavTeam(item));
  } else {
    state.favs.teams.push(name);
  }
  saveFavs();
  toast(wasOn ? `${name} fora dos favoritos` : `${name} nos favoritos`);
}

function isFavLeague(league) {
  if (!league) return false;
  return state.favs.leagues.some((entry) => (
    (entry.key && entry.key === league.key)
    || (entry.name && teamKey(entry.name) === teamKey(league.name))
  ));
}

function toggleFavLeague(league) {
  if (!league?.name) return;
  const wasOn = isFavLeague(league);
  if (wasOn) {
    state.favs.leagues = state.favs.leagues.filter((entry) => (
      !(league.key && entry.key === league.key)
      && teamKey(entry.name) !== teamKey(league.name)
    ));
  } else {
    state.favs.leagues.push({ key: league.key || "", name: league.name, compId: league.compId || null });
  }
  saveFavs();
  toast(wasOn ? `${league.name} fora dos favoritos` : `${league.name} nos favoritos`);
}

function favMatch(match) {
  return isFavTeam(match.home.name) || isFavTeam(match.away.name) || isFavLeague({ key: match.leagueKey, name: match.leagueName });
}

function favCount() {
  if (!state.data) return 0;
  return state.data.matches.filter(favMatch).length;
}

function favButton(kind, value, label, extra = "") {
  const on = kind === "team" ? isFavTeam(value) : isFavLeague(value);
  const attr = kind === "team" ? `data-fav-team="${esc(value)}"` : `data-fav-league="${esc(value.key || value.name)}"`;
  const title = on ? `Remover ${label} dos favoritos` : `Seguir ${label}`;
  return `<button class="fav-btn ${on ? "is-on" : ""} ${extra}" type="button" ${attr}
    aria-pressed="${on}" aria-label="${esc(title)}" title="${esc(title)}">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-9.3A4.2 4.2 0 0 1 12 7.6 4.2 4.2 0 0 1 19 10.7C19 15.6 12 20 12 20z"></path></svg>
  </button>`;
}

function readPrefs() {
  const raw = readJson(PREFS_KEY, {});
  return {
    theme: ["dark", "light", "system"].includes(raw.theme) ? raw.theme : "system",
    density: raw.density === "compact" ? "compact" : "comfortable",
  };
}

const systemLight = window.matchMedia?.("(prefers-color-scheme: light)");

function resolvedTheme() {
  if (state.prefs.theme === "system") return systemLight?.matches ? "light" : "dark";
  return state.prefs.theme;
}

function applyPrefs({ animate = false } = {}) {
  const theme = resolvedTheme();
  if (animate) {
    document.documentElement.classList.add("theme-anim");
    setTimeout(() => document.documentElement.classList.remove("theme-anim"), 400);
  }
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.density = state.prefs.density;
  if (els.themeColor) els.themeColor.setAttribute("content", theme === "light" ? "#f4f6f8" : "#070a0d");
  document.querySelectorAll("[data-theme-opt]").forEach((button) => {
    const on = button.dataset.themeOpt === state.prefs.theme;
    button.classList.toggle("is-active", on);
    button.setAttribute("aria-checked", String(on));
    button.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll("[data-density-opt]").forEach((button) => {
    const on = button.dataset.densityOpt === state.prefs.density;
    button.classList.toggle("is-active", on);
    button.setAttribute("aria-checked", String(on));
    button.tabIndex = on ? 0 : -1;
  });
}

function setPref(key, value) {
  state.prefs[key] = value;
  saveJson(PREFS_KEY, state.prefs);
  applyPrefs({ animate: true });
}

function renderFavUi() {
  const count = favCount();
  if (els.chipFav) {
    const active = state.favs.teams.length + state.favs.leagues.length > 0;
    els.chipFav.hidden = !active;
    const badge = document.getElementById("cFav");
    if (badge) badge.textContent = count;
    els.chipFav.classList.toggle("is-active", state.filter === "fav");
  }
  // Botões de coração espalhados pela tela atual.
  document.querySelectorAll("[data-fav-team]").forEach((button) => {
    const on = isFavTeam(button.dataset.favTeam);
    button.classList.toggle("is-on", on);
    button.setAttribute("aria-pressed", String(on));
    button.title = on ? `Remover ${button.dataset.favTeam} dos favoritos` : `Seguir ${button.dataset.favTeam}`;
  });
  document.querySelectorAll("[data-fav-league]").forEach((button) => {
    const name = button.dataset.favLeague;
    const league = (state.data?.leagues || []).find((item) => item.key === name || item.name === name) || { key: name, name };
    const on = isFavLeague(league);
    button.classList.toggle("is-on", on);
    button.setAttribute("aria-pressed", String(on));
  });
}

/* ------------------------------------------------------ cor da competição --- */

function compStyle(key) {
  let hash = 0;
  const text = String(key || "");
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) % 360;
  }
  const hue = hash;
  return `style="--comp:hsl(${hue} 72% 58%);--comp-soft:hsl(${hue} 72% 58% / 0.22)"`;
}

/* -------------------------------------------------------------- rotas --- */

function parseRoute() {
  let path = "/";
  try {
    path = decodeURIComponent(location.pathname);
  } catch {
    path = location.pathname;
  }
  const params = new URLSearchParams(location.search);
  let hit;
  if ((hit = path.match(/^\/jogo\/(\d{6,12})\/?$/))) return { tag: "match", id: hit[1] };
  if ((hit = path.match(/^\/liga\/([^/]+)\/?$/))) return { tag: "league", compId: hit[1] };
  if ((hit = path.match(/^\/time\/([^/]+)\/?$/))) return { tag: "team", name: hit[1], comp: params.get("comp") };
  if (path === "/ao-vivo") return { tag: "live" };
  const date = params.get("d");
  return { tag: "day", date: /^\d{4}-\d{2}-\d{2}$/.test(date || "") && !Number.isNaN(Date.parse(`${date}T12:00:00Z`)) ? date : null };
}

function urlFor(entry) {
  if (entry.tag === "match") return `/jogo/${entry.id}`;
  if (entry.tag === "league") return `/liga/${entry.compId}`;
  if (entry.tag === "team") {
    return `/time/${encodeURIComponent(entry.name)}${entry.comp ? `?comp=${encodeURIComponent(entry.comp)}` : ""}`;
  }
  if (entry.tag === "live") return "/ao-vivo";
  if (entry.tag === "day" || !entry.tag) {
    return state.date === todayKey() ? "/" : `/?d=${state.date}`;
  }
  return "/";
}

function replaceDayUrl() {
  try {
    history.replaceState(null, "", urlFor({ tag: "day" }));
  } catch {
    // sem History API: a URL fica como está
  }
}

function prefersReducedMotion() {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
}

/* ------------------------------------------------------------- avisos --- */

const push = {
  supported: typeof window.PushManager !== "undefined" && "serviceWorker" in navigator,
  subscription: null,
  key: null,
  busy: false,
};

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) output[index] = raw.charCodeAt(index);
  return output;
}

function pushFollowPayload() {
  return {
    teams: state.favs.teams,
    leagues: state.favs.leagues.map((entry) => entry.name),
    matches: [],
    tz: TZ,
  };
}

async function refreshPushState() {
  if (!els.pushState) return;
  if (!push.supported) {
    els.pushToggle.disabled = true;
    els.pushToggle.textContent = "Indisponível neste navegador";
    els.pushState.textContent = "Este navegador não tem suporte a notificações push. No Android, instale o app pela tela inicial para habilitar.";
    return;
  }
  try {
    const [keyResponse, registration] = await Promise.all([
      fetch("/api/push/key", { headers: { Accept: "application/json" } }).then((response) => response.json()),
      navigator.serviceWorker.ready,
    ]);
    push.key = keyResponse.key || null;
    push.subscription = await registration.pushManager.getSubscription();
  } catch {
    push.key = null;
    push.subscription = null;
  }

  const hasFavs = state.favs.teams.length + state.favs.leagues.length > 0;
  const on = Boolean(push.subscription);
  els.pushToggle.disabled = !push.key || (!on && Notification.permission === "denied") || (!on && !hasFavs);
  els.pushToggle.classList.toggle("is-on", on);
  els.pushToggle.textContent = !push.key
    ? "Avisos indisponíveis no servidor"
    : on ? "Desativar avisos" : "Ativar avisos";
  els.pushToggle.hidden = false;
  els.pushTest.hidden = !on;
  if (!push.key) {
    els.pushState.textContent = "O servidor ainda não tem as chaves de push configuradas.";
  } else if (on) {
    const followed = state.favs.teams.length + state.favs.leagues.length;
    els.pushState.innerHTML = `Ativos neste aparelho. Você segue <b>${followed}</b> ${followed === 1 ? "time ou liga" : "times e ligas"} — um aviso chega a cada gol.`;
  } else if (Notification.permission === "denied") {
    els.pushState.textContent = "As notificações estão bloqueadas para este site. Libere nas permissões do navegador e volte aqui.";
  } else if (!hasFavs) {
    els.pushState.textContent = "Escolha pelo menos um time ou campeonato como favorito para receber avisos.";
  } else {
    els.pushState.textContent = "Avisos desligados. Ao ativar, este aparelho recebe uma notificação quando o placar de um favorito mudar.";
  }
}

async function syncPushFollows() {
  if (!push.subscription) return;
  try {
    await fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription: push.subscription.toJSON(), ...pushFollowPayload() }),
    });
  } catch {
    // sem rede agora: a próxima alteração de favoritos tenta de novo
  }
}

async function togglePush() {
  if (push.busy) return;
  push.busy = true;
  try {
    if (push.subscription) {
      const endpoint = push.subscription.endpoint;
      await push.subscription.unsubscribe().catch(() => {});
      push.subscription = null;
      await fetch("/api/push/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint }),
      }).catch(() => {});
      toast("Avisos de gol desativados.");
    } else {
      if (!push.key) throw new Error("Servidor sem chaves de push.");
      if (Notification.permission !== "granted") {
        const permission = await Notification.requestPermission();
        if (permission !== "granted") {
          toast("Permissão de notificação não concedida.");
          return;
        }
      }
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(push.key),
      });
      push.subscription = subscription;
      await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscription: subscription.toJSON(), ...pushFollowPayload() }),
      });
      toast("Avisos ativados. Você recebe quando o placar mudar.");
    }
  } catch (error) {
    toast(String(error?.message || "Não foi possível ativar os avisos."));
  } finally {
    push.busy = false;
    refreshPushState();
  }
}

async function sendPushTest() {
  if (!push.subscription) return;
  try {
    const response = await fetch("/api/push/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: push.subscription.endpoint }),
    });
    const data = await response.json().catch(() => ({}));
    toast(response.ok ? "Aviso de teste enviado." : data.error || "Falha ao enviar o teste.");
  } catch {
    toast("Falha ao enviar o teste.");
  }
}


function relativeUpdate() {
  if (!state.updatedAt) {
    els.updateLabel.textContent = "aguardando dados";
    els.refreshLabel.textContent = "Atualizar";
    return;
  }
  const seconds = Math.max(0, Math.round((Date.now() - state.updatedAt) / 1000));
  const text = seconds < 10 ? "agora mesmo"
    : seconds < 60 ? `há ${seconds}s`
    : `há ${Math.round(seconds / 60)} min`;
  els.updateLabel.textContent = `atualizado ${text}`;
  els.refreshLabel.textContent = seconds < 30 ? "Atualizado" : "Atualizar";
}

/* --------------------------------------------------------- data fetch --- */

function daySignature(data) {
  const totals = data?.totals || {};
  const parts = [totals.matches, totals.live, totals.scheduled, totals.finished];
  for (const match of data?.matches || []) {
    parts.push(`${match.id}${match.state}${match.home.score ?? ""}${match.away.score ?? ""}${match.statusText || ""}`);
  }
  return parts.join("|");
}

/* Sem servidor, o app abre com a última leitura salva em vez de erro. */
const SNAP_PREFIX = "placar.day.v1.";
const SNAP_MAX = 6;

function saveSnapshot(date, data) {
  if (!data?.matches) return;
  try {
    const payload = JSON.stringify({ at: Date.now(), data });
    // Um dia inteiro (600+ jogos) passa de 300 KB: guarda poucos dias.
    if (payload.length > 1_200_000) return;
    localStorage.setItem(SNAP_PREFIX + date, payload);
    const keys = Object.keys(localStorage).filter((key) => key.startsWith(SNAP_PREFIX));
    if (keys.length > SNAP_MAX) {
      const ages = keys.map((key) => {
        try {
          return [key, JSON.parse(localStorage.getItem(key) || "{}").at || 0];
        } catch {
          return [key, 0];
        }
      });
      ages.sort((a, b) => a[1] - b[1]);
      for (const [key] of ages.slice(0, keys.length - SNAP_MAX)) localStorage.removeItem(key);
    }
  } catch {
    // cota cheia ou modo privado: segue sem snapshot
  }
}

function readSnapshot(date) {
  try {
    const raw = localStorage.getItem(SNAP_PREFIX + date);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.data?.matches) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function load({ silent = false } = {}) {
  const id = ++state.requestId;
  if (!silent) {
    state.loading = true;
    render();
  }
  els.refresh.classList.add("is-busy");

  try {
    const url = `/api/day?date=${encodeURIComponent(state.date)}&tz=${encodeURIComponent(TZ)}`;
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.error || `HTTP ${response.status}`);
    }
    const fromCache = response.headers.get("x-placar-offline") === "1";
    const data = await response.json();
    if (id !== state.requestId) return;

    const scrollY = window.scrollY;
    const sig = daySignature(data);
    // Nada mudou e o usuário está só olhando: evita remontar 600 linhas.
    if (silent && state.data && sig === state.sig) {
      state.updatedAt = Date.now();
      const wasOffline = Boolean(state.offline);
      state.offline = fromCache ? (state.offline || Date.now()) : null;
      state.loading = false;
      if (wasOffline !== Boolean(state.offline)) renderNotice();
      if (state.view === "match") {
        const match = findMatchById(state.matchId);
        if (match && match.state === "in") loadMatch({ silent: true });
      }
      return;
    }

    state.data = data;
    state.sig = sig;
    state.error = null;
    state.offline = fromCache ? Date.now() : null;
    if (!fromCache) saveSnapshot(state.date, data);
    state.updatedAt = Date.now();
    state.loading = false;
    render();
    if (silent) {
      window.scrollTo({ top: scrollY });
      if (state.view === "match") {
        const match = findMatchById(state.matchId);
        if (match && match.state === "in") loadMatch({ silent: true });
      }
    }
  } catch (error) {
    if (id !== state.requestId) return;
    state.loading = false;
    if (state.data) {
      state.offline = state.offline || Date.now();
      toast("Não foi possível atualizar agora. Mostrando a última leitura.");
      render();
    } else {
      // Servidor fora do ar: abre com o último dia salvo em vez de erro.
      const snapshot = readSnapshot(state.date);
      if (snapshot) {
        state.data = snapshot.data;
        state.sig = null;
        state.error = null;
        state.offline = snapshot.at;
        render();
        toast("Sem conexão com o servidor. Mostrando a última leitura salva.");
      } else {
        state.error = String(error?.message || error);
        render();
        try {
          window.PlacarNative?.pageFailed?.("Sem conexão com o servidor. Verifique a internet ou o endereço no botão de engrenagem.");
        } catch {
          // fora do APK
        }
      }
    }
  } finally {
    if (id === state.requestId) els.refresh.classList.remove("is-busy");
    relativeUpdate();
  }
}

/* ------------------------------------------------------------- render --- */

function render() {
  const leagueMode = state.view === "league";
  const matchMode = state.view === "match";
  const liveMode = state.view === "live";
  const teamMode = state.view === "team";
  const dayMode = !leagueMode && !matchMode && !liveMode && !teamMode;

  els.layout.hidden = !dayMode;
  els.subbar.hidden = !dayMode;
  els.leagueView.hidden = !leagueMode;
  if (els.matchView) els.matchView.hidden = !matchMode;
  if (els.liveView) els.liveView.hidden = !liveMode;
  if (els.teamView) els.teamView.hidden = !teamMode;

  renderDays();

  if (matchMode) {
    // O vídeo aberto vive na camada de cinema e não é remontado pelo relógio
    // da partida; o resumo só é atualizado quando o cinema está fechado.
    if (els.cinema && !els.cinema.hidden) {
      // mantém o player intacto
    } else {
      renderMatch();
    }
  } else if (leagueMode) {
    renderLeague();
  } else if (liveMode) {
    renderLive();
  } else if (teamMode) {
    renderTeam();
  } else {
    renderHeading();
    renderChips();
    renderSidebar();
    renderBoard();
    renderLeagueFilterButton();
  }

  renderNotice();
  renderFavUi();
  renderSearchPanel();
  els.tzLabel.textContent = tzName();
  syncTopbarHeight();
  syncTitle();
  relativeUpdate();
  if (state.data) queueNativeReady();
}

/* O APK mostra "Conectando…" até a página avisar que desenhou os jogos. */
let nativeReadyTimer = 0;
function queueNativeReady() {
  if (nativeReadyTimer) return;
  nativeReadyTimer = setTimeout(() => {
    nativeReadyTimer = 0;
    try {
      window.PlacarNative?.pageReady?.();
    } catch {
      // fora do APK: sem ponte nativa
    }
  }, 60);
}

function syncTitle() {
  if (state.view === "match") {
    const match = findMatchById(state.matchId);
    document.title = match ? `${match.home.name} x ${match.away.name} — Placar` : "Partida — Placar";
    return;
  }
  if (state.view === "league") {
    const league = leagueByKey(state.leagueKey);
    const name = league?.name || state.leagueData?.comp?.name;
    document.title = name ? `${name} — Placar` : "Competição — Placar";
    return;
  }
  if (state.view === "live") {
    document.title = "Ao vivo agora — Placar";
    return;
  }
  if (state.view === "team") {
    document.title = state.teamName ? `${state.teamName} — Placar` : "Time — Placar";
    return;
  }
  document.title = "Placar — jogos do dia";
}

function renderDays() {
  const today = todayKey();
  let start = shiftKey(today, -7);
  let end = shiftKey(today, 7);
  if (state.date < start) start = shiftKey(state.date, -3);
  if (state.date > end) end = shiftKey(state.date, 3);

  const keys = [];
  for (let key = start; key <= end; key = shiftKey(key, 1)) keys.push(key);

  els.days.innerHTML = keys.map((key) => `
    <button class="day ${key === state.date ? "is-active" : ""} ${key === today ? "is-today" : ""}"
            role="tab" aria-selected="${key === state.date}"
            data-date="${key}" title="${esc(longDate(key))}">
      <span class="dow">${shortWeekday(key)}</span>
      <span class="dnum">${key.slice(8, 10)}</span>
    </button>
  `).join("");

  if (els.days.querySelector(".day.is-active")) {
    centerActiveDay();
    requestAnimationFrame(centerActiveDay);
  }
}

function centerActiveDay() {
  const active = els.days.querySelector(".day.is-active");
  if (!active) return;
  const target = active.offsetLeft - els.days.clientWidth / 2 + active.offsetWidth / 2;
  els.days.scrollLeft = Math.max(0, target);
}

function renderHeading() {
  const today = todayKey();
  const map = {
    [today]: "Hoje",
    [shiftKey(today, -1)]: "Ontem",
    [shiftKey(today, 1)]: "Amanhã",
  };
  const prefix = map[state.date];
  const long = prefix
    ? longDate(state.date).charAt(0).toLowerCase() + longDate(state.date).slice(1)
    : longDate(state.date);
  els.title.innerHTML = prefix
    ? `${prefix} <span class="soft">·</span> ${esc(long)}`
    : esc(long);

  if (state.loading && !state.data) {
    els.meta.textContent = "Carregando jogos…";
    return;
  }
  if (!state.data) {
    els.meta.textContent = "Não foi possível carregar os jogos.";
    return;
  }
  const t = state.data.totals;
  const parts = [`${t.matches} ${t.matches === 1 ? "jogo" : "jogos"}`];
  if (t.live) parts.push(`${t.live} ao vivo`);
  parts.push(`${t.leagues} ${t.leagues === 1 ? "campeonato" : "campeonatos"}`);
  els.meta.textContent = parts.join(" · ");

  if (els.liveJump) {
    els.liveJump.hidden = !t.live;
    els.liveJump.innerHTML = `<i></i>${t.live} ${t.live === 1 ? "jogo ao vivo" : "jogos ao vivo"} · ver tela`;
  }
}

function renderChips() {
  const totals = state.data?.totals || { matches: 0, live: 0, scheduled: 0, finished: 0 };
  const set = (id, value) => { document.getElementById(id).textContent = value; };
  set("cAll", totals.matches);
  set("cLive", totals.live);
  set("cPre", totals.scheduled);
  set("cPost", totals.finished);
  set("cFav", favCount());

  els.chips.querySelectorAll(".chip").forEach((chip) => {
    chip.classList.toggle("is-active", chip.dataset.filter === state.filter);
  });
}

function renderSidebar() {
  const data = state.data;
  const layout = document.querySelector(".layout");
  const leagues = visibleLeagues();
  const empty = !data || leagues.length === 0;
  els.sidebar.hidden = empty;
  layout.classList.toggle("is-solo", empty);
  if (empty) {
    els.sidebar.innerHTML = "";
    return;
  }

  const rows = leagues.map((league) => `
    <button class="sitem ${state.league === league.key ? "is-active" : ""}" data-league="${esc(league.key)}">
      ${leagueIcon(league)}
      <span class="lname">${esc(league.name)}</span>
      <span class="count ${league.live ? "is-live" : ""}">${league.live ? `${league.live} ao vivo` : league.count}</span>
      <span class="sgo" data-open="${esc(league.key)}" title="Abrir classificação e jogos">↗</span>
    </button>
  `).join("");

  const matches = leagues.reduce((sum, league) => sum + league.count, 0);

  els.sidebar.innerHTML = `
    <div class="side-head"><span>Campeonatos</span><span>${leagues.length}</span></div>
    <button class="sitem ${state.league === null ? "is-active" : ""}" data-league="">
      <span class="flag mono all">≡</span>
      <span class="lname">Todos os jogos</span>
      <span class="count">${matches}</span>
    </button>
    ${rows}
  `;
}

function matchHtml(match, options = {}) {
  const live = match.state === "in";
  const post = match.state === "post";

  const clock = live
    ? `<span class="mtime">${esc(match.statusText || "AO VIVO")}</span><span class="pulse"></span>`
    : `${options.dateLabel ? `<span class="mdate">${esc(options.dateLabel)}</span>` : ""}<span class="mtime">${esc(match.statusText || match.time)}</span>`;

  const scoreCell = (team) => {
    if (match.state === "pre") return `<span class="dim">–</span>`;
    const value = team.score === null ? "–" : team.score;
    const pens = team.pens !== null ? `<em>(${team.pens})</em>` : "";
    return `<span>${value}${pens}</span>`;
  };

  const teamRow = (team) => `
    <div class="mteam ${post && team.winner ? "win" : ""}">
      <span class="badge ${team.logo ? "has-img" : ""}" data-i="${esc(team.short)}">${team.logo ? `<img src="${esc(crest(team.logo))}" alt="" loading="lazy" onerror="this.remove()">` : ""}</span>
      <span class="tname">${esc(team.name)}</span>
    </div>`;

  return `
  <article class="match ${live ? "is-live" : ""} ${post ? "is-post" : ""}" data-id="${esc(match.id)}">
    <button class="mrow" type="button">
      <div class="mclock">${clock}</div>
      <div class="mteams">${teamRow(match.home)}${teamRow(match.away)}</div>
      <div class="mscore">${scoreCell(match.home)}${scoreCell(match.away)}</div>
    </button>
  </article>`;
}

/* ----------------------------------------------------- tela da partida --- */

function sideTeam(match, side) {
  return side === "away" ? match.away : match.home;
}

function lastName(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return parts[0] || "—";
  return parts[parts.length - 1];
}

function shortTeamLabel(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  const suffixes = new Set(["fc", "cf", "sc", "ac", "afc", "cd", "club", "de", "do", "da", "dos", "das", "ec", "ca", "sad", "ssc", "us", "as"]);
  while (parts.length > 1 && suffixes.has(String(parts[parts.length - 1]).toLowerCase())) parts.pop();
  if (parts.length <= 1) return parts[0] || "-";
  return parts[parts.length - 1];
}

// Nome do time no cabeçalho da partida: quanto maior o nome, menor a fonte,
// para caber inteiro em telas estreitas em vez de virar reticências.
function teamNameClass(name) {
  const len = String(name || "").trim().length;
  if (len >= 26) return "n-lg";
  if (len >= 19) return "n-md";
  if (len >= 13) return "n-sm";
  return "";
}

function plainName(name) {
  return String(name || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
}

function yearOf(iso) {
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? String(date.getFullYear()) : "";
}
// Enquadramento do retrato no ícone. A proporção vem do servidor: foto de
// corpo inteiro precisa de zoom no topo, busto já está pronto.
function playerCrop(player) {
  const ratio = Number(player?.photoRatio);
  if (!Number.isFinite(ratio) || ratio <= 0) return "bust";
  if (ratio >= 1.65) return "full";
  if (ratio >= 1.22) return "half";
  return "bust";
}

function playerAvatar(player, extraClass = "") {
  if (player?.photo) {
    return `<span class="pav has-img ${extraClass}"><img data-crop="${playerCrop(player)}" src="${esc(player.photo)}" alt="" loading="lazy" onerror="this.remove()"></span>`;
  }
  return `<span class="pav ${extraClass}" aria-hidden="true">${esc(initialsOf(player?.name || ""))}</span>`;
}

function goalsList(match, goals) {
  if (!goals.length) {
    return `<p class="dmsg">${match.state === "pre" ? "A partida ainda não começou." : "Nenhum gol registrado nesta partida."}</p>`;
  }
  return `<ul class="goals">
    ${goals.map((goal) => {
      const team = sideTeam(match, goal.side);
      const tag = goal.type === "pen" ? "pênalti" : goal.type === "own" ? "contra" : null;
      const score = Array.isArray(goal.score) ? goal.score.join("–") : "";
      return `<li class="goal">
        <span class="gmin">${esc(goal.minute || "")}</span>
        <span class="gside" title="${esc(team.name)}">${esc(team.short)}</span>
        <span class="gwho">
          <b>${esc(goal.player)}</b>${tag ? `<em>(${tag})</em>` : ""}
          ${goal.assist ? `<small>assist. ${esc(goal.assist)}</small>` : ""}
        </span>
        <span class="gsc">${esc(score)}</span>
      </li>`;
    }).join("")}
  </ul>`;
}

function cardMark(type) {
  if (type === "yellow") return `<i class="card y" aria-label="amarelo"></i>`;
  if (type === "yellow-red") return `<i class="card yr" aria-label="segundo amarelo"></i>`;
  return `<i class="card r" aria-label="vermelho"></i>`;
}

function cardsList(match, cards) {
  if (!cards.length) return `<p class="dmsg">Nenhum cartão registrado.</p>`;
  return `<ul class="cards">
    ${cards.map((card) => {
      const team = sideTeam(match, card.side);
      return `<li class="cardrow">
        <span class="gmin">${esc(card.minute || "")}</span>
        ${cardMark(card.type)}
        <span class="gwho"><b>${esc(card.player)}</b><small>${esc(team.name)}</small></span>
      </li>`;
    }).join("")}
  </ul>`;
}

function subsList(match, subs) {
  if (!subs.length) return `<p class="dmsg">Nenhuma substituição registrada.</p>`;
  return `<ul class="subs">
    ${subs.map((sub) => {
      const team = sideTeam(match, sub.side);
      return `<li>
        <span class="smin">${esc(sub.minute || "")}</span>
        <span class="sside">${esc(team.short)}</span>
        <span class="sin">↑ ${esc(sub.in?.name || "—")}</span>
        <span class="sout">↓ ${esc(sub.out?.name || "—")}</span>
      </li>`;
    }).join("")}
  </ul>`;
}

function matchFacts(match) {
  return `<div class="mfacts">
    <div class="det"><span>Competição</span><b>${esc(match.leagueName)}</b></div>
    <div class="det"><span>País</span><b>${esc(match.country || "—")}</b></div>
    <div class="det"><span>${match.round && /^\d+$/.test(match.round) ? "Rodada" : "Fase"}</span><b>${esc(match.round || "—")}</b></div>
    <div class="det"><span>Início</span><b>${esc(fullDateTime(match.kickoff))}</b></div>
  </div>`;
}

function leagueMetaFor(match) {
  return state.data?.leagues?.find((league) => league.key === match.leagueKey) || null;
}

function openMatch(id, options = {}) {
  const match = findMatchById(id);
  if (!match) {
    toast("Partida indisponível agora.");
    return;
  }

  state.matchId = id;
  state.matchFrom = state.view === "league" ? "league" : state.view === "team" ? "team" : "day";
  state.matchTab = "summary";
  state.matchError = null;
  state.matchLeague = null;
  state.matchLeagueError = null;
  state.matchLeagueLoading = false;
  state.matchLeagueId = 0;
  state.matchLeague = null;
  state.h2h = null;
  state.h2hError = null;
  state.h2hExpanded = null;

  const cached = state.details.get(id);
  state.matchData = cached?.status === "ready" ? cached.data : null;
  state.matchLoading = !state.matchData;
  state.view = "match";
  render();
  window.scrollTo({ top: 0 });
  if (!options.replace) pushView({ tag: "match", id });
  if (!state.matchData) loadMatch();
  else if (match.state === "in") loadMatch({ silent: true });
}

async function openMatchByUrl(id) {
  const inDay = findMatchById(id);
  if (inDay) {
    openMatch(id, { replace: true });
    return;
  }
  try {
    const response = await fetch(`/api/event?id=${encodeURIComponent(id)}`, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error("Partida não encontrada.");
    const match = await response.json();
    state.deepMatch = match;
    openMatch(id, { replace: true });
  } catch {
    toast("Essa partida não está mais no arquivo.");
    replaceDayUrl();
    state.view = "day";
    render();
  }
}

function closeMatchNow() {
  stopVideo();
  viewPushed = false;
  state.view = state.matchFrom === "league" && state.leagueData ? "league"
    : state.matchFrom === "team" && state.team ? "team" : "day";
  state.matchId = null;
  state.matchData = null;
  state.matchError = null;
  state.matchLoading = false;
  state.matchRequestId += 1;
  if (state.view === "day") replaceDayUrl();
  render();
  window.scrollTo({ top: 0 });
}

function closeMatch() {
  if (viewPushed && history.state?.tag) {
    history.back();
    return;
  }
  closeMatchNow();
}

function restoreMatch(entry) {
  const match = findMatchById(entry.id);
  if (!match) {
    closeMatchNow();
    return;
  }
  state.matchId = entry.id;
  state.matchTab = entry.tab || "summary";
  state.matchFrom = state.matchFrom || "day";
  state.view = "match";
  viewPushed = true;
  const cached = state.details.get(entry.id);
  state.matchData = cached?.status === "ready" ? cached.data : null;
  state.matchLoading = !state.matchData;
  state.matchError = null;
  render();
  if (!state.matchData) loadMatch();
}

// Só volta pelo histórico se a tela atual foi aberta por esta sessão.
// Depois de um reload o histórico ainda guarda o estado antigo, sem entrada
// anterior para voltar; nesse caso o fechamento é direto.
let viewPushed = false;

function pushView(entry) {
  try {
    const url = urlFor(entry);
    history.pushState(entry, "", url);
    viewPushed = true;
  } catch {
    // WebView ou navegador sem suporte: navegação interna segue sem histórico.
  }
}

async function loadMatch({ silent = false } = {}) {
  const id = state.matchId;
  if (!id) return;
  const scrollY = window.scrollY;
  const requestId = ++state.matchRequestId;
  if (!silent) {
    state.matchLoading = true;
    renderMatch();
  }

  try {
    const response = await fetch(`/api/match?id=${encodeURIComponent(id)}`, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (requestId !== state.matchRequestId || state.matchId !== id) return;
    state.matchData = data;
    state.matchError = null;
    state.details.set(id, { status: "ready", data });
  } catch (error) {
    if (requestId !== state.matchRequestId) return;
    if (!state.matchData) state.matchError = String(error?.message || error);
  } finally {
    if (requestId === state.matchRequestId) {
      state.matchLoading = false;
      renderMatch();
      if (silent && scrollY > 0) window.scrollTo({ top: scrollY });
    }
  }
}

function ensureMatchLeague() {
  const match = findMatchById(state.matchId);
  if (!match || state.matchLeague || state.matchLeagueLoading) return;
  const compId = leagueMetaFor(match)?.compId
    || (state.leagueData && `ls:${state.leagueData.comp.stageId}` === match.leagueKey ? state.leagueData.comp.id : null)
    || state.teamComp
    || null;

  if (!compId) {
    state.matchLeagueError = "Classificação indisponível para esta competição.";
    return;
  }
  loadMatchLeague(compId);
}

async function loadMatchLeague(compId) {
  const requestId = ++state.matchLeagueId;
  state.matchLeagueLoading = true;
  state.matchLeagueError = null;
  renderMatch();

  try {
    const response = await fetch(`/api/league?comp=${encodeURIComponent(compId)}&tz=${encodeURIComponent(TZ)}`, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (requestId !== state.matchLeagueId) return;
    state.matchLeague = data;
  } catch (error) {
    if (requestId !== state.matchLeagueId) return;
    state.matchLeagueError = "Não foi possível carregar a classificação agora.";
  } finally {
    if (requestId === state.matchLeagueId) {
      state.matchLeagueLoading = false;
      renderMatch();
    }
  }
}

function matchProgress(match) {
  if (match.state === "post") return 100;
  if (match.state !== "in") return 0;
  const text = String(match.statusText || "");
  if (/INT|HT/i.test(text)) return 50;
  const minutes = text.match(/(\d{1,3})/);
  if (!minutes) return 56;
  return Math.min(96, Math.max(4, Math.round((Number(minutes[1]) / 90) * 100)));
}

function renderMatch() {
  if (!els.matchView) return;
  const match = findMatchById(state.matchId);

  if (!match) {
    els.matchView.innerHTML = `<div class="mwrap">
      <button class="lback" type="button" data-back="1">‹ Voltar aos jogos</button>
      <p class="dmsg">Partida não encontrada. Volte e abra de novo.</p>
    </div>`;
    return;
  }

  const data = state.matchData;
  const goals = Array.isArray(data?.goals) ? data.goals : [];
  const live = match.state === "in";
  const pre = match.state === "pre";
  const league = leagueMetaFor(match);
  const compId = league?.compId || state.leagueData?.comp?.id || null;

  const scoreText = pre
    ? `<span class="mhminus">–</span>`
    : `<span>${match.home.score ?? 0}</span><i>×</i><span>${match.away.score ?? 0}</span>`;

  const status = live
    ? `<span class="mhstatus live"><i></i>${esc(match.statusText || "Ao vivo")}</span>`
    : `<span class="mhstatus">${esc(pre ? (match.statusText || fullDateTime(match.kickoff)) : "Encerrado")}</span>`;

  const homeScorers = goals.filter((goal) => goal.side === "home");
  const awayScorers = goals.filter((goal) => goal.side === "away");
  const scorerRow = (list) => list.map((goal) => `<span title="${esc(goal.player)}">${esc(goal.minute || "")} ${esc(lastName(goal.player))}${goal.type === "pen" ? " (pên.)" : goal.type === "own" ? " (c.)" : ""}</span>`).join("");

  const tabs = [
    ["summary", "Resumo"],
    ["lineup", "Formação"],
    ["table", "Classificação"],
    ["stats", "Estatísticas"],
    ["h2h", "Confrontos"],
  ];

  const scoreSig = `${match.id}:${match.home.score}-${match.away.score}`;
  const scoreChanged = Boolean(
    state.lastScore && state.lastScore.id === match.id && state.lastScore.value !== scoreSig,
  );
  state.lastScore = { id: match.id, value: scoreSig };

  let body;
  if (state.matchError) {
    body = `<div class="mbody-inner"><div class="empty slim">
      <div class="ball">⚠️</div>
      <h2>Detalhes indisponíveis</h2>
      <p>${esc(state.matchError)}</p>
      <button type="button" data-mretry="1">Tentar de novo</button>
    </div></div>`;
  } else if (state.matchLoading && !data) {
    body = `<div class="mbody-inner"><div class="dloading"><span></span><span></span><span></span><span></span></div></div>`;
  } else if (state.matchTab === "lineup") {
    body = matchPitch(match, data);
  } else if (state.matchTab === "table") {
    body = matchTable(match);
  } else if (state.matchTab === "stats") {
    body = matchStats(match, data);
  } else if (state.matchTab === "h2h") {
    body = h2hHtml(match);
  } else {
    body = matchSummary(match, data);
  }

  const progress = pre ? "" : `
    <div class="mprogress ${live ? "is-live" : ""}" role="progressbar" aria-label="Tempo de jogo"
         aria-valuemin="0" aria-valuemax="100" aria-valuenow="${matchProgress(match)}">
      <i style="--p:${matchProgress(match)}%"></i>
    </div>`;

  const teamButton = (team, side, name) => `
    <button class="mht-btn" type="button" data-team="${esc(team.name)}" data-comp="${esc(compId || "")}"
            title="Abrir a página do ${esc(team.name)}">
      <span class="badge ${team.logo ? "has-img" : ""}" data-i="${esc(team.short)}">${team.logo ? `<img src="${esc(crest(team.logo))}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ""}</span>
      <b class="${teamNameClass(name)}">${esc(name)}</b>
    </button>
    ${favButton("team", team.name, team.name)}`;

  els.matchView.innerHTML = `<div class="mwrap" ${compStyle(match.leagueKey || compId || match.leagueName)}>
    <div class="msticky">
    <header class="mhead">
      <div class="mhead-top">
        <button class="lback" type="button" data-back="1">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"></path></svg>
          Voltar
        </button>
        ${league || match.leagueKey ? `<button class="mcomp" type="button" data-competition="${esc(match.leagueKey || `ls:${league?.stageId || ""}`)}">
          ${leagueIcon({ name: match.leagueName, logo: league?.logo || null }, 15)}
          <span>${esc(match.leagueName)}</span>
          <i>↗</i>
        </button>` : `<span class="mcomp">${leagueIcon({ name: match.leagueName, logo: null }, 15)}<span>${esc(match.leagueName)}</span></span>`}
      </div>

      <div class="mhead-score">
        <div class="mht">
          ${teamButton(match.home, "home", match.home.name)}
        </div>
        <div class="mhmid">
          <div class="mhdigits ${scoreChanged && !prefersReducedMotion() ? "is-changed" : ""}" role="status" aria-live="polite">${scoreText}</div>
          ${status}
        </div>
        <div class="mht right">
          ${teamButton(match.away, "away", match.away.name)}
        </div>
      </div>
      ${progress}

      ${goals.length ? `<div class="mscorers">
        <div class="mscorers-side">${scorerRow(homeScorers)}</div>
        <span class="mscorers-ball" aria-hidden="true">⚽</span>
        <div class="mscorers-side right">${scorerRow(awayScorers)}</div>
      </div>` : ""}
    </header>

    <nav class="mtabs" role="tablist" aria-label="Seções da partida">
      ${tabs.map(([key, label]) => `
        <button class="mtab ${state.matchTab === key ? "is-active" : ""}" type="button"
          role="tab" aria-selected="${state.matchTab === key}" data-mtab="${key}">${label}</button>`).join("")}
    </nav>
    </div>

    <div class="mbody">${body}</div>
  </div>`;

  const nav = els.matchView.querySelector(".mtabs");
  const activeTab = nav?.querySelector(".mtab.is-active");
  if (nav && activeTab) {
    nav.scrollLeft = activeTab.offsetLeft - nav.clientWidth / 2 + activeTab.offsetWidth / 2;
  }

  if (state.matchTab === "table") ensureMatchLeague();
  if (state.matchTab === "h2h") ensureH2H();
}

function matchSummary(match, data) {
  const goals = Array.isArray(data?.goals) ? data.goals : [];
  const cards = Array.isArray(data?.cards) ? data.cards : [];
  const subs = Array.isArray(data?.subs) ? data.subs : [];
  const lineups = data?.lineups || {};

  return `<div class="mbody-inner">
    ${videoSection(match, goals.length)}
    <section class="msec">
      <h3>Ficha da partida</h3>
      ${matchFacts(match)}
    </section>
    <section class="msec">
      <h3>Gols</h3>
      ${goalsList(match, goals)}
    </section>
    ${cards.length ? `<section class="msec"><h3>Cartões</h3>${cardsList(match, cards)}</section>` : ""}
    ${subs.length ? `<section class="msec"><h3>Substituições</h3>${subsList(match, subs)}</section>` : ""}
    ${!lineups.home && !lineups.away ? "" : `<p class="mhint">Escalação completa na aba <b>Formação</b>.</p>`}
  </div>`;
}

function pitchPositions(lineup, side, rows) {
  const maxRow = Math.max(1, rows.length);
  const span = maxRow > 1 ? 36 / (maxRow - 1) : 0;
  const list = [];
  rows.forEach((row, index) => {
    const y = side === "home" ? 90 - index * span : 10 + index * span;
    const count = row.length;
    const gap = count > 1 ? Math.min(24, 80 / (count - 1)) : 0;
    row.forEach((player, position) => {
      const x = count === 1 ? 50 : 50 + (position - (count - 1) / 2) * gap;
      list.push({ player, x, y });
    });
  });
  return list;
}

function pitchRows(lineup) {
  if (!lineup?.starters?.length) return [];
  const rows = new Map();
  for (const player of lineup.starters) {
    const [row, col] = String(player.grid || "1:1").split(":").map(Number);
    const r = Number.isFinite(row) ? row : 1;
    const c = Number.isFinite(col) ? col : 1;
    if (!rows.has(r)) rows.set(r, []);
    rows.get(r).push({ ...player, col: c });
  }
  return [...rows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, players]) => players.sort((a, b) => a.col - b.col));
}

function matchPitch(match, data) {
  const home = data?.lineups?.home;
  const away = data?.lineups?.away;

  if (!home && !away) {
    return `<div class="mbody-inner"><p class="dmsg">Escalação ainda não divulgada para esta partida.</p></div>`;
  }

  const homeRows = pitchRows(home);
  const awayRows = pitchRows(away);
  const homeNodes = pitchPositions(home, "home", homeRows);
  const awayNodes = pitchPositions(away, "away", awayRows);

  const node = (side, entry) => {
    const mark = entry.player.outMinute
      ? `<i class="pmark out">↓${esc(entry.player.outMinute)}</i>`
      : entry.player.inMinute
        ? `<i class="pmark in">↑${esc(entry.player.inMinute)}</i>`
        : "";
    return `<div class="pnode ${side}" role="button" tabindex="0" aria-label="Ficha de ${esc(entry.player.name)}"
      data-player="${esc(entry.player.name)}" data-side="${side}" data-number="${esc(entry.player.number ?? "")}"
      data-pos="${esc(entry.player.position || "")}" data-photo="${esc(entry.player.photo || "")}"
      data-ratio="${esc(entry.player.photoRatio ?? "")}" style="left:${entry.x.toFixed(1)}%;top:${entry.y.toFixed(1)}%">
      <span class="pavatar">
        ${playerAvatar(entry.player)}
        <b class="pnum">${esc(entry.player.number ?? "")}</b>
      </span>
      <span class="pname">${esc(lastName(entry.player.name))}</span>
      ${mark}
    </div>`;
  };

  const bench = (side) => {
    const lineup = side === "home" ? home : away;
    const team = sideTeam(match, side);
    if (!lineup) return "";
    return `<div class="bench">
      <h4>${esc(team.name)} · banco</h4>
      <ul class="lplayers">
        ${lineup.bench.map((player) => `<li class="lp" role="button" tabindex="0" aria-label="Ficha de ${esc(player.name)}"
          data-player="${esc(player.name)}" data-side="${side}" data-number="${esc(player.number ?? "")}"
          data-pos="${esc(player.position || "")}" data-photo="${esc(player.photo || "")}"
          data-ratio="${esc(player.photoRatio ?? "")}">
          <span class="lpav">${playerAvatar(player, "sm")}</span>
          <span class="lnum">${esc(player.number ?? "")}</span>
          <span class="lname">${esc(player.name)}</span>
          <span class="lpos">${esc(player.position || "")}</span>
          ${player.inMinute ? `<i class="mark-in">↑ ${esc(player.inMinute)}</i>` : ""}
        </li>`).join("")}
      </ul>
    </div>`;
  };

  return `<div class="mbody-inner">
    <div class="pitch-head">
      <span><b>${esc(match.home.name)}</b>${home?.formation ? ` <i>${esc(home.formation)}</i>` : ""}</span>
      <span class="pitch-legend">Escalação inicial</span>
      <span class="right"><b>${esc(match.away.name)}</b>${away?.formation ? ` <i>${esc(away.formation)}</i>` : ""}</span>
    </div>
    <div class="pitch">
      <span class="pline half"></span>
      <span class="pline circle"></span>
      <span class="pline box top"></span>
      <span class="pline box bottom"></span>
      ${homeNodes.map((entry) => node("home", entry)).join("")}
      ${awayNodes.map((entry) => node("away", entry)).join("")}
    </div>
    <div class="benches">
      ${bench("home")}
      ${bench("away")}
    </div>
  </div>`;
}

function matchTable(match) {
  if (state.matchLeagueError) {
    return `<div class="mbody-inner"><p class="dmsg">${esc(state.matchLeagueError)}</p></div>`;
  }
  if (state.matchLeagueLoading && !state.matchLeague) {
    return `<div class="mbody-inner"><div class="dloading"><span></span><span></span><span></span></div></div>`;
  }
  const data = state.matchLeague;
  if (!data?.table?.length) {
    return `<div class="mbody-inner"><p class="dmsg">Classificação indisponível para esta competição.</p></div>`;
  }

  const home = plainName(match.home.name);
  const away = plainName(match.away.name);
  const highlight = (row) => {
    const name = plainName(row.team.name);
    if (name === home || name === away) return "is-match";
    if (home.includes(name) || name.includes(home)) return "is-match";
    if (away.includes(name) || name.includes(away)) return "is-match";
    return "";
  };

  return `<div class="mbody-inner">
    <div class="mtable-head">
      <h3>${esc(data.comp.name)}</h3>
      <span>${esc(data.comp.country || "")}</span>
    </div>
    <div class="ltable-wrap">
      <table class="ltable compact">
        <thead>
          <tr>
            <th class="rank">#</th>
            <th class="team">Time</th>
            <th>J</th>
            <th class="opt">V</th>
            <th class="opt">E</th>
            <th class="opt">D</th>
            <th class="opt">SG</th>
            <th>Pts</th>
          </tr>
        </thead>
        <tbody>
          ${data.table.map((row) => `<tr class="${highlight(row)}">
            <td class="rank">${row.rank}</td>
            <td class="team">
              <span class="tbadge ${row.team.logo ? "" : "mono"}">${row.team.logo ? `<img src="${esc(crest(row.team.logo))}" alt="" loading="lazy">` : esc(initialsOf(row.team.name))}</span>
              <span class="tname">${esc(row.team.name)}</span>
            </td>
            <td>${row.played}</td>
            <td class="opt">${row.win}</td>
            <td class="opt">${row.draw}</td>
            <td class="opt">${row.loss}</td>
            <td class="opt">${row.diff > 0 ? "+" : ""}${row.diff}</td>
            <td class="pts">${row.points}</td>
          </tr>`).join("")}
        </tbody>
      </table>
    </div>
  </div>`;
}

function matchStats(match, data) {
  const stats = Array.isArray(data?.stats) ? data.stats : [];
  if (!stats.length) {
    return `<div class="mbody-inner"><div class="empty slim">
      <div class="ball">📊</div>
      <h2>Sem estatísticas</h2>
      <p>A fonte não publicou números desta partida.</p>
    </div></div>`;
  }

  return `<div class="mbody-inner">
    <div class="stat-teams">
      <span><b>${esc(match.home.short)}</b>${esc(match.home.name)}</span>
      <span class="right">${esc(match.away.name)}<b>${esc(match.away.short)}</b></span>
    </div>
    <div class="statlist">
      ${stats.map((stat) => {
        const total = stat.home + stat.away;
        const homePct = total ? (stat.home / total) * 100 : 50;
        const awayPct = total ? (stat.away / total) * 100 : 50;
        const format = (value) => stat.unit === "%" ? `${value}%` : stat.unit === "x" ? value.toFixed(2) : String(value);
        return `<div class="statrow">
          <div class="statline">
            <b>${format(stat.home)}</b>
            <span>${esc(stat.label)}</span>
            <b class="right">${format(stat.away)}</b>
          </div>
          <div class="statbar">
            <span class="home" style="width:${homePct.toFixed(1)}%"></span>
            <span class="away" style="width:${awayPct.toFixed(1)}%"></span>
          </div>
        </div>`;
      }).join("")}
    </div>
  </div>`;
}


function ensureH2H() {
  const match = findMatchById(state.matchId);
  if (!match || state.h2hLoading) return;
  if (state.h2h?.id === match.id) return;
  if (state.h2hError?.id === match.id) return;
  loadH2H(match);
}

async function loadH2H(match) {
  const requestId = ++state.h2hRequestId;
  const compId = leagueMetaFor(match)?.compId || state.leagueData?.comp?.id || state.teamComp || "";
  state.h2hLoading = true;
  state.h2hError = null;
  renderMatch();

  try {
    const url = `/api/h2h?home=${encodeURIComponent(match.home.name)}&away=${encodeURIComponent(match.away.name)}`
      + `&homeId=${encodeURIComponent(match.home.id || "")}&awayId=${encodeURIComponent(match.away.id || "")}`
      + `&comp=${encodeURIComponent(compId)}&tz=${encodeURIComponent(TZ)}`;
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (requestId !== state.h2hRequestId) return;
    state.h2h = { ...data, id: match.id };
  } catch {
    if (requestId !== state.h2hRequestId) return;
    state.h2hError = { id: match.id, message: "Não foi possível carregar os confrontos agora." };
  } finally {
    if (requestId === state.h2hRequestId) {
      state.h2hLoading = false;
      renderMatch();
    }
  }
}

function h2hDot(result) {
  const cls = result === "V" ? "w" : result === "D" ? "l" : "d";
  const label = result === "V" ? "Vitória" : result === "D" ? "Derrota" : "Empate";
  return `<i class="fdot ${cls}" title="${label}">${result}</i>`;
}

function h2hHtml(match) {
  if (state.h2hError?.id === match.id) {
    return `<div class="mbody-inner"><div class="empty slim">
      <div class="ball">⚠️</div>
      <h2>Confrontos indisponíveis</h2>
      <p>${esc(state.h2hError.message)}</p>
      <button type="button" data-h2h-retry="1">Tentar de novo</button>
    </div></div>`;
  }

  const data = state.h2h?.id === match.id ? state.h2h : null;
  if (!data) {
    return `<div class="mbody-inner"><div class="dloading"><span></span><span></span><span></span></div></div>`;
  }

  const totals = data.totals || {};
  const form = data.form || { home: [], away: [] };
  const matches = data.matches || [];
  const expanded = state.h2hExpanded === match.id;
  const visible = expanded ? matches : matches.slice(0, 8);
  const hidden = matches.length - visible.length;
  const average = totals.matches ? (totals.goals / totals.matches).toFixed(1).replace(".", ",") : "0";
  const span = data.span?.from && data.span?.to
    ? `${yearOf(data.span.from)}–${yearOf(data.span.to)}`
    : null;

  return `<div class="mbody-inner">
    <section class="msec">
      <h3>Retrospecto do confronto</h3>
      <div class="h2h-totals">
        <div class="h2h-total"><b>${totals.homeWins || 0}</b><span>${esc(shortTeamLabel(match.home.name))}</span></div>
        <div class="h2h-total"><b>${totals.draws || 0}</b><span>Empates</span></div>
        <div class="h2h-total"><b>${totals.awayWins || 0}</b><span>${esc(shortTeamLabel(match.away.name))}</span></div>
      </div>
      <p class="vnote">${totals.matches
        ? `${totals.matches} ${totals.matches === 1 ? "jogo" : "jogos"} no histórico${span ? ` · ${span}` : ""} · ${totals.goals || 0} gols · média de ${average} por jogo.`
        : "Ainda não há outro confronto entre eles no histórico."}</p>
      <div class="h2h-form">
        <div class="h2h-formrow">
          <b>${esc(match.home.name)}</b>
          <span class="tform">${form.home.length ? form.home.map((item) => h2hDot(item.result)).join("") : `<span class="dim">sem jogos</span>`}</span>
        </div>
        <div class="h2h-formrow">
          <b>${esc(match.away.name)}</b>
          <span class="tform">${form.away.length ? form.away.map((item) => h2hDot(item.result)).join("") : `<span class="dim">sem jogos</span>`}</span>
        </div>
      </div>
    </section>

    <section class="msec">
      <h3>${totals.matches > 1 ? "Todos os confrontos" : "Últimos encontros"}</h3>
      ${matches.length ? `<div class="h2h-list">
        ${visible.map((game) => `
          <button class="h2h-row" type="button" data-id="${esc(game.id)}" ${game.id === match.id ? `data-current="1"` : ""}>
            <time>${esc(matchDateLabel(game.kickoff))}</time>
            <span class="hn">${esc(game.home)}</span>
            <span class="hs">${game.homeScore ?? "–"}–${game.awayScore ?? "–"}</span>
            <span class="hn right">${esc(game.away)}</span>
            <span class="hleague">${esc(game.league || "")}${game.round ? ` · ${esc(roundLabel(String(game.round)))}` : ""}${game.id === match.id ? " · este jogo" : ""}</span>
          </button>`).join("")}
        ${hidden > 0 ? `<button class="h2h-more" type="button" data-h2h-more="1">Mostrar mais ${hidden} ${hidden === 1 ? "confronto" : "confrontos"}</button>` : ""}
      </div>` : `<p class="dmsg">Sem confrontos anteriores registrados.</p>`}
    </section>
  </div>`;
}

function safeVideo(video) {
  return !!video && /^[A-Za-z0-9_-]{11}$/.test(String(video.id || ""));
}

function videoSection(match, goalCount) {
  if (match.state !== "post" || !goalCount) return "";

  const entry = state.videos.get(match.id);

  if (!entry) {
    return `<section class="msec dvideo">
      <h3>Gols em vídeo</h3>
      <button class="vbtn" type="button" data-video="${esc(match.id)}">
        <span class="vplay" aria-hidden="true">▶</span>
        <span>Assistir aos gols</span>
        <small>os gols da partida, como aconteceram</small>
      </button>
    </section>`;
  }

  if (entry.status === "loading") {
    return `<section class="msec dvideo">
      <h3>Gols em vídeo</h3>
      <div class="vloading"><span></span><span></span></div>
    </section>`;
  }

  if (entry.status === "error") {
    return `<section class="msec dvideo">
      <h3>Gols em vídeo</h3>
      <p class="dmsg">Nenhum vídeo dos gols foi encontrado ainda. Tente de novo em instantes — a busca acontece aqui dentro.</p>
      <div class="vfallback">
        <button class="vbtn ghost" type="button" data-video="${esc(match.id)}">Tentar de novo</button>
      </div>
    </section>`;
  }

  const videos = entry.data.videos.filter(safeVideo);
  if (!videos.length) {
    return `<section class="msec dvideo">
      <h3>Gols em vídeo</h3>
      <p class="dmsg">Nenhum vídeo disponível para esta partida ainda.</p>
      <button class="vbtn ghost" type="button" data-video="${esc(match.id)}">Tentar de novo</button>
    </section>`;
  }
  const relatedOnly = Boolean(entry.data.related);

  const chosen = state.clip.get(match.id);
  if (!chosen) {
    return `<section class="msec dvideo">
      <h3>Gols em vídeo</h3>
      <button class="vbtn" type="button" data-video="${esc(match.id)}">
        <span class="vplay" aria-hidden="true">▶</span>
        <span>Assistir aos gols</span>
        <small>${relatedOnly ? "vídeos desta partida" : `${videos.some((video) => video.hd) ? "HD · " : ""}${videos.length} ${videos.length === 1 ? "vídeo" : "vídeos"}, os gols da partida`}</small>
      </button>
    </section>`;
  }

  const active = videos.find((video) => `${video.provider}:${video.id}` === chosen) || videos[0];
  if (!active) return "";
  const activeTags = [
    active.official ? `<b class="vtag gold">Oficial</b>` : "",
    relatedOnly ? `<b class="vtag elev">Desta partida</b>` : active.reupload ? `<b class="vtag elev">Reupload</b>` : "",
    active.hd ? `<b class="vtag hd">HD</b>` : "",
  ].join("");

  return `<section class="msec dvideo">
    <h3>Gols em vídeo</h3>
    <button class="vresume" type="button" data-video="${esc(match.id)}">
      <span class="vresume-thumb">
        <img src="${esc(active.thumb)}" alt="" loading="lazy">
        <i aria-hidden="true">▶</i>
      </span>
      <span class="vresume-text">
        <b>Continuar assistindo</b>
        <small>${esc(active.title)}</small>
        <span class="vresume-meta">${esc(active.channel || "Vídeo")}${active.duration ? ` · ${esc(active.duration)}` : ""}${viewsLabel(active.views) ? ` · ${esc(viewsLabel(active.views))}` : ""}</span>
        <span class="vtags">${activeTags}</span>
      </span>
    </button>
    <p class="vnote">O vídeo abre em tela cheia, com a lista completa ao lado — a tela inteira fica para os gols.</p>
  </section>`;
}

/** "1,2 mi de views", "49 mil", "7036". */
function viewsLabel(value) {
  if (!Number.isFinite(value) || value <= 0) return "";
  if (value >= 1e6) return `${(value / 1e6).toFixed(1).replace(".", ",")} mi de views`;
  if (value >= 1000) return `${Math.round(value / 1000)} mil views`;
  return `${value} views`;
}

// Pré-carrega o detalhe da partida assim que o dedo encosta no cartão (ou o
// mouse passa por cima): ao abrir, a tela já está pronta.
const prefetching = new Set();

function prefetchMatch(id) {
  if (!id || !/^\d+$/.test(String(id))) return;
  const cached = state.details.get(id);
  if (cached?.status === "ready" || cached?.status === "loading" || prefetching.has(id)) return;
  prefetching.add(id);
  fetch(`/api/match?id=${encodeURIComponent(id)}`, { headers: { Accept: "application/json" } })
    .then((response) => (response.ok ? response.json() : null))
    .then((data) => {
      if (data && !state.details.get(id)) state.details.set(id, { status: "ready", data });
    })
    .catch(() => {})
    .finally(() => prefetching.delete(id));
}

function prefetchFromEvent(event) {
  const target = event.target?.closest?.("[data-id]");
  if (target?.dataset.id) prefetchMatch(target.dataset.id);
}

document.addEventListener("pointerdown", prefetchFromEvent, { passive: true });
document.addEventListener("focusin", prefetchFromEvent);
document.addEventListener("pointerover", (event) => {
  if (event.pointerType === "mouse") prefetchFromEvent(event);
}, { passive: true });

function refreshMatchView() {
  if (state.view === "match") renderMatch();
}

/* ------------------------------------------------------ ficha do jogador --- */

// Ficha que abre ao tocar no jogador: dados da Wikipédia/Wikidata, carreira e
// conquistas. O retrato é o mesmo da escalação, mas em tamanho grande.
const POSITION_PT = {
  goalkeeper: "Goleiro",
  defender: "Zagueiro",
  "centre-back": "Zagueiro",
  "center-back": "Zagueiro",
  "full-back": "Lateral",
  "wing-back": "Ala",
  "defensive midfielder": "Volante",
  midfielder: "Meio-campista",
  "central midfielder": "Meio-campista",
  "attacking midfielder": "Meia-atacante",
  forward: "Atacante",
  striker: "Centroavante",
  winger: "Ponta",
  "right winger": "Ponta-direita",
  "left winger": "Ponta-esquerda",
  "right-back": "Lateral-direito",
  "right back": "Lateral-direito",
  "left-back": "Lateral-esquerdo",
  "left back": "Lateral-esquerdo",
  "right wing-back": "Ala-direita",
  "left wing-back": "Ala-esquerda",
  "centre-forward": "Centroavante",
  "centre forward": "Centroavante",
  "second striker": "Segundo atacante",
  sweeper: "Líbero",
};

const COUNTRY_PT = {
  brazil: "Brasil", spain: "Espanha", argentina: "Argentina", england: "Inglaterra",
  france: "França", germany: "Alemanha", italy: "Itália", portugal: "Portugal",
  netherlands: "Países Baixos", belgium: "Bélgica", croatia: "Croácia", uruguay: "Uruguai",
  colombia: "Colômbia", mexico: "México", "united states": "Estados Unidos", japan: "Japão",
  "south korea": "Coreia do Sul", morocco: "Marrocos", senegal: "Senegal", nigeria: "Nigéria",
  ghana: "Gana", cameroon: "Camarões", egypt: "Egito", algeria: "Argélia", serbia: "Sérvia",
  poland: "Polônia", switzerland: "Suíça", austria: "Áustria", denmark: "Dinamarca",
  sweden: "Suécia", norway: "Noruega", scotland: "Escócia", wales: "País de Gales",
  ireland: "Irlanda", turkey: "Turquia", greece: "Grécia", russia: "Rússia", ukraine: "Ucrânia",
  ecuador: "Equador", peru: "Peru", chile: "Chile", paraguay: "Paraguai", venezuela: "Venezuela",
  bolivia: "Bolívia",
};

function countryLabel(value) {
  const key = String(value || "").toLowerCase();
  return COUNTRY_PT[key] || value;
}

function positionLabel(value) {
  const list = Array.isArray(value) ? value : [value];
  const labels = [];
  for (const entry of list) {
    if (!entry) continue;
    for (const part of String(entry).split(",")) {
      const text = part.trim();
      if (!text) continue;
      const key = text.toLowerCase();
      const label = POSITION_PT[key]
        || Object.values(POSITION_PT).find((value) => value.toLowerCase() === key)
        || text;
      if (!labels.includes(label)) labels.push(label);
    }
  }
  return labels.join(" · ");
}

function birthLabel(birth) {
  if (!birth) return "";
  const parts = [];
  if (birth.date) {
    const [year, month, day] = String(birth.date).split("-");
    parts.push(day && month ? `${day}/${month}/${year}` : year);
  }
  if (birth.place) parts.push(birth.place);
  if (Number.isFinite(birth.age)) parts.push(`${birth.age} anos`);
  return parts.join(" · ");
}

const HONOUR_GROUP_PT = { orders: "Honrarias" };

function honourTeamLabel(team) {
  const key = String(team || "").toLowerCase();
  return HONOUR_GROUP_PT[key] || team;
}

function yearsLabel(from, to) {
  if (!from && !to) return "—";
  if (!from) return `até ${to}`;
  if (!to) return `${from}–hoje`;
  return from === to ? from : `${from}–${to}`;
}

function initialsAvatar(name) {
  return `<span class="phero-init" aria-hidden="true">${esc(initialsOf(name || ""))}</span>`;
}

function playerFacts(data, player) {
  const rows = [];
  const birth = birthLabel(data?.birth);
  if (birth) rows.push(["Nascimento", birth]);
  if (data?.height) rows.push(["Altura", data.height]);
  const position = positionLabel(data?.position);
  if (position) rows.push(["Posição", position]);
  const nationality = (data?.nationality || []).filter(Boolean);
  if (nationality.length) rows.push(["País", nationality.map(countryLabel).join(", ")]);
  if (player?.team) rows.push(["Clube na partida", player.team]);
  if (player?.number) rows.push(["Camisa", `#${player.number}`]);
  return rows;
}

function playerCareer(data) {
  const clubs = (data?.clubs || []).filter((club) => !club.national);
  const national = (data?.clubs || []).filter((club) => club.national);
  return { clubs, national };
}

// Sem artigo em português o texto vem em inglês; nesse caso o parágrafo é
// montado com os próprios dados, para a ficha continuar em português.
function capitalize(value) {
  const text = String(value || "");
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

function playerSummaryText(data) {
  const parts = [];
  const position = positionLabel(data?.position);
  if (position) parts.push(position);
  const nationality = (data?.nationality || []).map(countryLabel).filter(Boolean);
  if (nationality.length) parts.push(nationality.join(" / "));
  const age = data?.birth?.age;
  if (Number.isFinite(age)) parts.push(`${age} anos`);
  return parts.join(" · ") || "Jogador";
}

function renderPlayer() {
  const host = els.player;
  if (!host) return;
  const player = state.player;
  if (!player) {
    host.hidden = true;
    host.innerHTML = "";
    document.documentElement.classList.remove("player-open");
    return;
  }

  const data = player.data;
  const name = data?.name || player.name;
  const photo = data?.photo || player.photo || null;
  const description = player.status === "loading"
    ? "Carregando ficha…"
    : (data?.summaryLang === "pt" && data?.description && capitalize(data.description)) || playerSummaryText(data);
  const facts = playerFacts(data, player);
  const { clubs, national } = playerCareer(data);
  const honours = Array.isArray(data?.honours) ? data.honours : [];
  // A carreira é a linha do tempo de clubes; o texto só entra quando é o
  // resumo em português do artigo (nada de biografia em inglês).
  const bio = data?.summaryLang === "pt" && data.bio ? data.bio : null;
  const lastNow = clubs.reduce((index, club, position) => (club.to ? index : position), -1);

  let body = "";
  if (player.status === "loading") {
    body = `<div class="pload">
      <span></span><span></span><span></span><span></span>
    </div>`;
  } else if (player.status === "error") {
    body = `<div class="perror">
      <b>Ficha indisponível</b>
      <p>${esc(player.error || "Não foi possível carregar os dados deste jogador.")}</p>
      <button class="pbtn" type="button" data-player-retry="1">Tentar de novo</button>
    </div>`;
  } else {
    body = `
      ${facts.length ? `<section class="pcard">
        <h3>Ficha</h3>
        <dl class="pfacts">
          ${facts.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join("")}
        </dl>
      </section>` : ""}
      ${bio ? `<section class="pcard">
        <h3>Carreira</h3>
        <p class="pbio">${esc(bio)}</p>
      </section>` : ""}
      ${clubs.length ? `<section class="pcard">
        <h3>Clubes</h3>
        <ol class="ptime">
          ${clubs.map((club, index) => `<li class="${index === lastNow ? "now" : ""}">
            <span class="pyears">${esc(yearsLabel(club.from, club.to))}</span>
            <b>${esc(club.name)}</b>
          </li>`).join("")}
        </ol>
      </section>` : ""}
      ${national.length ? `<section class="pcard">
        <h3>Seleção</h3>
        <ul class="ptime nat">
          ${national.map((team) => `<li class="${team.to ? "" : "now"}">
            <span class="pyears">${esc(yearsLabel(team.from, team.to))}</span>
            <b>${esc(team.name)}</b>
          </li>`).join("")}
        </ul>
      </section>` : ""}
      ${honours.length ? `<section class="pcard">
        <h3>Conquistas</h3>
        <div class="phonours">
          ${honours.map((group) => `<div class="phonour">
            ${group.team ? `<b>${esc(honourTeamLabel(group.team))}</b>` : ""}
            <ul>${group.items.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>
          </div>`).join("")}
        </div>
      </section>` : ""}
      ${data?.source || data?.ptSource ? `<a class="psource" href="${esc(data.ptSource || data.source)}" target="_blank" rel="noreferrer noopener">Ver na Wikipédia</a>` : ""}
    `;
  }

  host.innerHTML = `<div class="pbackdrop" data-player-close="1"></div>
    <article class="psheet" role="dialog" aria-modal="true" aria-label="Ficha de ${esc(name)}" tabindex="-1">
      <button class="pclose" type="button" data-player-close="1" aria-label="Fechar ficha">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>
      </button>
      <header class="phero ${photo ? "has-photo" : ""}">
        ${photo ? `<img class="phero-img" src="${esc(photo)}" alt="" loading="eager">` : initialsAvatar(name)}
        <div class="phero-shade"></div>
        <div class="phero-id">
          <span class="pteam">${esc(player.team || "")}${player.number ? ` · #${esc(player.number)}` : ""}</span>
          <h2>${esc(name)}</h2>
          <p>${esc(description)}</p>
        </div>
      </header>
      <div class="pbody">${body}</div>
    </article>`;

  host.hidden = false;
  document.documentElement.classList.add("player-open");
}

async function openPlayer(info) {
  if (!info?.name) return;
  const match = findMatchById(state.matchId);
  state.player = {
    ...info,
    team: info.side && match ? sideTeam(match, info.side).name : null,
    status: "loading",
    data: null,
    error: null,
  };
  state.playerRequest += 1;
  const token = state.playerRequest;
  if (history.state?.tag !== "player") {
    history.pushState({ tag: "player", name: info.name }, "", location.pathname + location.search);
  }
  renderPlayer();
  els.player?.querySelector(".psheet")?.focus({ preventScroll: true });
  await loadPlayer(token);
}

async function loadPlayer(token) {
  const player = state.player;
  if (!player) return;
  try {
    const response = await fetch(`/api/player?name=${encodeURIComponent(player.name)}`, { headers: { Accept: "application/json" } });
    const data = await response.json().catch(() => null);
    if (state.playerRequest !== token || !state.player) return;
    if (!response.ok) throw new Error(data?.detail || data?.error || "Ficha indisponível.");
    state.player = { ...state.player, status: "ready", data };
  } catch (error) {
    if (state.playerRequest !== token || !state.player) return;
    state.player = { ...state.player, status: "error", error: String(error?.message || error) };
  }
  renderPlayer();
}

function closePlayerNow() {
  state.player = null;
  state.playerRequest += 1;
  if (els.player) {
    els.player.hidden = true;
    els.player.innerHTML = "";
  }
  document.documentElement.classList.remove("player-open");
  if (history.state?.tag === "player") {
    history.replaceState({ ...(history.state || {}), tag: "match", matchId: state.matchId }, "", location.pathname + location.search);
  }
}

function closePlayer() {
  if (!state.player) return;
  if (history.state?.tag === "player") {
    history.back();
    return;
  }
  closePlayerNow();
}

/* --------------------------------------------------------- modo cinema --- */

// URL do player dentro do app. enablejsapi é o que deixa o YouTube avisar
// quando o canal bloqueia a reprodução incorporada — sem isso o iframe fica
// parado no "assistir no YouTube" e o usuário sai do app sem saber por quê.
function playerUrl(video) {
  const raw = video.embed || `https://www.youtube.com/embed/${video.id}?rel=0&modestbranding=1&playsinline=1`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  const params = [["autoplay", "1"], ["enablejsapi", "1"], ["origin", location.origin]];
  for (const [key, value] of params) {
    if (!url.searchParams.has(key)) url.searchParams.set(key, value);
  }
  return url.toString();
}

// O player manda onError 101/150 quando o dono do vídeo proíbe o embed e
// 100/2/5 quando o clipe saiu do ar. Nesses casos o app se ajusta sozinho.
function handleYouTubeMessage(event) {
  if (!state.cinema || !/^https:\/\/(www\.)?youtube(-nocookie)?\.com$/.test(event.origin || "")) return;
  let data;
  try {
    data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
  } catch {
    return;
  }
  if (!data || data.event !== "onError") return;
  const info = Number(data.info);
  if (![101, 150, 100, 2, 5].includes(info)) return;
  const entry = state.videos.get(state.cinema);
  const list = entry?.data?.videos;
  if (!Array.isArray(list) || !list.length) return;
  const chosen = state.clip.get(state.cinema);
  const active = list.find((video) => `${video.provider}:${video.id}` === chosen) || list[0];
  if (!active) return;
  if (info === 101 || info === 150) {
    active.external = true;
  } else {
    entry.data.videos = list.filter((video) => video !== active);
    state.clip.delete(state.cinema);
  }
  renderCinema();
}

// Handshake com o player: sem esse "listening" o YouTube não manda evento.
function listenYouTubeFrame() {
  const frame = els.cinema?.querySelector(".cinema-player iframe");
  if (!frame) return;
  const ping = () => {
    try {
      frame.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: "placar", channel: "widget" }), "*");
    } catch {
      // iframe já foi removido
    }
  };
  [300, 1000, 2200, 4000].forEach((ms) => setTimeout(ping, ms));
}

// A partida inteira também precisa caber quando o vídeo está no ar. Em vez
// de manter o player no meio da rolagem, ele vai para uma camada fixa que
// ocupa a tela: vídeo grande, lista ao lado (ou abaixo) e nada mais rolando.
function cinemaVideos(matchId) {
  const entry = state.videos.get(matchId);
  if (entry?.status !== "ready") return [];
  return entry.data.videos.filter(safeVideo);
}

function renderCinema() {
  const host = els.cinema;
  if (!host) return;
  const match = state.cinema ? findMatchById(state.cinema) : null;
  const videos = match ? cinemaVideos(match.id) : [];
  if (!match || !videos.length) {
    closeCinemaNow();
    return;
  }

  const chosen = state.clip.get(match.id);
  const active = videos.find((video) => `${video.provider}:${video.id}` === chosen) || videos[0];
  // O toque em "Assistir aos gols" é o gesto que o navegador exige: com
  // autoplay o clipe já começa dentro do app, sem um segundo clique.
  const source = playerUrl(active);
  const external = active.external === true;
  const activeTags = [
    active.official ? `<b class="vtag gold">Oficial</b>` : "",
    active.reupload ? `<b class="vtag elev">Reupload</b>` : "",
    active.external ? `<b class="vtag elev">YouTube</b>` : "",
    active.hd ? `<b class="vtag hd">HD</b>` : "",
  ].join("");
  const score = match.state === "pre"
    ? "×"
    : `${match.home.score ?? 0} × ${match.away.score ?? 0}`;

  host.innerHTML = `<div class="cinema-shell">
    <header class="cinema-head">
      <button class="cinema-back" type="button" data-cinema-close="1">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"></path></svg>
        <span>Voltar</span>
      </button>
      <div class="cinema-id">
        <b>${esc(match.home.name)} <span class="cinema-score">${esc(score)}</span> ${esc(match.away.name)}</b>
        <small>${esc(match.leagueName)}${match.round ? ` · ${esc(roundLabel(String(match.round)))}` : ""} · gols em vídeo</small>
      </div>
      <button class="cinema-full" type="button" data-cinema-full="1">Tela cheia</button>
    </header>

    <div class="cinema-stage">
      <div class="cinema-player">
        ${external
          ? `<div class="cembed-off">
              <img src="${esc(active.thumb)}" alt="" loading="lazy">
              <div class="cembed-msg">
                <b>Este clipe só roda no YouTube</b>
                <p>O canal desativou a reprodução incorporada. Escolha outro vídeo da lista — os demais tocam aqui dentro.</p>
                <a class="vbtn" href="${esc(active.url)}" target="_blank" rel="noreferrer noopener">Abrir este clipe no YouTube</a>
              </div>
            </div>`
          : `<iframe src="${esc(source)}" title="${esc(active.title)}" loading="eager"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>`}
      </div>
    </div>

    <aside class="cinema-side">
      <div class="cinema-meta">
        <div>
          <b>${esc(active.title)}</b>
          <span class="vtags">${activeTags}</span>
          <span>${esc(active.channel || "Vídeo")}${active.duration ? ` · ${esc(active.duration)}` : ""}${viewsLabel(active.views) ? ` · ${esc(viewsLabel(active.views))}` : ""}</span>
        </div>
        <a href="${esc(active.url)}" target="_blank" rel="noreferrer noopener">Abrir no YouTube</a>
      </div>
      ${videos.length > 1 ? `<div class="cinema-list">
        ${videos.map((video) => `
          <button class="vclip ${`${video.provider}:${video.id}` === `${active.provider}:${active.id}` ? "is-active" : ""}" type="button" data-cinema-clip="${esc(video.provider)}:${esc(video.id)}">
            <span class="vthumb"><img src="${esc(video.thumb)}" alt="" loading="lazy"><i>${esc(video.duration || "")}</i>${video.hd ? `<em>HD</em>` : ""}</span>
            <span class="vtitle">${esc(video.title)}</span>
            <span class="vsub">${esc(video.channel || "")}${video.official ? " · oficial" : video.reupload ? " · reupload" : ""}${video.external ? " · só no YouTube" : ""}${viewsLabel(video.views) ? ` · ${esc(viewsLabel(video.views))}` : ""}</span>
          </button>`).join("")}
      </div>` : ""}
      <p class="vnote">${external
        ? "As outras gravações da lista tocam aqui dentro; só este clipe ficou preso ao site do canal."
        : "O vídeo toca aqui dentro do app, sem sair para o YouTube."}</p>
    </aside>
  </div>`;

  host.hidden = false;
  document.documentElement.classList.add("cinema-open");
  listenYouTubeFrame();
}

function closeCinemaNow() {
  state.cinema = null;
  const host = els.cinema;
  if (host) {
    host.querySelectorAll("iframe").forEach((frame) => {
      try {
        frame.src = "about:blank";
      } catch {
        // iframe já removido
      }
    });
    host.hidden = true;
    host.innerHTML = "";
  }
  document.documentElement.classList.remove("cinema-open");
  if (history.state?.tag === "cinema") {
    history.replaceState({ ...(history.state || {}), tag: "match", matchId: state.matchId }, "", location.pathname + location.search);
  }
}

function closeCinema() {
  if (!state.cinema) return;
  if (history.state?.tag === "cinema") {
    history.back();
    return;
  }
  closeCinemaNow();
  if (state.view === "match") renderMatch();
}

function openCinema(matchId) {
  const match = findMatchById(matchId);
  const videos = cinemaVideos(matchId);
  if (!match || !videos.length) {
    toast("Nenhum vídeo disponível para esta partida.");
    return;
  }
  if (!state.clip.get(matchId)) {
    state.clip.set(matchId, `${videos[0].provider}:${videos[0].id}`);
  }
  if (state.cinema !== matchId) {
    state.cinema = matchId;
    if (history.state?.tag !== "cinema") {
      history.pushState({ tag: "cinema", matchId }, "", location.pathname + location.search);
    }
  }
  renderCinema();
  if (state.view === "match") renderMatch();
  els.cinema?.querySelector(".cinema-back")?.focus({ preventScroll: true });
}

function toggleCinemaFullscreen() {
  const player = els.cinema?.querySelector(".cinema-player");
  if (!player) return;
  if (document.fullscreenElement) {
    document.exitFullscreen?.().catch(() => {});
    return;
  }
  player.requestFullscreen?.().catch(() => toast("Tela cheia indisponível neste aparelho."));
}

function stopVideo() {
  closeCinemaNow();
  if (state.matchId) state.clip.delete(state.matchId);
  const players = els.matchView?.querySelectorAll(".vplayer iframe");
  if (!players?.length) return;
  players.forEach((player) => {
    try {
      player.src = "about:blank";
    } catch {
      // iframe já removido
    }
    player.remove();
  });
}

function loadVideos(match) {
  if (state.videos.get(match.id)?.status === "loading") return;
  state.videos.set(match.id, { status: "loading" });
  refreshMatchView();

  fetch(`/api/videos?id=${encodeURIComponent(match.id)}`, { headers: { Accept: "application/json" } })
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    })
    .then((data) => {
      if (!Array.isArray(data.videos) || !data.videos.length) throw new Error("sem vídeos");
      state.videos.set(match.id, { status: "ready", data });
      // O usuário já pediu para assistir: abre direto no modo cinema.
      const first = data.videos.filter(safeVideo)[0];
      if (first && state.view === "match" && state.matchId === match.id) {
        state.clip.set(match.id, `${first.provider}:${first.id}`);
        openCinema(match.id);
      }
    })
    .catch(() => {
      state.videos.set(match.id, { status: "error" });
    })
    .finally(() => refreshMatchView());
}

// Ordem padrão de qualquer lista de jogos de um campeonato: relógio.
// Empate de horário cai no id para a ordem não dançar entre atualizações.
function byKickoff(a, b) {
  const ta = Date.parse(a?.kickoff);
  const tb = Date.parse(b?.kickoff);
  const va = Number.isFinite(ta);
  const vb = Number.isFinite(tb);
  if (va && vb && ta !== tb) return ta - tb;
  if (va !== vb) return va ? -1 : 1;
  return String(a?.id || "").localeCompare(String(b?.id || ""));
}

function visibleMatches(matches) {
  const query = state.query.trim().toLowerCase();
  return matches.filter((match) => {
    if (state.filter === "live" && match.state !== "in") return false;
    if (state.filter === "pre" && match.state !== "pre") return false;
    if (state.filter === "post" && match.state !== "post") return false;
    if (state.filter === "fav" && !favMatch(match)) return false;
    if (!query) return true;
    return match.home.name.toLowerCase().includes(query) || match.away.name.toLowerCase().includes(query);
  }).sort(byKickoff);
}

async function findNearestDay() {
  toast("Procurando o dia mais próximo com jogos…");
  for (const dir of ["1", "-1"]) {
    try {
      const response = await fetch(`/api/nearest?date=${encodeURIComponent(state.date)}&tz=${encodeURIComponent(TZ)}&dir=${dir}`, {
        headers: { Accept: "application/json" },
      });
      if (!response.ok) continue;
      const data = await response.json();
      if (data?.date) {
        goToDate(data.date);
        return;
      }
    } catch {
      // tenta o outro sentido
    }
  }
  toast("Não encontrei jogos nos próximos dias.");
}

function renderBoard() {
  if (state.loading && !state.data) {
    els.board.innerHTML = skeleton();
    return;
  }

  if (state.error && !state.data) {
    els.board.innerHTML = `
      <div class="empty">
        <div class="ball">⚠️</div>
        <h2>Falha ao carregar os jogos</h2>
        <p>${esc(state.error)}<br>Verifique a conexão e tente de novo.</p>
        <button type="button" data-action="retry">Tentar novamente</button>
      </div>`;
    return;
  }

  const data = state.data;
  if (!data) return;

  const metas = new Map(data.leagues.filter(leagueAllowed).map((league) => [league.key, league]));
  const grouped = new Map();
  for (const match of data.matches) {
    if (state.league && match.leagueKey !== state.league) continue;
    if (!metas.has(match.leagueKey)) continue;
    if (!grouped.has(match.leagueKey)) grouped.set(match.leagueKey, []);
    grouped.get(match.leagueKey).push(match);
  }

  const blocks = [...grouped.entries()]
    .map(([key, matches]) => ({ key, matches: visibleMatches(matches), meta: metas.get(key) }))
    .filter((entry) => entry.matches.length > 0)
    .sort((a, b) => (a.meta?.order ?? 900) - (b.meta?.order ?? 900));

  if (blocks.length === 0) {
    if (metas.size === 0 && state.leagueFilter !== null) {
      els.board.innerHTML = `
        <div class="empty">
          <div class="ball">🏆</div>
          <h2>Nenhum campeonato selecionado</h2>
          <p>Escolha as ligas que devem aparecer na tela principal. Você pode mudar isso quando quiser.</p>
          <button type="button" data-action="leagues">Escolher campeonatos</button>
        </div>`;
      return;
    }

    const hasAny = data.totals.matches > 0;
    const favEmpty = state.filter === "fav";
    els.board.innerHTML = `
      <div class="empty">
        <div class="ball">${favEmpty ? "♥" : "⚽"}</div>
        <h2>${favEmpty
          ? "Nenhum favorito joga neste dia"
          : hasAny ? "Nenhum jogo com esse filtro" : "Sem jogos neste dia"}</h2>
        <p>${favEmpty
          ? "Toque no coração de um time ou campeonato para acompanhar. Os jogos deles aparecem aqui."
          : hasAny
            ? "Ajuste o filtro ou limpe a busca para ver todos os jogos do dia."
            : "Não há partidas nas competições acompanhadas para esta data."}</p>
        ${favEmpty ? `<button type="button" data-action="showeverything">Ver todos os jogos</button>` : ""}
        ${hasAny && !favEmpty ? `<button type="button" data-action="clear">Limpar filtros</button>` : ""}
        ${!hasAny ? `<button type="button" data-action="nearest">Próximo dia com jogos</button>` : ""}
        ${!hasAny && state.date !== todayKey() ? `<button type="button" data-action="today">Ir para hoje</button>` : ""}
      </div>`;
    return;
  }

  els.board.innerHTML = blocks.map(({ key, matches, meta }) => {
    const collapsed = state.collapsed.has(key);
    const league = meta || { name: matches[0].leagueName, flag: "⚽", logo: null, count: matches.length, live: 0 };
    return `
      <section class="group ${collapsed ? "is-collapsed" : ""}" data-group="${esc(key)}" ${compStyle(key)}>
        <button class="ghead" type="button" aria-expanded="${!collapsed}">
          <span class="gopen" data-open="${esc(key)}" title="Abrir classificação, resultados e próximos jogos">
            <span class="glogo ${league.logo ? "" : "mono"}">${league.logo ? `<img src="${esc(league.logo)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : esc(initialsOf(league.name))}</span>
            <span class="gname">${esc(league.name)}</span>
            <span class="gcountry">${esc(league.country || "")}</span>
          </span>
          <span class="gright">
            ${league.live ? `<span class="gcount live">${league.live} ao vivo</span>` : ""}
            <span class="gcount">${matches.length}${matches.length !== league.count ? `/${league.count}` : ""}</span>
            <svg class="gchev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"></path></svg>
          </span>
        </button>
        <div class="rows">${matches.map(matchHtml).join("")}</div>
      </section>`;
  }).join("");
}

function renderNotice() {
  const data = state.data;
  const offline = Boolean(state.offline && data);
  if (state.view === "league" || !data || (!offline && !data.degraded && data.source !== "demo")) {
    els.notice.hidden = true;
    els.notice.innerHTML = "";
    return;
  }
  let message;
  if (offline) {
    const when = new Date(state.offline).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    message = `Sem conexão com o servidor. Mostrando a última leitura salva (${when}).`;
  } else if (data.source === "demo") {
    message = "Fonte de dados indisponível. Exibindo uma grade de exemplo para você navegar.";
  } else {
    message = "Alguns campeonatos não responderam agora. Os jogos exibidos estão atualizados.";
  }
  els.notice.hidden = false;
  els.notice.innerHTML = `<div>⚠️ <span>${esc(message)}</span></div>`;
}

function skeleton() {
  const row = `<div class="sk-row"><span class="sk-block"></span><span class="sk-block"></span><span class="sk-block"></span></div>`;
  return `
    <div class="group skeleton">
      <div class="sk-head"></div>
      ${row.repeat(4)}
    </div>
    <div class="group skeleton">
      <div class="sk-head"></div>
      ${row.repeat(3)}
    </div>`;
}

/* -------------------------------------------------------------- liga --- */

function leagueByKey(key) {
  const fromDay = state.data?.leagues?.find((league) => league.key === key);
  if (fromDay) return fromDay;
  const data = state.leagueData;
  if (data && `ls:${data.comp.stageId}` === key) {
    return {
      key,
      compId: data.comp.id,
      name: data.comp.name,
      country: data.comp.country,
      logo: data.comp.logo,
    };
  }
  return null;
}

function openLeague(key) {
  const league = leagueByKey(key);
  if (!league?.compId) {
    toast("Classificação indisponível para este campeonato.");
    return;
  }
  if (state.view === "match") stopVideo();
  state.view = "league";
  state.leagueKey = key;
  state.leagueTab = "table";
  state.leagueData = null;
  state.leagueError = null;
  state.leagueLoading = true;
  state.leagueRound = { results: null, upcoming: null };
  state.leaders = null;
  state.leadersComp = null;
  state.leadersError = null;
  state.leadersLoading = false;
  state.leadersRequestId += 1;
  render();
  window.scrollTo({ top: 0 });
  pushView({ tag: "league", compId: league.compId, key });
  loadLeague(league.compId);
}

function closeLeagueNow() {
  viewPushed = false;
  state.view = "day";
  state.leagueKey = null;
  state.leagueData = null;
  state.leagueError = null;
  state.leagueLoading = false;
  state.matchId = null;
  state.matchData = null;
  state.matchError = null;
  state.matchLoading = false;
  replaceDayUrl();
  render();
}

function openLeagueByComp(compId, options = {}) {
  if (!compId) return;
  if (state.view === "match") stopVideo();
  state.view = "league";
  state.leagueKey = null;
  state.leagueData = null;
  state.leagueError = null;
  state.leagueLoading = true;
  state.leagueTab = "table";
  state.leagueRound = { results: null, upcoming: null };
  state.leaders = null;
  state.leadersComp = null;
  state.leadersError = null;
  state.leadersLoading = false;
  state.leadersRequestId += 1;
  render();
  window.scrollTo({ top: 0 });
  if (!options.replace) pushView({ tag: "league", compId: String(compId), key: null });
  loadLeague(compId);
}

function closeLeague() {
  if (viewPushed && history.state?.tag) {
    history.back();
    return;
  }
  closeLeagueNow();
}

function restoreLeague(entry) {
  const league = leagueByKey(entry.key);
  state.view = "league";
  state.leagueKey = entry.key;
  viewPushed = true;
  window.scrollTo({ top: 0 });

  if (!league?.compId) {
    state.leagueError = "Classificação indisponível para este campeonato.";
    render();
    return;
  }
  if (state.leagueData && String(state.leagueData.comp?.id) === String(league.compId)) {
    render();
    return;
  }
  state.leagueError = null;
  state.leagueLoading = true;
  render();
  loadLeague(league.compId);
}

async function loadLeague(compId) {
  const id = ++state.leagueRequestId;
  try {
    const url = `/api/league?comp=${encodeURIComponent(compId)}&tz=${encodeURIComponent(TZ)}`;
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.error || `HTTP ${response.status}`);
    }
    const data = await response.json();
    if (id !== state.leagueRequestId) return;
    state.leagueData = data;
    state.leagueError = null;
  } catch (error) {
    if (id !== state.leagueRequestId) return;
    state.leagueError = String(error?.message || error);
  } finally {
    if (id === state.leagueRequestId) {
      state.leagueLoading = false;
      renderLeague();
    }
  }
}

function renderLeague() {
  if (!els.leagueView) return;
  const data = state.leagueData;
  const fallback = leagueByKey(state.leagueKey) || {};
  const comp = data?.comp || fallback;
  const name = comp.name || "Competição";
  const country = comp.country || "—";

  const hero = `
    <section class="lhero" ${compStyle(comp.id || comp.name || "liga")}>
      <button class="lback" type="button" data-back="1">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"></path></svg>
        Voltar aos jogos
      </button>
      <div class="lhero-main">
        <span class="lbadge ${comp.logo ? "" : "mono"}">${comp.logo
          ? `<img src="${esc(comp.logo)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">`
          : esc(initialsOf(name))}</span>
        <div class="lhero-text">
          <h1>${esc(name)}</h1>
          <p>${esc(country)}${data ? ` · ${data.table.length} equipes · ${data.stats.played} jogos disputados` : ""}</p>
        </div>
        <span class="lhero-fav">${favButton("league", { key: state.leagueKey, name, compId: comp.id }, name)}</span>
      </div>
      ${data ? `
      <div class="lhero-stats">
        <div class="lstat"><span>Jogos</span><b>${data.stats.played}</b></div>
        <div class="lstat"><span>Gols</span><b>${data.stats.goals}</b></div>
        <div class="lstat"><span>Média</span><b>${data.stats.average.toFixed(2)}</b></div>
        <div class="lstat"><span>Vitória em casa</span><b>${data.stats.played ? Math.round((data.stats.homeWins / data.stats.played) * 100) : 0}%</b></div>
      </div>` : ""}
    </section>`;

  if (state.leagueLoading && !data) {
    els.leagueView.innerHTML = `${hero}<div class="lbody"><div class="dloading"><span></span><span></span><span></span><span></span></div></div>`;
    return;
  }

  if (state.leagueError && !data) {
    els.leagueView.innerHTML = `${hero}
      <div class="lbody"><div class="empty">
        <div class="ball">⚠️</div>
        <h2>Não foi possível abrir a competição</h2>
        <p>${esc(state.leagueError)}</p>
        <button type="button" data-lretry="1">Tentar novamente</button>
      </div></div>`;
    return;
  }

  if (!data) return;

  const tabs = [
    { id: "table", label: "Classificação", count: data.table.length },
    { id: "results", label: "Resultados", count: data.results.length },
    { id: "upcoming", label: "Próximos", count: data.upcoming.length },
    { id: "numbers", label: "Números", count: null },
  ];

  const liveBlock = data.live.length ? `
    <section class="lblock">
      <h3 class="lblock-title"><span class="live-dot"></span>Ao vivo agora</h3>
      <div class="lrows">${data.live.map(matchHtml).join("")}</div>
    </section>` : "";

  els.leagueView.innerHTML = `${hero}
    <div class="lbody">
      <nav class="ltabs" role="tablist">
        ${tabs.map((tab) => `<button type="button" role="tab" aria-selected="${state.leagueTab === tab.id}"
          class="${state.leagueTab === tab.id ? "is-active" : ""}" data-ltab="${tab.id}">${tab.label}
          ${tab.count !== null ? `<b>${tab.count}</b>` : ""}</button>`).join("")}
      </nav>
      ${state.leagueTab === "table" || state.leagueTab === "results" ? liveBlock : ""}
      ${leagueTabHtml(data)}
    </div>`;

  if (state.leagueTab === "numbers") ensureLeaders();
}

/* ------------------------------------------------------ tela ao vivo --- */

function openLive(options = {}) {
  if (state.view === "match") stopVideo();
  state.view = "live";
  state.matchId = null;
  state.matchData = null;
  if (state.date !== todayKey() || !state.data) {
    state.date = todayKey();
    state.data = null;
    state.loading = true;
    state.filter = "all";
    state.query = "";
    if (els.search) els.search.value = "";
    load();
  } else {
    render();
  }
  window.scrollTo({ top: 0 });
  if (!options.replace) pushView({ tag: "live" });
}

function closeLiveNow() {
  viewPushed = false;
  state.view = "day";
  replaceDayUrl();
  render();
}

function closeLive() {
  if (viewPushed && history.state?.tag) {
    history.back();
    return;
  }
  closeLiveNow();
}

function liveCard(match) {
  const minute = match.statusText || "AO VIVO";
  const round = match.round ? roundLabel(String(match.round)) : "";
  return `<button class="livecard" type="button" data-id="${esc(match.id)}" aria-label="${esc(`${match.home.name} ${match.home.score ?? 0} a ${match.away.score ?? 0} ${match.away.name}, ${minute}`)}">
    <span class="lmin"><i></i>${esc(minute)}</span>
    <span class="lt">
      ${match.home.logo ? `<img src="${esc(crest(match.home.logo))}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ""}
      <span>${esc(match.home.name)}</span>
    </span>
    <span class="ls">${match.home.score ?? 0}<i>×</i>${match.away.score ?? 0}</span>
    <span class="lt right">
      <span>${esc(match.away.name)}</span>
      ${match.away.logo ? `<img src="${esc(crest(match.away.logo))}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ""}
    </span>
    ${round ? `<span class="lroundtag">${esc(round)}</span>` : ""}
  </button>`;
}

function renderLive() {
  if (!els.liveView) return;
  if (state.loading && !state.data) {
    els.liveView.innerHTML = `<div class="livehero"><div><h1>Ao vivo agora</h1><p>Carregando placares…</p></div></div>
      <div class="lbody"><div class="dloading"><span></span><span></span><span></span><span></span></div></div>`;
    return;
  }
  if (state.error && !state.data) {
    els.liveView.innerHTML = `<div class="livehero"><div><h1>Ao vivo agora</h1><p>Não foi possível carregar os placares.</p></div></div>
      <div class="lbody"><div class="empty"><div class="ball">⚠️</div><h2>Sem conexão com o servidor</h2>
      <p>${esc(state.error)}</p><button type="button" data-live-retry="1">Tentar de novo</button></div></div>`;
    return;
  }

  const data = state.data;
  const live = (data?.matches || []).filter((match) => match.state === "in");
  const order = new Map((data?.leagues || []).map((league, index) => [league.key, index]));
  const groups = new Map();
  for (const match of live) {
    if (!groups.has(match.leagueKey)) groups.set(match.leagueKey, []);
    groups.get(match.leagueKey).push(match);
  }
  const blocks = [...groups.entries()]
    .sort((a, b) => (order.get(a[0]) ?? 900) - (order.get(b[0]) ?? 900))
    .map(([key, list]) => [key, list.slice().sort(byKickoff)]);

  els.liveView.innerHTML = `
    <div class="livehero">
      <div>
        <h1>Ao vivo agora</h1>
        <p>${live.length
          ? `${live.length} ${live.length === 1 ? "jogo em andamento" : "jogos em andamento"} · atualiza sozinho a cada 15s`
          : "Nenhum jogo em andamento neste momento"}</p>
      </div>
      <span class="live-count"><i></i>${live.length}</span>
    </div>
    <button class="lback" type="button" data-back="1">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"></path></svg>
      Voltar aos jogos
    </button>
    ${blocks.length ? blocks.map(([key, matches]) => {
      const league = data.leagues.find((item) => item.key === key);
      return `<section class="livegroup" ${compStyle(key)}>
        <h2 class="livegroup-head">
          ${league?.logo ? `<img src="${esc(league.logo)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ""}
          ${esc(league?.name || matches[0].leagueName)}
        </h2>
        <div class="livecards">${matches.map(liveCard).join("")}</div>
      </section>`;
    }).join("") : `<div class="empty">
      <div class="ball">⚽</div>
      <h2>Nada acontecendo agora</h2>
      <p>Quando um jogo começar, ele aparece aqui com o placar em tempo real.</p>
      <button type="button" data-live-today="1">Ver os jogos de hoje</button>
    </div>`}`;
}

/* ---------------------------------------------------------- time --- */

function openTeam(name, comp, options = {}) {
  if (!name) return;
  if (state.view === "match") stopVideo();
  state.view = "team";
  state.teamName = name;
  state.teamComp = comp ? String(comp) : (state.teamComp || null);
  state.team = null;
  state.teamError = null;
  state.teamLoading = true;
  state.teamRequestId += 1;
  render();
  window.scrollTo({ top: 0 });
  if (!options.replace) pushView({ tag: "team", name, comp: state.teamComp });
  loadTeam();
}

function closeTeamNow() {
  viewPushed = false;
  state.view = "day";
  state.team = null;
  state.teamName = null;
  replaceDayUrl();
  render();
}

function closeTeam() {
  if (viewPushed && history.state?.tag) {
    history.back();
    return;
  }
  closeTeamNow();
}

async function loadTeam() {
  const name = state.teamName;
  if (!name) return;
  const requestId = ++state.teamRequestId;
  try {
    const url = `/api/team?name=${encodeURIComponent(name)}&comp=${encodeURIComponent(state.teamComp || "")}&tz=${encodeURIComponent(TZ)}`;
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.error || `HTTP ${response.status}`);
    }
    const data = await response.json();
    if (requestId !== state.teamRequestId) return;
    state.team = data;
    state.teamError = null;
  } catch (error) {
    if (requestId !== state.teamRequestId) return;
    state.teamError = String(error?.message || error);
  } finally {
    if (requestId === state.teamRequestId) {
      state.teamLoading = false;
      renderTeam();
    }
  }
}

function renderTeam() {
  if (!els.teamView) return;
  const team = state.team;
  const fallbackName = state.teamName || "Time";
  const name = team?.team?.name || fallbackName;
  const league = team?.team?.league || null;
  const compId = state.teamComp || league?.id || "";

  if (state.teamLoading && !team) {
    els.teamView.innerHTML = `
      <div class="teamhero" ${compStyle(name)}>
        <div class="tcrest mono">${esc(initialsOf(name))}</div>
        <div><h1>${esc(name)}</h1><p>Carregando calendário e campanha…</p></div>
      </div>
      <div class="dloading"><span></span><span></span><span></span><span></span></div>`;
    return;
  }

  if (state.teamError && !team) {
    els.teamView.innerHTML = `
      <button class="lback" type="button" data-back="1">‹ Voltar</button>
      <div class="empty">
        <div class="ball">⚠️</div>
        <h2>Página do time indisponível</h2>
        <p>${esc(state.teamError)}</p>
        <button type="button" data-team-retry="1">Tentar de novo</button>
      </div>`;
    return;
  }

  if (!team) return;

  const stats = team.stats || {};
  const position = team.position;
  const results = team.results || [];
  const upcoming = team.upcoming || [];
  const live = team.live || [];
  const others = team.otherCompetitions || [];

  els.teamView.innerHTML = `
    <button class="lback" type="button" data-back="1">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"></path></svg>
      Voltar
    </button>

    <div class="teamhero" ${compStyle(compId || name)}>
      <div class="tcrest ${team.team?.logo ? "" : "mono"}">${team.team?.logo
        ? `<img src="${esc(crest(team.team.logo))}" alt="" loading="lazy" decoding="async" onerror="this.remove()">`
        : esc(initialsOf(name))}</div>
      <div>
        <h1>${esc(name)}</h1>
        <p>
          ${league ? `<button class="tlink" type="button" data-open-comp="${esc(league.id)}">${esc(league.name)}</button>` : "Competição não informada"}
          ${position ? `<span>· ${position.rank}º de ${position.tableSize}</span><span>· ${position.points} pts</span>` : ""}
        </p>
      </div>
      <span class="th-actions">${favButton("team", name, name)}</span>
    </div>

    <div class="teamstats">
      <div class="tstat"><span>Jogos</span><b>${stats.played ?? 0}</b><small>${stats.wins ?? 0}V ${stats.draws ?? 0}E ${stats.losses ?? 0}D</small></div>
      <div class="tstat"><span>Gols pró</span><b>${stats.goalsFor ?? 0}</b><small>${stats.average ?? 0} por jogo</small></div>
      <div class="tstat"><span>Gols contra</span><b>${stats.goalsAgainst ?? 0}</b><small>saldo ${(stats.goalsFor ?? 0) - (stats.goalsAgainst ?? 0) > 0 ? "+" : ""}${(stats.goalsFor ?? 0) - (stats.goalsAgainst ?? 0)}</small></div>
      <div class="tstat"><span>Forma</span><b>${position?.form?.length ? position.form.map(formDot).join("") : "—"}</b><small>últimos 5 jogos</small></div>
    </div>

    ${live.length ? `<section class="lblock"><h3 class="lblock-title"><span class="live-dot"></span>Ao vivo</h3>
      <div class="lrows">${live.map(matchHtml).join("")}</div></section>` : ""}

    <div class="teamcols">
      <section class="lblock">
        <h3 class="lblock-title">Últimos jogos</h3>
        ${results.length
          ? `<div class="lrows">${results.map((match) => matchHtml(match, { dateLabel: matchDateLabel(match.kickoff) })).join("")}</div>`
          : `<p class="dmsg">Sem jogos disputados no período disponível.</p>`}
      </section>
      <section class="lblock">
        <h3 class="lblock-title">Próximos jogos</h3>
        ${upcoming.length
          ? `<div class="lrows">${upcoming.map((match) => matchHtml(match, { dateLabel: matchDateLabel(match.kickoff) })).join("")}</div>`
          : `<p class="dmsg">Nenhum jogo agendado por enquanto.</p>`}
        ${others.length ? `<h3 class="lblock-title" style="margin-top:16px">Outras competições</h3>
          <div class="lrows">${others.map((match) => `<button class="sitem" type="button" data-open="${esc(match.leagueKey || "")}">
            ${leagueIcon({ name: match.league, logo: null })}
            <span class="lname">${esc(match.league)}</span>
            <span class="count">${esc(matchDateLabel(match.kickoff))}</span>
          </button>`).join("")}</div>` : ""}
      </section>
    </div>`;
}

/* ------------------------------------------------------ busca global --- */

function normalizeText(value) {
  return String(value || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function searchResults(query) {
  const needle = normalizeText(query).trim();
  if (needle.length < 2) return null;
  const data = state.data;
  if (!data) return null;

  const teams = new Map();
  for (const match of data.matches) {
    for (const team of [match.home, match.away]) {
      if (!normalizeText(team.name).includes(needle)) continue;
      if (!teams.has(team.name)) teams.set(team.name, { team, match });
    }
  }

  const leagues = data.leagues
    .filter((league) => normalizeText(league.name).includes(needle) || normalizeText(league.country).includes(needle))
    .slice(0, 5);

  const matches = data.matches
    .filter((match) => normalizeText(match.home.name).includes(needle) || normalizeText(match.away.name).includes(needle))
    .slice(0, 6);

  return {
    teams: [...teams.values()].slice(0, 5),
    leagues,
    matches,
  };
}

function renderSearchPanel() {
  if (!els.searchPanel) return;
  const query = els.search?.value || "";
  const results = searchResults(query);
  const panel = els.searchPanel;
  if (!results) {
    panel.hidden = true;
    panel.innerHTML = "";
    els.search?.setAttribute("aria-expanded", "false");
    state.searchFocus = -1;
    return;
  }

  state.searchFocus = -1;
  const parts = [];

  if (results.teams.length) {
    parts.push(`<div class="sp-group"><span class="sp-label">Times</span>
      ${results.teams.map(({ team, match }) => {
        const compId = leagueMetaFor(match)?.compId || "";
        return `<button class="sp-item" type="button" role="option" data-search-team="${esc(team.name)}" data-comp="${esc(compId)}">
          ${team.logo ? `<img src="${esc(crest(team.logo))}" alt="" loading="lazy" decoding="async">` : `<span class="sp-ico">${esc(initialsOf(team.name))}</span>`}
          <span>${esc(team.name)}</span>
          <small>${esc(match.leagueName)}</small>
        </button>`;
      }).join("")}
    </div>`);
  }

  if (results.leagues.length) {
    parts.push(`<div class="sp-group"><span class="sp-label">Competições</span>
      ${results.leagues.map((league) => `<button class="sp-item" type="button" role="option" data-search-league="${esc(league.key)}">
        ${league.logo ? `<img src="${esc(league.logo)}" alt="" loading="lazy" decoding="async">` : `<span class="sp-ico">${esc(initialsOf(league.name))}</span>`}
        <span>${esc(league.name)}</span>
        <small>${league.count} ${league.count === 1 ? "jogo" : "jogos"}</small>
      </button>`).join("")}
    </div>`);
  }

  if (results.matches.length) {
    parts.push(`<div class="sp-group"><span class="sp-label">Jogos</span>
      ${results.matches.map((match) => `<button class="sp-item" type="button" role="option" data-search-match="${esc(match.id)}">
        <span class="sp-ico">${esc(match.home.short)}</span>
        <span>${esc(match.home.name)} ${match.state === "pre" ? "×" : `${match.home.score ?? 0}–${match.away.score ?? 0}`} ${esc(match.away.name)}</span>
        <small>${esc(match.state === "in" ? "ao vivo" : match.time)}</small>
      </button>`).join("")}
    </div>`);
  }

  if (!parts.length) parts.push(`<div class="sp-empty">Nada encontrado para “${esc(query.trim())}”.</div>`);

  panel.innerHTML = parts.join("");
  panel.hidden = false;
  els.search?.setAttribute("aria-expanded", "true");
}

function moveSearchFocus(direction) {
  const items = [...(els.searchPanel?.querySelectorAll(".sp-item") || [])];
  if (!items.length) return;
  state.searchFocus = (state.searchFocus + direction + items.length) % items.length;
  items.forEach((item, index) => item.classList.toggle("is-focus", index === state.searchFocus));
  items[state.searchFocus].scrollIntoView({ block: "nearest" });
}

function activateSearchItem(item) {
  if (!item) return;
  const target = item.dataset.searchMatch
    ? { match: item.dataset.searchMatch }
    : item.dataset.searchTeam
      ? { team: item.dataset.searchTeam, comp: item.dataset.comp || null }
      : { league: item.dataset.searchLeague };
  if (els.search) els.search.value = "";
  state.query = "";
  renderSearchPanel();
  if (target.match) openMatch(target.match);
  else if (target.team) openTeam(target.team, target.comp);
  else if (target.league) openLeague(target.league);
}

function matchDateLabel(iso) {
  return new Date(iso).toLocaleDateString("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit" });
}

function leagueTabHtml(data) {
  if (state.leagueTab === "results") {
    return leagueRoundHtml(data, "results", "Últimos resultados", data.results, "Nenhum resultado registrado ainda.");
  }

  if (state.leagueTab === "upcoming") {
    return leagueRoundHtml(data, "upcoming", "Próximos confrontos", data.upcoming, "Sem jogos agendados nesta competição.");
  }

  if (state.leagueTab === "numbers") return leagueNumbersHtml(data);

  return leagueTableHtml(data);
}

function roundValue(match) {
  return String(match.round ?? "").trim() || "—";
}

function roundLabel(value) {
  if (/^\d+$/.test(value)) return `Rodada ${value}`;
  const known = {
    // A fonte marca assim as partidas sem número de rodada publicado.
    "Regular Season": "Sem rodada",
    "Group Stage": "Fase de grupos",
    "Playoffs": "Playoffs",
    "Play-offs": "Playoffs",
    "Qualification": "Qualificação",
  };
  if (known[value]) return known[value];
  return value === "—" ? "Sem rodada" : value;
}

function currentRoundOf(data) {
  const numbers = (list) => (list || [])
    .map((match) => Number(match.round))
    .filter((value) => Number.isInteger(value) && value > 0);
  const next = numbers(data?.upcoming);
  if (next.length) return Math.min(...next);
  const played = numbers(data?.results);
  return played.length ? Math.max(...played) : null;
}

function leagueRoundGroups(matches, descending, current) {
  const map = new Map();
  for (const match of matches) {
    const key = roundValue(match);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(match);
  }

  // Resultados: da rodada atual para trás (16, 15, 14… até a 1ª); próximos:
  // da atual para frente. Rodadas acima da atual (jogo adiantado) ficam no
  // fim, e grupos sem número (a fonte não publica) vão sempre por último.
  const edge = (list) => {
    const times = list.map((match) => Date.parse(match.kickoff)).filter(Number.isFinite);
    if (!times.length) return 0;
    return descending ? Math.max(...times) : Math.min(...times);
  };
  const numbered = (key) => /^\d+$/.test(key);

  return [...map.entries()].sort((a, b) => {
    if (numbered(a[0]) !== numbered(b[0])) return numbered(a[0]) ? -1 : 1;
    if (numbered(a[0]) && numbered(b[0])) {
      const ai = Number(a[0]);
      const bi = Number(b[0]);
      if (!descending) return ai - bi;
      const aAbove = current !== null && ai > current;
      const bAbove = current !== null && bi > current;
      if (aAbove !== bAbove) return aAbove ? 1 : -1;
      return bi - ai;
    }
    const diff = edge(a[1]) - edge(b[1]);
    return descending ? -diff : diff;
  });
}

function leagueRoundHtml(data, tab, title, matches, emptyMessage) {
  if (!matches.length) {
    return `<section class="lblock">
      <h3 class="lblock-title">${title}</h3>
      <p class="dmsg">${emptyMessage}</p>
    </section>`;
  }

  const current = currentRoundOf(data);
  const groups = leagueRoundGroups(matches, tab === "results", current);
  const keys = groups.map(([key]) => key);
  let selected = state.leagueRound[tab];
  const preferred = current !== null ? String(current) : null;
  if (!selected || !keys.includes(selected)) {
    selected = preferred && keys.includes(preferred) ? preferred : keys[0];
  }
  state.leagueRound[tab] = selected;

  const group = groups.find(([key]) => key === selected) || groups[0];
  const rows = group[1]
    .slice()
    .sort(byKickoff)
    .map((match) => matchHtml(match, { dateLabel: matchDateLabel(match.kickoff) }))
    .join("");

  return `<section class="lblock">
    <div class="lround-head">
      <h3 class="lblock-title">${title}</h3>
      <span class="lround-count">${matches.length} jogos · ${groups.length} rodadas</span>
    </div>
    <div class="lrounds" role="tablist" aria-label="Rodadas">
      ${groups.map(([key, list]) => `
        <button class="lround ${key === selected ? "is-active" : ""}" type="button" role="tab"
          aria-selected="${key === selected}" data-round="${esc(key)}">
          ${esc(roundLabel(key))}
          <b>${list.length}</b>
        </button>`).join("")}
    </div>
    <div class="lrows">${rows}</div>
  </section>`;
}

function formDot(value) {
  const map = { 1: ["w", "V"], 0: ["d", "E"], [-1]: ["l", "D"] };
  const [cls, letter] = map[value] || ["d", "–"];
  return `<i class="fdot ${cls}" title="${cls === "w" ? "Vitória" : cls === "l" ? "Derrota" : "Empate"}">${letter}</i>`;
}

function leagueTableHtml(data) {
  if (!data.table.length) {
    return `<section class="lblock"><p class="dmsg">A fonte não publica classificação para esta competição.</p></section>`;
  }

  const rows = data.table.map((row) => `
    <tr class="${row.rank <= 4 ? "is-top" : row.rank >= data.table.length - 2 ? "is-bottom" : ""}">
      <td class="rank">${row.rank}</td>
      <td class="team">
        <button class="teamlink" type="button" data-team="${esc(row.team.name)}" data-comp="${esc(data.comp.id)}"
                title="Abrir a página do ${esc(row.team.name)}">
          <span class="tbadge ${row.team.logo ? "" : "mono"}">${row.team.logo
            ? `<img src="${esc(crest(row.team.logo))}" alt="" loading="lazy" decoding="async" onerror="this.remove()">`
            : esc(initialsOf(row.team.name))}</span>
          <span class="tname">${esc(row.team.name)}</span>
        </button>
      </td>
      <td>${row.played}</td>
      <td class="opt">${row.win}</td>
      <td class="opt">${row.draw}</td>
      <td class="opt">${row.loss}</td>
      <td class="opt">${row.goalsFor}</td>
      <td class="opt">${row.goalsAgainst}</td>
      <td>${row.diff > 0 ? `+${row.diff}` : row.diff}</td>
      <td class="pts">${row.points}</td>
      <td class="form">${row.form.length ? row.form.map(formDot).join("") : `<span class="dim">—</span>`}</td>
    </tr>`).join("");

  return `<section class="lblock">
    <div class="ltable-wrap">
      <table class="ltable">
        <thead>
          <tr>
            <th class="rank">#</th>
            <th class="team">Equipe</th>
            <th title="Jogos">J</th>
            <th class="opt" title="Vitórias">V</th>
            <th class="opt" title="Empates">E</th>
            <th class="opt" title="Derrotas">D</th>
            <th class="opt" title="Gols pró">GP</th>
            <th class="opt" title="Gols contra">GC</th>
            <th title="Saldo de gols">SG</th>
            <th title="Pontos">Pts</th>
            <th class="form">Últimos 5</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <p class="lfoot">Posições e pontos publicados pela LiveScore; a classificação pode variar durante a rodada.</p>
  </section>`;
}

function leaderBoardHtml(kind, title, subtitle, list, loading, emptyText) {
  const max = Math.max(1, ...list.map((entry) => entry.value));
  const medal = ["🥇", "🥈", "🥉"];

  const rows = list.slice(0, 15).map((entry, index) => {
    const pct = Math.max(6, (entry.value / max) * 100);
    return `<li class="lbrow ${index < 3 ? `is-podium p${index + 1}` : ""}">
      <span class="lbrank">${index < 3 ? `<i>${medal[index]}</i>` : index + 1}</span>
      <span class="lbwho">
        <b>${esc(entry.name)}</b>
        <small>${entry.logo ? `<img src="${esc(crest(entry.logo))}" alt="" loading="lazy" onerror="this.remove()">` : ""}${esc(entry.team || "")}</small>
      </span>
      <span class="lbbar" aria-hidden="true"><i style="width:${pct.toFixed(1)}%"></i></span>
      <b class="lbvalue">${entry.value}</b>
    </li>`;
  }).join("");

  const body = loading
    ? `<div class="lbloading">${Array.from({ length: 6 }, () => `<span class="lbrow-skel"></span>`).join("")}</div>`
    : list.length
      ? `<ol class="lblist">${rows}</ol>`
      : `<p class="dmsg">${emptyText}</p>`;

  return `<section class="lboard ${loading ? "is-loading" : ""}" data-board="${kind}">
    <header class="lboard-head">
      <div>
        <h4>${title}</h4>
        <p>${subtitle}</p>
      </div>
      <span class="lboard-count">${list.length ? `${list.length} ${list.length === 1 ? "jogador" : "jogadores"}` : ""}</span>
    </header>
    ${body}
  </section>`;
}

function leagueNumbersHtml(data) {
  const leaders = state.leaders;
  const loading = state.leadersLoading && !leaders;
  const error = state.leadersError && !leaders;

  const goals = leaders?.goals || [];
  const assists = leaders?.assists || [];

  return `<section class="lnums">
    <p class="lnums-note">Somando todas as partidas já disputadas da temporada. Calculado a partir dos lances publicados pela fonte${error ? " — não foi possível carregar agora, tente abrir a aba de novo" : ""}.</p>
    <div class="lnums-boards">
      ${leaderBoardHtml("goals", "Gols", "Artilharia da temporada", goals, loading, "Sem gols registrados ainda.")}
      ${leaderBoardHtml("assists", "Assistências", "Garçons da temporada", assists, loading, "Sem assistências registradas ainda.")}
    </div>
  </section>`;
}

function ensureLeaders() {
  const compId = state.leagueData?.comp?.id;
  if (!compId) return;
  if (state.leaders && state.leadersComp === compId) return;
  if (state.leadersLoading && state.leadersComp === compId) return;
  loadLeaders(compId);
}

async function loadLeaders(compId) {
  const requestId = ++state.leadersRequestId;
  state.leadersComp = compId;
  state.leadersLoading = true;
  state.leadersError = null;
  renderLeague();

  try {
    const response = await fetch(`/api/leaders?comp=${encodeURIComponent(compId)}&tz=${encodeURIComponent(TZ)}`, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (requestId !== state.leadersRequestId) return;
    state.leaders = data;
  } catch (error) {
    if (requestId !== state.leadersRequestId) return;
    state.leadersError = "Não foi possível carregar os números da temporada.";
  } finally {
    if (requestId === state.leadersRequestId) {
      state.leadersLoading = false;
      renderLeague();
    }
  }
}

/* ------------------------------------------------------------- events --- */

function goToDate(key) {
  if (state.view !== "day") {
    if (state.view === "match") stopVideo();
    state.view = "day";
    state.leagueKey = null;
    state.leagueData = null;
    state.leagueError = null;
    state.matchId = null;
    state.matchData = null;
    state.matchError = null;
    state.matchLoading = false;
    state.team = null;
    state.teamName = null;
    if (history.state?.tag) history.replaceState(null, "", location.pathname + location.search);
  }
  if (key === state.date) {
    replaceDayUrl();
    render();
    return;
  }
  state.date = key;
  state.data = null;
  state.league = null;
  state.filter = state.favs.teams.length + state.favs.leagues.length ? "fav" : "all";
  state.query = "";
  els.search.value = "";
  replaceDayUrl();
  load();
}

els.days.addEventListener("click", (event) => {
  const day = event.target.closest(".day");
  if (day) goToDate(day.dataset.date);
});

els.prev.addEventListener("click", () => goToDate(shiftKey(state.date, -1)));
els.next.addEventListener("click", () => goToDate(shiftKey(state.date, 1)));

els.chips.addEventListener("click", (event) => {
  if (event.target.closest("#leagueFilterBtn")) {
    openLeagueSheet();
    return;
  }
  const chip = event.target.closest(".chip");
  if (!chip) return;
  state.filter = chip.dataset.filter;
  renderChips();
  renderBoard();
});

els.leagueOptions?.addEventListener("change", (event) => {
  const input = event.target.closest("input[type=checkbox]");
  if (!input) return;
  toggleLeagueFilter(input.value);
});

els.leagueAll?.addEventListener("click", () => {
  state.leagueFilter = null;
  saveLeagueFilter();
  renderLeagueFilterButton();
  renderLeagueSheet();
  renderSidebar();
  renderBoard();
});

els.leagueNone?.addEventListener("click", () => {
  state.leagueFilter = [];
  saveLeagueFilter();
  renderLeagueFilterButton();
  renderLeagueSheet();
  renderSidebar();
  renderBoard();
});

els.leagueSheet?.addEventListener("click", (event) => {
  if (event.target.closest("[data-sheet-close]") || event.target === els.leagueSheet) closeLeagueSheet();
});

function openSettingsSheet() {
  if (!els.settingsSheet) return;
  applyPrefs();
  refreshPushState();
  els.settingsSheet.hidden = false;
  els.settingsSheet.classList.add("is-open");
  document.body.classList.add("sheet-open");
}

function closeSettingsSheet() {
  if (!els.settingsSheet) return;
  els.settingsSheet.hidden = true;
  els.settingsSheet.classList.remove("is-open");
  document.body.classList.remove("sheet-open");
}

els.settingsBtn?.addEventListener("click", openSettingsSheet);
els.settingsSheet?.addEventListener("click", (event) => {
  if (event.target.closest("[data-sheet-close]") || event.target === els.settingsSheet) closeSettingsSheet();
  const theme = event.target.closest("[data-theme-opt]");
  if (theme) setPref("theme", theme.dataset.themeOpt);
  const density = event.target.closest("[data-density-opt]");
  if (density) setPref("density", density.dataset.densityOpt);
});
els.pushToggle?.addEventListener("click", togglePush);
els.pushTest?.addEventListener("click", sendPushTest);
els.clearLocal?.addEventListener("click", () => {
  try {
    localStorage.removeItem(FAV_KEY);
    localStorage.removeItem(PREFS_KEY);
    Object.keys(localStorage).filter((key) => key.startsWith("placar.day.v1.")).forEach((key) => localStorage.removeItem(key));
  } catch {
    // sem localStorage: nada a limpar
  }
  state.favs = { teams: [], leagues: [] };
  state.prefs = { theme: "system", density: "comfortable" };
  state.filter = "all";
  applyPrefs({ animate: true });
  render();
  refreshPushState();
  toast("Dados salvos apagados.");
});
els.liveJump?.addEventListener("click", () => openLive());

systemLight?.addEventListener?.("change", () => {
  if (state.prefs.theme === "system") applyPrefs();
});

function findMatchById(id) {
  const inDay = state.data?.matches?.find((match) => match.id === id);
  if (inDay) return inDay;
  const league = state.leagueData;
  const fromLeague = league
    ? [...league.results, ...league.upcoming, ...league.live].find((match) => match.id === id)
    : null;
  if (fromLeague) return fromLeague;
  if (state.deepMatch && state.deepMatch.id === id) return state.deepMatch;
  if (state.team) {
    return [...state.team.results, ...state.team.upcoming, ...state.team.live].find((match) => match.id === id) || null;
  }
  return null;
}

function handleAreaClick(event) {
  const favTeam = event.target.closest("[data-fav-team]");
  if (favTeam) {
    toggleFavTeam(favTeam.dataset.favTeam);
    return;
  }

  const favLeague = event.target.closest("[data-fav-league]");
  if (favLeague) {
    const id = favLeague.dataset.favLeague;
    const league = (state.data?.leagues || []).find((item) => item.key === id || item.name === id)
      || (state.leagueData?.comp ? { key: state.leagueKey, name: state.leagueData.comp.name, compId: state.leagueData.comp.id } : { key: id, name: id });
    toggleFavLeague(league);
    return;
  }

  const searchItem = event.target.closest("[data-search-match], [data-search-team], [data-search-league]");
  if (searchItem) {
    activateSearchItem(searchItem);
    return;
  }

  const action = event.target.closest("[data-action]");
  if (action) {
    const kind = action.dataset.action;
    if (kind === "retry") load();
    if (kind === "today") goToDate(todayKey());
    if (kind === "leagues") openLeagueSheet();
    if (kind === "nearest") findNearestDay();
    if (kind === "showeverything") {
      state.filter = "all";
      state.query = "";
      if (els.search) els.search.value = "";
      render();
    }
    if (kind === "clear") {
      state.query = "";
      state.filter = "all";
      state.league = null;
      els.search.value = "";
      render();
    }
    return;
  }

  const teamLink = event.target.closest("[data-team]");
  if (teamLink) {
    openTeam(teamLink.dataset.team, teamLink.dataset.comp || null);
    return;
  }

  const compLink = event.target.closest("[data-open-comp]");
  if (compLink) {
    openLeagueByComp(compLink.dataset.openComp);
    return;
  }

  const clip = event.target.closest("[data-clip]");
  if (clip) {
    const host = clip.closest("[data-id]");
    const id = host?.dataset.id || (state.view === "match" ? state.matchId : null);
    if (!id) return;
    state.clip.set(id, clip.dataset.clip);
    if (state.view === "match" && state.matchId === id) openCinema(id);
    else renderMatch();
    return;
  }

  const videoButton = event.target.closest("[data-video]");
  if (videoButton) {
    const host = videoButton.closest("[data-id]");
    const id = host?.dataset.id || (state.view === "match" ? state.matchId : null);
    const match = id ? findMatchById(id) : null;
    if (!match) return;
    const entry = state.videos.get(match.id);
    if (entry?.status === "ready") {
      if (!cinemaVideos(match.id).length) {
        toast("Nenhum vídeo disponível para esta partida.");
        return;
      }
      openCinema(match.id);
      return;
    }
    loadVideos(match);
    return;
  }

  const h2hMore = event.target.closest("[data-h2h-more]");
  if (h2hMore) {
    state.h2hExpanded = state.matchId;
    renderMatch();
    return;
  }

  const h2hRow = event.target.closest(".h2h-row");
  if (h2hRow?.dataset.id) {
    openMatch(h2hRow.dataset.id);
    return;
  }

  const competition = event.target.closest("[data-competition]");
  if (competition) {
    const key = competition.dataset.competition;
    if (!key) return;
    if (state.view === "match") state.matchFrom = "match";
    openLeague(key);
    return;
  }

  const opener = event.target.closest("[data-open]");
  if (opener) {
    openLeague(opener.dataset.open);
    return;
  }

  const head = event.target.closest(".ghead");
  if (head) {
    const section = head.closest(".group");
    const key = section.dataset.group;
    if (state.collapsed.has(key)) state.collapsed.delete(key);
    else state.collapsed.add(key);
    section.classList.toggle("is-collapsed");
    head.setAttribute("aria-expanded", String(!state.collapsed.has(key)));
    return;
  }

  const row = event.target.closest(".mrow");
  if (row) {
    const article = row.closest(".match");
    if (article?.dataset.id) openMatch(article.dataset.id);
  }
}

els.sidebar.addEventListener("click", (event) => {
  const open = event.target.closest("[data-open]");
  if (open) {
    openLeague(open.dataset.open);
    return;
  }
  const item = event.target.closest(".sitem");
  if (!item) return;
  state.league = item.dataset.league || null;
  renderSidebar();
  renderBoard();
  if (window.scrollY > 260) window.scrollTo({ top: 200, behavior: "smooth" });
});

els.leagueView.addEventListener("click", (event) => {
  if (event.target.closest("[data-back]")) {
    closeLeague();
    return;
  }
  if (event.target.closest("[data-lretry]")) {
    const league = leagueByKey(state.leagueKey);
    const compId = league?.compId || state.leagueData?.comp?.id;
    if (compId) {
      state.leagueLoading = true;
      state.leagueError = null;
      renderLeague();
      loadLeague(compId);
    }
    return;
  }
  const tab = event.target.closest("[data-ltab]");
  if (tab) {
    state.leagueTab = tab.dataset.ltab;
    renderLeague();
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }
  const round = event.target.closest("[data-round]");
  if (round) {
    if (state.leagueTab === "results" || state.leagueTab === "upcoming") {
      state.leagueRound[state.leagueTab] = round.dataset.round;
      renderLeague();
    }
    return;
  }
  handleAreaClick(event);
});

let searchTimer;
els.search.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.query = els.search.value;
    if (state.view === "day") renderBoard();
    renderSearchPanel();
  }, 140);
});

els.search.addEventListener("focus", () => {
  if (els.search.value.trim().length >= 2) renderSearchPanel();
});

els.search.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    moveSearchFocus(1);
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    moveSearchFocus(-1);
    return;
  }
  if (event.key === "Enter") {
    const items = [...(els.searchPanel?.querySelectorAll(".sp-item") || [])];
    if (!items.length) return;
    event.preventDefault();
    activateSearchItem(items[state.searchFocus >= 0 ? state.searchFocus : 0]);
    return;
  }
  if (event.key === "Escape") {
    state.query = "";
    els.search.value = "";
    renderSearchPanel();
    els.search.blur();
  }
});

els.searchPanel?.addEventListener("click", (event) => {
  const item = event.target.closest(".sp-item");
  if (item) activateSearchItem(item);
});

document.addEventListener("click", (event) => {
  if (!els.searchPanel || els.searchPanel.hidden) return;
  if (event.target.closest("#searchPanel") || event.target.closest(".search")) return;
  els.searchPanel.hidden = true;
  els.search?.setAttribute("aria-expanded", "false");
});

els.board.addEventListener("click", handleAreaClick);

els.liveView?.addEventListener("click", (event) => {
  if (event.target.closest("[data-back]")) {
    closeLive();
    return;
  }
  if (event.target.closest("[data-live-retry]")) {
    state.loading = true;
    state.error = null;
    renderLive();
    load();
    return;
  }
  if (event.target.closest("[data-live-today]")) {
    closeLiveNow();
    return;
  }
  const card = event.target.closest(".livecard");
  if (card?.dataset.id) openMatch(card.dataset.id);
});

els.teamView?.addEventListener("click", (event) => {
  if (event.target.closest("[data-back]")) {
    closeTeam();
    return;
  }
  if (event.target.closest("[data-team-retry]")) {
    state.teamLoading = true;
    state.teamError = null;
    renderTeam();
    loadTeam();
    return;
  }
  handleAreaClick(event);
});

els.refresh.addEventListener("click", () => load());

els.matchView.addEventListener("click", (event) => {
  if (event.target.closest("[data-back]")) {
    closeMatch();
    return;
  }
  if (event.target.closest("[data-mretry]")) {
    loadMatch();
    return;
  }
  if (event.target.closest("[data-h2h-retry]")) {
    state.h2hError = null;
    state.h2h = null;
    renderMatch();
    return;
  }
  const tab = event.target.closest("[data-mtab]");
  if (tab) {
    if (state.matchTab === "summary" && tab.dataset.mtab !== "summary") stopVideo();
    state.matchTab = tab.dataset.mtab;
    if (history.state?.tag === "match") {
      history.replaceState({ ...history.state, tab: state.matchTab }, "", location.pathname + location.search);
    }
    renderMatch();
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }
  const playerEl = event.target.closest("[data-player]");
  if (playerEl) {
    openPlayer({
      name: playerEl.dataset.player,
      side: playerEl.dataset.side,
      number: playerEl.dataset.number,
      pos: playerEl.dataset.pos,
      photo: playerEl.dataset.photo || null,
      photoRatio: Number(playerEl.dataset.ratio) || null,
    });
    return;
  }
  handleAreaClick(event);
});

els.player?.addEventListener("click", (event) => {
  if (event.target.closest("[data-player-close]")) {
    closePlayer();
    return;
  }
  if (event.target.closest("[data-player-retry]") && state.player) {
    state.player = { ...state.player, status: "loading", error: null };
    state.playerRequest += 1;
    renderPlayer();
    loadPlayer(state.playerRequest);
  }
});

els.cinema?.addEventListener("click", (event) => {
  if (event.target.closest("[data-cinema-close]")) {
    closeCinema();
    return;
  }
  if (event.target.closest("[data-cinema-full]")) {
    toggleCinemaFullscreen();
    return;
  }
  const clip = event.target.closest("[data-cinema-clip]");
  if (clip && state.cinema) {
    state.clip.set(state.cinema, clip.dataset.cinemaClip);
    renderCinema();
  }
});

window.addEventListener("message", handleYouTubeMessage);
window.addEventListener("popstate", () => {
  const entry = history.state;
  if (state.player) {
    closePlayerNow();
    return;
  }
  if (entry?.tag === "player" && entry.name) {
    openPlayer({ name: entry.name });
    return;
  }
  if (state.cinema) {
    closeCinemaNow();
    if (state.view === "match") renderMatch();
    return;
  }
  if (entry?.tag === "cinema") {
    state.cinema = entry.matchId;
    renderCinema();
    return;
  }
  if (entry?.tag === "match") {
    restoreMatch(entry);
    return;
  }
  if (entry?.tag === "league") {
    restoreLeague(entry);
    return;
  }
  if (entry?.tag === "live") {
    state.view = "live";
    state.matchId = null;
    state.matchData = null;
    viewPushed = true;
    render();
    return;
  }
  if (entry?.tag === "team") {
    openTeam(entry.name, entry.comp, { replace: true });
    viewPushed = true;
    return;
  }
  if (state.view === "match") {
    closeMatchNow();
    return;
  }
  if (state.view === "league") {
    closeLeagueNow();
    return;
  }
  if (state.view === "live") {
    closeLiveNow();
    return;
  }
  if (state.view === "team") {
    closeTeamNow();
  }
});

document.addEventListener("keydown", (event) => {
  const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;

  // Enter/espaço no jogador do campo ou do banco abre a ficha.
  const playerTarget = event.target?.closest?.("[data-player]");
  if (!typing && playerTarget && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    playerTarget.click();
    return;
  }

  if (!typing && event.key === "/") {
    event.preventDefault();
    els.search?.focus();
    return;
  }

  if (event.key === "Escape" && state.player) {
    closePlayer();
    return;
  }
  if (event.key === "Escape" && state.cinema) {
    if (document.fullscreenElement) return;
    closeCinema();
    return;
  }
  if (event.key === "Escape" && els.leagueSheet && !els.leagueSheet.hidden) {
    closeLeagueSheet();
    return;
  }
  if (event.key === "Escape" && els.settingsSheet && !els.settingsSheet.hidden) {
    closeSettingsSheet();
    return;
  }
  if (event.key === "Escape" && state.view === "match") {
    closeMatch();
    return;
  }
  if (event.key === "Escape" && state.view === "league") {
    closeLeague();
    return;
  }
  if (event.key === "Escape" && state.view === "live") {
    closeLive();
    return;
  }
  if (event.key === "Escape" && state.view === "team") {
    closeTeam();
    return;
  }

  // Setas dentro de qualquer lista de abas (dias, liga, partida, rodadas).
  const tablist = event.target?.closest?.('[role="tablist"]');
  if (tablist && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
    const tabs = [...tablist.querySelectorAll('[role="tab"]:not([disabled])')];
    const index = tabs.indexOf(event.target);
    if (index >= 0) {
      event.preventDefault();
      const next = tabs[(index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
      next.focus();
      next.click();
      return;
    }
  }

  if (typing) return;

  if (state.view === "day") {
    if (event.key === "ArrowLeft") goToDate(shiftKey(state.date, -1));
    if (event.key === "ArrowRight") goToDate(shiftKey(state.date, 1));
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (state.view === "match") {
    if (state.date === todayKey()) load({ silent: true });
    const match = findMatchById(state.matchId);
    if (match) loadMatch({ silent: true });
    return;
  }
  if (state.date === todayKey() && !state.loading) load({ silent: true });
});

window.addEventListener("resize", () => {
  centerActiveDay();
  syncTopbarHeight();
});

function syncTopbarHeight() {
  const topbar = document.querySelector(".topbar");
  if (!topbar) return;
  const height = Math.round(topbar.getBoundingClientRect().height);
  document.documentElement.style.setProperty("--topbar-h", `${height}px`);
}

syncTopbarHeight();

// Atualiza sozinho quando o dia visível é hoje.
setInterval(() => {
  if (document.visibilityState !== "visible") return;
  if (state.view !== "day") return;
  if (state.date !== todayKey()) return;
  load({ silent: true });
}, POLL_MS);

// A liga aberta também se mantém fresca (sem SSE, este é o único caminho).
setInterval(() => {
  if (document.visibilityState !== "visible") return;
  if (state.view !== "league") return;
  if (!state.leagueData?.comp?.id) return;
  loadLeague(state.leagueData.comp.id);
}, 60_000);

// Tela ao vivo: 15s, como prometido no cabeçalho.
setInterval(() => {
  if (document.visibilityState !== "visible") return;
  if (state.view !== "live") return;
  if (state.date !== todayKey()) return;
  load({ silent: true });
}, 15_000);

// Partida ao vivo aberta: placar, minuto e lances a cada 30s.
let matchTicks = 0;
setInterval(() => {
  if (document.visibilityState !== "visible") return;
  if (state.view !== "match") return;
  matchTicks += 1;
  if (state.date === todayKey() && matchTicks % 2 === 0) load({ silent: true });
  const match = findMatchById(state.matchId);
  if (match && match.state === "in") loadMatch({ silent: true });
}, 30_000);

setInterval(relativeUpdate, 10_000);

window.addEventListener("load", () => {
  centerActiveDay();
  syncTopbarHeight();
});

/* ---------------------------------------------------------------- stream --- */

let lastLeaguePush = 0;
let streamUnavailable = false;

function connectStream() {
  if (!("EventSource" in window) || streamUnavailable) return;

  const stream = new EventSource("/api/stream");

  // Atrás de proxies que bufferizam (túnel do Cloudflare, por exemplo) o stream
  // nunca entrega nada: sem essa parada, o EventSource reconectaria para sempre.
  const watchdog = setTimeout(() => {
    streamUnavailable = true;
    stream.close();
  }, 8000);

  stream.addEventListener("message", (event) => {
    clearTimeout(watchdog);
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (message.type !== "day" || message.tz !== TZ) return;

    if (state.view === "day") {
      if (message.date === state.date) load({ silent: true });
      return;
    }

    if (state.view === "league" && state.leagueData && Date.now() - lastLeaguePush > 45_000) {
      lastLeaguePush = Date.now();
      loadLeague(state.leagueData.comp.id);
      return;
    }

    if (state.view === "match" && Date.now() - lastLeaguePush > 30_000) {
      lastLeaguePush = Date.now();
      if (message.date === state.date) load({ silent: true });
      loadMatch({ silent: true });
    }
  });

  stream.addEventListener("error", () => {
    if (streamUnavailable) return;
    // Sem nada recebido em 8s, o polling assume.
    if (stream.readyState === EventSource.CLOSED) {
      clearTimeout(watchdog);
      streamUnavailable = true;
    }
  });
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

/* ----------------------------------------------------------- instalação --- */

let installPrompt = null;
const installButton = document.getElementById("installBtn");

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
  if (installButton) installButton.hidden = false;
});

window.addEventListener("appinstalled", () => {
  installPrompt = null;
  if (installButton) installButton.hidden = true;
});

installButton?.addEventListener("click", async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  try {
    await installPrompt.userChoice;
  } catch {
    /* ignora */
  }
  installPrompt = null;
  installButton.hidden = true;
});

connectStream();

/* --------------------------------------------------------------- start --- */

// Um reload preserva o estado antigo no histórico; sem limpar, "Voltar"
// reabriria uma tela que não está montada.
if (history.state?.tag) {
  history.replaceState(null, "", location.pathname + location.search);
}

applyPrefs();
if (state.favs.teams.length + state.favs.leagues.length) state.filter = "fav";

const initialRoute = parseRoute();
if (initialRoute.tag === "day" && initialRoute.date) state.date = initialRoute.date;
if (initialRoute.tag === "day") {
  try {
    history.replaceState(null, "", urlFor({ tag: "day" }));
  } catch {
    // sem History API
  }
}

async function resolveRoute(route) {
  if (route.tag === "match") return openMatchByUrl(route.id);
  if (route.tag === "league") return openLeagueByComp(route.compId, { replace: true });
  if (route.tag === "team") return openTeam(route.name, route.comp, { replace: true });
  if (route.tag === "live") return openLive({ replace: true });
  return null;
}

// Túnel rápido muda de endereço a cada reinício. Quem ainda está no antigo
// (que continua vivo por um tempo) é levado ao endereço atual sem perder a tela.
async function syncPublicUrl() {
  try {
    const response = await fetch("/api/url", { headers: { Accept: "application/json" }, cache: "no-store" });
    if (!response.ok) return;
    const data = await response.json();
    if (!data?.url) return;

    // No APK, guarda o endereço público atual (mesmo acessando pelo Wi-Fi):
    // assim a próxima abertura no 4G já tenta o túnel certo.
    try {
      window.PlacarNative?.rememberUrl?.(data.url);
    } catch {
      // fora do APK: sem ponte nativa
    }

    if (!/\.trycloudflare\.com$/i.test(location.hostname)) return;
    const target = new URL(data.url);
    if (target.host.toLowerCase() === location.host.toLowerCase()) return;

    // Só troca depois de confirmar que o endereço novo responde.
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      await fetch(`${target.origin}/manifest.webmanifest?ping=${Date.now()}`, {
        mode: "no-cors",
        cache: "no-store",
        signal: controller.signal,
      });
      clearTimeout(timer);
    } catch {
      return;
    }

    location.replace(`${target.origin}${location.pathname}${location.search}${location.hash}`);
  } catch {
    // sem rede ou endpoint indisponível: segue no endereço atual
  }
}

syncPublicUrl();
load().finally(() => resolveRoute(initialRoute));
if ("serviceWorker" in navigator) refreshPushState();

