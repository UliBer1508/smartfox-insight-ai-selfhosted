// Auto-Steuerung › 1 „Überblick“ (10.12.2026) – Mockup freigegeben („passt“).
// Uli: „Es ist alles so unübersichtlich wie vorher.“ Die Seite beantwortet zuerst die wichtigen Fragen, alles andere
// steht unverändert zugeklappt darunter (Wo stehen wir?, Verlauf und Wirkung, Steuerung, Plan).
// 16.12.2026 – Heizung auf einen Blick, Aufbau wie die evcc-Seite „Energie“ (Uli: „evcc hat sehr schöne einfache
// Darstellungen“ – „wir sind hier nicht in evcc, sondern Heizung Venediger“). Mockup: Design-Canvas
// „Heizung Venediger – Energie-Übersicht im evcc-Stil“.
//   Ringe + Kennzahlen  „Wohin ging die Sonne?“, „Woher kam der Heizstrom?“, Sonnenanteil, Gespart durch PV,
//                       Netzkosten Heizung, Zu entscheiden. Quelle energie_stunde (SQL 35); Heizstrom-Herkunft je
//                       Stunde anteilig wie „Heizung jetzt“ (SQL 59) und Heizung München.
//   Verlauf             Schalter Gesamt / Je Raum: Gesamt = Balken (Tag je Stunde, Woche/Monat je Tag, Jahr je Monat),
//                       Je Raum = die bisherige Raumliste (raum_verlauf, SQL 66 – unverändert).
// Nicht im Überblick, weil schon vorhanden (Uli 16.12.: nichts doppelt): Räume jetzt → Übersicht, Modus → 4 Steuerung,
// Vorschläge genehmigen → KI › Zu entscheiden.
// Nur Anzeige – nichts an Steuerung, KI oder Messung geändert. doc/UEBERBLICK-HEIZUNG-2026-12-16.md
import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useKiVorschlaege } from '@/hooks/useKiVorschlaege';
import { useHeatingSettings } from '@/hooks/useHeatingSettings';
import { bereich, heuteWien, plusTage, verschieben, wienMs } from './verlaufZeit';
import { TZ } from './planerTeile';
import { wirkungText, type Wirkung2 } from './wirkungText';
import type { RaumVerlauf, RaumZeile } from './VerlaufAnsicht';

const db = supabase as any; // energie_tag, energie_stunde, raum_verlauf, ki_vorschlaege nicht in types.ts

type Periode = 'tag' | 'woche' | 'monat' | 'jahr';
type TagZeile = { tag: string; netz_kosten_eur: number | null; netz_kwh: number | null; pv_kwh: number | null; soc_max: number | null;
  stunden: number; bezug_ct: number | null };
type StundeZeile = { stunde: string; pv_kwh: number | null; verbrauch_kwh: number | null; heizung_kwh: number | null; netz_kwh: number | null;
  einspeisung_kwh: number | null; batt_laden_kwh: number | null; batt_entladen_kwh: number | null };
type Aenderung = { id: string; room_id: string | null; titel: string; alt_wert: number | null; entschieden_wert: number | null; neu_wert: number | null;
  einheit: string | null; entschieden_at: string; wirkung: Wirkung2 | null };

const ZEIGEN = 5;                    // so viele Räume einzeln, der Rest zusammen
const SONNENTAG_KWH = 15;            // ab so viel PV zählt ein Tag für „Batterie voll?“
const n0 = (x: number | null | undefined) => Number(x ?? 0);
const z = (v: number | null | undefined, st = 0) =>
  v == null || !isFinite(Number(v)) ? '–' : Number(v).toLocaleString('de-DE', { minimumFractionDigits: st, maximumFractionDigits: st });
const eur = (v: number | null | undefined, st = 0) => `${z(v, st)} €`;
const kwh = (v: number) => z(v, v < 10 ? 1 : 0);
const dm = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;
const NAME: Record<Periode, string> = { tag: 'Vortag', woche: 'Vorwoche', monat: 'Vormonat', jahr: 'Vorjahr' };
const MON = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

