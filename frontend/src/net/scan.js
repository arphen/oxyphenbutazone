// Recognise a pairing code in scanned QR text. Pure and cheap: it only checks the shape of the text; decodeSignal
// (signal.js) does the real decoding and validation later. Both OXY2 (base32, current) and OXY1 (base64url,
// legacy) tokens are accepted; base32 is a subset of the base64url charset so one class covers both bodies.

const TOKEN = /^OXY[12]\.[A-Za-z0-9_-]+$/;
const LINK = /^https?:\/\/\S*[?&]c=OXY[12]\.[A-Za-z0-9_-]+(?:[&#]\S*)?$/;
const ROOM_LINK = /^https?:\/\/\S*[?&]room=[A-Za-z0-9]{4,12}(?:[&#]\S*)?$/i;

/** The trimmed `OXY1.`/`OXY2.` token, join link carrying `c=OXY…`, or cellular room link carrying `room=…`; otherwise null. */
export function extractCode(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (TOKEN.test(trimmed) || LINK.test(trimmed) || ROOM_LINK.test(trimmed)) return trimmed;
  return null;
}
