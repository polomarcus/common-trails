import { useEffect, useState } from 'react';
import { hasTraceNetwork } from '@/lib/cdn-cache';

/** Whether to offer the drawing tool: false once the last build says it published no network. */
export function useTraceNetwork(): boolean {
  const [available, setAvailable] = useState(true);
  useEffect(() => {
    let current = true;
    void hasTraceNetwork(window.location.origin).then((yes) => { if (current) setAvailable(yes); });
    return () => { current = false; };
  }, []);
  return available;
}
