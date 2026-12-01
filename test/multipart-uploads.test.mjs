import assert from "node:assert/strict";
import test from "node:test";
import { call, callJson, makeAdmin, makeEnv, signUp } from "./helpers/harness.mjs";

async function shareWith(env, person, slug) {
  const created = await callJson(env, "POST", "/api/shares", { auth: person, json: { slug } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  return created.data.share;
}

async function start(env, person, slug, path, size, extra = {}) {
  return callJson(env, "POST", `/api/shares/${slug}/multipart/start/${path}`, { auth: person, json: { size, ...extra } });
}

async function sendPart(env, person, slug, path, uploadId, partNumber, bytes) {
  const body = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  const res = await call(env, "PUT", `/api/shares/${slug}/multipart/part/${path}?upload=${encodeURIComponent(uploadId)}&part=${partNumber}`, {
    auth: person, body, headers: { "content-type": "application/octet-stream" }
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

test("a chunked upload lands as one file and downloads whole", async () => {
  const env = await makeEnv();
  const ada = await signUp(env, "Ada", { email: "ada@example.com" });
  await shareWith(env, ada, "chunky");

  const started = await start(env, ada, "chunky", "video/clip.mp4", 26, { content_type: "video/mp4" });
  assert.equal(started.status, 201, JSON.stringify(started.data));
  assert.equal(started.data.upload.path, "video/clip.mp4");
  assert.equal(started.data.upload.size, 26);
  assert.equal(started.data.upload.part_size, 32 * 1024 * 1024);
  assert.equal(started.data.upload.resumed, false);
  const uploadId = started.data.upload.upload_id;
  assert.ok(uploadId);

  // Starting again for the same path resumes the same upload instead of leaking one.
  const again = await start(env, ada, "chunky", "video/clip.mp4", 26, { content_type: "video/mp4" });
  assert.equal(again.status, 201);
  assert.equal(again.data.upload.upload_id, uploadId);
  assert.equal(again.data.upload.resumed, true);

  const parts = [];
  for (const [n, chunk] of [[1, "aaaaaaaaaa"], [2, "bbbbbbbbbb"], [3, "cccccc"]]) {
    const sent = await sendPart(env, ada, "chunky", "video/clip.mp4", uploadId, n, chunk);
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    parts.push({ part_number: n, etag: sent.data.part.etag });
  }

  const done = await callJson(env, "POST", "/api/shares/chunky/multipart/complete/video/clip.mp4", { auth: ada, json: { upload_id: uploadId, parts } });
  assert.equal(done.status, 201, JSON.stringify(done.data));
  assert.equal(done.data.file.path, "video/clip.mp4");
  assert.equal(done.data.file.size, 26);
  assert.equal(done.data.file.content_type, "video/mp4");
  assert.equal(done.data.share.file_count, 1);
  assert.equal(done.data.share.total_bytes, 26);

  const pub = await call(env, "GET", "/chunky/video/clip.mp4?raw=1");
  assert.equal(pub.status, 200);
  assert.equal(await pub.text(), "aaaaaaaaaabbbbbbbbbbcccccc");

  // The upload is gone afterwards: completing twice is a 404, not a second file.
  const twice = await callJson(env, "POST", "/api/shares/chunky/multipart/complete/video/clip.mp4", { auth: ada, json: { upload_id: uploadId, parts } });
  assert.equal(twice.status, 404);
});

test("limits and access are enforced on the declared size at start", async () => {
  const env = await makeEnv();
  const ada = await signUp(env, "Ada", { email: "ada@example.com" });
  const bob = await signUp(env, "Bob");
  await shareWith(env, ada, "big-one");

  // A person's tier caps one file at 100 MB, chunked or not.
  const tooBig = await start(env, ada, "big-one", "huge.bin", 200 * 1024 * 1024);
  assert.equal(tooBig.status, 413);
  assert.match(tooBig.data.error, /at most 100 MB/);

  // Admins get the raised 1 GB file cap, so a 500 MB upload is allowed to start.
  await makeAdmin(env, bob);
  const own = await callJson(env, "POST", "/api/shares", { auth: bob, json: { slug: "bob-big" } });
  assert.equal(own.status, 201, JSON.stringify(own.data));
  const adminBig = await start(env, bob, "bob-big", "half-gig.bin", 500 * 1024 * 1024);
  assert.equal(adminBig.status, 201, JSON.stringify(adminBig.data));

  // Carol, a stranger, cannot see or drive Ada's share at all.
  const carol = await signUp(env, "Carol");
  assert.equal((await start(env, carol, "big-one", "x.bin", 10)).status, 404);
  const started = await start(env, ada, "big-one", "small.bin", 5);
  assert.equal(started.status, 201);
  const uploadId = started.data.upload.upload_id;
  assert.equal((await sendPart(env, carol, "big-one", "small.bin", uploadId, 1, "12345")).status, 404);
  assert.equal((await callJson(env, "POST", "/api/shares/big-one/multipart/complete/small.bin", { auth: carol, json: { upload_id: uploadId, parts: [] } })).status, 404);
  assert.equal((await callJson(env, "POST", "/api/shares/big-one/multipart/abort/small.bin", { auth: carol, json: { upload_id: uploadId } })).status, 404);
});

test("bad part references and abort behave", async () => {
  const env = await makeEnv();
  const ada = await signUp(env, "Ada", { email: "ada@example.com" });
  await shareWith(env, ada, "parts-test");

  // No upload in progress: part, complete and abort are 404.
  assert.equal((await sendPart(env, ada, "parts-test", "a.bin", "nope", 1, "12345")).status, 404);
  assert.equal((await callJson(env, "POST", "/api/shares/parts-test/multipart/complete/a.bin", { auth: ada, json: { upload_id: "nope", parts: [{ part_number: 1, etag: "x" }] } })).status, 404);
  assert.equal((await callJson(env, "POST", "/api/shares/parts-test/multipart/abort/a.bin", { auth: ada, json: { upload_id: "nope" } })).status, 404);

  const started = await start(env, ada, "parts-test", "a.bin", 5);
  const uploadId = started.data.upload.upload_id;
  assert.equal((await sendPart(env, ada, "parts-test", "a.bin", uploadId, 0, "12345")).status, 400);
  assert.equal((await sendPart(env, ada, "parts-test", "a.bin", uploadId, 10001, "12345")).status, 400);

  // Abort drops the upload; nothing reaches the share and parts no longer land.
  const aborted = await callJson(env, "POST", "/api/shares/parts-test/multipart/abort/a.bin", { auth: ada, json: { upload_id: uploadId } });
  assert.equal(aborted.status, 200, JSON.stringify(aborted.data));
  assert.equal(aborted.data.aborted, true);
  assert.equal((await sendPart(env, ada, "parts-test", "a.bin", uploadId, 1, "12345")).status, 404);
  const detail = await callJson(env, "GET", "/api/shares/parts-test", { auth: ada });
  assert.equal(detail.data.share.file_count, 0);
});
