# FIX: Eine Wirkungsmessung statt drei + Heizstrom je Raum im Verlauf (10.12.2026)

## Anlass

Uli (10.12.2026): „Ich verstehe nicht, warum die KI nicht besser wird, und warum die Batterie-Grenze ständig auf und ab
gestellt werden soll.“ – „Was ist jetzt die Lösung, die endlich Sinn macht?“

## Befund (Nachrechnung mit den Daten 02.11.–09.12.2026)

1. **Die Batterie-Grenze kann den Netzbezug kaum ändern.** In 38 Tagen: Netz 1.505 kWh, PV 685 kWh, davon nur 15 kWh
   eingespeist (2 %), Batterieverlust 14 kWh (Wirkungsgrad 95,5 %). An Sonnentagen ist die Batterie bis Sonnenuntergang
   voll, jeden Morgen leer. Bei festem Tarif gilt Netz ≈ Verbrauch − PV; die Grenze verschiebt nur den Zeitpunkt.
   Stündliche Simulation (Fronius-Logik), 5 kWh/Tag Sonne in den Estrich statt in die Batterie: −2 kWh in 38 Tagen,
   wenn der Estrich verlustfrei speichert, +12 / +26 kWh bei 90 / 80 %. Der Batterie-Vorschlag (21 Uhr) rechnete den
   „Nachtbedarf“ aus dem Batterie-Verlust der Nacht – der hängt davon ab, wie voll die Batterie abends war (Kreisrechnung),
   deshalb sprang er zwischen 80/85/90 %.
2. **Die Wirkung wurde an drei Stellen verschieden gemessen** (App-Tabelle: 3 Tage Netz; Tagesanalyse: 3 Tage Tagesnote,
   bei Spar-Werten kWh je Heizgradtag; Wochenvergleich: 7 Tage Netz+Batterie je Heizgradtag) – plus „Haben frühere
   Vorschläge geholfen?“ in „Wo stehen wir?“. Alle maßen vor allem Wetter und Auto/Warmwasser. Beispiel Nr. 36 (80→90 %,
   „schlechter“): Heizung 31 → 61 kWh/Tag, PV 25 → 11 kWh – Nebel, nicht die Grenze.
3. **„kWh je Heizgradtag“ passt nicht zu diesem Haus.** Heizstrom je Tag gegen Heizgradtage: R² = 0,01; gegen Sonne:
   ≈ −0,6 kWh Heizung je kWh PV (Südfenster). Das Maß korreliert selbst mit PV (r = −0,5) und mit Heizgradtagen (r = −0,6).
4. **Auf Hausebene ist eine einzelne Änderung nicht messbar**: Heizstrom schwankt ±11 kWh/Tag ohne Änderung; über 7 Tage
   müsste eine Änderung > ~25 % bewirken. Je Raum geht es teils (Wirtschaftsraum ±6 %, Bad Uli ±8 %, andere ±21–35 %).
5. **Neu gemessen: keine der 43 genehmigten Änderungen seit 01.11. ist sauber messbar** – 21 ohne Raumdaten (werden nach
   ~14 Tagen gelöscht), 19 überlagert von anderen Änderungen im selben Zeitraum, 3 zu früh. Es wurde zu viel gleichzeitig
   geändert.
6. **Wohin der Heizstrom geht** (26.11.–09.12.): Wohnzimmer 36 %, Wirtschaftsraum 26 %. Beide verlieren je °C 3–4× so viel
   wie die anderen Räume (27,6 und 20,9 W/K gegen Median 4,0) – Uli: Wirtschaftsraum ~4 m hoch, Carport darüber; Wohnzimmer
   offen bis unters Dach. Das ist das Gebäude, nicht die Steuerung. Die KI konnte nur „Min senken“ vorschlagen (abgelehnt).

## Sofort (10.12.2026, mit Ulis Freigabe, nur Einstellungen)

- `heating_settings.battery_soc_suggestion_enabled = false` – 21-Uhr-Batterie-Empfehlung aus.
- `ai_parameter_whitelist.heating_min_battery_soc.enabled = false` – Haiku schlägt die Grenze nicht mehr vor.
  `battery-soc-decision` liest die Grenzen ohne `enabled`-Filter, Ändern von Hand geht weiter.
- Grenze bleibt 85 % (am Morgen übernommen; laut Nachrechnung bedeutungslos gegenüber 90 %).

## Änderung (dieser PR)

