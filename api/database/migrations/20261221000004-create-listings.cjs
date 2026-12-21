'use strict';

/** Anúncios, siglas de estampa por anúncio, SKUs e composição. */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE listings (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        external_product_id text NOT NULL UNIQUE,
        title text NOT NULL,
        garment_type_id uuid REFERENCES garment_types(id),
        pieces_per_unit integer CHECK (pieces_per_unit IS NULL OR pieces_per_unit > 0),
        print_mode text CHECK (print_mode IS NULL OR print_mode IN ('none', 'in_variation', 'fixed', 'custom')),
        default_print_id uuid REFERENCES prints(id),
        configured boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT listings_configured_fields CHECK (
          NOT configured OR (garment_type_id IS NOT NULL AND pieces_per_unit IS NOT NULL AND print_mode IS NOT NULL)
        ),
        CONSTRAINT listings_fixed_print CHECK (
          print_mode IS DISTINCT FROM 'fixed' OR default_print_id IS NOT NULL OR NOT configured
        )
      );

      CREATE TABLE listing_print_codes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        listing_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
        code_norm text NOT NULL,
        print_id uuid NOT NULL REFERENCES prints(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (listing_id, code_norm)
      );

      CREATE TABLE skus (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        listing_id uuid NOT NULL REFERENCES listings(id),
        sku_raw text NOT NULL,
        sku_norm text NOT NULL UNIQUE,
        variation_name text NOT NULL,
        size_code text,
        composition_status text NOT NULL DEFAULT 'pending'
          CHECK (composition_status IN ('pending', 'confirmed')),
        last_published_qty integer,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX skus_listing_idx ON skus (listing_id);

      CREATE TABLE sku_components (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        sku_id uuid NOT NULL REFERENCES skus(id) ON DELETE CASCADE,
        position integer NOT NULL CHECK (position >= 1),
        garment_item_id uuid NOT NULL REFERENCES stock_items(id),
        print_item_id uuid REFERENCES stock_items(id),
        requires_custom_print boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (sku_id, position),
        CONSTRAINT sku_components_print_xor_custom CHECK (NOT (requires_custom_print AND print_item_id IS NOT NULL))
      );
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP TABLE IF EXISTS sku_components;
      DROP TABLE IF EXISTS skus;
      DROP TABLE IF EXISTS listing_print_codes;
      DROP TABLE IF EXISTS listings;
    `);
  },
};
