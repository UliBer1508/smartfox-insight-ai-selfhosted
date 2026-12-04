-- 64 · Haiku v3 + Wochenvergleich (04.12.2026) – doc/KONZEPT-KI-HAIKU-V3-2026-12-04.md
--
-- Uli (04.12.2026): „Du hattest die Aufgabe, mit Haiku eine KI mit Intelligenz einzubauen, die unsere Planung
-- verbessern soll.“ – „Bei mehreren Vorschlägen pro Tag aufpassen, dass wir die kostenlose Kapazität von Supabase
-- nicht wieder überschreiten. Dokumentiere die Änderungen und stelle fest, ob sie wirklich Verbesserungen erbringen.
-- Einmal pro Woche vergleichen.“
--
-- 1) Whitelist: Haiku darf alle Steuerwerte vorschlagen (Stufe „suggest“ = nur Vorschlag, Uli genehmigt).
--    Uli (04.12.2026): „Ich will nichts einstellen außer Min, Normal und PV-Max. Ich erwarte, dass Haiku alles analysiert
--    und Änderungen vorschlägt.“ – auch die drei Temperaturen als Vorschlag, auch Batterie-Grenze, Min-Deckel,
--    Nachtzeiten usw. („nur vorschlagen“). Einzige Ausnahme: Planer-Modus (schaltet nur Uli, Grundsatz 13.11.).
-- 2) ki_vorschlaege: umgesetzt_at (für Regel-Ideen, die Claude eingebaut hat), wirkung_woche (7 Tage vor/nach).
-- 3) ki_wochen_vergleich + ki_wochen_vergleich_rechnen(): jeden Montag 10:30 – Woche gegen Vorwoche und gegen die
--    Ausgangswoche vor Haiku v3, wetterbereinigt; jede Änderung 7 Tage vorher gegen 7 Tage nachher.
-- 4) ki_haiku_bilanz: zählt auch Regel-Ideen, zeigt den letzten Wochenvergleich.
-- 5) pg_cron „ki-wochenvergleich“ (reines SQL, kein HTTP, einmal pro Woche).
--
-- Last (Free-Plan, Disk-IO): je Woche 1 Zeile ki_wochen_vergleich + je bewerteter Änderung 1 UPDATE.
-- Rechenzeit gemessen ~3–6 s pro Woche (3× optimierung_woche + ki_raum_energie je Änderung). Wiederholbar.

-- 1) Whitelist -----------------------------------------------------------------------------------------
insert into public.ai_parameter_whitelist
  (parameter_key, scope, storage_table, storage_column, data_type, min_value, max_value, autonomy_level, enabled, description)
