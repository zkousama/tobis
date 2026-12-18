import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain .js script
import { keepComment } from "../scripts/fetch-tiktok.mjs";

test("a kept comment says what was said and how it was received, never who said it", () => {
  const raw = {
    cid: "7718300000000000001",
    videoWebUrl: "https://www.tiktok.com/@salah.barni7/video/7718255983276920072",
    createTimeISO: "2026-12-12T09:00:00.000Z",
    text: "واش 12 كيبدا من مارينا؟",
    diggCount: 4,
    replyCommentTotal: 1,
    uniqueId: "someone.else",
    uid: "6800000000000000000",
    avatarThumbnail: "https://p16.example/avatar.jpg",
    nickname: "Someone",
  };
  const c = keepComment(raw);
  assert.deepEqual(Object.keys(c).sort(), ["byAuthor", "id", "likes", "replies", "reply", "text", "time", "video"]);
  assert.equal(c.byAuthor, false);
  assert.ok(!JSON.stringify(c).includes("someone.else") && !JSON.stringify(c).includes("Someone") && !JSON.stringify(c).includes("avatar"));
  assert.equal(keepComment({ ...raw, uniqueId: "salah.barni7", repliesToId: "7718300000000000000" }).byAuthor, true);
  assert.equal(keepComment({ ...raw, repliesToId: "7718300000000000000" }).reply, true);
});
