// Wissen für die KI (Tabelle ki_wissen, SQL 68) – doc/KONZEPT-KI-WISSEN-2026-12-26.md
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';

const db = supabase as any; // SQL 68 noch nicht in types.ts
const GEAENDERT = 'ki-wissen-geaendert';

export interface KiWissen {
  id: string; begriff: string; bedeutung: string; kategorie: string; aktiv: boolean;
  gueltig_von: string; gueltig_bis: string | null; warmwasser_dauernd: boolean; raeume_genutzt: string[];
}
export const heuteWien = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Vienna' });
export const giltHeute = (w: KiWissen, heute = heuteWien()) =>
  w.aktiv && w.gueltig_von <= heute && (w.gueltig_bis == null || w.gueltig_bis >= heute);
/** Alle offenen Ansichten neu laden (Übersicht und KI-Tab). */
export const meldeWissenGeaendert = () => window.dispatchEvent(new Event(GEAENDERT));

export function useKiWissen() {
  const [eintraege, setEintraege] = useState<KiWissen[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const { data, error: e } = await db.from('ki_wissen').select('*').order('kategorie').order('begriff');
    setLoading(false);
    setError(e?.message ?? null);
    if (!e) setEintraege((data ?? []) as KiWissen[]);
  }, []);
  useEffect(() => {
    load();
    const id = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 10 * 60_000);
    window.addEventListener(GEAENDERT, load);
    return () => { clearInterval(id); window.removeEventListener(GEAENDERT, load); };
  }, [load]);
  return { eintraege, loading, error, reload: load };
}
