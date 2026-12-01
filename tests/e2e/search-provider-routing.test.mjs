import assert from "node:assert/strict";
import test from "node:test";
import { instagramInput, usesScrapeCreators } from "../../lib/apify.ts";

test("Instagram hashtags and words use Apify; TikTok keeps ScrapeCreators", () => {
  assert.equal(usesScrapeCreators("instagram"), false);
  assert.equal(usesScrapeCreators("tiktok"), true);
});

test("Apify checks keyword matches for exact hashtag requests", () => {
  const date = "2026-12-01T00:00:00.000Z";
  assert.equal(instagramInput("#aishortfilm", 100, "30d", date).requireKeywordMatch, true);
  assert.equal(instagramInput("ai short film", 100, "30d", date).requireKeywordMatch, false);
});
