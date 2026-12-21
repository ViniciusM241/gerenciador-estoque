'use strict';

/**
 * Migração de cadastros (cor, tamanho, tipo, estampa) para outro do mesmo tipo.
 *
 * - O cadastro migrado não é apagado: as movimentações antigas (somente inserção)
 *   continuam apontando para os itens dele. Ele fica oculto e passa a servir de
 *   apelido: "ADULTO G" na planilha é lido como o tamanho de destino.
 * - v_stock_items ganha "archived": item de algum cadastro migrado.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      ALTER TABLE colors        ADD COLUMN merged_into_id uuid REFERENCES colors(id);
      ALTER TABLE sizes         ADD COLUMN merged_into_id uuid REFERENCES sizes(id);
      ALTER TABLE garment_types ADD COLUMN merged_into_id uuid REFERENCES garment_types(id);
      ALTER TABLE prints        ADD COLUMN merged_into_id uuid REFERENCES prints(id);

      ALTER TABLE colors        ADD CONSTRAINT colors_not_self        CHECK (merged_into_id IS DISTINCT FROM id);
      ALTER TABLE sizes         ADD CONSTRAINT sizes_not_self         CHECK (merged_into_id IS DISTINCT FROM id);
      ALTER TABLE garment_types ADD CONSTRAINT garment_types_not_self CHECK (merged_into_id IS DISTINCT FROM id);
      ALTER TABLE prints        ADD CONSTRAINT prints_not_self        CHECK (merged_into_id IS DISTINCT FROM id);
      ALTER TABLE garment_types ADD CONSTRAINT garment_types_merged_not_default CHECK (merged_into_id IS NULL OR NOT is_default);

      CREATE OR REPLACE VIEW v_stock_items AS
      SELECT si.id,
             si.kind,
             si.garment_type_id,
             gt.name  AS garment_type_name,
             si.color_id,
             c.name   AS color_name,
             c.hex    AS color_hex,
             si.size_id,
             sz.code  AS size_code,
             sz.sort_order AS size_sort,
             si.print_id,
             p.code   AS print_code,
             p.name   AS print_name,
             p.image_path AS print_image_path,
             si.min_qty,
             si.unit_cost,
             si.active,
             b.on_hand,
             b.reserved,
             b.incoming,
             b.on_hand - b.reserved AS free,
             GREATEST(0, COALESCE(si.min_qty, 0) - (b.on_hand - b.reserved) - b.incoming) AS to_buy,
             CASE WHEN si.kind = 'garment'
                  THEN gt.name || ' · ' || c.name || ' · ' || sz.code
                  ELSE 'Estampa ' || p.code || ' · ' || p.name
             END AS label,
             (gt.merged_into_id IS NOT NULL OR c.merged_into_id IS NOT NULL
                OR sz.merged_into_id IS NOT NULL OR p.merged_into_id IS NOT NULL) AS archived
        FROM stock_items si
        JOIN stock_balances b ON b.item_id = si.id
        LEFT JOIN garment_types gt ON gt.id = si.garment_type_id
        LEFT JOIN colors c ON c.id = si.color_id
        LEFT JOIN sizes sz ON sz.id = si.size_id
        LEFT JOIN prints p ON p.id = si.print_id;
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP VIEW v_stock_items;
      CREATE VIEW v_stock_items AS
      SELECT si.id, si.kind, si.garment_type_id, gt.name AS garment_type_name, si.color_id,
             c.name AS color_name, c.hex AS color_hex, si.size_id, sz.code AS size_code,
             sz.sort_order AS size_sort, si.print_id, p.code AS print_code, p.name AS print_name,
             p.image_path AS print_image_path, si.min_qty, si.unit_cost, si.active,
             b.on_hand, b.reserved, b.incoming, b.on_hand - b.reserved AS free,
             GREATEST(0, COALESCE(si.min_qty, 0) - (b.on_hand - b.reserved) - b.incoming) AS to_buy,
             CASE WHEN si.kind = 'garment' THEN gt.name || ' · ' || c.name || ' · ' || sz.code
                  ELSE 'Estampa ' || p.code || ' · ' || p.name END AS label
        FROM stock_items si
        JOIN stock_balances b ON b.item_id = si.id
        LEFT JOIN garment_types gt ON gt.id = si.garment_type_id
        LEFT JOIN colors c ON c.id = si.color_id
        LEFT JOIN sizes sz ON sz.id = si.size_id
        LEFT JOIN prints p ON p.id = si.print_id;
      ALTER TABLE garment_types DROP CONSTRAINT garment_types_merged_not_default;
      ALTER TABLE prints        DROP COLUMN merged_into_id;
      ALTER TABLE garment_types DROP COLUMN merged_into_id;
      ALTER TABLE sizes         DROP COLUMN merged_into_id;
      ALTER TABLE colors        DROP COLUMN merged_into_id;
    `);
  },
};
