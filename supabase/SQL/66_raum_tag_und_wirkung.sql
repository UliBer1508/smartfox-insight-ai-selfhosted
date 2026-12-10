-- 66 · Heizstrom je Raum dauerhaft + eine Wirkungsmessung statt drei (10.12.2026)
-- doc/FIX-WIRKUNG-UND-RAEUME-2026-12-10.md
--
-- Uli (10.12.2026): „Warum wird die KI nicht besser?“ – Nachrechnung mit den Daten 02.11.–09.12.2026:
--   * Die Wirkung von Vorschlägen wurde an drei Stellen verschieden gemessen (App-Tabelle 3 Tage Netz, Tagesanalyse 3 Tage
--     Tagesnote, Wochenvergleich 7 Tage Netz+Batterie je Heizgradtag). Alle drei messen vor allem Wetter und Auto/Warmwasser.
--   * Der Heizstrom hängt in diesem Haus kaum von der Außentemperatur ab (R² 0,01), stark aber von der Sonne
--     (≈ −0,6 kWh Heizung je kWh PV) → „kWh je Heizgradtag“ ist kein faires Maß.
--   * Auf Hausebene schwankt der Heizstrom ±11 kWh/Tag – eine einzelne Änderung ist dort nicht erkennbar; je Raum teils schon.
--   * Raumwerte (room_temperature_samples) werden nach ~14 Tagen gelöscht → Monat/Jahr je Raum unmöglich.
--
-- 1) raum_tag: Heizstrom und Temperaturen je Raum und Tag, dauerhaft (nachts aus ki_raum_energie gesichert).
-- 2) raum_verlauf(von, bis): je Raum kWh, Anteil, Wert zum Netzpreis, Wärmebedarf je °C, Hinweis „Gebäude“.
-- 3) ki_wirkung(id): EINE Messung je genehmigter Änderung – 7 Tage vorher / 7 Tage nachher, dort gemessen, wo die
--    Änderung wirkt (Raum bzw. Haus), Sonne herausgerechnet (aus den Tagen vorher gelernt), mit Unsicherheit.
--    Urteil: weniger | mehr | nicht messbar | nicht trennbar | zu früh.
-- 4) ki_wirkung_aktualisieren(): schreibt das Ergebnis nach ki_vorschlaege.wirkung (ersetzt den 3-Tage-Bericht).
-- 5) Wochenvergleich (SQL 64) nutzt diese Messung statt eigener Rechnung; Bilanz zählt die neuen Urteile.
-- 6) pg_cron: nachts sichern und Wirkung aktualisieren (reines SQL, klein).
-- Wiederholbar.

-- 1) Tabelle ---------------------------------------------------------------------------------------------
create table if not exists public.raum_tag (
  tag         date not null,
  room_id     uuid not null references public.rooms(id) on delete cascade,
  heiz_h      numeric,
  kwh         numeric,          -- Heizstunden × gemessene Raumleistung
  t_min       numeric,
  t_mittel    numeric,
  t_max       numeric,
  abwesend_h  numeric,
  messwerte   integer,
  aussen_avg  numeric,          -- Tagesmittel Außentemperatur (weather_data)
  pv_kwh      numeric,          -- PV des Hauses an diesem Tag (energie_tag) – für die Sonnen-Korrektur
  erstellt_at timestamptz not null default now(),
  primary key (tag, room_id)
);
comment on table public.raum_tag is 'Heizstrom und Temperaturen je Raum und Tag, dauerhaft (SQL 66). Quelle ki_raum_energie; Rohdaten werden nach ~14 Tagen gelöscht.';
alter table public.raum_tag enable row level security;
drop policy if exists "Authenticated read" on public.raum_tag;
create policy "Authenticated read" on public.raum_tag for select to authenticated using (auth.uid() is not null);

