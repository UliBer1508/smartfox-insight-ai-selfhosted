// Auto-Steuerung › 1 „Überblick“ (10.12.2026) – Mockup freigegeben („passt“).
// Uli: „Es ist alles so unübersichtlich wie vorher.“ Die Seite beantwortet zuerst vier Fragen, alles andere steht
// unverändert zugeklappt darunter (Wo stehen wir?, Verlauf und Wirkung, Steuerung, Plan).
//   1 Was hat der Strom gekostet?          energie_tag (Netzkosten, Anteile Heizung / Warmwasser+Auto / Haus nach kWh)
//   2 Wohin geht der Heizstrom – was hilft? raum_verlauf (SQL 66) + letzte genehmigte Änderung je Raum und ihre Wirkung
//   3 Nutzt die Steuerung die Sonne?        energie_tag (PV, Einspeisung, Batterie voll an Sonnentagen)
//   4 Zu entscheiden                        useKiVorschlaege (dieselben Karten wie in „Wo stehen wir?“)
// Nur Anzeige – nichts an Steuerung, KI oder Messung geändert. doc/UEBERBLICK-AUTO-STEUERUNG-2026-12-10.md
// 16.12.2026 – Heizung auf einen Blick (Aufbau nach evcc, Inhalt Heizung; Uli: „wir sind hier nicht in evcc,
// sondern Heizung Venediger“): Fragen 1 und 3 sind jetzt eine Karte mit zwei Ringen (Wohin ging die Sonne? /
// Woher kam der Heizstrom?), vier Kennzahlen zur Heizung und Balken je Tag bzw. Monat (Sonne ↑, Heizstrom ↓).
// Heizstrom nach Quelle GEMESSEN wie in „Wo stehen wir?“ (SQL 50): tages_bewertung.heiz_pv/batt/netz_kwh.
// Fragen 2 und 4 unverändert. doc/UEBERBLICK-HEIZUNG-2026-12-16.md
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
  rest_kwh: number | null; haus_kwh: number | null; pv_kwh: number | null; einspeisung_kwh: number | null; soc_max: number | null; stunden: number;
  batt_laden_kwh: number | null; batt_entladen_kwh: number | null; bezug_ct: number | null;
  // aus tages_bewertung (bewertet täglich 09:55; fehlt für Tage ohne Bewertung)
  hz?: { heiz: number; pv: number; batt: number; netz: number } | null };
type Bewertung = { tag: string; heizung_kwh: number | null; heiz_pv_kwh: number | null; heiz_batt_kwh: number | null; heiz_netz_kwh: number | null };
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
    ...fluss(t),
  };
}

// Flüsse (16.12.2026), alles gemessen, nichts geschätzt:
//   Sonne (energie_tag):   in die Heizung = heiz_pv · Batterie geladen · übrige Verbraucher = PV − Einspeisung
//                          − Batterie laden − heiz_pv (Warmwasser, Auto, Sauna, Haus) · Einspeisung
//   Heizstrom (tages_bewertung, SQL 50): Sonne · Batterie · Netz – je Stunde aus Thermostat „heizt“ × Raumleistung
// Tage ohne Bewertung (heute, gestern vor 09:55) zählen beim Heizstrom nicht mit (hzTage).
function fluss(t: Tag[]) {
  const s = (k: keyof Tag) => t.reduce((a, d) => a + n0(d[k] as number | null), 0);
  const h = (k: 'heiz' | 'pv' | 'batt' | 'netz') => t.reduce((a, d) => a + n0(d.hz?.[k]), 0);
  const pv = s('pv_kwh'), einsp = s('einspeisung_kwh'), laden = s('batt_laden_kwh');
  const heizPv = h('pv'), heizBatt = h('batt'), heizNetz = h('netz');
  const pvUebrig = Math.max(0, pv - einsp - laden - heizPv);
  const kwhPreis = t.filter(d => d.bezug_ct != null);
  const bezugCt = kwhPreis.length ? kwhPreis.reduce((a, d) => a + n0(d.bezug_ct), 0) / kwhPreis.length : null;
  const hzTage = t.filter(d => d.hz).length;
  // Heizkosten aus dem Netz: Heizstrom-Netz × Bezugspreis des Tages
  const heizNetzEur = t.reduce((a, d) => a + n0(d.hz?.netz) * n0(d.bezug_ct) / 100, 0);
  const heizSonneEur = t.reduce((a, d) => a + (n0(d.hz?.pv) + n0(d.hz?.batt)) * n0(d.bezug_ct) / 100, 0);
  return { laden, heizPv, heizBatt, heizNetz, heiz: heizPv + heizBatt + heizNetz, pvUebrig, bezugCt, hzTage, heizNetzEur, heizSonneEur };
}

