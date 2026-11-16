import mysql from 'mysql2/promise';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import { fileURLToPath } from 'url';
import path from 'path';
import { repairCorruptedTables } from './helpers/dbRepair.js';
dotenv.config();

function quoteIdentifier(identifier) {
  return `\`${String(identifier).replaceAll('`', '``')}\``;
}

async function ensureCoreTables(connection) {
  console.log('Creating core tables if not exists...');

  // ── RBAC: Create roles & role_permissions before admins (FK dependency) ──
  await connection.query(`
    CREATE TABLE IF NOT EXISTS roles (
      id          INT AUTO_INCREMENT PRIMARY KEY,
      name        VARCHAR(100) UNIQUE NOT NULL,
      description TEXT,
      created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS role_permissions (
      id         INT AUTO_INCREMENT PRIMARY KEY,
      role_id    INT          NOT NULL,
      module     VARCHAR(100) NOT NULL,
      can_read   TINYINT(1)   NOT NULL DEFAULT 0,
      can_create TINYINT(1)   NOT NULL DEFAULT 0,
      can_update TINYINT(1)   NOT NULL DEFAULT 0,
      can_delete TINYINT(1)   NOT NULL DEFAULT 0,
      UNIQUE KEY uq_role_module (role_id, module),
      FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS admins (
      id         INT AUTO_INCREMENT PRIMARY KEY,
      username   VARCHAR(50)  UNIQUE NOT NULL,
      password   VARCHAR(255) NOT NULL,
      name       VARCHAR(100),
      role_id    INT          NULL DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // ── Migration: add role_id to existing admins table if missing ──
  try {
    const [cols] = await connection.query(`SHOW COLUMNS FROM admins LIKE 'role_id'`);
    if (cols.length === 0) {
      await connection.query(`ALTER TABLE admins ADD COLUMN role_id INT NULL DEFAULT NULL`);
      await connection.query(`
        ALTER TABLE admins ADD CONSTRAINT fk_admin_role
          FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE SET NULL
      `);
      console.log('Migration: added role_id column and FK to admins table.');
    }
  } catch (e) {
    console.warn('Migration note (role_id):', e.message);
  }

  await connection.query(`
    CREATE TABLE IF NOT EXISTS customers (
      id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PRIMARY KEY,
      name VARCHAR(200) NOT NULL,
      phone VARCHAR(15) UNIQUE NOT NULL,
      gstin VARCHAR(20),
      address TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS company_details (
      id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PRIMARY KEY,
      company_name VARCHAR(200) NOT NULL,
      phone_number VARCHAR(15),
      gst_number VARCHAR(20),
      bank_name VARCHAR(200),
      account_number VARCHAR(50),
      ifsc_code VARCHAR(20),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS raw_material_categories (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100) UNIQUE NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS raw_materials (
      id INT AUTO_INCREMENT PRIMARY KEY,
      category_id INT NOT NULL,
      sub_product_name VARCHAR(255) NOT NULL,
      unit VARCHAR(20) NOT NULL,
      status INT DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (category_id) REFERENCES raw_material_categories(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS finished_product_categories (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100) UNIQUE NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS finished_products (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      category_id INT,
      status INT DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (category_id) REFERENCES finished_product_categories(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS expenses (
      id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PRIMARY KEY,
      expense_date DATE NOT NULL,
      particulars VARCHAR(255) NOT NULL,
      amount DECIMAL(10, 2) NOT NULL,
      entered_by VARCHAR(100) NOT NULL,
      remarks TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_bills (
      id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PRIMARY KEY,
      bill_date DATE NOT NULL,
      supplier_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
      billed_to VARCHAR(100) NOT NULL,
      bill_number VARCHAR(50),
      payment_method VARCHAR(20) NOT NULL,
      sub_total DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      total_tax DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      additional_expenses DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      grand_total DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      remarks TEXT,
      image_url VARCHAR(500) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (supplier_id) REFERENCES company_details(id) ON DELETE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  try {
    const [cols] = await connection.query(`SHOW COLUMNS FROM inventory_bills LIKE 'image_url'`);
    if (cols.length === 0) {
      await connection.query(`ALTER TABLE inventory_bills ADD COLUMN image_url VARCHAR(500) DEFAULT NULL`);
      console.log('Added image_url column to inventory_bills in migrate.js');
    }
  } catch (colErr) {
    console.error('Error checking/adding image_url to inventory_bills in migrate.js:', colErr.message);
  }

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_bill_items (
      id INT AUTO_INCREMENT PRIMARY KEY,
      bill_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
      raw_material_id INT NOT NULL,
      unit VARCHAR(20) NOT NULL,
      bags_box DECIMAL(10, 2) DEFAULT 0.00,
      total_quantity DECIMAL(12, 2) NOT NULL,
      rate_per_unit DECIMAL(12, 2) NOT NULL,
      qty_in_pcs DECIMAL(12, 2) DEFAULT 0.00,
      per_pc_rate DECIMAL(12, 2) DEFAULT 0.00,
      amount DECIMAL(12, 2) NOT NULL,
      tax_percent DECIMAL(5, 2) DEFAULT 0.00,
      tax_amount DECIMAL(12, 2) DEFAULT 0.00,
      expenses DECIMAL(12, 2) DEFAULT 0.00,
      final_total DECIMAL(12, 2) NOT NULL,
      remarks TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (bill_id) REFERENCES inventory_bills(id) ON DELETE CASCADE,
      FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS stock_register (
      id INT AUTO_INCREMENT PRIMARY KEY,
      item_type VARCHAR(20) NOT NULL,
      item_id INT NOT NULL,
      transaction_type VARCHAR(20) NOT NULL,
      reference_id VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
      quantity DECIMAL(12, 2) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS sunday_loading (
      id INT AUTO_INCREMENT PRIMARY KEY,
      transaction_number VARCHAR(50) UNIQUE NOT NULL,
      loading_date DATE NOT NULL,
      customer_id VARCHAR(50) NULL,
      customer_name VARCHAR(200) NOT NULL,
      customer_phone VARCHAR(50) NULL,
      customer_address TEXT NULL,
      customer_type VARCHAR(100) NULL,
      product_id INT NULL,
      product_name VARCHAR(255) NOT NULL,
      quantity DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      rate DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      total_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      cash_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      upi_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      bank_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      total_paid DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      due_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      notes TEXT NULL,
      created_by VARCHAR(100) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_sl_date (loading_date),
      INDEX idx_sl_customer (customer_name),
      INDEX idx_sl_txn (transaction_number)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS sunday_loading_items (
      id INT AUTO_INCREMENT PRIMARY KEY,
      sunday_loading_id INT NOT NULL,
      product_id INT NULL,
      product_name VARCHAR(255) NOT NULL,
      quantity DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      rate DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      total_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_sli_loading (sunday_loading_id),
      INDEX idx_sli_product (product_id),
      CONSTRAINT fk_sli_loading FOREIGN KEY (sunday_loading_id) REFERENCES sunday_loading(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS sunday_loading_dispatches (
      id INT AUTO_INCREMENT PRIMARY KEY,
      dispatch_number VARCHAR(50) UNIQUE NOT NULL,
      loading_date DATE NOT NULL,
      company VARCHAR(200) NOT NULL,
      customer_id VARCHAR(50) NULL,
      customer_name VARCHAR(200) NOT NULL,
      customer_phone VARCHAR(50) NULL,
      customer_address TEXT NULL,
      notes TEXT NULL,
      status ENUM('ACTIVE','COMPLETED') NOT NULL DEFAULT 'ACTIVE',
      completed_by VARCHAR(100) NULL,
      completed_at DATETIME NULL,
      created_by VARCHAR(100) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_sld_date (loading_date),
      INDEX idx_sld_customer (customer_name),
      INDEX idx_sld_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  const [dispatchColumns] = await connection.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sunday_loading_dispatches'`
  );
  const dispatchColumnNames = new Set(dispatchColumns.map(row => row.COLUMN_NAME));
  if (!dispatchColumnNames.has('status')) {
    await connection.query(`ALTER TABLE sunday_loading_dispatches ADD COLUMN status ENUM('ACTIVE','COMPLETED') NOT NULL DEFAULT 'ACTIVE' AFTER notes`);
  }
  if (!dispatchColumnNames.has('completed_by')) {
    await connection.query(`ALTER TABLE sunday_loading_dispatches ADD COLUMN completed_by VARCHAR(100) NULL AFTER status`);
  }
  if (!dispatchColumnNames.has('completed_at')) {
    await connection.query(`ALTER TABLE sunday_loading_dispatches ADD COLUMN completed_at DATETIME NULL AFTER completed_by`);
  }
  const [dispatchStatusIndexes] = await connection.query(
    `SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sunday_loading_dispatches' AND INDEX_NAME = 'idx_sld_status'`
  );
  if (!dispatchStatusIndexes.length) {
    await connection.query(`ALTER TABLE sunday_loading_dispatches ADD INDEX idx_sld_status (status)`);
  }

  await connection.query(`
    CREATE TABLE IF NOT EXISTS sunday_loading_dispatch_items (
      id INT AUTO_INCREMENT PRIMARY KEY,
      dispatch_id INT NOT NULL,
      product_id INT NULL,
      product_name VARCHAR(255) NOT NULL,
      quantity DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_sldi_dispatch (dispatch_id),
      CONSTRAINT fk_sldi_dispatch FOREIGN KEY (dispatch_id) REFERENCES sunday_loading_dispatches(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS sunday_sales (
      id INT AUTO_INCREMENT PRIMARY KEY,
      sale_number VARCHAR(50) UNIQUE NOT NULL,
      sale_date DATE NOT NULL,
      company VARCHAR(200) NOT NULL,
      customer_id VARCHAR(50) NULL,
      customer_name VARCHAR(200) NOT NULL,
      customer_phone VARCHAR(50) NULL,
      customer_address TEXT NULL,
      total_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      notes TEXT NULL,
      created_by VARCHAR(100) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_ss_date (sale_date),
      INDEX idx_ss_customer (customer_name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS sunday_sale_items (
      id INT AUTO_INCREMENT PRIMARY KEY,
      sale_id INT NOT NULL,
      product_id INT NULL,
      product_name VARCHAR(255) NOT NULL,
      quantity DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      rate_with_tax DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      tax_percent DECIMAL(5, 2) NOT NULL DEFAULT 0.00,
      basic_rate DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      total_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_ssi_sale (sale_id),
      CONSTRAINT fk_ssi_sale FOREIGN KEY (sale_id) REFERENCES sunday_sales(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  const [saleItemColumns] = await connection.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sunday_sale_items'`
  );
  const saleItemColumnNames = new Set(saleItemColumns.map(row => row.COLUMN_NAME));
  if (!saleItemColumnNames.has('rate_with_tax')) {
    await connection.query(`ALTER TABLE sunday_sale_items ADD COLUMN rate_with_tax DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER quantity`);
    if (saleItemColumnNames.has('rate')) await connection.query(`UPDATE sunday_sale_items SET rate_with_tax = rate`);
  }
  if (!saleItemColumnNames.has('tax_percent')) {
    await connection.query(`ALTER TABLE sunday_sale_items ADD COLUMN tax_percent DECIMAL(5, 2) NOT NULL DEFAULT 0.00 AFTER rate_with_tax`);
  }
  if (!saleItemColumnNames.has('basic_rate')) {
    await connection.query(`ALTER TABLE sunday_sale_items ADD COLUMN basic_rate DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER tax_percent`);
    await connection.query(`UPDATE sunday_sale_items SET basic_rate = rate_with_tax WHERE tax_percent = 0`);
  }

  // Preserve existing single-product transactions as one item each.
  await connection.query(`
    INSERT INTO sunday_loading_items
      (sunday_loading_id, product_id, product_name, quantity, rate, total_amount)
    SELECT sl.id, sl.product_id, sl.product_name, sl.quantity, sl.rate, sl.total_amount
    FROM sunday_loading sl
    WHERE NOT EXISTS (
      SELECT 1 FROM sunday_loading_items sli WHERE sli.sunday_loading_id = sl.id
    )
  `);

  console.log('Core tables verified.');
}

export async function runMigration(shouldExit = false) {
  let connection;
  try {
    const dbName = process.env.DB_NAME || 'kemps_inventory';

    connection = await mysql.createConnection({
      host: process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.DB_PORT || '3306', 10),
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || ''
    });

    await connection.query(
      `CREATE DATABASE IF NOT EXISTS ${quoteIdentifier(dbName)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    await connection.query(`USE ${quoteIdentifier(dbName)}`);

    // Check and repair any corrupted InnoDB tables / orphan tablespaces
    await repairCorruptedTables(connection, dbName);

    console.log('Running schema migrations...');
    await ensureCoreTables(connection);

    // 1. Verify inventory_bills table exists before altering it
    const [tableExists] = await connection.query(
      `SELECT TABLE_NAME
      FROM INFORMATION_SCHEMA.TABLES
      WHERE TABLE_SCHEMA = ?
      AND TABLE_NAME = 'inventory_bills'`,
      [dbName]
    );

    if (tableExists.length === 0) {
      console.warn(
        'inventory_bills table does not exist. Skipping inventory_bills migration.'
      );
    } else {
      const [cols] = await connection.query(
        `SELECT COLUMN_NAME
        FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = ?
        AND TABLE_NAME = 'inventory_bills'
        AND COLUMN_NAME = 'is_manual'`,
        [dbName]
      );

      if (cols.length === 0) {
        console.log(
          'Adding is_manual, advance_paid, credit_note, status columns to inventory_bills...'
        );

        await connection.query(`
          ALTER TABLE inventory_bills
          ADD COLUMN is_manual BOOLEAN DEFAULT FALSE,
          ADD COLUMN advance_paid DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
          ADD COLUMN credit_note DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
          ADD COLUMN status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        `);

        console.log('Columns added successfully.');

        await connection.query(`
          UPDATE inventory_bills
          SET status = 'SETTLED'
          WHERE payment_method != 'Credit'
        `);

        await connection.query(`
          UPDATE inventory_bills
          SET status = 'PENDING'
          WHERE payment_method = 'Credit'
        `);

        console.log('Existing statuses initialized.');
      } else {
        console.log('inventory_bills table columns already up-to-date.');
      }
    }

    // 2. Create supplier_payments table if not exists
    console.log('Creating supplier_payments table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS supplier_payments (
        id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PRIMARY KEY,
        bill_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        payment_date DATE NOT NULL,
        amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        payment_mode VARCHAR(50) NOT NULL,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (bill_id) REFERENCES inventory_bills(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('supplier_payments table verified.');

    // 3. Create pet_bottle_batches table if not exists
    console.log('Creating pet_bottle_batches table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS pet_bottle_batches (
        id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PRIMARY KEY,
        batch_date DATE NOT NULL,
        finished_product_id INT NOT NULL,
        raw_material_id INT NOT NULL,
        bags_used DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
        actual_reading DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        expected_reading DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        difference_val DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        bottle_bags INT DEFAULT 0,
        wastage DECIMAL(12, 2) DEFAULT 0.00,
        start_time VARCHAR(50) NULL,
        stop_time VARCHAR(50) NULL,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (finished_product_id) REFERENCES raw_materials(id) ON DELETE RESTRICT,
        FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('pet_bottle_batches table verified.');

    // Check if start_time exists in pet_bottle_batches
    const [pbCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'pet_bottle_batches' AND COLUMN_NAME = 'start_time'`,
      [dbName]
    );

    if (pbCols.length === 0) {
      console.log('Adding start_time and stop_time columns to pet_bottle_batches...');
      await connection.query(`
        ALTER TABLE pet_bottle_batches
        ADD COLUMN start_time VARCHAR(50) NULL,
        ADD COLUMN stop_time VARCHAR(50) NULL
      `);
      console.log('Columns added successfully.');
    } else {
      console.log('pet_bottle_batches table columns already up-to-date.');
    }

    // Check if machine_id exists in pet_bottle_batches
    const [machCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'pet_bottle_batches' AND COLUMN_NAME = 'machine_id'`,
      [dbName]
    );

    if (machCols.length === 0) {
      console.log('Adding machine_id column to pet_bottle_batches...');
      await connection.query(`
        ALTER TABLE pet_bottle_batches
        ADD COLUMN machine_id VARCHAR(50) NULL
      `);
      console.log('machine_id column added to pet_bottle_batches successfully.');
    }

    // 4. Create production_batches table if not exists
    console.log('Creating production_batches table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS production_batches (
        id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PRIMARY KEY,
        production_date DATE NOT NULL,
        finished_product_id INT NOT NULL,
        production_boxes INT NOT NULL,
        bottles_per_box INT NOT NULL,
        batch_no VARCHAR(50) NULL,
        mfg_date DATE NOT NULL,
        expiry_date DATE NOT NULL,
        start_time VARCHAR(50) NULL,
        end_time VARCHAR(50) NULL,
        ink_qty DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
        solvent_qty DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (finished_product_id) REFERENCES finished_products(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('production_batches table verified.');

    // Check if end_time column exists, and rename stop_time if it does not
    const [prodEndCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'production_batches' AND COLUMN_NAME = 'end_time'`,
      [dbName]
    );
    if (prodEndCols.length === 0) {
      const [prodStopCols] = await connection.query(
        `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'production_batches' AND COLUMN_NAME = 'stop_time'`,
        [dbName]
      );
      if (prodStopCols.length > 0) {
        console.log('Changing stop_time column to end_time in production_batches...');
        await connection.query(`
          ALTER TABLE production_batches 
          CHANGE COLUMN stop_time end_time VARCHAR(50) NULL
        `);
        console.log('Column stop_time successfully changed to end_time.');
      } else {
        console.log('Adding end_time column to production_batches...');
        await connection.query(`
          ALTER TABLE production_batches 
          ADD COLUMN end_time VARCHAR(50) NULL
        `);
        console.log('Column end_time successfully added.');
      }
    } else {
      console.log('production_batches table columns already up-to-date.');
    }

    // 5. Create production_material_usages table if not exists
    console.log('Creating production_material_usages table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS production_material_usages (
        id INT AUTO_INCREMENT PRIMARY KEY,
        production_batch_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        raw_material_id INT NOT NULL,
        quantity DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        wastage DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        FOREIGN KEY (production_batch_id) REFERENCES production_batches(id) ON DELETE CASCADE,
        FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('production_material_usages table verified.');

    // 6. Create customer_bills table if not exists
    console.log('Creating customer_bills table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS customer_bills (
        id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PRIMARY KEY,
        billing_date DATE NOT NULL,
        company VARCHAR(100) NOT NULL,
        customer_type VARCHAR(50) NOT NULL,
        customer_id VARCHAR(20) NULL,
        customer_name VARCHAR(200) NOT NULL,
        customer_phone VARCHAR(15) NOT NULL,
        customer_gstin VARCHAR(20) NULL,
        customer_address TEXT NULL,
        grand_total DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        payment_mode VARCHAR(50) NOT NULL,
        amount_paid DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        due_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        cash_paid DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        upi_paid DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        bank_paid DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('customer_bills table verified.');

    // 7. Create customer_bill_items table if not exists
    console.log('Creating customer_bill_items table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS customer_bill_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        bill_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        finished_product_id INT NOT NULL,
        quantity INT NOT NULL,
        rate_with_tax DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        tax_percent DECIMAL(5, 2) NOT NULL DEFAULT 0.00,
        basic_rate DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        total_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        FOREIGN KEY (bill_id) REFERENCES customer_bills(id) ON DELETE CASCADE,
        FOREIGN KEY (finished_product_id) REFERENCES finished_products(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('customer_bill_items table verified.');

    // 8. Create customer_payments table if not exists
    console.log('Creating customer_payments table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS customer_payments (
        id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PRIMARY KEY,
        bill_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL,
        payment_date DATE NOT NULL,
        payment_method VARCHAR(50) NOT NULL,
        amount_received DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        remarks TEXT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (bill_id) REFERENCES customer_bills(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('customer_payments table verified.');

    // 9. Create loading_sessions table if not exists
    console.log('Verifying loading tables schema...');

    console.log('Creating loading_sessions table...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS loading_sessions (
        id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PRIMARY KEY,
        customer_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        loading_date DATE NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
        remarks TEXT NULL,
        bill_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
        FOREIGN KEY (bill_id) REFERENCES customer_bills(id) ON DELETE SET NULL,
        INDEX idx_customer_id (customer_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('loading_sessions table verified.');

    // 10. Create loading_trips table if not exists
    console.log('Creating loading_trips table...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS loading_trips (
        id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PRIMARY KEY,
        session_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        trip_number INT NOT NULL,
        godown VARCHAR(20) NOT NULL,
        remarks TEXT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (session_id) REFERENCES loading_sessions(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('loading_trips table verified.');

    // 11. Create loading_trip_items table if not exists
    console.log('Creating loading_trip_items table...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS loading_trip_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        trip_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        finished_product_id INT NOT NULL,
        quantity INT NOT NULL DEFAULT 0,
        return_qty INT NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (trip_id) REFERENCES loading_trips(id) ON DELETE CASCADE,
        FOREIGN KEY (finished_product_id) REFERENCES finished_products(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('loading_trip_items table verified.');

    // 11b. Create loading_returns table if not exists
    console.log('Creating loading_returns table...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS loading_returns (
        id INT AUTO_INCREMENT PRIMARY KEY,
        session_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        finished_product_id INT NOT NULL,
        quantity INT NOT NULL DEFAULT 0,
        reason VARCHAR(255) NOT NULL,
        user_name VARCHAR(100) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (session_id) REFERENCES loading_sessions(id) ON DELETE CASCADE,
        FOREIGN KEY (finished_product_id) REFERENCES finished_products(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('loading_returns table verified.');

    // 12. Add credit_balance column to customers if not exists
    const [custCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'customers' AND COLUMN_NAME = 'credit_balance'`,
      [dbName]
    );
    if (custCols.length === 0) {
      console.log('Adding credit_balance column to customers...');
      await connection.query(`ALTER TABLE customers ADD COLUMN credit_balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00`);
    } else {
      console.log('customers.credit_balance column verified.');
    }

    // 13. Create sales_returns table if not exists
    console.log('Creating sales_returns table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS sales_returns (
        id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PRIMARY KEY,
        return_date DATE NOT NULL,
        customer_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        bill_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        total_return_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        reason VARCHAR(100) NOT NULL,
        created_by VARCHAR(100) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
        FOREIGN KEY (bill_id) REFERENCES customer_bills(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('sales_returns table verified.');

    // 14. Create sales_return_items table if not exists
    console.log('Creating sales_return_items table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS sales_return_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        sales_return_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        finished_product_id INT NOT NULL,
        quantity INT NOT NULL,
        rate_with_tax DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        tax_percent DECIMAL(5, 2) NOT NULL DEFAULT 0.00,
        total_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        FOREIGN KEY (sales_return_id) REFERENCES sales_returns(id) ON DELETE CASCADE,
        FOREIGN KEY (finished_product_id) REFERENCES finished_products(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('sales_return_items table verified.');

    // 15. Create customer_orders table if not exists
    console.log('Creating customer_orders table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS customer_orders (
        id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PRIMARY KEY,
        customer_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL,
        customer_name VARCHAR(100) NOT NULL,
        customer_phone VARCHAR(15) NOT NULL,
        customer_gstin VARCHAR(20) NULL,
        customer_address TEXT NULL,
        customer_type VARCHAR(50) NOT NULL DEFAULT 'General Customer',
        alternate_phone VARCHAR(15) NULL,
        supply_date DATE NOT NULL,
        supply_time TIME NOT NULL,
        delivery_address TEXT NULL,
        delivery_instructions TEXT NULL,
        sub_total DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        discount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        tax DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        grand_total DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        payment_mode VARCHAR(50) NOT NULL DEFAULT 'Cash',
        advance_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        pending_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        notes TEXT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
        created_by VARCHAR(100) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        edited_by VARCHAR(100) NULL,
        edited_at TIMESTAMP NULL,
        supplied_by VARCHAR(100) NULL,
        supplied_at TIMESTAMP NULL,
        cancelled_by VARCHAR(100) NULL,
        cancelled_at TIMESTAMP NULL,
        cancellation_reason VARCHAR(255) NULL,
        FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('customer_orders table verified.');

    // 16. Create customer_order_items table if not exists
    console.log('Creating customer_order_items table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS customer_order_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        order_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        finished_product_id INT NOT NULL,
        quantity INT NOT NULL,
        rate DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        FOREIGN KEY (order_id) REFERENCES customer_orders(id) ON DELETE CASCADE,
        FOREIGN KEY (finished_product_id) REFERENCES finished_products(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('customer_order_items table verified.');

    // 17. Create raw_material_ledger_manual_opening table if not exists
    console.log('Creating raw_material_ledger_manual_opening table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS raw_material_ledger_manual_opening (
        id INT AUTO_INCREMENT PRIMARY KEY,
        ledger_date DATE NOT NULL,
        raw_material_id INT NOT NULL,
        unit VARCHAR(20) NOT NULL,
        quantity DECIMAL(12, 2) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE CASCADE,
        UNIQUE KEY uq_rm_unit_date (raw_material_id, unit, ledger_date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('raw_material_ledger_manual_opening table verified.');

    // 18. Create raw_material_ledger_closings table if not exists
    console.log('Creating raw_material_ledger_closings table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS raw_material_ledger_closings (
        ledger_date DATE PRIMARY KEY,
        closed_by VARCHAR(100) NOT NULL,
        closed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('raw_material_ledger_closings table verified.');

    // 19. Create raw_material_ledger_snapshots table if not exists
    console.log('Creating raw_material_ledger_snapshots table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS raw_material_ledger_snapshots (
        id INT AUTO_INCREMENT PRIMARY KEY,
        ledger_date DATE NOT NULL,
        raw_material_id INT NOT NULL,
        unit VARCHAR(20) NOT NULL,
        opening_stock DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        stock_in DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        stock_out DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        closing_stock DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE CASCADE,
        FOREIGN KEY (ledger_date) REFERENCES raw_material_ledger_closings(ledger_date) ON DELETE CASCADE,
        UNIQUE KEY uq_rm_unit_snap_date (raw_material_id, unit, ledger_date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('raw_material_ledger_snapshots table verified.');

    // 20. Create finished_goods_ledger_manual_opening table if not exists
    console.log('Creating finished_goods_ledger_manual_opening table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS finished_goods_ledger_manual_opening (
        id INT AUTO_INCREMENT PRIMARY KEY,
        ledger_date DATE NOT NULL,
        finished_product_id INT NOT NULL,
        quantity DECIMAL(12, 2) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (finished_product_id) REFERENCES finished_products(id) ON DELETE CASCADE,
        UNIQUE KEY uq_fg_date (finished_product_id, ledger_date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('finished_goods_ledger_manual_opening table verified.');

    // 21. Create finished_goods_ledger_closings table if not exists
    console.log('Creating finished_goods_ledger_closings table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS finished_goods_ledger_closings (
        ledger_date DATE PRIMARY KEY,
        closed_by VARCHAR(100) NOT NULL,
        closed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('finished_goods_ledger_closings table verified.');

    // 22. Create finished_goods_ledger_snapshots table if not exists
    console.log('Creating finished_goods_ledger_snapshots table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS finished_goods_ledger_snapshots (
        id INT AUTO_INCREMENT PRIMARY KEY,
        ledger_date DATE NOT NULL,
        finished_product_id INT NOT NULL,
        opening_stock DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        stock_in DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        stock_out DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        closing_stock DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (finished_product_id) REFERENCES finished_products(id) ON DELETE CASCADE,
        FOREIGN KEY (ledger_date) REFERENCES finished_goods_ledger_closings(ledger_date) ON DELETE CASCADE,
        UNIQUE KEY uq_fg_snap_date (finished_product_id, ledger_date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('finished_goods_ledger_snapshots table verified.');

    // 23. Alter customers table and create can_supply_transactions table
    console.log('Verifying customers table alterations and can_supply_transactions table...');
    
    // Check if alternate_phone column exists in customers
    const [custAltCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'customers' AND COLUMN_NAME = 'alternate_phone'`,
      [dbName]
    );
    
    if (custAltCols.length === 0) {
      console.log('Adding alternate_phone and customer_type columns to customers...');
      await connection.query(`
        ALTER TABLE customers 
        ADD COLUMN alternate_phone VARCHAR(15) NULL,
        ADD COLUMN customer_type VARCHAR(50) NOT NULL DEFAULT 'General Customer'
      `);
      console.log('customer table columns added successfully.');
    } else {
      console.log('customers table columns verified.');
    }

    console.log('Creating can_supply_transactions table...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS can_supply_transactions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        customer_id VARCHAR(20) NOT NULL,
        transaction_date DATE NOT NULL,
        type ENUM('SUPPLY', 'RETURN') NOT NULL,
        supply_type ENUM('VK Can', 'RK Can', 'Function Can', 'Others') NOT NULL,
        product ENUM('20 Ltr Can', 'Dispenser') NOT NULL,
        quantity INT NOT NULL,
        rate DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        notes TEXT NULL,
        function_name VARCHAR(200) NULL,
        event_date DATE NULL,
        expected_return_date DATE NULL,
        parent_transaction_id INT NULL,
        created_by VARCHAR(100) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
        FOREIGN KEY (parent_transaction_id) REFERENCES can_supply_transactions(id) ON DELETE SET NULL,
        INDEX idx_customer_id (customer_id),
        INDEX idx_parent_trans_id (parent_transaction_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('can_supply_transactions table verified.');

    // 24. Alter customers table for deposit_balance and create can_deposit_ledger table
    console.log('Verifying customers table alterations for deposit_balance and can_deposit_ledger table...');
    
    // Check if deposit_balance column exists in customers
    const [custDepCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'customers' AND COLUMN_NAME = 'deposit_balance'`,
      [dbName]
    );
    
    if (custDepCols.length === 0) {
      console.log('Adding deposit_balance column to customers...');
      await connection.query(`
        ALTER TABLE customers 
        ADD COLUMN deposit_balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00
      `);
      console.log('customers.deposit_balance column added successfully.');
    } else {
      console.log('customers.deposit_balance column verified.');
    }

    console.log('Creating can_deposit_ledger table...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS can_deposit_ledger (
        id INT AUTO_INCREMENT PRIMARY KEY,
        transaction_id VARCHAR(30) UNIQUE NOT NULL,
        transaction_type ENUM('Deposit Received', 'Deposit Returned') NOT NULL,
        customer_id VARCHAR(20) NOT NULL,
        customer_name VARCHAR(200) NOT NULL,
        mobile_number VARCHAR(15) NOT NULL,
        qty INT NOT NULL DEFAULT 0,
        rate DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        payment_mode VARCHAR(50) NOT NULL,
        remarks TEXT NULL,
        balance_after_transaction DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        created_by VARCHAR(100) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
        INDEX idx_dep_customer_id (customer_id),
        INDEX idx_dep_trans_type (transaction_type)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('can_deposit_ledger table verified.');

    // 25. Create bank_accounts table if not exists
    console.log('Creating bank_accounts table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS bank_accounts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        bank_name VARCHAR(255) NOT NULL,
        account_number VARCHAR(100) UNIQUE NOT NULL,
        ifsc_code VARCHAR(50) NULL,
        branch VARCHAR(255) NULL,
        status TINYINT DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    
    // Check if column branch and status exist in bank_accounts (in case it pre-existed)
    const [bankAccCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'bank_accounts' AND COLUMN_NAME = 'branch'`,
      [dbName]
    );
    if (bankAccCols.length === 0) {
      console.log('Adding branch and status columns to bank_accounts...');
      await connection.query(`
        ALTER TABLE bank_accounts
        ADD COLUMN branch VARCHAR(255) NULL,
        ADD COLUMN status TINYINT DEFAULT 1
      `);
      console.log('bank_accounts altered successfully.');
    }
    console.log('bank_accounts table verified.');

    // Preserve legacy bank deposits while adding the account relationship.
    // Historical rows cannot be mapped safely without user input, so the new
    // column remains nullable on upgraded databases. New deposits always
    // provide bank_account_id through the API.
    const [depCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'bank_deposits' AND COLUMN_NAME = 'bank_account_id'`,
      [dbName]
    );
    if (depCols.length === 0) {
      console.log('Adding bank_account_id to existing bank_deposits table without deleting historical rows...');
      await connection.query(`
        ALTER TABLE bank_deposits
        ADD COLUMN bank_account_id INT NULL AFTER deposit_date,
        ADD INDEX idx_bank_deposits_account (bank_account_id)
      `);

      try {
        await connection.query(`
          ALTER TABLE bank_deposits
          ADD CONSTRAINT fk_bank_deposits_account
          FOREIGN KEY (bank_account_id) REFERENCES bank_accounts(id) ON DELETE RESTRICT
        `);
      } catch (fkErr) {
        console.warn('Migration note (bank_deposits account FK):', fkErr.message);
      }
    }

    // 26. Create bank_deposits table if not exists
    console.log('Creating bank_deposits table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS bank_deposits (
        id VARCHAR(20) PRIMARY KEY,
        deposit_date DATE NOT NULL,
        bank_account_id INT NOT NULL,
        amount DECIMAL(12, 2) NOT NULL,
        notes TEXT NULL,
        entered_by VARCHAR(100) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (bank_account_id) REFERENCES bank_accounts(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('bank_deposits table verified.');

    // 27. Create maintenance_records table if not exists
    console.log('Creating maintenance_records table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS maintenance_records (
        id VARCHAR(20) PRIMARY KEY,
        particular VARCHAR(100) NOT NULL,
        sub_detail VARCHAR(255) NULL,
        company VARCHAR(255) NULL,
        service_date DATE NOT NULL,
        next_due_date DATE NULL,
        note TEXT NULL,
        entered_by VARCHAR(100) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('maintenance_records table verified.');

    // 28. Create task_items table if not exists
    console.log('Creating task_items table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS task_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        task_text TEXT NOT NULL,
        assigned_to VARCHAR(100) NOT NULL,
        created_by VARCHAR(100) NOT NULL,
        status ENUM('PENDING','COMPLETED') NOT NULL DEFAULT 'PENDING',
        priority ENUM('Low','Normal','High','Urgent') NOT NULL DEFAULT 'Normal',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        completed_at TIMESTAMP NULL,
        completed_by VARCHAR(100) NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('task_items table verified.');

    // Seed finished product category 'Others' and finished product 'Can Deposit' if not exists
    let catId = null;
    const [othersCat] = await connection.query(
      `SELECT id FROM finished_product_categories WHERE name = 'Others'`
    );
    if (othersCat.length > 0) {
      catId = othersCat[0].id;
    } else {
      const [insertCatRes] = await connection.query(
        `INSERT INTO finished_product_categories (name) VALUES ('Others')`
      );
      catId = insertCatRes.insertId;
    }

    const [existingProd] = await connection.query(
      `SELECT id FROM finished_products WHERE name = 'Can Deposit'`
    );
    if (existingProd.length === 0) {
      await connection.query(
        `INSERT INTO finished_products (name, category_id, status) VALUES ('Can Deposit', ?, 1)`,
        [catId]
      );
    } else {
      console.log('Can Deposit finished product verified.');
    }

    // 29. Rename '20ltr Can' to '20 Ltr Can' and seed 'Dispenser' if not exists
    console.log('Renaming 20ltr Can and verifying Dispenser product...');
    await connection.query(
      `UPDATE finished_products SET name = '20 Ltr Can' WHERE name = '20ltr Can'`
    );
    const [dispenserProd] = await connection.query(
      `SELECT id FROM finished_products WHERE name = 'Dispenser'`
    );
    if (dispenserProd.length === 0) {
      await connection.query(
        `INSERT INTO finished_products (name, category_id, status) VALUES ('Dispenser', ?, 1)`,
        [catId]
      );
      console.log('Seeded Dispenser finished product.');
    } else {
      console.log('Dispenser finished product verified.');
    }

    // 30. Create payment_approvals table if not exists
    console.log('Creating payment_approvals table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS payment_approvals (
        id INT AUTO_INCREMENT PRIMARY KEY,
        approval_id VARCHAR(25) UNIQUE NOT NULL,
        transaction_id VARCHAR(50) NOT NULL,
        source_module ENUM('Billing', 'Expense', 'CanDeposit', 'CreditBalance', 'SupplierPayment') NOT NULL,
        transaction_type ENUM('Cash In', 'Cash Out') NOT NULL,
        reference_no VARCHAR(100) NOT NULL DEFAULT '',
        party_name VARCHAR(200) NOT NULL DEFAULT '',
        description TEXT,
        payment_method VARCHAR(100) NOT NULL DEFAULT 'Cash',
        cash_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
        upi_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
        bank_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
        amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
        transaction_date DATE NOT NULL,
        entered_by VARCHAR(100) NOT NULL DEFAULT '',
        remarks TEXT,
        status ENUM('Pending', 'Approved', 'Rejected') NOT NULL DEFAULT 'Pending',
        approved_by VARCHAR(100) NULL,
        approved_at TIMESTAMP NULL,
        rejected_by VARCHAR(100) NULL,
        rejected_at TIMESTAMP NULL,
        rejection_reason TEXT NULL,
        cash_ledger_updated TINYINT(1) NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_pa_status (status),
        INDEX idx_pa_source (source_module),
        INDEX idx_pa_type (transaction_type),
        INDEX idx_pa_date (transaction_date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('payment_approvals table verified.');

    // 31. Create cash_ledger table if not exists
    console.log('Creating cash_ledger table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS cash_ledger (
        id INT AUTO_INCREMENT PRIMARY KEY,
        approval_id VARCHAR(25) NOT NULL,
        transaction_id VARCHAR(50) NOT NULL,
        reference_no VARCHAR(100) NOT NULL DEFAULT '',
        type ENUM('Cash In', 'Cash Out') NOT NULL,
        source_module VARCHAR(100) NOT NULL DEFAULT '',
        description TEXT,
        amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
        opening_balance DECIMAL(12,2) NOT NULL DEFAULT 0.00,
        closing_balance DECIMAL(12,2) NOT NULL DEFAULT 0.00,
        approved_by VARCHAR(100) NOT NULL DEFAULT '',
        approved_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_cl_approval_id (approval_id),
        INDEX idx_cl_date (approved_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('cash_ledger table verified.');

    // 32. Add payment approval and reversal holding fields to financial tables
    console.log('Checking and adding holding/reversal columns to financial tables...');
    const [billStatusCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'customer_bills' AND COLUMN_NAME = 'payment_status'`,
      [dbName]
    );

    if (billStatusCols.length === 0) {
      console.log('Adding holding/reversal columns to customer_bills...');
      await connection.query(`
        ALTER TABLE customer_bills
        ADD COLUMN payment_status ENUM('Pending Approval', 'Approved', 'Rejected', 'Unpaid') DEFAULT 'Unpaid',
        ADD COLUMN pending_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN approved_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN rejected_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN approval_id VARCHAR(25) NULL,
        ADD COLUMN last_status_update TIMESTAMP NULL
      `);
      await connection.query(`
        UPDATE customer_bills
        SET payment_status = 'Approved', approved_amount = amount_paid
        WHERE amount_paid > 0
      `);
      await connection.query(`
        UPDATE customer_bills
        SET payment_status = 'Unpaid'
        WHERE amount_paid = 0
      `);
      console.log('customer_bills holding/reversal columns added and initialized.');
    }

    // Billing settlement and payment approval are separate state machines.
    // Only rebuild the enum when an existing database is missing a required
    // value; avoiding unconditional ALTERs prevents a table lock on startup.
    const requiredBillStatuses = [
      'Unpaid', 'Partial', 'Partially Paid', 'Paid',
      'Pending Approval', 'Approved', 'Rejected'
    ];
    const [billStatusColumns] = await connection.query(
      `SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'customer_bills'
         AND COLUMN_NAME = 'payment_status'`,
      [dbName]
    );
    const billStatusType = String(billStatusColumns[0]?.COLUMN_TYPE || '');
    const billStatusNeedsUpdate = requiredBillStatuses.some(
      status => !billStatusType.includes(`'${status}'`)
    );

    if (billStatusNeedsUpdate) {
      await connection.query(`
        ALTER TABLE customer_bills
        MODIFY COLUMN payment_status VARCHAR(30) NOT NULL DEFAULT 'Unpaid'
      `);
      await connection.query(`
        UPDATE customer_bills
        SET payment_status = CASE
          WHEN COALESCE(due_amount, 0) <= 0 THEN 'Paid'
          WHEN COALESCE(amount_paid, 0) > 0 THEN 'Partial'
          ELSE 'Unpaid'
        END
        WHERE payment_status NOT IN
          ('Unpaid', 'Partial', 'Partially Paid', 'Paid', 'Pending Approval', 'Approved', 'Rejected')
           OR payment_status IS NULL
           OR payment_status = ''
      `);
      await connection.query(`
        ALTER TABLE customer_bills
        MODIFY COLUMN payment_status ENUM(
          'Unpaid', 'Partial', 'Partially Paid', 'Paid',
          'Pending Approval', 'Approved', 'Rejected'
        ) NOT NULL DEFAULT 'Unpaid'
      `);
    }

    const [custPayCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'customer_payments' AND COLUMN_NAME = 'payment_status'`,
      [dbName]
    );
    if (custPayCols.length === 0) {
      console.log('Adding holding/reversal columns to customer_payments...');
      await connection.query(`
        ALTER TABLE customer_payments
        ADD COLUMN payment_status ENUM('Pending Approval', 'Approved', 'Rejected', 'Unpaid') DEFAULT 'Pending Approval',
        ADD COLUMN pending_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN approved_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN rejected_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN approval_id VARCHAR(25) NULL,
        ADD COLUMN last_status_update TIMESTAMP NULL
      `);
      await connection.query(`
        UPDATE customer_payments
        SET payment_status = 'Approved', approved_amount = amount_received
      `);
      console.log('customer_payments holding/reversal columns added and initialized.');
    }

    const [custPayMethodCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'customer_payments' AND COLUMN_NAME = 'cash_paid'`,
      [dbName]
    );
    if (custPayMethodCols.length === 0) {
      console.log('Adding cash_paid, upi_paid, bank_paid columns to customer_payments...');
      await connection.query(`
        ALTER TABLE customer_payments
        ADD COLUMN cash_paid DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN upi_paid DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN bank_paid DECIMAL(12, 2) NOT NULL DEFAULT 0.00
      `);
      console.log('customer_payments cash_paid, upi_paid, bank_paid columns added.');
    }

    const [expCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'expenses' AND COLUMN_NAME = 'payment_status'`,
      [dbName]
    );
    if (expCols.length === 0) {
      console.log('Adding holding/reversal columns to expenses...');
      await connection.query(`
        ALTER TABLE expenses
        ADD COLUMN payment_status ENUM('Pending Approval', 'Approved', 'Rejected', 'Unpaid') DEFAULT 'Pending Approval',
        ADD COLUMN pending_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN approved_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN rejected_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN approval_id VARCHAR(25) NULL,
        ADD COLUMN last_status_update TIMESTAMP NULL
      `);
      await connection.query(`
        UPDATE expenses
        SET payment_status = 'Approved', approved_amount = amount
      `);
      console.log('expenses holding/reversal columns added and initialized.');
    }

    const [supPayCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'supplier_payments' AND COLUMN_NAME = 'payment_status'`,
      [dbName]
    );
    if (supPayCols.length === 0) {
      console.log('Adding holding/reversal columns to supplier_payments...');
      await connection.query(`
        ALTER TABLE supplier_payments
        ADD COLUMN payment_status ENUM('Pending Approval', 'Approved', 'Rejected', 'Unpaid') DEFAULT 'Pending Approval',
        ADD COLUMN pending_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN approved_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN rejected_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN approval_id VARCHAR(25) NULL,
        ADD COLUMN last_status_update TIMESTAMP NULL
      `);
      await connection.query(`
        UPDATE supplier_payments
        SET payment_status = 'Approved', approved_amount = amount
      `);
      console.log('supplier_payments holding/reversal columns added and initialized.');
    }

    const [canDepCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'can_deposit_ledger' AND COLUMN_NAME = 'payment_status'`,
      [dbName]
    );
    if (canDepCols.length === 0) {
      console.log('Adding holding/reversal columns to can_deposit_ledger...');
      await connection.query(`
        ALTER TABLE can_deposit_ledger
        ADD COLUMN payment_status ENUM('Pending Approval', 'Approved', 'Rejected', 'Unpaid') DEFAULT 'Pending Approval',
        ADD COLUMN pending_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN approved_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN rejected_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN approval_id VARCHAR(25) NULL,
        ADD COLUMN last_status_update TIMESTAMP NULL
      `);
      await connection.query(`
        UPDATE can_deposit_ledger
        SET payment_status = 'Approved', approved_amount = amount
      `);
      console.log('can_deposit_ledger holding/reversal columns added and initialized.');
    }

    // 33. Create costing tables
    console.log('Creating costing master tables if they do not exist...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS raw_material_costs (
        raw_material_id INT PRIMARY KEY,
        use_purchase_cost TINYINT(1) NOT NULL DEFAULT 1,
        manual_cost DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS cost_templates (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(100) UNIQUE NOT NULL,
        components TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS cost_sheets (
        id INT AUTO_INCREMENT PRIMARY KEY,
        finished_product_id INT UNIQUE NOT NULL,
        total_cost DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (finished_product_id) REFERENCES finished_products(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS cost_sheet_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        cost_sheet_id INT NOT NULL,
        component_name VARCHAR(100) NOT NULL,
        component_type ENUM('RAW_MATERIAL', 'OVERHEAD') NOT NULL,
        raw_material_id INT NULL,
        quantity DECIMAL(12, 4) NOT NULL DEFAULT 1.0000,
        cost_value DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
        FOREIGN KEY (cost_sheet_id) REFERENCES cost_sheets(id) ON DELETE CASCADE,
        FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS cost_sheet_history (
        id INT AUTO_INCREMENT PRIMARY KEY,
        finished_product_id INT NOT NULL,
        change_date DATE NOT NULL,
        old_cost DECIMAL(12, 4) NOT NULL,
        new_cost DECIMAL(12, 4) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (finished_product_id) REFERENCES finished_products(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('Costing master tables verified.');

    // 34. Check and add unit_cost and production_value columns to production_batches
    const [prodCostCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'production_batches' AND COLUMN_NAME = 'unit_cost'`,
      [dbName]
    );
    if (prodCostCols.length === 0) {
      console.log('Adding unit_cost and production_value columns to production_batches...');
      await connection.query(`
        ALTER TABLE production_batches
        ADD COLUMN unit_cost DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
        ADD COLUMN production_value DECIMAL(12, 2) NOT NULL DEFAULT 0.00
      `);
    }

    // 35. Check and add unit_cost and production_value columns to pet_bottle_batches
    const [pbCostCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'pet_bottle_batches' AND COLUMN_NAME = 'unit_cost'`,
      [dbName]
    );
    if (pbCostCols.length === 0) {
      console.log('Adding unit_cost and production_value columns to pet_bottle_batches...');
      await connection.query(`
        ALTER TABLE pet_bottle_batches
        ADD COLUMN unit_cost DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
        ADD COLUMN production_value DECIMAL(12, 2) NOT NULL DEFAULT 0.00
      `);
    }

    // 36. Check and add unit_cost and total_cost columns to customer_bill_items
    const [biCostCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'customer_bill_items' AND COLUMN_NAME = 'unit_cost'`,
      [dbName]
    );
    if (biCostCols.length === 0) {
      console.log('Adding unit_cost and total_cost columns to customer_bill_items...');
      await connection.query(`
        ALTER TABLE customer_bill_items
        ADD COLUMN unit_cost DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
        ADD COLUMN total_cost DECIMAL(12, 2) NOT NULL DEFAULT 0.00
      `);
    }

    // 37. Check and add cogs and profit columns to customer_bills
    const [billCogsCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'customer_bills' AND COLUMN_NAME = 'cogs'`,
      [dbName]
    );
    if (billCogsCols.length === 0) {
      console.log('Adding cogs and profit columns to customer_bills...');
      await connection.query(`
        ALTER TABLE customer_bills
        ADD COLUMN cogs DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN profit DECIMAL(12, 2) NOT NULL DEFAULT 0.00
      `);
    }

    // 38. Check and add unit_cost and total_cost columns to sales_return_items
    const [sriCostCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'sales_return_items' AND COLUMN_NAME = 'unit_cost'`,
      [dbName]
    );
    if (sriCostCols.length === 0) {
      console.log('Adding unit_cost and total_cost columns to sales_return_items...');
      await connection.query(`
        ALTER TABLE sales_return_items
        ADD COLUMN unit_cost DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
        ADD COLUMN total_cost DECIMAL(12, 2) NOT NULL DEFAULT 0.00
      `);
    }

    // 39. Check and add cogs columns to sales_returns
    const [retCogsCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'sales_returns' AND COLUMN_NAME = 'cogs'`,
      [dbName]
    );
    if (retCogsCols.length === 0) {
      console.log('Adding cogs columns to sales_returns...');
      await connection.query(`
        ALTER TABLE sales_returns
        ADD COLUMN cogs DECIMAL(12, 2) NOT NULL DEFAULT 0.00
      `);
    }

    // 40. Add category and payment_method columns to expenses, and category to payment_approvals
    console.log('Checking and adding category & payment_method columns to expenses...');
    const [expCatCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'expenses' AND COLUMN_NAME = 'category'`,
      [dbName]
    );
    if (expCatCols.length === 0) {
      console.log('Adding category and payment_method to expenses...');
      await connection.query(`
        ALTER TABLE expenses
        ADD COLUMN category VARCHAR(100) NOT NULL DEFAULT 'General',
        ADD COLUMN payment_method VARCHAR(50) NOT NULL DEFAULT 'Cash'
      `);
      console.log('Columns category and payment_method added to expenses.');
    }

    console.log('Converting expenses table collation to utf8mb4_unicode_ci...');
    await connection.query('ALTER TABLE expenses CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');


    const [paCatCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'payment_approvals' AND COLUMN_NAME = 'category'`,
      [dbName]
    );
    if (paCatCols.length === 0) {
      console.log('Adding category to payment_approvals...');
      await connection.query(`
        ALTER TABLE payment_approvals
        ADD COLUMN category VARCHAR(100) NULL
      `);
      console.log('Column category added to payment_approvals.');
    }

    // 41. Add qty_in_pc_per_kg column to raw_materials if not exists
    const [rmQtyCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'raw_materials' AND COLUMN_NAME = 'qty_in_pc_per_kg'`,
      [dbName]
    );
    if (rmQtyCols.length === 0) {
      console.log('Adding qty_in_pc_per_kg column to raw_materials...');
      await connection.query(`
        ALTER TABLE raw_materials
        ADD COLUMN qty_in_pc_per_kg DECIMAL(10, 2) DEFAULT NULL
      `);
      console.log('Column qty_in_pc_per_kg added successfully.');
    } else {
      console.log('raw_materials.qty_in_pc_per_kg column verified.');
    }

    // 42. Add address column to company_details if not exists
    const [companyAddressCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'company_details' AND COLUMN_NAME = 'address'`,
      [dbName]
    );
    if (companyAddressCols.length === 0) {
      console.log('Adding address column to company_details...');
      await connection.query(`
        ALTER TABLE company_details
        ADD COLUMN address TEXT DEFAULT NULL
      `);
      console.log('Column address added to company_details successfully.');
    } else {
      console.log('company_details.address column verified.');
    }

    // 43. Update pet_bottle_batches foreign key for finished_product_id to point to raw_materials
    const [fkRows] = await connection.query(
      `SELECT CONSTRAINT_NAME 
       FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE 
       WHERE TABLE_SCHEMA = ? 
         AND TABLE_NAME = 'pet_bottle_batches' 
         AND COLUMN_NAME = 'finished_product_id' 
         AND REFERENCED_TABLE_NAME = 'finished_products'`,
      [dbName]
    );

    if (fkRows.length > 0) {
      const constraintName = fkRows[0].CONSTRAINT_NAME;
      console.log(`Dropping foreign key constraint ${constraintName} on pet_bottle_batches...`);
      await connection.query(`ALTER TABLE pet_bottle_batches DROP FOREIGN KEY \`${constraintName}\``);
      
      // Update existing records in pet_bottle_batches: 
      // We need to map old finished_product_id to the raw_materials category 'Bottles' ID that matches the name.
      const [oldBatches] = await connection.query(`SELECT DISTINCT finished_product_id FROM pet_bottle_batches`);
      for (const batch of oldBatches) {
        const fpId = batch.finished_product_id;
        const [fpNameRows] = await connection.query(`SELECT name FROM finished_products WHERE id = ?`, [fpId]);
        if (fpNameRows.length > 0) {
          const fpName = fpNameRows[0].name;
          // Find matching raw material in category 'Bottles'
          const [rmRows] = await connection.query(
            `SELECT rm.id FROM raw_materials rm 
             JOIN raw_material_categories rmc ON rm.category_id = rmc.id 
             WHERE LOWER(rmc.name) = 'bottles' AND LOWER(rm.sub_product_name) = LOWER(?)`,
            [fpName]
          );
          if (rmRows.length > 0) {
            const newRmId = rmRows[0].id;
            console.log(`Migrating pet_bottle_batches finished_product_id from FP ID ${fpId} (${fpName}) to RM ID ${newRmId}`);
            await connection.query(
              `UPDATE pet_bottle_batches SET finished_product_id = ? WHERE finished_product_id = ?`,
              [newRmId, fpId]
            );
            await connection.query(
              `UPDATE stock_register 
               SET item_type = 'RAW_MATERIAL', item_id = ? 
               WHERE transaction_type = 'PRODUCTION' AND item_type = 'FINISHED_PRODUCT' AND item_id = ?`,
              [newRmId, fpId]
            );
          } else {
            // Create it under "Bottles" category
            const [bottlesCatRows] = await connection.query(`SELECT id FROM raw_material_categories WHERE LOWER(name) = 'bottles'`);
            let bottlesCatId;
            if (bottlesCatRows.length > 0) {
              bottlesCatId = bottlesCatRows[0].id;
            } else {
              const [catRes] = await connection.query(`INSERT INTO raw_material_categories (name) VALUES ('Bottles')`);
              bottlesCatId = catRes.insertId;
            }
            const [insertRes] = await connection.query(
              `INSERT INTO raw_materials (category_id, sub_product_name, unit, status) VALUES (?, ?, 'PCS', 1)`,
              [bottlesCatId, fpName]
            );
            const newRmId = insertRes.insertId;
            console.log(`Created new raw material for bottle '${fpName}' with ID ${newRmId}`);
            await connection.query(
              `UPDATE pet_bottle_batches SET finished_product_id = ? WHERE finished_product_id = ?`,
              [newRmId, fpId]
            );
            await connection.query(
              `UPDATE stock_register 
               SET item_type = 'RAW_MATERIAL', item_id = ? 
               WHERE transaction_type = 'PRODUCTION' AND item_type = 'FINISHED_PRODUCT' AND item_id = ?`,
              [newRmId, fpId]
            );
          }
        }
      }

      console.log('Adding new foreign key constraint pointing to raw_materials...');
      await connection.query(`
        ALTER TABLE pet_bottle_batches 
        ADD CONSTRAINT fk_pet_bottle_batches_product 
        FOREIGN KEY (finished_product_id) REFERENCES raw_materials(id) ON DELETE RESTRICT
      `);
      console.log('Foreign key constraint updated successfully.');
    } else {
      console.log('Constraint for finished_product_id in pet_bottle_batches already updated or not present.');
    }

    // 44. Create stock_corrections table if not exists
    console.log('Creating stock_corrections table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS stock_corrections (
        id VARCHAR(20) PRIMARY KEY,
        correction_date DATE NOT NULL,
        raw_material_id INT NOT NULL,
        opening_stock DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        opening_bags_box DECIMAL(10, 2) DEFAULT 0.00,
        physical_stock DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        physical_bags_box DECIMAL(10, 2) DEFAULT 0.00,
        difference_qty DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        adjustment_type VARCHAR(20) NOT NULL,
        remarks TEXT NOT NULL,
        created_by VARCHAR(100) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('stock_corrections table verified.');

    // 45. Create customer_ledger table if not exists
    console.log('Creating customer_ledger table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS customer_ledger (
        id INT AUTO_INCREMENT PRIMARY KEY,
        date DATE NOT NULL,
        customer_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        entry_type VARCHAR(20) NOT NULL,
        reference_no VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        particular TEXT NOT NULL,
        debit DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        credit DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
        INDEX idx_ledger_customer (customer_id),
        INDEX idx_ledger_date (date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('customer_ledger table verified.');

    // Check if we need to seed historical data
    const [ledgerCountRows] = await connection.query('SELECT COUNT(*) as count FROM customer_ledger');
    if (ledgerCountRows[0].count === 0) {
      console.log('Seeding customer_ledger with historical data...');

      // A. Fetch existing bills
      const [bills] = await connection.query(
        `SELECT id, billing_date, customer_id, grand_total, amount_paid, payment_status 
         FROM customer_bills 
         WHERE customer_id IS NOT NULL`
      );

      for (const bill of bills) {
        // 1. Insert SALE (debit)
        await connection.query(
          `INSERT INTO customer_ledger (date, customer_id, entry_type, reference_no, particular, debit, credit, balance, created_at)
           VALUES (?, ?, 'SALE', ?, 'Sale Entry', ?, 0.00, 0.00, NOW())`,
          [bill.billing_date, bill.customer_id, bill.id, bill.grand_total]
        );

        // 2. Insert downpayment/applied credit (credit) if it was paid/approved at creation
        const amtPaid = parseFloat(bill.amount_paid) || 0;
        if (amtPaid > 0 && bill.payment_status === 'Approved') {
          await connection.query(
            `INSERT INTO customer_ledger (date, customer_id, entry_type, reference_no, particular, debit, credit, balance, created_at)
             VALUES (?, ?, 'PAYMENT', ?, 'Payment Received (At Invoice Creation)', 0.00, ?, 0.00, NOW())`,
            [bill.billing_date, bill.customer_id, bill.id, amtPaid]
          );
        }
      }

      // B. Fetch approved additional payments
      const [payments] = await connection.query(
        `SELECT cp.id, cp.bill_id, cp.payment_date, cp.amount_received, cb.customer_id 
         FROM customer_payments cp
         JOIN customer_bills cb ON cp.bill_id = cb.id
         WHERE cp.payment_status = 'Approved' AND cb.customer_id IS NOT NULL`
      );

      for (const pay of payments) {
        await connection.query(
          `INSERT INTO customer_ledger (date, customer_id, entry_type, reference_no, particular, debit, credit, balance, created_at)
           VALUES (?, ?, 'PAYMENT', ?, ?, 0.00, ?, 0.00, NOW())`,
          [pay.payment_date, pay.customer_id, pay.id, `Payment Received — Invoice ${pay.bill_id}`, pay.amount_received]
        );
      }

      // C. Fetch sales returns
      const [returns] = await connection.query(
        `SELECT id, return_date, customer_id, bill_id, total_return_amount, reason 
         FROM sales_returns 
         WHERE customer_id IS NOT NULL`
      );

      for (const ret of returns) {
        await connection.query(
          `INSERT INTO customer_ledger (date, customer_id, entry_type, reference_no, particular, debit, credit, balance, created_at)
           VALUES (?, ?, 'PAYMENT', ?, ?, 0.00, ?, 0.00, NOW())`,
          [ret.return_date, ret.customer_id, ret.id, `Sales Return (Invoice ${ret.bill_id}): ${ret.reason}`, ret.total_return_amount]
        );
      }

      // D. Recalculate chronological running balances for each customer
      const [custIdsRows] = await connection.query(`SELECT id FROM customers`);
      for (const cust of custIdsRows) {
        const [ledgerRows] = await connection.query(
          `SELECT id, debit, credit FROM customer_ledger WHERE customer_id = ? ORDER BY date ASC, id ASC`,
          [cust.id]
        );
        let balance = 0.00;
        for (const row of ledgerRows) {
          balance = balance + parseFloat(row.debit) - parseFloat(row.credit);
          await connection.query(`UPDATE customer_ledger SET balance = ? WHERE id = ?`, [balance, row.id]);
        }
      }

      console.log('Historical accounts ledger seeding complete.');
    }

    // 46. Create supplier_ledger table if not exists
    console.log('Creating supplier_ledger table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS supplier_ledger (
        id INT AUTO_INCREMENT PRIMARY KEY,
        date DATE NOT NULL,
        supplier_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        entry_type VARCHAR(20) NOT NULL,
        reference_no VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        particular TEXT NOT NULL,
        debit DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        credit DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (supplier_id) REFERENCES company_details(id) ON DELETE CASCADE,
        INDEX idx_supplier_ledger (supplier_id),
        INDEX idx_supplier_ledger_date (date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('supplier_ledger table verified.');

    // Check if we need to seed historical data for supplier_ledger
    const [supplierLedgerCountRows] = await connection.query('SELECT COUNT(*) as count FROM supplier_ledger');
    if (supplierLedgerCountRows[0].count === 0) {
      console.log('Seeding supplier_ledger with historical data...');

      // A. Fetch all purchase bills
      const [purchaseBills] = await connection.query(
        `SELECT id, bill_date, supplier_id, payment_method, grand_total, advance_paid, credit_note 
         FROM inventory_bills`
      );

      for (const bill of purchaseBills) {
        // 1. Insert PURCHASE (credit - increases payables)
        await connection.query(
          `INSERT INTO supplier_ledger (date, supplier_id, entry_type, reference_no, particular, debit, credit, balance, created_at)
           VALUES (?, ?, 'PURCHASE', ?, ?, 0.00, ?, 0.00, NOW())`,
          [bill.bill_date, bill.supplier_id, bill.id, `Purchase Invoice ${bill.id}`, bill.grand_total]
        );

        // 2. Insert downpayment / immediate cash paid (debit - reduces payables)
        const isCredit = String(bill.payment_method).trim().toLowerCase() === 'credit';
        const amtPaid = !isCredit ? bill.grand_total : bill.advance_paid;
        if (parseFloat(amtPaid) > 0) {
          await connection.query(
            `INSERT INTO supplier_ledger (date, supplier_id, entry_type, reference_no, particular, debit, credit, balance, created_at)
             VALUES (?, ?, 'PAYMENT', ?, 'Payment Made (At Purchase Creation)', ?, 0.00, 0.00, NOW())`,
            [bill.bill_date, bill.supplier_id, bill.id, amtPaid]
          );
        }

        // 3. Insert credit note applied (debit - reduces payables)
        if (parseFloat(bill.credit_note) > 0) {
          await connection.query(
            `INSERT INTO supplier_ledger (date, supplier_id, entry_type, reference_no, particular, debit, credit, balance, created_at)
             VALUES (?, ?, 'PAYMENT', ?, 'Credit Note Applied', ?, 0.00, 0.00, NOW())`,
            [bill.bill_date, bill.supplier_id, bill.id, bill.credit_note]
          );
        }
      }

      // B. Fetch approved additional supplier payments
      const [supplierPayments] = await connection.query(
        `SELECT p.id, p.bill_id, p.payment_date, p.amount, b.supplier_id 
         FROM supplier_payments p
         JOIN inventory_bills b ON p.bill_id = b.id
         WHERE p.payment_status = 'Approved'`
      );

      for (const pay of supplierPayments) {
        await connection.query(
          `INSERT INTO supplier_ledger (date, supplier_id, entry_type, reference_no, particular, debit, credit, balance, created_at)
           VALUES (?, ?, 'PAYMENT', ?, ?, ?, 0.00, 0.00, NOW())`,
          [pay.payment_date, pay.supplier_id, pay.id, `Payment Made — Bill ${pay.bill_id}`, pay.amount]
        );
      }

      // C. Recalculate supplier running balances chronologically (balance = credit - debit)
      const [supplierIdsRows] = await connection.query(`SELECT id FROM company_details`);
      for (const sup of supplierIdsRows) {
        const [ledgerRows] = await connection.query(
          `SELECT id, debit, credit FROM supplier_ledger WHERE supplier_id = ? ORDER BY date ASC, id ASC`,
          [sup.id]
        );
        let balance = 0.00;
        for (const row of ledgerRows) {
          balance = balance + parseFloat(row.credit) - parseFloat(row.debit);
          await connection.query(`UPDATE supplier_ledger SET balance = ? WHERE id = ?`, [balance, row.id]);
        }
      }

      console.log('Historical supplier ledger seeding complete.');
    }

    // 47. Create can_billing table if not exists
    console.log('Creating can_billing table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS can_billing (
        id INT AUTO_INCREMENT PRIMARY KEY,
        bill_no VARCHAR(50) UNIQUE NOT NULL,
        date DATE NOT NULL,
        customer_id VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        customer_name VARCHAR(200) NOT NULL,
        qty_supplied INT NOT NULL,
        rate_per_can DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        water_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        dispenser_rent DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        delivery_charge DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        other_charge DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        gst_percentage DECIMAL(5, 2) NOT NULL DEFAULT 0.00,
        gst_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        grand_total DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        amount_paid DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        payment_status ENUM('Unpaid', 'Partially Paid', 'Paid') NOT NULL DEFAULT 'Unpaid',
        remarks TEXT NULL,
        created_by VARCHAR(100) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('can_billing table verified.');

    // 48. Create can_payments table if not exists
    console.log('Creating can_payments table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS can_payments (
        id INT AUTO_INCREMENT PRIMARY KEY,
        payment_no VARCHAR(50) UNIQUE NOT NULL,
        bill_id INT NOT NULL,
        payment_date DATE NOT NULL,
        amount_paid DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        payment_method VARCHAR(50) NOT NULL DEFAULT 'Cash',
        remarks TEXT NULL,
        created_by VARCHAR(100) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (bill_id) REFERENCES can_billing(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('can_payments table verified.');

    // 49. Alter can_supply_transactions table to add billing_id if not exists
    const [txCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'can_supply_transactions' AND COLUMN_NAME = 'billing_id'`,
      [dbName]
    );
    if (txCols.length === 0) {
      console.log('Adding billing_id column to can_supply_transactions...');
      await connection.query(`
        ALTER TABLE can_supply_transactions 
        ADD COLUMN billing_id INT NULL,
        ADD FOREIGN KEY (billing_id) REFERENCES can_billing(id) ON DELETE SET NULL
      `);
      console.log('billing_id column added successfully.');
    }

    // 50. Alter can_billing to support 'Pending Approval' and 'Rejected' in payment_status
    const [billingStatusCol] = await connection.query(
      `SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'can_billing' AND COLUMN_NAME = 'payment_status'`,
      [dbName]
    );
    if (billingStatusCol.length > 0 && !billingStatusCol[0].COLUMN_TYPE.includes('Pending Approval')) {
      console.log("Altering can_billing payment_status column...");
      await connection.query(`
        ALTER TABLE can_billing 
        MODIFY COLUMN payment_status ENUM('Unpaid', 'Partially Paid', 'Paid', 'Pending Approval', 'Rejected') NOT NULL DEFAULT 'Unpaid'
      `);
      console.log("can_billing payment_status column altered successfully.");
    }

    // 51. Alter can_payments to add holding/reversal columns
    const [canPayCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'can_payments' AND COLUMN_NAME = 'payment_status'`,
      [dbName]
    );
    if (canPayCols.length === 0) {
      console.log('Adding holding/reversal columns to can_payments...');
      await connection.query(`
        ALTER TABLE can_payments
        ADD COLUMN payment_status ENUM('Pending Approval', 'Approved', 'Rejected') DEFAULT 'Approved',
        ADD COLUMN pending_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN approved_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN rejected_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN approval_id VARCHAR(50) NULL,
        ADD COLUMN last_status_update TIMESTAMP NULL
      `);
      await connection.query(`
        UPDATE can_payments
        SET payment_status = 'Approved', approved_amount = amount_paid
      `);
      console.log('can_payments holding/reversal columns added and initialized.');
    }

    // 52. Alter sales_returns table to add refund settlement columns if not exists
    const [srCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'sales_returns' AND COLUMN_NAME = 'settlement_method'`,
      [dbName]
    );
    if (srCols.length === 0) {
      console.log('Adding refund settlement columns to sales_returns...');
      await connection.query(`
        ALTER TABLE sales_returns
        ADD COLUMN settlement_method VARCHAR(50) NOT NULL DEFAULT 'CREDIT',
        ADD COLUMN refund_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        ADD COLUMN refund_date DATE DEFAULT NULL,
        ADD COLUMN refund_mode VARCHAR(50) DEFAULT NULL,
        ADD COLUMN refund_ref_no VARCHAR(100) DEFAULT NULL,
        ADD COLUMN refund_remarks TEXT DEFAULT NULL,
        ADD COLUMN status VARCHAR(50) NOT NULL DEFAULT 'Credit Pending'
      `);
      console.log('sales_returns table altered successfully.');
    }

    // 53. Alter customers table to add credit_limit if not exists
    const [custCreditLimitCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'customers' AND COLUMN_NAME = 'credit_limit'`,
      [dbName]
    );
    if (custCreditLimitCols.length === 0) {
      console.log('Adding credit_limit column to customers...');
      await connection.query(`
        ALTER TABLE customers
        ADD COLUMN credit_limit DECIMAL(12, 2) NOT NULL DEFAULT 50000.00
      `);
    }

    // 54. Remove duplicate Credit Balance Applied entries from customer_ledger & recalculate balances
    console.log('Cleaning up duplicate credit application entries from customer_ledger...');
    const [delResult] = await connection.query(`
      DELETE FROM customer_ledger 
      WHERE (entry_type = 'PAYMENT' OR entry_type = 'CREDIT_NOTE' OR entry_type = 'Credit Note') 
        AND particular LIKE 'Credit Balance Applied for %'
    `);
    console.log(`Deleted ${delResult.affectedRows} duplicate credit application entries.`);

    console.log('Recalculating customer running balances...');
    const [custIds] = await connection.query(`SELECT id FROM customers`);
    for (const cust of custIds) {
      const [ledgerRows] = await connection.query(
        `SELECT id, debit, credit FROM customer_ledger WHERE customer_id = ? ORDER BY date ASC, id ASC`,
        [cust.id]
      );
      let balance = 0.00;
      for (const row of ledgerRows) {
        balance = balance + parseFloat(row.debit) - parseFloat(row.credit);
        await connection.query(`UPDATE customer_ledger SET balance = ? WHERE id = ?`, [balance, row.id]);
      }
    }
    console.log('Customer running balances recalculated successfully.');

    // 55. Remove historical credit-only sales returns from expenses table
    console.log('Cleaning up duplicate/incorrect credit-only sales returns from expenses...');
    const [delExpResult] = await connection.query(`
      DELETE FROM expenses 
      WHERE category = 'Sales Return' 
        AND particulars LIKE 'Sales Return: SR-%'
    `);
    console.log(`Deleted ${delExpResult.affectedRows} credit-only sales return expense entries.`);

    // 56. Alter payment_approvals table to support 'SalesReturn' and 'CanSupplyPayment' in source_module enum
    console.log('Altering payment_approvals table source_module column...');
    await connection.query(`
      ALTER TABLE payment_approvals 
      MODIFY COLUMN source_module ENUM('Billing', 'Expense', 'CanDeposit', 'CreditBalance', 'SupplierPayment', 'SalesReturn', 'CanSupplyPayment') NOT NULL
    `);
    console.log('payment_approvals table source_module column altered successfully.');

    // 57. Sync customers.credit_balance column with customer_ledger balances
    console.log('Syncing customers.credit_balance with customer_ledger balances...');
    const [allCusts] = await connection.query(`SELECT id FROM customers`);
    for (const cust of allCusts) {
      const [ledgerRows] = await connection.query(
        `SELECT COALESCE(SUM(debit), 0.00) - COALESCE(SUM(credit), 0.00) AS balance FROM customer_ledger WHERE customer_id = ?`,
        [cust.id]
      );
      const ledgerBal = parseFloat(ledgerRows[0].balance);
      const finalCreditBal = ledgerBal < 0 ? Math.abs(ledgerBal) : 0.00;
      await connection.query(
        `UPDATE customers SET credit_balance = ? WHERE id = ?`,
        [finalCreditBal, cust.id]
      );
    }
    console.log('All customer credit balances synced successfully.');

    // Step 58. Add credit_amount column to payment_approvals if not exists
    console.log('Adding credit_amount column to payment_approvals if not exists...');
    const [creditAmtCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payment_approvals' AND COLUMN_NAME = 'credit_amount'`
    );
    if (creditAmtCols.length === 0) {
      await connection.query(
        `ALTER TABLE payment_approvals ADD COLUMN credit_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER bank_amount`
      );
      console.log('credit_amount column added to payment_approvals.');
    } else {
      console.log('credit_amount column already exists in payment_approvals.');
    }

    // Step 59. Add stock_return column to finished_goods_ledger_snapshots if not exists
    console.log('Adding stock_return column to finished_goods_ledger_snapshots if not exists...');
    const [stockReturnCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'finished_goods_ledger_snapshots' AND COLUMN_NAME = 'stock_return'`
    );
    if (stockReturnCols.length === 0) {
      await connection.query(
        `ALTER TABLE finished_goods_ledger_snapshots ADD COLUMN stock_return DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER stock_out`
      );
      console.log('stock_return column added to finished_goods_ledger_snapshots.');
    } else {
      console.log('stock_return column already exists in finished_goods_ledger_snapshots.');
    }

    // Step 60. Add description column to inventory_bills if not exists
    console.log('Adding description column to inventory_bills if not exists...');
    const [descCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_bills' AND COLUMN_NAME = 'description'`
    );
    if (descCols.length === 0) {
      await connection.query(
        `ALTER TABLE inventory_bills ADD COLUMN description TEXT NULL AFTER remarks`
      );
      console.log('description column added to inventory_bills.');
    }

    // Step 61. Add indexes to stock_register table if not exists for raw material ledger query performance
    console.log('Verifying stock_register indexes...');
    const [idxItemCols] = await connection.query(
      `SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS 
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'stock_register' AND INDEX_NAME = 'idx_stock_item'`
    );
    if (idxItemCols.length === 0) {
      await connection.query(
        `ALTER TABLE stock_register ADD INDEX idx_stock_item (item_type, item_id)`
      );
      console.log('idx_stock_item index created on stock_register.');
    } else {
      console.log('idx_stock_item index already exists.');
    }

    const [idxRefCols] = await connection.query(
      `SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS 
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'stock_register' AND INDEX_NAME = 'idx_stock_ref'`
    );
    if (idxRefCols.length === 0) {
      await connection.query(
        `ALTER TABLE stock_register ADD INDEX idx_stock_ref (reference_id)`
      );
      console.log('idx_stock_ref index created on stock_register.');
    } else {
      console.log('idx_stock_ref index already exists.');
    }

    // Step 62. Migrate can_supply_transactions.supply_type enum values to VK Can, RK Can, Function Can, Others
    console.log('Verifying can_supply_transactions.supply_type enum values...');
    const [supplyTypeCols] = await connection.query(
      `SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'can_supply_transactions' AND COLUMN_NAME = 'supply_type'`
    );
    if (supplyTypeCols.length > 0 && supplyTypeCols[0].COLUMN_TYPE.includes('Company Can')) {
      console.log('Migrating can_supply_transactions.supply_type enum values to VK Can, RK Can, Function Can, Others...');
      // 1. Temporarily expand enum to allow all values
      await connection.query(
        `ALTER TABLE can_supply_transactions MODIFY COLUMN supply_type ENUM('Company Can', 'Distributor Can', 'Function Can', 'VK Can', 'RK Can', 'Others') NOT NULL`
      );
      // 2. Migrate existing values
      await connection.query(
        `UPDATE can_supply_transactions SET supply_type = 'VK Can' WHERE supply_type = 'Company Can'`
      );
      await connection.query(
        `UPDATE can_supply_transactions SET supply_type = 'RK Can' WHERE supply_type = 'Distributor Can'`
      );
      // 3. Constrain enum to the new values only
      await connection.query(
        `ALTER TABLE can_supply_transactions MODIFY COLUMN supply_type ENUM('VK Can', 'RK Can', 'Function Can', 'Others') NOT NULL`
      );
      console.log('can_supply_transactions.supply_type enum values migrated successfully.');
    } else {
      console.log('can_supply_transactions.supply_type enum values already updated/migrated.');
    }

    // Step 63: Create can_factory_stock table
    console.log('Creating can_factory_stock table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS can_factory_stock (
        id INT AUTO_INCREMENT PRIMARY KEY,
        entry_date DATE NOT NULL,
        entry_type ENUM('OPENING', 'PRODUCTION') NOT NULL,
        can_type VARCHAR(50) NOT NULL,
        empty_cans INT NOT NULL DEFAULT 0,
        notes TEXT NULL,
        created_by VARCHAR(100) NOT NULL DEFAULT 'system',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_cfs_date (entry_date),
        INDEX idx_cfs_type (entry_type),
        INDEX idx_cfs_can_type (can_type)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('can_factory_stock table verified.');

    // Ensure remarks column exists on customer_bills table
    const [cbCols] = await connection.query(`SHOW COLUMNS FROM customer_bills LIKE 'remarks'`);
    if (cbCols.length === 0) {
      await connection.query(`ALTER TABLE customer_bills ADD COLUMN remarks TEXT NULL AFTER profit`);
      console.log('Added remarks column to customer_bills table.');
    }

    // Ensure company column exists on customer_payments table
    const [cpCols] = await connection.query(`SHOW COLUMNS FROM customer_payments LIKE 'company'`);
    if (cpCols.length === 0) {
      await connection.query(`ALTER TABLE customer_payments ADD COLUMN company VARCHAR(200) NULL AFTER bill_id`);
      console.log('Added company column to customer_payments table.');
    }

    // 53. Create maintenance_particulars & maintenance_sub_products tables if not exists
    console.log('Creating maintenance_particulars table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS maintenance_particulars (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(100) NOT NULL UNIQUE,
        description TEXT NULL,
        status TINYINT DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    console.log('Creating maintenance_sub_products table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS maintenance_sub_products (
        id INT AUTO_INCREMENT PRIMARY KEY,
        particular_id INT NOT NULL,
        name VARCHAR(150) NOT NULL,
        description TEXT NULL,
        status TINYINT DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_mnt_particular (particular_id),
        FOREIGN KEY (particular_id) REFERENCES maintenance_particulars(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // Seed default maintenance particulars and sub products if empty
    const [mntCount] = await connection.query('SELECT COUNT(*) as count FROM maintenance_particulars');
    if (mntCount[0].count === 0) {
      console.log('Seeding default maintenance particulars and sub-products...');
      const defaultData = [
        {
          name: 'Filters',
          subs: ['20 Micron', '5 Micron', '10 Micron', 'Sand Filter', 'Carbon Filter']
        },
        {
          name: 'Cleaning',
          subs: ['Chemical Cleaning', 'CIP Washing', 'Storage Tank Wash', 'Area Sanitization']
        },
        {
          name: 'Compressor',
          subs: ['Oil Replacement', 'Air Filter', 'Oil Separator', 'Belt Check']
        },
        {
          name: 'RO Plant',
          subs: ['Membrane Washing', 'High Pressure Pump', 'Dosing Pump']
        },
        {
          name: 'Others',
          subs: ['General Greasing', 'Electrical Check', 'Motor Service']
        }
      ];

      for (const item of defaultData) {
        const [res] = await connection.query(
          'INSERT INTO maintenance_particulars (name, description, status) VALUES (?, ?, 1)',
          [item.name, `Default ${item.name} maintenance particular`]
        );
        const particularId = res.insertId;
        for (const sub of item.subs) {
          await connection.query(
            'INSERT INTO maintenance_sub_products (particular_id, name, description, status) VALUES (?, ?, ?, 1)',
            [particularId, sub, `${sub} under ${item.name}`]
          );
        }
      }
      console.log('Default maintenance particulars and sub-products seeded.');
    }

    // Step 64. Create machines & machine_sessions tables for Timer module if not exists
    console.log('Creating machines table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS machines (
        id VARCHAR(20) PRIMARY KEY,
        machine_name VARCHAR(100) NOT NULL,
        machine_type VARCHAR(50) NOT NULL,
        working_start_time TIME NOT NULL DEFAULT '08:00:00',
        working_end_time TIME NOT NULL DEFAULT '17:00:00',
        active TINYINT DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    console.log('Creating machine_sessions table if not exists...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS machine_sessions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        machine_id VARCHAR(20) NOT NULL,
        session_date DATE NOT NULL,
        start_time DATETIME NOT NULL,
        stop_time DATETIME NULL,
        duration_seconds INT DEFAULT 0,
        status VARCHAR(20) NOT NULL DEFAULT 'RUNNING',
        stop_reason VARCHAR(100) NULL,
        notes TEXT NULL,
        created_by VARCHAR(100) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_ms_machine_date (machine_id, session_date),
        INDEX idx_ms_machine_status (machine_id, status),
        INDEX idx_ms_date (session_date),
        FOREIGN KEY (machine_id) REFERENCES machines(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // Seed default 5 machines if empty
    const [machCount] = await connection.query('SELECT COUNT(*) as count FROM machines');
    if (machCount[0].count === 0) {
      console.log('Seeding default 5 machines...');
      const defaultMachines = [
        { id: 'PROD-01', machine_name: 'Production Machine 1', machine_type: 'Production', working_start_time: '08:00:00', working_end_time: '18:00:00' },
        { id: 'PROD-02', machine_name: 'Production Machine 2', machine_type: 'Production', working_start_time: '09:00:00', working_end_time: '19:00:00' },
        { id: 'PET-01', machine_name: 'PET Bottle Machine 1', machine_type: 'PET Bottle', working_start_time: '08:00:00', working_end_time: '17:00:00' },
        { id: 'PET-02', machine_name: 'PET Bottle Machine 2', machine_type: 'PET Bottle', working_start_time: '08:30:00', working_end_time: '18:30:00' },
        { id: 'PET-03', machine_name: 'PET Bottle Machine 3', machine_type: 'PET Bottle', working_start_time: '10:00:00', working_end_time: '20:00:00' }
      ];

      for (const m of defaultMachines) {
        await connection.query(
          `INSERT INTO machines (id, machine_name, machine_type, working_start_time, working_end_time, active)
           VALUES (?, ?, ?, ?, ?, 1)`,
          [m.id, m.machine_name, m.machine_type, m.working_start_time, m.working_end_time]
        );
      }
      console.log('Default 5 machines seeded.');
    }

    // Sync existing stock_register purchase entries with qty_in_pcs for non-preform items
    await connection.query(`
      UPDATE stock_register sr
      JOIN inventory_bill_items bi ON sr.reference_id = bi.bill_id AND sr.item_id = bi.raw_material_id
      JOIN raw_materials rm ON sr.item_id = rm.id
      JOIN raw_material_categories rmc ON rm.category_id = rmc.id
      SET sr.quantity = bi.qty_in_pcs
      WHERE sr.transaction_type = 'PURCHASE'
        AND sr.item_type = 'RAW_MATERIAL'
        AND rmc.name != 'Preforms'
        AND bi.qty_in_pcs > 0
        AND sr.quantity != bi.qty_in_pcs
    `);

    // Ensure finished_products.code column and unique index exist
    const [codeCol] = await connection.query(`
      SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'finished_products' AND COLUMN_NAME = 'code'
    `);
    if (codeCol.length === 0) {
      await connection.query(`ALTER TABLE finished_products ADD COLUMN code VARCHAR(50) NULL DEFAULT NULL AFTER name`);
    }
    const [codeIdx] = await connection.query(`
      SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'finished_products' AND INDEX_NAME = 'idx_finished_products_code'
    `);
    if (codeIdx.length === 0) {
      await connection.query(`CREATE UNIQUE INDEX idx_finished_products_code ON finished_products (code)`);
    }

    // Step 68. Create raw_material_stock_outs table if not exists
    console.log('Verifying raw_material_stock_outs table...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS raw_material_stock_outs (
        id VARCHAR(30) PRIMARY KEY,
        entry_date DATE NOT NULL,
        raw_material_id INT NOT NULL,
        quantity DECIMAL(12, 2) NOT NULL,
        unit VARCHAR(20) NOT NULL,
        purpose VARCHAR(255) NULL,
        remarks TEXT NULL,
        created_by VARCHAR(100) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (raw_material_id) REFERENCES raw_materials(id) ON DELETE RESTRICT,
        INDEX idx_rm_stock_out_date (entry_date),
        INDEX idx_rm_stock_out_rm (raw_material_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('raw_material_stock_outs table verified.');

    // Step 69. Create rm_deductions table if not exists
    console.log('Verifying rm_deductions table...');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS rm_deductions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        deduction_date DATE NOT NULL,
        category VARCHAR(100) NOT NULL,
        sub_product_id INT NOT NULL,
        unit VARCHAR(30) NOT NULL,
        quantity DECIMAL(12, 2) NOT NULL,
        stock_before DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        stock_after DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        remarks TEXT NULL,
        created_by VARCHAR(100) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        is_cancelled TINYINT(1) NOT NULL DEFAULT 0,
        cancelled_by VARCHAR(100) NULL,
        cancelled_at TIMESTAMP NULL DEFAULT NULL,
        cancel_reason TEXT NULL,
        INDEX idx_rm_deductions_date (deduction_date),
        INDEX idx_rm_deductions_item (sub_product_id),
        INDEX idx_rm_deductions_cancelled (is_cancelled),
        CONSTRAINT fk_rm_deductions_sub_product 
          FOREIGN KEY (sub_product_id) REFERENCES raw_materials(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('rm_deductions table verified.');

    console.log('Migration complete!');
    await connection.end();
    if (shouldExit) {
      process.exit(0);
    }
  } catch (err) {
    console.error('Migration failed:', err);
    if (connection) {
      await connection.end();
    }
    if (shouldExit) {
      process.exit(1);
    } else {
      throw err;
    }
  }
}

// Run directly from command line
const isMain = process.argv[1] && (
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
);

if (isMain) {
  runMigration(true);
}
