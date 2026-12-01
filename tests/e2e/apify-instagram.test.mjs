import assert from "node:assert/strict";
import test from "node:test";
import {
  authorsFromVideos,
  buildHashtagDiscoveryInput,
  buildProfileReelsInput,
  coauthorsFromMatchingInstagramRows,
  filterInstagramPool,
  normalizeApifyInstagramRow,
  normalizeApifyInstagramRows,
} from "../../lib/providers/apify-instagram.ts";

const firstShape = {
  id: "3626876146613720459",
  type: "Video",
  shortCode: "DJVQKOrP5WL",
  url: "https://www.instagram.com/p/DJVQKOrP5WL/",
  caption: "Demo #aidrama #film",
  hashtags: ["aidrama", "film"],
  commentsCount: 42,
  likesCount: 1200,
  videoPlayCount: 98000,
  timestamp: new Date().toISOString(),
  ownerUsername: "demo.creator",
  productType: "clips",
};

const secondShape = {
  postId: "123",
  shortCode: "DfDdHY1sqhw",
  postUrl: "https://www.instagram.com/reel/DfDdHY1sqhw/",
  mediaType: "Video",
  productType: "clips",
  takenAt: new Date().toISOString(),
  caption: "Another #AIDRAMA",
  likeCount: 77,
  commentCount: 3,
  playCount: 5000,
  ownerUsername: "second.creator",
};

test("normalizes both observed Apify dataset shapes", () => {
  const first = normalizeApifyInstagramRow(firstShape);
  const second = normalizeApifyInstagramRow(secondShape);
  assert.equal(first?.url, "https://www.instagram.com/reel/DJVQKOrP5WL/");
  assert.equal(first?.views, 98000);
  assert.equal(first?.author, "demo.creator");
  assert.deepEqual(first?.hashtags, ["aidrama", "film"]);
  assert.equal(second?.externalId, "DfDdHY1sqhw");
  assert.equal(second?.views, 5000);
  assert.deepEqual(authorsFromVideos(normalizeApifyInstagramRows([firstShape, secondShape])), [
    "demo.creator", "second.creator",
  ]);
});

test("builds hashtag discovery and bounded profile reel inputs", () => {
  assert.deepEqual(buildHashtagDiscoveryInput("#aidrama", 50).directUrls,
    ["https://www.instagram.com/explore/tags/aidrama/"]);
  const input = buildProfileReelsInput(["@Demo.Creator", "demo.creator", "second.creator"], 90, 100);
  assert.deepEqual(input.directUrls, [
    "https://www.instagram.com/demo.creator/", "https://www.instagram.com/second.creator/",
  ]);
  assert.equal(input.resultsType, "reels");
  assert.equal(input.resultsLimit, 100);
});

test("filters after collection and sorts by views", () => {
  const videos = normalizeApifyInstagramRows([secondShape, firstShape]);
  const result = filterInstagramPool(videos, "#aidrama", 90);
  assert.deepEqual(result.map(({ externalId }) => externalId), ["DJVQKOrP5WL", "DfDdHY1sqhw"]);
});

test("discovers authors from image posts independently of the reel catalog", async () => {
  const { authorsFromInstagramRows } = await import("../../lib/providers/apify-instagram.ts");
  const rows = [{type: "Image", ownerUsername: "Photo.Creator"}, {owner: {username: "photo.creator"}}, {error: "not found"}];
  assert.deepEqual(authorsFromInstagramRows(rows), ["photo.creator"]);
  assert.deepEqual(normalizeApifyInstagramRows(rows), []);
});

test("expands only coauthors on matching reels", () => {
  const rows = [
    { caption: "AI story #aidrama", coauthorProducers: [{ username: "film.friend" }] },
    { caption: "Temple #travel", coauthors: ["travel.friend"] },
    { caption: "A short film", collaborators: ["movie.friend"] },
  ];
  assert.deepEqual(coauthorsFromMatchingInstagramRows(rows, ["#aidrama"], ["short film"]),
    ["film.friend", "movie.friend"]);
});
