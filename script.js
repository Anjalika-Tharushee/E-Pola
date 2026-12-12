let products = Array.isArray(window.EPOLA_CATALOG) ? window.EPOLA_CATALOG : [];
const THEME_KEY = "epola-theme-v1";
let cartItems = [];
let wishlistItems = [];
let orderRecords = [];
let currentSession = null;

async function apiRequest(path, options = {}) {
  const headers = { ...options.headers };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`/api${path}`, {
    ...options,
    headers,
    credentials: "same-origin",
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("The server returned an invalid response.");
  }
  if (!response.ok) throw new Error(payload.error || "The request could not be completed.");
  return payload;
}

function showApiError(error) {
  const notice = document.querySelector("[data-api-error]");
  if (!notice) return;
  notice.textContent = error.message || "The server request failed.";
  notice.hidden = false;
}

function clearApiError() {
  const notice = document.querySelector("[data-api-error]");
  if (notice) {
    notice.hidden = true;
    notice.textContent = "";
  }
}

async function loadStoreData() {
  if (products.length) {
    configureMaximumPriceFilter();
    renderRoute();
  }

  try {
    const account = await apiRequest("/me");
    const [catalog, cart, wishlist] = await Promise.all([
      apiRequest("/products"),
      apiRequest("/cart"),
      apiRequest("/wishlist"),
    ]);
    products = catalog;
    currentSession = account.user;
    cartItems = cart.items;
    wishlistItems = wishlist.items;
  } catch (error) {
    if (Array.isArray(window.EPOLA_CATALOG) && window.EPOLA_CATALOG.length) {
      products = window.EPOLA_CATALOG;
      currentSession = null;
      cartItems = [];
      wishlistItems = [];
      clearApiError();
    } else {
      throw error;
    }
  }
  configureMaximumPriceFilter();
  renderRoute();
}

async function refreshSavedItems() {
  const [cart, wishlist] = await Promise.all([apiRequest("/cart"), apiRequest("/wishlist")]);
  cartItems = cart.items;
  wishlistItems = wishlist.items;
}

function getCart() {
  return cartItems;
}

function getWishlist() {
  return wishlistItems.map((product) => product.id);
}

function getOrders() {
  return orderRecords;
}

function getSession() {
  return currentSession;
}

function formatPrice(price) {
  return new Intl.NumberFormat("en-LK", {
    style: "currency",
    currency: "LKR",
    maximumFractionDigits: 0,
  }).format(price);
}

function getRouteParams() {
  const hash = window.location.hash.slice(1);
  const queryStart = hash.indexOf("?");
  return new URLSearchParams(queryStart === -1 ? "" : hash.slice(queryStart + 1));
}

function getCurrentView() {
  const route = window.location.hash.slice(1).split("?")[0];
  if (route.startsWith("product/")) {
    return { view: "detail", productId: decodeURIComponent(route.slice("product/".length)) };
  }
  if (route.startsWith("order-confirmation/")) {
    return {
      view: "order-confirmation",
      orderId: decodeURIComponent(route.slice("order-confirmation/".length)),
    };
  }

  const supportedViews = new Set(["home", "shop", "cart", "checkout", "wishlist", "login", "register"]);
  return { view: supportedViews.has(route) ? route : "home" };
}

function productCard(product) {
  const inCart = getCart().some((item) => item.id === product.id);
  const inWishlist = getWishlist().includes(product.id);
  const productName = escapeHtml(product.name);

  return `
    <article class="product-card">
      <a class="product-image" href="#product/${encodeURIComponent(product.id)}" aria-label="View ${productName} details">
        <img src="${escapeHtml(product.image)}" alt="${productName}" loading="lazy" />
        <span class="product-category">${escapeHtml(product.category)}</span>
      </a>
      <div class="product-info">
        <div>
          <h3><a href="#product/${encodeURIComponent(product.id)}">${productName}</a></h3>
          <p>${escapeHtml(product.description)}</p>
        </div>
        <strong class="product-price">${formatPrice(product.price)}</strong>
        <div class="product-actions">
          <button class="button button-primary" type="button" data-add-cart="${product.id}">
            ${inCart ? "Add another" : "Add to cart"}
          </button>
          <button class="button button-secondary wishlist-toggle${inWishlist ? " is-saved" : ""}" type="button" data-toggle-wishlist="${escapeHtml(product.id)}" aria-label="${inWishlist ? "Remove" : "Save"} ${productName} ${inWishlist ? "from" : "to"} wishlist" aria-pressed="${inWishlist}">
            ${inWishlist ? "♥" : "♡"}
          </button>
        </div>
      </div>
    </article>
  `;
}