values
  ('eco_temp',                       'room',   'rooms',            'eco_temp',                       'number',  18,   23,   'suggest', true, 'Normal je Raum (°C) – zwischen Min und PV-Max'),
  ('comfort_temp',                   'room',   'rooms',            'comfort_temp',                   'number',  19,   26,   'suggest', true, 'PV-Max je Raum (°C) – bis hier lädt PV-Überschuss den Estrich, zwischen Normal und Normal + 4'),
  ('priority',                       'room',   'rooms',            'priority',                       'integer', 1,    12,   'suggest', true, 'Priorität je Raum (1 = zuerst)'),
  ('planer_gewicht_ziel',            'global', 'heating_settings', 'planer_gewicht_ziel',            'number',  0.1,  3,    'suggest', true, 'Planer: Sparsamer ↔ wärmer (kWh Netzstrom je °C·h unter Normal)'),
  ('pv_surplus_threshold_on',        'global', 'heating_settings', 'pv_surplus_threshold_on',        'integer', 200,  1500, 'suggest', true, 'PV-Überschuss: Heizen ab (W Einspeisung für einen neuen Raum)'),
  ('pv_surplus_threshold_off',       'global', 'heating_settings', 'pv_surplus_threshold_off',       'integer', 50,   1000, 'suggest', true, 'PV-Überschuss: Stoppen unter (W)'),
  ('min_switch_interval_min',        'global', 'heating_settings', 'min_switch_interval_min',        'integer', 5,    60,   'suggest', true, 'Mindest-Heizdauer je Raum (min)'),
  ('ziel_abschalt_ueber_c',          'global', 'heating_settings', 'ziel_abschalt_ueber_c',          'number',  0,    1,    'suggest', true, 'Abschalten bei Ziel + (°C)'),
  ('nacht_spitze_ueber_ziel_c',      'global', 'heating_settings', 'nacht_spitze_ueber_ziel_c',      'number',  0,    0.5,  'suggest', true, 'Nachts höchstens Ziel + (°C)'),
  ('min_vorlauf_c',                  'global', 'heating_settings', 'min_vorlauf_c',                  'number',  0,    1,    'suggest', true, 'Regel-Steuerung: Vorlauf vor Min (°C)'),
  ('komfort_puffer_batterie_voll_w', 'global', 'heating_settings', 'komfort_puffer_batterie_voll_w', 'number',  0,    1500, 'suggest', true, 'Puffer bei voller Batterie (W)'),
  ('presence_lead_hours',            'global', 'heating_settings', 'presence_lead_hours',            'number',  0,    24,   'suggest', true, 'Vorlauf vor Rückkehr (h)'),
  ('cap_keep_max_min',               'global', 'heating_settings', 'cap_keep_max_min',               'number',  0,    480,  'suggest', true, 'Wer heizt, behält Leistung höchstens (min)'),
  -- Batterie: Genehmigen schreibt weiter nur battery-soc-decision; die Empfehlung um 21:00 läuft daneben weiter
  ('heating_min_battery_soc',        'global', 'heating_settings', 'heating_min_battery_soc',        'integer', 40,   90,   'suggest', true, 'Batterie-Grenze fürs Heizen (% Ladestand)'),
  ('battery_night_reserve_pct',      'global', 'heating_settings', 'battery_night_reserve_pct',      'number',  0,    40,   'suggest', true, 'Batterie: Reserve über Nachtbedarf (%) für die 21-Uhr-Empfehlung'),
  ('battery_gate_floor_delta',       'global', 'heating_settings', 'battery_gate_floor_delta',       'number',  0,    5,    'suggest', true, 'Batterie-Schutz: Notfall-Abstand unter Min (°C)'),
  ('battery_gate_max_power_w',       'global', 'heating_settings', 'battery_gate_max_power_w',       'integer', 0,    10000,'suggest', true, 'Batterie-Schutz: max. Notfall-Heizleistung (W)'),
  ('battery_buffer_enabled',         'global', 'heating_settings', 'battery_buffer_enabled',         'boolean', null, null, 'suggest', true, 'Batterie-Puffer an/aus'),
  ('battery_buffer_bonus_w',         'global', 'heating_settings', 'battery_buffer_bonus_w',         'integer', 200,  1500, 'suggest', true, 'Batterie-Puffer: max. Zusatz-Budget (W)'),
  ('min_deckel_w',                   'global', 'heating_settings', 'min_deckel_w',                   'integer', 1000, 12000,'suggest', true, 'Regel-Steuerung: Höchstleistung für Min (W)'),
  ('power_budget_tolerance_w',       'global', 'heating_settings', 'power_budget_tolerance_w',       'integer', 0,    2000, 'suggest', true, 'Leistungsbudget: erlaubter kurzer Netzbezug (W)'),
  ('tolerant_deactivation_enabled',  'global', 'heating_settings', 'tolerant_deactivation_enabled',  'boolean', null, null, 'suggest', true, 'Tolerant bei Wolken an/aus'),
  ('micro_budget_enabled',           'global', 'heating_settings', 'micro_budget_enabled',           'boolean', null, null, 'suggest', true, 'Mikro-Budget an/aus'),
  ('micro_heat_duration_min',        'global', 'heating_settings', 'micro_heat_duration_min',        'integer', 3,    15,   'suggest', true, 'Mikro-Budget: Heizdauer je Runde (min)'),
  ('room_rotation_minutes',          'global', 'heating_settings', 'room_rotation_minutes',          'integer', 10,   120,  'suggest', true, 'Mikro-Budget: Pause bis zum nächsten Raum (min)'),
  ('min_room_pause_minutes',         'global', 'heating_settings', 'min_room_pause_minutes',         'integer', 5,    60,   'suggest', true, 'Mindest-Pause je Raum (min)'),
  ('nacht_frueh_aus',                'global', 'heating_settings', 'nacht_frueh_aus',                'boolean', null, null, 'suggest', true, 'Nachts früh abschalten an/aus'),
  ('floor_heating_response_hours',   'global', 'heating_settings', 'floor_heating_response_hours',   'number',  0,    3,    'suggest', true, 'Vorlauf Fußbodenheizung vor Nachtende (h)'),
  -- Zeiten als Text „HH:MM“; Grenzen prüft haiku.ts (Nacht ab 18–23:30, Nacht bis 05–10 Uhr)
  ('night_start_time',               'global', 'heating_settings', 'night_start_time',               'text',    null, null, 'suggest', true, 'Nacht ab (HH:MM)'),
  ('night_end_time',                 'global', 'heating_settings', 'night_end_time',                 'text',    null, null, 'suggest', true, 'Nacht bis (HH:MM)')
