-- Stand-ins for the parts of Supabase and the service CRM that the AI OS migrations use, for
-- a plain Postgres. Tables and permission functions are the CRM's own definitions (from
-- supabase/backups/full_metadata.sql). Used by testMigration.sh; never applied to a project.
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema if not exists auth;
grant usage on schema auth, public to anon, authenticated, service_role;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant execute on function auth.uid() to anon, authenticated, service_role;
create schema if not exists storage;
grant usage on schema storage to authenticated, service_role;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to authenticated, service_role;
create or replace function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;

CREATE TABLE public.users (
    id uuid NOT NULL,
    email text NOT NULL,
    full_name text,
    role text DEFAULT 'staff'::text NOT NULL,
    branch text,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT users_role_check CHECK ((role = ANY (ARRAY['admin'::text, 'manager'::text, 'staff'::text, 'viewer'::text, 'driver'::text])))
);

CREATE TABLE public.modules (
    id integer NOT NULL,
    name text NOT NULL,
    label text NOT NULL,
    description text,
    icon text,
    route text,
    sort_order integer DEFAULT 0,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    nav_group text
);

CREATE TABLE public.user_module_permissions (
    id integer NOT NULL,
    user_id uuid NOT NULL,
    module_id integer NOT NULL,
    can_view boolean DEFAULT false,
    can_modify boolean DEFAULT false,
    can_delete boolean DEFAULT false,
    granted_by uuid,
    granted_at timestamp with time zone DEFAULT now()
);

CREATE TABLE public.employee_master (
    id bigint NOT NULL,
    employee_code text NOT NULL,
    employee_name text NOT NULL,
    location text,
    department text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    fuel_type text,
    role text,
    bank_name text,
    account_number text,
    ifsc text,
    is_active boolean DEFAULT true NOT NULL,
    mobile_no text,
    CONSTRAINT employee_master_department_bodyshop_canonical_chk CHECK (((department IS NULL) OR (upper(replace(btrim(department), ' '::text, ''::text)) <> 'BODYSHOP'::text) OR (btrim(department) = 'BODY SHOP'::text))),
    CONSTRAINT employee_master_mobile_no_digits_chk CHECK (((mobile_no IS NULL) OR (mobile_no ~ '^[0-9]{10}$'::text)))
);

CREATE TABLE public.user_employee_links (
    id bigint NOT NULL,
    user_id uuid NOT NULL,
    employee_code text NOT NULL,
    dealer_code text NOT NULL,
    is_primary boolean DEFAULT true NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

alter table public.users add primary key (id);
alter table public.modules alter column id add generated always as identity, add primary key (id), add unique (name);
alter table public.user_module_permissions alter column id add generated always as identity, add unique (user_id, module_id);
alter table public.employee_master add primary key (id);
alter table public.user_employee_links alter column id add generated always as identity;

CREATE FUNCTION public.is_admin() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users
    WHERE id = auth.uid()
      AND is_active = true
      AND role = ANY (ARRAY['admin'::text, 'super_admin'::text])
  );
$$;

CREATE FUNCTION public.get_my_permissions(p_module text) RETURNS TABLE(can_view boolean, can_modify boolean, can_delete boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    AS $$
  SELECT p.can_view, p.can_modify, p.can_delete
  FROM public.user_module_permissions p
  JOIN public.modules m ON m.id = p.module_id
  WHERE p.user_id = auth.uid()
    AND m.name = p_module
    AND m.is_active = true;
$$;

CREATE FUNCTION public.has_module_view(p_module text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    AS $$
  SELECT
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.get_my_permissions(p_module) p
      WHERE COALESCE(p.can_view, false) = true
    );
$$;

CREATE FUNCTION public.has_module_modify(p_module text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    AS $$
  SELECT
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.get_my_permissions(p_module) p
      WHERE COALESCE(p.can_modify, false) = true
    );
$$;

CREATE FUNCTION public.has_module_delete(p_module text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    AS $$
  SELECT
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.get_my_permissions(p_module) p
      WHERE COALESCE(p.can_delete, false) = true
    );
$$;

-- Test people: test_user(id, name, role, active, view, modify, delete).
create function public.test_user(p_id uuid, p_name text, p_role text, p_active boolean, p_view boolean, p_modify boolean, p_delete boolean)
returns void language sql as $$
  insert into public.users(id, email, full_name, role, is_active) values (p_id, p_id || '@test.invalid', p_name, p_role, p_active) on conflict do nothing;
  insert into public.user_module_permissions(user_id, module_id, can_view, can_modify, can_delete)
  select p_id, m.id, p_view, p_modify, p_delete from public.modules m where m.name = 'ai_control_centre' on conflict do nothing;
$$;
-- The project's own default privileges: every new object is open to anon and authenticated
-- until the migration revokes it, so a missing revoke fails the assertions here too.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
