# Konzept: Anwesenheit – „Ich bin da / Ich bin weg“

**Stand:** 15. November 2026 · **Status:** FREIGEGEBEN (Uli, 28.10.2026) – Kalender 29.10. (§7), Komfort bei Abwesenheit 30.10. (§8), **umgedreht 01.11.2026: Grundzustand anwesend, Kalender = Abwesenheiten (§9)**, Nacht = Min seit 14.11.2026 (§10), Tesla trägt Abwesenheit ein (§11, 22.12.2026, SQL 67)

> **Ab 01.11.2026 gilt Abschnitt 9, mit den Begriffen und der Nachtregel aus Abschnitt 10.** Abschnitte 3–8 beschreiben frühere Fassungen; wo sie §9/§10 widersprechen, gilt §9/§10. „Frostschutz“ in der Nacht gilt nicht mehr.
**Supabase:** `pflnniklvqbwjwrjswaz` · **Betrifft:** `pv-automation`, `heating_settings`, neue Tabelle
`presence_periods`, App (Übersicht, Einstellungen)
**Baut auf:** `doc/KONZEPT-TAGESABLAUF-HEIZUNG-2026-10-27.md`

---

## 1. Ausgangslage

Das Haus ist nicht immer bewohnt. Bis 28.10.2026 heizte die Steuerung immer so, als wäre jemand da:
Eco aus dem Netz an Tagen ohne Überschuss (bis 2000 W), Komfort bei Überschuss.

## 2. Messung: Lohnt sich eine tiefere Temperatur bei Abwesenheit?

Gemessen am 28.10.2026 mit den Nächten seit 24.10. (Thermostate auf Frostschutz 5 °C, kein Heizen):

| Raum | Abfall je Nacht | Zeitkonstante |
|---|---|---|
| Wirtschaftsraum, Wohnzimmer, Toilette Eingang | 0,7–0,9 °C | ~230–250 h |
| Zimmer Luis, Haustür, Büro, Zimmer Uli, Bad Uli | 0,5–1,1 °C | ~280–400 h |
| Zimmer Luca, Flur, Kinder Bad, Waschraum | 0,1–0,3 °C | ~650–1200 h (Innenräume, von Nachbarn mitgewärmt) |

Außen ~3,5 °C. **Das Haus ist sehr träge** (Estrich): ohne Heizen ~1 °C Verlust pro Tag bei mildem
Wetter, ~1,5 °C bei Frost. Gespeicherte Wärme ~7 kWh je 1 °C Raumtemperatur (Schätzung).

| Abwesenheit | 1 °C tiefer | 2 °C tiefer |
|---|---|---|
| 2 Tage | 3–5 % | 3–8 % |
| 5 Tage | 3–5 % | 6–10 % |
| 14 Tage | 4–6 % | 7–11 % |

(Anteil der Heizenergie während der Abwesenheit, Wiederaufheizen eingerechnet; bei Frost die
niedrigeren Werte.) Wiederaufheizen braucht physikalisch nie mehr Energie, als das Absenken spart –
teurer wird es nur, wenn es aus dem Netz statt aus PV kommt.

**Ergebnis:** Eine eigene, tiefere Temperaturebene („Eco abwesend“) lohnt sich nicht. Der Hebel ist,
bei leerem Haus **kein Netz-Eco** zu heizen: Das träge Haus überbrückt trübe Tage aus dem Speicher und
lädt am nächsten Sonnentag mit PV nach. Datenbasis ist dünn (Heizzyklen erst seit 26.10. sauber) –
in 2–3 Wochen mit kälteren Tagen nachrechnen.

## 3. Regeln

| Zustand | Wann | Steuerung |
|---|---|---|
| **Anwesend** | Kalender-Eintrag läuft, oder Vorlauf davor | unverändert (Tagesablauf 27.10.) |
| **Abwesend** | sonst | **jeder Tag ist ein Wartetag**: Räume halten „Ohne PV“ (`wait_min_temp`), aus dem Netz nur darunter (nach Priorität, `max_grid_heating_power_w`); PV-Überschuss heizt wie bei Anwesenheit: erst alle Räume auf **Eco**, dann mit weiterer Einspeisung nach Priorität auf **Komfort** (seit 30.10.2026, Abschnitt 8) |
| Nacht | `night_start_time`–`night_end_time` | unverändert (Frostschutz), anwesend wie abwesend |

