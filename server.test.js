"use strict";

const assert = require("node:assert/strict");
const { afterEach, beforeEach, describe, it } = require("node:test");
const Database = require("better-sqlite3");
const { initializeDatabase } = require("./database");
const { createApp } = require("./server");

describe("ePola API", () => {
  let db;
  let server;
  let origin;
  let cookieJars;

  beforeEach(async () => {
    db = new Database(":memory:");
    initializeDatabase(db);
    server = createApp({ db, secureCookies: false }).listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
    cookieJars = new Map();
  });

  afterEach(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
  });

  async function request(path, { method = "GET", body, jar = "guest" } = {}) {
    const cookies = cookieJars.get(jar) || new Map();
    const headers = {};
    if (cookies.size) headers.cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${origin}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const separator = pair.indexOf("=");
      cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
    cookieJars.set(jar, cookies);
    return { status: response.status, body: await response.json() };
  }

  it("serves the seeded catalog from SQLite", async () => {
    const response = await request("/api/products");
    assert.equal(response.status, 200);
    assert.equal(response.body.length, 30);
    assert.ok(response.body.some((product) => product.id === "pola-phone-pro"));
  });

  it("keeps guest cart and wishlist in the database and merges them on registration", async () => {
    await request("/api/products");
    await request("/api/cart/items", {
      method: "POST",
      body: { productId: "pola-phone-pro", quantity: 2 },
    });
    await request("/api/wishlist/pola-phone-pro", { method: "POST" });

    const registration = await request("/api/auth/register", {
      method: "POST",
      body: { name: "Test Customer", email: "customer@example.com", password: "example-pass-123" },
    });
    assert.equal(registration.status, 201);
    assert.equal(registration.body.user.role, "customer");

    const cart = await request("/api/cart");
    const wishlist = await request("/api/wishlist");
    assert.equal(cart.body.items[0].quantity, 2);
    assert.equal(wishlist.body.items[0].id, "pola-phone-pro");

    const otherBrowser = await request("/api/cart", { jar: "other" });
    assert.deepEqual(otherBrowser.body.items, []);
    const login = await request("/api/auth/login", {
      method: "POST",
      jar: "other",
      body: { email: "customer@example.com", password: "example-pass-123" },
    });
    assert.equal(login.status, 200);
    const persistedCart = await request("/api/cart", { jar: "other" });
    assert.equal(persistedCart.body.items[0].quantity, 2);
  });

  it("validates stock and prices on the server and scopes orders to their owner", async () => {
    const seller = await request("/api/auth/seller-register", {
      method: "POST",
      jar: "seller",
      body: { name: "Test Seller", email: "seller@example.com", password: "seller-pass-123" },
    });
    assert.equal(seller.status, 201);

    const productResponse = await request("/api/seller/products", {
      method: "POST",
      jar: "seller",
      body: {
        name: "Test Headphones",
        category: "Audio",
        price: 1250,
        stock: 3,
        description: "Test inventory product",
        image: "data:image/jpeg;base64,/9j/",
      },
    });
    assert.equal(productResponse.status, 201);
    const productId = productResponse.body.product.id;

    await request("/api/cart/items", {
      method: "POST",
      body: { productId, quantity: 2 },
    });
    const order = await request("/api/orders", {
      method: "POST",
      body: {
        customer: {
          name: "Test Buyer",
          email: "buyer@example.com",
          phone: "+94 77 123 4567",
          city: "Colombo",
          address: "123 Example Road",
          postalCode: "00100",
        },
        paymentMethod: "Cash on delivery",
        total: 1,
      },
    });
    assert.equal(order.status, 201);
    assert.equal(order.body.order.total, 2500);
    assert.equal(order.body.order.items[0].price, 1250);

    const sellerOrders = await request("/api/seller/orders", { jar: "seller" });
    assert.equal(sellerOrders.body.orders[0].items[0].quantity, 2);
    const status = await request(`/api/seller/orders/${order.body.order.id}/status`, {
      method: "PATCH",
      jar: "seller",
      body: { status: "Processing" },
    });
    assert.equal(status.status, 200);

    const unavailable = await request("/api/cart/items", {
      method: "POST",
      body: { productId, quantity: 2 },
    });
    assert.equal(unavailable.status, 409);

    const ownOrder = await request(`/api/orders/${order.body.order.id}`);
    assert.equal(ownOrder.status, 200);
    const otherOwner = await request(`/api/orders/${order.body.order.id}`, { jar: "other" });
    assert.equal(otherOwner.status, 404);
  });

  it("rejects customer access to seller inventory", async () => {
    const customer = await request("/api/auth/register", {
      method: "POST",
      body: { name: "Test Customer", email: "customer@example.com", password: "example-pass-123" },
    });
    assert.equal(customer.status, 201);
    const response = await request("/api/seller/products");
    assert.equal(response.status, 403);
  });
});
