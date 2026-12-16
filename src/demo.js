// Dados de exemplo usados apenas quando a API não está acessível.
// Serve para a interface nunca abrir vazia e continuar navegável.

const BASE = [
  ["bra.1", "Brasileirão Série A", "Brasil", "🇧🇷", [
    ["Flamengo", "Palmeiras", 16], ["Corinthians", "São Paulo", 18, 30], ["Grêmio", "Internacional", 21],
    ["Atlético-MG", "Cruzeiro", 19], ["Fluminense", "Botafogo", 16, 30],
  ]],
  ["eng.1", "Premier League", "Inglaterra", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", [
    ["Arsenal", "Liverpool", 13, 30], ["Manchester City", "Chelsea", 16], ["Newcastle", "Tottenham", 14],
  ]],
  ["esp.1", "LaLiga", "Espanha", "🇪🇸", [
    ["Real Madrid", "Barcelona", 16, 15], ["Atlético de Madrid", "Sevilla", 14],
  ]],
  ["ita.1", "Serie A", "Itália", "🇮🇹", [
    ["Inter de Milão", "Milan", 15], ["Juventus", "Napoli", 17, 45], ["Roma", "Lazio", 13],
  ]],
  ["ger.1", "Bundesliga", "Alemanha", "🇩🇪", [
    ["Bayern de Munique", "Borussia Dortmund", 13, 30], ["Leverkusen", "RB Leipzig", 15, 30],
  ]],
  ["fra.1", "Ligue 1", "França", "🇫🇷", [
    ["Paris Saint-Germain", "Marseille", 16], ["Lyon", "Monaco", 14],
  ]],
  ["por.1", "Primeira Liga", "Portugal", "🇵🇹", [
    ["Benfica", "Porto", 17], ["Sporting", "Braga", 15],
  ]],
  ["uefa.champions", "UEFA Champions League", "Europa", "🇪🇺", [
    ["Real Madrid", "Manchester City", 16], ["Bayern de Munique", "Inter de Milão", 16],
  ]],
];

const SCORES = [
  [2, 1], [0, 0], [3, 2], [1, 0], [2, 2], [0, 3], [1, 1], [4, 1], [0, 1], [2, 0],
];

function pad(n) {
  return String(n).padStart(2, "0");
}

function team(name, score, winner) {
  const initials = name.replace(/[^A-Za-zÀ-ÿ ]/g, "").split(" ").filter(Boolean)
    .map((w) => w[0]).join("").toUpperCase();
  const short = initials.length >= 3 ? initials.slice(0, 3) : name.slice(0, 3).toUpperCase();
  return { name, short, logo: null, score, pens: null, winner, form: null };
}

export function demoDay(dateStr, tz) {
  const now = new Date();
  const todayKey = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);

  const matches = [];
  let seed = 0;

  for (const [key, name, country, flag, fixtures] of BASE) {
    for (const [home, away, h, m = 0] of fixtures) {
      seed++;
      const kickoff = new Date(`${dateStr}T${pad(h)}:${pad(m)}:00-03:00`);
      if (Number.isNaN(kickoff.getTime())) continue;

      let state = "pre";
      let detail = null;
      let hs = null;
      let as = null;

      if (todayKey > dateStr) {
        state = "post";
        detail = "ENC";
        [hs, as] = SCORES[seed % SCORES.length];
      } else if (todayKey === dateStr) {
        const diffMin = (now.getTime() - kickoff.getTime()) / 60000;
        if (diffMin >= 0 && diffMin < 110) {
          state = "in";
          const minute = Math.min(90, Math.max(1, Math.round(diffMin)));
          detail = minute === 46 ? "INT" : `${minute}'`;
          [hs, as] = SCORES[seed % SCORES.length];
          if (minute < 45) { hs = Math.min(hs, 2); as = Math.min(as, 1); }
        } else if (diffMin >= 110) {
          state = "post";
          detail = "ENC";
          [hs, as] = SCORES[seed % SCORES.length];
        }
      }

      const live = state === "in";
      matches.push({
        id: `demo-${key}-${seed}`,
        leagueKey: key,
        leagueName: name,
        country,
        round: null,
        kickoff: kickoff.toISOString(),
        time: `${pad(h)}:${pad(m)}`,
        state,
        statusText: detail,
        venue: "Estádio municipal",
        home: team(home, state === "pre" ? null : hs, live ? false : hs > as),
        away: team(away, state === "pre" ? null : as, live ? false : as > hs),
      });
    }
  }

  matches.sort((a, b) => a.kickoff.localeCompare(b.kickoff));

  const leagues = [];
  const seen = new Map();
  for (const m of matches) {
    if (!seen.has(m.leagueKey)) {
      const meta = BASE.find((b) => b[0] === m.leagueKey);
      const entry = {
        key: m.leagueKey,
        name: meta[1],
        country: meta[2],
        flag: meta[3],
        logo: null,
        order: leagues.length,
        count: 0,
        live: 0,
      };
      seen.set(m.leagueKey, entry);
      leagues.push(entry);
    }
    const g = seen.get(m.leagueKey);
    g.count++;
    if (m.state === "in") g.live++;
  }

  return { leagues, matches };
}
