import { defineConfig } from "vite";

// The integration harness is a plain browser module. Keeping it on a dedicated
// MPA Vite configuration prevents TanStack Start/Nitro SSR middleware from
// intercepting browser-agent-harness.html while leaving the main application
// configuration untouched.
export default defineConfig({
  appType: "mpa",
});