-- Sichern: nur Tage mit genug Messwerten (≥ 200 von ~288 je Raum, sonst ist der Tag unvollständig)
create or replace function public.raum_tag_sichern(p_von date, p_bis date)
returns integer
language plpgsql security definer set search_path = public
as $$
declare n integer;
begin
  insert into raum_tag as z (tag, room_id, heiz_h, kwh, t_min, t_mittel, t_max, abwesend_h, messwerte, aussen_avg, pv_kwh, erstellt_at)
  select k.tag, k.room_id, k.heiz_h, k.kwh, k.t_min, k.t_mittel, k.t_max, k.abwesend_h, k.messwerte,
         (select round(avg(w.temperature_c)::numeric, 1) from weather_data w
           where w.timestamp >= (k.tag::timestamp at time zone 'Europe/Vienna')
             and w.timestamp <  ((k.tag + 1)::timestamp at time zone 'Europe/Vienna')),
         (select e.pv_kwh from energie_tag e where e.tag = k.tag),
         now()
    from ki_raum_energie(p_von, p_bis) k
   where k.messwerte >= 200
  on conflict (tag, room_id) do update set
    heiz_h = excluded.heiz_h, kwh = excluded.kwh, t_min = excluded.t_min, t_mittel = excluded.t_mittel, t_max = excluded.t_max,
    abwesend_h = excluded.abwesend_h, messwerte = excluded.messwerte, aussen_avg = excluded.aussen_avg, pv_kwh = excluded.pv_kwh,
    erstellt_at = now();
  get diagnostics n = row_count;
  return n;
end $$;

-- 2) Verlauf je Raum für einen Zeitraum [p_von, p_bis) – wie die Verlauf-Ansicht (bis ausschließlich) ----------
create or replace function public.raum_verlauf(p_von date, p_bis date)
returns jsonb
language sql stable security definer set search_path = public
as $$
  with t as (
    select rt.*, r.name, r.priority, r.wait_min_temp,
           coalesce(e.bezug_ct, (select bezug_ct from energie_tag where bezug_ct is not null order by tag desc limit 1)) as ct
      from raum_tag rt join rooms r on r.id = rt.room_id left join energie_tag e on e.tag = rt.tag
     where rt.tag >= p_von and rt.tag < p_bis
  ),
  je as (
    select room_id, min(name) as raum, min(priority) as prio, count(*) as tage,
           sum(kwh) as kwh, avg(kwh) as kwh_tag, sum(kwh * ct / 100.0) as eur,
           avg(t_mittel) as t_mittel,
           -- Wärmebedarf je °C: mittlere Heizleistung / mittlerer Unterschied innen–außen (nur Tage mit ≥ 3 °C Unterschied)
           case when count(*) filter (where t_mittel - aussen_avg >= 3) >= 5
                then avg(kwh) filter (where t_mittel - aussen_avg >= 3) * 1000 / 24
                     / nullif(avg(t_mittel - aussen_avg) filter (where t_mittel - aussen_avg >= 3), 0) end as w_je_k,
           count(*) filter (where t_min < wait_min_temp - 0.3) as tage_unter_min
      from t group by room_id
  ),
  ges as (select sum(kwh) as kwh from je),
  med as (select percentile_cont(0.5) within group (order by w_je_k) as m from je where w_je_k > 1)
  select jsonb_build_object(
    'von', p_von, 'bis', p_bis,
    'tage', (select count(distinct tag) from t),
    'daten_seit', (select min(tag) from raum_tag),
    'kwh', round((select kwh from ges), 1),
    'median_w_je_k', round((select m from med)::numeric, 1),
    'raeume', coalesce((select jsonb_agg(jsonb_build_object(
        'room_id', je.room_id, 'raum', je.raum, 'tage', je.tage,
        'kwh', round(je.kwh, 1), 'kwh_tag', round(je.kwh_tag, 2), 'eur', round(je.eur, 2),
        'anteil_pct', round(je.kwh / nullif((select kwh from ges), 0) * 100),
        't_mittel', round(je.t_mittel, 1),
        'w_je_k', round(je.w_je_k, 1),
        -- Gebäude-Thema: braucht je °C mehr als doppelt so viel wie der mittlere Raum (Decke, Dach, Raumhöhe …)
        'gebaeude', coalesce(je.w_je_k > 2 * (select m from med), false),
        'tage_unter_min', je.tage_unter_min) order by je.kwh desc nulls last, je.prio) from je), '[]'::jsonb));
$$;
grant execute on function public.raum_verlauf(date, date) to authenticated;