- Kein neuer Temperaturwert: Die Absenkung ist „Ohne PV“, also an Eco gekoppelt (Standard Eco − 1,5 °C)
  und je Raum fest einstellbar.
- **Vorlauf** `presence_lead_hours` (Standard 6 h): so lange vor einem Eintrag gilt schon „anwesend“.
- **Batterie-Gate** hat weiter Vorrang (Batterie-Schutz).
- **Übersteuern** in der Übersicht wirkt auch bei Abwesenheit.
- **Ausschalter** `presence_control_enabled`: aus = immer anwesend (Verhalten bis 28.10.2026).
- **Fail-safe:** Kalender nicht lesbar (Tabelle fehlt, Fehler) → anwesend.

## 4. Bedienung

| Was | Wo |
|---|---|
| Zustand, „Ich bin da bis …“ (Standard: kommender Sonntag 18:00), „Ich bin weg“ | Übersicht, Karte „Anwesenheit“ |
| Kalender mit Monat / Woche / Tag (seit 29.10.2026, Abschnitt 7): Tage antippen oder Von – Bis – Notiz, Einträge bearbeiten, laufende „Jetzt beenden“, künftige löschen | Einstellungen › Anwesenheit |
| Anwesenheit steuern an/aus, Vorlauf, Standard-Anreise/-Abreise | Einstellungen › Haus › Anwesenheit |
| Tagesmodus „Abwesend – Räume halten ‚Ohne PV‘ …“ | Übersicht › Betriebsmodus |

„Ich bin weg“ beendet laufende Einträge sofort; künftige bleiben stehen.

## 5. Umsetzung 28.10.2026

| Teil | Datei | Änderung |
|---|---|---|
| Datenbank | `supabase/SQL/07_anwesenheit.sql` | Tabelle `presence_periods` (mit RLS-Policy), `heating_settings.presence_control_enabled` (true), `presence_lead_hours` (6) |
| Steuerung | `supabase/functions/pv-automation/index.ts` | `getPresence()`; abwesend → Tagesmodus `wait` (nach `battery_gate`, vor „nach Sonnenuntergang → grid“); ~~Phase 2 übersprungen, Deckel höchstens Eco~~ (aufgehoben 30.10.2026); Protokoll in `heating_day_mode` (`away`, `presence_reason`, `presence_next_start`) |
| App | `src/hooks/usePresence.ts`, `src/components/presence/Presence.tsx` | Zustand (gleiche Regel wie Backend), Schnellschalter, Kalender |
| App | `overview/HouseOverview.tsx`, `energy/SettingsPanel.tsx`, `settings/HouseSettingsCard.tsx` | Karte Anwesenheit, Abschnitt Anwesenheit, Gruppe Haus › Anwesenheit |
| Typen | `src/types/heating.ts`, `src/integrations/supabase/types.ts` | neue Felder und Tabelle |

**Geprüft:** Deno-Typprüfung `pv-automation` – 38 Fehler vorher wie nachher (bekannte Altfehler).
`getPresence` mit 7 Fällen durchgespielt (leer, läuft, Vorlauf 3 h, Ankunft in 10 h, vorbei, aus,
Lesefehler) – alle richtig. `tsc` nur die 3 bekannten Altfehler, `vite build` ok.

**Einspielen (Reihenfolge):**
1. `07_anwesenheit.sql` im SQL-Editor ausführen. **Ab dann gilt das Haus als leer, solange kein
   Eintrag da ist.** Wer gerade dort ist: sofort „Ich bin da bis …“ eintragen.
2. `supabase functions deploy pv-automation` (Österreich-PC, `C:\Heizung\repo`).
3. App kommt über Vercel nach dem Merge.

