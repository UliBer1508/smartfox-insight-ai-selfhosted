# Überblick im evcc-Stil (16.12.2026)

Anlass: Uli: „evcc hat sehr schöne einfache Darstellungen, warum sind unsere so kompliziert?“ –
Vorlage: evcc-Seite „Energie“ (zwei Ringe, vier Kennzahlen, Balken Erzeugung/Verbrauch).
Mockup: Claude-Design-Canvas „Heizung Venediger – Energie-Übersicht im evcc-Stil“.
Entscheidung Uli (16.12.2026): **den „Überblick“ in der Auto-Steuerung ersetzen.**

## Was sich ändert – nur Darstellung

`src/components/ki/UeberblickView.tsx` (Auto-Steuerung › 1 Überblick):

| vorher (10.12.2026) | jetzt |
|---|---|
| 1 Was hat der Strom gekostet? (Betrag + Kostenbalken) | **1 Energie**: Ring „Wohin ging die Sonne?“, Ring „Woher kam der Strom?“, vier Kennzahlen, Kostenbalken, Balken je Tag/Monat |
| 2 Wohin geht der Heizstrom – was hilft? | unverändert (jetzt 2) |
| 3 Nutzt die Steuerung die Sonne? | im Ring „Wohin ging die Sonne?“ (Anteil direkt + Batterie = genutzt), Satz „Batterie an x von y Sonnentagen voll“ darunter |
| 4 Zu entscheiden | unverändert (jetzt 3, volle Breite) |

Zeitraum Woche / Monat / Jahr, Vergleich mit Vorperiode und Fazit-Satz bleiben wie bisher.

### Rechnung (alles aus `energie_tag`, gemessen, nichts geschätzt)

| Anzeige | Formel |
|---|---|
| Sonne: direkt im Haus | PV − Einspeisung − Batterie laden |
| Sonne: Batterie geladen | `batt_laden_kwh` |
| Sonne: Einspeisung | `einspeisung_kwh` |
| Strom: aus Sonne | Verbrauch − Netz − Batterie entladen |
| Strom: Batterie | `batt_entladen_kwh` |
| Strom: Netz | `netz_kwh` |
| Sonnenanteil | (Verbrauch − Netz) / Verbrauch |
| Gespart | (Verbrauch − Netz) × Mittel `bezug_ct`; darunter „effektiver Preis statt Netzpreis“ = Netzkosten / Verbrauch |
| Netzkosten | `netz_kosten_eur`, € am Tag gegen Vorperiode (wie bisher) |
| Zu entscheiden | Anzahl offener KI-Vorschläge (`useKiVorschlaege`, ohne Hinweise) |
| Balken | Woche/Monat je Tag, Jahr je Monat; Sonne nach oben (direkt/Batterie/Einspeisung), Verbrauch nach unten (Sonne/Batterie/Netz); Nulllinie im Verhältnis der Maxima |

Werte < 0 (Rundung, Batterie-Verluste) werden auf 0 gesetzt.

**Bewusst nicht** „Woher kam der Heizstrom?“: Die Herkunft (PV/Batterie/Netz) ist je Verbraucher nicht gemessen;
der Ring zeigt das ganze Haus wie evcc. Der Heizanteil steht darunter („Davon Heizung x %“), die Kosten je
Verbraucher im Kostenbalken (nach Verbrauchsanteil, wie seit 10.12.).

Farben aus dem Venediger-Theme: Sonne `--success`, Batterie `--primary`, Einspeisung `--accent`, Netz `--energy-import`.

## Nebenwirkungen geprüft

1. **Wer liest/schreibt dieselben Daten?** Nur lesend: `energie_tag` (zusätzliche Spalten `batt_laden_kwh`,
   `batt_entladen_kwh`, `bezug_ct`, vorhanden – geprüft 16.12.2026). Keine Schreibzugriffe, kein SQL, keine Edge Function.
2. **Verhalten über Zeit:** laufender Zeitraum endet wie bisher gestern; leerer Zeitraum → Hinweis statt Ringe;
   Ringe ohne Werte zeigen nur den grauen Kreis.
3. **Mit echten Daten nachgerechnet (Dezember 1.–16.):** PV 212 kWh → 49 % direkt, 50 % Batterie, 1 % Einspeisung;
   Verbrauch 992 kWh → 9 % Sonne, 10 % Batterie, 81 % Netz; Sonnenanteil 19 %; Netzkosten 240 €.
4. **Umstellung:** nur Frontend (Vercel nach Merge), kein Deploy auf dem Österreich-PC.

## Offen

- Ansicht **Tag** (Stundenbalken wie evcc) fehlt: `energie_tag` hat Tageswerte; Stunden gäbe es aus
  `energy_readings` (nur 7 Tage) über `lib/dayAnalysis` – bei Bedarf als nächster Schritt.
- Strompreis: `bezug_ct` ist noch 29,94 ct; Preisfix (~21,54 ct) erst nach schriftlicher Bestätigung eintragen
  (`doc/STROMTARIFE-UND-EINSPEISUNG-2026-11-25.md`). „Gespart“ und Kosten folgen dann automatisch.
