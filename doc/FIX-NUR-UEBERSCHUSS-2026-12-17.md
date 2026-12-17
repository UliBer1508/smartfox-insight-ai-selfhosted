# FIX: Über Min nur Überschuss, Netz/Batterie nur bis Min (17.12.2026)

## Anlass
17.12.2026, 09:23: Das Wohnzimmer (5550 W) heizte aus dem Netz, während die Anzeige für 10 Uhr 1,7 kW PV erwartete.
Uli: „Warum haben wir eine Vorhersage und halten uns nicht daran?“

## Grundsatz (Uli, 17.12.2026 – gilt dauerhaft)
> „Wir können die Batterieladung nicht steuern. Wenn die Batterie geladen ist, gibt es PV-Überschuss. Das ist schon
> immer so. Wir steuern weder Batterie noch Warmwasser noch Auto. Wir können nur schauen, was an Überschuss zur
> Verfügung steht. Die Vorhersage hat daher nur einen Wert: Wir müssen schauen, was von den 1,7 kW um 10 Uhr für die
> Heizung übrig bleibt.“
>
> „Die Batterie fassen wir nur an, wenn wir unter Min fallen, sonst wird nur Überschuss genommen.“

Regel:
1. **Unter Min** (mit Vorlauf 0,2 °C, Messung 13.–16.11.): heizen, notfalls aus Batterie/Netz, nur bis knapp über Min.
2. **Über Min:** nur der Überschuss, der übrig bleibt, nach Priorität (erst Normal, dann PV-Max).
3. Die Ausnahme vom 02.11.2026 („Tag ohne genug Sonne → Normal aus Batterie/Netz“, Tagesmodus `grid`) entfällt.
   Folge: An trüben Tagen halten die Räume Min.

## Befunde (Prüfung 17.12.2026, Projekt-Doc `claude/PRUEFUNG-PV-PROGNOSE-2026-12-17.md`)
- Tagesart heute „schlechter Tag“ (Ratio 0,72) → Normal aus Batterie/Netz erlaubt → widersprach dem Grundsatz.
- Mehrere Budget-Zuschläge gaben mehr als den echten Überschuss: Prognose-Mindestbudget, `forecast_seq`-Budget aus
  der Stunden-Prognose, Prognose-Bonus, Batterie-Puffer, Trend-Bonus, Toleranz.
- Fehler Prognose-Genauigkeit: Ist ab `…T06:00:00` ohne Zeitzone (= 07:00 Wien) **bis jetzt**, Prognose nur bis zur
  letzten vollen Stunde → morgens fast immer Deckel 2,0, PV-Rest doppelt (heute 17,1 statt ~8 kWh).

## Änderungen
| Datei | Änderung |
|---|---|
| `_shared/heizregeln.ts` | `netzGrenze()` gibt immer `'min'` zurück (Steuerung und Planer). |
| `pv-automation` | Tagesmodus tagsüber immer `wait` statt `grid`; Text „wenig Sonne → Min halten, über Min nur mit Überschuss“. |
| `pv-automation` | Neuer Block `[NUR-UEBERSCHUSS]` nach Batterie-Schutz: Eco- und Komfort-Budget höchstens Einspeisung + heizende Räume − Netzbezug − Batterie-Entladung; neu ein erst ab `pv_surplus_threshold_on`, halten solange Netz und Batterie ≤ 50 W. |
| `pv-automation` | Prognose-Genauigkeit: gleiches Fenster 06:00 Wien bis letzte volle Stunde. |

Nicht geändert (bewusst):
- Komfort-Sperre unter `heating_min_battery_soc` (85 %) bleibt. Offen: Nach dem Grundsatz könnte Komfort auch unter
  85 % aus echter Einspeisung kommen (Einspeisung heißt: Batterie voll oder lädt mit voller Leistung) – Uli entscheidet.
- Min-Vorrang, Deckel 6000 W, Vorlauf 0,2 °C, Nacht unverändert.

