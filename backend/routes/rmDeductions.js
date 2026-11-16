import express from 'express';
import pool from '../config/db.js';
import authMiddleware from '../middleware/auth.js';
import { calculateDynamicRow, getTodayISTStr } from '../services/rawMaterialAutoCloseService.js';

const router = express.Router();

// GET /api/rm-deductions/stock?sub_product_id=&unit=
// Returns current bag/box/roll stock for an item and unit
router.get('/stock', authMiddleware, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    const { sub_product_id, unit } = req.query;
    if (!sub_product_id || !unit) {
      return res.status(400).json({ ok: false, error: 'sub_product_id and unit are required.' });
    }

    const [rmRows] = await connection.query(`
      SELECT rm.id, rm.sub_product_name, rm.unit AS rm_unit, rmc.name AS category_name
      FROM raw_materials rm
      JOIN raw_material_categories rmc ON rm.category_id = rmc.id
      WHERE rm.id = ?
    `, [sub_product_id]);

    if (rmRows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Raw material not found.' });
    }

    const rm = rmRows[0];
    const today = getTodayISTStr();
    const row = await calculateDynamicRow(connection, rm, unit, today);

    res.json({
      ok: true,
      sub_product_id: rm.id,
      sub_product_name: rm.sub_product_name,
      category_name: rm.category_name,
      unit,
      current_stock: Math.max(0, row.closing_stock || 0)
    });
  } catch (err) {
    console.error('Fetch RM stock error:', err);
    res.status(400).json({ ok: false, error: err.message });
  } finally {
    connection.release();
  }
});

// GET /api/rm-deductions
// List recent deductions with optional from, to, category filters
router.get('/', authMiddleware, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    const { from, to, category } = req.query;
    let query = `
      SELECT 
        rmd.id,
        DATE_FORMAT(rmd.deduction_date, '%Y-%m-%d') AS deduction_date,
        rmd.category,
        rmd.sub_product_id,
        rm.sub_product_name,
        rmd.unit,
        rmd.quantity,
        rmd.stock_before,
        rmd.stock_after,
        rmd.remarks,
        rmd.created_by,
        DATE_FORMAT(rmd.created_at, '%Y-%m-%d %H:%i:%s') AS created_at,
        rmd.is_cancelled,
        rmd.cancelled_by,
        DATE_FORMAT(rmd.cancelled_at, '%Y-%m-%d %H:%i:%s') AS cancelled_at,
        rmd.cancel_reason
      FROM rm_deductions rmd
      JOIN raw_materials rm ON rmd.sub_product_id = rm.id
      WHERE 1=1
    `;
    const params = [];

    if (from) {
      query += ' AND rmd.deduction_date >= ?';
      params.push(from);
    }
    if (to) {
      query += ' AND rmd.deduction_date <= ?';
      params.push(to);
    }
    if (category && category !== 'ALL') {
      query += ' AND LOWER(rmd.category) = LOWER(?)';
      params.push(category);
    }

    query += ' ORDER BY rmd.deduction_date DESC, rmd.id DESC LIMIT 200';

    const [rows] = await connection.query(query, params);
    res.json({ ok: true, deductions: rows });
  } catch (err) {
    console.error('Fetch RM deductions error:', err);
    res.status(400).json({ ok: false, error: err.message });
  } finally {
    connection.release();
  }
});

// POST /api/rm-deductions
// Create a new RM deduction in a single transaction with validation
router.post('/', authMiddleware, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    const { deduction_date, sub_product_id, unit, quantity, remarks } = req.body;

    if (!deduction_date) throw new Error('Deduction date is required.');
    if (!sub_product_id) throw new Error('Sub product is required.');
    if (!unit) throw new Error('Unit is required.');

    const qty = parseFloat(quantity);
    if (isNaN(qty) || qty <= 0) {
      throw new Error('Deduction quantity must be greater than 0.');
    }

    // Must be a packaging unit (BAG/BOX/ROLLS), never PCS
    if (String(unit).toUpperCase() === 'PCS') {
      throw new Error('RM Deductions can only be made in packaging units (BAGS, BOX, ROLLS, CUTS), not PCS.');
    }

    await connection.beginTransaction();

    // Lock the raw material row to serialize deductions for this item
    const [rmRows] = await connection.query(`
      SELECT rm.id, rm.sub_product_name, rm.unit AS rm_unit, rmc.name AS category_name
      FROM raw_materials rm
      JOIN raw_material_categories rmc ON rm.category_id = rmc.id
      WHERE rm.id = ? FOR UPDATE
    `, [sub_product_id]);

    if (rmRows.length === 0) {
      throw new Error('Raw material not found.');
    }
    const rm = rmRows[0];

    // Compute current real-time stock for this item & unit on deduction_date
    const today = getTodayISTStr();
    const effectiveDate = deduction_date > today ? deduction_date : today;
    const row = await calculateDynamicRow(connection, rm, unit, effectiveDate);
    const currentStock = Math.max(0, row.closing_stock || 0);

    if (qty > currentStock) {
      throw new Error(`Deduction quantity (${qty} ${unit}) exceeds available stock (${currentStock.toFixed(2)} ${unit}).`);
    }

    const stockBefore = currentStock;
    const stockAfter = Math.max(0, currentStock - qty);
    const user = req.admin?.name || req.admin?.username || 'Admin';

    const [insertResult] = await connection.query(`
      INSERT INTO rm_deductions (
        deduction_date, category, sub_product_id, unit, quantity,
        stock_before, stock_after, remarks, created_by, created_at, is_cancelled
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), 0)
    `, [
      deduction_date,
      rm.category_name,
      rm.id,
      unit,
      qty,
      stockBefore,
      stockAfter,
      remarks || null,
      user
    ]);

    await connection.commit();

    res.json({
      ok: true,
      id: insertResult.insertId,
      message: 'Raw material deduction recorded successfully.',
      stock_before: stockBefore,
      stock_after: stockAfter
    });
  } catch (err) {
    await connection.rollback();
    console.error('Create RM deduction error:', err);
    res.status(400).json({ ok: false, error: err.message });
  } finally {
    connection.release();
  }
});

// POST /api/rm-deductions/:id/cancel
// Reverse a deduction without hard-deleting the row
router.post('/:id/cancel', authMiddleware, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    const { id } = req.params;
    const { cancel_reason } = req.body;

    if (!cancel_reason || !String(cancel_reason).trim()) {
      throw new Error('A reason is required to cancel this deduction.');
    }

    await connection.beginTransaction();

    const [rows] = await connection.query(
      'SELECT id, is_cancelled FROM rm_deductions WHERE id = ? FOR UPDATE',
      [id]
    );

    if (rows.length === 0) {
      throw new Error('Deduction not found.');
    }
    if (rows[0].is_cancelled) {
      throw new Error('This deduction has already been cancelled.');
    }

    const user = req.admin?.name || req.admin?.username || 'Admin';

    await connection.query(`
      UPDATE rm_deductions SET
        is_cancelled = 1,
        cancelled_by = ?,
        cancelled_at = NOW(),
        cancel_reason = ?
      WHERE id = ?
    `, [user, String(cancel_reason).trim(), id]);

    await connection.commit();

    res.json({ ok: true, message: 'Deduction cancelled successfully and stock restored.' });
  } catch (err) {
    await connection.rollback();
    console.error('Cancel RM deduction error:', err);
    res.status(400).json({ ok: false, error: err.message });
  } finally {
    connection.release();
  }
});

export default router;