-- 3) Wirkung einer genehmigten Änderung ----------------------------------------------------------------------
-- Vorher = 7 Tage vor dem Tag der Änderung, nachher = 7 Tage danach (der Tag selbst zählt nicht).
-- Sonnen-Korrektur: Heizstrom = a + b·PV, gelernt NUR aus den Tagen vorher (sonst würde die Änderung mitgelernt).
-- Unsicherheit = 2 × Reststreuung vorher × √(1/n_vorher + 1/n_nachher) (≈ 95 %).
-- Überlagert: eine andere genehmigte Änderung ±7 Tage, die denselben Raum oder das ganze Haus betrifft. Ausgenommen
-- die Batterie-Grenze: sie verschiebt nur den Zeitpunkt, nicht die Menge Heizstrom (Nachrechnung 10.12.2026).
create or replace function public.ki_wirkung(p_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  v      record;
  d      date;
  heute  date := (now() at time zone 'Europe/Vienna')::date;
  min_j  numeric;
  a numeric; b numeric; sd numeric;
  nv int; nn int; kv numeric; kn numeric; erw numeric; delta numeric; unsich numeric;
  uv numeric; un numeric;
  ueb jsonb;
  wt jsonb;
  urt text;
begin
  select * into v from ki_vorschlaege where id = p_id;
  if v is null then return null; end if;
  d := (coalesce(v.umgesetzt_at, v.entschieden_at) at time zone 'Europe/Vienna')::date;
  if d is null then return null; end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'titel', o.titel) order by o.entschieden_at), '[]'::jsonb) into ueb
    from ki_vorschlaege o
   where o.id <> v.id
     and ((o.art in ('vorschlag', 'ruecknahme') and o.status in ('genehmigt', 'geaendert')) or (o.art = 'regel' and o.umgesetzt_at is not null))
     and coalesce(o.parameter_key, '') <> 'heating_min_battery_soc'
     and (coalesce(o.umgesetzt_at, o.entschieden_at) at time zone 'Europe/Vienna')::date between d - 7 and d + 7
     and (v.room_id is null or o.room_id is null or o.room_id = v.room_id);

  -- Tageswerte vorher/nachher als JSON (keine temporäre Tabelle – Funktion bleibt lesend)
  if v.room_id is not null then
    select wait_min_temp into min_j from rooms where id = v.room_id;
    select coalesce(jsonb_agg(jsonb_build_object('kwh', rt.kwh, 'pv', rt.pv_kwh,
             'unter', case when rt.t_min < min_j - 0.3 then 1 else 0 end, 'nach', rt.tag > d)), '[]'::jsonb) into wt
      from raum_tag rt
     where rt.room_id = v.room_id and rt.tag between d - 7 and d + 7 and rt.tag <> d and rt.tag < heute
       and rt.kwh is not null and rt.pv_kwh is not null;
  else
    select coalesce(jsonb_agg(jsonb_build_object('kwh', e.heizung_kwh, 'pv', e.pv_kwh,
             'unter', coalesce(e.raum_h_nacht_unter, 0), 'nach', e.tag > d)), '[]'::jsonb) into wt
      from energie_tag e
     where e.tag between d - 7 and d + 7 and e.tag <> d and e.tag < heute
       and e.heizung_kwh is not null and e.pv_kwh is not null and e.stunden >= 20;
  end if;

  with w as (select * from jsonb_to_recordset(wt) as x(kwh numeric, pv numeric, unter numeric, nach boolean))
  select count(*), avg(kwh), regr_intercept(kwh, pv), regr_slope(kwh, pv), sum(unter) into nv, kv, a, b, uv from w where not nach;
  with w as (select * from jsonb_to_recordset(wt) as x(kwh numeric, pv numeric, unter numeric, nach boolean))
  select count(*), avg(kwh), sum(unter) into nn, kn, un from w where nach;
  if b is null then b := 0; a := kv; end if;          -- keine Streuung der Sonne vorher → nur Mittelwert
  with w as (select * from jsonb_to_recordset(wt) as x(kwh numeric, pv numeric, unter numeric, nach boolean))
  select sqrt(sum((kwh - (a + b * pv))^2) / greatest(nv - 2, 1)) into sd from w where not nach;
  with w as (select * from jsonb_to_recordset(wt) as x(kwh numeric, pv numeric, unter numeric, nach boolean))
  select avg(a + b * pv), avg(kwh - (a + b * pv)) into erw, delta from w where nach;
  unsich := case when nv > 0 and nn > 0 then 2 * sd * sqrt(1.0 / nv + 1.0 / nn) end;

  urt := case
    when nn < 3 and d + 8 > heute then 'zu früh'        -- die 7 Tage danach sind noch nicht vorbei
    when nv < 5 or nn < 3 then 'nicht messbar'          -- zu wenig Daten (Raumdaten erst ab 26.11.2026)
    when kv < 0.3 then 'nicht messbar'                  -- Raum heizt praktisch nicht (unter 0,3 kWh am Tag)
    when jsonb_array_length(ueb) > 0 then 'nicht trennbar'
    when abs(delta) <= unsich then 'nicht messbar'
    when delta < 0 then 'weniger'
    else 'mehr' end;

  return jsonb_build_object(
    'version', 2, 'urteil', urt, 'final', nn >= 7 or d + 8 <= heute, 'ab', d,
    'ebene', case when v.room_id is not null then 'raum' else 'haus' end,
    'raum', (select name from rooms where id = v.room_id),
    'mass', case when v.room_id is not null then 'Heizstrom dieses Raums je Tag, Sonne herausgerechnet'
                 else 'Heizstrom des Hauses je Tag, Sonne herausgerechnet' end,
    'tage_vorher', nv, 'tage_nachher', nn,
    'kwh_tag_vorher', round(kv, 2), 'kwh_tag_nachher', round(kn, 2), 'kwh_tag_erwartet', round(erw, 2),
    'aenderung_pct', case when nv >= 5 and kv >= 0.3 and delta is not null then round(delta / kv * 100) end,
    'unsicherheit_pct', case when nv >= 5 and kv >= 0.3 and unsich is not null then round(unsich / kv * 100) end,
    'sonne_kwh_je_kwh_pv', round(b, 3),
    'unter_min_vorher', uv, 'unter_min_nachher', un,
    'unter_min_einheit', case when v.room_id is not null then 'Tage' else 'Raum-Stunden nachts' end,
    'ueberlagert', ueb,
    'grund', case when urt = 'nicht messbar' and (nv < 5 or nn < 3) then 'zu wenig Tage mit Raumdaten (erst ab 26.11.2026 gespeichert)'
                  when urt = 'nicht messbar' and kv < 0.3 then 'Raum heizt praktisch nicht'
                  when urt = 'nicht messbar' then 'Änderung kleiner als die Messunsicherheit' end,
    'berechnet_at', now());
