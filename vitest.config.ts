import { defineConfig } from 'vitest/config';

// Kept separate from vite.config.ts so tests don't load the React/Tailwind plugins. Everything
// under test is plain TypeScript (economy formulas, Netlify Functions), so Node is enough.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Functions read TELEGRAM_BOT_TOKEN etc. at import time; each test file sets its own env
    // and imports fresh modules, so don't let one file's module cache leak into another.
    isolate: true,
    restoreMocks: true,
  },
});
