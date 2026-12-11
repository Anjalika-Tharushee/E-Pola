# ePola

ePola is a Sri Lankan electronics storefront with an Express API and SQLite persistence.

## Run locally

Requires Node.js 20 or newer.

```powershell
npm install
npm start
```

Open <http://localhost:3000>. Do not open `index.html` directly; the storefront uses the local API. The SQLite database is created at `data/epola.sqlite` and the sample catalog is seeded on first run. Set `EPOLA_DB_PATH` to use a different database file and `PORT` to change the server port.

## Backend features

- Customer and seller registration/sign-in with server-side scrypt password hashes and HTTP-only session cookies.
- Guest and signed-in carts/wishlists saved in SQLite; guest items merge into the account on sign-in.
- Product catalog seeded from `catalog-data.json`; seller listings, stock, and product images persist in SQLite.
- Checkout validates inventory and calculates prices on the server. Orders, item snapshots, and seller order-status updates persist in SQLite.
- Checkout currently supports cash on delivery only; there is no online payment processing or email delivery.

## Tests

```powershell
npm test
```

This is a student demo, not a production-ready commerce system. Use test data only. Before public deployment, configure HTTPS and secure cookies, protect/backup the database, and add operational monitoring, recovery, and appropriate marketplace policies.