end $$;
grant execute on function public.ki_wirkung(uuid) to authenticated;

-- 4) Für alle genehmigten Änderungen schreiben (bis das Urteil nach 7 Tagen fest ist) -------------------------
create or replace function public.ki_wirkung_aktualisieren(p_seit date default null)
returns integer
language plpgsql security definer set search_path = public
as $$
declare r record; w jsonb; n integer := 0;
begin
  for r in
    select id from ki_vorschlaege
     where ((art in ('vorschlag', 'ruecknahme') and status in ('genehmigt', 'geaendert') and entschieden_at is not null)
            or (art = 'regel' and umgesetzt_at is not null))
       and (coalesce(umgesetzt_at, entschieden_at) at time zone 'Europe/Vienna')::date
           >= coalesce(p_seit, (now() at time zone 'Europe/Vienna')::date - 21)
       and (wirkung is null or coalesce((wirkung->>'version')::int, 1) < 2 or not coalesce((wirkung->>'final')::boolean, false)
            or p_seit is not null)
  loop
    w := ki_wirkung(r.id);
    if w is not null then
      update ki_vorschlaege set wirkung = w, wirkung_at = now() where id = r.id;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- 5) Wochenvergleich: Wirkung je Änderung aus ki_wirkung statt eigener Rechnung --------------------------------
-- (Wochen-Kennzahlen des Hauses unverändert wie SQL 64; die Raum-Tage stehen jetzt in raum_tag statt im JSON.)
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
  haiku    jsonb;
  txt      text;
  pct      text;
