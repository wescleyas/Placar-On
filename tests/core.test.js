import test from "node:test";
import assert from "node:assert/strict";

import {
  parseViews,
  parseDuration,
  titleHasScore,
  sameTeamName,
  plain,
  parseGoals,
  parseStats,
  rankVideos,
  relatedVideos,
  embedAllowed,
  cleanWikiText,
  parseInfobox,
  mergeClubs,
  translateHonour,
  parseHonours,
  parseWikiDate,
  wikiAge,
  shiftDateKey,
  historyBetween,
  headToHead,
  healthReport,
} from "../server.js";

/* --------------------------------------------------------- texto --- */

test("plain remove acentos e caixa", () => {
  assert.equal(plain("Málaga CF"), "malaga cf");
  assert.equal(plain(null), "");
  assert.equal(plain("São Paulo"), "sao paulo");
});

test("parseViews entende mil, milhão e separadores", () => {
  assert.equal(parseViews("12 mil visualizações"), 12_000);
  assert.equal(parseViews("1,2 mi de visualizações"), 1_200_000);
  assert.equal(parseViews("1.234.567 visualizações"), 1_234_567);
  assert.equal(parseViews("3.4K views"), 3_400);
  assert.equal(parseViews(""), null);
  assert.equal(parseViews(null), null);
});

test("parseDuration converte mm:ss e hh:mm:ss", () => {
  assert.equal(parseDuration("1:30"), 90);
  assert.equal(parseDuration("10:05"), 605);
  assert.equal(parseDuration("1:02:03"), 3723);
  assert.equal(parseDuration("00:42"), 42);
  assert.equal(parseDuration("abc"), null);
  assert.equal(parseDuration(""), null);
});

/* -------------------------------------------------------- partidas --- */

test("titleHasScore aceita placar direto, invertido e título sem placar", () => {
  assert.equal(titleHasScore("Malaga 0-6 Barcelona | Gols", 0, 6), true);
  assert.equal(titleHasScore("Barcelona 6 x 0 Malaga | Gols", 0, 6), true);
  assert.equal(titleHasScore("Malaga 2-1 Barcelona | Gols", 0, 6), false);
  assert.equal(titleHasScore("Resumo do jogo", null, null), true);
  assert.equal(titleHasScore("Resumo do jogo", 0, 6), true);
});

test("sameTeamName tolera sufixos e acentos", () => {
  assert.equal(sameTeamName("Málaga CF", "Malaga"), true);
  assert.equal(sameTeamName("Real Betis", "Betis"), true);
  assert.equal(sameTeamName("Real Madrid", "Barcelona"), false);
  assert.equal(sameTeamName("", "Barcelona"), false);
  assert.equal(sameTeamName(null, null), false);
});

test("shiftDateKey atravessa mês, ano e datas negativas", () => {
  assert.equal(shiftDateKey("2026-12-12", 1), "2026-12-13");
  assert.equal(shiftDateKey("2026-12-31", 1), "2027-01-01");
  assert.equal(shiftDateKey("2026-03-01", -1), "2026-02-28");
  assert.equal(shiftDateKey("2026-01-05", -10), "2025-12-26");
  assert.equal(shiftDateKey("2026-07-15", 0), "2026-07-15");
});

/* --------------------------------------------------------- lances --- */

test("parseGoals extrai gols, pênalti, assistência e lado", () => {
  const data = {
    Incs: {
      "1": [
        {
          Id: 1,
          Sc: [0, 1],
          Incs: [
            { IT: 36, Min: 12, Nm: 1, Pn: "Lamine Yamal" },
            { IT: 63, Min: 12, Nm: 1, Pn: "Pedri" },
          ],
        },
        { IT: 37, Min: 45, MinEx: 2, Nm: 2, Pn: "Antonio" },
      ],
      "2": [{ IT: 39, Min: 78, Nm: 1, Fn: "Ronald", Ln: "Araújo" }],
    },
  };

  const goals = parseGoals(data);
  assert.equal(goals.length, 3);
  assert.deepEqual(goals.map((goal) => goal.min), [12, 45, 78]);
  assert.equal(goals[0].side, "home");
  assert.equal(goals[0].player, "Lamine Yamal");
  assert.equal(goals[0].assist, "Pedri");
  assert.equal(goals[0].score[1], 1);
  assert.equal(goals[1].side, "away");
  assert.equal(goals[1].type, "pen");
  assert.equal(goals[2].type, "own");
  assert.equal(goals[2].player, "Ronald Araújo");
});

