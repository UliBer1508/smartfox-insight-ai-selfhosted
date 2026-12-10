# KI prüft die Regel-Vorschläge (10.12.2026)

**Anlass (Uli, 10.12.2026):** Vorschläge „Büro: Min auf 19,5 °C senken – nachts weniger heizen?“ (dazu Zimmer Luis, Bad Uli).
„Eine Aktion hat immer eine Folgeaktion, warum wird dies nicht berücksichtigt?“ – „Ein Fehler in der Regel sollte durch
die KI korrigiert werden.“ – „Wieso überprüft die KI die Regeln nicht, das war doch der Ansatz.“

## 1. Befund (Doku, Code, Daten geprüft)

| | |
|---|---|
| Wer schlug vor | feste **Regel 5** (17.11.) in `ki-tagesanalyse`, nicht Haiku |
| Was Regel 5 rechnet | Nacht-kWh, die „gespart“ würden – das Aufheizen danach nicht, Euro nicht; Annahme „die PV holt es nach“ |
| Was es wirklich spart (mit Aufheizen) | Büro 0,23 €, Zimmer Luis 0,30 €, Bad Uli 0,37 € **im Monat** (Wärmebedarf je °C × mittlere Absenkung × 12 h Nacht, Abkühlung gemessen, 0,30 €/kWh). PV-Überschuss in 7 Tagen: 2,6 kWh – nichts zu verschieben |
| Bilanz Regel 4 | 8 übernommen → alle „nicht messbar“; 7 abgelehnt |
| Bilanz Regel 5 | 5 übernommen → „nicht trennbar“/„zu früh“, keine messbare Einsparung; 6 abgelehnt (+3 heute) |
| Haiku | lief täglich (2–4 s, ~32 Tsd. Tokens), bekam die Regel-Vorschläge aber nur als Liste, um **nichts doppelt** vorzuschlagen – geprüft hat es sie nie. Im Konzept vom 26.11. hieß der Auftrag „Was erklären die Regeln nicht?“, der Schalter aber „Haiku prüft mit“. Die Prüfung wurde nie gebaut – Fehler von Claude |

## 2. Änderung

**Reihenfolge in `ki-tagesanalyse`:** Regeln rechnen → **Haiku prüft** → erst dann wird geschrieben.

- Haiku bekommt `zu_pruefen`: die neuen Regel-Vorschläge von heute **und** die noch offenen der Vortage (Quelle
  `tagesanalyse`). Rücknahmen (gemessener Schaden) prüft Haiku nicht.
- Je Vorschlag eine **Prüfhilfe**, im Code gerechnet: Wärmebedarf je °C (`raum_verlauf`, 14 Tage), Abkühlung je Stunde
  (Nächte), Stunden bis abgesenkt, **netto kWh/Woche und €/Monat mit Aufheizen**, Preis je kWh (30 Tage), Einspeisung 7 Tage.
- Haiku bekommt die **Beschreibung jeder Regel** und die **Bilanz je Regel** (vorgeschlagen, übernommen, abgelehnt,
  zurückgehalten, gemessene Wirkung).
- Prüfung im Prompt: Folgeaktion/Euro (< 1 €/Monat → zurückhalten), PV-Überschuss, Komfort (genutzte Räume müssen warm
  sein, Fußbodenheizung braucht Stunden), Erfahrung je Regel. Urteil je Vorschlag mit einem Satz Grund.
- **Rechnet eine Regel selbst falsch, schreibt Haiku eine Regel-Idee** (vorhandener Weg „Regel-Idee“ → Uli sagt Ja →
  Claude baut ein → Wochenvergleich misst). So führt die KI zur Verbesserung der Regeln.
- Zurückgehalten → `ki_vorschlaege.status = 'zurueckgehalten'`, `notiz = 'Haiku: <Grund>'`. Zählt in der Sperre wie
  „abgelehnt“ (7 Tage), danach prüft Haiku mit neuen Daten wieder.
- Auch Haikus eigene Vorschläge müssen die Folgeaktion mitrechnen (Prompt). Preis: aus den Daten statt fest 21,5 ct.
- Überblick › Zu entscheiden: eine Zeile „Von der KI zurückgehalten (7 Tage): n – Grund“.

**Haiku aus oder Fehler:** alles geht durch wie bisher. Fehlt ein Urteil oder der Grund: durchlassen.

## 3. Nebenwirkungen (geprüft)

| Wer | Prüfung | Ergebnis |
|---|---|---|
| Status `zurueckgehalten` | alle Leser von `ki_vorschlaege` (App: Zu entscheiden, Überblick, Verlauf, Wo stehen wir, KI-Zähler; SQL: `ki_wirkung`, Bilanz, Wochenvergleich; `heizplaner`, `measure-room-power`, `battery-soc-decision`) | filtern alle auf bestimmte Status (`offen`, `genehmigt`/`geaendert`, `abgelehnt`) → neutral; kein Check-Constraint |
| Sperre der Regeln | `sperre()` | zurückgehalten wie abgelehnt 7 Tage → keine tägliche Wiederholung |
| Wiederholter Lauf am selben Tag | Sperre, Infos werden ersetzt | keine Doppel-Zeilen |
| Offene Vorschläge der Vortage | Update nur `.eq('status','offen')` | hat Uli inzwischen entschieden, bleibt seine Entscheidung |
| Steuerung, Planer, Werte | – | **keine Änderung**, Haiku schreibt keine Werte; es hält nur Vorschläge zurück |
| Last | +1 RPC `raum_verlauf` (14 Tage) je Lauf, ein paar hundert Tokens mehr | vernachlässigbar |
| Nachrechnung | Prüfhilfe gegen die drei Vorschläge vom 10.12. (SQL) | 0,23 / 0,30 / 0,37 € im Monat, Einspeisung 2,6 kWh → würden zurückgehalten |

## 4. Prüfen nach dem Merge

`analysis-scheduler?force=ki_tagesanalyse`, dann:
`select tag, antwort->'angenommen', antwort->'regel_pruefung', antwort->'regel_vorschlag' from ki_haiku_lauf order by tag desc limit 1;`
und `select titel, notiz from ki_vorschlaege where status = 'zurueckgehalten' order by entschieden_at desc;`

## 5. Nachtrag 10.12.2026 16:15: Fehler beim ersten Lauf

Erster Lauf von Hand: Haiku prüfte richtig (Zimmer Luca „Min senken“ zurückgehalten: 0,10 € im Monat, Komfort, Regel 5
ohne messbare Ersparnis; dazu Regel-Idee „Regel 5 nur vorschlagen, wenn sich die Absenkung in Euro lohnt“). Danach brach
das Schreiben ab: `null value in column "status"`. Ursache: Zeilen mit und ohne `status` in einem Insert – PostgREST setzt
die fehlende Spalte dann auf null statt auf den Default `offen`. Fix: `status: 'offen'` ausdrücklich. Andere Pflichtspalten
(`tag`, `quelle`, `art`, `titel`) stehen in jeder Zeile. Der abgebrochene Lauf hatte die Hinweise vom 09.12. schon gelöscht –
der nächste Lauf schreibt sie neu.
