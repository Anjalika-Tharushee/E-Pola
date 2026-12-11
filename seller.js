"use strict";

const $ = (id) => document.getElementById(id);
let authMode = "login";
let currentSeller = null;
let products = [];
let orders = [];
let selectedImage = "";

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

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;",
    '"': "&quot;", "'": "&#39;"
  })[char]);
}

function money(value) {
  return "LKR " + Number(value || 0).toLocaleString("en-LK", { maximumFractionDigits: 2 });
}

function showMessage(id, message, error = false) {
  const element = $(id);
  element.textContent = message;
  element.classList.toggle("error", error);
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const toggle = $("themeToggle");
  const label = theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
  toggle.setAttribute("aria-label", label);
  toggle.setAttribute("title", label);
  toggle.setAttribute("aria-pressed", String(theme === "dark"));
}

function initThemeToggle() {
  setTheme(localStorage.getItem("epola-theme-v1") === "dark" ? "dark" : "light");
  $("themeToggle").addEventListener("click", () => {
    const theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    localStorage.setItem("epola-theme-v1", theme);
    setTheme(theme);
  });
}

function setAuthMode(mode) {
  authMode = mode;
  const registering = mode === "register";
  $("nameField").hidden = !registering;
  $("sellerName").required = registering;
  $("loginTab").classList.toggle("active", !registering);
  $("registerTab").classList.toggle("active", registering);
  $("authTitle").textContent = registering ? "Create Seller Account" : "Welcome back";
  $("authDescription").textContent = registering
    ? "Register to list products and manage orders."
    : "Sign in to manage your products and orders.";
  $("authSubmit").textContent = registering ? "Create Account" : "Sign In";
  showMessage("authMessage", "");
}

async function refreshDashboard() {
  const [productResponse, orderResponse] = await Promise.all([
    apiRequest("/seller/products"),
    apiRequest("/seller/orders"),
  ]);
  products = productResponse.products;
  orders = orderResponse.orders;
  $("totalProducts").textContent = products.length;
  $("totalStock").textContent = products.reduce((sum, product) => sum + Number(product.stock || 0), 0);
  $("totalOrders").textContent = orders.length;
  $("orderValue").textContent = money(orders.reduce((sum, order) => sum + order.total, 0));
  $("orderBadge").textContent = orders.length;
  renderProducts();
  renderOrders();
}

async function openDashboard(user) {
  currentSeller = user;
  $("authView").hidden = true;
  $("dashboardView").hidden = false;
  $("dashboardSellerName").textContent = currentSeller.name;
  $("dashboardSellerEmail").textContent = currentSeller.email;
  $("sellerAvatar").textContent = currentSeller.name.charAt(0).toUpperCase();
  await refreshDashboard().catch(showDashboardError);
}

async function initialize() {
  initThemeToggle();
  $("loginTab").addEventListener("click", () => setAuthMode("login"));
  $("registerTab").addEventListener("click", () => setAuthMode("register"));

  $("authForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = $("sellerEmail").value.trim().toLowerCase();
    const password = $("sellerPassword").value;
    try {
      const response = authMode === "register"
        ? await apiRequest("/auth/seller-register", {
          method: "POST",
          body: JSON.stringify({ name: $("sellerName").value.trim(), email, password }),
        })
        : await apiRequest("/auth/login", {
          method: "POST",
          body: JSON.stringify({ email, password }),
        });
      if (response.user.role !== "seller") {
        await apiRequest("/auth/logout", { method: "POST" });
        throw new Error("This account is not a seller account.");
      }
      await openDashboard(response.user);
      showMessage("authMessage", "");
    } catch (error) {
      showMessage("authMessage", error.message, true);
    }
  });

  $("logoutBtn").addEventListener("click", async () => {
    try {
      await apiRequest("/auth/logout", { method: "POST" });
      currentSeller = null;
      products = [];
      orders = [];
      $("dashboardView").hidden = true;
      $("authView").hidden = false;
      $("authForm").reset();
      setAuthMode("login");
    } catch (error) {
      showMessage("authMessage", error.message, true);
    }
  });

  $("addProductBtn").addEventListener("click", () => openProductForm());
  $("cancelProductBtn").addEventListener("click", closeProductForm);
  $("cancelProductBtnBottom").addEventListener("click", closeProductForm);
  $("productImage").addEventListener("change", handleImageChange);
  $("productForm").addEventListener("submit", saveProduct);

  $("productList").addEventListener("click", handleProductAction);
  $("productSearch").addEventListener("input", renderProducts);
  $("categoryFilter").addEventListener("change", renderProducts);
  $("ordersList").addEventListener("change", updateOrderStatus);
  $("refreshOrdersBtn").addEventListener("click", () => refreshDashboard().catch(showDashboardError));

  document.querySelectorAll(".nav-tab").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".nav-tab").forEach((tab) =>
        tab.classList.toggle("active", tab === button)
      );
      $("productsSection").hidden = button.dataset.section !== "productsSection";
      $("ordersSection").hidden = button.dataset.section !== "ordersSection";
    });
  });

  try {
    const response = await apiRequest("/me");
    if (response.user?.role === "seller") await openDashboard(response.user);
  } catch (error) {
    showMessage("authMessage", error.message, true);
  }
}