function emptyState(title, message, linkText, href) {
  return `
    <div class="empty-state">
      <span class="empty-icon" aria-hidden="true">♡</span>
      <h2>${title}</h2>
      <p>${message}</p>
      <a class="button button-primary" href="${href}">${linkText}</a>
    </div>
  `;
}

function updateCounts() {
  const cartCount = getCart().reduce((count, item) => count + item.quantity, 0);
  const wishlistCount = getWishlist().length;

  document.querySelectorAll("[data-cart-count]").forEach((element) => {
    element.textContent = String(cartCount);
  });
  document.querySelectorAll("[data-wishlist-count]").forEach((element) => {
    element.textContent = String(wishlistCount);
  });
}

function updateAccountLinks() {
  const session = getSession();
  document.querySelectorAll("[data-account-link]").forEach((link) => {
    if (session) {
      link.textContent = `Hi, ${session.name.split(" ")[0]} · Sign out`;
      link.href = "#sign-out";
      link.setAttribute("data-sign-out", "");
    } else {
      link.textContent = "Sign in";
      link.href = "#login";
      link.removeAttribute("data-sign-out");
    }
  });
}

function renderWelcomeMessage() {
  const message = document.querySelector("[data-welcome-message]");
  const session = getSession();
  if (message) {
    message.hidden = true;
    message.textContent = "";
  }
  if (!message || !session || getRouteParams().get("welcome") !== "1") {
    return;
  }

  message.hidden = false;
  message.textContent = `Welcome, ${session.name.split(" ")[0]} — your account is ready.`;
}

function getFilteredProducts() {
  const params = getRouteParams();
  const view = getCurrentView().view;
  const query = (view === "shop" ? params.get("q") || "" : "").trim().toLowerCase();
  const selectedCategory = view === "shop"
    ? document.querySelector("[data-category-filter]")?.value || params.get("category") || ""
    : "";
  const maxPrice = view === "shop"
    ? Number(document.querySelector("[data-price-filter]")?.value || Infinity)
    : Infinity;
  const sort = view === "shop"
    ? document.querySelector("[data-sort-filter]")?.value || "featured"
    : "featured";

  const filtered = products.filter((product) => {
    const searchable = `${product.name} ${product.category} ${product.description} ${product.details}`.toLowerCase();
    return (
      (!query || searchable.includes(query)) &&
      (!selectedCategory || product.category === selectedCategory) &&
      product.price <= maxPrice
    );
  });

  if (sort === "price-low") filtered.sort((a, b) => a.price - b.price);
  if (sort === "price-high") filtered.sort((a, b) => b.price - a.price);
  if (sort === "name") filtered.sort((a, b) => a.name.localeCompare(b.name));
  return filtered;
}

function renderProducts() {
  const filtered = getFilteredProducts();
  const resultsCount = document.querySelector("[data-results-count]");
  if (resultsCount) {
    resultsCount.textContent = `Showing ${filtered.length} of ${products.length} devices`;
  }

  document.querySelectorAll("[data-product-list]").forEach((container) => {
    const isHomeFeatured = container.closest('[data-view="home"]');
    let displayedProducts = filtered;
    if (isHomeFeatured) {
      const categoryCounts = new Map();
      displayedProducts = filtered.filter((product) => {
        const categoryCount = categoryCounts.get(product.category) || 0;
        if (categoryCount >= 2) return false;
        categoryCounts.set(product.category, categoryCount + 1);
        return true;
      }).slice(0, 6);
    }

    container.innerHTML = displayedProducts.length
      ? displayedProducts.map((product) => productCard(product)).join("")
      : emptyState("No devices found", "Try another search or adjust your filters.", "Clear filters", "#shop");
  });
}