const FARBE = {
  sonne: 'hsl(var(--success))',
  batterie: 'hsl(var(--primary))',
  uebrig: 'hsl(var(--energy-neutral))',
  einspeisung: 'hsl(var(--accent))',
  netz: 'hsl(var(--energy-import))',
};

type Teil = { label: string; kwh: number; farbe: string };

function Ring({ teile, mitte, einheit, aria }: { teile: Teil[]; mitte: string; einheit: string; aria: string }) {
  const r = 52, u = 2 * Math.PI * r;
  const sum = teile.reduce((a, x) => a + x.kwh, 0);
  let off = 0;
  return (
    <div className="relative w-[128px] h-[128px] md:w-[140px] md:h-[140px] shrink-0">
      <svg viewBox="0 0 140 140" className="w-full h-full" role="img" aria-label={aria}>
        <g transform="rotate(-90 70 70)" fill="none" strokeWidth="16">
          <circle cx="70" cy="70" r={r} stroke="hsl(var(--muted))" />
          {sum > 0 && teile.map(x => {
            const len = x.kwh / sum * u;
            const el = <circle key={x.label} cx="70" cy="70" r={r} stroke={x.farbe} strokeDasharray={`${len} ${u}`} strokeDashoffset={-off} />;
            off += len;
            return el;
          })}
        </g>
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-xl md:text-2xl font-bold tabular-nums">{mitte}</span>
        <span className="text-xs text-muted-foreground">{einheit}</span>
      </div>
    </div>
  );
}