test("parseGoals ignora entrada vazia", () => {
  assert.deepEqual(parseGoals(null), []);
  assert.deepEqual(parseGoals({ Incs: {} }), []);
  assert.deepEqual(parseGoals({ Incs: { "1": [{ IT: 43, Min: 10 }] } }), []);
});

test("parseStats monta as estatísticas por lado", () => {
  const stats = parseStats({
    Stat: [
      { Tnb: 1, Pss: 62, Ths: 14, Shon: 7 },
      { Tnb: 2, Pss: 38, Ths: 6, Shon: 2 },
    ],
  });
  assert.ok(stats.length >= 2);
  const possession = stats.find((stat) => stat.key === "Pss");
  const shots = stats.find((stat) => stat.key === "Ths");
  assert.equal(possession.home, 62);
  assert.equal(possession.away, 38);
  assert.equal(possession.unit, "%");
  assert.equal(shots.home, 14);
  assert.equal(shots.away, 6);
  assert.deepEqual(parseStats({}), []);
});

/* --------------------------------------------------------- vídeos --- */

const META = {
  home: "Málaga CF",
  away: "Barcelona",
  league: "LaLiga",
  homeScore: 0,
  awayScore: 6,
};

function candidate(overrides) {
  return {
    provider: "youtube",
    id: "abc123",
    title: "Malaga 0-6 Barcelona | Todos os gols e melhores momentos",
    length: "4:20",
    channel: "LaLiga",
    ageHours: 10,
    views: 240_000,
    verified: true,
    ...overrides,
  };
}

test("rankVideos descarta live, placar errado, vídeo curto e clipe estrangeiro", async () => {
  const videos = await rankVideos(
    [
      candidate({ id: "ok1" }),
      candidate({ id: "live1", title: "AO VIVO Malaga 0-6 Barcelona" }),
      candidate({ id: "wrong", title: "Malaga 2-1 Barcelona | Gols" }),
      candidate({ id: "short1", length: "0:12" }),
      candidate({ id: "cyr", title: "Малага 0-6 Барселона голы" }),
    ],
    META,
    { probeHd: async () => true },
  );

  assert.deepEqual(videos.map((video) => video.id), ["ok1"]);
  assert.equal(videos[0].hd, true);
  assert.equal(videos[0].thumb, "https://i.ytimg.com/vi/ok1/maxresdefault.jpg");
});

test("rankVideos prioriza HD, canal oficial e audiência", async () => {
  const videos = await rankVideos(
    [
      candidate({ id: "hdOfficial", channel: "LaLiga", verified: true, views: 900_000 }),
      candidate({ id: "noHd", channel: "Canal de futebol", verified: false, views: 40_000 }),
      candidate({ id: "tiny", channel: "Futebol random", verified: false, views: 120 }),
    ],
    META,
    { probeHd: async (id) => id !== "noHd" },
  );

  assert.equal(videos.length, 3);
  assert.equal(videos[0].id, "hdOfficial");
  assert.equal(videos[0].hd, true);
  assert.equal(videos[0].verified, true);
  assert.equal(videos[0].official, true);
  const noHd = videos.find((video) => video.id === "noHd");
  assert.equal(noHd.hd, false);
  assert.equal(videos.filter((video) => video.hd === false).length, 1);
});

