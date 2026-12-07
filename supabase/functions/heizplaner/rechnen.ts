// Heizplaner – Daten aufbereiten, lernen, planen, gegenrechnen (ohne Datenbank-Zugriff).
// Getrennt von index.ts, damit dieselben Funktionen für die Prüfung mit echten Daten genutzt werden können
// (doc/FIX-PLANER-MODELL-2026-11-13.md).
import {
  BLOCK, SLOTS, STANDARD_PARAM, aufheizen, bewerte, estrichStart, istV2, lernePv, lerneRaum, nachfuehrFaktor, plane,
  prognoseFehler, pvVorhersage, waermeKwh, DT_H,
  type Batterie, type Fenster, type Gewichte, type PlanRaum, type PlanSlot, type PvModell, type RaumParam,
} from './modell.ts';
import { netzGrenze, sonnenuntergangMin, tagesart } from '../_shared/heizregeln.ts';
import { neuerStand, pruefePlan, type Messwert, type PruefStand, type RaumPruefung } from './pruefung.ts';

export const PLAN_AUFBEWAHREN_TAGE = 3;

// ---------------------------------------------------------------- Zeit (Wiener Ortszeit)
const FMT = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
export const wall = (ep: number) => FMT.format(new Date(ep * 1000)).replace(',', '');     // „YYYY-MM-DD HH:MM“
export const wkey = (ep: number) => wall(ep).slice(0, 13);
const minuten = (hhmm: string | null | undefined, fb: string) => { const [h, m] = String(hhmm || fb).split(':').map(Number); return h * 60 + (m || 0); };
/** Epoch-Sekunden von Mitternacht (Wiener Zeit) eines Tages. */
export function mitternacht(tag: string): number {
  let ep = Date.UTC(Number(tag.slice(0, 4)), Number(tag.slice(5, 7)) - 1, Number(tag.slice(8, 10))) / 1000 - 3 * 3600;
  for (let i = 0; i < 24 && wall(ep) !== `${tag} 00:00`; i++) ep += 900;
  return ep;
}

// ---------------------------------------------------------------- Daten aufbereiten
export interface Daten {
  jetzt: number; settings: any; grundlast: number | null; raeume: any[];
  modell: Record<string, { param: RaumParam; heiz_std: number; prior: boolean }> | null;
  // 07.12.2026: last = übliche übrige Last je Stunde (Median, W), gelernt nachts mit pv_lernen (doc/FIX-UEBRIGE-LAST-GEMESSEN-2026-12-07.md)
  pv_modell: { coef: PvModell; last?: LastProfil | null } | null;
  energie15: [number, number, number, number, number, (number | null)?][];   // [b, Verbrauch, PV, SOC, Netz, Auto] – Auto seit SQL 65
  samples15: Record<string, [number, number, number][]> | null;
  wetter: [string, number, number, number][];
  pv_h: [string, number][];
  messwerte?: Record<string, Messwert> | null;      // raum_messwerte (SQL 38)
  pruefung?: { stand?: PruefStand } | null;          // letzter Stand der Plan-Prüfung (system_settings planer_pruefung)
  sonnenuntergang?: Record<string, string> | null;   // pv_forecasts.sunset je Tag „HH:MM:SS“ (SQL 45), sonst astronomisch
}
export function aufbereiten(d: Daten) {
  const wet = new Map<string, { dir: number; dif: number; t: number }>((d.wetter ?? []).map(w => [w[0], { dir: Number(w[1]) || 0, dif: Number(w[2]) || 0, t: Number(w[3]) }]));
  const e15 = new Map<number, number[]>((d.energie15 ?? []).map(r => [Number(r[0]), r.map(Number)]));
  const pvIst = new Map<string, number>((d.pv_h ?? []).map(r => [r[0], Number(r[1])]));
  const smp = new Map<string, Map<number, { t: number; h: number }>>();
  for (const [rid, arr] of Object.entries(d.samples15 ?? {})) smp.set(rid, new Map(arr.map(a => [Number(a[0]), { t: Number(a[1]), h: Number(a[2]) }])));
  return { wet, e15, pvIst, smp };
}
export type Aufb = ReturnType<typeof aufbereiten>;

