/**
 * routes/orders.js — Francis Luxor Motors
 *
 * ENDPOINTS:
 *   GET    /api/orders              — list all orders
 *   GET    /api/orders/:id          — single order
 *   POST   /api/orders              — create order (from PurchaseMenu)
 *   DELETE /api/orders/:id          — cancel order (restores stock)
 *   PATCH  /api/orders/:id/hub      — assign logistics hub route
 *
 * DB TABLE (run migration below if needed):
 *   orders: id, vehicle_slug, vehicle_model, price, color, interior,
 *           performance, wheels, total_price, origin_hub, dest_hub,
 *           created_at
 *
 * HOW THE MAP GETS DATA:
 *   WhiteGloveServices_LogisticsMap.jsx calls GET /api/orders on mount
 *   to show recent shipments. PATCH /api/orders/:id/hub saves the
 *   chosen destination hub after the user selects it in DestinationModal.
 */

const express = require("express");
const router  = express.Router();
const pool    = require("../config/database");

/* ── DB MIGRATION (run once) ────────────────────────────────────────────────
   Add these columns to your existing orders table if they don't exist:

   ALTER TABLE orders
     ADD COLUMN IF NOT EXISTS origin_hub VARCHAR(50),
     ADD COLUMN IF NOT EXISTS dest_hub   VARCHAR(50);

   Or create the table from scratch:

   CREATE TABLE IF NOT EXISTS orders (
     id             SERIAL PRIMARY KEY,
     vehicle_slug   VARCHAR(100) NOT NULL,
     vehicle_model  VARCHAR(200),
     price          TEXT,
     color          VARCHAR(100),
     interior       VARCHAR(100),
     performance    VARCHAR(100),
     wheels         VARCHAR(100),
     total_price    NUMERIC(12,2),
     origin_hub     VARCHAR(50),
     dest_hub       VARCHAR(50),
     created_at     TIMESTAMP DEFAULT NOW()
   );
   ────────────────────────────────────────────────────────────────────────── */

// Vehicle → origin hub mapping (mirrors the frontend constant)
const VEHICLE_HUB = {
  "bugatti-chiron":         "london",
  "ferrari-roma":           "monaco",
  "pagani-huayra":          "monaco",
  "rolls-royce-phantom":    "monaco",
  "toyota-supra-mk5":       "la",
  "koenigsegg-regera":      "dubai",
  "lamborghini-veneno":     "dubai",
  "aston-martin-valkyrie":  "london",
  "hennessey-venom-f5":     "miami",
};

/* ── GET /api/orders ─────────────────────────────────────────────────────── */
router.get("/", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT * FROM orders ORDER BY created_at DESC"
    );
    res.json(result.rows);
  } catch (err) {
    console.error("[GET /orders]", err.message);
    res.status(500).json({ error: "Failed to fetch orders" });
  }
});

/* ── GET /api/orders/:id ─────────────────────────────────────────────────── */
router.get("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query("SELECT * FROM orders WHERE id = $1", [id]);
    if (result.rows.length === 0) return res.status(404).json({ error: "Order not found" });
    res.json(result.rows[0]);
  } catch (err) {
    console.error("[GET /orders/:id]", err.message);
    res.status(500).json({ error: "Failed to fetch order" });
  }
});

