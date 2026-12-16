# Überblick: Heizung auf einen Blick (16.12.2026)

Anlass: Uli: „evcc hat sehr schöne einfache Darstellungen, warum sind unsere so kompliziert?“ –
Vorlage für den **Aufbau**: evcc-Seite „Energie“ (zwei Ringe, vier Kennzahlen, Balken).
Uli dazu: „Wir sind hier nicht in evcc, sondern Heizung Venediger“ → der **Inhalt** ist die Heizung, nicht das ganze Haus.
Entscheidung Uli (16.12.2026): **den „Überblick“ in der Auto-Steuerung ersetzen.**

## Was sich ändert – nur Darstellung

`src/components/ki/UeberblickView.tsx` (Auto-Steuerung › 1 Überblick):

| vorher (10.12.2026) | jetzt |
|---|---|
| 1 Was hat der Strom gekostet? (Betrag + Kostenbalken nach Verbrauchsanteil) | **1 Heizung**: Ring „Wohin ging die Sonne?“, Ring „Woher kam der Heizstrom?“, vier Kennzahlen zur Heizung, Netzkosten Heizung/Rest, Balken je Tag/Monat |
| 2 Wohin geht der Heizstrom – was hilft? | unverändert (jetzt 2); Kosten je Raum jetzt aus den gemessenen Heizkosten (vorher Verbrauchsanteil) |
| 3 Nutzt die Steuerung die Sonne? | im Ring „Wohin ging die Sonne?“, Satz „Batterie an x von y Sonnentagen voll“ darunter |
| 4 Zu entscheiden | unverändert (jetzt 3, volle Breite) |

Zeitraum Woche / Monat / Jahr und Vergleich mit der Vorperiode bleiben. Der Fazit-Satz nennt jetzt Heizstrom,
Netzanteil und Netzkosten der Heizung.

### Rechnung – alles gemessen, nichts geschätzt

Heizstrom nach Quelle wie in „Wo stehen wir?“ seit 22.11.2026 (SQL 50, Uli: „Da wir von den Thermostaten
Heizzeit und Heizstrom wissen …“): `tages_bewertung.heiz_pv_kwh / heiz_batt_kwh / heiz_netz_kwh`
(Thermostat „heizt“ × Raumleistung, je Stunde auf Sonne/Batterie/Netz verteilt, bewertet täglich 09:55).

| Anzeige | Formel |
|---|---|
| Sonne → Heizung | `heiz_pv_kwh` |
| Sonne → Batterie geladen | `energie_tag.batt_laden_kwh` |
| Sonne → Warmwasser, Auto, Haus | PV − Einspeisung − Batterie laden − `heiz_pv_kwh` |
| Sonne → Einspeisung | `energie_tag.einspeisung_kwh` |
| Heizstrom aus Sonne / Batterie / Netz | `heiz_pv_kwh` / `heiz_batt_kwh` / `heiz_netz_kwh` |
| Sonnenanteil Heizung | (Sonne + Batterie) / Heizstrom |
| Gespart durch PV | (Sonne + Batterie) × `bezug_ct` des Tages |
| Heizkosten Netz | `heiz_netz_kwh` × `bezug_ct` des Tages; € je bewertetem Tag gegen Vorperiode |
| Netzkosten Heizung / Rest | Heizkosten Netz / Netzkosten gesamt − Heizkosten (Warmwasser, Auto, Sauna, Haus) |
| Zu entscheiden | Anzahl offener KI-Vorschläge (ohne Hinweise) |
| Balken | Woche/Monat je Tag, Jahr je Monat; Sonne ↑ (Heizung, Batterie, übrige, Einspeisung), Heizstrom ↓ (Sonne, Batterie, Netz) |

Tage ohne Bewertung (heute, gestern vor 09:55) zählen beim Heizstrom nicht mit; die Karte sagt, wie viele fehlen.
Werte < 0 werden auf 0 gesetzt.

Farben aus dem Venediger-Theme: Sonne `--success`, Batterie `--primary`, übrige Verbraucher `--energy-neutral`,
Einspeisung `--accent`, Netz `--energy-import`.

## Nebenwirkungen geprüft

1. **Wer liest/schreibt dieselben Daten?** Nur lesend: `energie_tag` und `tages_bewertung` (RLS „Authenticated read“,
   wird schon im Protokoll-Tab gelesen). Keine Schreibzugriffe, kein SQL, keine Edge Function.
2. **Verhalten über Zeit:** laufender Zeitraum endet wie bisher gestern; gestern vor 09:55 noch ohne Heizstrom →
   Hinweis „1 Tag noch nicht bewertet“, Sonne-Ring trotzdem; Zeitraum vor dem 26.10.2026 → Hinweis statt Heizstrom-Ring.
3. **Mit echten Daten nachgerechnet (Dezember 1.–15.):** Sonne 212 kWh → Heizung 53, Batterie 105, übrige 50,
   Einspeisung 3. Heizstrom 839 kWh → Sonne 6 %, Batterie 8 %, Netz 85 %. Sonnenanteil Heizung 15 %,
   Heizkosten Netz 214,45 € von 231,43 € Netzkosten, gespart 36,63 €.
4. **Umstellung:** nur Frontend (Vercel nach Merge), kein Deploy auf dem Österreich-PC.

## Aufgefallen (nicht geändert)

**Zwei Heizstrom-Zahlen:** `energie_tag.heizung_kwh` und `tages_bewertung.heizung_kwh` weichen um rund 5–10 % ab
(z. B. 15.12.: 61,5 gegen 68,4 kWh); an einzelnen Tagen ist `heiz_netz_kwh` größer als der ganze Netzbezug
(11.12.: 65,9 gegen 62,6 kWh). Der Überblick nimmt – wie „Wo stehen wir?“ – `tages_bewertung`; der Kostenbalken
begrenzt die Heizkosten auf die Netzkosten. Ursache klären, bevor eine der beiden Zahlen abgelöst wird.

## Offen

- Ansicht **Tag** mit Stundenbalken (wie evcc) – aus `energie_stunde` möglich, bei Bedarf als nächster Schritt.
- Strompreis: `bezug_ct` ist noch 29,94 ct; Preisfix (~21,54 ct) erst nach schriftlicher Bestätigung eintragen
  (`doc/STROMTARIFE-UND-EINSPEISUNG-2026-11-25.md`). Kosten und „Gespart“ folgen dann automatisch.
