const resetRequestForm = document.getElementById("reset-request-form");
const resetConfirmForm = document.getElementById("reset-confirm-form");
const resetStatus = document.getElementById("reset-status");
const resetToken = new URLSearchParams(window.location.search).get("token");

if (resetToken) {
  resetRequestForm.hidden = true;
  resetConfirmForm.hidden = false;
  window.history.replaceState(null, "", "/reset-password.html");
}

resetRequestForm.addEventListener("submit", async event => {
  event.preventDefault();
  const submitButton = resetRequestForm.querySelector("button[type=submit]");
  submitButton.disabled = true;
  resetStatus.textContent = "Sending request…";
  try {
    const result = await DataUnicornApi.post("/api/auth/password-reset/request", {
      email: document.getElementById("reset-email").value
    });
    resetStatus.textContent = result.message;
  } catch (error) {
    console.error("Password reset request failed.", error);
    resetStatus.textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});

resetConfirmForm.addEventListener("submit", async event => {
  event.preventDefault();
  const submitButton = resetConfirmForm.querySelector("button[type=submit]");
  submitButton.disabled = true;
  resetStatus.textContent = "Updating password…";
  try {
    const result = await DataUnicornApi.post("/api/auth/password-reset/confirm", {
      token: resetToken,
      newPassword: document.getElementById("reset-new-password").value,
      confirmPassword: document.getElementById("reset-confirm-password").value
    });
    DataUnicornApi.invalidateCsrfToken();
    resetConfirmForm.reset();
    resetStatus.textContent = result.message;
  } catch (error) {
    console.error("Password reset failed.", error);
    resetStatus.textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});
