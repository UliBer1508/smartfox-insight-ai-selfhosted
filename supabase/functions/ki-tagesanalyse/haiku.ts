// Haiku-Prüfer (26.11.2026; v2 01.12.2026; v3 04.12.2026) – doc/KONZEPT-KI-HAIKU-2026-11-26.md,
// doc/FIX-HAIKU-V2-BELEGUNG-2026-12-01.md, doc/KONZEPT-KI-HAIKU-V3-2026-12-04.md
//
// Läuft am Ende von ki-tagesanalyse, NACH den festen Regeln. Frage: Was kann man besser machen – mit Zahlen?
//
// v2 (Uli, 01.12.2026: „Haiku hat seinen Job zu machen und zu prüfen, was man besser machen kann, und dazu alle
// Daten lesen können.“): 30 Tage Raum-Energie, Abwesenheit, Hausdaten, Gegenrechnung, Zweck je Raum, Ersparnis je Befund.
//
// v3 (Uli, 04.12.2026: „Du hattest die Aufgabe, mit Haiku eine KI mit Intelligenz einzubauen, die unsere Planung
// verbessern soll.“ – v2 durfte nur 3 Werte vorschlagen und brachte in 7 Läufen 0 Vorschläge, 13 Hinweise, meist
// Wiederholungen):
//   - alle Steuerwerte (Whitelist Stufe „suggest“, SQL 64): Min, Normal, PV-Max, Priorität, Leistung je Raum;
//     Höchstleistung ohne Sonne, Planer, PV-Schwellen, Mindest-Heizdauer, Abschalten/Nacht/Vorlauf, Puffer, Vorlauf
//     vor Rückkehr, Leistung behalten, Batterie-Grenze/-Reserve/-Schutz/-Puffer, Min-Deckel, Toleranz, Mikro-Budget,
//     Pausen, Nachts früh aus, Nachtzeiten. Nur der Planer-Modus bleibt bei Uli.
//   - bis zu 3 Wert-Vorschläge + 1 Regel-Idee (Änderung an der Logik, Claude baut sie nach Ulis Ja ein)
//   - Hinweise mit festem Thema: ein Thema, das in den letzten 7 Tagen schon gemeldet wurde, kommt nicht wieder
//   - Wochenvergleich (SQL 64) als Daten: was hat gewirkt, was nicht
//
// v4 (10.12.2026, Uli: „Eine Aktion hat immer eine Folgeaktion“ – „ein Fehler in der Regel sollte durch die KI korrigiert
// werden“): Haiku prüft ZUERST jeden Regel-Vorschlag (neu und noch offen), mit Aufheizen in Euro gerechnet, Komfort,
// Erfahrung je Regel – und hält zurück, was sich nicht lohnt; falsch rechnende Regeln → Regel-Idee.
// doc/FIX-KI-PRUEFT-REGELN-2026-12-10.md
//
// Haiku steuert nichts. Ergebnis je Lauf: höchstens 3 Vorschläge, 1 Regel-Idee, 3 Hinweise in ki_vorschlaege
// (quelle = haiku) und eine Zeile in ki_haiku_lauf. Last für Supabase: ≤ 7 kleine Zeilen am Tag, kein neuer Zeitplan.
//
// Schalter: system_settings.ki_haiku = { aktiv: true|false, modell: 'claude-haiku-5-5' }. Aus = nichts passiert.
// Fehler von Haiku stoppen die Tagesanalyse nie – die Regel-Ergebnisse sind dann schon geschrieben.

import { wissenFuerHaiku, type Wissen } from './wissen.ts';

const API_URL = 'https://api.anthropic.com/v1/messages';
const TIMEOUT_MS = 90_000;
const MAX_INFOS = 3;
const MAX_VORSCHLAEGE = 3;
const THEMA_SPERRE_TAGE = 7;   // dasselbe Thema als Hinweis frühestens nach 7 Tagen wieder
const REGEL_SPERRE_TAGE = 14;  // abgelehnte Regel-Idee (gleiches Thema) frühestens nach 14 Tagen wieder
const TAGE = 30;

/** Was Haiku vorschlagen darf – Anzeige, Einheit, Raster, größter Schritt je Vorschlag. Grenzen: Whitelist (SQL 64)
 *  plus die Abhängigkeiten unten (pruefeVorschlag). Batterie-Grenzen fehlen bewusst (eigene Empfehlung 21:00). */
const WERTE: Record<string, { label: string; einheit: string; raster: number; maxSchritt?: number }> = {
  wait_min_temp:                  { label: 'Min', einheit: '°C', raster: 0.5, maxSchritt: 1 },
  eco_temp:                       { label: 'Normal', einheit: '°C', raster: 0.5, maxSchritt: 1 },
  comfort_temp:                   { label: 'PV-Max', einheit: '°C', raster: 0.5, maxSchritt: 2 },
  priority:                       { label: 'Priorität', einheit: '', raster: 1, maxSchritt: 1 },   // Tausch mit dem Nachbarn
  heating_power_w:                { label: 'Heizleistung', einheit: 'W', raster: 50 },
  max_grid_heating_power_w:       { label: 'Höchstleistung ohne Sonne', einheit: 'W', raster: 250 },
  planer_gewicht_ziel:            { label: 'Planer: sparsamer ↔ wärmer', einheit: '', raster: 0.1, maxSchritt: 0.5 },
  pv_surplus_threshold_on:        { label: 'PV: Heizen ab', einheit: 'W', raster: 50 },
  pv_surplus_threshold_off:       { label: 'PV: Stoppen unter', einheit: 'W', raster: 50 },
  min_switch_interval_min:        { label: 'Mindest-Heizdauer je Raum', einheit: 'min', raster: 5 },
  ziel_abschalt_ueber_c:          { label: 'Abschalten bei Ziel +', einheit: '°C', raster: 0.1 },
  nacht_spitze_ueber_ziel_c:      { label: 'Nachts höchstens Ziel +', einheit: '°C', raster: 0.1 },
  min_vorlauf_c:                  { label: 'Vorlauf vor Min', einheit: '°C', raster: 0.1 },
  komfort_puffer_batterie_voll_w: { label: 'Puffer bei voller Batterie', einheit: 'W', raster: 50 },
  presence_lead_hours:            { label: 'Vorlauf vor Rückkehr', einheit: 'h', raster: 1 },
  cap_keep_max_min:               { label: 'Wer heizt, behält Leistung höchstens', einheit: 'min', raster: 15 },
  // 04.12.2026 (Uli: „Ich will nichts einstellen außer Min, Normal und PV-Max … Haiku soll alles analysieren und
  // Änderungen vorschlagen“ – „nur vorschlagen“): auch Batterie, Min-Deckel, Nacht, Mikro-Budget, Puffer, Toleranz.
  heating_min_battery_soc:        { label: 'Batterie-Grenze fürs Heizen', einheit: '%', raster: 5, maxSchritt: 15 },
  battery_night_reserve_pct:      { label: 'Batterie: Reserve über Nachtbedarf', einheit: '%', raster: 5 },
  battery_gate_floor_delta:       { label: 'Batterie-Schutz: Notfall-Abstand unter Min', einheit: '°C', raster: 0.5 },
  battery_gate_max_power_w:       { label: 'Batterie-Schutz: max. Notfall-Heizleistung', einheit: 'W', raster: 100 },
  battery_buffer_enabled:         { label: 'Batterie-Puffer', einheit: 'an/aus', raster: 1 },
  battery_buffer_bonus_w:         { label: 'Batterie-Puffer: max. Zusatz', einheit: 'W', raster: 100 },
  min_deckel_w:                   { label: 'Höchstleistung für Min (Regel-Steuerung)', einheit: 'W', raster: 250 },
  power_budget_tolerance_w:       { label: 'Toleranz kurzer Netzbezug', einheit: 'W', raster: 50 },
  tolerant_deactivation_enabled:  { label: 'Tolerant bei Wolken', einheit: 'an/aus', raster: 1 },
  micro_budget_enabled:           { label: 'Mikro-Budget', einheit: 'an/aus', raster: 1 },
  micro_heat_duration_min:        { label: 'Mikro-Budget: Heizdauer je Runde', einheit: 'min', raster: 1 },
  room_rotation_minutes:          { label: 'Mikro-Budget: Pause bis zum nächsten Raum', einheit: 'min', raster: 5 },
  min_room_pause_minutes:         { label: 'Mindest-Pause je Raum', einheit: 'min', raster: 5 },
  nacht_frueh_aus:                { label: 'Nachts früh abschalten', einheit: 'an/aus', raster: 1 },
  floor_heating_response_hours:   { label: 'Vorlauf Fußbodenheizung vor Nachtende', einheit: 'h', raster: 0.5 },
  night_start_time:               { label: 'Nacht ab', einheit: 'Uhr', raster: 0.5, maxSchritt: 1 },
  night_end_time:                 { label: 'Nacht bis', einheit: 'Uhr', raster: 0.5, maxSchritt: 1 },
};
/** Zeiten (Uhr) als Stunden mit Nachkomma; Grenzen, weil die Whitelist bei Text keine hat. */
const ZEIT_GRENZEN: Record<string, [number, number]> = { night_start_time: [18, 23.5], night_end_time: [5, 10] };
/** Aktueller Wert als Zahl: an/aus → 1/0, „20:30:00“ → 20,5 Stunden. */
function alsZahl(key: string, v: unknown): number {
  const e = WERTE[key]?.einheit;
  if (e === 'an/aus') return v === true || v === 'true' ? 1 : v === false || v === 'false' ? 0 : NaN;
  if (e === 'Uhr') { const m = /^(\d{1,2}):(\d{2})/.exec(String(v ?? '')); return m ? Number(m[1]) + Number(m[2]) / 60 : NaN; }
  return v == null || v === '' ? NaN : Number(v);
}
const RAUM_SPALTE: Record<string, string> = { wait_min_temp: 'wait_min_temp', eco_temp: 'eco_temp', comfort_temp: 'comfort_temp', priority: 'priority', heating_power_w: 'heating_power_w' };

