'use strict';

/**
 * Modo de estampa "sequence": a mesma sequência de estampas, por posição da
 * peça, vale para todas as variações do anúncio (kits com cores variadas).
 * NULL numa posição = peça lisa.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      ALTER TABLE listings ADD COLUMN print_sequence uuid[];
      ALTER TABLE listings DROP CONSTRAINT listings_print_mode_check;
      ALTER TABLE listings ADD CONSTRAINT listings_print_mode_check
        CHECK (print_mode IS NULL OR print_mode IN ('none', 'in_variation', 'fixed', 'custom', 'sequence'));
      ALTER TABLE listings ADD CONSTRAINT listings_sequence_prints CHECK (
        print_mode IS DISTINCT FROM 'sequence' OR NOT configured
        OR (print_sequence IS NOT NULL AND cardinality(print_sequence) = pieces_per_unit)
      );
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      UPDATE listings SET print_mode = NULL, configured = false WHERE print_mode = 'sequence';
      ALTER TABLE listings DROP CONSTRAINT listings_sequence_prints;
      ALTER TABLE listings DROP CONSTRAINT listings_print_mode_check;
      ALTER TABLE listings ADD CONSTRAINT listings_print_mode_check
        CHECK (print_mode IS NULL OR print_mode IN ('none', 'in_variation', 'fixed', 'custom'));
      ALTER TABLE listings DROP COLUMN print_sequence;
    `);
  },
};
