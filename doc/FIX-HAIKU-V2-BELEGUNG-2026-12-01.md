# Haiku v2: alle Daten, Ersparnis in kWh, Anwesenheit (01.12.2026)

**Auftrag Uli (01.12.2026):** „Unsere KI sollte daraus lernen, wenn ich da bin und nicht da bin, das ist doch das
Prinzip.“ – „Haiku hat seinen Job zu machen und zu prüfen, was man besser machen kann, und dazu alle Daten lesen
können, um entsprechende Vorschläge zu machen.“ – „Wir gehen nicht unter Min.“ – „Wirtschaftsraum darf nicht so stark
abkühlen, sonst bekommen wir Feuchtigkeitsprobleme.“ – „WLAN-Erkennung einbauen.“ – „Ich will von Haiku jetzt
Resultate sehen, die eine erkennbare Verbesserung bringen.“

**Dateien:** `supabase/SQL/62_ki_raum_energie.sql`, `supabase/functions/ki-tagesanalyse/haiku.ts`,
`src/components/ki/ZuEntscheiden.tsx`. Baut auf `KONZEPT-KI-HAIKU-2026-11-26.md`.

---

## 1. Befund: Warum Haiku bisher nichts Brauchbares fand

| # | Befund (geprüft 01.12.2026) | Folge |
|---|---|---|
| 1 | Haiku bekam je Raum nur **Heizminuten 08–22 Uhr** (`ki_raum_tag`), **ohne Raumleistung** | Nacht fehlte; Toilette Eingang (100 W, ~1,2 kWh/Tag) galt als Großverbraucher, Wohnzimmer (5,5 kW) fiel nicht auf |
| 2 | Kein Abwesenheits-Kalender, keine Netz-/PV-/Batteriedaten, keine Gegenrechnung, keine Modellgüte, kein Zweck je Raum | Anwesenheit konnte nicht gelernt werden |
| 3 | `nacht_raum_kennzahlen` gibt es nicht – **SQL 47 (17.11.) wurde nie ausgeführt** | Nacht-Daten für Haiku leer; Regel 5, Erfolgskontrolle „früh aus“ und das frühe Abschalten nachts laufen seit 17.11. ins Leere |
| 4 | Frühere Haiku-Befunde wurden ungeordnet übergeben (`slice(-10)` ohne Sortierung) | Haiku wiederholte denselben Befund täglich |
| 5 | Befunde ohne Maßnahme und ohne Ersparnis | nichts, woran man eine Verbesserung erkennt |

## 2. Was die Daten zeigen (Prüfstein für Haiku)

Heizstrom je Raum (Thermostat „heizt“ × gemessene Raumleistung, 0–24 Uhr), 22.–30.11.2026,
**anwesend** = höchstens 2 h laut Kalender weg, **abwesend** = mindestens 16 h weg:

| Raum | kWh/Tag | anwesend | abwesend | Wärme ohne Heizen 17–24 Uhr anw. / abw. (°C) |
|---|---|---|---|---|
| Wohnzimmer | 16,9 | 12,8 | **26,6** | 0,6 / 0,0 (Kamin) |
| Wirtschaftsraum | 11,3 | 11,6 | 11,5 | 0 / 0 |
| Bad Uli | 4,4 | 4,0 | 5,6 | 0,1 / 0 |
| Zimmer Luis | 3,9 | 3,6 | 4,6 | 0,3 / 0 |
| Büro | 2,9 | 2,0 | 4,4 | 0,9 / 0 |
| Zimmer Luca | 2,0 | 2,2 | 2,5 | 0,3 / 0,1 |
| Zimmer Uli | 1,7 | 1,4 | 2,4 | 1,0 / 0,4 |
| Haustür | 0,9 | 0,5 | 1,4 | 1,4 / 0,1 |

- **Bei Abwesenheit wird mehr geheizt, nicht weniger** (Haus: November ~51 statt ~36 kWh/Tag). Hauptgrund Wohnzimmer:
  Wenn Uli da ist, heizt der Kamin; ist er weg, heizt die Elektro-Heizung – und „abwesend“ heißt heute nur „Min statt
  Normal“, beim Wohnzimmer ist Min = Normal = 21 °C, also keine Absenkung.
- **„Wärme ohne Heizen am Abend“ zeigt Anwesenheit**: bei Abwesenheit fast überall 0, bei Anwesenheit deutlich darüber
  (Haustür, Zimmer Uli, Büro, Wohnzimmer). Damit lässt sich Nutzung aus den Temperaturen erkennen, ergänzend zu WLAN.
- Stichprobe klein (3 Tage abwesend, 6 anwesend, Wetter unterschiedlich) – Richtung eindeutig, Größe vorsichtig lesen.

## 3. Änderungen

### SQL 62
- `rooms.zweck` (Text) – Vorgabe je Raum. Gefüllt: Wirtschaftsraum (Pflanzen, Feuchtigkeit, **Min nicht senken**),
  Wohnzimmer (Kamin, Sonne auf Fühler), Zimmer Luis/Luca (nur genutzt, wenn sie da sind), Flur/Kinder Bad/Waschraum
  (kein Fenster), Toilette Eingang. Nur leere Felder werden gesetzt.
