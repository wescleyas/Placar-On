const UA = { "User-Agent": "Placar/1.5 (https://github.com/wescleyas/placar)", Accept: "application/json" };
const api = async (host, params) => {
  const q = new URLSearchParams({ format: "json", ...params });
  const r = await fetch(`https://${host}/w/api.php?${q}`, { headers: UA, signal: AbortSignal.timeout(15000) });
  return r.json();
};

for (const [en, pt] of [["Lautaro Martínez", "Lautaro Martínez"], ["Andy Diouf", "Andy Diouf"], ["Josep Martínez", null]]) {
  const s = await api("pt.wikipedia.org", { action: "parse", prop: "sections", page: pt || en });
  const list = s?.parse?.sections || [];
  console.log("==", pt || en, "seções:", list.length, list.slice(0, 6).map((x) => x.line).join(" | "));
  const sec = list.find((x) => /^(t[íi]tulos|conquistas|honrarias|pr[êe]mios)/i.test(x.line || ""));
  console.log("  seção títulos:", sec?.line, sec?.index);
  if (sec) {
    const w = await api("pt.wikipedia.org", { action: "parse", prop: "wikitext", page: pt || en, section: sec.index });
    console.log((w?.parse?.wikitext?.["*"] || "").slice(0, 700));
  }
}
