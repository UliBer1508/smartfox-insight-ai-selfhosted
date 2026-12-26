# Wissen für die KI – was die Messwerte nicht zeigen (26.12.2026)

**Auftrag Uli (26.12.2026):** „Ist es möglich, in dem KI-Tab ein System wie in der Hausverwaltung für Max einzurichten, wo ich
Informationen ablegen kann, die die KI liest und berücksichtigt? Z. B. ist jetzt die Warmwasserbereitung auf 45 Grad und
konstant Nachheizen eingestellt, weil Luis und Mutter da sind, und die Steuerung redet ständig von Stromverbrauch, ohne zu
wissen, woher er kommt.“ – Haiku als KI, Bedienung wie „Max: Gelerntes Wissen“. Nur Haus Venediger.

**Dateien:** `supabase/SQL/68_ki_wissen.sql`, `supabase/functions/ki-wissen-verstehen/`, `supabase/functions/ki-tagesanalyse/`
(`wissen.ts`, `haiku.ts`, `index.ts`), `src/components/ki/KiWissen.tsx`, `src/hooks/useKiWissen.ts`, `src/components/ki/KiTab.tsx`,
`src/lib/heizungJetzt.ts`, `src/components/overview/HeatingNow.tsx`

## 1. Befund

Verbrauch ohne Heizung (`energie_stunde`, Verbrauch − Heizung): 11.–16.12. (Haus leer) 5–11 kWh am Tag, 24.12. 50 kWh, 25.12. 47 kWh,
das Auto lud an beiden Tagen fast nichts. Den Smartfox können wir nicht auslesen. „Heizung jetzt“ konnte deshalb nur raten
(„wahrscheinlich ein Gerät im Haus … oder Warmwasser“).

## 2. Bedienung (KI › Gelerntes Wissen)

1. „Neuer Eintrag“: Begriff und Bedeutung in normalen Worten, „Weiter“.
2. Haiku liest den Text und zeigt, was es verstanden hat (Kategorie, Zeitraum, Warmwasser, genutzte Räume). Fehlt ein Ende, fragt es.
3. Uli korrigiert bei Bedarf, „Stimmt, speichern“. Erst dann wird geschrieben. Ist Haiku nicht erreichbar, füllt Uli die Felder selbst aus.
4. Bearbeiten, ausschalten, löschen wie bei Max. Nach „Gültig bis“ gilt der Eintrag von selbst nicht mehr (Anzeige „abgelaufen“).

Übernommen aus `hausmanagement-selfhosted` (`MaxWissenPanel.tsx`, `assistant_knowledge`): Aufbau und Bedienung. Neu: Zeitraum, Lesen
durch Haiku vor dem Speichern, zwei feste Angaben (Warmwasser, Räume), weil Regeln und Anzeige keinen freien Text verstehen.

## 3. Wer was liest

| Stelle | liest | Wirkung |
|---|---|---|
| Übersicht › Heizung jetzt | `warmwasser_dauernd`, gilt heute | Nennt das Warmwasser als wahrscheinliche Ursache. Bis 3,5 kW Abweichung (Heizstab ~3 kW + Haushalt) keine Warnung, darüber „es läuft noch etwas anderes“ |
| `ki-tagesanalyse` Regel 4 und 5 | `raeume_genutzt`, gilt heute | Kein neuer Vorschlag „Min senken“ für diese Räume |
| Haiku (täglich 10:00) | alle aktiven Einträge, die in den letzten 30 Tagen galten, mit Zeitraum | Erklärte Auffälligkeiten sind kein Befund; Min/Normal in genutzten Räumen nicht senken (zusätzlich im Code geprüft). Neu im Datenpaket: `uebrig` je Tag (Verbrauch ohne Heizung) |

Schon offene Vorschläge für einen genutzten Raum bleiben offen; Haiku prüft sie beim nächsten Lauf mit dem Wissen.

## 4. Grenzen

- **Steuert nichts.** `pv-automation` und `heizplaner` lesen die Tabelle nicht. Warmwasser bleibt beim Smartfox
  (`doc/memory/hotwater-smartfox-autonomous.md`), keine Reserve im Heizbudget. Anwesenheit bleibt im Kalender (`presence_periods`).
- Das Warmwasser wird erklärt, nicht gemessen. Genaue Werte gibt es nur mit einem Zähler am Heizstab.
- Ein Eintrag ändert nie die Grundsätze (Min, Sicherheit); das steht so im Prompt.

## 5. Nebenwirkungen (Regel 08.11.2026)

| Wer | Ergebnis |
|---|---|
| Schreiben | nur `ki_wissen`, nur nach Ulis Bestätigung; keine Trigger auf andere Tabellen |
| Ohne SQL 68 | App und Tagesanalyse laufen wie bisher; die Karte im KI-Tab nennt das fehlende SQL |
| Zugriff | RLS nur angemeldet, `anon` ohne Rechte; `ki-wissen-verstehen` lehnt Aufrufe ohne angemeldeten Benutzer ab (kostet Geld) |
| Deploy | Hilfsfunktionen liegen bewusst nicht in `_shared` – das würde alle Edge Functions neu deployen |
| Supabase-Last | eine kleine Abfrage je Seitenaufruf und alle 10 min, eine je Tagesanalyse |
| Kosten | ein kurzer Haiku-Aufruf je neuem oder geändertem Text; die tägliche Prüfung wird nur um die Einträge länger |

## 6. Prüfung

- SQL 68 zweimal in lokaler Postgres-16-Datenbank: angemeldet lesen/schreiben ok, ohne Anmeldung nichts, falscher Zeitraum abgelehnt.
- `deno test` (`wissen_test.ts`, `pruefen_test.ts`): 5/5. `deno check` der beiden Funktionen ok (esm.sh-Import als Stub).
- TypeScript: 5 Fehler wie vorher in `main`, keiner in den geänderten Dateien. `vite build` ok.
- Im Browser mit nachgestellten Daten und nachgestellter Haiku-Antwort: anlegen, Datum ergänzen, schalten, löschen, Haiku nicht erreichbar.
- **Nicht geprüft:** die echte Antwort von Haiku – geht erst nach dem Deploy (§7, Punkt 3).

## 7. Einspielen

1. `supabase/SQL/68_ki_wissen.sql` im SQL-Editor ausführen.
2. PR mergen. Vercel baut die App, die GitHub-Aktion deployt `ki-tagesanalyse` und `ki-wissen-verstehen`.
   `ANTHROPIC_API_KEY` ist schon da (Haiku läuft täglich) und **darf nicht gelöscht werden** (alter Punkt in `TODO.md` berichtigt).
3. KI › Gelerntes Wissen: ersten Eintrag anlegen, „Gültig ab“ auf den Anreisetag stellen. Danach Übersicht › Heizung jetzt ansehen.
4. Am nächsten Tag nach 10:00: `select tag, ok, hinweis, fehler from ki_haiku_lauf order by tag desc limit 1;`

## 8. Offen

- Das gelernte Lastprofil des Planers (`planer_pv_modell.last`) nimmt die Tage mit Dauer-Nachheizen mit auf (unterer Median, daher
  gedämpft). Ob solche Tage ausgenommen werden sollen, nach dem Besuch prüfen.
- Heizung München: gleiche Idee möglich, dort gibt es bisher keine Sprach-KI (Uli: erst Venediger).
