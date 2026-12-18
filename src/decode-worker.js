// Terraform decode thread: decompresses COG tiles for cog-lite (LZW, Deflate, predictors), so a large
// window decodes on several cores. Started by cog-lite's pool; one message per tile.
import { decodeTile } from './cog-lite.js?v=2.5.0';

onmessage = async ({ data: { id, job } }) => {
  try {
    const px = await decodeTile(job);
    const out = px.byteOffset === 0 && px.byteLength === px.buffer.byteLength ? px : px.slice();
    postMessage({ id, ok: true, px: out }, [out.buffer]);
  } catch (err) { postMessage({ id, ok: false, error: err.message || String(err) }); }
};
