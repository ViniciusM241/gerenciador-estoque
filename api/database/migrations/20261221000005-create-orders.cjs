'use strict';

/**
 * Pedidos, rastreios, linhas, peças, mapa de status, importações, lotes,
 * devoluções, peças prontas, configurações e sonda.
 *
 * Nenhuma tabela guarda dados de compradores (nome, telefone, endereço etc.).
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE imports (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        file_name text NOT NULL,
        file_hash text NOT NULL,
        summary jsonb NOT NULL DEFAULT '{}'::jsonb,
        user_id uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE orders (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        external_id text NOT NULL UNIQUE,
        status text NOT NULL CHECK (status IN (
          'unknown', 'unpaid', 'to_ship', 'shipped', 'delivered', 'completed', 'cancelled'
        )),
        external_status text NOT NULL,
        return_status text,
        ordered_at timestamptz NOT NULL,
        paid_at timestamptz,
        ship_by timestamptz,
        packed_at timestamptz,
        packed_by uuid REFERENCES users(id),
        is_historical boolean NOT NULL DEFAULT false,
        last_import_id uuid REFERENCES imports(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX orders_status_idx ON orders (status) WHERE NOT is_historical;

      CREATE TABLE order_tracking_codes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        order_id uuid NOT NULL REFERENCES orders(id),
        code_norm text NOT NULL UNIQUE,
        raw_value text NOT NULL,
        valid_format boolean NOT NULL DEFAULT true,
        source text NOT NULL DEFAULT 'import' CHECK (source IN ('import', 'scan')),
        first_seen_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX order_tracking_codes_order_idx ON order_tracking_codes (order_id);

      CREATE TABLE order_lines (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        order_id uuid NOT NULL REFERENCES orders(id),
        sku_id uuid NOT NULL REFERENCES skus(id),
        qty integer NOT NULL CHECK (qty > 0),
        reported_qty integer NOT NULL CHECK (reported_qty > 0),
        returned_qty integer NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'expanded')),
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (order_id, sku_id)
      );
      CREATE INDEX order_lines_sku_idx ON order_lines (sku_id);

      CREATE TABLE order_pieces (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        order_line_id uuid NOT NULL REFERENCES order_lines(id),
        unit_index integer NOT NULL CHECK (unit_index >= 1),
        position integer NOT NULL CHECK (position >= 1),
        garment_item_id uuid NOT NULL REFERENCES stock_items(id),
        print_item_id uuid REFERENCES stock_items(id),
        print_status text NOT NULL CHECK (print_status IN ('none', 'defined', 'awaiting_customer')),
        custom_print_note text,
        custom_print_ready boolean NOT NULL DEFAULT false,
        state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved', 'consumed', 'released', 'returned')),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (order_line_id, unit_index, position),
        CONSTRAINT order_pieces_print_consistency CHECK (
          (print_status = 'none' AND print_item_id IS NULL AND custom_print_note IS NULL)
          OR (print_status = 'awaiting_customer' AND print_item_id IS NULL)
          OR (print_status = 'defined' AND (print_item_id IS NOT NULL) <> (custom_print_note IS NOT NULL))
        )
      );

      ALTER TABLE stock_movements
        ADD CONSTRAINT stock_movements_order_piece_fk
        FOREIGN KEY (order_piece_id) REFERENCES order_pieces(id);

      CREATE TABLE status_map (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        pattern text NOT NULL,
        match text NOT NULL CHECK (match IN ('exact', 'prefix')),
        internal_status text NOT NULL CHECK (internal_status IN (
          'unpaid', 'to_ship', 'shipped', 'delivered', 'completed', 'cancelled'
        )),
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (pattern, match)
      );

      INSERT INTO status_map (pattern, match, internal_status) VALUES
        ('Não pago', 'exact', 'unpaid'),
        ('A Enviar', 'exact', 'to_ship'),
        ('Enviado', 'exact', 'shipped'),
        ('Entregue', 'exact', 'delivered'),
        ('O comprador pode pedir uma devolução até', 'prefix', 'delivered'),
        ('Pedido Recebido', 'exact', 'completed'),
        ('Concluído', 'exact', 'completed'),
        ('Cancelado', 'exact', 'cancelled');

      CREATE TABLE batches (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        created_by uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE batch_orders (
        batch_id uuid NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
        order_id uuid NOT NULL REFERENCES orders(id),
        sequence integer NOT NULL CHECK (sequence >= 1),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (batch_id, order_id),
        UNIQUE (batch_id, sequence)
      );

      CREATE TABLE return_reviews (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        order_piece_id uuid NOT NULL UNIQUE REFERENCES order_pieces(id),
        reason text NOT NULL CHECK (reason IN ('return_request', 'cancelled_after_pack')),
        resolution text CHECK (resolution IS NULL OR resolution IN (
          'restock_plain', 'finished_piece', 'discard', 'not_returned'
        )),
        resolved_at timestamptz,
        resolved_by uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT return_reviews_resolved CHECK ((resolution IS NULL) = (resolved_at IS NULL))
      );

      CREATE TABLE finished_pieces (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        garment_item_id uuid NOT NULL REFERENCES stock_items(id),
        print_item_id uuid REFERENCES stock_items(id),
        custom_print_note text,
        qty integer NOT NULL CHECK (qty > 0),
        return_review_id uuid REFERENCES return_reviews(id),
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE settings (
        id integer PRIMARY KEY CHECK (id = 1),
        stock_cutoff_at timestamptz,
        customer_message text NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      INSERT INTO settings (id, customer_message) VALUES (1,
        'Olá! Recebemos seu pedido da camiseta personalizada. Pode nos enviar a imagem, a frase ou o logo que deseja na estampa? Assim que confirmarmos a arte, seguimos com a produção.');

      CREATE TABLE heartbeats (
        id integer PRIMARY KEY CHECK (id = 1),
        last_seen_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO heartbeats (id) VALUES (1);
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP TABLE IF EXISTS heartbeats;
      DROP TABLE IF EXISTS settings;
      DROP TABLE IF EXISTS finished_pieces;
      DROP TABLE IF EXISTS return_reviews;
      DROP TABLE IF EXISTS batch_orders;
      DROP TABLE IF EXISTS batches;
      DROP TABLE IF EXISTS status_map;
      ALTER TABLE stock_movements DROP CONSTRAINT IF EXISTS stock_movements_order_piece_fk;
      DROP TABLE IF EXISTS order_pieces;
      DROP TABLE IF EXISTS order_lines;
      DROP TABLE IF EXISTS order_tracking_codes;
      DROP TABLE IF EXISTS orders;
      DROP TABLE IF EXISTS imports;
    `);
  },
};
