import { useEffect, useRef, useState } from 'react';
import { Select } from 'antd';
import { get } from '../api';

/** Searchable asset select; searches the register as you type. `value` is one id or, with `multiple`, a list. */
export function AssetPicker({ value, onChange, multiple, placeholder = 'Search asset number, name or tag', extraQuery = '', style }: {
  value?: string | string[]; onChange?: (v: any) => void; multiple?: boolean; placeholder?: string; extraQuery?: string; style?: React.CSSProperties;
}) {
  const [options, setOptions] = useState<{ value: string; label: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const known = useRef(new Map<string, string>());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const search = (q: string) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      setLoading(true);
      try {
        const r = await get(`/assets?page_size=30&q=${encodeURIComponent(q)}${extraQuery}`);
        const opts = r.rows.map((a: any) => ({ value: a.id, label: `${a.asset_no} · ${a.name}` }));
        for (const o of opts) known.current.set(o.value, o.label);
        // keep selected ones visible even when they are not in this page of results
        const ids = new Set(opts.map((o: any) => o.value));
        const selected = ([] as string[]).concat(value ?? []).filter((id) => !ids.has(id)).map((id) => ({ value: id, label: known.current.get(id) ?? id }));
        setOptions([...selected, ...opts]);
      } finally { setLoading(false); }
    }, 250);
  };
  useEffect(() => { search(''); }, [extraQuery]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Select showSearch={{ filterOption: false, onSearch: search }} allowClear mode={multiple ? 'multiple' : undefined} value={value} onChange={onChange}
      options={options} loading={loading} placeholder={placeholder} style={style} />
  );
}
