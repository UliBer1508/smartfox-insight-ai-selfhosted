# Haiku v3: Haiku verbessert die Planung – mit Wochenvergleich (04.12.2026)

**Auftrag Uli (04.12.2026):** „Wer hat das bestimmt, dass er nur 3 Werte vorschlagen darf? Du hattest die Aufgabe, mit
Haiku eine KI mit Intelligenz einzubauen, die unsere Planung verbessern soll.“ – „Bei mehreren Vorschlägen pro Tag
aufpassen, dass wir die kostenlose Kapazität von Supabase nicht wieder überschreiten. Dokumentiere die Änderungen und
stelle fest, ob sie wirklich Verbesserungen erbringen. Einmal pro Woche vergleichen.“ – „Ich will nichts einstellen
außer Min, Normal und PV-Max. Ich erwarte, dass Haiku alles analysiert und Änderungen vorschlägt.“ Auf Rückfrage:
Haiku darf auch Min/Normal/PV-Max vorschlagen; Batterie-Grenze, Min-Deckel, Nachtzeiten usw. ebenfalls – „nur vorschlagen“.

**Baut auf:** `KONZEPT-KI-HAIKU-2026-11-26.md` (v1), `FIX-HAIKU-V2-BELEGUNG-2026-12-01.md` (v2), `FIX-DISK-IO-2026-12-01.md`
**Dateien:** `supabase/SQL/64_haiku_v3_wochenvergleich.sql`, `supabase/functions/ki-tagesanalyse/haiku.ts`,
`supabase/functions/ki-tagesanalyse/index.ts`, `src/hooks/useKiVorschlaege.ts`, `src/components/ki/ZuEntscheiden.tsx`,
`src/components/ki/HaikuSchalter.tsx`, `src/lib/analysisFindings.ts`, `src/components/protokoll/ProtokollTab.tsx`

---

## 1. Befund: Warum Haiku v2 nichts verbessert hat

| | 26.11.–03.12.2026 (7 Läufe) |
|---|---|
| Vorschläge | **0** |
| Hinweise | 13 – davon Toilette Eingang 5×, Wohnzimmer Abwesenheit 3× (obwohl `rooms.zweck` sagt: kein Befund, Kamin), Wohnzimmer Sonne 3× |
| Kosten | 0,02 $ |

Ursache war die Vorgabe, nicht Haiku: Claude hatte im Konzept vom 26.11. die Whitelist aus dem KI-Vorschläge-Konzept
übernommen – Haiku durfte nur **Min je Raum**, **Heizleistung ohne Sonne** und **Raumleistung** vorschlagen, höchstens
einen Vorschlag am Tag. Min senken scheidet meist aus (Grundsatz „nicht auskühlen“, Zweck je Raum), und was die festen
Regeln schon vorschlagen, wird verworfen. Was Haiku tatsächlich fand (Abwesenheit, Fühler, PV-Max, Nacht), lag außerhalb
dieser drei Werte → nur Hinweise, jeden Tag dieselben. Auch nach Ulis Auftrag vom 01.12. („Haiku hat seinen Job zu
machen“) blieb die Liste in v2 gleich. Das war ein Fehler von Claude.

## 2. Was sich ändert

### 2.1 Haiku ist für alle Steuerwerte zuständig (SQL 64, Whitelist Stufe „suggest“ = nur Vorschlag)

