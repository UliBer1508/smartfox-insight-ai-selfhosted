import { genutzteRaeume, giltIn, wissenFuerHaiku, type Wissen } from './wissen.ts';
const gleich = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`); };
const w = (x: Partial<Wissen>): Wissen => ({ begriff: 'Besuch', bedeutung: 'da', kategorie: 'besuch', aktiv: true,
  gueltig_von: '2026-12-23', gueltig_bis: '2027-01-03', warmwasser_dauernd: true, raeume_genutzt: ['luis'], ...x });

Deno.test('Zeitraum: erster und letzter Tag zählen, auch über den Jahreswechsel', () => {
  gleich(['2026-12-22', '2026-12-23', '2027-01-03', '2027-01-04'].map((t) => giltIn(w({}), t, t)), [false, true, true, false]);
  gleich(giltIn(w({ gueltig_bis: null }), '2030-01-01', '2030-01-01'), true);
});
Deno.test('Räume: nur aktive Einträge, die heute gelten', () => {
  gleich([...genutzteRaeume([w({})], '2027-01-03')], ['luis']);
  gleich([...genutzteRaeume([w({})], '2027-01-04')], []);
  gleich([...genutzteRaeume([w({ aktiv: false }), w({ raeume_genutzt: null })], '2026-12-26')], []);
});
Deno.test('Haiku bekommt auch Abgelaufenes aus dem Zeitraum, mit gilt_heute = false', () => {
  const r = wissenFuerHaiku([w({}), w({ aktiv: false })], '2026-12-15', '2027-01-10', (id) => `Zimmer ${id}`);
  gleich([r.length, r[0].gilt_heute, r[0].genutzte_raeume], [1, false, ['Zimmer luis']]);
  gleich(wissenFuerHaiku([w({})], '2027-01-04', '2027-02-02', String).length, 0);
});