const FARBE = {
  sonne: 'hsl(var(--success))',
  batterie: 'hsl(var(--primary))',
  uebrig: 'hsl(var(--energy-neutral))',
  einspeisung: 'hsl(var(--accent))',
  netz: 'hsl(var(--energy-import))',
};

// Wiener Kalendertag und Stunde eines UTC-Zeitstempels
const fmtWien = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
function wien(iso: string) {
  const p = Object.fromEntries(fmtWien.formatToParts(new Date(iso)).map(x => [x.type, x.value]));
  return { tag: `${p.year}-${p.month}-${p.day}`, h: Number(p.hour) };
}

// Eine Stunde (SQL 59 „heizstrom_herkunft“, wie Heizung München):
//   Netz = Heizung × Netzbezug / Verbrauch · Batterie = Heizung × Entladung / Verbrauch · Sonne = Rest
//   Sonne: in die Heizung = Heizung-Sonne · Batterie geladen · Einspeisung · übrige = PV − alles andere
//   (Warmwasser, Auto, Sauna, Haus). Werte < 0 werden 0.
type Fluss = { pv: number; heizPv: number; heizBatt: number; heizNetz: number; laden: number; einsp: number; uebrig: number };
function stundeFluss(s: StundeZeile): Fluss {
  const heiz = n0(s.heizung_kwh), verbr = n0(s.verbrauch_kwh);
  const fn = verbr > 0 ? Math.min(1, n0(s.netz_kwh) / verbr) : 0;
  const fa = verbr > 0 ? Math.min(1 - fn, n0(s.batt_entladen_kwh) / verbr) : 0;
  const heizNetz = heiz * fn, heizBatt = heiz * fa, heizPv = Math.max(0, heiz - heizNetz - heizBatt);
  const pv = n0(s.pv_kwh), laden = n0(s.batt_laden_kwh), einsp = n0(s.einspeisung_kwh);
  return { pv, heizPv, heizBatt, heizNetz, laden, einsp, uebrig: Math.max(0, pv - laden - einsp - heizPv) };
}
const NULL_FLUSS: Fluss = { pv: 0, heizPv: 0, heizBatt: 0, heizNetz: 0, laden: 0, einsp: 0, uebrig: 0 };
const plus = (a: Fluss, b: Fluss): Fluss => ({ pv: a.pv + b.pv, heizPv: a.heizPv + b.heizPv, heizBatt: a.heizBatt + b.heizBatt,
  heizNetz: a.heizNetz + b.heizNetz, laden: a.laden + b.laden, einsp: a.einsp + b.einsp, uebrig: a.uebrig + b.uebrig });

// Zeitraum zusammenrechnen: Flüsse aus den Stunden, Kosten mit dem Bezugspreis des Tages (energie_tag.bezug_ct)
function auswerten(stunden: StundeZeile[], tage: TagZeile[]) {
  const preis = new Map(tage.map(t => [t.tag, n0(t.bezug_ct)]));
  let f = NULL_FLUSS, heizNetzEur = 0, heizSonneEur = 0;
  for (const s of stunden) {
    const x = stundeFluss(s), ct = preis.get(wien(s.stunde).tag) ?? 0;
    f = plus(f, x);
    heizNetzEur += x.heizNetz * ct / 100;
    heizSonneEur += (x.heizPv + x.heizBatt) * ct / 100;
  }
  const kosten = tage.reduce((a, t) => a + n0(t.netz_kosten_eur), 0);
  const tageAnz = tage.reduce((a, t) => a + Math.min(24, t.stunden) / 24, 0);
  const sonnentage = tage.filter(t => n0(t.pv_kwh) >= SONNENTAG_KWH && t.stunden >= 20);
  return { ...f, heiz: f.heizPv + f.heizBatt + f.heizNetz, heizNetzEur, heizSonneEur, kosten, tageAnz, stundenAnz: stunden.length,
    sonnentage: sonnentage.length, batterieVoll: sonnentage.filter(t => n0(t.soc_max) >= 95).length };
}

