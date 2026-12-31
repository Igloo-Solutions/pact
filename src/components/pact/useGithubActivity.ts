"use client";
import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';

/** Refresh on returning/interacting. Poll cached results briefly only while a sync is pending. */
export function useGithubActivity(refreshing: boolean, reload: Dispatch<SetStateAction<number>>) {
    const lastActivity = useRef(0);
    useEffect(() => {
        const active = () => {
            if (document.visibilityState !== 'visible' || Date.now()-lastActivity.current < 60000) return;
            lastActivity.current = Date.now();
            reload(n => n+1);
        };
        window.addEventListener('focus', active);
        document.addEventListener('visibilitychange', active);
        document.addEventListener('pointerdown', active);
        document.addEventListener('keydown', active);
        return () => {
            window.removeEventListener('focus', active);
            document.removeEventListener('visibilitychange', active);
            document.removeEventListener('pointerdown', active);
            document.removeEventListener('keydown', active);
        };
    }, [reload]);
    useEffect(() => {
        if (!refreshing) return;
        let checks = 0;
        const timer = setInterval(() => {
            if (++checks >= 15) clearInterval(timer);
            if (document.visibilityState === 'visible') reload(n => n+1);
        }, 2000);
        return () => clearInterval(timer);
    }, [refreshing, reload]);
}
