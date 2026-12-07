# FIX: Planer rechnet mit gemessener übriger Last (Warmwasser, Auto, Sauna) statt fester Grundlast (07.12.2026)

## Anlass

Uli (07.12.2026): „Bei der KI-Steuerung wird immer angegeben, dass sie noch nicht so weit ist … wenn die KI nicht besser
ist als das Regelmodell, muss doch was falsch sein.“

Befund beim Durchgehen aller Aussagen in der App:

| Stelle | Aussage | stimmt? |
|---|---|---|
| Wo stehen wir › KI gegen tatsächliche Steuerung | „4 Tage in Folge war die KI mindestens gleich gut – es fehlt noch ein Sonnentag“, KI ≈ ⅓ weniger Netz | **nein** – Rechenfehler (unten) |
| Plan-Prüfung (KI › Hinweise) | „Plan passt nicht – Regel-Steuerung übernimmt“ (5× am 07.12.) | inhaltlich ja, Wortlaut irreführend im Modus „KI rechnet mit“ (offen, Punkt 2) |
| Freigabe „Sonnentag fehlt“ | seit 16.11. kein Sonnentag | Definition (Überschuss reicht für Normal in allen Räumen) ist im Winter nie erfüllt (offen, Punkt 3) |
| Lernt das Modell dazu? | 12 von 12 Räumen besser als „bleibt gleich“ | ja – die Raumtemperaturen trifft das Modell (~0,2 °C) |

## Ursache

Der Planer rechnete in jeder Viertelstunde mit **fester Grundlast** (`heizplaner_daten.grundlast`, zuletzt 352 W).
Warmwasser (Smartfox, mit PV-Überschuss), Auto (Wallbox) und Sauna kannte er nicht. PV, die diese bekamen, hielt er für
frei. In der Gegenrechnung „speiste die echte Steuerung ein“, was in Wirklichkeit Warmwasser/Auto bekamen – und die KI
„sparte“ genau diese Menge, indem sie sie in die Heizung lenkte.

Nachgerechnet je Viertelstunde (gemessener Verbrauch − Heizung der Thermostate = übrige Last):

| Tag | PV kWh | PV, die das Modell fälschlich für frei hielt | Einspeisung laut Modell | Einspeisung gemessen | KI-Vorsprung bisher | ohne den Fehler (Schätzung) |
|---|---|---|---|---|---|---|
| 06.12. | 24,4 | 7,2 | 7,1 | 0,3 | 5,3 | ≈ −1,8 |
| 05.12. | 24,9 | 5,8 | 4,3 | 0,5 | 9,0 | ≈ +4,7 |
| 04.12. | 25,1 | 6,9 | 7,1 | 0,7 | 11,9 | ≈ +4,8 |
| 03.12. | 25,0 | 6,6 | 5,6 | 0,6 | 5,4 | ≈ −0,2 |
| 02.12. | 25,4 | 6,9 | 6,5 | 0,6 | 8,5 | ≈ +2,0 |
| 24.11. | 34,7 | 13,4 | 13,9 | 2,5 | 6,1 | ≈ −7,8 |
| trübe Tage | 1–14 | ≈ 0 | 0 | 0 | −1,8 … +1,3 | unverändert |

„Fälschlich frei“ und „Einspeisung laut Modell“ stimmen fast auf die kWh überein → Ursache bestätigt.
Die Werte „bisher“ sind die Stände von `heizplan_vergleich` vor dem Neurechnen (hier festgehalten, weil sie überschrieben werden).

Nebenbefund: 16.–22.11.2026 zeigen die Raumdaten 0 kWh Heizung (Heiz-Kennung fehlt) – die Gegenrechnung dieser Tage ist
nicht aussagekräftig.

Das stand schon in `doc/SCHNITTSTELLEN-HAUS-VENEDIGER.md` §4 („Für den 24-h-Plan fehlt die Vorhersage“) – und die
Wallbox-Leistung wird seit 14.11.2026 gemessen (`energy_readings.auto_w`, SQL 43), kam aber nie im Planer an.

## Vorgabe (Uli, 07.12.2026)

Warmwasser und Auto laden mit Überschuss (Smartfox). Reicht er nicht, schaltet Uli von Hand auf Netz. Wir haben keinen
Zugriff auf den Smartfox – das System weiß nicht, was dort eingestellt ist. Was ins Auto geht, wissen wir aus dem
Wallbox-Manager.

## Lösung

1. **Übrige Last je Viertelstunde** (`rechnen.ts › uebrigeLast`): gemessener Verbrauch − Σ (Heizanteil × Raumleistung),
   nie unter der Grundlast. Enthält Haus, Warmwasser, Sauna und Auto.
