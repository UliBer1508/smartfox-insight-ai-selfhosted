// Antwort von Haiku prüfen: nur bekannte Kategorien und Räume, nur gültige Datumswerte. Test: pruefen_test.ts
const KATEGORIEN = ['warmwasser', 'besuch', 'raum', 'geraet', 'regel', 'sonstiges'];
const datum = (v: unknown) => {
  const t = String(v ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  const d = new Date(`${t}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t ? t : null;
};

export function pruefeAntwort(b: any, rooms: Array<{ id: string; name: string }>, heute: string) {
  const von = datum(b?.gueltig_von) ?? heute;
  let bis = datum(b?.gueltig_bis);
  let rueckfrage: string | null = b?.rueckfrage ? String(b.rueckfrage).slice(0, 300) : null;
  if (bis && bis < von) { bis = null; rueckfrage = 'Das Ende liegt vor dem Anfang – bis wann gilt der Eintrag?'; }
  const namen = new Set((Array.isArray(b?.raeume) ? b.raeume : []).map(String));
  return {
    kategorie: KATEGORIEN.includes(b?.kategorie) ? b.kategorie : 'sonstiges',
    gueltig_von: von, gueltig_bis: bis, warmwasser_dauernd: b?.warmwasser_dauernd === true,
    raeume_genutzt: rooms.filter((r) => namen.has(r.name)).map((r) => r.id),
    verstanden: String(b?.verstanden ?? '').slice(0, 500), rueckfrage,
  };
}
