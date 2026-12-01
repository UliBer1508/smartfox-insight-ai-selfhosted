// Haiku-Prüfer (26.11.2026; v2 01.12.2026) – doc/KONZEPT-KI-HAIKU-2026-11-26.md, doc/FIX-HAIKU-V2-BELEGUNG-2026-12-01.md
//
// Läuft am Ende von ki-tagesanalyse, NACH den festen Regeln. Frage: Was kann man besser machen – mit Zahlen?
//
// v2 (Uli, 01.12.2026: „Haiku hat seinen Job zu machen und zu prüfen, was man besser machen kann, und dazu alle
// Daten lesen können.“ – „Unsere KI sollte daraus lernen, wenn ich da bin und nicht da bin.“):
//   - 30 Tage statt 7, Heizstrom je Raum über den GANZEN Tag in kWh (ki_raum_energie, SQL 62) – vorher nur
//     Heizminuten 08–22 Uhr ohne Raumleistung (Haiku hielt 100-W-Räume für Großverbraucher)
//   - Abwesenheits-Kalender, Wärme ohne Heizen am Abend (Kamin/Nutzung), Zweck je Raum (rooms.zweck)
//   - Hausdaten je Tag: PV, Netz, Einspeisung, Batterie, Heizung, Außentemperatur, kWh je Heizgradtag
//   - Gegenrechnung Planer gegen Regeln, Vorhersage-Güte des Raummodells, Einstellungen (Batterie-Grenze …)
//   - vorgerechnet je Raum: anwesend gegen abwesend (kWh je Tag und je Heizgradtag)
//   - jeder Befund mit Maßnahme und geschätzter Ersparnis in kWh je Woche
//   - frühere Haiku-Befunde nach Datum sortiert (vorher zufällige Auswahl → Wiederholungen)
//
// Haiku steuert nichts. Ergebnis:
//   - höchstens 3 Hinweise (art = info, quelle = haiku) mit Maßnahme und Ersparnis (belege)
//   - höchstens 1 Vorschlag (art = vorschlag, quelle = haiku) – nur Werte aus der Whitelist (Stufe „suggest“),
//     geprüft und begrenzt wie die Regel-Vorschläge; Min nie unter Normal − 2, nie in Räumen, deren Zweck es verbietet
//   - je Lauf eine Zeile in ki_haiku_lauf (Tokens, Dauer, Fehler)
//
// Schalter: system_settings.ki_haiku = { aktiv: true|false, modell: 'claude-haiku-5-5' }. Aus = nichts passiert.
// Fehler von Haiku stoppen die Tagesanalyse nie – die Regel-Ergebnisse sind dann schon geschrieben.

const API_URL = 'https://api.anthropic.com/v1/messages';
const TIMEOUT_MS = 90_000;
const MAX_INFOS = 3;
const TAGE = 30;

export interface HaikuKontext {
  gestern: string;
  tage: unknown[];             // TagInfo je Tag (7 Tage, aus ki-tagesanalyse) – nur noch für Tagesart/Note
  naechte: unknown[];          // nacht_raum_kennzahlen (vollständige Nächte, SQL 47)
  rooms: any[];
  whitelist: Map<string, any>; // nur autonomy_level = suggest
  hs: any;                     // heating_settings (max_grid_heating_power_w …)
  regelVorschlaege: any[];     // was die Regeln heute vorschlagen
  regelInfos: any[];
  vorhanden: any[];            // ki_vorschlaege der letzten 60 Tage
  sperre: (key: string, roomId: string | null) => boolean;
}

