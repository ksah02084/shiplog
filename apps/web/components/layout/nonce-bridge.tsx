'use client';

import { useEffect } from 'react';

type WithNonce = typeof globalThis & { __webpack_nonce__?: string };

/**
 * Hands the request's CSP nonce to client libraries that inject `<style>` elements at runtime.
 * Radix dialogs and menus lock page scroll with such a style tag (through `get-nonce`, which reads
 * this global), and the policy only allows style elements that carry the nonce.
 */
export function NonceBridge({ nonce }: { nonce: string }) {
  useEffect(() => {
    (globalThis as WithNonce).__webpack_nonce__ = nonce;
  }, [nonce]);
  return null;
}
