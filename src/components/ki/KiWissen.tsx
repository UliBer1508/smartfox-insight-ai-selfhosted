// „KI: Gelerntes Wissen“ (26.12.2026) – doc/KONZEPT-KI-WISSEN-2026-12-26.md
// Aufbau wie in der Hausverwaltung (MaxWissenPanel.tsx): anlegen, bearbeiten, ein-/ausschalten, löschen.
// Neu gegenüber Max: Zeitraum, und Haiku liest den Text vor dem Speichern (ki-wissen-verstehen). Uli prüft, dann wird
// gespeichert. Fällt Haiku aus, lassen sich die Felder von Hand ausfüllen.
import { useState } from 'react';
import { Brain, Loader2, Pencil, Plus, RefreshCw, Save, Sparkles, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { Room } from '@/types/room';
import { KiWissen, giltHeute, heuteWien, meldeWissenGeaendert, useKiWissen } from '@/hooks/useKiWissen';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

const db = supabase as any; // SQL 68 noch nicht in types.ts

const KATEGORIEN: Record<string, { label: string; farbe: string }> = {
  warmwasser: { label: 'Warmwasser', farbe: 'bg-sky-100 text-sky-800 border-sky-200' },
  besuch: { label: 'Besuch', farbe: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  raum: { label: 'Raum', farbe: 'bg-violet-100 text-violet-800 border-violet-200' },
  geraet: { label: 'Gerät', farbe: 'bg-slate-100 text-slate-800 border-slate-200' },
  regel: { label: 'Regel', farbe: 'bg-amber-100 text-amber-800 border-amber-200' },
  sonstiges: { label: 'Sonstiges', farbe: 'bg-slate-100 text-slate-800 border-slate-200' },
};
const dmj = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

type Entwurf = Omit<KiWissen, 'id' | 'aktiv'> & { id: string | null };
const leer = (): Entwurf => ({
  id: null, begriff: '', bedeutung: '', kategorie: 'sonstiges', gueltig_von: heuteWien(), gueltig_bis: null,
  warmwasser_dauernd: false, raeume_genutzt: [],
});

function Formular({ start, rooms, onFertig, onAbbruch }: {
  start: Entwurf; rooms: Room[]; onFertig: () => void; onAbbruch: () => void;
}) {
  const [e, setE] = useState<Entwurf>(start);
  // Text, den Haiku zuletzt gelesen hat (oder für den von Hand ausgefüllt wird) – ändert Uli ihn, wird neu gelesen
  const [gelesen, setGelesen] = useState<string | null>(start.id ? `${start.begriff}\n${start.bedeutung}` : null);
  const [verstanden, setVerstanden] = useState<{ text: string; frage: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (x: Partial<Entwurf>) => setE((alt) => ({ ...alt, ...x }));
  const text = `${e.begriff.trim()}\n${e.bedeutung.trim()}`;
  const vollstaendig = !!e.begriff.trim() && !!e.bedeutung.trim();
  const pruefen = gelesen === text;

  const lesen = async () => {
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke('ki-wissen-verstehen', {
        body: { begriff: e.begriff.trim(), bedeutung: e.bedeutung.trim() },
      });
      if (error || data?.error) throw new Error(data?.error ?? error?.message);
      set({ kategorie: data.kategorie, gueltig_von: data.gueltig_von, gueltig_bis: data.gueltig_bis,
        warmwasser_dauernd: data.warmwasser_dauernd, raeume_genutzt: data.raeume_genutzt });
      setVerstanden({ text: data.verstanden, frage: data.rueckfrage });
    } catch (err) {
      console.error('[KiWissen] Haiku', err);
      setVerstanden(null);
      toast.error('Haiku ist gerade nicht erreichbar. Du kannst die Angaben selbst ausfüllen.');
    } finally {
      setGelesen(text);
      setBusy(false);
    }
  };

  const speichern = async () => {
    if (e.gueltig_bis && e.gueltig_bis < e.gueltig_von) { toast.error('„Gültig bis“ liegt vor „Gültig ab“.'); return; }
    setBusy(true);
    const { id, ...rest } = e;
    const zeile = {
      begriff: rest.begriff.trim(), bedeutung: rest.bedeutung.trim(), kategorie: rest.kategorie,
      gueltig_von: rest.gueltig_von, gueltig_bis: rest.gueltig_bis, warmwasser_dauernd: rest.warmwasser_dauernd,
      raeume_genutzt: rest.raeume_genutzt,
    };
    const { error } = id ? await db.from('ki_wissen').update(zeile).eq('id', id) : await db.from('ki_wissen').insert(zeile);
    setBusy(false);
    if (error) { toast.error(`Nicht gespeichert: ${error.message}`); return; }
    toast.success('Gespeichert. Die KI beachtet den Eintrag ab sofort.');
    meldeWissenGeaendert();
    onFertig();
  };

  return (
    <div className="rounded-lg border bg-muted/40 p-3 space-y-3">
      <Input aria-label="Begriff" maxLength={120} placeholder="Begriff, z. B. „Warmwasser“" value={e.begriff}
        onChange={(x) => set({ begriff: x.target.value })} />
      <Textarea aria-label="Bedeutung" maxLength={1000} rows={3} value={e.bedeutung}
        placeholder="In normalen Worten, z. B. „Steht auf 45 Grad und heizt dauernd nach, weil Besuch da ist, bis 3. Januar“"
        onChange={(x) => set({ bedeutung: x.target.value })} />

      {pruefen && (
        <div className="space-y-3 rounded-md border bg-background p-3">
          {verstanden && (
            <div className="flex items-start gap-2 text-sm">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <div>
                <div><strong>So hat Haiku es verstanden:</strong> {verstanden.text}</div>
                {verstanden.frage && <div className="mt-1 text-warning">{verstanden.frage}</div>}
              </div>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="space-y-1 text-xs text-muted-foreground">Kategorie
              <select className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
                value={e.kategorie} onChange={(x) => set({ kategorie: x.target.value })}>
                {Object.entries(KATEGORIEN).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
            </label>
            <label className="space-y-1 text-xs text-muted-foreground">Gültig ab
              <Input type="date" className="text-foreground" value={e.gueltig_von} onChange={(x) => x.target.value && set({ gueltig_von: x.target.value })} />
            </label>
            <label className="space-y-1 text-xs text-muted-foreground">Gültig bis (leer = unbegrenzt)
              <Input type="date" className="text-foreground" value={e.gueltig_bis ?? ''} onChange={(x) => set({ gueltig_bis: x.target.value || null })} />
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={e.warmwasser_dauernd} onCheckedChange={(v) => set({ warmwasser_dauernd: v === true })} />
            Warmwasser heizt dauernd nach, auch ohne Sonne
          </label>
          <div className="space-y-1.5">
            <div className="text-sm">Genutzte Räume <span className="text-muted-foreground">– dort schlägt die KI nicht vor, Min oder Normal zu senken</span></div>
            <div className="flex flex-wrap gap-1.5">
              {rooms.map((r) => {
                const an = e.raeume_genutzt.includes(r.id);
                return (
                  <button key={r.id} type="button" aria-pressed={an}
                    onClick={() => set({ raeume_genutzt: an ? e.raeume_genutzt.filter((x) => x !== r.id) : [...e.raeume_genutzt, r.id] })}
                    className={`rounded-full border px-3 py-1 text-xs ${an ? 'border-primary bg-primary text-primary-foreground' : 'text-muted-foreground'}`}>
                    {r.name}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {pruefen ? (
          <Button size="sm" onClick={speichern} disabled={busy || !vollstaendig}>
            {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />}Stimmt, speichern
          </Button>
        ) : (
          <Button size="sm" onClick={lesen} disabled={busy || !vollstaendig}>
            {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Sparkles className="mr-1 h-4 w-4" />}
            {busy ? 'Haiku liest …' : 'Weiter'}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onAbbruch} disabled={busy}><X className="mr-1 h-4 w-4" />Abbrechen</Button>
      </div>
    </div>
  );
}

export function KiWissenKarte({ rooms }: { rooms: Room[] }) {
  const { eintraege, loading, error, reload } = useKiWissen();
  const [offen, setOffen] = useState(false);
  const [bearbeite, setBearbeite] = useState<string | null>(null);   // 'neu' oder id
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loesch, setLoesch] = useState<KiWissen | null>(null);
  const heute = heuteWien();
  const aktive = eintraege.filter((w) => giltHeute(w, heute));
  const raumName = (id: string) => rooms.find((r) => r.id === id)?.name ?? 'Raum';

  const umschalten = async (w: KiWissen, aktiv: boolean) => {
    setBusyId(w.id);
    const { error: e } = await db.from('ki_wissen').update({ aktiv }).eq('id', w.id);
    setBusyId(null);
    if (e) { toast.error(`Nicht geändert: ${e.message}`); return; }
    toast.success(aktiv ? 'Die KI beachtet den Eintrag wieder.' : 'Die KI beachtet den Eintrag nicht mehr.');
    meldeWissenGeaendert();
  };
  const loeschen = async () => {
    if (!loesch) return;
    const { error: e } = await db.from('ki_wissen').delete().eq('id', loesch.id);
    setLoesch(null);
    if (e) { toast.error(`Nicht gelöscht: ${e.message}`); return; }
    toast.success('Gelöscht.');
    meldeWissenGeaendert();
  };

  return (
    <>
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-semibold"><Brain className="h-5 w-5" />Gelerntes Wissen</div>
            <div className="text-sm text-muted-foreground">
              {error ? 'Noch nicht eingerichtet: bitte supabase/SQL/68_ki_wissen.sql ausführen.'
                : aktive.length ? `Die KI beachtet gerade: ${aktive.map((w) => w.begriff).join(', ')}`
                  : 'Schreib auf, was die Messwerte nicht zeigen, z. B. Besuch oder Warmwasser.'}
            </div>
          </div>
          <Button size="sm" variant="outline" onClick={() => setOffen(true)} disabled={!!error}>Wissen öffnen</Button>
        </CardContent>
      </Card>

      <Dialog open={offen} onOpenChange={(o) => { setOffen(o); if (!o) setBearbeite(null); }}>
        <DialogContent className="flex max-h-[85vh] max-w-3xl flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Brain className="h-5 w-5" />KI: Gelerntes Wissen<Badge variant="secondary">{eintraege.length}</Badge>
            </DialogTitle>
            <DialogDescription>
              Was hier steht, beachtet die KI bei jeder Prüfung und in „Heizung jetzt“. Ein falscher Eintrag beeinflusst ihre
              Vorschläge. Ausgeschaltete und abgelaufene Einträge gelten nicht. Geschaltet wird dadurch nichts.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center justify-between gap-2">
            <Button size="sm" onClick={() => setBearbeite('neu')} disabled={bearbeite === 'neu'}><Plus className="mr-1 h-4 w-4" />Neuer Eintrag</Button>
            <Button size="icon" variant="ghost" onClick={reload} aria-label="Neu laden"><RefreshCw className="h-4 w-4" /></Button>
          </div>
          <div className="flex-1 space-y-2 overflow-y-auto pr-1">
            {bearbeite === 'neu' && <Formular start={leer()} rooms={rooms} onFertig={() => setBearbeite(null)} onAbbruch={() => setBearbeite(null)} />}
            {loading && <div className="py-6 text-center text-sm text-muted-foreground">Wird geladen …</div>}
            {!loading && !eintraege.length && bearbeite !== 'neu' && (
              <div className="py-6 text-center text-sm text-muted-foreground">Noch kein Eintrag.</div>
            )}
            {eintraege.map((w) => bearbeite === w.id ? (
              <Formular key={w.id} start={w} rooms={rooms} onFertig={() => setBearbeite(null)} onAbbruch={() => setBearbeite(null)} />
            ) : (
              <div key={w.id} className={`rounded-lg border p-3 ${giltHeute(w, heute) ? '' : 'opacity-60'}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{w.begriff}</span>
                      <Badge variant="outline" className={KATEGORIEN[w.kategorie]?.farbe}>{KATEGORIEN[w.kategorie]?.label ?? w.kategorie}</Badge>
                      {!w.aktiv ? <Badge variant="outline">aus</Badge>
                        : w.gueltig_bis && w.gueltig_bis < heute ? <Badge variant="outline">abgelaufen</Badge>
                          : w.gueltig_von > heute ? <Badge variant="outline">ab {dmj(w.gueltig_von)}</Badge> : null}
                    </div>
                    <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">{w.bedeutung}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {[w.gueltig_bis ? `gilt bis ${dmj(w.gueltig_bis)}` : 'gilt unbegrenzt',
                        w.warmwasser_dauernd ? 'Warmwasser heizt dauernd nach' : null,
                        w.raeume_genutzt.length ? `genutzt: ${w.raeume_genutzt.map(raumName).join(', ')}` : null].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Switch checked={w.aktiv} disabled={busyId === w.id} onCheckedChange={(v) => umschalten(w, v)} aria-label={`${w.begriff} aktiv`} />
                    <Button size="icon" variant="ghost" onClick={() => setBearbeite(w.id)} aria-label={`${w.begriff} bearbeiten`}><Pencil className="h-4 w-4" /></Button>
                    <Button size="icon" variant="ghost" onClick={() => setLoesch(w)} aria-label={`${w.begriff} löschen`}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!loesch} onOpenChange={(o) => !o && setLoesch(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Eintrag löschen?</AlertDialogTitle>
            <AlertDialogDescription>
              „{loesch?.begriff}“ wird endgültig entfernt. Zum vorübergehenden Abschalten nimm den Schalter.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Abbrechen</AlertDialogCancel>
            <AlertDialogAction onClick={loeschen} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Löschen</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
