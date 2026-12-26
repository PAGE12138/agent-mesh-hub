import { useEffect, useState } from 'react';
import { useAppStore } from '../store';

// Return the same component after closing so callers can keep a selected
// terminal or follow-up draft mounted. Ignore late results after dismissal.
export function useDeferredPanel<T>(open: boolean, load: () => Promise<T>, setOpen: (open: boolean) => void) {
  const [panel, setPanel] = useState<T | null>(null);
  useEffect(() => {
    if (!open || panel) return;
    let cancelled = false;
    void load().then(component => {
      if (!cancelled) setPanel(() => component);
    }).catch(() => {
      if (cancelled) return;
      setOpen(false);
      useAppStore.getState().showToast('面板加载失败，请重试或刷新页面');
    });
    return () => { cancelled = true; };
  }, [open, panel, load, setOpen]);
  return panel;
}