2. **Gegenrechnung** (`vergleichBasis`): rechnet mit dieser gemessenen Last statt fester Grundlast – für „tatsächlich“,
   KI, HiGHS und EMHASS gleich (alle nehmen `slots[i].base`).
3. **Plan für die nächsten 24 h** (`lastVorhersage`):
   - Warmwasser/Sauna/Haus: übliche Last je Stunde = **unterer Median** der letzten Wochen **ohne Auto**
     (`lerneLastProfil`, nachts mit `pv_lernen` gelernt, gespeichert in `system_settings.planer_pv_modell.last`);
     in der ersten Stunde übergehend von der gerade gemessenen Last.
   - Auto: gerade gemessene Ladeleistung (Wallbox-Backend) für die nächste Stunde, danach 0 – es lädt unregelmäßig
     (Smartfox mit Überschuss oder von Hand).
   - **Keine zusätzliche Warmwasser-Reserve** (`doc/memory/hotwater-smartfox-autonomous.md`): Es wird nur mit
     Gemessenem bzw. dem gemessenen Üblichen gerechnet; unterer Median, damit keine versteckte Reserve entsteht.
4. **SQL 65:** `heizplaner_daten.energie15` bekommt das 6. Feld `auto` (aus `energy_readings.auto_w`).
   Ohne SQL 65 läuft der Code weiter (Auto = 0, das Profil enthält dann das Auto mit).
5. Sonnentag (Regel-Rahmen im Planer) rechnet die Rest-PV jetzt ebenfalls mit der übrigen Last je Slot.

Nicht geändert: `pv-automation` (Regel-Steuerung) – sie arbeitet mit der gemessenen Einspeisung, in der Warmwasser und
Auto schon enthalten sind.

## Nebenwirkungen (Regel 08.11.2026)

- **Wer liest/schreibt dieselben Daten:** `planer_pv_modell` wird nur von `pv_lernen` geschrieben; `coef` bleibt gleich,
  `last` kommt dazu. Leser: `planAus` (`d.pv_modell.coef`) – unverändert. `heizplaner_daten` liefert den ganzen Eintrag.
  `energie15[5]` ist neu; alle bisherigen Leser nutzen nur [0]–[4].
- **Plan-Prüfung** (`pruefung.ts`): zählt „ohne PV“ jetzt mit der übrigen Last → Slots, in denen Warmwasser/Auto die PV
  bekommen, gelten richtig als „ohne PV“. Es kann mehr Hinweise „heizt ohne Sonne“ geben, wenn der Plan dort heizt.
- **Über Zeit:** Das Profil gibt es erst nach dem nächsten nächtlichen `pv_lernen` (~02:00). Bis dahin: Grundlast +
  gerade gemessene Last in der ersten Stunde.
- **Supabase-Last:** keine zusätzlichen Abfragen (dieselben Daten, ein Feld mehr in energie15).
- **Gegenrechnung:** „Netz tatsächlich“ enthält jetzt auch Warmwasser/Auto aus dem Netz und liegt näher am gemessenen Netz;
  Zahlen vor und nach dem 07.12. sind nur nach Neurechnen vergleichbar (siehe Einspielen 4).

## Prüfung

- Typprüfung `deno check` für `rechnen.ts`, `emhass.ts`, `highs.ts`: ok.
- Test mit nachgebautem 06.12. (Auto 08–10 Uhr 11 kW, Warmwasser 12:30–14 Uhr 3 kW, Wohnzimmer heizt nachts):
  übrige Last 09:00 = 11 350 W, 13:00 = 3 350 W, 03:00 (Heizung) = 352 W; Plan um 08:30 mit ladendem Auto: erste Stunde
  11 352 W, danach Profil.

## Einspielen

1. SQL 65 im SQL-Editor ausführen. Prüfen: `select jsonb_array_length((heizplaner_daten(1)->'energie15')->0);` → 6.
2. PR mergen.
3. Deploy läuft nach dem Mergen automatisch (`.github/workflows/deploy-functions.yml`).
4. Lastprofil lernen und Gegenrechnung der letzten Tage neu: `heizplaner` mit `{"aktion":"pv_lernen"}`, danach
   `{"aktion":"vergleich","tag":"2026-12-0X"}` für 23.11.–06.12. (Claude kann das nach dem Deploy ausführen).
5. Ergebnis mit der Tabelle oben vergleichen (Spalte „ohne den Fehler“).

## Offen

2. Wortlaut Plan-Prüfung im Modus „KI rechnet mit“ („Regel-Steuerung übernimmt“ → „KI-Plan passt nicht zu den Messwerten“).
3. Freigabe „Sonnentag“ an echter Sonne festmachen statt an der Heizregel-Definition.
4. Heiz-Kennung 16.–22.11.2026 fehlt – Ursache prüfen.