// ---------------------------------------------------------------- Übrige Last (07.12.2026)
// Uli 07.12.2026: Warmwasser und Auto laden mit PV-Überschuss (Smartfox); reicht er nicht, schaltet er von Hand auf Netz.
// Wir haben keinen Zugriff auf den Smartfox – also wissen wir nur aus der Messung, was außer der Heizung verbraucht wird.
// Bisher rechnete der Planer mit fester Grundlast (~350 W) und hielt PV, die Warmwasser/Auto/Sauna bekamen, für frei:
// In der Gegenrechnung „speiste die echte Steuerung 4–7 kWh am Tag ein“ (gemessen 0,3–0,7) und die KI „sparte“ genau das.
// Jetzt: übrige Last = gemessener Verbrauch − Heizung (Heizanteil × Raumleistung), nie unter der Grundlast.
/** Grundlast in W (gemessen, raum_leistung_messung „Grundlast“). */
export const grundlastVon = (d: Daten) => Number(d.grundlast) || 240;
export type LastProfil = Record<string, number>;     // Stunde Wiener Zeit „0“…„23“ → W
/** Übrige Last je Viertelstunde (W), nur wo Energie- und Raumdaten vorliegen. */
export function uebrigeLast(d: Daten, a: Aufb): Map<number, number> {
  const p = new Map<string, number>((d.raeume ?? []).map((r: any) => [r.id, Number(r.p) || 800]));
  const gl = grundlastVon(d);
  const out = new Map<number, number>();
  for (const [ep, e] of a.e15) {
    let heiz = 0, n = 0;
    for (const [rid, m] of a.smp) { const x = m.get(ep); if (x && p.has(rid)) { heiz += x.h * p.get(rid)!; n++; } }
    if (n === 0 || !Number.isFinite(e[1])) continue;       // ohne Raumdaten keine Aussage über den Heizanteil
    out.set(ep, Math.max(gl, e[1] - heiz));
  }
  return out;
}
/** Ladeleistung der Wallboxen (W) je Viertelstunde – energy_readings.auto_w aus dem Wallbox-Backend (SQL 43/65). */
const autoW = (a: Aufb, ep: number) => { const v = a.e15.get(ep)?.[5]; return v != null && Number.isFinite(v) ? Math.max(0, v) : 0; };
/**
 * Übliche übrige Last OHNE Auto je Stunde (Warmwasser, Sauna, Haus): Median aller gemessenen Viertelstunden der Stunde.
 * Das Auto ist herausgerechnet – es lädt unregelmäßig (Smartfox mit Überschuss oder von Hand) und wird im Plan mit der
 * gerade gemessenen Ladeleistung gerechnet (doc/SCHNITTSTELLEN-HAUS-VENEDIGER.md §4/§5).
 */
export function lerneLastProfil(d: Daten): LastProfil {
  const a = aufbereiten(d);
  const gl = grundlastVon(d);
  const je = new Map<number, number[]>();
  for (const [ep, w] of uebrigeLast(d, a)) {
    const h = Number(wall(ep).slice(11, 13));
    if (!je.has(h)) je.set(h, []);
    je.get(h)!.push(Math.max(gl, w - autoW(a, ep)));
  }
  const out: LastProfil = {};
  for (const [h, xs] of je) {
    if (xs.length < 8) continue;
    const s = [...xs].sort((x, y) => x - y);
    out[String(h)] = Math.round(s[Math.floor((s.length - 1) / 2)]);   // unterer Median: keine versteckte Reserve
  }
  return out;
}
export const AUTO_HALTEN_SLOTS = 4;   // lädt das Auto gerade, rechnet der Plan die nächste Stunde mit dieser Leistung
/**
 * Übrige Last für den Plan: Profil (ohne Auto) je Stunde, am Anfang übergehend von der gerade gemessenen Last ohne Auto,
 * plus das Auto mit der gerade gemessenen Ladeleistung für die nächste Stunde. Keine zusätzliche Warmwasser-Reserve
 * (doc/memory/hotwater-smartfox-autonomous.md): gerechnet wird nur mit Gemessenem bzw. dem gemessenen Üblichen.
 */
export function lastVorhersage(d: Daten, a: Aufb, start: number): (ep: number, i: number) => number {
  const gl = grundlastVon(d);
  const prof = d.pv_modell?.last ?? null;
  const ausProfil = (ep: number) => Math.max(gl, Number(prof?.[String(Number(wall(ep).slice(11, 13)))] ?? gl));
  const last = uebrigeLast(d, a);
  const vorher = [start - 900, start - 1800].filter(ep => last.has(ep));
  const mittel = (xs: number[]) => xs.reduce((s, v) => s + v, 0) / xs.length;
  const restJetzt = vorher.length ? mittel(vorher.map(ep => Math.max(gl, last.get(ep)! - autoW(a, ep)))) : null;
  const autoJetzt = vorher.length ? mittel(vorher.map(ep => autoW(a, ep))) : 0;
  return (ep: number, i: number) => {
    const pr = ausProfil(ep);
    const rest = restJetzt == null || i >= 4 ? pr : Math.max(gl, restJetzt + (pr - restJetzt) * (i / 4));
    return rest + (i < AUTO_HALTEN_SLOTS ? autoJetzt : 0);
  };
}

