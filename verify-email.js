const verificationRequestForm = document.getElementById("verification-request-form");
const verificationConfirmPanel = document.getElementById("verification-confirm-panel");
const verificationStatus = document.getElementById("verification-status");
const verificationButton = document.getElementById("verification-confirm-button");
const verificationToken = new URLSearchParams(window.location.search).get("token");

if (verificationToken) {
  verificationRequestForm.hidden = true;
  verificationConfirmPanel.hidden = false;
  window.history.replaceState(null, "", "/verify-email.html");
}

verificationRequestForm.addEventListener("submit", async event => {
  event.preventDefault();
  const submitButton = verificationRequestForm.querySelector("button[type=submit]");
  submitButton.disabled = true;
  verificationStatus.textContent = "Sending request…";
  try {
    const result = await DataUnicornApi.post("/api/auth/email-verification/request", {
      email: document.getElementById("verification-email").value
    });
    verificationStatus.textContent = result.message;
  } catch (error) {
    console.error("Email verification request failed.", error);
    verificationStatus.textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});

verificationButton.addEventListener("click", async () => {
  verificationButton.disabled = true;
  verificationStatus.textContent = "Verifying email…";
  try {
    const result = await DataUnicornApi.post("/api/auth/email-verification/confirm", {
      token: verificationToken
    });
    DataUnicornApi.invalidateCsrfToken();
    verificationStatus.textContent = result.message;
    verificationButton.hidden = true;
  } catch (error) {
    console.error("Email verification failed.", error);
    verificationStatus.textContent = error.message;
    verificationButton.disabled = false;
  }
});
