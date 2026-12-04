// Haiku-Prüfer an/aus + Bilanz (26.11.2026) – doc/KONZEPT-KI-HAIKU-2026-11-26.md
// v3 (04.12.2026) – doc/KONZEPT-KI-HAIKU-V3-2026-12-04.md: Haiku schlägt alle einstellbaren Werte vor (bis 3 am Tag)
// und Regel-Ideen; einmal pro Woche (Montag) vergleicht ki_wochen_vergleich, ob es wirklich besser wird.
// Hier: einschalten/ausschalten, Bilanz Haiku gegen Regeln (28 Tage), die letzten Wochenvergleiche und genehmigte
// Regel-Ideen, die noch eingebaut werden müssen.
import { useCallback, useEffect, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';

const db = supabase as any; // SQL 61/64 noch nicht in types.ts

type Zahlen = {
  vorgeschlagen?: number; regel_ideen?: number; genehmigt?: number; abgelehnt?: number;
  besser?: number; waermer?: number; gleich?: number; schlechter?: number;
};
type Woche = { bis: string; von: string; urteil: string | null; text: string; netz_batt_je_hgt: number | null; urteil_basis: string | null };
type Bilanz = {
  tage: number; aktiv: boolean | null; haiku: Zahlen; regeln: Zahlen;
  laeufe: number; laeufe_ok: number; plateau_meldungen: number; hinweise: number; kosten_usd: number;
  wochen?: Woche[]; regel_umsetzen?: Array<{ id: string; titel: string; am: string }>;
};

const zeile = (z: Zahlen) =>
  `${z.vorgeschlagen ?? 0} Vorschläge${z.regel_ideen ? ` (davon ${z.regel_ideen} Regel-Ideen)` : ''}, ${z.genehmigt ?? 0} genehmigt, `
  + `davon ${z.besser ?? 0} besser · ${z.waermer ? `${z.waermer} wärmer · ` : ''}${z.gleich ?? 0} gleich · ${z.schlechter ?? 0} schlechter`;

const FARBE: Record<string, string> = {
  besser: 'text-emerald-700 dark:text-emerald-400', wärmer: 'text-sky-700 dark:text-sky-400',
  gleich: 'text-muted-foreground', schlechter: 'text-red-700 dark:text-red-400', unklar: 'text-muted-foreground',
};
const dm = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;

export function HaikuSchalter() {
  const [b, setB] = useState<Bilanz | null>(null);
  const [busy, setBusy] = useState(false);
  const [alleWochen, setAlleWochen] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await db.rpc('ki_haiku_bilanz', { p_tage: 28 });
    if (!error) setB(data as Bilanz);
  }, []);
  useEffect(() => { load(); }, [load]);

  const schalten = async (aktiv: boolean) => {
    setBusy(true);
    try {
      const { data: alt } = await db.from('system_settings').select('value').eq('key', 'ki_haiku').maybeSingle();
      const value = { ...(alt?.value ?? { modell: 'claude-haiku-5-5' }), aktiv, geschaltet: new Date().toISOString() };
      const { error } = await db.from('system_settings').upsert({ key: 'ki_haiku', value }, { onConflict: 'key' });
      if (error) throw error;
      await db.rpc('protokoll_add', { p_kind: 'einstellung', p_room: null,
        p_title: `Haiku-Prüfer ${aktiv ? 'eingeschaltet' : 'ausgeschaltet'}`, p_detail: 'KI › Zu entscheiden' });
      toast.success(aktiv ? 'Haiku prüft ab morgen 10:00 mit.' : 'Haiku ist aus. Die festen Regeln laufen weiter.');
      await load();
    } catch (e: any) {
      toast.error(`Nicht geschaltet: ${e?.message ?? e}`);
    } finally { setBusy(false); }
  };

  if (!b) return null;
  const wochen = b.wochen ?? [];
  const umsetzen = b.regel_umsetzen ?? [];
  return (
    <Card>
      <CardContent className="p-5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-semibold">Haiku prüft mit</h3>
          <Switch checked={b.aktiv === true} disabled={busy} onCheckedChange={schalten} aria-label="Haiku-Prüfer an/aus" />
        </div>
        <p className="text-[15px] text-muted-foreground leading-relaxed">
          Haiku (Sprach-KI) liest jeden Morgen nach den festen Regeln alle Daten und schlägt bis zu drei Werte vor – Min,
          Normal, PV-Max, Priorität, Leistungen, PV-Schwellen, Planer – oder eine Änderung an einer Regel. Haiku steuert
          nichts, du entscheidest. Jeden Montag prüft der Wochenvergleich, ob es wirklich besser geworden ist.
        </p>
        <div className="text-sm leading-relaxed space-y-0.5">
          <p><strong>Letzte {b.tage} Tage – Haiku:</strong> {zeile(b.haiku)}, {b.hinweise} Hinweise.</p>
          <p><strong>Feste Regeln:</strong> {zeile(b.regeln)}.</p>
          <p className="text-muted-foreground">
            {b.laeufe} Läufe ({b.laeufe_ok} ohne Fehler) · Kosten {b.kosten_usd.toFixed(2).replace('.', ',')} $
            {b.plateau_meldungen > 0 && ` · Haiku meldet ${b.plateau_meldungen}× „kaum noch Verbesserung“ – Ausschalten oder nur als Wächter prüfen.`}
          </p>
        </div>

        {umsetzen.length > 0 && (
          <div className="rounded-lg bg-amber-50 p-3 text-sm dark:bg-amber-950/30">
            <strong>Genehmigt, noch nicht eingebaut ({umsetzen.length}):</strong>
            <ul className="mt-1 list-disc pl-5">
              {umsetzen.map((r) => <li key={r.id}>{r.titel} <span className="text-muted-foreground">({dm(String(r.am))})</span></li>)}
            </ul>
            <p className="mt-1 text-muted-foreground">Claude baut diese Regeln ein; erst dann zählt der Wochenvergleich ihre Wirkung.</p>
          </div>
        )}

        <div className="space-y-1.5">
          <h4 className="text-sm font-semibold">Wochenvergleich (jeden Montag)</h4>
          {wochen.length === 0 ? (
            <p className="text-sm text-muted-foreground">Der erste Wochenvergleich kommt am Montag.</p>
          ) : (
            <>
              {(alleWochen ? wochen : wochen.slice(0, 1)).map((w) => (
                <p key={w.bis} className="text-sm leading-relaxed">
                  <span className={`font-semibold ${FARBE[w.urteil ?? 'unklar'] ?? ''}`}>{w.urteil ?? 'unklar'}</span> – {w.text}
                </p>
              ))}
              {wochen.length > 1 && (
                <button type="button" className="text-xs underline text-muted-foreground" onClick={() => setAlleWochen((x) => !x)}>
                  {alleWochen ? 'Nur die letzte Woche' : `Alle ${wochen.length} Wochen zeigen`}
                </button>
              )}
            </>
          )}
          <p className="text-xs text-muted-foreground">
            Maß: Heizstrom aus Netz und Batterie je Heizgradtag (wetterbereinigt; PV-Heizen zählt nicht als Verbrauch) und
            Raum-Stunden unter Min. „wärmer“ = mehr Strom, dafür Min deutlich seltener verfehlt.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