| Wert | je | Grenzen (Whitelist + Abhängigkeit) | größter Schritt |
|---|---|---|---|
| Min | Raum | Normal − 2 … Normal; nie senken, wenn der Zweck es verbietet | 1 °C |
| Normal | Raum | 18–23 °C, zwischen Min und PV-Max | 1 °C |
| PV-Max | Raum | 19–26 °C, Normal … Normal + 4 | 2 °C |
| Priorität | Raum | 1–12, Tausch mit dem Nachbarn | 1 Platz |
| Heizleistung | Raum | 50–8000 W (nur bei klarer Messabweichung) | – |
| Höchstleistung ohne Sonne | Haus | 1000–6000 W | – |
| Planer sparsamer ↔ wärmer | Haus | 0,1–3 | 0,5 |
| PV: Heizen ab / Stoppen unter | Haus | 200–1500 W / 50–1000 W, Abstand ≥ 100 W | – |
| Mindest-Heizdauer je Raum | Haus | 5–60 min (heute 5) | – |
| Abschalten bei Ziel + | Haus | 0–1 °C | – |
| Nachts höchstens Ziel + | Haus | 0–0,5 °C | – |
| Vorlauf vor Min | Haus | 0–1 °C | – |
| Puffer bei voller Batterie | Haus | 0–1500 W | – |
| Vorlauf vor Rückkehr | Haus | 0–24 h | – |
| Wer heizt, behält Leistung höchstens | Haus | 0–480 min | – |
| Batterie-Grenze fürs Heizen | Haus | 40–90 % (Genehmigen über `battery-soc-decision`; die Empfehlung um 21:00 läuft daneben weiter) | 15 % |
| Batterie: Reserve über Nachtbedarf | Haus | 0–40 % | – |
| Batterie-Schutz: Notfall-Abstand / max. Notfall-Leistung | Haus | 0–5 °C / 0–10000 W | – |
| Batterie-Puffer an/aus, max. Zusatz | Haus | an/aus, 200–1500 W | – |
| Höchstleistung für Min (Regel-Steuerung) | Haus | 1000–12000 W (heute 6000, Ulis Entscheidung 14.11.) | – |
| Toleranz kurzer Netzbezug | Haus | 0–2000 W | – |
| Tolerant bei Wolken | Haus | an/aus | – |
| Mikro-Budget an/aus, Heizdauer, Pause | Haus | an/aus, 3–15 min, 10–120 min | – |
| Mindest-Pause je Raum | Haus | 5–60 min | – |
| Nachts früh abschalten | Haus | an/aus | – |
| Vorlauf Fußbodenheizung vor Nachtende | Haus | 0–3 h | – |
| Nacht ab / Nacht bis | Haus | 18:00–23:30 / 05:00–10:00 | 1 h |

**Bleibt bei Uli:** nur der Planer-Modus (Grundsatz 13.11.: den schaltet nur Uli). Uli stellt selbst nur Min, Normal und
PV-Max ein – auch dazu macht Haiku Vorschläge. Alles bleibt Vorschlag; geschrieben wird erst nach Ulis Ja.

Alle Grenzen prüft der Code (`pruefeVorschlag` in `haiku.ts`) und beim Genehmigen noch einmal die App
(`aktuelleGrenzen` in `useKiVorschlaege.ts`, mit den Raumwerten von jetzt). Haiku ändert nichts selbst.

### 2.2 Mehr als ein Vorschlag, aber gedeckelt
Je Tag höchstens **3 Wert-Vorschläge + 1 Regel-Idee + 3 Hinweise**. Je Wert und Raum nur einer; was die Regeln
schon vorschlagen, offen ist oder in den letzten 7 Tagen abgelehnt wurde, fällt weg.

### 2.3 Regel-Ideen
Reicht kein Wert, weil die Logik selbst nicht passt, schreibt Haiku eine **Regel-Idee** (`art = regel`, Kennzeichen
„Regel-Idee“ in KI › Zu entscheiden): welche Regel wie geändert werden soll, mit Zahlen. Bei „Ja, einbauen lassen“ wird
nichts geschrieben – die Idee steht in der Haiku-Karte unter „Genehmigt, noch nicht eingebaut“. Claude baut sie ein
(nach den üblichen Regeln: Nebenwirkungen prüfen, PR) und setzt `ki_vorschlaege.umgesetzt_at`; ab dann zählt der
Wochenvergleich. Eine abgelehnte Idee mit gleichem Thema kommt 14 Tage nicht wieder.

### 2.4 Keine Wiederholungen
Jeder Hinweis und Vorschlag trägt ein festes **Thema** (`belege.thema`, z. B. `toilette-fuehler`). Ein Thema, das in den
letzten 7 Tagen gemeldet wurde, wird als Hinweis nicht wieder geschrieben (`themenSeit`). Haiku bekommt die Liste
(`bekannte_themen`). Steckt hinter einer Beobachtung ein Wert, muss Haiku einen Vorschlag machen statt eines Hinweises.

### 2.5 Wochenvergleich – wirkt es wirklich? (SQL 64)
Jeden **Montag 10:30** (pg_cron `ki-wochenvergleich`, reines SQL, kein HTTP) rechnet `ki_wochen_vergleich_rechnen()`
die Woche Montag–Sonntag und schreibt eine Zeile in `ki_wochen_vergleich` plus einen Eintrag im Protokoll (Art „KI“):

1. **Woche gegen Vorwoche** und **gegen die Woche vor Haiku v3** (`system_settings.ki_haiku.v3_seit` = 05.12.2026,
   Ausgangswoche 28.11.–04.12.). Maß: **Heizstrom aus Netz + Batterie je Heizgradtag** (PV-Heizen ist gewollt und
   zählt nicht) und **Raum-Stunden unter Min**. Zahlen aus `optimierung_woche` – dieselben wie „Wo stehen wir?“.
   Urteil: *besser* (≥ 5 % weniger, Min nicht deutlich öfter verfehlt) · *wärmer* (≥ 5 % mehr, dafür Min deutlich
   seltener verfehlt) · *schlechter* · *gleich* · *unklar*.