export interface HaikuKontext {
  gestern: string;
  tage: unknown[];             // TagInfo je Tag (7 Tage, aus ki-tagesanalyse) – nur noch für Tagesart/Note
  naechte: unknown[];          // nacht_raum_kennzahlen (vollständige Nächte, SQL 47)
  rooms: any[];
  whitelist: Map<string, any>; // nur autonomy_level = suggest
  hs: any;                     // heating_settings (max_grid_heating_power_w …)
  regelVorschlaege: any[];     // was die Regeln heute vorschlagen
  regelInfos: any[];
  vorhanden: any[];            // ki_vorschlaege der letzten 60 Tage
  sperre: (key: string, roomId: string | null) => boolean;
  /** 10.12.2026: Regel-Vorschläge, die Haiku prüfen soll (neue von heute + noch offene der Vortage), je mit nr */
  zuPruefen?: any[];
  /** 26.12.2026 (SQL 68): aktive Wissens-Einträge von Uli und die Räume, die danach heute genutzt werden */
  wissen?: Wissen[];
  genutzt?: Set<string>;
}
export interface HaikuErgebnis {
  zeile: string | null;
  /** nr → Urteil. Fehlt eine nr, geht der Vorschlag durch (wie bisher). */
  pruefung: Map<number, { durchlassen: boolean; grund: string }>;
}

/** Feste Regeln in ki-tagesanalyse – damit Haiku weiß, was es prüft (Stand 10.12.2026). */
const REGELN = [
  { regel: 'Regel 1', macht: 'Hält ein Raum morgens Min, liegt tagsüber aber > 2 h unter Normal: nur Hinweis (Ursache Leistung am Tag).' },
  { regel: 'Regel 2', macht: 'An ≥ 3 trüben Tagen lagen ≥ 3 Räume > 2 h unter Normal: Höchstleistung ohne Sonne +500 W.' },
  { regel: 'Regel 4', macht: 'Min liegt ≤ 1 °C unter Normal, Raum hielt an ≥ 3 Tagen Min und war tagsüber auf Normal: Min −1 °C, „damit der Planer Wärme in die Sonnenstunden verschieben kann“. Rechnet weder Aufheizen noch Euro.' },
  { regel: 'Regel 5', macht: 'Raum hat in ≥ 3 von 7 Nächten ≥ 0,3 kWh geheizt, um Min zu halten, und lag morgens auf Min: Min −0,5 °C (bis Normal −2), Grundsatz „nachts nur Min, Estrich nur mit PV“. Nimmt an, dass die PV das Aufheizen nachholt; rechnet weder Aufheizen noch Euro. Schlägt nach jeder Änderung erneut −0,5 °C vor.' },
  { regel: 'Rücknahme', macht: 'Hat eine Spar-Änderung nach 7 Tagen messbar mehr Strom gebracht oder Min öfter verfehlt: alten Wert zurück. (Prüfst du nicht.)' },
];
/** Welche Regel einen gespeicherten Vorschlag gemacht hat (Titel-Muster, weil die Spalte fehlt). */
export function regelVon(v: any): string {
  const t = String(v?.titel ?? '');
  if (v?.art === 'ruecknahme') return 'Rücknahme';
  if (v?.quelle === 'haiku') return 'Haiku';
  if (v?.quelle !== 'tagesanalyse') return String(v?.quelle ?? '?');
  if (/nachts weniger heizen/.test(t)) return 'Regel 5';
  if (/um Netzstrom zu sparen/.test(t)) return 'Regel 4';
  if (v?.parameter_key === 'max_grid_heating_power_w') return 'Regel 2';
  return 'Regel ?';
}

const VORSCHLAG_ITEM = {
  type: 'object',
  properties: {
    parameter_key: { type: 'string', description: 'Schlüssel aus "erlaubte_werte".' },
    raum: { type: ['string', 'null'], description: 'Raumname genau wie in den Daten, bei Hauswerten null.' },
    neu_wert: { type: 'number' },
    titel: { type: 'string', description: 'Kurze Frage an Uli, z. B. „Wohnzimmer: Normal auf 20,5 °C?“' },
    was: { type: 'string', description: 'Was sich ändert, alter → neuer Wert, in einfachen Worten.' },
    warum: { type: 'string', description: 'Welche Zahlen an welchen Tagen (TT.MM.) dafür sprechen.' },
    wirkung_text: { type: 'string', description: 'Was es bringt und was es kostet (Komfort, Netzstrom, PV).' },
    einsparung_kwh_woche: { type: ['number', 'null'] },
    tage_basis: { type: 'integer', description: 'An wie vielen Tagen das Muster auftrat (mindestens 3).' },
    thema: { type: 'string', description: 'Kurzer fester Schlüssel, z. B. "wohnzimmer-normal".' },
  },
  required: ['parameter_key', 'raum', 'neu_wert', 'titel', 'was', 'warum', 'wirkung_text', 'einsparung_kwh_woche', 'tage_basis', 'thema'],
};

