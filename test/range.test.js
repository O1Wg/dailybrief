import test from "node:test";
import assert from "node:assert/strict";
import { withByteRanges } from "../src/range.js";

const bytes = new Uint8Array(100).map((_, i) => i);
const file = (init = {}) => new Response(bytes, { status: 200, headers: { "Content-Type": "video/mp4", "Content-Length": "100" }, ...init });
const read = async (res) => new Uint8Array(await res.arrayBuffer());

test("no Range header: the whole file, and it says ranges are supported", async () => {
  const res = await withByteRanges(file(), null);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("accept-ranges"), "bytes");
  assert.equal(res.headers.get("content-type"), "video/mp4");
  assert.equal((await read(res)).length, 100);
});

test("a normal range returns 206 with exactly those bytes", async () => {
  const res = await withByteRanges(file(), "bytes=10-19");
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("content-range"), "bytes 10-19/100");
  assert.equal(res.headers.get("content-length"), "10");
  assert.deepEqual([...(await read(res))], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
});

test("open-ended and suffix ranges, and an end past the file is cut to the file", async () => {
  let res = await withByteRanges(file(), "bytes=90-");
  assert.equal(res.headers.get("content-range"), "bytes 90-99/100");
  res = await withByteRanges(file(), "bytes=-5");
  assert.equal(res.headers.get("content-range"), "bytes 95-99/100");
  assert.deepEqual([...(await read(res))], [95, 96, 97, 98, 99]);
  res = await withByteRanges(file(), "bytes=0-9999");
  assert.equal(res.headers.get("content-range"), "bytes 0-99/100");
  res = await withByteRanges(file(), "bytes=0-");                 // what browsers send first
  assert.equal(res.status, 206);
  assert.equal((await read(res)).length, 100);
});

test("a range outside the file is 416", async () => {
  for (const r of ["bytes=100-", "bytes=500-600", "bytes=20-10", "bytes=-0"]) {
    const res = await withByteRanges(file(), r);
    assert.equal(res.status, 416, r);
    assert.equal(res.headers.get("content-range"), "bytes */100", r);
  }
});

test("a Range header we do not understand is ignored (whole file)", async () => {
  for (const r of ["bytes=0-5,10-15", "items=0-5", "bytes=-", "garbage"]) {
    const res = await withByteRanges(file(), r);
    assert.equal(res.status, 200, r);
    assert.equal((await read(res)).length, 100, r);
  }
});

test("anything that is not a plain 200 is passed through untouched", async () => {
  const partial = new Response("x", { status: 206 });
  assert.equal(await withByteRanges(partial, "bytes=0-0"), partial);
  const missing = new Response("no", { status: 404 });
  assert.equal(await withByteRanges(missing, "bytes=0-0"), missing);
});
