# FIX: Disk-IO-Budget erschöpft (01.12.2026)

**Anlass:** Supabase-Mail „Your project is depleting its Disk IO Budget“ für das Heizungs-Projekt
`pflnniklvqbwjwrjswaz` (Free-Plan). Ist das Budget aufgebraucht, werden Antworten langsam, im schlimmsten
Fall reagiert die Instanz kurz nicht mehr.

**SQL:** `supabase/SQL/63_disk_io_entlastung.sql` (live eingespielt als Migrationen `disk_io_entlastung_1` … `_5`)
**Sammler:** `local-collector/tuya-thermostat/index.js` v3.2 (live auf dem PC Österreich, Dienst `SmartfoxTuya`)

---

## 1. Befund

Die Datenbank ist mit 300 MB klein. Das Problem war **ständiges Schreiben** – jede Änderung geht zusätzlich ins
Änderungsprotokoll (WAL), und das zählt gegen das Budget. Statistik `pg_stat_statements` seit 22.05.2026:

| Verursacher | Aufrufe | WAL |
|---|---|---|
| Sammler Österreich: UPDATE `rooms` (Ist/Soll/Heizen/Sync) | 668.000 | 5,6 GB |
| Sammler München: INSERT `muc_room_readings` | 57.000 | 0,7 GB |
| INSERT/UPDATE `api_errors` | 124.000 | 0,5 GB |
| INSERT `cron.job_run_details` | 275.000 | 0,4 GB |
| UPDATE `rooms.heating_paused_reason` (fast immer gleicher Wert) | 931.000 | 0,4 GB |
| Dienste-Wächter über `system_agent_report` → `system_services` | ~990.000 Änderungen | – |

`rooms` hat 12 Zeilen, wurde aber fast 2 Mio. Mal geändert. Jede Änderung löst mehrere Trigger aus
(`trg_capture_room_temperature_sample`, `trg_protokoll_raum`, …) – daher ~8 KB WAL pro UPDATE.

Messung 24 h `room_temperature_samples`: ~60 % der Schreibvorgänge auf `rooms` brachten exakt dieselben Werte,
~90 % wichen um höchstens 0,1 °C ab.

Dazu sehr schwere Abfragen (CPU):

| Funktion | Ursache | vorher | nachher |
|---|---|---|---|
| `protokoll_schaltpunkte(3)` | lateral join auf `thermostat_commands` ohne Index (2,6 Mio. Seq-Scans) | 7 s | 0,1 s |
| `raum_messwerte(14)` (Cache alle 30 min) | 3 Unterabfragen je Heizphase über die ganze CTE | 34 s | 2,1 s |
| `muc_raum_messwerte(14)` (stündlich) | gleiche Bauart | 23 s | 1,8 s |

## 2. Änderungen in der Datenbank (SQL 63)

1. **Trigger `a00_skip_unveraenderte_updates`** auf `rooms` (`suppress_redundant_updates_trigger`).
   Feuert als erster BEFORE-Trigger (Name `a00_`), also bevor `update_rooms_updated_at` den Zeitstempel ändert.
   Verwirft UPDATEs ohne inhaltliche Änderung. Rückbau: `drop trigger a00_skip_unveraenderte_updates on rooms;`
2. **Index `idx_thermostat_commands_status_executed`** `(status, executed_at desc)`.
3. **Index `idx_thermostat_commands_room_settemp_exec`** `(room_id, executed_at desc) where command='set_temp' and status='executed'`.
4. **`system_agent_report`**: `system_services` nur bei Änderung von status/detail/label/url/kind/control
   (oder intended_stop zurücksetzen) schreiben, sonst höchstens alle 10 min. Lebendmeldung bleibt minütlich in
   `system_hosts.last_seen`. Keine DB-Funktion liest `system_services.updated_at`.
