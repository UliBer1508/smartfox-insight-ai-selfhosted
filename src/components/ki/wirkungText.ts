// Wirkung einer genehmigten Änderung als Text – EINE Stelle für alle Ansichten (10.12.2026, SQL 66).
// Quelle: ki_vorschlaege.wirkung, geschrieben von ki_wirkung() (7 Tage vorher / 7 Tage nachher, Raum bzw. Haus,
// Sonne herausgerechnet, mit Messunsicherheit). Ältere Einträge (3-Tage-Bericht) werden als „alte Messung“ gezeigt.
// doc/FIX-WIRKUNG-UND-RAEUME-2026-12-10.md

export type Wirkung2 = {
  version?: number; urteil?: string; final?: boolean; ab?: string; ebene?: 'raum' | 'haus'; raum?: string | null;
  tage_vorher?: number; tage_nachher?: number;
  kwh_tag_vorher?: number | null; kwh_tag_nachher?: number | null; kwh_tag_erwartet?: number | null;
  aenderung_pct?: number | null; unsicherheit_pct?: number | null;
  unter_min_vorher?: number | null; unter_min_nachher?: number | null; unter_min_einheit?: string;
  ueberlagert?: Array<{ id: string; titel: string }>; grund?: string | null;
};

export type Ampel = 'gut' | 'schlecht' | 'neutral';

const z = (v: number | null | undefined, st = 2) =>
  v == null || !isFinite(Number(v)) ? '–' : Number(v).toLocaleString('de-DE', { minimumFractionDigits: st, maximumFractionDigits: st });
const pct = (v: number | null | undefined) => (v == null ? '' : `${Number(v) > 0 ? '+' : ''}${v} %`);

/** Kurzes Urteil + Ampel. `nrVon` übersetzt überlagernde Vorschläge in ihre Nummer (Verlauf), sonst Anzahl. */
export function wirkungText(w: Wirkung2 | null | undefined, nrVon?: (id: string) => number | null): { kurz: string; text: string; ampel: Ampel } {
  if (!w) return { kurz: 'zu früh', text: 'Wirkung wird 7 Tage lang gemessen', ampel: 'neutral' };
  if (Number(w.version) !== 2) return { kurz: 'alte Messung', text: 'alte 3-Tage-Messung (maß vor allem das Wetter) – wird nicht mehr gewertet', ampel: 'neutral' };
  const vorl = w.final ? '' : ` (vorläufig, ${w.tage_nachher ?? 0} von 7 Tagen)`;
  const zahlen = w.kwh_tag_vorher != null && w.kwh_tag_nachher != null
    ? ` · ${z(w.kwh_tag_vorher)} → ${z(w.kwh_tag_nachher)} kWh am Tag${w.kwh_tag_erwartet != null ? `, erwartet ${z(w.kwh_tag_erwartet)}` : ''}` : '';
  const unsich = w.unsicherheit_pct != null ? ` ±${w.unsicherheit_pct} %` : '';
  switch (w.urteil) {
    case 'weniger': return { kurz: `weniger Strom ${pct(w.aenderung_pct)}`, text: `weniger Heizstrom ${pct(w.aenderung_pct)} (Unsicherheit${unsich})${zahlen}${vorl}`, ampel: 'gut' };
    case 'mehr': return { kurz: `mehr Strom ${pct(w.aenderung_pct)}`, text: `mehr Heizstrom ${pct(w.aenderung_pct)} (Unsicherheit${unsich})${zahlen}${vorl}`, ampel: 'schlecht' };
    case 'nicht trennbar': {
      const ids = (w.ueberlagert ?? []).map(o => (nrVon ? nrVon(o.id) : null)).filter((x): x is number => x != null);
      const mit = ids.length ? `Nr. ${ids.join(', ')}` : `${(w.ueberlagert ?? []).length} anderen Änderungen`;
      return { kurz: 'nicht trennbar', text: `nicht trennbar – im selben Zeitraum geändert: ${mit}${zahlen}`, ampel: 'neutral' };
    }
    case 'nicht messbar':
      return { kurz: 'nicht messbar', text: `nicht messbar – ${w.grund ?? 'kleiner als die Messunsicherheit'}${w.aenderung_pct != null ? ` (${pct(w.aenderung_pct)},${unsich})` : ''}${vorl}`, ampel: 'neutral' };
    default:
      return { kurz: 'zu früh', text: `zu früh – ${w.tage_nachher ?? 0} von 7 Tagen gemessen`, ampel: 'neutral' };
  }
}