const BERICHT_TOOL = {
  name: 'bericht',
  description: 'Ergebnis der täglichen Prüfung. Immer genau einmal aufrufen.',
  input_schema: {
    type: 'object',
    properties: {
      befunde: {
        type: 'array', maxItems: MAX_INFOS,
        description: 'Die wichtigsten Verbesserungen, sortiert nach Ersparnis. Leer lassen, wenn es nichts Neues gibt.',
        items: {
          type: 'object',
          properties: {
            titel: { type: 'string', description: 'Ein bis zwei Sätze für Uli: was fällt auf, mit Zahlen und Tagen (TT.MM.).' },
            massnahme: { type: 'string', description: 'Was konkret geändert werden soll (Wert, Raum, Einstellung oder was Uli tun/prüfen soll).' },
            einsparung_kwh_woche: { type: ['number', 'null'], description: 'Geschätzte Ersparnis Heizstrom in kWh je Woche (Rechnung im Beleg). null, wenn es um Komfort/Sicherheit geht.' },
            beleg: { type: 'string', description: 'Rechnung in einem Satz: aus welchen Zahlen die Ersparnis folgt.' },
            tage: { type: 'integer', description: 'An wie vielen Tagen/Nächten das Muster auftrat.' },
          },
          required: ['titel', 'massnahme', 'einsparung_kwh_woche', 'beleg', 'tage'],
        },
      },
      vorschlag: {
        type: ['object', 'null'],
        description: 'Höchstens EIN Wert-Vorschlag, nur aus "erlaubte_werte", nur wenn mindestens 3 Tage dafür sprechen. Sonst null.',
        properties: {
          parameter_key: { type: 'string' },
          raum: { type: ['string', 'null'], description: 'Raumname genau wie in den Daten, bei Hauswerten null.' },
          neu_wert: { type: 'number' },
          titel: { type: 'string' },
          was: { type: 'string' },
          warum: { type: 'string' },
          wirkung_text: { type: 'string' },
          einsparung_kwh_woche: { type: ['number', 'null'] },
          tage_basis: { type: 'integer' },
        },
        required: ['parameter_key', 'raum', 'neu_wert', 'titel', 'was', 'warum', 'wirkung_text', 'einsparung_kwh_woche', 'tage_basis'],
      },
      plateau: {
        type: 'boolean',
        description: 'true, wenn die letzten Wochen kaum noch Verbesserung zeigen und Haiku nur noch als Wächter nötig ist.',
      },
    },
    required: ['befunde', 'vorschlag', 'plateau'],
  },
};

const SYSTEM = `Du bist der Prüfer einer PV-gesteuerten Elektro-Fußbodenheizung (Haus Venediger, Österreich, 12 Räume,
Thermostate). Feste Regeln und ein Planer steuern. Deine Aufgabe: finde, was man besser machen kann, um Heizstrom zu
sparen, ohne Komfort und Sicherheit zu verletzen – und rechne die Ersparnis in kWh je Woche aus.

Grundsätze des Hauses (nie dagegen vorschlagen):
- Min je Raum wird NIE unterschritten – auch nicht bei Abwesenheit oder unbenutzten Räumen. Unbenutzt heißt: auf Min.
- Je Raum drei Temperaturen: Min, Normal, PV-Überschuss (Maximum). Der Estrich ist der Wärmespeicher, er wird
  tagsüber mit PV geladen, nachts wird nur Min gehalten. Nachtende ist 08:00.
- Ziel: so wenig Netzstrom wie möglich, PV-Überschuss zu 100 % nutzen. Fester Stromtarif (~21,5 ct/kWh).
- Wir steuern nur die Thermostate. Batterie-Laden, Warmwasser und Auto regelt der Smartfox. Einstellbar ist nur,
  ab welchem Batterie-Ladestand an Sonnentagen geheizt wird (heating_min_battery_soc).
- Beachte "zweck" je Raum (z. B. Pflanzen, Feuchtigkeit: dort Min nicht senken).
- So wirkt Abwesenheit (Kalender) heute: tagsüber wird Min statt Normal gehalten, PV-Überschuss heizt trotzdem bis
  PV-Max, nachts gilt ohnehin Min. Ist in einem Raum Min = Normal, spart Abwesenheit dort NICHTS – dann ist Min der Hebel.
- Heizen bis PV-Max mit echtem PV-Überschuss ist gewollt (Estrich als Speicher), das ist keine Verschwendung.
  Sparen zählt beim Heizen aus Netz und Batterie ("heiz_netz", "heiz_batt" je Tag).

So arbeitest du:
- Wichtigste Frage: Wo geht der Heizstrom hin (kwh je Raum und Tag), und wo ließe er sich sparen?
- Anwesenheit: "abwesend_h" je Tag kommt aus Ulis Kalender. Vergleiche je Raum anwesend gegen abwesend
  ("vergleich_anwesend_abwesend"). Wird bei Abwesenheit gleich viel oder mehr geheizt, ist das ein Befund.
  "waerme_ohne_heizen_c" (Anstieg 17–24 Uhr ohne Heizen) zeigt Nutzung: im Wohnzimmer den Kamin, sonst Menschen,
  Türen, Nachbarräume. Erkennst du, dass Räume (z. B. Zimmer Luis/Luca) an vielen Tagen unbenutzt sind, sag es.
- Wetter verändert alles: vergleiche über "kwh_je_hgt" (kWh je Heizgradtag = Heizung / (18 − Außentemperatur)) und
  nur ähnliche Tage. Rechne Ersparnis vorsichtig. Faustwert: 1 °C weniger in einem Raum ≈ 6 % weniger Heizstrom dort.
- Prüfe auch: Planer gegen Regeln ("gegenrechnung"), Vorhersage-Güte des Raummodells, ob frühere Vorschläge wirkten.
- Wiederhole nichts aus "fruehere_haiku_befunde" (neueste zuerst) oder "regeln_heute", außer mit neuen Zahlen.
- Nur Muster, die an mindestens 3 Tagen auftreten. Keine Einzel-Ausreißer.
- Ein Vorschlag nur für Werte aus "erlaubte_werte", innerhalb der Grenzen. Lieber kein Vorschlag als ein schwacher.
  Ein Raum, der morgens unter Min liegt, braucht kein höheres Min (Ursache woanders).
- Was laut "wirkung_frueherer_vorschlaege" nicht geholfen hat, nicht erneut vorschlagen.
- "massnahme" ist konkret: Raum, Einstellung, alter → neuer Wert – oder genau eine Sache, die Uli vor Ort prüfen soll.
  Nicht „prüfen, ob die Regel …“, wenn die Daten (min, normal, pv_max je Raum) die Antwort schon zeigen.
- "einsparung_kwh_woche" ist eine Zahl, außer der Befund betrifft nur Komfort oder Sicherheit. Rechne sie im "beleg"
  vor (Faustwert 6 % je °C, Tage pro Woche mit dem Muster, z. B. Abwesenheitstage).
- Steckt hinter dem stärksten Befund ein erlaubter Wert, mach dazu den Vorschlag (mit derselben Ersparnis).
- Schreibe Deutsch, einfache Worte, konkrete Zahlen und Daten (TT.MM.). Keine Fachbegriffe ohne Erklärung.
- Gibt es nichts Neues: befunde leer, vorschlag null.`;

