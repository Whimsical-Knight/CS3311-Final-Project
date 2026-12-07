const accountForm = document.getElementById("account-form");
const profileStatus = document.getElementById("profile-status");
const registrationFields = document.getElementById("registration-fields");
const accountFormTitle = document.getElementById("account-form-title");
const accountSubmit = document.getElementById("account-submit");
const accountPanel = document.getElementById("account-panel");
let accountMode = "register";

function selectAccountMode(mode) {
  accountMode = mode;
  const isRegistration = mode === "register";
  registrationFields.hidden = !isRegistration;
  document.getElementById("remember-me-control").hidden = isRegistration;
  document.getElementById("reset-password-link").hidden = isRegistration;
  document.getElementById("email-verification-link").hidden = isRegistration;
  document.getElementById("display-name").required = isRegistration;
  document.getElementById("account-password").autocomplete =
    isRegistration ? "new-password" : "current-password";
  accountFormTitle.textContent = isRegistration ? "Create your account" : "Log in";
  accountSubmit.textContent = isRegistration ? "Create account" : "Log in";
  document.getElementById("register-mode").setAttribute("aria-pressed", String(isRegistration));
  document.getElementById("login-mode").setAttribute("aria-pressed", String(!isRegistration));
  document.getElementById("register-mode").classList.toggle("is-selected", isRegistration);
  document.getElementById("login-mode").classList.toggle("is-selected", !isRegistration);
  profileStatus.textContent = "";
}

function displayAccount(user) {
  const isLoggedIn = Boolean(user);
  accountForm.hidden = Boolean(user);
  document.querySelector(".auth-mode-buttons").hidden = Boolean(user);
  accountPanel.hidden = !user;
  document.getElementById("remember-me-control").hidden =
    isLoggedIn || accountMode !== "login";
  document.getElementById("reset-password-link").hidden =
    isLoggedIn || accountMode !== "login";
  document.getElementById("email-verification-link").hidden =
    isLoggedIn || accountMode !== "login";
  if (!user) {
    document.getElementById("saved-graph-count").textContent = "—";
    document.getElementById("saved-dataset-count").textContent = "—";
    document.getElementById("account-created-at").textContent = "";
    document.getElementById("email-verification-notice").hidden = true;
    return;
  }
  document.getElementById("account-display-name").textContent = user.display_name;
  document.getElementById("account-email-display").textContent = user.email;
  document.getElementById("account-created-at").textContent =
    new Date(user.created_at).toLocaleDateString();
  document.getElementById("email-verification-notice").hidden = user.email_verified;
  document.getElementById("account-display-name-edit").value = user.display_name;
  document.getElementById("saved-graph-count").textContent = user.graph_count;
  document.getElementById("saved-dataset-count").textContent = user.dataset_count;
}

async function loadProfile() {
  try {
    const { user } = await DataUnicornApi.get("/api/auth/me");
    displayAccount(user);
    if (!user) {
      profileStatus.textContent = "Create an account or log in to save data across devices.";
    }
  } catch (error) {
    console.error("Unable to load account details.", error);
    profileStatus.textContent = error.message;
  }
}

accountForm.addEventListener("submit", async event => {
  event.preventDefault();
  accountSubmit.disabled = true;
  profileStatus.textContent = accountMode === "register" ? "Creating account…" : "Logging in…";

  const body = {
    email: document.getElementById("account-email").value,
    password: document.getElementById("account-password").value
  };
  if (accountMode === "register") {
    body.displayName = document.getElementById("display-name").value;
  } else {
    body.rememberMe = document.getElementById("remember-me").checked;
  }

  try {
    const result = await DataUnicornApi.post(`/api/auth/${accountMode}`, body);
    DataUnicornApi.invalidateCsrfToken();
    if (accountMode === "register") {
      displayAccount(null);
      selectAccountMode("login");
      document.getElementById("account-password").value = "";
      profileStatus.textContent = result.message;
    } else {
      displayAccount(result.user);
      profileStatus.textContent = "You are now logged in.";
    }
  } catch (error) {
    console.error("Account request failed.", error);
    profileStatus.textContent = error.message;
  } finally {
    accountSubmit.disabled = false;
  }
});

document.getElementById("register-mode")
  .addEventListener("click", () => selectAccountMode("register"));
document.getElementById("login-mode")
  .addEventListener("click", () => selectAccountMode("login"));
document.getElementById("display-name-form").addEventListener("submit", async event => {
  event.preventDefault();
  const displayName = document.getElementById("account-display-name-edit").value.trim();
  try {
    const { user } = await DataUnicornApi.post("/api/auth/profile", { displayName });
    displayAccount(user);
    profileStatus.textContent = "Your display name was updated.";
  } catch (error) {
    console.error("Unable to update account profile.", error);
    profileStatus.textContent = error.message;
  }
});
document.getElementById("change-password-form").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector("button[type=submit]");
  submitButton.disabled = true;
  profileStatus.textContent = "Updating password…";
  const body = {
    currentPassword: document.getElementById("current-password").value,
    newPassword: document.getElementById("new-password").value,
    confirmPassword: document.getElementById("confirm-password").value
  };
  try {
    const { user } = await DataUnicornApi.post("/api/auth/password", body);
    DataUnicornApi.invalidateCsrfToken();
    displayAccount(user);
    form.reset();
    profileStatus.textContent = "Your password was changed. Other active sessions have been signed out.";
  } catch (error) {
    console.error("Unable to change account password.", error);
    profileStatus.textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});
document.getElementById("logout-button").addEventListener("click", async () => {
  try {
    await DataUnicornApi.post("/api/auth/logout", {});
    DataUnicornApi.invalidateCsrfToken();
    displayAccount(null);
    profileStatus.textContent = "You are logged out.";
  } catch (error) {
    console.error("Unable to log out.", error);
    profileStatus.textContent = error.message;
  }
});

loadProfile();
