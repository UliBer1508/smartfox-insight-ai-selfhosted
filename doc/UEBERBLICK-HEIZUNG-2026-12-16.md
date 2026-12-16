# Überblick: Heizung auf einen Blick (16.12.2026)

Anlass: Uli: „evcc hat sehr schöne einfache Darstellungen, warum sind unsere so kompliziert?“ –
Vorlage für den **Aufbau**: evcc-Seite „Energie“ (zwei Ringe, vier Kennzahlen, Balken).
Uli: „Wir sind hier nicht in evcc, sondern Heizung Venediger“ → Inhalt ist die **Heizung**, nicht das ganze Haus.
Mockup: Design-Canvas „Heizung Venediger – Energie-Übersicht im evcc-Stil“.
Entscheidung Uli (16.12.2026): **den „Überblick“ in der Auto-Steuerung ersetzen**, umgesetzt wie das Mockup –
ohne die Teile, die es schon gibt (Uli: „machen wir hier wieder was doppelt“):

| Mockup | umgesetzt |
|---|---|
| Zeitraum Tag / Woche / Monat / Jahr, Datum mit « » | ja (neu: **Tag**, startet mit heute) |
| Ring „Wohin ging die Sonne?“ (Heizung, Batterie, Auto + Warmwasser, Einspeisung) | ja |
| Ring „Woher kam der Heizstrom?“ (Sonne, Batterie, Netz) | ja |
| Kennzahlen Sonnenanteil, Gespart durch PV, Netzkosten Heizung, Zu entscheiden | ja (Zu entscheiden mit Link zu KI) |
| Verlauf mit Schalter Gesamt / Je Raum | ja – Gesamt = Balken (PV ↑, Heizung ↓), Je Raum = die bisherige Raumliste (Anteil, Kosten, was hilft, KI-Wirkung) |
| Räume jetzt | **nein** – steht in der Übersicht (Raumkarten, „Heizung jetzt“) |
| Steuerung (Modus) | **nein** – bleibt in „4 Steuerung“; der Überblick nennt nur den laufenden Modus (Entscheidung Uli) |
| Details | sind die zugeklappten Abschnitte 2–5 der Auto-Steuerung (unverändert) |

Weggefallen gegenüber 10.12.: Fazit-Satz (nicht im Mockup), Karte „Zu entscheiden“ mit Genehmigen-Knöpfen
(steht in KI › Zu entscheiden und in „Wo stehen wir?“).

## Rechnung – alles gemessen

Quelle `energie_stunde` (SQL 35, je Stunde, seit 13.10.2026). Heizstrom-Herkunft je Stunde **anteilig wie
„Heizung jetzt“ (SQL 59 `heizstrom_herkunft`) und Heizung München**:

| Anzeige | Formel je Stunde, dann summiert |
|---|---|
| Heizstrom aus dem Netz | Heizung × Netzbezug / Verbrauch |
| Heizstrom aus der Batterie | Heizung × Batterie-Entladung / Verbrauch |
| Heizstrom aus der Sonne | Rest |
| Sonne → Heizung / Batterie / Einspeisung | Heizstrom aus Sonne / `batt_laden_kwh` / `einspeisung_kwh` |
| Sonne → Auto + Warmwasser | PV − Batterie laden − Einspeisung − Heizung aus Sonne (auch Haus, Sauna) |
| Sonnenanteil | (Sonne + Batterie) / Heizstrom |
| Gespart durch PV | (Sonne + Batterie) × Bezugspreis des Tages (`energie_tag.bezug_ct` = „Tarife & Preisverlauf“) |
| Netzkosten Heizung | Heizstrom Netz × Bezugspreis des Tages; Woche/Monat/Jahr: € je Tag gegen Vorperiode |
| Balken | Tag je Stunde, Woche/Monat je Tag, Jahr je Monat; PV gesamt ↑, Heizstrom ↓ nach Herkunft |
| Je Raum | `raum_verlauf` (SQL 66) wie bisher; Kosten = Netzkosten Heizung nach Heizstrom je Raum verteilt |

`energie_stunde` wird seitenweise gelesen (1000-Zeilen-Grenze). Werte < 0 werden 0.

## Nebenwirkungen geprüft

1. **Wer liest/schreibt dieselben Daten?** Nur lesend: `energie_tag`, `energie_stunde`, `raum_verlauf`,
   `ki_vorschlaege`, `heating_settings` (Modus anzeigen). Kein Schreiben, kein SQL, keine Edge Function.
   `AutoSteuerung.tsx` nur der Untertitel des Abschnitts geändert.
2. **Verhalten über Zeit:** Tag „heute“ läuft mit (Neuladen alle 5 min), andere Zeiträume enden gestern;
   leerer Zeitraum → Hinweis „gespeichert ab 13.10.2026“.
3. **Mit echten Daten nachgerechnet (Dezember 1.–15.):** Sonne 213 kWh → Heizung 24 %, Batterie 50 %,
   Auto + Warmwasser 25 %, Einspeisung 2 %. Heizstrom 771 kWh → Sonne 7 %, Batterie 8 %, Netz 85 %;
   Netzkosten Heizung 196,65 € von 231,43 €, gespart 34,24 €. Optisch geprüft (Desktop, Handy) mit diesen Daten.
4. **Umstellung:** nur Frontend (Vercel nach Merge).

## Aufgefallen (nicht geändert)

**Zwei Heizstrom-Zahlen:** `energie_tag`/`energie_stunde` (SQL 59, „Heizung jetzt“, München) und
`tages_bewertung` (SQL 50, „Wo stehen wir?“) weichen um 5–10 % ab (Dezember 1.–15.: 771 gegen 839 kWh).
Der Überblick nimmt die Stundenwerte wie „Heizung jetzt“ und München. Welche Zahl stimmt, ist zu klären,
danach sollte nur eine übrig bleiben.

## Offen

- Strompreis: in „Tarife & Preisverlauf“ steht 29,94 ct (Jahresabrechnung). Preisfix (~21,54 ct) eintragen, sobald
  die schriftliche Bestätigung mit Startdatum da ist (`doc/STROMTARIFE-UND-EINSPEISUNG-2026-11-25.md`).
