// Auto-Steuerung › 1 „Überblick“ (10.12.2026) – Mockup freigegeben („passt“).
// Uli: „Es ist alles so unübersichtlich wie vorher.“ Die Seite beantwortet zuerst vier Fragen, alles andere steht
// unverändert zugeklappt darunter (Wo stehen wir?, Verlauf und Wirkung, Steuerung, Plan).
//   1 Was hat der Strom gekostet?          energie_tag (Netzkosten, Anteile Heizung / Warmwasser+Auto / Haus nach kWh)
//   2 Wohin geht der Heizstrom – was hilft? raum_verlauf (SQL 66) + letzte genehmigte Änderung je Raum und ihre Wirkung
//   3 Nutzt die Steuerung die Sonne?        energie_tag (PV, Einspeisung, Batterie voll an Sonnentagen)
//   4 Zu entscheiden                        useKiVorschlaege (dieselben Karten wie in „Wo stehen wir?“)
// Nur Anzeige – nichts an Steuerung, KI oder Messung geändert. doc/UEBERBLICK-AUTO-STEUERUNG-2026-12-10.md
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useKiVorschlaege } from '@/hooks/useKiVorschlaege';
import { VorschlagKarte } from './OptimierungView';
import { bereich, heuteWien, plusTage, verschieben } from './verlaufZeit';
import { wirkungText, type Wirkung2 } from './wirkungText';
import type { RaumVerlauf, RaumZeile } from './VerlaufAnsicht';

const db = supabase as any; // energie_tag, raum_verlauf, ki_vorschlaege nicht in types.ts

type Periode = 'woche' | 'monat' | 'jahr';
type Tag = { tag: string; netz_kosten_eur: number | null; netz_kwh: number | null; verbrauch_kwh: number | null; heizung_kwh: number | null;
  rest_kwh: number | null; haus_kwh: number | null; pv_kwh: number | null; einspeisung_kwh: number | null; soc_max: number | null; stunden: number };
type Aenderung = { id: string; room_id: string | null; titel: string; alt_wert: number | null; entschieden_wert: number | null; neu_wert: number | null;
  einheit: string | null; entschieden_at: string; wirkung: Wirkung2 | null };

const ZEIGEN = 5;                    // so viele Räume einzeln, der Rest zusammen
const SONNENTAG_KWH = 15;            // ab so viel PV zählt ein Tag für „Batterie voll?“
const n0 = (x: number | null | undefined) => Number(x ?? 0);
const z = (v: number | null | undefined, st = 0) =>
  v == null || !isFinite(Number(v)) ? '–' : Number(v).toLocaleString('de-DE', { minimumFractionDigits: st, maximumFractionDigits: st });
const eur = (v: number | null | undefined, st = 0) => `${z(v, st)} €`;
const dm = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;
const NAME: Record<Periode, string> = { woche: 'Vorwoche', monat: 'Vormonat', jahr: 'Vorjahr' };

function summe(t: Tag[]) {
  const s = (k: keyof Tag) => t.reduce((a, d) => a + n0(d[k] as number | null), 0);
  const tage = t.reduce((a, d) => a + Math.min(24, d.stunden) / 24, 0);
  const verbr = s('verbrauch_kwh'), kosten = s('netz_kosten_eur');
  const anteil = (k: keyof Tag) => (verbr > 0 ? s(k) / verbr : 0);
  const sonnentage = t.filter(d => n0(d.pv_kwh) >= SONNENTAG_KWH && d.stunden >= 20);
  return {
    tage, kosten, netz: s('netz_kwh'), verbr, pv: s('pv_kwh'), einsp: s('einspeisung_kwh'),
    // Kosten nach Verbrauchsanteil aufgeteilt (Netz ist nicht je Verbraucher gemessen)
    heizEur: kosten * anteil('heizung_kwh'), restEur: kosten * anteil('rest_kwh'), hausEur: kosten * anteil('haus_kwh'),
    heizPct: anteil('heizung_kwh') * 100,
    sonnentage: sonnentage.length, batterieVoll: sonnentage.filter(d => n0(d.soc_max) >= 95).length,
  };
}