### Testphase – woran man es erkennt

```sql
select value->>'mode' as modus, value->>'away' as abwesend, value->>'presence_reason' as grund,
       value->>'grid_used_w' as netz_w,
       (value->>'computed_at')::timestamptz at time zone 'Europe/Vienna' as stand
from system_settings where key = 'heating_day_mode';

select start_at at time zone 'Europe/Vienna' as von, end_at at time zone 'Europe/Vienna' as bis, note, source
from presence_periods order by start_at desc limit 10;
```

## 6. Offen

1. Abwesenheitstage im Mustergedächtnis (`daily_pattern_scores`, `best_match_today`) und in der
   Analyse („Eingespeist, während Räume unter Komfort“) kennzeichnen bzw. ausklammern.
2. Nachrechnen der Ersparnis mit kälteren Tagen (Abfragen im Anhang).
3. Später möglich: Handy im WLAN (FritzBox) setzt „anwesend“ automatisch – nie automatisch „weg“. *(Überholt 22.12.2026: „weg“ kommt automatisch vom Tesla, §11.)*

## 7. Kalender mit Monat / Woche / Tag (29.10.2026)

Freigegeben von Uli am 29.10.2026 nach Mockup. Vorbild: Belegungskalender der Hausverwaltung.

| Ansicht | Inhalt |
|---|---|
| **Monat** | drei Monate als Tagesstreifen. Volle Tage kräftig, An-/Abreisetage hell, leere Tage grau, Sonntage fett, heute umrandet. Leeren Tag antippen = Anreise, zweiten Tag antippen = Abreise; Tag mit Aufenthalt antippen markiert ihn in der Liste. |
| **Woche** | 7 Spalten 0–24 Uhr: Vorlauf (schraffiert), Anwesenheit, Nacht (halbtransparent), rote Linie = jetzt. Kopf einer Spalte antippen öffnet den Tag. |
| **Tag** | 24-h-Leiste und „Ablauf an diesem Tag“ (Nacht-Ende, Vorlauf, Anreise, Abreise, Nacht-Beginn). |

- Uhrzeiten beim Antippen: **Standard-Anreise** `presence_arrival_time` (14:00) und **Standard-Abreise**
  `presence_departure_time` (11:00), einstellbar in Einstellungen › Haus › Anwesenheit (SQL
  `08_anwesenheit_uhrzeiten.sql`). Pro Aufenthalt im Formular frei änderbar.
- Nachtzeiten in Woche/Tag aus `night_start_time` / `night_end_time`, Vorlauf aus `presence_lead_hours`.
- Einträge lassen sich jetzt auch **bearbeiten** (laufende: Ende verschieben oder „Jetzt beenden“).
- Nur App: gespeichert wird wie bisher in `presence_periods`; **`pv-automation` unverändert**.
- Dateien: `src/components/presence/PresenceCalendar.tsx` (neu), `Presence.tsx` (verweist darauf),
  `settings/HouseSettingsCard.tsx`, `hooks/useHeatingSettings.ts`, `types/heating.ts`,
  `integrations/supabase/types.ts`.
- Geprüft: `tsc` nur die 3 bekannten Altfehler, ESLint ohne Befund, `vite build` ok; alle drei
  Ansichten mit Beispieldaten im Browser gerendert, Antippen (20.11. → 22.11.) füllt 14:00 / 11:00.

**Einspielen:** erst `08_anwesenheit_uhrzeiten.sql` im SQL-Editor, dann die App-Dateien (Vercel).
Ohne SQL 08 zeigt der Kalender die Standardwerte 14:00 / 11:00, nur das Speichern der beiden neuen
Felder in Haus › Anwesenheit schlägt fehl.

## 8. Komfort bei Abwesenheit (30.10.2026)

Entschieden von Uli am 30.10.2026: „Bei sonnigem Tag soll auf Komfort geheizt werden – wo soll der
PV-Überschuss sonst hin.“ Komfort mit echtem PV-Überschuss war immer Phase 2 des Überschuss-Heizens;
die Sperre bei Abwesenheit (28.10.) hat den Überschuss nach Eco ins Netz bzw. an Smartfox geschickt,
statt ihn im Estrich zu speichern. Wärme aus Sonnentagen trägt das leere Haus durch trübe Tage.