/* ── POST /api/orders ────────────────────────────────────────────────────── */
router.post("/", async (req, res) => {
  const {
    vehicle_slug,
    vehicle_model,
    price,
    color,
    interior,
    performance,
    wheels,
    total_price,
  } = req.body;

  if (!vehicle_slug) {
    return res.status(400).json({ error: "vehicle_slug is required" });
  }

  // Auto-assign origin hub based on vehicle
  const origin_hub = VEHICLE_HUB[vehicle_slug] || "monaco";

  try {
    // 1. Reduce stock by 1
    const veh = await pool.query(
      "SELECT stock FROM vehicles WHERE slug = $1",
      [vehicle_slug]
    );
    if (veh.rows.length === 0) {
      return res.status(404).json({ error: "Vehicle not found" });
    }

    const currentStock = veh.rows[0].stock || "";
    const num = parseInt(currentStock) || 0;
    if (num <= 0) {
      return res.status(400).json({ error: "Vehicle sold out" });
    }
    const newNum = num - 1;
    const newStock =
      newNum === 0 ? "Sold Out" :
      newNum === 1 ? "1 Unit Available" :
      `${newNum} Units Available`;

    await pool.query(
      "UPDATE vehicles SET stock = $1 WHERE slug = $2",
      [newStock, vehicle_slug]
    );

    // 2. Insert order with origin_hub
    const result = await pool.query(
      `INSERT INTO orders
         (vehicle_slug, vehicle_model, price, color, interior, performance, wheels, total_price, origin_hub)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [vehicle_slug, vehicle_model, price, color, interior, performance, wheels, total_price, origin_hub]
    );

    const order = result.rows[0];
    res.status(201).json({ success: true, order });

  } catch (err) {
    console.error("[POST /orders]", err.message);
    res.status(500).json({ error: "Failed to create order" });
  }
});

/* ── DELETE /api/orders/:id — cancel & restore stock ────────────────────── */
router.delete("/:id", async (req, res) => {
  const { id } = req.params;
  try {
    const orderRes = await pool.query("SELECT * FROM orders WHERE id = $1", [id]);
    if (orderRes.rows.length === 0) {
      return res.status(404).json({ error: "Order not found" });
    }
    const order = orderRes.rows[0];

    // Restore stock
    const veh = await pool.query(
      "SELECT stock FROM vehicles WHERE slug = $1",
      [order.vehicle_slug]
    );
    if (veh.rows.length > 0) {
      const currentStock = veh.rows[0].stock || "";
      const num = parseInt(currentStock) || 0;
      const newNum = num + 1;
      const newStock =
        newNum === 1 ? "1 Unit Available" : `${newNum} Units Available`;
      await pool.query(
        "UPDATE vehicles SET stock = $1 WHERE slug = $2",
        [newStock, order.vehicle_slug]
      );
    }

    await pool.query("DELETE FROM orders WHERE id = $1", [id]);
    res.json({ success: true, message: "Order cancelled, stock restored" });

  } catch (err) {
    console.error("[DELETE /orders/:id]", err.message);
    res.status(500).json({ error: "Failed to cancel order" });
  }
});

/* ── PATCH /api/orders/:id/hub — assign logistics route ─────────────────── */
/**
 * Called by WhiteGloveServices_LogisticsMap after user selects destination.
 * Body: { origin_hub: "monaco", dest_hub: "tokyo" }
 */
router.patch("/:id/hub", async (req, res) => {
  const { id } = req.params;
  const { origin_hub, dest_hub } = req.body;
  if (!dest_hub) {
    return res.status(400).json({ error: "dest_hub is required" });
  }
  try {
    const result = await pool.query(
      `UPDATE orders
         SET origin_hub = COALESCE($1, origin_hub),
             dest_hub   = $2
       WHERE id = $3
       RETURNING *`,
      [origin_hub || null, dest_hub, id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Order not found" });
    }
    res.json({ success: true, order: result.rows[0] });
  } catch (err) {
    console.error("[PATCH /orders/:id/hub]", err.message);
    res.status(500).json({ error: "Failed to update hub" });
  }
});

/* ── GET /api/orders/live — only orders with dest_hub (active logistics) ── */
router.get("/status/live", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM orders
       WHERE dest_hub IS NOT NULL
       ORDER BY created_at DESC
       LIMIT 10`
    );
    res.json(result.rows);
  } catch (err) {
    console.error("[GET /orders/live]", err.message);
    res.status(500).json({ error: "Failed to fetch live orders" });
  }
});

module.exports = router;