on conflict (parameter_key, scope) do update set
  storage_table = excluded.storage_table, storage_column = excluded.storage_column, data_type = excluded.data_type,
  min_value = excluded.min_value, max_value = excluded.max_value, autonomy_level = 'suggest', enabled = true,
  description = excluded.description, updated_at = now();

-- 2) ki_vorschlaege ------------------------------------------------------------------------------------
alter table public.ki_vorschlaege add column if not exists umgesetzt_at timestamptz;
alter table public.ki_vorschlaege add column if not exists wirkung_woche jsonb;
comment on column public.ki_vorschlaege.umgesetzt_at is 'Regel-Idee (art = regel): wann Claude sie eingebaut hat. Ab da misst der Wochenvergleich (SQL 64).';
comment on column public.ki_vorschlaege.wirkung_woche is 'Wochenvergleich: 7 Tage vor gegen 7 Tage nach der Änderung, wetterbereinigt (SQL 64).';

-- Start Haiku v3 = Ausgangswoche für den Vergleich (die 7 Tage davor)
update public.system_settings
   set value = value || jsonb_build_object('v3_seit', '2026-12-05')
 where key = 'ki_haiku' and not (value ? 'v3_seit');

-- 3) Wochenvergleich -----------------------------------------------------------------------------------
create table if not exists public.ki_wochen_vergleich (
  woche_bis   date primary key,          -- Sonntag
  woche_von   date not null,             -- Montag
  erstellt_at timestamptz not null default now(),
  urteil      text,                      -- besser | wärmer | gleich | schlechter | unklar (gegen Vorwoche)
  text        text,
  daten       jsonb
);
alter table public.ki_wochen_vergleich enable row level security;
drop policy if exists "Authenticated read" on public.ki_wochen_vergleich;
create policy "Authenticated read" on public.ki_wochen_vergleich for select to authenticated using (auth.uid() is not null);

-- Kennzahlen einer Woche aus optimierung_woche (dieselben Zahlen wie „Wo stehen wir?“ – nichts doppelt gerechnet)
create or replace function public.ki_woche_kennzahlen(p_bis date)
returns jsonb
language sql stable security definer set search_path = public
as $$
  with w as (select optimierung_woche(p_bis, 7) as j),
  t as (select coalesce(sum((x->>'hgt')::numeric), 0) as hgt from w, jsonb_array_elements(w.j->'tage_liste') x)
  select jsonb_build_object(
    'von', w.j->>'von', 'bis', w.j->>'bis', 'tage', (w.j->>'tage')::int, 'hgt', round(t.hgt, 1),
    'aussen', (select round(avg((x->>'aussen')::numeric), 1) from jsonb_array_elements(w.j->'tage_liste') x),
    'pv_kwh', w.j->'summe'->'pv_kwh', 'einspeisung_kwh', w.j->'summe'->'einspeisung_kwh',
    'heizung_kwh', w.j->'summe'->'heizung_kwh', 'kwh_je_hgt', w.j->'summe'->'kwh_je_hgt',
    'heiz_netz_kwh', w.j->'summe'->'heizung_netz_kwh', 'heiz_batt_kwh', w.j->'summe'->'heizung_batt_kwh',
    'heiz_pv_kwh', w.j->'summe'->'heizung_pv_kwh',
    -- Heizstrom aus Netz + Batterie je Heizgradtag: das, was wir sparen wollen (PV-Heizen ist gewollt)
    'netz_batt_je_hgt', case when t.hgt > 0 then round(((w.j->'summe'->>'heizung_netz_kwh')::numeric
                              + coalesce((w.j->'summe'->>'heizung_batt_kwh')::numeric, 0)) / t.hgt, 2) end,
    'h_unter_min', w.j->'summe'->'h_unter_min', 'h_unter_normal', w.j->'summe'->'h_unter_normal',
    'netz_eur', w.j->'summe'->'netz_eur', 'heizung_netz_eur', w.j->'summe'->'heizung_netz_eur')
  from w, t;