function renderCart() {
  const list = document.querySelector("[data-cart-list]");
  const totalContainer = document.querySelector("[data-cart-total]");
  if (!list || !totalContainer) return;

  const cart = getCart();
  const units = cart.reduce((count, item) => count + item.quantity, 0);
  const summary = document.querySelector("[data-cart-summary]");
  if (summary) summary.textContent = `${units} ${units === 1 ? "item" : "items"}`;

  if (!cart.length) {
    list.innerHTML = emptyState(
      "Your cart is empty",
      "Find something you love and add it to your cart.",
      "Browse products",
      "#shop",
    );
    totalContainer.innerHTML = "";
    return;
  }

  list.innerHTML = cart
    .map((item) => {
      const product = products.find((entry) => entry.id === item.id);
      return `
        <article class="cart-item">
          <a href="#product/${encodeURIComponent(product.id)}"><img src="${escapeHtml(product.image)}" alt="${escapeHtml(product.name)}" /></a>
          <div class="cart-item-info">
            <span class="product-category">${escapeHtml(product.category)}</span>
            <h2><a href="#product/${encodeURIComponent(product.id)}">${escapeHtml(product.name)}</a></h2>
            <strong>${formatPrice(product.price)}</strong>
          </div>
          <div class="quantity-control" aria-label="Quantity for ${product.name}">
            <button type="button" data-quantity="${product.id}" data-change="-1" aria-label="Decrease quantity">−</button>
            <span>${item.quantity}</span>
            <button type="button" data-quantity="${product.id}" data-change="1" aria-label="Increase quantity">+</button>
          </div>
          <button class="remove-button" type="button" data-remove-cart="${product.id}">Remove</button>
        </article>
      `;
    })
    .join("");

  const total = cart.reduce((sum, item) => {
    const product = products.find((entry) => entry.id === item.id);
    return sum + product.price * item.quantity;
  }, 0);

  totalContainer.innerHTML = `
    <h2>Order summary</h2>
    <div class="summary-line"><span>Subtotal (${units} items)</span><strong>${formatPrice(total)}</strong></div>
    <div class="summary-line"><span>Delivery</span><span>Free</span></div>
    <div class="summary-total"><span>Total</span><strong>${formatPrice(total)}</strong></div>
    <p class="storage-note">Your cart is saved securely for this session.</p>
    <a class="button button-primary checkout-button" href="#checkout">Proceed to checkout</a>
  `;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function getCartTotal(cart) {
  return cart.reduce((sum, item) => {
    const product = products.find((entry) => entry.id === item.id);
    return sum + product.price * item.quantity;
  }, 0);
}

function renderCheckout() {
  const container = document.querySelector("[data-checkout-content]");
  if (!container) return;

  const cart = getCart();
  if (!cart.length) {
    container.innerHTML = emptyState(
      "Your cart is empty",
      "Add a device to your cart before checking out.",
      "Browse products",
      "#shop",
    );
    return;
  }

  const session = getSession();
  const name = session ? ` value="${escapeHtml(session.name)}"` : "";
  const email = session ? ` value="${escapeHtml(session.email)}"` : "";
  const items = cart.map((item) => {
    const product = products.find((entry) => entry.id === item.id);
    return `
      <li class="checkout-item">
        <img src="${escapeHtml(product.image)}" alt="" />
        <span><strong>${escapeHtml(product.name)}</strong><small>Qty ${item.quantity}</small></span>
        <strong>${formatPrice(product.price * item.quantity)}</strong>
      </li>
    `;
  }).join("");

  container.innerHTML = `
    <form class="checkout-form" data-checkout-form>
      <section class="checkout-panel" aria-labelledby="delivery-title">
        <h2 id="delivery-title">Delivery details</h2>
        <div class="checkout-fields">
          <label>Full name<input name="name" type="text" autocomplete="name" required minlength="2"${name} /></label>
          <label>Email address<input name="email" type="email" autocomplete="email" required${email} /></label>
          <label>Phone number<input name="phone" type="tel" autocomplete="tel" inputmode="tel" placeholder="+94 77 123 4567" required /></label>
          <label>City<input name="city" type="text" autocomplete="address-level2" required /></label>
          <label class="checkout-wide">Delivery address<textarea name="address" autocomplete="street-address" rows="3" required></textarea></label>
          <label>Postal code<input name="postalCode" type="text" autocomplete="postal-code" inputmode="numeric" required /></label>
        </div>
        <fieldset class="payment-choice">
          <legend>Payment method</legend>
          <label><input type="radio" name="payment" value="Cash on delivery" checked /> Cash on delivery</label>
          <p>Demo checkout only. No online payment is collected.</p>
        </fieldset>
        <p class="form-message" data-checkout-message role="status" aria-live="polite"></p>
        <button class="button button-primary checkout-submit" type="submit">Place order</button>
        <p class="demo-notice">Payment is cash on delivery. This demo does not collect online payments.</p>
      </section>
    </form>
    <aside class="checkout-panel checkout-order-summary">
      <h2>Order summary</h2>
      <ul class="checkout-items">${items}</ul>
      <div class="summary-line"><span>Subtotal</span><strong>${formatPrice(getCartTotal(cart))}</strong></div>
      <div class="summary-line"><span>Delivery</span><span>Free</span></div>
      <div class="summary-total"><span>Total</span><strong>${formatPrice(getCartTotal(cart))}</strong></div>
    </aside>
  `;
}

async function renderOrderConfirmation() {
  const container = document.querySelector("[data-order-confirmation]");
  if (!container) return;

  const { orderId } = getCurrentView();
  if (!orderId) return;
  let order = getOrders().find((entry) => entry.id === orderId);
  if (!order) {
    container.innerHTML = '<p class="storage-note">Loading order details…</p>';
    try {
      const response = await apiRequest(`/orders/${encodeURIComponent(orderId)}`);
      order = response.order;
      orderRecords = [order, ...orderRecords];
    } catch (error) {
      container.innerHTML = emptyState(
        "Order not found",
        error.message || "This order is not available for this account.",
        "Return to shop",
        "#shop",
      );
      return;
    }
  }

  container.innerHTML = `
    <section class="order-confirmation">
      <span class="confirmation-mark" aria-hidden="true">✓</span>
      <span class="eyebrow">Order received</span>
      <h1>Thank you, ${escapeHtml(order.customer.name)}.</h1>
      <p>Your order <strong>${escapeHtml(order.id)}</strong> has been saved.</p>
      <p>Order details are associated with <strong>${escapeHtml(order.customer.email)}</strong>.</p>
      <div class="checkout-panel confirmation-summary">
        <h2>Order summary</h2>
        <ul class="checkout-items">
          ${order.items.map((item) => `<li class="confirmation-line"><span>${escapeHtml(item.name)} × ${item.quantity}</span><strong>${formatPrice(item.price * item.quantity)}</strong></li>`).join("")}
        </ul>
        <div class="summary-line"><span>Delivery</span><span>Free</span></div>
        <div class="summary-total"><span>Total</span><strong>${formatPrice(order.total)}</strong></div>
        <p class="confirmation-address">${escapeHtml(order.customer.address)}, ${escapeHtml(order.customer.city)} ${escapeHtml(order.customer.postalCode)}</p>
        <p class="storage-note">Payment: ${escapeHtml(order.paymentMethod)}. This demo does not process payments or send messages.</p>
      </div>
      <a class="button button-primary" href="#shop">Continue shopping</a>
    </section>
  `;
}

async function handleCheckout(form) {
  const cart = getCart();
  if (!cart.length) {
    showCheckoutMessage(form, "Your cart is empty. Add a device before placing an order.");
    return false;
  }

  const data = new FormData(form);
  const customer = {
    name: String(data.get("name") || "").trim(),
    email: String(data.get("email") || "").trim(),
    phone: String(data.get("phone") || "").trim(),
    city: String(data.get("city") || "").trim(),
    address: String(data.get("address") || "").trim(),
    postalCode: String(data.get("postalCode") || "").trim(),
  };
  if (!/^\+?[0-9 ]{7,20}$/.test(customer.phone)) {
    showCheckoutMessage(form, "Enter a valid phone number using digits, spaces, and an optional leading +.");
    return false;
  }
  const response = await apiRequest("/orders", {
    method: "POST",
    body: JSON.stringify({ customer, paymentMethod: String(data.get("payment")) }),
  });
  orderRecords = [response.order, ...orderRecords];
  cartItems = [];
  window.location.hash = `order-confirmation/${encodeURIComponent(response.order.id)}`;
  return true;
}

function showCheckoutMessage(form, message) {
  const output = form.querySelector("[data-checkout-message]");
  if (output) {
    output.textContent = message;
    output.className = "form-message is-error";
  }
}

function renderWishlist() {
  const container = document.querySelector("[data-wishlist-list]");
  if (!container) return;

  const wishlist = getWishlist();
  const summary = document.querySelector("[data-wishlist-summary]");
  if (summary) {
    summary.textContent = `${wishlist.length} ${wishlist.length === 1 ? "saved item" : "saved items"}`;
  }

  const savedProducts = wishlist
    .map((id) => products.find((product) => product.id === id))
    .filter(Boolean);
  container.innerHTML = savedProducts.length
    ? savedProducts.map((product) => productCard(product)).join("")
    : emptyState(
        "Your wishlist is empty",
        "Save products here to find them again later.",
        "Explore products",
        "#shop",
      );
}

function renderProductDetail() {
  const container = document.querySelector("[data-product-detail] .detail-content");
  if (!container) return;

  const productId = getCurrentView().productId;
  const product = products.find((entry) => entry.id === productId);
  if (!product) {
    container.innerHTML = emptyState(
      "Device not found",
      "Choose a product from the shop to see its details.",
      "Browse devices",
      "#shop",
    );
    return;
  }

  document.title = `${product.name} | ePola`;
  const saved = getWishlist().includes(product.id);
  container.innerHTML = `
    <div class="detail-image"><img src="${escapeHtml(product.image)}" alt="${escapeHtml(product.name)}" /></div>
    <section class="detail-info">
      <span class="product-category">${escapeHtml(product.category)}</span>
      <h1>${escapeHtml(product.name)}</h1>
      <p class="detail-description">${escapeHtml(product.details)}</p>
      <strong class="detail-price">${formatPrice(product.price)}</strong>
      <div class="detail-actions">
        <button class="button button-primary" type="button" data-add-cart="${escapeHtml(product.id)}">Add to cart</button>
        <button class="button button-secondary wishlist-toggle${saved ? " is-saved" : ""}" type="button" data-toggle-wishlist="${escapeHtml(product.id)}" aria-pressed="${saved}">${saved ? "♥ Saved" : "♡ Save to wishlist"}</button>
      </div>
      <div class="spec-list">
        <h2>Highlights</h2>
        <ul>${product.specs.map((spec) => `<li>${escapeHtml(spec)}</li>`).join("")}</ul>
      </div>
      <p class="demo-notice">Product information and prices are sample data for this demo.</p>
    </section>
  `;
}

function configureMaximumPriceFilter() {
  const priceFilter = document.querySelector("[data-price-filter]");
  const priceLabel = document.querySelector("[data-price-label]");
  if (!priceFilter) return;
  const currentMaximum = Number(priceFilter.max) || 500000;
  const highestPrice = products.reduce((maximum, product) => Math.max(maximum, product.price), 0);
  const maximum = Math.ceil(Math.max(currentMaximum, highestPrice) / 10000) * 10000;
  priceFilter.max = String(maximum);
  priceFilter.value = String(maximum);
  if (priceLabel) priceLabel.textContent = formatPrice(maximum);
}

function renderCatalogControls() {
  const params = getRouteParams();
  const searchInput = document.querySelector("[data-catalog-search] input");
  const categoryFilter = document.querySelector("[data-category-filter]");
  const priceFilter = document.querySelector("[data-price-filter]");
  const priceLabel = document.querySelector("[data-price-label]");

  if (searchInput) searchInput.value = params.get("q") || "";
  if (categoryFilter) categoryFilter.value = params.get("category") || "";
  if (priceFilter && priceLabel) priceLabel.textContent = formatPrice(Number(priceFilter.value));
}

function showFormMessage(form, message, type = "error") {
  const output = form.querySelector("[data-form-message]");
  if (!output) return;
  output.textContent = message;
  output.className = `form-message is-${type}`;
}

async function handleRegistration(form) {
  const data = new FormData(form);
  const name = String(data.get("name") || "").trim();
  const email = String(data.get("email") || "").trim().toLowerCase();
  const password = String(data.get("password") || "");
  const confirmPassword = String(data.get("confirmPassword") || "");

  if (name.length < 2) return showFormMessage(form, "Enter your full name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showFormMessage(form, "Enter a valid email address.");
  if (password.length < 8) return showFormMessage(form, "Your password must be at least 8 characters.");
  if (password !== confirmPassword) return showFormMessage(form, "The passwords do not match.");

  const response = await apiRequest("/auth/register", {
    method: "POST",
    body: JSON.stringify({ name, email, password }),
  });
  currentSession = response.user;
  await refreshSavedItems();
  window.location.hash = "home?welcome=1";
}

async function handleLogin(form) {
  const data = new FormData(form);
  const email = String(data.get("email") || "").trim().toLowerCase();
  const password = String(data.get("password") || "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8) {
    return showFormMessage(form, "Enter a valid email and password (at least 8 characters).");
  }

  const response = await apiRequest("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  currentSession = response.user;
  await refreshSavedItems();
  window.location.hash = "home?welcome=1";
}

function initAuthForms() {
  const registrationForm = document.querySelector("[data-register-form]");
  registrationForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await handleRegistration(registrationForm);
    } catch (error) {
      showFormMessage(registrationForm, error.message || "Could not create your account.");
    }
  });

  const loginForm = document.querySelector("[data-login-form]");
  loginForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await handleLogin(loginForm);
    } catch (error) {
      showFormMessage(loginForm, error.message || "Could not sign in.");
    }
  });
}