const r1 = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10) / 10);
const r2 = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100);
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const zahl = (v: number, stellen = 1) => v.toFixed(stellen).replace('.', ',');

/** Zusätzliche Daten (v2) – Fehler einzelner Quellen stoppen nichts, sie fehlen dann im Paket. */
async function ladeDaten(sb: any, gestern: string) {
  const von = addDays(gestern, -(TAGE - 1));
  const vonTs = `${von}T00:00:00+01:00`;
  const [re, et, tb, pp, hv, mg, hs] = await Promise.all([
    sb.rpc('ki_raum_energie', { p_von: von, p_bis: gestern }),
    sb.from('energie_tag').select('tag, pv_kwh, verbrauch_kwh, heizung_kwh, netz_kwh, einspeisung_kwh, batt_laden_kwh, batt_entladen_kwh, soc_min, soc_max, stunden')
      .gte('tag', von).lte('tag', gestern).order('tag'),
    sb.from('tages_bewertung').select('tag, aussen_avg, note, pv_prognose_kwh, heiz_pv_kwh, heiz_batt_kwh, heiz_netz_kwh').gte('tag', von).lte('tag', gestern).order('tag'),
    sb.from('presence_periods').select('start_at, end_at, note, source').gte('end_at', vonTs).order('start_at'),
    sb.from('heizplan_vergleich').select('tag, netz_gemessen_kwh, steuerung, planer').gte('tag', addDays(gestern, -13)).lte('tag', gestern).order('tag'),
    sb.from('heizmodell_guete').select('raum, fehler_12h, gleich_12h').gte('tag', addDays(gestern, -6)),
    sb.from('heating_settings').select('heating_min_battery_soc, max_grid_heating_power_w, planer_modus, night_start_time, night_end_time, min_deckel_w').limit(1).maybeSingle(),
  ]);
  for (const [n, r] of Object.entries({ ki_raum_energie: re, energie_tag: et, tages_bewertung: tb, presence_periods: pp, heizplan_vergleich: hv, heizmodell_guete: mg, heating_settings: hs })) {
    if ((r as any).error) console.log(`[ki-tagesanalyse] Haiku-Daten ${n} nicht lesbar: ${(r as any).error.message}`);
  }
  // Zweck und Priorität je Raum (rooms.zweck seit SQL 62 – fehlt die Spalte, ohne Zweck weiter)
  let rz = await sb.from('rooms').select('id, priority, zweck');
  if (rz.error) rz = await sb.from('rooms').select('id, priority');
  const raumExtra = new Map<string, any>(((rz.data ?? []) as any[]).map((r) => [r.id, r]));
  return {
    raumExtra,
    raumTage: ((re.data ?? []) as any[]), energie: ((et.data ?? []) as any[]), bewertung: ((tb.data ?? []) as any[]),
    abwesend: ((pp.data ?? []) as any[]), vergleich: ((hv.data ?? []) as any[]), guete: ((mg.data ?? []) as any[]),
    settings: hs.data ?? null,
  };
}

