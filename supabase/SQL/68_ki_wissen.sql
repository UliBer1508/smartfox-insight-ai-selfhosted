-- 68_ki_wissen.sql (26.12.2026) – Wissen für die KI (Vorbild: Hausverwaltung „Max: Gelerntes Wissen“, assistant_knowledge)
-- Konzept: doc/KONZEPT-KI-WISSEN-2026-12-26.md · wiederholbar
--
-- Uli schreibt auf, was die Messwerte nicht zeigen (z. B. „Warmwasser heizt dauernd nach, Besuch bis 03.01.“).
-- Gelesen von: ki-tagesanalyse (Regeln 4/5 und Haiku), App › Übersicht › „Heizung jetzt“.
-- Steuert nichts: pv-automation und heizplaner lesen diese Tabelle nicht.

create table if not exists public.ki_wissen (
  id                 uuid primary key default gen_random_uuid(),
  begriff            text not null check (length(trim(begriff)) between 1 and 120),
  bedeutung          text not null check (length(trim(bedeutung)) between 1 and 1000),
  kategorie          text not null default 'sonstiges'
                     check (kategorie in ('warmwasser', 'besuch', 'raum', 'geraet', 'regel', 'sonstiges')),
  aktiv              boolean not null default true,
  gueltig_von        date not null default (now() at time zone 'Europe/Vienna')::date,
  gueltig_bis        date,                                   -- letzter Tag, an dem es gilt; leer = unbegrenzt
  warmwasser_dauernd boolean not null default false,         -- Warmwasser heizt auch ohne Sonne nach
  raeume_genutzt     uuid[] not null default '{}',           -- rooms.id: genutzt, Min dort nicht senken
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint ki_wissen_zeitraum check (gueltig_bis is null or gueltig_bis >= gueltig_von)
);
comment on table public.ki_wissen is
  'Wissen für die KI (SQL 68): was die Messwerte nicht zeigen. Gelesen von ki-tagesanalyse und „Heizung jetzt“. Steuert nichts.';

drop trigger if exists ki_wissen_updated_at on public.ki_wissen;
create trigger ki_wissen_updated_at before update on public.ki_wissen
  for each row execute function public.update_updated_at_column();

alter table public.ki_wissen enable row level security;
drop policy if exists "Authenticated users full access" on public.ki_wissen;
create policy "Authenticated users full access" on public.ki_wissen for all to authenticated
  using (auth.uid() is not null) with check (auth.uid() is not null);

revoke all on public.ki_wissen from anon;
grant select, insert, update, delete on public.ki_wissen to authenticated;
grant all on public.ki_wissen to service_role;

-- Kontrolle: select begriff, aktiv, gueltig_von, gueltig_bis, warmwasser_dauernd, raeume_genutzt from public.ki_wissen;
