'use strict';
// Room codes and rejoin tokens. random(n) returns n bytes from crypto.getRandomValues.
const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';
const CODE_RE = /^[BCDFGHJKLMNPQRSTVWXZ]{5}$/;
const TOKEN_RE = /^[0-9a-f]{32}$/;
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

function newCode(random) {
  let code = '';
  while (code.length < 5) for (const b of random(8)) if (b < 240 && code.length < 5) code += CODE_LETTERS[b % 20]; // 240 = 12 * 20, so no letter is likelier
  return code;
}
const newToken = random => hex(random(16));
async function hashToken(token) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))));
}
const randomBytes = n => crypto.getRandomValues(new Uint8Array(n));
module.exports = { newCode, newToken, hashToken, randomBytes, CODE_RE, TOKEN_RE };
