import { defineConfig, devices } from '@playwright/test'

// Teste le contenu de dist/ (lancer `npm run build` avant), en imitant un iPhone.
const { defaultBrowserType: _, ...iphone } = devices['iPhone 13']
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: {
    ...iphone,
    // Chrome est déjà installé sur les machines de GitHub.
    channel: process.env.CI ? 'chrome' : undefined,
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
    serviceWorkers: 'block',
  },
})
