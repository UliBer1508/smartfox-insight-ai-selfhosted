# FIX: Datenbank klein halten (27.12.2026)

**Anlass:** Supabase-Mail „Your project is depleting its Disk IO Budget“ (Projekt `pflnniklvqbwjwrjswaz`, Free-Plan).
**SQL:** `supabase/SQL/69_db_klein_halten.sql` (live seit 27.12.2026, Migration `69_db_klein_halten`)

## 1. Befund

- **Größe:** 452 MB von 500 MB, am 04.12. waren es 313 MB (~6 MB am Tag). Ohne Eingriff voll um den 04.01.2027.
- **Ursache:** `muc_room_readings` (Minutenwerte der Räume München, ~23.000 Zeilen am Tag) mit 247 MB. Der Sammler München löscht
  erst nach 90 Tagen (`RETENTION_DAYS`). Die geprüften Auswertungen brauchen höchstens 30 Tage.
- **Plattenzugriffe:** Seit SQL 63 wird deutlich weniger geschrieben, ein einzelner großer Verursacher war nicht zu finden.
  Vermeidbar war das Auslagern von Zwischendaten: `muc_raum_messwerte(14)` ~33 MB je Lauf, `raum_messwerte(14)` ~4 MB.

## 2. Änderungen

| Was | Wirkung |
|---|---|
| `muc_messwerte_aufraeumen()`, täglich 03:35 UTC (`muc-messwerte-aufraeumen`) | Minutenwerte München 35 Tage statt 90 |
| Einmalig 605.134 Zeilen gelöscht, `vacuum full` | Tabelle 247 → 115 MB |
| Autovacuum für diese Tabelle ab 2 % | Platz wird laufend wiederverwendet |
| 3 doppelte Indizes entfernt (`room_temperature_samples` 2, `learning_events` 1) | weniger Platz und weniger Schreiben |
| `work_mem` für `muc_raum_messwerte` (32 MB) und `raum_messwerte` (16 MB) | kein Auslagern auf die Platte mehr |
| `system_problems()`: `cloud:db_groesse` ab 425 MB | Mail und Anzeige im Systemstatus, bevor es eng wird |

**Ergebnis: 452 → 306 MB.** Keine Änderung an einer Steuerung.

## 3. Nebenwirkungen

- Minutenverlauf München älter als 35 Tage ist weg (Tagesansicht ohne Raumkurve). Tageswerte (`muc_room_daily_stats`) und
  Nächte (`muc_room_nights`) bleiben vollständig; vor dem Löschen geprüft: kein Tag seit 22.10. fehlte.
- `muc_store_missing_days()` rechnet nur ganz fehlende Tage nach und überschreibt keine alten.
- Das 90-Tage-Löschen im Sammler München bleibt, greift für diese Tabelle aber nicht mehr.

## 4. Wenn die Warnung kommt

```sql
select relname, pg_size_pretty(pg_total_relation_size(relid)) from pg_stat_user_tables order by pg_total_relation_size(relid) desc limit 10;
select jobname, status, start_time from cron.job_run_details join cron.job using (jobid) where jobname = 'muc-messwerte-aufraeumen' order by start_time desc limit 3;
```

## 5. Offen

- [ ] Nach einigen Tagen Disk-IO im Supabase-Dashboard ansehen (Settings › Infrastructure).
- [ ] `muc_heizplaner_daten` lagert je Aufruf noch ~8 MB aus. Erst angehen, wenn die Disk-IO-Mail wiederkommt.