| Teil | Vorher | Nachher |
|---|---|---|
| SQL 66 `raum_tag` | Raumwerte nur ~14 Tage | Heizstrom/Temperaturen je Raum und Tag dauerhaft, nachts gesichert (02:41 Wien, letzte 3 Tage), Nachtrag ab 26.11. |
| SQL 66 `raum_verlauf(von, bis)` | – | je Raum: kWh, Anteil, Wert zum Netzpreis, Wärmebedarf je °C (W/K), Kennzeichen „Gebäude“ (> 2× Median), Tage unter Min |
| SQL 66 `ki_wirkung(id)` | drei Rechnungen | **eine** Messung: 7 Tage vorher/nachher, beim Raum bzw. Haus, Sonne herausgerechnet (aus den Tagen vorher gelernt), Unsicherheit 2σ; Urteil weniger / mehr / nicht messbar / nicht trennbar / zu früh; Batterie-Grenze zählt nicht als Überlagerung |
| SQL 66 `ki_wirkung_aktualisieren()` | – | schreibt `ki_vorschlaege.wirkung` (version 2) nachts, bis das Urteil fest ist |
| SQL 66 Wochenvergleich, Bilanz | eigene Wirkungsrechnung (Netz+Batterie je HGT), Raum-Tage im JSON | nutzen `ki_wirkung`; Raum-Tage stehen in `raum_tag`; Bilanz zählt weniger/mehr/nicht messbar |
| `ki-tagesanalyse` | 3-Tage-Bericht über Tagesnote, Rücknahme bei „schlechter“ | entfällt; Rücknahme nur, wenn die 7-Tage-Messung belegt: Spar-Änderung brachte **mehr** Strom oder Min deutlich öfter verfehlt |
| `haiku.ts` | Haiku bekam 3-Tage- und Wochenurteil, „kWh je Heizgradtag“ | bekommt die neue Messung, Hinweis Sonne statt Heizgradtage, gemessen ~4 % je °C, „eine Änderung zur Zeit“ |
| App Verlauf | nur Haus | neuer Abschnitt **Räume** (Zeitraum Tag/Woche/Monat/Jahr, Vergleich je Tag), Wirkungstabelle zeigt die neue Messung |
| App „Wo stehen wir?“, Haiku-Karte | eigene Urteile | dieselbe Anzeige über `wirkungText.ts` |

## Nebenwirkungen geprüft (Regel 08.11.2026)

1. **Wer liest/schreibt dieselben Daten**
   - `ki_vorschlaege.wirkung`: schreibt bisher `ki-tagesanalyse` (entfernt), neu nur `ki_wirkung_aktualisieren`. Leser:
     OptimierungView, VerlaufView/VerlaufAnsicht, haiku.ts, Rücknahme in ki-tagesanalyse, `ki_haiku_bilanz` – alle angepasst.
     Alte Einträge (ohne `version` 2) zeigt die App als „alte Messung“; Haiku bekommt sie nicht.
   - `wirkung_woche`: schreibt nur noch der Wochenvergleich (Kopie von `wirkung`), kein Leser mehr außer Historie.
   - `ki_wochen_vergleich.daten.raum_tage`: wird nicht mehr geschrieben; kein Leser (geprüft).
   - `battery_soc_suggestion_enabled`: einziger Leser `ai-parameter-advisor` (bricht mit `suggestion_disabled` ab);
     Schalter in Einstellungen › Haus bleibt.
2. **Verhalten über Zeit**: Nachtlauf 02:41 Wien, keine Kollision (Minute frei, `energie-verlauf` :07 hat `energie_tag`
   des Vortags fertig, Löschen der Rohdaten 03:30 UTC erst nach ~14 Tagen). Fällt ein Lauf aus, holt der nächste die
   letzten 3 Tage nach. Unvollständige Tage (< 200 Messwerte je Raum) werden nicht gespeichert. Ein Urteil wird jede Nacht
   neu gerechnet, bis 7 Tage danach vorbei sind (`final`), dann nicht mehr.
3. **Echte Daten**: im Prüf-Schema (danach gelöscht) gegen die Daten gerechnet – 168 Raum-Tage gesichert (12 Räume ×
   26.11.–09.12.), `raum_verlauf` trifft die Handrechnung (Wohnzimmer 27,6 W/K, Wirtschaftsraum 20,9 W/K); Wirkung aller
   43 Änderungen: 21 nicht messbar (keine Raumdaten), 19 nicht trennbar, 3 zu früh. Zwei Fehler dabei gefunden und
   behoben (ältere Änderungen fälschlich „zu früh“; Prozentwerte bei Räumen ohne Heizung).
4. **Supabase-Last**: 1 Nachtlauf (3 Tage × 12 Räume aus `room_temperature_samples`, ~10.000 Zeilen gelesen, 36 Zeilen
   geschrieben) + bis zu ~20 Wirkungs-Updates. Der Wochenvergleich liest `ki_raum_energie` nicht mehr je Woche.
5. **Prüfungen**: `deno check` ki-tagesanalyse ok; `tsc` – keine Fehler in geänderten Dateien (5 alte Fehler in
   usePvAccuracy.ts/useRooms.ts unverändert); `vite build` ok; Verlauf-Ansicht mit Beispieldaten gerendert.

## Einspielen

1. SQL `supabase/SQL/66_raum_tag_und_wirkung.sql` im SQL-Editor ausführen (sichert ab 20.11. was da ist, misst alle
   Änderungen seit 01.11. neu).
2. PR mergen → Vercel (App) und GitHub-Workflow (Edge Functions) deployen automatisch.
3. Prüfen: `select count(*), min(tag), max(tag) from raum_tag;` → ab 26.11.; App › KI › Verlauf › Monat: Abschnitt „Räume“.

## Offen

- Wochen-Kennzahl im Wochenvergleich ist noch „Netz+Batterie je Heizgradtag“ (wetterabhängig, siehe Befund 3) – nach
  einigen Wochen mit `raum_tag` auf sonnenbereinigten Heizstrom umstellen.
- „KI steuert“ ehrlich prüfen: Wochen im Wechsel Regeln / KI, gemessen mit dieser Messung (Modus schaltet nur Uli).
- Wirtschaftsraum: Decke zum Carport prüfen (Wärmebild); Wohnzimmer: Deckenventilator an Kamintagen – Wirkung danach im
  Verlauf ablesen.