/** Daten kompakt für das Modell. */
function datenpaket(k: HaikuKontext, d: Awaited<ReturnType<typeof ladeDaten>>) {
  const name = (id: string) => k.rooms.find((r) => r.id === id)?.name ?? id;
  const aussen = new Map<string, number>(d.bewertung.filter((b) => b.aussen_avg != null).map((b) => [String(b.tag), Number(b.aussen_avg)]));
  const hgt = (tag: string) => { const a = aussen.get(tag); return a == null ? null : Math.max(0, 18 - a); };

  const erlaubt = [...k.whitelist.values()].map((w) => ({
    parameter_key: w.parameter_key, scope: w.scope, min: Number(w.min_value), max: Number(w.max_value),
    hinweis: w.parameter_key === 'wait_min_temp' ? 'Min je Raum, nur zwischen Normal − 2 und Normal, nicht wenn der Zweck es verbietet'
      : w.parameter_key === 'max_grid_heating_power_w' ? `Heizleistung ohne Sonne, ganzes Haus, aktuell ${k.hs?.max_grid_heating_power_w ?? '?'} W`
      : w.parameter_key === 'heating_power_w' ? 'gemessene Heizleistung je Raum (nur korrigieren, wenn Messung klar abweicht)' : '',
  }));
  const raeume = k.rooms.filter((r) => r.automation_enabled !== false).map((r) => ({
    raum: r.name, prioritaet: d.raumExtra.get(r.id)?.priority ?? null, leistung_w: r1(r.heating_power_w), min: r1(r.wait_min_temp),
    normal: r1(r.eco_temp), pv_max: r1(r.comfort_temp), zweck: d.raumExtra.get(r.id)?.zweck ?? null,
  }));

  // Je Raum: Tage als Zeilen [tag, kwh, heiz_h, t_min, t_mittel, t_max, abwesend_h, waerme_ohne_heizen_c]
  const proRaum = new Map<string, any[]>();
  for (const x of d.raumTage) {
    const a = proRaum.get(x.raum) ?? [];
    a.push([String(x.tag).slice(5), r1(x.kwh), r1(x.heiz_h), r1(x.t_min), r1(x.t_mittel), r1(x.t_max), r1(x.abwesend_h), r1(x.waerme_ohne_heizen_c)]);
    proRaum.set(x.raum, a);
  }
  const raum_tage = [...proRaum.entries()].map(([raum, tage]) => ({ raum, tage }));

  // Vorgerechnet: anwesend (≤ 2 h weg) gegen abwesend (≥ 16 h weg), je Raum
  const vergleich: any[] = [];
  for (const [raum, zeilen] of proRaum) {
    const grp = (f: (h: number) => boolean) => {
      const xs = d.raumTage.filter((x) => x.raum === raum && f(Number(x.abwesend_h)));
      const kwh = xs.reduce((s, x) => s + Number(x.kwh), 0);
      const g = xs.reduce((s, x) => s + (hgt(String(x.tag)) ?? 0), 0);
      const w = xs.reduce((s, x) => s + Number(x.waerme_ohne_heizen_c), 0);
      return { tage: xs.length, kwh_tag: xs.length ? r1(kwh / xs.length) : null, kwh_je_hgt: g > 0 ? r2(kwh / g) : null,
               waerme_ohne_heizen_c: xs.length ? r1(w / xs.length) : null };
    };
    if (zeilen.length) vergleich.push({ raum, anwesend: grp((h) => h <= 2), abwesend: grp((h) => h >= 16) });
  }

  const tb = new Map<string, any>(d.bewertung.map((b) => [String(b.tag), b]));
  const haus_tage = d.energie.filter((e) => Number(e.stunden ?? 24) >= 20).map((e) => {
    const t = String(e.tag), g = hgt(t);
    const abw = d.raumTage.find((x) => String(x.tag) === t)?.abwesend_h ?? null;
    return {
      tag: t.slice(5), aussen: r1(aussen.get(t)), pv: r1(e.pv_kwh), pv_prognose: r1(tb.get(t)?.pv_prognose_kwh), netz: r1(e.netz_kwh),
      einspeisung: r1(e.einspeisung_kwh), heizung: r1(e.heizung_kwh),
      heiz_pv: r1(tb.get(t)?.heiz_pv_kwh), heiz_batt: r1(tb.get(t)?.heiz_batt_kwh), heiz_netz: r1(tb.get(t)?.heiz_netz_kwh), kwh_je_hgt: g && g > 0 && e.heizung_kwh != null ? r2(Number(e.heizung_kwh) / g) : null,
      batt_laden: r1(e.batt_laden_kwh), batt_entladen: r1(e.batt_entladen_kwh), soc_min: r1(e.soc_min), soc_max: r1(e.soc_max),
      abwesend_h: r1(abw), note: tb.get(t)?.note ?? null,
    };
  });

  const gegenrechnung = d.vergleich.map((v) => ({
    tag: String(v.tag).slice(5), gemessen_netz: r1(v.netz_gemessen_kwh), regeln_netz: r1(v.steuerung?.netz_kwh),
    planer_netz: r1(v.planer?.netz_bereinigt_kwh ?? v.planer?.netz_kwh),
  }));
  const gueteRaum = new Map<string, { m: number[]; g: number[] }>();
  for (const x of d.guete) {
    const e = gueteRaum.get(x.raum) ?? { m: [], g: [] };
    if (x.fehler_12h != null) e.m.push(Number(x.fehler_12h));
    if (x.gleich_12h != null) e.g.push(Number(x.gleich_12h));
    gueteRaum.set(x.raum, e);
  }
  const mittel = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const modell_guete = [...gueteRaum.entries()].map(([raum, e]) => ({ raum, modell_12h_c: r2(mittel(e.m)), bleibt_gleich_12h_c: r2(mittel(e.g)) }));

  const zeitSort = (a: any, b: any) => String(a.created_at ?? a.tag).localeCompare(String(b.created_at ?? b.tag));
  const wirkung = [...k.vorhanden].filter((v) => v.art === 'vorschlag' && v.status !== 'offen').sort(zeitSort).slice(-20).map((v) => ({
    quelle: v.quelle, tag: v.tag, titel: v.titel, status: v.status, urteil: v.wirkung?.urteil ?? null,
    kwh_je_hgt: v.wirkung ? [v.wirkung.kwh_je_hgt_vorher, v.wirkung.kwh_je_hgt_nachher] : null,
  }));
  const frueher = [...k.vorhanden].filter((v) => v.quelle === 'haiku').sort(zeitSort).slice(-12).reverse()
    .map((v) => ({ tag: v.tag, art: v.art, titel: v.titel }));

  return {
    gestern: k.gestern,
    erklaerung_raum_tage: 'je Raum Zeilen [Datum MM-TT, kWh Heizung 0–24 Uhr, Heizstunden, T min, T mittel, T max, Stunden abwesend laut Kalender, Wärme ohne Heizen 17–24 Uhr in °C]',
    einstellungen: d.settings,
    raeume,
    abwesenheiten_kalender: d.abwesend.map((p) => ({ von: p.start_at, bis: p.end_at, art: p.source })),
    haus_tage,
    raum_tage,
    vergleich_anwesend_abwesend: vergleich,
    naechte: (k.naechte as any[]).map((x) => ({
      nacht: x.tag, raum: name(x.room_id), min: r1(x.min_temp), heiz_kwh: r1(x.heiz_kwh), t_morgen: r1(x.t_morgen),
      t_tief: r1(x.t_tief), abkuehl_c_h: x.abkuehl_c_h == null ? null : r2(x.abkuehl_c_h), aussen: r1(x.aussen),
    })),
    gegenrechnung_planer_regeln: gegenrechnung,
    modell_guete,
    erlaubte_werte: erlaubt,
    regeln_heute: [...k.regelVorschlaege.map((v) => `Vorschlag: ${v.titel}`), ...k.regelInfos.map((v) => `Hinweis: ${v.titel}`)],
    wirkung_frueherer_vorschlaege: wirkung,
    fruehere_haiku_befunde: frueher,
  };
}