// energie_stunde seitenweise (PostgREST liefert höchstens 1000 Zeilen je Abfrage)
async function stundenLaden(von: string, bis: string): Promise<StundeZeile[]> {
  const sel = 'stunde, pv_kwh, verbrauch_kwh, heizung_kwh, netz_kwh, einspeisung_kwh, batt_laden_kwh, batt_entladen_kwh';
  const a = new Date(wienMs(von)).toISOString(), b = new Date(wienMs(bis)).toISOString();
  const alle: StundeZeile[] = [];
  for (let i = 0; i < 20; i++) {
    const { data, error } = await db.from('energie_stunde').select(sel).gte('stunde', a).lt('stunde', b).order('stunde').range(i * 1000, i * 1000 + 999);
    if (error) throw new Error(error.message);
    alle.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return alle;
}

type Teil = { label: string; wert: number; farbe: string };

function Ring({ teile, mitte, einheit, aria }: { teile: Teil[]; mitte: string; einheit: string; aria: string }) {
  const r = 52, u = 2 * Math.PI * r;
  const sum = teile.reduce((a, x) => a + x.wert, 0);
  let off = 0;
  return (
    <div className="relative w-[120px] h-[120px] md:w-[140px] md:h-[140px] shrink-0">
      <svg viewBox="0 0 140 140" className="w-full h-full" role="img" aria-label={aria}>
        <g transform="rotate(-90 70 70)" fill="none" strokeWidth="16">
          <circle cx="70" cy="70" r={r} stroke="hsl(var(--muted))" />
          {sum > 0 && teile.map(x => {
            const len = x.wert / sum * u;
            const el = <circle key={x.label} cx="70" cy="70" r={r} stroke={x.farbe} strokeDasharray={`${len} ${u}`} strokeDashoffset={-off} />;
            off += len;
            return el;
          })}
        </g>
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-xl md:text-2xl font-bold tabular-nums">{mitte}</span>
        <span className="text-[11px] text-muted-foreground whitespace-nowrap">{einheit}</span>
      </div>
    </div>
  );
}

function RingBlock({ titel, einheit, teile, unten }: { titel: string; einheit: string; teile: Teil[]; unten?: React.ReactNode }) {
  const sum = teile.reduce((a, x) => a + x.wert, 0);
  const pct = (w: number) => `${z(sum > 0 ? w / sum * 100 : 0)} %`;
  return (
    <div className="space-y-3 min-w-0">
      <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{titel}</div>
      <div className="flex items-center gap-4 md:gap-6">
        <Ring teile={teile} mitte={kwh(sum)} einheit={einheit} aria={`${titel}: ${teile.map(x => `${x.label} ${pct(x.wert)}`).join(', ')}`} />
        <div className="grid grid-cols-[10px_3.25rem_minmax(0,1fr)] items-center gap-x-2.5 gap-y-2.5 text-sm">
          {teile.map(x => (
            <div key={x.label} className="contents">
              <span className="w-2.5 h-2.5 rounded-full" style={{ background: x.farbe }} />
              <b className="tabular-nums text-right whitespace-nowrap">{pct(x.wert)}</b>
              <span className="leading-snug">{x.label}</span>
            </div>
          ))}
        </div>
      </div>
      {unten}
    </div>
  );
}

function Kennzahl({ titel, wert, farbe, children }: { titel: string; wert: string; farbe?: string; children?: React.ReactNode }) {
  return (
    <div className="space-y-0.5 min-w-0">
      <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{titel}</div>
      <div className={`text-2xl md:text-3xl font-bold tabular-nums whitespace-nowrap ${farbe ?? ''}`}>{wert}</div>
      <div className="text-sm text-muted-foreground leading-snug">{children}</div>
    </div>
  );
}

// Balken wie evcc: Sonne nach oben (Heizung, Batterie, übrige, Einspeisung), Heizstrom nach unten (Sonne, Batterie, Netz).
// Tag: 24 Stunden · Woche/Monat: je Tag · Jahr: je Monat. Schmale Balken mit festem Platz je Spalte.
function Balken({ stunden, periode, von }: { stunden: StundeZeile[]; periode: Periode; von: string }) {
  const spalten = useMemo(() => {
    const keys: string[] = [];
    if (periode === 'tag') for (let h = 0; h < 24; h++) keys.push(String(h));
    else if (periode === 'jahr') for (let m = 1; m <= 12; m++) keys.push(`${von.slice(0, 4)}-${String(m).padStart(2, '0')}`);
    else { const n = periode === 'woche' ? 7 : new Date(Date.UTC(Number(von.slice(0, 4)), Number(von.slice(5, 7)), 0)).getUTCDate();
      for (let i = 0; i < n; i++) keys.push(plusTage(von, i)); }
    const m = new Map<string, Fluss>(keys.map(k => [k, NULL_FLUSS]));
    for (const s of stunden) {
      const w = wien(s.stunde);
      const k = periode === 'tag' ? String(w.h) : periode === 'jahr' ? w.tag.slice(0, 7) : w.tag;
      if (m.has(k)) m.set(k, plus(m.get(k)!, stundeFluss(s)));
    }
    return keys.map((k, i) => {
      const f = m.get(k)!;
      const label = periode === 'tag' ? (i % 3 === 0 ? String(i) : '') : periode === 'jahr' ? MON[i]
        : periode === 'woche' ? new Date(`${k}T12:00:00Z`).toLocaleDateString('de-DE', { weekday: 'short', timeZone: 'UTC' })
        : (i === 0 || (i + 1) % 5 === 0 ? String(i + 1) : '');
      return { k, label, f, oben: [f.pv], unten: [f.heizPv, f.heizBatt, f.heizNetz] };
    });
  }, [stunden, periode, von]);
  const summeO = (g: { oben: number[] }) => g.oben.reduce((a, b) => a + b, 0);
  const summeU = (g: { unten: number[] }) => g.unten.reduce((a, b) => a + b, 0);
  const maxO = Math.max(...spalten.map(summeO)), maxU = Math.max(...spalten.map(summeU));
  if (maxO + maxU <= 0) return null;
  const H = 220, hO = Math.max(40, Math.round(H * maxO / (maxO + maxU))), hU = H - hO;   // Nulllinie im Verhältnis wie evcc
  const fO = [FARBE.sonne], fU = [FARBE.sonne, FARBE.batterie, FARBE.netz];
  const einheit = periode === 'tag' ? 'kWh je Stunde' : periode === 'jahr' ? 'kWh je Monat' : 'kWh je Tag';
  const was = periode === 'tag' ? 'Uhr' : '';
  return (
    <div className="space-y-2 pt-2">
      <div className="flex gap-3">
        <div className="w-16 shrink-0 flex flex-col text-[11px] text-muted-foreground text-right">
          <div style={{ height: hO }} className="flex flex-col justify-between"><span>{kwh(maxO)} kWh</span><span>PV ↑</span></div>
          <div style={{ height: hU }} className="flex flex-col justify-between pt-1"><span>Heizung ↓</span><span>{kwh(maxU)} kWh</span></div>
        </div>
        <div className="flex-1 min-w-0 flex" role="img" aria-label={`Sonne und Heizstrom, ${einheit}`}>
          {spalten.map(g => (
            <div key={g.k} className="flex-1 min-w-0 flex flex-col items-center"
              title={`${g.label || g.k}${was ? ' ' + was : ''}: Sonne ${z(g.f.pv, 1)} kWh · Heizstrom ${z(summeU(g), 1)} kWh (Netz ${z(g.f.heizNetz, 1)}, Batterie ${z(g.f.heizBatt, 1)}, Sonne ${z(g.f.heizPv, 1)})`}>
              <div style={{ height: hO }} className="w-[62%] max-w-[22px] flex flex-col-reverse">
                {g.oben.map((v, j) => <div key={j} style={{ height: maxO > 0 ? v / maxO * hO : 0, background: fO[j] }} />)}
              </div>
              <div className="w-full h-px bg-border" />
              <div style={{ height: hU }} className="w-[62%] max-w-[22px] flex flex-col">
                {g.unten.map((v, j) => <div key={j} style={{ height: maxU > 0 ? v / maxU * hU : 0, background: fU[j] }} />)}
              </div>
              <div className="h-4 mt-1 text-xs text-muted-foreground whitespace-nowrap">{g.label}</div>
            </div>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground pl-[76px]">
        {[['Sonne', FARBE.sonne], ['Batterie', FARBE.batterie], ['Netz', FARBE.netz]].map(([t, f]) => (
          <span key={t} className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: f }} />{t}</span>
        ))}
        <span>· {einheit}</span>
      </div>
    </div>
  );
}

export function UeberblickView({ onNavigate }: { onNavigate: (tab: 'overview' | 'ki' | 'settings') => void }) {
  const heute = heuteWien();
  const gestern = plusTage(heute, -1);
  const [periode, setPeriode] = useState<Periode>('tag');
  const start = (p: Periode) => (p === 'tag' ? heute : gestern);   // Tag: heute (läuft), sonst bis gestern
  const [anker, setAnker] = useState(heute);
  const b = bereich(periode, anker);
  const vb = bereich(periode, verschieben(periode, anker, -1));
  const grenze = periode === 'tag' ? plusTage(heute, 1) : heute;       // Tag zeigt auch heute
  const bisEff = b.bis <= grenze ? b.bis : grenze;
  const naechster = verschieben(periode, anker, 1);
  const vorErlaubt = bereich(periode, naechster).von <= start(periode);

  const [tage, setTage] = useState<TagZeile[]>([]);
  const [vglTage, setVglTage] = useState<TagZeile[]>([]);
  const [stunden, setStunden] = useState<StundeZeile[]>([]);
  const [vglStunden, setVglStunden] = useState<StundeZeile[]>([]);
  const [raeume, setRaeume] = useState<RaumVerlauf | null>(null);
  const [aend, setAend] = useState<Aenderung[]>([]);
  const [fehler, setFehler] = useState<string | null>(null);
  const ki = useKiVorschlaege();
  const { settings } = useHeatingSettings();
  const [ansicht, setAnsicht] = useState<'gesamt' | 'raum'>('gesamt');

  const laden = useCallback(async () => {
    const sel = 'tag, netz_kosten_eur, netz_kwh, pv_kwh, soc_max, stunden, bezug_ct';
    try {
      const [t, v, st, vst, r, a] = await Promise.all([
        db.from('energie_tag').select(sel).gte('tag', b.von).lt('tag', bisEff).order('tag'),
        db.from('energie_tag').select(sel).gte('tag', vb.von).lt('tag', vb.bis).order('tag'),
        stundenLaden(b.von, bisEff),
        stundenLaden(vb.von, vb.bis),
        db.rpc('raum_verlauf', { p_von: b.von, p_bis: bisEff }),
        db.from('ki_vorschlaege').select('id, room_id, titel, alt_wert, entschieden_wert, neu_wert, einheit, entschieden_at, wirkung')
          .in('art', ['vorschlag', 'ruecknahme']).in('status', ['genehmigt', 'geaendert']).not('entschieden_at', 'is', null)
          .order('entschieden_at', { ascending: false }).limit(200),
      ]);
      if (t.error) { setFehler(t.error.message); return; }
      setFehler(null);
      setTage(t.data ?? []); setVglTage(v.data ?? []); setStunden(st); setVglStunden(vst);
      setRaeume(r.error ? null : (r.data ?? null)); setAend(a.data ?? []);
    } catch (e) { setFehler(e instanceof Error ? e.message : String(e)); }
  }, [b.von, bisEff, vb.von, vb.bis]);
  useEffect(() => {
    laden();
    const id = setInterval(() => { if (document.visibilityState === 'visible') laden(); }, (periode === 'tag' ? 5 : 15) * 60_000);
    return () => clearInterval(id);
  }, [laden, periode]);

  const s = useMemo(() => auswerten(stunden, tage), [stunden, tage]);
  const sv = useMemo(() => auswerten(vglStunden, vglTage), [vglStunden, vglTage]);
  // Heizkosten (Netz) je Tag gegen Vorperiode
  const tageS = s.stundenAnz / 24, tageV = sv.stundenAnz / 24;
  const jeTag = tageS > 0 ? s.heizNetzEur / tageS : null;
  const vglJeTag = tageV > 0 ? sv.heizNetzEur / tageV : null;
  const diffPct = jeTag != null && vglJeTag ? (jeTag / vglJeTag - 1) * 100 : null;
  const preis = s.heizNetz > 0 ? s.heizNetzEur / s.heizNetz : 0.3;          // € je kWh Netz im Zeitraum
  const laeuft = bisEff < b.bis || (periode === 'tag' && anker === heute);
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
  // 16.12.2026: Heizkosten gemessen (Heizstrom aus dem Netz × Preis), nicht mehr nach Verbrauchsanteil
  const heizEurRaum = (k: number) => (raeume?.kwh ? s.heizNetzEur * k / raeume.kwh : null);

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

  const offen = ki.offen.filter(v => v.art !== 'info');

  if (fehler) return <div className="text-sm text-muted-foreground">{fehler}</div>;
  const restEur = Math.max(0, s.kosten - Math.min(s.kosten, s.heizNetzEur));
  const modus = String((settings as any).planer_modus ?? 'schatten');
  const modusText = modus === 'aus' ? 'Planer (Regeln)' : modus === 'steuern' ? 'KI steuert' : 'KI rechnet mit';
  const verlaufTitel = { tag: 'Tagesverlauf', woche: 'Wochenverlauf', monat: 'Monatsverlauf', jahr: 'Jahresverlauf' }[periode];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" className="inline-flex items-center gap-1 rounded-full border bg-card p-1">
          {(['tag', 'woche', 'monat', 'jahr'] as Periode[]).map(x => (
            <button key={x} type="button" role="tab" aria-selected={periode === x} onClick={() => { setPeriode(x); setAnker(start(x)); }}
              className={`min-w-[4.5rem] h-10 px-4 rounded-full text-sm font-medium transition-colors ${periode === x ? 'bg-foreground text-background' : 'text-foreground hover:bg-muted'}`}>
              {{ tag: 'Tag', woche: 'Woche', monat: 'Monat', jahr: 'Jahr' }[x]}
            </button>))}
        </div>
        <div className="flex items-center gap-1 text-sm">
          <button type="button" onClick={() => setAnker(verschieben(periode, anker, -1))} aria-label="Zeitraum zurück" className="w-10 h-10 rounded-full hover:bg-muted text-lg">«</button>
          <span className="font-medium min-w-[11rem] text-center">
            {periode === 'tag' ? (anker === heute ? `Heute, ${dm(heute)}${heute.slice(0, 4)}` : b.titel) : b.titel}</span>
          <button type="button" onClick={vorErlaubt ? () => setAnker(naechster) : undefined} disabled={!vorErlaubt} aria-label="Zeitraum vor" className="w-10 h-10 rounded-full hover:bg-muted text-lg disabled:opacity-30">»</button>
        </div>
      </div>

      <section className="rounded-xl border bg-card p-5 md:p-8">
        {s.stundenAnz === 0 ? <div className="text-sm text-muted-foreground">Für diesen Zeitraum gibt es noch keine Daten (gespeichert ab 13.10.2026).</div> :
          <div className="grid gap-x-10 gap-y-8 md:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.15fr)]">
            <RingBlock titel="Wohin ging die Sonne?" einheit="kWh PV" teile={[
              { label: 'Heizung', wert: s.heizPv, farbe: FARBE.sonne },
              { label: 'Batterie geladen', wert: s.laden, farbe: FARBE.batterie },
              { label: 'Auto + Warmwasser', wert: s.uebrig, farbe: FARBE.uebrig },
              { label: 'Einspeisung', wert: s.einsp, farbe: FARBE.einspeisung }]}
              unten={s.sonnentage > 0 ? <div className="text-xs text-muted-foreground">Batterie an {s.batterieVoll} von {s.sonnentage} Sonnentagen voll.</div> : undefined} />
            <RingBlock titel="Woher kam der Heizstrom?" einheit="kWh Heizung" teile={[
              { label: 'Sonne direkt', wert: s.heizPv, farbe: FARBE.sonne },
              { label: 'Batterie', wert: s.heizBatt, farbe: FARBE.batterie },
              { label: 'Netz', wert: s.heizNetz, farbe: FARBE.netz }]} />
            <div className="grid grid-cols-2 gap-x-8 gap-y-7 content-start md:col-span-2 xl:col-span-1">
              <Kennzahl titel="Sonnenanteil" farbe="text-success" wert={`${z(s.heiz > 0 ? (s.heizPv + s.heizBatt) / s.heiz * 100 : 0)} %`}>
                {kwh(s.heizPv + s.heizBatt)} kWh aus PV + Batterie</Kennzahl>
              <Kennzahl titel="Gespart durch PV" farbe="text-success" wert={eur(s.heizSonneEur, 2)}>
                {kwh(s.heizPv + s.heizBatt)} kWh nicht gekauft</Kennzahl>
              <Kennzahl titel="Netzkosten Heizung" wert={eur(s.heizNetzEur, 2)}>
                {kwh(s.heizNetz)} kWh · ø {z(preis * 100, 1)} ct/kWh
                {periode !== 'tag' && diffPct != null && <span className={`block ${diffPct > 0 ? 'text-destructive' : 'text-success'}`}>
                  {eur(jeTag, 2)} am Tag · {diffPct > 0 ? '+' : ''}{z(diffPct)} % zu {NAME[periode]}</span>}</Kennzahl>
              <Kennzahl titel="Zu entscheiden" wert={ki.loading ? '…' : String(offen.length)} farbe={offen.length > 0 ? 'text-accent' : undefined}>
                <button type="button" onClick={() => onNavigate('ki')} className="underline underline-offset-2 hover:text-foreground">KI-Vorschläge ansehen</button></Kennzahl>
            </div>
          </div>}
      </section>

      <section className="rounded-xl border bg-card p-5 md:p-8 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-xl md:text-2xl font-semibold">{verlaufTitel}</h3>
          <div role="tablist" className="inline-flex gap-1 rounded-full border bg-background p-1">
            {([['gesamt', 'Gesamt'], ['raum', 'Je Raum']] as const).map(([k, l]) => (
              <button key={k} type="button" role="tab" aria-selected={ansicht === k} onClick={() => setAnsicht(k)}
                className={`h-9 px-4 rounded-full text-sm font-medium ${ansicht === k ? 'bg-foreground text-background' : 'text-foreground hover:bg-muted'}`}>{l}</button>))}
          </div>
        </div>
        {ansicht === 'gesamt' ? <>
          <Balken stunden={stunden} periode={periode} von={b.von} />
          {s.kosten > 0 && <div className="text-xs text-muted-foreground">
            Netzkosten gesamt {eur(s.kosten, 2)}: Heizung {eur(Math.min(s.kosten, s.heizNetzEur), 2)} · Auto, Warmwasser, Sauna, Haus {eur(restEur, 2)}.
          </div>}
        </> : <>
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
            Kosten = Netzkosten der Heizung, nach Heizstrom je Raum verteilt. „Gebäude“: verliert je °C mehr als doppelt so viel wie der mittlere Raum (Decke, Dach, Raumhöhe) –
            dort hilft eine Maßnahme am Haus mehr als jede Einstellung. „Was hilft“ rechnet mit dem gemessenen Wärmebedarf je °C und dem Netzpreis dieses Zeitraums.
            Die KI-Spalte zeigt die Messung 7 Tage vorher/nachher.
          </div>
        </>}
      </section>

      <div className="text-sm text-muted-foreground">
        Modus: <span className="font-medium text-foreground">{modusText}</span> · umschalten unter „4 Steuerung“ · Räume jetzt in der Übersicht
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