function Karte({ titel, children, breit = false }: { titel: string; children: React.ReactNode; breit?: boolean }) {
  return (
    <div className={`rounded-xl border p-3.5 md:p-5 space-y-2.5 ${breit ? 'md:col-span-2' : ''}`}>
      <div className="text-sm font-semibold text-muted-foreground">{titel}</div>
      {children}
    </div>
  );
}

export function UeberblickView({ onNavigate }: { onNavigate: (tab: 'overview' | 'ki' | 'settings') => void }) {
  const [periode, setPeriode] = useState<Periode>('monat');
  const gestern = plusTage(heuteWien(), -1);
  const [anker, setAnker] = useState(gestern);
  const b = bereich(periode, anker);
  const vb = bereich(periode, verschieben(periode, anker, -1));
  const bisEff = b.bis <= heuteWien() ? b.bis : heuteWien();          // laufender Zeitraum: bis heute (ohne heute)
  const naechster = verschieben(periode, anker, 1);
  const vorErlaubt = bereich(periode, naechster).von <= gestern;

  const [tage, setTage] = useState<Tag[]>([]);
  const [vglTage, setVglTage] = useState<Tag[]>([]);
  const [raeume, setRaeume] = useState<RaumVerlauf | null>(null);
  const [aend, setAend] = useState<Aenderung[]>([]);
  const [zurueck, setZurueck] = useState<Array<{ titel: string; notiz: string | null }>>([]);
  const [fehler, setFehler] = useState<string | null>(null);
  const ki = useKiVorschlaege();

  const laden = useCallback(async () => {
    const sel = 'tag, netz_kosten_eur, netz_kwh, verbrauch_kwh, heizung_kwh, rest_kwh, haus_kwh, pv_kwh, einspeisung_kwh, soc_max, stunden';
    const [t, v, r, a, zh] = await Promise.all([
      db.from('energie_tag').select(sel).gte('tag', b.von).lt('tag', bisEff).order('tag'),
      db.from('energie_tag').select(sel).gte('tag', vb.von).lt('tag', vb.bis).order('tag'),
      db.rpc('raum_verlauf', { p_von: b.von, p_bis: bisEff }),
      db.from('ki_vorschlaege').select('id, room_id, titel, alt_wert, entschieden_wert, neu_wert, einheit, entschieden_at, wirkung')
        .in('art', ['vorschlag', 'ruecknahme']).in('status', ['genehmigt', 'geaendert']).not('entschieden_at', 'is', null)
        .order('entschieden_at', { ascending: false }).limit(200),
      // 10.12.2026: was Haiku von den Regel-Vorschlägen zurückgehalten hat (doc/FIX-KI-PRUEFT-REGELN-2026-12-10.md)
      db.from('ki_vorschlaege').select('titel, notiz').eq('status', 'zurueckgehalten')
        .gte('entschieden_at', new Date(Date.now() - 7 * 86400000).toISOString()).order('entschieden_at', { ascending: false }).limit(20),
    ]);
    if (t.error) { setFehler(t.error.message); return; }
    setFehler(null);
    setTage(t.data ?? []); setVglTage(v.data ?? []);
    setRaeume(r.error ? null : (r.data ?? null)); setAend(a.data ?? []); setZurueck(zh.error ? [] : (zh.data ?? []));
  }, [b.von, bisEff, vb.von, vb.bis]);
  useEffect(() => {
    laden();
    const id = setInterval(() => { if (document.visibilityState === 'visible') laden(); }, 15 * 60_000);
    return () => clearInterval(id);
  }, [laden]);

  const s = useMemo(() => summe(tage), [tage]);
  const sv = useMemo(() => summe(vglTage), [vglTage]);
  const jeTag = s.tage > 0 ? s.kosten / s.tage : null;
  const vglJeTag = sv.tage > 0 ? sv.kosten / sv.tage : null;
  const diffPct = jeTag != null && vglJeTag ? (jeTag / vglJeTag - 1) * 100 : null;
  const pvPct = s.pv > 0 ? (s.pv - s.einsp) / s.pv * 100 : null;
  const preis = s.netz > 0 ? s.kosten / s.netz : 0.3;                    // € je kWh Netz im Zeitraum

  // Räume: Kosten = Anteil an den Heizkosten (nicht der volle Netzpreis – ein Teil kommt aus PV und Batterie)
  const liste = raeume?.raeume ?? [];
  const max = Math.max(1, ...liste.map(r => r.kwh));
  const letzte = (roomId: string) => aend.find(x => x.room_id === roomId) ?? null;
  const proGrad = (r: RaumZeile) => (r.w_je_k != null ? r.w_je_k * 24 / 1000 * 30 * preis : null);   // € im Monat je 1 °C
  const hilft = (r: RaumZeile) => {
    const g = proGrad(r);
    const grad = g != null && g >= 0.5 ? `1 °C weniger ≈ ${eur(g, g < 10 ? 1 : 0)} im Monat` : 'heizt kaum – nichts zu holen';
    return r.gebaeude ? `Maßnahme am Gebäude prüfen (Decke, Dach, Raumhöhe) bringt hier am meisten · ${grad}` : grad;
  };
  const kiText = (r: RaumZeile) => {
    const x = letzte(r.room_id);
    if (!x) return 'keine Änderung genehmigt';
    const wert = x.alt_wert != null ? ` ${z(x.alt_wert, 1)} → ${z(x.entschieden_wert ?? x.neu_wert, 1)}${x.einheit ? ` ${x.einheit}` : ''}` : '';
    const was = String(x.titel).replace(/\?$/, '').replace(/^[^:]+:\s*/, '').replace(/ – .*$/, '').replace(/,.*$/, '');
    return `${was}${wert ? ` (${wert.trim()})` : ''}, ${dm(x.entschieden_at.slice(0, 10))}: ${wirkungText(x.wirkung).kurz}`;
  };
  const oben = liste.slice(0, ZEIGEN);
  const rest = liste.slice(ZEIGEN);
  const restKwh = rest.reduce((a, r) => a + r.kwh, 0);
  const restIds = new Set(rest.map(r => r.room_id));
  const restAend = aend.filter(x => x.room_id && restIds.has(x.room_id) && Date.parse(x.entschieden_at) > Date.now() - 30 * 86400000);
  const restGrad = rest.reduce((a, r) => a + (proGrad(r) ?? 0), 0);
  const heizEurRaum = (kwh: number) => (raeume?.kwh ? s.heizEur * kwh / raeume.kwh : null);

  type RaumAnzeige = { key: string; name: string; breite: number; farbe: string; werte: string; gebaeude: boolean; hilft: string; ki: string; gedimmt?: boolean };
  const zeilen: RaumAnzeige[] = [
    ...oben.map(r => ({ key: r.room_id, name: r.raum, breite: r.kwh / max * 100,
      farbe: r.gebaeude || r.anteil_pct != null && r.anteil_pct >= 20 ? '#d85a30' : '#f0997b',
      werte: `${r.anteil_pct ?? 0} % · ${eur(heizEurRaum(r.kwh))}`, gebaeude: r.gebaeude, hilft: hilft(r), ki: kiText(r) })),
    ...(rest.length > 0 ? [{ key: 'rest', name: `${rest.length} weitere Räume`, gedimmt: true, breite: restKwh / max * 100, farbe: '#b4b2a9',
      werte: `${z(raeume?.kwh ? restKwh / raeume.kwh * 100 : 0)} % · ${eur(heizEurRaum(restKwh))}`, gebaeude: false,
      hilft: `zusammen 1 °C weniger ≈ ${eur(restGrad, restGrad < 10 ? 1 : 0)} im Monat`,
      ki: restAend.length ? `${restAend.length} Änderung${restAend.length === 1 ? '' : 'en'} in 30 Tagen: ${[...new Set(restAend.map(x => wirkungText(x.wirkung).kurz))].join(', ')}` : 'keine Änderung in 30 Tagen' }] : []),
  ];

  // Fazit in einem Satz
  const gebaeude = liste.filter(r => r.gebaeude);
  const gebPct = gebaeude.reduce((a, r) => a + (r.anteil_pct ?? 0), 0);
  const fazit = s.tage === 0 ? 'Für diesen Zeitraum gibt es noch keine Daten.'
    : [`Netzstrom ${eur(s.kosten)}${periode !== 'jahr' && bisEff < b.bis ? ' bisher' : ''}, davon ${z(s.heizPct)} % Heizung.`,
       gebaeude.length ? `${gebaeude.length === 1 ? gebaeude[0].raum + ' braucht' : gebaeude.map(r => r.raum).join(' und ') + ' brauchen'} ${z(gebPct)} % des Heizstroms – das liegt am Gebäude.` : '',
       pvPct != null && s.pv >= 1 ? `Die Sonne wird zu ${z(pvPct)} % genutzt.` : ''].filter(Boolean).join(' ');

  const offen = ki.offen.filter(v => v.art !== 'info');
  const gemessen = aend.filter(x => Number(x.wirkung?.version) === 2 && Date.parse(x.entschieden_at) > Date.now() - 30 * 86400000);
  const zaehl = (u: string) => gemessen.filter(x => x.wirkung?.urteil === u).length;

  if (fehler) return <div className="text-sm text-muted-foreground">{fehler}</div>;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-0.5 rounded-full bg-secondary p-1">
          {(['woche', 'monat', 'jahr'] as Periode[]).map(x => (
            <button key={x} type="button" aria-pressed={periode === x} onClick={() => { setPeriode(x); setAnker(gestern); }}
              className={`px-3.5 py-1 rounded-full text-sm transition-colors ${periode === x ? 'bg-card text-foreground shadow-sm font-medium' : 'text-muted-foreground hover:text-foreground'}`}>
              {{ woche: 'Woche', monat: 'Monat', jahr: 'Jahr' }[x]}
            </button>))}
        </div>
        <div className="flex items-center gap-2 text-sm w-full sm:w-auto">
          <button type="button" onClick={() => setAnker(verschieben(periode, anker, -1))} aria-label="Zeitraum zurück" className="px-3 py-1.5 rounded-lg border bg-card">◀</button>
          <span className="font-medium flex-1 sm:flex-none sm:min-w-[10rem] text-center px-3 py-1.5 rounded-lg border bg-card">{b.titel}{bisEff < b.bis && s.tage > 0 ? ` · bis ${dm(plusTage(bisEff, -1))}` : ''}</span>
          <button type="button" onClick={vorErlaubt ? () => setAnker(naechster) : undefined} disabled={!vorErlaubt} aria-label="Zeitraum vor" className="px-3 py-1.5 rounded-lg border bg-card disabled:opacity-40">▶</button>
          <span className="text-muted-foreground hidden sm:inline">Vergleich: {NAME[periode]}</span>
        </div>
      </div>

      <p className="text-base md:text-xl font-semibold leading-snug">{fazit}</p>

      <div className="grid gap-4 md:grid-cols-2">
        <Karte titel="1 · Was hat der Strom gekostet?" breit>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-2xl md:text-3xl font-bold tabular-nums">{eur(s.kosten, 2)}</span>
            {jeTag != null && <span className={`text-sm tabular-nums ${diffPct == null ? 'text-muted-foreground' : diffPct > 0 ? 'text-destructive' : 'text-success'}`}>
              {eur(jeTag, 2)} am Tag{diffPct != null ? ` · ${diffPct > 0 ? '+' : ''}${z(diffPct)} % zu ${NAME[periode]}` : ''}</span>}
          </div>
          {s.kosten > 0 && <>
            <div className="flex h-3.5 rounded-full overflow-hidden" role="img"
              aria-label={`Heizung ${eur(s.heizEur)}, Warmwasser und Auto ${eur(s.restEur)}, Haus ${eur(s.hausEur)}`}>
              <div style={{ width: `${s.heizEur / s.kosten * 100}%`, background: '#d85a30' }} />
              <div style={{ width: `${s.restEur / s.kosten * 100}%`, background: '#378add' }} />
              <div style={{ width: `${s.hausEur / s.kosten * 100}%`, background: '#b4b2a9' }} />
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <span><span className="inline-block w-2.5 h-2.5 rounded-sm mr-1.5" style={{ background: '#d85a30' }} />Heizung {eur(s.heizEur)}</span>
              <span><span className="inline-block w-2.5 h-2.5 rounded-sm mr-1.5" style={{ background: '#378add' }} />Warmwasser und Auto {eur(s.restEur)}</span>
              <span><span className="inline-block w-2.5 h-2.5 rounded-sm mr-1.5" style={{ background: '#b4b2a9' }} />Haus {eur(s.hausEur)}</span>
            </div>
          </>}
        </Karte>

        <Karte titel="2 · Wohin geht der Heizstrom – und was hilft?" breit>
          {liste.length === 0
            ? <div className="text-sm text-muted-foreground">Für diesen Zeitraum gibt es noch keine Raumwerte{raeume?.daten_seit ? ` (gespeichert ab ${dm(raeume.daten_seit)})` : ''}.</div>
            : <>
              {/* Handy (10.12.2026): je Raum ein Block untereinander statt Tabelle zum Wischen */}
              <div className="md:hidden divide-y">
                {zeilen.map(r => <RaumBlock key={r.key} {...r} />)}
              </div>
              <div className="hidden md:block overflow-x-auto">
                <div className="grid items-center gap-x-3.5 gap-y-2.5 min-w-[900px]" style={{ gridTemplateColumns: '130px minmax(110px, 1fr) 100px 78px minmax(220px, 1.6fr) minmax(220px, 1.6fr)' }}>
                  <span className="text-xs text-muted-foreground">Raum</span><span className="text-xs text-muted-foreground">Anteil Heizstrom</span>
                  <span className="text-xs text-muted-foreground">Anteil · Kosten</span><span />
                  <span className="text-xs text-muted-foreground">Was hilft (Schätzung)</span><span className="text-xs text-muted-foreground">KI: letzte Änderung und gemessene Wirkung</span>
                  {zeilen.map(r => <Zeile key={r.key} {...r} />)}
                </div>
              </div>
            </>}
          <div className="text-xs text-muted-foreground leading-relaxed">
            Kosten = Anteil an den Heizkosten. „Gebäude“: verliert je °C mehr als doppelt so viel wie der mittlere Raum (Decke, Dach, Raumhöhe) –
            dort hilft eine Maßnahme am Haus mehr als jede Einstellung. „Was hilft“ rechnet mit dem gemessenen Wärmebedarf je °C und dem Netzpreis dieses Zeitraums.
            Die KI-Spalte zeigt die Messung 7 Tage vorher/nachher.
          </div>
        </Karte>

        <Karte titel="3 · Nutzt die Steuerung die Sonne?">
          {s.pv < 1 ? <div className="text-base">Kaum Sonne in diesem Zeitraum.</div> : <>
            <div className="flex items-center gap-2.5 text-base font-medium">
              <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${pvPct != null && pvPct >= 95 ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'}`} aria-hidden="true">
                {pvPct != null && pvPct >= 95 ? '✓' : '!'}</span>
              {pvPct != null && pvPct >= 95 ? `Ja – ${z(pvPct)} % der Sonne im Haus genutzt` : `${z(pvPct)} % der Sonne genutzt – ${z(s.einsp)} kWh gingen ins Netz`}
            </div>
            <div className="text-sm text-muted-foreground">
              {z(s.pv)} kWh Sonne, {z(s.einsp, 1)} kWh ins Netz.
              {s.sonnentage > 0 ? ` Batterie an ${s.batterieVoll} von ${s.sonnentage} Sonnentagen voll.` : ''}
            </div>
            {pvPct != null && pvPct >= 95 && <div className="text-xs text-muted-foreground">Ausgeschöpft – mehr Sonne lässt sich hier nicht nutzen.</div>}
          </>}
        </Karte>

        <Karte titel="4 · Zu entscheiden">
          {ki.loading ? <div className="text-sm text-muted-foreground">Lade …</div>
            : offen.length === 0 ? <>
              <div className="text-base font-medium">Nichts offen.</div>
              <div className="text-sm text-muted-foreground">Sobald die KI etwas vorschlägt, steht es hier mit „Übernehmen“ und „Ablehnen“.</div>
            </> : offen.map(v => (
              <VorschlagKarte key={v.id} v={v}
                onJa={async () => { const e = await ki.genehmigen(v); if (e) toast.error(e); else { toast.success('Übernommen'); laden(); } }}
                onNein={async () => { const e = await ki.ablehnen(v); if (e) toast.error(e); else toast.success('Abgelehnt'); }} />
            ))}
          {gemessen.length > 0 && <div className="text-xs text-muted-foreground">
            Änderungen der letzten 30 Tage: {[['weniger', 'weniger Strom'], ['mehr', 'mehr Strom'], ['nicht messbar', 'nicht messbar'], ['nicht trennbar', 'nicht trennbar'], ['zu früh', 'zu früh']]
              .filter(([u]) => zaehl(u) > 0).map(([u, t]) => `${zaehl(u)} ${t}`).join(' · ')}
            {zaehl('nicht trennbar') > 0 ? ' – mehrere Änderungen gleichzeitig machen jede unmessbar, besser eine zur Zeit.' : ''}
          </div>}
          {zurueck.length > 0 && <div className="text-xs text-muted-foreground">
            Von der KI zurückgehalten (7 Tage): {zurueck.length} Vorschl{zurueck.length === 1 ? 'ag' : 'äge'} der Regeln
            {zurueck[0].notiz ? ` – ${String(zurueck[0].notiz).replace(/^Haiku:\s*/, '')}` : ''}
          </div>}
          <button type="button" onClick={() => onNavigate('ki')} className="text-sm underline underline-offset-2 text-muted-foreground hover:text-foreground">Alle Vorschläge und Hinweise</button>
        </Karte>
      </div>
    </div>
  );
}

