// KI › Zu entscheiden (04.11.2026) – alles, was die KI vorschlägt, an einem Platz, in einfachen Worten.
// Mockup von Uli freigegeben („passt“). Konzept: doc/KONZEPT-KI-VORSCHLAEGE-2026-11-02.md §9.
import { useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from 'sonner';
import { KiVorschlag, useKiVorschlaege } from '@/hooks/useKiVorschlaege';
import { HaikuSchalter } from './HaikuSchalter';

const fmt = (v: number | null | undefined, einheit: string) => {
  if (v == null) return '–';
  if (einheit === 'an/aus') return v >= 0.5 ? 'an' : 'aus';
  if (einheit === 'Uhr') { const m = Math.round(v * 60); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')} Uhr`; }
  // 04.12.2026: Werte ohne Einheit (Planer-Gewicht 0,6) und Zehntel-Grad (Abschalten bei Ziel + 0,3 °C) nicht runden
  const n = einheit === '°C' ? v.toFixed(1).replace('.', ',')
    : Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100).replace('.', ',');
  return einheit ? `${n} ${einheit}` : n;
};
// Raster je Wert (wie die Prüfung in haiku.ts); sonst nach Einheit
const RASTER: Record<string, number> = {
  wait_min_temp: 0.5, eco_temp: 0.5, comfort_temp: 0.5, priority: 1, heating_power_w: 50, max_grid_heating_power_w: 250,
  planer_gewicht_ziel: 0.1, pv_surplus_threshold_on: 50, pv_surplus_threshold_off: 50, min_switch_interval_min: 5,
  ziel_abschalt_ueber_c: 0.1, nacht_spitze_ueber_ziel_c: 0.1, min_vorlauf_c: 0.1, komfort_puffer_batterie_voll_w: 50,
  presence_lead_hours: 1, cap_keep_max_min: 15,
  heating_min_battery_soc: 5, battery_night_reserve_pct: 5, battery_gate_floor_delta: 0.5, battery_gate_max_power_w: 100,
  battery_buffer_bonus_w: 100, min_deckel_w: 250, power_budget_tolerance_w: 50, micro_heat_duration_min: 1,
  room_rotation_minutes: 5, min_room_pause_minutes: 5, floor_heating_response_hours: 0.5,
  night_start_time: 0.5, night_end_time: 0.5,
};
const schritt = (v: KiVorschlag) => RASTER[v.parameter_key ?? ''] ?? (v.einheit === '°C' ? 0.5 : v.einheit === 'W' ? 100 : 5);
const datum = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' });

function VorschlagKarte({ v, nummer, onJa, onNein }: {
  v: KiVorschlag; nummer: number;
  onJa: (wert?: number) => Promise<void>; onNein: () => Promise<void>;
}) {
  const [aendern, setAendern] = useState(false);
  const [wert, setWert] = useState(String(v.neu_wert ?? ''));
  const [busy, setBusy] = useState(false);
  const [details, setDetails] = useState(false);
  const rueck = v.art === 'ruecknahme';
  const regel = v.art === 'regel';
  const run = async (f: () => Promise<void>) => { setBusy(true); try { await f(); } finally { setBusy(false); } };
  const eigener = Number(String(wert).replace(',', '.'));

  return (
    <Card className={rueck ? 'border-amber-300 bg-amber-50/60 dark:bg-amber-950/20' : undefined}>
      <CardContent className="p-5 sm:p-6 space-y-3">
        <h3 className="text-lg font-semibold leading-snug">
          {rueck ? v.titel : `${nummer} · ${v.titel}`}
          {v.quelle === 'haiku' && <span className="ml-2 align-middle rounded bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-800 dark:bg-violet-950 dark:text-violet-200">Haiku</span>}
          {regel && <span className="ml-2 align-middle rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200">Regel-Idee</span>}
        </h3>
        {v.was && <p className="text-[15px] leading-relaxed"><strong>{regel ? 'Welche Regel sich ändert:' : 'Was sich ändert:'}</strong> {v.was}</p>}
        {v.warum && <p className="text-[15px] leading-relaxed"><strong>Warum:</strong> {v.warum}</p>}
        {v.wirkung_text && <p className="text-[15px] leading-relaxed"><strong>Was es bringt – und kostet:</strong> {v.wirkung_text}</p>}
        {v.details && (
          <div className="text-xs text-muted-foreground">
            <button type="button" className="underline" onClick={() => setDetails((d) => !d)}>{details ? 'Rechnung ausblenden' : 'Rechnung zeigen'}</button>
            {details && <p className="mt-1 leading-relaxed">{v.details}</p>}
          </div>
        )}
        {regel ? (
          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="lg" disabled={busy} onClick={() => run(() => onJa())}>Ja, einbauen lassen</Button>
            <Button size="lg" variant="outline" disabled={busy} onClick={() => run(onNein)}>Nein</Button>
          </div>
        ) : !aendern ? (
          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="lg" disabled={busy} onClick={() => run(() => onJa())}>
              {rueck ? `Ja, zurück auf ${fmt(v.neu_wert, v.einheit)}` : 'Ja, übernehmen'}
            </Button>
            {!['an/aus', 'Uhr'].includes(v.einheit) && (
              <Button size="lg" variant="outline" disabled={busy} onClick={() => setAendern(true)}>Anderen Wert</Button>
            )}
            <Button size="lg" variant="outline" disabled={busy} onClick={() => run(onNein)}>{rueck ? 'Nein, so lassen' : 'Nein'}</Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-end gap-3 rounded-lg bg-muted/50 p-4">
            <div className="space-y-1.5">
              <Label htmlFor={`wert-${v.id}`}>Dein Wert in {v.einheit} ({fmt(v.min_wert, v.einheit)} bis {fmt(v.max_wert, v.einheit)})</Label>
              <Input id={`wert-${v.id}`} className="w-36 h-12 text-base" inputMode="decimal" type="number"
                step={schritt(v)} min={v.min_wert ?? undefined} max={v.max_wert ?? undefined}
                value={wert} onChange={(e) => setWert(e.target.value)} />
            </div>
            <Button size="lg" disabled={busy || !Number.isFinite(eigener)} onClick={() => run(() => onJa(eigener))}>
              {Number.isFinite(eigener) ? `${fmt(eigener, v.einheit)} übernehmen` : 'Übernehmen'}
            </Button>
            <Button size="lg" variant="outline" disabled={busy} onClick={() => setAendern(false)}>Abbrechen</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function ZuEntscheiden() {
  const { offen, infos, paket, batterieLetzte, loading, fehler, genehmigen, ablehnen } = useKiVorschlaege();

  const gesternIso = new Date(Date.now() - 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Vienna' });
  const paketAktuell = paket && paket.tag >= gesternIso;
  const batterieZeile = (() => {
    if (!batterieLetzte || offen.some((v) => v.batterieId)) return null;
    if (Date.now() - new Date(batterieLetzte.at).getTime() > 36 * 3600000) return null;
    if (batterieLetzte.proposed !== batterieLetzte.old) return null;
    const zeit = new Date(batterieLetzte.at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    return `Batterie: um ${zeit} neu gerechnet – ${batterieLetzte.old} % passt.`;
  })();
  // 01.12.2026: Haiku-Hinweise bringen Maßnahme (was) und Rechnung (warum) mit – darunter anzeigen
  const zurInfo: Array<{ t: string; was?: string | null; warum?: string | null }> = [
    ...(batterieZeile ? [{ t: batterieZeile }] : []),
    ...infos.map((i) => ({ t: i.titel, was: i.was, warum: i.warum })),
  ];

  const ja = (v: KiVorschlag) => async (wert?: number) => {
    const err = await genehmigen(v, wert);
    if (err) toast.error(`Nicht übernommen: ${err}`);
    else if (v.art === 'regel') toast.success('Genehmigt. Claude baut die Regel ein – danach misst der Wochenvergleich die Wirkung.');
    else toast.success('Übernommen. Erster Bericht nach 3 Tagen, das Urteil nach 7 Tagen im Wochenvergleich.');
  };
  const nein = (v: KiVorschlag) => async () => {
    const err = await ablehnen(v);
    if (err) toast.error(`Fehler: ${err}`);
    else toast.info('Abgelehnt. Der Vorschlag kommt frühestens in 7 Tagen wieder.');
  };

  let nr = 0;
  return (
    <div className="space-y-4">
      <p className="text-[15px] text-muted-foreground leading-relaxed">
        Die KI schaut sich jeden Morgen um 10 Uhr den Vortag an. Wenn sie etwas verbessern würde, steht es hier –
        in einfachen Worten. Geändert wird erst, wenn du Ja sagst.
      </p>

      {fehler && <Card className="border-destructive/40"><CardContent className="p-4 text-sm text-destructive">{fehler}</CardContent></Card>}

      <Card className="border-cyan-200 bg-cyan-50/60 dark:bg-cyan-950/20 dark:border-cyan-900">
        <CardContent className="p-5 text-[15px] leading-relaxed">
          {loading ? 'Lade …' : paketAktuell
            ? <><strong>Gestern ({datum(paket!.tag)}):</strong> {paket!.text}</>
            : paket
              ? <><strong>Letzter Rückblick ({datum(paket.tag)}):</strong> {paket.text}</>
              : 'Der erste Rückblick kommt morgen um 10:00.'}
        </CardContent>
      </Card>

      {!loading && offen.length === 0 && (
        <p className="text-[15px] py-2">Nichts zu entscheiden.</p>
      )}
      {offen.map((v) => (
        <VorschlagKarte key={v.id} v={v} nummer={v.art === 'ruecknahme' ? 0 : ++nr} onJa={ja(v)} onNein={nein(v)} />
      ))}

      {zurInfo.length > 0 && (
        <Card>
          <CardContent className="p-5 space-y-2">
            <h3 className="font-semibold">Zur Info – nichts zu tun</h3>
            {zurInfo.map((z, i) => (
              <div key={i} className="text-[15px] leading-relaxed">
                <p>• {z.t}</p>
                {z.was && <p className="pl-4">{z.was}</p>}
                {z.warum && <p className="pl-4 text-sm text-muted-foreground">Rechnung: {z.warum}</p>}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <HaikuSchalter />

      <p className="text-sm text-muted-foreground">
        Was du früher entschieden hast, steht unter Protokoll › Ereignisse. Ein abgelehnter Vorschlag kommt frühestens nach 7 Tagen wieder.
      </p>
    </div>
  );
}
