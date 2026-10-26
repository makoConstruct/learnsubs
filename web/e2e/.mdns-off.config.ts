import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: '.', use: { launchOptions: { args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] } } });