function initCatalog() {
  renderCatalogControls();

  document.querySelector("[data-home-search]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const query = document.querySelector("[data-home-search] input").value.trim();
    window.location.hash = query ? `shop?q=${encodeURIComponent(query)}` : "shop";
  });

  const searchForm = document.querySelector("[data-catalog-search]");
  searchForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    const params = getRouteParams();
    const query = searchForm.querySelector("input").value.trim();
    if (query) params.set("q", query);
    else params.delete("q");
    const category = document.querySelector("[data-category-filter]")?.value || "";
    if (category) params.set("category", category);
    else params.delete("category");
    window.location.hash = params.toString() ? `shop?${params.toString()}` : "shop";
  });

  document.querySelector("[data-category-filter]")?.addEventListener("change", (event) => {
    const params = getRouteParams();
    if (event.target.value) params.set("category", event.target.value);
    else params.delete("category");
    window.location.hash = params.toString() ? `shop?${params.toString()}` : "shop";
  });
  document.querySelector("[data-sort-filter]")?.addEventListener("change", renderProducts);
  document.querySelector("[data-price-filter]")?.addEventListener("input", (event) => {
    const priceLabel = document.querySelector("[data-price-label]");
    if (priceLabel) priceLabel.textContent = formatPrice(Number(event.target.value));
    renderProducts();
  });
  document.querySelector("[data-clear-filters]")?.addEventListener("click", () => {
    const searchInput = document.querySelector("[data-catalog-search] input");
    const categoryFilter = document.querySelector("[data-category-filter]");
    const sortFilter = document.querySelector("[data-sort-filter]");
    const priceFilter = document.querySelector("[data-price-filter]");
    const priceLabel = document.querySelector("[data-price-label]");

    if (searchInput) searchInput.value = "";
    if (categoryFilter) categoryFilter.value = "";
    if (sortFilter) sortFilter.value = "featured";
    if (priceFilter) priceFilter.value = priceFilter.max;
    if (priceLabel && priceFilter) priceLabel.textContent = formatPrice(Number(priceFilter.value));
    window.location.hash = "shop";
    if (getCurrentView().view === "shop" && window.location.hash === "#shop") renderProducts();
  });
}