| Zustand | Ohne PV-Überschuss | Mit PV-Überschuss | Nacht |
|---|---|---|---|
| Anwesend | Tagesmodus (Wartetag / Schlechter Tag) | Eco → Komfort nach Priorität | Frostschutz |
| Abwesend | immer Wartetag: „Ohne PV“ halten | **Eco → Komfort nach Priorität** (wie anwesend) | Frostschutz |

- Code `pv-automation`: Phase 2 (Komfort-Runde) läuft unabhängig von `isAway`; der Deckel „höchstens
  Eco bei Abwesenheit“ ist entfernt, es gilt die normale Temperatur-Deckelung (Komfort, Super-Komfort
  nur bei voller Batterie und allen Räumen auf Komfort). Kein neuer Einstellwert.
- Unverändert: Wartetag ohne Netz-Eco, Batterie-Gate, Nacht-Frostschutz, Komfort nur mit echter Einspeisung.
- Mindesttemperatur bei Abwesenheit tagsüber = „Ohne PV“ je Raum (Einstellungen › Räume).

**Einspielen:** `index.ts` nach `supabase/functions/pv-automation/` hochladen, dann auf dem
Österreich-PC `git pull` und `supabase functions deploy pv-automation`. Keine SQL-Änderung, keine App-Änderung.

**Prüfen (nächster Sonnentag bei Abwesenheit):** im Log `=== PHASE 2: KOMFORT-RUNDE ===` und
Räume mit Komfort-Sollwert, `heating_day_mode.away = true`.

## 9. Umgedreht: Grundzustand anwesend, Kalender = Abwesenheit (01.11.2026)

Entschieden von Uli am 01.11.2026: „Die Räume kühlen zu stark aus. Wir stellen immer auf anwesend und
ich gebe an, wenn ich einen längeren Zeitraum nicht da bin.“ Dazu: PV-Überschuss muss die Räume auch
bei Abwesenheit wieder bis Komfort laden (§8).

### Regeln

| Zustand | Wann | Steuerung |
|---|---|---|
| **Anwesend** (Grundzustand) | kein laufender Eintrag, oder Vorlauf vor der Rückkehr | Tagesablauf 27.10. unverändert: Wartetag / Schlechter Tag, Eco aus dem Netz nach Priorität, PV Eco → Komfort |
| **Abwesend** | Kalender-Eintrag läuft (`start_at` ≤ jetzt < `end_at` − Vorlauf) | jeder Tag ein Wartetag: „Ohne PV“ halten, Netz nur darunter; **PV-Überschuss Eco → Komfort wie anwesend** |
| Nacht | `night_start_time`–`night_end_time` | Frostschutz, anwesend wie abwesend |

- **Vorlauf** `presence_lead_hours` (6 h) liegt jetzt **vor dem Ende** der Abwesenheit (Rückkehr), damit das Haus warm ist.
- Fail-safe unverändert: Steuerung aus, Tabelle fehlt oder Lesefehler → anwesend.
- Leerer Kalender = anwesend. Es kann nichts mehr „aus Versehen“ auskühlen, weil ein Eintrag vergessen wurde.

### Bedienung

| Was | Wo |
|---|---|
| „Ich bin weg bis …“ (Vorschlag: in 7 Tagen 14:00) / „Ich bin zurück“ (beendet laufende Abwesenheit sofort) | Übersicht, Karte „Anwesenheit“ |
| Kalender Monat / Woche / Tag: Abreisetag, dann Rückkehrtag antippen; anwesend grün hell, abwesend dunkelgrau, Vorlauf schraffiert vor der Rückkehr | Einstellungen › Anwesenheit |
| An/aus, „Vorlauf vor Rückkehr“, „Standard-Abreise“ (11:00), „Standard-Rückkehr“ (14:00) | Einstellungen › Haus › Anwesenheit |