test("rankVideos não aceita resumo de outro jogo com a mesma cidade no nome", async () => {
  const meta = { home: "FC Barcelona", away: "Real Madrid CF", league: "La Liga", homeScore: 1, awayScore: 2 };
  const videos = await rankVideos(
    [
      candidate({ id: "atletico", title: "FC BARCELONA 2 - 1 ATLÉTICO DE MADRID | RESUMEN", channel: "LaLiga" }),
      candidate({ id: "real", title: "FC BARCELONA 1 - 2 REAL MADRID | RESUMEN", channel: "LaLiga" }),
    ],
    meta,
    { probeHd: async () => true },
  );
  assert.deepEqual(videos.map((video) => video.id), ["real"]);
});

test("rankVideos bloqueia animação em português e canal de recorte", async () => {
  const videos = await rankVideos(
    [
      candidate({ id: "anim", title: "Málaga x Barcelona 0-6 — animação dos gols" }),
      candidate({ id: "slop", title: "Malaga 0-6 Barcelona | Melhores Momentos", channel: "Cric7 Cool" }),
      candidate({ id: "ok2" }),
    ],
    META,
    { probeHd: async () => true },
  );
  assert.deepEqual(videos.map((video) => video.id), ["ok2"]);
});

test("rankVideos confirma o vídeo no YouTube e exige audiência de verdade", async () => {
  const meta = { home: "Brighton & Hove Albion FC", away: "Everton", league: "Premier League", homeScore: 2, awayScore: 1, kickoff: new Date().toISOString() };
  const infos = {
    espn: { views: 420, seconds: 775, publishedAt: new Date().toISOString(), text: "Brighton Everton melhores momentos" },
    recorte: { views: 18_000, seconds: 90, publishedAt: new Date().toISOString(), text: "Brighton Everton gols" },
  };
  const videos = await rankVideos(
    [
      candidate({ id: "espn", title: "COM GOL DE BARRIGA, BRIGHTON BATE O EVERTON | MELHORES MOMENTOS", channel: "ESPN Brasil", views: 12, length: "12:55" }),
      candidate({ id: "recorte", title: "Brighton 2-1 Everton | Highlights", channel: "Canal de futebol", views: 18_000, length: "1:30" }),
    ],
    meta,
    { probeHd: async () => true, videoInfo: async (id) => infos[id] },
  );
  assert.deepEqual(videos.map((video) => video.id), ["espn"]);
  assert.equal(videos[0].reupload, false);
});

test("rankVideos acha o resumo de time com nome traduzido e não confunde a cidade", async () => {
  const meta = { home: "Inter de Milão", away: "FC Turino", league: "Serie A", homeScore: 3, awayScore: 3 };
  const videos = await rankVideos(
    [
      candidate({ id: "milan", title: "MILAN 3-3 TORINO | HIGHLIGHTS", channel: "Serie A" }),
      candidate({ id: "inter", title: "INTER 3-3 TORINO | HIGHLIGHTS | Serie A 2026/27", channel: "Serie A" }),
    ],
    meta,
    { probeHd: async () => true },
  );
  assert.deepEqual(videos.map((video) => video.id), ["inter"]);
});

test("rankVideos põe na frente o clipe que toca dentro do app", async () => {
  const meta = { home: "Brighton & Hove Albion FC", away: "Everton", league: "Premier League", homeScore: 2, awayScore: 1 };
  const infos = {
    preso: { views: 900_000, seconds: 600, embedOk: false, playStatus: "OK", text: "Brighton Everton melhores momentos" },
    livre: { views: 9_000, seconds: 400, embedOk: true, playStatus: "OK", text: "Brighton Everton melhores momentos" },
  };
  const videos = await rankVideos(
    [
      candidate({ id: "preso", title: "Brighton 2-1 Everton | Melhores Momentos", channel: "ESPN Brasil", views: 900_000, length: "10:00" }),
      candidate({ id: "livre", title: "Brighton 2-1 Everton | Melhores Momentos", channel: "ESPN Brasil", views: 9_000, length: "6:40" }),
    ],
    meta,
    { probeHd: async () => true, videoInfo: async (id) => infos[id] },
  );
  assert.deepEqual(videos.map((video) => video.id), ["livre", "preso"]);
  assert.equal(videos[0].external, false);
  assert.equal(videos[1].external, true);
});

