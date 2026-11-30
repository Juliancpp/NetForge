# NetForge Frontend

Frontend for the NetForge distributed computer-network laboratory (CMP 4005, USFQ).
Phase 01 provides a navigable, dark engineering workspace backed by clearly labeled demo fixtures; it does not connect to the Python backend or perform network operations.

This project was initially generated with [Lovable](https://lovable.dev).

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/05533bd2-39b7-45b6-8d46-96c42a4310d6).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```

Open `http://localhost:5173`. The primary routes are `/`, `/server`, and `/agent`.

## Remaining external integration

- `@lovable.dev/vite-tanstack-config` remains in use for the TanStack Start/Vite integration and Lovable-compatible error reporting. No Lovable connector, Supabase service, cloud database, or secret is used by the recovered UI.
- The application defaults to the typed mock adapter. Set `VITE_USE_MOCK_DATA=false` only after the Python team provides the documented API contract and an explicit `VITE_SERVER_API_URL`; this integration seam is intentionally incomplete.
