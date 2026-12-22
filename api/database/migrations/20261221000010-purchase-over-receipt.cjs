'use strict';

/**
 * Conferência de compra com quantidades diferentes do previsto:
 * - recebido pode passar do pedido (o fornecedor mandou a mais);
 * - item não previsto entra na compra com qty_ordered = 0;
 * - cancelar continua limitado ao que ainda falta receber.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      ALTER TABLE purchase_items DROP CONSTRAINT purchase_items_qty_ordered_check;
      ALTER TABLE purchase_items ADD CONSTRAINT purchase_items_qty_ordered_check CHECK (qty_ordered >= 0);
      ALTER TABLE purchase_items DROP CONSTRAINT purchase_items_qty;
      ALTER TABLE purchase_items ADD CONSTRAINT purchase_items_qty
        CHECK (qty_cancelled = 0 OR qty_received + qty_cancelled <= qty_ordered);
      ALTER TABLE purchase_items ADD CONSTRAINT purchase_items_not_empty CHECK (qty_ordered > 0 OR qty_received > 0);
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      ALTER TABLE purchase_items DROP CONSTRAINT purchase_items_not_empty;
      ALTER TABLE purchase_items DROP CONSTRAINT purchase_items_qty;
      ALTER TABLE purchase_items ADD CONSTRAINT purchase_items_qty CHECK (qty_received + qty_cancelled <= qty_ordered);
      ALTER TABLE purchase_items DROP CONSTRAINT purchase_items_qty_ordered_check;
      ALTER TABLE purchase_items ADD CONSTRAINT purchase_items_qty_ordered_check CHECK (qty_ordered > 0);
    `);
  },
};
