# FIX: EMHASS „findet seit 2 Tagen keine Lösung“ (31.12.2026)

Bezug: doc/EMHASS-VERGLEICH-2026-11-22.md, doc/FIX-EMHASS-INFEASIBLE-2026-11-25.md. Die Heizung ist nicht betroffen
(EMHASS rechnet nur zum Vergleich mit).

## Anlass
Systemstatus am 31.12.: EMHASS ohne Ergebnis für 29. und 30.12. (im Dezember auch 15., 18., 20., 24., 27.).

## Ursachen (nachgerechnet mit echten Daten, EMHASS 0.18.11)
1. **Zeitgrenze:** EMHASS suchte den exakt besten Plan und wurde nach 60 s gestoppt. Status dann „Optimal (Incumbent)“ =
   gültige Lösung (29.12.: 1,03 % Abstand). Die Brücke kannte den Status nicht und verwarf den Plan. Der 30.12. war im
   Nachrechnen erst kurz vor der Grenze fertig – am Österreich-PC vermutlich gleiche Ursache (Protokoll dort nicht eingesehen).
2. **Netzgrenze:** `erreichbarMin` rechnete für jeden Raum allein mit Dauerheizen. Liegen viele Räume unter Min, müssten alle
   zugleich heizen (15,1 kW), erlaubt waren am 24.12. 11,5 kW fürs ganze Haus → wirklich „Infeasible“.

## Änderungen
- `heizplaner/emhass.ts`: `lp_solver_mip_rel_gap` 0,03 (aufhören bei höchstens 3 % Abstand); erreichbares Min mit dem
  Anteil der Netzleistung, der für alle Räume zusammen da ist, dann zusätzlich ein Heizschritt (30 min) Abstand.
- `emhass/emhass_bruecke.py`: „Optimal (Incumbent)“ wird mitbewertet (Absicherung).

## Prüfung
23.–30.12. (Raummodell vom 31.12.): alle acht Tage „Optimal“ in 6–9 s. Vorher am selben Rechner: 24. und 28.12.
Infeasible, 29.12. Zeitgrenze, 30.12. 61 s.

## Nebenwirkungen
- `emhass_eingabe` liest nur die Brücke; Regel-Steuerung, Planer und HiGHS-Prüfstein unverändert.
- EMHASS-Pläne dürfen bis 3 % vom Bestwert abweichen; EMHASS-Werte vor und nach dem 31.12. sind so weit unscharf.
- Unterschreiten von Min zählt weiter in „unter Min °C·h“ (Bewertung unverändert).

## Einspielen
1. PR mergen → `heizplaner` wird per GitHub-Aktion deployt.
2. Beim nächsten Zugriff auf den Österreich-PC: `cd C:\Heizung\repo; git pull`, dann
   `copy C:\Heizung\repo\emhass\emhass_bruecke.py C:\EMHASS\`.
3. Optional Nachtrag: `C:\EMHASS\nachrechnen.txt` mit `10` anlegen → der nächste Lauf rechnet die letzten 10 Tage neu.

## Nachtrag 31.12.2026: Meldung im Systemstatus (SQL 70 – live)
Die Meldung blieb nach dem Fix stehen: Sie prüft die gespeicherten Ergebnisse der letzten zwei Tage, und 29./30.12. bleiben
ohne Nachrechnen leer. `system_problems()` zählt für „keine Lösung“ jetzt nur Tage ab dem 31.12.2026; frühestens am
02.01.2027 ab 06:00 kann die Meldung wiederkommen (31.12. und 01.01. ohne Lösung). „Nicht gelaufen“ wird unverändert am
nächsten Morgen gemeldet. Datei: `supabase/SQL/70_emhass_meldung_ab_fix.sql` (nach SQL 69 ausführen, wiederholbar).