export function fensterFuer(a: Aufb, rid: string, alleH: number, laengeH: number): Fenster[] {
  const m = a.smp.get(rid);
  if (!m) return [];
  const out: Fenster[] = [];
  for (const t0 of [...m.keys()].sort((x, y) => x - y)) {
    if (t0 % (alleH * 3600) !== 0) continue;
    const st = Array.from({ length: laengeH * 4 }, (_, i) => t0 + 900 * i);
    if (!st.every(x => m.has(x) && a.e15.has(x) && a.wet.has(wkey(x)))) continue;
    const T0 = m.get(t0)!.t;
    const hz = Array.from({ length: 48 }, (_, i) => t0 - 900 * (48 - i));
    out.push({
      t0, T0,
      histT: hz.map(x => m.get(x)?.t ?? T0), histH: hz.map(x => m.get(x)?.h ?? 0),
      h: st.map(x => m.get(x)!.h), tout: st.map(x => a.wet.get(wkey(x))!.t),
      pvkw: st.map(x => a.e15.get(x)![2] / 1000),
      tIst: st.map(x => m.get(x + 900)?.t ?? null),
    });
  }
  return out;
}

export function gewichte(s: any): Gewichte {
  const buy = Number(s?.electricity_price_kwh_cent) || 30, feed = Number(s?.feed_in_price_kwh_cent) || 8;
  return { ziel: Number(s?.planer_gewicht_ziel ?? 0.6), unter: Number(s?.planer_gewicht_unter ?? 2), sicher: 30, ueber: 0.2,   // sicher: unter Min – praktisch verboten (seit 14.11.2026 ohne Abstand)
           einspeiseFaktor: Math.min(1, feed / buy), batterieRest: 0.9,
           // 13.11.2026: Wärme im Estrich am Planende zählt wie Restladung der Batterie – sonst „spart“ der Plan, indem er
           // den Wärmespeicher des Hauses leert (Gegenrechnung 12.11.: 12,8 statt 40,9 kWh Heizen bei wärmeren Räumen).
           waermeRest: 0.9,
           // 13.11.2026 abends: MEHR Wärme am Planende zählt nur wie PV-Strom, der sonst eingespeist würde (+ kleiner
           // Aufschlag). Mit 0,9 kostete Heizen aus dem Netz in den Estrich rechnerisch nur 10 % – der Plan heizte den
           // Wirtschaftsraum 23 h und das Wohnzimmer aus dem Netz über das Ziel (doc/FIX-PLANER-PRUEFUNG-2026-11-13.md).
           waermeMehr: Math.min(0.9, Math.min(1, feed / buy) + 0.05),
           // 16.11.2026: feste Regeln als Rahmen (doc/FIX-REGELN-RAHMEN-FUER-PLANER-2026-11-16.md)
           regeln: true, spielraum: Math.max(0, Number(s?.ziel_abschalt_ueber_c ?? 0.3)) };
}

