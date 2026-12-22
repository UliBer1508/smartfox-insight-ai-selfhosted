// Anwesenheit (Konzept 28.10.2026, umgedreht 01.11.2026, doc/KONZEPT-ANWESENHEIT-2026-10-28.md §9)
// Grundzustand anwesend, der Kalender enthält Abwesenheiten.
// - PresenceQuick: Karte in der Übersicht mit einem Button: „Ich komme“ (abwesend) / „Ich fahre“ (anwesend), 22.12.2026
// - PresenceCalendar: Kalender in Einstellungen › Anwesenheit (Monat/Woche/Tag, siehe PresenceCalendar.tsx)
// Schalter „Anwesenheit steuern“ und Vorlauf liegen in Einstellungen › Haus › Anwesenheit.
import { useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Home, DoorOpen, Loader2 } from 'lucide-react';
import { HeatingSettings } from '@/types/heating';
import { usePresence } from '@/hooks/usePresence';

const TZ = 'Europe/Vienna';

const fmtWhen = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: TZ }) : '–';

type PresenceSettings = Pick<HeatingSettings, 'presence_control_enabled' | 'presence_lead_hours'> | null;

// ---------------------------------------------------------------- Übersicht
export function PresenceQuick({ settings }: { settings: PresenceSettings }) {
  const { state, available, isLoading, leaveNow, backNow } = usePresence(settings);
  const [busy, setBusy] = useState(false);
  if (!available || isLoading) return null;

  let title: string;
  let text: string;
  if (!state.enabled) {
    title = 'Anwesenheit nicht gesteuert';
    text = 'Das Haus wird immer wie bewohnt geheizt (Einstellungen › Haus › Anwesenheit).';
  } else if (state.away) {
    title = state.openSince ? `Abwesend seit ${fmtWhen(state.openSince)}` : `Abwesend bis ${fmtWhen(state.until)}`;
    text = 'Räume halten Min, PV-Überschuss heizt auf Normal und dann bis PV-Max. Bei der Abfahrt in München „Ich komme“ drücken.';
  } else if (state.inLead) {
    title = 'Rückkehr vorbereiten';
    text = `Heizung steht schon auf anwesend. Rückkehr ${fmtWhen(state.until)}.`;
  } else {
    title = 'Anwesend';
    text = 'Beim Wegfahren „Ich fahre“ drücken – sonst stellt das Anstecken des Tesla in München auf abwesend.' + (state.next ? ` Nächste Abwesenheit ab ${fmtWhen(state.next.start_at)}.` : '');
  }

  const leave = async () => {
    setBusy(true);
    await leaveNow();
    setBusy(false);
  };
  const back = async () => {
    setBusy(true);
    await backNow();
    setBusy(false);
  };

  return (
    <Card className={state.enabled && state.away ? 'border-slate-400/50' : 'border-primary/40'}>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-start gap-3">
          <Home className={`w-5 h-5 mt-0.5 shrink-0 ${state.enabled && state.away ? 'text-muted-foreground' : 'text-primary'}`} />
          <div className="min-w-0 flex-1">
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Anwesenheit</div>
            <div className="font-semibold">{title}</div>
            <div className="text-sm text-muted-foreground">{text}</div>
          </div>
        </div>
        {state.enabled && (
          state.current.length > 0 ? (
            <Button size="sm" variant="default" onClick={back} disabled={busy}>
              {busy ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <Home className="w-4 h-4 mr-1.5" />} Ich komme
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={leave} disabled={busy}>
              {busy ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <DoorOpen className="w-4 h-4 mr-1.5" />} Ich fahre
            </Button>
          )
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------- Einstellungen
// Kalender mit Monat/Woche/Tag (29.10.2026) – eigene Datei
export { PresenceCalendar } from './PresenceCalendar';
