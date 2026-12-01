BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('acesso_porta:migracao:001', 0));
-- Não adotar objetos ou roles preexistentes cuja autoridade não possa ser comprovada.
DO $$
DECLARE r record;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='acesso_porta') AND
     (to_regclass('acesso_porta.leitores') IS NULL OR to_regclass('acesso_porta.pareamentos') IS NULL) THEN
    RAISE EXCEPTION 'Schema acesso_porta preexistente incompleto';
  END IF;
  FOR r IN SELECT * FROM pg_roles WHERE rolname IN ('acesso_porta_app','acesso_porta_login') LOOP
    IF r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls OR
       (r.rolname='acesso_porta_app' AND (r.rolcanlogin OR r.rolinherit)) OR
       (r.rolname='acesso_porta_login' AND (NOT r.rolcanlogin OR NOT r.rolinherit)) THEN
      RAISE EXCEPTION 'Role preexistente incompatível: %', r.rolname;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles member ON member.oid=m.member JOIN pg_roles parent ON parent.oid=m.roleid
    WHERE member.rolname IN ('acesso_porta_app','acesso_porta_login') AND NOT (member.rolname='acesso_porta_login' AND parent.rolname='acesso_porta_app' AND NOT m.admin_option AND m.inherit_option AND m.set_option)) THEN
    RAISE EXCEPTION 'Associação preexistente de roles incompatível';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles member ON member.oid=m.member JOIN pg_roles parent ON parent.oid=m.roleid
    WHERE parent.rolname IN ('acesso_porta_app','acesso_porta_login') AND NOT (parent.rolname='acesso_porta_app' AND member.rolname='acesso_porta_login')) THEN
    RAISE EXCEPTION 'Role de acesso possui membros não autorizados';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='acesso_porta_app') THEN
    CREATE ROLE acesso_porta_app NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='acesso_porta_login') THEN
    CREATE ROLE acesso_porta_login LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 5;
  END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS acesso_porta;
CREATE TABLE IF NOT EXISTS acesso_porta.leitores (
  leitor_id smallint PRIMARY KEY CHECK (leitor_id BETWEEN 1 AND 3),
  sala_id uuid NOT NULL UNIQUE,
  credencial_hash text UNIQUE,
  revogado_em timestamptz,
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CHECK ((leitor_id = 1 AND sala_id = '20000000-0000-4000-8000-000000000001') OR
         (leitor_id = 2 AND sala_id = '20000000-0000-4000-8000-000000000002') OR
         (leitor_id = 3 AND sala_id = '20000000-0000-4000-8000-000000000003'))
);
CREATE TABLE IF NOT EXISTS acesso_porta.pareamentos (
  codigo_hash text PRIMARY KEY,
  leitor_id smallint NOT NULL REFERENCES acesso_porta.leitores(leitor_id),
  expira_em timestamptz NOT NULL,
  consumido_em timestamptz
);
CREATE TEMP TABLE modelo_leitores (
  leitor_id smallint PRIMARY KEY CHECK (leitor_id BETWEEN 1 AND 3),
  sala_id uuid NOT NULL UNIQUE,
  credencial_hash text UNIQUE,
  revogado_em timestamptz,
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CHECK ((leitor_id = 1 AND sala_id = '20000000-0000-4000-8000-000000000001') OR
         (leitor_id = 2 AND sala_id = '20000000-0000-4000-8000-000000000002') OR
         (leitor_id = 3 AND sala_id = '20000000-0000-4000-8000-000000000003'))
) ON COMMIT DROP;
CREATE TEMP TABLE modelo_pareamentos (
  codigo_hash text PRIMARY KEY,
  leitor_id smallint NOT NULL REFERENCES modelo_leitores(leitor_id),
  expira_em timestamptz NOT NULL,
  consumido_em timestamptz
) ON COMMIT DROP;
-- Recusa estrutura preexistente incompatível antes de conceder acesso.
DO $$
DECLARE assinatura text; restricoes text[];
BEGIN
  IF (SELECT nspowner FROM pg_namespace WHERE nspname='acesso_porta') <> (SELECT oid FROM pg_roles WHERE rolname=current_user) THEN RAISE EXCEPTION 'Proprietário do schema incompatível'; END IF;
  SELECT string_agg(table_name||'.'||column_name||':'||data_type||':'||is_nullable||':'||coalesce(column_default,''), '|' ORDER BY table_name,ordinal_position) INTO assinatura
  FROM information_schema.columns WHERE table_schema='acesso_porta' AND table_name IN ('leitores','pareamentos');
  IF assinatura IS DISTINCT FROM 'leitores.leitor_id:smallint:NO:|leitores.sala_id:uuid:NO:|leitores.credencial_hash:text:YES:|leitores.revogado_em:timestamp with time zone:YES:|leitores.atualizado_em:timestamp with time zone:NO:now()|pareamentos.codigo_hash:text:NO:|pareamentos.leitor_id:smallint:NO:|pareamentos.expira_em:timestamp with time zone:NO:|pareamentos.consumido_em:timestamp with time zone:YES:' THEN
    RAISE EXCEPTION 'Colunas ou defaults incompatíveis';
  END IF;
  SELECT array_agg(conname ORDER BY conname) INTO restricoes FROM pg_constraint WHERE conrelid IN ('acesso_porta.leitores'::regclass,'acesso_porta.pareamentos'::regclass);
  IF restricoes IS DISTINCT FROM ARRAY['leitores_check','leitores_credencial_hash_key','leitores_leitor_id_check','leitores_pkey','leitores_sala_id_key','pareamentos_leitor_id_fkey','pareamentos_pkey']::text[] THEN RAISE EXCEPTION 'Restrições incompatíveis'; END IF;
  IF EXISTS (
    (SELECT contype, pg_get_constraintdef(oid) AS definicao, condeferrable, condeferred, convalidated FROM pg_constraint WHERE conrelid='acesso_porta.leitores'::regclass
     EXCEPT SELECT contype, pg_get_constraintdef(oid), condeferrable, condeferred, convalidated FROM pg_constraint WHERE conrelid='modelo_leitores'::regclass)
    UNION ALL
    (SELECT contype, regexp_replace(pg_get_constraintdef(oid), 'REFERENCES [^ (]+', 'REFERENCES MODELO') AS definicao, condeferrable, condeferred, convalidated FROM pg_constraint WHERE conrelid='acesso_porta.pareamentos'::regclass
     EXCEPT SELECT contype, regexp_replace(pg_get_constraintdef(oid), 'REFERENCES [^ (]+', 'REFERENCES MODELO'), condeferrable, condeferred, convalidated FROM pg_constraint WHERE conrelid='modelo_pareamentos'::regclass)
  ) OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='acesso_porta.pareamentos'::regclass AND contype='f' AND confrelid='acesso_porta.leitores'::regclass) THEN
    RAISE EXCEPTION 'Definição das restrições incompatível';
  END IF;
  IF (SELECT count(*) FROM pg_class WHERE relnamespace='acesso_porta'::regnamespace AND relkind IN ('r','p','v','m','f','S')) <> 2 THEN RAISE EXCEPTION 'Objetos inesperados no schema'; END IF;
  IF EXISTS (SELECT 1 FROM pg_class WHERE oid IN ('acesso_porta.leitores'::regclass,'acesso_porta.pareamentos'::regclass) AND (relowner <> (SELECT oid FROM pg_roles WHERE rolname=current_user) OR relkind <> 'r' OR relrowsecurity OR relforcerowsecurity)) OR
     EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid IN ('acesso_porta.leitores'::regclass,'acesso_porta.pareamentos'::regclass) AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'Proprietário, tipo, RLS ou gatilhos incompatíveis';
  END IF;
