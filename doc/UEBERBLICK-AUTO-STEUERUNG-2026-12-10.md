# Überblick in der Auto-Steuerung (10.12.2026)

> **16.12.2026:** Überblick nach dem neuen Mockup ersetzt (Ringe, Kennzahlen, Verlauf Gesamt / Je Raum) – `doc/UEBERBLICK-HEIZUNG-2026-12-16.md`.

Anlass: „Es ist alles so unübersichtlich wie vorher.“ Mockup freigegeben („passt“).

## Was sich ändert – nur Darstellung

Tab **Auto-Steuerung** beginnt jetzt mit Abschnitt **1 Überblick** (`src/components/ki/UeberblickView.tsx`):

| Frage | Quelle |
|---|---|
| 1 Was hat der Strom gekostet? | `energie_tag` – Netzkosten, aufgeteilt nach Verbrauchsanteil Heizung / Warmwasser+Auto / Haus; € je Tag gegen Vorperiode |
| 2 Wohin geht der Heizstrom – was hilft? | `raum_verlauf` (SQL 66): Anteil, € = Heizkosten × Anteil, „Gebäude“-Hinweis, „1 °C weniger ≈ € im Monat“ (W/K × 24 h × 30 × Netzpreis), letzte genehmigte KI-Änderung je Raum mit Wirkung (`wirkungText`) |
| 3 Nutzt die Steuerung die Sonne? | `energie_tag` – (PV − Einspeisung) / PV, Batterie voll an Sonnentagen (≥ 15 kWh PV, SoC ≥ 95 %) |
| 4 Zu entscheiden | `useKiVorschlaege` – dieselben Karten wie in „Wo stehen wir?“ (`VorschlagKarte` exportiert), Zusammenfassung der Wirkungsurteile der letzten 30 Tage |

Darunter unverändert, standardmäßig zugeklappt: 2 Wo stehen wir?, 3 Verlauf und Wirkung, 4 Steuerung, 5 Plan.
`Klappabschnitt` hat dafür `standardZu`; die Abschnitte haben neue ids (`…-2`), damit der gemerkte Zustand „offen“ nicht greift.

## Nicht geändert

Steuerung, Planer, KI-Tagesanalyse, Haiku, Wirkungsmessung, Datenbank – keine Änderung. Kein neues SQL.
Zugeklappte Abschnitte werden nicht gerendert, laden also auch keine Daten.
