'use strict';

/**
 * Fecha o schema public para os papéis da API de dados do Supabase.
 *
 * O Supabase expõe o schema public pela Data API (PostgREST) com os papéis
 * "anon" e "authenticated", acessíveis com a chave pública do projeto. Este
 * sistema não usa essa API: tudo passa pela API NestJS, que conecta como dono
 * das tabelas. Então:
 * - RLS ligado em todas as tabelas, sem nenhuma política (nega tudo a quem não
 *   é dono); o dono continua acessando normalmente;
 * - privilégios de anon/authenticated revogados, inclusive para objetos futuros.
 *
 * Fora do Supabase (sem esses papéis), só o RLS é aplicado, sem efeito para o dono.
 * Toda migration que criar tabela nova deve terminar com
 * ALTER TABLE ... ENABLE ROW LEVEL SECURITY.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      DO $$
      DECLARE
        r record;
      BEGIN
        FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
          EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.tablename);
        END LOOP;

        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
           AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
          REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM anon, authenticated;
          REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
          REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;
          ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES    FROM anon, authenticated;
          ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
          ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
          -- Funções recebem EXECUTE para PUBLIC por padrão; anon herdaria por aí.
          REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
          ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
        END IF;
      END $$;
    `);
  },

  async down(queryInterface) {
    // Não devolve privilégios aos papéis públicos: só desliga o RLS.
    await queryInterface.sequelize.query(`
      DO $$
      DECLARE
        r record;
      BEGIN
        FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
          EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', r.tablename);
        END LOOP;
      END $$;
    `);
  },
};