/** Räume und Slots für einen Plan ab `start` aufbauen. pvVon(ep) liefert die PV je Slot (W). */
export function baue(d: Daten, a: Aufb, start: number, pvVon: (ep: number, i: number) => number,
              T0: (r: any) => number | null, festVon?: (r: any, ep: number, i: number) => 0 | 1 | null,
              abwesend?: (ep: number) => boolean, socStart?: number, lastVon?: (ep: number, i: number) => number) {
  const s = d.settings ?? {};
  const ns = minuten(s.night_start_time, '22:00'), ne = minuten(s.night_end_time, '08:00');
  const base = Number(d.grundlast) || 240;
  const cap = Math.max(0, Number(s.max_grid_heating_power_w ?? 2000));
  // 14.11.2026 (Uli): Min ist die Untergrenze, kein Wert darunter. Der Planer hält Min praktisch hart (Strafe `sicher`
  // ab Min statt ab Min − planer_sicherheit_abstand). Vorlauf und Min-Deckel braucht er nicht: Nachrechnung 14.11. –
  // gleiche Temperaturen, aber 2–5 kWh mehr Netz am Tag (doc/FIX-PLANER-MIN-HART-2026-11-14.md). Beides gilt nur in der
  // Regel-Steuerung (Rückfall).
  const eps = Array.from({ length: SLOTS }, (_, i) => start + 900 * i);
  const nacht = eps.map(ep => { const w = wall(ep); const m = Number(w.slice(11, 13)) * 60 + Number(w.slice(14, 16)); return ns > ne ? (m >= ns || m < ne) : (m >= ns && m < ne); });
  const slots: PlanSlot[] = eps.map((ep, i) => {
    const pv = pvVon(ep, i);
    // 07.12.2026: übrige Last je Slot (gemessen bzw. vorhergesagt) statt fester Grundlast
    const bs = lastVon ? Math.max(base, lastVon(ep, i)) : base;
    return { pv, base: bs, tout: a.wet.get(wkey(ep))?.t ?? 3, pvkw: pv / 1000, capW: cap + Math.max(0, pv - bs) };
  });
  const raeume: PlanRaum[] = [];
  for (const r of d.raeume) {
    const t0 = T0(r);
    if (t0 == null || !Number.isFinite(t0)) continue;
    const gespeichert = d.modell?.[r.id]?.param;
    const param: RaumParam = istV2(gespeichert) ? gespeichert : STANDARD_PARAM;   // altes Modell → bis zum nächsten Lernen Standard
    const m = a.smp.get(r.id);
    const hz = Array.from({ length: 48 }, (_, i) => start - 900 * (48 - i));
    const S0 = estrichStart(param, hz.map(x => m?.get(x)?.t ?? t0), hz.map(x => m?.get(x)?.h ?? 0), t0);
    const eco = Number(r.eco ?? s.eco_temp ?? 21);
    const unter = Number(r.unter ?? eco - 1.5);
    const nachtZiel = Math.max(Number(r.nacht ?? s.night_temp ?? unter), unter);
    raeume.push({
      id: r.id, name: r.name, p: Number(r.p) || 800, T0: t0, S0, param,
      // Abwesend (Kalender, wie pv-automation „jeder Tag ein Wartetag“): tagsüber Ziel = Untergrenze; PV-Überschuss
      // darf trotzdem bis Komfort laden (das entscheidet die Rechnung über den Einspeisewert).
      ziel: nacht.map((n, i) => (n ? nachtZiel : (abwesend?.(eps[i]) ? unter : eco))), unter: eps.map(() => unter), sicher: eps.map(() => unter),
      max: eps.map(() => Number(r.komfort ?? eco + 1)),   // 07.11.2026: Komfort ist das Maximum (kein eigener Estrich-Wert mehr)
      gewicht: 1 + (12 - (Number(r.prio) || 12)) / 12,
      fest: eps.map((ep, i) => (festVon ? festVon(r, ep, i) : null)),
    });
  }

  // 16.11.2026 – feste Regeln als Rahmen (_shared/heizregeln.ts, dieselbe Regel wie die Steuerung):
  // Sonnentag, wenn die Rest-PV des Tages nach Grundlast und Batterie-Laden reicht, um alle Räume auf Normal zu bringen.
  // Der Bedarf kommt aus dem gelernten Raummodell (Estrich + Luft) statt aus der groben Schätzung der Steuerung.
  // Je Kalendertag im Plan (24 h reichen in den Folgetag): heute mit dem jetzigen Batteriestand, Folgetag mit der
  // Annahme 20 % am Morgen (vorsichtig: eher „kein Sonnentag“ → Normal aus dem Netz erlaubt). Neu gerechnet alle 15 min.
  const untergang = new Map<string, number>();
  const sunsetVon = (tag: string) => {
    if (!untergang.has(tag)) {
      const f = d.sonnenuntergang?.[tag];
      const m = f ? Number(String(f).slice(0, 2)) * 60 + Number(String(f).slice(3, 5)) : NaN;
      untergang.set(tag, Number.isFinite(m) ? m : sonnenuntergangMin(tag, Number(s.latitude) || 47.25, Number(s.longitude) || 12.25));
    }
    return untergang.get(tag)!;
  };
  const minOf = (ep: number) => { const w = wall(ep); return Number(w.slice(11, 13)) * 60 + Number(w.slice(14, 16)); };
  const tagOf = (ep: number) => wall(ep).slice(0, 10);
  const abend = eps.map((ep, i) => !nacht[i] && minOf(ep) >= sunsetVon(tagOf(ep)));
  const cap0 = Number(s.battery_capacity_kwh) || 13.8;
  const tag0 = tagOf(start);
  const normalBedarfWh = raeume.reduce((sum, r) => {
    const eco = Number(d.raeume.find((x: any) => x.id === r.id)?.eco ?? s.eco_temp ?? 21);
    return sum + Math.max(0, waermeKwh(r.param, r.p, Math.max(0, eco - r.T0), Math.max(0, eco - r.S0))) * 1000;
  }, 0);
  const tagesarten: Record<string, ReturnType<typeof tagesart> & { pvRestWh: number; batterieBedarfWh: number; normalBedarfWh: number }> = {};
  for (const tag of [...new Set(eps.map(tagOf))]) {
    const pvRestWh = eps.reduce((sum, ep, i) => sum + ((tagOf(ep) === tag && !nacht[i] && !abend[i]) ? Math.max(0, slots[i].pv - slots[i].base) * DT_H : 0), 0);
    const soc = tag === tag0 ? (socStart ?? 50) : 20;
    const batterieBedarfWh = cap0 * Math.max(0, 1 - soc / 100) * 1000;
    const ta = tagesart(pvRestWh, batterieBedarfWh, normalBedarfWh, false);
    tagesarten[tag] = { ...ta, pvRestWh: Math.round(pvRestWh), batterieBedarfWh: Math.round(batterieBedarfWh), normalBedarfWh: Math.round(normalBedarfWh) };
  }
  eps.forEach((ep, i) => {
    const ta = tagesarten[tagOf(ep)];
    slots[i].sonnentag = ta.sonnentag;
    slots[i].netz = netzGrenze({ nacht: nacht[i], abend: abend[i], sonnentag: ta.sonnentag, abwesend: abwesend?.(ep) });
  });
  return { slots, raeume, eps, nacht, tagesart: tagesarten };
}