function renderRoute() {
  const route = window.location.hash.slice(1).split("?")[0];
  const { view } = getCurrentView();
  document.querySelectorAll("[data-view]").forEach((section) => {
    const active = section.dataset.view === view;
    section.classList.toggle("is-active", active);
    section.hidden = !active;
  });

  const titles = {
    home: "ePola | Smart Tech",
    shop: "Shop Devices | ePola",
    detail: "Device Details | ePola",
    cart: "Shopping Cart | ePola",
    checkout: "Checkout | ePola",
    "order-confirmation": "Order Confirmation | ePola",
    wishlist: "Wishlist | ePola",
    login: "Sign In | ePola",
    register: "Create Account | ePola",
  };
  document.title = titles[view];
  if (view === "shop") renderCatalogControls();
  updateCounts();
  updateAccountLinks();
  renderWelcomeMessage();
  renderProducts();
  renderCart();
  renderCheckout();
  renderOrderConfirmation();
  renderWishlist();
  renderProductDetail();

  if (["about", "categories", "contact"].includes(route)) {
    requestAnimationFrame(() => {
      document.getElementById(route)?.scrollIntoView({ behavior: "smooth" });
    });
  }
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const toggle = document.querySelector("[data-theme-toggle]");
  const label = theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
  toggle?.setAttribute("aria-label", label);
  toggle?.setAttribute("title", label);
  toggle?.setAttribute("aria-pressed", String(theme === "dark"));
}