/** Haiku-Vorschlag prüfen und begrenzen – dieselben Grenzen wie bei den Regeln. null = verworfen (mit Grund im Log). */
function pruefeVorschlag(v: any, k: HaikuKontext, log: string[], raumExtra: Map<string, any> = new Map()) {
  if (!v) return null;
  const wl = k.whitelist.get(v.parameter_key);
  if (!wl) { log.push(`Vorschlag verworfen: ${v.parameter_key} nicht freigegeben`); return null; }
  if (!(Number(v.tage_basis) >= 3)) { log.push('Vorschlag verworfen: weniger als 3 Tage'); return null; }
  let roomId: string | null = null, alt: number, lo = Number(wl.min_value), hi = Number(wl.max_value);
  let einheit = 'W';
  if (wl.scope === 'room') {
    const r = k.rooms.find((x) => x.name === v.raum);
    if (!r) { log.push(`Vorschlag verworfen: Raum „${v.raum}“ unbekannt`); return null; }
    roomId = r.id;
    if (v.parameter_key === 'wait_min_temp') {
      if (r.wait_min_temp == null || r.eco_temp == null) return null;
      alt = Number(r.wait_min_temp); einheit = '°C';
      lo = Math.max(lo, Number(r.eco_temp) - 2); hi = Math.min(hi, Number(r.eco_temp));
      // Zweck verbietet Senken (z. B. Wirtschaftsraum: Pflanzen, Feuchtigkeit)
      if (Number(v.neu_wert) < alt && /min nicht senken/i.test(String(raumExtra.get(r.id)?.zweck ?? ''))) {
        log.push(`Vorschlag verworfen: ${r.name} – Zweck verbietet Min senken`); return null;
      }
    } else if (v.parameter_key === 'heating_power_w') {
      if (r.heating_power_w == null) { log.push('Vorschlag verworfen: Raum ohne Heizleistung'); return null; }
      alt = Number(r.heating_power_w);
    } else { log.push(`Vorschlag verworfen: ${v.parameter_key} wird hier nicht unterstützt`); return null; }
  } else if (v.parameter_key === 'max_grid_heating_power_w') {
    if (k.hs?.max_grid_heating_power_w == null) return null;
    alt = Number(k.hs.max_grid_heating_power_w);
  } else { log.push(`Vorschlag verworfen: ${v.parameter_key} wird hier nicht unterstützt`); return null; }

  let neu = Math.min(hi, Math.max(lo, Number(v.neu_wert)));
  neu = einheit === '°C' ? Math.round(neu * 2) / 2 : Math.round(neu / 100) * 100;
  if (!Number.isFinite(neu) || neu === alt) { log.push('Vorschlag verworfen: kein neuer Wert'); return null; }
  if (k.sperre(v.parameter_key, roomId)) { log.push('Vorschlag verworfen: offen oder kürzlich abgelehnt'); return null; }
  if (k.regelVorschlaege.some((x) => x.parameter_key === v.parameter_key && (x.room_id ?? null) === roomId)) {
    log.push('Vorschlag verworfen: die Regeln schlagen denselben Wert schon vor'); return null;
  }
  const ersparnis = Number(v.einsparung_kwh_woche);
  return {
    quelle: 'haiku', art: 'vorschlag', titel: String(v.titel).slice(0, 200), was: String(v.was), warum: String(v.warum),
    wirkung_text: `${String(v.wirkung_text)}${Number.isFinite(ersparnis) && ersparnis > 0 ? ` Geschätzt ca. ${zahl(ersparnis, 0)} kWh je Woche weniger.` : ''} Nach 3 Tagen prüft der Wirkungsbericht, ob es geholfen hat.`,
    parameter_key: v.parameter_key, scope: wl.scope, room_id: roomId, alt_wert: alt, neu_wert: neu,
    min_wert: lo, max_wert: hi, einheit, tage_basis: Number(v.tage_basis),
    belege: { von: 'haiku', einsparung_kwh_woche: Number.isFinite(ersparnis) ? ersparnis : null },
  };
}