END $$;
REVOKE ALL ON SCHEMA acesso_porta FROM PUBLIC, acesso_porta_app, acesso_porta_login;
REVOKE ALL ON ALL TABLES IN SCHEMA acesso_porta FROM PUBLIC, acesso_porta_app, acesso_porta_login;
REVOKE ALL (leitor_id, sala_id, credencial_hash, revogado_em, atualizado_em) ON acesso_porta.leitores FROM PUBLIC, acesso_porta_app, acesso_porta_login;
REVOKE ALL (codigo_hash, leitor_id, expira_em, consumido_em) ON acesso_porta.pareamentos FROM PUBLIC, acesso_porta_app, acesso_porta_login;
GRANT USAGE ON SCHEMA acesso_porta TO acesso_porta_app;
GRANT SELECT ON acesso_porta.leitores, acesso_porta.pareamentos TO acesso_porta_app;
GRANT UPDATE (credencial_hash, revogado_em, atualizado_em) ON acesso_porta.leitores TO acesso_porta_app;
GRANT UPDATE (consumido_em) ON acesso_porta.pareamentos TO acesso_porta_app;
GRANT acesso_porta_app TO acesso_porta_login WITH INHERIT TRUE, SET TRUE, ADMIN FALSE;
DO $$ BEGIN EXECUTE format('GRANT CONNECT ON DATABASE %I TO acesso_porta_login', current_database()); END $$;
DO $$
BEGIN
  IF has_schema_privilege('acesso_porta_login','acesso_porta','CREATE') OR
     has_database_privilege('acesso_porta_login',current_database(),'CREATE') OR
     has_column_privilege('acesso_porta_login','acesso_porta.leitores','leitor_id','UPDATE') OR
     has_column_privilege('acesso_porta_login','acesso_porta.leitores','sala_id','UPDATE') OR
     has_table_privilege('acesso_porta_login','acesso_porta.leitores','INSERT,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
     EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('usuarios','salas','reservas','chaves','notificacoes') AND c.relkind IN ('r','p','v','m','f') AND has_table_privilege('acesso_porta_login',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) THEN
    RAISE EXCEPTION 'Permissões efetivas excessivas';
  END IF;
END $$;
COMMIT;
