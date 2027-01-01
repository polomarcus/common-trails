import { devices } from '@playwright/test';
import base from './playwright.config';

/** WebKit, the engine of Safari, on the journeys an iPhone makes. A job of its own in CI, which blocks nothing. */
export default {
  ...base,
  testMatch: /(draw-route|shared-route|magic-link|upload-gpx|logout)\.spec\.ts$/,
  projects: [{ name: 'webkit', use: { ...devices['Desktop Safari'] } }],
};