function showDashboardError(error) {
  showMessage("productMessage", error.message || "Could not load seller data.", true);
}

function resetProductForm() {
  $("productForm").reset();
  $("productId").value = "";
  $("productFormTitle").textContent = "Add New Product";
  $("imagePreview").hidden = true;
  $("imagePreview").removeAttribute("src");
  selectedImage = "";
  showMessage("productMessage", "");
}

function openProductForm(product = null) {
  resetProductForm();
  $("productForm").hidden = false;
  $("productFormTitle").textContent = product ? "Edit Product" : "Add New Product";
  if (product) {
    $("productId").value = product.id;
    $("productName").value = product.name;
    $("productCategory").value = product.category;
    $("productPrice").value = product.price;
    $("productStock").value = product.stock;
    $("productDescription").value = product.description;
    selectedImage = product.image || "";
    if (selectedImage) {
      $("imagePreview").src = selectedImage;
      $("imagePreview").hidden = false;
    }
  }
  $("productForm").scrollIntoView({ behavior: "smooth", block: "start" });
}

function closeProductForm() {
  $("productForm").hidden = true;
  resetProductForm();
}

async function handleImageChange(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    showMessage("productMessage", "Please select a JPG, PNG or WebP image.", true);
    event.target.value = "";
    return;
  }
  if (file.size > 8 * 1024 * 1024) {
    showMessage("productMessage", "Choose an image smaller than 8 MB.", true);
    event.target.value = "";
    return;
  }
  try {
    selectedImage = await compressImage(file);
    $("imagePreview").src = selectedImage;
    $("imagePreview").hidden = false;
    showMessage("productMessage", "Image ready to save.");
  } catch (error) {
    showMessage("productMessage", error.message || "Could not process this image.", true);
  }
}

function compressImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const scale = Math.min(1, 650 / Math.max(image.width, image.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/jpeg", 0.72));
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Image loading failed."));
    };
    image.src = url;
  });
}

async function saveProduct(event) {
  event.preventDefault();
  const id = $("productId").value;
  const product = {
    name: $("productName").value.trim(),
    category: $("productCategory").value,
    price: Number($("productPrice").value),
    stock: Number($("productStock").value),
    description: $("productDescription").value.trim(),
    image: selectedImage,
  };
  if (!product.image) {
    showMessage("productMessage", "Please upload a product image.", true);
    return;
  }
  const button = $("productForm").querySelector("[type='submit']");
  button.disabled = true;
  try {
    const response = await apiRequest(id ? `/seller/products/${encodeURIComponent(id)}` : "/seller/products", {
      method: id ? "PATCH" : "POST",
      body: JSON.stringify(product),
    });
    const savedProduct = response.product;
    if (id) products = products.map((entry) => entry.id === id ? savedProduct : entry);
    else products.unshift(savedProduct);
    closeProductForm();
    await refreshDashboard();
  } catch (error) {
    showMessage("productMessage", error.message, true);
  } finally {
    button.disabled = false;
  }
}