$$;

-- Urteil a gegen b: weniger Netz+Batterie je Heizgradtag (−5 %) ohne deutlich mehr Stunden unter Min = besser;
-- mehr Strom bei deutlich weniger Stunden unter Min = wärmer (kein Rückschritt, aber auch keine Ersparnis)
create or replace function public.ki_woche_urteil(a jsonb, b jsonb)
returns text
language sql immutable
as $$
  select case
    when (a->>'netz_batt_je_hgt') is null or (b->>'netz_batt_je_hgt') is null or (b->>'netz_batt_je_hgt')::numeric <= 0 then 'unklar'
    when coalesce((a->>'h_unter_min')::numeric, 0) > coalesce((b->>'h_unter_min')::numeric, 0) * 1.5 + 5 then 'schlechter'
    when (a->>'netz_batt_je_hgt')::numeric <= (b->>'netz_batt_je_hgt')::numeric * 0.95 then 'besser'
    -- mehr Strom, aber Min deutlich seltener verfehlt: kein Rückschritt, sondern wärmer
    when (a->>'netz_batt_je_hgt')::numeric >= (b->>'netz_batt_je_hgt')::numeric * 1.05
         and coalesce((a->>'h_unter_min')::numeric, 0) < coalesce((b->>'h_unter_min')::numeric, 0) * 0.5 - 5 then 'wärmer'
    when (a->>'netz_batt_je_hgt')::numeric >= (b->>'netz_batt_je_hgt')::numeric * 1.05 then 'schlechter'
    else 'gleich' end;
$$;

-- Raumwerte je Tag einer Woche sichern: room_temperature_samples bleiben nur ~14 Tage, der Vergleich „7 Tage vor /
-- 7 Tage nach“ braucht bis zu 3 Wochen. Deshalb legt jeder Wochenlauf kWh und tiefste Temperatur je Raum und Tag ab.
create or replace function public.ki_wochen_vergleich_rechnen(p_bis date default null)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_bis    date := coalesce(p_bis, (now() at time zone 'Europe/Vienna')::date - 1);
  v_von    date;
  v_seit   date;
  w_jetzt  jsonb; w_vor jsonb; w_basis jsonb := null;
  u_vor    text; u_basis text := null;
  aend     jsonb := '[]'::jsonb;
  bewertet jsonb := '[]'::jsonb;
  rtage    jsonb := '[]'::jsonb;   -- [{tag, room_id, kwh, t_min}] dieser Woche
  rtage_alle jsonb;                -- dazu die gesicherten Wochen davor
  haiku    jsonb;
  r        record;
  d        date;
  x        record;
  rel      numeric; urt text; ueberl boolean; ww jsonb;
  txt      text;
  pct      text;
