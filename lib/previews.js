"use strict";
// Previews of PDF highlight links: for a short link to a passage in a PDF, a screenshot of the
// passage (highlighted), its page number and the passage as text. Kept as files next to the
// app (DATA_DIR/previews/<slug>.json and <slug>.jpg|png), not in the link database: they are
// made once when a link is created and can be made again from the link.
const fs = require("fs");
const path = require("path");
const { SLUG_RE } = require("./validate");

const IMAGE_MAX = 1_500_000; // bytes
const QUOTE_MAX = 1200;
const TYPES = { jpg: "image/jpeg", png: "image/png" };

class Previews {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  file(slug, ext) {
    if (!SLUG_RE.test(slug)) return null;
    return path.join(this.dir, `${slug}.${ext}`);
  }

  get(slug) {
    const f = this.file(slug, "json");
    if (!f) return null;
    try {
      return JSON.parse(fs.readFileSync(f, "utf8"));
    } catch {
      return null;
    }
  }

  /** Checks and stores { page, quote, image (base64 jpeg/png) }. Returns { ok } or { error }. */
  put(slug, body) {
    if (!SLUG_RE.test(slug)) return { error: "previews need a slug from A-Z, a-z, 0-9, - and _" };
    const page = body.page;
    if (!Number.isInteger(page) || page < 1 || page > 100000) return { error: "page must be a whole number from 1" };
    const quote = typeof body.quote === "string" ? body.quote.replace(/\s+/g, " ").trim().slice(0, QUOTE_MAX) : "";
    let ext = null;
    let bytes = null;
    if (body.image !== undefined && body.image !== null) {
      if (typeof body.image !== "string") return { error: "image must be base64 text" };
      bytes = Buffer.from(body.image, "base64");
      if (bytes.length === 0 || bytes.length > IMAGE_MAX) return { error: `image must be 1 byte to ${IMAGE_MAX} bytes` };
      if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ext = "jpg";
      else if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ext = "png";
      else return { error: "image must be a JPEG or PNG" };
    }
    this.remove(slug);
    if (bytes) fs.writeFileSync(this.file(slug, ext), bytes);
    const meta = { page, quote, image: ext, made_at: new Date().toISOString() };
    fs.writeFileSync(this.file(slug, "json"), JSON.stringify(meta));
    return { ok: true, preview: meta };
  }

  remove(slug) {
    for (const ext of ["json", "jpg", "png"]) {
      const f = this.file(slug, ext);
      if (f) fs.rmSync(f, { force: true });
    }
  }

  image(slug) {
    const meta = this.get(slug);
    if (!meta || !TYPES[meta.image]) return null;
    return { path: this.file(slug, meta.image), type: TYPES[meta.image] };
  }
}

module.exports = { Previews, IMAGE_MAX, QUOTE_MAX };
