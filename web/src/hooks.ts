import { useCallback, useEffect, useState } from 'react';
import { get } from './api';

/** Fetch on mount and whenever `path` changes; `reload` refetches. */
export function useGet<T = any>(path: string | null) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    if (!path) return;
    setLoading(true);
    try { setData(await get<T>(path)); setError(undefined); } catch (e) { setError(e); } finally { setLoading(false); }
  }, [path]);
  useEffect(() => { load(); }, [load]);
  return { data, error, loading, reload: load };
}

/** Category tree for TreeSelect: sub-categories nest under their parent. */
export function categoryTree(cats: any[] = []) {
  const node = (c: any): any => ({ value: c.id, title: c.name, key: c.id, children: cats.filter((x) => x.parent_id === c.id).map(node) });
  return cats.filter((c) => !c.parent_id).map(node);
}

export function locationTree(locs: any[] = []) {
  const node = (l: any): any => ({ value: l.id, title: l.name, key: l.id, children: locs.filter((x) => x.parent_id === l.id).map(node) });
  return locs.filter((l) => !l.parent_id).map(node);
}