### Umsetzung

| Teil | Datei | Änderung |
|---|---|---|
| Datenbank | `supabase/SQL/09_abwesenheit_umdrehen.sql` | alte Einträge (Aufenthalte) löschen, Kommentare neu, `presence_control_enabled` = true. Tabelle `presence_periods` bleibt, Einträge bedeuten jetzt Abwesenheit |
| Steuerung | `pv-automation/index.ts` | `getPresence()` umgedreht; zusätzlich §8 (Phase 2 und Komfort-Deckel unabhängig von Abwesenheit) |
| App | `hooks/usePresence.ts` | `computePresence` umgedreht; Schnellschalter `awayUntil` / `backNow` (statt `arriveUntil` / `leaveNow`) |
| App | `presence/Presence.tsx`, `presence/PresenceCalendar.tsx`, `settings/HouseSettingsCard.tsx`, `overview/HouseOverview.tsx`, `energy/SettingsPanel.tsx` | Texte, Farben, Vorlauf vor Rückkehr, Standard-Uhrzeiten getauscht (erster Tag = Abreise 11:00, zweiter = Rückkehr 14:00) |

**Geprüft:** `getPresence`-Regel mit 5 Fällen (leer, läuft, Vorlauf, künftig, kürzer als Vorlauf) – alle richtig.
`tsc` nur die 3 bekannten Altfehler, ESLint ohne Befund, `vite build` ok, `pv-automation` Syntax ok.

**Alexa (Repo `heizung-muenchen`, Function `alexa-heizung`) muss nachgezogen werden:** Sie schreibt
„Ich bin da bis …“ als Eintrag in `presence_periods` – nach der Umstellung wäre das eine **Abwesenheit**.
Bis zur Anpassung die Alexa-Befehle „ich bin da / ich bin weg“ in Venediger nicht benutzen.
Neu: „ich bin weg bis …“ = Eintrag ab jetzt, „ich bin zurück“ = laufende Einträge enden jetzt.

**Einspielen (direkt nacheinander):**
1. `09_abwesenheit_umdrehen.sql` im SQL-Editor ausführen.
2. Österreich-PC: `git pull`, `supabase functions deploy pv-automation`.
3. App kommt über Vercel nach dem Merge.

Zwischen 1 und 2 liest die alte Funktion den leeren Kalender als „abwesend“ – deshalb zügig deployen.

**Prüfen:** `heating_day_mode.away` = false, `presence_reason` = „anwesend (keine Abwesenheit eingetragen)“.

## 10. Stand 15.11.2026: drei Temperaturen, Nacht = Min (Code geprüft)

> **Seit 17.12.2026 überholt** (`doc/FIX-NUR-UEBERSCHUSS-2026-12-17.md`): Auch anwesend heizen Netz und Batterie nur bis Min,
> über Min nur PV-Überschuss. Anwesend und abwesend heizen damit gleich.

Seit 14.11.2026 gibt es je Raum nur noch **Min / Normal / PV-Max** (`doc/FIX-DREI-TEMPERATUREN-2026-11-14.md`).
Nachts gilt nicht mehr Frostschutz 5 °C, sondern **Min** (seit 06.11.2026 auch ab Sonnenuntergang, `doc/FIX-ABEND-WIE-NACHT-2026-11-06.md`).
Damit gilt für die Anwesenheit:

| Zustand | Tag ohne PV-Überschuss | Tag mit PV-Überschuss | Abend / Nacht |
|---|---|---|---|
| Anwesend (Grundzustand) | Normal aus dem Netz nach Priorität (Sonnentag: Min halten, auf Überschuss warten) | Normal → PV-Max nach Priorität | Min |
| Abwesend (Kalender-Eintrag läuft, ohne Vorlauf) | Wartetag: **Min** halten, Netz nur unter Min | Normal → PV-Max nach Priorität (wie anwesend) | Min |

