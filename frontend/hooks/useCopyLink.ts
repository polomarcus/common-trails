'use client';

import { useCallback, useEffect, useState } from 'react';

/** `blocked` = no clipboard access (old browser, in-app browser): show the address. */
export type CopyState = 'no' | 'yes' | 'blocked';

export function useCopyLink(url: string) {
  const [copied, setCopied] = useState<CopyState>('no');
  useEffect(() => { setCopied('no'); }, [url]);

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied('yes');
      setTimeout(() => setCopied((c) => (c === 'yes' ? 'no' : c)), 2500);
    } catch {
      setCopied('blocked');
    }
  }, [url]);

  return { copied, copy };
}
