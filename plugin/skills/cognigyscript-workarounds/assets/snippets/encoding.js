// Replaces Buffer for text encoding: base64, base64url, hex, UTF-8 byte length.
// Plain ECMAScript. Copy only the functions you call, plus the ones they use.

function utf8ToBytes(text) {
  const bytes = [];
  for (const char of String(text)) {
    let code = char.codePointAt(0);
    if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd; // unpaired surrogate, as Buffer does
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    } else {
      bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    }
  }
  return bytes;
}

// Throws a URIError when the bytes are not valid UTF-8 (Buffer inserts U+FFFD instead).
function bytesToUtf8(bytes) {
  const parts = [];
  for (const byte of bytes) {
    parts.push("%" + (byte < 16 ? "0" : "") + byte.toString(16));
  }
  return decodeURIComponent(parts.join(""));
}

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBase64(bytes) {
  const parts = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const hasSecond = i + 1 < bytes.length;
    const hasThird = i + 2 < bytes.length;
    const group = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
    parts.push(
      BASE64_CHARS[group >> 18] +
        BASE64_CHARS[(group >> 12) & 63] +
        (hasSecond ? BASE64_CHARS[(group >> 6) & 63] : "=") +
        (hasThird ? BASE64_CHARS[group & 63] : "=")
    );
  }
  return parts.join("");
}

// Accepts base64 and base64url, with or without padding.
function base64ToBytes(base64) {
  const clean = String(base64).replace(/-/g, "+").replace(/_/g, "/").replace(/[^A-Za-z0-9+/]/g, "");
  const bytes = [];
  let bits = 0;
  let bitCount = 0;
  for (const char of clean) {
    bits = ((bits << 6) | BASE64_CHARS.indexOf(char)) & 0xffff;
    bitCount += 6;
    if (bitCount >= 8) {
      bitCount -= 8;
      bytes.push((bits >> bitCount) & 255);
    }
  }
  return bytes;
}

// Buffer.from(text).toString("base64")
function base64Encode(text) {
  return bytesToBase64(utf8ToBytes(text));
}

// Buffer.from(base64, "base64").toString("utf8"), also for "base64url"
function base64Decode(base64) {
  return bytesToUtf8(base64ToBytes(base64));
}

// Buffer.from(text).toString("base64url")
function base64UrlEncode(text) {
  return base64Encode(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Buffer.from(text).toString("hex")
function hexEncode(text) {
  return utf8ToBytes(text)
    .map((byte) => (byte < 16 ? "0" : "") + byte.toString(16))
    .join("");
}

// Buffer.from(hex, "hex").toString("utf8")
function hexDecode(hex) {
  const pairs = String(hex).match(/[0-9a-f]{2}/gi) || [];
  return bytesToUtf8(pairs.map((pair) => parseInt(pair, 16)));
}

// Buffer.byteLength(text)
function utf8ByteLength(text) {
  return utf8ToBytes(text).length;
}

// Reads the claims of a JWT. It does NOT verify the signature: never use it to decide
// whether a caller is allowed to do something.
function readJwtPayload(token) {
  return JSON.parse(base64Decode(String(token).split(".")[1]));
}