/** Haiku-Prüfung ausführen. Gibt eine kurze Zeile für den Rückblick zurück (oder null). Wirft nie. */
export async function haikuPruefung(sb: any, k: HaikuKontext): Promise<string | null> {
  const { data: s } = await sb.from('system_settings').select('value').eq('key', 'ki_haiku').maybeSingle();
  const cfg = (s?.value ?? {}) as { aktiv?: boolean; modell?: string };
  if (cfg.aktiv !== true) return null;
  const modell = cfg.modell || 'claude-haiku-5-5';
  const key = Deno.env.get('ANTHROPIC_API_KEY');
  const start = Date.now();
  const log: string[] = [];
  const lauf: Record<string, unknown> = { tag: k.gestern, modell, ok: false };

  try {
    if (!key) throw new Error('ANTHROPIC_API_KEY fehlt (Supabase › Edge Functions › Secrets)');
    const daten = await ladeDaten(sb, k.gestern);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    const res = await fetch(API_URL, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: modell, max_tokens: 3000,
        system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
        tools: [BERICHT_TOOL], tool_choice: { type: 'tool', name: 'bericht' },
        messages: [{ role: 'user', content: `Daten (JSON):\n${JSON.stringify(datenpaket(k, daten))}` }],
      }),
    }).finally(() => clearTimeout(t));
    const body = await res.json();
    if (!res.ok) throw new Error(`Anthropic ${res.status}: ${body?.error?.message ?? JSON.stringify(body).slice(0, 300)}`);
    lauf.input_tokens = body.usage?.input_tokens ?? null;
    lauf.output_tokens = body.usage?.output_tokens ?? null;
    const b = body.content?.find((c: any) => c.type === 'tool_use')?.input;
    if (!b) throw new Error('Haiku hat keinen Bericht geliefert');

    const infos = (Array.isArray(b.befunde) ? b.befunde : [])
      .filter((x: any) => x?.titel && Number(x.tage) >= 3)
      .sort((x: any, y: any) => (Number(y.einsparung_kwh_woche) || 0) - (Number(x.einsparung_kwh_woche) || 0))
      .slice(0, MAX_INFOS)
      .map((x: any) => {
        const e = Number(x.einsparung_kwh_woche);
        const spar = Number.isFinite(e) && e > 0 ? ` (ca. ${zahl(e, 0)} kWh/Woche)` : '';
        return {
          quelle: 'haiku', art: 'info', tag: k.gestern, tage_basis: Number(x.tage),
          titel: `Haiku${spar}: ${String(x.titel).slice(0, 400)}`,
          was: x.massnahme ? `Maßnahme: ${String(x.massnahme).slice(0, 400)}` : null,
          warum: x.beleg ? String(x.beleg).slice(0, 400) : null,
          belege: { von: 'haiku', einsparung_kwh_woche: Number.isFinite(e) ? e : null, massnahme: x.massnahme ?? null, beleg: x.beleg ?? null },
        };
      });
    const vorschlag = pruefeVorschlag(b.vorschlag, k, log, daten.raumExtra);
    const zeilen = [...(vorschlag ? [{ ...vorschlag, tag: k.gestern }] : []), ...infos];
    if (zeilen.length) {
      const { error } = await sb.from('ki_vorschlaege').insert(zeilen);
      if (error) throw new Error(`ki_vorschlaege insert: ${error.message}`);
    }
    Object.assign(lauf, { ok: true, befunde: infos.length, vorschlag: !!vorschlag, plateau: b.plateau === true,
      antwort: b, hinweis: log.join(' · ') || null });

    const summe = infos.reduce((s: number, x: any) => s + (Number(x.belege?.einsparung_kwh_woche) || 0), 0);
    const teile: string[] = [];
    if (vorschlag) teile.push('einen Vorschlag');
    if (infos.length) teile.push(infos.length === 1 ? 'einen Hinweis' : `${infos.length} Hinweise`);
    return teile.length
      ? `Haiku hat zusätzlich ${teile.join(' und ')}${summe > 0 ? ` (zusammen ca. ${zahl(summe, 0)} kWh je Woche)` : ''}.`
      : 'Haiku hat nichts Neues gefunden.';
  } catch (e) {
    lauf.fehler = String(e);
    console.error('[ki-tagesanalyse] Haiku', e);
    try { await sb.rpc('protokoll_add', { p_kind: 'fehler', p_room: null, p_title: 'Haiku-Prüfung fehlgeschlagen', p_detail: String(e) }); } catch { /* egal */ }
    return null;
  } finally {
    lauf.dauer_ms = Date.now() - start;
    try { await sb.from('ki_haiku_lauf').upsert(lauf, { onConflict: 'tag' }); } catch { /* egal */ }
  }
}