2. **Jede genehmigte Änderung** (alle Quellen: Haiku, Regeln, Batterie, Leistungsmessung, eingebaute Regel-Ideen):
   7 Tage vorher gegen 7 Tage nachher, im ersten Wochenlauf nach 7 vollen Tagen. Raumwerte am Heizstrom dieses Raums
   je Heizgradtag und an den Tagen unter Min, Hauswerte/Regeln am Haus. Ergebnis in `ki_vorschlaege.wirkung_woche`.
   Liegt eine andere Änderung im selben Zeitraum, steht „überlagert“ dabei – dann ist die Wirkung nicht sauber
   zuzuordnen.
3. **Haiku-Bilanz der Woche:** Läufe, Kosten, Vorschläge, Regel-Ideen, Hinweise, genehmigt, abgelehnt.

Weil `room_temperature_samples` nur ~14 Tage bleiben, legt jeder Wochenlauf kWh und tiefste Temperatur je Raum und Tag
in `daten.raum_tage` ab (12 Räume × 7 Tage); der Vergleich „7 Tage vorher“ liest sie von dort.

Haiku bekommt die letzten 4 Wochenvergleiche als Daten (was wirkte, was nicht). Der 3-Tage-Wirkungsbericht in
`ki-tagesanalyse` bleibt als schnelle erste Rückmeldung; das Urteil, das zählt, ist das nach 7 Tagen.

### 2.6 App
- **KI › Zu entscheiden:** Regel-Ideen mit eigenen Knöpfen; Werte ohne Einheit und Zehntel-Grad werden richtig angezeigt;
  Raster je Wert; Priorität wird beim Genehmigen mit dem Nachbarn getauscht.
- **Haiku-Karte:** Bilanz mit Regel-Ideen und „wärmer“, letzter Wochenvergleich (alle 6 aufklappbar), genehmigte
  Regel-Ideen, die noch eingebaut werden müssen.
- **Analyse › Das Wichtigste:** der Übernehmen-Knopf für „PV: Heizen ab“ entfällt – sonst gäbe es zwei Wege für dieselbe
  Änderung, einen davon ohne Wirkungsbericht. Der Befund bleibt.
- **Protokoll:** neue Art „KI“ (Wochenvergleich, genehmigte Regel-Ideen).

## 3. Supabase-Kapazität (Free-Plan)

Anlass 01.12.: Disk-IO-Budget durch ständiges Schreiben (`rooms` 2 Mio. UPDATEs). Was v3 dazu beiträgt:

| | Menge | Bewertung |
|---|---|---|
| `ki_vorschlaege` (Haiku) | höchstens 7 kleine Zeilen am Tag (vorher 1–3) | ~0,5 MB im Jahr, keine Trigger |
| `ki_haiku_lauf` | 1 Zeile am Tag (wie bisher) | unverändert |
| `ki_wochen_vergleich` | 1 Zeile je Woche (~15–25 KB mit `raum_tage`) | ~1 MB im Jahr |
| UPDATE `ki_vorschlaege.wirkung_woche` | je genehmigter Änderung einmal | einige je Woche |
| Rechenzeit Wochenvergleich | 3× `optimierung_woche` (gemessen ~1,1 s) + `ki_raum_energie` (~0,5 s) | ~4 s je Woche |
| neue Zeitpläne | 1× pro Woche, reines SQL | kein Edge-Function-Aufruf |
| Edge-Function-Aufrufe | unverändert (Haiku läuft in `ki-tagesanalyse`) | – |
| Datenbank | 313 MB von 500 MB (04.12.) | +~1,5 MB im Jahr |

Anthropic: Datenpaket ~25–30 Tsd. Tokens je Lauf → ca. 0,003 $ am Tag, unter 0,10 $ im Monat.

## 4. Nebenwirkungen (geprüft 04.12.2026)

