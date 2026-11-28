// Byte ranges for the background video.
//
// Browsers play (and loop) a video by asking for pieces of the file: "Range: bytes=0-99".
// Safari refuses to play a video from a server that cannot answer those requests, and every browser
// needs them to jump back to the start when the video loops. Static asset servers usually handle
// this, but we do not rely on it: this answers a range request itself from the whole file.

/**
 * @param {Response} asset        the response for the whole file, as the asset store returned it
 * @param {string|null} rangeHeader  the request's Range header, or null
 * @returns {Promise<Response>}
 */
export async function withByteRanges(asset, rangeHeader) {
  if (asset.status !== 200) return asset; // already a 206, or a 404, a redirect ...: leave it alone

  const headers = new Headers(asset.headers);
  headers.set("Accept-Ranges", "bytes");

  const m = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader || "").trim());
  if (!m || (m[1] === "" && m[2] === "")) {
    // No Range header, or one we do not understand (several ranges, other units): send the whole file.
    return new Response(asset.body, { status: 200, statusText: asset.statusText, headers });
  }

  const body = await asset.arrayBuffer();
  const size = body.byteLength;
  let start;
  let end;
  if (m[1] === "") {                                  // "bytes=-500": the last 500 bytes
    const n = Number(m[2]);
    start = Math.max(0, size - n);
    end = size - 1;
    if (n === 0) start = size;                        // asking for zero bytes cannot be satisfied
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }

  if (!(start < size) || start > end) {
    headers.set("Content-Range", "bytes */" + size);
    headers.delete("Content-Length");
    return new Response(null, { status: 416, statusText: "Range Not Satisfiable", headers });
  }

  headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  headers.set("Content-Length", String(end - start + 1));
  return new Response(body.slice(start, end + 1), { status: 206, statusText: "Partial Content", headers });
}