function RingBlock({ titel, teile, mitte, unten }: { titel: string; teile: Teil[]; mitte: number; unten?: React.ReactNode }) {
  const sum = teile.reduce((a, x) => a + x.kwh, 0);
  return (
    <div className="space-y-3 min-w-0">
      <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{titel}</div>
      <div className="flex items-center gap-4 md:gap-5">
        <Ring teile={teile} mitte={z(mitte, mitte < 100 ? 1 : 0)} einheit="kWh"
          aria={`${titel}: ${teile.map(x => `${x.label} ${z(sum > 0 ? x.kwh / sum * 100 : 0)} %`).join(', ')}`} />
        <div className="grid grid-cols-[10px_auto_1fr] items-center gap-x-2.5 gap-y-2 text-sm">
          {teile.map(x => (
            <div key={x.label} className="contents">
              <span className="w-2.5 h-2.5 rounded-full" style={{ background: x.farbe }} />
              <b className="tabular-nums text-right">{z(sum > 0 ? x.kwh / sum * 100 : 0)} %</b>
              <span>{x.label}</span>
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
      <div className={`text-2xl md:text-3xl font-bold tabular-nums ${farbe ?? ''}`}>{wert}</div>
      <div className="text-sm text-muted-foreground">{children}</div>
    </div>
  );
}

// Balken je Tag (Woche, Monat) bzw. je Monat (Jahr): Sonne nach oben, Verbrauch nach unten – wie evcc.
const MON = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
function Balken({ tage, periode }: { tage: Tag[]; periode: Periode }) {
  const gruppen = useMemo(() => {
    const m = new Map<string, Tag[]>();
    for (const d of tage) {
      const k = periode === 'jahr' ? d.tag.slice(0, 7) : d.tag;
      m.set(k, [...(m.get(k) ?? []), d]);
    }
    return [...m.entries()].map(([k, t]) => {
      const f = fluss(t);
      const pv = t.reduce((a, d) => a + n0(d.pv_kwh), 0), einsp = t.reduce((a, d) => a + n0(d.einspeisung_kwh), 0);
      const label = periode === 'jahr' ? MON[Number(k.slice(5, 7)) - 1] : periode === 'woche'
        ? new Date(`${k}T12:00:00Z`).toLocaleDateString('de-DE', { weekday: 'short', timeZone: 'UTC' }) : String(Number(k.slice(8, 10)));
      return { k, label, oben: [f.heizPv, f.laden, f.pvUebrig, einsp], unten: [f.heizPv, f.heizBatt, f.heizNetz], pv, ohne: f.hzTage === 0 };
    });
  }, [tage, periode]);
  if (gruppen.length === 0) return null;
  const maxO = Math.max(0.1, ...gruppen.map(g => g.oben.reduce((a, b) => a + b, 0)));
  const maxU = Math.max(0.1, ...gruppen.map(g => g.unten.reduce((a, b) => a + b, 0)));
  const H = 200, hO = Math.max(30, H * maxO / (maxO + maxU)), hU = H - hO;   // Nulllinie nach Verhältnis wie evcc
  const fO = [FARBE.sonne, FARBE.batterie, FARBE.uebrig, FARBE.einspeisung], fU = [FARBE.sonne, FARBE.batterie, FARBE.netz];
  const jedes = gruppen.length > 16 ? 5 : 1;
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <div className="w-14 shrink-0 flex flex-col text-[11px] text-muted-foreground text-right">
          <div style={{ height: hO }} className="flex flex-col justify-between"><span>{z(maxO)} kWh</span><span>Sonne ↑</span></div>
          <div style={{ height: hU }} className="flex flex-col justify-between pt-1"><span>Heizstrom ↓</span><span>{z(maxU)} kWh</span></div>
        </div>
        <div className="flex-1 min-w-0 flex gap-[3px]" role="img"
          aria-label={`Sonne und Heizstrom je ${periode === 'jahr' ? 'Monat' : 'Tag'}`}>
          {gruppen.map((g, i) => (
            <div key={g.k} className="flex-1 min-w-0 flex flex-col"
              title={g.ohne ? `${g.label}: Sonne ${z(g.pv, 1)} kWh · Heizstrom noch nicht bewertet (täglich 09:55)`
                : `${g.label}: Sonne ${z(g.pv, 1)} kWh · Heizstrom ${z(g.unten.reduce((a, b) => a + b, 0), 1)} kWh, davon Netz ${z(g.unten[2], 1)} kWh`}>
              <div style={{ height: hO }} className="flex flex-col-reverse">
                {g.oben.map((v, j) => <div key={j} style={{ height: v / maxO * hO, background: fO[j] }} />)}
              </div>
              <div className="h-px bg-border" />
              <div style={{ height: hU }} className="flex flex-col">
                {g.unten.map((v, j) => <div key={j} style={{ height: v / maxU * hU, background: fU[j] }} className={j === 2 ? 'rounded-b-sm' : ''} />)}
              </div>
              <div className="h-4 text-[10px] text-muted-foreground text-center truncate">{i % jedes === 0 ? g.label : ''}</div>
            </div>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground pl-16">
        {[['Sonne', FARBE.sonne], ['Batterie', FARBE.batterie], ['Warmwasser, Auto, Haus', FARBE.uebrig], ['Einspeisung', FARBE.einspeisung], ['Netz', FARBE.netz]].map(([t, f]) => (
          <span key={t} className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: f }} />{t}</span>
        ))}
      </div>
    </div>
  );
}

function mitHeizung(tage: Tag[], bew: Bewertung[]): Tag[] {
  const m = new Map(bew.map(x => [x.tag, x]));
  return tage.map(d => {
    const x = m.get(d.tag);
    return { ...d, hz: x && x.heiz_netz_kwh != null
      ? { heiz: n0(x.heizung_kwh), pv: n0(x.heiz_pv_kwh), batt: n0(x.heiz_batt_kwh), netz: n0(x.heiz_netz_kwh) } : null };
  });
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
    const sel = 'tag, netz_kosten_eur, netz_kwh, verbrauch_kwh, heizung_kwh, rest_kwh, haus_kwh, pv_kwh, einspeisung_kwh, soc_max, stunden, batt_laden_kwh, batt_entladen_kwh, bezug_ct';
    const tbSel = 'tag, heizung_kwh, heiz_pv_kwh, heiz_batt_kwh, heiz_netz_kwh';
    const [t, v, r, a, zh, tb, tbv] = await Promise.all([
      db.from('energie_tag').select(sel).gte('tag', b.von).lt('tag', bisEff).order('tag'),
      db.from('energie_tag').select(sel).gte('tag', vb.von).lt('tag', vb.bis).order('tag'),
      db.rpc('raum_verlauf', { p_von: b.von, p_bis: bisEff }),
      db.from('ki_vorschlaege').select('id, room_id, titel, alt_wert, entschieden_wert, neu_wert, einheit, entschieden_at, wirkung')
        .in('art', ['vorschlag', 'ruecknahme']).in('status', ['genehmigt', 'geaendert']).not('entschieden_at', 'is', null)
        .order('entschieden_at', { ascending: false }).limit(200),
      // 10.12.2026: was Haiku von den Regel-Vorschlägen zurückgehalten hat (doc/FIX-KI-PRUEFT-REGELN-2026-12-10.md)
      db.from('ki_vorschlaege').select('titel, notiz').eq('status', 'zurueckgehalten')
        .gte('entschieden_at', new Date(Date.now() - 7 * 86400000).toISOString()).order('entschieden_at', { ascending: false }).limit(20),
      db.from('tages_bewertung').select(tbSel).gte('tag', b.von).lt('tag', bisEff),
      db.from('tages_bewertung').select(tbSel).gte('tag', vb.von).lt('tag', vb.bis),
    ]);
    if (t.error) { setFehler(t.error.message); return; }
    setFehler(null);
    setTage(mitHeizung(t.data ?? [], tb.error ? [] : tb.data ?? []));
    setVglTage(mitHeizung(v.data ?? [], tbv.error ? [] : tbv.data ?? []));
    setRaeume(r.error ? null : (r.data ?? null)); setAend(a.data ?? []); setZurueck(zh.error ? [] : (zh.data ?? []));
  }, [b.von, bisEff, vb.von, vb.bis]);
  useEffect(() => {
    laden();
    const id = setInterval(() => { if (document.visibilityState === 'visible') laden(); }, 15 * 60_000);
    return () => clearInterval(id);
  }, [laden]);

  const s = useMemo(() => summe(tage), [tage]);
  const sv = useMemo(() => summe(vglTage), [vglTage]);
  // Heizkosten (Netz) je bewertetem Tag gegen Vorperiode
  const jeTag = s.hzTage > 0 ? s.heizNetzEur / s.hzTage : null;
  const vglJeTag = sv.hzTage > 0 ? sv.heizNetzEur / sv.hzTage : null;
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
  // 16.12.2026: Heizkosten gemessen (Heizstrom aus dem Netz × Preis); ohne Bewertung wie bisher nach Verbrauchsanteil
  const heizEurBasis = s.hzTage > 0 ? s.heizNetzEur : s.heizEur;
  const heizEurRaum = (kwh: number) => (raeume?.kwh ? heizEurBasis * kwh / raeume.kwh : null);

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
    : [s.hzTage > 0
        ? `Heizstrom ${z(s.heiz)} kWh${periode !== 'jahr' && bisEff < b.bis ? ' bisher' : ''}, davon ${z(s.heiz > 0 ? s.heizNetz / s.heiz * 100 : 0)} % aus dem Netz – ${eur(s.heizNetzEur)} Netzkosten für die Heizung.`
        : `Netzstrom ${eur(s.kosten)}${periode !== 'jahr' && bisEff < b.bis ? ' bisher' : ''}, davon ${z(s.heizPct)} % Heizung.`,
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
        <Karte titel="1 · Heizung: Sonne, Heizstrom und Kosten" breit>
          {s.tage === 0 ? <div className="text-sm text-muted-foreground">Für diesen Zeitraum gibt es noch keine Daten.</div> : <>
            <div className="grid gap-6 lg:grid-cols-[1fr_1fr_1.15fr]">
              <RingBlock titel="Wohin ging die Sonne?" mitte={s.pv} teile={[
                { label: 'Heizung', kwh: s.heizPv, farbe: FARBE.sonne },
                { label: 'Batterie geladen', kwh: s.laden, farbe: FARBE.batterie },
                { label: 'Warmwasser, Auto, Haus', kwh: s.pvUebrig, farbe: FARBE.uebrig },
                { label: 'Einspeisung', kwh: s.einsp, farbe: FARBE.einspeisung }]}
                unten={s.sonnentage > 0 ? <div className="text-xs text-muted-foreground">Batterie an {s.batterieVoll} von {s.sonnentage} Sonnentagen voll.</div> : undefined} />
              {s.hzTage > 0
                ? <RingBlock titel="Woher kam der Heizstrom?" mitte={s.heiz} teile={[
                    { label: 'Sonne', kwh: s.heizPv, farbe: FARBE.sonne },
                    { label: 'Batterie', kwh: s.heizBatt, farbe: FARBE.batterie },
                    { label: 'Netz', kwh: s.heizNetz, farbe: FARBE.netz }]}
                    unten={s.hzTage < tage.length ? <div className="text-xs text-muted-foreground">
                      {tage.length - s.hzTage} Tag{tage.length - s.hzTage === 1 ? '' : 'e'} noch nicht bewertet (täglich 09:55).</div> : undefined} />
                : <div className="text-sm text-muted-foreground">Heizstrom für diesen Zeitraum noch nicht bewertet (täglich 09:55, Daten ab 26.10.2026).</div>}
              <div className="grid grid-cols-2 gap-x-6 gap-y-5 content-start">
                <Kennzahl titel="Sonnenanteil Heizung" farbe="text-success" wert={`${z(s.heiz > 0 ? (s.heizPv + s.heizBatt) / s.heiz * 100 : 0)} %`}>
                  {z(s.heizNetz)} kWh aus dem Netz</Kennzahl>
                <Kennzahl titel="Gespart durch PV" farbe="text-success" wert={eur(s.heizSonneEur, 2)}>
                  {z(s.heizPv + s.heizBatt)} kWh aus Sonne und Batterie</Kennzahl>
                <Kennzahl titel="Heizkosten Netz" wert={eur(s.heizNetzEur, 2)}>
                  {jeTag != null && <span className={diffPct == null ? '' : diffPct > 0 ? 'text-destructive' : 'text-success'}>
                    {eur(jeTag, 2)} am Tag{diffPct != null ? ` · ${diffPct > 0 ? '+' : ''}${z(diffPct)} % zu ${NAME[periode]}` : ''}</span>}</Kennzahl>
                <Kennzahl titel="Zu entscheiden" wert={ki.loading ? '…' : String(offen.length)} farbe={offen.length > 0 ? 'text-accent' : undefined}>
                  {offen.length > 0 ? 'KI-Vorschläge, siehe unten' : 'nichts offen'}</Kennzahl>
              </div>
            </div>
            {s.kosten > 0 && s.hzTage > 0 && (() => {
              const heizEur = Math.min(s.kosten, s.heizNetzEur), restEur = Math.max(0, s.kosten - heizEur);
              return <div className="space-y-1.5">
                <div className="flex h-2.5 rounded-full overflow-hidden" role="img"
                  aria-label={`Netzkosten ${eur(s.kosten)}: Heizung ${eur(heizEur)}, Warmwasser, Auto, Sauna und Haus ${eur(restEur)}`}>
                  <div style={{ width: `${heizEur / s.kosten * 100}%`, background: FARBE.netz }} />
                  <div style={{ width: `${restEur / s.kosten * 100}%`, background: FARBE.uebrig }} />
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span className="font-medium">Netzkosten gesamt {eur(s.kosten)}:</span>
                  <span><span className="inline-block w-2.5 h-2.5 rounded-sm mr-1.5" style={{ background: FARBE.netz }} />Heizung {eur(heizEur)}</span>
                  <span><span className="inline-block w-2.5 h-2.5 rounded-sm mr-1.5" style={{ background: FARBE.uebrig }} />Warmwasser, Auto, Sauna, Haus {eur(restEur)}</span>
                </div>
              </div>;
            })()}
            <Balken tage={tage} periode={periode} />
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

        <Karte titel="3 · Zu entscheiden" breit>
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
