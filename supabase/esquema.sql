-- Esquema de Supabase para recuerdos-amor.
-- Pegar completo en Supabase > SQL Editor > New query > Run. Se puede ejecutar más de una vez.

-- 1. Tabla única: cada registro de la app es una fila { id, kind, date, data }
create table if not exists public.items (
  id text primary key,
  kind text not null,
  date bigint,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists items_kind_idx on public.items (kind);

-- Acceso con la clave pública (igual que la Mock API: quien tenga la URL puede leer y escribir)
alter table public.items enable row level security;
drop policy if exists "items acceso publico" on public.items;
create policy "items acceso publico" on public.items
  for all to anon, authenticated using (true) with check (true);
grant select, insert, update, delete on public.items to anon, authenticated;

-- 2. Bucket público para fotos y videos (máx. 50 MB por archivo, el límite del plan gratis)
insert into storage.buckets (id, name, public, file_size_limit)
values ('fotos', 'fotos', true, 52428800)
on conflict (id) do update set public = true, file_size_limit = 52428800;

drop policy if exists "fotos leer" on storage.objects;
drop policy if exists "fotos subir" on storage.objects;
drop policy if exists "fotos actualizar" on storage.objects;
drop policy if exists "fotos borrar" on storage.objects;
create policy "fotos leer" on storage.objects for select to anon, authenticated using (bucket_id = 'fotos');
create policy "fotos subir" on storage.objects for insert to anon, authenticated with check (bucket_id = 'fotos');
create policy "fotos actualizar" on storage.objects for update to anon, authenticated using (bucket_id = 'fotos') with check (bucket_id = 'fotos');
create policy "fotos borrar" on storage.objects for delete to anon, authenticated using (bucket_id = 'fotos');