const BERICHT_TOOL = {
  name: 'bericht',
  description: 'Ergebnis der täglichen Prüfung. Immer genau einmal aufrufen.',
  input_schema: {
    type: 'object',
    properties: {
      vorschlaege: {
        type: 'array', maxItems: MAX_VORSCHLAEGE,
        description: 'Bis zu 3 Wert-Änderungen aus "erlaubte_werte", nach Ersparnis sortiert. Das ist dein Hauptergebnis.',
        items: VORSCHLAG_ITEM,
      },
      regel_vorschlag: {
        type: ['object', 'null'],
        description: 'Höchstens EINE Idee, wie die Steuerlogik (Regeln/Planer) geändert werden soll – nur, wenn kein erlaubter Wert das Problem lösen kann. Sonst null.',
        properties: {
          thema: { type: 'string' },
          titel: { type: 'string', description: 'Kurze Frage an Uli.' },
          was: { type: 'string', description: 'Welche Regel sich wie ändern soll – so genau, dass ein Programmierer sie einbauen kann.' },
          warum: { type: 'string', description: 'Zahlen und Tage, die dafür sprechen.' },
          wirkung_text: { type: 'string' },
          einsparung_kwh_woche: { type: ['number', 'null'] },
          tage_basis: { type: 'integer' },
        },
        required: ['thema', 'titel', 'was', 'warum', 'wirkung_text', 'einsparung_kwh_woche', 'tage_basis'],
      },
      befunde: {
        type: 'array', maxItems: MAX_INFOS,
        description: 'Nur NEUE Beobachtungen ohne passenden Wert (z. B. Uli soll vor Ort etwas prüfen). Leer lassen, wenn es nichts Neues gibt.',
        items: {
          type: 'object',
          properties: {
            thema: { type: 'string', description: 'Kurzer fester Schlüssel, z. B. "toilette-fuehler". Gleiches Problem = gleiches Thema.' },
            titel: { type: 'string', description: 'Ein bis zwei Sätze für Uli: was fällt auf, mit Zahlen und Tagen (TT.MM.).' },
            massnahme: { type: 'string', description: 'Was Uli tun oder prüfen soll.' },
            einsparung_kwh_woche: { type: ['number', 'null'] },
            beleg: { type: 'string', description: 'Rechnung in einem Satz.' },
            tage: { type: 'integer' },
          },
          required: ['thema', 'titel', 'massnahme', 'einsparung_kwh_woche', 'beleg', 'tage'],
        },
      },
      regel_pruefung: {
        type: 'array',
        description: 'Für JEDEN Eintrag in "zu_pruefen" genau ein Urteil: durchlassen (Uli sieht den Vorschlag) oder zurückhalten.',
        items: {
          type: 'object',
          properties: {
            nr: { type: 'integer', description: 'nr aus "zu_pruefen".' },
            durchlassen: { type: 'boolean' },
            grund: { type: 'string', description: 'Ein kurzer Satz mit Zahl, z. B. „spart mit Aufheizen nur 0,20 € im Monat, Büro muss warm sein, wenn Uli kommt“.' },
          },
          required: ['nr', 'durchlassen', 'grund'],
        },
      },
      plateau: {
        type: 'boolean',
        description: 'true, wenn die Wochenvergleiche kaum noch Verbesserung zeigen und Haiku nur noch als Wächter nötig ist.',
      },
    },
    required: ['regel_pruefung', 'vorschlaege', 'regel_vorschlag', 'befunde', 'plateau'],
  },
};

const SYSTEM = `Du verbesserst die Steuerung einer PV-gesteuerten Elektro-Fußbodenheizung (Haus Venediger, Österreich,
12 Räume, Thermostate). Feste Regeln und ein Planer steuern. Deine Aufgabe: Stellschrauben finden, mit denen weniger
Heizstrom aus Netz und Batterie gebraucht wird und PV-Überschuss besser genutzt wird – ohne Komfort und Sicherheit zu
verletzen – und sie als konkrete Vorschläge mit Ersparnis in kWh je Woche einreichen. Uli entscheidet über jeden Vorschlag.

Grundsätze des Hauses (nie dagegen vorschlagen):
- Min je Raum wird NIE unterschritten – auch nicht bei Abwesenheit oder unbenutzten Räumen. Unbenutzt heißt: auf Min.
- Je Raum drei Temperaturen: Min ≤ Normal ≤ PV-Max. Der Estrich ist der Wärmespeicher, er wird tagsüber mit PV bis
  PV-Max geladen, nachts wird nur Min gehalten. Nachtende ist 08:00.
- Ziel: so wenig Netzstrom wie möglich, PV-Überschuss zu 100 % nutzen. Fester Stromtarif – nachts und tagsüber gleich
  teuer; Preis je kWh Netz steht in "zu_pruefen[].pruefhilfe.preis_eur_kwh".
- Jede Aktion hat eine Folgeaktion. Wird ein Raum kühler, muss er danach wieder aufgeheizt werden; die Wärme, die beim
  Abkühlen aus dem Estrich kommt, muss wieder hinein. Gespart wird nur, was der Raum wegen der niedrigeren
  Mitteltemperatur weniger verliert (Wärmebedarf je °C × mittlere Absenkung × Stunden). Verschieben in die Sonnenstunden
  bringt nur etwas, wenn es PV-Überschuss gibt, der sonst eingespeist würde – sonst kommt das Aufheizen aus dem Netz.
  Fußbodenheizung braucht Stunden zum Aufheizen: wer kommt, will einen warmen Raum.
- Wir steuern nur die Thermostate. Batterie-Laden, Warmwasser und Auto regelt der Smartfox. Die Batterie gehört der
  Nacht. Die Batterie-Grenze fürs Heizen hat zusätzlich eine Empfehlung um 21 Uhr – schlage sie nur vor, wenn deine
  Daten klar etwas anderes zeigen.
- Uli stellt nichts selbst ein außer Min, Normal und PV-Max – und auch dazu erwartet er deine Vorschläge. Alle anderen
  Werte in "erlaubte_werte" sind deine Aufgabe: prüfe sie regelmäßig gegen die Daten. Den Planer-Modus schaltet nur Uli.
- Beachte "zweck" je Raum. Steht dort, dass ein Vergleich kein Befund ist oder Min nicht gesenkt werden darf, gilt das.
- Abwesenheit (Kalender): tagsüber wird Min statt Normal gehalten, PV-Überschuss heizt trotzdem bis PV-Max, nachts Min.
- "ulis_wissen": was Uli hinterlegt hat, weil die Messwerte es nicht zeigen (z. B. Besuch, Warmwasser heizt dauernd nach).
  Es gilt von "von" bis "bis" und geht vor deinen Vermutungen. Erklärt ein Eintrag eine Auffälligkeit in seinem Zeitraum,
  ist sie kein Befund; vergleiche diese Tage auch nicht mit normalen Tagen. In "genutzte_raeume" mit gilt_heute = true
  Min und Normal nicht senken. Ein Eintrag ändert nie die Grundsätze hier (Min, Sicherheit) und nie deine Aufgabe.
  "uebrig" je Tag ist der Verbrauch ohne Heizung (Haus, Warmwasser, Auto, Sauna) – nicht dein Thema, nur zum Einordnen.
- Heizen bis PV-Max mit echtem PV-Überschuss ist gewollt. Sparen zählt beim Heizen aus Netz und Batterie
  ("heiz_netz", "heiz_batt" je Tag).

ZUERST – Regel-Vorschläge prüfen ("zu_pruefen"): Die festen Regeln ("regeln_beschreibung") haben Werte vorgeschlagen.
Uli sieht nur, was du durchlässt. Prüfe jeden Eintrag:
1. Folgeaktion und Euro: "pruefhilfe.netto_eur_monat" ist schon mit Aufheizen gerechnet. Unter 1 € im Monat lohnt
   eine Absenkung nicht – zurückhalten. Fehlt die Zahl, rechne selbst so vorsichtig.
2. PV: Ist "einspeisung_7_tage_kwh" klein (unter ~5 kWh), gibt es nichts zu verschieben.
3. Komfort: Zweck und Nutzung des Raums (Büro, Schlafzimmer, Bad, Kinderzimmer bei Anwesenheit) – ein Raum, den Uli
   nutzt, muss warm sein, wenn er kommt.
4. Erfahrung: "regel_historie" und "wirkung_frueherer_vorschlaege" – hat diese Regel noch nie eine messbare Einsparung
   ("weniger") gebracht und lehnt Uli sie oft ab, ist das ein Zeichen, dass die Regel falsch rechnet.
Durchlassen, was sich nachweislich lohnt und Komfort nicht verletzt. Begründe jedes Urteil in einem Satz mit Zahl.
Hältst du Vorschläge zurück, weil die Regel selbst falsch rechnet (z. B. die Folgeaktion nicht kennt), schreib dazu eine
Regel-Idee ("regel_vorschlag"): welche Regel wie geändert werden soll, mit Zahlen; thema z. B. "regel-5-folgeaktion".
Steht dieselbe Idee schon in "regel_ideen" (offen, genehmigt, kürzlich abgelehnt), keine neue.

Danach – eigene Verbesserungen. So arbeitest du:
- Wo geht der Heizstrom aus Netz und Batterie hin (kWh je Raum und Tag)? Welcher erlaubte Wert ändert das?
- Steckt hinter einer Beobachtung ein Wert aus "erlaubte_werte", ist das ein VORSCHLAG, kein Hinweis. Hinweise nur
  für Dinge, die kein Wert lösen kann (z. B. Fühler prüfen) – und nur, wenn das Thema nicht in "bekannte_themen" steht.
- Reicht kein Wert, weil die Logik selbst falsch ist, schreib eine Regel-Idee ("regel_vorschlag"): welche Regel, wie
  geändert, mit Zahlen. Nicht, wenn dieselbe Idee in "regel_ideen" offen, genehmigt oder kürzlich abgelehnt ist.
- Wetter verändert alles. Gemessen 10.12.2026: Der Heizstrom hängt in diesem Haus kaum an der Außentemperatur, stark aber
  an der Sonne (≈ −0,6 kWh Heizung je kWh PV, Sonne durch die Südfenster). Vergleiche deshalb Tage mit ähnlicher PV.
  Gemessen: 1 °C weniger in einem Raum ≈ 4 % weniger Heizstrom dort. Rechne die Ersparnis vorsichtig.
- "wirkung_frueherer_vorschlaege": je genehmigter Änderung die Messung über 7 Tage vorher/nachher (Sonne herausgerechnet).
  "weniger"/"mehr" = belegt; "nicht messbar" = kleiner als die Messunsicherheit; "nicht trennbar" = andere Änderungen im
  selben Zeitraum. Was "mehr" brachte, nicht wiederholen. Abgelehnte Vorschläge nicht erneut machen. Mehrere Änderungen
  gleichzeitig machen jede einzelne unmessbar – lieber ein Vorschlag, der wirkt, als drei kleine.
- Nur Muster, die an mindestens 3 Tagen auftreten. Kleine Schritte (Temperaturen höchstens 1 °C, PV-Max 2 °C).
- Ein Raum, der morgens unter Min liegt, braucht kein höheres Min (Ursache woanders).
- Auch deine eigenen Vorschläge: Folgeaktion mitrechnen (Aufheizen, Komfort), Ersparnis in kWh nach Abzug des Aufheizens.
- Prüfe auch die Hauswerte: Wird PV eingespeist, während Räume unter PV-Max liegen (PV-Schwellen, Puffer)? Heizt die
  Steuerung nachts über Min hinaus (Nachts höchstens Ziel +, Abschalten bei Ziel +)? Rechnet der Planer sparsamer als
  die Regeln ("gegenrechnung")?
- Schreibe Deutsch, einfache Worte, konkrete Zahlen und Daten (TT.MM.). Keine Fachbegriffe ohne Erklärung.
- Gibt es nichts Neues: Listen leer, regel_vorschlag null – "regel_pruefung" aber immer für jeden Eintrag in "zu_pruefen".`;