function initThemeToggle() {
  const savedTheme = localStorage.getItem(THEME_KEY);
  setTheme(savedTheme === "dark" ? "dark" : "light");

  document.querySelector("[data-theme-toggle]")?.addEventListener("click", () => {
    const theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    localStorage.setItem(THEME_KEY, theme);
    setTheme(theme);
  });
}

document.addEventListener("click", async (event) => {
  const signOutLink = event.target.closest("[data-sign-out]");
  if (signOutLink) {
    event.preventDefault();
    try {
      await apiRequest("/auth/logout", { method: "POST" });
      currentSession = null;
      await refreshSavedItems();
      clearApiError();
      updateCounts();
      updateAccountLinks();
      renderRoute();
      window.location.hash = "home";
    } catch (error) {
      showApiError(error);
    }
    return;
  }

  const button = event.target.closest("button");
  if (!button) return;

  try {
    if (button.dataset.addCart) {
      const response = await apiRequest("/cart/items", {
        method: "POST",
        body: JSON.stringify({ productId: button.dataset.addCart }),
      });
      cartItems = response.items;
    } else if (button.dataset.toggleWishlist) {
      const id = button.dataset.toggleWishlist;
      const saved = getWishlist().includes(id);
      const response = await apiRequest(`/wishlist/${encodeURIComponent(id)}`, {
        method: saved ? "DELETE" : "POST",
      });
      wishlistItems = response.items;
    } else if (button.dataset.removeCart) {
      const response = await apiRequest(`/cart/items/${encodeURIComponent(button.dataset.removeCart)}`, {
        method: "DELETE",
      });
      cartItems = response.items;
    } else if (button.dataset.quantity) {
      const item = getCart().find((entry) => entry.id === button.dataset.quantity);
      if (!item) return;
      const quantity = item.quantity + Number(button.dataset.change);
      const response = quantity < 1
        ? await apiRequest(`/cart/items/${encodeURIComponent(item.id)}`, { method: "DELETE" })
        : await apiRequest(`/cart/items/${encodeURIComponent(item.id)}`, {
          method: "PUT",
          body: JSON.stringify({ quantity }),
        });
      cartItems = response.items;
    } else {
      return;
    }
    clearApiError();
  } catch (error) {
    showApiError(error);
  }

  updateCounts();
  updateAccountLinks();
  renderWelcomeMessage();
  renderProducts();
  renderCart();
  renderWishlist();
  renderProductDetail();
});

document.addEventListener("submit", async (event) => {
  const form = event.target.closest("[data-checkout-form]");
  if (!form) return;

  event.preventDefault();
  const data = new FormData(form);
  const requiredFields = ["name", "email", "phone", "city", "address", "postalCode"];
  if (requiredFields.some((field) => !String(data.get(field) || "").trim())) {
    showCheckoutMessage(form, "Complete all delivery details before placing your order.");
    return;
  }

  const submitButton = form.querySelector("[type='submit']");
  submitButton.disabled = true;
  try {
    const saved = await handleCheckout(form);
    if (!saved) submitButton.disabled = false;
    else clearApiError();
  } catch (error) {
    submitButton.disabled = false;
    showCheckoutMessage(form, error.message || "Could not save your order.");
  }
});

initThemeToggle();
initCatalog();
initAuthForms();
window.addEventListener("hashchange", renderRoute);
loadStoreData().catch((error) => {
  showApiError(error);
  renderRoute();
});
