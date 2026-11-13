import { useState } from 'react';
import { App, Button, Form, Input, InputNumber, Modal, Select, Table, Tag, TreeSelect } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { useGet, categoryTree } from '../hooks';
import { can, errorText, post, put } from '../api';

export const TRACKING: Record<string, string> = {
  none: 'None', gps: 'GPS / telematics', meter: 'Meter readings', it: 'IT discovery', license: 'License tracking', property: 'Property / land',
};
export const DEPRECIATION: Record<string, string> = {
  straight_line: 'Straight line', wdv: 'Written-down value', units_of_production: 'Units of production', none: 'Not depreciated',
};

export function CategoriesPage() {
  const { user } = useAuth();
  const { data, reload, loading } = useGet<any[]>('/categories');
  const [editing, setEditing] = useState<any | null>(null);
  const nav = useNavigate();
  const rows = (data ?? []).filter((c) => !c.parent_id).map((c) => ({ ...c, children: data!.filter((x) => x.parent_id === c.id).length ? data!.filter((x) => x.parent_id === c.id) : undefined }));
  return (
    <>
      <div className="page-head">
        <h2>Categories and templates</h2>
        {can.manageConfig(user?.role) && <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing({})}>New category</Button>}
      </div>
      <Table rowKey="id" loading={loading} dataSource={rows} pagination={false} expandable={{ defaultExpandAllRows: true }}
        onRow={(r) => ({ onClick: () => nav(`/categories/${r.id}`), style: { cursor: 'pointer' } })}
        columns={[
          { title: 'Category', dataIndex: 'name', render: (v, r: any) => <Link to={`/categories/${r.id}`}>{v}</Link> },
          { title: 'Code', dataIndex: 'code' },
          { title: 'Number prefix', dataIndex: 'number_prefix' },
          { title: 'Fields', dataIndex: 'field_count', render: (n, r: any) => `${n ?? 0} (v${r.template_version ?? 1})` },
          { title: 'Tracking', dataIndex: 'tracking_mode', render: (t) => <Tag>{TRACKING[t]}</Tag> },
          { title: 'Depreciation', render: (r: any) => `${DEPRECIATION[r.depreciation_method]}${r.useful_life_months ? `, ${r.useful_life_months / 12} yrs` : ''}` },
          { title: 'Assets', dataIndex: 'asset_count', align: 'right' },
          { title: '', render: (r: any) => (r.active ? null : <Tag>Inactive</Tag>) },
        ]} />
      <CategoryModal value={editing} cats={data} onClose={() => setEditing(null)} onSaved={(id) => { setEditing(null); reload(); if (id) nav(`/categories/${id}`); }} />
    </>
  );
}

export function CategoryModal({ value, cats, onClose, onSaved }: { value: any | null; cats?: any[]; onClose: () => void; onSaved: (newId?: string) => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const isNew = !value?.id;
  return (
    <Modal open={!!value} title={isNew ? 'New category' : `Edit ${value?.name}`} onCancel={onClose} onOk={() => form.submit()} destroyOnHidden
      afterOpenChange={(o) => o && form.setFieldsValue({ depreciation_method: 'straight_line', tracking_mode: 'none', active: true, ...value, useful_life_years: value?.useful_life_months ? value.useful_life_months / 12 : undefined, salvage_percent: value?.salvage_percent !== undefined ? Number(value.salvage_percent) : 5 })}>
      <Form form={form} layout="vertical" onFinish={async (v) => {
        const body = { ...v, useful_life_months: v.useful_life_years ? Math.round(v.useful_life_years * 12) : null, parent_id: v.parent_id ?? null, active: v.active ?? true };
        delete body.useful_life_years;
        try {
          if (isNew) { const r = await post('/categories', { ...body, fields: [] }); onSaved(r.id); } else { await put(`/categories/${value.id}`, body); onSaved(); }
          message.success('Saved');
        } catch (e) { message.error(errorText(e)); }
      }}>
        <Form.Item name="name" label="Name" rules={[{ required: true }]}><Input /></Form.Item>
        <Form.Item name="parent_id" label="Parent category" extra="A sub-category inherits all fields of its parent"><TreeSelect allowClear treeData={categoryTree(cats?.filter((c) => c.id !== value?.id))} /></Form.Item>
        <Form.Item name="code" label="Code" rules={[{ required: true }]}><Input placeholder="e.g. VEH-BUS" /></Form.Item>
        <Form.Item name="number_prefix" label="Asset number prefix" rules={[{ required: true }]} extra="Assets get numbers like PREFIX-00001"><Input placeholder="e.g. BUS" /></Form.Item>
        <Form.Item name="description" label="Description"><Input.TextArea rows={2} /></Form.Item>
        <Form.Item name="tracking_mode" label="Tracking"><Select options={Object.entries(TRACKING).map(([value, label]) => ({ value, label }))} /></Form.Item>
        <Form.Item name="depreciation_method" label="Depreciation method"><Select options={Object.entries(DEPRECIATION).map(([value, label]) => ({ value, label }))} /></Form.Item>
        <Form.Item name="useful_life_years" label="Useful life (years)"><InputNumber min={0.5} step={0.5} /></Form.Item>
        <Form.Item name="salvage_percent" label="Salvage value (%)"><InputNumber min={0} max={100} /></Form.Item>
        {!isNew && <Form.Item name="active" label="Status"><Select options={[{ value: true, label: 'Active' }, { value: false, label: 'Inactive (hidden when registering)' }]} /></Form.Item>}
      </Form>
    </Modal>
  );
}