begin
  -- Woche Montag–Sonntag (am Montag aufgerufen: bis gestern)
  v_bis := v_bis - ((extract(isodow from v_bis)::int) % 7);
  v_von := v_bis - 6;
  v_seit := nullif((select value->>'v3_seit' from system_settings where key = 'ki_haiku'), '')::date;

  w_jetzt := ki_woche_kennzahlen(v_bis);
  w_vor   := ki_woche_kennzahlen(v_bis - 7);
  u_vor   := ki_woche_urteil(w_jetzt, w_vor);
  if v_seit is not null and v_seit <= v_von then
    w_basis := ki_woche_kennzahlen(v_seit - 1);
    u_basis := ki_woche_urteil(w_jetzt, w_basis);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('tag', k.tag, 'room_id', k.room_id, 'kwh', round(k.kwh, 3), 't_min', k.t_min)), '[]'::jsonb)
    into rtage from ki_raum_energie(v_von, v_bis) k;
  select rtage || coalesce(jsonb_agg(e), '[]'::jsonb) into rtage_alle
    from ki_wochen_vergleich w, jsonb_array_elements(coalesce(w.daten->'raum_tage', '[]'::jsonb)) e
   where w.woche_bis between v_bis - 21 and v_bis - 7;

  -- Änderungen dieser Woche (genehmigte Werte und eingebaute Regel-Ideen)
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', v.id, 'quelle', v.quelle, 'art', v.art, 'titel', v.titel, 'parameter_key', v.parameter_key,
           'raum', (select name from rooms where id = v.room_id), 'alt', v.alt_wert, 'neu', coalesce(v.entschieden_wert, v.neu_wert),
           'am', (coalesce(v.umgesetzt_at, v.entschieden_at) at time zone 'Europe/Vienna')::date) order by coalesce(v.umgesetzt_at, v.entschieden_at)), '[]'::jsonb)
    into aend
    from ki_vorschlaege v
   where ((v.art in ('vorschlag', 'ruecknahme') and v.status in ('genehmigt', 'geaendert')
           and (v.entschieden_at at time zone 'Europe/Vienna')::date between v_von and v_bis)
       or (v.art = 'regel' and v.umgesetzt_at is not null
           and (v.umgesetzt_at at time zone 'Europe/Vienna')::date between v_von and v_bis));

  -- Wirkung je Änderung: 7 Tage vorher gegen 7 Tage nachher – einmal, im ersten Wochenlauf nach 7 vollen Tagen
  for r in
    select v.* from ki_vorschlaege v
     where (v.wirkung_woche is null or v.wirkung_woche->>'woche_bis' = v_bis::text)   -- Wiederholung derselben Woche rechnet neu
       and ((v.art in ('vorschlag', 'ruecknahme') and v.status in ('genehmigt', 'geaendert') and v.entschieden_at is not null)
         or (v.art = 'regel' and v.umgesetzt_at is not null))
       and (coalesce(v.umgesetzt_at, v.entschieden_at) at time zone 'Europe/Vienna')::date between v_bis - 20 and v_bis - 7
     order by coalesce(v.umgesetzt_at, v.entschieden_at)
  loop
    d := (coalesce(r.umgesetzt_at, r.entschieden_at) at time zone 'Europe/Vienna')::date;
    -- überlagert: eine andere Änderung im selben Zeitraum (± 7 Tage), die denselben Raum oder das ganze Haus betrifft
    select exists (
      select 1 from ki_vorschlaege o
       where o.id <> r.id
         and ((o.art in ('vorschlag', 'ruecknahme') and o.status in ('genehmigt', 'geaendert')) or (o.art = 'regel' and o.umgesetzt_at is not null))
         and (coalesce(o.umgesetzt_at, o.entschieden_at) at time zone 'Europe/Vienna')::date between d - 7 and d + 6
         and (r.room_id is null or o.room_id is null or o.room_id = r.room_id)) into ueberl;

    if r.room_id is not null then
      -- Raumwert: Heizstrom dieses Raums je Heizgradtag; unter Min = Tage unter dem heutigen Min − 0,3 °C
      with e as (
        select distinct on ((j->>'tag')::date) (j->>'tag')::date as tag, (j->>'kwh')::numeric as kwh, (j->>'t_min')::numeric as t_min
          from jsonb_array_elements(rtage_alle) j
         where (j->>'room_id')::uuid = r.room_id and (j->>'tag')::date between d - 7 and d + 6),
      h as (
        select e.*, greatest(0, 18 - b.aussen_avg) as hgt, (select wait_min_temp from rooms where id = r.room_id) as min_jetzt
          from e join tages_bewertung b on b.tag = e.tag where b.aussen_avg is not null)
      select
        (select sum(kwh) / nullif(sum(hgt), 0) from h where tag < d)  as v_kwh,
        (select count(*) from h where tag < d)                        as v_tage,
        (select count(*) from h where tag < d and t_min < min_jetzt - 0.3)::numeric  as v_unter,
        (select sum(kwh) / nullif(sum(hgt), 0) from h where tag >= d) as n_kwh,
        (select count(*) from h where tag >= d)                       as n_tage,
        (select count(*) from h where tag >= d and t_min < min_jetzt - 0.3)::numeric as n_unter
      into x;
    else
      -- Hauswert / Regel: Heizstrom aus Netz + Batterie je Heizgradtag; unter Min = Raum-Stunden nachts (wie „Wo stehen wir?“)
      with h as (
        select b.tag, coalesce(b.heiz_netz_kwh, 0) + coalesce(b.heiz_batt_kwh, 0) as kwh, greatest(0, 18 - b.aussen_avg) as hgt,
               coalesce(et.raum_h_nacht_unter, 0) as unter
          from tages_bewertung b left join energie_tag et on et.tag = b.tag
         where b.tag between d - 7 and d + 6 and b.aussen_avg is not null and b.heiz_netz_kwh is not null)
      select
        (select sum(kwh) / nullif(sum(hgt), 0) from h where tag < d)  as v_kwh,
        (select count(*) from h where tag < d)                        as v_tage,
        (select round(coalesce(sum(unter), 0), 1) from h where tag < d)  as v_unter,
        (select sum(kwh) / nullif(sum(hgt), 0) from h where tag >= d) as n_kwh,
        (select count(*) from h where tag >= d)                       as n_tage,
        (select round(coalesce(sum(unter), 0), 1) from h where tag >= d) as n_unter
      into x;
    end if;

    if x.v_tage < 5 or x.n_tage < 5 or x.v_kwh is null or x.n_kwh is null or x.v_kwh <= 0 then
      urt := 'unklar'; rel := null;
    else
      rel := (x.n_kwh - x.v_kwh) / x.v_kwh;
      urt := case
        when x.n_unter > x.v_unter + greatest(1, x.v_unter * 0.5) then 'schlechter'   -- Min deutlich öfter verfehlt
        when rel <= -0.05 then 'besser'
        when rel >= 0.05 and x.n_unter < x.v_unter then 'wärmer'                   -- mehr Strom, dafür seltener unter Min
        when rel >= 0.05 then 'schlechter'
        when x.n_unter < x.v_unter then 'besser'                                    -- gleich viel Strom, seltener unter Min
        else 'gleich' end;
    end if;
    ww := jsonb_build_object('urteil', urt, 'ab', d, 'ueberlagert', ueberl,
      'kwh_je_hgt_vorher', round(x.v_kwh, 3), 'kwh_je_hgt_nachher', round(x.n_kwh, 3),
      'aenderung_pct', case when rel is null then null else round(rel * 100) end,
      'tage_vorher', x.v_tage, 'tage_nachher', x.n_tage,
      'unter_min_vorher', x.v_unter, 'unter_min_nachher', x.n_unter,
      'unter_min_einheit', case when r.room_id is not null then 'Tage' else 'Raum-Stunden nachts' end,
      'mass', case when r.room_id is not null then 'Heizstrom dieses Raums je Heizgradtag' else 'Heizstrom aus Netz + Batterie je Heizgradtag (Haus)' end,
      'woche_bis', v_bis);
    update ki_vorschlaege set wirkung_woche = ww where id = r.id;
    bewertet := bewertet || jsonb_build_array(jsonb_build_object('id', r.id, 'quelle', r.quelle, 'titel', r.titel,
      'raum', (select name from rooms where id = r.room_id)) || ww);
  end loop;

  -- Haiku in dieser Woche
  select jsonb_build_object(
    'laeufe',      (select count(*) from ki_haiku_lauf where tag between v_von and v_bis),
    'laeufe_ok',   (select count(*) from ki_haiku_lauf where tag between v_von and v_bis and ok),
    'kosten_usd',  (select round(coalesce(sum(input_tokens * 0.10 + output_tokens * 0.50), 0) / 1000000.0, 4) from ki_haiku_lauf where tag between v_von and v_bis),
    'vorschlaege', count(*) filter (where art = 'vorschlag'),
    'regel_ideen', count(*) filter (where art = 'regel'),
    'hinweise',    count(*) filter (where art = 'info'),
    'genehmigt',   count(*) filter (where art in ('vorschlag', 'regel') and status in ('genehmigt', 'geaendert')),
    'abgelehnt',   count(*) filter (where status = 'abgelehnt'),
    'offen',       count(*) filter (where art in ('vorschlag', 'regel') and status = 'offen'))
  into haiku
  from ki_vorschlaege where quelle = 'haiku' and tag between v_von and v_bis;

  pct := case when (w_vor->>'netz_batt_je_hgt') is not null and (w_vor->>'netz_batt_je_hgt')::numeric > 0 and (w_jetzt->>'netz_batt_je_hgt') is not null
              then to_char(round(((w_jetzt->>'netz_batt_je_hgt')::numeric / (w_vor->>'netz_batt_je_hgt')::numeric - 1) * 100), 'FMSG999') || ' %' end;
  txt := format('Woche %s–%s: Heizstrom aus Netz und Batterie %s kWh je Heizgradtag (Vorwoche %s%s) – %s. Raum-Stunden unter Min %s (Vorwoche %s).',
    to_char(v_von, 'DD.MM.'), to_char(v_bis, 'DD.MM.'),
    coalesce(replace((w_jetzt->>'netz_batt_je_hgt'), '.', ','), '–'), coalesce(replace((w_vor->>'netz_batt_je_hgt'), '.', ','), '–'),
    coalesce(', ' || pct, ''), u_vor,
    coalesce(replace(w_jetzt->>'h_unter_min', '.', ','), '–'), coalesce(replace(w_vor->>'h_unter_min', '.', ','), '–'));
  if u_basis is not null then
    txt := txt || format(' Gegen die Woche vor Haiku v3 (%s kWh je Heizgradtag): %s.', replace(w_basis->>'netz_batt_je_hgt', '.', ','), u_basis);
  end if;
  if jsonb_array_length(bewertet) > 0 then
    txt := txt || format(' %s Änderung(en) nach 7 Tagen bewertet: %s besser, %s wärmer, %s gleich, %s schlechter, %s unklar.',
      jsonb_array_length(bewertet),
      (select count(*) from jsonb_array_elements(bewertet) z where z->>'urteil' = 'besser'),
      (select count(*) from jsonb_array_elements(bewertet) z where z->>'urteil' = 'wärmer'),
      (select count(*) from jsonb_array_elements(bewertet) z where z->>'urteil' = 'gleich'),
      (select count(*) from jsonb_array_elements(bewertet) z where z->>'urteil' = 'schlechter'),
      (select count(*) from jsonb_array_elements(bewertet) z where z->>'urteil' = 'unklar'));
  end if;

  insert into ki_wochen_vergleich (woche_bis, woche_von, erstellt_at, urteil, text, daten)
  values (v_bis, v_von, now(), u_vor, txt, jsonb_build_object(
    'woche', w_jetzt, 'vorwoche', w_vor, 'basis', w_basis, 'urteil_vorwoche', u_vor, 'urteil_basis', u_basis,
    'v3_seit', v_seit, 'aenderungen', aend, 'bewertet', bewertet, 'haiku', haiku, 'raum_tage', rtage))
  on conflict (woche_bis) do update set erstellt_at = excluded.erstellt_at, urteil = excluded.urteil,
    text = excluded.text, daten = excluded.daten;

  perform protokoll_add('ki', null, 'Wochenvergleich ' || to_char(v_von, 'DD.MM.') || '–' || to_char(v_bis, 'DD.MM.') || ': ' || u_vor, txt);
  return jsonb_build_object('woche_bis', v_bis, 'urteil', u_vor, 'text', txt);