test("embedAllowed ignora a checagem de bot e respeita o embed bloqueado", () => {
  // checagem de bot em português: playableInEmbed vem false, mas o dado não vale
  assert.equal(embedAllowed({ playableInEmbed: false }, { status: "LOGIN_REQUIRED", reason: "Faça login para confirmar que você não é um robô" }), true);
  assert.equal(embedAllowed({ playableInEmbed: false }, { status: "LOGIN_REQUIRED", reason: "Sign in to confirm you\u2019re not a bot" }), true);
  assert.equal(embedAllowed({ playableInEmbed: false }, { status: "LOGIN_REQUIRED", reason: "Faça login para confirmar que você não é um bot" }), true);
  // embed desativado pelo dono, página abrindo normalmente
  assert.equal(embedAllowed({ playableInEmbed: false }, { status: "OK" }), false);
  // restrição de idade: realmente não toca incorporado
  assert.equal(embedAllowed({ playableInEmbed: false }, { status: "LOGIN_REQUIRED", reason: "Faça login para confirmar sua idade" }), false);
  // caso normal
  assert.equal(embedAllowed({ playableInEmbed: true }, { status: "OK" }), true);
});

test("cleanWikiText tira referência, predefinição e link", () => {
  const raw = "[[Serie A]]: [[2020–21 Serie A|2020–21]],<ref>{{cite web|url=x}}</ref> [[Coppa Italia]]";
  assert.equal(cleanWikiText(raw), "Serie A: 2020–21, Coppa Italia");
});

test("parseInfobox lê clubes e posição do infobox", () => {
  const wikitext = "{{Infobox football biography\n| position = [[Midfielder]]\n| years1 = 2020–2023 | clubs1 = [[Paris FC]]\n| years2 = 2023– | clubs2 = [[Inter Milan|Inter]]\n| years3 = 2024 | clubs3 = [[FC Basel]]\n}}";
  const info = parseInfobox(wikitext);
  assert.deepEqual(info.clubs.map((club) => [club.name, club.from, club.to]), [
    ["Paris FC", "2020", "2023"],
    ["Inter", "2023", null],
    ["FC Basel", "2024", null],
  ]);
  assert.equal(info.position, "Midfielder");
});

test("parseHonours agrupa conquistas por time", () => {
  const wikitext = "==Honours==\n'''Inter Milan'''\n*[[Serie A]]: [[2020–21 Serie A|2020–21]]<ref>x</ref>\n*[[Coppa Italia]]: 2022\n'''Argentina'''\n*[[FIFA World Cup]]: [[2022 FIFA World Cup|2022]]\n";
  const groups = parseHonours(wikitext);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].team, "Inter Milan");
  assert.deepEqual(groups[0].items, ["Serie A: 2020–21", "Coppa Italia: 2022"]);
  assert.equal(groups[1].team, "Argentina");
  assert.deepEqual(groups[1].items, ["FIFA World Cup: 2022"]);
});

test("translateHonour põe a conquista em português", () => {
  assert.equal(
    translateHonour("UEFA Champions League runner-up: 2022–23"),
    "Liga dos Campeões da UEFA: vice-campeão em 2022–23",
  );
  assert.equal(translateHonour("Serie A Player of the Month: September 2023"), "Serie A Jogador do Mês: setembro de 2023");
  assert.equal(translateHonour("Copa da Itália: 2021–22"), "Copa da Itália: 2021–22");
});

