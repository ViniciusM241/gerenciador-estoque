'use strict';

/** View de leitura: item + rótulos + saldo + livre + comprar (seção 9). */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE VIEW v_stock_items AS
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
             END AS label
        FROM stock_items si
        JOIN stock_balances b ON b.item_id = si.id
        LEFT JOIN garment_types gt ON gt.id = si.garment_type_id
        LEFT JOIN colors c ON c.id = si.color_id
        LEFT JOIN sizes sz ON sz.id = si.size_id
        LEFT JOIN prints p ON p.id = si.print_id;
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP VIEW IF EXISTS v_stock_items;');
  },
};
