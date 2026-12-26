import { useEffect, useState } from 'react';

export const COMPACT_VIEWPORT_MEDIA_QUERY = '(max-width: 767px)';

export function isCompactViewport(): boolean {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
        return false;
    }
    return window.matchMedia(COMPACT_VIEWPORT_MEDIA_QUERY).matches;
}

/**
 * Tracks the shared "compact" breakpoint used by the Vault pages. When the
 * viewport is below 768px, inline editors switch from split columns to a
 * full-width overlay so they stay usable on phones.
 */
export function useCompactViewport(): boolean {
    const [compact, setCompact] = useState(isCompactViewport);

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
            return;
        }
        const mediaQuery = window.matchMedia(COMPACT_VIEWPORT_MEDIA_QUERY);
        const update = () => setCompact(mediaQuery.matches);
        update();
        if (typeof mediaQuery.addEventListener === 'function') {
            mediaQuery.addEventListener('change', update);
            return () => mediaQuery.removeEventListener('change', update);
        }
        mediaQuery.addListener?.(update);
        return () => mediaQuery.removeListener?.(update);
    }, []);

    return compact;
}