function renderProducts() {
  const search = $("productSearch").value.trim().toLowerCase();
  const category = $("categoryFilter").value;
  const filtered = products.filter((product) =>
    product.name.toLowerCase().includes(search) &&
    (!category || product.category === category)
  );
  if (!filtered.length) {
    $("productList").innerHTML =
      '<div class="empty-state">No products found. Add your first product to get started.</div>';
    return;
  }
  $("productList").innerHTML = filtered.map((product) => `
    <article class="product-row">
      <img src="${escapeHTML(product.image)}" alt="${escapeHTML(product.name)}">
      <div class="product-info">
        <h3>${escapeHTML(product.name)}</h3>
        <p>${escapeHTML(product.category)} · <span class="product-price">${money(product.price)}</span></p>
        <p class="${product.stock <= 5 ? "stock-low" : ""}">
          Stock: ${Number(product.stock)} ${product.stock <= 5 ? "· Low stock" : ""}
        </p>
      </div>
      <div class="row-actions">
        <button class="btn-small" data-edit="${escapeHTML(product.id)}" type="button">Edit</button>
        <button class="btn-small delete" data-delete="${escapeHTML(product.id)}" type="button">Delete</button>
      </div>
    </article>
  `).join("");
}

async function handleProductAction(event) {
  const editButton = event.target.closest("[data-edit]");
  const deleteButton = event.target.closest("[data-delete]");
  if (editButton) {
    const product = products.find((entry) => entry.id === editButton.dataset.edit);
    if (product) openProductForm(product);
    return;
  }
  if (!deleteButton) return;
  const product = products.find((entry) => entry.id === deleteButton.dataset.delete);
  if (!product || !confirm(`Delete "${product.name}"? This cannot be undone.`)) return;
  try {
    await apiRequest(`/seller/products/${encodeURIComponent(product.id)}`, { method: "DELETE" });
    products = products.filter((entry) => entry.id !== product.id);
    await refreshDashboard();
  } catch (error) {
    showDashboardError(error);
  }
}

function renderOrders() {
  if (!orders.length) {
    $("ordersList").innerHTML =
      '<div class="empty-state">No orders yet. Orders containing your products will appear here.</div>';
    return;
  }
  $("ordersList").innerHTML = orders.map((order) => `
    <article class="order-card">
      <div class="order-top">
        <div>
          <h3>Order ${escapeHTML(order.id)}</h3>
          <p>${escapeHTML(new Date(order.createdAt).toLocaleString())}</p>
        </div>
        <strong class="product-price">${money(order.total)}</strong>
      </div>
      <p>Customer: ${escapeHTML(order.customer.name)}</p>
      <p>Email: ${escapeHTML(order.customer.email)}</p>
      <p>Delivery: ${escapeHTML(order.customer.address)}, ${escapeHTML(order.customer.city)}</p>
      <div class="order-items">
        ${order.items.map((item) => `
          <div class="order-item">
            <span>${escapeHTML(item.name)} × ${Number(item.quantity)}</span>
            <strong>${money(Number(item.price) * Number(item.quantity))}</strong>
          </div>
        `).join("")}
      </div>
      <div class="order-controls">
        <label for="status-${escapeHTML(order.id)}">Order status</label>
        <select id="status-${escapeHTML(order.id)}" data-order-status="${escapeHTML(order.id)}">
          ${["Pending", "Processing", "Shipped", "Delivered", "Cancelled"].map((status) =>
            `<option ${status === order.status ? "selected" : ""}>${status}</option>`
          ).join("")}
        </select>
        <span class="status-pill">${escapeHTML(order.status)}</span>
      </div>
    </article>
  `).join("");
}

async function updateOrderStatus(event) {
  const select = event.target.closest("[data-order-status]");
  if (!select) return;
  select.disabled = true;
  try {
    await apiRequest(`/seller/orders/${encodeURIComponent(select.dataset.orderStatus)}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status: select.value }),
    });
    await refreshDashboard();
  } catch (error) {
    showDashboardError(error);
  } finally {
    select.disabled = false;
  }
}

initialize().catch((error) => showMessage("authMessage", error.message || "Could not connect to the server.", true));