begin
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

  -- Wirkung: dieselbe Messung wie überall (ki_wirkung), für Änderungen, deren 7 Tage danach in dieser Woche voll wurden
  perform ki_wirkung_aktualisieren();
  select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'quelle', v.quelle, 'titel', v.titel,
           'raum', (select name from rooms where id = v.room_id)) || v.wirkung order by coalesce(v.umgesetzt_at, v.entschieden_at)), '[]'::jsonb)
    into bewertet
    from ki_vorschlaege v
   where coalesce((v.wirkung->>'version')::int, 1) = 2 and (v.wirkung->>'final')::boolean
     and ((v.wirkung->>'ab')::date + 7) between v_von and v_bis;
  update ki_vorschlaege v set wirkung_woche = v.wirkung
   where coalesce((v.wirkung->>'version')::int, 1) = 2 and (v.wirkung->>'final')::boolean
     and ((v.wirkung->>'ab')::date + 7) between v_von and v_bis;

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
    txt := txt || format(' %s Änderung(en) nach 7 Tagen gemessen: %s weniger Heizstrom, %s mehr, %s nicht messbar, %s nicht trennbar.',
      jsonb_array_length(bewertet),
      (select count(*) from jsonb_array_elements(bewertet) z where z->>'urteil' = 'weniger'),
      (select count(*) from jsonb_array_elements(bewertet) z where z->>'urteil' = 'mehr'),
      (select count(*) from jsonb_array_elements(bewertet) z where z->>'urteil' = 'nicht messbar'),
      (select count(*) from jsonb_array_elements(bewertet) z where z->>'urteil' = 'nicht trennbar'));
  end if;

  insert into ki_wochen_vergleich (woche_bis, woche_von, erstellt_at, urteil, text, daten)
  values (v_bis, v_von, now(), u_vor, txt, jsonb_build_object(
    'woche', w_jetzt, 'vorwoche', w_vor, 'basis', w_basis, 'urteil_vorwoche', u_vor, 'urteil_basis', u_basis,
    'v3_seit', v_seit, 'aenderungen', aend, 'bewertet', bewertet, 'haiku', haiku))
  on conflict (woche_bis) do update set erstellt_at = excluded.erstellt_at, urteil = excluded.urteil,
    text = excluded.text, daten = excluded.daten;

  perform protokoll_add('ki', null, 'Wochenvergleich ' || to_char(v_von, 'DD.MM.') || '–' || to_char(v_bis, 'DD.MM.') || ': ' || u_vor, txt);
  return jsonb_build_object('woche_bis', v_bis, 'urteil', u_vor, 'text', txt);
end $$;

-- Bilanz: zählt die neuen Urteile (nur Messung Version 2)
create or replace function public.ki_haiku_bilanz(p_tage integer default 28)
returns jsonb
language sql stable security definer set search_path = public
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
      'weniger',       count(*) filter (where wirkung->>'version' = '2' and wirkung->>'urteil' = 'weniger'),
      'mehr',          count(*) filter (where wirkung->>'version' = '2' and wirkung->>'urteil' = 'mehr'),
      'nicht_messbar', count(*) filter (where wirkung->>'version' = '2' and wirkung->>'urteil' in ('nicht messbar', 'nicht trennbar'))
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

-- 6) Nachts: 02:41 Wien (01:41 UTC Winter, 03:41 Sommer) – kein anderer Job auf dieser Minute; energie_tag des Vortags
--    ist dann fertig (energie-verlauf :07), die Raum-Rohdaten sind noch da (Löschen erst nach ~14 Tagen, daily-cleanup 03:30 UTC).
--    Die letzten 3 Tage werden jede Nacht neu gesichert (falls ein Lauf ausfällt). ---------------------------------------
select cron.unschedule('raum-tag-sichern') where exists (select 1 from cron.job where jobname = 'raum-tag-sichern');
select cron.schedule('raum-tag-sichern', '41 1 * * *',
  $$select public.raum_tag_sichern(((now() at time zone 'Europe/Vienna')::date - 3), ((now() at time zone 'Europe/Vienna')::date - 1));
    select public.ki_wirkung_aktualisieren();$$);

-- Nachtrag: alles, was an Raumdaten noch da ist, sichern und alle Änderungen seit 01.11. neu messen
select public.raum_tag_sichern(date '2026-11-20', (now() at time zone 'Europe/Vienna')::date - 1);
select public.ki_wirkung_aktualisieren(date '2026-11-01');

-- Prüfen:
-- select count(*), min(tag), max(tag) from raum_tag;
-- select jsonb_pretty(raum_verlauf(date '2026-11-26', date '2026-12-10'));
-- select titel, wirkung->>'urteil', wirkung->>'aenderung_pct', wirkung->>'unsicherheit_pct' from ki_vorschlaege where wirkung->>'version' = '2' order by entschieden_at;
