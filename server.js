"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const { promisify } = require("node:util");
const express = require("express");
const { createDatabase } = require("./database");

const scrypt = promisify(crypto.scrypt);
const ROOT = __dirname;
const SESSION_COOKIE = "epola_session";
const GUEST_COOKIE = "epola_guest";
const SESSION_LIFETIME = 7 * 24 * 60 * 60 * 1000;
const GUEST_LIFETIME = 365 * 24 * 60 * 60 * 1000;
const ORDER_STATUSES = new Set(["Pending", "Processing", "Shipped", "Delivered", "Cancelled"]);
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_PATTERN = /^\+?[0-9 ]{7,20}$/;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function parseCookies(header = "") {
  return Object.fromEntries(
    header.split(";").map((part) => {
      const separator = part.indexOf("=");
      if (separator < 0) return ["", ""];
      const name = part.slice(0, separator).trim();
      const value = part.slice(separator + 1).trim();
      try {
        return [name, decodeURIComponent(value)];
      } catch {
        return [name, ""];
      }
    }).filter(([name]) => name),
  );
}

function validText(value, minLength, maxLength) {
  return typeof value === "string" && value.trim().length >= minLength && value.trim().length <= maxLength;
}

function productFromRow(row) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    price: row.price,
    image: row.image,
    description: row.description,
    details: row.details,
    specs: JSON.parse(row.specs_json),
    ...(row.stock !== null ? { stock: row.stock } : {}),
  };
}

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role };
}