Begriffe: „Ohne PV“ / „Untergrenze“ = **Min** (`wait_min_temp`), „Eco“ = **Normal** (`eco_temp`), „Komfort“ = **PV-Max** (`comfort_temp`).
Räume unter Min heizen zuerst, auch über die Leistungsgrenze (Deckel 6000 W, `doc/FIX-MIN-VORRANG-2026-11-14.md`) – anwesend wie abwesend.
Der Unterschied zwischen anwesend und abwesend liegt also nur noch **tagsüber an Tagen ohne Sonne**: Normal oder Min aus dem Netz.

**Code geprüft am 15.11.2026 (Stand `main` d4b8ba9), entspricht dieser Beschreibung:**

| Stelle | Verhalten |
|---|---|
| `pv-automation` `getPresence()` | leerer Kalender = anwesend; Eintrag läuft = abwesend; ab `end_at − presence_lead_hours` = anwesend (Vorlauf); Steuerung aus / Lesefehler = anwesend |
| `pv-automation` Tagesmodus | Reihenfolge: Abend (nach Sonnenuntergang) → Batterie-Gate → **abwesend = `wait`** → Sonnentag `wait` / sonst `grid` |
| `pv-automation` Phase 2 | Komfort-Runde (PV-Max) unabhängig von Abwesenheit, nur mit echter Einspeisung |
| `heizplaner` (`index.ts` `abwesenheiten()`, `rechnen.ts`) | gleiche Kalender-Regel inkl. Vorlauf; abwesend tagsüber Ziel = Min statt Normal; Maximum PV-Max; Nacht Min – gilt im Modus „steuern“ |

Nur Texte berichtigt (keine Logik): diese Doku (Nacht „Frostschutz“) und ein veralteter Kommentar in
`pv-automation` („abwesend … kein Komfort“, galt nur 28.–30.10.2026).

Nicht geprüft: Alexa-Befehle (`heizung-muenchen`, `alexa-heizung`) – siehe §9.

## 11. Tesla trägt die Abwesenheit ein (22.12.2026)

Entscheidung Uli (22.12.2026): „Wir schauen, ob ich in München bin, und stellen auf abwesend in Venedigersiedlung.“
Abwesend heißt: Das Haus ist leer. **Keine Absenkung, Min bleibt Min** – der Eintrag füllt nur den Kalender (für die
KI-Auswertung) und spart selbst keinen Strom.

| Ereignis | Wirkung auf `presence_periods` |
|---|---|
| Tesla in München angesteckt (`tesla_status`, evcc) oder neue Ladung dort, kein Eintrag läuft | Eintrag ab diesem Zeitpunkt, `source = tesla`, höchstens 14 Tage |
| Neue Ladung in München, Eintrag läuft (auch von Hand) | nichts – die geplante Rückkehr gilt |
| Danach in Neukirchen an der P30X angesteckt (Wallbox Manager legt beim Einstecken sofort eine Auto-Ladung an, Abgleich alle 5 min) | laufende Einträge enden, auch von Hand; künftige bleiben |
| Uli trägt „weg bis …“ ein, während der Tesla-Eintrag läuft | Ulis Zeitraum ersetzt ihn |
| Uli drückt „Ich komme“ | sofort anwesend (Fahrt etwa 3 h). Anstecken in München in den nächsten 6 h ändert daran nichts, danach gilt wieder „abwesend“ |
| Uli drückt „Ich fahre“ | abwesend ab jetzt, ohne geplante Rückkehr (höchstens 14 Tage). Vergessen: Anstecken in München erledigt es |

**Button in der Übersicht (Uli, 22.12.2026):** abwesend → „Ich komme“, anwesend → „Ich fahre“. Ersetzt „Ich bin zurück“ und
„Ich bin weg bis …“; geplante Zeiträume weiter im Kalender (Einstellungen › Anwesenheit).