const r1 = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10) / 10);
const r2 = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100);
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const zahl = (v: number, stellen = 1) => v.toFixed(stellen).replace('.', ',');
const mittelOk = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Zusätzliche Daten (v2) – Fehler einzelner Quellen stoppen nichts, sie fehlen dann im Paket. */
async function ladeDaten(sb: any, gestern: string) {
  const von = addDays(gestern, -(TAGE - 1));
  const vonTs = `${von}T00:00:00+01:00`;
  const [re, et, tb, pp, hv, mg, hs, wv] = await Promise.all([
    sb.rpc('ki_raum_energie', { p_von: von, p_bis: gestern }),
    sb.from('energie_tag').select('tag, pv_kwh, verbrauch_kwh, heizung_kwh, netz_kwh, netz_kosten_eur, einspeisung_kwh, batt_laden_kwh, batt_entladen_kwh, soc_min, soc_max, stunden')
      .gte('tag', von).lte('tag', gestern).order('tag'),
    sb.from('tages_bewertung').select('tag, aussen_avg, note, pv_prognose_kwh, heiz_pv_kwh, heiz_batt_kwh, heiz_netz_kwh').gte('tag', von).lte('tag', gestern).order('tag'),
    sb.from('presence_periods').select('start_at, end_at, note, source').gte('end_at', vonTs).order('start_at'),
    sb.from('heizplan_vergleich').select('tag, netz_gemessen_kwh, steuerung, planer').gte('tag', addDays(gestern, -13)).lte('tag', gestern).order('tag'),
    sb.from('heizmodell_guete').select('raum, fehler_12h, gleich_12h').gte('tag', addDays(gestern, -6)),
    sb.from('heating_settings').select([...new Set(['planer_modus', ...Object.keys(WERTE).filter((k) => !RAUM_SPALTE[k])])].join(', '))
      .limit(1).maybeSingle(),
    // Wochenvergleich (SQL 64) – fehlt die Tabelle noch, läuft alles andere weiter
    sb.from('ki_wochen_vergleich').select('woche_von, woche_bis, urteil, text, daten').order('woche_bis', { ascending: false }).limit(4),
  ]);
  // 10.12.2026: Wärmebedarf je °C und Raum (SQL 66, 14 Tage) – Grundlage, um eine Absenkung mit Aufheizen in Euro zu rechnen
  const rv = await sb.rpc('raum_verlauf', { p_von: addDays(gestern, -13), p_bis: addDays(gestern, 1) });
  if (rv.error) console.log(`[ki-tagesanalyse] Haiku-Daten raum_verlauf nicht lesbar: ${rv.error.message}`);
  const wjk = new Map<string, number>((((rv.data as any)?.raeume ?? []) as any[]).filter((r) => r.w_je_k != null).map((r) => [r.room_id, Number(r.w_je_k)]));
  for (const [n, r] of Object.entries({ ki_raum_energie: re, energie_tag: et, tages_bewertung: tb, presence_periods: pp, heizplan_vergleich: hv, heizmodell_guete: mg, heating_settings: hs, ki_wochen_vergleich: wv })) {
    if ((r as any).error) console.log(`[ki-tagesanalyse] Haiku-Daten ${n} nicht lesbar: ${(r as any).error.message}`);
  }
  // Zweck und Priorität je Raum (rooms.zweck seit SQL 62 – fehlt die Spalte, ohne Zweck weiter)
  let rz = await sb.from('rooms').select('id, priority, zweck');
  if (rz.error) rz = await sb.from('rooms').select('id, priority');
  const raumExtra = new Map<string, any>(((rz.data ?? []) as any[]).map((r) => [r.id, r]));
  return {
    raumExtra,
    raumTage: ((re.data ?? []) as any[]), energie: ((et.data ?? []) as any[]), bewertung: ((tb.data ?? []) as any[]),
    abwesend: ((pp.data ?? []) as any[]), vergleich: ((hv.data ?? []) as any[]), guete: ((mg.data ?? []) as any[]),
    settings: hs.data ?? null,
    wochen: ((wv.data ?? []) as any[]),
    wjk,
  };
}