- `ki_raum_energie(von, bis)` – je Raum und Wiener Tag (0–24 Uhr): Heizstunden, kWh, T min/mittel/max,
  Stunden abwesend (Kalender), Wärme ohne Heizen 17–24 Uhr (≥ 60 min nach dem letzten Heizen, keine Sonne auf dem Fühler).
  Nur lesen.

### Haiku v2 (`haiku.ts`)
- Daten: 30 Tage Raum-Energie, Hausdaten je Tag (PV, Prognose, Netz, Einspeisung, Batterie, Heizung, kWh je
  Heizgradtag, abwesend), Abwesenheits-Kalender, Gegenrechnung Planer/Regeln (14 Tage), Modellgüte (7 Nächte),
  Einstellungen (Batterie-Grenze, Leistungsgrenze, Planer-Modus, Nachtzeiten), Zweck/Priorität/Leistung je Raum,
  **vorgerechnet je Raum anwesend gegen abwesend**, Nächte (nach SQL 47), Wirkung früherer Vorschläge, frühere
  Haiku-Befunde (neueste zuerst).
- Auftrag: wo geht der Heizstrom hin, wo lässt er sich sparen – **jeder Befund mit Maßnahme, Ersparnis in kWh/Woche
  und Rechnung**. Höchstens 3 Befunde, nach Ersparnis sortiert, plus höchstens 1 Vorschlag aus der Whitelist.
- Harte Grenzen: **Min wird nie unterschritten** (unbenutzt = Min); Min-Vorschläge nur Normal − 2 … Normal; Senken
  verworfen, wenn `rooms.zweck` „Min nicht senken“ enthält (Wirtschaftsraum) – im Code geprüft, nicht nur im Prompt.
- `max_tokens` 1500 → 3000, Zeitgrenze 60 → 90 s.

### App
- KI › Zu entscheiden › Zur Info: unter jedem Haiku-Hinweis **Maßnahme** und **Rechnung**.

## 4. Nebenwirkungen geprüft

| Stelle | nach der Änderung |
|---|---|
| `rooms` | neue Spalte `zweck`; Leser mit fester Spaltenliste unberührt; `useRooms` speichert nur geänderte Felder; Heizung München nutzt eigene `muc_*`-Tabellen |
| `ki_raum_energie` | neu, nur Haiku liest; ein Lauf am Tag, 31 Tage `room_temperature_samples` (~200 Tsd. Zeilen, Fensterfunktion) – Testabfrage über 9 Tage lief ohne Last |
| `ki_vorschlaege` | Haiku-Infos haben jetzt `was`/`warum`/`belege` (Spalten gab es schon); Wirkungsbericht betrifft nur `art = vorschlag`; `ki_haiku_bilanz` zählt unverändert |
| Wiederholter Lauf | `ki-tagesanalyse` löscht die Infos des Tages und schreibt neu – keine Doppel-Hinweise; `ki_haiku_lauf` per `tag` überschrieben |
| Fehlt SQL 62 | `ki_raum_energie` fehlt → Log-Zeile, Haiku läuft mit weniger Daten; `zweck` fehlt → ohne Zweck (Fallback-Abfrage) |
| Kosten | ca. 15–25 Tsd. Tokens je Lauf ≈ 0,003 $/Tag |
| Laufzeit | Daten ~1–3 s, Haiku 10–30 s, Grenze 90 s; Fehler stoppen die Tagesanalyse nicht |
| Steuerung | **keine Änderung** – Haiku liest und schlägt vor |

**SQL 47 nachholen (gehört zum 17.11., nicht zu dieser Änderung):** legt `nacht_raum_kennzahlen`, `raum_ueberlauf`,
Spalten `heating_settings.nacht_*` und den stündlichen Cron `ki-nacht-pruefen` an. Wirkung: `pv-automation` schaltet
nachts um den gemessenen Überlauf früher ab (`nie unter Min`, Code `schwelle = max(want, …)`), Regel 5 und die
Erfolgskontrolle „früh aus“ laufen an, Haiku bekommt die Nächte. Freigegeben am 17.11.2026 (PR #74).

## 5. Einspielen

1. SQL 47 und SQL 62 ausführen (Claude nach Ulis Bestätigung).
2. PR mergen → Edge Function per GitHub-Aktion, App per Vercel.
3. `analysis-scheduler?force=ki_tagesanalyse` → Ergebnis unter KI › Zu entscheiden und in `ki_haiku_lauf`.

## 6. Prüfen

- Findet Haiku die Befunde aus §2 (Wohnzimmer bei Abwesenheit, Wirtschaftsraum nicht anfassen)?
- Sind die kWh-Schätzungen nachrechenbar (Rechnung unter dem Hinweis)?
- Nach 2 Wochen: Wurden Maßnahmen umgesetzt, sinkt kWh je Heizgradtag an Abwesenheitstagen?

## 7. Nächster Schritt: Anwesenheit über WLAN

Eigenes Konzept (`KONZEPT-ANWESENHEIT-WLAN`): angemeldete Geräte aus cnMaestro (Cambium) je Person → Raum „unbenutzt“
= Min, automatisch statt nur Kalender; Haiku lernt daraus die Muster je Raum.
