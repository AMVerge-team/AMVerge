if (typeof window !== "undefined") {
  if (!window.crypto || typeof window.crypto.getRandomValues !== "function") {
    Object.defineProperty(window, "crypto", {
      value: globalThis.crypto,
      configurable: true,
    });
  }
}