function Zeile({ name, breite, farbe, werte, gebaeude, hilft, ki, gedimmt = false }: {
  name: string; breite: number; farbe: string; werte: string; gebaeude: boolean; hilft: string; ki: string; gedimmt?: boolean;
}) {
  return (
    <>
      <span className={`text-sm ${gedimmt ? 'text-muted-foreground' : ''}`}>{name}</span>
      <div className="h-2.5 rounded-full bg-muted" role="img" aria-label={`${name}: ${werte}`}>
        <div className="h-2.5 rounded-full" style={{ width: `${Math.max(2, Math.min(100, breite))}%`, background: farbe }} />
      </div>
      <span className="text-sm tabular-nums whitespace-nowrap text-muted-foreground">{werte}</span>
      {gebaeude
        ? <span className="justify-self-start text-[11px] font-semibold rounded-md px-2 py-0.5 bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">Gebäude</span>
        : <span />}
      <span className="text-[13px] leading-snug">{hilft}</span>
      <span className="text-[13px] leading-snug text-muted-foreground">{ki}</span>
    </>
  );
}

function RaumBlock({ name, breite, farbe, werte, gebaeude, hilft, ki, gedimmt = false }: {
  name: string; breite: number; farbe: string; werte: string; gebaeude: boolean; hilft: string; ki: string; gedimmt?: boolean;
}) {
  return (
    <div className="py-3 first:pt-1 space-y-1.5">
      <div className="flex items-baseline gap-2">
        <span className={`text-sm font-medium ${gedimmt ? 'text-muted-foreground' : ''}`}>{name}</span>
        {gebaeude && <span className="text-[11px] font-semibold rounded-md px-1.5 py-0.5 bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">Gebäude</span>}
        <span className="ml-auto text-sm tabular-nums whitespace-nowrap text-muted-foreground">{werte}</span>
      </div>
      <div className="h-2 rounded-full bg-muted" role="img" aria-label={`${name}: ${werte}`}>
        <div className="h-2 rounded-full" style={{ width: `${Math.max(2, Math.min(100, breite))}%`, background: farbe }} />
      </div>
      <div className="text-[13px] leading-snug"><span className="text-muted-foreground">Hilft: </span>{hilft}</div>
      <div className="text-[13px] leading-snug text-muted-foreground">KI: {ki}</div>
    </div>
  );
}
