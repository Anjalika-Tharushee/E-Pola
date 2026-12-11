"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");

const ROOT = __dirname;
const DEFAULT_DATABASE_PATH = path.join(ROOT, "data", "epola.sqlite");
const catalog = require("./catalog-data.json");

function createDatabase(filePath = process.env.EPOLA_DB_PATH || DEFAULT_DATABASE_PATH) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const db = new Database(filePath);
  db.pragma("foreign_keys = ON");
  db.pragma("journal_mode = WAL");
  initializeDatabase(db);
  return db;
}

function initializeDatabase(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('customer', 'seller')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      seller_id INTEGER REFERENCES users(id),
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      price REAL NOT NULL CHECK (price > 0),
      image TEXT NOT NULL,
      description TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      specs_json TEXT NOT NULL DEFAULT '[]',
      stock INTEGER CHECK (stock IS NULL OR stock >= 0),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS products_active_idx ON products(active, category);
    CREATE INDEX IF NOT EXISTS products_seller_idx ON products(seller_id, active);

    CREATE TABLE IF NOT EXISTS cart_items (
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      guest_id TEXT,
      product_id TEXT NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 50),
      CHECK ((user_id IS NOT NULL AND guest_id IS NULL) OR (user_id IS NULL AND guest_id IS NOT NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS cart_user_product_idx ON cart_items(user_id, product_id);
    CREATE UNIQUE INDEX IF NOT EXISTS cart_guest_product_idx ON cart_items(guest_id, product_id);

    CREATE TABLE IF NOT EXISTS wishlist_items (
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      guest_id TEXT,
      product_id TEXT NOT NULL REFERENCES products(id),
      created_at TEXT NOT NULL,
      CHECK ((user_id IS NOT NULL AND guest_id IS NULL) OR (user_id IS NULL AND guest_id IS NOT NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS wishlist_user_product_idx ON wishlist_items(user_id, product_id);
    CREATE UNIQUE INDEX IF NOT EXISTS wishlist_guest_product_idx ON wishlist_items(guest_id, product_id);

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      guest_id TEXT NOT NULL,
      customer_json TEXT NOT NULL,
      payment_method TEXT NOT NULL CHECK (payment_method = 'Cash on delivery'),
      status TEXT NOT NULL DEFAULT 'Pending'
        CHECK (status IN ('Pending', 'Processing', 'Shipped', 'Delivered', 'Cancelled')),
      total REAL NOT NULL CHECK (total >= 0),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS orders_user_idx ON orders(user_id, created_at);
    CREATE INDEX IF NOT EXISTS orders_guest_idx ON orders(guest_id, created_at);

    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id TEXT REFERENCES products(id),
      seller_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      price REAL NOT NULL CHECK (price > 0),
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 50)
    );
    CREATE INDEX IF NOT EXISTS order_items_seller_idx ON order_items(seller_id, order_id);
  `);

  const insertProduct = db.prepare(`
    INSERT OR IGNORE INTO products
      (id, name, category, price, image, description, details, specs_json, stock, created_at, updated_at)
    VALUES
      (@id, @name, @category, @price, @image, @description, @details, @specs_json, NULL, @now, @now)
  `);
  const seedProducts = db.transaction(() => {
    const now = new Date().toISOString();
    for (const product of catalog) {
      insertProduct.run({
        ...product,
        details: product.details || "",
        specs_json: JSON.stringify(product.specs || []),
        now,
      });
    }
  });
  seedProducts();
}

module.exports = { createDatabase, initializeDatabase, DEFAULT_DATABASE_PATH };
