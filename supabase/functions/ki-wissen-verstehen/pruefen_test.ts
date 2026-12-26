import { pruefeAntwort } from './pruefen.ts';
const gleich = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`); };
const rooms = [{ id: '1', name: 'Zimmer Luis' }, { id: '2', name: 'Büro' }];
Deno.test('gute Antwort bleibt, unbekannte Räume fallen weg', () => {
  const r = pruefeAntwort({ kategorie: 'besuch', gueltig_von: null, gueltig_bis: '2027-01-03', warmwasser_dauernd: true, raeume: ['Zimmer Luis', 'Keller'], verstanden: 'ok', rueckfrage: null }, rooms, '2026-12-26');
  gleich([r.kategorie, r.gueltig_von, r.gueltig_bis, r.warmwasser_dauernd, r.raeume_genutzt, r.rueckfrage], ['besuch', '2026-12-26', '2027-01-03', true, ['1'], null]);
});
Deno.test('ungültiges Datum, falsche Reihenfolge und leere Antwort', () => {
  gleich(pruefeAntwort({ gueltig_bis: '2026-02-30' }, rooms, '2026-12-26').gueltig_bis, null);
  const r = pruefeAntwort({ gueltig_bis: '2026-01-03' }, rooms, '2026-12-26');
  gleich([r.gueltig_bis, !!r.rueckfrage], [null, true]);
  const l = pruefeAntwort(null, rooms, '2026-12-26');
  gleich([l.kategorie, l.warmwasser_dauernd, l.raeume_genutzt], ['sonstiges', false, []]);
});