| Wer | Prüfung | Ergebnis |
|---|---|---|
| `ai_parameter_whitelist` | wer liest sie | `ki-tagesanalyse` (Regeln lesen nur `wait_min_temp`, `max_grid_heating_power_w`), `measure-room-power`, `battery-soc-decision`, App (Zu entscheiden, KI-Parameter-Seite, Analyse). `ai-parameter-advisor` schreibt seit SQL 21 keine allgemeinen Vorschläge mehr (letzte 14 Tage nur genehmigte `wait_min_temp`/`heating_power_w`) → neue Werte erzeugen keine fremden Vorschläge |
| Analyse › Das Wichtigste | `pv_surplus_threshold_on` war gesperrt, wäre jetzt freigegeben | Knopf entfernt (s. 2.6) |
| `AIAutopilotToggle` | zählt Stufe „auto“ | keine neue Zeile auf „auto“ |
| Genehmigen | Schreibweg | `applyParameterValue`: liest den aktuellen Wert, schreibt nur bei Gleichheit, nur die eine Spalte, Protokoll in `ai_parameter_decisions` – wie bisher |
| Priorität | doppelte Prioritäten | Tausch mit dem Raum, der die Ziel-Priorität hatte; Haiku höchstens 1 Platz |
| Wirkungsbericht 3 Tage | „Sparen“ = kleinerer Wert | gilt jetzt nur für Werte, bei denen kleiner wirklich weniger heizen heißt (`SPAR_WENN_KLEINER`); PV-Schwellen, Priorität, PV-Max über die Tagesnote |
| Infos des Tages | `index.ts` löscht Infos des Tages bei Wiederholung | Haiku löscht zusätzlich nur seine eigenen offenen Vorschläge/Regel-Ideen desselben Tages → keine Doppelten |
| `pv-automation`, Planer | lesen die Werte | unverändert; Werte ändern sich nur nach Ulis Ja |
| Wochenvergleich gegen echte Daten | Probelauf 04.12. mit temporären Tabellen (nichts geschrieben) | 16.–22.11.: 2,28 kWh je Heizgradtag (Vorwoche 1,99, +15 %), Raum-Stunden unter Min 11 statt 224 → **wärmer**; 23.–29.11.: 2,14 (−6 %) → **besser**. Änderungen vor dem 20.11. „unklar“ (Raumdaten reichen nicht so weit zurück) |
| Prüfungen im Code | Probelauf `pruefeVorschlag` | Normal auf Min begrenzt, PV-Max-Schritt 2 °C, Wirtschaftsraum Min senken verworfen (Zweck), PV-Schwellen-Abstand, < 3 Tage verworfen, abgelehnte Regel-Idee gesperrt; Nacht bis 08:00 → 07:00 (Schritt 1 h), Mikro-Budget an → aus, Batterie 80 → 65 % (Schritt 15 %) |
| an/aus und Uhrzeiten | Genehmigen | App wandelt 1/0 in an/aus und 21,5 in „21:30“, Vergleich mit dem aktuellen Wert wie bisher (`sameValue`) |
| Batterie-Grenze | zwei Quellen | Haiku-Vorschlag und 21-Uhr-Empfehlung können beide kommen; Genehmigen schreibt bei beiden nur `battery-soc-decision`, ein offener Vorschlag sperrt den anderen nicht – Uli sieht beide nebeneinander |

## 5. Prüfplan – bringt Haiku etwas?

Nach **4 Wochenvergleichen mit Haiku v3** (bis ca. 05.01.2027):

| Frage | Woran |
|---|---|
| Macht Haiku brauchbare Vorschläge? | genehmigt / vorgeschlagen in der Haiku-Karte |
| Bringen sie etwas? | `wirkung_woche` der Haiku-Änderungen: besser/wärmer gegen schlechter |
| Wird das Haus insgesamt besser? | Wochenurteil gegen die Woche vor v3 |
| Noch Luft? | Plateau-Meldungen |

Bleibt es bei „nein“ (keine genehmigte Haiku-Änderung mit Urteil „besser“), wird Haiku ausgeschaltet oder nur noch
wöchentlich als Wächter genutzt (wie im Konzept vom 26.11.).

## 6. Einspielen

1. SQL `64_haiku_v3_wochenvergleich.sql` ausführen (rechnet am Ende gleich die Wochen bis 23.11. und 30.11.).
2. PR mergen (Edge Function per GitHub-Aktion, Frontend per Vercel).
3. Test: `analysis-scheduler?force=ki_tagesanalyse`, danach
   `select tag, ok, befunde, vorschlag, hinweis, antwort->'angenommen' from ki_haiku_lauf order by tag desc limit 1;`
   und KI › Zu entscheiden ansehen.
4. Montag 07.12. 10:30: erster regulärer Wochenvergleich (Woche 30.11.–06.12.).

## 7. Nachtrag 04.12.2026: feste Regeln beachten den Zweck

Uli hat „Wirtschaftsraum: Min senken“ am 25.11. und 04.12. abgelehnt (Pflanzen: Zitronenbaum, Kaffeepflanzen). Der
Vorschlag kam nicht von Haiku, sondern von den festen Regeln 4 und 5 in `ki-tagesanalyse`, die den Zweck je Raum nicht
lasen und nach 7 Tagen Sperre wieder vorschlugen. Jetzt überspringen Regel 4 und 5 jeden Raum, in dessen `rooms.zweck`
„Min nicht senken“ steht – wie Haiku seit v2.
