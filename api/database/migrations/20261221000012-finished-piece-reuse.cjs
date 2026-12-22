'use strict';

/**
 * Reaproveitamento de peças prontas (camisetas estampadas devolvidas).
 *
 * Uma peça do pedido pode usar uma peça pronta no lugar de camiseta lisa +
 * estampa. Enquanto estiver ligada a uma peça pronta, ela não reserva nem
 * baixa camiseta e estampa do estoque.
 *
 * Disponível = qty - peças de pedido ligadas que não foram liberadas. Pedido
 * cancelado libera a peça (state = 'released') e a peça pronta volta a ficar
 * disponível sem nenhum passo extra.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      ALTER TABLE order_pieces ADD COLUMN finished_piece_id uuid REFERENCES finished_pieces(id);
      CREATE INDEX order_pieces_finished_piece_idx ON order_pieces (finished_piece_id) WHERE finished_piece_id IS NOT NULL;
      ALTER TABLE order_pieces ADD CONSTRAINT order_pieces_finished_not_custom
        CHECK (finished_piece_id IS NULL OR (print_item_id IS NOT NULL AND custom_print_note IS NULL));

      CREATE VIEW v_finished_pieces AS
      SELECT f.id, f.garment_item_id, f.print_item_id, f.custom_print_note, f.qty, f.return_review_id, f.created_at,
             u.used, f.qty - u.used AS available
        FROM finished_pieces f
        CROSS JOIN LATERAL (
          SELECT count(*)::int AS used FROM order_pieces p WHERE p.finished_piece_id = f.id AND p.state <> 'released'
        ) u;
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP VIEW IF EXISTS v_finished_pieces;
      ALTER TABLE order_pieces DROP CONSTRAINT IF EXISTS order_pieces_finished_not_custom;
      DROP INDEX IF EXISTS order_pieces_finished_piece_idx;
      ALTER TABLE order_pieces DROP COLUMN IF EXISTS finished_piece_id;
    `);
  },
};
