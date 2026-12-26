// Wissen von Uli (26.12.2026, SQL 68, doc/KONZEPT-KI-WISSEN-2026-12-26.md) – reine Funktionen, Test: wissen_test.ts
// Bewusst nicht in _shared: Eine Änderung dort würde alle Edge Functions neu deployen.
export interface Wissen {
  begriff: string; bedeutung: string; kategorie: string; aktiv: boolean;
  gueltig_von: string; gueltig_bis: string | null; warmwasser_dauernd: boolean; raeume_genutzt: string[] | null;
}

/** Gilt der Eintrag an irgendeinem Tag zwischen von und bis (je einschließlich, JJJJ-MM-TT)? */
export const giltIn = (w: Wissen, von: string, bis: string) =>
  w.aktiv && w.gueltig_von <= bis && (w.gueltig_bis == null || w.gueltig_bis >= von);

/** Räume, die heute laut Wissen genutzt werden – dort schlägt niemand ein tieferes Min oder Normal vor. */
export const genutzteRaeume = (wissen: Wissen[], heute: string) =>
  new Set(wissen.filter((w) => giltIn(w, heute, heute)).flatMap((w) => w.raeume_genutzt ?? []));

/** Für Haiku: alles, was im ausgewerteten Zeitraum galt – auch Abgelaufenes, sonst fehlt die Erklärung für diese Tage. */
export const wissenFuerHaiku = (wissen: Wissen[], von: string, heute: string, raumName: (id: string) => string) =>
  wissen.filter((w) => giltIn(w, von, heute)).map((w) => ({
    begriff: w.begriff, bedeutung: w.bedeutung, kategorie: w.kategorie,
    von: w.gueltig_von, bis: w.gueltig_bis, gilt_heute: giltIn(w, heute, heute),
    warmwasser_heizt_dauernd_nach: w.warmwasser_dauernd, genutzte_raeume: (w.raeume_genutzt ?? []).map(raumName),
  }));
