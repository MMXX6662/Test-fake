/**
 * 部署 Cloudflare Worker 后，只需要修改 API_BASE。
 * 示例：https://test-fake-backend.your-subdomain.workers.dev
 */
window.TEST_FAKE_CONFIG = {
  API_BASE: "https://test-fake-backend.haoyuanwang-hainanu.workers.dev",
  MATCH_WAIT_MS: 8000,
  GAME_SECONDS: 60,
  MAX_MESSAGES: 6
};
