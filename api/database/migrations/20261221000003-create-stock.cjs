'use strict';

/**
 * Saldos, movimentações (somente inserção) e compras.
 *
 * - O saldo é atualizado por trigger a cada movimentação inserida; portanto
 *   saldo = soma das movimentações por construção. check_balances() confere.
 * - UPDATE, DELETE e TRUNCATE em stock_movements são bloqueados.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE stock_balances (
        item_id uuid PRIMARY KEY REFERENCES stock_items(id),
        on_hand integer NOT NULL DEFAULT 0,
        reserved integer NOT NULL DEFAULT 0 CHECK (reserved >= 0),
        incoming integer NOT NULL DEFAULT 0 CHECK (incoming >= 0),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE FUNCTION stock_items_create_balance() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO stock_balances (item_id) VALUES (NEW.id);
        RETURN NEW;
      END $$;

      CREATE TRIGGER stock_items_after_insert
        AFTER INSERT ON stock_items
        FOR EACH ROW EXECUTE FUNCTION stock_items_create_balance();

      CREATE TABLE purchases (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        supplier text,
        status text NOT NULL DEFAULT 'open'
          CHECK (status IN ('open', 'partial', 'received', 'cancelled')),
        ordered_at timestamptz NOT NULL DEFAULT now(),
        notes text,
        user_id uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE purchase_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        purchase_id uuid NOT NULL REFERENCES purchases(id),
        item_id uuid NOT NULL REFERENCES stock_items(id),
        qty_ordered integer NOT NULL CHECK (qty_ordered > 0),
        qty_received integer NOT NULL DEFAULT 0 CHECK (qty_received >= 0),
        qty_cancelled integer NOT NULL DEFAULT 0 CHECK (qty_cancelled >= 0),
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT purchase_items_qty CHECK (qty_received + qty_cancelled <= qty_ordered),
        UNIQUE (purchase_id, item_id)
      );

      CREATE TABLE stock_movements (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        item_id uuid NOT NULL REFERENCES stock_items(id),
        type text NOT NULL CHECK (type IN (
          'initial_count', 'purchase_ordered', 'purchase_received', 'purchase_cancelled',
          'adjustment', 'reserve', 'release', 'consume', 'undo_consume', 'return'
        )),
        delta_on_hand integer NOT NULL DEFAULT 0,
        delta_reserved integer NOT NULL DEFAULT 0,
        delta_incoming integer NOT NULL DEFAULT 0,
        order_piece_id uuid,
        purchase_item_id uuid REFERENCES purchase_items(id),
        reason text,
        user_id uuid REFERENCES users(id),
        idempotency_key text UNIQUE,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT stock_movements_nonzero CHECK (
          delta_on_hand <> 0 OR delta_reserved <> 0 OR delta_incoming <> 0
        )
      );
      CREATE INDEX stock_movements_item_idx ON stock_movements (item_id, created_at DESC);
      CREATE INDEX stock_movements_piece_idx ON stock_movements (order_piece_id);

      CREATE FUNCTION stock_movements_block_changes() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'stock_movements é somente inserção; registre um novo movimento'
          USING ERRCODE = 'restrict_violation';
      END $$;

      CREATE TRIGGER stock_movements_no_update_delete
        BEFORE UPDATE OR DELETE ON stock_movements
        FOR EACH ROW EXECUTE FUNCTION stock_movements_block_changes();

      CREATE TRIGGER stock_movements_no_truncate
        BEFORE TRUNCATE ON stock_movements
        FOR EACH STATEMENT EXECUTE FUNCTION stock_movements_block_changes();

      CREATE FUNCTION stock_movements_apply() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE stock_balances
           SET on_hand  = on_hand  + NEW.delta_on_hand,
               reserved = reserved + NEW.delta_reserved,
               incoming = incoming + NEW.delta_incoming,
               updated_at = now()
         WHERE item_id = NEW.item_id;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'saldo inexistente para o item %', NEW.item_id;
        END IF;
        RETURN NEW;
      END $$;

      CREATE TRIGGER stock_movements_after_insert
        AFTER INSERT ON stock_movements
        FOR EACH ROW EXECUTE FUNCTION stock_movements_apply();

      CREATE FUNCTION check_balances()
      RETURNS TABLE (
        item_id uuid,
        on_hand integer, movements_on_hand bigint,
        reserved integer, movements_reserved bigint,
        incoming integer, movements_incoming bigint
      )
      LANGUAGE sql STABLE AS $$
        SELECT b.item_id,
               b.on_hand,  COALESCE(SUM(m.delta_on_hand), 0),
               b.reserved, COALESCE(SUM(m.delta_reserved), 0),
               b.incoming, COALESCE(SUM(m.delta_incoming), 0)
          FROM stock_balances b
          LEFT JOIN stock_movements m ON m.item_id = b.item_id
         GROUP BY b.item_id, b.on_hand, b.reserved, b.incoming
        HAVING b.on_hand  <> COALESCE(SUM(m.delta_on_hand), 0)
            OR b.reserved <> COALESCE(SUM(m.delta_reserved), 0)
            OR b.incoming <> COALESCE(SUM(m.delta_incoming), 0)
      $$;
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP FUNCTION IF EXISTS check_balances();
      DROP TABLE IF EXISTS stock_movements;
      DROP FUNCTION IF EXISTS stock_movements_apply();
      DROP FUNCTION IF EXISTS stock_movements_block_changes();
      DROP TABLE IF EXISTS purchase_items;
      DROP TABLE IF EXISTS purchases;
      DROP TRIGGER IF EXISTS stock_items_after_insert ON stock_items;
      DROP FUNCTION IF EXISTS stock_items_create_balance();
      DROP TABLE IF EXISTS stock_balances;
    `);
  },
};
