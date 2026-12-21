'use strict';

/** Cadastros: cores, tipos de peça, tamanhos, estampas e itens de estoque. */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE colors (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        name_norm text NOT NULL UNIQUE,
        hex text CHECK (hex IS NULL OR hex ~ '^#[0-9a-fA-F]{6}$'),
        active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE garment_types (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL UNIQUE,
        is_default boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX garment_types_single_default ON garment_types (is_default) WHERE is_default;

      CREATE TABLE sizes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        code text NOT NULL UNIQUE,
        sort_order integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE prints (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        code text NOT NULL,
        code_norm text NOT NULL UNIQUE,
        image_path text,
        active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE stock_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        kind text NOT NULL CHECK (kind IN ('garment', 'print')),
        garment_type_id uuid REFERENCES garment_types(id),
        color_id uuid REFERENCES colors(id),
        size_id uuid REFERENCES sizes(id),
        print_id uuid REFERENCES prints(id),
        min_qty integer CHECK (min_qty IS NULL OR min_qty >= 0),
        unit_cost numeric(12, 2) CHECK (unit_cost IS NULL OR unit_cost >= 0),
        active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT stock_items_kind_fields CHECK (
          (kind = 'garment' AND garment_type_id IS NOT NULL AND color_id IS NOT NULL
             AND size_id IS NOT NULL AND print_id IS NULL)
          OR
          (kind = 'print' AND print_id IS NOT NULL AND garment_type_id IS NULL
             AND color_id IS NULL AND size_id IS NULL)
        )
      );
      CREATE UNIQUE INDEX stock_items_garment_unique
        ON stock_items (garment_type_id, color_id, size_id) WHERE kind = 'garment';
      CREATE UNIQUE INDEX stock_items_print_unique
        ON stock_items (print_id) WHERE kind = 'print';

      INSERT INTO garment_types (name, is_default) VALUES ('Camiseta adulto', true);

      INSERT INTO sizes (code, sort_order) VALUES
        ('P', 10), ('M', 20), ('G', 30), ('GG', 40), ('G1', 50), ('G2', 60), ('G3', 70);
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP TABLE IF EXISTS stock_items;
      DROP TABLE IF EXISTS prints;
      DROP TABLE IF EXISTS sizes;
      DROP TABLE IF EXISTS garment_types;
      DROP TABLE IF EXISTS colors;
    `);
  },
};
