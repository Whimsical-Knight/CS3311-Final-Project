// Shared same-origin API client with a session-bound CSRF token for writes.
(() => {
  let csrfToken;

  async function getCsrfToken() {
    if (!csrfToken) {
      csrfToken = fetch("/api/auth/csrf", {
        credentials: "same-origin",
        headers: { Accept: "application/json" }
      }).then(async response => {
        const body = await response.json();
        if (!response.ok) {
          throw new Error(body.error || "Could not initialize a secure connection.");
        }
        return body.csrfToken;
      }).catch(error => {
        csrfToken = undefined;
        throw error;
      });
    }
    return csrfToken;
  }

  async function request(url, options = {}) {
    const headers = new Headers(options.headers || {});
    headers.set("Accept", "application/json");
    if (options.body !== undefined) {
      headers.set("Content-Type", "application/json");
    }
    if (options.method && options.method !== "GET") {
      headers.set("X-CSRF-Token", await getCsrfToken());
    }

    const response = await fetch(url, {
      ...options,
      headers,
      credentials: "same-origin"
    });
    let body;
    try {
      body = await response.json();
    } catch (error) {
      throw new Error("The server returned an invalid response.");
    }
    if (!response.ok) {
      const requestError = new Error(body.error || "The request could not be completed.");
      requestError.status = response.status;
      throw requestError;
    }
    return body;
  }

  window.DataUnicornApi = {
    get: url => request(url),
    post: (url, body) => request(url, { method: "POST", body: JSON.stringify(body) }),
    delete: url => request(url, { method: "DELETE" }),
    invalidateCsrfToken: () => { csrfToken = undefined; }
  };
})();