function createApp({ db = createDatabase(), secureCookies = process.env.NODE_ENV === "production" } = {}) {
  const app = express();
  const loginAttempts = new Map();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "5mb" }));
  app.use((req, res, next) => {
    if (req.body === undefined) req.body = {};
    next();
  });

  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const cookies = parseCookies(req.headers.cookie);

    req.guestId = cookies[GUEST_COOKIE];
    if (!req.guestId || !/^[A-Za-z0-9_-]{32,64}$/.test(req.guestId)) {
      req.guestId = crypto.randomBytes(24).toString("base64url");
      res.cookie(GUEST_COOKIE, req.guestId, {
        httpOnly: true,
        secure: secureCookies,
        sameSite: "lax",
        path: "/",
        maxAge: GUEST_LIFETIME,
      });
    }

    const sessionToken = cookies[SESSION_COOKIE];
    if (sessionToken && /^[A-Za-z0-9_-]{32,64}$/.test(sessionToken)) {
      const session = db.prepare(`
        SELECT users.id, users.name, users.email, users.role, sessions.token_hash
        FROM sessions JOIN users ON users.id = sessions.user_id
        WHERE sessions.token_hash = ? AND sessions.expires_at > ?
      `).get(hashToken(sessionToken), Date.now());
      if (session) req.user = session;
    }

    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && req.get("origin")) {
      let origin;
      try {
        origin = new URL(req.get("origin"));
      } catch {
        return next(new HttpError(403, "Invalid request origin."));
      }
      if (origin.host !== req.get("host")) {
        return next(new HttpError(403, "Cross-origin requests are not allowed."));
      }
    }
    next();
  });

  const requireUser = (role) => (req, res, next) => {
    if (!req.user) return next(new HttpError(401, "Please sign in to continue."));
    if (role && req.user.role !== role) return next(new HttpError(403, "You do not have permission to do that."));
    next();
  };

  function ownerFor(req) {
    return req.user ? { userId: req.user.id, guestId: null } : { userId: null, guestId: req.guestId };
  }

  function ownerPredicate(owner) {
    return owner.userId ? { clause: "user_id = ?", value: owner.userId } : { clause: "guest_id = ?", value: owner.guestId };
  }

  function setSession(res, user, guestId) {
    const token = crypto.randomBytes(32).toString("base64url");
    const expiresAt = Date.now() + SESSION_LIFETIME;
    const mergeGuestData = db.transaction(() => {
      const guestCart = db.prepare("SELECT product_id, quantity FROM cart_items WHERE guest_id = ?").all(guestId);
      for (const item of guestCart) {
        db.prepare(`
          INSERT INTO cart_items (user_id, product_id, quantity) VALUES (?, ?, ?)
          ON CONFLICT(user_id, product_id) DO UPDATE SET quantity = MIN(50, cart_items.quantity + excluded.quantity)
        `).run(user.id, item.product_id, item.quantity);
      }
      db.prepare("DELETE FROM cart_items WHERE guest_id = ?").run(guestId);

      const guestWishlist = db.prepare("SELECT product_id FROM wishlist_items WHERE guest_id = ?").all(guestId);
      const addWishlist = db.prepare("INSERT OR IGNORE INTO wishlist_items (user_id, product_id, created_at) VALUES (?, ?, ?)");
      for (const item of guestWishlist) addWishlist.run(user.id, item.product_id, new Date().toISOString());
      db.prepare("DELETE FROM wishlist_items WHERE guest_id = ?").run(guestId);
      db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
        .run(hashToken(token), user.id, expiresAt);
    });
    mergeGuestData();
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      secure: secureCookies,
      sameSite: "lax",
      path: "/",
      maxAge: SESSION_LIFETIME,
    });
    return publicUser(user);
  }

  async function createAccount({ name, email, password, role }, res, guestId) {
    if (!validText(name, 2, 100)) throw new HttpError(400, "Enter a name between 2 and 100 characters.");
    if (typeof email !== "string" || !EMAIL_PATTERN.test(email) || email.length > 254) {
      throw new HttpError(400, "Enter a valid email address.");
    }
    if (typeof password !== "string" || password.length < 8 || password.length > 128) {
      throw new HttpError(400, "Password must be between 8 and 128 characters.");
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (db.prepare("SELECT id FROM users WHERE email = ?").get(normalizedEmail)) {
      throw new HttpError(409, "An account with this email already exists.");
    }

    const salt = crypto.randomBytes(16).toString("hex");
    const passwordHash = await scrypt(password, salt, 64);
    const result = db.prepare(`
      INSERT INTO users (name, email, password_hash, password_salt, role, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(name.trim(), normalizedEmail, passwordHash.toString("hex"), salt, role, new Date().toISOString());
    const user = db.prepare("SELECT id, name, email, role FROM users WHERE id = ?").get(result.lastInsertRowid);
    return setSession(res, user, guestId);
  }

  function getCart(owner) {
    const predicate = ownerPredicate(owner);
    return db.prepare(`
      SELECT products.*, cart_items.quantity
      FROM cart_items JOIN products ON products.id = cart_items.product_id
      WHERE ${predicate.clause} AND products.active = 1
      ORDER BY cart_items.rowid
    `).all(predicate.value).map((row) => ({ ...productFromRow(row), quantity: row.quantity }));
  }

  function mapOrder(orderRow, sellerId = null) {
    const itemQuery = sellerId === null
      ? db.prepare("SELECT * FROM order_items WHERE order_id = ?")
      : db.prepare("SELECT * FROM order_items WHERE order_id = ? AND seller_id = ?");
    const items = (sellerId === null ? itemQuery.all(orderRow.id) : itemQuery.all(orderRow.id, sellerId))
      .map((item) => ({
        id: item.product_id,
        name: item.name,
        price: item.price,
        quantity: item.quantity,
      }));
    return {
      id: orderRow.id,
      createdAt: orderRow.created_at,
      customer: JSON.parse(orderRow.customer_json),
      paymentMethod: orderRow.payment_method,
      status: orderRow.status,
      items,
      total: items.reduce((total, item) => total + item.price * item.quantity, 0),
    };
  }

  app.get("/api/health", (req, res) => res.json({ status: "ok" }));

  app.get("/api/products", (req, res) => {
    const rows = db.prepare("SELECT * FROM products WHERE active = 1 ORDER BY rowid").all();
    res.json(rows.map(productFromRow));
  });

  app.get("/api/me", (req, res) => res.json({ user: req.user ? publicUser(req.user) : null }));

  app.post("/api/auth/register", async (req, res) => {
    const user = await createAccount({ ...req.body, role: "customer" }, res, req.guestId);
    res.status(201).json({ user });
  });

  app.post("/api/auth/seller-register", async (req, res) => {
    const user = await createAccount({ ...req.body, role: "seller" }, res, req.guestId);
    res.status(201).json({ user });
  });

  app.post("/api/auth/login", async (req, res) => {
    const ip = req.ip;
    const attempts = loginAttempts.get(ip);
    if (attempts && attempts.count >= 10 && Date.now() - attempts.startedAt < 15 * 60 * 1000) {
      throw new HttpError(429, "Too many sign-in attempts. Try again in 15 minutes.");
    }
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body.password === "string" ? req.body.password : "";
    const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
    const salt = user?.password_salt || "epola-invalid-account";
    const passwordHash = await scrypt(password, salt, 64);
    const matches = user && crypto.timingSafeEqual(passwordHash, Buffer.from(user.password_hash, "hex"));
    if (!matches) {
      const current = loginAttempts.get(ip);
      loginAttempts.set(ip, {
        count: current && Date.now() - current.startedAt < 15 * 60 * 1000 ? current.count + 1 : 1,
        startedAt: current && Date.now() - current.startedAt < 15 * 60 * 1000 ? current.startedAt : Date.now(),
      });
      throw new HttpError(401, "Email or password is incorrect.");
    }
    loginAttempts.delete(ip);
    if (req.user) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(req.user.token_hash);
    const publicUserData = setSession(res, user, req.guestId);
    res.json({ user: publicUserData });
  });

  app.post("/api/auth/logout", (req, res) => {
    if (req.user) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(req.user.token_hash);
    res.clearCookie(SESSION_COOKIE, { httpOnly: true, secure: secureCookies, sameSite: "lax", path: "/" });
    res.json({ user: null });
  });

  app.get("/api/cart", (req, res) => res.json({ items: getCart(ownerFor(req)) }));

  app.post("/api/cart/items", (req, res) => {
    const { productId } = req.body;
    const quantity = req.body.quantity === undefined ? 1 : req.body.quantity;
    if (typeof productId !== "string" || !Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
      throw new HttpError(400, "Select a valid product and quantity.");
    }
    const product = db.prepare("SELECT * FROM products WHERE id = ? AND active = 1").get(productId);
    if (!product) throw new HttpError(404, "Product not found.");
    const owner = ownerFor(req);
    const predicate = ownerPredicate(owner);
    const current = db.prepare(`SELECT quantity FROM cart_items WHERE ${predicate.clause} AND product_id = ?`)
      .get(predicate.value, productId)?.quantity || 0;
    if (product.stock !== null && current + quantity > product.stock) {
      throw new HttpError(409, "There is not enough stock for that quantity.");
    }
    const insert = owner.userId
      ? db.prepare(`
          INSERT INTO cart_items (user_id, product_id, quantity) VALUES (?, ?, ?)
          ON CONFLICT(user_id, product_id) DO UPDATE SET quantity = MIN(50, cart_items.quantity + excluded.quantity)
        `)
      : db.prepare(`
          INSERT INTO cart_items (guest_id, product_id, quantity) VALUES (?, ?, ?)
          ON CONFLICT(guest_id, product_id) DO UPDATE SET quantity = MIN(50, cart_items.quantity + excluded.quantity)
        `);
    insert.run(owner.userId || owner.guestId, productId, quantity);
    res.status(201).json({ items: getCart(owner) });
  });

  app.put("/api/cart/items/:productId", (req, res) => {
    const quantity = req.body.quantity;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
      throw new HttpError(400, "Quantity must be between 1 and 50.");
    }
    const owner = ownerFor(req);
    const predicate = ownerPredicate(owner);
    const product = db.prepare("SELECT stock FROM products WHERE id = ? AND active = 1").get(req.params.productId);
    if (!product) throw new HttpError(404, "Product not found.");
    if (product.stock !== null && quantity > product.stock) throw new HttpError(409, "There is not enough stock for that quantity.");
    const result = db.prepare(`UPDATE cart_items SET quantity = ? WHERE ${predicate.clause} AND product_id = ?`)
      .run(quantity, predicate.value, req.params.productId);
    if (!result.changes) throw new HttpError(404, "Cart item not found.");
    res.json({ items: getCart(owner) });
  });

  app.delete("/api/cart/items/:productId", (req, res) => {
    const owner = ownerFor(req);
    const predicate = ownerPredicate(owner);
    db.prepare(`DELETE FROM cart_items WHERE ${predicate.clause} AND product_id = ?`)
      .run(predicate.value, req.params.productId);
    res.json({ items: getCart(owner) });
  });

  app.get("/api/wishlist", (req, res) => {
    const owner = ownerFor(req);
    const predicate = ownerPredicate(owner);
    const items = db.prepare(`
      SELECT products.* FROM wishlist_items
      JOIN products ON products.id = wishlist_items.product_id
      WHERE ${predicate.clause} AND products.active = 1 ORDER BY wishlist_items.rowid
    `).all(predicate.value).map(productFromRow);
    res.json({ items });
  });

  app.post("/api/wishlist/:productId", (req, res) => {
    const product = db.prepare("SELECT id FROM products WHERE id = ? AND active = 1").get(req.params.productId);
    if (!product) throw new HttpError(404, "Product not found.");
    const owner = ownerFor(req);
    const columns = owner.userId ? "(user_id, product_id, created_at)" : "(guest_id, product_id, created_at)";
    const value = owner.userId || owner.guestId;
    db.prepare(`INSERT OR IGNORE INTO wishlist_items ${columns} VALUES (?, ?, ?)`)
      .run(value, product.id, new Date().toISOString());
    res.status(201).json({ items: wishlistFor(owner) });
  });

  function wishlistFor(owner) {
    const predicate = ownerPredicate(owner);
    return db.prepare(`
      SELECT products.* FROM wishlist_items
      JOIN products ON products.id = wishlist_items.product_id
      WHERE ${predicate.clause} AND products.active = 1 ORDER BY wishlist_items.rowid
    `).all(predicate.value).map(productFromRow);
  }

  app.delete("/api/wishlist/:productId", (req, res) => {
    const owner = ownerPredicate(ownerFor(req));
    db.prepare(`DELETE FROM wishlist_items WHERE ${owner.clause} AND product_id = ?`)
      .run(owner.value, req.params.productId);
    res.json({ items: wishlistFor(ownerFor(req)) });
  });

  app.post("/api/orders", (req, res) => {
    const customer = req.body.customer;
    if (!customer || !validText(customer.name, 2, 100) ||
        typeof customer.email !== "string" || !EMAIL_PATTERN.test(customer.email) ||
        typeof customer.phone !== "string" || !PHONE_PATTERN.test(customer.phone) ||
        !validText(customer.city, 1, 100) || !validText(customer.address, 5, 500) ||
        !validText(customer.postalCode, 2, 20)) {
      throw new HttpError(400, "Complete all delivery details with valid information.");
    }
    if (req.body.paymentMethod !== "Cash on delivery") {
      throw new HttpError(400, "Only cash on delivery is available.");
    }

    const owner = ownerFor(req);
    const cart = getCart(owner);
    if (!cart.length) throw new HttpError(400, "Your cart is empty.");
    const orderId = `EP-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const createdAt = new Date().toISOString();
    const total = cart.reduce((sum, product) => sum + product.price * product.quantity, 0);
    const saveOrder = db.transaction(() => {
      for (const item of cart) {
        const product = db.prepare("SELECT stock FROM products WHERE id = ? AND active = 1").get(item.id);
        if (!product) throw new HttpError(409, "A product in your cart is no longer available.");
        if (product.stock !== null && product.stock < item.quantity) {
          throw new HttpError(409, `Not enough stock for ${item.name}.`);
        }
      }
      db.prepare(`
        INSERT INTO orders (id, user_id, guest_id, customer_json, payment_method, total, created_at)
        VALUES (?, ?, ?, ?, 'Cash on delivery', ?, ?)
      `).run(orderId, owner.userId, req.guestId, JSON.stringify({
        ...customer,
        name: customer.name.trim(),
        email: customer.email.trim().toLowerCase(),
        city: customer.city.trim(),
        address: customer.address.trim(),
        postalCode: customer.postalCode.trim(),
      }), total, createdAt);
      const insertItem = db.prepare(`
        INSERT INTO order_items (order_id, product_id, seller_id, name, price, quantity)
        SELECT ?, id, seller_id, name, price, ? FROM products WHERE id = ?
      `);
      const reduceStock = db.prepare("UPDATE products SET stock = stock - ? WHERE id = ? AND stock IS NOT NULL");
      for (const item of cart) {
        insertItem.run(orderId, item.quantity, item.id);
        reduceStock.run(item.quantity, item.id);
      }
      const predicate = ownerPredicate(owner);
      db.prepare(`DELETE FROM cart_items WHERE ${predicate.clause}`).run(predicate.value);
    });
    saveOrder();
    const orderRow = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
    res.status(201).json({ order: mapOrder(orderRow) });
  });

  app.get("/api/orders", requireUser("customer"), (req, res) => {
    const rows = db.prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC")
      .all(req.user.id);
    res.json({ orders: rows.map((row) => mapOrder(row)) });
  });

  app.get("/api/orders/:id", (req, res) => {
    const order = db.prepare(`
      SELECT * FROM orders
      WHERE id = ? AND (guest_id = ? OR user_id = ?)
    `).get(req.params.id, req.guestId, req.user?.id || null);
    if (!order) throw new HttpError(404, "Order not found.");
    res.json({ order: mapOrder(order) });
  });

  function validateSellerProduct(body, existing = null) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const category = typeof body.category === "string" ? body.category.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const price = Number(body.price);
    const stock = Number(body.stock);
    const image = body.image === undefined && existing ? existing.image : body.image;
    if (!validText(name, 2, 100) || !validText(category, 2, 60) ||
        !validText(description, 2, 1000) || !Number.isFinite(price) || price <= 0 ||
        !Number.isInteger(stock) || stock < 0 || stock > 100000) {
      throw new HttpError(400, "Check the product name, category, price, description, and stock.");
    }
    if (typeof image !== "string" || image.length > 3_500_000 ||
        !/^(?:assets\/[A-Za-z0-9_./ -]+\.(?:png|jpe?g|webp)|data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2})$/i.test(image)) {
      throw new HttpError(400, "Choose a JPG, PNG, or WebP product image smaller than 2.5 MB.");
    }
    return { name, category, price, stock, description, image };
  }

  app.get("/api/seller/products", requireUser("seller"), (req, res) => {
    const rows = db.prepare("SELECT * FROM products WHERE seller_id = ? AND active = 1 ORDER BY created_at DESC")
      .all(req.user.id);
    res.json({ products: rows.map(productFromRow) });
  });

  app.post("/api/seller/products", requireUser("seller"), (req, res) => {
    const product = validateSellerProduct(req.body);
    const id = `seller-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO products (id, seller_id, name, category, price, image, description, details, specs_json, stock, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)
    `).run(id, req.user.id, product.name, product.category, product.price, product.image,
      product.description, product.description, product.stock, now, now);
    res.status(201).json({
      product: productFromRow(db.prepare("SELECT * FROM products WHERE id = ?").get(id)),
    });
  });

  app.patch("/api/seller/products/:id", requireUser("seller"), (req, res) => {
    const existing = db.prepare("SELECT * FROM products WHERE id = ? AND seller_id = ? AND active = 1")
      .get(req.params.id, req.user.id);
    if (!existing) throw new HttpError(404, "Product not found.");
    const product = validateSellerProduct(req.body, existing);
    db.prepare(`
      UPDATE products SET name = ?, category = ?, price = ?, image = ?, description = ?,
        details = ?, stock = ?, updated_at = ? WHERE id = ? AND seller_id = ?
    `).run(product.name, product.category, product.price, product.image, product.description,
      product.description, product.stock, new Date().toISOString(), req.params.id, req.user.id);
    res.json({
      product: productFromRow(db.prepare("SELECT * FROM products WHERE id = ?").get(req.params.id)),
    });
  });

  app.delete("/api/seller/products/:id", requireUser("seller"), (req, res) => {
    const result = db.prepare("UPDATE products SET active = 0, updated_at = ? WHERE id = ? AND seller_id = ? AND active = 1")
      .run(new Date().toISOString(), req.params.id, req.user.id);
    if (!result.changes) throw new HttpError(404, "Product not found.");
    res.json({ success: true });
  });

  app.get("/api/seller/orders", requireUser("seller"), (req, res) => {
    const rows = db.prepare(`
      SELECT DISTINCT orders.* FROM orders
      JOIN order_items ON order_items.order_id = orders.id
      WHERE order_items.seller_id = ? ORDER BY orders.created_at DESC
    `).all(req.user.id);
    res.json({ orders: rows.map((row) => mapOrder(row, req.user.id)) });
  });

  app.patch("/api/seller/orders/:id/status", requireUser("seller"), (req, res) => {
    if (!ORDER_STATUSES.has(req.body.status)) throw new HttpError(400, "Select a valid order status.");
    const belongsToSeller = db.prepare("SELECT 1 FROM order_items WHERE order_id = ? AND seller_id = ?")
      .get(req.params.id, req.user.id);
    if (!belongsToSeller) throw new HttpError(404, "Order not found.");
    db.prepare("UPDATE orders SET status = ? WHERE id = ?").run(req.body.status, req.params.id);
    res.json({ success: true });
  });

  const publicFiles = [
    "/", "/index.html", "/seller.html", "/cart.html", "/checkout.html", "/login.html",
    "/products.html", "/product-detail.html", "/register.html", "/wishlist.html",
  ];
  app.get(publicFiles, (req, res) => {
    const file = req.path === "/" ? "index.html" : req.path.slice(1);
    res.sendFile(path.join(ROOT, file));
  });
  app.use("/assets", express.static(path.join(ROOT, "assets"), { fallthrough: false, dotfiles: "deny" }));
  app.get(["/style.css", "/seller.css", "/script.js", "/seller.js", "/catalog-data.js", "/hv.mp4"], (req, res) => {
    res.sendFile(path.join(ROOT, req.path.slice(1)));
  });
  app.use("/api", (req, res) => res.status(404).json({ error: "API endpoint not found." }));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status || (err.type === "entity.too.large" ? 413 : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({
      error: status === 413 ? "Request body is too large." : status >= 500 ? "An unexpected server error occurred." : err.message,
    });
  });

  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const app = createApp();
  app.listen(port, "0.0.0.0", () => {
    console.log(`ePola server listening on port ${port}`);
    console.log(`Local: http://localhost:${port}`);
  });
}

module.exports = { createApp };