- Umsetzung: `supabase/SQL/67_abwesenheit_tesla.sql`, Trigger auf `tesla_status`, `tesla_ladung` und `presence_periods`. Kein Function-Deploy; App (Button) über Vercel.
- **Eingespielt am 22.12.2026** (mit Korrektur: ersetzt Ulis Eintrag den Tesla-Eintrag, zählt das nicht als „Ich bin zurück“).
- Einstellung `system_settings.abwesenheit_tesla`: `aktiv`, `tage`.
- **Grenzen:** Erkannt wird das Anstecken, nicht der GPS-Standort. Ein anderes Auto an der Münchner Wallbox zählt mit.
  An der P30X zählt das Einstecken nur bei „Bezahlung AUS“ (so wie Uli lädt).

**Nebenwirkungen geprüft (Regel 08.11.2026):**
- Wer liest/schreibt: `presence_periods` lesen pv-automation, heizplaner, ki-tagesanalyse, App – alle ohne Prüfung von `source`.
  `tesla_ladung` schreiben evcc-tesla und Wallbox-Backend per Upsert; der Trigger läuft nur bei neuen Zeilen, ein Fehler
  darin verhindert das Speichern der Ladung nicht.
- Zeit: Nachträge älter als 24 h und überholte Meldungen werden ignoriert; geteilte Ladungen in Neukirchen beenden nichts.
- Nachgerechnet mit den Ladungen 25.10.–22.12.: alle 6 Abreisen und alle 5 Rückkehren erkannt; 19 Sonderfälle in einer Testdatenbank richtig.

## Anhang: Mess-Abfragen

**Auskühlung je Raum (Nächte ohne Heizen):**
```sql
with s as (
  select r.name, t.timestamp at time zone 'Europe/Vienna' as lt, t.temperature, t.is_heating
  from room_temperature_samples t join rooms r on r.id = t.room_id
  where t.timestamp > now() - interval '10 days'
),
n as (
  select name, (lt - interval '12 hours')::date as nacht, min(lt) as t0, max(lt) as t1,
         (array_agg(temperature order by lt))[1] as temp0,
         (array_agg(temperature order by lt desc))[1] as temp1,
         bool_or(is_heating) as heizte
  from s where lt::time >= '22:30' or lt::time < '07:30' group by 1, 2
),
w as (  -- weather_data speichert Wiener Ortszeit als UTC
  select ((timestamp at time zone 'UTC') - interval '12 hours')::date as nacht, avg(temperature_c) as aussen
  from weather_data
  where (timestamp at time zone 'UTC')::time >= '22:30' or (timestamp at time zone 'UTC')::time < '07:30'
  group by 1
)
select name, count(*) as naechte, round(avg(temp0)::numeric, 1) as abends, round(avg(temp1)::numeric, 1) as morgens,
       round(avg(temp0 - temp1)::numeric, 1) as abfall_k, round(avg(aussen)::numeric, 1) as aussen,
       round(avg(tau)::numeric, 0) as zeitkonstante_h
from (select n.*, w.aussen,
             extract(epoch from n.t1 - n.t0) / 3600 / nullif(ln((n.temp0 - w.aussen) / nullif(n.temp1 - w.aussen, 0)), 0) as tau
      from n join w using (nacht)
      where not n.heizte and n.temp0 > n.temp1 and n.temp1 > w.aussen) x
group by name order by zeitkonstante_h;
```

**Heizenergie je Grad-Tag:**
```sql
with h as (
  select (timestamp at time zone 'Europe/Vienna')::date as tag, round(sum(energy_estimate_wh) / 1000.0, 1) as heiz_kwh
  from room_heating_logs where event_type = 'heating_stop' and timestamp >= '2026-10-26' group by 1
),
i as (select (timestamp at time zone 'Europe/Vienna')::date as tag, avg(temperature) as innen
      from room_temperature_samples where timestamp >= '2026-10-26' group by 1),
w as (select (timestamp at time zone 'UTC')::date as tag, avg(temperature_c) as aussen
      from weather_data where timestamp >= '2026-10-26' group by 1)
select tag, heiz_kwh, round(innen::numeric, 1) as innen, round(aussen::numeric, 1) as aussen,
       round((heiz_kwh / nullif(innen - aussen, 0))::numeric, 2) as kwh_pro_grad_tag
from h join i using (tag) join w using (tag) order by tag;
```