end $$;

grant execute on function public.ki_woche_kennzahlen(date) to authenticated;

-- 4) Bilanz: Regel-Ideen mitzählen, letzter Wochenvergleich ---------------------------------------------
create or replace function public.ki_haiku_bilanz(p_tage integer default 28)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with v as (
    select case when quelle = 'haiku' then 'haiku' else 'regeln' end as von, *
    from ki_vorschlaege
    where art in ('vorschlag', 'regel') and quelle in ('haiku', 'tagesanalyse')
      and created_at > now() - make_interval(days => p_tage)
  ),
  je as (
    select von, jsonb_build_object(
      'vorgeschlagen', count(*),
      'regel_ideen',   count(*) filter (where art = 'regel'),
      'genehmigt',     count(*) filter (where status in ('genehmigt', 'geaendert', 'umgesetzt')),
      'abgelehnt',     count(*) filter (where status = 'abgelehnt'),
      'offen',         count(*) filter (where status = 'offen'),
      'besser',        count(*) filter (where coalesce(wirkung_woche->>'urteil', wirkung->>'urteil') = 'besser'),
      'waermer',       count(*) filter (where wirkung_woche->>'urteil' = 'wärmer'),
      'gleich',        count(*) filter (where coalesce(wirkung_woche->>'urteil', wirkung->>'urteil') = 'gleich'),
      'schlechter',    count(*) filter (where coalesce(wirkung_woche->>'urteil', wirkung->>'urteil') = 'schlechter')
    ) as z
    from v group by von
  ),
  l as (
    select count(*) as laeufe,
           count(*) filter (where ok) as ok,
           count(*) filter (where plateau) as plateau,
           coalesce(sum(input_tokens), 0) as tin,
           coalesce(sum(output_tokens), 0) as tout,
           (select count(*) from ki_vorschlaege where quelle = 'haiku' and art = 'info'
              and created_at > now() - make_interval(days => p_tage)) as hinweise
    from ki_haiku_lauf where tag > current_date - p_tage
  )
  select jsonb_build_object(
    'tage', p_tage,
    'haiku',  coalesce((select z from je where von = 'haiku'),  '{}'::jsonb),
    'regeln', coalesce((select z from je where von = 'regeln'), '{}'::jsonb),
    'laeufe', l.laeufe, 'laeufe_ok', l.ok, 'plateau_meldungen', l.plateau, 'hinweise', l.hinweise,
    'kosten_usd', round((l.tin * 0.10 + l.tout * 0.50) / 1000000.0, 4),
    'aktiv', (select (value->>'aktiv')::boolean from system_settings where key = 'ki_haiku'),
    'regel_umsetzen', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'titel', titel, 'am', entschieden_at) order by entschieden_at)
                                  from ki_vorschlaege where art = 'regel' and status = 'genehmigt' and umgesetzt_at is null), '[]'::jsonb),
    'wochen', coalesce((select jsonb_agg(jsonb_build_object('bis', woche_bis, 'von', woche_von, 'urteil', urteil, 'text', text,
                                  'netz_batt_je_hgt', daten->'woche'->'netz_batt_je_hgt', 'urteil_basis', daten->>'urteil_basis') order by woche_bis desc)
                          from (select * from ki_wochen_vergleich order by woche_bis desc limit 6) w), '[]'::jsonb)
  )
  from l;
$$;

grant execute on function public.ki_haiku_bilanz(integer) to authenticated;

-- 5) Einmal pro Woche: Montag 09:30 UTC = 10:30 Wien (Winter), 11:30 (Sommer) – nach der Tagesanalyse 10:00
select cron.unschedule('ki-wochenvergleich') where exists (select 1 from cron.job where jobname = 'ki-wochenvergleich');
select cron.schedule('ki-wochenvergleich', '30 9 * * 1', $$select public.ki_wochen_vergleich_rechnen()$$);

-- Gleich jetzt die letzten zwei Wochen rechnen (Vergleichsbasis sichtbar)
select public.ki_wochen_vergleich_rechnen(date '2026-11-23');
select public.ki_wochen_vergleich_rechnen(date '2026-11-30');