## Nebenwirkungen geprüft (Regel 08.11.2026)
- **Wer liest/schreibt:** `netzGrenze` lesen pv-automation (`planerImRahmen`) und heizplaner (`slots[].netz`) – beide
  bekommen jetzt `'min'`, der Planer rechnet damit tagsüber nicht mehr mit Netz bis Normal (Gegenrechnung ändert sich
  entsprechend). `heating_day_mode.mode` zeigt `wait` statt `grid`. `allocateDayTargets` behält den Zweig `grid`
  (nicht mehr erreicht).
- **Verhalten über Zeit:** Ein/Aus im Minutentakt verhindert durch Einschaltschwelle (500 W) und Halten ohne Netz/
  Batterie. Kurzer Netzbezug (Backofen) über 50 W nimmt das PV-Budget beim nächsten Lauf weg; der Raum fällt auf sein
  Tagesziel (Min) zurück – gewollt („nur was übrig bleibt“). Restrisiko: Heizt ein Raum mit PV, während die Batterie
  nicht mit voller Leistung lädt, nimmt er der Batterie Leistung weg (nicht messbar, da maximale Ladeleistung unbekannt).
- **Nachrechnung (room_heating_logs 09.–17.12., 8–16 Uhr):** Heizstarts mit Ist ≥ Min + 0,3 °C (also Richtung Normal):
  0–3 kWh/Tag (0–7 von 35–68 Starts). Fast alles Heizen tagsüber war schon Min-Halten. Die Regel spart daher wenig
  Netzstrom, beseitigt aber den Widerspruch; an trüben Tagen bleiben die Räume auf Min statt kurz Richtung Normal.
- **Typprüfung:** `deno check` mit `npm:@supabase/supabase-js` statt esm.sh: pv-automation vorher 69 / nachher 69 Fehler,
  heizplaner 1 / 1 – dieselben alten Meldungen, kein neuer Fehler.

## Nächster Schritt (eigener PR)
Eine Vorhersage für alle, ausgedrückt als **„was bleibt für die Heizung übrig“** (PV − Batterie-Laden − Grundlast/
Warmwasser/Auto, gelernt aus den Messungen), täglich gegen die Messung mitgeschrieben; Anzeige im Dashboard statt der
rohen PV-Kacheln und der Tageszahl × 0,30.

## Einspielen
1. PR mergen (kein `deno check` auf dem Österreich-PC nötig) → GitHub-Workflow deployt die Edge Functions (Änderung in `_shared/` → alle).
2. Prüfen nach 1 h: Log `[NUR-UEBERSCHUSS]` und `heating_day_mode.mode = wait`.

## Nachtrag 17.12.2026, 10:30: Halten nach Prognose abgeschaltet
Nach dem Deploy (10:20) setzte `[NUR-UEBERSCHUSS]` das Budget korrekt auf 0 W, trotzdem heizten Bad Uli und Zimmer Luis
weiter auf Normal (22 °C) und Haustür über Min – bei 6,2 kW Netzbezug und leerer Batterie. Ursache: zwei ältere
Halte-Regeln, die sich auf die **Prognose** statt auf den echten Überschuss stützen:
- `[PV-HALTEN]` (Stufe A2, 16.11.): hält eine PV-Zusage bis `pv_halten_min` (25 min), wenn die Stunden-Prognose
  Grundlast + Raum deckt.
- `[TOLERANT-DEACTIVATION]` (§8): lässt einen heizenden Raum bei Budget-Überschreitung weiterheizen, wenn „Prognose reicht“.

Änderung: Beide greifen nur noch, solange Netzbezug + Batterie-Entladung ≤ 200 W (`ohneFremdStrom`). Ein kurzer
Wolken-Einbruch ohne Netzbezug wird weiter überbrückt; heizen Netz oder Batterie mit, fällt der Raum auf Min zurück.
Typprüfung: pv-automation 69 / 69 (keine neuen Meldungen).