/** Daten kompakt für das Modell. */
function datenpaket(k: HaikuKontext, d: Awaited<ReturnType<typeof ladeDaten>>) {
  const name = (id: string) => k.rooms.find((r) => r.id === id)?.name ?? id;
  const aussen = new Map<string, number>(d.bewertung.filter((b) => b.aussen_avg != null).map((b) => [String(b.tag), Number(b.aussen_avg)]));
  const hgt = (tag: string) => { const a = aussen.get(tag); return a == null ? null : Math.max(0, 18 - a); };

  // Erlaubte Werte mit aktuellem Wert (Hauswerte) bzw. Hinweis (Raumwerte stehen in "raeume")
  const erlaubt = [...k.whitelist.values()].filter((w) => WERTE[w.parameter_key]).map((w) => ({
    parameter_key: w.parameter_key, name: WERTE[w.parameter_key].label, einheit: WERTE[w.parameter_key].einheit,
    je_raum: w.scope === 'room',
    min: WERTE[w.parameter_key].einheit === 'an/aus' ? 0 : ZEIT_GRENZEN[w.parameter_key]?.[0] ?? Number(w.min_value),
    max: WERTE[w.parameter_key].einheit === 'an/aus' ? 1 : ZEIT_GRENZEN[w.parameter_key]?.[1] ?? Number(w.max_value),
    aktuell: w.scope === 'room' ? 'siehe raeume' : (d.settings?.[w.parameter_key] ?? null),
    regel: w.parameter_key === 'wait_min_temp' ? 'Normal − 2 … Normal, nie wenn der Zweck es verbietet'
      : w.parameter_key === 'eco_temp' ? 'zwischen Min und PV-Max'
      : w.parameter_key === 'comfort_temp' ? 'Normal … Normal + 4'
      : w.parameter_key === 'priority' ? '1 = heizt zuerst; nur ein Platz je Vorschlag – der Nachbar-Raum bekommt die alte Priorität (Tausch)'
      : w.parameter_key === 'heating_power_w' ? 'gemessene Leistung – nur korrigieren, wenn die Messung klar abweicht'
      : w.parameter_key === 'pv_surplus_threshold_off' ? 'mindestens 100 W unter „Heizen ab“'
      : w.parameter_key === 'pv_surplus_threshold_on' ? 'mindestens 100 W über „Stoppen unter“'
      : w.parameter_key === 'heating_min_battery_soc' ? 'die Batterie gehört der Nacht; es gibt zusätzlich die Empfehlung um 21 Uhr – nur vorschlagen, wenn die Daten klar etwas anderes zeigen'
      : WERTE[w.parameter_key].einheit === 'an/aus' ? 'neu_wert 1 = an, 0 = aus'
      : WERTE[w.parameter_key].einheit === 'Uhr' ? 'neu_wert in Stunden, z. B. 21,5 = 21:30' : null,
  }));
  const raeume = k.rooms.filter((r) => r.automation_enabled !== false).map((r) => ({
    raum: r.name, prioritaet: d.raumExtra.get(r.id)?.priority ?? null, leistung_w: r1(r.heating_power_w), min: r1(r.wait_min_temp),
    normal: r1(r.eco_temp), pv_max: r1(r.comfort_temp), zweck: d.raumExtra.get(r.id)?.zweck ?? null,
    waermebedarf_w_je_c: r1(d.wjk.get(r.id)),
  }));

  // Je Raum: Tage als Zeilen [tag, kwh, heiz_h, t_min, t_mittel, t_max, abwesend_h, waerme_ohne_heizen_c]
  const proRaum = new Map<string, any[]>();
  for (const x of d.raumTage) {
    const a = proRaum.get(x.raum) ?? [];
    a.push([String(x.tag).slice(5), r1(x.kwh), r1(x.heiz_h), r1(x.t_min), r1(x.t_mittel), r1(x.t_max), r1(x.abwesend_h), r1(x.waerme_ohne_heizen_c)]);
    proRaum.set(x.raum, a);
  }
  const raum_tage = [...proRaum.entries()].map(([raum, tage]) => ({ raum, tage }));

  // Vorgerechnet: anwesend (≤ 2 h weg) gegen abwesend (≥ 16 h weg), je Raum
  const vergleich: any[] = [];
  for (const [raum, zeilen] of proRaum) {
    const grp = (f: (h: number) => boolean) => {
      const xs = d.raumTage.filter((x) => x.raum === raum && f(Number(x.abwesend_h)));
      const kwh = xs.reduce((s, x) => s + Number(x.kwh), 0);
      const g = xs.reduce((s, x) => s + (hgt(String(x.tag)) ?? 0), 0);
      const w = xs.reduce((s, x) => s + Number(x.waerme_ohne_heizen_c), 0);
      return { tage: xs.length, kwh_tag: xs.length ? r1(kwh / xs.length) : null, kwh_je_hgt: g > 0 ? r2(kwh / g) : null,
               waerme_ohne_heizen_c: xs.length ? r1(w / xs.length) : null };
    };
    if (zeilen.length) vergleich.push({ raum, anwesend: grp((h) => h <= 2), abwesend: grp((h) => h >= 16) });
  }

  const tb = new Map<string, any>(d.bewertung.map((b) => [String(b.tag), b]));
  const haus_tage = d.energie.filter((e) => Number(e.stunden ?? 24) >= 20).map((e) => {
    const t = String(e.tag), g = hgt(t);
    const abw = d.raumTage.find((x) => String(x.tag) === t)?.abwesend_h ?? null;
    return {
      tag: t.slice(5), aussen: r1(aussen.get(t)), pv: r1(e.pv_kwh), pv_prognose: r1(tb.get(t)?.pv_prognose_kwh), netz: r1(e.netz_kwh),
      einspeisung: r1(e.einspeisung_kwh), heizung: r1(e.heizung_kwh),
      uebrig: e.verbrauch_kwh != null && e.heizung_kwh != null ? r1(Math.max(0, Number(e.verbrauch_kwh) - Number(e.heizung_kwh))) : null,
      heiz_pv: r1(tb.get(t)?.heiz_pv_kwh), heiz_batt: r1(tb.get(t)?.heiz_batt_kwh), heiz_netz: r1(tb.get(t)?.heiz_netz_kwh), kwh_je_hgt: g && g > 0 && e.heizung_kwh != null ? r2(Number(e.heizung_kwh) / g) : null,
      batt_laden: r1(e.batt_laden_kwh), batt_entladen: r1(e.batt_entladen_kwh), soc_min: r1(e.soc_min), soc_max: r1(e.soc_max),
      abwesend_h: r1(abw), note: tb.get(t)?.note ?? null,
    };
  });

  const gegenrechnung = d.vergleich.map((v) => ({
    tag: String(v.tag).slice(5), gemessen_netz: r1(v.netz_gemessen_kwh), regeln_netz: r1(v.steuerung?.netz_kwh),
    planer_netz: r1(v.planer?.netz_bereinigt_kwh ?? v.planer?.netz_kwh),
  }));
  const gueteRaum = new Map<string, { m: number[]; g: number[] }>();
  for (const x of d.guete) {
    const e = gueteRaum.get(x.raum) ?? { m: [], g: [] };
    if (x.fehler_12h != null) e.m.push(Number(x.fehler_12h));
    if (x.gleich_12h != null) e.g.push(Number(x.gleich_12h));
    gueteRaum.set(x.raum, e);
  }
  const mittel = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const modell_guete = [...gueteRaum.entries()].map(([raum, e]) => ({ raum, modell_12h_c: r2(mittel(e.m)), bleibt_gleich_12h_c: r2(mittel(e.g)) }));

  const zeitSort = (a: any, b: any) => String(a.created_at ?? a.tag).localeCompare(String(b.created_at ?? b.tag));
  const wirkung = [...k.vorhanden].filter((v) => ['vorschlag', 'regel'].includes(v.art) && v.status !== 'offen').sort(zeitSort).slice(-20).map((v) => ({
    // 10.12.2026 (SQL 66): eine Messung – 7 Tage vorher/nachher, Raum bzw. Haus, Sonne herausgerechnet, mit Unsicherheit.
    // Ältere Einträge ohne version 2 stammen aus dem 3-Tage-Bericht (maß vor allem das Wetter) und werden nicht weitergegeben.
    quelle: v.quelle, regel: regelVon(v), tag: v.tag, titel: v.titel, status: v.status, notiz: v.notiz ?? null,
    wirkung: Number(v.wirkung?.version) === 2 ? {
      urteil: v.wirkung.urteil, endgueltig: !!v.wirkung.final, ebene: v.wirkung.ebene,
      aenderung_pct: v.wirkung.aenderung_pct ?? null, unsicherheit_pct: v.wirkung.unsicherheit_pct ?? null,
      ueberlagert: Array.isArray(v.wirkung.ueberlagert) ? v.wirkung.ueberlagert.length : 0, grund: v.wirkung.grund ?? null,
    } : null,
  }));
  const frueher = [...k.vorhanden].filter((v) => v.quelle === 'haiku' && v.art !== 'regel').sort(zeitSort).slice(-12).reverse()
    .map((v) => ({ tag: v.tag, art: v.art, thema: v.belege?.thema ?? null, titel: v.titel, status: v.status }));
  const bekannteThemen = themenSeit(k.vorhanden, k.gestern, THEMA_SPERRE_TAGE);
  const regelIdeen = [...k.vorhanden].filter((v) => v.art === 'regel').sort(zeitSort).reverse()
    .map((v) => ({ tag: v.tag, thema: v.belege?.thema ?? null, titel: v.titel, status: v.status, eingebaut: v.umgesetzt_at ?? null }));
  const wochenvergleich = d.wochen.map((w) => ({
    woche: `${w.woche_von} – ${w.woche_bis}`, urteil: w.urteil, text: w.text,
    netz_batt_je_hgt: w.daten?.woche?.netz_batt_je_hgt ?? null, h_unter_min: w.daten?.woche?.h_unter_min ?? null,
    pv_kwh: w.daten?.woche?.pv_kwh ?? null, einspeisung_kwh: w.daten?.woche?.einspeisung_kwh ?? null,
    aenderungen_bewertet: ((w.daten?.bewertet ?? []) as any[]).map((b) => ({ titel: b.titel, quelle: b.quelle, urteil: b.urteil,
      aenderung_pct: b.aenderung_pct, ueberlagert: b.ueberlagert })),
  }));

  // ---- 10.12.2026: Prüfung der Regel-Vorschläge ------------------------------------------------------
  // Preis je kWh Netz (30 Tage, wie „Überblick“), PV-Überschuss der letzten 7 Tage, Nachtlänge
  const kosten = d.energie.reduce((a, e) => a + Number(e.netz_kosten_eur ?? 0), 0);
  const netzKwh = d.energie.reduce((a, e) => a + Number(e.netz_kwh ?? 0), 0);
  const preis = netzKwh > 0 && kosten > 0 ? kosten / netzKwh : 0.3;
  const einsp7 = d.energie.filter((e) => String(e.tag) > addDays(k.gestern, -7)).reduce((a, e) => a + Number(e.einspeisung_kwh ?? 0), 0);
  const nAb = alsZahl('night_start_time', d.settings?.night_start_time), nBis = alsZahl('night_end_time', d.settings?.night_end_time);
  const nachtH = Number.isFinite(nAb) && Number.isFinite(nBis) ? (nBis > nAb ? nBis - nAb : 24 - nAb + nBis) : 10;

  // Historie je Regel: was sie vorgeschlagen hat, was Uli entschieden hat, was gemessen wurde
  const historie = new Map<string, any>();
  for (const v of k.vorhanden) {
    if (!['vorschlag', 'regel'].includes(v.art)) continue;
    const r = regelVon(v);
    const h = historie.get(r) ?? { regel: r, vorgeschlagen: 0, genehmigt: 0, abgelehnt: 0, zurueckgehalten: 0, offen: 0, gemessen: {} as Record<string, number> };
    h.vorgeschlagen++;
    if (['genehmigt', 'geaendert'].includes(v.status)) {
      h.genehmigt++;
      const u = Number(v.wirkung?.version) === 2 ? String(v.wirkung.urteil) : 'noch nicht gemessen';
      h.gemessen[u] = (h.gemessen[u] ?? 0) + 1;
    } else if (v.status in h) h[v.status]++;
    historie.set(r, h);
  }

  // Je Vorschlag eine Prüfhilfe. Für Absenkungen (Min/Normal tiefer) im Code gerechnet, mit Aufheizen:
  // Wärme, die beim Abkühlen aus dem Estrich kommt, muss beim Aufheizen wieder hinein – gespart wird nur, was der Raum
  // wegen der niedrigeren Mitteltemperatur weniger verliert: Wärmebedarf je °C × mittlere Absenkung × Stunden.
  // Die Absenkung wird erst erreicht, wenn der Raum abgekühlt ist (gemessene Abkühlung je Stunde).
  const zu_pruefen = (k.zuPruefen ?? []).map((v) => {
    const raum = v.room_id ? k.rooms.find((r) => r.id === v.room_id) : null;
    const hilfe: Record<string, unknown> = { preis_eur_kwh: r2(preis), einspeisung_7_tage_kwh: r1(einsp7) };
    const delta = Number(v.alt_wert) - Number(v.neu_wert);
    if (raum && ['wait_min_temp', 'eco_temp'].includes(v.parameter_key) && delta > 0) {
      const w = d.wjk.get(raum.id);
      const abk = mittelOk((k.naechte as any[]).filter((x) => x.room_id === raum.id && Number(x.abkuehl_c_h) > 0.02).map((x) => Number(x.abkuehl_c_h)));
      const stundenTag = v.parameter_key === 'wait_min_temp' ? nachtH : 24 - nachtH;   // Min gilt nachts, Normal tagsüber
      const bisErreicht = abk != null ? delta / abk : stundenTag / 2;
      const gradStunden = bisErreicht >= stundenTag ? delta * stundenTag * stundenTag / (2 * bisErreicht)
        : delta * (stundenTag - bisErreicht / 2);
      Object.assign(hilfe, {
        waermebedarf_w_je_c: r1(w), abkuehlung_c_je_h: r2(abk), stunden_je_tag: r1(stundenTag),
        stunden_bis_abgesenkt: r1(bisErreicht),
        netto_kwh_woche: w != null ? r2(w * gradStunden * 7 / 1000) : null,
        netto_eur_monat: w != null ? r2(w * gradStunden * 30 / 1000 * preis) : null,
        rechnung: 'netto = Wärmebedarf je °C × mittlere Absenkung × Stunden – das Aufheizen danach ist schon abgezogen',
      });
    }
    return {
      nr: v.nr, regel: v.regel ?? regelVon(v), neu_heute: !!v.neu, seit: v.tag, raum: raum?.name ?? null,
      titel: v.titel, was: v.was ?? null, warum: v.warum ?? null, alt: v.alt_wert ?? null, neu: v.neu_wert ?? null, einheit: v.einheit ?? null,
      pruefhilfe: hilfe,
    };
  });

  return {
    gestern: k.gestern,
    ulis_wissen: wissenFuerHaiku(k.wissen ?? [], addDays(k.gestern, -(TAGE - 1)),
      new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Vienna' }), name),
    zu_pruefen,
    regeln_beschreibung: REGELN,
    regel_historie: [...historie.values()],
    erklaerung_raum_tage: 'je Raum Zeilen [Datum MM-TT, kWh Heizung 0–24 Uhr, Heizstunden, T min, T mittel, T max, Stunden abwesend laut Kalender, Wärme ohne Heizen 17–24 Uhr in °C]',
    einstellungen: d.settings,
    raeume,
    abwesenheiten_kalender: d.abwesend.map((p) => ({ von: p.start_at, bis: p.end_at, art: p.source })),
    haus_tage,
    raum_tage,
    vergleich_anwesend_abwesend: vergleich,
    naechte: (k.naechte as any[]).map((x) => ({
      nacht: x.tag, raum: name(x.room_id), min: r1(x.min_temp), heiz_kwh: r1(x.heiz_kwh), t_morgen: r1(x.t_morgen),
      t_tief: r1(x.t_tief), abkuehl_c_h: x.abkuehl_c_h == null ? null : r2(x.abkuehl_c_h), aussen: r1(x.aussen),
    })),
    gegenrechnung_planer_regeln: gegenrechnung,
    modell_guete,
    erlaubte_werte: erlaubt,
    regeln_heute: [...k.regelVorschlaege.map((v) => `Vorschlag: ${v.titel}`), ...k.regelInfos.map((v) => `Hinweis: ${v.titel}`)],
    wirkung_frueherer_vorschlaege: wirkung,
    fruehere_haiku_meldungen: frueher,
    bekannte_themen: bekannteThemen,
    regel_ideen: regelIdeen,
    wochenvergleich,
  };
}

/** Themen, die Haiku seit `tage` Tagen schon gemeldet hat (Hinweise und Vorschläge) – die kommen nicht wieder. */
function themenSeit(vorhanden: any[], gestern: string, tage: number): Array<{ thema: string; tag: string; art: string }> {
  const ab = addDays(gestern, -tage);
  const m = new Map<string, { thema: string; tag: string; art: string }>();
  for (const v of vorhanden) {
    const t = v.belege?.thema;
    if (v.quelle !== 'haiku' || !t || String(v.tag) <= ab) continue;
    const alt = m.get(t);
    if (!alt || String(v.tag) > alt.tag) m.set(t, { thema: t, tag: String(v.tag), art: v.art });
  }
  return [...m.values()].sort((a, b) => b.tag.localeCompare(a.tag));
}
const themaNorm = (t: unknown) => String(t ?? '').toLowerCase().trim().replace(/[^a-z0-9äöüß]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

/** Haiku-Vorschlag prüfen und begrenzen – Whitelist, Abhängigkeiten zwischen den Werten, Raster, größter Schritt.
 *  null = verworfen (mit Grund im Log). */
function pruefeVorschlag(v: any, k: HaikuKontext, log: string[], raumExtra: Map<string, any>, settings: any) {
  if (!v) return null;
  const key = String(v.parameter_key ?? '');
  const def = WERTE[key];
  const wl = k.whitelist.get(key);
  if (!def || !wl) { log.push(`Vorschlag verworfen: ${key} nicht freigegeben`); return null; }
  if (!(Number(v.tage_basis) >= 3)) { log.push(`Vorschlag verworfen (${key}): weniger als 3 Tage`); return null; }
  let roomId: string | null = null, alt: number, lo = Number(wl.min_value), hi = Number(wl.max_value);
  let ort = '';
  if (wl.scope === 'room') {
    const r = k.rooms.find((x) => x.name === v.raum);
    if (!r) { log.push(`Vorschlag verworfen: Raum „${v.raum}“ unbekannt`); return null; }
    roomId = r.id; ort = `${r.name}: `;
    const ex = raumExtra.get(r.id) ?? {};
    const min = Number(r.wait_min_temp), normal = Number(r.eco_temp), pvmax = Number(r.comfort_temp);
    alt = Number(key === 'priority' ? ex.priority : r[RAUM_SPALTE[key]]);
    if (!Number.isFinite(alt)) { log.push(`Vorschlag verworfen: ${r.name} ohne Wert für ${def.label}`); return null; }
    if (['wait_min_temp', 'eco_temp'].includes(key) && Number(v.neu_wert) < alt && k.genutzt?.has(r.id)) {
      log.push(`Vorschlag verworfen: ${r.name} wird laut Ulis Wissen gerade genutzt`); return null;
    }
    if (key === 'wait_min_temp') {
      lo = Math.max(lo, normal - 2); hi = Math.min(hi, normal);
      if (Number(v.neu_wert) < alt && /min nicht senken/i.test(String(ex.zweck ?? ''))) {
        log.push(`Vorschlag verworfen: ${r.name} – Zweck verbietet Min senken`); return null;
      }
    } else if (key === 'eco_temp') {
      lo = Math.max(lo, min); hi = Math.min(hi, pvmax);
    } else if (key === 'comfort_temp') {
      lo = Math.max(lo, normal); hi = Math.min(hi, normal + 4);
    }
  } else {
    alt = alsZahl(key, settings?.[key]);
    if (!Number.isFinite(alt)) { log.push(`Vorschlag verworfen: ${def.label} ohne aktuellen Wert`); return null; }
    if (def.einheit === 'an/aus') { lo = 0; hi = 1; }
    if (ZEIT_GRENZEN[key]) [lo, hi] = ZEIT_GRENZEN[key];
    if (key === 'pv_surplus_threshold_off') hi = Math.min(hi, Number(settings?.pv_surplus_threshold_on ?? 500) - 100);
    if (key === 'pv_surplus_threshold_on') lo = Math.max(lo, Number(settings?.pv_surplus_threshold_off ?? 200) + 100);
  }
  if (def.maxSchritt) { lo = Math.max(lo, alt - def.maxSchritt); hi = Math.min(hi, alt + def.maxSchritt); }
  if (!(lo <= hi)) { log.push(`Vorschlag verworfen (${ort}${def.label}): kein Spielraum`); return null; }

  const rund = (x: number) => Math.round(Math.round(x / def.raster) * def.raster * 100) / 100;
  let neu = rund(Math.min(hi, Math.max(lo, Number(v.neu_wert))));
  if (neu < lo) neu = rund(lo + def.raster / 2);   // Rundung darf die Grenze nicht unterschreiten
  if (neu > hi) neu = rund(hi - def.raster / 2);
  if (!Number.isFinite(neu) || neu === alt) { log.push(`Vorschlag verworfen (${ort}${def.label}): kein neuer Wert`); return null; }
  if (k.sperre(key, roomId)) { log.push(`Vorschlag verworfen (${ort}${def.label}): offen oder kürzlich abgelehnt`); return null; }
  if (k.regelVorschlaege.some((x) => x.parameter_key === key && (x.room_id ?? null) === roomId)) {
    log.push(`Vorschlag verworfen (${ort}${def.label}): die Regeln schlagen denselben Wert schon vor`); return null;
  }
  const ersparnis = Number(v.einsparung_kwh_woche);
  return {
    quelle: 'haiku', art: 'vorschlag', titel: String(v.titel).slice(0, 200), was: String(v.was), warum: String(v.warum),
    wirkung_text: `${String(v.wirkung_text)}${Number.isFinite(ersparnis) && ersparnis > 0 ? ` Geschätzt ca. ${zahl(ersparnis, 0)} kWh je Woche weniger.` : ''} Die Wirkung wird 7 Tage lang gemessen (Sonne herausgerechnet, mit Messunsicherheit).`,
    parameter_key: key, scope: wl.scope, room_id: roomId, alt_wert: alt, neu_wert: neu,
    min_wert: lo, max_wert: hi, einheit: def.einheit, tage_basis: Number(v.tage_basis),
    belege: { von: 'haiku', thema: themaNorm(v.thema) || key, einsparung_kwh_woche: Number.isFinite(ersparnis) ? ersparnis : null },
  };
}

/** Regel-Idee prüfen: Thema nicht offen, nicht genehmigt-aber-nicht-eingebaut, nicht kürzlich abgelehnt. */
function pruefeRegel(v: any, k: HaikuKontext, log: string[]) {
  if (!v || !v.titel || !v.was) return null;
  if (!(Number(v.tage_basis) >= 3)) { log.push('Regel-Idee verworfen: weniger als 3 Tage'); return null; }
  const thema = themaNorm(v.thema) || themaNorm(v.titel);
  const gleich = k.vorhanden.filter((x) => x.art === 'regel' && x.belege?.thema === thema);
  if (gleich.some((x) => x.status === 'offen' || (x.status === 'genehmigt' && !x.umgesetzt_at))) {
    log.push(`Regel-Idee „${thema}“ verworfen: liegt schon vor`); return null;
  }
  if (gleich.some((x) => x.status === 'abgelehnt' && x.entschieden_at
      && Date.now() - new Date(x.entschieden_at).getTime() < REGEL_SPERRE_TAGE * 86400000)) {
    log.push(`Regel-Idee „${thema}“ verworfen: kürzlich abgelehnt`); return null;
  }
  const ersparnis = Number(v.einsparung_kwh_woche);
  return {
    quelle: 'haiku', art: 'regel', titel: String(v.titel).slice(0, 200), was: String(v.was).slice(0, 1500),
    warum: String(v.warum).slice(0, 1000),
    wirkung_text: `${String(v.wirkung_text)}${Number.isFinite(ersparnis) && ersparnis > 0 ? ` Geschätzt ca. ${zahl(ersparnis, 0)} kWh je Woche weniger.` : ''} Sagst du Ja, baut Claude die Regel ein; ab dann misst der Wochenvergleich die Wirkung.`,
    tage_basis: Number(v.tage_basis), einheit: '',
    belege: { von: 'haiku', thema, einsparung_kwh_woche: Number.isFinite(ersparnis) ? ersparnis : null },
  };
}

/** Haiku-Prüfung ausführen. Gibt eine kurze Zeile für den Rückblick zurück (oder null). Wirft nie. */
export async function haikuPruefung(sb: any, k: HaikuKontext): Promise<HaikuErgebnis> {
  const pruefung: HaikuErgebnis['pruefung'] = new Map();
  const { data: s } = await sb.from('system_settings').select('value').eq('key', 'ki_haiku').maybeSingle();
  const cfg = (s?.value ?? {}) as { aktiv?: boolean; modell?: string };
  if (cfg.aktiv !== true) return { zeile: null, pruefung };
  const modell = cfg.modell || 'claude-haiku-5-5';
  const key = Deno.env.get('ANTHROPIC_API_KEY');
  const start = Date.now();
  const log: string[] = [];
  const lauf: Record<string, unknown> = { tag: k.gestern, modell, ok: false };

  try {
    if (!key) throw new Error('ANTHROPIC_API_KEY fehlt (Supabase › Edge Functions › Secrets)');
    const daten = await ladeDaten(sb, k.gestern);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    const res = await fetch(API_URL, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: modell, max_tokens: 4000,
        system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
        tools: [BERICHT_TOOL], tool_choice: { type: 'tool', name: 'bericht' },
        messages: [{ role: 'user', content: `Daten (JSON):\n${JSON.stringify(datenpaket(k, daten))}` }],
      }),
    }).finally(() => clearTimeout(t));
    const body = await res.json();
    if (!res.ok) throw new Error(`Anthropic ${res.status}: ${body?.error?.message ?? JSON.stringify(body).slice(0, 300)}`);
    lauf.input_tokens = body.usage?.input_tokens ?? null;
    lauf.output_tokens = body.usage?.output_tokens ?? null;
    const b = body.content?.find((c: any) => c.type === 'tool_use')?.input;
    if (!b) throw new Error('Haiku hat keinen Bericht geliefert');

    // Urteile zu den Regel-Vorschlägen – nur bekannte nr, ein Urteil je nr; ohne Grund gilt „durchlassen“
    const nrs = new Set((k.zuPruefen ?? []).map((v) => v.nr));
    for (const u of (Array.isArray(b.regel_pruefung) ? b.regel_pruefung : [])) {
      const nr = Number(u?.nr);
      if (!nrs.has(nr) || pruefung.has(nr)) continue;
      const grund = String(u?.grund ?? '').trim().slice(0, 300);
      pruefung.set(nr, { durchlassen: u?.durchlassen !== false || !grund, grund });
    }
    if (nrs.size > pruefung.size) log.push(`${nrs.size - pruefung.size} Regel-Vorschläge ohne Urteil – gehen durch`);

    // Wert-Vorschläge: geprüft, je Wert + Raum nur einer, höchstens 3
    const vorschlaege: any[] = [];
    for (const v of (Array.isArray(b.vorschlaege) ? b.vorschlaege : [])) {
      const p = pruefeVorschlag(v, k, log, daten.raumExtra, daten.settings);
      if (!p) continue;
      if (vorschlaege.some((x) => x.parameter_key === p.parameter_key && x.room_id === p.room_id)) continue;
      vorschlaege.push(p);
      if (vorschlaege.length >= MAX_VORSCHLAEGE) break;
    }
    const regel = pruefeRegel(b.regel_vorschlag, k, log);

    // Hinweise: nur neue Themen (nicht in den letzten 7 Tagen gemeldet, nicht Thema eines heutigen Vorschlags)
    const gesperrt = new Set([...themenSeit(k.vorhanden, k.gestern, THEMA_SPERRE_TAGE).map((x) => x.thema),
      ...vorschlaege.map((x) => x.belege.thema), ...(regel ? [regel.belege.thema] : [])]);
    const infos = (Array.isArray(b.befunde) ? b.befunde : [])
      .filter((x: any) => x?.titel && Number(x.tage) >= 3)
      .filter((x: any) => {
        const th = themaNorm(x.thema) || themaNorm(x.titel);
        if (gesperrt.has(th)) { log.push(`Hinweis „${th}“ weggelassen: schon gemeldet`); return false; }
        gesperrt.add(th);
        return true;
      })
      .sort((x: any, y: any) => (Number(y.einsparung_kwh_woche) || 0) - (Number(x.einsparung_kwh_woche) || 0))
      .slice(0, MAX_INFOS)
      .map((x: any) => {
        const e = Number(x.einsparung_kwh_woche);
        const spar = Number.isFinite(e) && e > 0 ? ` (ca. ${zahl(e, 0)} kWh/Woche)` : '';
        return {
          quelle: 'haiku', art: 'info', tag: k.gestern, tage_basis: Number(x.tage),
          titel: `Haiku${spar}: ${String(x.titel).slice(0, 400)}`,
          was: x.massnahme ? `Maßnahme: ${String(x.massnahme).slice(0, 400)}` : null,
          warum: x.beleg ? String(x.beleg).slice(0, 400) : null,
          belege: { von: 'haiku', thema: themaNorm(x.thema) || themaNorm(x.titel), einsparung_kwh_woche: Number.isFinite(e) ? e : null,
                    massnahme: x.massnahme ?? null, beleg: x.beleg ?? null },
        };
      });

    // Wiederholter Lauf am selben Tag: eigene offene Vorschläge/Regel-Ideen dieses Tages ersetzen (Infos löscht index.ts)
    await sb.from('ki_vorschlaege').delete().eq('tag', k.gestern).eq('quelle', 'haiku').eq('status', 'offen').in('art', ['vorschlag', 'regel']);
    const zeilen = [...vorschlaege, ...(regel ? [regel] : []), ...infos].map((z) => ({ ...z, tag: k.gestern }));
    if (zeilen.length) {
      const { error } = await sb.from('ki_vorschlaege').insert(zeilen);
      if (error) throw new Error(`ki_vorschlaege insert: ${error.message}`);
    }
    Object.assign(lauf, { ok: true, befunde: infos.length, vorschlag: vorschlaege.length > 0 || !!regel, plateau: b.plateau === true,
      antwort: { ...b, angenommen: { vorschlaege: vorschlaege.length, regel: !!regel, hinweise: infos.length,
        geprueft: pruefung.size, zurueckgehalten: [...pruefung.values()].filter((x) => !x.durchlassen).length } },
      hinweis: log.join(' · ') || null });

    const summe = [...vorschlaege, ...(regel ? [regel] : [])].reduce((sum: number, x: any) => sum + (Number(x.belege?.einsparung_kwh_woche) || 0), 0);
    const teile: string[] = [];
    if (vorschlaege.length) teile.push(vorschlaege.length === 1 ? 'einen Vorschlag' : `${vorschlaege.length} Vorschläge`);
    if (regel) teile.push('eine Regel-Idee');
    if (infos.length) teile.push(infos.length === 1 ? 'einen Hinweis' : `${infos.length} Hinweise`);
    const zeile = teile.length
      ? `Haiku hat zusätzlich ${teile.join(', ').replace(/, ([^,]*)$/, ' und $1')}${summe > 0 ? ` (zusammen ca. ${zahl(summe, 0)} kWh je Woche)` : ''}.`
      : 'Haiku hat nichts Neues gefunden.';
    return { zeile, pruefung };
  } catch (e) {
    lauf.fehler = String(e);
    console.error('[ki-tagesanalyse] Haiku', e);
    try { await sb.rpc('protokoll_add', { p_kind: 'fehler', p_room: null, p_title: 'Haiku-Prüfung fehlgeschlagen', p_detail: String(e) }); } catch { /* egal */ }
    return { zeile: null, pruefung: new Map() };   // Fehler: alle Regel-Vorschläge gehen durch (wie bisher)
  } finally {
    lauf.dauer_ms = Date.now() - start;
    try { await sb.from('ki_haiku_lauf').upsert(lauf, { onConflict: 'tag' }); } catch { /* egal */ }
  }
}
