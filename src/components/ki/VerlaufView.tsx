// KI › Verlauf und Wirkung (12.11.2026): lädt energie_stunde / energie_tag (SQL 35) und die genehmigten KI-Vorschläge.
// 10.12.2026: dazu Heizstrom je Raum (raum_verlauf, SQL 66) und die Wirkung je Vorschlag (ki_vorschlaege.wirkung).
import { useEffect, useMemo, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { supabase } from '@/integrations/supabase/client';
import { EStunde, ETag, KiVorschlag, Periode, RaumVerlauf, Vergleich, VerlaufAnsicht } from './VerlaufAnsicht';
import { bereich, heuteWien, vergleichAnker, verschieben, wienMs } from './verlaufZeit';

const db = supabase as any; // Tabellen aus SQL 35 noch nicht in types.ts
const ST = 'stunde, pv_kwh, verbrauch_kwh, heizung_kwh, netz_kwh, einspeisung_kwh, soc_ende';

async function stundenLaden(von: string, bis: string): Promise<EStunde[]> {
  const { data } = await db.from('energie_stunde').select(ST)
    .gte('stunde', new Date(wienMs(von)).toISOString()).lt('stunde', new Date(wienMs(bis)).toISOString()).order('stunde').limit(1000);
  return data ?? [];
}

export function VerlaufView() {
  const [periode, setPeriode] = useState<Periode>('woche');
  const [anker, setAnker] = useState(heuteWien());
  const [vergleich, setVergleich] = useState<Vergleich>('vor');
  const [alleTage, setAlleTage] = useState<ETag[]>([]);
  const [vorschlaege, setVorschlaege] = useState<KiVorschlag[]>([]);
  const [stunden, setStunden] = useState<EStunde[]>([]);
  const [vglStunden, setVglStunden] = useState<EStunde[]>([]);
  const [raeume, setRaeume] = useState<RaumVerlauf | null>(null);
  const [vglRaeume, setVglRaeume] = useState<RaumVerlauf | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);

  const b = useMemo(() => bereich(periode, anker), [periode, anker]);
  const va = vergleichAnker(periode, anker, vergleich);
  const vb = useMemo(() => (va ? bereich(periode, va) : null), [periode, va]);
  const stuendlich = periode === 'tag' || periode === 'woche';

  // Tageswerte (alle – ein Jahr sind 365 Zeilen) und KI-Vorschläge einmal laden, alle 15 min neu
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const [t, k] = await Promise.all([
        db.from('energie_tag').select('*').order('tag').limit(5000),
        db.from('ki_vorschlaege').select('id, entschieden_at, titel, alt_wert, entschieden_wert, einheit, wirkung').eq('art', 'vorschlag').eq('status', 'genehmigt').order('entschieden_at'),
      ]);
      if (!alive) return;
      if (t.error) setFehler(t.error.message.includes('energie_tag') ? 'SQL 35 ist noch nicht ausgeführt.' : t.error.message);
      setAlleTage(t.data ?? []);
      setVorschlaege((k.data ?? []).filter((x: any) => x.entschieden_at).map((x: any) => ({
        id: x.id, wirkung: x.wirkung ?? null,
        ts: Math.floor(Date.parse(x.entschieden_at) / 1000), titel: String(x.titel ?? '').replace(/\?$/, ''),
        wert: `${x.alt_wert ?? '–'} → ${x.entschieden_wert ?? '–'}${x.einheit ? ` ${x.einheit}` : ''}`,
      })));
    };
    load();
    const id = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 15 * 60_000);
    return () => { alive = false; clearInterval(id); };
  }, []);

  // Heizstrom je Raum (SQL 66, raum_tag) für Zeitraum und Vergleich – fehlt die Funktion noch, bleibt der Abschnitt leer
  useEffect(() => {
    let alive = true;
    (async () => {
      const [a, v] = await Promise.all([
        db.rpc('raum_verlauf', { p_von: b.von, p_bis: b.bis }),
        vb ? db.rpc('raum_verlauf', { p_von: vb.von, p_bis: vb.bis }) : Promise.resolve({ data: null }),
      ]);
      if (alive) { setRaeume(a.error ? null : a.data ?? null); setVglRaeume(v.error ? null : v.data ?? null); }
    })();
    return () => { alive = false; };
  }, [b.von, b.bis, vb?.von, vb?.bis]);

  // Stundenwerte nur für Tag und Woche
  useEffect(() => {
    let alive = true;
    if (!stuendlich) { setStunden([]); setVglStunden([]); return; }
    (async () => {
      const [a, v] = await Promise.all([stundenLaden(b.von, b.bis), vb ? stundenLaden(vb.von, vb.bis) : Promise.resolve([])]);
      if (alive) { setStunden(a); setVglStunden(v); }
    })();
    return () => { alive = false; };
  }, [stuendlich, b.von, b.bis, vb?.von, vb?.bis]);

  if (fehler) return <Card><CardContent className="p-4 text-sm text-muted-foreground">{fehler}</CardContent></Card>;
  const tage = alleTage.filter(t => t.tag >= b.von && t.tag < b.bis);
  const vglTage = vb ? alleTage.filter(t => t.tag >= vb.von && t.tag < vb.bis) : [];
  const naechster = verschieben(periode, anker, 1);
  return (
    <Card>
      <CardContent className="p-4">
        <VerlaufAnsicht periode={periode} setPeriode={setPeriode} titel={b.titel}
          zurueck={() => setAnker(verschieben(periode, anker, -1))}
          vor={bereich(periode, naechster).von <= heuteWien() ? () => setAnker(naechster) : null}
          vergleich={vergleich} setVergleich={setVergleich} vglTitel={vb?.titel ?? ''}
          stunden={stunden} vglStunden={vglStunden} tage={tage} vglTage={vglTage} alleTage={alleTage}
          vorschlaege={vorschlaege} raeume={raeume} vglRaeume={vergleich === 'aus' ? null : vglRaeume} vonMs={wienMs(b.von)} bisMs={wienMs(b.bis)} vglVonMs={vb ? wienMs(vb.von) : null} />
      </CardContent>
    </Card>
  );
}