export function batterieVon(d: Daten, socProzent: number): Batterie {
  const cap = Number(d.settings?.battery_capacity_kwh) || 13.8;
  const heizMin = Number(d.settings?.heating_min_battery_soc);
  return { eKwh: cap * socProzent / 100, capKwh: cap, minKwh: cap * 0.05, maxLadenW: 5500, maxEntladenW: 5700, eta: 0.95,
           heizMinKwh: Number.isFinite(heizMin) ? cap * heizMin / 100 : cap * 0.75 };
}
export const letzterSoc = (a: Aufb, bis: number) => { let best = -1, soc = 50; for (const [k, v] of a.e15) if (k <= bis && k > best) { best = k; soc = v[3]; } return soc; };
export const r1 = (x: number) => Math.round(x * 10) / 10;

/** Plan rechnen ohne Schreiben (auch für die Prüfung). */
/** Abwesenheiten (presence_periods) als Zeiträume [von, bis − Vorlauf] in Epoch-Sekunden. */
export type Abwesenheit = [number, number][];
export function planAus(d: Daten, nichtSteuerbar: Set<string>, abw: Abwesenheit = [], opt: { regeln?: boolean } = {}) {
  const a = aufbereiten(d);
  const start = Math.floor(d.jetzt / 900) * 900;
  const pvm: PvModell = d.pv_modell?.coef ?? lernePv(a.pvIst, a.wet);

  // Nachführung an der gemessenen PV der letzten 2 vollen Stunden
  let ist2 = 0, vor2 = 0;
  for (let hh = 1; hh <= 2; hh++) {
    const ep = start - hh * 3600;
    const k = wkey(ep);
    const werte = [0, 1, 2, 3].map(q => a.e15.get(Math.floor(ep / 3600) * 3600 + q * 900)?.[2]).filter(v => v != null) as number[];
    if (werte.length) ist2 += werte.reduce((s, v) => s + v, 0) / werte.length;
    vor2 += pvVorhersage(pvm, k, a.wet.get(k));
  }
  const f = nachfuehrFaktor(ist2, vor2);
  const pvVon = (ep: number, i: number) => pvVorhersage(pvm, wkey(ep), a.wet.get(wkey(ep))) * (1 + (f - 1) * Math.max(0, 1 - (i * 0.25) / 4));

  const jetztMs = d.jetzt * 1000;
  const fest = (r: any, ep: number) => {
    if (r.auto === false) return (ep === start && r.heizt) ? 1 : 0;                                        // Automatik aus: nicht planen
    if (nichtSteuerbar.has(r.id)) return r.heizt ? 1 : 0;                                                  // nimmt keine Befehle an
    if (r.manuell_bis && new Date(r.manuell_bis).getTime() > ep * 1000) return r.heizt ? 1 : 0;          // manuell: so lassen
    // Plan-Prüfung (13.11.2026): auffälliger Raum – die Regel-Steuerung heizt ihn bis zum Ende der Sperre; der Plan rechnet
    // mit seinem jetzigen Zustand (wie bei „nicht steuerbar“), damit Leistungsgrenze und Batterie stimmen.
    const sp = d.pruefung?.stand?.[r.id];
    if (sp && sp.bis > ep) return r.heizt ? 1 : 0;
    return null;
  };
  const abwesend = (ep: number) => abw.some(([v, b]) => ep >= v && ep < b);
  const { slots, raeume, eps, tagesart: ta } = baue(d, a, start, pvVon, r => (r.t == null ? null : Number(r.t)), fest, abwesend, letzterSoc(a, d.jetzt),
    lastVorhersage(d, a, start));
  const bat = batterieVon(d, letzterSoc(a, d.jetzt));
  const g = { ...gewichte(d.settings), regeln: opt.regeln ?? true };
  const erg = plane(raeume, slots, bat, g);
  // Plan-Prüfung je Raum gegen die Messwerte (13.11.2026): auffällige Räume steuert die Regel-Steuerung
  const pruefung: Record<string, RaumPruefung> = d.messwerte
    ? pruefePlan(raeume, erg.heizen, erg.temp, slots, erg.heizW, d.messwerte, d.pruefung?.stand, d.jetzt)
    : {};
  const stand = neuerStand(pruefung, d.pruefung?.stand, d.jetzt);

  const jetzt = raeume.map((r, i) => {
    const room = d.raeume.find((x: any) => x.id === r.id);
    const planHeizt = erg.heizen[i][0] === 1;
    // nächster Heizbeginn / Heizende im Plan
    const naechstAn = erg.heizen[i].findIndex(v => v === 1);
    const naechstAus = planHeizt ? erg.heizen[i].findIndex(v => v === 0) : -1;
    return {
      room_id: r.id, name: r.name, t: r.T0, plan_heizt: planHeizt, steuerung_heizt: !!room?.heizt,
      manuell: !!(room?.manuell_bis && new Date(room.manuell_bis).getTime() > jetztMs), auto: room?.auto !== false,
      nicht_steuerbar: nichtSteuerbar.has(r.id), ziel: r1(r.ziel[0]), unter: r1(r.unter[0]),
      naechst_an: naechstAn >= 0 ? new Date(eps[naechstAn] * 1000).toISOString() : null,
      bis: naechstAus > 0 ? new Date(eps[naechstAus] * 1000).toISOString() : null,
      t_min: r1(Math.min(...erg.temp[i])), t_max: r1(Math.max(...erg.temp[i])),
      pruefung_ok: pruefung[r.id]?.ok ?? true, pruefung: pruefung[r.id]?.gruende ?? [], hinweis: pruefung[r.id]?.hinweis ?? null,
      geplant_h: pruefung[r.id]?.geplant_h ?? null, erlaubt_h: pruefung[r.id]?.erlaubt_h ?? null,
    };
  });
  const plan = {
    start, slot_min: 15, block: BLOCK,
    pv: slots.map(s => Math.round(s.pv)), heiz: erg.heizW.map(Math.round), netz: erg.netzW.map(Math.round),
    einsp: erg.einspeisW.map(Math.round), bat: erg.batKwh.map(r1), tout: slots.map(s => r1(s.tout)),
    raeume: raeume.map((r, i) => ({ id: r.id, name: r.name, p: r.p, h: erg.heizen[i].join(''), t: erg.temp[i].map(r1),
      ziel: r.ziel.map(r1), unter: r1(r.unter[0]),
      // m2: Raummodell der neuen Form gelernt (13.11.2026). Ohne (Standardwerte) setzt pv-automation den Plan nicht um.
      m2: istV2(d.modell?.[r.id]?.param),
      // Plan-Prüfung (13.11.2026): false → pv-automation steuert diesen Raum nach dem Regelwerk, nicht nach dem Plan
      pruefung_ok: pruefung[r.id]?.ok ?? true })),
    gewichte: g, batterie_start: r1(bat.eKwh), schritte: erg.schritte, waerme_kwh: r1(erg.waermeKwh),
    // 16.11.2026: Regel-Rahmen, nach dem dieser Plan gerechnet ist (Sonnentag, Netzgrenze je Slot)
    regeln: { ...ta, netz: slots.map(x => x.netz === 'min' ? 'm' : 'n').join('') },
  };
  const pvKwh = slots.reduce((s, x) => s + x.pv, 0) / 4000;
  const zeile = {
    start_at: new Date(start * 1000).toISOString(), modus: d.settings?.planer_modus ?? 'schatten', plan, jetzt,
    pv_kwh: r1(pvKwh), heiz_kwh: r1(erg.heizKwh), netz_kwh: r1(erg.netzKwh), einspeis_kwh: r1(erg.einspeisKwh),
    unter_ziel_gradstd: r1(erg.komfortGradStd), unter_grenze_gradstd: r1(erg.unterGradStd), nachfuehrung: Math.round(f * 100) / 100,
  };
  const antwort = { ok: true, start: wall(start), pv_kwh: r1(pvKwh), heiz_kwh: r1(erg.heizKwh), netz_kwh: r1(erg.netzKwh),
           waerme_kwh: r1(erg.waermeKwh), nachfuehrung: f,
           jetzt: jetzt.filter(j => j.plan_heizt || j.steuerung_heizt).map(j => `${j.name}: Planer ${j.plan_heizt ? 'heizt' : '–'}, Steuerung ${j.steuerung_heizt ? 'heizt' : '–'}`) };
  return { zeile, antwort, erg, raeume, pruefung, stand };
}

