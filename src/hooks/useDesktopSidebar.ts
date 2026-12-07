import { useCallback, useEffect, useState } from 'react';

const STORAGE_KEY = 'premex360_desktop_sidebar_collapsed_v1';
const SYNC_EVENT = 'premex360:sidebar-collapsed-changed';

function readCollapsedState(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function useDesktopSidebar() {
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(readCollapsedState);

  useEffect(() => {
    const handleSync = (event: Event) => {
      const custom = event as CustomEvent<boolean>;
      if (typeof custom.detail === 'boolean') {
        setIsSidebarCollapsed(custom.detail);
      } else {
        setIsSidebarCollapsed(readCollapsedState());
      }
    };
    window.addEventListener(SYNC_EVENT, handleSync);
    return () => window.removeEventListener(SYNC_EVENT, handleSync);
  }, []);

  const setSidebarCollapsed = useCallback((nextValue: boolean | ((prev: boolean) => boolean)) => {
    setIsSidebarCollapsed((prev) => {
      const resolved = typeof nextValue === 'function' ? nextValue(prev) : nextValue;
      try {
        localStorage.setItem(STORAGE_KEY, resolved ? '1' : '0');
      } catch {
        // ignore storage quota errors
      }
      window.dispatchEvent(new CustomEvent<boolean>(SYNC_EVENT, { detail: resolved }));
      return resolved;
    });
  }, []);

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => !prev);
  }, [setSidebarCollapsed]);

  return {
    isSidebarCollapsed,
    setSidebarCollapsed,
    toggleSidebarCollapsed,
  };
}
