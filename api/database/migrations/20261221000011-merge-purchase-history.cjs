'use strict';

/**
 * Migração de cor/tamanho/tipo/estampa com histórico de compra:
 * - stock_items.merged_into_id: o item antigo aponta para o item de destino;
 *   o histórico (movimentações) passa a ser lido como do destino.
 * - purchase_items.merged_into_id: quando a mesma compra tinha origem e
 *   destino, a linha da origem é somada na do destino e fica zerada,
 *   só como referência das movimentações antigas.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      ALTER TABLE stock_items ADD COLUMN merged_into_id uuid REFERENCES stock_items(id);
      ALTER TABLE stock_items ADD CONSTRAINT stock_items_not_self CHECK (merged_into_id IS DISTINCT FROM id);
      CREATE INDEX stock_items_merged_into_idx ON stock_items (merged_into_id) WHERE merged_into_id IS NOT NULL;

      ALTER TABLE purchase_items ADD COLUMN merged_into_id uuid REFERENCES purchase_items(id);
      ALTER TABLE purchase_items ADD CONSTRAINT purchase_items_not_self CHECK (merged_into_id IS DISTINCT FROM id);
      ALTER TABLE purchase_items DROP CONSTRAINT purchase_items_not_empty;
      ALTER TABLE purchase_items ADD CONSTRAINT purchase_items_not_empty
        CHECK (merged_into_id IS NOT NULL OR qty_ordered > 0 OR qty_received > 0);

      -- Itens de cadastros já migrados antes: apontam para o item de destino, se existir.
      UPDATE stock_items s SET merged_into_id = tg.id
        FROM garment_types g, colors c, sizes z, stock_items tg
       WHERE s.kind = 'garment' AND g.id = s.garment_type_id AND c.id = s.color_id AND z.id = s.size_id
         AND (g.merged_into_id IS NOT NULL OR c.merged_into_id IS NOT NULL OR z.merged_into_id IS NOT NULL)
         AND tg.kind = 'garment' AND tg.id <> s.id
         AND tg.garment_type_id = COALESCE(g.merged_into_id, g.id)
         AND tg.color_id = COALESCE(c.merged_into_id, c.id)
         AND tg.size_id = COALESCE(z.merged_into_id, z.id);
      UPDATE stock_items s SET merged_into_id = tg.id
        FROM prints p, stock_items tg
       WHERE s.kind = 'print' AND p.id = s.print_id AND p.merged_into_id IS NOT NULL
         AND tg.kind = 'print' AND tg.print_id = p.merged_into_id AND tg.id <> s.id;
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      ALTER TABLE purchase_items DROP CONSTRAINT purchase_items_not_empty;
      ALTER TABLE purchase_items ADD CONSTRAINT purchase_items_not_empty CHECK (qty_ordered > 0 OR qty_received > 0);
      ALTER TABLE purchase_items DROP CONSTRAINT purchase_items_not_self;
      ALTER TABLE purchase_items DROP COLUMN merged_into_id;
      DROP INDEX stock_items_merged_into_idx;
      ALTER TABLE stock_items DROP CONSTRAINT stock_items_not_self;
      ALTER TABLE stock_items DROP COLUMN merged_into_id;
    `);
  },
};