/** Lernen ohne Schreiben (auch für die Prüfung „pruefen“). */
export function lerneAus(d: Daten, raumId: string, tage: number, priorVon?: Record<string, RaumParam>) {
  const a = aufbereiten(d);
  const r = d.raeume.find((x: any) => x.id === raumId);
  if (!r) throw new Error(`Raum ${raumId} unbekannt`);
  const wins = fensterFuer(a, raumId, 6, 24);
  if (wins.length < 4) return { ok: false as const, raum: r.name, grund: `zu wenig Daten (${wins.length} Fenster)` };
  const heizStd = [...(a.smp.get(raumId)?.values() ?? [])].reduce((s, x) => s + x.h, 0) / 4;
  // Prior: Median der Räume mit viel eigener Heizerfahrung (gespeicherte Modelle der neuen Form)
  const quelle: [string, { param: RaumParam; heiz_std: number; prior: boolean }][] = priorVon
    ? Object.entries(priorVon).map(([id, p]) => [id, { param: p, heiz_std: 99, prior: false }])
    : Object.entries(d.modell ?? {}) as any;
  const gute = quelle.filter(([id, m]) => id !== raumId && !m.prior && Number(m.heiz_std) >= 15 && istV2(m.param)).map(([, m]) => m.param);
  const med = (xs: number[]) => { const s = [...xs].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const prior: RaumParam = gute.length >= 2
    ? { v: 2, k: med(gute.map(p => p.k)), g: med(gute.map(p => p.g)), u: med(gute.map(p => p.u)),
        r: med(gute.map(p => p.r)), s: 0, c: med(gute.map(p => p.c)) }
    : STANDARD_PARAM;
  const pw = heizStd >= 15 ? 0 : heizStd >= 3 ? 0.02 : 0.2;
  const p = lerneRaum(wins, prior, pw);
  const fe = prognoseFehler(p, fensterFuer(a, raumId, 3, 12), 47);
  const rund = (x: number, n: number) => +x.toFixed(n);
  const zeile = {
    room_id: raumId, raum: r.name,
    param: { v: 2 as const, k: rund(p.k, 5), g: rund(p.g, 4), u: rund(p.u, 4), r: rund(p.r, 3), s: rund(p.s, 4), c: rund(p.c, 4),
             // zur Anzeige: Aufheizen von Estrich + Raum zusammen (°C/h)
             auf: rund(aufheizen(p), 3) },
    fehler_12h: Number.isFinite(fe.modell) ? +fe.modell.toFixed(2) : null, gleich_12h: Number.isFinite(fe.gleich) ? +fe.gleich.toFixed(2) : null,
    heiz_std: +heizStd.toFixed(1), prior: pw > 0, tage, gelernt_at: new Date().toISOString(),
  };
  return { ok: true as const, zeile, fenster: wins.length };
}

/** Gegenrechnung eines Tages ohne Schreiben. */
/** Grundlage der Gegenrechnung eines Tages: Räume und Slots ab Mitternacht mit echter PV, Batterie, tatsächliches
 *  Heizen und dessen Bewertung. 22.11.2026 ausgelagert, damit EMHASS (emhass.ts) mit genau denselben Daten rechnet. */
export function vergleichBasis(d: Daten, tag: string, nichtSteuerbar: Set<string>, opt: { regeln?: boolean } = {}) {
  const a = aufbereiten(d);
  const g0 = mitternacht(tag);
  const pvEcht = (ep: number) => a.e15.get(ep)?.[2] ?? 0;
  const T0 = (r: any) => a.smp.get(r.id)?.get(g0)?.t ?? null;
  // Räume, die keine Befehle annehmen: auch im Plan so, wie sie wirklich geheizt haben
  const fest = (r: any, ep: number) => (nichtSteuerbar.has(r.id) ? ((a.smp.get(r.id)?.get(ep)?.h ?? 0) >= 0.5 ? 1 : 0) : null);
  // 07.12.2026: gemessene übrige Last (Warmwasser, Auto, Sauna …) – sonst hält das Modell deren PV für frei
  const last = uebrigeLast(d, a);
  const profil = lastVorhersage(d, a, Number.MAX_SAFE_INTEGER);   // nur Profil (kein „jetzt“), falls eine Viertelstunde fehlt
  const b = baue(d, a, g0, pvEcht, T0, fest, undefined, letzterSoc(a, g0), (ep, i) => last.get(ep) ?? profil(ep, i));
  const bat = batterieVon(d, letzterSoc(a, g0));
  const g = { ...gewichte(d.settings), regeln: opt.regeln ?? true };
  const heizIst = b.raeume.map(r => b.eps.map(ep => a.smp.get(r.id)?.get(ep)?.h ?? 0));
  const eIst = b.raeume.length ? bewerte(b.raeume, b.slots, bat, g, heizIst) : null;
  return { a, g0, b, bat, g, heizIst, eIst, socStart: letzterSoc(a, g0) };
}

/** Kurzform eines bewerteten Plans für heizplan_vergleich. */
export const kurzErgebnis = (e: any) => ({ heiz_kwh: r1(e.heizKwh), netz_kwh: r1(e.netzKwh), einspeis_kwh: r1(e.einspeisKwh),
  unter_ziel_gradstd: r1(e.komfortGradStd), unter_grenze_gradstd: r1(e.unterGradStd), waerme_kwh: r1(e.waermeKwh) });

export function vergleichAus(d: Daten, tag: string, nichtSteuerbar: Set<string>, opt: { regeln?: boolean } = {}): any {
  const { a, b, bat, g, eIst: eIstOderNull } = vergleichBasis(d, tag, nichtSteuerbar, opt);
  if (b.raeume.length === 0 || !eIstOderNull) return { ok: false, grund: 'keine Temperaturen um Mitternacht' };
  const eIst = eIstOderNull;
  const ePlan = plane(b.raeume, b.slots, bat, g);
  // Modellprüfung: Simulation mit echter Heizung gegen gemessene Temperaturen
  let abw = 0, n = 0;
  b.raeume.forEach((r, i) => b.eps.forEach((ep, j) => { const t = a.smp.get(r.id)?.get(ep + 900)?.t; if (t != null) { abw += Math.abs(eIst.temp[i][j] - t); n++; } }));
  const netzGem = b.eps.reduce((s, ep) => s + Math.max(0, a.e15.get(ep)?.[4] ?? 0), 0) / 4000;
  // waerme_kwh: gespeicherte Wärme am Tagesende gegenüber Mitternacht (Estrich + Luft). Ein Plan, der weniger heizt,
  // aber den Speicher leert, ist nicht besser – deshalb steht die Wärme dabei (13.11.2026).
  const kurz = kurzErgebnis;
  // Fairer Vergleich (13.11.2026): Netz des Planers, bereinigt um die Wärme, die er am Tagesende mehr (oder weniger) im
  // Haus gespeichert hat als die Steuerung. Die frühere Spalte „Planer bei gleichem Komfort“ (Komfort-Gewicht skaliert)
  // entfällt: Mit dem Wert der Restwärme leerte sie den Estrich und war nicht mehr vergleichbar.
  // 16.11.2026 (Uli: Gegenrechnung jeden Morgen in „Wo stehen wir?“): Regel-Rahmen, Tagesart und ob der Plan an einem
  // Sonnentag/nachts ohne PV über Min geheizt hätte (soll mit Regel-Rahmen 0 sein).
  // gezählt: Viertelstunden, in denen der Plan ohne PV-Überschuss heizt und der Raum dabei über Min + Spielraum kommt
  const spiel = Number(g.spielraum ?? 0.3);
  let netzUeberMin = 0;
  // Gleiche Rechnung wie die Prüfung im Planer: PV, die nach den anderen heizenden Räumen frei bleibt; feste Räume
  // (nehmen keine Befehle an) zählen nicht, die steuert der Plan nicht.
  b.raeume.forEach((r, i) => b.slots.forEach((sl, j) => {
    if (ePlan.heizen[i][j] !== 1 || r.fest[j] != null || sl.netz !== 'min') return;
    if (sl.pv - sl.base - (ePlan.heizW[j] - r.p) >= 0.5 * r.p) return;
    if (ePlan.temp[i][j] > r.unter[j] + spiel + 1e-6) netzUeberMin += 0.25;
  }));
  const ta = b.tagesart?.[tag];
  const planer = { ...kurz(ePlan), netz_bereinigt_kwh: r1(ePlan.netzKwh - (ePlan.waermeKwh - eIst.waermeKwh)),
    regeln: g.regeln !== false, sonnentag: ta?.sonnentag ?? null, sonnen_ratio: ta?.ratio == null ? null : r1(ta.ratio),
    netz_ueber_min_h: r1(netzUeberMin) };
  return { ok: true, tag, netz_gemessen_kwh: r1(netzGem), steuerung: kurz(eIst), planer,
    planer_gleich: null,
    modell_abw: n ? Math.round(abw / n * 100) / 100 : null, erstellt_at: new Date().toISOString() };
}


/** PV-Vorhersage je Stunde lernen – nur vergangene Stunden mit gemessener PV. */
export function pvLernenAus(d: Daten): PvModell {
  const a = aufbereiten(d);
  return lernePv(a.pvIst, new Map([...a.wet].filter(([k]) => a.pvIst.has(k))));
}