test("mergeClubs junta passagens seguidas pelo mesmo clube", () => {
  const merged = mergeClubs([
    { name: "Inter Milan", from: "2019", to: "2020", national: false },
    { name: "Inter Milan", from: "2020", to: null, national: false },
    { name: "Racing", from: "2015", to: "2018", national: false },
  ]);
  assert.deepEqual(merged.map((club) => [club.name, club.from, club.to]), [
    ["Racing", "2015", "2018"],
    ["Inter Milan", "2019", null],
  ]);
});

test("parseWikiDate e wikiAge convertem a data do Wikidata", () => {
  assert.equal(parseWikiDate("+1997-08-22T00:00:00Z"), "1997-08-22");
  assert.equal(parseWikiDate("+2018-00-00T00:00:00Z"), "2018");
  assert.equal(parseWikiDate(null), null);
  assert.ok(wikiAge("1997-08-22") >= 28);
  assert.equal(wikiAge(""), null);
});

test("rankVideos devolve no máximo 8 vídeos", async () => {
  const pool = Array.from({ length: 14 }, (_, index) => candidate({ id: `v${index}` }));
  const videos = await rankVideos(pool, META, { probeHd: async () => false });
  assert.equal(videos.length, 8);
  assert.ok(videos.every((video) => video.hd === false));
  assert.ok(videos.every((video) => video.thumb.endsWith("hqdefault.jpg")));
});

test("relatedVideos só aceita clipe do mesmo jogo e do mesmo mando", () => {
  const meta = {
    id: "1",
    home: "Gwangju FC",
    away: "Seoul E-Land FC",
    homeScore: 2,
    awayScore: 1,
    kickoff: new Date().toISOString(),
  };
  const base = { channel: "K League International", length: "10:00", views: 1000, published: "há 1 dia", ageDays: 1 };
  const list = relatedVideos(
    [
      { ...base, id: "a", title: "Gwangju 2-1 Seoul E-Land | Highlights" },
      { ...base, id: "b", title: "Seoul E-Land 2-1 Gwangju | Highlights" },
      { ...base, id: "c", title: "Gwangju 3-0 Seoul | Highlights" },
      { ...base, id: "d", title: "Ventforet Kofu 1-0 Fukushima | Highlights" },
    ],
    meta,
  );
  assert.deepEqual(list.map((video) => video.id), ["a"]);
  assert.equal(list[0].related, true);
});

test("rankVideos aceita resumo estendido de 15 min e corta jogo completo acima de 45 min", async () => {
  const videos = await rankVideos(
    [
      candidate({ id: "long12", length: "12:30", channel: "LaLiga", views: 320_000 }),
      candidate({ id: "extended15", length: "15:40", channel: "LaLiga", views: 320_000 }),
      candidate({ id: "tooLong", length: "46:00", channel: "LaLiga", views: 320_000 }),
    ],
    META,
    { probeHd: async () => true },
  );

  assert.deepEqual(videos.map((video) => video.id).sort(), ["extended15", "long12"]);
  assert.equal(videos[0].seconds, 750);
});

/* -------------------------------------------------------- arquivo --- */

test("historyBetween sem histórico devolve lista vazia", () => {
  assert.deepEqual(historyBetween("Málaga CF", "Barcelona"), []);
});

test("headToHead sem competição não quebra", async () => {
  const data = await headToHead("Málaga CF", "Barcelona", null, "America/Sao_Paulo");
  assert.ok(Array.isArray(data.matches));
  assert.equal(data.matches.length, 0);
  assert.equal(data.totals.matches, 0);
  assert.equal(data.totals.goals, 0);
});

test("healthReport traz versão, uptime e rotas", () => {
  const report = healthReport();
  assert.equal(report.ok, true);
  assert.match(report.version, /^\d+\.\d+\.\d+$/);
  assert.ok(Number.isFinite(report.uptime));
  assert.ok(report.startedAt);
  assert.equal(typeof report.routes, "object");
});
