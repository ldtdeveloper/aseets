import { useEffect, useState } from 'react';
import { App, Alert, Button, Card, Checkbox, Descriptions, Input, InputNumber, Select, Space, Table, Tag, Typography } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { useParams } from 'react-router-dom';
import { useAuth } from '../auth';
import { useGet } from '../hooks';
import { can, errorText, post, type FieldSpec } from '../api';
import { CategoryModal, DEPRECIATION, TRACKING } from './Categories';

const TYPES: { value: FieldSpec['type']; label: string }[] = [
  { value: 'text', label: 'Text' }, { value: 'textarea', label: 'Long text' }, { value: 'number', label: 'Number' },
  { value: 'integer', label: 'Whole number' }, { value: 'date', label: 'Date' }, { value: 'boolean', label: 'Yes / no' },
  { value: 'select', label: 'Dropdown' }, { value: 'multiselect', label: 'Multi-choice' }, { value: 'email', label: 'Email' },
  { value: 'url', label: 'Link' }, { value: 'gps_point', label: 'GPS point' }, { value: 'geo_polygon', label: 'Map boundary' },
];

const toKey = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'f_$1').slice(0, 60);

/** Form builder for a category's attribute template. Saving creates a new version. */
export function CategoryDetailPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const { message } = App.useApp();
  const { data: cat, reload } = useGet<any>(`/categories/${id}`);
  const cats = useGet<any[]>('/categories').data;
  const [fields, setFields] = useState<(FieldSpec & { _new?: boolean })[]>([]);
  const [dirty, setDirty] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [saving, setSaving] = useState(false);
  const admin = can.manageConfig(user?.role);
  useEffect(() => { if (cat) { setFields(cat.template.ownFields); setDirty(false); } }, [cat]);
  if (!cat) return null;
  const inherited = cat.template.fields.filter((f: any) => f.inheritedFrom);

  const update = (i: number, patch: Partial<FieldSpec>) => { setFields((fs) => fs.map((f, j) => (j === i ? { ...f, ...patch } : f))); setDirty(true); };
  const move = (i: number, d: number) => { setFields((fs) => { const c = [...fs]; [c[i], c[i + d]] = [c[i + d], c[i]]; return c; }); setDirty(true); };
  const save = async () => {
    setSaving(true);
    try {
      const clean = fields.map(({ _new, ...f }) => Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined && v !== '' && v !== false && !(Array.isArray(v) && !v.length))));
      const r = await post(`/categories/${cat.id}/template`, { fields: clean });
      message.success(`Saved as version ${r.version}`);
      reload();
    } catch (e) { message.error(errorText(e)); } finally { setSaving(false); }
  };

  return (
    <>
      <div className="page-head">
        <h2>{cat.parent_name ? `${cat.parent_name} › ` : ''}{cat.name}</h2>
        {admin && <Button onClick={() => setEditing(cat)}>Edit settings</Button>}
      </div>
      <Card size="small" style={{ marginBottom: 16 }}>
        <Descriptions size="small" column={{ xs: 1, md: 3 }} items={[
          { label: 'Code', children: cat.code }, { label: 'Number prefix', children: `${cat.number_prefix}-00001` },
          { label: 'Tracking', children: TRACKING[cat.tracking_mode] },
          { label: 'Depreciation', children: DEPRECIATION[cat.depreciation_method] },
          { label: 'Useful life', children: cat.useful_life_months ? `${cat.useful_life_months / 12} years` : '-' },
          { label: 'Salvage', children: `${Number(cat.salvage_percent)}%` },
          { label: 'Template versions', children: cat.versions.map((v: any) => `v${v.version}`).join(', ') },
        ]} />
        {cat.description && <Typography.Paragraph type="secondary" style={{ margin: '8px 0 0' }}>{cat.description}</Typography.Paragraph>}
      </Card>

      {inherited.length > 0 && (
        <Card size="small" title="Inherited fields" style={{ marginBottom: 16 }}>
          <Space wrap>{inherited.map((f: any) => <Tag key={f.key}>{f.label} · {f.inheritedFrom}</Tag>)}</Space>
        </Card>
      )}

      <Card size="small" title={`Fields for ${cat.name}`} extra={admin && (
        <Space>
          <Button icon={<PlusOutlined />} onClick={() => { setFields((fs) => [...fs, { key: '', label: '', type: 'text', _new: true }]); setDirty(true); }}>Add field</Button>
          <Button type="primary" disabled={!dirty} loading={saving} onClick={save}>Save new version</Button>
        </Space>
      )}>
        {dirty && <Alert style={{ marginBottom: 12 }} type="info" title="Saving creates a new template version. Existing assets keep their data; new and edited assets use the new fields. Do not reuse a key for a different meaning." />}
        <Table size="small" rowKey={(_, i) => String(i)} dataSource={fields} pagination={false} scroll={{ x: 1100 }} columns={[
          { title: 'Label', width: 200, render: (_, f, i) => <Input disabled={!admin} value={f.label} onChange={(e) => update(i, { label: e.target.value, ...(f._new ? { key: toKey(e.target.value) } : {}) })} /> },
          { title: 'Key', width: 170, render: (_, f, i) => <Input disabled={!admin || !f._new} value={f.key} onChange={(e) => update(i, { key: e.target.value })} style={{ fontFamily: 'monospace' }} /> },
          { title: 'Type', width: 140, render: (_, f, i) => <Select disabled={!admin} value={f.type} options={TYPES} style={{ width: '100%' }} onChange={(t) => update(i, { type: t, ...(t !== 'date' ? { expiry: undefined } : {}) })} /> },
          { title: 'Options / unit', width: 260, render: (_, f, i) => (f.type === 'select' || f.type === 'multiselect'
            ? <Select disabled={!admin} mode="tags" value={f.options ?? []} onChange={(o) => update(i, { options: o })} style={{ width: '100%' }} placeholder="Type an option, press Enter" />
            : f.type === 'number' || f.type === 'integer'
              ? <Space.Compact><Input disabled={!admin} placeholder="Unit" value={f.unit} onChange={(e) => update(i, { unit: e.target.value })} style={{ width: 90 }} />
                  <InputNumber disabled={!admin} placeholder="Min" value={f.min} onChange={(v) => update(i, { min: v ?? undefined })} style={{ width: 80 }} />
                  <InputNumber disabled={!admin} placeholder="Max" value={f.max} onChange={(v) => update(i, { max: v ?? undefined })} style={{ width: 80 }} /></Space.Compact>
              : null) },
          { title: 'Group', width: 130, render: (_, f, i) => <Input disabled={!admin} placeholder="Details" value={f.group} onChange={(e) => update(i, { group: e.target.value })} /> },
          { title: 'Flags', width: 260, render: (_, f, i) => (
            <Space size={4} wrap>
              <Checkbox disabled={!admin} checked={!!f.required} onChange={(e) => update(i, { required: e.target.checked })}>Required</Checkbox>
              <Checkbox disabled={!admin} checked={!!f.searchable} onChange={(e) => update(i, { searchable: e.target.checked })}>Filter</Checkbox>
              {f.type === 'date' && <Checkbox disabled={!admin} checked={!!f.expiry} onChange={(e) => update(i, { expiry: e.target.checked })}>Expiry alert</Checkbox>}
            </Space>
          ) },
          ...(admin ? [{ title: '', width: 120, render: (_: any, _f: any, i: number) => (
            <Space size={0}>
              <Button type="text" size="small" icon={<ArrowUpOutlined />} disabled={i === 0} onClick={() => move(i, -1)} />
              <Button type="text" size="small" icon={<ArrowDownOutlined />} disabled={i === fields.length - 1} onClick={() => move(i, 1)} />
              <Button type="text" size="small" danger icon={<DeleteOutlined />} onClick={() => { setFields((fs) => fs.filter((_, j) => j !== i)); setDirty(true); }} />
            </Space>
          ) }] : []),
        ]} />
      </Card>
      <CategoryModal value={editing} cats={cats} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />
    </>
  );
}