5. **`raum_messwerte`**: Unterabfragen direkt auf `room_temperature_samples` (Index `room_id, timestamp`).
6. **`muc_raum_messwerte`**: Unterabfragen durch Fensterfunktionen (`range between … following`) über die
   5-min-Blöcke ersetzt. Blöcke liegen auf vollen 5 min, daher entspricht `> t1 + 6 min` dem Fenster ab 6 min und
   `< t1 + 4 h` dem Fenster bis 239 min.

Bei 5 und 6 wurde vor dem Austausch eine Parallelfunktion `…_neu` gebaut und `alt = neu` auf den Live-Daten
geprüft (beide `true`), danach ersetzt.

## 3. Änderungen im Sammler Österreich (index.js v3.2)

Die Thermostate werden weiter bei jedem Polling gelesen (300 s laut `data_retention_settings`), Befehle sofort ausgeführt.

| Was | vorher | v3.2 |
|---|---|---|
| UPDATE `rooms` | bei jedem Lesen | nur bei Änderung von Ist/Soll/Heizen, sonst alle 15 min (`ROOM_REFRESH_MS`) |
| RPC `thermostat_state_upsert` | bei jedem Lesen | bei geänderten Datenpunkten, sonst alle 15 min (`STATE_REFRESH_MS`); read_now/set_dp immer |
| Heartbeat `service_health` | nach jedem Sync | bei geänderten ok/fail sofort, sonst alle 2 min (`HEARTBEAT_MS`; pv-automation braucht < 5 min) |
| `api_errors` (`logDeviceError`) | Abfrage + UPDATE bei jedem Durchlauf | gleicher Fehler je Gerät + Typ höchstens alle 15 min; nach erfolgreichem Befehl wird die Sperre aufgehoben |

Der Stand im Repo war vorher v3.0. Mit diesem Fix sind `index.js` (v3.2) und `tuya-thermostat.js` (v1.4) auf
dem Stand, der auf dem PC läuft.

**Einspielen:** Datei nach `C:\Users\ulibe\tuya-thermostat\index.js`, alte als `index.js.v3.1` sichern,
`Restart-Service SmartfoxTuya` (PowerShell als Admin). Prüfen: `Get-Content C:\Users\ulibe\tuya-thermostat\service.log -Tail 30`
→ „Collector v3.2“ und 12/12 OK. Am 01.12.2026 11:21 so eingespielt und geprüft.

**Nebenwirkungen:**
- `rooms.last_thermostat_sync` kann bis zu 15 min alt sein, wenn sich nichts ändert. Dashboard-Offline-Text greift erst nach 2 h.
- `room_temperature_samples` entstehen nur noch bei Änderung bzw. alle 15 min (Trigger am rooms-UPDATE).

## 4. Bewusst nicht geändert

- **Sammler München** (`heizung-muenchen`, jede Minute 13 Räume in `muc_room_readings`): Viele Auswertungen
  zählen Minutenwerte (`count(*) >= 90` = 90 Minuten in `muc_ki_hints_*`, `valve_min`/`heat_min` in
  `muc_room_night_calc`, …). Seltener schreiben würde KI-Hinweise und Nachtauswertung verfälschen.
- **Wallbox-Backend**: eigene lokale SQLite-Datenbank, belastet Supabase nicht.
- **Fronius-Sammler**: ~71.000 Inserts in `energy_readings`, unkritisch.

## 5. Offen

- [ ] Prüfen, ob `pv-automation` eine engere Grenze für `rooms.last_thermostat_sync` hat. Falls ja: `ROOM_REFRESH_MS` auf 10 min.
- [ ] Option (nicht freigegeben): Änderungen ≤ 0,1 °C nicht sofort schreiben → ~90 % statt ~40 % weniger rooms-Schreibvorgänge;
      die Steuerung sähe Änderungen dann erst ab 0,2 °C sofort.
- [ ] In einigen Tagen Disk-IO-Verlauf im Supabase-Dashboard prüfen.
